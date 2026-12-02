// Pixel-diff two PNG screenshots (same harness Plotly's image tests use).
// usage: node diff.mjs a.png b.png [out.png]
import { readFileSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

const [a, b, out] = process.argv.slice(2);
const A = PNG.sync.read(readFileSync(a));
const B = PNG.sync.read(readFileSync(b));
if (A.width !== B.width || A.height !== B.height) throw new Error(`size mismatch ${A.width}x${A.height} vs ${B.width}x${B.height}`);
const D = new PNG({ width: A.width, height: A.height });
const diff = pixelmatch(A.data, B.data, D.data, A.width, A.height, { threshold: 0.1 });
if (out) writeFileSync(out, PNG.sync.write(D));
const total = A.width * A.height;
console.log(JSON.stringify({ diffPixels: diff, total, percent: +((100 * diff) / total).toFixed(3) }));
