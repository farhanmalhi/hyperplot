// Build for the single `hyperplot` package.
//
// 1. The worker is bundled first and inlined into the core so the package
//    works in Vite, webpack, Rspack, Next.js and plain <script> setups without
//    loader config (dist/worker.js is also emitted for strict-CSP apps).
// 2. The core (`hyperplot`) is bundled as ESM and CJS.
// 3. The extra entry points (`hyperplot/react`, `/react/factory`, `/compat`,
//    `/compat/react`) import the core and compat as sibling files instead of
//    bundling them, so an app always has exactly one core instance: the
//    fallback loader registered by `compat` must be the one the charts use.
import { build } from 'esbuild';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

const minify = process.env.HP_MINIFY !== '0';
const SRC = path.resolve('src');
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
  external: ['d3-format', 'react', 'plotly.js-dist-min', 'plotly.js-dist-min/*'],
  logLevel: 'warning',
};

// core
await build({ ...common, plugins: [inlineWorker], entryPoints: ['src/index.ts'], format: 'esm', outfile: 'dist/index.js' });
await build({ ...common, plugins: [inlineWorker], entryPoints: ['src/index.cts'], format: 'cjs', outfile: 'dist/index.cjs' });

// shared modules that must never be duplicated into another entry
const SHARED = {
  [path.join(SRC, 'index.ts')]: 'index',
  [path.join(SRC, 'compat/index.ts')]: 'compat',
};

function siblingImports(ext, self) {
  return {
    name: 'sibling-imports',
    setup(b) {
      b.onResolve({ filter: /^\.\.?\// }, (args) => {
        const abs = path.resolve(args.resolveDir, args.path) + '.ts';
        const target = SHARED[abs];
        if (!target || target === self) return undefined;
        return { path: `./${target}${ext}`, external: true };
      });
    },
  };
}

const entries = [
  ['src/react/index.ts', 'react', null],
  ['src/react/factory.ts', 'react-factory', null],
  ['src/compat/index.ts', 'compat', 'compat'],
  ['src/compat/react.ts', 'compat-react', null],
];
for (const [entry, out, self] of entries) {
  await build({ ...common, entryPoints: [entry], format: 'esm', outfile: `dist/${out}.js`, plugins: [siblingImports('.js', self)] });
  await build({ ...common, entryPoints: [entry], format: 'cjs', outfile: `dist/${out}.cjs`, plugins: [siblingImports('.cjs', self)] });
}

console.log(`hyperplot built: worker ${(workerSource.length / 1024).toFixed(1)} KB (min), entries: index, ${entries.map((e) => e[1]).join(', ')}`);
