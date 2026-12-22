/** Line diff by longest common subsequence. Very long inputs are shown without marks. */
export function diff(a: string[], b: string[]): ['same' | 'add' | 'cut', string][] {
  if (a.length * b.length > 4_000_000) return b.map(l => ['same', l]);
  const w = b.length + 1, best = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    best[i * w + j] = a[i] === b[j] ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
  }
  const out: ['same' | 'add' | 'cut', string][] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push(['same', a[i++]]); j++; }
    else if (j >= b.length || (i < a.length && best[(i + 1) * w + j] >= best[i * w + j + 1])) out.push(['cut', a[i++]]);
    else out.push(['add', b[j++]]);
  }
  return out;
}
