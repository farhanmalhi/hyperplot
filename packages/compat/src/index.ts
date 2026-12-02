/**
 * @hyperplot/compat: the migration target for `plotly.js-dist-min`.
 * Re-exports @hyperplot/core and registers real Plotly as the per-chart
 * fallback, loaded lazily the first time a chart needs it.
 *
 * The deep path below is deliberate: alias `plotly.js-dist-min` with an exact
 * match (Vite `find: /^plotly\.js-dist-min$/`, webpack `'plotly.js-dist-min$'`)
 * so this import still reaches the real package instead of looping back here.
 */
import Plotly, { setPlotlyLoader } from '@hyperplot/core';

setPlotlyLoader(() => import('plotly.js-dist-min/plotly.min.js'));

export * from '@hyperplot/core';
export default Plotly;
