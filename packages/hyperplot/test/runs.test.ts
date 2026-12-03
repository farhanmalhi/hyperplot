import { describe, expect, it } from 'vitest';
import { GAP } from '../src/engine/m4';
import { RunsJob, reduceRuns, type RunsInput } from '../src/engine/runs';

function rng(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

/** Dense x-y trajectory with unsorted x: many consecutive samples per cell. */
function trajectory(n: number, seed: number, gapRate = 0, loops = 20, noise = 0.3) {
  const r = rng(seed);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = (i / n) * 2 * loops * Math.PI;
    x[i] = Math.sin(t * 1.01) * 100 + (r() - 0.5) * noise;
    y[i] = Math.cos(t * 0.73) * 60 + (r() - 0.5) * noise;
    if (r() < gapRate) (r() < 0.5 ? x : y)[i] = NaN;
  }
  return { x, y };
}

const finite = (x: Float64Array, y: Float64Array, i: number) => x[i] - x[i] === 0 && y[i] - y[i] === 0;

/**
 * The reduction is visually lossless when (1) every segment of the reduced
 * path either stays inside one cell or is an original segment kept verbatim,
 * and (2) every run of same-cell samples keeps its first, last and bounding box.
 */
function check(inp: RunsInput, out: Int32Array) {
  const { x, y, n, x0, y0, sx, sy } = inp;
  const cell = (i: number) => `${Math.floor((x[i] - x0) * sx)},${Math.floor((y[i] - y0) * sy)}`;
  let prev = -1;
  for (const i of out) {
    if (i === GAP) {
      prev = -1;
      continue;
    }
    if (prev >= 0) {
      expect(i).toBeGreaterThan(prev);
      if (cell(i) !== cell(prev)) expect(i).toBe(prev + 1);
    }
    prev = i;
  }
  const kept = new Set(out);
  let gaps = 0;
  for (let i = 0; i < n; ) {
    if (!finite(x, y, i)) {
      gaps++;
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < n && finite(x, y, j + 1) && cell(j + 1) === cell(i)) j++;
    expect(kept.has(i)).toBe(true);
    expect(kept.has(j)).toBe(true);
    const box = (pick: (k: number) => boolean) => {
      let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
      for (let k = i; k <= j; k++) {
        if (!pick(k)) continue;
        a = Math.min(a, x[k]); b = Math.max(b, x[k]);
        c = Math.min(c, y[k]); d = Math.max(d, y[k]);
      }
      return [a, b, c, d];
    };
    expect(box((k) => kept.has(k))).toEqual(box(() => true));
    i = j + 1;
  }
  expect(out.filter((v) => v === GAP).length).toBe(gaps);
}

describe('pixel-run reduction (unsorted lines)', () => {
  for (const [n, px, gaps, seed] of [
    [200_000, 900, 0, 1],
    [100_000, 300, 0.001, 2],
    [20_000, 4000, 0.01, 3],
    [500, 50, 0.05, 4],
  ] as const) {
    it(`keeps runs' ends and bounding boxes (n=${n}, ${px}px, gaps=${gaps})`, () => {
      const { x, y } = trajectory(n, seed, gaps);
      const inp: RunsInput = { x, y, n, x0: -7.3, y0: 11.1, sx: px / 200, sy: (px * 0.55) / 120 };
      const out = reduceRuns(inp);
      check(inp, out);
    });
  }

  it('reduces a dense trajectory by an order of magnitude', () => {
    // high-rate sensor path: ~40 samples per pixel along the curve
    const n = 1_000_000;
    const { x, y } = trajectory(n, 5, 0, 2, 0.001);
    const out = reduceRuns({ x, y, n, x0: 0, y0: 0, sx: 1800 / 200, sy: 1000 / 120 });
    expect(out.length).toBeLessThan(n / 10);
  });

  it('gives the same result when run incrementally', () => {
    const n = 50_000;
    const { x, y } = trajectory(n, 6, 0.002);
    const inp: RunsInput = { x, y, n, x0: 0, y0: 0, sx: 4, sy: 4 };
    const job = new RunsJob(inp);
    while (!job.step(997));
    expect(Array.from(job.result())).toEqual(Array.from(reduceRuns(inp)));
  });

  it('keeps every sample when no two consecutive samples share a cell', () => {
    const x = Float64Array.from([0, 5, 1, 9, 3]);
    const y = Float64Array.from([0, 5, 9, 1, 3]);
    expect(Array.from(reduceRuns({ x, y, n: 5, x0: 0, y0: 0, sx: 1, sy: 1 }))).toEqual([0, 1, 2, 3, 4]);
  });
});
