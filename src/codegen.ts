/**
 * From SSA to WebAssembly instructions, in four steps:
 *
 * 1. Split edges so every phi has a place for its copies.
 * 2. Decide which values stay on WebAssembly's operand stack as part of an expression.
 * 3. Give the remaining values locals, sharing a local between values that are never live together.
 * 4. Rebuild nested blocks, loops and ifs from the control-flow graph.
 */
import { Block, dominators, setTerm, termArgs, writesMem } from './ir.ts';
import type { DomTree, Func, Inst, Module, Ty } from './ir.ts';

/** One WebAssembly instruction: a name and its immediates. */
export interface Wi { op: string; n?: number | bigint; m?: number; list?: number[]; name?: string }
export interface WasmFunc { name: string; params: Ty[]; ret: Ty | null; locals: Ty[]; code: Wi[]; exported: boolean }

/** The entry block must have no predecessors, and an edge carrying phi copies must leave a block with one exit. */
function splitEdges(f: Func): void {
  for (const b of [...f.blocks]) {
    if (b.term.k === 'br') continue; // a switch can have one exit and still has no room for copies
    b.succs = b.succs.map(s => {
      if (!s.phis.length) return s;
      const mid = f.newBlock();
      mid.term = { k: 'br' }; mid.succs = [s]; mid.preds = [b];
      s.preds[s.preds.indexOf(b)] = mid;
      return mid;
    });
  }
}

const isLeaf = (i: Inst): boolean => i.op === 'const' || i.op === 'slot';
/** `a` may not move past `b` */
const conflicts = (a: Inst, b: Inst): boolean => writesMem(a) ? !isQuiet(b) : a.op === 'load' || a.op === 'memsize' ? writesMem(b) : false;
const isQuiet = (i: Inst): boolean => !writesMem(i) && i.op !== 'load' && i.op !== 'memsize';

interface Plan { inTree: Set<Inst>; uses: Map<Inst, number> }

/** A value used once, in its own block, is computed right where it is needed if nothing in between interferes. */
function planTrees(f: Func): Plan {
  const uses = new Map<Inst, number>();
  const user = new Map<Inst, { b: Block; at: Inst | null }>();
  const note = (i: Inst, b: Block, at: Inst | null): void => { uses.set(i, (uses.get(i) ?? 0) + 1); user.set(i, { b, at }); };
  for (const b of f.blocks) {
    for (const i of b.insts) {
      if (i.op === 'phi') i.args.forEach((a, n) => note(a, b.preds[n], null));
      else i.args.forEach(a => note(a, b, i));
    }
    termArgs(b.term).forEach(a => note(a, b, null));
    // A sparse switch becomes a chain of comparisons that reads its value repeatedly, so keep it in a local.
    if (b.term.k === 'switch') note(b.term.v, b, null);
  }
  const inTree = new Set<Inst>();
  for (const b of f.blocks) {
    const root = new Map<Inst, number>(); // where each instruction really runs
    for (let n = b.insts.length - 1; n >= 0; n--) {
      const i = b.insts[n];
      root.set(i, n);
      const u = user.get(i);
      if (isLeaf(i) || i.op === 'phi' || i.op === 'param' || !i.ty || uses.get(i) !== 1 || u!.b !== b) continue;
      const to = u!.at ? root.get(u!.at)! : b.insts.length;
      let ok = true;
      for (let k = n + 1; k < to && ok; k++) ok = !conflicts(i, b.insts[k]);
      if (ok) { inTree.add(i); root.set(i, to); }
    }
  }
  return { inTree, uses };
}

/** Colour the interference graph. Parameters are fixed to locals 0..n-1. */
function assignLocals(f: Func, { inTree, uses }: Plan): { local: Map<Inst, number>; types: Ty[] } {
  const named = (i: Inst): boolean => !isLeaf(i) && !inTree.has(i) && !!i.ty && (i.op === 'param' || (uses.get(i) ?? 0) > 0);
  const leaves = (i: Inst, out: (x: Inst) => void): void => { if (named(i)) out(i); else if (inTree.has(i)) i.args.forEach(a => leaves(a, out)); };
  const blocks = dominators(f).order;
  const liveIn = new Map<Block, Set<Inst>>(blocks.map(b => [b, new Set()]));
  const clash = new Map<Inst, Set<Inst>>();
  const node = (i: Inst): Set<Inst> => { let s = clash.get(i); if (!s) clash.set(i, s = new Set()); return s; };

  const scan = (b: Block, record: boolean): Set<Inst> => {
    const live = new Set<Inst>();
    for (const s of b.succs) {
      for (const i of liveIn.get(s)!) if (!(i.op === 'phi' && i.block === s)) live.add(i);
      const n = s.preds.indexOf(b);
      for (const phi of s.phis) leaves(phi.args[n], x => live.add(x));
    }
    termArgs(b.term).forEach(a => leaves(a, x => live.add(x)));
    const define = (i: Inst): void => {
      live.delete(i);
      if (record) { node(i); for (const o of live) { node(i).add(o); node(o).add(i); } }
    };
    for (let n = b.insts.length - 1; n >= 0; n--) {
      const i = b.insts[n];
      if (i.op === 'phi' || inTree.has(i) || isLeaf(i)) continue;
      if (named(i)) define(i);
      i.args.forEach(a => leaves(a, x => live.add(x)));
    }
    // phis are all written together at the top of the block
    const phis = b.phis.filter(named);
    phis.forEach(p => live.add(p));
    if (record) for (const p of phis) for (const o of live) if (o !== p) { node(p).add(o); node(o).add(p); }
    return live;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const b of [...blocks].reverse()) {
      const s = scan(b, false);
      if (s.size !== liveIn.get(b)!.size) { liveIn.set(b, s); changed = true; }
    }
  }
  blocks.forEach(b => scan(b, true));

  const local = new Map<Inst, number>(), types: Ty[] = [...f.sig.params];
  const friends = new Map<Inst, Inst[]>(); // values joined by a phi would like to share a local
  for (const b of blocks) for (const p of b.phis) for (const a of p.args) if (named(a)) {
    friends.set(p, [...friends.get(p) ?? [], a]); friends.set(a, [...friends.get(a) ?? [], p]);
  }
  for (const b of blocks) for (const i of b.insts) if (i.op === 'param') local.set(i, i.size);
  // parameters all hold a value from the very start
  const params = [...local.keys()];
  params.forEach(a => params.forEach(c => { if (a !== c) node(a).add(c); }));
  for (const b of blocks) for (const i of b.insts) {
    if (!named(i) || local.has(i)) continue;
    const taken = new Set([...node(i)].map(o => local.get(o)));
    let c = (friends.get(i) ?? []).map(o => local.get(o)).find(x => x !== undefined && !taken.has(x));
    if (c === undefined) { c = types.findIndex((t, n) => t === i.ty && !taken.has(n)); if (c < 0) c = types.push(i.ty!) - 1; }
    local.set(i, c);
  }
  return { local, types };
}

type Ctx = { k: 'loop' | 'block'; b: Block } | { k: 'if' };

export function genFunc(f: Func): WasmFunc {
  if (f.entry.preds.length) { // a loop that starts at the first instruction
    const b = f.newBlock();
    f.blocks.unshift(f.blocks.pop()!);
    for (const p of f.blocks[1].phis) throw new Error(`internal: phi %${p.id} in the entry block`);
    const old = f.blocks[1];
    const fixed = old.insts.filter(i => i.op === 'slot' || i.op === 'param' || i.op === 'const');
    old.insts = old.insts.filter(i => !fixed.includes(i));
    fixed.forEach(i => { i.block = b; });
    b.insts = fixed;
    setTerm(b, { k: 'br' }, [old]);
  }
  splitEdges(f);
  const plan = planTrees(f);
  const { local, types } = assignLocals(f, plan);
  const dom: DomTree = dominators(f);
  const code: Wi[] = [];
  const emit = (op: string, x: Partial<Wi> = {}): void => { code.push({ op, ...x }); };

  // ------------------------------------------------------- stack frame
  const at = new Map<Inst, number>();
  let frame = 0;
  for (const i of f.entry.insts) if (i.op === 'slot') { frame = Math.ceil(frame / i.align) * i.align; at.set(i, frame); frame += i.size; }
  frame = Math.ceil(frame / 16) * 16;
  const fp = frame ? types.push('i32') - 1 : -1;
  if (frame) {
    emit('global.get', { n: 0 }); emit('i32.const', { n: frame }); emit('i32.sub');
    emit('local.tee', { n: fp }); emit('global.set', { n: 0 });
  }

  // ------------------------------------------------------- expressions
  const value = (i: Inst): void => {
    if (i.op === 'const') emit(`${i.ty}.const`, { n: i.value });
    else if (i.op === 'slot') {
      emit('local.get', { n: fp });
      if (at.get(i)) { emit('i32.const', { n: at.get(i) }); emit('i32.add'); }
    } else if (local.has(i)) emit('local.get', { n: local.get(i) });
    else compute(i);
  };
  /** Push an address and return the constant offset to use with it. */
  const address = (a: Inst, offset: number): number => {
    if (a.op !== 'slot') { value(a); return offset; }
    emit('local.get', { n: fp });
    return offset + at.get(a)!;
  };
  const compute = (i: Inst): void => {
    switch (i.op) {
      case 'bin': i.args.forEach(value); emit(`${i.args[0].ty}.${i.name}`); break;
      case 'un': value(i.args[0]); emit(`${i.name === 'eqz' ? i.args[0].ty : i.ty}.${i.name}`); break;
      case 'select': value(i.args[1]); value(i.args[2]); value(i.args[0]); emit('select'); break;
      case 'load': {
        const o = address(i.args[0], i.offset), m = i.mem!, full = m.size === (m.ty === 'i64' || m.ty === 'f64' ? 8 : 4);
        emit(`${m.ty}.load${full ? '' : `${m.size * 8}_${m.signed ? 's' : 'u'}`}`, { n: o, m: Math.log2(m.size) });
        break;
      }
      case 'store': {
        const o = address(i.args[0], i.offset), m = i.mem!, full = m.size === (m.ty === 'i64' || m.ty === 'f64' ? 8 : 4);
        value(i.args[1]);
        emit(`${m.ty}.store${full ? '' : m.size * 8}`, { n: o, m: Math.log2(m.size) });
        break;
      }
      case 'copy': i.args.forEach(value); emit('memory.copy'); break;
      case 'fill': i.args.forEach(value); emit('memory.fill'); break;
      case 'call': i.args.forEach(value); emit('call', { name: i.name }); break;
      case 'icall': i.args.slice(1).forEach(value); value(i.args[0]); emit('call_indirect', { name: sigKey(i.sig!.params, i.sig!.ret) }); break;
      case 'memsize': emit('memory.size'); break;
      case 'memgrow': value(i.args[0]); emit('memory.grow'); break;
      default: throw new Error(`internal: cannot compute ${i.op}`);
    }
  };
  const body = (b: Block): void => {
    for (const i of b.insts) {
      if (i.op === 'phi' || i.op === 'param' || isLeaf(i) || plan.inTree.has(i)) continue;
      if (i.ty && !local.has(i)) { if (writesMem(i)) { compute(i); emit('drop'); } continue; }
      compute(i);
      if (i.ty) emit('local.set', { n: local.get(i) });
    }
  };
  /** Push every incoming value first and only then assign, so the copies behave as if simultaneous. */
  const phiCopies = (from: Block, to: Block): void => {
    const n = to.preds.indexOf(from);
    const todo = to.phis.filter(p => local.has(p) && !(local.get(p.args[n]) === local.get(p)));
    todo.forEach(p => value(p.args[n]));
    todo.reverse().forEach(p => emit('local.set', { n: local.get(p) }));
  };

  // ------------------------------------------------- structured control flow
  // Ramsey, "Beyond Relooper" (ICFP 2022). A block with several forward predecessors is placed after a
  // wasm `block` that its predecessors break out of; a loop header opens a `loop`.
  const num = (b: Block): number => dom.num.get(b)!;
  const isLoop = (b: Block): boolean => b.preds.some(p => num(p) >= num(b));
  const isMerge = (b: Block): boolean => b.preds.filter(p => num(p) < num(b)).length > 1 || b.preds.some(p => p.term.k === 'switch');
  const ctx: Ctx[] = [];
  const depth = (b: Block): number => {
    for (let i = ctx.length - 1; i >= 0; i--) { const c = ctx[i]; if (c.k !== 'if' && c.b === b) return ctx.length - 1 - i; }
    throw new Error('internal: control flow is not reducible');
  };
  const isLabel = (from: Block, to: Block): boolean => num(to) <= num(from) || isMerge(to);

  const tree = (b: Block): void => {
    const merges = dom.kids.get(b)!.filter(isMerge).sort((x, y) => num(y) - num(x));
    if (isLoop(b)) {
      emit('loop'); ctx.push({ k: 'loop', b });
      within(b, merges);
      ctx.pop(); emit('end');
    } else within(b, merges);
  };
  const within = (b: Block, merges: Block[]): void => {
    if (merges.length) {
      const [last, ...rest] = merges;
      emit('block'); ctx.push({ k: 'block', b: last });
      within(b, rest);
      ctx.pop(); emit('end');
      tree(last);
      return;
    }
    body(b);
    const t = b.term, s = b.succs;
    switch (t.k) {
      case 'br': phiCopies(b, s[0]); go(b, s[0]); break;
      case 'if':
        value(t.c);
        if (isLabel(b, s[0])) { emit('br_if', { n: depth(s[0]) }); go(b, s[1]); }
        else if (isLabel(b, s[1])) { emit('i32.eqz'); emit('br_if', { n: depth(s[1]) }); go(b, s[0]); }
        else {
          emit('if'); ctx.push({ k: 'if' });
          go(b, s[0]);
          emit('else');
          go(b, s[1]);
          ctx.pop(); emit('end');
        }
        break;
      case 'switch': {
        const lo = Math.min(...t.cases), hi = Math.max(...t.cases), dflt = depth(s[s.length - 1]);
        if (t.cases.length && hi - lo < Math.max(16, t.cases.length * 8)) { // dense enough for a jump table
          value(t.v);
          if (lo) { emit('i32.const', { n: lo }); emit('i32.sub'); }
          const list = Array.from({ length: hi - lo + 1 }, (_, i) => { const c = t.cases.indexOf(lo + i); return c < 0 ? dflt : depth(s[c]); });
          emit('br_table', { list, n: dflt });
        } else {
          t.cases.forEach((c, i) => { value(t.v); emit('i32.const', { n: c }); emit('i32.eq'); emit('br_if', { n: depth(s[i]) }); });
          emit('br', { n: dflt });
        }
        break;
      }
      case 'ret':
        if (t.v) value(t.v);
        if (frame) { emit('local.get', { n: fp }); emit('i32.const', { n: frame }); emit('i32.add'); emit('global.set', { n: 0 }); }
        emit('return');
        break;
      case 'unreachable': emit('unreachable'); break;
    }
  };
  const go = (from: Block, to: Block): void => { if (isLabel(from, to)) emit('br', { n: depth(to) }); else tree(to); };

  tree(f.entry);
  if (f.sig.ret) emit('unreachable');
  return { name: f.name, params: f.sig.params, ret: f.sig.ret, locals: types.slice(f.sig.params.length), code: peephole(code), exported: f.exported };
}

function peephole(code: Wi[]): Wi[] {
  const out: Wi[] = [];
  for (const w of code) {
    const prev = out[out.length - 1];
    if (w.op === 'local.get' && prev?.op === 'local.set' && prev.n === w.n) { prev.op = 'local.tee'; continue; }
    if (prev?.op === 'i32.eqz' && w.op === 'br_if') {
      const cmp = out[out.length - 2], inv = cmp && /^(i32|i64)\.(eq|ne|lt|gt|le|ge)(_[su])?$/.exec(cmp.op);
      if (inv) { out.pop(); cmp.op = `${inv[1]}.${{ eq: 'ne', ne: 'eq', lt: 'ge', ge: 'lt', gt: 'le', le: 'gt' }[inv[2]]}${inv[3] ?? ''}`; }
    }
    out.push(w);
  }
  // A branch to the end of the enclosing blocks is a no-op when nothing but `end`s lies in between.
  const open: string[] = [], closes = new Map<number, string>();
  out.forEach((w, i) => { if (w.op === 'block' || w.op === 'loop' || w.op === 'if') open.push(w.op); else if (w.op === 'end') closes.set(i, open.pop()!); });
  return out.filter((w, i) => {
    if (w.op !== 'br') return true;
    const d = Number(w.n);
    for (let k = 0; k <= d; k++) if (out[i + 1 + k]?.op !== 'end') return true;
    return closes.get(i + 1 + d) === 'loop';
  }).filter((w, i, all) => !(w.op === 'else' && all[i + 1]?.op === 'end'));
}

export const sigKey = (params: Ty[], ret: Ty | null): string => `${params.join(' ')} -> ${ret ?? ''}`;

export function generate(m: Module): WasmFunc[] {
  return [...m.funcs.values()].map(genFunc);
}
