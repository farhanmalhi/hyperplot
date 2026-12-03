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
  /** samples in each cell, aligned with `indices` (translucent markers need them) */
  counts: Uint32Array;
}

export interface LodInput {
  /** sample columns (float64, or float32 offsets with xmin..ymax in the same frame) */
  x: Float64Array | Float32Array;
  y: Float64Array | Float32Array;
  n: number;
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
}

function clampCell(c: number, g: number): number {
  return c < 0 ? 0 : c >= g ? g - 1 : c;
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
  let count = new Uint32Array(G * G);
  for (let i = 0; i < n; i++) {
    const xv = x[i];
    const yv = y[i];
    if (xv - xv === 0 && yv - yv === 0) {
      // clamp: float32 samples can round a hair outside the float64 extents
      const cell = clampCell(Math.floor((yv - ymin) * sy), G) * G + clampCell(Math.floor((xv - xmin) * sx), G);
      winner[cell] = i + 1;
      count[cell]++;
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
      const parentCount = new Uint32Array(pg * pg);
      for (let cy = 0; cy < g; cy++) {
        const row = cy * g;
        const prow = (cy >> 1) * pg;
        for (let cx = 0; cx < g; cx++) {
          const w = winner[row + cx];
          const p = prow + (cx >> 1);
          if (w > parent[p]) parent[p] = w;
          parentCount[p] += count[row + cx];
        }
        if (cy % 256 === 255) yield;
      }
      winner = parent;
      count = parentCount;
      g = pg;
    }
    // collect winners in index order via a mark array (avoids sorting)
    mark.fill(0);
    let occupied = 0;
    for (let c = 0; c < winner.length; c++) {
      const w = winner[c];
      if (w) {
        mark[w - 1] = 1;
        occupied++;
      }
      if (c % (step * 4) === step * 4 - 1) yield;
    }
    const indices = new Uint32Array(occupied);
    const counts = new Uint32Array(occupied);
    const shift = Math.log2(G / g);
    let k = 0;
    for (let i = 0; i < n; i++) {
      if (mark[i]) {
        indices[k] = i;
        // the winner's cell at this level holds the count for the whole cell
        const cx = clampCell(Math.floor((x[i] - xmin) * sx), G) >> shift;
        const cy = clampCell(Math.floor((y[i] - ymin) * sy), G) >> shift;
        counts[k++] = count[cy * g + cx];
      }
      if (i % (step * 2) === step * 2 - 1) yield;
    }
    levels.push({ grid: g, cellW: spanX / g, cellH: spanY / g, indices, counts });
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
