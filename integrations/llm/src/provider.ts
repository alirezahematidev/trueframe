/** What any model service must offer. Conversations are append-only: earlier turns are sent back as they were. */
export type Part =
  | { type: 'text'; text: string }
  | { type: 'image'; mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string }
  | { type: 'tool_result'; callId: string; content: (Extract<Part, { type: 'text' | 'image' }>)[]; isError: boolean };
export type Message = { role: 'user'; content: Part[] } | { role: 'assistant'; /** The provider's own form of its answer. */ raw: unknown };

export interface LlmRequest {
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  system: string;
  tools: { name: string; description: string; inputSchema: Record<string, unknown> }[];
  messages: Message[];
  signal?: AbortSignal | undefined;
}
export interface Usage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export interface LlmTurn {
  raw: unknown;
  text: string;
  /** Inputs are as the model wrote them: check them before use. */
  calls: { id: string; name: string; input: unknown }[];
  /** Tools may only be run on `tools`. */
  stop: 'end' | 'tools' | 'paused' | 'truncated' | 'refused' | 'invalid';
  detail: string | null;
  /** The model that answered, which may be a fallback. */
  model: string;
  usage: Usage;
  /** Never an underestimate for models with a known price. */
  costUsd: number;
}
export interface LlmProvider { readonly name: string; turn(r: LlmRequest): Promise<LlmTurn> }
