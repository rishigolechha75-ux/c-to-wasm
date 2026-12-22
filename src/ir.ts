/**
 * Intermediate representation: a control-flow graph of basic blocks in SSA form.
 *
 * Local variables start out as `slot`s (stack memory) with loads and stores. The mem2reg pass
 * turns the ones whose address is never taken into SSA values with phis.
 */
export type Ty = 'i32' | 'i64' | 'f32' | 'f64';

export type Op =
  | 'const' | 'param' | 'phi' | 'slot'
  | 'bin' | 'un' | 'select'
  | 'load' | 'store' | 'copy' | 'fill'
  | 'call' | 'icall' | 'memsize' | 'memgrow';

/** How a value sits in memory. `size` can be smaller than the value type for char and short. */
export interface Mem { ty: Ty; size: number; signed: boolean }

export class Inst {
  id: number;
  op: Op;
  ty: Ty | null;
  args: Inst[];
  block!: Block;
  /** bin/un: WebAssembly operator name without its type prefix; call: callee name */
  name = '';
  /** const */
  value: number | bigint = 0;
  /** load, store */
  mem: Mem | null = null;
  offset = 0;
  /** slot size and alignment, or parameter index in `size` */
  size = 0;
  align = 1;
  /** icall */
  sig: Sig | null = null;
  /** address arithmetic that C guarantees stays inside one object, so it cannot wrap around */
  noWrap = false;
  constructor(id: number, op: Op, ty: Ty | null, args: Inst[] = []) {
    this.id = id; this.op = op; this.ty = ty; this.args = args;
  }
}

export interface Sig { params: Ty[]; ret: Ty | null }

export type Term =
  | { k: 'br' } | { k: 'if'; c: Inst } | { k: 'ret'; v: Inst | null } | { k: 'unreachable' }
  /** targets are succs[i] for cases[i]; the last successor is the default */
  | { k: 'switch'; v: Inst; cases: number[] };

export class Block {
  id: number;
  insts: Inst[] = [];
  term: Term = { k: 'unreachable' };
  succs: Block[] = [];
  /** one entry per incoming edge; phi arguments follow the same order */
  preds: Block[] = [];
  constructor(id: number) { this.id = id; }
  get phis(): Inst[] { return this.insts.filter(i => i.op === 'phi'); }
}

export class Func {
  name: string;
  sig: Sig;
  blocks: Block[] = [];
  exported = false;
  private nextInst = 0;
  private nextBlock = 0;
  constructor(name: string, sig: Sig) { this.name = name; this.sig = sig; }
  get entry(): Block { return this.blocks[0]; }
  newBlock(): Block { const b = new Block(this.nextBlock++); this.blocks.push(b); return b; }
  inst(op: Op, ty: Ty | null, args: Inst[] = []): Inst { return new Inst(this.nextInst++, op, ty, args); }
}

export interface Import { name: string; sig: Sig }
export interface Module {
  funcs: Map<string, Func>;
  imports: Map<string, Import>;
  /** functions whose address is taken; index in the table is position + 1, so 0 stays a null pointer */
  table: string[];
  data: { at: number; bytes: Uint8Array }[];
  stackSize: number;
  heapBase: number;
}

export function setTerm(b: Block, term: Term, succs: Block[] = []): void {
  b.term = term;
  b.succs = succs;
  for (const s of succs) s.preds.push(b);
}

/** Remove one incoming edge from `to`, dropping the matching phi argument. */
export function removeEdge(from: Block, to: Block): void {
  const i = to.preds.indexOf(from);
  if (i < 0) throw new Error('internal: missing edge');
  to.preds.splice(i, 1);
  for (const phi of to.phis) phi.args.splice(i, 1);
}

export function termArgs(t: Term): Inst[] {
  return t.k === 'if' ? [t.c] : t.k === 'switch' ? [t.v] : t.k === 'ret' && t.v ? [t.v] : [];
}

export function mapTermArgs(t: Term, f: (i: Inst) => Inst): void {
  if (t.k === 'if') t.c = f(t.c);
  else if (t.k === 'switch') t.v = f(t.v);
  else if (t.k === 'ret' && t.v) t.v = f(t.v);
}

export const isPure = (i: Inst): boolean =>
  i.op === 'bin' || i.op === 'un' || i.op === 'select' || i.op === 'const' || i.op === 'slot' || i.op === 'param' || i.op === 'phi';
export const readsMem = (i: Inst): boolean => i.op === 'load' || i.op === 'copy' || i.op === 'call' || i.op === 'icall' || i.op === 'memsize';
export const writesMem = (i: Inst): boolean =>
  i.op === 'store' || i.op === 'copy' || i.op === 'fill' || i.op === 'call' || i.op === 'icall' || i.op === 'memgrow';

/** Reverse postorder of the reachable blocks. */
export function rpo(f: Func): Block[] {
  const seen = new Set<Block>([f.entry]), out: Block[] = [];
  const stack: { b: Block; i: number }[] = [{ b: f.entry, i: 0 }];
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (top.i < top.b.succs.length) {
      const s = top.b.succs[top.i++];
      if (!seen.has(s)) { seen.add(s); stack.push({ b: s, i: 0 }); }
    } else { out.push(top.b); stack.pop(); }
  }
  return out.reverse();
}

export interface DomTree { order: Block[]; num: Map<Block, number>; idom: Map<Block, Block>; kids: Map<Block, Block[]>; dominates(a: Block, b: Block): boolean }

/** Dominator tree (Cooper, Harvey and Kennedy, "A Simple, Fast Dominance Algorithm"). */
export function dominators(f: Func): DomTree {
  const order = rpo(f);
  const num = new Map(order.map((b, i) => [b, i]));
  const idom = new Map<Block, Block>([[f.entry, f.entry]]);
  const meet = (a: Block, b: Block): Block => {
    while (a !== b) {
      while (num.get(a)! > num.get(b)!) a = idom.get(a)!;
      while (num.get(b)! > num.get(a)!) b = idom.get(b)!;
    }
    return a;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const b of order.slice(1)) {
      let d: Block | undefined;
      for (const p of b.preds) if (idom.has(p)) d = d ? meet(d, p) : p;
      if (idom.get(b) !== d) { idom.set(b, d!); changed = true; }
    }
  }
  const kids = new Map<Block, Block[]>(order.map(b => [b, []]));
  for (const b of order.slice(1)) kids.get(idom.get(b)!)!.push(b);
  const tin = new Map<Block, number>(), tout = new Map<Block, number>();
  let clock = 0;
  const walk = (b: Block): void => { tin.set(b, clock++); kids.get(b)!.forEach(walk); tout.set(b, clock++); };
  walk(f.entry);
  return { order, num, idom, kids, dominates: (a, b) => tin.get(a)! <= tin.get(b)! && tout.get(b)! <= tout.get(a)! };
}

export function showInst(i: Inst): string {
  const a = i.args.map(x => x.op === 'const' ? String(x.value) : '%' + x.id).join(', ');
  const lhs = i.ty ? `%${i.id} = ` : '';
  const at = i.offset ? ` + ${i.offset}` : '';
  const width = i.mem && (i.mem.size < 4 || (i.mem.ty === 'i64' && i.mem.size < 8)) ? i.mem.size * 8 + (i.mem.signed ? '_s' : '_u') : '';
  switch (i.op) {
    case 'const': return `${lhs}${i.ty}.const ${i.value}`;
    case 'param': return `${lhs}param ${i.size}`;
    case 'slot': return `${lhs}slot ${i.size} bytes`;
    case 'phi': return `${lhs}phi ${i.args.map((x, n) => `b${i.block.preds[n]?.id}: ${x.op === 'const' ? x.value : '%' + x.id}`).join(', ')}`;
    case 'bin': case 'un': return `${lhs}${i.args[0].ty}.${i.name} ${a}`;
    case 'load': return `${lhs}${i.ty}.load${width} [${a}${at}]`;
    case 'store': return `${i.mem!.ty}.store${width && i.mem!.size * 8} [${i.args[0].op === 'const' ? i.args[0].value : '%' + i.args[0].id}${at}], ${i.args[1].op === 'const' ? i.args[1].value : '%' + i.args[1].id}`;
    case 'call': return `${lhs}call ${i.name}(${a})`;
    case 'icall': return `${lhs}call [${a.split(', ')[0]}](${a.split(', ').slice(1).join(', ')})`;
    default: return `${lhs}${i.op} ${a}`;
  }
}

export function showFunc(f: Func): string {
  const ref = (i: Inst): string => i.op === 'const' ? String(i.value) : '%' + i.id;
  const out = [`func ${f.name}(${f.sig.params.join(', ')})${f.sig.ret ? ' -> ' + f.sig.ret : ''}`];
  for (const b of rpo(f)) {
    out.push(`b${b.id}:${b.preds.length ? '    ; from ' + b.preds.map(p => 'b' + p.id).join(', ') : ''}`);
    for (const i of b.insts) if (i.op !== 'const') out.push('  ' + showInst(i));
    const s = b.succs.map(x => 'b' + x.id), t = b.term;
    out.push('  ' + (t.k === 'br' ? `br ${s[0]}` : t.k === 'if' ? `br_if ${ref(t.c)}, ${s[0]}, ${s[1]}`
      : t.k === 'ret' ? `ret${t.v ? ' ' + ref(t.v) : ''}`
      : t.k === 'switch' ? `switch ${ref(t.v)} [${t.cases.map((c, n) => `${c}: ${s[n]}`).join(', ')}, default: ${s[s.length - 1]}]` : 'unreachable'));
  }
  return out.join('\n');
}

/** Check the invariants every pass must keep. Used by the tests after each pass. */
export function verify(f: Func): void {
  const bad = (m: string): never => { throw new Error(`internal: invalid IR in ${f.name}: ${m}`); };
  const dom = dominators(f);
  const live = new Set(dom.order);
  const pos = new Map<Inst, number>();
  for (const b of dom.order) {
    for (const p of b.preds) if (!live.has(p)) bad(`b${b.id} has unreachable predecessor b${p.id}`);
    for (const s of b.succs) if (s.preds.filter(p => p === b).length !== b.succs.filter(x => x === s).length) bad(`edge b${b.id} -> b${s.id} is not mirrored`);
    b.insts.forEach((i, n) => { if (i.block !== b) bad(`%${i.id} has the wrong block`); if (pos.has(i)) bad(`%${i.id} appears twice`); pos.set(i, n); });
  }
  const use = (i: Inst, b: Block, at: number, what: string): void => {
    if (!pos.has(i)) bad(`${what} uses %${i.id} (${i.op}), which is not in the function`);
    if (i.block === b ? pos.get(i)! >= at : !dom.dominates(i.block, b)) bad(`${what} uses %${i.id} before it is defined`);
  };
  for (const b of dom.order) {
    let body = false;
    b.insts.forEach((i, n) => {
      if (i.op === 'phi') {
        if (body) bad(`phi %${i.id} is not at the top of its block`);
        if (i.args.length !== b.preds.length) bad(`phi %${i.id} has ${i.args.length} inputs for ${b.preds.length} predecessors`);
        i.args.forEach((a, k) => { use(a, b.preds[k], Infinity, `phi %${i.id}`); if (a.ty !== i.ty) bad(`phi %${i.id} mixes types`); });
      } else { if (i.op !== 'const') body = true; i.args.forEach(a => use(a, b, n, `%${i.id}`)); }
      if (i.op === 'bin' && i.args[0].ty !== i.args[1].ty) bad(`%${i.id} ${i.name} mixes ${i.args[0].ty} and ${i.args[1].ty}`);
    });
    for (const a of termArgs(b.term)) use(a, b, Infinity, `end of b${b.id}`);
    const t = b.term;
    if ((t.k === 'if' && t.c.ty !== 'i32') || (t.k === 'switch' && t.v.ty !== 'i32')) bad(`b${b.id} branches on a value that is not i32`);
    if (t.k === 'ret' && (t.v?.ty ?? null) !== f.sig.ret) bad(`b${b.id} returns the wrong type`);
  }
}
