import { BEAM_EDGE, BEAM_PEAK, GLSL_BEAM, REVEAL_DURATION, revealLevel, revealTint } from './light-model';

/**
 * WebGL renderer for the background spotlight: the soft cone, the glow scattered around it and
 * the glare of the lamp, with slowly drifting haze and dust motes that only show up where the
 * light reaches them (the Tyndall effect). It also plays the entrance, so nothing has to be kept
 * in sync with CSS; the CSS cone is only a fallback for when WebGL is unavailable.
 *
 * Cost control:
 * - the haze pass only shades the light's wedge in front of the lens, not the whole screen, and
 *   computes fine noise only where it can be seen;
 * - dust motion, lighting and twinkle run in the vertex shader from static seeds, so there is
 *   no per-frame CPU work or buffer upload — just a few uniforms per program;
 * - the backing store is capped at PIXEL_BUDGET pixels (everything here is soft anyway);
 * - the entrance renders at the display's refresh rate, after which frames are throttled to FPS;
 *   rAF pauses in background tabs, and reduced-motion users get a single still frame.
 */

const FPS = 30;
const PIXEL_BUDGET = 800_000;
const MAX_DPR = 1.5;
const MAX_MOTES = 500;
/** Haze brightness; the haze × shaft modulation averages ≈ 0.9, so this matches BEAM_PEAK. */
const HAZE_GAIN = BEAM_PEAK * 1.1;
/** Peak brightness of a mote sitting on the beam axis. */
const DUST_GAIN = 1.5;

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
uniform float uGain;
varying vec2 vPos;

void main() {
  vec2 b = beamSpace(vPos);
  float core = beamCore(b);
  float glow = beamGlow(b);
  float bloom = lampBloom(b);
  if (core + glow + bloom < 0.002) {
    gl_FragColor = vec4(0.0);
    return;
  }

  // Large, faint pockets of denser haze carried along by slow air currents, and gentle
  // structure in the cone itself. The glow and glare are diffuse, so only the haze touches them.
  // Detail is only computed where it can be seen: the fine haze octave where the light is
  // bright enough to show it, the shaft noise only inside the cone's rim.
  vec2 q = vPos / uUnit;
  float haze = vnoise(q * 1.1 + vec2(uTime * 0.012, -uTime * 0.018));
  float rays = 1.0;
  if (core > 0.004) {
    haze = haze * 0.65 + vnoise(q * 2.8 - vec2(uTime * 0.02, uTime * 0.008)) * 0.35;
    rays = mix(0.8, 1.1, shafts(b));
  }
  float air = 0.84 + 0.36 * haze * haze;

  vec3 col = uColor * (uGain * (air * (core * rays + glow) + bloom));
  // Fine particles scatter short wavelengths more, so the soft rim of the cone and the glow
  // around it read slightly cooler than its warm core.
  col *= mix(vec3(1.0), vec3(0.88, 0.95, 1.08), clamp(abs(b.x) * 0.35, 0.0, 1.0));
  // Sub-LSB dither breaks up 8-bit banding in the soft gradients.
  col = max(col + (hash12(gl_FragCoord.xy) - 0.5) * (1.0 / 255.0), 0.0);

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

  // Motes are only visible by the light they scatter: bright in the cone and near the lamp,
  // faint in the glow around it, gone in the dark.
  vec2 b = beamSpace(p);
  float lit = beamCore(b) * (0.4 + 0.6 * shafts(b)) + 0.3 * beamGlow(b) + 0.4 * lampBloom(b);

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
  const fallback = () => root.classList.add('is-fallback');

  // Fixed for the page's lifetime; positions are fractions of the viewport so a resize
  // just stretches the field.
  const moteCount = Math.min(
    MAX_MOTES,
    Math.round(((innerWidth * innerHeight) / 1e6) * Number(root.dataset.dust ?? 0)),
  );
  const seeds = new Float32Array(moteCount * 4).map(Math.random);

  // Random phase so haze and motes don't restart from the same state on every page load.
  const epoch = performance.now() - (300 + Math.random() * 600) * 1000;

  const gl = canvas.getContext('webgl', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  });
  if (!gl) {
    fallback();
    return;
  }

  let haze: Program;
  let dust: Program | undefined;
  let coneBuffer: WebGLBuffer;
  let seedBuffer: WebGLBuffer;
  let width = 0;
  let height = 0;
  let frame = 0;
  let lastDraw = 0;
  let revealStart = 0;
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
    setUniforms(haze, { uGain: [HAZE_GAIN * intensity] });

    if (moteCount > 0) {
      dust = createProgram(gl, DUST_VS, DUST_FS, 'aSeed');
      seedBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, seedBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
      setUniforms(dust, { uGain: [DUST_GAIN * intensity] });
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
    const tan = Math.tan((cssNumber('--light-spread') * Math.PI) / 180);
    const lamp = [(cssNumber('--light-x') / 100) * w, (cssNumber('--light-y') / 100) * h];
    const dir = [Math.sin(tilt), Math.cos(tilt)];
    // The cone's sides pass through the edge of the lens and meet at a virtual apex behind it.
    const lens = (cssNumber('--light-aperture') / 100) * h || 0;
    const back = lens / tan;
    const src = [lamp[0] - dir[0] * back, lamp[1] - dir[1] * back];

    // A quad covering the light's wedge out to BEAM_EDGE, from the lens forward (nothing shines
    // behind the lamp); the GPU clips it to the screen.
    const reach = (Math.hypot(src[0] - w / 2, src[1] - h / 2) + Math.hypot(w, h)) * 1.5;
    const k = tan * BEAM_EDGE;
    const near = lens * BEAM_EDGE;
    const [nx, ny] = [-dir[1], dir[0]];
    gl.bindBuffer(gl.ARRAY_BUFFER, coneBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([
        lamp[0] + nx * near, lamp[1] + ny * near,
        lamp[0] - nx * near, lamp[1] - ny * near,
        src[0] + reach * (dir[0] + nx * k), src[1] + reach * (dir[1] + ny * k),
        src[0] + reach * (dir[0] - nx * k), src[1] + reach * (dir[1] - ny * k),
      ]),
      gl.STATIC_DRAW,
    );

    const shared = { uView: [w, h], uSrc: src, uLamp: lamp, uDir: dir, uTan: [tan], uUnit: [h], uScale: [scale] };
    setUniforms(haze, shared);
    if (dust) setUniforms(dust, shared);

    if (!frame) draw(performance.now());
  };

  /** Draws one frame; returns whether the entrance has finished. */
  const draw = (now: number): boolean => {
    const p = settled ? 1 : Math.min(1, (now - revealStart) / 1000 / REVEAL_DURATION);
    const level = revealLevel(p);
    const tint = revealTint(level);
    const frameUniforms = {
      uTime: [(now - epoch) / 1000],
      uLevel: [level],
      uColor: color.map((c, i) => c * tint[i]),
    };
    gl.clear(gl.COLOR_BUFFER_BIT);

    setUniforms(haze, frameUniforms);
    gl.bindBuffer(gl.ARRAY_BUFFER, coneBuffer);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    if (dust) {
      setUniforms(dust, frameUniforms);
      gl.bindBuffer(gl.ARRAY_BUFFER, seedBuffer);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.POINTS, 0, moteCount);
    }

    return p >= 1;
  };

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    // Render the entrance at native refresh rate; throttle steady-state drift to FPS.
    if (settled && now - lastDraw < 1000 / FPS - 4) return;
    lastDraw = now;
    if (draw(now)) settled = true;
  };

  const play = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (gl.isContextLost()) return;
    if (reducedMotion.matches) {
      settled = true;
      draw(performance.now());
    } else {
      frame = requestAnimationFrame(tick);
    }
  };

  try {
    setup();
    revealStart = performance.now();
    resize();
  } catch (error) {
    console.error(error);
    fallback();
    return;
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
    fallback();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try {
      settled = true;
      setup();
      resize();
      play();
      root.classList.remove('is-fallback');
    } catch (error) {
      console.error(error);
    }
  });

  play();
}
