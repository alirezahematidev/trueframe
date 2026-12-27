import { createContext, use } from 'react';

import type { Loaded } from './api.ts';
import type { Pictures } from './ui.tsx';

export interface RunRow {
  runId: string;
  status: string;
  stage: string;
  interrupted: boolean;
  verdict: string | null;
  visibleDifferencePercent: number | null;
  reportId: string | null;
  pictures: Pictures | null;
  component: string | null;
  designName: string | null;
  project: string;
  design: string;
  pending: number;
  createdAt: string;
  updatedAt: string;
  error: string | null;
}
export interface Overview {
  designs: { id: string; fileKey: string; nodeId: string | null; name: string; openedAt: string }[];
  projects: { root: string; name: string | null; framework: string | null; seenAt: string }[];
  runs: RunRow[];
  tests: {
    reportId: string;
    createdAt: string;
    designId: string;
    nodeId: string;
    name?: string;
    verdict: string;
    pictures: Pictures | null;
  }[];
  sessions: { id: string; status: string; meta: { goal?: string }; createdAt: string; updatedAt: string }[];
}
/** What several pages and the navigation show. Loaded once and kept up to date by the frame around them. */
export const Shared = createContext<Pick<Loaded<Overview>, 'data' | 'error' | 'reload'>>({
  data: undefined,
  error: undefined,
  reload: () => undefined,
});
export const useOverview = () => use(Shared);
export const STAGES = [
  'understand',
  'extract',
  'analyze',
  'plan',
  'implement',
  'execute',
  'validate',
  'correct',
  'report',
];
