import { serve } from './servers.ts';

type Block = { type: 'text'; text: string } | { type: 'tool_use'; name: string; input: unknown };
export interface Reply { blocks: Block[]; stop: string; status?: number }
interface Body { model: string; system: string; tools?: { name: string; eager_input_streaming?: boolean }[]; messages: { role: string; content: unknown }[]; [k: string]: unknown }

/** Answers like the Messages API, as a stream, with prepared replies. It is an imitation: it proves the client side only. */
export async function mockAnthropic() {
  const requests: { body: Body; key: string | undefined; beta: string | undefined }[] = [];
  const state: { reply: (body: Body, n: number) => Reply } = { reply: () => ({ blocks: [{ type: 'text', text: 'Done.' }], stop: 'end_turn' }) };
  const server = await serve((req, res) => {
    let raw = '';
    req.on('data', (d: Buffer) => { raw += d.toString(); }).on('end', () => {
      const body = JSON.parse(raw) as Body;
      requests.push({ body, key: req.headers.authorization, beta: req.headers['anthropic-beta'] as string | undefined });
      const r = state.reply(body, requests.length);
      if (r.status) { res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, d: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
      send('message_start', { message: { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 1 } } });
      r.blocks.forEach((b, index) => {
        if (b.type === 'text') { send('content_block_start', { index, content_block: { type: 'text', text: '' } }); send('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } }); } else {
          send('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${requests.length}_${index}`, name: b.name, input: {} } });
          const json = JSON.stringify(b.input);
          for (let i = 0; i < json.length; i += 40) send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: json.slice(i, i + 40) } });
        }
        send('content_block_stop', { index });
      });
      send('message_delta', { delta: { stop_reason: r.stop, stop_sequence: null }, usage: { output_tokens: 200 } });
      send('message_stop', {});
      res.end();
    });
  });
  return { ...server, requests, state };
}
