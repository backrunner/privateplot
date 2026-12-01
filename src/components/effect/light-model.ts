/**
 * Shared light model for the volumetric beam.
 *
 * The same profile/falloff is used by the static CSS cone (sampled into gradient stops at
 * build time) and by the WebGL overlay (as GLSL), so the two layers always line up.
 *
 * Beam space:
 * - `u`: angular offset from the beam axis, normalised to the cone half-angle (0 on the axis,
 *   ±1 at the half-intensity edge). Being angular, the penumbra widens with distance from the
 *   source, like light through an opening.
 * - `t`: position along the beam axis across the viewport, 0 → 1 — exactly the parameter of a
 *   CSS `linear-gradient(<beam angle>)`.
 */

/** The cone is drawn out to ±BEAM_EDGE half-angles; the profile is ~0 beyond that. */
export const BEAM_EDGE = 1.9;
/** Flat-topped (super-Gaussian) cross-section with half intensity at u = ±1. */
export const PROFILE_K = Math.LN2;
/** Dilution of the spreading beam along its length. */
export const FALLOFF_A = 1.2;
/** Exponential extinction as the haze scatters light out of the beam. */
export const EXTINCTION = 0.9;
/** Peak opacity of the static CSS beam; matches the WebGL beam's average brightness. */
export const BEAM_PEAK = 0.26;

/** Entrance reveal duration in seconds. */
export const REVEAL_DURATION = 2.3;
/** Initial cone spread multiplier at reveal start (0 → 1 unfolds to full spread). */
export const REVEAL_SPREAD_START = 0.18;
/** Soft axial feather width along `t` (`b.y`) for the downward-projecting wavefront. */
export const REVEAL_REACH_SOFT = 0.34;
/** Final `uReach` value where the soft wavefront has completely cleared the viewport cone. */
export const REVEAL_REACH_END = 1.46;

export const beamProfile = (u: number): number => Math.exp(-PROFILE_K * u ** 4);

export const beamFalloff = (t: number): number => Math.exp(-EXTINCTION * t) / (1 + FALLOFF_A * t * t);

const f = (n: number) => n.toFixed(4);

/** GLSL counterpart of the model above, plus the noise used for shafts and haze. */
export const GLSL_BEAM = /* glsl */ `
uniform vec2 uSrc;   // cone apex, CSS px (y down)
uniform vec2 uDir;   // beam axis, unit vector
uniform float uTan;  // tan(cone half-angle)
uniform vec2 uMid;   // viewport centre, CSS px
uniform float uLen;  // CSS gradient-line length for the beam angle, CSS px
uniform float uTime; // seconds
uniform float uReach; // axial projection front along b.y
uniform float uFade;  // source emergence multiplier, 0 -> 1

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}

vec2 beamSpace(vec2 p) {
  vec2 d = p - uSrc;
  float along = dot(d, uDir);
  float across = dot(d, vec2(-uDir.y, uDir.x));
  return vec2(across / (max(along, 1.0) * uTan), dot(p - uMid, uDir) / uLen + 0.5);
}

float beamLight(vec2 b) {
  float u2 = b.x * b.x;
  float front = 1.0 - smoothstep(uReach - ${f(REVEAL_REACH_SOFT)}, uReach, b.y + 0.045 * u2);
  return uFade * front * exp(-${f(PROFILE_K)} * u2 * u2 - ${f(EXTINCTION)} * b.y) / (1.0 + ${f(FALLOFF_A)} * b.y * b.y);
}

// Shafts cast by unseen occluders near the source. The noise varies across the beam in angular
// space and only very slowly along it, so the rays run straight out from the source. Time moves
// through the noise rather than across it: rays brighten and fade in place, like light through
// swaying leaves, instead of sweeping sideways.
float shafts(vec2 b) {
  float n = vnoise(vec2(b.x * 2.6, b.y * 0.45 - uTime * 0.02)) * 0.6
          + vnoise(vec2(b.x * 7.5 + 17.0, b.y * 0.9 - uTime * 0.035)) * 0.4;
  return smoothstep(0.22, 0.82, n);
}
`;
