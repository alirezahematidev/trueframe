import type { Readable } from 'node:stream';

/**
 * Whole lines, as bytes: a character may arrive in two parts. Only "\n" ends one. Node's readline also ends them at U+2028,
 * which JSON may hold as it is and Figma puts into every text with a line broken by Shift+Enter.
 */
export function lines(from: Readable, on: (line: Buffer) => void): void {
  let rest: Buffer[] = [];
  from.on('data', (d: Buffer) => {
    let start = 0;
    for (let i = d.indexOf(10); i >= 0; i = d.indexOf(10, start)) { on(Buffer.concat([...rest, d.subarray(start, i)])); rest = []; start = i + 1; }
    if (start < d.length) rest.push(d.subarray(start));
  });
}
