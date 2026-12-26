// The prompt of an Anthropic request as a flat list of blocks, in the order the
// API reads them. Prompt caching and thinking signatures both depend on what
// comes before a block.
import crypto from 'crypto';

const isObject = value => typeof value === 'object' && value !== null;

const isThinking = block => block?.type === 'thinking' || block?.type === 'redacted_thinking';

/** Sort keys and leave out cache markers, neither of which changes a prompt. */
function normalize(value) {
  if (Array.isArray(value)) {
    return value.map(normalize);
  }
  return isObject(value)
    ? Object.fromEntries(Object.keys(value).filter(key => key !== 'cache_control').sort()
      .map(key => [key, normalize(value[key])]))
    : value;
}

const toBlocks = content => (typeof content === 'string' ? [{ type: 'text', text: content }] : content ?? []);

/**
 * List the blocks of a prompt: tools, then the system prompt, then messages.
 * @returns {Array<{section: string, path: string, block: Object}>} Blocks, each
 *   with the part of the prompt it's in (the role, for messages)
 */
function listBlocks({ tools, system, messages }) {
  return [
    ...(Array.isArray(tools) ? tools : []).map((block, index) => ({ section: 'tools', path: `tools.${index}`, block })),
    ...toBlocks(system).map((block, index) => ({ section: 'system', path: `system.${index}`, block })),
    ...messages.flatMap(({ role, content }, message) => toBlocks(content).map((block, index) => ({
      section: `messages.${role}`,
      path: `messages.${message}.content.${index}`,
      block
    })))
  ];
}

const hash = text => crypto.createHash('sha256').update(text).digest('hex');

/** Extend the hash of a prompt with its next block. */
const extendHash = (previous, { section, block }) => hash(JSON.stringify([previous, section, normalize(block)]));

export { extendHash, hash, isThinking, listBlocks, normalize };
