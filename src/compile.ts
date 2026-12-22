/** Ties the stages together: source text in, WebAssembly bytes out. */
import { generate } from './codegen.ts';
import type { WasmFunc } from './codegen.ts';
import { encode, toWat } from './encode.ts';
import { HOST_FUNCTIONS } from './host.ts';
import type { Module } from './ir.ts';
import { preprocess, tokenize } from './lexer.ts';
import { lower } from './lower.ts';
import { dropUnused, optimise } from './opt.ts';
import type { OptOptions } from './opt.ts';
import { parse } from './parser.ts';
import { CompileError } from './types.ts';

const PREDEFINED: Record<string, string> = {
  NULL: '((void *)0)', bool: 'int', true: '1', false: '0', EOF: '(-1)', RAND_MAX: '2147483647', M_PI: '3.14159265358979323846',
  CHAR_BIT: '8', INT_MAX: '2147483647', INT_MIN: '(-2147483647 - 1)', UINT_MAX: '4294967295u',
  LONG_MAX: '9223372036854775807l', LONG_MIN: '(-9223372036854775807l - 1l)', ULONG_MAX: '18446744073709551615ul',
  EXIT_SUCCESS: '0', EXIT_FAILURE: '1', __C_TO_WASM__: '1',
};
const HOST = new Set(HOST_FUNCTIONS);

export interface CompileOptions extends Partial<OptOptions> {
  /** called with the module before any optimisation */
  onLowered?: (m: Module) => void;
}
export interface Compiled { wasm: Uint8Array; module: Module; funcs: WasmFunc[]; wat: () => string }

/** `libc` is the text of runtime/libc.c, passed in so this file also works in a browser. */
export function compile(source: string, libc: string, o: CompileOptions = {}): Compiled {
  const user = preprocess(tokenize(source), PREDEFINED);
  const lib = preprocess(tokenize(libc)).slice(0, -1);
  for (const t of lib) t.line = 0; // lets errors and duplicate definitions be told apart by origin
  const prog = parse([...lib, ...user]);
  // A program may define its own version of a library function, and that one wins.
  const own = new Set(prog.funcs.filter(f => f.line > 0).map(f => f.name));
  prog.funcs = prog.funcs.filter(f => f.line > 0 || !own.has(f.name));
  prog.protos = prog.protos.filter(p => !own.has(p.name) || prog.funcs.some(f => f.name === p.name && f.line > 0 && f.type.params.length === p.type.params.length && !p.type.variadic));

  const module = lower(prog, n => HOST.has(n));
  const main = module.funcs.get('main');
  if (!main) throw new CompileError("there is no 'main' function", { line: 1, col: 1 });
  if (main.sig.params.length) throw new CompileError('main must take no arguments', prog.funcs.find(f => f.name === 'main')!);
  main.exported = true;
  dropUnused(module);
  o.onLowered?.(module);
  optimise(module, { level: o.level ?? 2, skip: o.skip, onPass: o.onPass });
  dropUnused(module);
  const funcs = generate(module);
  return { wasm: encode(module, funcs), module, funcs, wat: () => toWat(module, funcs) };
}
