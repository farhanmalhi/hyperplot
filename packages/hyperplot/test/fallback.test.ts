import { afterEach, describe, expect, it } from 'vitest';
import { loadPlotly, setPlotlyLoader, type PlotlyLike } from '../src/api/fallback';
import { purge } from '../src/api/plotly';

describe('fallback purge', () => {
  afterEach(() => setPlotlyLoader(null));

  it('purges a Plotly-rendered chart synchronously, like Plotly.purge', async () => {
    const calls: unknown[] = [];
    const fake = { purge: (gd: unknown) => (calls.push(gd), gd) } as unknown as PlotlyLike;
    setPlotlyLoader(async () => fake);
    await loadPlotly();
    const gd = { _hyperplotEngine: 'plotly' } as unknown as HTMLElement;
    purge(gd);
    // the next newPlot into this div runs right after purge returns
    expect(calls).toEqual([gd]);
    expect((gd as unknown as { _hyperplotEngine?: string })._hyperplotEngine).toBeUndefined();
  });
});
