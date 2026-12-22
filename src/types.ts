/** C types. Sizes follow LP64 (long is 8 bytes) except that pointers are 4 bytes, as in wasm32. */

export interface Field { name: string; type: CType; offset: number }
export type IntType = { k: 'int'; size: 1 | 2 | 4 | 8; signed: boolean };
export type StructType = { k: 'struct'; tag: string; union: boolean; fields: Field[] | null; size: number; align: number };
export type FuncType = { k: 'func'; ret: CType; params: CType[]; variadic: boolean };
export type CType =
  | { k: 'void' }
  | IntType
  | { k: 'float'; size: 4 | 8 }
  | { k: 'ptr'; to: CType }
  | { k: 'array'; of: CType; len: number | null }
  | StructType
  | FuncType;

export const VOID: CType = { k: 'void' };
export const CHAR: IntType = { k: 'int', size: 1, signed: true };
export const INT: IntType = { k: 'int', size: 4, signed: true };
export const UINT: IntType = { k: 'int', size: 4, signed: false };
export const LONG: IntType = { k: 'int', size: 8, signed: true };
export const ULONG: IntType = { k: 'int', size: 8, signed: false };
export const FLOAT: CType = { k: 'float', size: 4 };
export const DOUBLE: CType = { k: 'float', size: 8 };
export const ptrTo = (to: CType): CType => ({ k: 'ptr', to });

/** A mistake in the user's program, with a source position. */
export class CompileError extends Error {
  line: number;
  col: number;
  constructor(msg: string, pos: { line: number; col: number }) {
    super(msg);
    this.line = pos.line;
    this.col = pos.col;
  }
}

export function sizeOf(t: CType): number {
  switch (t.k) {
    case 'void': case 'func': return 1;
    case 'int': case 'float': return t.size;
    case 'ptr': return 4;
    case 'array': return sizeOf(t.of) * (t.len ?? 0);
    case 'struct': return t.size;
  }
}

export function alignOf(t: CType): number {
  switch (t.k) {
    case 'array': return alignOf(t.of);
    case 'struct': return t.align;
    default: return sizeOf(t);
  }
}

export const alignUp = (n: number, a: number): number => Math.ceil(n / a) * a;

export function layoutStruct(s: StructType, members: { name: string; type: CType }[]): void {
  let off = 0, align = 1, size = 0;
  s.fields = members.map(m => {
    const a = alignOf(m.type);
    align = Math.max(align, a);
    const offset = s.union ? 0 : alignUp(off, a);
    off = offset + sizeOf(m.type);
    size = Math.max(size, off);
    return { name: m.name, type: m.type, offset };
  });
  s.align = align;
  s.size = alignUp(size, align);
}

export const isArith = (t: CType): boolean => t.k === 'int' || t.k === 'float';
export const isScalar = (t: CType): boolean => isArith(t) || t.k === 'ptr';

export function sameType(a: CType, b: CType): boolean {
  if (a === b) return true;
  if (a.k !== b.k) return false;
  switch (a.k) {
    case 'void': return true;
    case 'int': return a.size === (b as IntType).size && a.signed === (b as IntType).signed;
    case 'float': return a.size === (b as typeof a).size;
    case 'ptr': return sameType(a.to, (b as typeof a).to);
    case 'array': return sameType(a.of, (b as typeof a).of);
    case 'struct': return false;
    case 'func': {
      const f = b as FuncType;
      return sameType(a.ret, f.ret) && a.variadic === f.variadic && a.params.length === f.params.length
        && a.params.every((p, i) => sameType(p, f.params[i]));
    }
  }
}

export function showType(t: CType): string {
  switch (t.k) {
    case 'void': return 'void';
    case 'int': return (t.signed ? '' : 'unsigned ') + { 1: 'char', 2: 'short', 4: 'int', 8: 'long' }[t.size];
    case 'float': return t.size === 4 ? 'float' : 'double';
    case 'ptr': return showType(t.to) + ' *';
    case 'array': return `${showType(t.of)}[${t.len ?? ''}]`;
    case 'struct': return `${t.union ? 'union' : 'struct'} ${t.tag}`;
    case 'func': return `${showType(t.ret)} (${t.params.map(showType).join(', ')}${t.variadic ? ', ...' : ''})`;
  }
}
