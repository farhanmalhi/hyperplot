/**
 * Pixel-run reduction for lines whose x is not sorted (trajectories, x-y
 * sensor pairs, parametric curves), where M4's column scan does not apply.
 *
 * Consecutive samples that fall in the same device-pixel cell are replaced by
 * the run's first and last sample plus its x/y extremes, in index order. The
 * reduced path stays inside the cell and keeps the run's bounding box, so it
 * rasterises like the full path to within the cell (M4's guarantee, in 2-D).
 * Distinct visits to the same cell stay separate, so draw order and crossings
 * are kept.
 *
 * The cell grid is anchored at a fixed origin, not at the view, so one
 * reduction serves every pan position at the same zoom.
 */
import { GAP, type Samples } from './m4';

export interface RunsInput {
  x: Samples;
  y: Samples;
  /** optional float32 residuals (deep zoom): value = x[i] + xLo[i] */
  xLo?: Float32Array | null;
  yLo?: Float32Array | null;
  n: number;
  /** grid origin (data units) */
  x0: number;
  y0: number;
  /** cells per data unit (> 0) */
  sx: number;
  sy: number;
}

export class RunsJob {
  private readonly out: Int32Array[] = [];
  private buf = new Int32Array(4096);
  private len = 0;
  private i = 0;
  private cx = NaN;
  private cy = NaN;
  private first = -1;
  private last = -1;
  private xmin = -1;
  private xmax = -1;
  private ymin = -1;
  private ymax = -1;
  private v = new Float64Array(4);
  done = false;

  constructor(readonly input: RunsInput) {}

  /** Process up to `budget` samples. Returns true when finished. */
  step(budget: number): boolean {
    const { x, y, n, x0, y0, sx, sy } = this.input;
    const xl = this.input.xLo ?? null;
    const yl = this.input.yLo ?? null;
    // extreme values of the current run: xmin, xmax, ymin, ymax
    const v = this.v;
    const end = Math.min(n, this.i + budget);
    let cx = this.cx;
    let cy = this.cy;
    let first = this.first;
    let last = this.last;
    let xmin = this.xmin;
    let xmax = this.xmax;
    let ymin = this.ymin;
    let ymax = this.ymax;
    let i = this.i;
    for (; i < end; i++) {
      const xv = xl ? x[i] + xl[i] : x[i];
      const yv = yl ? y[i] + yl[i] : y[i];
      // non-finite x or y breaks the line, as in Plotly (connectgaps: false)
      if (xv - xv !== 0 || yv - yv !== 0) {
        if (first !== -1) {
          this.flush(first, xmin, xmax, ymin, ymax, last);
          first = -1;
        }
        this.push(GAP);
        continue;
      }
      const ci = Math.floor((xv - x0) * sx);
      const cj = Math.floor((yv - y0) * sy);
      if (first === -1 || ci !== cx || cj !== cy) {
        if (first !== -1) this.flush(first, xmin, xmax, ymin, ymax, last);
        cx = ci;
        cy = cj;
        first = last = xmin = xmax = ymin = ymax = i;
        v[0] = v[1] = xv;
        v[2] = v[3] = yv;
      } else {
        last = i;
        if (xv < v[0]) {
          xmin = i;
          v[0] = xv;
        } else if (xv > v[1]) {
          xmax = i;
          v[1] = xv;
        }
        if (yv < v[2]) {
          ymin = i;
          v[2] = yv;
        } else if (yv > v[3]) {
          ymax = i;
          v[3] = yv;
        }
      }
    }
    this.i = i;
    this.cx = cx;
    this.cy = cy;
    this.first = first;
    this.last = last;
    this.xmin = xmin;
    this.xmax = xmax;
    this.ymin = ymin;
    this.ymax = ymax;
    if (i >= n) {
      if (first !== -1) this.flush(first, xmin, xmax, ymin, ymax, last);
      this.first = -1;
      this.done = true;
    }
    return this.done;
  }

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

  private readonly tmp = new Int32Array(6);

  private flush(first: number, xmin: number, xmax: number, ymin: number, ymax: number, last: number) {
    if (first === last) {
      this.push(first);
      return;
    }
    // up to six indices, emitted ascending without duplicates (insertion sort)
    const t = this.tmp;
    t[0] = first;
    t[1] = xmin;
    t[2] = xmax;
    t[3] = ymin;
    t[4] = ymax;
    t[5] = last;
    for (let a = 1; a < 6; a++) {
      const v = t[a];
      let b = a - 1;
      while (b >= 0 && t[b] > v) {
        t[b + 1] = t[b];
        b--;
      }
      t[b + 1] = v;
    }
    let prev = -1;
    for (let a = 0; a < 6; a++) {
      if (t[a] !== prev) this.push(t[a]);
      prev = t[a];
    }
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

export function reduceRuns(input: RunsInput): Int32Array {
  const job = new RunsJob(input);
  job.step(Infinity);
  return job.result();
}
