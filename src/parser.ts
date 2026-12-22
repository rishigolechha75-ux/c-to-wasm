/** Recursive-descent parser. Types, typedefs, tags and enum constants are resolved here; expressions are typed later. */
import type { Expr, FuncDef, Pos, Program, Stmt, VarDecl } from './ast.ts';
import type { Token } from './lexer.ts';
import * as T from './types.ts';
import type { CType, FuncType, StructType } from './types.ts';
import { CompileError } from './types.ts';

const BINARY: Record<string, number> = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7,
  '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
};
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
const TYPE_WORDS = new Set('void char short int long float double signed unsigned struct union enum const volatile'.split(' '));
const STORAGE = new Set(['typedef', 'static', 'extern', 'register', 'inline']);

type Name = { k: 'typedef'; type: CType } | { k: 'enum'; value: bigint } | { k: 'var' };
interface Scope { names: Map<string, Name>; tags: Map<string, CType> }
interface Declarator { name: string; type: CType; params: string[]; pos: Token }

export function parse(toks: Token[]): Program {
  let p = 0;
  let anon = 0;
  const scopes: Scope[] = [{ names: new Map(), tags: new Map() }];
  const prog: Program = { funcs: [], protos: [], globals: [] };

  const peek = (): Token => toks[p];
  const at = (s: string): boolean => toks[p].text === s && (toks[p].k === 'punct' || toks[p].k === 'kw');
  const eat = (s: string): boolean => at(s) && (p++, true);
  const fail = (msg: string, pos: Pos = peek()): never => { throw new CompileError(msg, pos); };
  const expect = (s: string): Token => at(s) ? toks[p++] : fail(`expected '${s}' but found '${peek().text}'`);
  const here = (t: Pos = peek()): Pos => ({ line: t.line, col: t.col });
  const ident = (): Token => peek().k === 'id' ? toks[p++] : fail(`expected a name but found '${peek().text}'`);
  const lookup = (name: string): Name | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) { const n = scopes[i].names.get(name); if (n) return n; }
  };
  const declare = (name: string, n: Name): void => { scopes[scopes.length - 1].names.set(name, n); };
  const scoped = <R>(f: () => R): R => {
    scopes.push({ names: new Map(), tags: new Map() });
    try { return f(); } finally { scopes.pop(); }
  };

  // ------------------------------------------------------------------ types
  const startsType = (t = peek()): boolean =>
    (t.k === 'kw' && (TYPE_WORDS.has(t.text) || STORAGE.has(t.text))) || (t.k === 'id' && lookup(t.text)?.k === 'typedef');

  function specifiers(): { type: CType; storage: string | null } {
    const start = peek();
    let storage: string | null = null, type: CType | null = null;
    const words: string[] = [];
    for (;;) {
      const t = peek();
      if (t.k === 'kw' && STORAGE.has(t.text)) { p++; if (t.text !== 'register' && t.text !== 'inline') storage = t.text; }
      else if (at('const') || at('volatile')) p++;
      else if (at('struct') || at('union')) type = structSpec();
      else if (at('enum')) type = enumSpec();
      else if (t.k === 'kw' && TYPE_WORDS.has(t.text)) { words.push(t.text); p++; }
      else if (!type && !words.length && t.k === 'id' && lookup(t.text)?.k === 'typedef') {
        type = (lookup(t.text) as { type: CType }).type; p++;
      } else break;
    }
    if (type && words.length) fail('two types in one declaration', start);
    return { type: type ?? basicType(words, start), storage };
  }

  function basicType(words: string[], pos: Token): CType {
    if (!words.length) fail(`expected a type but found '${pos.text}'`, pos);
    const has = (w: string): boolean => words.includes(w);
    const signed = !has('unsigned');
    if (has('void')) return T.VOID;
    if (has('float')) return T.FLOAT;
    if (has('double')) return T.DOUBLE;
    if (has('char')) return { k: 'int', size: 1, signed };
    if (has('short')) return { k: 'int', size: 2, signed };
    if (has('long')) return { k: 'int', size: 8, signed };
    return { k: 'int', size: 4, signed };
  }

  function structSpec(): CType {
    const union = toks[p++].text === 'union';
    const tag = peek().k === 'id' ? toks[p++].text : null;
    let s: StructType | undefined;
    if (tag) {
      const depth = at('{') || at(';') ? scopes.length - 1 : 0; // a definition always belongs to the current scope
      for (let i = scopes.length - 1; i >= depth && !s; i--) s = scopes[i].tags.get(tag) as StructType | undefined;
    }
    if (!s) {
      s = { k: 'struct', tag: tag ?? `<anonymous ${++anon}>`, union, fields: null, size: 0, align: 1 };
      if (tag) scopes[scopes.length - 1].tags.set(tag, s);
    }
    if (at('{')) {
      const open = toks[p++];
      if (s.fields) fail(`${T.showType(s)} is already defined`, open);
      const members: { name: string; type: CType }[] = [];
      while (!eat('}')) {
        const base = specifiers().type;
        do {
          const d = declarator(base);
          complete(d.type, d.pos);
          if (at(':')) fail('bit-fields are not supported');
          if (members.some(m => m.name === d.name)) fail(`duplicate field '${d.name}'`, d.pos);
          members.push({ name: d.name, type: d.type });
        } while (eat(','));
        expect(';');
      }
      T.layoutStruct(s, members);
    }
    return s;
  }

  function enumSpec(): CType {
    p++;
    if (peek().k === 'id') p++;
    if (eat('{')) {
      let next = 0n;
      while (!at('}')) {
        const name = ident().text;
        if (eat('=')) next = constInt(conditional());
        declare(name, { k: 'enum', value: next++ });
        if (!eat(',')) break;
      }
      expect('}');
    }
    return T.INT;
  }

  /** Reject types with no known size where a value is needed. */
  function complete(t: CType, pos: Pos): void {
    if (t.k === 'void') fail("a variable cannot have type 'void'", pos);
    if (t.k === 'struct' && !t.fields) fail(`${T.showType(t)} is not defined`, pos);
    if (t.k === 'array') { if (t.len === null) fail('array size is missing', pos); complete(t.of, pos); }
    if (t.k === 'func') fail('a function cannot be stored in a variable; use a pointer', pos);
  }

  /** Parse a declarator such as `*(*f[3])(int)`. Built inside out: the result wraps the base type. */
  function declarator(base: CType, abstract = false): Declarator {
    while (eat('*')) { base = T.ptrTo(base); while (eat('const') || eat('volatile')); }
    const pos = peek();
    let name = '';
    let inner: ((t: CType) => Declarator) | null = null;
    const nested = at('(') && (toks[p + 1].text === '*' || toks[p + 1].text === '(' || (toks[p + 1].k === 'id' && !startsType(toks[p + 1])));
    if (nested) {
      p++;
      const from = p;
      for (let depth = 1; depth > 0; p++) { // skip it; it is parsed once the suffix after it is known
        if (peek().k === 'eof') fail('missing )', pos);
        if (at('(')) depth++; else if (at(')')) depth--;
      }
      inner = t => { const save = p; p = from; const d = declarator(t, abstract); expect(')'); p = save; return d; };
    } else if (peek().k === 'id') name = toks[p++].text;
    else if (!abstract) fail(`expected a name but found '${peek().text}'`);

    let params: string[] = [];
    const suffix = (t: CType): CType => {
      if (eat('[')) {
        const start = peek();
        const len = at(']') ? null : Number(constInt(conditional()));
        if (len !== null && len <= 0) fail('array size must be positive', start);
        expect(']');
        return { k: 'array', of: suffix(t), len };
      }
      if (at('(')) {
        const f = paramList();
        params = f.names;
        if (t.k === 'array' || t.k === 'func') fail('a function cannot return an array or function');
        return { k: 'func', ret: suffix(t), params: f.types, variadic: f.variadic };
      }
      return t;
    };
    const type = suffix(base);
    if (inner) { const d = inner(type); return { ...d, params: d.params.length ? d.params : params }; }
    return { name, type, params, pos };
  }

  function paramList(): { types: CType[]; names: string[]; variadic: boolean } {
    expect('(');
    const types: CType[] = [], names: string[] = [];
    let variadic = false;
    if (at('void') && toks[p + 1].text === ')') p++;
    while (!at(')')) {
      if (eat('...')) { variadic = true; break; }
      const d = declarator(specifiers().type, true);
      types.push(d.type.k === 'array' ? T.ptrTo(d.type.of) : d.type.k === 'func' ? T.ptrTo(d.type) : d.type);
      names.push(d.name);
      if (!eat(',')) break;
    }
    expect(')');
    return { types, names, variadic };
  }

  const typeName = (): CType => declarator(specifiers().type, true).type;

  // ------------------------------------------------------------ expressions
  function constInt(e: Expr): bigint {
    const v = evalConst(e);
    if (v === null) fail('expected a constant integer expression', e);
    return v!;
  }

  function expression(): Expr {
    let e = assignment();
    while (at(',')) { const pos = here(toks[p++]); e = { k: 'bin', op: ',', a: e, b: assignment(), ...pos }; }
    return e;
  }

  function assignment(): Expr {
    const a = conditional();
    const t = peek();
    if (t.k !== 'punct' || !ASSIGN.has(t.text)) return a;
    p++;
    return { k: 'assign', op: t.text === '=' ? null : t.text.slice(0, -1), a, b: assignment(), ...here(t) };
  }

  function conditional(): Expr {
    const c = binary(1);
    if (!at('?')) return c;
    const pos = here(toks[p++]);
    const a = expression();
    expect(':');
    return { k: 'cond', c, a, b: conditional(), ...pos };
  }

  function binary(min: number): Expr {
    let a = unary();
    for (;;) {
      const t = peek(), prec = t.k === 'punct' ? BINARY[t.text] : undefined;
      if (!prec || prec < min) return a;
      p++;
      a = { k: 'bin', op: t.text, a, b: binary(prec + 1), ...here(t) };
    }
  }

  function unary(): Expr {
    const t = peek(), pos = here();
    if (t.k === 'punct') {
      if (t.text === '++' || t.text === '--') { p++; return { k: 'inc', op: t.text[0] as '+', prefix: true, e: unary(), ...pos }; }
      if ('-+!~*&'.includes(t.text)) { p++; return { k: 'un', op: t.text as '-', e: unary(), ...pos }; }
      if (t.text === '(' && startsType(toks[p + 1])) {
        p++;
        const type = typeName();
        expect(')');
        if (at('{')) fail('compound literals are not supported');
        return { k: 'cast', type, e: unary(), ...pos };
      }
    }
    if (eat('sizeof')) {
      if (at('(') && startsType(toks[p + 1])) {
        p++;
        const type = typeName();
        expect(')');
        return { k: 'sizeof', type, e: null, ...pos };
      }
      return { k: 'sizeof', type: null, e: unary(), ...pos };
    }
    return postfix();
  }

  function postfix(): Expr {
    let e = primary();
    for (;;) {
      const pos = here();
      if (eat('[')) { const i = expression(); expect(']'); e = { k: 'index', a: e, i, ...pos }; }
      else if (eat('(')) {
        const args: Expr[] = [];
        while (!at(')')) { args.push(assignment()); if (!eat(',')) break; }
        expect(')');
        e = { k: 'call', fn: e, args, ...here(e) };
      } else if (at('.') || at('->')) { const arrow = toks[p++].text === '->'; e = { k: 'member', e, name: ident().text, arrow, ...pos }; }
      else if (at('++') || at('--')) e = { k: 'inc', op: toks[p++].text[0] as '+', prefix: false, e, ...pos };
      else return e;
    }
  }

  function primary(): Expr {
    const t = toks[p++], pos = here(t);
    switch (t.k) {
      case 'int': return { k: 'num', type: literalType(t), value: t.int!, ...pos };
      case 'float': return t.suffix === 'f'
        ? { k: 'num', type: T.FLOAT, value: Math.fround(t.num!), ...pos }
        : { k: 'num', type: T.DOUBLE, value: t.num!, ...pos };
      case 'str': {
        const bytes = [...t.bytes!];
        while (peek().k === 'str') bytes.push(...toks[p++].bytes!);
        return { k: 'str', bytes, ...pos };
      }
      case 'id': {
        const n = lookup(t.text);
        if (n?.k === 'enum') return { k: 'num', type: T.INT, value: n.value, ...pos };
        return { k: 'id', name: t.text, ...pos };
      }
    }
    if (t.text === '(' && t.k === 'punct') { const e = expression(); expect(')'); return e; }
    return fail(`expected an expression but found '${t.text}'`, t);
  }

  function literalType(t: Token): CType {
    const v = t.int!, s = t.suffix!, u = s.includes('u'), l = s.includes('l'), dec = s.includes('d');
    if (v >= 1n << 64n) fail('integer constant is too large', t);
    if (!l && !u && v < 1n << 31n) return T.INT;
    if (!l && (u || !dec) && v < 1n << 32n) return T.UINT;
    if (!u && v < 1n << 63n) return T.LONG;
    return T.ULONG;
  }

  function initializer(): Expr {
    if (!at('{')) return assignment();
    const pos = here(toks[p++]);
    const items: { at: string | number | null; value: Expr }[] = [];
    while (!at('}')) {
      let des: string | number | null = null;
      if (eat('.')) { des = ident().text; expect('='); }
      else if (eat('[')) { des = Number(constInt(conditional())); expect(']'); expect('='); }
      items.push({ at: des, value: initializer() });
      if (!eat(',')) break;
    }
    expect('}');
    return { k: 'init', items, ...pos };
  }

  // ------------------------------------------------------------- statements
  function declaration(global: boolean): VarDecl[] {
    const { type: base, storage } = specifiers();
    const vars: VarDecl[] = [];
    if (eat(';')) return vars;
    do {
      const d = declarator(base);
      if (storage === 'typedef') { declare(d.name, { k: 'typedef', type: d.type }); continue; }
      declare(d.name, { k: 'var' });
      if (d.type.k === 'func') {
        const type = d.type;
        if (global && at('{')) { functionBody(d, type); return vars; }
        prog.protos.push({ name: d.name, type });
        continue;
      }
      const init = eat('=') ? initializer() : null;
      if (d.type.k === 'array' && d.type.len === null && init) d.type = { ...d.type, len: initLength(init, d.type.of) };
      if (storage !== 'extern') complete(d.type, d.pos);
      vars.push({ name: d.name, type: d.type, init, storage: (storage as 'static' | 'extern' | null) ?? 'auto', ...here(d.pos) });
    } while (eat(','));
    expect(';');
    return vars;
  }

  function initLength(init: Expr, of: CType): number {
    if (init.k === 'str') return init.bytes.length + 1;
    if (init.k !== 'init') return fail('an array needs a { } initialiser', init);
    if (init.items.length === 1 && init.items[0].value.k === 'str' && of.k === 'int' && of.size === 1) return init.items[0].value.bytes.length + 1;
    let i = 0, max = 0;
    for (const it of init.items) { if (typeof it.at === 'number') i = it.at; max = Math.max(max, ++i); }
    return max;
  }

  function functionBody(d: Declarator, type: FuncType): void {
    if (type.variadic) fail('variadic functions cannot be defined, only printf-style built-ins', d.pos);
    if (d.params.some(n => !n)) fail('parameter name is missing', d.pos);
    const f: FuncDef = { name: d.name, type, params: d.params, body: { k: 'empty', ...here() }, ...here(d.pos) };
    prog.funcs.push(f);
    scoped(() => {
      for (const n of d.params) declare(n, { k: 'var' });
      f.body = block();
    });
  }

  function block(): Stmt {
    const pos = here(expect('{'));
    const body: Stmt[] = [];
    while (!at('}')) { if (peek().k === 'eof') fail("missing '}'"); body.push(statement()); }
    p++;
    return { k: 'block', body, ...pos };
  }

  function statement(): Stmt {
    const t = peek(), pos = here();
    if (at('{')) return scoped(block);
    if (startsType()) return { k: 'decl', vars: declaration(false), ...pos };
    if (t.k === 'id' && toks[p + 1].text === ':' && toks[p + 1].k === 'punct') fail('labels and goto are not supported');
    if (t.k === 'kw' && t.text !== 'sizeof') {
      p++;
      const paren = (): Expr => { expect('('); const e = expression(); expect(')'); return e; };
      switch (t.text) {
        case 'if': { const c = paren(), a = scoped(statement); return { k: 'if', c, a, b: eat('else') ? scoped(statement) : null, ...pos }; }
        case 'while': return { k: 'while', c: paren(), body: scoped(statement), ...pos };
        case 'do': { const body = scoped(statement); expect('while'); const c = paren(); expect(';'); return { k: 'do', c, body, ...pos }; }
        case 'for': return scoped(() => {
          expect('(');
          const ip = here();
          let init: Stmt | null = null;
          if (startsType()) init = { k: 'decl', vars: declaration(false), ...ip };
          else if (!eat(';')) { init = { k: 'expr', e: expression(), ...ip }; expect(';'); }
          const c = at(';') ? null : expression();
          expect(';');
          const step = at(')') ? null : expression();
          expect(')');
          return { k: 'for', init, c, step, body: scoped(statement), ...pos } as Stmt;
        });
        case 'switch': return { k: 'switch', e: paren(), body: scoped(statement), ...pos };
        case 'case': { const value = constInt(conditional()); expect(':'); return { k: 'case', value, ...pos }; }
        case 'default': expect(':'); return { k: 'case', value: null, ...pos };
        case 'break': expect(';'); return { k: 'break', ...pos };
        case 'continue': expect(';'); return { k: 'continue', ...pos };
        case 'return': { const e = at(';') ? null : expression(); expect(';'); return { k: 'return', e, ...pos }; }
        case 'goto': fail('goto is not supported', t);
      }
      fail(`unexpected '${t.text}'`, t);
    }
    if (eat(';')) return { k: 'empty', ...pos };
    const e = expression();
    expect(';');
    return { k: 'expr', e, ...pos };
  }

  while (peek().k !== 'eof') prog.globals.push(...declaration(true));
  return prog;
}

/** Evaluate an integer constant expression for array sizes, case labels and enums; null if it is not one. */
export function evalConst(e: Expr): bigint | null {
  switch (e.k) {
    case 'num': return typeof e.value === 'bigint' ? e.value : null;
    case 'sizeof': return e.type ? BigInt(T.sizeOf(e.type)) : null;
    case 'cast': {
      const v = evalConst(e.e);
      if (v === null || e.type.k !== 'int') return null;
      return e.type.signed ? BigInt.asIntN(e.type.size * 8, v) : BigInt.asUintN(e.type.size * 8, v);
    }
    case 'un': {
      const v = evalConst(e.e);
      if (v === null) return null;
      return e.op === '-' ? -v : e.op === '+' ? v : e.op === '~' ? ~v : e.op === '!' ? BigInt(v === 0n) : null;
    }
    case 'cond': { const c = evalConst(e.c); return c === null ? null : evalConst(c ? e.a : e.b); }
    case 'bin': {
      const a = evalConst(e.a), b = evalConst(e.b);
      if (a === null || b === null) return null;
      switch (e.op) {
        case '+': return a + b; case '-': return a - b; case '*': return a * b;
        case '/': return b ? a / b : null; case '%': return b ? a % b : null;
        case '<<': return b >= 0n && b < 64n ? a << b : null; case '>>': return b >= 0n && b < 64n ? a >> b : null;
        case '&': return a & b; case '|': return a | b; case '^': return a ^ b;
        case '==': return BigInt(a === b); case '!=': return BigInt(a !== b);
        case '<': return BigInt(a < b); case '>': return BigInt(a > b);
        case '<=': return BigInt(a <= b); case '>=': return BigInt(a >= b);
        case '&&': return BigInt(a !== 0n && b !== 0n); case '||': return BigInt(a !== 0n || b !== 0n);
      }
    }
  }
  return null;
}
