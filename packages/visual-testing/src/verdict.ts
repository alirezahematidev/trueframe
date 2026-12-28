import type { ImageReport } from '@pixelforge/shared-types';
import type { Classification, Finding } from './classify.ts';

/** Limits for passing. Each one is judged by itself; there is no combined score. */
export interface Criteria {
  /** Percent of pixels that visibly differ (Delta E above the comparison threshold). */
  maxVisibleDifferencePercent: number;
  minSsim: number;
  minEdgeSimilarity: number;
  minGeometryAccuracy: number;
  minTypographyAccuracy: number;
  minAssetAccuracy: number;
  maxHighSeverityFindings: number;
  /**
   * Properties known to be wrong and visibly so, of any size. Whole-image metrics barely
   * notice a small title in the wrong colour; this does.
   */
  maxConfirmedFindings: number;
}
export const isConfirmed = (f: Finding) => f.category !== 'unexplained' && f.visiblePercent !== 0 && f.confidence >= 0.7;
export const DEFAULT_CRITERIA: Criteria = {
  maxVisibleDifferencePercent: 1, minSsim: 0.98, minEdgeSimilarity: 0.95, minGeometryAccuracy: 0.98, minTypographyAccuracy: 0.98, minAssetAccuracy: 1, maxHighSeverityFindings: 0, maxConfirmedFindings: 0,
};
export interface Criterion { name: keyof Criteria; value: number | null; limit: number; passed: boolean | null }
export interface Verdict {
  /** `inconclusive`: nothing failed, but something could not be measured. */
  status: 'pass' | 'fail' | 'inconclusive';
  criteria: Criterion[];
}

export function judge(image: ImageReport, c: Classification, limits: Partial<Criteria> = {}): Verdict {
  const l = { ...DEFAULT_CRITERIA, ...limits };
  // With every pixel left out there is nothing to judge by.
  const pixels = image.exact.totalPixels > 0;
  const values: Record<keyof Criteria, number | null> = {
    maxVisibleDifferencePercent: pixels ? image.color.overThresholdPercent : null,
    minSsim: pixels ? image.ssim : null,
    minEdgeSimilarity: pixels ? image.edges.similarity : null,
    minGeometryAccuracy: c.geometry.value,
    minTypographyAccuracy: c.typography.none ? 1 : c.typography.value,
    // A frame without assets has nothing to get wrong.
    minAssetAccuracy: c.assets.value ?? 1,
    maxHighSeverityFindings: c.findings.filter((f) => f.severity === 'high').length,
    maxConfirmedFindings: c.findings.filter(isConfirmed).length,
  };
  const criteria = (Object.keys(values) as (keyof Criteria)[]).map((name): Criterion => {
    const value = values[name];
    const limit = l[name];
    return { name, value, limit, passed: value === null ? null : name.startsWith('max') ? value <= limit : value >= limit };
  });
  const status = criteria.some((x) => x.passed === false) ? 'fail' : criteria.some((x) => x.passed === null) ? 'inconclusive' : 'pass';
  return { status, criteria };
}

export interface IterationSummary {
  verdict: Verdict['status'];
  visibleDifferencePercent: number;
  meanAbsoluteError: number;
  ssim: number;
  edgeSimilarity: number;
  geometryAccuracy: number | null;
  typographyAccuracy: number | null;
  /** Visible difference of each node's region, to notice one that got worse. */
  regions: Record<string, number>;
  findings: string[];
}
const keyOf = (f: Finding) => `${f.nodeId ?? f.selector ?? 'page'}|${f.category}|${f.property}`;

export function summarize(image: ImageReport, c: Classification, v: Verdict): IterationSummary {
  return {
    verdict: v.status, visibleDifferencePercent: image.color.overThresholdPercent, meanAbsoluteError: image.exact.meanAbsoluteError, ssim: image.ssim, edgeSimilarity: image.edges.similarity,
    geometryAccuracy: c.geometry.value, typographyAccuracy: c.typography.value,
    regions: Object.fromEntries(image.regions.map((r) => [r.id, Math.round(r.overThresholdPercent * 100) / 100])),
    findings: c.findings.filter((f) => f.category !== 'unexplained').map(keyOf),
  };
}

export interface Progress {
  outcome: 'improved' | 'regressed' | 'mixed' | 'unchanged';
  resolved: string[];
  introduced: string[];
  worseRegions: { nodeId: string; from: number; to: number }[];
  metrics: Record<string, { from: number | null; to: number | null; better: boolean | null }>;
}

/** What changed since the previous iteration. A fix that breaks something else is `mixed`. */
export function compareIterations(a: IterationSummary, b: IterationSummary): Progress {
  const higherIsBetter = { visibleDifferencePercent: false, meanAbsoluteError: false, ssim: true, edgeSimilarity: true, geometryAccuracy: true, typographyAccuracy: true } as const;
  const noise = { visibleDifferencePercent: 0.01, meanAbsoluteError: 0.005, ssim: 0.0002, edgeSimilarity: 0.0005, geometryAccuracy: 1e-6, typographyAccuracy: 1e-6 } as const;
  const metrics: Progress['metrics'] = {};
  for (const k of Object.keys(higherIsBetter) as (keyof typeof higherIsBetter)[]) {
    const [from, to] = [a[k], b[k]];
    const d = from === null || to === null ? 0 : to - from;
    metrics[k] = { from, to, better: Math.abs(d) <= noise[k] ? null : d > 0 === higherIsBetter[k] };
  }
  const resolved = a.findings.filter((f) => !b.findings.includes(f));
  const introduced = b.findings.filter((f) => !a.findings.includes(f));
  const worseRegions = Object.entries(b.regions).flatMap(([nodeId, to]) => {
    const from = a.regions[nodeId];
    return from !== undefined && to > from + 1 ? [{ nodeId, from, to }] : [];
  });
  const m = Object.values(metrics);
  const better = resolved.length > 0 || m.some((x) => x.better === true);
  const worse = introduced.length > 0 || worseRegions.length > 0 || m.some((x) => x.better === false);
  return { outcome: better && worse ? 'mixed' : better ? 'improved' : worse ? 'regressed' : 'unchanged', resolved, introduced, worseRegions, metrics };
}
