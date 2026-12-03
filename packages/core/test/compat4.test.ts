import { describe, expect, it } from 'vitest';
import { contrast } from '../src/util/color';
import { snapToGrid } from '../src/layout/ticks';
import { setPath } from '../src/api/plotly';
import { DEFAULT_CONFIG } from '../src/api/chart';
import type { RGBA } from '../src/engine/protocol';

const hex = (h: string): RGBA => {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
};

describe('plotly.js 4.x behaviour', () => {
  it('picks hover text colour by WCAG contrast (culori), not TinyColor brightness', () => {
    expect(contrast(hex('#1f77b4'))).toBe('rgb(255, 255, 255)');
    expect(contrast(hex('#bcbd22'))).toBe('rgb(68, 68, 68)');
    // TinyColor called #808080 light (brightness 128); WCAG calls it dark
    expect(contrast(hex('#808080'))).toBe('rgb(255, 255, 255)');
    // translucent colours are composited over the background first
    expect(contrast([0, 0, 0, 0.1])).toBe('rgb(68, 68, 68)');
  });

  it('snaps float roundoff in tick values to the grid', () => {
    // accumulated roundoff lands next to a clean grid value
    expect(snapToGrid(1.0000000000000002, 0, 0.2)).toBe(1);
    // values off the grid, or whose ideal is itself inexact (3 * 0.1), are left alone
    expect(snapToGrid(0.35, 0, 0.1)).toBe(0.35);
    expect(snapToGrid(0.30000000000000004, 0, 0.1)).toBe(0.30000000000000004);
  });

  it('defaults doubleClickDelay to 500 ms (4.1+)', () => {
    expect(DEFAULT_CONFIG.doubleClickDelay).toBe(500);
  });

  it('refuses prototype-polluting attribute paths', () => {
    expect(() => setPath({}, '__proto__.polluted', 1)).toThrow('bad property string');
    expect(() => setPath({}, 'constructor.prototype.polluted', 1)).toThrow('bad property string');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
