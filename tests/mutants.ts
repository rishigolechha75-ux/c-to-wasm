/**
 * Would the tests notice a broken compiler? Plant one bug at a time in a copy and see whether the
 * test programs or 120 random programs catch it.   node tests/mutants.ts
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MUTANTS: [string, string, string, string][] = [
  ['unsigned compare folded as signed', 'fold.ts', "case 'lt_u': return +(ux < uy)", "case 'lt_u': return +(x < y)"],
  ['mul by 8 becomes shift by 4', 'opt.ts', "i.args = [a, k(b, p)]; }", "i.args = [a, k(b, p === 3 ? 4 : p)]; }"],
  ['negated < becomes >', 'opt.ts', "lt: 'ge', ge: 'lt', gt: 'le', le: 'gt' };", "lt: 'gt', ge: 'lt', gt: 'le', le: 'gt' };"],
  ['loads shared across stores', 'opt.ts', "} else if (writesMem(i)) {\n        mem = new Map();", "} else if (writesMem(i)) {"],
  ['traps hoisted out of loops', 'opt.ts', "? !mayTrap(i) :", "? true :"],
  ['loads hoisted past writes', 'opt.ts', "const quiet = ![...l.body].some(b => b.insts.some(writesMem));", "const quiet = true;"],
  ['inlining assumes one return', 'opt.ts', "if (results.length > 1) {", "if (results.length > 99) {"],
  ['phi copies one after another', 'codegen.ts', "todo.forEach(p => value(p.args[n]));\n    todo.reverse().forEach(p => emit('local.set', { n: local.get(p) }));", "todo.forEach(p => { value(p.args[n]); emit('local.set', { n: local.get(p) }); });"],
  ['locals shared while both live', 'codegen.ts', "if (record) { node(i); for (const o of live) { node(i).add(o); node(o).add(i); } }", "if (record) node(i);"],
  ['calls reordered', 'codegen.ts', "writesMem(a) ? !isQuiet(b) :", "writesMem(a) ? false :"],
  ['char not sign-extended', 'lower.ts', "return un(size === 1 ? 'extend8_s' : 'extend16_s', 'i32', v);", "return size === 1 ? v : un('extend16_s', 'i32', v);"],
  ['int to long always unsigned', 'lower.ts', "un(fromSigned ? 'extend_i32_s' : 'extend_i32_u', 'i64', x.v)", "un('extend_i32_u', 'i64', x.v)"],
  ['mixed signs compare as signed', 'lower.ts', "return x.signed ? y : x;", "return x.signed ? x : y;"],
  ['switch jump table off by one', 'codegen.ts', "t.cases.indexOf(lo + i)", "t.cases.indexOf(lo + i + 1)"],
];

const root = new URL('..', import.meta.url).pathname;
const run = async ([name, file, from, to]: typeof MUTANTS[number]): Promise<{ bug: string; caught_by: string | null }> => {
  const dir = mkdtempSync(join(tmpdir(), 'c2w-mutant-'));
  for (const d of ['src', 'runtime', 'tests', 'package.json']) cpSync(join(root, d), join(dir, d), { recursive: true });
  const path = join(dir, 'src', file), src = readFileSync(path, 'utf8');
  if (src.split(from).length !== 2) throw new Error(`mutant "${name}" no longer matches ${file}`);
  writeFileSync(path, src.replace(from, () => to));
  const ok = (...args: string[]): boolean => spawnSync('node', args, { cwd: dir, timeout: 120_000 }).status === 0;
  const caught = !ok('--test', 'tests/programs.test.ts') ? 'test programs' : !ok('tests/fuzz.ts', '--count', '120') ? 'random programs' : null;
  return { bug: name, caught_by: caught };
};
const results = [];
for (const m of MUTANTS) { const r = await run(m); console.log(`${(r.caught_by ?? 'MISSED').padEnd(16)} ${r.bug}`); results.push(r); }
const caught = results.filter(r => r.caught_by).length;
writeFileSync(join(root, 'reports/mutants.json'), JSON.stringify({ planted: results.length, caught, results }, null, 2) + '\n');
console.log(`${caught} of ${results.length} caught`);
