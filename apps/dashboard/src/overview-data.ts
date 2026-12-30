import type { AgentCheck, AgentView } from '@trueframe/agent-workflows';
import type { OpenProject } from '@trueframe/api';
import { createContext, use } from 'react';

import type { Loaded } from './api.ts';
import { useNow, type Pictures } from './ui.tsx';

export interface RunRow {
  runId: string;
  /** What an agent does over MCP. `null` for a workflow that Trueframe runs itself. */
  agent: (Pick<AgentView, 'title' | 'client' | 'done' | 'connected' | 'states'> & { now: string | null }) | null;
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
  /** The one everything happens in. Nothing until someone chose it. */
  project: OpenProject | null;
  /** Those that were open before, the latest first. */
  projects: OpenProject[];
  designs: { id: string; fileKey: string; nodeId: string | null; name: string; openedAt: string }[];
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
  /** States that were compared one by one, inside of a workflow. */
  checks: {
    runId: string;
    nodeId: string;
    kind: AgentCheck['kind'];
    name: string;
    of: string | null;
    result: AgentCheck['result'];
    pictures: Pictures | null;
    at: string;
  }[];
  /** Those that have Trueframe open in this project. */
  agents: { id: string; client: string | null }[];
  sessions: { id: string; status: string; meta: { goal?: string }; createdAt: string; updatedAt: string }[];
}
/** What several pages and the navigation show. Loaded once and kept up to date by the frame around them. */
export const Shared = createContext<Pick<Loaded<Overview>, 'data' | 'error' | 'reload'>>({
  data: undefined,
  error: undefined,
  reload: () => undefined,
});
export const useOverview = () => use(Shared);
/** For pages, which are only shown while a project is open. */
export const useProject = (): OpenProject => use(Shared).data!.project!;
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
/** The way of an agent from a link to a checked change. */
export const AGENT_STAGES = ['understand', 'locate', 'change', 'check', 'done'];

/** After this long without a sign, an agent more likely waits than works. */
const QUIET_MS = 5 * 60_000;
export type Mood = 'working' | 'idle' | 'done' | 'ended';
/** Whether an agent is at work, as far as that can be seen from outside. */
export function moodOf(a: { done: boolean; connected: boolean; now: unknown }, updatedAt: string, now: number): Mood {
  if (a.done) return 'done';
  if (!a.connected) return 'ended';
  const calling = Array.isArray(a.now) ? a.now.length > 0 : !!a.now;
  return calling || now - Date.parse(updatedAt) < QUIET_MS ? 'working' : 'idle';
}
/** Says for each workflow whether something happens in it right now. */
export function useIsLive(): (r: RunRow) => boolean {
  const now = useNow();
  return (r) => (r.agent ? moodOf(r.agent, r.updatedAt, now) === 'working' : r.status === 'running' && !r.interrupted);
}
/** An agent as people call it, from the name it gives itself. */
export const clientName = (c: string | null): string =>
  !c
    ? 'The agent'
    : /^[a-z0-9]+([-_][a-z0-9]+)*$/.test(c)
      ? c
          .split(/[-_]/)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ')
      : c;
/** What the checks of an agent say in a word, as a state and its label. Nothing was checked: `null`. */
export function verdictOf(states: AgentView['states']): [value: string, label: string] | null {
  const n = (r: string) => states.filter((s) => s.result === r).length;
  const good = states.filter((s) => s.result === 'matches' && !s.stale).length;
  if (states.every((s) => !s.result)) return null;
  if (n('differs')) return ['differs', states.length === 1 ? 'differs' : `${n('differs')} of ${states.length} differ`];
  if (n('look')) return ['look', states.length === 1 ? 'to look at' : `${n('look')} to look at`];
  if (good === states.length) return ['matches', 'matches'];
  return ['incomplete', states.length === 1 ? 'changed since' : `${good} of ${states.length} match`];
}
