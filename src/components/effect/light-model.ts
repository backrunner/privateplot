/**
 * Shared light model for the background spotlight: a soft cone of warm light from a lamp just
 * out of frame, seen side-on through faintly hazy air.
 *
 * The same model drives the WebGL layer (as GLSL), the static CSS fallback cone (sampled into
 * gradient stops at build time) and the OG images, so they all agree.
 *
 * The lamp has a lens of finite size, so the beam leaves it already wide and spreads from there:
 * a truncated cone, whose sides meet at a virtual apex behind the lamp.
 *
 * Beam space:
 * - `u`: angular offset from the beam axis in tangent space (across / along from the virtual
 *   apex), normalised to the cone half-angle: 0 on the axis, ±1 at the middle of the cone's soft
 *   rim (which passes through the edge of the lens). Being angular, the rim widens with distance,
 *   like a real spotlight's penumbra.
 * - `r`: distance from the lamp, in viewport heights.
 */

/** Width of the cone's rim, in `u`: larger is softer. */
export const RIM_SOFTNESS = 0.17;
/**
 * A round beam seen from the side is thickest — so brightest — along its axis and thins out
 * towards its rim, which is what makes it read as a volume rather than a flat wedge.
 */
export const ROUNDING = 0.4;
/** Faint light scattered out of the cone by the haze, relative to the cone itself. */
export const GLOW = 0.16;
/** Gaussian sigma of the scattered glow, in `u`. */
export const GLOW_WIDTH = 1.4;
/**
 * Everything is drawn out to ±BEAM_EDGE only (so the WebGL pass can shade just that wedge): the
 * glow and the lamp's glare are windowed to reach 0 exactly there, and the cone itself is ~0.
 */
export const BEAM_EDGE = 2.9;
/**
 * Seen side-on, a cone's in-scattered light falls off as ~1/r (1/r² spreading × r thickness);
 * FALLOFF_R0 softens that near the lamp, EXTINCTION adds the haze absorbing light on the way.
 */
export const FALLOFF_R0 = 0.7;
export const EXTINCTION = 0.22;
/**
 * Glare around the lamp, relative to the cone at the lamp, and its radius in viewport heights.
 * Forward scattering makes it fan out along the beam (it is windowed like the glow).
 */
export const BLOOM = 0.7;
export const BLOOM_RADIUS = 0.36;
/** Peak opacity of the light; the CSS fallback uses it directly, WebGL matches it on average. */
export const BEAM_PEAK = 0.36;

/** Entrance duration in seconds. */
export const REVEAL_DURATION = 2.2;

const RIM_NORM = 1 + Math.exp(-1 / RIM_SOFTNESS);

const smoothstep = (a: number, b: number, x: number) => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};

/** The cone's cross-section: 1 on the axis, rounded across, with a soft rim at u = ±1. */
export const beamCore = (u: number): number =>
  (Math.exp(-ROUNDING * u * u) * RIM_NORM) / (1 + Math.exp(Math.min((Math.abs(u) - 1) / RIM_SOFTNESS, 40)));

/** Angular window shared by the glow and the glare: 1 near the beam, 0 at ±BEAM_EDGE. */
export const beamWindow = (u: number): number => 1 - smoothstep(0.7 * BEAM_EDGE, BEAM_EDGE, Math.abs(u));

/** Scattered glow around the cone: 1 on the axis, 0 at ±BEAM_EDGE. */
export const beamGlow = (u: number): number => Math.exp(-0.5 * (u / GLOW_WIDTH) ** 2) * beamWindow(u);

/** Combined cross-section, normalised to 1 on the axis. */
export const beamProfile = (u: number): number => (beamCore(u) + GLOW * beamGlow(u)) / (1 + GLOW);

/** Fall-off along the beam, `r` in viewport heights from the lamp; 1 at the lamp. */
export const beamFalloff = (r: number): number => Math.exp(-EXTINCTION * r) / (1 + r / FALLOFF_R0);

/** Glare around the lamp before windowing, `r` in viewport heights; relative to the cone at the lamp. */
export const lampBloom = (r: number): number => BLOOM * Math.exp(-((r / BLOOM_RADIUS) ** 2));

/**
 * Entrance, `p` = elapsed / REVEAL_DURATION: a lamp on a dimmer warming up. Brightness comes up
 * with a soft start and settles gently; the colour runs from amber to its final warm white as the
 * filament heats. Nothing moves or changes shape.
 */
export const revealLevel = (p: number): number => 1 - (1 - smoothstep(0, 1, p)) ** 2;
/** Tint multiplier for a given level (1 = final colour). */
export const revealTint = (level: number): [number, number, number] => {
  const w = Math.sqrt(level);
  return [1, 0.66 + 0.34 * w, 0.4 + 0.6 * w];
};

const f = (n: number) => n.toFixed(4);

/** GLSL counterpart of the model above, plus the noise used for haze and shafts. */
export const GLSL_BEAM = /* glsl */ `
uniform vec2 uSrc;    // virtual cone apex (behind the lamp), CSS px (y down)
uniform vec2 uLamp;   // lamp (lens centre), CSS px
uniform vec2 uDir;    // beam axis, unit vector
uniform float uTan;   // tan(cone half-angle)
uniform float uUnit;  // CSS px per viewport height
uniform float uTime;  // seconds
uniform float uLevel; // dimmer level, 0 -> 1 during the entrance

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

// (u, r): angular offset normalised to the cone half-angle, and distance from the lamp.
vec2 beamSpace(vec2 p) {
  vec2 d = p - uSrc;
  float along = dot(d, uDir);
  float across = dot(d, vec2(-uDir.y, uDir.x));
  return vec2(across / (max(along, 1.0) * uTan), length(p - uLamp) / uUnit);
}

float beamFalloff(float r) {
  return exp(-${f(EXTINCTION)} * r) / (1.0 + r * ${f(1 / FALLOFF_R0)});
}

// The cone, including fall-off and dimmer level.
float beamCore(vec2 b) {
  float rim = min((abs(b.x) - 1.0) * ${f(1 / RIM_SOFTNESS)}, 40.0);
  float core = exp(-${f(ROUNDING)} * b.x * b.x) * ${f(RIM_NORM)} / (1.0 + exp(rim));
  return uLevel * ${f(1 / (1 + GLOW))} * core * beamFalloff(b.y);
}

float beamWindow(vec2 b) {
  return 1.0 - smoothstep(${f(0.7 * BEAM_EDGE)}, ${f(BEAM_EDGE)}, abs(b.x));
}

// Scattered glow around the cone, including fall-off and dimmer level.
float beamGlow(vec2 b) {
  float g = b.x * ${f(1 / GLOW_WIDTH)};
  return uLevel * ${f(GLOW / (1 + GLOW))} * exp(-0.5 * g * g) * beamWindow(b) * beamFalloff(b.y);
}

// Glare around the lamp, including dimmer level.
float lampBloom(vec2 b) {
  float k = b.y * ${f(1 / BLOOM_RADIUS)};
  return uLevel * ${f(BLOOM / (1 + GLOW))} * exp(-k * k) * beamWindow(b);
}

// Faint, broad variations in the cone, as from an imperfect lens or the haze itself. The noise
// varies across the beam in angular space and only very slowly along it, so any structure runs
// straight out from the lamp; time moves through the noise rather than across it, so it swells
// and fades in place instead of sweeping sideways.
float shafts(vec2 b) {
  return smoothstep(0.1, 0.9, vnoise(vec2(b.x * 2.6, b.y * 0.5 - uTime * 0.015)));
}
`;
