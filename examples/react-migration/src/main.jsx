// Unmodified app code: it still imports react-plotly.js and plotly.js-dist-min.
import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Plot from 'react-plotly.js';
import Plotly from 'plotly.js-dist-min';

function useScatter(n) {
  return useMemo(() => {
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    let s = 1;
    const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) {
      x[i] = r() * 10;
      y[i] = Math.sin(x[i]) * 3 + (r() - 0.5) * 2;
    }
    return { x, y };
  }, [n]);
}

function App() {
  const { x, y } = useScatter(2_000_000);
  const [hover, setHover] = useState(null);
  const [relayout, setRelayout] = useState(null);
  return (
    <div>
      <h3>Parametric scatter (2M points)</h3>
      <Plot
        divId="scatter"
        data={[{ type: 'scattergl', mode: 'markers', x, y, customdata: undefined }]}
        layout={{ width: 800, height: 400, title: { text: 'Vth vs position' }, xaxis: { title: { text: 'x' } }, yaxis: { title: { text: 'Vth' } } }}
        onHover={(e) => setHover({ curveNumber: e.points[0].curveNumber, pointNumber: e.points[0].pointNumber, x: e.points[0].x, y: e.points[0].y })}
        onRelayout={(e) => setRelayout(e)}
      />
      <pre id="hover">{JSON.stringify(hover)}</pre>
      <pre id="relayout">{JSON.stringify(relayout)}</pre>
      <h3>Pareto (bar trace: falls back to Plotly)</h3>
      <Plot divId="bar" data={[{ type: 'bar', x: ['short', 'open', 'leak', 'other'], y: [120, 80, 40, 10] }]} layout={{ width: 800, height: 300 }} />
      <p id="api">Plotly.validate available: {String(typeof Plotly.validate === 'function')}</p>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);
