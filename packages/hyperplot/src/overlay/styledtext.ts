/**
 * Styled text: Plotly's pseudo-HTML for SVG labels (`<br>`, `<b>`, `<i>`,
 * `<em>`, `<u>`, `<s>`, `<sup>`, `<sub>`, `<span style>`, `<a href>` and a few
 * HTML entities), parsed without a DOM into
 *   - `nodes`: the exact tree of <tspan>/<a> elements and text that
 *     convertToTspans appends to the <text>, attributes included, and
 *   - `lines`: a flat lines -> segments view with style flags, for measuring
 *     or for renderers that don't want nesting.
 * An optional DOM helper at the end builds the tree into a real <text>.
 *
 * Ported from plotly.js v4.3.1 (src/lib/svg_text_utils.js buildSVGText,
 * convertToTspans' non-MathJax path, positionText, lineCount, plainText,
 * convertEntities, sanitizeHref; src/constants/alignment.js) so labels match
 * Plotly exactly. plotly.js is Copyright (c) Plotly, Inc. and released under
 * the MIT license.
 *
 * Rules worth knowing (all straight from buildSVGText):
 *   - Newlines in the string become spaces; only `<br>` breaks lines.
 *   - Only when the string contains a `<br>` is every line wrapped in a
 *     `<tspan class="line" dy="{i * 1.3}em">` (positionText then gives each line
 *     the <text>'s x and y); otherwise text and tags go straight into <text>.
 *   - Tags that are still open at a `<br>` are re-opened on the next line.
 *   - `<sup>`/`<sub>`: a zero-width space goes before the tag's <tspan>
 *     (style `font-size:70%`, dy -0.6em / 0.3em), then a sibling <tspan> with
 *     dy 0.42em / -0.21em holding another zero-width space puts the baseline back.
 *   - Unknown tags (and `<br/>`, whose tag name reads as "br/") are kept as
 *     literal text. A closing tag closes the innermost open tag whatever its
 *     name; a stray closing tag is ignored.
 *   - `style="..."`: `color:` becomes ` fill:` (first occurrence only) and the
 *     tag's own style is appended after a `;`.
 *   - `<a>`: href is kept only for http(s)/mailto/relative URLs, after
 *     encodeURI(decodeURI(href)); target defaults to _blank.
 *   - Entities: `&lt; &gt; &amp; &nbsp; &mu; &times; &plusmn; &deg;` and numeric
 *     `&#NN;` / `&#xHH;` are decoded in text and attribute values; others stay.
 * MathJax ($...$) is not handled: Plotly only typesets it when MathJax is loaded.
 */

// --------------------------------------------------------------------------
// constants (svg_text_utils.js, constants/alignment.js)
// --------------------------------------------------------------------------

/** em between lines: line i of a multi-line text gets dy = i * LINE_SPACING em */
export const LINE_SPACING = 1.3;
/** alignment.js: the cap height (fraction of font size), used to centre text vertically */
export const CAP_SHIFT = 0.7;
/** alignment.js: half the cap height */
export const MID_SHIFT = 0.35;

/** The tags buildSVGText understands, besides `<br>`. */
export type StyledTag = 'sup' | 'sub' | 's' | 'u' | 'b' | 'i' | 'a' | 'span' | 'em';

/** The style attribute each tag adds (appended after any user style). */
export const TAG_STYLES: Readonly<Record<StyledTag, string>> = {
  // would like to use baseline-shift for sub/sup but FF doesn't support it
  // so we need to use dy along with the uber hacky shift-back-to
  // baseline below
  sup: 'font-size:70%',
  sub: 'font-size:70%',
  s: 'text-decoration:line-through',
  u: 'text-decoration:underline',
  b: 'font-weight:bold',
  i: 'font-style:italic',
  a: 'cursor:pointer',
  span: '',
  em: 'font-style:italic;font-weight:bold',
};

/** baseline shifts for sub and sup (the tag's own <tspan>, in its own 70% em) */
export const SHIFT_DY = { sub: '0.3em', sup: '-0.6em' } as const;
/** dy of the zero-width-space <tspan> after a sub / sup, in the parent's em: -70% of SHIFT_DY */
export const RESET_DY = { sub: '-0.21em', sup: '0.42em' } as const;
/** SHIFT_DY as numbers */
export const SHIFT_EM = { sub: 0.3, sup: -0.6 } as const;
/** font-size factor of a sub / sup (`font-size:70%`) */
export const SUPSUB_SCALE = 0.7;
export const ZERO_WIDTH_SPACE = '​';

/**
 * Whitelist of protocols in user-supplied urls. The empty items are there for
 * IE; ':' is what an anchor reports for a URL it can't parse.
 */
export const PROTOCOLS: readonly (string | undefined)[] = ['http:', 'https:', 'mailto:', '', undefined, ':'];

export const NEWLINES = /(\r\n?|\n)/g;
const SPLIT_TAGS = /(<[^<>]*>)/;
const ONE_TAG = /<(\/?)([^ >]*)(\s+(.*))?>/i;
const BR_TAG = /<br(\s+.*)?>/i;
export const BR_TAG_ALL = /<br(\s+.*)?>/gi;

/*
 * style and href: pull them out of either single or double quotes. Also
 * - target: (_blank|_self|_parent|_top|framename), cannot contain whitespace
 * - popup: window.open features, like 'menubar=yes,width=500,height=550'
 */
const STYLEMATCH = /(^|[\s"'])style\s*=\s*("([^"]*);?"|'([^']*);?')/i;
const HREFMATCH = /(^|[\s"'])href\s*=\s*("([^"]*)"|'([^']*)')/i;
const TARGETMATCH = /(^|[\s"'])target\s*=\s*("([^"\s]*)"|'([^'\s]*)')/i;
const POPUPMATCH = /(^|[\s"'])popup\s*=\s*("([\w=,]*)"|'([\w=,]*)')/i;
const COLORMATCH = /(^|;)\s*color:/;

export const SVG_NS = 'http://www.w3.org/2000/svg';
export const XLINK_NS = 'http://www.w3.org/1999/xlink';

// --------------------------------------------------------------------------
// entities, links, plain text
// --------------------------------------------------------------------------

/* N.B. HTML entities are listed without the leading '&' and trailing ';' */
const entityToUnicode: Record<string, string> = {
  mu: 'μ',
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  times: '×',
  plusmn: '±',
  deg: '°',
};

// NOTE: in general entities can contain uppercase too (so [a-zA-Z]) but all the
// ones we support use only lowercase.
const ENTITY_MATCH = /&(#\d+|#x[\da-fA-F]+|[a-z]+);/g;

function fromCodePoint(code: number): string | undefined {
  // Don't allow overflow.
  if (code > 0x10ffff) return undefined;
  return String.fromCodePoint(code);
}

/** svg_text_utils.convertEntities: decode the supported entities; unknown ones stay as written. */
export function convertEntities(str: string): string {
  return str.replace(ENTITY_MATCH, (fullMatch, innerMatch: string) => {
    let outChar: string | undefined;
    if (innerMatch.charAt(0) === '#') {
      outChar = fromCodePoint(
        innerMatch.charAt(1) === 'x' ? parseInt(innerMatch.slice(2), 16) : parseInt(innerMatch.slice(1), 10),
      );
    } else outChar = Object.prototype.hasOwnProperty.call(entityToUnicode, innerMatch) ? entityToUnicode[innerMatch] : undefined;

    // as in regular HTML, if we didn't decode the entity just
    // leave the raw text in place.
    return outChar || fullMatch;
  });
}

/** getQuotedMatch: a quoted attribute value, entity-decoded (falsy when absent or empty). */
function getQuotedMatch(str: string | undefined, re: RegExp): string | null | undefined {
  if (!str) return null;
  const match = str.match(re);
  const result = match && (match[3] || match[4]);
  return result ? convertEntities(result) : (result as null | undefined);
}

/** The document base for resolving relative links, as an <a> element would. */
function defaultBaseURL(): string | undefined {
  const g = globalThis as { document?: { baseURI?: string }; location?: { href?: string } };
  return g.document?.baseURI ?? g.location?.href;
}

/** HTMLAnchorElement.protocol for `href`: ':' when the URL doesn't parse. */
function anchorProtocol(href: string, base: string | undefined): string {
  try {
    return new URL(href, base).protocol;
  } catch {
    return ':';
  }
}

/**
 * svg_text_utils.sanitizeHref: `encodeURI(decodeURI(href))` if both it and
 * `href` resolve to an allowed protocol, else ''. Relative URLs resolve
 * against `baseURL` (default: the document's base URI), so on a file:// page
 * they are refused, like in Plotly. Throws URIError when decodeURI does (a
 * malformed % escape), as Plotly does.
 */
export function sanitizeHref(href: string, baseURL: string | undefined = defaultBaseURL()): string {
  const decodedHref = encodeURI(decodeURI(href));
  const p1 = anchorProtocol(href, baseURL);
  const p2 = anchorProtocol(decodedHref, baseURL);

  // check safe protocols
  if (PROTOCOLS.indexOf(p1) !== -1 && PROTOCOLS.indexOf(p2) !== -1) {
    return decodedHref;
  }
  return '';
}

export interface PlainTextOptions {
  /** max length of the output's text (tags don't count); -1 or undefined for no limit */
  len?: number;
  /** pseudo-html tags to keep (default ['br']) */
  allowedTags?: readonly string[];
}

/**
 * svg_text_utils.plainText: strip tags (except `allowedTags`) and shorten to
 * `len` characters, ending in '...'. Entities are left as written.
 */
export function plainText(str: string, opts: PlainTextOptions = {}): string {
  const len = opts.len !== undefined && opts.len !== -1 ? opts.len : Infinity;
  const allowedTags = opts.allowedTags !== undefined ? opts.allowedTags : ['br'];

  const ellipsis = '...';
  const eLen = ellipsis.length;

  const oldParts = str.split(SPLIT_TAGS);
  const newParts: string[] = [];
  let prevTag = '';
  let l = 0;

  for (let i = 0; i < oldParts.length; i++) {
    const p = oldParts[i];
    const match = p.match(ONE_TAG);
    const tagType = match && match[2].toLowerCase();

    if (tagType) {
      // N.B. tags do not count towards string length
      if (allowedTags.indexOf(tagType) !== -1) {
        newParts.push(p);
        prevTag = tagType;
      }
    } else {
      const pLen = p.length;

      if (l + pLen < len) {
        newParts.push(p);
        l += pLen;
      } else if (l < len) {
        const pLen2 = len - l;

        if (prevTag && (prevTag !== 'br' || pLen2 <= eLen || pLen <= eLen)) {
          newParts.pop();
        }

        if (len > eLen) {
          newParts.push(p.slice(0, Math.max(0, pLen2 - eLen)) + ellipsis);
        } else {
          newParts.push(p.slice(0, pLen2));
        }
        break;
      }

      prevTag = '';
    }
  }

  return newParts.join('');
}

// --------------------------------------------------------------------------
// the parser (buildSVGText)
// --------------------------------------------------------------------------

/** Attributes exactly as buildSVGText sets them. */
export interface StyledAttrs {
  /** 'line' on the per-line <tspan>s */
  class?: 'line';
  /** '{i * 1.3}em' on lines, SHIFT_DY on sub/sup, RESET_DY on their resetters */
  dy?: string;
  /** user style (color: -> fill:) then the tag's TAG_STYLES entry */
  style?: string;
  /** links with a safe href: target, default '_blank' */
  target?: string;
  /** XLink namespace: the sanitised href */
  'xlink:href'?: string;
  /** XLink namespace: 'new' for _blank or a frame name, else 'replace' */
  'xlink:show'?: 'new' | 'replace';
  /** links with a popup="..." feature list: the inline handler Plotly writes */
  onclick?: string;
}

export interface StyledTextNode {
  kind: 'text';
  text: string;
}

export interface StyledElement {
  kind: 'element';
  /** 'a' for links, else 'tspan' */
  tag: 'tspan' | 'a';
  /** what it is for: a line wrapper, a pseudo-html tag, or the sub/sup baseline resetter */
  role: 'line' | 'tag' | 'reset';
  /** the pseudo-html tag, for role 'tag' (and the sub/sup it resets, for role 'reset') */
  type?: StyledTag;
  attrs: StyledAttrs;
  children: StyledNode[];
}

export type StyledNode = StyledTextNode | StyledElement;

export interface StyledLink {
  /** sanitised href; undefined when missing or refused (the <a> then has no link attributes) */
  href?: string;
  target?: string;
  popup?: string;
}

/** A run of text with one style context. */
export interface StyledSegment {
  /** entity-decoded text (newlines already turned into spaces) */
  text: string;
  /** from <b> / <em> */
  bold: boolean;
  /** from <i> / <em> */
  italic: boolean;
  /** from <u> */
  underline: boolean;
  /** from <s> */
  strike: boolean;
  /** enclosing pseudo-html tags, outermost first */
  tags: StyledTag[];
  /** enclosing <sup>/<sub>, outermost first */
  shifts: ('sup' | 'sub')[];
  /** font-size factor of the sub/sup nesting: 0.7 ** shifts.length (user font-size styles not included) */
  fontScale: number;
  /**
   * baseline offset in em of the surrounding (unscaled) font size, positive
   * down: each enclosing sup/sub adds its SHIFT_EM times its own font scale,
   * e.g. -0.42 for <sup>, +0.21 for <sub> (user font-size styles not included)
   */
  baselineShift: number;
  /** style attribute of every enclosing tag that has one, outermost first, as Plotly writes it */
  styles: string[];
  /** the innermost enclosing <a> */
  link?: StyledLink;
}

export interface StyledLine {
  /** dy of the line's <tspan class="line"> ('0em', '1.3em', ...); null when there are no line tspans */
  dy: string | null;
  segments: StyledSegment[];
}

export interface StyledText {
  /** the string had a `<br>`: content is wrapped in one <tspan class="line"> per line */
  hasLines: boolean;
  /** an <a> tag was opened (Plotly then sets pointer-events:all on the <text>) */
  hasLink: boolean;
  /** what buildSVGText appends to the <text>, in order */
  nodes: StyledNode[];
  /** flat view; zero-width spaces of the sub/sup machinery are left out */
  lines: StyledLine[];
}

export interface ParseOptions {
  /** base URL for relative links (default: the document's base URI) */
  baseURL?: string;
  /** Lib.log sink for mismatched tags (Plotly logs these only with config.logging = 2) */
  log?: (msg: string) => void;
}

interface NodeSpec {
  type: StyledTag;
  style?: string;
  href?: string;
  target?: string;
  popup?: string | null;
  node?: StyledElement;
}

interface StackItem {
  /** null: the <text> itself */
  node: StyledElement | null;
  spec?: NodeSpec;
}

/**
 * Parse Plotly pseudo-html the way convertToTspans/buildSVGText does.
 * Throws URIError for an `<a href>` with a malformed % escape, as Plotly does.
 */
export function parseStyledText(input: string, opts: ParseOptions = {}): StyledText {
  const str = input.replace(NEWLINES, ' ');
  const baseURL = 'baseURL' in opts ? opts.baseURL : defaultBaseURL();
  const log = opts.log ?? (() => {});

  const rootChildren: StyledNode[] = [];
  const lines: StyledLine[] = [];
  let hasLink = false;

  // as we're building the text, keep track of what elements we're nested inside
  let nodeStack: StackItem[] = [];
  let currentNode: StyledElement | null = null;
  let currentLine = -1;
  let line: StyledLine;
  // the segment text can be merged into (same node, nothing in between)
  let lastSegment: StyledSegment | null = null;

  const childrenOf = (n: StyledElement | null) => (n ? n.children : rootChildren);
  const append = (parent: StyledElement | null, child: StyledNode) => {
    childrenOf(parent).push(child);
  };

  function newLine() {
    currentLine++;

    const lineNode: StyledElement = {
      kind: 'element',
      tag: 'tspan',
      role: 'line',
      attrs: { class: 'line', dy: currentLine * LINE_SPACING + 'em' },
      children: [],
    };
    rootChildren.push(lineNode);
    line = { dy: lineNode.attrs.dy as string, segments: [] };
    lines.push(line);
    lastSegment = null;

    currentNode = lineNode;

    const oldNodeStack = nodeStack;
    nodeStack = [{ node: lineNode }];

    if (oldNodeStack.length > 1) {
      for (let i = 1; i < oldNodeStack.length; i++) {
        enterNode(oldNodeStack[i].spec as NodeSpec);
      }
    }
  }

  function enterNode(nodeSpec: NodeSpec) {
    const type = nodeSpec.type;
    let nodeAttrs: StyledAttrs = {};
    let nodeType: 'a' | 'tspan';

    if (type === 'a') {
      nodeType = 'a';
      const target = nodeSpec.target as string;
      const href = nodeSpec.href;
      const popup = nodeSpec.popup;
      if (href) {
        nodeAttrs = {
          'xlink:show': target === '_blank' || target.charAt(0) !== '_' ? 'new' : 'replace',
          target,
          'xlink:href': href,
        };
        if (popup) {
          // security: href and target are not inserted as code but
          // as attributes. popup is, but limited to /[A-Za-z0-9_=,]/
          nodeAttrs.onclick = 'window.open(this.href.baseVal,this.target.baseVal,"' + popup + '");return false;';
        }
      }
    } else nodeType = 'tspan';

    if (nodeSpec.style) nodeAttrs.style = nodeSpec.style;

    const newNode: StyledElement = { kind: 'element', tag: nodeType, role: 'tag', type, attrs: nodeAttrs, children: [] };

    if (type === 'sup' || type === 'sub') {
      append(currentNode, { kind: 'text', text: ZERO_WIDTH_SPACE });
      const resetter: StyledElement = {
        kind: 'element',
        tag: 'tspan',
        role: 'reset',
        type,
        attrs: { dy: RESET_DY[type] },
        children: [{ kind: 'text', text: ZERO_WIDTH_SPACE }],
      };
      nodeAttrs.dy = SHIFT_DY[type];
      append(currentNode, newNode);
      append(currentNode, resetter);
    } else {
      append(currentNode, newNode);
    }

    currentNode = nodeSpec.node = newNode;
    nodeStack.push({ node: newNode, spec: nodeSpec });
    lastSegment = null;
  }

  function addText(text: string) {
    // empty text nodes render nothing; leave them out
    if (!text) return;
    append(currentNode, { kind: 'text', text });
    if (lastSegment) {
      lastSegment.text += text;
      return;
    }
    lastSegment = makeSegment(text, nodeStack);
    line.segments.push(lastSegment);
  }

  function exitNode(type: string) {
    // A bare closing tag can't close the root node. If we encounter this it
    // means there's an extra closing tag that can just be ignored:
    if (nodeStack.length === 1) {
      log('Ignoring unexpected end tag </' + type + '>. ' + str);
      return;
    }

    const innerNode = nodeStack.pop() as StackItem;

    if (type !== innerNode.spec?.type) {
      log('Start tag <' + innerNode.spec?.type + '> doesnt match end tag <' + type + '>. Pretending it did match. ' + str);
    }
    currentNode = nodeStack[nodeStack.length - 1].node;
    lastSegment = null;
  }

  const hasLines = BR_TAG.test(str);

  if (hasLines) newLine();
  else {
    currentNode = null;
    nodeStack = [{ node: null }];
    line = { dy: null, segments: [] };
    lines.push(line);
  }

  const parts = str.split(SPLIT_TAGS);
  for (let i = 0; i < parts.length; i++) {
    const parti = parts[i];
    const match = parti.match(ONE_TAG);
    const tagType = match && match[2].toLowerCase();
    const tagStyle = tagType !== null && Object.prototype.hasOwnProperty.call(TAG_STYLES, tagType) ? TAG_STYLES[tagType as StyledTag] : undefined;

    if (tagType === 'br') {
      newLine();
    } else if (tagStyle === undefined) {
      addText(convertEntities(parti));
    } else {
      const m = match as RegExpMatchArray;
      // tag - open or close
      if (m[1]) {
        exitNode(tagType as string);
      } else {
        const extra = m[4];

        const nodeSpec: NodeSpec = { type: tagType as StyledTag };

        // now add style, from both the tag name and any extra css
        // Most of the svg css that users will care about is just like html,
        // but font color is different (uses fill). Let our users ignore this.
        let css = getQuotedMatch(extra, STYLEMATCH);
        if (css) {
          css = css.replace(COLORMATCH, '$1 fill:');
          if (tagStyle) css += ';' + tagStyle;
        } else if (tagStyle) css = tagStyle;

        if (css) nodeSpec.style = css;

        if (tagType === 'a') {
          hasLink = true;

          const href = getQuotedMatch(extra, HREFMATCH);

          if (href) {
            const safeHref = sanitizeHref(href, baseURL);
            if (safeHref) {
              nodeSpec.href = safeHref;
              nodeSpec.target = getQuotedMatch(extra, TARGETMATCH) || '_blank';
              nodeSpec.popup = getQuotedMatch(extra, POPUPMATCH);
            }
          }
        }

        enterNode(nodeSpec);
      }
    }
  }

  return { hasLines, hasLink, nodes: rootChildren, lines };
}

function makeSegment(text: string, stack: StackItem[]): StyledSegment {
  const seg: StyledSegment = {
    text,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    tags: [],
    shifts: [],
    fontScale: 1,
    baselineShift: 0,
    styles: [],
  };
  for (let i = 1; i < stack.length; i++) {
    const spec = stack[i].spec as NodeSpec;
    const t = spec.type;
    seg.tags.push(t);
    if (spec.style) seg.styles.push(spec.style);
    if (t === 'b') seg.bold = true;
    else if (t === 'i') seg.italic = true;
    else if (t === 'em') seg.bold = seg.italic = true;
    else if (t === 'u') seg.underline = true;
    else if (t === 's') seg.strike = true;
    else if (t === 'sup' || t === 'sub') {
      seg.shifts.push(t);
      seg.fontScale *= SUPSUB_SCALE;
      seg.baselineShift += SHIFT_EM[t] * seg.fontScale;
    } else if (t === 'a') {
      seg.link = {};
      if (spec.href) seg.link = { href: spec.href, target: spec.target, popup: spec.popup ?? undefined };
    }
  }
  return seg;
}

/** svg_text_utils.lineCount: the number of <tspan class="line">, or 1. */
export function lineCount(styled: StyledText): number {
  return styled.lines.filter((l) => l.dy !== null).length || 1;
}

/** The text content Plotly's <text> ends up with (zero-width spaces included). */
export function styledTextContent(styled: StyledText): string {
  const walk = (nodes: StyledNode[]): string => nodes.map((n) => (n.kind === 'text' ? n.text : walk(n.children))).join('');
  return walk(styled.nodes);
}

// --------------------------------------------------------------------------
// optional DOM helper
// --------------------------------------------------------------------------

/**
 * Append the parsed tree under `parent` (normally an SVG <text>). Elements are
 * made with createElementNS and attributes set one by one (no HTML parsing),
 * so this works under Trusted Types and a strict CSP. The `onclick` attribute
 * of popup links is attached as a listener doing the same window.open instead
 * of as inline script.
 */
export function appendStyledNodes(parent: Element, nodes: StyledNode[]): void {
  const doc = parent.ownerDocument;
  for (const n of nodes) {
    if (n.kind === 'text') {
      parent.appendChild(doc.createTextNode(n.text));
      continue;
    }
    const el = doc.createElementNS(SVG_NS, n.tag);
    // in Plotly's order: class, dy (lines); xlink:show, target, xlink:href, onclick, style, dy (tags)
    for (const [name, value] of Object.entries(n.attrs) as [keyof StyledAttrs, string][]) {
      if (name === 'onclick') {
        const features = /window\.open\(this\.href\.baseVal,this\.target\.baseVal,"([\w=,]*)"\)/.exec(value)?.[1] ?? '';
        el.addEventListener('click', (e) => {
          doc.defaultView?.open(el.getAttributeNS(XLINK_NS, 'href') ?? '', el.getAttribute('target') ?? '', features);
          e.preventDefault();
        });
      } else if (name === 'xlink:href' || name === 'xlink:show') {
        el.setAttributeNS(XLINK_NS, name, value);
      } else {
        el.setAttribute(name, value);
      }
    }
    parent.appendChild(el);
    appendStyledNodes(el, n.children);
  }
}

/** every descendant <tspan class="line"> (d3's selectAll('tspan.line')) */
function lineTspans(el: Element, out: Element[] = []): Element[] {
  for (const c of Array.from(el.childNodes)) {
    if (c.nodeType !== 1) continue;
    const ce = c as Element;
    if (ce.nodeName.toLowerCase() === 'tspan' && (ce.getAttribute('class') ?? '').split(/\s+/).includes('line')) out.push(ce);
    lineTspans(ce, out);
  }
  return out;
}

/**
 * svg_text_utils.positionText: set (or read, defaulting to 0) the <text>'s x
 * and y, and give every <tspan class="line"> the same x and y.
 */
export function positionText(textEl: Element, x?: number, y?: number): void {
  const setOrGet = (attr: 'x' | 'y', val: number | undefined): string => {
    if (val === undefined) {
      const cur = textEl.getAttribute(attr);
      if (cur === null) {
        textEl.setAttribute(attr, '0');
        return '0';
      }
      return cur;
    }
    textEl.setAttribute(attr, String(val));
    return String(val);
  };
  const thisX = setOrGet('x', x);
  const thisY = setOrGet('y', y);
  if (textEl.nodeName === 'text') {
    for (const t of lineTspans(textEl)) {
      t.setAttribute('x', thisX);
      t.setAttribute('y', thisY);
    }
  }
}

/**
 * convertToTspans without MathJax: replace the <text>'s content (or `str`)
 * with Plotly's tspans, mark it like Plotly (data-unformatted, data-math="N",
 * white-space:pre, pointer-events:all when it has a link) and position it.
 */
export function convertToTspans(textEl: SVGElement, str: string = textEl.textContent ?? '', opts: ParseOptions = {}): StyledText {
  const styled = parseStyledText(str, opts);
  textEl.style.removeProperty('display');
  textEl.setAttribute('data-unformatted', str);
  textEl.setAttribute('data-math', 'N');
  textEl.textContent = '';
  textEl.style.setProperty('white-space', 'pre');
  appendStyledNodes(textEl, styled.nodes);
  if (styled.hasLink) textEl.style.setProperty('pointer-events', 'all');
  positionText(textEl);
  return styled;
}
