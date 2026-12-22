/** The host side of the C library: output, maths and exit. Works in Node and in a browser worker. */

export class Exit extends Error {
  code: number;
  constructor(code: number) { super(`exit(${code})`); this.code = code; }
}

/** Exact value of a double times 10^digits, rounded half to even as C's printf does. */
function scaled(x: number, digits: number): bigint {
  const d = new DataView(new ArrayBuffer(8));
  d.setFloat64(0, Math.abs(x));
  const bits = d.getBigUint64(0), e = Number(bits >> 52n & 2047n);
  const mant = (bits & ((1n << 52n) - 1n)) | (e ? 1n << 52n : 0n), exp = (e || 1) - 1075;
  let num = mant, den = 1n;
  if (exp >= 0) num <<= BigInt(exp); else den <<= BigInt(-exp);
  if (digits >= 0) num *= 10n ** BigInt(digits); else den *= 10n ** BigInt(-digits);
  const q = num / den, twice = (num % den) * 2n;
  return twice > den || (twice === den && q & 1n) ? q + 1n : q;
}
function fixed(x: number, prec: number): string {
  const s = scaled(x, prec).toString().padStart(prec + 1, '0');
  return prec ? `${s.slice(0, -prec)}.${s.slice(-prec)}` : s;
}
/** Decimal digits and exponent for %e with `prec` digits after the point. */
function scientific(x: number, prec: number): { digits: string; exp: number } {
  if (x === 0) return { digits: '0'.repeat(prec + 1), exp: 0 };
  let exp = Math.floor(Math.log10(Math.abs(x)));
  for (;;) {
    const s = scaled(x, prec - exp).toString();
    if (s.length === prec + 1) return { digits: s, exp };
    exp += s.length > prec + 1 ? 1 : -1;
  }
}
function expText(x: number, prec: number): string {
  const { digits, exp } = scientific(x, prec);
  return `${digits[0]}${prec ? '.' + digits.slice(1) : ''}e${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
}

/** Format like printf. `args` is the address of 8-byte argument cells. */
export function format(mem: DataView, fmt: number, args: number): number[] {
  const out: number[] = [];
  const text = (s: string): void => { for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i)); };
  let p = fmt;
  const next = (): string => String.fromCharCode(mem.getUint8(p++));
  for (;;) {
    let c = next();
    if (c === '\0') return out;
    if (c !== '%') { out.push(mem.getUint8(p - 1)); continue; }
    let flags = '';
    for (c = next(); '-+ 0#'.includes(c); c = next()) flags += c;
    const number = (): number => {
      if (c === '*') { const v = mem.getInt32(args, true); args += 8; c = next(); return v; }
      let n = 0;
      for (; c >= '0' && c <= '9'; c = next()) n = n * 10 + Number(c);
      return n;
    };
    let width = number();
    if (width < 0) { width = -width; flags += '-'; }
    let prec = -1;
    if (c === '.') { c = next(); prec = number(); }
    let long = false;
    for (; 'lhzjt'.includes(c); c = next()) if (c !== 'h') long = true;
    if (c === '%') { out.push(37); continue; }
    if (c === '\0') return out;

    let sign = '', body = '', bytes: number[] | null = null, numeric = true;
    const plus = (neg: boolean): string => neg ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
    switch (c) {
      case 'd': case 'i': {
        const v = long ? mem.getBigInt64(args, true) : BigInt(mem.getInt32(args, true));
        sign = plus(v < 0n); body = (v < 0n ? -v : v).toString();
        break;
      }
      case 'u': case 'x': case 'X': case 'o': {
        const v = long ? mem.getBigUint64(args, true) : BigInt(mem.getUint32(args, true));
        body = v.toString(c === 'u' ? 10 : c === 'o' ? 8 : 16);
        if (c === 'X') body = body.toUpperCase();
        if (flags.includes('#') && v) sign = c === 'o' ? '0' : c === 'u' ? '' : '0' + c;
        break;
      }
      case 'p': body = mem.getUint32(args, true).toString(16); sign = '0x'; break;
      case 'c': bytes = [mem.getUint8(args)]; numeric = false; break;
      case 's': {
        bytes = []; numeric = false;
        const at = mem.getUint32(args, true);
        for (let i = 0; prec < 0 || i < prec; i++) { const b = mem.getUint8(at + i); if (!b) break; bytes.push(b); }
        break;
      }
      case 'f': case 'F': case 'e': case 'E': case 'g': case 'G': {
        const v = mem.getFloat64(args, true);
        sign = plus(v < 0 || Object.is(v, -0));
        if (!Number.isFinite(v)) { body = Number.isNaN(v) ? 'nan' : 'inf'; if (Number.isNaN(v)) sign = plus(false); flags = flags.replace('0', ''); }
        else if (c === 'f' || c === 'F') body = fixed(v, prec < 0 ? 6 : prec);
        else if (c === 'e' || c === 'E') body = expText(v, prec < 0 ? 6 : prec);
        else {
          const n = prec < 0 ? 6 : prec || 1, { exp } = scientific(v, n - 1);
          body = exp < -4 || exp >= n ? expText(v, n - 1) : fixed(v, n - 1 - exp);
          if (!flags.includes('#')) body = body.replace(/^([^.e]*)(\.\d*?)0*(e.*)?$/, (_, a: string, b: string, e: string) => a + (b === '.' ? '' : b) + (e ?? ''));
        }
        if (c < 'a') body = body.toUpperCase();
        break;
      }
      default: throw new Error(`printf: %${c} is not supported`);
    }
    args += 8;
    if (bytes === null) {
      if ('diuxXo'.includes(c) && prec >= 0) { body = prec === 0 && body === '0' ? '' : body.padStart(prec, '0'); flags = flags.replace('0', ''); }
      if (numeric && flags.includes('0') && !flags.includes('-')) body = body.padStart(width - sign.length, '0');
      bytes = [];
      for (const ch of sign + body) bytes.push(ch.charCodeAt(0));
    }
    const pad = ' '.repeat(Math.max(0, width - bytes.length));
    if (!flags.includes('-')) text(pad);
    out.push(...bytes);
    if (flags.includes('-')) text(pad);
  }
}

export interface HostOptions {
  write: (bytes: Uint8Array) => void;
  input?: Uint8Array;
  draw?: (pixels: Uint8ClampedArray, width: number, height: number) => void;
}

export interface Host { imports: WebAssembly.Imports; attach(m: WebAssembly.Memory): void; flush(): void }

export const HOST_FUNCTIONS = ['printf', 'sprintf', 'snprintf', 'putchar', 'puts', 'getchar', 'exit', 'abort', 'sin', 'cos', 'tan',
  'atan', 'atan2', 'exp', 'log', 'pow', 'fmod', 'now_ms', 'draw'];

export function makeHost(o: HostOptions): Host {
  let memory!: WebAssembly.Memory;
  let view: DataView | null = null;
  const mem = (): DataView => view && view.buffer === memory.buffer ? view : (view = new DataView(memory.buffer)); // growing replaces the buffer
  let buf: number[] = [], inputAt = 0;
  const flush = (): void => { if (buf.length) { o.write(Uint8Array.from(buf)); buf = []; } };
  const put = (b: number[]): void => { for (const x of b) buf.push(x); if (buf.length > 8192) flush(); };
  const store = (at: number, b: number[], room: number): number => {
    const m = mem(), n = Math.min(b.length, room - 1);
    for (let i = 0; i < n; i++) m.setUint8(at + i, b[i]);
    if (room > 0) m.setUint8(at + n, 0);
    return b.length;
  };
  const env = {
    printf: (f: number, a: number) => { const b = format(mem(), f >>> 0, a >>> 0); put(b); return b.length; },
    sprintf: (to: number, f: number, a: number) => store(to >>> 0, format(mem(), f >>> 0, a >>> 0), Infinity),
    snprintf: (to: number, n: bigint, f: number, a: number) => store(to >>> 0, format(mem(), f >>> 0, a >>> 0), Number(n)),
    putchar: (c: number) => { put([c & 255]); return c & 255; },
    puts: (s: number) => { const b: number[] = []; for (let p = s >>> 0, m = mem(), c; (c = m.getUint8(p++));) b.push(c); b.push(10); put(b); return 0; },
    getchar: () => o.input && inputAt < o.input.length ? o.input[inputAt++] : -1,
    exit: (code: number) => { throw new Exit(code); },
    abort: () => { throw new Exit(134); },
    sin: Math.sin, cos: Math.cos, tan: Math.tan, atan: Math.atan, atan2: Math.atan2, exp: Math.exp, log: Math.log, pow: Math.pow,
    fmod: (a: number, b: number) => a % b,
    now_ms: () => performance.now(),
    draw: (p: number, w: number, h: number) => { flush(); o.draw?.(new Uint8ClampedArray(memory.buffer.slice(p >>> 0, (p >>> 0) + w * h * 4)), w, h); },
  };
  return { imports: { env }, attach: m => { memory = m; }, flush };
}

export interface RunResult { code: number; trap: string | null; ms: number }

/** Instantiate a compiled program and call main. */
export async function runWasm(bytes: Uint8Array, o: HostOptions): Promise<RunResult> {
  const host = makeHost(o);
  const { instance } = await WebAssembly.instantiate(bytes as BufferSource, host.imports) as unknown as WebAssembly.WebAssemblyInstantiatedSource;
  host.attach(instance.exports.memory as WebAssembly.Memory);
  const start = performance.now();
  let code = 0, trap: string | null = null;
  try {
    code = Number((instance.exports.main as () => number | undefined)() ?? 0) & 255;
  } catch (e) {
    if (e instanceof Exit) code = e.code & 255;
    else if (e instanceof WebAssembly.RuntimeError || e instanceof RangeError) { trap = e.message; code = 134; }
    else throw e;
  }
  const ms = performance.now() - start;
  host.flush();
  return { code, trap, ms };
}
