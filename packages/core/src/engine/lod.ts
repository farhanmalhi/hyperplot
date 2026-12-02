/**
 * Level-of-detail pyramid for dense opaque markers.
 *
 * Each level is a square grid over the data extent; per cell it keeps the
 * sample with the highest index (the one drawn last, i.e. the one visible).
 * When a level's cells are at most half a CSS pixel in the current view,
 * drawing only that level's samples gives the same pixels as drawing all of
 * them, apart from sub-pixel effects at cell boundaries inside dense regions.
 *
 * Built as a generator so the worker can spread the work across frames.
 * Output index lists are ascending, so draw order is preserved.
 */

export interface LodLevel {
  /** cells per side */
  grid: number;
  /** cell size in data units */
  cellW: number;
  cellH: number;
  /** ascending sample indices, one per occupied cell */
  indices: Uint32Array;
}

export interface LodInput {
  x: Float64Array;
  y: Float64Array;
  n: number;
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
}

/** Finest grid first; each next level halves the resolution. */
export const LOD_GRIDS = [4096, 2048, 1024];

/** Yields after roughly `step` units of work so callers can time-slice. */
export function* buildLod(input: LodInput, step = 1_000_000): Generator<void, LodLevel[]> {
  const { x, y, n, xmin, xmax, ymin, ymax } = input;
  const G = LOD_GRIDS[0];
  const spanX = xmax - xmin || 1;
  const spanY = ymax - ymin || 1;
  // scale so that xmax lands in the last cell, not one past it
  const sx = (G * (1 - 1e-12)) / spanX;
  const sy = (G * (1 - 1e-12)) / spanY;

  // winner[cell] = index + 1 of the last sample in that cell (0 = empty)
  let winner = new Uint32Array(G * G);
  for (let i = 0; i < n; i++) {
    const xv = x[i];
    const yv = y[i];
    if (xv - xv === 0 && yv - yv === 0) {
      const cx = Math.floor((xv - xmin) * sx);
      const cy = Math.floor((yv - ymin) * sy);
      winner[cy * G + cx] = i + 1;
    }
    if (i % step === step - 1) yield;
  }

  const levels: LodLevel[] = [];
  const mark = new Uint8Array(n);
  let g = G;
  for (let level = 0; level < LOD_GRIDS.length; level++) {
    if (level > 0) {
      // parent cell keeps the max index of its 2x2 children
      const pg = g >> 1;
      const parent = new Uint32Array(pg * pg);
      for (let cy = 0; cy < g; cy++) {
        const row = cy * g;
        const prow = (cy >> 1) * pg;
        for (let cx = 0; cx < g; cx++) {
          const w = winner[row + cx];
          const p = prow + (cx >> 1);
          if (w > parent[p]) parent[p] = w;
        }
        if (cy % 256 === 255) yield;
      }
      winner = parent;
      g = pg;
    }
    // collect winners in index order via a mark array (avoids sorting)
    mark.fill(0);
    let count = 0;
    for (let c = 0; c < winner.length; c++) {
      const w = winner[c];
      if (w) {
        mark[w - 1] = 1;
        count++;
      }
      if (c % (step * 4) === step * 4 - 1) yield;
    }
    const indices = new Uint32Array(count);
    let k = 0;
    for (let i = 0; i < n; i++) {
      if (mark[i]) indices[k++] = i;
      if (i % (step * 2) === step * 2 - 1) yield;
    }
    levels.push({ grid: g, cellW: spanX / g, cellH: spanY / g, indices });
  }
  return levels;
}

/**
 * Coarsest level whose cells are at most half a CSS pixel in the view, or
 * null when the view is zoomed in past the finest level.
 */
export function pickLevel<T extends { cellW: number; cellH: number }>(levels: T[], pxW: number, pxH: number): T | null {
  for (let i = levels.length - 1; i >= 0; i--) {
    const l = levels[i];
    if (l.cellW <= 0.5 * pxW && l.cellH <= 0.5 * pxH) return l;
  }
  return null;
}
