import { defineConfig } from 'vite';

// The only change a migrating app makes. Exact-match patterns matter: the
// fallback loader deep-imports 'plotly.js-dist-min/plotly.min.js', which must
// still reach the real package.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^plotly\.js-dist-min$/, replacement: '@hyperplot/compat' },
      { find: /^react-plotly\.js$/, replacement: '@hyperplot/compat/react' },
    ],
  },
  server: { port: 5200, strictPort: true },
});
