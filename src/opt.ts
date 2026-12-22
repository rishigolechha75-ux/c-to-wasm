/** Optimisation passes over the SSA form. Each one keeps the invariants checked by `verify` in ir.ts. */
import { foldBin, foldUn } from './fold.ts';
import { Block, Inst, dominators, isPure, mapTermArgs, readsMem, removeEdge, setTerm, termArgs, writesMem } from './ir.ts';
import type { DomTree, Func, Module } from './ir.ts';
import { dropUnreachable } from './lower.ts';

/** Replace uses of values in `map` everywhere, following chains, and delete the replaced instructions. */
function replaceAll(f: Func, map: Map<Inst, Inst>): void {
  if (!map.size) return;
  const find = (i: Inst): Inst => { while (map.has(i)) i = map.get(i)!; return i; };
  for (const b of f.blocks) {
    b.insts = b.insts.filter(i => !map.has(i));
    for (const i of b.insts) i.args = i.args.map(find);
    mapTermArgs(b.term, find);
  }
}

function constant(f: Func, like: Inst, value: number | bigint): Inst {
  const c = f.inst('const', like.ty);
  c.value = value;
  return c;
}

/** Constants go at the top of the entry block, so they dominate every use. */
function placeConst(f: Func, c: Inst): Inst { c.block = f.entry; f.entry.insts.unshift(c); return c; }

const isConst = (i: Inst, v?: number): boolean => i.op === 'const' && (v === undefined || (typeof i.value === 'bigint' ? i.value === BigInt(v) : Object.is(i.value, v)));
const isFloat = (i: Inst): boolean => i.ty === 'f32' || i.ty === 'f64';

// ---------------------------------------------------------------- mem2reg

/**
 * Promote stack slots to SSA values. A slot qualifies if it is only ever loaded and stored whole,
 * always with the same type. Phis go at the iterated dominance frontier of the stores.
 */
export function mem2reg(f: Func): void {
  const slots = new Map<Inst, { stores: Set<Block>; shape: Inst | null; ok: boolean }>();
  for (const i of f.entry.insts) if (i.op === 'slot') slots.set(i, { stores: new Set(), shape: null, ok: true });
  for (const b of f.blocks) {
    for (const i of b.insts) {
      i.args.forEach((a, n) => {
        const s = slots.get(a);
        if (!s) return;
        if (n !== 0 || (i.op !== 'load' && i.op !== 'store') || i.offset !== 0) { s.ok = false; return; }
        const m = i.mem!, o = s.shape?.mem;
        if (o && (o.ty !== m.ty || o.size !== m.size || o.signed !== m.signed)) s.ok = false;
        s.shape ??= i;
        if (i.op === 'store') s.stores.add(b);
      });
    }
    for (const a of termArgs(b.term)) { const s = slots.get(a); if (s) s.ok = false; }
  }
  const promote = [...slots].filter(([, s]) => s.ok && s.shape);
  if (!promote.length) return;

  const dom = dominators(f);
  const frontier = new Map<Block, Set<Block>>(dom.order.map(b => [b, new Set()]));
  for (const b of dom.order) {
    if (b.preds.length < 2 && b !== f.entry) continue;
    for (const p of b.preds) for (let r = p; r !== dom.idom.get(b) || (b === f.entry && r === b); r = dom.idom.get(r)!) {
      frontier.get(r)!.add(b);
      if (r === f.entry) break;
    }
  }
  const phiFor = new Map<Inst, Inst>(); // phi -> slot
  for (const [slot, s] of promote) {
    const work = [...s.stores], placed = new Set<Block>();
    while (work.length) {
      for (const d of frontier.get(work.pop()!)!) {
        if (placed.has(d)) continue;
        placed.add(d);
        const phi = f.inst('phi', s.shape!.mem!.ty, d.preds.map(() => slot));
        phi.block = d;
        d.insts.unshift(phi);
        phiFor.set(phi, slot);
        work.push(d);
      }
    }
  }

  const names = new Set(promote.map(([s]) => s));
  const zeros = new Map<string, Inst>();
  const undef = (ty: Inst['ty']): Inst => { // reading an uninitialised variable: any value will do
    let z = zeros.get(ty!);
    if (!z) { z = f.inst('const', ty); z.value = ty === 'i64' ? 0n : 0; zeros.set(ty!, z); }
    return z;
  };
  const replaced = new Map<Inst, Inst>();
  const resolve = (i: Inst): Inst => { while (replaced.has(i)) i = replaced.get(i)!; return i; };
  const walk: { b: Block; env: Map<Inst, Inst> }[] = [{ b: f.entry, env: new Map() }];
  while (walk.length) {
    const { b, env } = walk.pop()!;
    b.insts = b.insts.filter(i => {
      const phiSlot = phiFor.get(i);
      if (phiSlot) { env.set(phiSlot, i); return true; }
      if (i.op === 'load' && names.has(i.args[0])) { replaced.set(i, env.get(i.args[0]) ?? undef(i.ty)); return false; }
      if (i.op === 'store' && names.has(i.args[0])) { env.set(i.args[0], resolve(i.args[1])); return false; }
      return !names.has(i);
    });
    for (const s of new Set(b.succs)) {
      for (const phi of s.insts) {
        const slot = phiFor.get(phi);
        if (slot) s.preds.forEach((p, n) => { if (p === b) phi.args[n] = env.get(slot) ?? undef(phi.ty); });
      }
    }
    for (const k of dom.kids.get(b)!) walk.push({ b: k, env: new Map(env) });
  }
  zeros.forEach(z => placeConst(f, z));
  replaceAll(f, replaced);
}

// ---------------------------------------------------------------- simplify

const SWAP: Record<string, string> = { eq: 'eq', ne: 'ne', lt: 'gt', gt: 'lt', le: 'ge', ge: 'le' };
const NEGATE: Record<string, string> = { eq: 'ne', ne: 'eq', lt: 'ge', ge: 'lt', gt: 'le', le: 'gt' };
const COMMUTES = new Set(['add', 'mul', 'and', 'or', 'xor']);
const cmpParts = (n: string): [string, string] | null => { const m = /^(eq|ne|lt|gt|le|ge)(_[su])?$/.exec(n); return m && [m[1], m[2] ?? '']; };
const log2 = (v: number | bigint): number => {
  const n = BigInt.asUintN(64, BigInt(v));
  return n > 0n && (n & (n - 1n)) === 0n ? n.toString(2).length - 1 : -1;
};

/** Fold constants and apply algebraic identities until nothing changes. */
export function simplify(f: Func): void {
  const map = new Map<Inst, Inst>();
  const find = (i: Inst): Inst => { while (map.has(i)) i = map.get(i)!; return i; };
  const made: Inst[] = [];
  const k = (like: Inst, v: number | bigint): Inst => { const c = constant(f, like, like.ty === 'i64' ? BigInt.asIntN(64, BigInt(v)) : v); made.push(c); return c; };

  /** Return a simpler equivalent, or null. May also rewrite the instruction in place and return it. */
  const step = (i: Inst): Inst | null => {
    if (i.op === 'phi') {
      const others = new Set(i.args.filter(a => a !== i));
      if (others.size === 1) return [...others][0];
      const [first, ...rest] = others;
      return first && rest.length && isConst(first) && rest.every(r => r.op === 'const' && Object.is(r.value, first.value)) ? k(i, first.value) : null; // a fresh one: `first` may sit in one branch only
    }
    if (i.op === 'select') {
      const [c, a, b] = i.args;
      return a === b ? a : isConst(c) ? (c.value ? a : b) : null;
    }
    if (i.op === 'un') {
      const [a] = i.args;
      if (isConst(a)) { const v = foldUn(i.name, i.ty!, a.value); if (v !== null) return k(i, v); }
      if (i.name === 'eqz' && a.op === 'bin') {
        const p = cmpParts(a.name);
        // !(x < y) is not x >= y for floats, because of NaN
        if (p && (!isFloat(a.args[0]) || p[0] === 'eq' || p[0] === 'ne')) { i.op = 'bin'; i.name = NEGATE[p[0]] + p[1]; i.args = [...a.args]; return i; }
      }
      if (i.name === 'wrap_i64' && a.op === 'un' && a.name.startsWith('extend_i32')) return a.args[0];
      if (i.name === 'neg' && a.op === 'un' && a.name === 'neg') return a.args[0];
      if (/^extend(8|16)_s$/.test(i.name)) {
        const bytes = i.name === 'extend8_s' ? 1 : 2;
        if (a.op === 'un' && a.name === i.name) return a;
        if (a.op === 'load' && a.mem!.signed && a.mem!.size <= bytes) return a;
      }
      return null;
    }
    if (i.op !== 'bin') return null;
    let [a, b] = i.args;
    if (isConst(a) && isConst(b)) { const v = foldBin(i.name, a.ty!, a.value, b.value); if (v !== null) return k(i, v); }
    const cmp = cmpParts(i.name);
    if (isConst(a) && !isConst(b) && !i.noWrap && (COMMUTES.has(i.name) || cmp)) {
      i.args = [b, a]; [a, b] = i.args;
      if (cmp) i.name = SWAP[cmp[0]] + cmp[1];
      return i;
    }
    if (isFloat(a)) return i.name === 'mul' && isConst(b, 1) ? a : null; // x + 0.0 is not x when x is -0.0
    if (a === b) {
      if (i.name === 'sub' || i.name === 'xor') return k(i, 0);
      if (i.name === 'and' || i.name === 'or') return a;
      if (cmp) return k(i, cmp[0] === 'eq' || cmp[0] === 'le' || cmp[0] === 'ge' ? 1 : 0);
    }
    if (!isConst(b)) {
      if (i.name === 'add' && isConst(a, 0)) return b;
      return null;
    }
    switch (i.name) {
      case 'add': case 'sub': case 'or': case 'xor': case 'shl': case 'shr_s': case 'shr_u': if (isConst(b, 0)) return a; break;
      case 'and': if (isConst(b, 0)) return b; if (isConst(b, -1)) return a; break;
      case 'mul': case 'div_s': case 'div_u':
        if (isConst(b, 1)) return a;
        if (i.name === 'mul' && isConst(b, 0)) return b;
        break;
      case 'ne': if (isConst(b, 0) && a.op === 'bin' && cmpParts(a.name)) return a; break;
      case 'eq': if (isConst(b, 0)) { i.op = 'un'; i.name = 'eqz'; i.args = [a]; return i; } break;
      case 'rem_u': if (isConst(b, 1)) return k(i, 0); break;
    }
    const p = i.name === 'mul' || i.name === 'div_u' || i.name === 'rem_u' ? log2(a.ty === 'i32' ? Number(b.value) >>> 0 : b.value) : -1;
    if (p > 0) {
      if (i.name === 'rem_u') { i.name = 'and'; i.args = [a, k(b, a.ty === 'i32' ? Number(b.value) - 1 | 0 : (b.value as bigint) - 1n)]; }
      else { i.name = i.name === 'mul' ? 'shl' : 'shr_u'; i.args = [a, k(b, p)]; }
      return i;
    }
    if (i.name === 'sub' ) { i.name = 'add'; i.args = [a, k(b, foldBin('sub', a.ty!, a.ty === 'i64' ? 0n : 0, b.value)!)]; return i; }
    // (x op c1) op c2  ->  x op (c1 op c2)
    if (COMMUTES.has(i.name) && a.op === 'bin' && a.name === i.name && isConst(a.args[1])) {
      const both = Number(a.args[1].value) >= 0 && Number(b.value) >= 0;
      i.noWrap = i.noWrap && a.noWrap && both;
      i.args = [a.args[0], k(b, foldBin(i.name, a.ty!, a.args[1].value, b.value)!)];
      return i;
    }
    return null;
  };

  for (let changed = true; changed;) {
    changed = false;
    for (const b of f.blocks) {
      for (const i of b.insts) {
        if (map.has(i)) continue;
        i.args = i.args.map(find);
        for (let n = 0; n < 20; n++) {
          const r = step(i);
          if (!r) break;
          changed = true;
          if (r !== i) { map.set(i, r); break; }
        }
      }
      mapTermArgs(b.term, find);
    }
  }
  made.forEach(c => placeConst(f, c));
  // `eq` can become `eqz` and phis can become ordinary values, so keep phis first in each block
  replaceAll(f, map);
}

// --------------------------------------------------------------------- cfg

/** Fold known branches, merge straight-line blocks, and skip empty ones. */
export function simplifyCfg(f: Func): void {
  for (let changed = true; changed;) {
    changed = false;
    for (const b of f.blocks) {
      const t = b.term;
      let to: Block | undefined;
      if (t.k === 'switch' && !t.cases.length) { b.term = { k: 'br' }; changed = true; continue; }
      if (t.k === 'if' && t.c.op === 'const') to = b.succs[t.c.value ? 0 : 1];
      else if (t.k === 'switch' && t.v.op === 'const') { const n = t.cases.indexOf(Number(t.v.value)); to = b.succs[n < 0 ? b.succs.length - 1 : n]; }
      if (to) {
        const drop = [...b.succs];
        drop.splice(drop.indexOf(to), 1);
        for (const s of drop) removeEdge(b, s);
        b.term = { k: 'br' }; b.succs = [to];
        changed = true;
      } else if (t.k === 'if' && t.c.op === 'un' && t.c.name === 'eqz' && t.c.args[0].ty === 'i32') {
        t.c = t.c.args[0]; b.succs.reverse(); changed = true;
      } else if (t.k === 'if' && t.c.op === 'bin' && t.c.name === 'ne' && t.c.args[0].ty === 'i32' && isConst(t.c.args[1], 0)) {
        t.c = t.c.args[0]; changed = true;
      }
    }
    if (changed) dropUnreachable(f);
    for (const b of f.blocks) {
      const s = b.succs[0];
      if (b.term.k === 'br' && s !== b && s !== f.entry && s.preds.length === 1) {
        replaceAll(f, new Map(s.phis.map(p => [p, p.args[0]])));
        for (const i of s.insts) i.block = b;
        b.insts.push(...s.insts);
        b.term = s.term; b.succs = s.succs;
        for (const n of s.succs) n.preds = n.preds.map(p => p === s ? b : p);
        s.insts = []; s.succs = []; s.preds = [];
        f.blocks = f.blocks.filter(x => x !== s);
        changed = true;
        break;
      }
      // an empty block that only jumps on: send its predecessors straight to the target
      if (b.term.k === 'br' && b !== f.entry && s !== b && !b.insts.length && b.preds.length && !b.preds.some(p => s.preds.includes(p) || p.succs.filter(x => x === b).length > 1)) {
        const at = s.preds.indexOf(b);
        for (const phi of s.phis) phi.args.splice(at, 1, ...b.preds.map(() => phi.args[at]));
        s.preds.splice(at, 1, ...b.preds);
        for (const p of b.preds) p.succs = p.succs.map(x => x === b ? s : x);
        b.succs = []; b.preds = [];
        f.blocks = f.blocks.filter(x => x !== b);
        changed = true;
        break;
      }
    }
  }
}

// --------------------------------------------------------------------- gvn

/** Give equal computations one value: a hash table scoped by the dominator tree. */
export function gvn(f: Func): void {
  const dom = dominators(f);
  const map = new Map<Inst, Inst>();
  const find = (i: Inst): Inst => { while (map.has(i)) i = map.get(i)!; return i; };
  const constKey = (i: Inst): string => `const ${i.ty} ${Object.is(i.value, -0) ? '-0' : i.value}`;
  const key = (i: Inst): string => i.op === 'const' ? constKey(i) : `${i.op} ${i.name} ${i.ty} ${i.noWrap} ${i.args.map(a => a.op === 'const' ? constKey(a) : a.id).join()}`;
  const walk = (b: Block, outer: Map<string, Inst>): void => {
    const table = new Map(outer);
    // Loads are only shared inside one block, until something may have written to memory.
    let mem = new Map<string, Inst>();
    const memKey = (i: Inst): string => `${i.args[0].op === 'const' ? constKey(i.args[0]) : i.args[0].id}+${i.offset} ${i.mem!.ty} ${i.mem!.size}`;
    for (const i of b.insts) {
      if (i.op === 'phi') continue;
      i.args = i.args.map(find);
      if (i.op === 'const' || i.op === 'bin' || i.op === 'un' || i.op === 'select') {
        const s = key(i), prev = table.get(s);
        if (prev) map.set(i, prev); else table.set(s, i);
      } else if (i.op === 'load') {
        const s = memKey(i) + i.mem!.signed, prev = mem.get(s);
        if (prev) map.set(i, prev); else mem.set(s, i);
      } else if (writesMem(i)) {
        mem = new Map();
        // a full-width store tells us what the next load from there returns
        if (i.op === 'store' && i.mem!.size === (i.mem!.ty === 'i64' || i.mem!.ty === 'f64' ? 8 : 4)) {
          mem.set(memKey(i) + 'true', i.args[1]); mem.set(memKey(i) + 'false', i.args[1]);
        }
      }
    }
    mapTermArgs(b.term, find);
    for (const c of dom.kids.get(b)!) walk(c, table);
  };
  walk(f.entry, new Map());
  replaceAll(f, map);
}

// -------------------------------------------------------------------- licm

export interface Loop { head: Block; body: Set<Block> }

export function findLoops(dom: DomTree): Loop[] {
  const loops = new Map<Block, Loop>();
  for (const b of dom.order) for (const h of b.succs) {
    if (!dom.dominates(h, b)) continue;
    const l = loops.get(h) ?? { head: h, body: new Set([h]) };
    loops.set(h, l);
    const work = [b];
    while (work.length) { const x = work.pop()!; if (!l.body.has(x)) { l.body.add(x); work.push(...x.preds); } }
  }
  return [...loops.values()].sort((a, b) => a.body.size - b.body.size); // inner loops first
}

const mayTrap = (i: Inst): boolean => i.op === 'bin' && /^(div|rem)_/.test(i.name) && !(i.args[1].op === 'const' && !isConst(i.args[1], 0) && !isConst(i.args[1], -1));

/** Move computations whose inputs do not change inside a loop to just before it. */
export function licm(f: Func): void {
  // Constants cost nothing wherever they are, so gather them in the entry block first.
  const consts = f.blocks.flatMap(b => b.insts.filter(i => i.op === 'const'));
  for (const b of f.blocks) b.insts = b.insts.filter(i => i.op !== 'const');
  consts.forEach(c => placeConst(f, c));
  for (const head of findLoops(dominators(f)).map(l => l.head)) {
    const dom = dominators(f);
    const l = findLoops(dom).find(x => x.head === head)!;
    const outside = [...new Set(l.head.preds.filter(p => !l.body.has(p)))];
    if (outside.length !== 1 || outside[0].succs.length !== 1) continue; // lowering always leaves one way in
    const pre = outside[0];
    const quiet = ![...l.body].some(b => b.insts.some(writesMem));
    const exits = [...l.body].filter(b => b.succs.some(s => !l.body.has(s)));
    for (const b of dom.order) {
      if (!l.body.has(b)) continue;
      const always = b === l.head || exits.every(x => dom.dominates(b, x));
      b.insts = b.insts.filter(i => {
        const movable = i.op === 'bin' || i.op === 'un' || i.op === 'select' ? !mayTrap(i) : i.op === 'load' && quiet && always;
        if (!movable || i.args.some(a => l.body.has(a.block))) return true;
        i.block = pre;
        pre.insts.push(i);
        return false;
      });
    }
  }
}

// --------------------------------------------------------------------- dce

/** Keep only what affects memory, control flow or the return value. */
export function dce(f: Func): void {
  const live = new Set<Inst>(), work: Inst[] = [];
  const mark = (i: Inst): void => { if (!live.has(i)) { live.add(i); work.push(i); } };
  for (const b of f.blocks) {
    for (const i of b.insts) if (writesMem(i) || i.op === 'param') mark(i);
    termArgs(b.term).forEach(mark);
  }
  while (work.length) work.pop()!.args.forEach(mark);
  for (const b of f.blocks) b.insts = b.insts.filter(i => live.has(i));
}

// ------------------------------------------------------------------ inline

const INLINE_LIMIT = 40, CALLER_LIMIT = 4000;
const sizeOfFunc = (f: Func): number => f.blocks.reduce((n, b) => n + 1 + b.insts.filter(i => i.op !== 'const').length, 0);

/** Copy small, non-recursive functions into their callers, visiting callees before callers. */
export function inline(m: Module): void {
  const callees = (f: Func): string[] => f.blocks.flatMap(b => b.insts.filter(i => i.op === 'call').map(i => i.name));
  const done = new Set<string>(), active = new Set<string>();
  const visit = (name: string): void => {
    const f = m.funcs.get(name);
    if (!f || done.has(name) || active.has(name)) return;
    active.add(name);
    callees(f).forEach(visit);
    for (let budget = CALLER_LIMIT; budget > 0;) {
      let site: Inst | undefined;
      for (const b of f.blocks) {
        site = b.insts.find(i => {
          const g = i.op === 'call' ? m.funcs.get(i.name) : undefined;
          return g !== undefined && g !== f && done.has(i.name) && !callees(g).includes(i.name) && sizeOfFunc(g) <= INLINE_LIMIT;
        });
        if (site) break;
      }
      if (!site) break;
      budget -= sizeOfFunc(m.funcs.get(site.name)!);
      inlineCall(f, site, m.funcs.get(site.name)!);
    }
    active.delete(name);
    done.add(name);
  };
  [...m.funcs.keys()].forEach(visit);
}

function inlineCall(f: Func, site: Inst, g: Func): void {
  const b = site.block, at = b.insts.indexOf(site);
  // Split the block after the call.
  const rest = f.newBlock();
  rest.insts = b.insts.splice(at).slice(1);
  for (const i of rest.insts) i.block = rest;
  rest.term = b.term; rest.succs = b.succs;
  for (const s of new Set(rest.succs)) s.preds = s.preds.map(p => p === b ? rest : p);
  b.succs = [];

  const blocks = new Map(g.blocks.map(x => [x, f.newBlock()]));
  const insts = new Map<Inst, Inst>();
  const slots: Inst[] = [];
  for (const [x, y] of blocks) for (const i of x.insts) {
    if (i.op === 'param') { insts.set(i, site.args[i.size]); continue; }
    const c = f.inst(i.op, i.ty, i.args);
    Object.assign(c, { name: i.name, value: i.value, mem: i.mem, offset: i.offset, size: i.size, align: i.align, sig: i.sig, noWrap: i.noWrap });
    insts.set(i, c);
    if (i.op === 'slot') { c.block = f.entry; slots.push(c); } else { c.block = y; y.insts.push(c); }
  }
  f.entry.insts.unshift(...slots);
  const get = (i: Inst): Inst => insts.get(i)!;
  const results: Inst[] = [];
  for (const [x, y] of blocks) {
    for (const i of y.insts) i.args = i.args.map(get);
    y.preds = x.preds.map(p => blocks.get(p)!);
    if (x.term.k === 'ret') { if (x.term.v) results.push(get(x.term.v)); setTerm(y, { k: 'br' }, [rest]); }
    else { y.term = { ...x.term }; mapTermArgs(y.term, get); y.succs = x.succs.map(s => blocks.get(s)!); }
  }
  setTerm(b, { k: 'br' }, [blocks.get(g.entry)!]);
  if (site.ty) {
    let result = results[0];
    if (results.length > 1) {
      result = f.inst('phi', site.ty, results); result.block = rest;
      rest.insts.unshift(result);
    } else if (!result) result = placeConst(f, constant(f, site, site.ty === 'i64' ? 0n : 0)); // the callee never returns
    replaceAll(f, new Map([[site, result]]));
  }
  dropUnreachable(f);
}

// --------------------------------------------------------------- if-to-select

/** Turn `if (c) x = a; else x = b;` into a select when both sides are cheap and cannot trap. */
export function ifConvert(f: Func): void {
  for (const b of [...f.blocks]) {
    if (b.term.k !== 'if') continue;
    const [x, y] = b.succs;
    const side = (s: Block): boolean => s.preds.length === 1 && s.term.k === 'br' && s.insts.length <= 2 && s.insts.every(i => (i.op === 'bin' || i.op === 'un' || i.op === 'const') && !mayTrap(i));
    let end: Block;
    if (side(x) && side(y) && x.succs[0] === y.succs[0]) end = x.succs[0];
    else if (side(x) && x.succs[0] === y) end = y;
    else if (side(y) && y.succs[0] === x) end = x;
    else continue;
    if (end === b || end.preds.length !== 2 || !end.phis.length || end.phis.length > 2) continue;
    const from = (s: Block): number => end.preds.indexOf(s === end ? b : s);
    const c = b.term.c;
    const map = new Map<Inst, Inst>();
    for (const s of [x, y]) if (s !== end) { for (const i of s.insts) { i.block = b; b.insts.push(i); } s.insts = []; }
    for (const phi of end.phis) {
      const sel = f.inst('select', phi.ty, [c, phi.args[from(x)], phi.args[from(y)]]);
      sel.block = b; b.insts.push(sel);
      map.set(phi, sel);
    }
    end.preds = []; b.succs = [];
    for (const s of [x, y]) if (s !== end) { s.preds = []; s.succs = []; }
    f.blocks = f.blocks.filter(s => s === end || (s !== x && s !== y));
    setTerm(b, { k: 'br' }, [end]);
    replaceAll(f, map);
  }
}

// ---------------------------------------------------------------- pipeline

/** Fold `pointer + constant` into the offset field of loads and stores. */
export function foldAddresses(f: Func): void {
  for (const b of f.blocks) for (const i of b.insts) {
    if (i.op !== 'load' && i.op !== 'store') continue;
    // Only when the addition cannot wrap: the hardware adds the offset without wrapping around.
    for (let a = i.args[0]; a.op === 'bin' && a.name === 'add' && a.noWrap && a.args[1].op === 'const' && (a.args[1].value as number) >= 0; a = i.args[0]) {
      i.offset += a.args[1].value as number;
      i.args[0] = a.args[0];
    }
  }
}

export type PassName = 'mem2reg' | 'simplify' | 'cfg' | 'gvn' | 'licm' | 'select' | 'address' | 'dce';
export const PASSES: Record<PassName, (f: Func) => void> = {
  mem2reg, simplify, cfg: simplifyCfg, gvn, licm, select: ifConvert, address: foldAddresses, dce,
};
const CLEANUP: PassName[] = ['mem2reg', 'simplify', 'cfg', 'dce'];
const MAIN: PassName[] = ['mem2reg', 'simplify', 'cfg', 'gvn', 'select', 'cfg', 'simplify', 'licm', 'gvn', 'simplify', 'address', 'cfg', 'dce'];

export interface OptOptions { level: 0 | 1 | 2; skip?: (PassName | 'inline')[]; onPass?: (pass: string, f: Func) => void }

/** -O0: nothing. -O1: registers, folding and dead code. -O2: everything. */
export function optimise(m: Module, o: OptOptions): void {
  if (o.level === 0) return;
  const run = (passes: PassName[]): void => {
    for (const f of m.funcs.values()) for (const p of passes) {
      if (o.skip?.includes(p)) continue;
      PASSES[p](f);
      o.onPass?.(p, f);
    }
  };
  run(CLEANUP);
  if (o.level === 1) return;
  if (!o.skip?.includes('inline')) {
    inline(m);
    for (const f of m.funcs.values()) o.onPass?.('inline', f);
  }
  dropUnused(m);
  run(MAIN);
}

/** Remove functions that cannot be reached from an exported one or through the function table. */
export function dropUnused(m: Module): void {
  const live = new Set<string>(), work = [...m.funcs.values()].filter(f => f.exported).map(f => f.name).concat(m.table);
  while (work.length) {
    const n = work.pop()!;
    if (live.has(n)) continue;
    live.add(n);
    for (const b of m.funcs.get(n)?.blocks ?? []) for (const i of b.insts) if (i.op === 'call') work.push(i.name);
  }
  for (const n of [...m.funcs.keys()]) if (!live.has(n)) m.funcs.delete(n);
  for (const n of [...m.imports.keys()]) if (!live.has(n)) m.imports.delete(n);
}

export { isPure, readsMem };
