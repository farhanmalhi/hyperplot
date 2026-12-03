/**
 * Per-chart fallback to real Plotly (PRD 5.4). Core never imports Plotly: a
 * loader is registered by hyperplot/compat (or the app), so the fallback
 * chunk is only fetched the first time a chart needs it.
 */

export interface PlotlyLike {
  newPlot(gd: HTMLElement, ...args: unknown[]): Promise<HTMLElement>;
  react(gd: HTMLElement, ...args: unknown[]): Promise<HTMLElement>;
  purge(gd: HTMLElement): HTMLElement;
  relayout(gd: HTMLElement, ...args: unknown[]): Promise<HTMLElement>;
  restyle(gd: HTMLElement, ...args: unknown[]): Promise<HTMLElement>;
  update(gd: HTMLElement, ...args: unknown[]): Promise<HTMLElement>;
  [key: string]: any;
}

export type PlotlyLoader = () => Promise<PlotlyLike | { default: PlotlyLike }>;

let loader: PlotlyLoader | null = null;
let cached: Promise<PlotlyLike> | null = null;
/** the resolved module, for calls that must stay synchronous (purge) */
let loaded: PlotlyLike | null = null;

export function setPlotlyLoader(fn: PlotlyLoader | null) {
  loader = fn;
  cached = null;
  loaded = null;
}

/** The fallback Plotly if it has already loaded (a chart rendered with it). */
export function loadedPlotly(): PlotlyLike | null {
  return loaded;
}

export function hasPlotlyLoader() {
  return loader !== null;
}

export function loadPlotly(): Promise<PlotlyLike> {
  if (!loader) {
    return Promise.reject(
      new Error(
        '[hyperplot] this chart needs the Plotly fallback but no Plotly loader is registered. ' +
          'Install plotly.js-dist-min and alias it to hyperplot/compat, or call setPlotlyLoader().',
      ),
    );
  }
  if (!cached) {
    cached = loader().then((m) => (loaded = ((m as { default?: PlotlyLike }).default ?? m) as PlotlyLike));
    cached.catch(() => {
      cached = null;
    });
  }
  return cached;
}

export type FallbackMode = 'auto' | 'warn' | 'error';

const seen = new Set<string>();
const warned = new Set<string>();

function isDev(): boolean {
  const p = (globalThis as { process?: { env?: { NODE_ENV?: string } } }).process;
  return !p || !p.env || p.env.NODE_ENV !== 'production';
}

/** Record fallback reasons; returns an Error when config says to fail. */
export function noteFallback(reasons: string[], hp: { fallback?: FallbackMode; onFallback?: (r: string[]) => void } | undefined): Error | null {
  for (const r of reasons) seen.add(r);
  hp?.onFallback?.(reasons);
  const mode = hp?.fallback ?? 'auto';
  const msg = `[hyperplot] fallback: ${reasons.join(', ')} not accelerated`;
  if (mode === 'error') return new Error(msg);
  // once per distinct message: react re-renders would otherwise repeat it
  if ((mode === 'warn' || isDev()) && !warned.has(msg)) {
    warned.add(msg);
    console.warn(msg);
  }
  return null;
}

/** Every fallback attribute seen this session, ready to paste into an issue. */
export function report(): { fallbacks: string[] } {
  return { fallbacks: [...seen].sort() };
}
