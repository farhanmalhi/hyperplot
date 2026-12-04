# Hyperplot

GPU-accelerated, worker-rendered charting with the Plotly.js API, published as one npm package (`hyperplot`). Accelerated: scatter/scattergl (lines, markers, colour-scale markers, translucent markers) and heatmap on linear, log, date and category axes, with the legend, `hovertemplate` and closest-point hover, single subplot; everything else falls back to real Plotly per chart. Parity is checked in Chromium, Firefox and WebKit.

## Commands

- `pnpm build` — build all packages (topological; core emits `dist/` + `dist/types`)
- `pnpm test` — vitest unit tests (`packages/*/test`)
- `pnpm typecheck`
- Bench: `pnpm --filter bench dev` (port 5199), then `node bench/run-bench.mjs [--sizes=…] [--modes=…] [--libs=…]`. Also in `bench/`: `smoke.mjs` (screenshot one chart), `diff.mjs` (pixel-diff two PNGs), `parity.mjs` (image diffs vs Plotly), `profile-pan.mjs` (main-thread profile during a pan), `experiment-zoom.mjs` (per-pass GPU timings via `EXT_disjoint_timer_query_webgl2`, reported in `FrameInfo.gpu`), `check-compat.mjs` (Trusted Types/CSP, `config.responsive`, plotly.js 4 event fields, path guard, modern CSS colours; no dev server needed), `event-parity.mjs` (hover/click/zoom payloads vs Plotly), `check-modebar.mjs`, `check-modern.mjs` (theme, LOD badge, undo), `dashboard.mjs <lib> <n>` (many charts on one page), `check-overlap.mjs` (every large trace takes a no-overdraw path; translucent lines are stroked once), `hover-parity.mjs` (hover labels vs Plotly, incl. templates), `legend-parity.mjs` (legend clicks: events, visibility, pixels), `check-deepzoom.mjs` (float32 residual path vs Plotly), `gen-fixtures-*.mjs` (record unit-test fixtures from real Plotly into `packages/hyperplot/test/fixtures/<name>/`; no dev server; two runs must produce identical files). `parity.mjs` covers dates, log/category axes, heatmaps, colour scales and legends too (`ONLY=<regex>` filters cases).
- `BROWSER=firefox|webkit` runs any bench script in that engine (`bench/browser.mjs`); `profile-pan.mjs` and `experiment-zoom.mjs` stay Chromium-only (CDP profiler, timer queries), and the Long Tasks API only exists in Chromium. Install engines with `npx playwright install firefox webkit`.
- Migration example: `pnpm --filter example-react-migration dev` (port 5200), then `node examples/react-migration/check.mjs`.
- The bench and example serve the built `dist/` of the package. Rebuild (`pnpm build`) after changes, and don't rebuild while a bench run is in flight (Vite reloads the page).

## Layout

- `packages/hyperplot/src/api/` — Plotly-compatible API (`plotly.ts`), per-chart controller (`chart.ts`), capability manifest (`capabilities.ts`), Plotly fallback loader (`fallback.ts`), graph-div events (`events.ts`)
- `packages/hyperplot/src/layout/` — defaults, autorange, ticks/number formatting (ported from plotly.js 4.3.1; keep in sync with its source, not its docs)
- `packages/hyperplot/src/engine/` — worker protocol, main-thread host (one shared worker for all charts; chunked, time-sliced column transfer; started on idle after import by `schedulePrewarm`, opt out with `configure({ prewarm: false })`), M4, LOD pyramid
- Storage: the worker keeps one float32 offset per coordinate (from the data centre) and the GPU one position copy, read by vertex pulling (no per-point attributes). When the view zooms past float32 precision the worker posts `precise`, the main thread re-sends x/y with `lo: true`, and the worker keeps float32 residuals.
- `packages/hyperplot/src/worker/` — WebGL2 renderer and shaders: one context in the worker, frames out as ImageBitmaps; splat/LOD markers, translucent coverage, heatmaps, M4 and pixel-run lines (`engine/runs.ts`); traces drawn in Plotly's paint order (`engine/order.ts`, per-trace views in `worker/views.ts`)
- `packages/hyperplot/src/engine/heatmapcells.ts` — which heatmap cell each device pixel shows, per browser, measured from real Plotly (`bench/gen-fixtures-heatmap-fast.mjs`): float64 on the CPU, read by the shader from two lookup textures
- `packages/hyperplot/src/layout/subplots.ts` + `pipeline.ts` — Plotly's multi-axis layout defaults, autorange (concatExtremes/doAutoRange) and constraints; every chart goes through them. Drawing more than one subplot is still behind `config.hyperplot.experimentalSubplots` (off by default; multi-axis figures fall back without it). `bar.ts`, `histogram.ts`, `box.ts`, `hovermode.ts` are standalone ports tested against Plotly fixtures, not wired into the chart yet
- `packages/hyperplot/src/layout/` also holds `dates.ts`, `colorscale.ts`, `axistype.ts` (Plotly autotype), `category.ts`, `hovertemplate.ts`, `theme.ts` (opt-in themes / CSS tokens)
- `packages/hyperplot/src/overlay/` also holds `modebar.ts` (+ icons), `colorbar.ts`, `legend.ts`, `notifier.ts` (the legend's one-time tip), `styledtext.ts` (Plotly pseudo-HTML → tspans); the legend and colour bars live in the top svg after the drag layer (colour bars above the legend, as in Plotly); `src/a11y/` keyboard and screen-reader access
- `packages/hyperplot/src/overlay/`, `interact/` — SVG axes/hover layer and gestures (Plotly class names kept on purpose)
- `packages/hyperplot/src/react/` — `hyperplot/react`: port of the react-plotly.js 4.1.0 factory
- `packages/hyperplot/src/compat/` — `hyperplot/compat` and `hyperplot/compat/react`: core + lazy Plotly fallback (migration targets)
- One npm package (`hyperplot`) with subpath entries. `build.mjs` keeps the core and compat as single shared files: other entries import them as siblings, never bundle them (one core instance per app).

## Invariants

- The capability manifest is an allow-list. Only add an attribute after it renders and behaves like Plotly (pixel diff + event payload). Unknown attributes must fall back, never error.
- Nothing heavy on the main thread: data moves in ≤4 ms slices; parsing, extents, aggregation and drawing happen in the worker.
- Never test for NaN in shaders (`v != v` gets folded away on some GPUs): encode gaps as the ±3e38 sentinel on the CPU.
- Heatmap cell edges follow Plotly's two drawing paths ('fast' pixelated image for `_islinear` grids, 'default' bricks otherwise and in Safari) and each engine's measured scaling rule (`engine/heatmapcells.ts`); don't pick heatmap cells in data space in the shader for those paths. Chromium's exact-tie pixels are GPU noise in Plotly itself (accepted: hover-parity heatmap 340 px, 0.021%). WebKit rounds Plotly's svg to device px but our canvas to CSS px at fractional page offsets (`svgCanvasShift`).
- Create textures before binding units for a draw (creation binds to the active unit and can clobber a bound sampler).
- Keep `bench/parity.mjs` and `bench/event-parity.mjs` at their current results (≤0.03% pixels, 0 event differences) when touching rendering or interaction, and `hover-parity.mjs` / `legend-parity.mjs` when touching hover or the legend. Check Firefox and WebKit as well as Chromium when touching text layout.
- Measure text as Plotly's `Drawing.bBox` does: `getBoundingClientRect` relative to the svg origin, not `getBBox`. Firefox pads text client rects by about 3 px per side, which `TextBox.left` carries.
- Every vertex shader reads an active attribute at location 0 (`a_zero`, fed by a one-element buffer with divisor 1; lines use `a_hi0`). Without it Firefox on macOS emulates attrib 0 with a buffer of every vertex, per draw.
- A mouse click must not focus the chart container (it is tabbable for keyboard users): Plotly's `:focus-within` rule would keep the hover modebar shown, so `a11y.ts` cancels mousedown like Plotly's dragElement.
- Aggregation must stay visually lossless (M4 keeps first/last/min/max and gaps; pixel runs keep each same-cell run's first/last and x/y extremes; the splat path and its LOD pyramid only apply to opaque, single-size markers; per-point colours use the index-ordered splat). Re-run the pixel diffs and `bench/check-overlap.mjs` after touching the renderer.
- Lines are stroked once: a line trace's segments go through the MAX-blended coverage target, never straight into the canvas (overlapping segments would darken translucent lines; Plotly's SVG stroke doesn't). Overlapping markers do stack, as in Plotly; for large traces that stacking is computed per pixel (splat / count+coverage), not by blending every marker.
- Benchmark numbers in the README come from `bench/run-bench.mjs` runs; don't edit them by hand.
- Plotly reference source for porting: `node_modules/.pnpm/plotly.js@4.3.1*/node_modules/plotly.js/src`. Check its `CHANGELOG.md` when bumping Plotly: 4.x changed defaults we mirror (doubleClickDelay 500, WCAG label contrast, tick snapping, top-level xPixel/yPixel).
- Migration aliases must be exact-match (`/^plotly\.js-dist-min$/`), because compat deep-imports `plotly.js-dist-min/plotly.min.js` for the fallback.
