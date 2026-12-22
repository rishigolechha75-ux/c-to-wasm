#!/usr/bin/env node
/** Command line: c2w file.c [-O0|-O1|-O2] [-o out.wasm] [--wat] [--ir] [--run] */
import { readFileSync, writeFileSync } from 'node:fs';
import { compile } from './compile.ts';
import { runWasm } from './host.ts';
import { showFunc } from './ir.ts';
import { CompileError } from './types.ts';

export const LIBC = readFileSync(new URL('../runtime/libc.c', import.meta.url), 'utf8');

const HELP = `usage: c2w file.c [options]
  -O0 -O1 -O2   how much to optimise (default -O2)
  -o FILE       where to write the module (default: file.wasm)
  --run         run it instead of writing a file
  --wat         print the WebAssembly text
  --ir          print the optimised intermediate form`;

async function main(argv: string[]): Promise<number> {
  let file = '', out = '', level: 0 | 1 | 2 = 2;
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (/^-O[012]$/.test(a)) level = Number(a[2]) as 0;
    else if (a === '-o') out = argv[++i] ?? '';
    else if (a === '--run' || a === '--wat' || a === '--ir') flags.add(a);
    else if (a.startsWith('-') || file) { console.error(HELP); return a === '--help' ? 0 : 2; }
    else file = a;
  }
  if (!file) { console.error(HELP); return 2; }
  const src = readFileSync(file, 'utf8');
  try {
    const c = compile(src, LIBC, { level });
    if (flags.has('--ir')) for (const f of c.module.funcs.values()) console.log(showFunc(f) + '\n');
    if (flags.has('--wat')) console.log(c.wat());
    if (flags.has('--run')) {
      const r = await runWasm(c.wasm, { write: b => { process.stdout.write(b); }, input: process.stdin.isTTY ? undefined : readFileSync(0) });
      if (r.trap) console.error(`${file}: stopped: ${r.trap}`);
      return r.code;
    }
    if (out || !flags.size) writeFileSync(out || file.replace(/\.c$/, '') + '.wasm', c.wasm);
    return 0;
  } catch (e) {
    if (!(e instanceof CompileError)) throw e;
    console.error(`${file}:${e.line}:${e.col}: error: ${e.message}`);
    if (e.line > 0) console.error(`  ${src.split('\n')[e.line - 1]}\n  ${' '.repeat(e.col - 1)}^`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop()!)) process.exitCode = await main(process.argv.slice(2));
