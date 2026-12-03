# Hyperplot

GPU-accelerated, worker-rendered charting with the Plotly.js API. Current scope is the Foundation milestone: scatter/scattergl (lines, markers) on linear axes; everything else falls back to real Plotly per chart.

## Commands

- `pnpm build` — build all packages (topological; core emits `dist/` + `dist/types`)
- `pnpm test` — vitest unit tests (`packages/*/test`)
- `pnpm typecheck`
- Bench: `pnpm --filter bench dev` (port 5199), then `node bench/run-bench.mjs [--sizes=…] [--modes=…] [--libs=…]`. Also in `bench/`: `smoke.mjs` (screenshot one chart), `diff.mjs` (pixel-diff two PNGs), `parity.mjs` (titled/styled figures vs Plotly), `profile-pan.mjs` (main-thread profile during a pan), `experiment-zoom.mjs` (per-pass GPU timings via `EXT_disjoint_timer_query_webgl2`, reported in `FrameInfo.gpu`), `check-compat.mjs` (Trusted Types/CSP, `config.responsive`, plotly.js 4 event fields, path guard, modern CSS colours; no dev server needed).
- Migration example: `pnpm --filter example-react-migration dev` (port 5200), then `node examples/react-migration/check.mjs`.
- The bench and example serve the built `dist/` of the package. Rebuild (`pnpm build`) after changes, and don't rebuild while a bench run is in flight (Vite reloads the page).

## Layout

- `packages/hyperplot/src/api/` — Plotly-compatible API (`plotly.ts`), per-chart controller (`chart.ts`), capability manifest (`capabilities.ts`), Plotly fallback loader (`fallback.ts`), graph-div events (`events.ts`)
- `packages/hyperplot/src/layout/` — defaults, autorange, ticks/number formatting (ported from plotly.js 4.3.1; keep in sync with its source, not its docs)
- `packages/hyperplot/src/engine/` — worker protocol, main-thread host (chunked, time-sliced column transfer), M4
- `packages/hyperplot/src/worker/` — WebGL2 renderer and shaders (runs in the worker on an OffscreenCanvas)
- `packages/hyperplot/src/overlay/`, `interact/` — SVG axes/hover layer and gestures (Plotly class names kept on purpose)
- `packages/hyperplot/src/react/` — `hyperplot/react`: port of the react-plotly.js 4.1.0 factory
- `packages/hyperplot/src/compat/` — `hyperplot/compat` and `hyperplot/compat/react`: core + lazy Plotly fallback (migration targets)
- One npm package (`hyperplot`) with subpath entries. `build.mjs` keeps the core and compat as single shared files: other entries import them as siblings, never bundle them (one core instance per app).

## Invariants

- The capability manifest is an allow-list. Only add an attribute after it renders and behaves like Plotly (pixel diff + event payload). Unknown attributes must fall back, never error.
- Nothing heavy on the main thread: data moves in ≤4 ms slices; parsing, extents, aggregation and drawing happen in the worker.
- Aggregation must stay visually lossless (M4 keeps first/last/min/max and gaps; the splat path and its LOD pyramid only apply to opaque, single-size, single-colour markers). Re-run the pixel diffs after touching the renderer.
- Benchmark numbers in the README come from `bench/run-bench.mjs` runs; don't edit them by hand.
- Plotly reference source for porting: `node_modules/.pnpm/plotly.js@4.3.1*/node_modules/plotly.js/src`. Check its `CHANGELOG.md` when bumping Plotly: 4.x changed defaults we mirror (doubleClickDelay 500, WCAG label contrast, tick snapping, top-level xPixel/yPixel).
- Migration aliases must be exact-match (`/^plotly\.js-dist-min$/`), because compat deep-imports `plotly.js-dist-min/plotly.min.js` for the fallback.
