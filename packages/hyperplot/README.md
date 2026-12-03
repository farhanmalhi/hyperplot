# hyperplot

GPU-accelerated charts with the Plotly.js API. Charts render in a Web Worker on WebGL2, so the page stays responsive at tens of millions of points. Charts it can't accelerate yet fall back to real Plotly, per chart, automatically.

> **Status: prototype (0.x).** Accelerated today: `scatter` / `scattergl` with `lines`, `markers` or `lines+markers` on linear axes (single subplot, no legend). Everything else falls back to Plotly.

```sh
npm install hyperplot
```

## Use it like Plotly

```js
import Plotly from 'hyperplot';

const gd = await Plotly.newPlot('chart', [{ type: 'scattergl', mode: 'markers', x, y }], { title: { text: 'Vth vs position' } });
gd.on('plotly_hover', (e) => console.log(e.points[0].pointNumber));
```

It implements Plotly's imperative API (`newPlot`, `react`, `relayout`, `restyle`, `update`, `extendTraces`, `addTraces`, `purge`, `Plots.resize`, …) and its events, with the same payloads.

## React

```jsx
import Plot from 'hyperplot/react';

<Plot data={[{ type: 'scattergl', mode: 'markers', x, y }]} layout={{ width: 800, height: 400 }} onHover={(e) => setPoint(e.points[0])} />;
```

Same props, lifecycle and callbacks as react-plotly.js 4.x. `hyperplot/react/factory` exports `createPlotlyComponent`, like `react-plotly.js/factory`. As with react-plotly.js, an inline `layout={{…}}` resets zoom on every re-render unless you set `layout.uirevision`.

## Migrate an existing Plotly app (no code changes)

Keep `plotly.js-dist-min` installed for the fallback, then alias the packages. Use **exact-match** aliases: the fallback deep-imports `plotly.js-dist-min/plotly.min.js`, which must still reach the real package.

```js
// vite.config.js
export default {
  resolve: {
    alias: [
      { find: /^plotly\.js-dist-min$/, replacement: 'hyperplot/compat' },
      { find: /^react-plotly\.js$/, replacement: 'hyperplot/compat/react' },
    ],
  },
};
```

```js
// webpack.config.js ($ = exact match)
resolve: {
  alias: {
    'plotly.js-dist-min$': 'hyperplot/compat',
    'react-plotly.js$': 'hyperplot/compat/react',
  },
}
```

Charts Hyperplot can accelerate render on the GPU engine; the rest render with Plotly, and a development warning names the attribute that caused it. Rollback is deleting the aliases. Without the compat entry (or `setPlotlyLoader()`), charts that need the fallback reject with an error naming the attribute.

## Options

Set under `config.hyperplot`:

| Option | Effect |
|---|---|
| `fallback: 'auto' \| 'warn' \| 'error'` | `'error'` throws instead of falling back (use in CI) |
| `onFallback(reasons)` | Called with attribute paths such as `layout.xaxis.type` |
| `engine: 'plotly'` | Force Plotly for this chart |
| `workerUrl` | Load the worker from a same-origin URL (copy `hyperplot/worker.js`) for strict CSP `worker-src` |

Strict CSP: allow `worker-src blob:` (or use `workerUrl`), and on pages that enforce Trusted Types add `trusted-types hyperplot`. If the worker can't start, the chart falls back to Plotly instead of failing.

Benchmarks, architecture notes and known gaps: [project README](https://github.com/farhanmalhi1998/hyperplot#readme).

## License

MIT. Includes code ported from plotly.js and react-plotly.js (both MIT); see `NOTICE`.
