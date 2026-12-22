import LIBC from '../runtime/libc.c';
import hello from '../examples/hello.c';
import life from '../examples/life.c';
import loop from '../examples/loop.c';
import raytracer from '../examples/raytracer.c';
import wordcount from '../examples/wordcount.c';
import { compile } from '../src/compile.ts';
import type { Compiled } from '../src/compile.ts';
import { showFunc } from '../src/ir.ts';
import type { Func } from '../src/ir.ts';
import { CompileError } from '../src/types.ts';
import { diff } from './diff.ts';

const EXAMPLES: Record<string, string> = { 'Ray tracer': raytracer, 'Game of Life': life, 'Word count': wordcount, 'Loop to look inside': loop, 'Hello': hello };
const $ = <E extends HTMLElement>(id: string): E => document.getElementById(id) as E;
const source = $<HTMLTextAreaElement>('source'), gutter = $('gutter'), level = $<HTMLSelectElement>('level'), example = $<HTMLSelectElement>('example');
const text = $('text'), canvas = $<HTMLCanvasElement>('canvas'), statusLine = $('status'), run = $<HTMLButtonElement>('run'), stop = $<HTMLButtonElement>('stop');
const func = $<HTMLSelectElement>('func'), steps = $('steps'), ir = $('ir'), wat = $('wat');

const ABOUT: Record<string, string> = {
  start: 'As translated from C. Every variable lives in memory.',
  mem2reg: 'Moves variables out of memory. A phi picks a value by which block we came from.',
  simplify: 'Works out constants and applies simple algebra.',
  cfg: 'Removes branches that always go one way and joins blocks.',
  dce: 'Deletes results nobody uses.',
  inline: 'Copies small functions into the place that calls them.',
  gvn: 'Finds the same calculation done twice and keeps one.',
  select: 'Turns a small if/else into a single choice with no branch.',
  licm: 'Moves work that never changes out of the loop.',
  address: 'Folds fixed offsets into loads and stores.',
};

interface Step { pass: string; text: string }
let history = new Map<string, Step[]>();
let compiled: Compiled | null = null, worker: Worker | null = null, step = 0, timer = 0;

function status(msg: string, bad = false): void { statusLine.textContent = msg; statusLine.classList.toggle('bad', bad); }

function lines(errorAt = 0): void {
  const n = source.value.split('\n').length;
  gutter.replaceChildren(...Array.from({ length: n }, (_, i) => {
    if (i + 1 !== errorAt) return document.createTextNode(`${i + 1}\n`);
    const b = document.createElement('b'); b.textContent = `${i + 1}`; return b;
  }));
  gutter.scrollTop = source.scrollTop;
}

function build(): boolean {
  history = new Map();
  const note = (pass: string, f: Func): void => { history.get(f.name)?.push({ pass, text: showFunc(f) }); };
  try {
    const start = performance.now();
    compiled = compile(source.value, LIBC, {
      level: Number(level.value) as 0 | 1 | 2,
      onLowered: m => { for (const f of m.funcs.values()) history.set(f.name, [{ pass: 'start', text: showFunc(f) }]); },
      onPass: note,
    });
    status(`${compiled.wasm.length.toLocaleString('en')} bytes, compiled in ${(performance.now() - start).toFixed(0)} ms`);
    lines();
  } catch (e) {
    compiled = null;
    if (!(e instanceof CompileError)) throw e;
    status(`Line ${e.line}: ${e.message}`, true);
    lines(e.line);
    return false;
  }
  wat.textContent = compiled.wat();
  const keep = func.value, own = [...history.keys()].filter(n => new RegExp(`\\b${n}\\s*\\([^;]*\\)\\s*\\{`).test(source.value));
  func.replaceChildren(...own.map(n => new Option(n)));
  func.value = own.includes(keep) ? keep : 'main';
  step = Infinity;
  showSteps();
  return true;
}

const size = (s: string): number => s.split('\n').filter(l => l.startsWith('  ')).length;

function showSteps(): void {
  const list = history.get(func.value) ?? [];
  step = Math.min(step, list.length - 1);
  steps.replaceChildren(...list.map((s, i) => {
    const b = document.createElement('button'), name = document.createElement('span'), n = document.createElement('span');
    name.textContent = s.pass; n.textContent = `${size(s.text)}`; n.title = 'instructions';
    if (i && list[i - 1].text === s.text) { b.className = 'same'; b.title = 'nothing changed'; }
    b.setAttribute('aria-current', String(i === step));
    b.append(name, n);
    b.onclick = () => { step = i; showSteps(); (steps.children[i].firstChild as HTMLElement).focus(); };
    const li = document.createElement('li'); li.append(b); return li;
  }));
  if (!list.length) { ir.textContent = ''; return; }
  $('about').textContent = ABOUT[list[step].pass] + (step && list[step - 1].text === list[step].text ? ' Nothing to do this time.' : '');
  const rows = diff(step ? list[step - 1].text.split('\n') : list[step].text.split('\n'), list[step].text.split('\n'));
  ir.replaceChildren(...rows.map(([kind, t]) => { const d = document.createElement('div'); d.textContent = t || ' '; d.className = kind; return d; }));
}

function halt(msg?: string): void {
  worker?.terminate(); worker = null;
  run.disabled = false; stop.disabled = true;
  if (msg) status(msg);
}

function start(): void {
  clearTimeout(timer); // or a pending rebuild would overwrite the result
  halt();
  text.textContent = ''; canvas.hidden = true;
  if (!build()) return;
  open('output');
  run.disabled = true; stop.disabled = false;
  const summary = statusLine.textContent;
  worker = new Worker('worker.js', { type: 'module' });
  let shown = 0;
  worker.onmessage = e => {
    const m = e.data;
    if (m.k === 'text') {
      shown += m.text.length;
      if (shown > 200_000) { halt(); status('Stopped: more than 200,000 characters of output', true); return; }
      text.append(m.text);
    } else if (m.k === 'draw') {
      canvas.hidden = false;
      if (canvas.width !== m.w || canvas.height !== m.h) { canvas.width = m.w; canvas.height = m.h; }
      canvas.getContext('2d')!.putImageData(new ImageData(m.pixels, m.w, m.h), 0, 0);
    } else {
      halt();
      if (m.trap) status(`Stopped: ${m.trap}`, true);
      else status(`${summary}, ran in ${m.ms.toFixed(1)} ms${m.code ? `, exit code ${m.code}` : ''}`);
    }
  };
  worker.postMessage(compiled!.wasm);
}

function open(id: string): void {
  for (const n of ['output', 'passes', 'wat']) { $(n).hidden = n !== id; $(`tab-${n}`).setAttribute('aria-selected', String(n === id)); $(`tab-${n}`).tabIndex = n === id ? 0 : -1; }
}
const tabs = ['output', 'passes', 'wat'];
tabs.forEach((n, i) => {
  $(`tab-${n}`).onclick = () => open(n);
  $(`tab-${n}`).onkeydown = e => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (d) { const to = tabs[(i + d + tabs.length) % tabs.length]; open(to); $(`tab-${to}`).focus(); }
  };
});

example.replaceChildren(...Object.keys(EXAMPLES).map(n => new Option(n)));
example.onchange = () => { source.value = EXAMPLES[example.value]; source.scrollTop = 0; start(); };
level.onchange = () => { build(); };
func.onchange = () => { step = Infinity; showSteps(); };
run.onclick = start;
stop.onclick = () => halt('Stopped');
source.oninput = () => { lines(); clearTimeout(timer); timer = window.setTimeout(build, 300); };
source.onscroll = () => { gutter.scrollTop = source.scrollTop; };
source.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start(); } };
source.value = raytracer;
start();
