/**
 * lib/notifier.js: Plotly's transient notes in the page's top-right corner
 * (the legend's one-time "Double-click on legend to isolate one trace").
 * Styles are set through the CSSOM (no stylesheet, so strict CSP is fine),
 * with the values of Plotly's _notifier.scss.
 */

const NOTEDATA: string[] = [];

const CONTAINER_STYLE: Partial<CSSStyleDeclaration> = {
  fontFamily: '"Open Sans", verdana, arial, sans-serif',
  position: 'fixed',
  top: '50px',
  right: '20px',
  zIndex: '10000',
  fontSize: '10pt',
  maxWidth: '180px',
};
const NOTE_STYLE: Partial<CSSStyleDeclaration> = {
  minWidth: '180px',
  maxWidth: '250px',
  border: '1px solid #fff',
  zIndex: '3000',
  margin: '0',
  backgroundColor: 'rgba(140, 151, 175, 0.9)',
  color: '#fff',
  padding: '10px',
  overflowWrap: 'break-word',
  hyphens: 'auto',
  opacity: '0',
  transition: 'opacity 700ms',
};
const CLOSE_STYLE: Partial<CSSStyleDeclaration> = {
  color: '#fff',
  opacity: '0.8',
  float: 'right',
  padding: '0 5px',
  background: 'none',
  border: 'none',
  fontSize: '20px',
  fontWeight: 'bold',
  lineHeight: '20px',
  cursor: 'pointer',
};

/**
 * Show `text` (`<br>` separates lines) for `displayLength` ms (1000, 'long'
 * = 3000, or 'stick' until closed). The same text is never shown twice at
 * once; config.displayNotifier === false suppresses it.
 */
export function notify(text: string, displayLength: number | 'long' | 'stick' = 1000, config?: { displayNotifier?: boolean }): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (config?.displayNotifier === false) return;
  if (NOTEDATA.includes(text)) return;
  NOTEDATA.push(text);
  const ts = typeof displayLength === 'number' ? displayLength : displayLength === 'long' ? 3000 : 1000;

  let container = document.body.querySelector<HTMLDivElement>(':scope > .plotly-notifier');
  if (!container) {
    container = document.createElement('div');
    container.className = 'plotly-notifier';
    Object.assign(container.style, CONTAINER_STYLE);
    document.body.appendChild(container);
  }
  const note = document.createElement('div');
  note.className = 'notifier-note';
  Object.assign(note.style, NOTE_STYLE);
  const close = document.createElement('button');
  close.className = 'notifier-close';
  close.textContent = '×';
  Object.assign(close.style, CLOSE_STYLE);
  const p = document.createElement('p');
  p.style.margin = '0';
  text.split(/<br\s*\/?>/g).forEach((line, i) => {
    if (i) p.appendChild(document.createElement('br'));
    const span = document.createElement('span');
    span.textContent = line;
    p.appendChild(span);
  });
  note.append(close, p);
  container.appendChild(note);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const kill = () => {
    clearTimeout(timer);
    note.style.opacity = '0';
    setTimeout(() => {
      const i = NOTEDATA.indexOf(text);
      if (i !== -1) NOTEDATA.splice(i, 1);
      note.remove();
    }, 700);
  };
  close.addEventListener('click', kill);
  requestAnimationFrame(() => {
    note.style.transition = displayLength === 'stick' ? 'opacity 350ms' : 'opacity 700ms';
    note.style.opacity = '1';
  });
  if (displayLength !== 'stick') timer = setTimeout(kill, 700 + ts);
}
