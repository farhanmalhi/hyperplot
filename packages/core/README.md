# @hyperplot/core

GPU-accelerated charting with the Plotly.js API. Charts render in a Web Worker on WebGL2, so your page stays responsive at tens of millions of points.

```sh
npm install @hyperplot/core
```

```js
import Plotly from '@hyperplot/core';

const gd = await Plotly.newPlot('chart', [{ type: 'scattergl', mode: 'markers', x, y }], { title: { text: 'Vth vs position' } });
gd.on('plotly_hover', (e) => console.log(e.points[0].pointNumber));
```

It implements Plotly's imperative API (`newPlot`, `react`, `relayout`, `restyle`, `update`, `extendTraces`, `addTraces`, `purge`, `Plots.resize`, …) and its events, with the same payloads.

## What's accelerated

`scatter` and `scattergl` with `lines`, `markers` or `lines+markers` on linear axes (single subplot, no legend). A chart using anything else renders with real Plotly instead: install `plotly.js-dist-min` and use [`@hyperplot/compat`](https://www.npmjs.com/package/@hyperplot/compat), or register a loader yourself:

```js
import { setPlotlyLoader } from '@hyperplot/core';
setPlotlyLoader(() => import('plotly.js-dist-min/plotly.min.js'));
```

Without a loader, such charts reject with an error naming the unsupported attribute.

## Options

Set under `config.hyperplot`:

| Option | Effect |
|---|---|
| `fallback: 'auto' \| 'warn' \| 'error'` | `'error'` throws instead of falling back (use in CI) |
| `onFallback(reasons)` | Called with attribute paths such as `layout.xaxis.type` |
| `engine: 'plotly'` | Force Plotly for this chart |
| `workerUrl` | Load the worker from a same-origin URL (copy `@hyperplot/core/worker.js`) for strict CSP `worker-src` |

Pages that enforce Trusted Types need `trusted-types hyperplot` in their CSP. If the worker can't start, the chart falls back to Plotly instead of failing.

Benchmarks, migration recipes and architecture notes: [project README](https://github.com/farhanmalhi1998/hyperplot#readme).

## License

MIT. Includes code ported from plotly.js (MIT); see `NOTICE`.
