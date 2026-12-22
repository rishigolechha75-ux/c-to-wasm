/** Type checking and translation of the syntax tree into IR. */
import type { Expr, FuncDef, Pos, Program, Stmt, VarDecl } from './ast.ts';
import { Block, Func, setTerm } from './ir.ts';
import type { Inst, Mem, Module, Sig, Ty } from './ir.ts';
import { evalConst } from './parser.ts';
import * as T from './types.ts';
import type { CType, FuncType, StructType } from './types.ts';
import { CompileError, showType, sizeOf } from './types.ts';

/** A typed value. For structs and arrays `v` is the address. */
interface Val { v: Inst; t: CType }
interface LVal { addr: Inst; off: number; t: CType }
type Sym =
  | { k: 'local'; slot: Inst; t: CType }
  | { k: 'global'; at: number; t: CType }
  | { k: 'func'; name: string; t: FuncType };

export const STACK_SIZE = 1 << 20;

/** Operators that map straight to one WebAssembly instruction. */
const MATH1: Record<string, string> = { sqrt: 'sqrt', fabs: 'abs', floor: 'floor', ceil: 'ceil', trunc: 'trunc' };

export const wasmTy = (t: CType): Ty => {
  if (t.k === 'int') return t.size === 8 ? 'i64' : 'i32';
  if (t.k === 'float') return t.size === 4 ? 'f32' : 'f64';
  return 'i32';
};
const memOf = (t: CType): Mem => ({ ty: wasmTy(t), size: t.k === 'int' || t.k === 'float' ? t.size : 4, signed: t.k === 'int' && t.signed });

function sigOf(t: FuncType): Sig {
  const params = t.params.map(wasmTy);
  if (t.variadic) params.push('i32');
  if (t.ret.k === 'struct') return { params: ['i32', ...params], ret: null };
  return { params, ret: t.ret.k === 'void' ? null : wasmTy(t.ret) };
}

export function lower(prog: Program, isHost: (name: string) => boolean): Module {
  const fail = (msg: string, pos: Pos): never => { throw new CompileError(msg, pos); };
  const mod: Module = { funcs: new Map(), imports: new Map(), table: [], data: [], stackSize: STACK_SIZE, heapBase: 0 };
  let top = STACK_SIZE;
  const globals = new Map<string, Sym>();
  const strings = new Map<string, number>();
  const defined = new Set(prog.funcs.map(f => f.name));
  const scopes: Map<string, Sym>[] = [globals];

  const alloc = (size: number, align: number): number => { const at = T.alignUp(top, align); top = at + size; return at; };
  const stringAt = (bytes: number[]): number => {
    const key = bytes.join();
    let at = strings.get(key);
    if (at === undefined) {
      at = alloc(bytes.length + 1, 1);
      strings.set(key, at);
      mod.data.push({ at, bytes: Uint8Array.from([...bytes, 0]) });
    }
    return at;
  };
  const tableIndex = (name: string): number => {
    let i = mod.table.indexOf(name);
    if (i < 0) i = mod.table.push(name) - 1;
    return i + 1;
  };
  const lookup = (name: string): Sym | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) { const s = scopes[i].get(name); if (s) return s; }
  };

  // --------------------------------------------------------- function state
  let f!: Func, cur!: Block, retType!: CType, sret: Inst | null = null;
  let breaks: Block[] = [], continues: Block[] = [];
  let switches: { cases: Map<number | bigint, Block>; dflt: Block | null; t: CType }[] = [];

  const push = (i: Inst): Inst => { i.block = cur; cur.insts.push(i); return i; };
  const konst = (ty: Ty, value: number | bigint): Inst => {
    const i = f.inst('const', ty);
    i.value = ty === 'i64' ? BigInt.asIntN(64, BigInt(value)) : ty === 'i32' ? Number(BigInt.asIntN(32, BigInt(value)))
      : ty === 'f32' ? Math.fround(Number(value)) : Number(value);
    return push(i);
  };
  const i32 = (n: number): Inst => konst('i32', n);
  const COMPARE = /^(eq|ne|lt|gt|le|ge)/;
  const bin = (name: string, a: Inst, b: Inst): Inst => {
    const i = f.inst('bin', COMPARE.test(name) ? 'i32' : a.ty, [a, b]);
    i.name = name;
    return push(i);
  };
  const un = (name: string, ty: Ty, a: Inst): Inst => { const i = f.inst('un', ty, [a]); i.name = name; return push(i); };
  const addPtr = (p: Inst, d: Inst): Inst => { const i = bin('add', p, d); i.noWrap = true; return i; };
  const newSlot = (size: number, align: number): Inst => {
    const i = f.inst('slot', 'i32');
    i.size = Math.max(size, 1); i.align = align; i.block = f.entry;
    f.entry.insts.unshift(i); // every slot is allocated once, on entry
    return i;
  };
  const startBlock = (b: Block): void => { cur = b; };
  const jump = (to: Block): void => setTerm(cur, { k: 'br' }, [to]);
  const branch = (c: Inst, a: Block, b: Block): void => setTerm(cur, { k: 'if', c }, [a, b]);
  const addrOf = (l: LVal): Inst => l.off ? addPtr(l.addr, i32(l.off)) : l.addr;

  function load(l: LVal): Val {
    if (l.t.k === 'struct') return { v: addrOf(l), t: l.t };
    if (l.t.k === 'array') return { v: addrOf(l), t: T.ptrTo(l.t.of) };
    const mem = memOf(l.t), i = f.inst('load', mem.ty, [l.addr]);
    i.mem = mem; i.offset = l.off;
    return { v: push(i), t: l.t };
  }
  function store(l: LVal, v: Inst): void {
    if (l.t.k === 'struct') { push(f.inst('copy', null, [addrOf(l), v, i32(l.t.size)])); return; }
    const i = f.inst('store', null, [l.addr, v]);
    i.mem = memOf(l.t); i.offset = l.off;
    push(i);
  }

  // ------------------------------------------------------------ conversions
  /** char and short values live in i32 already extended, so narrowing has to re-extend. */
  function convert(x: Val, to: CType, pos: Pos, explicit = false): Inst {
    const from = x.t;
    if (to.k === 'void') return x.v;
    if (T.sameType(from, to)) return x.v;
    if (from.k === 'struct' || to.k === 'struct' || from.k === 'void' || !T.isScalar(to)) {
      return fail(`cannot convert '${showType(from)}' to '${showType(to)}'`, pos);
    }
    if (from.k === 'ptr' && to.k === 'ptr') {
      if (!explicit && from.to.k !== 'void' && to.to.k !== 'void' && !T.sameType(from.to, to.to) && !(from.to.k === 'int' && to.to.k === 'int' && from.to.size === to.to.size)) {
        fail(`incompatible pointer types: '${showType(from)}' to '${showType(to)}' (add a cast)`, pos);
      }
      return x.v;
    }
    if ((from.k === 'ptr' && to.k === 'float') || (from.k === 'float' && to.k === 'ptr')) fail('cannot convert between pointers and floating point', pos);
    if (!explicit && from.k === 'int' && to.k === 'ptr' && !(x.v.op === 'const' && BigInt(x.v.value) === 0n)) {
      fail(`cannot convert '${showType(from)}' to '${showType(to)}' without a cast`, pos);
    }
    if (!explicit && from.k === 'ptr' && to.k === 'int') fail(`cannot convert '${showType(from)}' to '${showType(to)}' without a cast`, pos);
    if (to.k === 'float') {
      if (from.k === 'float') return un(to.size === 4 ? 'demote_f64' : 'promote_f32', wasmTy(to), x.v);
      return un(`convert_${wasmTy(from)}_${(from as T.IntType).signed ? 's' : 'u'}`, wasmTy(to), x.v);
    }
    const size = to.k === 'int' ? to.size : 4, signed = to.k === 'int' && to.signed;
    if (from.k === 'float') {
      const wide = un(`trunc_sat_${wasmTy(from)}_${signed || size < 4 ? 's' : 'u'}`, wasmTy(to), x.v);
      return size < 4 ? narrow(wide, size, signed) : wide;
    }
    const fromSize = from.k === 'int' ? from.size : 4, fromSigned = from.k === 'int' && from.signed;
    if (size === 8) return fromSize === 8 ? x.v : un(fromSigned ? 'extend_i32_s' : 'extend_i32_u', 'i64', x.v);
    const v = fromSize === 8 ? un('wrap_i64', 'i32', x.v) : x.v;
    if (size === 4) return v;
    if (fromSize < size && (!fromSigned || signed)) return v; // already fits
    return narrow(v, size, signed);
  }
  function narrow(v: Inst, size: number, signed: boolean): Inst {
    if (!signed) return bin('and', v, i32(size === 1 ? 255 : 65535));
    return un(size === 1 ? 'extend8_s' : 'extend16_s', 'i32', v);
  }

  const promote = (t: CType): CType => t.k === 'int' && t.size < 4 ? T.INT : t;
  function commonType(a: CType, b: CType): CType {
    if (a.k === 'float' || b.k === 'float') {
      return (a.k === 'float' && a.size === 8) || (b.k === 'float' && b.size === 8) ? T.DOUBLE : T.FLOAT;
    }
    const x = promote(a) as T.IntType, y = promote(b) as T.IntType;
    if (x.size !== y.size) return x.size > y.size ? x : y; // the wider type can hold every value of the narrower
    return x.signed ? y : x;
  }

  /** Turn a scalar into an i32 that is non-zero when the C value is true. */
  function truth(x: Val, pos: Pos): Inst {
    if (!T.isScalar(x.t)) fail(`'${showType(x.t)}' cannot be used as a condition`, pos);
    const ty = wasmTy(x.t);
    return ty === 'i32' ? x.v : bin('ne', x.v, konst(ty, 0));
  }

  // ------------------------------------------------------------ expressions
  function lvalue(e: Expr): LVal {
    switch (e.k) {
      case 'id': {
        const s = lookup(e.name) ?? fail(`'${e.name}' is not declared`, e);
        if (s.k === 'func') return fail(`'${e.name}' is a function`, e);
        return s.k === 'local' ? { addr: s.slot, off: 0, t: s.t } : { addr: i32(s.at), off: 0, t: s.t };
      }
      case 'un':
        if (e.op === '*') {
          const p = rvalue(e.e);
          if (p.t.k !== 'ptr') return fail(`cannot dereference '${showType(p.t)}'`, e);
          if (p.t.to.k === 'void') fail("cannot dereference 'void *'", e);
          return { addr: p.v, off: 0, t: p.t.to };
        }
        break;
      case 'index': {
        const a = rvalue(e.a), b = rvalue(e.i);
        const [p, i] = a.t.k === 'ptr' ? [a, b] : [b, a];
        if (p.t.k !== 'ptr' || i.t.k !== 'int') return fail(`cannot index '${showType(a.t)}' with '${showType(b.t)}'`, e);
        return { addr: offsetPtr(p, i, 1, e).v, off: 0, t: p.t.to };
      }
      case 'member': {
        let base: LVal;
        if (e.arrow) {
          const p = rvalue(e.e);
          if (p.t.k !== 'ptr' || p.t.to.k !== 'struct') return fail(`'->' needs a pointer to a struct, not '${showType(p.t)}'`, e);
          base = { addr: p.v, off: 0, t: p.t.to };
        } else if (isLvalue(e.e)) base = lvalue(e.e);
        else { const s = rvalue(e.e); base = { addr: s.v, off: 0, t: s.t }; }
        if (base.t.k !== 'struct') return fail(`'.${e.name}' needs a struct, not '${showType(base.t)}'`, e);
        const st: StructType = base.t;
        if (!st.fields) return fail(`${showType(st)} is not defined`, e);
        const m = st.fields.find(x => x.name === e.name) ?? fail(`${showType(st)} has no field '${e.name}'`, e);
        return { addr: base.addr, off: base.off + m.offset, t: m.type };
      }
      case 'str': return { addr: i32(stringAt(e.bytes)), off: 0, t: { k: 'array', of: T.CHAR, len: e.bytes.length + 1 } };
    }
    return fail('this expression cannot be assigned to or have its address taken', e);
  }
  const isLvalue = (e: Expr): boolean =>
    e.k === 'id' || e.k === 'index' || e.k === 'str' || (e.k === 'un' && e.op === '*') || (e.k === 'member' && (e.arrow || isLvalue(e.e)));

  function offsetPtr(p: Val, i: Val, sign: 1 | -1, pos: Pos): Val {
    const to = (p.t as { to: CType }).to;
    if (to.k === 'struct' && !to.fields) fail(`${showType(to)} is not defined`, pos);
    let d = convert(i, T.INT, pos);
    const size = sizeOf(to);
    if (size !== 1) d = bin('mul', d, i32(size));
    if (sign < 0) d = bin('sub', i32(0), d);
    return { v: addPtr(p.v, d), t: p.t };
  }

  function rvalue(e: Expr): Val {
    switch (e.k) {
      case 'num': return { v: konst(wasmTy(e.type), e.value), t: e.type };
      case 'id': {
        const s = lookup(e.name);
        if (s?.k === 'func') { need(s.name, s.t, e); return { v: i32(tableIndex(s.name)), t: T.ptrTo(s.t) }; }
        return load(lvalue(e));
      }
      case 'str': case 'index': return load(lvalue(e));
      case 'member': return load(lvalue(e));
      case 'cast': {
        const x = rvalue(e.e);
        return { v: convert(x, e.type, e, true), t: e.type };
      }
      case 'sizeof': {
        const t = e.type ?? typeOf(e.e!);
        if (t.k === 'struct' && !t.fields) fail(`${showType(t)} is not defined`, e);
        return { v: konst('i64', sizeOf(t)), t: T.ULONG };
      }
      case 'un': return unary(e);
      case 'inc': {
        const l = lvalue(e.e), old = load(l);
        if (!T.isScalar(l.t)) fail(`cannot change '${showType(l.t)}' with ${e.op}${e.op}`, e);
        const one: Val = { v: i32(1), t: T.INT };
        const next = arith(e.op, old, one, e);
        const v = convert(next, l.t, e);
        store(l, v);
        return { v: e.prefix ? v : old.v, t: l.t };
      }
      case 'assign': {
        const l = lvalue(e.a);
        if (l.t.k === 'array') fail('an array cannot be assigned to', e);
        let x = rvalue(e.b);
        if (e.op) x = arith(e.op, load(l), x, e);
        if (l.t.k === 'struct' && x.t !== l.t) fail(`cannot assign '${showType(x.t)}' to '${showType(l.t)}'`, e);
        const v = convert(x, l.t, e);
        store(l, v);
        return { v, t: l.t };
      }
      case 'bin': {
        if (e.op === ',') { rvalue(e.a); return rvalue(e.b); }
        if (e.op === '&&' || e.op === '||') return logical(e);
        const a = rvalue(e.a), b = rvalue(e.b);
        return arith(e.op, a, b, e);
      }
      case 'cond': return ternary(e);
      case 'call': return call(e);
      case 'init': return fail('{ } is only allowed in a declaration', e);
    }
  }

  function typeOf(e: Expr): CType {
    if (e.k === 'str') return { k: 'array', of: T.CHAR, len: e.bytes.length + 1 };
    // Lower into a block that is thrown away, so that sizeof has no side effects.
    const save = cur, data = mod.data.length;
    cur = new Block(-1);
    const probe = isLvalue(e) && !(e.k === 'id' && lookup(e.name)?.k === 'func') ? lvalue(e).t : rvalue(e).t;
    cur = save;
    if (mod.data.length < data) throw new Error('internal: data shrank');
    return probe;
  }

  function unary(e: Expr & { k: 'un' }): Val {
    if (e.op === '*') {
      const p = rvalue(e.e);
      if (p.t.k === 'ptr' && p.t.to.k === 'func') return p; // *f and f are the same function
      if (p.t.k !== 'ptr') return fail(`cannot dereference '${showType(p.t)}'`, e);
      if (p.t.to.k === 'void') fail("cannot dereference 'void *'", e);
      return load({ addr: p.v, off: 0, t: p.t.to });
    }
    if (e.op === '&') {
      if (e.e.k === 'id' && lookup(e.e.name)?.k === 'func') return rvalue(e.e);
      const l = lvalue(e.e);
      return { v: addrOf(l), t: T.ptrTo(l.t) };
    }
    const x = rvalue(e.e);
    if (e.op === '!') {
      const c = truth(x, e);
      return { v: un('eqz', 'i32', c), t: T.INT };
    }
    if (!T.isArith(x.t) || (e.op === '~' && x.t.k !== 'int')) fail(`'${e.op}' cannot be applied to '${showType(x.t)}'`, e);
    const t = promote(x.t), v = convert(x, t, e), ty = wasmTy(t);
    if (e.op === '+') return { v, t };
    if (e.op === '~') return { v: bin('xor', v, konst(ty, -1)), t };
    return { v: t.k === 'float' ? un('neg', ty, v) : bin('sub', konst(ty, 0), v), t };
  }

  function arith(op: string, a: Val, b: Val, pos: Pos): Val {
    const cmp = { '==': 'eq', '!=': 'ne', '<': 'lt', '>': 'gt', '<=': 'le', '>=': 'ge' }[op];
    const bad = (): never => fail(`'${op}' cannot be applied to '${showType(a.t)}' and '${showType(b.t)}'`, pos);
    if (a.t.k === 'ptr' || b.t.k === 'ptr') {
      if (op === '+' && a.t.k === 'ptr' && b.t.k === 'int') return offsetPtr(a, b, 1, pos);
      if (op === '+' && b.t.k === 'ptr' && a.t.k === 'int') return offsetPtr(b, a, 1, pos);
      if (op === '-' && a.t.k === 'ptr' && b.t.k === 'int') return offsetPtr(a, b, -1, pos);
      if (op === '-' && a.t.k === 'ptr' && b.t.k === 'ptr') {
        if (!T.sameType(a.t.to, b.t.to)) bad();
        const d = bin('sub', a.v, b.v), size = sizeOf(a.t.to);
        return { v: un('extend_i32_s', 'i64', size === 1 ? d : bin('div_s', d, i32(size))), t: T.LONG };
      }
      if (!cmp) return bad();
      const t = a.t.k === 'ptr' ? a.t : b.t;
      return { v: bin(cmp === 'eq' || cmp === 'ne' ? cmp : cmp + '_u', convert(a, t, pos), convert(b, t, pos)), t: T.INT };
    }
    if (!T.isArith(a.t) || !T.isArith(b.t)) return bad();
    if (op === '<<' || op === '>>') {
      if (a.t.k !== 'int' || b.t.k !== 'int') return bad();
      const t = promote(a.t) as T.IntType;
      const v = convert(a, t, pos), n = convert(b, t, pos, true);
      return { v: bin(op === '<<' ? 'shl' : t.signed ? 'shr_s' : 'shr_u', v, n), t };
    }
    const t = commonType(a.t, b.t);
    const x = convert(a, t, pos), y = convert(b, t, pos);
    const sfx = t.k === 'int' ? (t.signed ? '_s' : '_u') : '';
    if (cmp) return { v: bin(cmp === 'eq' || cmp === 'ne' ? cmp : cmp + sfx, x, y), t: T.INT };
    const name = { '+': 'add', '-': 'sub', '*': 'mul', '/': 'div' + sfx, '%': 'rem' + sfx, '&': 'and', '|': 'or', '^': 'xor' }[op]!;
    if (t.k === 'float' && '%&|^'.includes(op)) bad();
    return { v: bin(name, x, y), t };
  }

  /** Branch on a condition, short-circuiting && and || without making a 0/1 value first. */
  function condition(e: Expr, yes: Block, no: Block): void {
    if (e.k === 'bin' && (e.op === '&&' || e.op === '||')) {
      const mid = f.newBlock();
      if (e.op === '&&') condition(e.a, mid, no); else condition(e.a, yes, mid);
      startBlock(mid);
      condition(e.b, yes, no);
    } else if (e.k === 'un' && e.op === '!') condition(e.e, no, yes);
    else { const c = truth(rvalue(e), e); branch(c, yes, no); }
  }

  function logical(e: Expr): Val {
    const r = newSlot(4, 4), yes = f.newBlock(), no = f.newBlock(), end = f.newBlock();
    condition(e, yes, no);
    startBlock(yes); store({ addr: r, off: 0, t: T.INT }, i32(1)); jump(end);
    startBlock(no); store({ addr: r, off: 0, t: T.INT }, i32(0)); jump(end);
    startBlock(end);
    return load({ addr: r, off: 0, t: T.INT });
  }

  function ternary(e: Expr & { k: 'cond' }): Val {
    const yes = f.newBlock(), no = f.newBlock(), end = f.newBlock();
    condition(e.c, yes, no);
    startBlock(yes); const a = rvalue(e.a), endA = cur;
    startBlock(no); const b = rvalue(e.b), endB = cur;
    let t: CType;
    const isNull = (x: Val): boolean => x.t.k === 'int' && x.v.op === 'const' && BigInt(x.v.value) === 0n;
    if (T.isArith(a.t) && T.isArith(b.t)) t = commonType(a.t, b.t);
    else if (a.t.k === 'void' || b.t.k === 'void') t = T.VOID;
    else if (a.t.k === 'ptr' && (isNull(b) || (b.t.k === 'ptr' && b.t.to.k === 'void'))) t = a.t;
    else if (b.t.k === 'ptr' && (isNull(a) || (a.t.k === 'ptr' && a.t.to.k === 'void'))) t = b.t;
    else if (T.sameType(a.t, b.t)) t = a.t;
    else return fail(`the two sides of ?: have different types: '${showType(a.t)}' and '${showType(b.t)}'`, e);
    if (t.k === 'void') {
      startBlock(endA); jump(end); startBlock(endB); jump(end); startBlock(end);
      return { v: i32(0), t };
    }
    const held: CType = t.k === 'struct' ? T.ptrTo(t) : t; // for a struct, pass its address through
    const r = newSlot(sizeOf(held), T.alignOf(held)), l = { addr: r, off: 0, t: held };
    startBlock(endA); store(l, t.k === 'struct' ? a.v : convert(a, t, e)); jump(end);
    startBlock(endB); store(l, t.k === 'struct' ? b.v : convert(b, t, e)); jump(end);
    startBlock(end);
    return { v: load(l).v, t };
  }

  /** Make sure a called function exists: defined in this program, or provided by the host. */
  function need(name: string, t: FuncType, pos: Pos): void {
    if (defined.has(name)) return;
    if (!isHost(name)) fail(`'${name}' is declared but never defined`, pos);
    if (!mod.imports.has(name)) mod.imports.set(name, { name, sig: sigOf(t) });
  }

  function call(e: Expr & { k: 'call' }): Val {
    let ft: FuncType, target: Inst | null = null, name = '';
    const sym = e.fn.k === 'id' ? lookup(e.fn.name) : undefined;
    if (e.fn.k === 'id' && !sym) fail(`'${e.fn.name}' is not declared`, e);
    if (sym?.k === 'func') { ft = sym.t; name = sym.name; }
    else {
      const p = rvalue(e.fn);
      if (p.t.k !== 'ptr' || p.t.to.k !== 'func') return fail(`'${showType(p.t)}' is not a function`, e);
      ft = p.t.to; target = p.v;
    }
    if (e.args.length < ft.params.length || (e.args.length > ft.params.length && !ft.variadic)) {
      fail(`${name || 'this function'} takes ${ft.params.length} argument(s), but ${e.args.length} given`, e);
    }
    const args: Inst[] = [];
    const extra: Val[] = [];
    e.args.forEach((a, n) => {
      const x = rvalue(a);
      if (n >= ft.params.length) { extra.push(x); return; }
      const pt = ft.params[n];
      if (pt.k === 'struct') {
        if (x.t !== pt) fail(`argument ${n + 1} should be '${showType(pt)}', not '${showType(x.t)}'`, a);
        const tmp = newSlot(pt.size, pt.align); // by value: the callee gets its own copy
        store({ addr: tmp, off: 0, t: pt }, x.v);
        args.push(tmp);
      } else args.push(convert(x, pt, a));
    });
    if (ft.variadic) {
      // Extra arguments go in 8-byte cells on the stack; the callee receives a pointer to them.
      const buf = newSlot(Math.max(extra.length, 1) * 8, 8);
      extra.forEach((x, n) => {
        const t: CType = x.t.k === 'float' ? T.DOUBLE : x.t.k === 'int' ? (promote(x.t) as T.IntType) : x.t;
        if (!T.isScalar(t)) fail(`cannot pass '${showType(t)}' to ${name}`, e.args[ft.params.length + n]);
        store({ addr: buf, off: n * 8, t }, convert(x, t, e));
      });
      args.push(buf);
    }
    if (!target && !defined.has(name)) {
      const direct = builtin(name, args);
      if (direct) return { v: direct, t: ft.ret };
      need(name, ft, e);
    }
    let result: Inst | null = null;
    if (ft.ret.k === 'struct') { result = newSlot(ft.ret.size, ft.ret.align); args.unshift(result); }
    const sig = sigOf(ft);
    const i = f.inst(target ? 'icall' : 'call', sig.ret, target ? [target, ...args] : args);
    i.name = name;
    if (target) i.sig = sig;
    push(i);
    return { v: result ?? (sig.ret ? i : i32(0)), t: ft.ret };
  }

  function builtin(name: string, args: Inst[]): Inst | null {
    if (name in MATH1) return un(MATH1[name], 'f64', args[0]);
    switch (name) {
      case '__memory_size': return push(f.inst('memsize', 'i32'));
      case '__memory_grow': return push(f.inst('memgrow', 'i32', args));
      case '__heap_base': { const i = i32(0); i.name = 'heapbase'; return i; }
      case 'memcpy': case 'memmove': push(f.inst('copy', null, [args[0], args[1], un('wrap_i64', 'i32', args[2])])); return args[0];
      case 'memset': push(f.inst('fill', null, [args[0], args[1], un('wrap_i64', 'i32', args[2])])); return args[0];
    }
    return null;
  }

  // ------------------------------------------------------------ initialisers
  type Put = (off: number, t: CType, e: Expr) => void;

  /** Walk an initialiser, calling `put` for each scalar. Braces inside may be left out, as C allows. */
  function initialise(t: CType, e: Expr, off: number, put: Put): void {
    if (t.k === 'array' && t.of.k === 'int' && t.of.size === 1) {
      const s = e.k === 'init' && e.items.length === 1 ? e.items[0].value : e;
      if (s.k === 'str') {
        if (s.bytes.length > t.len!) fail('string is too long for the array', s);
        s.bytes.forEach((b, i) => { if (b) put(off + i, T.CHAR, { ...s, k: 'num', type: T.CHAR, value: BigInt((b << 24) >> 24) } as Expr); });
        return;
      }
    }
    if (e.k !== 'init') {
      if (t.k === 'array') fail('an array needs a { } initialiser', e);
      put(off, t, e);
      return;
    }
    if (T.isScalar(t)) {
      if (e.items.length !== 1) fail('expected one value', e);
      initialise(t, e.items[0].value, off, put);
      return;
    }
    const cursor = { i: 0 };
    fill(t, e.items, cursor, off, put, true);
    if (cursor.i < e.items.length) fail('too many initialisers', e.items[cursor.i].value);
  }

  function fill(t: CType, items: { at: string | number | null; value: Expr }[], cur: { i: number }, off: number, put: Put, outer: boolean): void {
    const parts = t.k === 'array'
      ? { n: t.len!, at: (i: number) => ({ off: i * sizeOf(t.of), t: t.of }) }
      : { n: (t as StructType).union ? 1 : (t as StructType).fields!.length, at: (i: number) => ({ off: (t as StructType).fields![i].offset, t: (t as StructType).fields![i].type }) };
    for (let i = 0; cur.i < items.length; i++) {
      const it = items[cur.i];
      if (it.at !== null) {
        if (!outer) return;
        i = typeof it.at === 'number' ? it.at : t.k === 'struct' ? t.fields!.findIndex(x => x.name === it.at) : -1;
        if (i < 0 || (typeof it.at === 'number' && (t.k !== 'array' || i >= t.len!))) fail(`bad designator '${it.at}'`, it.value);
      } else if (i >= parts.n) return;
      const m = parts.at(i);
      const nested = m.t.k === 'array' || m.t.k === 'struct';
      const string = it.value.k === 'str' && m.t.k === 'array';
      if (nested && it.value.k !== 'init' && !string && !(m.t.k === 'struct' && isStructExpr(it.value))) {
        if (it.at !== null) items[cur.i] = { at: null, value: it.value };
        fill(m.t, items, cur, off + m.off, put, false);
      } else { cur.i++; initialise(m.t, it.value, off + m.off, put); }
    }
  }
  const isStructExpr = (e: Expr): boolean => e.k !== 'num' && f !== undefined && cur !== undefined && typeOf(e).k === 'struct';

  /** A global's initial value must be known at compile time: a number, or an address plus an offset. */
  function constant(e: Expr, t: CType): number | bigint {
    const n = evalConst(e);
    if (n !== null) return t.k === 'float' ? Number(n) : n;
    const v = constExpr(e);
    if (v === null) return fail('a global initialiser must be constant', e);
    if (T.isArith(v.t) && T.isArith(t)) return t.k === 'float' ? Number(v.v) : BigInt(Math.trunc(Number(v.v)));
    return BigInt(v.v);
  }
  function constExpr(e: Expr): { v: number | bigint; t: CType } | null {
    const int = evalConst(e);
    if (int !== null) return { v: int, t: T.LONG };
    switch (e.k) {
      case 'num': return { v: e.value, t: e.type };
      case 'str': return { v: stringAt(e.bytes), t: T.ptrTo(T.CHAR) };
      case 'sizeof': return { v: BigInt(sizeOf(e.type ?? typeOf(e.e!))), t: T.ULONG };
      case 'id': {
        const s = lookup(e.name) ?? fail(`'${e.name}' is not declared`, e);
        if (s.k === 'func') { need(s.name, s.t, e); return { v: tableIndex(s.name), t: T.ptrTo(s.t) }; }
        return s.k === 'global' && s.t.k === 'array' ? { v: s.at, t: T.ptrTo(s.t.of) } : null;
      }
      case 'cast': {
        const x = constExpr(e.e);
        if (!x) return null;
        if (e.type.k === 'float') return { v: e.type.size === 4 ? Math.fround(Number(x.v)) : Number(x.v), t: e.type };
        return { v: BigInt(Math.trunc(Number(x.v))), t: e.type };
      }
      case 'un':
        if (e.op === '&') { const a = constAddr(e.e); return a && { v: a.at, t: T.ptrTo(a.t) }; }
        if (e.op === '-' || e.op === '+') { const x = constExpr(e.e); return x && { v: e.op === '-' ? -x.v : x.v, t: x.t }; }
        return null;
      case 'bin': {
        const a = constExpr(e.a), b = constExpr(e.b);
        if (!a || !b) return null;
        if (a.t.k === 'ptr' && b.t.k === 'int' && (e.op === '+' || e.op === '-')) {
          return { v: Number(a.v) + (e.op === '+' ? 1 : -1) * Number(b.v) * sizeOf(a.t.to), t: a.t };
        }
        if (!T.isArith(a.t) || !T.isArith(b.t)) return null;
        const t = commonType(a.t, b.t);
        if (t.k === 'int') {
          const v = evalConst({ ...e, a: { ...e.a, k: 'num', type: t, value: BigInt(a.v) }, b: { ...e.b, k: 'num', type: t, value: BigInt(b.v) } } as Expr);
          return v === null ? null : { v, t };
        }
        const x = Number(a.v), y = Number(b.v);
        const r = e.op === '+' ? x + y : e.op === '-' ? x - y : e.op === '*' ? x * y : e.op === '/' ? x / y : null;
        return r === null ? null : { v: t.k === 'float' && t.size === 4 ? Math.fround(r) : r, t };
      }
    }
    return null;
  }
  function constAddr(e: Expr): { at: number; t: CType } | null {
    if (e.k === 'id') { const s = lookup(e.name); return s?.k === 'global' ? { at: s.at, t: s.t } : null; }
    if (e.k === 'index') {
      const a = constAddr(e.a), i = evalConst(e.i);
      return a?.t.k === 'array' && i !== null ? { at: a.at + Number(i) * sizeOf(a.t.of), t: a.t.of } : null;
    }
    if (e.k === 'member' && !e.arrow) {
      const a = constAddr(e.e);
      const m = a?.t.k === 'struct' ? a.t.fields?.find(x => x.name === e.name) : undefined;
      return a && m ? { at: a.at + m.offset, t: m.type } : null;
    }
    return null;
  }

  function globalVar(d: VarDecl, scope: Map<string, Sym>): void {
    const old = scope === globals ? globals.get(d.name) : undefined;
    let s = old?.k === 'global' ? old : undefined;
    if (!s) {
      if (old) fail(`'${d.name}' is already declared as a function`, d);
      if (d.storage === 'extern') return;
      s = { k: 'global', at: alloc(sizeOf(d.type), Math.max(T.alignOf(d.type), 4)), t: d.type };
      scope.set(d.name, s);
    }
    if (!d.init) return;
    const bytes = new Uint8Array(sizeOf(d.type)), view = new DataView(bytes.buffer);
    initialise(d.type, d.init, 0, (off, t, e) => {
      if (!T.isScalar(t)) fail('a global initialiser must be constant', e);
      const v = constant(e, t), m = memOf(t);
      if (m.ty === 'f32') view.setFloat32(off, Number(v), true);
      else if (m.ty === 'f64') view.setFloat64(off, Number(v), true);
      else if (m.size === 8) view.setBigInt64(off, BigInt.asIntN(64, v as bigint), true);
      else if (m.size === 4) view.setInt32(off, Number(BigInt.asIntN(32, v as bigint)), true);
      else if (m.size === 2) view.setInt16(off, Number(BigInt.asIntN(16, v as bigint)), true);
      else view.setInt8(off, Number(BigInt.asIntN(8, v as bigint)));
    });
    if (bytes.some(b => b)) mod.data.push({ at: s.at, bytes }); // zeroed memory needs no data
  }

  // ------------------------------------------------------------- statements
  function localVar(d: VarDecl): void {
    const scope = scopes[scopes.length - 1];
    if (scope.has(d.name)) fail(`'${d.name}' is already declared here`, d);
    if (d.storage === 'static') { globalVar(d, scope); return; }
    if (d.storage === 'extern') return;
    const t = d.type, slot = newSlot(sizeOf(t), T.alignOf(t));
    scope.set(d.name, { k: 'local', slot, t });
    if (!d.init) return;
    if (d.init.k === 'init' || t.k === 'array') {
      push(f.inst('fill', null, [slot, i32(0), i32(sizeOf(t))])); // anything not mentioned is zero
    }
    initialise(t, d.init, 0, (off, pt, e) => {
      const x = rvalue(e);
      if (pt.k === 'struct' && x.t !== pt) fail(`cannot assign '${showType(x.t)}' to '${showType(pt)}'`, e);
      store({ addr: slot, off, t: pt }, convert(x, pt, e));
    });
  }

  function withScope(run: () => void): void { scopes.push(new Map()); run(); scopes.pop(); }

  function stmt(s: Stmt): void {
    switch (s.k) {
      case 'empty': return;
      case 'expr': rvalue(s.e); return;
      case 'decl': s.vars.forEach(localVar); return;
      case 'block': withScope(() => s.body.forEach(stmt)); return;
      case 'if': {
        const yes = f.newBlock(), no = f.newBlock(), end = s.b ? f.newBlock() : no;
        condition(s.c, yes, no);
        startBlock(yes); withScope(() => stmt(s.a)); jump(end);
        if (s.b) { startBlock(no); withScope(() => stmt(s.b!)); jump(end); }
        startBlock(end);
        return;
      }
      case 'while': case 'do': case 'for': return withScope(() => {
        if (s.k === 'for' && s.init) stmt(s.init);
        const head = f.newBlock(), body = f.newBlock(), next = s.k === 'for' ? f.newBlock() : head, end = f.newBlock();
        jump(s.k === 'do' ? body : head);
        startBlock(head);
        if (s.c) condition(s.c, body, end); else jump(body);
        startBlock(body);
        breaks.push(end); continues.push(next);
        withScope(() => stmt(s.body));
        breaks.pop(); continues.pop();
        jump(next);
        if (s.k === 'for') { startBlock(next); if (s.step) rvalue(s.step); jump(head); }
        startBlock(end);
      });
      case 'switch': {
        const x = rvalue(s.e);
        if (x.t.k !== 'int') fail(`switch needs an integer, not '${showType(x.t)}'`, s.e);
        const t = promote(x.t), v = convert(x, t, s), from = cur, end = f.newBlock();
        const sw = { cases: new Map<number | bigint, Block>(), dflt: null as Block | null, t };
        switches.push(sw); breaks.push(end);
        startBlock(f.newBlock()); // code before the first case is unreachable
        withScope(() => stmt(s.body));
        jump(end);
        switches.pop(); breaks.pop();
        startBlock(from);
        const other = sw.dflt ?? end;
        if (wasmTy(t) === 'i32') setTerm(cur, { k: 'switch', v, cases: [...sw.cases.keys()] as number[] }, [...sw.cases.values(), other]);
        else {
          for (const [c, b] of sw.cases) { const no = f.newBlock(); branch(bin('eq', v, konst('i64', c)), b, no); startBlock(no); }
          jump(other);
        }
        startBlock(end);
        return;
      }
      case 'case': {
        const sw = switches[switches.length - 1] ?? fail('case outside a switch', s);
        const b = f.newBlock();
        if (s.value === null) { if (sw.dflt) fail('two default labels', s); sw.dflt = b; }
        else {
          const key = wasmTy(sw.t) === 'i32' ? Number(BigInt.asIntN(32, s.value)) : BigInt.asIntN(64, s.value);
          if (sw.cases.has(key)) fail(`duplicate case ${s.value}`, s);
          sw.cases.set(key, b);
        }
        jump(b);
        startBlock(b);
        return;
      }
      case 'break': jump(breaks[breaks.length - 1] ?? fail('break outside a loop or switch', s)); startBlock(f.newBlock()); return;
      case 'continue': jump(continues[continues.length - 1] ?? fail('continue outside a loop', s)); startBlock(f.newBlock()); return;
      case 'return': {
        if (s.e) {
          const x = rvalue(s.e);
          if (retType.k === 'void') { if (x.t.k !== 'void') fail('a void function cannot return a value', s); setTerm(cur, { k: 'ret', v: null }); }
          else if (retType.k === 'struct') {
            if (x.t !== retType) fail(`should return '${showType(retType)}', not '${showType(x.t)}'`, s);
            store({ addr: sret!, off: 0, t: retType }, x.v);
            setTerm(cur, { k: 'ret', v: null });
          } else setTerm(cur, { k: 'ret', v: convert(x, retType, s) });
        } else {
          if (retType.k !== 'void') fail('this function must return a value', s);
          setTerm(cur, { k: 'ret', v: null });
        }
        startBlock(f.newBlock());
      }
    }
  }

  function func(d: FuncDef): void {
    const t = d.type;
    if (mod.funcs.has(d.name)) fail(`'${d.name}' is defined twice`, d);
    f = new Func(d.name, sigOf(t));
    mod.funcs.set(d.name, f);
    startBlock(f.newBlock());
    retType = t.ret; sret = null;
    breaks = []; continues = []; switches = [];
    let n = 0;
    const param = (ty: Ty): Inst => { const i = f.inst('param', ty); i.size = n++; return push(i); };
    if (t.ret.k === 'struct') sret = param('i32');
    withScope(() => {
      const scope = scopes[scopes.length - 1];
      const values = t.params.map(pt => param(wasmTy(pt)));
      t.params.forEach((pt, i) => {
        if (scope.has(d.params[i])) fail(`duplicate parameter '${d.params[i]}'`, d);
        if (pt.k === 'struct') { scope.set(d.params[i], { k: 'local', slot: values[i], t: pt }); return; }
        const slot = newSlot(sizeOf(pt), T.alignOf(pt));
        scope.set(d.params[i], { k: 'local', slot, t: pt });
        store({ addr: slot, off: 0, t: pt }, values[i]);
      });
      stmt(d.body);
    });
    // Falling off the end: main returns 0; for anything else using the result is undefined in C.
    setTerm(cur, { k: 'ret', v: t.ret.k === 'void' || t.ret.k === 'struct' ? null : konst(wasmTy(t.ret), 0) });
  }

  for (const d of [...prog.protos, ...prog.funcs]) {
    const old = globals.get(d.name);
    if (old && !(old.k === 'func' && T.sameType(old.t, d.type))) fail(`'${d.name}' was declared differently before`, { line: 1, col: 1, ...d });
    globals.set(d.name, { k: 'func', name: d.name, t: d.type });
  }
  f = new Func('globals', { params: [], ret: null }); // sizeof in an initialiser needs somewhere to work out types
  cur = f.newBlock();
  for (const g of prog.globals) globalVar(g, globals);
  prog.funcs.forEach(func);
  mod.heapBase = T.alignUp(top, 16);
  for (const fn of mod.funcs.values()) for (const b of fn.blocks) for (const i of b.insts) if (i.name === 'heapbase') i.value = mod.heapBase;
  for (const fn of mod.funcs.values()) dropUnreachable(fn);
  return mod;
}

export function dropUnreachable(f: Func): void {
  const live = new Set<Block>(), work = [f.entry];
  while (work.length) { const b = work.pop()!; if (!live.has(b)) { live.add(b); work.push(...b.succs); } }
  for (const b of f.blocks) {
    if (!live.has(b)) continue;
    const keep = b.preds.map(p => live.has(p));
    if (keep.every(k => k)) continue;
    for (const phi of b.phis) phi.args = phi.args.filter((_, i) => keep[i]);
    b.preds = b.preds.filter((_, i) => keep[i]);
  }
  f.blocks = f.blocks.filter(b => live.has(b));
}
