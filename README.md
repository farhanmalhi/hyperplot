# Hyperplot

GPU-accelerated charting with the Plotly.js API. Apps switch with a bundler alias and no code changes; charts render in a Web Worker on WebGL2, so the page stays responsive at tens of millions of points. Anything not yet accelerated falls back to real Plotly, per chart, automatically.

> **Status: Foundation prototype (go/no-go gate from the PRD).** Accelerated today: `scatter` / `scattergl` with `lines`, `markers` or `lines+markers` on linear axes, single subplot, no legend. Everything else falls back to Plotly.

## Foundation gate result

**Gate passed:** at 10M points Hyperplot paints **12.2×** faster than Plotly for markers and **11.9×** for lines, with zero main-thread long tasks against Plotly's ~2 s freezes.

Benchmark: same figure and data for both libraries, real mouse input (Playwright), headless Chromium on an Apple M5 Pro (ANGLE/Metal), 900×500 chart at DPR 2, plotly.js 4.3.1 `scattergl`, typed-array input (Plotly's fastest path). Reproduce with `bench/run-bench.mjs`.

| Trace | Points | First paint (Hyperplot / Plotly) | Longest main-thread task (Hyperplot / Plotly) | Pan, main-thread fps (Hyperplot / Plotly) | Hover (Hyperplot / Plotly) |
|---|---|---|---|---|---|
| markers | 100k | 67 / 100 ms | 0 / 89 ms | 60 / 60 | 1.9 / 2.5 ms |
| markers | 1M | 67 / 281 ms | 0 / 265 ms | 60 / 36 | 1.9 / 10.2 ms |
| markers | 10M | 187 / 2,290 ms | 0 / 2,585 ms | 61 / 4 | 2.5 / 307 ms |
| markers | 50M | 1,176 ms / not run | 0 / – | 44 / – | 1.7 ms / – |
| lines | 100k | 48 / 98 ms | 0 / 95 ms | 59 / 59 | 2.1 / 3.4 ms |
| lines | 1M | 63 / 300 ms | 0 / 289 ms | 60 / 60 | 2.0 / 32.3 ms |
| lines | 10M | 163 / 1,938 ms | 0 / 1,917 ms | 60 / did not finish¹ | 1.2 ms / – |
| lines | 50M | 567 ms / not run | 0 / – | 54 / – | 1.5 ms / – |

"0" means no task over 50 ms (Long Tasks API). Up to 10M, Hyperplot's worker rendered a frame for every pointer event (≈58 Hz input); at 50M it rendered 39 fps (markers) and 36 fps (lines). ¹ Plotly's 10M-line pan did not complete in over 6 minutes; its first paint was measured separately.

Caveats: the M5 Pro is much faster than the PRD's reference client (M1 / Iris Xe), so absolute numbers are optimistic; ratios and the long-task column carry over better. Memory was not measured.

Image parity against Plotly's own render of the same figure (pixelmatch, threshold 0.1), almost all of it anti-aliasing:

| Figure | Pixels differing |
|---|---|
| 1k markers | 0.018% |
| 1M markers (LOD level 2048², 560k drawn) | 0.020% |
| 10M markers (LOD level 2048², 1.24M drawn) | 0.020% |
| 1M lines (M4) | 0.19% |
| Title + axis titles | 0.009% |
| Styled: SI ticks, showline, outside ticks, plot_bgcolor, opacity | 0.030% |
| Thick line with fixed range | 0.018% |

## Migrating

Point the Plotly packages at Hyperplot. Use **exact-match** aliases: the fallback deep-imports `plotly.js-dist-min/plotly.min.js`, which must still resolve to the real package.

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

Rollback is deleting the alias. `examples/react-migration` is an unmodified react-plotly.js app switched this way: its 2M-point scatter renders on the GPU engine, its bar chart falls back to Plotly, and `onHover` / `onRelayout` receive Plotly's payloads.

Without Plotly installed, import `hyperplot` and `hyperplot/react` directly; charts that need the fallback then reject with an error naming the attribute.

### Fallback controls

- `config.hyperplot.fallback`: `'auto'` (default), `'warn'`, or `'error'` (throws, for CI).
- `config.hyperplot.onFallback(reasons)`: telemetry hook; reasons are attribute paths such as `layout.xaxis.type`.
- `config.hyperplot.engine: 'plotly'`: force Plotly for one chart.
- `Plotly.Hyperplot.report()`: every fallback attribute seen this session.
- `config.hyperplot.workerUrl`: load the worker from `hyperplot/worker.js` at a same-origin URL instead of a blob (strict CSP `worker-src`).
- Strict CSP: allow `worker-src blob:` (or use `workerUrl`), and on pages that enforce Trusted Types add `trusted-types hyperplot`. If the worker is blocked, the chart falls back to Plotly and the warning says which directive to add.

## How it works

- **Worker rendering.** The chart canvas is transferred to a worker (`OffscreenCanvas`); parsing, extents, aggregation, hit-testing and drawing happen there. The main thread only moves columns (in ≤4 ms slices) and draws a thin SVG layer for axes, labels and hover.
- **Lines: M4.** Sorted series are reduced per pixel column to first/last/min/max (Jugel et al., VLDB 2014), which rasterises identically to the full line; gaps are kept. Reduction covers one view-width either side so panning reuses it and runs incrementally while the previous reduction keeps drawing.
- **Dense markers: id splat + LOD.** For opaque, single-size, single-colour markers, pass 1 renders each point as a 1 px id into an id buffer (last point wins, as in draw order), and pass 2 draws one marker per occupied cell from a position texture, so pass 2 costs the same at any N. Pass 1 draws from a pyramid of per-cell "last point" sets (4096², 2048², 1024² over the data extent), using the coarsest level whose cells are ≤ ½ px. At 10M points that cut pass-1 GPU time from 24.4 ms to ~6 ms per frame. The id buffer is also the GPU picking buffer for hover.
- **Precision.** Positions are float32 offsets from the data centre, with a float32 residual added on deep zoom, so subtraction against the view centre stays exact.
- **Plotly parity.** Auto-ticks, number formatting, autorange padding and defaults are ported from plotly.js 4.3.1 source (see `NOTICE`). Plotly's class names (`js-plotly-plot`, `nsewdrag`, `xtick`, `hovertext`) and `gd.data` / `gd.layout` / `gd._fullLayout` mutation are kept because apps and tests depend on them.

## Package

One npm package, `hyperplot`, with entry points (React and Plotly are optional peer dependencies):

| Import | Contents |
|---|---|
| `hyperplot` | Engine + Plotly-compatible API (26 KB gzip including the inlined worker; `d3-format` is the only dependency) |
| `hyperplot/react` | react-plotly.js 4.x drop-in (`default`, `createPlotlyComponent`); `hyperplot/react/factory` matches `react-plotly.js/factory` |
| `hyperplot/compat` | Core + lazy Plotly fallback; migration target for `plotly.js-dist-min` |
| `hyperplot/compat/react` | React component with the fallback; migration target for `react-plotly.js` |

## Development

```sh
pnpm install
pnpm build          # all packages
pnpm test           # unit tests (M4 property tests, ticks, autorange, manifest)
pnpm typecheck
pnpm --filter bench dev                       # bench page on :5199
node bench/run-bench.mjs --sizes=1000000      # benchmark vs Plotly
pnpm --filter example-react-migration dev     # migration example on :5200
node examples/react-migration/check.mjs       # verify engines + events
```

## Known gaps (next)

- **1M first paint is 4–5× faster than Plotly, not the 10× PRD §9 asks for.** At that size the cost is fixed per-chart startup (worker, WebGL context, shaders). A shared, pre-warmed worker is the fix.
- **Cold first visit:** shader compilation added ~370 ms the first time new shaders ran (macOS caches them afterwards). Compile in parallel with the data upload (`KHR_parallel_shader_compile`).
- An intermittent 50–80 ms main-thread task appeared in a few benchmark runs and did not reproduce under the profiler; not yet attributed (GC and the harness's own `evaluate` calls are suspects).
- Not yet accelerated (falls back to Plotly): legend, date/log/category axes, colorscales and per-point marker arrays, hovertemplate, selection (box/lasso), modebar, subplots, every non-scatter trace.
- `toImage` / `downloadImage` go through Plotly; GPU export is not built.
- One WebGL context per chart (browsers cap active contexts at ~16); dashboards need a shared-context renderer.
- No server mode, WebGPU backend, or time-sliced main-thread renderer yet; browsers without WebGL2 in workers fall back to Plotly.

## License

[MIT](LICENSE). Parts of the axis, formatting and autorange code and the React component are ported from plotly.js and react-plotly.js (both MIT, © Plotly Technologies Inc.); see [NOTICE](NOTICE). Plotly is never bundled into `hyperplot`; `hyperplot/compat` loads your installed copy only when a chart falls back.
