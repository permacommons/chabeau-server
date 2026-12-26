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
  const send = (messages, options = {}) => post({ model: 'eliza-1.0', max_tokens: 100, messages, ...options });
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
      usage: { input_tokens: 10, output_tokens: expect.any(Number) }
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

  it('should shorten images in the request log', async () => {
    const data = 'A'.repeat(5000);
    await ask([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }, { type: 'text', text: 'Hi' }]);
    await vi.waitFor(async () => expect(await fs.readFile(logPath, 'utf8')).toContain('(5000 characters)'));
    expect(await fs.readFile(logPath, 'utf8')).not.toContain(data);
  });
});
