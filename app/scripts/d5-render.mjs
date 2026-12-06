// Still renders of the d5 scene (/d5/render bench): fallback images for reduced motion and missing WebGL,
// one per section shape and per format, plus the Open Graph image. Output: public/d5/*.webp and og.png.
// Also: SVG favicon, 32 px PNG and apple-touch-icon (180) drawn from the logo, and the manifest.
//   node scripts/d5-render.mjs [--icons]   (--icons: icons only, without the browser)
import { chromium } from "playwright";
import sharp from "sharp";
import { writeFileSync } from "node:fs";

// ---- icons, from the same drawing as src/variants/d5/logo.ts (single-stroke Q + keyhole, monochrome)
const INK = "#f2f4f7";
const BG = "#060709";
const mark = `<g fill="none"><path d="M11.8 19.8A7.8 7.8 0 1 1 11.801 19.8L20 19.8" stroke="${INK}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="11.8" cy="11" r="1.9" fill="${INK}"/><path d="M10.75 12L10.2 15.4H13.4L12.85 12Z" fill="${INK}"/></g>`;
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="3" fill="${BG}"/><g transform="translate(4 4)">${mark}</g></svg>`;
// apple-touch-icon: full frame (iOS rounds it itself), wider margin
const touch = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="${BG}"/><g transform="translate(6 6)">${mark}</g></svg>`;
writeFileSync("public/d5/favicon.svg", favicon);
await sharp(Buffer.from(favicon), { density: 384 }).resize(32, 32).png().toFile("public/d5/favicon-32.png");
await sharp(Buffer.from(touch), { density: 1200 }).resize(180, 180).png().toFile("public/d5/apple-touch-icon.png");
await sharp(Buffer.from(touch), { density: 1200 }).resize(512, 512).png().toFile("public/d5/icon-512.png");
writeFileSync(
  "public/d5/site.webmanifest",
  JSON.stringify(
    {
      name: "SafeVaultQ",
      short_name: "SafeVaultQ",
      start_url: "/",
      display: "standalone",
      background_color: BG,
      theme_color: BG,
      icons: [
        { src: "/d5/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
        { src: "/d5/icon-512.png", sizes: "512x512", type: "image/png" },
      ],
    },
    null,
    2,
  ) + "\n",
);
console.log("ok icons");
if (process.argv.includes("--icons")) process.exit(0);

const BASE = process.env.SHOT_BASE ?? "http://127.0.0.1:4401";
const shots = [
  // name, scene parameters, format
  ["field-tree-d", { shape: 3, x: 2.55, y: -0.12, scale: 1.1, tilt: 0.72, leaf: 5 }, "d"],
  ["field-tree-m", { shape: 3, x: 0, y: -1.62, scale: 1.02, tilt: 0.72, leaf: 5 }, "m"],
  ["field-words-d", { shape: 1, x: 2.1, scale: 0.78 }, "d"],
  ["field-words-m", { shape: 1, x: 0, y: -1.25, scale: 1 }, "m"],
  ["field-dust-d", { shape: 0, dim: 0.55 }, "d"],
  ["field-dust-m", { shape: 0, dim: 0.45 }, "m"],
  ["field-sign-d", { shape: 3, x: -2.75, scale: 1.1, tilt: 0.55, sign: 1, leaf: 5 }, "d"],
  ["field-sign-m", { shape: 3, x: 0, y: 1.45, scale: 0.95, tilt: 0.55, sign: 1, leaf: 5 }, "m"],
  ["og", { shape: 3, x: 0, y: 0, scale: 1.08, tilt: 0.62, sign: 1, leaf: 5 }, "og"],
  // thumbnails for the app (empty state)
  ["field-seed-d", { shape: 2, scale: 1.6 }, "d"],
];
const SIZE = { d: [1440, 900], m: [390, 844], og: [1200, 630] };
const b = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
for (const [name, params, fmt] of shots) {
  const [w, h] = SIZE[fmt];
  const p = await b.newPage({ viewport: { width: w, height: h } });
  const q = new URLSearchParams(Object.entries({ ...params, mobile: fmt === "m" ? 1 : 0 }).map(([k, v]) => [k, String(v)]));
  await p.goto(`${BASE}/d5/render?${q}`, { waitUntil: "networkidle" });
  await p.waitForFunction(() => window.__d5ready, null, { timeout: 30000 });
  await p.waitForTimeout(400);
  const png = await p.screenshot();
  if (fmt === "og") await sharp(png).png({ compressionLevel: 9 }).toFile("public/d5/og.png");
  else await sharp(png).webp({ quality: 78 }).toFile(`public/d5/${name}.webp`);
  console.log("ok", name);
  await p.close();
}
await b.close();
