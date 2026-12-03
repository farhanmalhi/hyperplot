import { describe, expect, it } from 'vitest';
import * as shaders from '../src/worker/shaders';

// Firefox on macOS emulates vertex attribute 0 (a buffer of every vertex, per
// draw) unless the program reads an active attribute at location 0. The
// renderer binds `a_zero` there; lines bind their always-buffered `a_hi0`.
describe('vertex shaders keep attribute 0 active', () => {
  const vertexShaders = Object.entries(shaders).filter(([name, src]) => name.endsWith('_VS') && typeof src === 'string') as [string, string][];

  it('finds the vertex shaders', () => {
    expect(vertexShaders.map(([n]) => n)).toEqual(expect.arrayContaining(['MARKER_VS', 'SPLAT_VS', 'ID_VS', 'LINE_VS', 'COUNT_VS', 'FULLSCREEN_VS']));
  });

  for (const [name, src] of vertexShaders) {
    it(name, () => {
      const attr = name === 'LINE_VS' ? 'a_hi0' : 'a_zero';
      expect(src).toMatch(new RegExp(`\\bin (float|vec2) ${attr};`));
      // used outside its declaration, so the linker keeps it active
      const body = src.slice(src.indexOf('void main'));
      expect(body).toMatch(new RegExp(`\\b${attr}\\b`));
    });
  }
});
