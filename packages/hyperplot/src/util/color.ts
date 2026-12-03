import type { RGBA } from '../engine/protocol';

let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
let pixel: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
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
      // modern formats (oklch, lab, color(display-p3 ...)) serialise as-is: read a pixel
      out = fromNormalized(v) ?? fromPixel(key);
    }
  } else {
    out = fromNormalized(key);
  }
  cache.set(key, out);
  return out;
}

/** Rasterise one pixel and read it back (sRGB, gamut-clamped). */
function fromPixel(css: string): RGBA | null {
  if (!pixel) {
    if (typeof OffscreenCanvas !== 'undefined') pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    else if (typeof document !== 'undefined') pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  }
  if (!pixel) return null;
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = css;
  pixel.fillRect(0, 0, 1, 1);
  const d = pixel.getImageData(0, 0, 1, 1).data;
  return [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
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

const WHITE: RGBA = [1, 1, 1, 1];
const DEFAULT_LINE: RGBA = [0x44 / 255, 0x44 / 255, 0x44 / 255, 1];

/** WCAG relative luminance (culori wcagLuminance, sRGB). */
export function luminance(c: RGBA): number {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
}

/** WCAG contrast ratio in [1, 21]. */
export function wcagContrast(a: RGBA, b: RGBA): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** plotly.js 4 Color.isDark: contrasts better with the background than with defaultLine. */
export function isDark(c: RGBA): boolean {
  // Color.contrast composites translucent colours over the background first
  const solid: RGBA = c[3] >= 1 ? c : [c[0] * c[3] + (1 - c[3]), c[1] * c[3] + (1 - c[3]), c[2] * c[3] + (1 - c[3]), 1];
  return wcagContrast(solid, WHITE) > wcagContrast(solid, DEFAULT_LINE);
}

/** plotly.js 4 Color.contrast without lighten/darken amounts. */
export function contrast(c: RGBA): string {
  return isDark(c) ? 'rgb(255, 255, 255)' : 'rgb(68, 68, 68)';
}

/** Color.combine: composite `front` over `back` (a translucent back is flattened against white). */
export function combine(front: RGBA, back: RGBA | null = WHITE): RGBA {
  const fa = front[3];
  if (fa >= 1) return [front[0], front[1], front[2], 1];
  const b = back ?? WHITE;
  const ba = b[3];
  const over = (f: number, bv: number) => (ba >= 1 ? bv : 1 - ba + bv * ba) * (1 - fa) + f * fa;
  return [over(front[0], b[0]), over(front[1], b[1]), over(front[2], b[2]), 1];
}

/** Color.defaultLine */
export const DEFAULT_LINE_RGBA: RGBA = DEFAULT_LINE;
