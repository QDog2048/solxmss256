/**
 * Dot mini-visualizations (2D canvas) for the benefits, the scenarios and the FAQ. Each one illustrates a
 * real mechanism and they all share the same grammar:
 *  - a centered "scene" of the same size (same height, same optical center) whatever the frame;
 *  - only three dot sizes: off (1.3 px, 30%), on (2.2 px, 90%), signal (2.8 px, acid);
 *  - acid only marks the post-quantum key, the current leaf or funds that move.
 * The animation only runs while the canvas is on screen; with reduced motion, a single telling frame.
 */
import { useEffect, useRef } from "react";

export type VizKind = "converge" | "hash" | "stake" | "memory" | "leak" | "quantum" | "lost" | "scope";

const WHITE = "242,244,248";
const ACID = "204,250,0";
type G = CanvasRenderingContext2D;
interface Stage {
  w: number;
  h: number;
  cx: number;
  cy: number;
  sw: number;
  sh: number;
  x0: number;
  y0: number;
}

const OFF = { r: 1.3, a: 0.3 };
const ON = { r: 2.2, a: 0.9 };
const SIG = 2.8;

function dot(g: G, x: number, y: number, r: number, rgb: string, a: number) {
  if (a <= 0.01) return;
  g.fillStyle = `rgba(${rgb},${a})`;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}
function ring(g: G, x: number, y: number, r: number, rgb: string, a: number, w = 1.5) {
  if (a <= 0.01) return;
  g.strokeStyle = `rgba(${rgb},${a})`;
  g.lineWidth = w;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.stroke();
}
function glow(g: G, x: number, y: number, r: number, rgb: string, a: number) {
  if (a <= 0.01) return;
  const gr = g.createRadialGradient(x, y, 0, x, y, r);
  gr.addColorStop(0, `rgba(${rgb},${a})`);
  gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
}
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const ease = (u: number) => 1 - Math.pow(1 - clamp(u), 3);
const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
/** evenly spaced points along a quadratic Bezier curve */
function along(ax: number, ay: number, bx: number, by: number, qx: number, qy: number, gap: number) {
  const approx = Math.hypot(bx - ax, by - ay) * 1.08;
  const n = Math.max(2, Math.round(approx / gap));
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    pts.push([u * u * ax + 2 * u * t * qx + t * t * bx, u * u * ay + 2 * u * t * qy + t * t * by]);
  }
  return pts;
}

/**
 * Two-signature gate (benefit 1 and the "wallet key stolen" scenario).
 * Left track: wallet signature (white). Right track: post-quantum signature (acid).
 * Below the gate: the vault funds (grid). They only leave once both signatures have arrived.
 */
function gate(g: G, s: Stage, t: number, opts: { pq: boolean }) {
  const { cx, cy, sw, sh } = s;
  const gy = cy - sh * 0.16;
  const R = Math.max(9, Math.min(13, sh * 0.1));
  const left = along(cx - sw / 2, gy - sh * 0.3, cx - R - 6, gy, cx - sw * 0.2, gy + sh * 0.06, 11);
  const right = along(cx + sw / 2, gy - sh * 0.3, cx + R + 6, gy, cx + sw * 0.2, gy + sh * 0.06, 11);
  for (const [x, y] of left) dot(g, x, y, 1.4, WHITE, 0.4);
  for (const [x, y] of right) dot(g, x, y, 1.4, opts.pq ? ACID : WHITE, opts.pq ? 0.4 : 0.2);
  const T = 4.2;
  const c = t % T;
  // packet = head + 5 trailing dots, along the track
  const packet = (pts: [number, number][], start: number, rgb: string) => {
    const u = clamp((c - start) / 1.0);
    if (u <= 0 || u >= 1) return;
    const head = ease(u) * (pts.length - 1);
    for (let k = 0; k < 6; k++) {
      const i = Math.round(head) - k;
      if (i < 0) break;
      const [x, y] = pts[i]!;
      dot(g, x, y, SIG - k * 0.32, rgb, 1 - k * 0.16);
    }
  };
  packet(left, 0.2, WHITE);
  if (opts.pq) packet(right, 0.55, ACID);
  const wIn = c > 1.2;
  const pIn = opts.pq && c > 1.55;
  const open = wIn && pIn && c < 3.7;
  // funds: 5x3 grid below the gate; when the gate opens, one column drops (withdrawal)
  const fx = cx - 2 * 10;
  const fy = cy + sh * 0.2;
  for (let i = 0; i < 15; i++) {
    const col = i % 5;
    const row = Math.floor(i / 5);
    let y = fy + row * 10;
    let a = ON.a;
    if (open && col === 2) {
      const u = ease((c - 1.75) / 1.2);
      y += u * sh * 0.24;
      a = ON.a * (1 - clamp((c - 2.6) / 0.6));
    }
    dot(g, fx + col * 10, y, 1.9, open && col === 2 ? ACID : WHITE, a);
  }
  // gate: closed ring; open = acid disc and halo
  if (open) {
    glow(g, cx, gy, R * 3, ACID, 0.28);
    dot(g, cx, gy, R * 0.62, ACID, 1);
  } else {
    // rejection: the ring flashes white when only one signature arrives
    const refused = wIn && !opts.pq && c < 2.1;
    ring(g, cx, gy, R * 0.62, WHITE, refused ? 1 : 0.75, refused ? 2 : 1.5);
  }
  // indicators: one notch per received signature
  dot(g, cx - 7, gy + R + 9, 2, WHITE, wIn ? 0.95 : 0.25);
  dot(g, cx + 7, gy + R + 9, 2, ACID, pIn ? 1 : 0.22);
}

function stageOf(w: number, h: number, maxW: number, maxH: number): Stage {
  const sw = Math.min(w - 32, maxW);
  const sh = Math.min(h - 24, maxH);
  return { w, h, cx: w / 2, cy: h / 2, sw, sh, x0: (w - sw) / 2, y0: (h - sh) / 2 };
}

const DRAW: Record<VizKind, (g: G, s: Stage, t: number) => void> = {
  converge: (g, s, t) => gate(g, s, t, { pq: true }),
  leak: (g, s, t) => gate(g, s, t, { pq: false }),
  hash: (g, s, t) => {
    // 12x6 bits of a digest: each new message refreshes the bits from left to right
    const cols = 12;
    const rows = 6;
    const gap = Math.min(16, s.sw / (cols - 1));
    const gx = s.cx - ((cols - 1) * gap) / 2;
    const gy = s.cy - ((rows - 1) * gap) / 2;
    const T = 2.4;
    const msg = Math.floor(t / T);
    const front = ((t % T) / 1.3) * (cols + 2) - 1;
    for (let c = 0; c < cols; c++)
      for (let r = 0; r < rows; r++) {
        const m = c < front ? msg : msg - 1;
        const on = hash(m * 997 + c * 31 + r * 7) > 0.5;
        const fresh = Math.abs(c - front) < 1;
        if (on) dot(g, gx + c * gap, gy + r * gap, ON.r, fresh ? ACID : WHITE, fresh ? 1 : ON.a);
        else dot(g, gx + c * gap, gy + r * gap, OFF.r, WHITE, OFF.a);
      }
  },
  stake: (g, s, t) => {
    // 8 stake slots: 4 delegated whose stack grows (rewards, acid), 4 free
    const slots = 8;
    const gap = Math.min(26, s.sw / (slots - 1));
    const x0 = s.cx - ((slots - 1) * gap) / 2;
    const base = s.cy + s.sh * 0.42;
    const heights = [6, 8, 5, 7, 0, 0, 0, 0];
    const step = Math.min(9, (s.sh * 0.84) / 10);
    for (let k = 0; k < slots; k++) {
      const x = x0 + k * gap;
      const hgt = heights[k]!;
      if (!hgt) {
        ring(g, x, base, 3, WHITE, 0.32, 1.2);
        continue;
      }
      const grow = Math.floor((t * 0.7 + k * 0.37) % 3);
      for (let j = 0; j < hgt + grow; j++) {
        const reward = j >= hgt;
        dot(g, x, base - j * step, reward ? 2.4 : ON.r, reward ? ACID : WHITE, reward ? 0.95 : ON.a);
      }
    }
  },
  memory: (g, s, t) => {
    // the phrase (24 dots) in memory, surrounded by the 15 min countdown; at zero, everything is cleared
    const R = Math.min(s.sh / 2, 52);
    const T = 7;
    const c = t % T;
    const left = clamp(1 - c / 5.4);
    const n = 48;
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
      const lit = i / n < left;
      dot(g, s.cx + Math.cos(a) * R, s.cy + Math.sin(a) * R, lit ? 1.8 : OFF.r, WHITE, lit ? 0.85 : 0.22);
    }
    if (left > 0) {
      const a = -Math.PI / 2 + left * Math.PI * 2;
      dot(g, s.cx + Math.cos(a) * R, s.cy + Math.sin(a) * R, SIG, ACID, 1);
    }
    const fade = c > 5.4 ? clamp(1 - (c - 5.4) / 0.5) : clamp(c / 0.5);
    const gs = Math.min(11, (R * 1.25) / 5);
    for (let i = 0; i < 24; i++) {
      const x = s.cx + ((i % 6) - 2.5) * gs;
      const y = s.cy + (Math.floor(i / 6) - 1.5) * gs;
      dot(g, x, y, 1.9, WHITE, 0.12 + 0.8 * fade);
    }
  },
  quantum: (g, s, t) => {
    // left: the Ed25519 curve breaks; right: the hash tree stays whole, its leaf signs
    const half = s.sw / 2;
    const lx = s.cx - half / 2;
    const rx = s.cx + half / 2;
    const R = Math.min(half * 0.36, s.sh * 0.4);
    const T = 4.8;
    const c = t % T;
    const burst = ease((c - 1.1) / 0.9) * (1 - clamp((c - 3.9) / 0.7));
    for (let i = 0; i < 44; i++) {
      const a = (i / 44) * Math.PI * 2;
      // stylized Edwards curve (x² + y² = 1 + d·x²y²): rounded square
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const k = 1 / Math.pow(Math.pow(Math.abs(ca), 3) + Math.pow(Math.abs(sa), 3), 1 / 3);
      const x = lx + ca * k * R;
      const y = s.cy + sa * k * R;
      const jx = (hash(i * 3.1) - 0.5) * half * 0.55 * burst;
      const jy = (hash(i * 7.7) - 0.5) * s.sh * 0.5 * burst + burst * burst * 14;
      dot(g, x + jx, y + jy, burst > 0.05 ? 1.6 : 1.9, WHITE, 0.85 - burst * 0.55);
    }
    // divider
    for (let y = s.y0 + 4; y < s.y0 + s.sh; y += 8) dot(g, s.cx, y, 0.9, WHITE, 0.2);
    // tree: root, 2, 4, 8 leaves; dotted edges
    const levels = 4;
    const top = s.cy - R * 1.05;
    const span = R * 2.3;
    const node = (l: number, i: number): [number, number] => [rx + ((i + 0.5) / 2 ** l - 0.5) * span, top + (l / (levels - 1)) * R * 2.1];
    for (let l = 1; l < levels; l++)
      for (let i = 0; i < 2 ** l; i++) {
        const [x1, y1] = node(l, i);
        const [x0, y0] = node(l - 1, i >> 1);
        for (const [x, y] of along(x0, y0, x1, y1, (x0 + x1) / 2, (y0 + y1) / 2, 7).slice(1, -1)) dot(g, x, y, 0.9, WHITE, 0.35);
      }
    const cur = 2;
    for (let l = 0; l < levels; l++)
      for (let i = 0; i < 2 ** l; i++) {
        const [x, y] = node(l, i);
        const leaf = l === levels - 1;
        if (leaf && i < cur) ring(g, x, y, 2.2, WHITE, 0.45, 1);
        else if (leaf && i === cur) {
          glow(g, x, y, 12, ACID, 0.22 + 0.12 * Math.sin(t * 4));
          dot(g, x, y, SIG, ACID, 1);
        } else dot(g, x, y, ON.r, WHITE, ON.a);
      }
  },
  lost: (g, s, t) => {
    // the key tree fades out dot by dot; the vault (ring + funds) stays closed, with no way out
    const R = Math.min(s.sh / 2 + 4, 74);
    const T = 6.5;
    const c = t % T;
    const fade = clamp((c - 0.6) / 3.4);
    const back = clamp((c - 5.6) / 0.8);
    const levels = 4;
    for (let l = 0; l < levels; l++) {
      const n = 2 ** (l + 3);
      const r = R * (0.42 + (0.58 * (l + 1)) / levels);
      for (let i = 0; i < n; i++) {
        const a = -Math.PI / 2 + ((i + 0.5) / n) * Math.PI * 2;
        const gone = hash(l * 41 + i) < fade && back < hash(l * 13 + i * 3);
        const leaf = l === levels - 1;
        dot(g, s.cx + Math.cos(a) * r, s.cy + Math.sin(a) * r, gone ? OFF.r : leaf ? ON.r : 1.7, WHITE, gone ? 0.14 : leaf ? ON.a : 0.6);
      }
    }
    ring(g, s.cx, s.cy, R * 0.3, WHITE, 0.8, 1.5);
    for (let i = 0; i < 9; i++) dot(g, s.cx + ((i % 3) - 1) * 7, s.cy + (Math.floor(i / 3) - 1) * 7, 1.6, WHITE, 0.9);
  },
  scope: (g, s, t) => {
    // what the vault protects: the inner perimeter (2 signatures); outside, Solana and the wallet
    const R = Math.min(s.sw, s.sh) / 2 - 6;
    const inner = R * 0.42;
    const n = 64;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + t * 0.05;
      dot(g, s.cx + Math.cos(a) * R, s.cy + Math.sin(a) * R, 1, WHITE, 0.3);
    }
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      dot(g, s.cx + Math.cos(a) * inner, s.cy + Math.sin(a) * inner, 1.7, WHITE, 0.85);
    }
    for (let i = 0; i < 9; i++) dot(g, s.cx + ((i % 3) - 1) * 9, s.cy + (Math.floor(i / 3) - 1) * 9, 1.9, WHITE, 0.9);
    // both keys on the inner perimeter
    dot(g, s.cx - inner, s.cy, SIG, WHITE, 1);
    dot(g, s.cx + inner, s.cy, SIG, ACID, 1);
    // outside: validators and wallet, dots drifting slowly between the two circles
    for (let i = 0; i < 22; i++) {
      const a = hash(i * 9.1) * Math.PI * 2 + t * (0.04 + hash(i) * 0.05);
      const r = inner + 14 + hash(i * 5.3) * (R - inner - 24);
      dot(g, s.cx + Math.cos(a) * r, s.cy + Math.sin(a) * r, 1.5, WHITE, 0.5);
    }
  },
};

/** scene box per visual: benefits (144 px frame) and scenarios (16/10) */
const BOX: Record<VizKind, [number, number]> = {
  converge: [236, 112],
  hash: [236, 112],
  stake: [236, 112],
  memory: [236, 112],
  leak: [340, 184],
  quantum: [340, 184],
  lost: [340, 184],
  scope: [300, 300],
};
/** still frame (reduced motion): the moment that tells the story */
const STILL: Record<VizKind, number> = { converge: 2.2, leak: 1.5, hash: 0.9, stake: 1.4, memory: 2.4, quantum: 2.6, lost: 3.6, scope: 0 };

export default function DotViz({ kind, label }: { kind: VizKind; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext("2d");
    if (!g) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let visible = false;
    const t0 = performance.now();
    let st: Stage = stageOf(0, 0, 0, 0);
    const size = () => {
      const r = c.getBoundingClientRect();
      const dpr = Math.min(2, devicePixelRatio || 1);
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      st = stageOf(r.width, r.height, BOX[kind][0], BOX[kind][1]);
    };
    const frame = (now: number) => {
      g.clearRect(0, 0, st.w, st.h);
      DRAW[kind](g, st, reduce ? STILL[kind] : (now - t0) / 1000);
      if (visible && !reduce && !document.hidden) raf = requestAnimationFrame(frame);
    };
    size();
    frame(performance.now());
    const ro = new ResizeObserver(() => {
      size();
      frame(performance.now());
    });
    ro.observe(c);
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      cancelAnimationFrame(raf);
      if (visible && !reduce) raf = requestAnimationFrame(frame);
    });
    io.observe(c);
    const vis = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && visible && !reduce) raf = requestAnimationFrame(frame);
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", vis);
    };
  }, [kind]);
  return <canvas ref={ref} role="img" aria-label={label} className="block size-full" />;
}
