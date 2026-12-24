import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'fs/promises';
import { ElizaBot } from '../../eliza-bot.js';

const CONTENT_DIR = 'test-content/terminal-edge-cases';

// What each shipped case must contain to still exercise its failure mode.
// Editors and formatters can easily normalize these away.
const EXPECTED = {
  'ansi-escapes': [/\x1b\[31m/, /\x1b\[2J/, /\x1b\[\?1049l/, /\x1b\[6n/, /\x1b\]0;.*\x07/, /\x1b\]8;;/, /\x9b/],
  'control-characters': [/[^\n]\r[^\n]/, /\r\n/, /\x00/, /\x07/, /\x08/, /\x0b/, /\x0c/, /\x7f/, /\x85/, /\u2028/],
  'deep-nesting': [/^ {30}- /m, /^(> ){12}/m],
  'fence-confusion': [/^````markdown\n```/m, /^~~~/m, /^```\n```$/m],
  'invisible-characters': [/\u200b/, /\u200d/, /\ufeff/, /\u202e/, /\u2067/, /\p{M}{5}/u],
  'long-unbroken-lines': [/[a-z0-9]{400}/, /https:\S{400}/, /\p{Script=Han}{2}[\p{Script=Han}\p{Script=Hiragana}]{200}/u],
  'malformed-markdown': [/^\*\*bold that never closes$/m, /\]\($/m, /^\| one \| two \| three \| four \|$/m],
  'tabs-and-whitespace': [/^\t\S/m, /^\t\t\S/m, / {100}$/m, / {2}\n\S/, /\n{7}/],
  'tall-output': [/line 001 of 400/, /line 400 of 400/],
  'unclosed-fence': [/```python\n[^`]+$/],
  'wide-table': [/^(\|[^|\n]*){31}\|$/m, /\|\s{2}\|/]
};

describe('Terminal Edge Cases', () => {
  let bot;

  beforeAll(async () => {
    bot = new ElizaBot();
    await bot.ready;
  });

  it('should have expectations for every shipped case', () => {
    expect(bot.contentManager.getTerminalEdgeCaseNames()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.entries(EXPECTED))('should preserve the failure triggers in ^%s', (name, patterns) => {
    const response = bot.respond(`^${name}`);
    for (const pattern of patterns) {
      expect(response).toMatch(pattern);
    }
    expect(response).not.toMatch(/\\u\{/);
  });

  it('should keep raw control characters out of the source files', async () => {
    for (const file of await fs.readdir(CONTENT_DIR)) {
      const source = await fs.readFile(`${CONTENT_DIR}/${file}`, 'utf8');
      expect(source, file).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
    }
  });

  it('should return one of the cases for ^', () => {
    const all = Object.keys(EXPECTED).map(name => bot.respond(`^${name}`));
    expect(all).toContain(bot.respond('^'));
  });

  it('should list the cases for ^^ and for unknown names', () => {
    const list = bot.respond('^^');
    for (const name of Object.keys(EXPECTED)) {
      expect(list).toContain(`\`^${name}\``);
    }
    expect(bot.respond('^no-such-case')).toBe(list);
  });

  it('should leave prose starting with a caret to ELIZA', () => {
    expect(bot.respond('^ I need help')).toMatch(/help\?$/);
  });

  it('should decode escapes only in the edge case category', async () => {
    const { contentManager } = bot;
    const codeItems = Object.values(contentManager.contentRegistry['code-blocks']).flat();
    for (const item of codeItems) {
      const source = await fs.readFile(item.metadata.path, 'utf8');
      expect(item.content).toBe(source.trim());
    }
  });
});
