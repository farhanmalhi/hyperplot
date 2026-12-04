# Hyperplot

GPU-accelerated charting with the Plotly.js API. Apps switch with a bundler alias and no code changes; charts render in a Web Worker on WebGL2, so the page stays responsive at tens of millions of points. Anything not yet accelerated falls back to real Plotly, per chart, automatically.

> **Status: prototype (0.x).** Accelerated today, on a single cartesian subplot:
> - `scatter` / `scattergl`: lines, markers, lines+markers; per-point colours through colour scales; translucent markers
> - `heatmap`, with colour bars, gaps and uneven cells
> - linear, log, date and category axes
> - the legend (click to hide a trace, double-click to isolate), `hovertemplate` and hover formats
> - Plotly's modebar, PNG/JPEG/WebP/SVG export, keyboard and screen-reader access, dashboards of any size
> - Chromium, Firefox and WebKit (Safari), checked against Plotly in each
>
> Everything else, including subplots and other trace types, falls back to Plotly. Published on npm as [`hyperplot`](https://www.npmjs.com/package/hyperplot).

## Results

Benchmark: same figure and data for both libraries, real mouse input (Playwright), headless Chromium on an Apple M5 Pro (ANGLE/Metal), 900×500 chart at DPR 2, plotly.js 4.3.1, typed-array input (Plotly's fastest path). Reproduce with `bench/run-bench.mjs`.

| Trace | Size | First paint (Hyperplot / Plotly) | Longest main-thread task (Hyperplot / Plotly) | Pan, main-thread fps (Hyperplot / Plotly) | Hover (Hyperplot / Plotly) |
|---|---|---|---|---|---|
| markers | 1M | 51 / 267 ms | 0 / 263 ms | 60 / 38 | 2.7 / 10.6 ms |
| markers | 10M | 135 / 2,374 ms | 0 / 2,465 ms | 60 / 3 | 2.4 / 86.9 ms |
| markers | 50M | 480 ms / not run | 0 / – | 59 / – | 2.5 ms / – |
| markers, colour scale | 1M | 50 / 1,327 ms | 0 / 1,315 ms | 60 / 35 | 2.8 / 8.7 ms |
| markers, colour scale | 10M | 184 / 13,393 ms | 0 / 13,349 ms | 59 / 4 | 2.8 / 206 ms |
| markers, opacity 0.3 | 10M | 155 ms / not run | 0 / – | 59 / – | 2.7 ms / – |
| lines | 1M | 51 / 217 ms | 0 / 204 ms | 60 / 59 | 3.6 / 34.8 ms |
| lines | 10M | 135 / 1,879 ms | 0 / 100,384 ms¹ | 60 / 1 | 14.0 ms / 111 s¹ |
| lines | 50M | 441 ms / not run | 0 / – | 60 / – | 38.6 ms / – |
| heatmap | 2000² | 66 / 415 ms | 0 / 397 ms | 60 / 54 | 1.5 / 1.8 ms |
| heatmap | 4000² | 155 / 1,565 ms | 0 / 1,484 ms | 60 / 41 | 1.6 / 1.9 ms |

"0" means no task over 50 ms (Long Tasks API), in any Hyperplot run. The 1M rows are medians of three runs per library (Hyperplot's first paint ranged from 50 to 63 ms); the other rows are single runs. Hyperplot's worker renders a frame for every pointer event (≈58 Hz input) at every size above. ¹ Plotly's 10M-line chart pans at about one frame per second, and one step of the pan blocked the main thread for 100 s; hovers queued behind it.

**Dashboards:** 24 charts on one page all render. The first shows a frame after 16–57 ms (less when the worker already started while the page was idle), and each further chart after about 2 ms, because every chart shares one worker and one WebGL context. On the same page Plotly drew 8 of the 24 charts; the other 16 lost their WebGL context ("Too many active WebGL contexts").

**Memory** (bytes Hyperplot holds, excluding the app's own arrays): 196 MB at 10M markers (114 MB worker + 82 MB GPU), 76 MB at 10M lines, 122 MB for a 4000² heatmap (61 + 61), and 763 MB at 50M markers (381 + 382). That is about half of what the previous build held (348 MB at 10M markers, 1.5 GB at 50M).

Caveat: the M5 Pro is much faster than the PRD's reference client (M1 / Iris Xe), so absolute numbers are optimistic; the ratios and the long-task column carry over better. The table is from Chromium, the only engine with the Long Tasks API; see [Browsers](#browsers) for Firefox and WebKit.

### Parity with Plotly

Image parity against Plotly's own render of the same figure (pixelmatch, threshold 0.1), in Chromium; almost all remaining pixels are anti-aliasing:

| Figure | Pixels differing |
|---|---|
| 1M / 10M markers | 0.006% / 0.005% |
| 1M markers at opacity 0.3 | 0.20% |
| 1M lines (M4) | 0.14% |
| Title and axis titles / styled axes / thick line | 0% / 0% / 0.001% |
| Date axes: hourly strings, multi-year, ms with `type: 'date'` | 0% / 0% / 0% |
| Log y / log x axes | 0% / 0% |
| Category axes / with rotated labels | 0.001% / 0.012% |
| Wafer-map heatmap with gaps and colour bar | 0% |
| Smoothed heatmap with uneven cells | 0% |
| Scatter with Viridis colour scale and colour bar | 0.007% |
| Legend: vertical / horizontal / inside the plot / `legendonly` trace | 0% / 0% / 0% / 0% |
| Legend with a colour bar / with a heatmap | 0% / 0% |
| Paint order: heatmap drawn after a scatter / `scattergl` over an SVG trace | 0% / 0% |
| Hover labels, 17 figures (templates, hover formats, log, category, date, heatmap) | at most 0.021%² |
| Deep zoom: 40-unit window on epoch-ms x, markers / lines | 0% / 0% |
| `toImage` export vs Plotly's `toImage` | 0% |
| Modebar (shown on hover) | identical |

"0%" means a handful of pixels at most (under 0.0005%).

**Event parity:** `bench/event-parity.mjs` drives identical mouse input on both libraries and compares payloads field by field. It covers hover, click, unhover, box zoom and double-click on numeric, date, log, category, heatmap and colour-scaled scatter figures, and reports **0 differences**. `bench/legend-parity.mjs` clicks the legend in both (toggle, double-click to isolate and restore, a handler returning `false`, `react` with the same and a new `uirevision`): event payloads, resulting visibility, the one-time tip and the pixels all match.

### Browsers

The parity suites run unchanged in Firefox and WebKit (Playwright 1.65 builds; `BROWSER=firefox` or `BROWSER=webkit`):

| Suite | Chromium | Firefox | WebKit |
|---|---|---|---|
| Image parity, 21 figures (worst case) | 0.012% | 0.001% | 0.004% |
| Hover labels, 17 figures (worst case) | 0.021%² | 0% | 0% |
| Event payloads, 8 figures | 0 differences | 0 differences | 0 differences |
| Legend clicks (events, visibility, pixels) | identical | identical | identical |
| Deep zoom (markers, lines) | 0% | 0% | 0% |
| Modebar, export, CSP / Trusted Types, overlap checks | pass | pass | pass |

² Heatmap cell boundaries that fall exactly on a device-pixel centre. Chromium's own choice of cell for those pixels varies along the boundary, between launches and with what was painted before, so no fixed rule matches it every time; every other heatmap pixel matches. Firefox and WebKit heatmaps follow each engine's measured rule exactly.

Hyperplot's own timings in those engines (single runs, same machine and harness; Firefox and WebKit have no Long Tasks API, so there is no long-task column):

| Trace | Size | First paint, Firefox / WebKit | Worker frames per second while panning, Firefox / WebKit | Hover, Firefox / WebKit |
|---|---|---|---|---|
| markers | 1M | 55 / 97 ms | 53 / 52 | 2 / 4 ms |
| markers | 10M | 193 / 246 ms | 51 / 52 | 3 / 4 ms |
| lines | 1M | 74 / 64 ms | 53 / 52 | 5 / 4 ms |
| lines | 10M | 97 / 147 ms | 51 / 52 | 16 / 21 ms |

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

Without Plotly installed, import `hyperplot` and `hyperplot/react` directly; charts that need the fallback then reject with an error naming the attribute. A chart can also move between engines: a `react()` call with an unsupported figure hands it to Plotly, and Box/Lasso Select in the modebar does the same; event handlers carry over.

### Options

Under `config.hyperplot`:

| Option | Effect |
|---|---|
| `fallback: 'auto' \| 'warn' \| 'error'` | `'error'` throws instead of falling back (for CI) |
| `onFallback(reasons)` | Telemetry hook; reasons are attribute paths such as `layout.xaxis.type` |
| `engine: 'plotly'` | Force Plotly for one chart |
| `workerUrl` | Load the worker from `hyperplot/worker.js` at a same-origin URL instead of a blob (strict CSP `worker-src`) |
| `ui: 'modern'` | Opt-in modern UI (PRD 7): theme `'auto'`, LOD badge, undo/redo, inertial pan, animated zoom |
| `theme: 'light' \| 'dark' \| 'auto'` | Theme only. `'auto'` follows `prefers-color-scheme`; uses a colour-blind-safe palette |
| `lodBadge`, `undo`, `inertia`, `animate` | Enable modern features individually |

CSS custom properties on the chart or an ancestor (`--hp-paper`, `--hp-plot`, `--hp-font`, `--hp-font-family`, `--hp-grid`, `--hp-zeroline`, `--hp-line`, `--hp-colorway`) fill any styling the figure leaves unset, so charts can follow an app's design system. `Plotly.Hyperplot.report()` lists every fallback attribute seen this session.

**Strict CSP:** allow `worker-src blob:` (or use `workerUrl`). On pages that enforce Trusted Types, also add `trusted-types hyperplot`. If the worker is blocked, the chart falls back to Plotly and the warning names the directive to add.

**Keyboard and screen readers:**
- Charts are reached with Tab and carry a generated description. A mouse click doesn't focus them, as in Plotly.
- Left/Right move between points and announce their values; Up/Down switch traces.
- PageUp/PageDown, Home and End jump through the points.
- +/− zoom, and Shift+arrows pan.
- With `undo` on, Ctrl/⌘+Z undoes a zoom or pan.

## How it works

- **One shared worker and GPU context.** Every chart on the page renders through a single worker that owns one WebGL2 context. Each chart is drawn at its own size and handed to the main thread as an `ImageBitmap`. Shaders compile once, in parallel with the data upload. The main thread only moves columns (in ≤4 ms slices) and draws a thin SVG layer for axes, labels, hover and the modebar. While a newer frame is on its way, the displayed frame is shifted to stay aligned with the axes. Charts scrolled out of view pause.
- **Lines: M4.** Sorted series are reduced per pixel column to first/last/min/max (Jugel et al., VLDB 2014), which rasterises identically to the full line, and gaps are kept. The reduction covers one view-width either side, so panning reuses it. Hover on line traces uses a binary search on x instead of GPU picking.
- **Lines with unsorted x: pixel runs.** Consecutive samples in the same device pixel are replaced by the run's first and last sample and its x/y extremes (M4's guarantee, in 2-D). Crossings and draw order are kept. The cells are anchored to the data, not the view, so one reduction serves every pan position at a zoom level. A dense 2M-point x-y curve drops to about 24k vertices.
- **Lines are stroked once.** Segments overlap at every joint, and after M4 they stack inside each pixel column. Each segment writes its coverage into an R8 target with `MAX` blending, and one fullscreen pass then applies the colour. A translucent line keeps the same alpha where it overlaps itself, as Plotly's SVG `scatter` does. Plotly's `scattergl` blends each segment separately, so its translucent lines darken at overlaps; Hyperplot's do not.
- **Dense opaque markers: id splat + LOD.**
  - Pass 1 renders each point as a 1 px id (the last one wins, as in draw order).
  - Pass 2 draws one marker per occupied cell. A single colour draws in cell order; per-point colours draw in index order, so overlaps stack like Plotly's.
  - Pass 1 reads from a pyramid of per-cell "last point" sets, using the coarsest level whose cells are at most half a pixel. At 10M points that cut pass-1 GPU time from 24.4 ms to about 6 ms.
  - The id buffer doubles as the GPU picking buffer.
- **Translucent markers.** Points are counted per pixel cell (using LOD counts when zoomed out). Each pixel then gathers the markers that cover it and composites them analytically: k layers of alpha a give 1 − (1 − a)^k, which is what drawing every marker produces. Every pixel is written once, however many markers overlap it. Cells fully inside a marker are summed per row from prefix sums (two reads), and only the anti-aliased rim is read cell by cell, so the cost grows with the marker's radius rather than its area. Large translucent markers no longer fall back to drawing every point.
- **Heatmaps.** The z-matrix lives in a float texture. Which cell each device pixel shows is computed on the CPU in float64, following Plotly's two drawing paths (a stretched one-pixel-per-cell image for even grids, whole-pixel bricks for uneven ones and in Safari) and each browser's measured image-scaling rule, and the shader reads it from two small lookup textures. Colour scales are 256-entry lookup tables. Gaps are transparent, and `zsmooth` interpolates bilinearly.
- **Precision and memory.** The worker keeps one float32 offset per coordinate (from the data centre), and the GPU holds one copy of the positions, which shaders read by index instead of through per-point attributes. When the view zooms past float32 precision, the worker asks the main thread for the data again and keeps a float32 residual per coordinate. Date axes work in milliseconds. Missing values use sentinels, not NaN, because GPU compilers may fold NaN tests away.
- **Startup.** The shared worker starts while the page is idle after import, compiles the shaders and runs one warm-up draw per path, so the first chart doesn't pay for pipeline creation. `configure({ prewarm: false })` turns this off.
- **Plotly parity.**
  - Ported from plotly.js 4.3.1 source (see `NOTICE`): ticks (linear, log, date, category), number and date formatting, autorange, colour scales, colour bars, the modebar, hover labels and `hovertemplate`, and the legend.
  - Text is measured the way Plotly measures it (client rects, not `getBBox`), so layouts match in Firefox too, whose text rects are padded.
  - Plotly's class names (`js-plotly-plot`, `nsewdrag`, `xtick`, `hovertext`, `modebar-btn`) are kept, because apps and tests depend on them.
  - So is the mutation of `gd.data`, `gd.layout` and `gd._fullLayout`.

## Package

One npm package, `hyperplot`, with entry points (React and Plotly are optional peer dependencies):

| Import | Contents |
|---|---|
| `hyperplot` | Engine and Plotly-compatible API (106 KB gzip including the inlined worker, modebar, colour bars and legend; depends only on `d3-format` and `d3-time-format`) |
| `hyperplot/react` | react-plotly.js 4.x drop-in (`default`, `createPlotlyComponent`); `hyperplot/react/factory` matches `react-plotly.js/factory` |
| `hyperplot/compat` | Core + lazy Plotly fallback; migration target for `plotly.js-dist-min` |
| `hyperplot/compat/react` | React component with the fallback; migration target for `react-plotly.js` |

## Development

```sh
pnpm install
pnpm build                                    # the package (core, worker, entries, types)
pnpm test                                     # unit tests
pnpm typecheck
pnpm --filter bench dev                       # bench page on :5199
node bench/run-bench.mjs --sizes=1000000      # performance vs Plotly (--modes=markers,lines,heatmap,markers-color)
node bench/parity.mjs .                       # image diffs vs Plotly
node bench/event-parity.mjs                   # event payloads vs Plotly
node bench/hover-parity.mjs .                 # hover labels vs Plotly
node bench/legend-parity.mjs .                # legend clicks: events, visibility, pixels
node bench/check-deepzoom.mjs .               # deep zoom (float32 residuals) vs Plotly
node bench/check-compat.mjs                   # CSP/Trusted Types, responsive, path guard (no server needed)
node bench/check-modebar.mjs .                # modebar buttons, export, engine switching
node bench/check-modern.mjs .                 # theme, LOD badge, undo/redo
node bench/check-overlap.mjs                  # large traces take a no-overdraw path; translucent lines stroked once
node bench/dashboard.mjs hyperplot 24         # many charts on one page
pnpm --filter example-react-migration dev     # migration example on :5200
node examples/react-migration/check.mjs       # verify engines + events
```

Any of these runs in Firefox or WebKit with `BROWSER=firefox` or `BROWSER=webkit` (after `npx playwright install firefox webkit`), except `profile-pan.mjs` and `experiment-zoom.mjs`, which need Chromium.

## Known gaps (next)

- **Not yet accelerated** (falls back to Plotly):
  - subplots (several axes, `grid`, `domain`) and every other trace type (bar, box, histogram, contour, 3D, …);
  - hover modes other than `closest` (`x`, `y`, `x unified`) and spike lines;
  - multiple legends (`legend2`, …), legend group titles and editable legends;
  - per-point CSS colours and marker-size arrays;
  - selection (box/lasso, which already hands over to Plotly), shapes and annotations.
- **Translucent markers with per-point colours still draw every sample.** Colours blended in draw order depend on every layer, so the count/coverage reduction does not apply. Keeping only the last few samples per cell would bound the error in dense regions, but it can drop anti-aliased fringe pixels at the edges of a cluster, so it is not yet visually lossless.
- **1M first paint is about 5× faster than Plotly (4.3× for lines), not the 10× PRD §9 asks for.** In the benchmark every chart is the first on a fresh page, so starting the worker and compiling shaders are included. At 10M points the ratio is 14–18× (73× with a colour scale), and on a dashboard each further 100k-point chart shows a frame in about 2 ms.
- **Cold first visit:** compiling the shaders took up to about 370 ms the first time they ran on this machine (the OS caches them afterwards). The idle-time pre-warm hides this when the page has a moment between importing Hyperplot and drawing its first chart.
- **Memory at 50M markers is 763 MB:** one float32 per coordinate in the worker (381 MB, used for M4, line hover and building the level-of-detail pyramid) and one on the GPU for drawing (382 MB). Releasing the worker's copy, with that work reading the app's arrays through a `SharedArrayBuffer` (which needs cross-origin isolation), would roughly halve it again.
- **Browsers:** performance numbers are from Chromium. Firefox and WebKit pass the parity suites. The one residual is in Chromium: 0.021% on a hover-label heatmap, at cell boundaries that land exactly on device-pixel centres, where Chromium itself is not deterministic.
- **Not built yet:** server mode, the WebGPU backend, and a time-sliced main-thread renderer (browsers without WebGL2 in workers fall back to Plotly).

## License

[MIT](LICENSE). Parts of the axis, date, formatting, autorange, colour-scale, colour-bar, modebar, hover-label and legend code, and the React component, are ported from plotly.js and react-plotly.js (both MIT, © Plotly Technologies Inc.); see [NOTICE](NOTICE). Plotly is never bundled into `hyperplot`; `hyperplot/compat` loads your installed copy only when a chart falls back.
