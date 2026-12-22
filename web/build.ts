/** Bundle the playground into dist/. With --serve, also host it on http://localhost:5180. */
import { copyFileSync, mkdirSync } from 'node:fs';
import * as esbuild from 'esbuild';

mkdirSync('dist', { recursive: true });
for (const f of ['index.html', 'style.css']) copyFileSync(`web/${f}`, `dist/${f}`);
const options: esbuild.BuildOptions = {
  entryPoints: ['web/main.ts', 'web/worker.ts'], outdir: 'dist', bundle: true, format: 'esm', target: 'es2022', minify: true, loader: { '.c': 'text' },
};
if (process.argv.includes('--serve')) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  const { port } = await ctx.serve({ servedir: 'dist', port: 5180, host: '127.0.0.1' });
  console.log(`http://localhost:${port}`);
} else await esbuild.build(options);
