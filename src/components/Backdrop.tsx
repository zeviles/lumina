import { useEffect, useRef, useState } from 'react';
import { usePlayer, useReader } from '../nav';
import { useAppState } from '../state';
import { autoDim, elementPalette, ownMedia } from '../lib/backdrop';

/**
 * Everything behind the glass. The "flow", "borealis" and "frost" styles are drawn by the graphics card in one
 * small shader at a fraction of the window's size (they're soft anyway), about 30 times a second, and stop
 * completely while something covers them.
 */
const FRAG = `
precision mediump float;
uniform vec2 uRes; uniform float uT; uniform float uMode;
uniform vec3 c0; uniform vec3 c1; uniform vec3 c2; uniform vec3 c3; uniform vec3 bg;
float hash(vec2 p){ p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ return noise(p)*0.55 + noise(p*2.03+7.1)*0.28 + noise(p*4.01+3.7)*0.17; }
float glow(vec2 p, vec2 c, float r){ vec2 d = p - c; return exp(-dot(d,d) / (r*r)); }
vec3 flow(vec2 p, float t){
  vec2 w = vec2(fbm(p*1.3 + t*0.10), fbm(p*1.3 - t*0.08 + 5.2)) - 0.5;
  p += w * 0.75;
  vec3 col = bg;
  col = mix(col, c3, 0.75 * glow(p, vec2(0.75+0.25*sin(t*0.21), 0.10), 0.75));
  col = mix(col, c0, 0.80 * glow(p, vec2(0.12+0.18*sin(t*0.17), 0.82+0.14*cos(t*0.13)), 0.62));
  col = mix(col, c1, 0.70 * glow(p, vec2(1.05+0.22*cos(t*0.15), 0.62+0.20*sin(t*0.19)), 0.55));
  col = mix(col, c2, 0.62 * glow(p, vec2(0.55+0.30*sin(t*0.11+2.0), 0.05+0.18*cos(t*0.16)), 0.58));
  // Dark valleys between the colours: depth, and calm ground for text.
  return mix(bg, col, 0.52 + 0.34 * fbm(p*1.1 - t*0.05 + 11.0));
}
vec3 borealis(vec2 p, float t){
  vec3 col = mix(bg, c3, 0.55 * (1.0 - p.y));
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float x = p.x*(1.1 + k*0.35) + k*3.7;
    float base = 0.50 + k*0.13 + 0.13*sin(x*1.5 + t*0.16 + k) + 0.10*(noise(vec2(x*1.6 - t*0.10, k*9.0)) - 0.5);
    float h = p.y - base;
    float rays = 0.45 + 0.55*noise(vec2(x*7.0 + t*0.22, k*4.0 + t*0.05));
    float a = smoothstep(-0.035, 0.03, h) * exp(-max(h, 0.0) * (4.2 - k*0.7)) * rays;
    vec3 tone = i == 0 ? c0 : (i == 1 ? c1 : c2);
    col += mix(tone, c1, clamp(h*2.2, 0.0, 1.0)) * a * (0.74 - k*0.16);
  }
  return col;
}
vec3 frost(vec2 p, float t){
  vec3 col = mix(bg, c3, 0.6);
  col = mix(col, c0, 0.62 * glow(p, vec2(0.05, 0.95+0.05*sin(t*0.1)), 0.85));
  col = mix(col, c1, 0.50 * glow(p, vec2(1.25, 0.35+0.08*cos(t*0.09)), 0.80));
  col = mix(col, c2, 0.36 * glow(p, vec2(0.65+0.1*sin(t*0.07), -0.15), 0.75));
  float sheen = smoothstep(0.0, 1.0, 1.0 - abs(p.x*0.7 + p.y - 1.05 - 0.05*sin(t*0.08))*2.2);
  return col + 0.035*sheen + 0.02;
}
void main(){
  vec2 p = gl_FragCoord.xy / uRes; p.x *= uRes.x / uRes.y * 0.75;
  vec3 col = uMode < 0.5 ? flow(p, uT) : (uMode < 1.5 ? borealis(p, uT) : frost(p, uT));
  // A little noise hides the steps between near-identical dark colours.
  col += (hash(gl_FragCoord.xy + fract(uT)) - 0.5) / 96.0;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}`;
const VERT = 'attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }';
const MODES: Record<string, number> = { flow: 0, borealis: 1, frost: 2 };

const rgb = (hex: string): number[] => {
  const n = parseInt(hex.trim().replace('#', ''), 16) || 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

function ShaderBackdrop({ mode, colors, moving, onFail }: { mode: string; colors: string[]; moving: boolean; onFail: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const want = useRef(colors);
  want.current = colors;
  const kick = useRef<() => void>(() => {});
  useEffect(() => kick.current(), [colors.join()]);
  useEffect(() => {
    const cv = ref.current!;
    const gl = cv.getContext('webgl', { antialias: false, depth: false, stencil: false, alpha: false, powerPreference: 'low-power' });
    if (!gl) return onFail();
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return onFail();
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const at = (n: string) => gl.getUniformLocation(prog, n);
    const uRes = at('uRes');
    const uT = at('uT');
    const uCol = ['c0', 'c1', 'c2', 'c3', 'bg'].map(at);
    gl.uniform1f(at('uMode'), MODES[mode] ?? 0);
    // Colours glide to a new theme instead of jumping.
    const now = want.current.map(rgb);
    const size = () => {
      const w = Math.min(640, Math.max(200, Math.round(window.innerWidth * 0.4)));
      cv.width = w;
      cv.height = Math.max(120, Math.round((w * window.innerHeight) / Math.max(1, window.innerWidth)));
      gl.viewport(0, 0, cv.width, cv.height);
      gl.uniform2f(uRes, cv.width, cv.height);
    };
    let raf = 0;
    let last = 0;
    let t = 40;
    const draw = (stamp: number) => {
      raf = 0;
      if (document.hidden) return;
      if (stamp - last < 31) return void (raf = requestAnimationFrame(draw));
      const dt = Math.min(0.1, (stamp - last) / 1000);
      last = stamp;
      if (moving) t += dt;
      let settling = false;
      want.current.map(rgb).forEach((to, i) =>
        to.forEach((v, j) => {
          const d = v - now[i][j];
          if (Math.abs(d) > 0.002) settling = true;
          now[i][j] += d * Math.min(1, dt * 2.6);
        }),
      );
      uCol.forEach((u, i) => gl.uniform3f(u, now[i][0], now[i][1], now[i][2]));
      gl.uniform1f(uT, t);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (moving || settling) raf = requestAnimationFrame(draw);
    };
    const start = () => {
      if (!raf && !document.hidden) raf = requestAnimationFrame(draw);
    };
    kick.current = start;
    const onSize = () => (size(), start());
    const onLost = (e: Event) => (e.preventDefault(), cancelAnimationFrame(raf), onFail());
    size();
    start();
    window.addEventListener('resize', onSize);
    document.addEventListener('visibilitychange', start);
    cv.addEventListener('webglcontextlost', onLost);
    return () => {
      cancelAnimationFrame(raf);
      kick.current = () => {};
      window.removeEventListener('resize', onSize);
      document.removeEventListener('visibilitychange', start);
      cv.removeEventListener('webglcontextlost', onLost);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, moving]);
  return <canvas ref={ref} className="bg-shader" />;
}

/** Your own picture or looping video, darkened just enough for its brightness. */
function MediaBackdrop({ moving, onMissing }: { moving: boolean; onMissing: () => void }) {
  const at = useAppState((s) => s.settings.bgMedia?.at ?? 0);
  const blur = useAppState((s) => s.settings.bgBlur ?? 0);
  const auto = useAppState((s) => s.settings.bgAutoDim ?? true);
  const dim = useAppState((s) => s.settings.bgDim ?? 0.45);
  const [media, setMedia] = useState<{ url: string; video: boolean } | null>(null);
  const [light, setLight] = useState(0.5);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let alive = true;
    void ownMedia().then((m) => alive && (m ? setMedia(m) : onMissing()));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);
  const look = (el: HTMLImageElement | HTMLVideoElement) => {
    const p = elementPalette(el);
    if (p) setLight((x) => (Math.abs(x - p.light) > 0.03 ? p.light : x));
  };
  useEffect(() => {
    const v = video.current;
    if (!v || !media?.video) return;
    const run = () => {
      if (moving && !document.hidden) void v.play().catch(() => {});
      else v.pause();
    };
    run();
    // A video's brightness changes: look again now and then.
    const timer = setInterval(() => !document.hidden && !v.paused && v.readyState >= 2 && look(v), 4000);
    document.addEventListener('visibilitychange', run);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', run);
    };
  }, [media, moving]);
  if (!media) return null;
  const style = { filter: blur ? `blur(${blur}px)` : undefined, transform: blur ? `scale(${1 + blur / 400})` : undefined };
  return (
    <>
      {media.video ? (
        <video ref={video} className="bg-media" src={media.url} muted loop playsInline disablePictureInPicture style={style} onLoadedData={(e) => look(e.currentTarget)} />
      ) : (
        <img className="bg-media" src={media.url} alt="" style={style} onLoad={(e) => look(e.currentTarget)} />
      )}
      <span className="bg-dim" style={{ ['--dim' as any]: auto ? autoDim(light) : dim }} />
    </>
  );
}

export function Backdrop({ colors }: { colors: string[] }) {
  const s = useAppState((st) => st.settings);
  const reading = usePlayer();
  const watching = useReader();
  const covered = !!reading || !!watching;
  const [noGl, setNoGl] = useState(false);
  const [noMedia, setNoMedia] = useState(false);
  const at = s.bgMedia?.at;
  useEffect(() => setNoMedia(false), [at]);
  const style = s.bgStyle ?? 'mesh';
  const calm = useReducedMotion();
  const moving = s.bgMotion !== false && !covered && !calm;
  const shader = style in MODES ? style : style === 'media' && noMedia ? 'flow' : '';
  useEffect(() => {
    // No graphics acceleration: the same colours as plain CSS.
    document.documentElement.classList.toggle('bg-fallback', !!shader && noGl);
  }, [shader, noGl]);
  return (
    <div className="backdrop" aria-hidden>
      {!s.oled && shader && !noGl && <ShaderBackdrop key={shader} mode={shader} colors={colors} moving={moving} onFail={() => setNoGl(true)} />}
      {!s.oled && style === 'media' && !noMedia && <MediaBackdrop moving={moving} onMissing={() => setNoMedia(true)} />}
      <span className="blob b1" />
      <span className="blob b2" />
      <span className="blob b3" />
      <span className="blob b4" />
      <span className="waves" />
      <span className="grain" />
    </div>
  );
}

function useReducedMotion() {
  const [on, setOn] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const m = matchMedia('(prefers-reduced-motion: reduce)');
    const f = () => setOn(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return on;
}
