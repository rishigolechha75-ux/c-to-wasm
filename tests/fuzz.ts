/**
 * Compare random programs with clang.
 *   node tests/fuzz.ts [--count 1000] [--from 1] [--jobs 4] [--report]
 * Failing programs are written to .cache/.
 */
import { fork } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generate } from './generate.ts';
import { native, ours } from './helpers.ts';

export interface Failure { seed: number; why: string }

/** Check one seed at every level; null means all agree with clang. */
export async function check(seed: number): Promise<string | null> {
  const src = generate(seed);
  const want = native(src);
  if (want.code === -1) return 'skip: the clang build did not finish';
  for (const level of [0, 1, 2] as const) {
    try {
      const got = await ours(src, { level });
      if (got.trap) return `-O${level} trapped: ${got.trap}`;
      if (got.out !== want.out) {
        const a = got.out.split('\n'), b = want.out.split('\n'), i = a.findIndex((l, n) => l !== b[n]);
        return `-O${level} printed "${a[i]}", clang printed "${b[i]}"`;
      }
    } catch (e) { return `-O${level}: ${(e as Error).message.split('\n')[0]}`; }
  }
  return null;
}

const arg = (n: string, d: number): number => { const i = process.argv.indexOf(n); return i < 0 ? d : Number(process.argv[i + 1]); };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const from = arg('--from', 1), count = arg('--count', 1000), jobs = arg('--jobs', 4), worker = arg('--worker', -1);
  if (worker >= 0) {
    for (let s = from + worker; s < from + count; s += jobs) process.send!({ seed: s, why: await check(s) });
    process.disconnect();
  } else {
    const start = performance.now(), bad: Failure[] = [];
    let skipped = 0, done = 0;
    await Promise.all(Array.from({ length: jobs }, (_, w) => new Promise<void>((resolve, reject) => {
      const p = fork(fileURLToPath(import.meta.url), ['--from', `${from}`, '--count', `${count}`, '--jobs', `${jobs}`, '--worker', `${w}`]);
      p.on('message', m => {
        const { seed, why } = m as { seed: number; why: string | null };
        done++;
        if (why?.startsWith('skip')) skipped++;
        else if (why) { bad.push({ seed, why }); mkdirSync('.cache', { recursive: true }); writeFileSync(`.cache/seed${seed}.c`, generate(seed)); }
      });
      p.on('exit', code => code ? reject(new Error(`worker exited with ${code}`)) : resolve());
    })));
    bad.sort((a, b) => a.seed - b.seed);
    for (const f of bad.slice(0, 20)) console.log(`seed ${f.seed}: ${f.why}`);
    console.log(`${done} programs at 3 levels, ${bad.length} mismatches, ${skipped} skipped, ${((performance.now() - start) / 1000).toFixed(1)} s`);
    if (process.argv.includes('--report')) {
      writeFileSync('reports/fuzz.json', JSON.stringify({ programs: done, first_seed: from, levels: ['O0', 'O1', 'O2'], mismatches: bad.length, skipped }, null, 2) + '\n');
    }
    process.exitCode = bad.length ? 1 : 0;
  }
}
