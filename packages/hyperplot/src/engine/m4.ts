/**
 * M4 aggregation (Jugel et al., VLDB 2014): for every pixel column keep the
 * first, last, min and max sample. Rasterising the reduced polyline as a
 * connected line produces the same pixels as rasterising the full series, so
 * this is visually lossless for line charts. Gaps (non-finite y) are kept: a
 * gap closes the current column and emits a break marker.
 *
 * Pure and allocation-light so the same code runs in the worker, in tests and
 * (later) in the Rust/WASM port that the server shares.
 */

export const GAP = -1;

export interface M4Input {
  x: Float64Array;
  y: Float64Array;
  /** first index to scan (inclusive) */
  i0: number;
  /** last index to scan (exclusive) */
  i1: number;
  /** data value at the left edge of column 0 */
  x0: number;
  /** columns per data unit (> 0) */
  colsPerUnit: number;
}

/**
 * Incremental M4 so the worker can split long scans across frames.
 * Output is a list of sample indices in ascending order, with GAP markers.
 */
export class M4Job {
  readonly out: Int32Array[] = [];
  private buf = new Int32Array(4096);
  private len = 0;
  private i: number;
  private col = NaN;
  private first = -1;
  private last = -1;
  private min = -1;
  private max = -1;
  done = false;

  constructor(readonly input: M4Input) {
    this.i = input.i0;
  }

  /** Process up to `budget` samples. Returns true when finished. */
  step(budget: number): boolean {
    const { x, y, i1, x0, colsPerUnit } = this.input;
    const end = Math.min(i1, this.i + budget);
    let i = this.i;
    let col = this.col;
    let first = this.first;
    let last = this.last;
    let min = this.min;
    let max = this.max;
    for (; i < end; i++) {
      const yi = y[i];
      if (yi !== yi || yi === Infinity || yi === -Infinity) {
        if (first !== -1) {
          this.flush(first, min, max, last);
          first = -1;
        }
        this.push(GAP);
        col = NaN;
        continue;
      }
      const c = Math.floor((x[i] - x0) * colsPerUnit);
      if (c !== col || first === -1) {
        if (first !== -1) this.flush(first, min, max, last);
        col = c;
        first = last = min = max = i;
      } else {
        last = i;
        if (yi < y[min]) min = i;
        else if (yi > y[max]) max = i;
      }
    }
    this.i = i;
    this.col = col;
    this.first = first;
    this.last = last;
    this.min = min;
    this.max = max;
    if (i >= i1) {
      if (first !== -1) this.flush(first, min, max, last);
      this.first = -1;
      this.done = true;
    }
    return this.done;
  }

  /** All emitted indices (and GAP markers) as one array. */
  result(): Int32Array {
    const total = this.out.reduce((s, a) => s + a.length, 0) + this.len;
    const res = new Int32Array(total);
    let o = 0;
    for (const a of this.out) {
      res.set(a, o);
      o += a.length;
    }
    res.set(this.buf.subarray(0, this.len), o);
    return res;
  }

  private flush(first: number, min: number, max: number, last: number) {
    // emit the (up to) four samples in index order, without duplicates
    let a = first;
    let b = min < max ? min : max;
    let c = min < max ? max : min;
    let d = last;
    this.push(a);
    if (b !== a) this.push(b);
    if (c !== b && c !== a) this.push(c);
    if (d !== c && d !== b && d !== a) this.push(d);
  }

  private push(v: number) {
    if (this.len === this.buf.length) {
      this.out.push(this.buf);
      this.buf = new Int32Array(this.buf.length * 2);
      this.len = 0;
    }
    this.buf[this.len++] = v;
  }
}

export function m4(input: M4Input): Int32Array {
  const job = new M4Job(input);
  job.step(Infinity);
  return job.result();
}

/** First index with x[i] >= v (x sorted ascending). */
export function lowerBound(x: Float64Array, v: number, n = x.length): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (x[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index with x[i] > v (x sorted ascending). */
export function upperBound(x: Float64Array, v: number, n = x.length): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (x[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
