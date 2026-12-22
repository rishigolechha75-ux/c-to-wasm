/** Constant evaluation with WebAssembly semantics. Returns null when the result would trap. */
import type { Ty } from './ir.ts';

type N = number | bigint;

export function foldBin(name: string, ty: Ty, a: N, b: N): N | null {
  if (ty === 'f32' || ty === 'f64') {
    const x = a as number, y = b as number, r = ty === 'f32' ? Math.fround : (v: number) => v;
    switch (name) {
      case 'add': return r(x + y); case 'sub': return r(x - y); case 'mul': return r(x * y); case 'div': return r(x / y);
      case 'eq': return +(x === y); case 'ne': return +(x !== y); case 'lt': return +(x < y);
      case 'gt': return +(x > y); case 'le': return +(x <= y); case 'ge': return +(x >= y);
    }
    return null;
  }
  const bits = ty === 'i64' ? 64 : 32;
  const s = (v: N): bigint => BigInt.asIntN(bits, BigInt(v)), u = (v: N): bigint => BigInt.asUintN(bits, BigInt(v));
  const out = (v: bigint): N => ty === 'i64' ? BigInt.asIntN(64, v) : Number(BigInt.asIntN(32, v));
  const x = s(a), y = s(b), ux = u(a), uy = u(b), sh = uy % BigInt(bits);
  switch (name) {
    case 'add': return out(x + y); case 'sub': return out(x - y); case 'mul': return out(x * y);
    case 'div_s': return y === 0n || (y === -1n && x === -(1n << BigInt(bits - 1))) ? null : out(x / y);
    case 'rem_s': return y === 0n ? null : out(x % y);
    case 'div_u': return uy === 0n ? null : out(ux / uy);
    case 'rem_u': return uy === 0n ? null : out(ux % uy);
    case 'and': return out(x & y); case 'or': return out(x | y); case 'xor': return out(x ^ y);
    case 'shl': return out(x << sh); case 'shr_s': return out(x >> sh); case 'shr_u': return out(ux >> sh);
    case 'eq': return +(x === y); case 'ne': return +(x !== y);
    case 'lt_s': return +(x < y); case 'gt_s': return +(x > y); case 'le_s': return +(x <= y); case 'ge_s': return +(x >= y);
    case 'lt_u': return +(ux < uy); case 'gt_u': return +(ux > uy); case 'le_u': return +(ux <= uy); case 'ge_u': return +(ux >= uy);
  }
  return null;
}

export function foldUn(name: string, to: Ty, v: N): N | null {
  const r = to === 'f32' ? Math.fround : (x: number) => x;
  switch (name) {
    case 'eqz': return +(BigInt(v) === 0n);
    case 'wrap_i64': return Number(BigInt.asIntN(32, v as bigint));
    case 'extend_i32_s': return BigInt(v);
    case 'extend_i32_u': return BigInt.asUintN(32, BigInt(v));
    case 'extend8_s': return ((v as number) << 24) >> 24;
    case 'extend16_s': return ((v as number) << 16) >> 16;
    case 'neg': return -(v as number);
    case 'abs': return Math.abs(v as number);
    case 'sqrt': return r(Math.sqrt(v as number));
    case 'floor': return Math.floor(v as number);
    case 'ceil': return Math.ceil(v as number);
    case 'trunc': return Math.trunc(v as number);
    case 'demote_f64': return Math.fround(v as number);
    case 'promote_f32': return v;
    case 'convert_i32_s': return r(v as number);
    case 'convert_i32_u': return r((v as number) >>> 0);
    // Converting an i64 to f32 through f64 would round twice, so only do it when f64 is exact.
    case 'convert_i64_s': case 'convert_i64_u': {
      const n = name.endsWith('u') ? BigInt.asUintN(64, v as bigint) : v as bigint;
      return to === 'f64' || (n < 1n << 53n && n > -(1n << 53n)) ? r(Number(n)) : null;
    }
  }
  if (name.startsWith('trunc_sat')) {
    const x = v as number, signed = name.endsWith('_s'), bits = to === 'i64' ? 64n : 32n;
    if (Number.isNaN(x)) return to === 'i64' ? 0n : 0;
    const lo = signed ? -(1n << (bits - 1n)) : 0n, hi = (signed ? 1n << (bits - 1n) : 1n << bits) - 1n;
    let n = x === Infinity ? hi : x === -Infinity ? lo : BigInt(Math.trunc(x));
    n = n < lo ? lo : n > hi ? hi : n;
    return to === 'i64' ? BigInt.asIntN(64, n) : Number(BigInt.asIntN(32, n));
  }
  return null;
}
