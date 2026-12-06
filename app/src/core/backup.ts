/** Backup check: re-enter randomly chosen words. */
import { newMnemonic, WORDLIST } from "@qv/sdk";

export { newMnemonic, WORDLIST };
export const QUIZ_WORDS = 3;

function randomInt(n: number): number {
  const a = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  do crypto.getRandomValues(a);
  while (a[0]! >= limit);
  return a[0]! % n;
}
/** Distinct sorted positions (0-23), chosen with the CSPRNG. */
export function quizPositions(count = QUIZ_WORDS, total = 24): number[] {
  const s = new Set<number>();
  while (s.size < count) s.add(randomInt(total));
  return [...s].sort((a, b) => a - b);
}
export function checkQuiz(mnemonic: string, answers: Record<number, string>): boolean {
  const words = mnemonic.trim().split(/\s+/);
  return Object.entries(answers).every(([i, w]) => words[Number(i)] === w.trim().toLowerCase());
}
/** Input suggestions: only words from the BIP39 list. */
export function suggest(prefix: string, limit = 6): string[] {
  const p = prefix.trim().toLowerCase();
  return p ? WORDLIST.filter((w) => w.startsWith(p)).slice(0, limit) : [];
}
