import { build } from 'esbuild';
import { rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
const common = {
  bundle: true,
  target: 'es2022',
  sourcemap: true,
  external: ['@hyperplot/core', '@hyperplot/react', '@hyperplot/react/*', 'plotly.js-dist-min', 'plotly.js-dist-min/*', 'react'],
  logLevel: 'warning',
};
for (const entry of ['index', 'react']) {
  await build({ ...common, entryPoints: [`src/${entry}.ts`], format: 'esm', outfile: `dist/${entry}.js` });
  await build({ ...common, entryPoints: [`src/${entry}.ts`], format: 'cjs', outfile: `dist/${entry}.cjs` });
}
console.log('@hyperplot/compat built');
