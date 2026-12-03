import { describe, expect, it } from 'vitest';
import { LOD_GRIDS, buildLod, pickLevel } from '../src/engine/lod';

function run<T>(gen: Generator<void, T>): T {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

function data(n: number, seed = 1) {
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  let s = seed;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n; i++) {
    x[i] = r() * r() * 100;
    y[i] = r() * 10;
  }
  x[7] = NaN;
  return { x, y };
}

describe('marker LOD pyramid', () => {
  const n = 300_000;
  const { x, y } = data(n);
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (let i = 0; i < n; i++) {
    if (Number.isNaN(x[i])) continue;
    xmin = Math.min(xmin, x[i]); xmax = Math.max(xmax, x[i]);
    ymin = Math.min(ymin, y[i]); ymax = Math.max(ymax, y[i]);
  }
  const levels = run(buildLod({ x, y, n, xmin, xmax, ymin, ymax }, 10_000));

  it('builds one level per grid, coarser levels keep fewer samples', () => {
    expect(levels.map((l) => l.grid)).toEqual(LOD_GRIDS);
    for (let i = 1; i < levels.length; i++) expect(levels[i].indices.length).toBeLessThanOrEqual(levels[i - 1].indices.length);
  });

  it('keeps indices ascending (draw order) and drops non-finite samples', () => {
    for (const l of levels) {
      for (let i = 1; i < l.indices.length; i++) expect(l.indices[i]).toBeGreaterThan(l.indices[i - 1]);
      expect(Array.from(l.indices)).not.toContain(7);
    }
  });

  it('keeps exactly the last sample of every occupied cell', () => {
    const l = levels[1];
    const G = l.grid;
    const sx = (G * (1 - 1e-12)) / (xmax - xmin);
    const sy = (G * (1 - 1e-12)) / (ymax - ymin);
    const last = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      if (Number.isNaN(x[i])) continue;
      // level 1 cells are 2x2 blocks of level-0 cells
      const c0x = Math.floor((x[i] - xmin) * ((LOD_GRIDS[0] * (1 - 1e-12)) / (xmax - xmin)));
      const c0y = Math.floor((y[i] - ymin) * ((LOD_GRIDS[0] * (1 - 1e-12)) / (ymax - ymin)));
      last.set((c0y >> 1) * G + (c0x >> 1), i);
    }
    expect(sx).toBeGreaterThan(0);
    expect(sy).toBeGreaterThan(0);
    expect(Array.from(l.indices)).toEqual([...last.values()].sort((a, b) => a - b));
  });

  it('picks the coarsest level with cells at most half a pixel', () => {
    const fake = [
      { cellW: 0.01, cellH: 0.01 },
      { cellW: 0.02, cellH: 0.02 },
      { cellW: 0.04, cellH: 0.04 },
    ];
    expect(pickLevel(fake, 0.1, 0.1)).toBe(fake[2]);
    expect(pickLevel(fake, 0.05, 0.05)).toBe(fake[1]);
    expect(pickLevel(fake, 0.01, 0.01)).toBeNull();
  });
});
