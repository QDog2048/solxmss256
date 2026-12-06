/**
 * Shapes of the d5 particle field. One point cloud takes four shapes:
 * - DUST: particles at rest (the scattered tree);
 * - WORDS: the 24 words of a phrase, as points;
 * - SEED: the seed (dense ball);
 * - TREE: the XMSS Merkle tree in radial layout: root at the center, 8 levels,
 *           256 leaves on the outer circle (248 regular + 8 reserve, after a gap).
 * Each point keeps a role in the tree (edge, leaf, reserve, root, beam).
 */
export const SHAPE = { dust: 0, words: 1, seed: 2, tree: 3 } as const;
export type ShapeId = (typeof SHAPE)[keyof typeof SHAPE];

export const KIND = { dust: 0, edge: 1, leaf: 2, reserve: 3, root: 4, streamWallet: 5, streamPq: 6 } as const;

const LEVELS = 8;
const LEAVES = 256;
const RESERVE_FROM = 248;
const GAP = 4; // empty slots before the reserve and before leaf 0
export const TREE_R = 2.3;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Angle of a leaf: clockwise from the top, gap centered at the top before leaf 0. */
export function leafAngle(i: number): number {
  const total = LEAVES + 2 * GAP;
  const slot = GAP / 2 + i + (i >= RESERVE_FROM ? GAP : 0);
  return Math.PI / 2 - ((slot + 0.5) / total) * Math.PI * 2;
}
const levelRadius = (l: number) => TREE_R * Math.pow(l / LEVELS, 0.9);
function nodeAngle(l: number, j: number) {
  const span = 2 ** (LEVELS - l);
  return (leafAngle(j * span) + leafAngle(j * span + span - 1)) / 2;
}

interface Seg {
  kind: "arc" | "radial";
  r0: number;
  r1: number;
  a0: number;
  a1: number;
  len: number;
  first: number;
  span: number;
}

export interface FieldData {
  count: number;
  pTree: Float32Array;
  pWords: Float32Array;
  pSeed: Float32Array;
  pDust: Float32Array;
  aKind: Float32Array;
  aLeaf: Float32Array;
  aSpan: Float32Array;
  aRand: Float32Array;
  aT: Float32Array;
}

/** Samples the 24 words drawn in monospace on a 2D canvas. */
function sampleWords(words: string[], cols: number, rand: () => number, worldW: number): Float32Array[] | null {
  if (typeof document === "undefined") return null;
  const rows = Math.ceil(words.length / cols);
  const cw = 330;
  const ch = 84;
  const c = document.createElement("canvas");
  c.width = cols * cw;
  c.height = rows * ch;
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  g.fillStyle = "#fff";
  g.textBaseline = "middle";
  words.forEach((w, i) => {
    const x = (i % cols) * cw + 14;
    const y = Math.floor(i / cols) * ch + ch / 2;
    g.font = '400 30px "Azeret Mono Variable", monospace';
    g.globalAlpha = 0.55;
    g.fillText(String(i + 1).padStart(2, "0"), x, y);
    g.globalAlpha = 1;
    g.font = '500 44px "Azeret Mono Variable", monospace';
    g.fillText(w, x + 62, y);
  });
  const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
  const xs: number[] = [];
  const ys: number[] = [];
  const as: number[] = [];
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2) {
      const a = data[(y * width + x) * 4 + 3]!;
      if (a > 110) {
        xs.push(x);
        ys.push(y);
        as.push(a / 255);
      }
    }
  if (!xs.length) return null;
  const worldH = (worldW * height) / width;
  return [
    Float32Array.from(xs, (x) => (x / width - 0.5) * worldW),
    Float32Array.from(ys, (y) => -(y / height - 0.5) * worldH),
    Float32Array.from(as),
  ];
}

/** Illustration words (BIP39 list), never a real phrase. */
export const DEMO_WORDS = [
  "orbit", "velvet", "canyon", "ladder", "quantum", "mirror", "harvest", "silent",
  "copper", "glimpse", "anchor", "ritual", "meadow", "fossil", "zebra", "lobster",
  "pulse", "garden", "echo", "sunset", "violin", "crater", "nephew", "tunnel",
];

export function buildField(count: number, opts: { mobile: boolean; words?: string[] }): FieldData {
  const rand = rng(0x51a7e);
  const N = count;
  const pTree = new Float32Array(N * 3);
  const pWords = new Float32Array(N * 3);
  const pSeed = new Float32Array(N * 3);
  const pDust = new Float32Array(N * 3);
  const aKind = new Float32Array(N);
  const aLeaf = new Float32Array(N).fill(-1);
  const aSpan = new Float32Array(N);
  const aRand = new Float32Array(N);
  const aT = new Float32Array(N);
  for (let i = 0; i < N; i++) aRand[i] = rand();

  // ---------------------------------------------------------------- tree
  const segs: Seg[] = [];
  for (let l = 1; l <= LEVELS; l++) {
    for (let j = 0; j < 2 ** l; j++) {
      const span = 2 ** (LEVELS - l);
      const first = j * span;
      const pa = nodeAngle(l - 1, j >> 1);
      const ca = nodeAngle(l, j);
      const r0 = levelRadius(l - 1);
      const r1 = levelRadius(l);
      if (l > 1) segs.push({ kind: "arc", r0, r1: r0, a0: pa, a1: ca, len: Math.abs(ca - pa) * r0, first, span });
      segs.push({ kind: "radial", r0, r1, a0: ca, a1: ca, len: r1 - r0, first, span });
    }
  }
  const leafCount = LEAVES;
  const rootCount = 28;
  const streamCount = Math.round(N * 0.05);
  const dustCount = Math.round(N * 0.2);
  const edgeBudget = N - leafCount - rootCount - 2 * streamCount - dustCount;
  const totalLen = segs.reduce((s, x) => s + x.len, 0);
  let k = 0;
  const put = (arr: Float32Array, i: number, x: number, y: number, z: number) => {
    arr[i * 3] = x;
    arr[i * 3 + 1] = y;
    arr[i * 3 + 2] = z;
  };
  let carry = 0;
  for (const s of segs) {
    const exact = (s.len / totalLen) * edgeBudget + carry;
    const n = Math.floor(exact);
    carry = exact - n;
    for (let q = 0; q < n && k < N; q++, k++) {
      const t = (q + rand()) / Math.max(1, n);
      const a = s.a0 + (s.a1 - s.a0) * t;
      const r = s.r0 + (s.r1 - s.r0) * t;
      put(pTree, k, Math.cos(a) * r, Math.sin(a) * r, (rand() - 0.5) * 0.02);
      aKind[k] = KIND.edge;
      aLeaf[k] = s.first;
      aSpan[k] = s.span;
    }
  }
  const leafR = TREE_R + 0.09;
  for (let i = 0; i < leafCount && k < N; i++, k++) {
    const a = leafAngle(i);
    put(pTree, k, Math.cos(a) * leafR, Math.sin(a) * leafR, 0);
    aKind[k] = i >= RESERVE_FROM ? KIND.reserve : KIND.leaf;
    aLeaf[k] = i;
    aSpan[k] = 1;
  }
  for (let i = 0; i < rootCount && k < N; i++, k++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * 0.06;
    put(pTree, k, Math.cos(a) * r, Math.sin(a) * r, 0);
    aKind[k] = KIND.root;
    aSpan[k] = 256;
    aLeaf[k] = 0;
  }
  // two beams (wallet signature top left, post-quantum signature bottom right) that
  // join the root. They start just outside the leaf circle, diagonally: never far enough to
  // pass under the text placed next to the tree (hero, final call).
  const sx0 = TREE_R * 0.96;
  const sy0 = TREE_R * 0.92;
  for (let side = 0; side < 2; side++) {
    const sx = side === 0 ? -sx0 : sx0;
    const sy = side === 0 ? sy0 : -sy0;
    const cx = sx * 0.5;
    const cy = -sy * 0.12;
    for (let i = 0; i < streamCount && k < N; i++, k++) {
      const t = i / streamCount;
      const u = 1 - t;
      const x = u * u * sx + 2 * u * t * cx;
      const y = u * u * sy + 2 * u * t * cy;
      const j = (1 - t) * 0.04;
      put(pTree, k, x + (rand() - 0.5) * j, y + (rand() - 0.5) * j, u * 0.5);
      aKind[k] = side === 0 ? KIND.streamWallet : KIND.streamPq;
      aT[k] = t;
    }
  }
  // dust: halo around the tree
  for (; k < N; k++) {
    const a = rand() * Math.PI * 2;
    const r = TREE_R * (1.12 + Math.pow(rand(), 1.6) * 0.75);
    put(pTree, k, Math.cos(a) * r, Math.sin(a) * r, (rand() - 0.5) * 0.5);
    aKind[k] = KIND.dust;
  }

  // ---------------------------------------------------------------- seed and dust
  for (let i = 0; i < N; i++) {
    const u = rand() * 2 - 1;
    const th = rand() * Math.PI * 2;
    const s = Math.sqrt(1 - u * u);
    const r = 0.42 * Math.cbrt(rand());
    put(pSeed, i, s * Math.cos(th) * r, s * Math.sin(th) * r, u * r);
    const tx = pTree[i * 3]!;
    const ty = pTree[i * 3 + 1]!;
    const d = Math.hypot(tx, ty) || 0.01;
    const spread = 1.7 + rand() * 2.6;
    const dx = (tx / d) * Math.max(d, 0.4) * spread;
    const dy = (ty / d) * Math.max(d, 0.4) * spread * 0.62;
    put(pDust, i, dx + (rand() - 0.5) * 1.4, dy + (rand() - 0.5) * 1.0, -2.6 + rand() * 3.4);
  }

  // ---------------------------------------------------------------- words
  const words = opts.words ?? DEMO_WORDS;
  const sampled = sampleWords(words, opts.mobile ? 3 : 4, rand, opts.mobile ? 3.5 : 7.0);
  if (sampled) {
    const [xs, ys] = sampled;
    const n = xs!.length;
    for (let i = 0; i < N; i++) {
      const c = Math.floor(rand() * n);
      put(pWords, i, xs![c]! + (rand() - 0.5) * 0.008, ys![c]! + (rand() - 0.5) * 0.008, (rand() - 0.5) * 0.04);
    }
  } else pWords.set(pSeed);

  return { count: N, pTree, pWords, pSeed, pDust, aKind, aLeaf, aSpan, aRand, aT };
}
