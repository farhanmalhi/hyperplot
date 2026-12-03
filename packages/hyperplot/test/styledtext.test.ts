/**
 * Styled-text parser. Expectations follow plotly.js 4.3.1's
 * src/lib/svg_text_utils.js (buildSVGText unless noted). The `innerHTML`
 * fixtures were recorded from Plotly 4.3.1 hover labels (text.nums) in
 * Chromium, with the x / y that positionText adds and the popup `onclick`
 * left out; the serializer below writes the parsed tree the way Chromium
 * serializes it.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  LINE_SPACING,
  RESET_DY,
  SHIFT_DY,
  TAG_STYLES,
  ZERO_WIDTH_SPACE,
  appendStyledNodes,
  convertEntities,
  convertToTspans,
  lineCount,
  parseStyledText,
  plainText,
  sanitizeHref,
  styledTextContent,
  type StyledNode,
} from '../src/overlay/styledtext';

const Z = ZERO_WIDTH_SPACE;

/** Element.innerHTML for the parsed tree (HTML serialization of SVG content) */
function html(nodes: StyledNode[], keepOnclick = false): string {
  const text = (s: string) => s.replace(/&/g, '&amp;').replace(/ /g, '&nbsp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/ /g, '&nbsp;').replace(/"/g, '&quot;');
  return nodes
    .map((n) => {
      if (n.kind === 'text') return text(n.text);
      const attrs = Object.entries(n.attrs)
        .filter(([k]) => keepOnclick || k !== 'onclick')
        .map(([k, v]) => ` ${k}="${attr(v as string)}"`)
        .join('');
      return `<${n.tag}${attrs}>${html(n.children, keepOnclick)}</${n.tag}>`;
    })
    .join('');
}
const parsedHTML = (s: string) => html(parseStyledText(s, { baseURL: undefined }).nodes);

describe('constants (svg_text_utils.js, constants/alignment.js)', () => {
  it('match Plotly', () => {
    expect(LINE_SPACING).toBe(1.3);
    expect(SHIFT_DY).toEqual({ sub: '0.3em', sup: '-0.6em' });
    expect(RESET_DY).toEqual({ sub: '-0.21em', sup: '0.42em' });
    expect(TAG_STYLES.sup).toBe('font-size:70%');
    expect(TAG_STYLES.em).toBe('font-style:italic;font-weight:bold');
  });
});

describe('Plotly 4.3.1 hover label DOM', () => {
  const fixtures: [string, string, string][] = [
    [
      'every tag, entities and a line break',
      '<b>bold</b> <i>it</i> x<sup>2</sup> H<sub>2</sub>O <span style="color:red">r</span> <a href="https://plotly.com">l</a> &lt;tag&gt; &amp;<br>line2 <em>em</em> <u>u</u> <s>s</s> &nbsp;&#x3b1;',
      `<tspan class="line" dy="0em"><tspan style="font-weight:bold">bold</tspan> <tspan style="font-style:italic">it</tspan> x${Z}<tspan style="font-size:70%" dy="-0.6em">2</tspan><tspan dy="0.42em">${Z}</tspan> H${Z}<tspan style="font-size:70%" dy="0.3em">2</tspan><tspan dy="-0.21em">${Z}</tspan>O <tspan style=" fill:red">r</tspan> <a xlink:show="new" target="_blank" xlink:href="https://plotly.com" style="cursor:pointer">l</a> &lt;tag&gt; &amp;</tspan><tspan class="line" dy="1.3em">line2 <tspan style="font-style:italic;font-weight:bold">em</tspan> <tspan style="text-decoration:underline">u</tspan> <tspan style="text-decoration:line-through">s</tspan> &nbsp;α</tspan>`,
    ],
    [
      'tags reopened on each line, nested sub/sup, float line spacing',
      '<b>a<br>b</b><br><sup>x<br>y</sup> <sub><sup>n</sup></sub><br>3<br>4',
      `<tspan class="line" dy="0em"><tspan style="font-weight:bold">a</tspan></tspan><tspan class="line" dy="1.3em"><tspan style="font-weight:bold">b</tspan></tspan><tspan class="line" dy="2.6em">${Z}<tspan style="font-size:70%" dy="-0.6em">x</tspan><tspan dy="0.42em">${Z}</tspan></tspan><tspan class="line" dy="3.9000000000000004em">${Z}<tspan style="font-size:70%" dy="-0.6em">y</tspan><tspan dy="0.42em">${Z}</tspan> ${Z}<tspan style="font-size:70%" dy="0.3em">${Z}<tspan style="font-size:70%" dy="-0.6em">n</tspan><tspan dy="0.42em">${Z}</tspan></tspan><tspan dy="-0.21em">${Z}</tspan></tspan><tspan class="line" dy="5.2em">3</tspan><tspan class="line" dy="6.5em">4</tspan>`,
    ],
    [
      'unknown tags and <br/> stay literal, stray closers are dropped, tag names ignore case',
      'a<div>b</div> <br/> c</b> d <B>B</B> <SPAN STYLE="color:blue">S</SPAN>',
      'a&lt;div&gt;b&lt;/div&gt; &lt;br/&gt; c d <tspan style="font-weight:bold">B</tspan> <tspan style=" fill:blue">S</tspan>',
    ],
    ['a lone </br> starts a line tspan', 'a</br>b', 'a<tspan class="line" dy="0em">b</tspan>'],
    [
      'links: target, show, encoding, refused protocols',
      '<a href="https://x.org/a b" target="_self" popup="width=500">p</a> <a href=\'mailto:a@b.c\' target="frame">m</a> <a href="javascript:alert(1)">bad</a> <a>none</a> <a href="rel/path">rel</a>',
      '<a xlink:show="replace" target="_self" xlink:href="https://x.org/a%20b" style="cursor:pointer">p</a> <a xlink:show="new" target="frame" xlink:href="mailto:a@b.c" style="cursor:pointer">m</a> <a style="cursor:pointer">bad</a> <a style="cursor:pointer">none</a> <a xlink:show="new" target="_blank" xlink:href="rel/path" style="cursor:pointer">rel</a>',
    ],
    [
      'user styles: color -> fill, tag style appended, trailing ; kept, empty style dropped',
      '<span style="color:red;font-size:20px">a</span><b style="color:green">b</b><span style=\'font-family:serif\'>c</span><sup style="color:red;">d</sup><i style="">e</i>',
      `<tspan style=" fill:red;font-size:20px">a</tspan><tspan style=" fill:green;font-weight:bold">b</tspan><tspan style="font-family:serif">c</tspan>${Z}<tspan style=" fill:red;;font-size:70%" dy="-0.6em">d</tspan><tspan dy="0.42em">${Z}</tspan><tspan style="font-style:italic">e</tspan>`,
    ],
    ['newlines are spaces', 'a\nb\r\nc<br>d', '<tspan class="line" dy="0em">a b c</tspan><tspan class="line" dy="1.3em">d</tspan>'],
    ['no <br>: no line tspans', 'v: <i>y</i>&lt;', 'v: <tspan style="font-style:italic">y</tspan>&lt;'],
  ];
  for (const [name, input, expected] of fixtures) {
    it(name, () => expect(parsedHTML(input)).toBe(expected));
  }

  it('writes the popup handler Plotly inlines', () => {
    const a = parseStyledText('<a href="https://x.org" popup="width=500,height=300">p</a>').nodes[0];
    expect(a.kind === 'element' && a.attrs.onclick).toBe('window.open(this.href.baseVal,this.target.baseVal,"width=500,height=300");return false;');
  });
});

describe('lines and segments', () => {
  it('keeps plain text as one line without a line tspan', () => {
    const st = parseStyledText('hello world');
    expect(st).toMatchObject({ hasLines: false, hasLink: false, nodes: [{ kind: 'text', text: 'hello world' }] });
    expect(st.lines).toHaveLength(1);
    expect(st.lines[0].dy).toBeNull();
    expect(st.lines[0].segments.map((s) => s.text)).toEqual(['hello world']);
    expect(lineCount(st)).toBe(1);
  });

  it('gives each <br> line its dy and counts lines (lineCount)', () => {
    const st = parseStyledText('a<br>b<BR>c<br style="x">d');
    expect(st.lines.map((l) => l.dy)).toEqual(['0em', '1.3em', '2.6em', '3.9000000000000004em']);
    expect(st.lines.map((l) => l.segments.map((s) => s.text).join(''))).toEqual(['a', 'b', 'c', 'd']);
    expect(lineCount(st)).toBe(4);
    expect(lineCount(parseStyledText('a</br>b'))).toBe(1);
    expect(parseStyledText('a</br>b').lines.map((l) => l.dy)).toEqual([null, '0em']);
  });

  it('flags bold / italic / underline / strike from tags, em as both', () => {
    const [seg] = parseStyledText('<u><s><em>x</em></s></u>').lines[0].segments;
    expect(seg).toMatchObject({ text: 'x', bold: true, italic: true, underline: true, strike: true, tags: ['u', 's', 'em'] });
    expect(seg.styles).toEqual(['text-decoration:underline', 'text-decoration:line-through', 'font-style:italic;font-weight:bold']);
  });

  it('gives sub/sup segments their font scale and baseline shift', () => {
    const segs = parseStyledText('E=mc<sup>2</sup>, x<sub>i<sup>k</sup></sub>').lines[0].segments;
    expect(segs.map((s) => s.text)).toEqual(['E=mc', '2', ', x', 'i', 'k']);
    const [, sup, , sub, subsup] = segs;
    expect(sup).toMatchObject({ shifts: ['sup'], styles: ['font-size:70%'] });
    expect(sup.fontScale).toBeCloseTo(0.7, 12);
    expect(sup.baselineShift).toBeCloseTo(-0.42, 12);
    expect(sub.baselineShift).toBeCloseTo(0.21, 12);
    expect(subsup.shifts).toEqual(['sub', 'sup']);
    expect(subsup.fontScale).toBeCloseTo(0.49, 12);
    expect(subsup.baselineShift).toBeCloseTo(0.21 - 0.294, 12);
    // the zero-width spaces are in the tree, not in the segments
    expect(styledTextContent(parseStyledText('x<sup>2</sup>'))).toBe(`x${Z}2${Z}`);
  });

  it('merges text split by a literal unknown tag into one segment', () => {
    const st = parseStyledText('<b>a<x>b</b>');
    expect(st.lines[0].segments.map((s) => s.text)).toEqual(['a<x>b']);
  });

  it('carries open tags onto the next line', () => {
    const st = parseStyledText('<i>one<br>two</i> three');
    expect(st.lines[1].segments.map((s) => [s.text, s.italic])).toEqual([['two', true], [' three', false]]);
  });

  it('closes the innermost tag on a mismatched closer and ignores stray ones, logging both', () => {
    const log = vi.fn();
    const st = parseStyledText('<b>x<i>y</b>z</i>w', { log });
    expect(st.lines[0].segments.map((s) => [s.text, s.tags.join('')])).toEqual([['x', 'b'], ['y', 'bi'], ['z', 'b'], ['w', '']]);
    // </b> closed the <i>, </i> closed the <b>
    expect(log).toHaveBeenCalledTimes(2);
    parseStyledText('</b>a', { log });
    expect(log).toHaveBeenCalledTimes(3);
  });

  it('reports links on segments', () => {
    const st = parseStyledText('<a href="https://p.ly" target="t">a</a><a>b</a>');
    expect(st.hasLink).toBe(true);
    expect(st.lines[0].segments.map((s) => s.link)).toEqual([{ href: 'https://p.ly', target: 't', popup: undefined }, {}]);
  });
});

describe('entities (convertEntities)', () => {
  it('decodes the supported names and numeric references only', () => {
    expect(convertEntities('&lt;b&gt; &amp;amp; &#60;&#x3C;&#x3c;')).toBe('<b> &amp; <<<');
    expect(convertEntities('&nbsp;&mu;&times;&plusmn;&deg;')).toBe(' μ×±°');
    expect(convertEntities('&foo; &LT; &#xZZ; &#1114112;')).toBe('&foo; &LT; &#xZZ; &#1114112;');
    expect(convertEntities('&#128512;')).toBe('😀');
  });

  it('decodes in text and attribute values, after tags are split', () => {
    const st = parseStyledText('&lt;b&gt;x<span style="color:&#x72;ed">y</span>');
    expect(html(st.nodes)).toBe('&lt;b&gt;x<tspan style=" fill:red">y</tspan>');
  });
});

describe('links (sanitizeHref)', () => {
  it('allows http(s), mailto and relative URLs, encoding them', () => {
    expect(sanitizeHref('https://x.org/a b', undefined)).toBe('https://x.org/a%20b');
    expect(sanitizeHref('HTTP://X.org/%20', undefined)).toBe('HTTP://X.org/%20');
    expect(sanitizeHref('mailto:a@b.c', undefined)).toBe('mailto:a@b.c');
    expect(sanitizeHref('rel/path', 'https://host/page')).toBe('rel/path');
  });

  it('refuses other protocols, including relative links on a file:// page', () => {
    expect(sanitizeHref('javascript:alert(1)', undefined)).toBe('');
    expect(sanitizeHref(' java\tscript:alert(1)', undefined)).toBe('');
    expect(sanitizeHref('data:text/html,x', undefined)).toBe('');
    expect(sanitizeHref('rel/path', 'file:///tmp/page.html')).toBe('');
  });

  it('throws on a malformed % escape, as decodeURI does in Plotly', () => {
    expect(() => parseStyledText('<a href="100%">x</a>')).toThrow(URIError);
  });
});

describe('plainText', () => {
  const allowed = ['br', 'sub', 'sup', 'b', 'i', 'em', 's', 'u'];
  it('strips tags except the allowed ones', () => {
    expect(plainText('a<b>bold</b> <span style="x">s</span><a href="y">l</a><br>z')).toBe('abold sl<br>z');
    expect(plainText('a<b>bold</b> <span>s</span>', { allowedTags: allowed })).toBe('a<b>bold</b> s');
  });

  it('shortens to len with an ellipsis, tags not counted', () => {
    expect(plainText('a very long trace name', { len: 10 })).toBe('a very ...');
    expect(plainText('Longname here', { len: 5 })).toBe('Lo...');
    expect(plainText('abcdef', { len: 3 })).toBe('abc');
    expect(plainText('abcdef', { len: -1 })).toBe('abcdef');
    // the tag right before the cut is dropped, unless it is a <br> followed by enough text
    expect(plainText('<b>abcdefghijklmnop</b>', { len: 8, allowedTags: allowed })).toBe('abcde...');
    expect(plainText('abc<br>defghijk', { len: 5 })).toBe('abc...');
    expect(plainText('abc<br>defghijk', { len: 9 })).toBe('abc<br>def...');
  });
});

// ------------------------------------------------------------------------
// optional DOM helper, against a minimal fake DOM
// ------------------------------------------------------------------------

class FakeText {
  nodeType = 3;
  constructor(public data: string) {}
}
class FakeElement {
  nodeType = 1;
  childNodes: (FakeElement | FakeText)[] = [];
  attrs: { ns: string | null; name: string; value: string }[] = [];
  listeners: string[] = [];
  styleProps = new Map<string, string>();
  style = {
    setProperty: (k: string, v: string) => void this.styleProps.set(k, v),
    removeProperty: (k: string) => void this.styleProps.delete(k),
  };
  constructor(public nodeName: string, public ownerDocument: FakeDocument) {}
  setAttribute(name: string, value: string) {
    this.setAttributeNS(null, name, value);
  }
  setAttributeNS(ns: string | null, name: string, value: string) {
    const a = this.attrs.find((x) => x.name === name && x.ns === ns);
    if (a) a.value = value;
    else this.attrs.push({ ns, name, value });
  }
  getAttribute(name: string) {
    return this.attrs.find((x) => x.name === name)?.value ?? null;
  }
  getAttributeNS(ns: string, local: string) {
    return this.attrs.find((x) => x.ns === ns && x.name.split(':').pop() === local)?.value ?? null;
  }
  appendChild(c: FakeElement | FakeText) {
    this.childNodes.push(c);
  }
  addEventListener(type: string) {
    this.listeners.push(type);
  }
  set textContent(v: string) {
    this.childNodes = v ? [new FakeText(v)] : [];
  }
  get textContent(): string {
    return this.childNodes.map((c) => (c instanceof FakeText ? c.data : c.textContent)).join('');
  }
  get outer(): string {
    const attrs = this.attrs.map((a) => ` ${a.name}="${a.value}"`).join('');
    return `<${this.nodeName}${attrs}>${this.childNodes.map((c) => (c instanceof FakeText ? c.data : c.outer)).join('')}</${this.nodeName}>`;
  }
}
class FakeDocument {
  createElementNS(_ns: string, tag: string) {
    return new FakeElement(tag, this);
  }
  createTextNode(t: string) {
    return new FakeText(t);
  }
}

describe('DOM helper (convertToTspans, positionText)', () => {
  it('builds the tree, marks the <text> like Plotly and positions every line', () => {
    const doc = new FakeDocument();
    const text = doc.createElementNS('', 'text');
    text.textContent = 'a<br><b>b</b> <a href="https://p.ly" popup="width=5">l</a>';
    const st = convertToTspans(text as unknown as SVGElement, undefined, { baseURL: undefined });
    expect(st.hasLines).toBe(true);
    expect(text.getAttribute('data-unformatted')).toBe('a<br><b>b</b> <a href="https://p.ly" popup="width=5">l</a>');
    expect(text.getAttribute('data-math')).toBe('N');
    expect([...text.styleProps]).toEqual([['white-space', 'pre'], ['pointer-events', 'all']]);
    expect(text.outer).toBe(
      '<text data-unformatted="a<br><b>b</b> <a href="https://p.ly" popup="width=5">l</a>" data-math="N" x="0" y="0">' +
        '<tspan class="line" dy="0em" x="0" y="0">a</tspan>' +
        '<tspan class="line" dy="1.3em" x="0" y="0"><tspan style="font-weight:bold">b</tspan> ' +
        '<a xlink:show="new" target="_blank" xlink:href="https://p.ly" style="cursor:pointer">l</a></tspan></text>',
    );
    const a = (text.childNodes[1] as FakeElement).childNodes[2] as FakeElement;
    // XLink attributes in their namespace; the popup is a listener, not inline script
    expect(a.attrs.filter((x) => x.ns === 'http://www.w3.org/1999/xlink').map((x) => x.name)).toEqual(['xlink:show', 'xlink:href']);
    expect(a.listeners).toEqual(['click']);
  });

  it('appends nodes as given', () => {
    const doc = new FakeDocument();
    const g = doc.createElementNS('', 'text');
    appendStyledNodes(g as unknown as Element, parseStyledText('x<sub>2</sub>').nodes);
    expect(g.outer).toBe(`<text>x${Z}<tspan style="font-size:70%" dy="0.3em">2</tspan><tspan dy="-0.21em">${Z}</tspan></text>`);
  });
});
