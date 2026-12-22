/** Binary and text output. Both are driven by the same instruction list. */
import { sigKey } from './codegen.ts';
import type { WasmFunc, Wi } from './codegen.ts';
import type { Module, Ty } from './ir.ts';

const TYPE: Record<Ty, number> = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c };
const OPS: Record<string, number> = {
  unreachable: 0x00, block: 0x02, loop: 0x03, if: 0x04, else: 0x05, end: 0x0b, br: 0x0c, br_if: 0x0d, br_table: 0x0e,
  return: 0x0f, call: 0x10, call_indirect: 0x11, drop: 0x1a, select: 0x1b,
  'local.get': 0x20, 'local.set': 0x21, 'local.tee': 0x22, 'global.get': 0x23, 'global.set': 0x24,
  'memory.size': 0x3f, 'memory.grow': 0x40, 'i32.const': 0x41, 'i64.const': 0x42, 'f32.const': 0x43, 'f64.const': 0x44,
};
const series = (start: number, prefix: string, names: string): void => { names.split(' ').forEach((n, i) => { OPS[`${prefix}${n}`] = start + i; }); };
series(0x28, '', 'i32.load i64.load f32.load f64.load i32.load8_s i32.load8_u i32.load16_s i32.load16_u i64.load8_s i64.load8_u ' +
  'i64.load16_s i64.load16_u i64.load32_s i64.load32_u i32.store i64.store f32.store f64.store i32.store8 i32.store16 i64.store8 i64.store16 i64.store32');
const INT_CMP = 'eqz eq ne lt_s lt_u gt_s gt_u le_s le_u ge_s ge_u';
series(0x45, 'i32.', INT_CMP);
series(0x50, 'i64.', INT_CMP);
series(0x5b, 'f32.', 'eq ne lt gt le ge');
series(0x61, 'f64.', 'eq ne lt gt le ge');
const INT_OPS = 'clz ctz popcnt add sub mul div_s div_u rem_s rem_u and or xor shl shr_s shr_u rotl rotr';
const FLOAT_OPS = 'abs neg ceil floor trunc nearest sqrt add sub mul div min max copysign';
series(0x67, 'i32.', INT_OPS);
series(0x79, 'i64.', INT_OPS);
series(0x8b, 'f32.', FLOAT_OPS);
series(0x99, 'f64.', FLOAT_OPS);
series(0xa7, '', 'i32.wrap_i64 i32.trunc_f32_s i32.trunc_f32_u i32.trunc_f64_s i32.trunc_f64_u i64.extend_i32_s i64.extend_i32_u ' +
  'i64.trunc_f32_s i64.trunc_f32_u i64.trunc_f64_s i64.trunc_f64_u f32.convert_i32_s f32.convert_i32_u f32.convert_i64_s ' +
  'f32.convert_i64_u f32.demote_f64 f64.convert_i32_s f64.convert_i32_u f64.convert_i64_s f64.convert_i64_u f64.promote_f32');
series(0xc0, '', 'i32.extend8_s i32.extend16_s');
/** Opcodes behind the 0xfc prefix. */
const LONG_OPS: Record<string, number> = {};
('i32.trunc_sat_f32_s i32.trunc_sat_f32_u i32.trunc_sat_f64_s i32.trunc_sat_f64_u i64.trunc_sat_f32_s i64.trunc_sat_f32_u ' +
  'i64.trunc_sat_f64_s i64.trunc_sat_f64_u').split(' ').forEach((n, i) => { LONG_OPS[n] = i; });

export function uleb(n: number): number[] {
  const out: number[] = [];
  do { const b = n % 128; n = Math.floor(n / 128); out.push(n ? b | 128 : b); } while (n);
  return out;
}
export function sleb(v: number | bigint): number[] {
  let n = BigInt(v);
  const out: number[] = [];
  for (;;) {
    const b = Number(n & 127n);
    n >>= 7n;
    if ((n === 0n && !(b & 64)) || (n === -1n && b & 64)) { out.push(b); return out; }
    out.push(b | 128);
  }
}
const vec = (items: number[][]): number[] => [...uleb(items.length), ...items.flat()];
const str = (s: string): number[] => { const b = [...new TextEncoder().encode(s)]; return [...uleb(b.length), ...b]; };
const float = (v: number, size: 4 | 8): number[] => {
  const d = new DataView(new ArrayBuffer(size));
  if (size === 4) d.setFloat32(0, v, true); else d.setFloat64(0, v, true);
  return [...new Uint8Array(d.buffer)];
};

export function encode(m: Module, funcs: WasmFunc[]): Uint8Array {
  const sigs = new Map<string, number>(), sigBytes: number[][] = [];
  const sig = (params: Ty[], ret: Ty | null): number => {
    const key = sigKey(params, ret);
    let i = sigs.get(key);
    if (i === undefined) {
      i = sigBytes.push([0x60, ...vec(params.map(p => [TYPE[p]])), ...vec(ret ? [[TYPE[ret]]] : [])]) - 1;
      sigs.set(key, i);
    }
    return i;
  };
  const imports = [...m.imports.values()];
  const index = new Map<string, number>([...imports, ...funcs].map((f, i) => [f.name, i]));
  const importSec = imports.map(i => [...str('env'), ...str(i.name), 0x00, ...uleb(sig(i.sig.params, i.sig.ret))]);
  const funcSec = funcs.map(f => uleb(sig(f.params, f.ret)));

  const code = funcs.map(f => {
    const out: number[] = [];
    for (const w of f.code) {
      if (w.op in LONG_OPS) { out.push(0xfc, LONG_OPS[w.op]); continue; }
      if (w.op === 'memory.copy') { out.push(0xfc, 10, 0, 0); continue; }
      if (w.op === 'memory.fill') { out.push(0xfc, 11, 0); continue; }
      const byte = OPS[w.op];
      if (byte === undefined) throw new Error(`internal: no encoding for ${w.op}`);
      out.push(byte);
      switch (w.op) {
        case 'block': case 'loop': case 'if': out.push(0x40); break;
        case 'br_table': out.push(...vec(w.list!.map(uleb)), ...uleb(Number(w.n))); break;
        case 'call': out.push(...uleb(index.get(w.name!)!)); break;
        case 'call_indirect': {
          const [p, r] = w.name!.split(' -> ');
          out.push(...uleb(sig(p ? p.split(' ') as Ty[] : [], (r || null) as Ty | null)), 0);
          break;
        }
        case 'memory.size': case 'memory.grow': out.push(0); break;
        case 'i32.const': case 'i64.const': out.push(...sleb(w.n!)); break;
        case 'f32.const': out.push(...float(Number(w.n), 4)); break;
        case 'f64.const': out.push(...float(Number(w.n), 8)); break;
        default:
          if (w.m !== undefined) out.push(...uleb(w.m), ...uleb(Number(w.n)));
          else if (w.n !== undefined) out.push(...uleb(Number(w.n)));
      }
    }
    const runs: number[][] = [];
    for (let i = 0; i < f.locals.length;) { let j = i; while (f.locals[j] === f.locals[i]) j++; runs.push([...uleb(j - i), TYPE[f.locals[i]]]); i = j; }
    const bytes = [...vec(runs), ...out, 0x0b];
    return [...uleb(bytes.length), ...bytes];
  });

  const pages = Math.ceil(m.heapBase / 65536) + 1;
  const out: number[] = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const section = (id: number, body: number[]): void => { out.push(id, ...uleb(body.length)); for (const b of body) out.push(b); };
  section(1, vec(sigBytes));
  if (imports.length) section(2, vec(importSec));
  section(3, vec(funcSec));
  section(4, vec([[0x70, 0x00, ...uleb(m.table.length + 1)]]));
  section(5, vec([[0x01, ...uleb(pages), ...uleb(16384)]]));
  section(6, vec([[TYPE.i32, 1, 0x41, ...sleb(m.stackSize), 0x0b]]));
  section(7, vec([[...str('memory'), 2, 0], ...funcs.filter(f => f.exported).map(f => [...str(f.name), 0, ...uleb(index.get(f.name)!)])]));
  if (m.table.length) section(9, vec([[0, 0x41, 1, 0x0b, ...vec(m.table.map(n => uleb(index.get(n)!)))]]));
  section(10, vec(code));
  if (m.data.length) section(11, vec(m.data.map(d => [0, 0x41, ...sleb(d.at), 0x0b, ...uleb(d.bytes.length), ...d.bytes])));
  return Uint8Array.from(out);
}

const wat = (w: Wi): string => {
  if (w.op === 'br_table') return `br_table ${w.list!.join(' ')} ${w.n}`;
  if (w.op === 'call') return `call $${w.name}`;
  if (w.op === 'call_indirect') { const [p, r] = w.name!.split(' -> '); return `call_indirect${p ? ` (param ${p})` : ''}${r ? ` (result ${r})` : ''}`; }
  if (w.m !== undefined) return w.op + (w.n ? ` offset=${w.n}` : '');
  if (w.op === 'global.get' || w.op === 'global.set') return `${w.op} $sp`;
  const v = w.n === undefined ? '' : ' ' + (Object.is(w.n, -0) ? '-0' : Number.isNaN(w.n) ? 'nan' : String(w.n).replace('Infinity', 'inf'));
  return w.op + v;
};

export function toWat(m: Module, funcs: WasmFunc[]): string {
  const sig = (p: Ty[], r: Ty | null): string => (p.length ? ` (param ${p.join(' ')})` : '') + (r ? ` (result ${r})` : '');
  const out = ['(module'];
  for (const i of m.imports.values()) out.push(`  (import "env" "${i.name}" (func $${i.name}${sig(i.sig.params, i.sig.ret)}))`);
  out.push(`  (memory (export "memory") ${Math.ceil(m.heapBase / 65536) + 1} 16384)`, `  (global $sp (mut i32) (i32.const ${m.stackSize}))`,
    `  (table ${m.table.length + 1} funcref)`);
  if (m.table.length) out.push(`  (elem (i32.const 1) ${m.table.map(n => '$' + n).join(' ')})`);
  for (const f of funcs) {
    out.push(`  (func $${f.name}${f.exported ? ` (export "${f.name}")` : ''}${sig(f.params, f.ret)}`);
    if (f.locals.length) out.push(`    (local ${f.locals.join(' ')})`);
    let depth = 2;
    for (const w of f.code) {
      if (w.op === 'end' || w.op === 'else') depth--;
      out.push('  '.repeat(depth) + wat(w));
      if (w.op === 'block' || w.op === 'loop' || w.op === 'if' || w.op === 'else') depth++;
    }
    out.push('  )');
  }
  for (const d of m.data) {
    out.push(`  (data (i32.const ${d.at}) "${[...d.bytes].map(b => b >= 32 && b < 127 && b !== 34 && b !== 92 ? String.fromCharCode(b) : '\\' + b.toString(16).padStart(2, '0')).join('')}")`);
  }
  return out.join('\n') + '\n)\n';
}
