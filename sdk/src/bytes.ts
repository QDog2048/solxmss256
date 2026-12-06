/** Small binary helpers, all little-endian (the program's format). */
export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
const U64_MAX = (1n << 64n) - 1n;
export function u8(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xff) throw new RangeError(`u8 out of range: ${n}`);
  return Uint8Array.of(n);
}
export function u16le(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) throw new RangeError(`u16 out of range: ${n}`);
  return Uint8Array.of(n & 0xff, n >> 8);
}
export function u32le(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError(`u32 out of range: ${n}`);
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}
export function u32be(n: number): Uint8Array {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError(`u32 out of range: ${n}`);
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, false);
  return b;
}
export function u64le(n: bigint): Uint8Array {
  if (typeof n !== "bigint" || n < 0n || n > U64_MAX) throw new RangeError(`u64 out of range: ${n}`);
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

/** Bounded reader: any read past the buffer throws. */
export class Reader {
  private o = 0;
  private readonly b: Uint8Array;
  constructor(b: Uint8Array) {
    this.b = b;
  }
  take(n: number): Uint8Array {
    if (n < 0 || this.o + n > this.b.length) throw new RangeError("read past end of data");
    const s = this.b.subarray(this.o, this.o + n);
    this.o += n;
    return s;
  }
  u8(): number {
    return this.take(1)[0]!;
  }
  u16(): number {
    const s = this.take(2);
    return s[0]! | (s[1]! << 8);
  }
  u32(): number {
    const s = this.take(4);
    return new DataView(s.buffer, s.byteOffset, 4).getUint32(0, true);
  }
  u64(): bigint {
    const s = this.take(8);
    return new DataView(s.buffer, s.byteOffset, 8).getBigUint64(0, true);
  }
  rest(): Uint8Array {
    return this.take(this.b.length - this.o);
  }
  get remaining(): number {
    return this.b.length - this.o;
  }
}
export function at(b: Uint8Array, off: number, len: number): Uint8Array {
  if (off < 0 || off + len > b.length) throw new RangeError("field outside account data");
  return b.subarray(off, off + len);
}
export const readU16 = (b: Uint8Array, off: number) => new Reader(at(b, off, 2)).u16();
export const readU32 = (b: Uint8Array, off: number) => new Reader(at(b, off, 4)).u32();
export const readU64 = (b: Uint8Array, off: number) => new Reader(at(b, off, 8)).u64();
export const equalBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
