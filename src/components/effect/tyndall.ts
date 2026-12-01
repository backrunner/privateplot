import {
  BEAM_EDGE,
  BEAM_PEAK,
  GLSL_BEAM,
  REVEAL_DURATION,
  REVEAL_REACH_END,
  REVEAL_SPREAD_START,
} from './light-model';

/**
 * WebGL layer for the volumetric beam: the beam itself (same model as the CSS cone, which it
 * replaces at matched brightness) with drifting haze, light shafts, and dust motes that only
 * show up where the beam lights them (the Tyndall effect).
 *
 * Cost control:
 * - the haze pass only shades the cone's footprint, not the whole screen;
 * - dust motion, lighting and twinkle run in the vertex shader from static seeds, so there is
 *   no per-frame CPU work or buffer upload — just one uniform per program;
 * - the backing store is capped at PIXEL_BUDGET pixels (everything here is soft anyway);
 * - frames are throttled to FPS, rAF pauses in background tabs, and reduced-motion users get a
 *   single still frame.
 */

const FPS = 30;
const PIXEL_BUDGET = 800_000;
const MAX_DPR = 1.5;
const MAX_MOTES = 600;
/** Smooth part of the beam, and the part modulated by shafts/haze (density averages ≈ 0.55). */
const HAZE_BASE = BEAM_PEAK * 0.55;
const HAZE_GAIN = BEAM_PEAK * 0.82;
/** Peak brightness of a mote sitting on the beam axis. */
const DUST_GAIN = 1.3;

const FRAGMENT_PRECISION = /* glsl */ `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;

const HAZE_VS = /* glsl */ `
attribute vec2 aPos;
uniform vec2 uView;
varying vec2 vPos;

void main() {
  vPos = aPos;
  vec2 c = aPos / uView * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
}
`;

const HAZE_FS = /* glsl */ `
${FRAGMENT_PRECISION}
${GLSL_BEAM}
uniform vec3 uColor;
uniform float uBase;
uniform float uGain;
varying vec2 vPos;

void main() {
  vec2 b = beamSpace(vPos);
  float light = beamLight(b);

  // Pockets of denser haze carried along by slow air currents.
  vec2 q = vPos / uLen;
  float haze = vnoise(q * 2.4 + vec2(uTime * 0.011, -uTime * 0.017)) * 0.6
             + vnoise(q * 6.5 - vec2(uTime * 0.019, uTime * 0.007)) * 0.4;
  float density = mix(0.3, 1.0, shafts(b)) * (0.65 + 0.7 * haze * haze);

  vec3 col = uColor * (light * (uBase + uGain * density));
  // Fine particles scatter short wavelengths more, so the thin fringe of the beam reads
  // slightly cooler than its warm core.
  col *= mix(vec3(1.0), vec3(0.86, 0.94, 1.1), clamp(abs(b.x) * 0.5, 0.0, 1.0));
  // Sub-LSB dither breaks up 8-bit banding in the soft gradients.
  col += hash12(gl_FragCoord.xy) * (1.0 / 255.0) * step(0.004, light);

  gl_FragColor = vec4(col, max(col.r, max(col.g, col.b)));
}
`;

const DUST_VS = /* glsl */ `
${GLSL_BEAM}
attribute vec4 aSeed; // x, y in [0, 1); depth (0 far .. 1 near); random
uniform vec2 uView;
uniform float uScale;
uniform vec3 uColor;
uniform float uGain;
varying vec3 vCol;
varying float vFocus;
varying float vCore;

void main() {
  float z = aSeed.z;
  float s = aSeed.w;
  float t = uTime;

  // Slow convection plus a meandering, Brownian-looking wander; nearer motes move faster
  // across the screen (parallax). Positions wrap inside a margin so nothing pops at edges.
  const float M = 32.0;
  vec2 domain = uView + 2.0 * M;
  float parallax = mix(0.35, 1.0, z);
  vec2 drift = (vec2(-1.2, -2.2) + vec2(sin(s * 91.7), cos(s * 57.3)) * 2.4) * parallax;
  vec2 wander = vec2(sin(t * 0.23 + s * 41.0) + 0.6 * sin(t * 0.67 + s * 17.0),
                     cos(t * 0.19 + s * 29.0) + 0.6 * cos(t * 0.59 + s * 11.0)) * mix(5.0, 16.0, z);
  vec2 p = mod(aSeed.xy * domain + drift * t + wander, domain) - M;

  // Motes are only visible by the light they scatter: bright in the beam, gone outside it.
  vec2 b = beamSpace(p);
  float lit = beamLight(b) * (0.3 + 0.7 * shafts(b));

  // Tumbling flakes: a gentle shimmer plus brief specular glints.
  float shimmer = 0.6 + 0.4 * sin(t * (0.8 + 2.0 * fract(s * 13.7)) + s * 80.0);
  float glint = pow(max(sin(t * (0.35 + 0.7 * fract(s * 7.31)) + s * 53.0), 0.0), 40.0);

  // Far motes are crisp points; ones close to the viewer are large, faint out-of-focus discs.
  float size = mix(1.6, 7.0, z * z * z);
  float peak = mix(1.0, 0.14, smoothstep(0.3, 1.0, z));
  float amp = uGain * lit * peak * (shimmer + 2.5 * glint);

  if (amp < 0.004) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0); // outside clip space: culled before rasterising
    gl_PointSize = 1.0;
    return;
  }

  float px = size * uScale;
  float box = px + 3.0;
  gl_PointSize = box;
  vCore = px / box;
  vFocus = smoothstep(0.35, 0.9, z);
  vCol = mix(uColor, vec3(1.0), glint * 0.6) * amp;
  vec2 c = p / uView * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
}
`;

const DUST_FS = /* glsl */ `
precision mediump float;
varying vec3 vCol;
varying float vFocus;
varying float vCore;

void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0 / vCore; // 1.0 at the mote's rim
  float crisp = exp(-2.0 * d * d);
  float bokeh = (1.0 - smoothstep(0.8, 1.0, d)) * (0.7 + 0.3 * d);
  vec3 c = vCol * mix(crisp, bokeh, vFocus);
  gl_FragColor = vec4(c, max(c.r, max(c.g, c.b)));
}
`;

interface Program {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation>;
}

function createProgram(gl: WebGLRenderingContext, vs: string, fs: string, attribute: string): Program {
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(shader)}`);
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.bindAttribLocation(program, 0, attribute);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`Program link failed: ${gl.getProgramInfoLog(program)}`);
  }

  const uniforms = new Map<string, WebGLUniformLocation>();
  const count: number = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const { name } = gl.getActiveUniform(program, i)!;
    uniforms.set(name, gl.getUniformLocation(program, name)!);
  }
  return { program, uniforms };
}

export function startTyndall(root: HTMLElement, canvas: HTMLCanvasElement): void {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const style = getComputedStyle(root);
  const cssNumber = (name: string) => parseFloat(style.getPropertyValue(name));
  const color = style.getPropertyValue('--light-rgb').trim().split(/\s+/).map((c) => Number(c) / 255);
  const intensity = Number(root.dataset.intensity ?? 1);

  // Fixed for the page's lifetime; positions are fractions of the viewport so a resize
  // just stretches the field.
  const moteCount = Math.min(
    MAX_MOTES,
    Math.round(((innerWidth * innerHeight) / 1e6) * Number(root.dataset.dust ?? 0)),
  );
  const seeds = new Float32Array(moteCount * 4).map(Math.random);

  // Random phase so shafts and motes don't restart from the same state on every page load.
  const epoch = performance.now() - (300 + Math.random() * 600) * 1000;

  const isDirect = !reducedMotion.matches && !(cssNumber('--spotlight-fade') >= 0.03);
  const anim = isDirect ? undefined : root.getAnimations()[0];
  const activeMs = typeof anim?.currentTime === 'number' ? Math.max(0, anim.currentTime - 80) : performance.now();
  const revealOrigin = isDirect ? performance.now() : performance.now() - activeMs;

  const gl = canvas.getContext('webgl', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  });
  if (!gl) return;

  let haze: Program;
  let dust: Program | undefined;
  let coneBuffer: WebGLBuffer;
  let seedBuffer: WebGLBuffer;
  let width = 0;
  let height = 0;
  let baseTan = 0;
  let frame = 0;
  let lastDraw = 0;
  let settled = reducedMotion.matches;

  const setUniforms = (p: Program, values: Record<string, number[]>) => {
    gl.useProgram(p.program);
    for (const [name, v] of Object.entries(values)) {
      const loc = p.uniforms.get(name);
      if (!loc) continue;
      if (v.length === 1) gl.uniform1f(loc, v[0]);
      else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
      else gl.uniform3f(loc, v[0], v[1], v[2]);
    }
  };

  const setup = () => {
    haze = createProgram(gl, HAZE_VS, HAZE_FS, 'aPos');
    coneBuffer = gl.createBuffer()!;
    setUniforms(haze, { uColor: color, uBase: [HAZE_BASE * intensity], uGain: [HAZE_GAIN * intensity] });

    if (moteCount > 0) {
      dust = createProgram(gl, DUST_VS, DUST_FS, 'aSeed');
      seedBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, seedBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
      setUniforms(dust, { uColor: color, uGain: [DUST_GAIN * intensity] });
    }

    gl.enableVertexAttribArray(0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE); // light adds up
    gl.clearColor(0, 0, 0, 0);
    width = height = 0;
  };

  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h || (w === width && h === height)) return;
    width = w;
    height = h;

    const scale = Math.min(devicePixelRatio || 1, MAX_DPR, Math.sqrt(PIXEL_BUDGET / (w * h)));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    gl.viewport(0, 0, canvas.width, canvas.height);

    // Geometry comes from the same custom properties the CSS cone uses (incl. breakpoints).
    const tilt = (cssNumber('--light-angle') * Math.PI) / 180;
    baseTan = Math.tan((cssNumber('--light-spread') * Math.PI) / 180);
    const src = [(cssNumber('--light-x') / 100) * w, (cssNumber('--light-y') / 100) * h];
    const dir = [Math.sin(tilt), Math.cos(tilt)];
    // Length of the CSS gradient line for this angle, so `t` matches the falloff mask.
    const len = Math.abs(w * dir[0]) + Math.abs(h * dir[1]);

    // A single triangle covering the cone out to BEAM_EDGE; the GPU clips it to the screen.
    const reach = (Math.hypot(src[0] - w / 2, src[1] - h / 2) + Math.hypot(w, h)) * 1.5;
    const k = baseTan * BEAM_EDGE;
    const [nx, ny] = [-dir[1], dir[0]];
    gl.bindBuffer(gl.ARRAY_BUFFER, coneBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([
        src[0] - dir[0] * 8, src[1] - dir[1] * 8,
        src[0] + reach * (dir[0] + nx * k), src[1] + reach * (dir[1] + ny * k),
        src[0] + reach * (dir[0] - nx * k), src[1] + reach * (dir[1] - ny * k),
      ]),
      gl.STATIC_DRAW,
    );

    const shared = { uView: [w, h], uSrc: src, uDir: dir, uTan: [baseTan], uMid: [w / 2, h / 2], uLen: [len], uScale: [scale] };
    setUniforms(haze, shared);
    if (dust) setUniforms(dust, shared);

    if (!frame) draw(performance.now());
  };

  const computeReveal = (now: number) => {
    if (settled || reducedMotion.matches) {
      return { fade: 1, reach: REVEAL_REACH_END, spreadScale: 1, done: true };
    }
    const elapsed = Math.max(0, (now - revealOrigin) / 1000);
    const p = Math.min(1, elapsed / REVEAL_DURATION);
    if (p >= 1) {
      return { fade: 1, reach: REVEAL_REACH_END, spreadScale: 1, done: true };
    }
    const pf = Math.min(1, p / 0.42);
    const fade = 1 - (1 - pf) ** 2.2;
    const pr = Math.sin((p * Math.PI) / 2) ** 1.2;
    const reach = -0.02 + (REVEAL_REACH_END + 0.02) * pr;
    const ps = Math.max(0, (p - 0.06) / 0.94);
    const es = Math.sin((ps * Math.PI) / 2) ** 1.35;
    const spreadScale = REVEAL_SPREAD_START + (1 - REVEAL_SPREAD_START) * es;
    return { fade, reach, spreadScale, done: false };
  };

  const draw = (now: number): boolean => {
    const t = (now - epoch) / 1000;
    const reveal = computeReveal(now);
    const frameUniforms = {
      uTime: [t],
      uTan: [baseTan * reveal.spreadScale],
      uReach: [reveal.reach],
      uFade: [reveal.fade],
    };
    gl.clear(gl.COLOR_BUFFER_BIT);

    setUniforms(haze, frameUniforms);
    gl.bindBuffer(gl.ARRAY_BUFFER, coneBuffer);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (dust) {
      setUniforms(dust, frameUniforms);
      gl.bindBuffer(gl.ARRAY_BUFFER, seedBuffer);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.POINTS, 0, moteCount);
    }

    return reveal.done;
  };

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    // Render the entrance reveal at native refresh rate; throttle steady-state drift to FPS.
    if (settled && now - lastDraw < 1000 / FPS - 4) return;
    lastDraw = now;
    if (draw(now) && !settled) {
      settled = true;
      root.classList.add('is-settled');
    }
  };

  const play = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (gl.isContextLost()) return;
    if (reducedMotion.matches) {
      draw(performance.now());
      settled = true;
      root.classList.add('is-settled');
    } else {
      frame = requestAnimationFrame(tick);
    }
  };

  try {
    setup();
    resize();
  } catch (error) {
    console.error(error);
    return; // the static CSS cone stays on its own
  }

  let pendingResize = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(pendingResize);
    pendingResize = requestAnimationFrame(resize);
  }).observe(canvas);

  reducedMotion.addEventListener('change', play);

  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    cancelAnimationFrame(frame);
    frame = 0;
    root.classList.remove('is-lit', 'is-direct');
    root.classList.add('is-settled');
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try {
      settled = true;
      setup();
      resize();
      play();
      root.classList.add('is-lit', 'is-settled');
    } catch (error) {
      console.error(error);
    }
  });

  play();
  if (isDirect) {
    root.classList.add('is-direct', 'is-lit');
  } else {
    root.classList.add('is-lit');
    if (reducedMotion.matches) root.classList.add('is-settled');
  }
}
