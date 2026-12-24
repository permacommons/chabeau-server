import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import { createServer } from '../../server.js';
import { ElizaBot } from '../../eliza-bot.js';

describe('Server', () => {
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
    vi.restoreAllMocks();
    global.requestLatency = 50;
    global.streamingSpeedMultiplier = 1;
  });

  const post = (body, headers = { Authorization: 'Bearer test' }) =>
    fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });

  const ask = (content, options = {}) => post({ messages: [{ role: 'user', content }], ...options });

  async function readStream(response) {
    const events = (await response.text()).split('\n\n').filter(Boolean);
    expect(events.every(event => event.startsWith('data: '))).toBe(true);
    const payloads = events.map(event => event.slice('data: '.length));
    expect(payloads.pop()).toBe('[DONE]');
    return payloads.map(payload => JSON.parse(payload));
  }

  const joinContent = chunks => chunks.map(chunk => chunk.choices[0].delta.content ?? '').join('');

  describe('Endpoints', () => {
    it('should report health', async () => {
      const response = await fetch(`${baseUrl}/health?verbose=1`);
      expect(response.status).toBe(200);
      expect((await response.json()).status).toBe('healthy');
    });

    it('should list models', async () => {
      const { data } = await (await fetch(`${baseUrl}/v1/models`)).json();
      expect(data.map(model => model.id)).toEqual(['eliza-1.0']);
    });

    it('should answer CORS preflight requests', async () => {
      const response = await fetch(`${baseUrl}/v1/chat/completions`, { method: 'OPTIONS' });
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-headers')).toContain('Authorization');
    });

    it('should return 404 for unknown paths', async () => {
      const response = await fetch(`${baseUrl}/nope`);
      expect(response.status).toBe(404);
      expect((await response.json()).error.message).toBe('Not found.');
    });
  });

  describe('Errors', () => {
    it.each([
      ['missing', {}],
      ['bad', { Authorization: 'Bearer badtoken' }]
    ])('should reject a %s token', async (_, headers) => {
      const response = await post({ messages: [] }, headers);
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe('invalid_api_key');
    });

    it.each([
      ['invalid JSON', '{"messages": [', 'Invalid JSON'],
      ['a null body', 'null', 'No user message'],
      ['no user message', { messages: [{ role: 'system', content: 'x' }] }, 'No user message'],
      ['messages that are not an array', { messages: 'hi' }, 'must be an array'],
      ['unusable content', { messages: [{ role: 'user', content: 42 }] }, 'Message content']
    ])('should return 400 for %s', async (_, body, message) => {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect((await response.json()).error.message).toContain(message);
    });

    it('should return 500 rather than blaming the request when the bot fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(eliza, 'respond').mockImplementation(() => { throw new Error('boom'); });
      const response = await ask('Hello');
      expect(response.status).toBe(500);
      expect((await response.json()).error.type).toBe('server_error');
    });
  });

  describe('Chat completions', () => {
    it('should accept content given as text parts', async () => {
      const response = await ask([{ type: 'text', text: 'I need help' }]);
      const { choices } = await response.json();
      expect(choices[0].message.content).toMatch(/help\?$/);
    });

    it('should decode multibyte characters split across network packets', async () => {
      const text = '漢字🦊';
      const body = Buffer.from(JSON.stringify({ messages: [{ role: 'user', content: 'raw' }], text }));
      const split = body.indexOf(Buffer.from('🦊')) + 2;

      const reply = await new Promise((resolve, reject) => {
        const req = http.request(`${baseUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: { Authorization: 'Bearer test' }
        }, res => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { data += chunk; });
          res.on('end', () => resolve(JSON.parse(data)));
        });
        req.on('error', reject);
        req.setNoDelay(true);
        req.write(body.subarray(0, split));
        setTimeout(() => req.end(body.subarray(split)), 50);
      });

      expect(reply.choices[0].message.content).toContain(text);
    });
  });

  describe('Streaming', () => {
    it('should start with the role and end with a finish reason', async () => {
      const response = await ask('Hello', { stream: true });
      expect(response.headers.get('content-type')).toBe('text/event-stream');
      const chunks = await readStream(response);
      expect(chunks[0].choices[0].delta).toEqual({ role: 'assistant', content: '' });
      expect(chunks.at(-1).choices[0].finish_reason).toBe('stop');
      expect(new Set(chunks.map(chunk => chunk.id)).size).toBe(1);
    });

    it.each([
      'ansi-escapes', 'control-characters', 'invisible-characters', 'tabs-and-whitespace', 'unclosed-fence'
    ])('should deliver ^%s intact, streamed or not', async name => {
      const expected = eliza.contentManager.getTerminalEdgeCase(name);
      expect(expected).not.toBe('');

      const { choices } = await (await ask(`^${name}`)).json();
      expect(choices[0].message.content).toBe(expected);
      expect(joinContent(await readStream(await ask(`^${name}`, { stream: true })))).toBe(expected);
    });

    it('should complete an empty reply', async () => {
      vi.spyOn(eliza, 'respond').mockReturnValue('');
      const chunks = await readStream(await ask('Hello', { stream: true }));
      expect(joinContent(chunks)).toBe('');
      expect(chunks.at(-1).choices[0].finish_reason).toBe('stop');
    });

    it('should stop generating when the client disconnects', async () => {
      global.streamingSpeedMultiplier = 1;
      vi.spyOn(eliza, 'respond').mockReturnValue('word '.repeat(10000));
      const clearSpy = vi.spyOn(global, 'clearInterval');

      const controller = new AbortController();
      const response = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { Authorization: 'Bearer test' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }], stream: true }),
        signal: controller.signal
      });
      await response.body.getReader().read();
      expect(clearSpy).not.toHaveBeenCalled();

      controller.abort();
      await vi.waitFor(() => expect(clearSpy).toHaveBeenCalled());
    });
  });
});
