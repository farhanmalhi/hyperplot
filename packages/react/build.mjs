import { build } from 'esbuild';
import { rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
const common = {
  bundle: true,
  target: 'es2022',
  sourcemap: true,
  external: ['react', '@hyperplot/core'],
  logLevel: 'warning',
};
for (const entry of ['index', 'factory']) {
  await build({ ...common, entryPoints: [`src/${entry}.ts`], format: 'esm', outfile: `dist/${entry}.js` });
  await build({ ...common, entryPoints: [`src/${entry}.ts`], format: 'cjs', outfile: `dist/${entry}.cjs` });
}
console.log('@hyperplot/react built');
