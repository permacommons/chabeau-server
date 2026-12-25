import { describe, it, expect } from 'vitest';
import { encodePng, generateImage } from '../../lib/fake-image.js';
import { findUserMessage, handleToolCommand } from '../../lib/tool-calls.js';

const tools = [{
  type: 'function',
  function: { name: 'lookup', parameters: { properties: { q: {}, limit: {} }, required: ['q'] } }
}];
const user = content => ({ role: 'user', content });
const result = (id, content) => ({ role: 'tool', tool_call_id: id, content });

const reply = (messages, offered = tools) =>
  handleToolCommand({ messages, tools: offered }, findUserMessage(messages));
const calls = response => response.toolCalls.map(call => [call.function.name, call.function.arguments]);

describe('Tool commands', () => {
  it('should list offered tools', () => {
    expect(reply([user('tools')]).content).toContain('- `lookup`: `q`, `limit` (optional)');
    expect(reply([user('tools')], null).content).toContain('No tools');
  });

  it.each(['call me', 'call me later', 'Hello', ''])('should leave %j to ELIZA', input => {
    expect(reply([user(input)])).toBeNull();
  });

  it('should pass on unknown tools and malformed arguments', () => {
    expect(calls(reply([user('call lookup\ncall nope {"q": [')]))).toEqual([['lookup', '{}'], ['nope', '{"q": [']]);
  });

  it.each(['call lookup\nplease', 'call lookup\nthen', 'call lookup\nthen\nthen\ncall lookup'])(
    'should explain the syntax for %j', input => {
      expect(reply([user(input)]).content).toContain('one tool call per line');
    });

  it('should not call tools if none were offered', () => {
    expect(reply([user('call lookup {}')], []).content).toContain('No tools');
  });

  it('should make one round of calls at a time, then report every result', () => {
    const messages = [user('call lookup {"q": 1}\nthen\ncall lookup {"q": 2}')];
    for (const round of [1, 2]) {
      const response = reply(messages);
      expect(calls(response)).toEqual([['lookup', `{"q": ${round}}`]]);
      messages.push({ role: 'assistant', content: '', tool_calls: response.toolCalls });
      messages.push(result(response.toolCalls[0].id, `result ${round} \`\`\``));
    }
    const { content } = reply(messages);
    expect(content).toContain('`lookup` returned:\n\n````\nresult 1 ```\n````');
    expect(content).toContain('result 2');

    messages.push({ role: 'assistant', content }, user('call lookup {"q": 3}'));
    expect(calls(reply(messages))).toEqual([['lookup', '{"q": 3}']]);
  });

  it('should fill in the newest image ID', () => {
    const command = user('call view {"images": ["$image"]}');
    expect(calls(reply([command]))[0][1]).toContain('$image');
    const messages = [{ role: 'assistant', content: 'Images:\n- img_0a: old\n- img_0b: new' }, command];
    expect(calls(reply(messages))[0][1]).toBe('{"images": ["img_0b"]}');
  });

  it('should describe images sent after tool results', () => {
    const url = `data:image/png;base64,${encodePng(generateImage('x 40x30')).toString('base64')}`;
    const messages = [
      user('call view {}'),
      { role: 'assistant', content: null, tool_calls: [{ id: 'a', function: { name: 'view', arguments: '{}' } }] },
      result('a', 'shown'),
      user([{ type: 'text', text: 'Images:' }, { type: 'image_url', image_url: { url } }])
    ];
    expect(reply(messages).content).toMatch(/- image\/png, 40x30, \d+ bytes/);
  });

  it('should shorten long results', () => {
    const messages = [user('call lookup {}'), { role: 'assistant', tool_calls: [{ id: 'a' }] }, result('a', 'x'.repeat(5000))];
    const { content } = reply(messages);
    expect(content).toContain('(5000 characters)');
    expect(content.length).toBeLessThan(1200);
  });

  describe('Image sequences', () => {
    const imageTools = ['builtin_run_prompt', 'builtin_view_image']
      .map(name => ({ type: 'function', function: { name, parameters: {} } }));

    /** Play a client whose generated and edited images are numbered in order. */
    function play(command) {
      const messages = [user(command)];
      const rounds = [];
      let images = 0;
      for (;;) {
        const response = reply(messages, imageTools);
        if (!response.toolCalls) {
          return { rounds, content: response.content };
        }
        messages.push({ role: 'assistant', content: '', tool_calls: response.toolCalls });
        rounds.push(response.toolCalls.map(({ id, function: { name, arguments: json } }) => {
          const args = JSON.parse(json);
          if (name === 'builtin_view_image') {
            messages.push(result(id, `Showing ${args.images.join()}`));
            return `view ${args.images.join()}`;
          }
          expect(args.model).toBe('gpt-image-eliza');
          messages.push(result(id, `image_id: img_${++images}`));
          return args.input_images ? `edit ${args.input_images.join()}` : 'generate';
        }));
      }
    }

    it.each([
      [';', [['generate']]],
      [';;', [['generate'], ['edit img_1'], ['view img_2']]],
      [';;;', [
        ['generate', 'generate'],
        ['edit img_1,img_2'],
        ['view img_3'],
        ['edit img_3', 'generate'],
        ['view img_4,img_5']
      ]]
    ])('should run %s', (command, expected) => {
      const { rounds, content } = play(command);
      expect(rounds).toEqual(expected);
      expect(content).toContain('`builtin_run_prompt` returned:');
    });

    it('should name the tools it is missing', () => {
      expect(reply([user(';;')], imageTools.slice(0, 1)).content).toContain('needs a tool named like `view_image`');
      expect(reply([user(';')], imageTools.slice(0, 1)).toolCalls).toHaveLength(1);
      expect(reply([user(';')], []).content).toContain('No tools were offered');
    });
  });
});
