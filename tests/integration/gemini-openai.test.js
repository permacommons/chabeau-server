import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createServer } from '../../server.js';
import { ElizaBot } from '../../eliza-bot.js';

describe('Gemini OpenAI-compatible API', () => {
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

  const tools = [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { q: {} } } } }];
  const calls = { role: 'user', content: 'call lookup {"q": "a"}\ncall lookup {"q": "b"}' };
  const send = (messages, options = {}, token = 'test') => fetch(`${baseUrl}/v1beta/openai/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ model: 'models/eliza-1.0', messages, tools, ...options })
  });
  const getMessage = async response => (await response.json()).choices[0].message;
  const getSignature = part => part.extra_content?.google.thought_signature;
  const addResults = message => [
    calls, message, ...message.tool_calls.map(({ id }) => ({ role: 'tool', tool_call_id: id, content: `result of ${id}` }))
  ];
  const withoutSignatures = message => ({
    ...message, tool_calls: message.tool_calls.map(({ extra_content: _, ...call }) => call)
  });

  async function expectError(response, message, status = 400) {
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual([{
      error: { code: status, message: expect.stringContaining(message), status: expect.any(String) }
    }]);
  }

  async function readStream(response) {
    const events = (await response.text()).split('\n\n').filter(Boolean).map(event => event.replace('data: ', ''));
    expect(events.pop()).toBe('[DONE]');
    return events.map(event => JSON.parse(event));
  }

  it('should list its model', async () => {
    const { data } = await (await fetch(`${baseUrl}/v1beta/openai/models`)).json();
    expect(data.map(({ id }) => id)).toEqual(['models/eliza-1.0']);
    expect(await (await fetch(`${baseUrl}/v1beta/openai/models/eliza-1.0`)).json()).toEqual(data[0]);
  });

  it('should sign text', async () => {
    const text = eliza.contentManager.getTerminalEdgeCase('tabs-and-whitespace');
    const messages = [{ role: 'user', content: '^tabs-and-whitespace' }];
    const message = await getMessage(await send(messages));
    expect(message.content).toBe(text);
    expect(getSignature(message)).toEqual(expect.any(String));

    const chunks = await readStream(await send(messages, { stream: true, stream_options: { include_usage: true } }));
    expect(chunks.pop().usage.total_tokens).toBeGreaterThan(0);
    expect(chunks.map(({ choices }) => choices[0].delta.content).join('')).toBe(text);
    expect(chunks.at(-1).choices[0].finish_reason).toBe('stop');
    expect(chunks.filter(({ choices }) => getSignature(choices[0].delta))).toHaveLength(1);
  });

  it('should stream whole tool calls without an index', async () => {
    const chunks = await readStream(await send([calls], { stream: true }));
    const streamed = chunks.flatMap(({ choices }) => choices[0].delta.tool_calls ?? []);
    expect(streamed.map(call => JSON.parse(call.function.arguments))).toEqual([{ q: 'a' }, { q: 'b' }]);
    expect(streamed.some(call => 'index' in call)).toBe(false);
    expect(streamed.map(call => Boolean(getSignature(call)))).toEqual([true, false]);
    expect(chunks.at(-1).choices[0].finish_reason).toBe('stop');

    const reply = await getMessage(await send(addResults({ role: 'assistant', tool_calls: streamed })));
    expect(reply.content).toContain(`result of ${streamed[1].id}`);
  });

  it('should require signatures in the current turn', async () => {
    const response = await (await send([calls])).json();
    expect(response.choices[0].finish_reason).toBe('tool_calls');
    const { message } = response.choices[0];
    const unsigned = addResults(withoutSignatures(message));
    await expectError(await send(unsigned), 'missing a thought_signature');
    expect((await send([...unsigned, { role: 'user', content: 'Hello' }])).status).toBe(200);

    const signWith = signature => {
      const changed = structuredClone(message);
      changed.tool_calls[0].extra_content.google.thought_signature = signature;
      return addResults(changed);
    };
    await expectError(await send(signWith('changed')), 'not valid');
    expect((await send(signWith('skip_thought_signature_validator'))).status).toBe(200);
  });

  it('should put thoughts into the text if they are requested', async () => {
    const thinkingOptions = { extra_body: { google: { thinking_config: { include_thoughts: true } } } };
    const messages = [{ role: 'user', content: 'think ^tabs-and-whitespace' }];
    const text = eliza.contentManager.getTerminalEdgeCase('tabs-and-whitespace');
    expect((await getMessage(await send(messages))).content).toBe(text);

    const { choices: [{ message: { content } }], usage } = await (await send(messages, thinkingOptions)).json();
    expect(usage.total_tokens).toBeGreaterThan(usage.prompt_tokens + usage.completion_tokens);
    const [, thoughts, answer] = /^<thought>([^<]+)<\/thought>(.*)$/s.exec(content);
    expect(thoughts).toContain('I should consider');
    expect(answer).toBe(text);

    const chunks = await readStream(await send(messages, { ...thinkingOptions, stream: true }));
    expect(chunks.map(({ choices }) => choices[0].delta.content).join('')).toBe(content);

    const callOptions = { ...thinkingOptions, stream: true };
    const withCalls = await readStream(await send([{ ...calls, content: `think ${calls.content}` }], callOptions));
    const deltas = withCalls.map(({ choices }) => choices[0].delta);
    expect(deltas.map(delta => delta.content ?? '').join('')).toBe(`<thought>${thoughts}</thought>`);
    expect(deltas.flatMap(delta => delta.tool_calls ?? [])).toHaveLength(2);

    await expectError(await send(messages, { ...thinkingOptions, reasoning_effort: 'low' }), 'reasoning_effort');
  });

  it('should wrap errors in an array', async () => {
    await expectError(await send([calls], {}, 'badtoken'), 'API key', 401);
    await expectError(await fetch(`${baseUrl}/v1beta/openai/other`), 'Not found', 404);
  });
});
