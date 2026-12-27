import type { LlmProvider, LlmRequest, Message, Part, Usage } from '@pixelforge/llm';
import { PixelForgeError } from '@pixelforge/shared-types';
import { z } from 'zod';

export type ToolOutput = string | Extract<Part, { type: 'text' | 'image' }>[];
export interface AgentTool { name: string; description: string; schema: z.ZodType; run(input: unknown): Promise<ToolOutput> | ToolOutput }
/** Keeps the input type of `run` in step with its schema. */
export const agentTool = <T extends z.ZodType>(name: string, description: string, schema: T, run: (input: z.infer<T>) => Promise<ToolOutput> | ToolOutput): AgentTool => ({ name, description, schema, run: run as AgentTool['run'] });

/** Shared by all agents of a run, so that together they stay under one limit. */
export class Budget {
  readonly limitUsd: number;
  spentUsd = 0;
  readonly usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  constructor(limitUsd: number, spentUsd = 0) { this.limitUsd = limitUsd; this.spentUsd = spentUsd; }
  add(u: Usage, usd: number): void { for (const k of Object.keys(u) as (keyof Usage)[]) this.usage[k] += u[k]; this.spentUsd += usd; }
  get exhausted(): boolean { return this.spentUsd >= this.limitUsd; }
}

export type AgentEvent =
  | { type: 'turn'; model: string; usage: Usage; costUsd: number; spentUsd: number; stop: string }
  | { type: 'tool'; name: string; input: unknown; ok: boolean; error?: string };
export interface AgentResult { text: string; turns: number; stop: 'done' | 'turn-limit' | 'budget' | 'refused' | 'truncated' | 'cancelled'; detail: string | null }

export interface AgentInput extends Pick<LlmRequest, 'model' | 'effort' | 'system'> {
  provider: LlmProvider;
  content: Part[];
  tools: AgentTool[];
  budget: Budget;
  maxTurns: number;
  onEvent?: (e: AgentEvent) => void;
  cancelled?: () => boolean;
}

/** One agent working with tools until it is done or a limit is reached. */
export async function runAgent(o: AgentInput): Promise<AgentResult> {
  const messages: Message[] = [{ role: 'user', content: o.content }];
  const tools = o.tools.map((t) => { const { $schema: _, ...inputSchema } = z.toJSONSchema(t.schema) as Record<string, unknown>; return { name: t.name, description: t.description, inputSchema }; });
  const end = (stop: AgentResult['stop'], turns: number, text = '', detail: string | null = null): AgentResult => ({ text, turns, stop, detail });
  let invalid = 0;
  for (let n = 1; n <= o.maxTurns; n++) {
    if (o.cancelled?.()) return end('cancelled', n - 1);
    if (o.budget.exhausted) return end('budget', n - 1, '', `$${o.budget.spentUsd.toFixed(2)} of $${o.budget.limitUsd.toFixed(2)} spent`);
    const t = await o.provider.turn({ model: o.model, effort: o.effort, system: o.system, tools, messages });
    o.budget.add(t.usage, t.costUsd);
    o.onEvent?.({ type: 'turn', model: t.model, usage: t.usage, costUsd: t.costUsd, spentUsd: o.budget.spentUsd, stop: t.stop });
    if (t.stop === 'refused') return end('refused', n, t.text, t.detail);
    if (t.stop === 'truncated') return end('truncated', n, t.text);
    // An unusable answer is dropped, not kept in the conversation.
    if (t.stop === 'invalid') { if (++invalid > 1) throw new PixelForgeError('llm_error', `The model stopped unexpectedly: ${t.detail}`); continue; }
    messages.push({ role: 'assistant', raw: t.raw });
    if (t.stop === 'paused') continue;
    if (t.stop === 'end') return end('done', n, t.text);
    const results: Part[] = [];
    for (const call of t.calls) {
      const tool = o.tools.find((x) => x.name === call.name);
      let output: ToolOutput;
      let error: string | undefined;
      try {
        if (!tool) throw new Error(`There is no tool ${call.name}`);
        const input = tool.schema.safeParse(call.input);
        if (!input.success) throw new Error(`Invalid input: ${z.prettifyError(input.error)}`);
        output = await tool.run(input.data);
      } catch (e) { error = (e as Error).message; output = error; }
      o.onEvent?.({ type: 'tool', name: call.name, input: call.input, ok: error === undefined, ...(error ? { error } : {}) });
      results.push({ type: 'tool_result', callId: call.id, isError: error !== undefined, content: typeof output === 'string' ? [{ type: 'text', text: output }] : output });
    }
    messages.push({ role: 'user', content: results });
  }
  return end('turn-limit', o.maxTurns);
}
