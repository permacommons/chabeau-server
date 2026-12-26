import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs/promises';
import http from 'http';
import os from 'os';
import path from 'path';
import { createServer } from '../../server.js';
import { ElizaBot } from '../../eliza-bot.js';
import { decodePng } from '../../lib/fake-image.js';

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
      expect(data.map(model => model.id)).toEqual(['eliza-1.0', 'gpt-image-eliza']);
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

  describe('Limits and usage', () => {
    it.each(['max_tokens', 'max_completion_tokens'])('should cut replies off at %s', async field => {
      const { choices: [choice], usage } = await (await ask('!', { [field]: 5 })).json();
      expect(choice.finish_reason).toBe('length');
      expect(choice.message.content.trim().split(' ')).toHaveLength(5);
      expect(usage.completion_tokens).toBe(5);
      expect(usage.cost).toBeGreaterThan(0);
    });

    it('should reject a bad limit', async () => {
      expect((await ask('Hi', { max_tokens: 0 })).status).toBe(400);
    });

    it('should refuse on request', async () => {
      const chunks = await readStream(await ask('refuse', { stream: true }));
      expect(chunks.at(-1).choices[0].finish_reason).toBe('content_filter');
      expect(joinContent(chunks)).not.toBe('');
    });

    it('should stream usage only if asked to', async () => {
      const chunks = await readStream(await ask('Hello', { stream: true, stream_options: { include_usage: true } }));
      const { choices, usage } = chunks.pop();
      expect(choices).toEqual([]);
      expect(usage.prompt_tokens).toBeGreaterThan(0);
      expect(usage.total_tokens).toBe(usage.prompt_tokens + usage.completion_tokens);
      expect(chunks.every(chunk => chunk.usage === null)).toBe(true);

      const plain = await readStream(await ask('Hello', { stream: true }));
      expect(plain.some(chunk => 'usage' in chunk)).toBe(false);
    });

    it('should answer without thinking', async () => {
      const { choices: [{ message }] } = await (await ask('think system')).json();
      expect(message).toEqual({ role: 'assistant', content: 'No system prompt was submitted.' });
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

  describe('Failures', () => {
    it.each([
      ['/v1/responses', { input: 'fail thinking' }, { reasoning: { summary: 'auto' } }],
      [
        '/v1/messages',
        { messages: [{ role: 'user', content: 'fail thinking' }], max_tokens: 99, model: 'eliza-1.0' },
        { thinking: { type: 'adaptive', display: 'summarized' } }
      ],
      [
        '/v1beta/openai/chat/completions',
        { messages: [{ role: 'user', content: 'fail thinking' }] },
        { extra_body: { google: { thinking_config: { include_thoughts: true } } } }
      ]
    ])('should refuse to show thinking from %s', async (path, body, option) => {
      const post = data => fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { Authorization: 'Bearer test' },
        body: JSON.stringify(data)
      });
      const refused = await post({ ...body, ...option });
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain('must be verified');
      expect((await post(body)).status).toBe(200);
    });

    it('should fail as often as asked, then reply and start over', async () => {
      const statuses = [];
      for (let i = 0; i < 4; i++) {
        statuses.push((await ask('fail 529 2')).status);
      }
      expect(statuses).toEqual([529, 529, 200, 529]);
    });

    it('should say how long to wait', async () => {
      const response = await ask('fail 429 1 after 7');
      expect(response.status).toBe(429);
      expect(response.headers.get('retry-after')).toBe('7');
      expect((await response.json()).error.code).toBe('rate_limit_exceeded');
    });

    it('should drop the connection', async () => {
      await expect(ask('fail drop')).rejects.toThrow();
      expect((await ask('fail drop')).status).toBe(200);
    });

    it.each([
      ['/v1/chat/completions', { messages: [{ role: 'user', content: 'fail stream' }] }, 'Overloaded'],
      ['/v1/responses', { input: 'fail stream' }, '"type":"error"'],
      ['/v1/messages', { messages: [{ role: 'user', content: 'fail stream' }], max_tokens: 99, model: 'eliza-1.0' }, 'overloaded_error'],
      ['/v1beta/openai/chat/completions', { messages: [{ role: 'user', content: 'fail stream' }] }, 'Overloaded']
    ])('should fail after the start of a stream from %s', async (path, body, expected) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { Authorization: 'Bearer test', 'x-api-key': 'test', 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ ...body, stream: true })
      });
      expect(response.status).toBe(200);
      const events = (await response.text()).split('\n\n').filter(Boolean);
      expect(events.at(-1)).toContain(expected);
    });
  });

  describe('Tool calls', () => {
    const tools = [{ type: 'function', function: { name: 'lookup', parameters: {} } }];

    it('should return tool calls', async () => {
      const { choices: [choice] } = await (await ask('call lookup {"q": 1}', { tools })).json();
      expect(choice.finish_reason).toBe('tool_calls');
      expect(choice.message.content).toBeNull();
      expect(choice.message.tool_calls).toMatchObject([
        { type: 'function', function: { name: 'lookup', arguments: '{"q": 1}' } }
      ]);
    });

    it('should stream tool calls in pieces', async () => {
      const args = '{"query": "漢字🦊 and more"}';
      const chunks = await readStream(await ask(`call lookup ${args}\ncall other {}`, { tools, stream: true }));
      expect(chunks.at(-1).choices[0].finish_reason).toBe('tool_calls');

      const calls = [];
      for (const { index, id, function: { name, arguments: part } } of
        chunks.flatMap(chunk => chunk.choices[0].delta.tool_calls ?? [])) {
        calls[index] ??= { id, name, args: '' };
        calls[index].args += part;
      }
      expect(calls).toMatchObject([{ name: 'lookup', args }, { name: 'other', args: '{}' }]);
      expect(calls[0].id).not.toBe(calls[1].id);
    });
  });

  describe('Images', () => {
    const postImage = (endpoint, body, headers = { Authorization: 'Bearer test' }) =>
      fetch(`${baseUrl}/v1/images/${endpoint}`, { method: 'POST', headers, body: JSON.stringify(body) });

    async function readImageUrl(response) {
      expect(response.status).toBe(200);
      const { data, output_format } = await response.json();
      expect(output_format).toBe('png');
      expect(data).toHaveLength(1);
      return `data:image/png;base64,${data[0].b64_json}`;
    }

    const decode = url => decodePng(Buffer.from(url.split(',')[1], 'base64'));

    it('should generate an image and edit it', async () => {
      const original = await readImageUrl(await postImage('generations', { prompt: 'a fox 96x64' }));
      expect(decode(original)).toMatchObject({ width: 96, height: 64 });

      const edited = await readImageUrl(await postImage('edits', {
        prompt: 'add a hat', images: [{ image_url: original }]
      }));
      expect(decode(edited)).toMatchObject({ width: 96, height: 64 });
      expect(edited).not.toBe(original);
    });

    it('should require a valid token', async () => {
      const response = await postImage('generations', { prompt: 'x' }, { Authorization: 'Bearer badtoken' });
      expect(response.status).toBe(401);
    });

    it.each([
      ['a missing prompt', 'generations', {}, "'prompt'"],
      ['no source images', 'edits', { prompt: 'x', images: [] }, "'images'"],
      ['a remote URL', 'edits', { prompt: 'x', images: [{ image_url: 'https://example.com/a.png' }] }, 'images[0]'],
      ['data that is not an image', 'edits', { prompt: 'x', images: [{ image_url: 'data:image/png;base64,aGVsbG8=' }] }, 'images[0]']
    ])('should return 400 for %s', async (_, endpoint, body, message) => {
      const response = await postImage(endpoint, body);
      expect(response.status).toBe(400);
      expect((await response.json()).error.message).toContain(message);
    });

    it('should shorten inline images in the request log', async () => {
      const original = await readImageUrl(await postImage('generations', { prompt: 'logged' }));
      await postImage('edits', { prompt: 'x', images: [{ image_url: original }] });
      await vi.waitFor(async () => {
        const log = await fs.readFile(path.join(tempDir, 'test.log'), 'utf8');
        expect(log).toContain(`... (${original.length} characters)`);
        expect(log).not.toContain(original);
      });
    });
  });
});
