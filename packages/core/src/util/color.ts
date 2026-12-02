import type { RGBA } from '../engine/protocol';

let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
const cache = new Map<string, RGBA | null>();

function context() {
  if (ctx) return ctx;
  if (typeof OffscreenCanvas !== 'undefined') ctx = new OffscreenCanvas(1, 1).getContext('2d');
  else if (typeof document !== 'undefined') ctx = document.createElement('canvas').getContext('2d');
  return ctx;
}

/** Parse any CSS colour to straight RGBA in [0, 1]; null if invalid. */
export function parseColor(input: unknown): RGBA | null {
  if (typeof input !== 'string') return null;
  const key = input.trim();
  if (cache.has(key)) return cache.get(key)!;
  let out: RGBA | null = null;
  const c = context();
  if (c) {
    // a sentinel detects invalid strings (assignment is ignored)
    c.fillStyle = '#010203';
    c.fillStyle = key;
    const v = String(c.fillStyle);
    if (v !== '#010203' || /^#0*10*20*3$/i.test(key) || key.toLowerCase() === 'rgb(1, 2, 3)') {
      out = fromNormalized(v);
    }
  } else {
    out = fromNormalized(key);
  }
  cache.set(key, out);
  return out;
}

function fromNormalized(v: string): RGBA | null {
  if (v[0] === '#') {
    const hex = v.slice(1);
    if (hex.length === 6 || hex.length === 8) {
      const n = parseInt(hex.slice(0, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6), 16) / 255 : 1;
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a];
    }
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return [r / 255, g / 255, b / 255, 1];
    }
    return null;
  }
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(v);
  if (!m) return null;
  let a = 1;
  if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return [+m[1] / 255, +m[2] / 255, +m[3] / 255, a];
}

export function toCss(c: RGBA): string {
  const r = Math.round(c[0] * 255);
  const g = Math.round(c[1] * 255);
  const b = Math.round(c[2] * 255);
  return c[3] >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${c[3]})`;
}

/** tinycolor isLight(): perceived brightness >= 128 (Plotly's Color.contrast). */
export function isLight(c: RGBA): boolean {
  return (c[0] * 255 * 299 + c[1] * 255 * 587 + c[2] * 255 * 114) / 1000 >= 128;
}

/** Plotly Color.contrast: '#fff' on dark colours, '#444' on light ones. */
export function contrast(c: RGBA): string {
  return isLight(c) ? '#444' : '#fff';
}
