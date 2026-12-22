import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIBC } from '../src/cli.ts';
import { compile } from '../src/compile.ts';
import type { CompileOptions } from '../src/compile.ts';
import { runWasm } from '../src/host.ts';
import { verify } from '../src/ir.ts';

export interface Output { out: string; code: number; trap?: string | null }
const dir = mkdtempSync(join(tmpdir(), 'c2w-'));
let count = 0;

/** What a system compiler needs to accept the same source: the headers, and defined signed overflow. */
export const CLANG_FLAGS = ['-std=gnu11', '-w', '-fwrapv', '-fno-strict-aliasing', '-ffp-contract=off', '-fsigned-char',
  ...['stdio', 'stdlib', 'string', 'math', 'ctype', 'stdint', 'stdbool', 'limits'].flatMap(h => ['-include', `${h}.h`])];

export const hasClang = spawnSync('clang', ['--version']).status === 0;

export function native(src: string, opt = '-O1'): Output {
  const base = join(dir, `p${count++}`);
  writeFileSync(base + '.c', src);
  execFileSync('clang', [...CLANG_FLAGS, opt, base + '.c', '-o', base, '-lm'], { stdio: 'pipe' });
  const r = spawnSync(base, { encoding: 'latin1', timeout: 10_000 });
  return { out: r.stdout, code: r.status ?? -1 };
}

/** Compile and run with every pass checked. */
export async function ours(src: string, o: CompileOptions = {}): Promise<Output> {
  const c = compile(src, LIBC, {
    ...o,
    onLowered: m => m.funcs.forEach(verify),
    onPass: (pass, f) => { try { verify(f); } catch (e) { throw new Error(`after ${pass}: ${(e as Error).message}`); } },
  });
  let out = '';
  const r = await runWasm(c.wasm, { write: b => { out += Buffer.from(b).toString('latin1'); } });
  return { out, code: r.code, trap: r.trap };
}
