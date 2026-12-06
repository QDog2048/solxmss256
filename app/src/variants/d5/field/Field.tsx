/**
 * d5 particle field: a single THREE.Points object, one shader, four shapes (shapes.ts).
 * Morphing between shapes happens in the shader (per-point blend, randomly staggered):
 * the CPU copies no array during the animation.
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { EffectComposer as EffectComposerImpl } from "postprocessing";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { AdditiveBlending, HalfFloatType, type Points, type ShaderMaterial } from "three";
import { Bloom, EffectComposer } from "@react-three/postprocessing";
import { buildField, type FieldData, type ShapeId } from "./shapes.ts";
import { burnCount, onField, target } from "./store.ts";

const vertex = /* glsl */ `
attribute vec3 pTree; attribute vec3 pWords; attribute vec3 pSeed; attribute vec3 pDust;
attribute float aKind; attribute float aLeaf; attribute float aSpan; attribute float aRand; attribute float aT;
uniform float uFrom, uTo, uMix, uTime, uTilt, uSpin, uLeaf, uBurn, uSign, uPx, uDim, uLeafScale;
varying vec3 vColor; varying float vAlpha; varying float vRing; varying float vSoft;
const vec3 ACID = vec3(0.80, 1.0, 0.18);
const vec3 WHITE = vec3(0.93, 0.95, 1.0);

vec3 treePos() {
  vec3 p = pTree;
  if (aKind < 4.5) {
    float c = cos(uSpin), s = sin(uSpin);
    p.xy = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
    float ct = cos(uTilt), st = sin(uTilt);
    p = vec3(p.x, p.y * ct - p.z * st, p.y * st + p.z * ct);
  }
  return p;
}
vec3 shapePos(float i) {
  if (i < 0.5) return pDust;
  if (i < 1.5) return pWords;
  if (i < 2.5) return pSeed;
  return treePos();
}
// off-tree style: x = alpha, y = size
vec2 plain(float i) {
  if (i < 0.5) return vec2(0.42, 2.3);
  if (i < 1.5) return vec2(0.85, 2.0);
  if (i < 2.5) return vec2(0.42, 2.4);
  return vec2(0.0);
}
void treeStyle(out vec3 col, out float a, out float size, out float ring, out float soft) {
  col = WHITE; ring = 0.0; soft = 1.2;
  float burnedSub = step(aLeaf + aSpan, uLeaf + 0.5);
  if (aKind < 0.5) { a = 0.3; size = 2.2; }
  else if (aKind < 1.5) { a = mix(0.8, 0.16, burnedSub); size = 2.5; }
  else if (aKind < 3.5) {
    float isRes = step(2.5, aKind);
    float cur = 1.0 - step(0.5, abs(aLeaf - uLeaf));
    float burned = step(aLeaf + 0.5, uLeaf);
    a = mix(1.0, 0.3, burned); size = mix(6.4, 3.2, burned); soft = mix(1.6, 1.2, burned);
    ring = isRes; if (isRes > 0.5) { a = 0.9; size = 8.5; }
    if (cur > 0.5 && isRes < 0.5) {
      float pulse = 0.5 + 0.5 * sin(uTime * 4.0);
      // burn: white flash, then fade out
      float flash = smoothstep(0.0, 0.25, uBurn) * (1.0 - smoothstep(0.35, 1.0, uBurn));
      col = mix(ACID, vec3(1.0), flash);
      a = mix(1.0, 0.24, smoothstep(0.6, 1.0, uBurn));
      // uLeafScale: the next leaf grows on small trees (mobile dashboard), wider pulse
      size = mix((16.0 + pulse * 5.0 * uLeafScale) * uLeafScale + flash * 20.0, 3.2, smoothstep(0.6, 1.0, uBurn));
      soft = 2.2;
    }
  } else if (aKind < 4.5) { a = 1.0; size = 4.5 + uSign * 8.0; soft = 2.0; col = mix(WHITE, ACID, uSign * 0.6); }
  else {
    float head = fract(aT - uTime * 0.55);
    float pulse = smoothstep(0.82, 1.0, head) + 0.25;
    a = uSign * pulse * smoothstep(0.0, 0.45, aT); size = 3.0 + pulse * 2.4;
    col = aKind > 5.5 ? ACID : WHITE;
  }
}
void main() {
  float m = clamp(uMix * 1.5 - aRand * 0.5, 0.0, 1.0);
  m = m * m * (3.0 - 2.0 * m);
  vec3 p = mix(shapePos(uFrom), shapePos(uTo), m);
  p.z += sin(m * 3.14159) * (aRand - 0.5) * 1.6;
  float dustW = (uFrom < 0.5 ? 1.0 - m : 0.0) + (uTo < 0.5 ? m : 0.0);
  float amp = mix(0.010, 0.07, dustW);
  p.x += sin(uTime * 0.5 + aRand * 61.0) * amp;
  p.y += cos(uTime * 0.43 + aRand * 37.0) * amp;

  vec3 tc; float ta, ts, tr, tsoft;
  treeStyle(tc, ta, ts, tr, tsoft);
  vec2 pf = plain(uFrom), pt = plain(uTo);
  float fT = step(2.5, uFrom), tT = step(2.5, uTo);
  float aF = mix(pf.x, ta, fT), aTo = mix(pt.x, ta, tT);
  float sF = mix(pf.y, ts, fT), sTo = mix(pt.y, ts, tT);
  vColor = mix(mix(WHITE, tc, fT), mix(WHITE, tc, tT), m);
  vRing = mix(tr * fT, tr * tT, m);
  vSoft = mix(mix(1.2, tsoft, fT), mix(1.2, tsoft, tT), m);
  vAlpha = mix(aF, aTo, m) * uDim * (0.8 + 0.2 * sin(uTime * 0.9 + aRand * 20.0));

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = mix(sF, sTo, m) * uPx * (10.0 / -mv.z);
}`;

const fragment = /* glsl */ `
varying vec3 vColor; varying float vAlpha; varying float vRing; varying float vSoft;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float disc = pow(1.0 - smoothstep(0.0, 0.5, d), vSoft);
  float ring = 1.0 - smoothstep(0.0, 0.07, abs(d - 0.36));
  float a = mix(disc, ring, vRing) * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor, a);
}`;

function Particles({ data, intro, still, leafScale, onReady }: { data: FieldData; intro: ShapeId; still: boolean; leafScale: number; onReady?: () => void }) {
  const ref = useRef<Points>(null);
  const mat = useRef<ShaderMaterial>(null);
  const { size, viewport, invalidate } = useThree();
  const uniforms = useMemo(
    () => ({
      uFrom: { value: still ? target.shape : intro },
      uTo: { value: target.shape },
      uMix: { value: still ? 1 : 0 },
      uTime: { value: 0 },
      uTilt: { value: target.tilt },
      uSpin: { value: 0 },
      uLeaf: { value: target.leaf },
      uLeafScale: { value: leafScale },
      uBurn: { value: 0 },
      uSign: { value: target.sign },
      uPx: { value: 1 },
      uDim: { value: target.dim },
    }),
    [],
  );
  const s = useRef({ leaf: target.leaf, burn: burnCount(), burning: false, frames: 0, px: 0, py: 0, pxS: 0, pyS: 0, spin: 0 });
  useEffect(() => {
    if (!still) {
      const mv = (e: PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        s.current.px = e.clientX / window.innerWidth - 0.5;
        s.current.py = e.clientY / window.innerHeight - 0.5;
      };
      window.addEventListener("pointermove", mv, { passive: true });
      return () => window.removeEventListener("pointermove", mv);
    }
    return onField(() => invalidate());
  }, [still, invalidate]);

  useFrame((_, rawDt) => {
    // R3F copies the uniforms object when the material is created: write into the material's own
    const u = (mat.current?.uniforms ?? uniforms) as typeof uniforms;
    const st = s.current;
    const dt = Math.min(rawDt, 0.05);
    const k = (rate: number) => (still ? 1 : 1 - Math.exp(-rate * dt));
    if (!still) u.uTime.value += dt;
    // shape
    if (u.uMix.value >= 1 && target.shape !== u.uTo.value) {
      u.uFrom.value = u.uTo.value;
      u.uTo.value = target.shape;
      u.uMix.value = still ? 1 : 0;
      if (still) u.uFrom.value = target.shape;
    }
    if (u.uMix.value < 1) u.uMix.value = Math.min(1, u.uMix.value + dt / 1.25);
    // leaf and burn
    // burn first, leaf change second: if both arrive in the same frame (scene paused
    // during the action, Actions tab on mobile), the new current leaf must not inherit the burn
    if (burnCount() !== st.burn) {
      st.burn = burnCount();
      st.burning = true;
      u.uBurn.value = still ? 1 : 0;
    }
    if (target.leaf !== st.leaf) {
      st.leaf = target.leaf;
      u.uLeaf.value = target.leaf;
      u.uBurn.value = 0;
      st.burning = false;
    }
    if (st.burning && u.uBurn.value < 1) u.uBurn.value = Math.min(1, u.uBurn.value + dt / 1.1);
    u.uSign.value += (target.sign - u.uSign.value) * k(4);
    // Nothing ever crosses a heading: toward a text section (dim < 1), the matter stays nearly off until
    // the shape change is three quarters done; it dims fast (k 20, ~50 ms) but lights back up slowly (k 3).
    const dimTo = target.dim < 1 && u.uMix.value < 0.75 ? Math.min(target.dim, 0.04) : target.dim;
    u.uDim.value += (dimTo - u.uDim.value) * k(dimTo < u.uDim.value ? 20 : 3);
    st.pxS += (st.px - st.pxS) * k(2.5);
    st.pyS += (st.py - st.pyS) * k(2.5);
    u.uTilt.value += (target.tilt + st.pyS * 0.16 - u.uTilt.value) * k(2.5);
    if (!still) st.spin += target.spin * dt;
    u.uSpin.value = st.spin + st.pxS * 0.25;
    u.uPx.value = Math.min(window.devicePixelRatio, still ? 2 : 1.5) * Math.max(0.62, Math.min(1.25, size.height / 900));
    const p = ref.current;
    if (p) {
      const fit = Math.min(1, viewport.width / 6.6);
      p.position.x += (target.x * fit - p.position.x) * k(2.6);
      p.position.y += (target.y - p.position.y) * k(2.6);
      const sc = target.scale * (viewport.width < 4 ? Math.max(0.55, viewport.width / 5.2) : 1);
      p.scale.setScalar(p.scale.x + (sc - p.scale.x) * k(2.6));
    }
    if (++st.frames === 3) onReady?.();
    if (still && (u.uMix.value < 1 || st.frames < 4)) invalidate();
  });

  return (
    <points ref={ref} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[data.pSeed, 3]} />
        <bufferAttribute attach="attributes-pTree" args={[data.pTree, 3]} />
        <bufferAttribute attach="attributes-pWords" args={[data.pWords, 3]} />
        <bufferAttribute attach="attributes-pSeed" args={[data.pSeed, 3]} />
        <bufferAttribute attach="attributes-pDust" args={[data.pDust, 3]} />
        <bufferAttribute attach="attributes-aKind" args={[data.aKind, 1]} />
        <bufferAttribute attach="attributes-aLeaf" args={[data.aLeaf, 1]} />
        <bufferAttribute attach="attributes-aSpan" args={[data.aSpan, 1]} />
        <bufferAttribute attach="attributes-aRand" args={[data.aRand, 1]} />
        <bufferAttribute attach="attributes-aT" args={[data.aT, 1]} />
      </bufferGeometry>
      <shaderMaterial
        ref={mat}
        vertexShader={vertex}
        fragmentShader={fragment}
        uniforms={uniforms}
        transparent
        depthWrite={false}
        depthTest={false}
        blending={AdditiveBlending}
      />
    </points>
  );
}

export interface FieldProps {
  /** number of points (twice as many on desktop as on mobile) */
  count: number;
  mobile: boolean;
  /** starting shape: the intro morphs from this shape to the target shape */
  intro?: ShapeId;
  /** no continuous animation: one frame per state change (reduced motion) */
  still?: boolean;
  /** rendering paused (off screen) */
  paused?: boolean;
  words?: string[];
  /** glow on bright areas only (desktop) */
  bloom?: boolean;
  /** size of the next leaf (1 = normal): larger on small trees */
  leafScale?: number;
  onReady?: () => void;
  className?: string;
}

/** scene background = --background in theme.css */
export const FIELD_BG = "#060709";

/** Dithering in the last pass: without it, the bloom halo on a near-black background shows banding rings (8-bit). */
function Dither({ composer }: { composer: RefObject<EffectComposerImpl | null> }) {
  const done = useRef(false);
  useFrame(() => {
    if (done.current || !composer.current) return;
    for (const p of composer.current.passes) {
      if ("dithering" in p) {
        (p as { dithering: boolean }).dithering = true;
        done.current = true;
      }
    }
  });
  return null;
}

export default function Field({ count, mobile, intro = 3, still = false, paused = false, words, bloom = !mobile, leafScale = 1, onReady, className }: FieldProps) {
  const [data, setData] = useState<FieldData | null>(null);
  const [hidden, setHidden] = useState(false);
  const composer = useRef<EffectComposerImpl>(null);
  useEffect(() => {
    let live = true;
    // the words are drawn with our font: wait for it before sampling
    const fonts = document.fonts?.load('500 44px "Azeret Mono Variable"').catch(() => null) ?? Promise.resolve();
    void fonts.then(() => live && setData(buildField(count, { mobile, words })));
    const vis = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", vis);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", vis);
    };
  }, [count, mobile, words]);
  if (!data) return null;
  const frameloop = paused || hidden ? "never" : still ? "demand" : "always";
  return (
    <Canvas
      className={className}
      frameloop={frameloop}
      dpr={mobile ? 1 : [1, 1.5]}
      camera={{ position: [0, 0, 10], fov: 35, near: 0.1, far: 50 }}
      gl={{ antialias: false, alpha: false, powerPreference: "high-performance", preserveDrawingBuffer: still }}
      style={{ position: "absolute", inset: 0 }}
    >
      <color attach="background" args={[FIELD_BG]} />
      <Particles data={data} intro={intro} still={still} leafScale={leafScale} onReady={onReady} />
      {bloom && (
        <EffectComposer ref={composer} multisampling={0} frameBufferType={HalfFloatType}>
          <Bloom mipmapBlur luminanceThreshold={0.35} luminanceSmoothing={0.2} intensity={1.15} radius={0.72} />
        </EffectComposer>
      )}
      {bloom && <Dither composer={composer} />}
    </Canvas>
  );
}
