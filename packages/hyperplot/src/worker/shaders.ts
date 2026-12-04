/**
 * GLSL ES 3.00 programs. Positions arrive as float32 offsets from a per-trace
 * origin (hi) plus an optional residual (lo) so that subtracting the
 * view centre keeps ~float64 precision on the GPU (timestamps in ns, wafer
 * coordinates in microns). Non-finite samples are encoded as |hi| > 1e38.
 */

const POSITION = /* glsl */ `
uniform vec4 u_center;   // centre hi.xy, centre lo.xy (relative to trace origin)
uniform vec2 u_scale;    // clip units per data unit
bool isGap(vec2 hi) { return abs(hi.x) > 1.0e38 || abs(hi.y) > 1.0e38; }
// gaps are a sentinel, never NaN: GPU compilers may fold NaN tests (v != v) away
bool isGapValue(float v) { return abs(v) > 1.0e38; }
vec2 toClip(vec2 hi, vec2 lo) {
  return ((hi - u_center.xy) + (lo - u_center.zw)) * u_scale;
}
`;

/**
 * Vertex pulling: sample positions live once on the GPU, as R32F x and y
 * textures (row width u_posW), fetched by sample index. With drawElements
 * gl_VertexID is the element value, so LOD index lists address them too.
 */
const PULL = /* glsl */ `
uniform highp sampler2D u_px;
uniform highp sampler2D u_py;
uniform highp sampler2D u_pxLo;
uniform highp sampler2D u_pyLo;
uniform int u_posW;
uniform int u_hasLo;
vec2 posHi(int i) {
  ivec2 pc = ivec2(i % u_posW, i / u_posW);
  return vec2(texelFetch(u_px, pc, 0).r, texelFetch(u_py, pc, 0).r);
}
vec2 posLo(int i) {
  if (u_hasLo == 0) return vec2(0.0);
  ivec2 pc = ivec2(i % u_posW, i / u_posW);
  return vec2(texelFetch(u_pxLo, pc, 0).r, texelFetch(u_pyLo, pc, 0).r);
}
`;

export const MARKER_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in float a_zero;  // always 0: keeps attrib 0 an active array (renderer attr0Buf; Firefox/macOS emulates it otherwise)
in float a_c;                // colour value (per-point colour scales)
${POSITION}
${PULL}
uniform float u_size;        // marker diameter, device px
uniform vec4 u_color;        // premultiplied, used when u_useScale == 0
uniform int u_useScale;
uniform sampler2D u_lut;     // 256x1 RGBA colour scale
uniform vec2 u_crange;       // cmin, cmax
uniform float u_alpha;       // marker.opacity * trace opacity (scale mode)
uniform int u_cull;          // 1: draw only the id-buffer winner of each cell (order kept)
uniform highp sampler2D u_ids;
uniform vec2 u_idScale;
uniform vec2 u_idSize;
out float v_size;
out vec4 v_color;
void cullMe() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; }
void main() {
  v_size = u_size;
  vec2 hi = posHi(gl_VertexID);
  if (isGap(hi) || isGapValue(a_c)) { cullMe(); return; }
  vec2 c = toClip(hi, posLo(gl_VertexID));
  if (u_cull == 1) {
    vec2 w = (c * u_idScale * 0.5 + 0.5) * u_idSize;
    ivec2 cell = ivec2(floor(w));
    if (w.x < 0.0 || w.y < 0.0 || cell.x >= int(u_idSize.x) || cell.y >= int(u_idSize.y)) { cullMe(); return; }
    vec4 t = texelFetch(u_ids, cell, 0) * 255.0 + 0.5;
    uint id = uint(t.r) | (uint(t.g) << 8) | (uint(t.b) << 16) | (uint(t.a) << 24);
    if (id != uint(gl_VertexID + 1)) { cullMe(); return; }
  }
  if (u_useScale == 1) {
    float span = u_crange.y - u_crange.x;
    float f = span > 0.0 ? clamp((a_c - u_crange.x) / span, 0.0, 1.0) : 0.5;
    vec4 lc = texelFetch(u_lut, ivec2(int(f * 255.0 + 0.5), 0), 0);
    float a = lc.a * u_alpha;
    v_color = vec4(lc.rgb * a, a);
  } else {
    v_color = u_color;
  }
  gl_Position = vec4(c, a_zero, 1.0);
  gl_PointSize = u_size + 1.0;
}
`;

/**
 * Pass 2 of the splat path: one invocation per id-buffer cell (not per
 * sample), fetching the winning sample's position from a float texture.
 * Cost is bounded by plot area regardless of N.
 */
export const SPLAT_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in float a_zero;  // always 0: keeps attrib 0 an active array (renderer attr0Buf; Firefox/macOS emulates it otherwise)
${POSITION}
${PULL}
uniform highp sampler2D u_ids;
uniform int u_idW;
uniform float u_size;
uniform vec4 u_color;  // premultiplied
out float v_size;
out vec4 v_color;
void main() {
  v_size = u_size;
  v_color = u_color;
  ivec2 cell = ivec2(gl_VertexID % u_idW, gl_VertexID / u_idW);
  vec4 t = texelFetch(u_ids, cell, 0) * 255.0 + 0.5;
  uint id = uint(t.r) | (uint(t.g) << 8) | (uint(t.b) << 16) | (uint(t.a) << 24);
  if (id == 0u) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  int i = int(id - 1u);
  gl_Position = vec4(toClip(posHi(i), posLo(i)), a_zero, 1.0);
  gl_PointSize = u_size + 1.0;
}
`;

/** Marker fragment shader shared by the direct, cull and splat paths. */
export const MARKER_FS = /* glsl */ `#version 300 es
precision highp float;
in float v_size;
in vec4 v_color;
out vec4 o;
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0) * (v_size + 1.0) * 0.5;
  float a = clamp(v_size * 0.5 - r + 0.5, 0.0, 1.0);
  if (a <= 0.0) discard;
  o = v_color * a;
}
`;

/** Pass 1 of the splat path and the GPU picking buffer: 1px points, id-encoded. */
export const ID_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in float a_zero;  // always 0: keeps attrib 0 an active array (renderer attr0Buf; Firefox/macOS emulates it otherwise)
${POSITION}
${PULL}
uniform vec2 u_idScale;
flat out uint v_id;
void main() {
  v_id = uint(gl_VertexID + 1);
  vec2 hi = posHi(gl_VertexID);
  if (isGap(hi)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  gl_Position = vec4(toClip(hi, posLo(gl_VertexID)) * u_idScale, a_zero, 1.0);
  gl_PointSize = 1.0;
}
`;

export const ID_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
flat in uint v_id;
out vec4 o;
void main() {
  o = vec4(float(v_id & 255u), float((v_id >> 8) & 255u), float((v_id >> 16) & 255u), float(v_id >> 24)) / 255.0;
}
`;

/** Instanced capsule segments: anti-aliased lines of any width with round joins. */
export const LINE_VS = /* glsl */ `#version 300 es
precision highp float;
in vec2 a_hi0;
in vec2 a_lo0;
in vec2 a_hi1;
in vec2 a_lo1;
${POSITION}
uniform vec2 u_vp;          // plot area, device px
uniform float u_halfWidth;  // device px
out vec2 v_local;
out float v_len;
const vec2 CORNERS[6] = vec2[6](
  vec2(0.0, -1.0), vec2(1.0, -1.0), vec2(1.0, 1.0),
  vec2(0.0, -1.0), vec2(1.0, 1.0), vec2(0.0, 1.0)
);
void main() {
  if (isGap(a_hi0) || isGap(a_hi1)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 s0 = toClip(a_hi0, a_lo0) * 0.5 * u_vp;
  vec2 s1 = toClip(a_hi1, a_lo1) * 0.5 * u_vp;
  vec2 d = s1 - s0;
  float len = length(d);
  vec2 dir = len > 1.0e-6 ? d / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float r = u_halfWidth + 1.0;
  vec2 corner = CORNERS[gl_VertexID];
  float along = corner.x == 0.0 ? -r : len + r;
  vec2 p = s0 + dir * along + nrm * (corner.y * r);
  v_local = vec2(along, corner.y * r);
  v_len = len;
  gl_Position = vec4(p / (0.5 * u_vp), 0.0, 1.0);
}
`;

/**
 * Line coverage. Segments overlap at every joint (round caps) and, after M4,
 * stack inside each pixel column, so blending them one by one would darken a
 * translucent line wherever it overlaps itself. Instead each segment writes
 * its coverage into an R8 target with MAX blending, and STROKE_FS then
 * composites the trace colour once per pixel, like an SVG stroke.
 */
export const LINE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform float u_halfWidth;
in vec2 v_local;
in float v_len;
out vec4 o;
void main() {
  float dx = max(max(-v_local.x, v_local.x - v_len), 0.0);
  float dist = length(vec2(dx, v_local.y));
  float a = clamp(u_halfWidth - dist + 0.5, 0.0, 1.0);
  if (a <= 0.0) discard;
  o = vec4(a);
}
`;

/** Line pass 2: one premultiplied write per covered pixel. */
export const STROKE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_cov;
uniform vec2 u_vpOrigin;   // device px of the plot viewport origin (GL coords)
uniform vec4 u_color;      // premultiplied
out vec4 o;
void main() {
  float a = texelFetch(u_cov, ivec2(gl_FragCoord.xy - u_vpOrigin), 0).r;
  if (a <= 0.0) discard;
  o = u_color * a;
}
`;

/**
 * Translucent markers, pass 1: accumulate how many markers land in each
 * CSS-pixel cell (additive blending into a half-float target). `a_w` is the
 * number of samples a point stands for (LOD counts), 1 otherwise.
 */
export const COUNT_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in float a_zero;  // always 0: keeps attrib 0 an active array (renderer attr0Buf; Firefox/macOS emulates it otherwise)
in vec2 a_hi;   // compact LOD winners (u_pull == 0)
in float a_w;
${POSITION}
${PULL}
uniform int u_pull;  // 1: every sample, positions pulled by index
uniform vec2 u_idScale;
out float v_w;
void main() {
  v_w = a_w;
  vec2 hi = u_pull == 1 ? posHi(gl_VertexID) : a_hi;
  vec2 lo = u_pull == 1 ? posLo(gl_VertexID) : vec2(0.0);
  if (isGap(hi)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  gl_Position = vec4(toClip(hi, lo) * u_idScale, a_zero, 1.0);
  gl_PointSize = 1.0;
}
`;

export const COUNT_FS = /* glsl */ `#version 300 es
precision highp float;
in float v_w;
out vec4 o;
void main() { o = vec4(v_w, 0.0, 0.0, 0.0); }
`;

/** Fullscreen triangle over the current viewport. */
export const FULLSCREEN_VS = /* glsl */ `#version 300 es
precision highp float;
in float a_zero;  // always 0: keeps attrib 0 an active array (renderer attr0Buf; Firefox/macOS emulates it otherwise)
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, a_zero, 1.0);
}
`;

/**
 * Translucent markers, pass 1.5: inclusive prefix sums along each row of the
 * count grid (Hillis-Steele, one pass per power of two). The first pass reads
 * the R16F counts and clamps them at `u_ksat`, the count beyond which a fully
 * covered pixel is opaque to 8 bits anyway; this keeps row sums exact in float32.
 */
export const SCAN_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_src;
uniform int u_offset;
uniform int u_first;
uniform float u_ksat;
out vec4 o;
float at(ivec2 p) {
  float v = texelFetch(u_src, p, 0).r;
  return u_first == 1 ? min(v, u_ksat) : v;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float v = at(p);
  if (p.x >= u_offset) v += at(p - ivec2(u_offset, 0));
  o = vec4(v, 0.0, 0.0, 0.0);
}
`;

/**
 * Translucent markers, pass 2: every device pixel gathers the markers that
 * cover it, so it is written once however many markers overlap. Same-colour
 * compositing of k layers of alpha a gives 1 - prod(1 - a w_i)^k_i, which is
 * what drawing every marker would produce (positions quantised to CSS-pixel
 * cell centres). Cells fully inside the disc (w = 1) are summed per row from
 * the prefix sums in two reads; only the anti-aliased rim is read cell by
 * cell, so the cost grows with the marker radius, not its area.
 */
export const COVERAGE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_counts;  // raw counts (R16F)
uniform highp sampler2D u_prefix;  // row prefix sums of clamped counts (R32F)
uniform vec2 u_vpOrigin;   // device px of the plot viewport origin (GL coords)
uniform float u_dpr;
uniform int u_margin;      // cells of margin around the plot in the count buffer
uniform float u_radius;    // marker radius, device px
uniform float u_alpha;     // per-marker alpha
uniform vec3 u_rgb;
out vec4 o;
float rim(ivec2 q, vec2 g) {
  float d = length(vec2(q) - g) * u_dpr;
  float w = clamp(u_radius - d + 0.5, 0.0, 1.0);
  if (w <= 0.0) return 0.0;
  float k = texelFetch(u_counts, q, 0).r;
  return k > 0.0 ? k * log(max(1.0 - u_alpha * w, 1.0e-6)) : 0.0;
}
void main() {
  // position in cell-index space: cell q's centre is at q
  vec2 g = (gl_FragCoord.xy - u_vpOrigin) / u_dpr + float(u_margin) - 0.5;
  ivec2 size = textureSize(u_counts, 0);
  float ro = (u_radius + 0.5) / u_dpr;  // w > 0 inside this (cells)
  float ri = (u_radius - 0.5) / u_dpr;  // w == 1 inside this
  float lnA = log(max(1.0 - u_alpha, 1.0e-6));
  float acc = 0.0;
  int y0 = max(0, int(ceil(g.y - ro)));
  int y1 = min(size.y - 1, int(floor(g.y + ro)));
  for (int y = y0; y <= y1; y++) {
    float dy = abs(float(y) - g.y);
    float ho = sqrt(max(ro * ro - dy * dy, 0.0));
    int xa = max(0, int(ceil(g.x - ho)));
    int xb = min(size.x - 1, int(floor(g.x + ho)));
    // interior span, shrunk slightly so every cell in it has w == 1
    int ia = xb + 1;
    int ib = xb;
    if (ri > dy) {
      float hi = sqrt(ri * ri - dy * dy) - 1.0e-3;
      int a = max(xa, int(ceil(g.x - hi)));
      int b = min(xb, int(floor(g.x + hi)));
      if (a <= b) {
        float s = texelFetch(u_prefix, ivec2(b, y), 0).r;
        if (a > 0) s -= texelFetch(u_prefix, ivec2(a - 1, y), 0).r;
        acc += lnA * s;
        ia = a;
        ib = b;
      }
    }
    for (int x = xa; x < min(ia, xb + 1); x++) acc += rim(ivec2(x, y), g);
    for (int x = max(ib + 1, xa); x <= xb; x++) acc += rim(ivec2(x, y), g);
  }
  float a = 1.0 - exp(acc);
  if (a <= 0.0) discard;
  o = vec4(u_rgb * a, a);
}
`;

/**
 * Heatmap: per fragment, find the cell by binary search over the edge
 * textures (uneven cells work too), or for a regular grid read it from the
 * per-device-column/row tables, look up z and map it through the colour
 * scale. NaN z is a gap (transparent), as in Plotly.
 */
export const HEATMAP_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform vec4 u_center;
uniform vec2 u_scale;
uniform vec2 u_vpOrigin;
uniform vec2 u_vpSize;
uniform highp sampler2D u_z;
uniform highp sampler2D u_xe;
uniform highp sampler2D u_ye;
uniform sampler2D u_lut;
uniform int u_cols;
uniform int u_rows;
uniform vec2 u_zrange;
uniform int u_smooth;
uniform float u_alpha;
uniform int u_fast;
uniform highp sampler2D u_xc;
uniform highp sampler2D u_yc;
out vec4 o;
float edgeAt(highp sampler2D t, int i) {
  int w = textureSize(t, 0).x;
  return texelFetch(t, ivec2(i % w, i / w), 0).r;
}
int findCell(highp sampler2D t, int n, float v) {
  if (v < edgeAt(t, 0) || v >= edgeAt(t, n)) return -1;
  int lo = 0;
  int hi = n;
  for (int k = 0; k < 26; k++) {
    if (hi - lo <= 1) break;
    int mid = (lo + hi) / 2;
    if (edgeAt(t, mid) <= v) lo = mid; else hi = mid;
  }
  return lo;
}
float zAt(int c, int r) { return texelFetch(u_z, ivec2(c, r), 0).r; }
// gaps are a sentinel, never NaN: GPU compilers may fold NaN tests (v != v) away
bool gapZ(float v) { return abs(v) > 1.0e38; }
float frac(highp sampler2D t, int i, float v) {
  float a = edgeAt(t, i);
  float b = edgeAt(t, i + 1);
  return (v - a) / (b - a);
}
void main() {
  vec2 clip = (gl_FragCoord.xy - u_vpOrigin) / u_vpSize * 2.0 - 1.0;
  vec2 d = clip / u_scale + u_center.xy + u_center.zw;
  int col, row;
  if (u_fast == 1) {
    // regular grid: the cell of every device column / row (from the top) was worked out on the CPU
    // (engine/heatmapcells.ts), the way the browser shows Plotly's n x m image; -1 = no cell
    ivec2 q = ivec2(gl_FragCoord.xy - u_vpOrigin);
    col = int(edgeAt(u_xc, q.x));
    row = int(edgeAt(u_yc, int(u_vpSize.y) - 1 - q.y));
  } else {
    col = findCell(u_xe, u_cols, d.x);
    row = findCell(u_ye, u_rows, d.y);
  }
  if (col < 0 || row < 0) discard;
  float z = zAt(col, row);
  if (u_smooth == 1 && u_cols > 1 && u_rows > 1) {
    // bilinear between cell centres
    float fx = float(col) + frac(u_xe, col, d.x) - 0.5;
    float fy = float(row) + frac(u_ye, row, d.y) - 0.5;
    int c0 = clamp(int(floor(fx)), 0, u_cols - 2);
    int r0 = clamp(int(floor(fy)), 0, u_rows - 2);
    float tx = clamp(fx - float(c0), 0.0, 1.0);
    float ty = clamp(fy - float(r0), 0.0, 1.0);
    float z00 = zAt(c0, r0), z10 = zAt(c0 + 1, r0), z01 = zAt(c0, r0 + 1), z11 = zAt(c0 + 1, r0 + 1);
    if (!gapZ(z00) && !gapZ(z10) && !gapZ(z01) && !gapZ(z11)) {
      z = mix(mix(z00, z10, tx), mix(z01, z11, tx), ty);
    }
  }
  if (gapZ(z)) discard;
  float span = u_zrange.y - u_zrange.x;
  float f = span > 0.0 ? clamp((z - u_zrange.x) / span, 0.0, 1.0) : 0.5;
  vec4 c = texelFetch(u_lut, ivec2(int(f * 255.0 + 0.5), 0), 0);
  float a = c.a * u_alpha;
  o = vec4(c.rgb * a, a);
}
`;
