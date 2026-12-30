import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

/** Reads single colours of a PNG with 8 bits for each of red, green, blue and maybe alpha. */
export function pixels(file: string): { width: number; height: number; at(x: number, y: number): number[] } {
  const png = readFileSync(file);
  const [width, height, of] = [png.readUInt32BE(16), png.readUInt32BE(20), { 2: 3, 6: 4 }[png[25]!]];
  if (!of || png[24] !== 8 || png[28] !== 0) throw new Error('Not a picture this can read');
  const parts: Buffer[] = [];
  for (let i = 8; i < png.length;) { const n = png.readUInt32BE(i); if (png.toString('latin1', i + 4, i + 8) === 'IDAT') parts.push(png.subarray(i + 8, i + 8 + n)); i += n + 12; }
  const raw = inflateSync(Buffer.concat(parts));
  const line = width * of;
  const out = Buffer.alloc(line * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (line + 1)]!;
    for (let x = 0; x < line; x++) {
      const [a, b, c] = [x >= of ? out[y * line + x - of]! : 0, y ? out[(y - 1) * line + x]! : 0, y && x >= of ? out[(y - 1) * line + x - of]! : 0];
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      out[y * line + x] = raw[y * (line + 1) + 1 + x]! + [0, a, b, (a + b) >> 1, paeth][filter]!;
    }
  }
  return { width, height, at: (x, y) => [...out.subarray(y * line + x * of, y * line + x * of + 3)] };
}
