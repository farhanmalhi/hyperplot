/**
 * Opt-in themes (PRD 7.1). Off by default so migrated charts look exactly
 * like Plotly. Enabled by `config.hyperplot.ui: 'modern'` (theme 'auto') or
 * `config.hyperplot.theme: 'light' | 'dark' | 'auto'`. CSS custom properties
 * on the graph div (or an ancestor) override any theme, so charts can follow
 * an app's design system: --hp-paper, --hp-plot, --hp-font, --hp-font-family,
 * --hp-grid, --hp-zeroline, --hp-line, --hp-colorway (comma-separated).
 *
 * Tokens only fill attributes the figure does not set itself.
 */

export interface ThemeTokens {
  paper?: string;
  plot?: string;
  font?: string;
  fontFamily?: string;
  grid?: string;
  zeroline?: string;
  line?: string;
  colorway?: string[];
}

/** Okabe-Ito: a colour-blind-safe categorical palette. */
const OKABE_ITO = ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#CC79A7', '#56B4E9', '#F0E442', '#000000'];
const OKABE_ITO_DARK = ['#56B4E9', '#E69F00', '#009E73', '#F0E442', '#CC79A7', '#0072B2', '#D55E00', '#FFFFFF'];

export const THEMES: Record<'light' | 'dark', ThemeTokens> = {
  light: {
    paper: '#ffffff',
    plot: '#ffffff',
    font: '#334155',
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    grid: '#e5e7eb',
    zeroline: '#94a3b8',
    line: '#94a3b8',
    colorway: OKABE_ITO,
  },
  dark: {
    paper: '#0f1115',
    plot: '#0f1115',
    font: '#d4d4d8',
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    grid: '#262b33',
    zeroline: '#71717a',
    line: '#71717a',
    colorway: OKABE_ITO_DARK,
  },
};

export type ThemeSetting = 'light' | 'dark' | 'auto' | undefined;

export function themeSetting(hp: Record<string, unknown> | undefined): ThemeSetting {
  if (!hp) return undefined;
  const t = hp.theme;
  if (t === 'light' || t === 'dark' || t === 'auto') return t;
  return hp.ui === 'modern' ? 'auto' : undefined;
}

export function prefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Tokens for a chart: theme (if enabled) overlaid with CSS custom properties. */
export function resolveTokens(gd: HTMLElement, setting: ThemeSetting): ThemeTokens | null {
  let tokens: ThemeTokens | null = null;
  if (setting) tokens = { ...THEMES[setting === 'auto' ? (prefersDark() ? 'dark' : 'light') : setting] };
  if (typeof getComputedStyle === 'function') {
    const cs = getComputedStyle(gd);
    const v = (name: string) => cs.getPropertyValue(name).trim();
    const css: ThemeTokens = {};
    if (v('--hp-paper')) css.paper = v('--hp-paper');
    if (v('--hp-plot')) css.plot = v('--hp-plot');
    if (v('--hp-font')) css.font = v('--hp-font');
    if (v('--hp-font-family')) css.fontFamily = v('--hp-font-family');
    if (v('--hp-grid')) css.grid = v('--hp-grid');
    if (v('--hp-zeroline')) css.zeroline = v('--hp-zeroline');
    if (v('--hp-line')) css.line = v('--hp-line');
    if (v('--hp-colorway')) css.colorway = v('--hp-colorway').split(',').map((c) => c.trim()).filter(Boolean);
    if (Object.keys(css).length) tokens = { ...(tokens ?? {}), ...css };
  }
  return tokens;
}
