/** Deterministic synthetic datasets so both libraries see identical input. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Five gaussian clusters, like a parametric correlation plot. */
export function clusters(n: number, seed = 42) {
  const r = mulberry32(seed);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const centres = [
    [0, 0, 1, 1],
    [4, 3, 0.6, 1.4],
    [-3, 4, 1.2, 0.5],
    [2, -4, 0.8, 0.8],
    [-4, -2, 0.4, 1.6],
  ];
  for (let i = 0; i < n; i++) {
    const c = centres[i % 5];
    const u = Math.max(r(), 1e-12);
    const v = r();
    const m = Math.sqrt(-2 * Math.log(u));
    x[i] = c[0] + c[2] * m * Math.cos(2 * Math.PI * v);
    y[i] = c[1] + c[3] * m * Math.sin(2 * Math.PI * v);
  }
  return { x, y };
}

/** Random walk on a sorted x, like a long sensor / SPC series. */
export function walk(n: number, seed = 7) {
  const r = mulberry32(seed);
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  let v = 0;
  for (let i = 0; i < n; i++) {
    v += r() - 0.5;
    x[i] = i;
    y[i] = v + Math.sin(i / 5000) * 20;
  }
  return { x, y };
}
