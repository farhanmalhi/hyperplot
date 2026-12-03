/** hyperplot/compat/react: migration target for `react-plotly.js`, with the Plotly fallback wired in. */
import { createPlotlyComponent } from '../react/factory';
import Plotly from './index';

export { createPlotlyComponent };
const Plot = createPlotlyComponent(Plotly);
export default Plot;
