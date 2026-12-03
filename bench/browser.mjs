// Pick the Playwright engine for the bench scripts: BROWSER=chromium (default) | firefox | webkit
import { chromium, firefox, webkit } from 'playwright';

export const browserName = process.env.BROWSER ?? 'chromium';

export function launch(opts = {}) {
  if (browserName === 'firefox') return firefox.launch(opts);
  if (browserName === 'webkit') return webkit.launch(opts);
  return chromium.launch({ ...opts, args: ['--use-angle=metal', '--enable-gpu'] });
}
