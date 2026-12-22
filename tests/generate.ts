/**
 * Random C programs with one defined result, for comparing compilers.
 *
 * Division, shifts and array indexes are guarded, loops are bounded, and side effects only happen in
 * whole statements, so nothing depends on evaluation order. Signed overflow is given a meaning by
 * building the reference with -fwrapv.
 */
const INTS = ['char', 'unsigned char', 'short', 'unsigned short', 'int', 'unsigned int', 'long', 'unsigned long'];
const TYPES = [...INTS, 'int', 'int', 'unsigned int', 'long', 'float', 'double', 'double'];

interface Var { name: string; type: string; ro?: boolean }
interface Fn { name: string; ret: string; params: string[] }

export function generate(seed: number): string {
  let s = (seed * 2654435761 + 1) >>> 0;
  const rnd = (n: number): number => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s % n; };
  const pick = <X>(a: readonly X[]): X => a[rnd(a.length)];
  const real = (t: string): boolean => t === 'float' || t === 'double';
  let id = 0, indent = 1, loopDepth = 0, budget = 0;
  const globals: Var[] = [], fns: Fn[] = [], out: string[] = [];
  const line = (t: string): void => { out.push('    '.repeat(indent) + t); };

  const literal = (t: string): string => {
    if (real(t)) return pick(['0.0', '1.0', '-1.5', '0.1', '3.25', '1e10', '-2e-3', '123.456']) + (t === 'float' ? 'f' : '');
    const v = pick([0, 1, 2, 3, 7, 8, 16, 31, 100, 127, 128, 255, 256, 1000, 32767, 65535, 2147483647, rnd(100000)]);
    const sign = rnd(4) === 0 ? '-' : '';
    if (t === 'long' && rnd(3) === 0) return `${sign}${pick(['4294967296', '1099511627776', '9223372036854775807'])}l`;
    return `${sign}${v}${t === 'unsigned int' ? 'u' : t === 'long' ? 'l' : t === 'unsigned long' ? 'ul' : ''}`;
  };

  /** An expression without side effects. `int` asks for an integer result. */
  const expr = (vars: Var[], depth: number, int = false): string => {
    const pool = int ? vars.filter(v => !real(v.type)) : vars;
    if (depth <= 0 || rnd(6) === 0) return pool.length && rnd(4) ? pick(pool).name : literal(int ? pick(INTS) : pick(TYPES));
    const a = (i = int): string => expr(vars, depth - 1, i);
    switch (rnd(15)) {
      case 0: case 1: return `(${a()} + ${a()})`;
      case 2: return `(${a()} - ${a()})`;
      case 3: return `(${a()} * ${a()})`;
      case 4: return `(${a(true)} ${pick(['&', '|', '^'])} ${a(true)})`;
      case 5: return `(${a(true)} ${pick(['<<', '>>'])} (${a(true)} & 31))`;
      case 6: return `(${a(false)} ${pick(['<', '>', '<=', '>=', '==', '!='])} ${a(false)})`;
      case 7: return `(${a()} ${pick(['&&', '||'])} ${a()})`;
      case 8: return `(${a()} ? ${a()} : ${a()})`;
      case 9: return `(${pick(INTS)})${a(true)}`;
      case 10: return `${pick(['-', '~', '!'])}(${a(true)})`;
      case 11: return `${pick(['div', 'mod'])}_${pick(['i', 'u', 'l', 'ul'])}(${a(true)}, ${a(true)})`;
      case 12: return `arr[(unsigned int)${a(true)} % 16u]`;
      case 13: return `st[(unsigned int)${a(true)} % 4u].${int ? pick(['a', 'b', 'c']) : pick(['a', 'b', 'c', 'd'])}`;
      default: return int ? `(${a()} + 1)` : `(${pick(['float', 'double'])})${a()}`;
    }
  };

  /** Storing a floating value in an integer is undefined when it does not fit, so match the kinds. */
  const target = (vars: Var[]): { lhs: string; int: boolean } => {
    const writable = vars.filter(v => !v.ro);
    switch (rnd(8)) {
      case 0: return { lhs: `arr[(unsigned int)${expr(vars, 1, true)} % 16u]`, int: true };
      case 1: { const m = pick(['a', 'b', 'c', 'd']); return { lhs: `st[(unsigned int)${expr(vars, 1, true)} % 4u].${m}`, int: m !== 'd' }; }
      case 2: { const v = pick(writable.filter(x => x.name.startsWith('g'))) ?? pick(writable); return { lhs: `*(&${v.name})`, int: !real(v.type) }; }
      default: { const v = pick(writable); return { lhs: v.name, int: !real(v.type) }; }
    }
  };

  const block = (vars: Var[], n: number, ret: string | null): void => {
    indent++;
    const local = [...vars];
    for (let i = 0; i < n; i++) stmt(local, ret);
    indent--;
  };
  const stmt = (vars: Var[], ret: string | null): void => {
    if (budget-- <= 0) return;
    switch (rnd(14)) {
      case 0: case 1: {
        const v = { name: `v${id++}`, type: pick(TYPES) };
        line(`${v.type} ${v.name} = ${expr(vars, 3, !real(v.type))};`);
        vars.push(v);
        return;
      }
      case 2: case 3: case 4: { const t = target(vars); line(`${t.lhs} = ${expr(vars, 3, t.int)};`); return; }
      case 5: { const t = target(vars); line(`${t.lhs} ${pick(t.int ? ['+=', '-=', '*=', '^=', '|=', '&='] : ['+=', '-='])} ${expr(vars, 2, t.int)};`); return; }
      case 6: { const v = pick(vars.filter(x => !x.ro)); line(`${rnd(2) ? `${v.name}${pick(['++', '--'])}` : `${pick(['++', '--'])}${v.name}`};`); return; }
      case 7: case 8: {
        line(`if (${expr(vars, 3)}) {`); block(vars, 1 + rnd(3), ret);
        if (rnd(2)) { line('} else {'); block(vars, 1 + rnd(3), ret); }
        line('}');
        return;
      }
      case 9: case 10: {
        if (loopDepth >= 2) return;
        const v = `i${id++}`, n = 1 + rnd(9), inner = [...vars, { name: v, type: 'int', ro: true }];
        loopDepth++;
        if (rnd(3)) { line(`for (int ${v} = 0; ${v} < ${n}; ${v}++) {`); block(inner, 1 + rnd(4), ret); if (rnd(3) === 0) line(`    if (${expr(inner, 2)}) ${pick(['break', 'continue'])};`); line('}'); }
        else { line(`{ int ${v} = ${n}; do {`); block(inner, 1 + rnd(3), ret); line(`} while (--${v} > 0 && ${expr(inner, 2)}); }`); }
        loopDepth--;
        return;
      }
      case 11: {
        line(`switch (${expr(vars, 2, true)} & 7) {`);
        const used = new Set<number>();
        for (let i = 0; i < 2 + rnd(4); i++) {
          const c = rnd(9);
          if (used.has(c)) continue;
          used.add(c);
          line(c === 8 ? 'default: {' : `case ${c}: {`); block(vars, 1 + rnd(2), ret); line(rnd(3) ? '} break;' : '}');
        }
        line('}');
        return;
      }
      case 12: {
        if (!fns.length) return;
        // The call may change globals, so its target must not be an address computed from them.
        const v = pick(vars.filter(x => !x.ro)), t = { lhs: v.name, int: !real(v.type) };
        const f = pick(fns), args = f.params.map(p => expr(vars, 2, !real(p)));
        if (t.int && real(f.ret)) line(`${f.name}(${args.join(', ')});`);
        else line(`${t.lhs} = ${f.name}(${args.join(', ')});`);
        return;
      }
      default: if (ret && rnd(3) === 0) line(`if (${expr(vars, 2)}) return ${expr(vars, 2, !real(ret))};`);
    }
  };

  const helpers = ([['i', 'int'], ['u', 'unsigned int'], ['l', 'long'], ['ul', 'unsigned long']] as const).flatMap(([n, t]) => [
    `${t} div_${n}(${t} a, ${t} b) { return b == 0 || b == (${t})-1 ? a : a / b; }`,
    `${t} mod_${n}(${t} a, ${t} b) { return b == 0 || b == (${t})-1 ? a : a % b; }`,
  ]);
  const head = [`/* seed ${seed} */`, ...helpers, 'struct S { char a; unsigned short b; long c; double d; };', 'int arr[16]; struct S st[4];'];
  for (let i = 0; i < 6; i++) {
    const v = { name: `g${i}`, type: i < TYPES.length && i < 4 ? pick(INTS) : pick(TYPES) };
    globals.push(v);
    head.push(`${v.type} ${v.name} = ${literal(v.type)};`);
  }
  const nf = 1 + rnd(4);
  for (let i = 0; i < nf; i++) {
    const f: Fn = { name: `f${i}`, ret: pick(TYPES), params: Array.from({ length: rnd(4) }, () => pick(TYPES)) };
    out.push(`${f.ret} ${f.name}(${f.params.map((t, n) => `${t} p${n}`).join(', ') || 'void'}) {`);
    budget = 14; indent = 0; loopDepth = 1; // calls inside loops multiply, so functions get one level less
    block([...globals, ...f.params.map((type, n) => ({ name: `p${n}`, type }))], 7, f.ret);
    indent = 1;
    line(`return ${expr(globals, 2, !real(f.ret))};`);
    out.push('}');
    fns.push(f);
  }
  out.push('int main(void) {');
  budget = 40; indent = 0; loopDepth = 0;
  block(globals, 14, null);
  indent = 1;
  for (const g of globals) line(real(g.type) ? `if (${g.name} == ${g.name}) printf("${g.name}=%.17g\\n", ${g.name}); else printf("${g.name}=nan\\n");` : `printf("${g.name}=%ld\\n", (long)${g.name});`);
  line('for (int i = 0; i < 16; i++) printf("%d ", arr[i]);');
  line('for (int i = 0; i < 4; i++) { printf("%d %d %ld ", st[i].a, st[i].b, st[i].c); if (st[i].d == st[i].d) printf("%.17g\\n", st[i].d); else printf("nan\\n"); }');
  line('return 0;');
  out.push('}');
  return [...head, ...out].join('\n') + '\n';
}
