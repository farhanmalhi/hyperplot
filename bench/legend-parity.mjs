// Legend interaction parity: real clicks on Plotly's and Hyperplot's legends,
// comparing event payloads, the resulting trace visibility and the pixels.
// usage: node legend-parity.mjs <outdir>   (bench dev server on :5199)
import { launch } from './browser.mjs';
import { execFileSync } from 'node:child_process';

const out = process.argv[2] ?? '.';
const xs = [1, 2, 3, 4, 5, 6];
const fig = {
  data: [
    { type: 'scattergl', mode: 'markers', x: xs, y: [3, 1, 4, 1, 5, 9], name: 'Lot A', legendgroup: 'g1' },
    { type: 'scattergl', mode: 'lines', x: xs, y: [2, 7, 1, 8, 2, 8], name: 'Lot B', legendgroup: 'g1' },
    { type: 'scatter', mode: 'lines+markers', x: xs, y: [5, 3, 5, 6, 2, 4], name: 'Lot C' },
    { type: 'scattergl', mode: 'markers', x: xs, y: [1, 1, 2, 2, 3, 3], name: 'Lot D', showlegend: false },
  ],
  layout: { width: 700, height: 450, legend: { groupclick: 'toggleitem' }, uirevision: 'u1' },
};

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 2 });
await page.goto('http://localhost:5199/');
await page.waitForFunction(() => window.__bench);

async function item(i) {
  const box = await page.locator('#gd .legend .traces').nth(i).locator('.legendtoggle').boundingBox();
  return { x: box.x + 20, y: box.y + box.height / 2 };
}

const shot = async (path) => {
  await page.waitForTimeout(400); // let the hover modebar finish its 0.3 s fade
  await page.evaluate(() => document.querySelectorAll('.plotly-notifier').forEach((n) => (n.style.visibility = 'hidden')));
  await page.locator('#gd').screenshot({ path });
  await page.evaluate(() => document.querySelectorAll('.plotly-notifier').forEach((n) => (n.style.visibility = '')));
};
const tip = () => page.evaluate(() => [...document.querySelectorAll('.plotly-notifier .notifier-note p')].map((p) => p.textContent));

async function run(lib) {
  await page.evaluate(() => document.querySelectorAll('.plotly-notifier').forEach((n) => n.remove()));
  const engine = await page.evaluate(([lib, f]) => window.__bench.figure(lib, f.data, f.layout), [lib, fig]);
  await page.evaluate(() => {
    const gd = window.__bench.gd();
    window.__ev = [];
    const sum = (name) => (e) => {
      if (name === 'plotly_restyle') window.__ev.push({ name, args: JSON.parse(JSON.stringify(e)) });
      else window.__ev.push({ name, keys: Object.keys(e).sort(), curveNumber: e.curveNumber, expandedIndex: e.expandedIndex, node: e.node?.getAttribute?.('class'), dataIsGd: e.data === gd.data, fullLayoutIsGd: e.fullLayout === gd._fullLayout });
      if (name === 'plotly_legendclick' && window.__cancel) return false;
    };
    for (const n of ['plotly_legendclick', 'plotly_legenddoubleclick', 'plotly_restyle']) gd.on(n, sum(n));
  });
  const state = () => page.evaluate(() => ({ events: window.__ev.splice(0), visible: window.__bench.gd().data.map((t) => t.visible ?? null) }));
  const res = { engine };
  await page.waitForTimeout(300);
  // 1. single click Lot B: toggles it (groupclick toggleitem)
  let p = await item(1);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(900);
  res.click = await state();
  res.tip = await tip();
  await page.mouse.move(1, 1);
  await shot(`${out}/legend-click-${lib}.png`);
  // 2. double click Lot C: isolates it
  p = await item(2);
  await page.mouse.dblclick(p.x, p.y);
  await page.waitForTimeout(900);
  res.isolate = await state();
  await page.mouse.move(1, 1);
  await shot(`${out}/legend-isolate-${lib}.png`);
  // 3. double click it again: everything back
  p = await item(2);
  await page.mouse.dblclick(p.x, p.y);
  await page.waitForTimeout(900);
  res.restore = await state();
  // 4. a handler returning false cancels the toggle
  await page.evaluate(() => (window.__cancel = true));
  p = await item(0);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(900);
  res.cancel = await state();
  await page.evaluate(() => (window.__cancel = false));
  // 5. uirevision: a react with fresh trace objects keeps the legend toggle...
  p = await item(0);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(900);
  await page.evaluate((f) => window.__libs[window.__bench.gd()._hyperplotEngine === 'gpu' ? 'hyperplot' : 'plotly'].react(window.__bench.gd(), structuredClone(f.data), structuredClone(f.layout)), fig);
  await page.waitForTimeout(400);
  res.reactSameRev = await state();
  // ... and a new uirevision resets it
  await page.evaluate((f) => window.__libs[window.__bench.gd()._hyperplotEngine === 'gpu' ? 'hyperplot' : 'plotly'].react(window.__bench.gd(), structuredClone(f.data), { ...structuredClone(f.layout), uirevision: 'u2' }), fig);
  await page.waitForTimeout(400);
  res.reactNewRev = await state();
  return res;
}

function diff(a, b, path = '', outp = []) {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) outp.push(`${path}: length ${a.length} vs plotly ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${path}[${i}]`, outp);
  } else if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], path ? `${path}.${k}` : k, outp);
  } else if (JSON.stringify(a) !== JSON.stringify(b)) outp.push(`${path}: ${JSON.stringify(a)} vs plotly ${JSON.stringify(b)}`);
  return outp;
}

const hp = await run('hyperplot');
const pl = await run('plotly');
if (hp.engine !== 'gpu') console.log(`hyperplot fell back (${hp.engine})`);
delete hp.engine;
delete pl.engine;
let total = 0;
for (const step of Object.keys(pl)) {
  const d = diff(hp[step], pl[step]);
  total += d.length;
  console.log(`${step}: ${d.length ? d.length + ' difference(s)' : 'identical'}  ${JSON.stringify(pl[step].visible ?? pl[step])}`);
  for (const line of d.slice(0, 8)) console.log('   ' + line);
}
for (const s of ['click', 'isolate']) {
  const r = execFileSync('node', ['diff.mjs', `${out}/legend-${s}-hyperplot.png`, `${out}/legend-${s}-plotly.png`, `${out}/legend-${s}-diff.png`]).toString().trim();
  console.log(`pixels after ${s}: ${r}`);
}
console.log(`\n${total} difference(s) in total`);
await browser.close();
