/**
 * GLSL ES 3.00 programs. Positions arrive as float32 offsets from a per-trace
 * origin (`a_hi`) plus an optional residual (`a_lo`) so that subtracting the
 * view centre keeps ~float64 precision on the GPU (timestamps in ns, wafer
 * coordinates in microns). Non-finite samples are encoded as |hi.x| > 1e38.
 */

const POSITION = /* glsl */ `
uniform vec4 u_center;   // centre hi.xy, centre lo.xy (relative to trace origin)
uniform vec2 u_scale;    // clip units per data unit
bool isGap(vec2 hi) { return abs(hi.x) > 1.0e38; }
vec2 toClip(vec2 hi, vec2 lo) {
  return ((hi - u_center.xy) + (lo - u_center.zw)) * u_scale;
}
`;

export const MARKER_VS = /* glsl */ `#version 300 es
precision highp float;
in vec2 a_hi;
in vec2 a_lo;
${POSITION}
uniform float u_size;        // marker diameter, device px
out float v_size;
void main() {
  v_size = u_size;
  if (isGap(a_hi)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  gl_Position = vec4(toClip(a_hi, a_lo), 0.0, 1.0);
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
${POSITION}
uniform highp sampler2D u_ids;
uniform highp sampler2D u_pos;
uniform highp sampler2D u_loTex;
uniform int u_hasLo;
uniform int u_idW;
uniform int u_posW;
uniform float u_size;
out float v_size;
void main() {
  v_size = u_size;
  ivec2 cell = ivec2(gl_VertexID % u_idW, gl_VertexID / u_idW);
  vec4 t = texelFetch(u_ids, cell, 0) * 255.0 + 0.5;
  uint id = uint(t.r) | (uint(t.g) << 8) | (uint(t.b) << 16) | (uint(t.a) << 24);
  if (id == 0u) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  int i = int(id - 1u);
  ivec2 pc = ivec2(i % u_posW, i / u_posW);
  vec2 hi = texelFetch(u_pos, pc, 0).xy;
  vec2 lo = u_hasLo == 1 ? texelFetch(u_loTex, pc, 0).xy : vec2(0.0);
  gl_Position = vec4(toClip(hi, lo), 0.0, 1.0);
  gl_PointSize = u_size + 1.0;
}
`;

export const MARKER_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec4 u_color;  // premultiplied
in float v_size;
out vec4 o;
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0) * (v_size + 1.0) * 0.5;
  float a = clamp(v_size * 0.5 - r + 0.5, 0.0, 1.0);
  if (a <= 0.0) discard;
  o = u_color * a;
}
`;

/** Pass 1 of the splat path and the GPU picking buffer: 1px points, id-encoded. */
export const ID_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in vec2 a_hi;
in vec2 a_lo;
${POSITION}
uniform vec2 u_idScale;
flat out uint v_id;
void main() {
  v_id = uint(gl_VertexID + 1);
  if (isGap(a_hi)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  gl_Position = vec4(toClip(a_hi, a_lo) * u_idScale, 0.0, 1.0);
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

export const LINE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec4 u_color;  // premultiplied
uniform float u_halfWidth;
in vec2 v_local;
in float v_len;
out vec4 o;
void main() {
  float dx = max(max(-v_local.x, v_local.x - v_len), 0.0);
  float dist = length(vec2(dx, v_local.y));
  float a = clamp(u_halfWidth - dist + 0.5, 0.0, 1.0);
  if (a <= 0.0) discard;
  o = u_color * a;
}
`;
