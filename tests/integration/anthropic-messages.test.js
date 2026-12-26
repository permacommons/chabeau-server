import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createServer } from '../../server.js';
import { ElizaBot } from '../../eliza-bot.js';

describe('Anthropic Messages API', () => {
  let server;
  let eliza;
  let baseUrl;
  let tempDir;
  let logPath;

  beforeAll(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'chabeau-server-'));
    logPath = path.join(tempDir, 'test.log');
    eliza = new ElizaBot();
    await eliza.ready;
    server = createServer({ eliza, logPath });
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
    vi.restoreAllMocks();
    global.requestLatency = 50;
    global.streamingSpeedMultiplier = 1;
  });

  const VERSION = { 'anthropic-version': '2023-06-01' };
  const post = (body, headers = { 'x-api-key': 'test' }) => fetch(`${baseUrl}/v1/messages`, {
    method: 'POST',
    headers: { ...VERSION, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
  const send = (messages, options = {}) => post({ model: 'eliza-1.0', max_tokens: 64000, messages, ...options });
  const ask = (content, options) => send([{ role: 'user', content }], options);
  const getText = async response => (await response.json()).content[0].text;

  /** Read events, checking that each is named after its type. */
  async function readStream(response) {
    return (await response.text()).split('\n\n').filter(Boolean).map(event => {
      const [, name, data] = /^event: (\w+)\ndata: (.*)$/.exec(event);
      const payload = JSON.parse(data);
      expect(payload.type).toBe(name);
      return payload;
    });
  }

  const tools = [{ name: 'lookup', input_schema: { type: 'object', properties: { q: {} }, required: ['q'] } }];

  it('should reply with a message', async () => {
    const response = await ask('^ansi-escapes');
    expect(response.headers.get('request-id')).toMatch(/^req_/);
    expect(await response.json()).toMatchObject({
      type: 'message',
      role: 'assistant',
      model: 'eliza-1.0',
      content: [{ type: 'text', text: eliza.contentManager.getTerminalEdgeCase('ansi-escapes') }],
      stop_reason: 'end_turn',
      usage: { input_tokens: expect.any(Number), cache_read_input_tokens: 0, output_tokens: expect.any(Number) }
    });
  });

  it('should stream text', async () => {
    const response = await ask('^tabs-and-whitespace', { stream: true });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const events = await readStream(response);
    const deltas = events.filter(({ type }) => type === 'content_block_delta');

    expect(events.map(({ type }) => type)).toEqual([
      'message_start', 'ping', 'content_block_start', ...deltas.map(({ type }) => type),
      'content_block_stop', 'message_delta', 'message_stop'
    ]);
    expect(events[0].message).toMatchObject({ content: [], stop_reason: null });
    expect(deltas.map(({ delta }) => delta.text).join(''))
      .toBe(eliza.contentManager.getTerminalEdgeCase('tabs-and-whitespace'));
    expect(events.at(-2).delta.stop_reason).toBe('end_turn');
  });

  it('should pass on the system prompt and the original payload', async () => {
    expect(await getText(await ask('system', { system: 'Be kind.' }))).toContain('Be kind.');
    expect(await getText(await ask('system', { system: [{ type: 'text', text: 'Be brief.' }] }))).toContain('Be brief.');
    expect(await getText(await ask('system', { system: '' }))).toContain('No system prompt');
    expect(await getText(await ask('raw', { tools }))).toContain('"input_schema"');
  });

  it.each([
    ['a missing key', { }, 401],
    ['a bad key', { 'x-api-key': 'badtoken' }, 401],
    ['a bad bearer token', { Authorization: 'Bearer badtoken' }, 401],
    ['a bearer token', { Authorization: 'Bearer test' }, 200]
  ])('should answer %s', async (_, headers, status) => {
    const response = await post({ model: 'm', max_tokens: 1, messages: [{ role: 'user', content: 'Hi' }] }, headers);
    expect(response.status).toBe(status);
    if (status === 401) {
      const body = await response.json();
      expect(body).toMatchObject({ type: 'error', error: { type: 'authentication_error' } });
      expect(body.request_id).toBe(response.headers.get('request-id'));
    }
  });

  const user = { role: 'user', content: 'Hi' };
  it.each([
    ['invalid JSON', '{', 'Invalid JSON'],
    ['a null body', 'null', 'model: Field required'],
    ['a missing limit', { model: 'm', messages: [user] }, 'max_tokens: Field required'],
    ['a limit above the maximum', { model: 'm', max_tokens: 64001, messages: [user] }, 'max_tokens: 64001 > 64000'],
    ['an unusable system prompt', { model: 'm', max_tokens: 1, system: 42, messages: [user] }, 'system: '],
    ['a bad limit', { model: 'm', max_tokens: 0, messages: [user] }, 'max_tokens'],
    ['messages that are not a list', { model: 'm', max_tokens: 1, messages: 'hi' }, 'messages: '],
    ['a null message', { model: 'm', max_tokens: 1, messages: [null] }, 'messages.0.role'],
    ['an OpenAI tool message', { model: 'm', max_tokens: 1, messages: [user, { role: 'tool', content: 'x' }] }, 'messages.1.role'],
    ['unusable content', { model: 'm', max_tokens: 1, messages: [{ role: 'user', content: 42 }] }, 'messages.0.content'],
    ['no messages', { model: 'm', max_tokens: 1, messages: [] }, 'No user message']
  ])('should return 400 for %s', async (_, body, message) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    const { error } = await response.json();
    expect(error.type).toBe('invalid_request_error');
    expect(error.message).toContain(message);
  });

  it('should report internal errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(eliza, 'respond').mockImplementation(() => { throw new Error('boom'); });
    const response = await ask('Hello');
    expect(response.status).toBe(500);
    expect((await response.json()).error.type).toBe('api_error');
  });

  it('should choose the format of shared paths by the version header', async () => {
    const get = async (route, headers) => (await fetch(`${baseUrl}${route}`, { headers })).json();
    expect(await get('/v1/models', VERSION)).toMatchObject({
      data: [{ type: 'model', id: 'eliza-1.0', max_tokens: 64000 }], has_more: false, last_id: 'eliza-1.0'
    });
    expect(await get('/v1/models/eliza-1.0', VERSION)).toMatchObject({ type: 'model', display_name: 'ELIZA 1.0' });
    expect(await get('/v1/models/eliza-1.0')).toMatchObject({ object: 'model', id: 'eliza-1.0' });
    expect(await get('/v1/models/nope', VERSION)).toMatchObject({ type: 'error', error: { type: 'not_found_error' } });
    expect((await get('/v1/models/nope')).error.type).toBe('invalid_request_error');
  });

  describe('Tools', () => {
    it('should list the offered tools', async () => {
      expect(await getText(await ask('tools', { tools }))).toContain('`lookup`: `q`');
    });

    it('should stream each call as its own block', async () => {
      const args = '{"q": "漢字🦊 and more"}';
      const events = await readStream(await ask(`call lookup ${args}\ncall other {bad}`, { tools, stream: true }));
      const starts = events.filter(({ type }) => type === 'content_block_start');
      expect(starts.map(({ index, content_block: { name, input } }) => [index, name, input]))
        .toEqual([[0, 'lookup', {}], [1, 'other', {}]]);
      expect(starts[0].content_block.id).toMatch(/^toolu_/);

      const join = block => events
        .filter(({ type, index }) => type === 'content_block_delta' && index === block)
        .map(({ delta }) => delta.partial_json).join('');
      expect([join(0), join(1)]).toEqual([args, '{bad}']);
      expect(events.at(-2).delta.stop_reason).toBe('tool_use');
    });

    it('should work through rounds of calls and report the results', async () => {
      const messages = [{ role: 'user', content: 'call lookup {"q": 1}\nthen\ncall lookup {"q": "$image"}' }];
      const image = { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'AAAA' } };

      for (const [input, content] of [
        [{ q: 1 }, 'Made img_abc'],
        [{ q: 'img_abc' }, [{ type: 'text', text: 'Here it is' }, image]]
      ]) {
        const reply = await (await send(messages, { tools })).json();
        expect(reply).toMatchObject({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'lookup', input }] });
        messages.push(
          { role: 'assistant', content: reply.content },
          { role: 'user', content: [{ type: 'tool_result', tool_use_id: reply.content[0].id, content }] }
        );
      }

      const report = await getText(await send(messages, { tools }));
      expect(report).toContain('`lookup` returned:\n\n```\nMade img_abc');
      expect(report).toContain('Here it is');
      expect(report).toContain('- image/webp, 3 bytes');

      // Text next to a tool result is a new message to reply to
      messages.at(-1).content.push({ type: 'text', text: 'system' });
      expect(await getText(await send(messages, { tools }))).toContain('No system prompt');
    });
  });

  describe('Early endings', () => {
    it('should cut replies off at the limit', async () => {
      const reply = await (await ask('!', { max_tokens: 5 })).json();
      expect(reply).toMatchObject({ stop_reason: 'max_tokens', stop_details: null, usage: { output_tokens: 5 } });
      expect(reply.content[0].text.trim().split(' ')).toHaveLength(5);
    });

    it('should cut tool calls off while streaming', async () => {
      const events = await readStream(await ask('call lookup {"q": "a long argument"}', { tools, max_tokens: 2, stream: true }));
      expect(events.at(-2)).toMatchObject({ delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 2 } });
      expect(events.filter(({ type }) => type === 'content_block_delta').map(({ delta }) => delta.partial_json))
        .toEqual(['{"q": "a']);
    });

    it('should refuse on request', async () => {
      const reply = await (await ask('refuse')).json();
      expect(reply).toMatchObject({ stop_reason: 'refusal', stop_details: { type: 'refusal' } });
      expect(reply.content[0].text).not.toBe('');
    });
  });

  describe('Prompt caching', () => {
    const marker = { cache_control: { type: 'ephemeral' } };
    const text = (value, marked) => [{ type: 'text', text: value, ...(marked && marker) }];
    const getUsage = async response => (await response.json()).usage;

    it('should read the marked part of an earlier request', async () => {
      const system = `Growing ${'conversation '.repeat(50)}`;
      const first = await getUsage(await send([{ role: 'user', content: text('One', true) }], { system }));
      expect(first).toMatchObject({ input_tokens: 0, cache_read_input_tokens: 0 });

      const messages = [
        { role: 'user', content: 'One' },
        { role: 'assistant', content: 'I see.' },
        { role: 'user', content: text('Two', true) }
      ];
      const second = await readStream(await send(messages, { system, stream: true }));
      expect(second[0].message.usage).toMatchObject({
        input_tokens: 0, cache_read_input_tokens: first.cache_creation_input_tokens
      });
      expect(second[0].message.usage.cache_creation_input_tokens).toBeGreaterThan(0);
      expect(second.at(-2).usage.cache_read_input_tokens).toBe(first.cache_creation_input_tokens);

      const changed = await getUsage(await send(messages, { system: `${system}!` }));
      expect(changed.cache_read_input_tokens).toBe(0);
    });

    it('should not cache what comes after the marker', async () => {
      const content = last => [...text('Stable part of a prompt', true), ...text(last)];
      await send([{ role: 'user', content: content('It is 10:00') }]);
      const usage = await getUsage(await send([{ role: 'user', content: content('It is 10:01') }]));
      expect(usage.cache_read_input_tokens).toBeGreaterThan(0);
      expect(usage.cache_creation_input_tokens).toBe(0);
      expect(usage.input_tokens).toBeGreaterThan(0);
    });

    it('should accept a marker on the whole request', async () => {
      const usages = [];
      for (let i = 0; i < 2; i += 1) {
        usages.push(await getUsage(await ask('Automatic caching', marker)));
      }
      expect(usages[1].cache_read_input_tokens).toBe(usages[0].cache_creation_input_tokens);
    });

    it('should look back at most 20 positions', async () => {
      const blocks = (label, count) => Array.from({ length: count }, (_, i) => text(`${label} ${i}`)[0]);
      for (const [label, added, isHit] of [['near', 19, true], ['far', 20, false]]) {
        const all = blocks(label, 2 + added);
        const mark = list => [...list.slice(0, -1), { ...list.at(-1), ...marker }];
        await send([{ role: 'user', content: mark(all.slice(0, 2)) }]);
        const usage = await getUsage(await send([{ role: 'user', content: mark(all) }]));
        expect(usage.cache_read_input_tokens > 0).toBe(isHit);
      }
    });

    it('should forget prompts after five minutes', async () => {
      await ask('Short-lived', marker);
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 5 * 60 * 1000 + 1000);
      expect((await getUsage(await ask('Short-lived', marker))).cache_read_input_tokens).toBe(0);
    });

    it('should reject more than four markers', async () => {
      const response = await ask(Array.from({ length: 5 }, () => text('x', true)[0]));
      expect(response.status).toBe(400);
      expect((await response.json()).error.message).toContain('Found 5');
    });
  });

  describe('Thinking', () => {
    const summarized = { thinking: { type: 'adaptive', display: 'summarized' } };

    /** Have a conversation in which each reply starts with thinking. */
    async function converse(turns, options) {
      const messages = [];
      for (let i = 0; i < turns; i += 1) {
        messages.push({ role: 'user', content: `think Turn ${i}` });
        const { content } = await (await send(messages, options)).json();
        messages.push({ role: 'assistant', content });
      }
      return [...messages, { role: 'user', content: 'Done' }];
    }
    const getError = async response => (await response.json()).error?.message;

    it('should think before replying to any message', async () => {
      const [thinking, reply] = (await (await ask('think system', { ...summarized, system: 'Be nice' })).json()).content;
      expect(thinking).toEqual({ type: 'thinking', thinking: expect.stringMatching(/./), signature: expect.any(String) });
      expect(reply.text).toContain('Be nice');
    });

    it('should leave the text out unless asked for it', async () => {
      const events = await readStream(await ask('think call lookup {"q": 1}', { tools, stream: true }));
      const deltas = events.filter(({ type, index }) => type === 'content_block_delta' && index === 0).map(({ delta }) => delta);
      expect(deltas).toEqual([
        { type: 'thinking_delta', thinking: '' },
        { type: 'signature_delta', signature: expect.stringMatching(/./) }
      ]);
      expect(events.find(({ index }) => index === 1).content_block.name).toBe('lookup');
    });

    it('should not think if it is turned off', async () => {
      const { content } = await (await ask('think Hi', { thinking: { type: 'disabled' } })).json();
      expect(content.map(({ type }) => type)).toEqual(['text']);
    });

    it('should count thinking toward the limit', async () => {
      const reply = await (await ask('think Hi', { ...summarized, max_tokens: 3 })).json();
      expect(reply).toMatchObject({ stop_reason: 'max_tokens', content: [{ type: 'thinking' }], usage: { output_tokens: 3, output_tokens_details: { thinking_tokens: 3 } } });
      expect(reply.content).toHaveLength(1);
    });

    it('should accept a conversation sent back unchanged', async () => {
      const messages = await converse(3, summarized);
      expect(await getError(await send(messages))).toBeUndefined();

      // Neither cache markers nor the order of keys are part of the conversation
      messages[0].content = [{ text: messages[0].content, type: 'text', cache_control: { type: 'ephemeral' } }];
      expect(await getError(await send(messages))).toBeUndefined();

      messages[1].content.shift();
      expect(await getError(await send(messages))).toBeUndefined();
    });

    it.each([
      ['an earlier message', messages => { messages[0].content += '!'; }, 'messages.1.content.0: .*different conversation'],
      ['a block left out between others', messages => { messages[3].content.shift(); }, 'messages.5.content.0: .*different conversation'],
      ['the thinking', messages => { messages[1].content[0].thinking += '!'; }, 'cannot be modified'],
      ['a signature', messages => { messages[1].content[0].signature = 'x'; }, 'Invalid `signature` in `thinking` block$'],
      ['the role of a block', messages => { messages.at(-1).content = [messages[1].content[0]]; }, 'only allowed in `assistant`'],
      ['a cache marker on thinking', messages => { messages[1].content[0].cache_control = { type: 'ephemeral' }; }, 'cache_control']
    ])('should reject a change to %s', async (_, change, message) => {
      const messages = await converse(3, summarized);
      change(messages);
      const response = await send(messages);
      expect(response.status).toBe(400);
      expect(await getError(response)).toMatch(new RegExp(message));
    });
  });

  it('should shorten images in the request log', async () => {
    const data = 'A'.repeat(5000);
    await ask([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }, { type: 'text', text: 'Hi' }]);
    await vi.waitFor(async () => expect(await fs.readFile(logPath, 'utf8')).toContain('(5000 characters)'));
    expect(await fs.readFile(logPath, 'utf8')).not.toContain(data);
  });
});
