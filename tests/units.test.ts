import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIBC } from '../src/cli.ts';
import { compile } from '../src/compile.ts';
import { sleb, uleb } from '../src/encode.ts';
import { foldBin, foldUn } from '../src/fold.ts';
import { format, runWasm } from '../src/host.ts';
import { showFunc } from '../src/ir.ts';
import { preprocess, tokenize } from '../src/lexer.ts';
import { CompileError } from '../src/types.ts';
import { check } from './fuzz.ts';
import { hasClang, ours } from './helpers.ts';

const main = (body: string, before = ''): string => `${before}\nint main(void) { ${body} return 0; }`;
const text = (src: string): string => preprocess(tokenize(src)).slice(0, -1).map(t => t.text).join(' ');

test('variable-length integers', () => {
  assert.deepEqual(uleb(624485), [0xe5, 0x8e, 0x26]);
  assert.deepEqual(sleb(-123456), [0xc0, 0xbb, 0x78]);
  assert.deepEqual([sleb(63), sleb(64), sleb(-64), sleb(-65)], [[63], [0xc0, 0], [0x40], [0xbf, 0x7f]]);
  assert.equal(sleb(-(1n << 63n)).length, 10);
});

test('constant folding follows wasm rules', () => {
  assert.equal(foldBin('add', 'i32', 2147483647, 1), -2147483648);
  assert.equal(foldBin('mul', 'i32', 65537, 65537), 131073);
  assert.equal(foldBin('div_s', 'i32', 1, 0), null);
  assert.equal(foldBin('div_s', 'i32', -2147483648, -1), null);
  assert.equal(foldBin('div_u', 'i32', -1, 2), 2147483647);
  assert.equal(foldBin('shl', 'i32', 1, 33), 2);
  assert.equal(foldBin('lt_u', 'i64', -1n, 1n), 0);
  assert.equal(foldUn('trunc_sat_f64_s', 'i32', 1e20), 2147483647);
  assert.equal(foldUn('trunc_sat_f64_u', 'i32', -5), 0);
  assert.equal(foldUn('convert_i64_s', 'f32', (1n << 60n) + 1n), null);
});

test('preprocessor', () => {
  assert.equal(text('#define A B\n#define B A\nA B'), 'A B');
  assert.equal(text('#define F(x, y) x + y\nF((1, 2), F(3, 4)) F'), '( 1 , 2 ) + 3 + 4 F');
  assert.equal(text('#define G (1)\nG'), '( 1 )');
  assert.equal(text('#ifdef X\nno\n#else\nyes\n#endif\n#ifndef X\nalso\n#endif'), 'yes also');
  assert.equal(text('a /* b\n c */ d // e\nf'), 'a d f');
});

test('printf rounds exactly, half to even', () => {
  const mem = new DataView(new ArrayBuffer(256));
  const fmt = (f: string, v: number): string => {
    [...f, '\0'].forEach((c, i) => mem.setUint8(i, c.charCodeAt(0)));
    mem.setFloat64(128, v, true);
    return String.fromCharCode(...format(mem, 0, 128));
  };
  assert.equal(fmt('%.0f', 2.5), '2');
  assert.equal(fmt('%.2f', 1.005), '1.00');
  assert.equal(fmt('%.20f', 0.1), '0.10000000000000000555');
  assert.equal(fmt('%f', 1e22), '10000000000000000000000.000000');
  assert.equal(fmt('%g', 100000), '100000');
  assert.equal(fmt('%g', 1000000), '1e+06');
  assert.equal(fmt('%.3e', 9.9996), '1.000e+01');
  assert.equal(fmt('%.17g', 5e-324), '4.9406564584124654e-324');
  assert.equal(fmt('%08.3f', -3.14159), '-003.142');
});

const errors: [string, string, RegExp, number?][] = [
  ['undeclared name', main('x = 1;'), /'x' is not declared/],
  ['missing semicolon', 'int main(void) {\n  int a = 1\n  return a;\n}', /expected ';' but found 'return'/, 3],
  ['wrong argument count', main('f(1);', 'int f(int a, int b) { return a + b; }'), /f takes 2 argument\(s\), but 1 given/],
  ['mixed pointers', main('int a; char *p = &a;'), /incompatible pointer types/],
  ['integer to pointer', main('int *p = 5;'), /without a cast/],
  ['unknown field', main('struct s v; v.z = 1;', 'struct s { int a; };'), /struct s has no field 'z'/],
  ['duplicate case', main('switch (1) { case 1: case 1: ; }'), /duplicate case 1/],
  ['break outside a loop', main('break;'), /break outside/],
  ['assigning to a value', main('1 = 2;'), /cannot be assigned/],
  ['void value', main('int a = f();', 'void f(void) {}'), /cannot convert 'void' to 'int'/],
  ['redeclared', main('int a; int a;'), /already declared/],
  ['never defined', main('g();', 'int g(void);'), /declared but never defined/],
  ['no main', 'int f(void) { return 1; }', /no 'main'/],
  ['goto', main('goto x;'), /goto is not supported/],
  ['bit-fields', 'struct s { int a : 3; };', /bit-fields are not supported/],
  ['non-constant global', 'int f(void) { return 1; } int g = f(); int main(void) { return 0; }', /must be constant/],
  ['too many initialisers', main('int a[2] = { 1, 2, 3 };'), /too many initialisers/],
  ['unterminated string', main('puts("abc);'), /unterminated string/],
];
for (const [name, src, want, line] of errors) {
  test(`error: ${name}`, () => {
    assert.throws(() => compile(src, LIBC), (e: unknown) => {
      assert.ok(e instanceof CompileError, `not a CompileError: ${(e as Error).stack}`);
      assert.match(e.message, want);
      assert.ok(e.line >= 1, 'points into the user program');
      if (line) assert.equal(e.line, line);
      return true;
    });
  });
}

test('a program can replace a library function', async () => {
  assert.equal((await ours(main('printf("%d", abs(-3));', 'int abs(int x) { return 77; }'))).out, '77');
});

test('traps are reported, not crashes', async () => {
  assert.match((await ours(main('int z = 0; printf("%d", 1 / z);'))).trap!, /divide by zero/);
  assert.match((await ours(main('int *p = (int *)0x7ffffff0; *p = 1;'))).trap!, /out of bounds/);
  assert.match((await ours(main('int (*f)(void) = NULL; f();'))).trap!, /null function|signature|table|function/);
  assert.ok((await ours('int f(int n) { int a[1000]; a[n % 1000] = n; return f(n + 1) + a[5]; } int main(void) { return f(0); }')).trap);
});

test('the stack pointer is restored on every path', async () => {
  const src = main('int t = 0; for (int i = 0; i < 200000; i++) t += f(i); printf("%d", t);',
    'void use(int *p) { p[0]++; } int f(int i) { int a[64]; a[0] = i; use(a); if (i % 3 == 0) return 1; for (;;) if (a[0]) return 2; }');
  assert.equal((await ours(src, { skip: ['inline'] })).out, String(66667 + 133333 * 2));
});

test('the optimiser removes what it should', () => {
  const ir = (src: string): string => showFunc(compile(src, LIBC).module.funcs.get('main')!);
  assert.match(ir('int sq(int x) { return x * x; } int main(void) { int a = 3, b = a + 4; return sq(b) - 7; }'), /^func main\(\) -> i32\nb\d+:\n  ret 42$/);
  const loop = ir('int main(void) { int n = getchar(), m = getchar(), t = 0; for (int i = 0; i < n; i++) t += (m * 37 + 5) ^ i; return t; }');
  const [before, after] = [loop.slice(0, loop.indexOf('phi')), loop.slice(loop.indexOf('phi'))];
  assert.match(before, /i32\.mul/);
  assert.doesNotMatch(after, /i32\.mul/);
});

test('unused library code is dropped', () => {
  const c = compile('int main(void) { return 3; }', LIBC);
  assert.deepEqual([...c.module.funcs.keys()], ['main']);
  assert.ok(c.wasm.length < 100, `${c.wasm.length} bytes`);
});

test('exit codes and input', async () => {
  let out = '';
  const c = compile(main('int ch; while ((ch = getchar()) != EOF) putchar(toupper(ch)); exit(7);'), LIBC);
  const r = await runWasm(c.wasm, { write: b => { out += Buffer.from(b); }, input: Buffer.from('hey') });
  assert.deepEqual([out, r.code], ['HEY', 7]);
});

test('40 random programs agree with clang', { skip: !hasClang && 'clang not found' }, async () => {
  for (let seed = 1; seed <= 40; seed++) assert.equal(await check(seed), null, `seed ${seed}`);
});
