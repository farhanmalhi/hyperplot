import Plotly from '../index';
import { createPlotlyComponent } from './factory';

export { createPlotlyComponent };
export type { Figure, FigureCallback, EventCallback, PlotParams, PlotlyApi } from './factory';

/** `import Plot from 'react-plotly.js'` equivalent: `import Plot from 'hyperplot/react'`. */
const Plot = createPlotlyComponent(Plotly);
export default Plot;
