/** Tokeniser plus a small preprocessor (#define, #undef, #ifdef/#ifndef/#else/#endif; #include is ignored). */
import { CompileError } from './types.ts';

export type TokKind = 'id' | 'kw' | 'int' | 'float' | 'str' | 'punct' | 'eof';
export interface Token {
  k: TokKind;
  text: string;
  line: number;
  col: number;
  /** first token on its line, which is where a directive may start */
  bol: boolean;
  /** whitespace before it: separates `#define F (x)` from `#define F(x)` */
  spaced: boolean;
  int?: bigint;
  num?: number;
  suffix?: string;
  bytes?: number[];
}

const KEYWORDS = new Set(('void char short int long float double signed unsigned struct union enum typedef static ' +
  'extern const volatile register inline if else while do for switch case default break continue return sizeof goto').split(' '));
const PUNCT = ['...', '<<=', '>>=', '->', '++', '--', '<<', '>>', '<=', '>=', '==', '!=', '&&', '||', '+=', '-=', '*=',
  '/=', '%=', '&=', '|=', '^=', '##', '#', '+', '-', '*', '/', '%', '=', '<', '>', '!', '~', '&', '|', '^', '?', ':', ';',
  ',', '.', '(', ')', '[', ']', '{', '}'];
const ESC: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, "'": 39, '"': 34, '?': 63 };

export function tokenize(src: string): Token[] {
  const toks: Token[] = [];
  let i = 0, line = 1, lineStart = 0, bol = true, spaced = false;
  const fail = (m: string): never => { throw new CompileError(m, { line, col: i - lineStart + 1 }); };
  const newline = (): void => { line++; lineStart = i; };

  const escape = (): number => {
    const c = src[i++];
    if (c === 'x') {
      const m = /^[0-9a-fA-F]+/.exec(src.slice(i, i + 8)) ?? fail('bad \\x escape');
      i += m[0].length;
      return parseInt(m[0], 16) & 255;
    }
    if (c >= '0' && c <= '7') {
      const m = /^[0-7]{1,3}/.exec(src.slice(i - 1, i + 2))!;
      i += m[0].length - 1;
      return parseInt(m[0], 8) & 255;
    }
    return ESC[c] ?? fail(`unknown escape \\${c}`);
  };

  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { i++; newline(); bol = true; continue; }
    if (c === '\\' && src[i + 1] === '\n') { i += 2; newline(); spaced = true; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; spaced = true; continue; }
    if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) fail('unterminated comment');
      while (i < end + 2) if (src[i++] === '\n') newline();
      spaced = true;
      continue;
    }
    const start = i;
    const tok: Token = { k: 'punct', text: '', line, col: i - lineStart + 1, bol, spaced };
    bol = spaced = false;
    if (/[A-Za-z_]/.test(c)) {
      while (i < src.length && /\w/.test(src[i])) i++;
      tok.text = src.slice(start, i);
      tok.k = KEYWORDS.has(tok.text) ? 'kw' : 'id';
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const rest = src.slice(i, i + 80);
      const f = /^(\d+\.\d*|\.\d+|\d+(?=[eE][-+]?\d))([eE][-+]?\d+)?([fFlL]?)/.exec(rest);
      const n = /^(0[xX][0-9a-fA-F]+|\d+)([uUlL]*)/.exec(rest)!;
      if (f) {
        tok.k = 'float'; tok.num = Number(f[1] + (f[2] ?? '')); tok.suffix = f[3].toLowerCase();
        i += f[0].length;
      } else {
        tok.k = 'int'; tok.suffix = n[2].toLowerCase();
        const octal = /^0[0-7]+$/.test(n[1]);
        tok.int = octal ? BigInt('0o' + n[1].slice(1)) : BigInt(n[1]);
        if (n[1] !== '0' && !/^0[xX]/.test(n[1]) && !octal) tok.suffix += 'd'; // decimal literals never become unsigned
        i += n[0].length;
      }
      if (/\w/.test(src[i] ?? '')) fail('bad number');
      tok.text = src.slice(start, i);
    } else if (c === '"' || c === "'") {
      i++;
      const bytes: number[] = [];
      while (src[i] !== c) {
        if (i >= src.length || src[i] === '\n') fail(`unterminated ${c === '"' ? 'string' : 'character'}`);
        if (src[i] === '\\') { i++; bytes.push(escape()); }
        else {
          const ch = String.fromCodePoint(src.codePointAt(i)!);
          bytes.push(...new TextEncoder().encode(ch));
          i += ch.length;
        }
      }
      i++;
      tok.text = src.slice(start, i);
      if (c === '"') { tok.k = 'str'; tok.bytes = bytes; }
      else {
        if (bytes.length !== 1) fail('character constant must be one byte');
        tok.k = 'int'; tok.int = BigInt((bytes[0] << 24) >> 24); tok.suffix = 'd';
      }
    } else {
      const p = PUNCT.find(p => src.startsWith(p, i)) ?? fail(`unexpected character ${JSON.stringify(c)}`);
      i += p.length;
      tok.text = p;
    }
    toks.push(tok);
  }
  toks.push({ k: 'eof', text: 'end of file', line, col: i - lineStart + 1, bol: true, spaced: false });
  return toks;
}

interface Macro { params: string[] | null; body: Token[] }

export function preprocess(toks: Token[], predefined: Record<string, string> = {}): Token[] {
  const macros = new Map<string, Macro>();
  for (const [name, text] of Object.entries(predefined)) macros.set(name, { params: null, body: tokenize(text).slice(0, -1) });
  const out: Token[] = [];
  const conds: { on: boolean; outer: boolean }[] = [];
  let i = 0;

  /** Expand macros in a token list. `hidden` stops a macro from expanding inside itself. */
  function expand(list: Token[], hidden: Set<string>): Token[] {
    const res: Token[] = [];
    for (let p = 0; p < list.length; p++) {
      const t = list[p];
      const m = t.k === 'id' && !hidden.has(t.text) ? macros.get(t.text) : undefined;
      if (!m) { res.push(t); continue; }
      let body = m.body;
      if (m.params) {
        if (list[p + 1]?.text !== '(') { res.push(t); continue; }
        const args: Token[][] = [[]];
        let depth = 0, q = p + 1;
        for (; q < list.length; q++) {
          const a = list[q];
          if (a.text === '(' && a.k === 'punct' && depth++ === 0) continue;
          if (a.text === ')' && a.k === 'punct' && --depth === 0) break;
          if (a.text === ',' && a.k === 'punct' && depth === 1) args.push([]);
          else args[args.length - 1].push(a);
        }
        if (q >= list.length) throw new CompileError(`unterminated call to macro ${t.text}`, t);
        if (m.params.length === 0 && args.length === 1 && args[0].length === 0) args.pop();
        if (args.length !== m.params.length) throw new CompileError(`macro ${t.text} expects ${m.params.length} argument(s)`, t);
        const done = args.map(a => expand(a, hidden));
        body = body.flatMap(b => {
          const at = b.k === 'id' ? m.params!.indexOf(b.text) : -1;
          return at >= 0 ? done[at] : [b];
        });
        p = q;
      }
      // report errors at the place the macro was used
      res.push(...expand(body.map(b => ({ ...b, line: t.line, col: t.col })), new Set(hidden).add(t.text)));
    }
    return res;
  }

  let run: Token[] = [];
  const flush = (): void => { out.push(...expand(run, new Set())); run = []; };
  while (toks[i].k !== 'eof') {
    const t = toks[i];
    if (!(t.bol && t.text === '#')) {
      if (conds.every(c => c.on)) run.push(t);
      i++;
      continue;
    }
    const dir: Token[] = [];
    for (i++; !toks[i].bol; i++) dir.push(toks[i]);
    const [d, name] = dir;
    const active = conds.every(c => c.on);
    switch (d?.text) {
      case 'ifdef': case 'ifndef':
        flush();
        conds.push({ on: macros.has(name?.text) === (d.text === 'ifdef'), outer: active });
        break;
      case 'else':
        if (!conds.length) throw new CompileError('#else without #ifdef', d);
        conds[conds.length - 1].on = !conds[conds.length - 1].on;
        break;
      case 'endif':
        if (!conds.pop()) throw new CompileError('#endif without #ifdef', d);
        break;
      case 'include': case 'pragma': break;
      case 'undef': if (active) { flush(); macros.delete(name?.text); } break;
      case 'define': {
        if (!active) break;
        if (!name || (name.k !== 'id' && name.k !== 'kw')) throw new CompileError('#define needs a name', d);
        flush();
        let params: string[] | null = null, at = 2;
        if (dir[2]?.text === '(' && !dir[2].spaced) {
          params = [];
          for (at = 3; dir[at] && dir[at].text !== ')'; at++) if (dir[at].text !== ',') params.push(dir[at].text);
          if (!dir[at]) throw new CompileError('missing ) in macro parameters', name);
          at++;
        }
        const body = dir.slice(at);
        const bad = body.find(b => b.text === '#' || b.text === '##');
        if (bad) throw new CompileError(`${bad.text} in macros is not supported`, bad);
        macros.set(name.text, { params, body });
        break;
      }
      default: if (d && active) throw new CompileError(`#${d.text} is not supported`, d);
    }
  }
  if (conds.length) throw new CompileError('missing #endif', toks[i]);
  flush();
  out.push(toks[i]);
  return out;
}
