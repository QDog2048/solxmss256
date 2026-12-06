/**
 * The recovery phrase lives in MEMORY only: never written
 * to disk, never sent. Cleared by "Lock", when the tab
 * closes, and after 15 minutes of inactivity.
 */
import { useSyncExternalStore } from "react";
import { isValidMnemonic, seedFromMnemonic } from "@qv/sdk";

export const IDLE_LOCK_MS = 15 * 60_000;
let seed: Uint8Array | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let deadline: number | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function arm() {
  clearTimeout(timer);
  if (seed) {
    timer = setTimeout(lock, IDLE_LOCK_MS);
    deadline = Date.now() + IDLE_LOCK_MS;
  } else deadline = null;
  emit();
}
export function unlock(mnemonic: string): boolean {
  if (!isValidMnemonic(mnemonic)) return false;
  lock();
  seed = seedFromMnemonic(mnemonic);
  arm();
  return true;
}
export function lock() {
  seed?.fill(0);
  seed = null;
  deadline = null;
  clearTimeout(timer);
  emit();
}
/** Any user action postpones the auto-lock. */
export function touch() {
  arm();
}
export function currentSeed(): Uint8Array | null {
  return seed;
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", lock);
  for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, touch, { passive: true });
}
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export function useUnlocked(): boolean {
  return useSyncExternalStore(subscribe, () => seed !== null, () => false);
}
/** Time (epoch ms) of the auto-lock, or null if the phrase is not entered. Updated on every activity. */
export function useLockDeadline(): number | null {
  return useSyncExternalStore(subscribe, () => deadline, () => null);
}
