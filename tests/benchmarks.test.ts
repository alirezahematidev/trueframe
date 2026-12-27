import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { cases } from '../benchmarks/cases.ts';
import { runBenchmarks } from '../benchmarks/run.ts';

const baseline = JSON.parse(readFileSync(new URL('../benchmarks/baseline.json', import.meta.url), 'utf8')) as Record<string, { verdict: string; visiblePercent: number }>;

test('generated code still matches every benchmark design, and none got worse', async () => {
  const r = await runBenchmarks();
  expect(r.results.map((x) => x.name)).toEqual(cases.map((c) => c.name).sort());
  for (const x of r.results) {
    expect.soft({ name: x.name, verdict: x.verdict, wrong: x.wrongProperties }).toEqual({ name: x.name, verdict: baseline[x.name]!.verdict, wrong: [] });
    // Small changes come from the platform's text and edge smoothing.
    expect.soft(x.visiblePercent, x.name).toBeLessThanOrEqual(baseline[x.name]!.visiblePercent + 0.1);
  }
  expect(r.responsive).toMatchObject({ verified: true, sideways: [] });
}, 120_000);
