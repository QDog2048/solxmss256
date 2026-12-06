/**
 * Particle field shapes on the scanner page (desktop only): the XMSS tree to the right of the first screen,
 * in the same place as on the home page (same fallback image `field-tree-d.webp`), then a reaction to the result:
 * - scan in progress: the two beams rise toward the root, the tree spins faster (measuring);
 * - exposed key (F, B): the tree breaks apart into dust (the key is out in the open);
 * - hidden key (A): the particles fold into a seed (only a hash is public);
 * - SafeVaultQ vault: the tree and the two signatures meeting (the mechanism that protects it);
 * - no key or "depends": very dim dust.
 * The particles never pass under text meant to be read: the text is in the left column, and the dust (the only
 * shape covering the whole screen) stays dimmed (contrast measured).
 */
import { setField, type FieldTarget } from "../field/store.ts";
import type { ScanResult } from "../../../../scan/src/types.ts";

const SPOT = { x: 2.55, y: -0.12, scale: 1.1, tilt: 0.72 } as const;
type T = Partial<FieldTarget>;

export const FIELD_IDLE: T = { shape: 3, ...SPOT, dim: 1, sign: 0, spin: 0.035, leaf: 5 };
const SCANNING: T = { shape: 3, ...SPOT, dim: 1, sign: 1, spin: 0.3 };
const EXPOSED: T = { shape: 0, x: 0, y: 0, scale: 1, dim: 0.5, sign: 0, spin: 0.035 };
const HIDDEN: T = { shape: 2, ...SPOT, scale: 1.25, dim: 1, sign: 0, spin: 0.035 };
const PROTECTED: T = { shape: 3, ...SPOT, dim: 1, sign: 1, spin: 0.035 };
const NONE: T = { shape: 0, x: 0, y: 0, scale: 1, dim: 0.3, sign: 0, spin: 0.035 };

export function fieldFor(state: "idle" | "scanning" | "error" | ScanResult) {
  if (state === "idle" || state === "error") return setField(FIELD_IDLE);
  if (state === "scanning") return setField(SCANNING);
  if (state.exposure === "protected") return setField(PROTECTED);
  if (state.exposure === "exposed") return setField(EXPOSED);
  if (state.exposure === "hidden") return setField(HIDDEN);
  return setField(NONE);
}
