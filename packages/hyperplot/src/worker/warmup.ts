/**
 * Pre-warm: run every draw path once on small synthetic data, so the first
 * real chart does not pay for GPU pipeline creation (ANGLE's Metal/D3D
 * backends build pipeline state at the first draw with a given program,
 * target format and blend state, after the GLSL compile) or for the JIT
 * warm-up of the ingest and reduction loops.
 */
import type { ScaleStyle, TraceStyle, ViewState } from '../engine/protocol';
import { Renderer, analyse, analyseGrid, emptyTrace, ingestColumn, type TraceData } from './renderer';

/** Above the splat/coverage/line-reduction thresholds so those paths run. */
const BIG = 250_000;
const SMALL = 2_000;
const CHUNK = 1 << 16;

function synthetic(n: number, withC: boolean): TraceData {
  const t = emptyTrace(-1, n, withC ? ['x', 'y', 'c'] : ['x', 'y']);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = i;
    y[i] = Math.sin(i * 0.001) + ((i * 7919) % 1000) / 1000;
  }
  for (let o = 0; o < n; o += CHUNK) {
    const e = Math.min(n, o + CHUNK);
    ingestColumn(t, 'x', o, x.subarray(o, e));
    ingestColumn(t, 'y', o, y.subarray(o, e));
    if (withC) ingestColumn(t, 'c', o, y.subarray(o, e));
  }
  t.ready = true;
  t.ext = analyse(t, 0);
  return t;
}

export function warmUp(r: Renderer) {
  const big = synthetic(BIG, true);
  const small = synthetic(SMALL, true);
  const grid = emptyTrace(-1, 16, []);
  grid.grid = {
    rows: 4,
    cols: 4,
    z: Float32Array.from({ length: 16 }, (_, i) => (i === 5 ? NaN : i)),
    xEdges: Float64Array.from([0, 1, 2, 3, 4]),
    yEdges: Float64Array.from([0, 1, 2, 3, 4]),
  };
  grid.ready = true;
  grid.ext = analyseGrid(grid, 0);

  const lut = new Uint8Array(1024);
  for (let i = 0; i < 1024; i++) lut[i] = i % 4 === 3 ? 255 : (i >> 2) & 255;
  const scale: ScaleStyle = { lut, min: -1, max: 2 };
  const base: TraceStyle = {
    index: 0,
    kind: 'scatter',
    visible: true,
    lines: false,
    markers: true,
    marker: { size: 6, color: [0.1, 0.4, 0.7, 1], opacity: 1, scale: null },
    line: { width: 2, color: [0.1, 0.4, 0.7, 1] },
    opacity: 1,
    heatmap: null,
    xaxis: 'x',
    yaxis: 'y',
    rank: 12,
  };
  const marker = (m: Partial<TraceStyle['marker']>): TraceStyle => ({ ...base, marker: { ...base.marker, ...m } });
  const lines: TraceStyle = { ...base, lines: true, markers: false };
  const view = (t: TraceData): ViewState => ({
    width: 160,
    height: 120,
    dpr: 1,
    plot: { x: 10, y: 10, w: 140, h: 100 },
    xr: [t.ext!.xmin, t.ext!.xmax],
    yr: [t.ext!.ymin, t.ext!.ymax],
  });
  let serial = 1;
  const runs: [TraceData, TraceStyle][] = [
    [big, marker({})], // id pass + splat
    [big, marker({ scale })], // ordered (culled) colour-scale markers
    [big, marker({ color: [0.1, 0.4, 0.7, 0.5] })], // translucent coverage
    [big, lines], // M4 + two-pass stroke
    [small, marker({})], // direct markers
    [small, marker({ scale })],
    [small, lines], // direct lines
    [grid, { ...base, kind: 'heatmap', markers: false, heatmap: { scale, smooth: false } }],
    [grid, { ...base, kind: 'heatmap', markers: false, heatmap: { scale, smooth: true } }],
  ];
  for (const [t, s] of runs) r.render(view(t), [t], [s], serial++);
  // GPU picking (id buffer read-back)
  r.pick(view(big), [big], [marker({})], 70, 60, 10, serial++);
  r.canvas.transferToImageBitmap().close();
  for (const t of [big, small, grid]) r.releaseGpu(t);
}
