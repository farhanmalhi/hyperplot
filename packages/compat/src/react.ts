/** Migration target for `react-plotly.js`: the React component with Plotly fallback wired in. */
import { createPlotlyComponent } from '@hyperplot/react/factory';
import Plotly from './index';

export { createPlotlyComponent };
const Plot = createPlotlyComponent(Plotly);
export default Plot;
