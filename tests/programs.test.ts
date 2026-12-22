import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { PASSES } from '../src/opt.ts';
import type { PassName } from '../src/opt.ts';
import { hasClang, native, ours } from './helpers.ts';

const dir = new URL('./programs/', import.meta.url);
for (const file of readdirSync(dir).filter(f => f.endsWith('.c'))) {
  const src = readFileSync(new URL(file, dir), 'utf8');
  test(`${file} behaves as it does under clang`, { skip: !hasClang && 'clang not found' }, async () => {
    const want = native(src);
    for (const level of [0, 1, 2] as const) {
      const got = await ours(src, { level });
      assert.equal(got.trap, null, `-O${level} trapped`);
      assert.equal(got.out, want.out, `output at -O${level}`);
      assert.equal(got.code, want.code, `exit code at -O${level}`);
    }
    for (const pass of [...Object.keys(PASSES), 'inline'] as (PassName | 'inline')[]) {
      assert.equal((await ours(src, { skip: [pass] })).out, want.out, `without ${pass}`);
    }
  });
}
