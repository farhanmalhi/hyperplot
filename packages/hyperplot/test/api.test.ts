import { describe, expect, it } from 'vitest';
import { setPath } from '../src/api/plotly';

describe('setPath (Lib.nestedProperty)', () => {
  it('creates containers and indexes arrays', () => {
    const o: Record<string, any> = {};
    setPath(o, 'xaxis.range[1]', 5);
    expect(o).toEqual({ xaxis: { range: [undefined, 5] } });
    setPath(o, 'xaxis.title.text', 'T');
    expect(o.xaxis.title.text).toBe('T');
  });

  it('deletes on null like Plotly resets to default', () => {
    const o: Record<string, any> = { marker: { color: 'red' } };
    setPath(o, 'marker.color', null);
    expect(o.marker).toEqual({});
  });
});
