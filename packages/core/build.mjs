// Two-stage build: bundle the worker, then inline it into the main bundle so
// the package works in Vite, webpack, Rspack, Next.js and plain <script> setups
// without loader config. dist/worker.js is also emitted for strict-CSP apps
// (config.hyperplot.workerUrl).
import { build } from 'esbuild';
import { mkdir, readFile, rm } from 'node:fs/promises';

const minify = process.env.HP_MINIFY !== '0';
await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });

await build({
  entryPoints: ['src/worker/index.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify,
  outfile: 'dist/worker.js',
  logLevel: 'warning',
});
const workerSource = await readFile('dist/worker.js', 'utf8');

const inlineWorker = {
  name: 'inline-worker',
  setup(b) {
    b.onResolve({ filter: /^virtual:hyperplot-worker$/ }, () => ({ path: 'worker', namespace: 'hp-worker' }));
    b.onLoad({ filter: /.*/, namespace: 'hp-worker' }, () => ({
      contents: `export default ${JSON.stringify(workerSource)};`,
      loader: 'js',
    }));
  },
};

const common = {
  bundle: true,
  target: 'es2022',
  minify,
  sourcemap: true,
  external: ['d3-format'],
  plugins: [inlineWorker],
  logLevel: 'warning',
};
await build({ ...common, entryPoints: ['src/index.ts'], format: 'esm', outfile: 'dist/index.js' });
await build({ ...common, entryPoints: ['src/index.cts'], format: 'cjs', outfile: 'dist/index.cjs' });
const kb = (s) => (s.length / 1024).toFixed(1);
console.log(`@hyperplot/core built: worker ${kb(workerSource)} KB (min)`);
