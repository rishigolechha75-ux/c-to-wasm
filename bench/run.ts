/**
 * Speed and size of our output against native code from clang.   node bench/run.ts
 *
 * Each program has a kernel() that is called repeatedly; the fastest call counts. V8's baseline compiler
 * is switched off so every run measures fully optimised machine code, not warm-up. The clang figures are
 * native machine code, not WebAssembly, so they are a yardstick rather than a like-for-like rival.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLANG_FLAGS } from '../tests/helpers.ts';
import { LIBC } from '../src/cli.ts';
import { compile } from '../src/compile.ts';
import type { CompileOptions } from '../src/compile.ts';
import { runWasm } from '../src/host.ts';
import type { PassName } from '../src/opt.ts';

const RUN_MS = 400;
const HARNESS = `
double now_ms(void);
int kernel(void);
int main(void) {
    double best = 1e9, start = now_ms(); int r = 0;
    while (now_ms() - start < ${RUN_MS}.0) { double t = now_ms(); r = kernel(); t = now_ms() - t; if (t < best) best = t; }
    printf("%d %.6f\\n", r, best);
    return 0;
}`;
const CLOCK = '#include <time.h>\ndouble now_ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }\n';

if (process.argv[2] === '--child') {
  await runWasm(readFileSync(process.argv[3]), { write: b => { process.stdout.write(b); } });
} else {
  const dir = mkdtempSync(join(tmpdir(), 'c2w-bench-')), here = new URL('./programs/', import.meta.url);
  const parse = (s: string): { result: number; ms: number } => { const [a, b] = s.trim().split(' '); return { result: Number(a), ms: Number(b) }; };
  const wasm = (src: string, o: CompileOptions): { result: number; ms: number; bytes: number } => {
    const c = compile(src + HARNESS, LIBC, o), f = join(dir, 'p.wasm');
    writeFileSync(f, c.wasm);
    return { ...parse(execFileSync('node', ['--no-liftoff', '--no-wasm-tier-up', fileURLToPath(import.meta.url), '--child', f], { encoding: 'utf8' })), bytes: c.wasm.length };
  };
  const native = (src: string, opt: string): { result: number; ms: number } => {
    // The harness is a separate file, or clang sees that kernel() always returns the same thing and calls it once.
    writeFileSync(join(dir, 'p.c'), src); writeFileSync(join(dir, 'clock.c'), CLOCK + HARNESS);
    execFileSync('clang', [...CLANG_FLAGS, opt, join(dir, 'p.c'), join(dir, 'clock.c'), '-o', join(dir, 'p'), '-lm']);
    return parse(execFileSync(join(dir, 'p'), { encoding: 'utf8' }));
  };
  const geomean = (v: number[]): number => Math.exp(v.reduce((a, x) => a + Math.log(x), 0) / v.length);
  const round = (x: number, d = 3): number => Number(x.toFixed(d));

  const programs: Record<string, Record<string, number>> = {};
  const without: Record<string, number[]> = {}, bigger: Record<string, number[]> = {};
  const passes: (PassName | 'inline')[] = ['mem2reg', 'simplify', 'gvn', 'licm', 'select', 'inline', 'address'];
  for (const file of readdirSync(here).filter(f => f.endsWith('.c')).sort()) {
    const name = file.slice(0, -2), src = readFileSync(new URL(file, here), 'utf8');
    const runs = { O0: wasm(src, { level: 0 }), O1: wasm(src, { level: 1 }), O2: wasm(src, { level: 2 }) };
    const clang = { clang_O0: native(src, '-O0'), clang_O2: native(src, '-O2') };
    const results = new Set([...Object.values(runs), ...Object.values(clang)].map(r => r.result));
    if (results.size !== 1) throw new Error(`${name}: results differ: ${[...results]}`);
    for (const p of passes) {
      const r = wasm(src, { level: 2, skip: [p] });
      (without[p] ??= []).push(r.ms / runs.O2.ms);
      (bigger[p] ??= []).push(r.bytes / runs.O2.bytes);
    }
    programs[name] = {
      ...Object.fromEntries(Object.entries({ ...runs, ...clang }).map(([k, r]) => [`${k}_ms`, round(r.ms)])),
      O0_bytes: runs.O0.bytes, O2_bytes: runs.O2.bytes,
    };
    console.log(name.padEnd(12), JSON.stringify(programs[name]));
  }
  const all = Object.values(programs), ratio = (a: string, b: string): number => round(geomean(all.map(p => p[a] / p[b])));
  // compile time, measured on the largest source we have
  const big = readFileSync(new URL('./programs/sha256.c', import.meta.url), 'utf8') + HARNESS;
  const times = Array.from({ length: 30 }, () => { const t = performance.now(); compile(big, LIBC); return performance.now() - t; }).sort((a, b) => a - b);
  const report = {
    machine: `${cpus()[0].model}, ${process.platform} ${process.arch}, node ${process.version}`,
    clang: spawnSync('clang', ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0],
    method: `fastest call in ${RUN_MS} ms of repeats, V8 baseline compiler off`,
    programs,
    geomean: {
      O2_speedup_over_O0: ratio('O0_ms', 'O2_ms'), O2_speedup_over_O1: ratio('O1_ms', 'O2_ms'),
      O2_time_vs_native_clang_O2: ratio('O2_ms', 'clang_O2_ms'), O2_time_vs_native_clang_O0: ratio('O2_ms', 'clang_O0_ms'),
      O2_size_vs_O0: ratio('O2_bytes', 'O0_bytes'),
    },
    slowdown_without_pass: Object.fromEntries(passes.map(p => [p, round(geomean(without[p]))])),
    size_without_pass: Object.fromEntries(passes.map(p => [p, round(geomean(bigger[p]))])),
    compile_sha256_median_ms: round(times[15], 2),
  };
  writeFileSync(new URL('../reports/bench.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ...report, programs: undefined }, null, 1));
}
