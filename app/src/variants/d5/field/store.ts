/**
 * Target state of the field, driven from outside (ScrollTrigger on the home page, real vault state in the app).
 * The scene reads these values every frame and eases toward them: no React render per frame.
 */
import type { ShapeId } from "./shapes.ts";

export interface FieldTarget {
  shape: ShapeId;
  /** horizontal and vertical offset of the center, in scene units */
  x: number;
  y: number;
  scale: number;
  /** global opacity (0-1): the matter is dimmed when text passes over it */
  dim: number;
  /** tree tilt (radians) and its own rotation speed (rad/s) */
  tilt: number;
  spin: number;
  /** current leaf: leaves with a lower index are burned */
  leaf: number;
  /** 0-1: the two signature beams toward the root */
  sign: number;
}

export const target: FieldTarget = { shape: 3, x: 0, y: 0, scale: 1, dim: 1, tilt: 0.95, spin: 0.035, leaf: 0, sign: 0 };

const listeners = new Set<() => void>();
export function setField(p: Partial<FieldTarget>) {
  Object.assign(target, p);
  listeners.forEach((l) => l());
}
export function onField(l: () => void) {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/** Requests the "leaf burns" animation: the current leaf lights up, then goes out. */
let burnSeq = 0;
export function burnLeaf() {
  burnSeq++;
  listeners.forEach((l) => l());
}
export const burnCount = () => burnSeq;
