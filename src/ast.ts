import type { CType, FuncType } from './types.ts';

export interface Pos { line: number; col: number }
export type Expr = Pos & (
  | { k: 'num'; type: CType; value: number | bigint }
  | { k: 'str'; bytes: number[] }
  | { k: 'id'; name: string }
  | { k: 'un'; op: '-' | '+' | '!' | '~' | '*' | '&'; e: Expr }
  | { k: 'inc'; op: '+' | '-'; prefix: boolean; e: Expr }
  | { k: 'bin'; op: string; a: Expr; b: Expr }
  | { k: 'assign'; op: string | null; a: Expr; b: Expr }
  | { k: 'cond'; c: Expr; a: Expr; b: Expr }
  | { k: 'call'; fn: Expr; args: Expr[] }
  | { k: 'index'; a: Expr; i: Expr }
  | { k: 'member'; e: Expr; name: string; arrow: boolean }
  | { k: 'cast'; type: CType; e: Expr }
  | { k: 'sizeof'; type: CType | null; e: Expr | null }
  | { k: 'init'; items: { at: string | number | null; value: Expr }[] }
);

export interface VarDecl extends Pos { name: string; type: CType; init: Expr | null; storage: 'auto' | 'static' | 'extern' }
export type Stmt = Pos & (
  | { k: 'expr'; e: Expr }
  | { k: 'decl'; vars: VarDecl[] }
  | { k: 'block'; body: Stmt[] }
  | { k: 'if'; c: Expr; a: Stmt; b: Stmt | null }
  | { k: 'while'; c: Expr; body: Stmt }
  | { k: 'do'; c: Expr; body: Stmt }
  | { k: 'for'; init: Stmt | null; c: Expr | null; step: Expr | null; body: Stmt }
  | { k: 'switch'; e: Expr; body: Stmt }
  | { k: 'case'; value: bigint | null }
  | { k: 'break' } | { k: 'continue' } | { k: 'empty' }
  | { k: 'return'; e: Expr | null }
);
export interface FuncDef extends Pos { name: string; type: FuncType; params: string[]; body: Stmt }
export interface Program { funcs: FuncDef[]; protos: { name: string; type: FuncType }[]; globals: VarDecl[] }
