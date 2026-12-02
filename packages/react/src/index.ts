import Plotly from '@hyperplot/core';
import { createPlotlyComponent } from './factory';

export { createPlotlyComponent };
export type { Figure, FigureCallback, EventCallback, PlotParams, PlotlyApi } from './factory';

/** `import Plot from 'react-plotly.js'` equivalent, backed by @hyperplot/core. */
const Plot = createPlotlyComponent(Plotly);
export default Plot;
