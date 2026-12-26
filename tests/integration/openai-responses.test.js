import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createServer } from '../../server.js';
import { ElizaBot } from '../../eliza-bot.js';

describe('OpenAI Responses API', () => {
  let server;
  let eliza;
  let baseUrl;
  let tempDir;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chabeau-server-'));
    eliza = new ElizaBot();
    await eliza.ready;
    server = createServer({ eliza, logPath: path.join(tempDir, 'test.log') });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    global.requestLatency = 0;
    global.streamingSpeedMultiplier = 100;
  });

  afterEach(() => {
    global.requestLatency = 50;
    global.streamingSpeedMultiplier = 1;
  });

  const tools = [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: { q: {} }, required: ['q'] } }];
  const user = content => ({ type: 'message', role: 'user', content });
  const result = (call, output) => ({ type: 'function_call_output', call_id: call.call_id, output });
  const send = (input, options = {}, token = 'test') => fetch(`${baseUrl}/v1/responses`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ model: 'eliza-1.0', input, ...options })
  });
  const getText = async response => (await response.json()).output.at(-1).content[0].text;

  async function expectError(response, message, status = 400) {
    expect(response.status).toBe(status);
    expect((await response.json()).error.message).toContain(message);
  }

  /** Read events, checking their names and numbering. */
  async function readStream(response) {
    return (await response.text()).split('\n\n').filter(Boolean).map((event, index) => {
      const [, name, data] = /^event: ([\w.]+)\ndata: (.*)$/.exec(event);
      const payload = JSON.parse(data);
      expect(payload).toMatchObject({ type: name, sequence_number: index });
      return payload;
    });
  }

  it('should reply to text and to a list of messages', async () => {
    const text = eliza.contentManager.getTerminalEdgeCase('ansi-escapes');
    const body = await (await send('^ansi-escapes')).json();
    expect(body).toMatchObject({
      object: 'response',
      status: 'completed',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
      usage: { input_tokens: expect.any(Number), output_tokens: expect.any(Number) }
    });
    expect(await getText(await send([user([{ type: 'input_text', text: '^ansi-escapes' }])]))).toBe(text);
  });

  it('should pass on system prompts', async () => {
    expect(await getText(await send('system', { instructions: 'Be kind.' }))).toContain('Be kind.');
    expect(await getText(await send([{ role: 'developer', content: 'Be brief.' }, user('system')]))).toContain('Be brief.');
  });

  it('should stream text', async () => {
    const events = await readStream(await send('^tabs-and-whitespace', { stream: true }));
    const deltas = events.filter(({ type }) => type === 'response.output_text.delta');
    expect(events.map(({ type }) => type.replace('response.', ''))).toEqual([
      'created', 'in_progress', 'output_item.added', 'content_part.added', ...deltas.map(() => 'output_text.delta'),
      'output_text.done', 'content_part.done', 'output_item.done', 'completed'
    ]);
    const text = eliza.contentManager.getTerminalEdgeCase('tabs-and-whitespace');
    expect(deltas.map(({ delta }) => delta).join('')).toBe(text);
    expect(events.at(-1).response.output[0].content[0].text).toBe(text);
  });

  it('should cut off and refuse replies', async () => {
    const cutOff = await readStream(await send('!', { stream: true, max_output_tokens: 16 }));
    expect(cutOff.at(-1)).toMatchObject({
      type: 'response.incomplete',
      response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { output_tokens: 16 } }
    });
    const refusal = await (await send('refuse')).json();
    expect(refusal).toMatchObject({ status: 'completed', output: [{ content: [{ type: 'refusal' }] }] });
  });

  it('should think, call tools and report their results', async () => {
    const input = [user('think call lookup {"q": "a"}\ncall lookup {"q": "b"}')];
    const events = await readStream(await send(input, { tools, stream: true }));
    const { output } = events.at(-1).response;
    expect(output).toMatchObject([
      { type: 'reasoning', summary: [], encrypted_content: expect.any(String) },
      { type: 'function_call', name: 'lookup' },
      { type: 'function_call', name: 'lookup' }
    ]);
    expect(output.slice(1).map(call => JSON.parse(call.arguments))).toEqual([{ q: 'a' }, { q: 'b' }]);
    expect(events.filter(({ type }) => type === 'response.output_item.done').map(({ item }) => item)).toEqual(output);

    const image = { type: 'input_image', image_url: 'data:image/jpeg;base64,AAAA' };
    const next = [...input, ...output, result(output[1], 'first'), result(output[2], [{ type: 'input_text', text: 'second' }, image])];
    const reply = await getText(await send(next, { tools }));
    expect(reply).toContain('first');
    expect(reply).toContain('second');
    expect(reply).toContain('image/jpeg, 3 bytes');
  });

  it('should only include the text of reasoning on request', async () => {
    const events = await readStream(await send('think Hello', { stream: true, reasoning: { summary: 'auto' } }));
    const summary = events.filter(({ type }) => type === 'response.reasoning_summary_text.delta').map(({ delta }) => delta).join('');
    expect(summary).not.toBe('');
    expect(events.at(-1).response.output[0].summary).toEqual([{ type: 'summary_text', text: summary }]);
  });

  it('should reject reasoning if it or the input before it changed', async () => {
    const input = [user('think call lookup {"q": "a"}')];
    const { output: [reasoning, call] } = await (await send(input, { tools })).json();
    const rest = [call, result(call, 'found')];

    expect((await send([...input, reasoning, ...rest], { tools })).status).toBe(200);
    expect((await send([...input, ...rest], { tools })).status).toBe(200);
    await expectError(await send([...input, { ...reasoning, encrypted_content: 'x' }, ...rest], { tools }), 'could not be verified');
    await expectError(await send([user('Hi'), ...input, reasoning, ...rest], { tools }), 'has changed');
    await expectError(await send([...input, reasoning, ...rest]), 'has changed');
  });

  it('should require tool calls and results to come in pairs', async () => {
    const call = { type: 'function_call', call_id: 'call_1', name: 'lookup', arguments: '{}' };
    await expectError(await send([user('Hi'), call]), 'No tool output found');
    await expectError(await send([user('Hi'), result(call, 'found')]), 'No tool call found');
  });

  it.each([
    ['no input', undefined, {}, "'input' must be"],
    ['storage', 'Hi', { store: true }, 'not stored'],
    ['a previous response', 'Hi', { previous_response_id: 'resp_1' }, 'not stored'],
    ['a low limit', 'Hi', { max_output_tokens: 15 }, 'at least 16'],
    ['an unknown role', [{ role: 'tool', content: 'Hi' }], {}, 'input[0].role'],
    ['an unknown item', [{ type: 'other' }], {}, 'not supported'],
    ['an empty item', [null], {}, 'input[0].role']
  ])('should reject %s', async (_, input, options, message) => {
    await expectError(await send(input, options), message);
  });

  it('should reject a bad key', async () => {
    await expectError(await send('Hi', {}, 'badtoken'), 'Invalid API key', 401);
  });
});
