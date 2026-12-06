/**
 * App background (like Jupiter, but with our particles): a grid of
 * dots across the whole screen, brighter at the top center and fading toward the edges. Each dot has its own
 * intensity (fixed seed), like the tree particles. The background is still; during a signature, a wave
 * of acid dots spreads from the center (and a ring when the transaction is sent), then everything settles.
 * Reduced motion: nothing moves. 2D canvas, drawn once per resize outside a signature.
 */
import { useEffect, useRef } from "react";

const GAP = 22;
const FG: [number, number, number] = [236, 238, 242];
const ACID: [number, number, number] = [204, 255, 0];

/** Fixed noise per dot (same pattern on every visit). */
function hash(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

export function DotField({
  signing,
  burn,
}: {
  signing: boolean;
  burn: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ signing, burnAt: -1, start: 0 });

  useEffect(() => {
    live.current.signing = signing;
    if (signing) live.current.start = performance.now();
  }, [signing]);
  useEffect(() => {
    if (burn > 0) live.current.burnAt = performance.now();
  }, [burn]);

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    let w = 0,
      h = 0,
      raf = 0;

    const draw = (now: number) => {
      const { signing: s, burnAt, start } = live.current;
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2,
        cy = h * 0.5; // the glow behind the card (opaque), so the text at the top stays over subtle dots
      const reach = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));
      const wave = s && !reduced ? ((now - start) / 1000) * 520 : -1; // px/s
      const ring = burnAt > 0 && !reduced ? ((now - burnAt) / 1000) * 900 : -1;
      for (let gy = 0; gy * GAP < h + GAP; gy++) {
        for (let gx = 0; gx * GAP < w + GAP; gx++) {
          const x = gx * GAP + GAP / 2,
            y = gy * GAP + GAP / 2;
          const d = Math.hypot(x - cx, (y - cy) * 1.25);
          // Jupiter-style mask: bright at the top center, almost nothing at the edges
          const mask = Math.max(0, 1 - d / (reach * 0.78));
          const n = hash(gx, gy);
          let a = (0.1 + 0.4 * mask * mask) * (0.55 + 0.45 * n);
          let col = FG;
          let r = 1 + 0.4 * n;
          if (wave >= 0) {
            const band = Math.abs(d - (wave % (reach + 300)));
            if (band < 70) {
              const k = 1 - band / 70;
              a = Math.max(a, 0.55 * k * (0.4 + 0.6 * n));
              col = ACID;
              r += 0.5 * k;
            }
          }
          if (ring >= 0 && ring < reach + 200) {
            const band = Math.abs(d - ring);
            if (band < 40) {
              const k = 1 - band / 40;
              a = Math.max(a, 0.85 * k);
              col = ACID;
              r += 0.8 * k;
            }
          }
          if (a < 0.015) continue;
          ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const animating =
        (wave >= 0 || (ring >= 0 && ring < reach + 200)) && !document.hidden;
      if (!animating && burnAt > 0 && ring >= reach + 200)
        live.current.burnAt = -1;
      raf = animating ? requestAnimationFrame(draw) : 0;
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cancelAnimationFrame(raf);
      raf = 0;
      kick();
    };
    resize();
    window.addEventListener("resize", resize);
    // restart drawing when the signature starts or the ring goes out
    const t = setInterval(() => {
      const { signing: s, burnAt } = live.current;
      if ((s || burnAt > 0) && !raf) kick();
      if (!s && !raf && live.current.start) {
        live.current.start = 0;
        kick(); // last draw at rest
      }
    }, 150);
    return () => {
      window.removeEventListener("resize", resize);
      clearInterval(t);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <div className="pointer-events-none fixed inset-0 -z-10" aria-hidden>
      <canvas ref={ref} className="absolute inset-0" />
      {/* soft glow at the top, like the Jupiter halo */}
      <div className="absolute inset-x-0 top-0 h-[60vh] bg-[radial-gradient(ellipse_50%_60%_at_50%_0%,color-mix(in_oklab,var(--foreground)_5%,transparent),transparent_70%)]" />
    </div>
  );
}
