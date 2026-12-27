# Benchmarks

`pnpm bench` generates code for 12 designs, renders it, and compares it with a reference.
A 13th case compares one page with a phone and a tablet frame. Images, reports and code go
to `results/`. `node benchmarks/run.ts --save` makes the result the new baseline, and
`tests/benchmarks.test.ts` fails if a case gets worse than its baseline.

The cases: nested auto layout, mixed typography, rotation, gradients, masks, nested
components, variable aliases, image cropping, right-to-left text, shadows and blur,
overlapping layers and icons.

**What this proves.** The references are pages written by hand from the same numbers as
the design, and drawn by the same browser. So the benchmarks catch mistakes in reading a
design and writing CSS. They do not show how close a page gets to Figma's own drawing,
which smooths text differently, and a near-zero difference here does not promise one there.

`pnpm bench:performance` measures a design of 50,001 layers. On an Apple silicon laptop:

| Step | Time |
| --- | --- |
| Read a 27 MB design | 524 ms |
| First 200 layers | 17.5 ms |
| One layer in detail | 0.1 ms |
| Search all text | 6.9 ms |
| Compare two 2880 × 1800 screenshots | 460 ms |
