# @hyperplot/compat

The migration target for apps that use `plotly.js-dist-min` and `react-plotly.js`. It re-exports [`@hyperplot/core`](https://www.npmjs.com/package/@hyperplot/core) and registers your installed Plotly as the per-chart fallback, loaded lazily the first time a chart needs it.

```sh
npm install @hyperplot/compat
```

Keep `plotly.js-dist-min` installed, then alias the packages in your bundler. No app code changes. Use **exact-match** aliases: the fallback deep-imports `plotly.js-dist-min/plotly.min.js`, which must still reach the real package.

```js
// vite.config.js
export default {
  resolve: {
    alias: [
      { find: /^plotly\.js-dist-min$/, replacement: '@hyperplot/compat' },
      { find: /^react-plotly\.js$/, replacement: '@hyperplot/compat/react' },
    ],
  },
};
```

```js
// webpack.config.js ($ = exact match)
resolve: {
  alias: {
    'plotly.js-dist-min$': '@hyperplot/compat',
    'react-plotly.js$': '@hyperplot/compat/react',
  },
}
```

Charts Hyperplot can accelerate render on the GPU engine; the rest render with Plotly, and a development warning names the attribute that caused it. Rollback is deleting the aliases.

## License

MIT.
