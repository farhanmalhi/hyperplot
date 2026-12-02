import { describe, expect, it } from 'vitest';
import { GAP, M4Job, m4 } from '../src/engine/m4';

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/**
 * Vertical extent covered by a polyline inside each pixel column. Equal
 * extents per column means the rasterised 1px line is identical, which is the
 * M4 correctness property (Jugel et al. 2014).
 */
function columnSpans(x: Float64Array, y: Float64Array, idx: ArrayLike<number>, x0: number, cpu: number, cols: number) {
  const lo = new Float64Array(cols).fill(Infinity);
  const hi = new Float64Array(cols).fill(-Infinity);
  const mark = (c: number, v: number) => {
    if (c < 0 || c >= cols) return;
    if (v < lo[c]) lo[c] = v;
    if (v > hi[c]) hi[c] = v;
  };
  let prev = -1;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    if (i === GAP) {
      prev = -1;
      continue;
    }
    const pc = (x[i] - x0) * cpu;
    mark(Math.floor(pc), y[i]);
    if (prev >= 0) {
      // segment prev -> i: add its y at every column boundary it crosses
      const a = (x[prev] - x0) * cpu;
      const b = pc;
      for (let c = Math.floor(a) + 1; c <= Math.floor(b); c++) {
        const t = (c - a) / (b - a);
        const v = y[prev] + t * (y[i] - y[prev]);
        mark(c - 1, v);
        mark(c, v);
      }
    }
    prev = i;
  }
  return { lo, hi };
}

function series(n: number, seed: number, gapRate = 0) {
  const r = rng(seed);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  let v = 0;
  let t = 0;
  for (let i = 0; i < n; i++) {
    t += r() * 2;
    v += r() - 0.5;
    x[i] = t;
    y[i] = r() < gapRate ? NaN : v;
  }
  return { x, y };
}

describe('M4', () => {
  for (const [n, cols, gaps, seed] of [
    [10_000, 300, 0, 1],
    [50_000, 120, 0.001, 2],
    [5_000, 2_000, 0.01, 3],
    [200, 50, 0.05, 4],
  ] as const) {
    it(`keeps per-column extents identical (n=${n}, cols=${cols}, gaps=${gaps})`, () => {
      const { x, y } = series(n, seed, gaps);
      const x0 = x[0];
      const cpu = cols / (x[n - 1] - x0 + 1e-9);
      const full = Int32Array.from({ length: n }, (_, i) => (Number.isNaN(y[i]) ? GAP : i));
      const red = m4({ x, y, i0: 0, i1: n, x0, colsPerUnit: cpu });
      // each gap can split a column: one extra partial column (<= 4) plus the marker
      expect(red.length).toBeLessThanOrEqual(Math.min(n, cols * 4 + full.filter((v) => v === GAP).length * 5));
      const a = columnSpans(x, y, full, x0, cpu, cols);
      const b = columnSpans(x, y, red, x0, cpu, cols);
      for (let c = 0; c < cols; c++) {
        expect(b.lo[c]).toBeCloseTo(a.lo[c], 9);
        expect(b.hi[c]).toBeCloseTo(a.hi[c], 9);
      }
    });
  }

  it('emits ascending indices and preserves gaps', () => {
    const x = Float64Array.from([0, 1, 2, 3, 4, 5]);
    const y = Float64Array.from([1, 2, NaN, 4, 5, 6]);
    const red = Array.from(m4({ x, y, i0: 0, i1: 6, x0: 0, colsPerUnit: 1 }));
    expect(red).toEqual([0, 1, GAP, 3, 4, 5]);
  });

  it('incremental steps give the same result as one pass', () => {
    const { x, y } = series(30_000, 9, 0.002);
    const input = { x, y, i0: 0, i1: x.length, x0: x[0], colsPerUnit: 500 / (x[x.length - 1] - x[0]) };
    const job = new M4Job(input);
    while (!job.step(777));
    expect(Array.from(job.result())).toEqual(Array.from(m4(input)));
  });
});
