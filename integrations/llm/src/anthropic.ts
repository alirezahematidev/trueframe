import Anthropic from '@anthropic-ai/sdk';
import { PixelForgeError } from '@pixelforge/shared-types';
import type { LlmProvider, LlmRequest, LlmTurn, Message, Part, Usage } from './provider.ts';

type Beta = Anthropic.Beta.Messages.BetaMessageParam;

/** USD per million tokens, input and output. Unknown models count at the highest price here. */
const PRICES: Record<string, [number, number]> = {
  'claude-opus-5-6': [4, 20], 'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25], 'claude-sonnet-5-6': [2, 10], 'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5], 'claude-fable-5-2': [8, 40], 'claude-fable-5-1': [10, 50],
};
/** Cached input is counted at the full input price, so the estimate errs on the high side. */
export function priceOf(model: string, u: Usage): number {
  const [i, o] = PRICES[model] ?? [10, 50];
  const input = u.inputTokens + u.cacheReadTokens + 1.25 * u.cacheWriteTokens;
  const long = model === 'claude-haiku-5-5' && input > 100_000 ? 5 : 1;
  return (long * (input * i + u.outputTokens * o)) / 1e6;
}

export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
  readonly #client: Anthropic;
  /** Without a key, the SDK looks for the credentials of `ant auth login`. */
  constructor(o: { apiKey?: string | undefined; baseURL?: string | undefined } = {}) {
    this.#client = new Anthropic({ ...(o.apiKey ? { apiKey: o.apiKey } : {}), ...(o.baseURL ? { baseURL: o.baseURL } : {}) });
  }

  async turn(r: LlmRequest): Promise<LlmTurn> {
    for (let attempt = 1; ; attempt++) {
      try { return await this.#once(r); } catch (e) {
        if (r.signal?.aborted) throw new PixelForgeError('llm_cancelled', 'The model call was cancelled');
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new PixelForgeError('llm_unauthorized', `Anthropic refused the credentials: ${e.message}`, 'Sign in with `ant auth login`, or save an API key in the settings.');
        // The SDK already retries refused and overloaded requests.
        if (e instanceof Anthropic.RateLimitError) throw new PixelForgeError('llm_rate_limited', e.message, 'Try again later.');
        if (e instanceof Anthropic.APIConnectionError || !(e instanceof Anthropic.APIError)) {
          // A stream that broke off, or tool input that never became valid JSON: worth one more try.
          if (attempt < 2) continue;
          throw new PixelForgeError('llm_unreachable', `No usable answer from Anthropic: ${(e as Error).message}`, 'If no credentials are set up, sign in with `ant auth login` or save an API key in the settings.');
        }
        throw new PixelForgeError('llm_error', `Anthropic answered ${e.status}: ${e.message}`);
      }
    }
  }

  async #once(r: LlmRequest): Promise<LlmTurn> {
    const m = await this.#client.beta.messages.stream({
      model: r.model, max_tokens: 64_000, output_config: { effort: r.effort }, system: r.system, messages: r.messages.map(toApi), cache_control: { type: 'ephemeral' },
      // A declined request is answered by another model instead of ending the run.
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      ...(r.tools.length ? { tools: r.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.Messages.BetaTool.InputSchema, eager_input_streaming: true })) } : {}),
    }, { ...(r.signal ? { signal: r.signal } : {}) }).finalMessage();
    const usage: Usage = { inputTokens: m.usage.input_tokens, outputTokens: m.usage.output_tokens, cacheReadTokens: m.usage.cache_read_input_tokens ?? 0, cacheWriteTokens: m.usage.cache_creation_input_tokens ?? 0 };
    const stop = ({ end_turn: 'end', stop_sequence: 'end', tool_use: 'tools', pause_turn: 'paused', max_tokens: 'truncated', refusal: 'refused' } as Record<string, LlmTurn['stop']>)[m.stop_reason ?? ''] ?? 'invalid';
    return {
      raw: m.content, stop, model: m.model, usage, costUsd: priceOf(m.model, usage),
      detail: stop === 'refused' ? (m.stop_details && 'explanation' in m.stop_details ? m.stop_details.explanation : null) ?? 'declined' : stop === 'invalid' ? String(m.stop_reason) : null,
      text: m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n'),
      calls: stop === 'tools' ? m.content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : [])) : [],
    };
  }
}

function toApi(m: Message): Beta {
  if (m.role === 'assistant') return { role: 'assistant', content: m.raw as Extract<Beta['content'], unknown[]> };
  const simple = (p: Extract<Part, { type: 'text' | 'image' }>) => (p.type === 'text' ? { type: 'text' as const, text: p.text } : { type: 'image' as const, source: { type: 'base64' as const, media_type: p.mime, data: p.data } });
  return { role: 'user', content: m.content.map((p) => (p.type === 'tool_result' ? { type: 'tool_result' as const, tool_use_id: p.callId, is_error: p.isError, content: p.content.map(simple) } : simple(p))) };
}
