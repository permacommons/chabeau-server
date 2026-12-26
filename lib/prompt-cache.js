// Simulates Anthropic's prompt caching. As in the real API, entries are only
// written at the blocks marked with `cache_control`, and read by looking back
// from there. Unlike it, prompts of any length are cached.
import { extendHash, isThinking, listBlocks, normalize } from './anthropic-prompt.js';
import { estimateTokens } from './reply.js';

const LIFETIME_MS = 5 * 60 * 1000;
const LOOKBACK_POSITIONS = 20;
const MAX_BREAKPOINTS = 4;

const isMarked = ({ block }) => Boolean(block?.cache_control);

/** Get the message for cache markers the API would reject, or null. */
function checkCacheMarkers(data) {
  const marked = listBlocks(data).filter(isMarked);
  const thinking = marked.find(({ block }) => isThinking(block));
  if (thinking) {
    return `${thinking.path}.${thinking.block.type}.cache_control: Extra inputs are not permitted`;
  }
  const count = marked.length + (data.cache_control ? 1 : 0);
  return count > MAX_BREAKPOINTS
    ? `A maximum of ${MAX_BREAKPOINTS} blocks with cache_control may be provided. Found ${count}.`
    : null;
}

/** Runs of tool calls or of tool results share one position when looking back. */
const sharesPosition = (block, next) => ['tool_use', 'tool_result'].includes(block?.type) && block.type === next?.type;

class PromptCache {
  #expiry = new Map();

  #has(key) {
    return this.#expiry.get(key) > Date.now();
  }

  /** Find the last cached block at or before a breakpoint, or -1. */
  #lookBack(blocks, breakpoint) {
    let positions = 1;
    for (let index = breakpoint; index >= 0; index -= 1) {
      if (index < breakpoint && !sharesPosition(blocks[index].block, blocks[index + 1].block)) {
        positions += 1;
      }
      if (positions > LOOKBACK_POSITIONS) {
        break;
      }
      if (this.#has(blocks[index].key)) {
        return index;
      }
    }
    return -1;
  }

  /**
   * Read a request's prompt from the cache and write what it marks.
   * @returns {{input: number, read: number, created: number}} Tokens that were
   *   not cached, read from the cache, and written to it
   */
  use(data) {
    let key = '';
    let tokens = 0;
    const blocks = listBlocks(data).map(entry => {
      key = extendHash(key, entry);
      tokens += estimateTokens(normalize(entry.block));
      return { ...entry, key, tokens };
    });

    const breakpoints = blocks.flatMap((entry, index) => (isMarked(entry) ? [index] : []));
    if (data.cache_control) {
      // A marker on the request itself goes on the last block that can have one
      const last = blocks.findLastIndex(({ block }) => !isThinking(block));
      if (last >= 0 && !breakpoints.includes(last)) {
        breakpoints.push(last);
      }
    }
    if (breakpoints.length === 0) {
      return { input: tokens, read: 0, created: 0 };
    }

    const hit = Math.max(...breakpoints.map(breakpoint => this.#lookBack(blocks, breakpoint)));
    const now = Date.now();
    for (const [entry, expiry] of this.#expiry) {
      if (expiry <= now) {
        this.#expiry.delete(entry);
      }
    }
    for (const index of hit >= 0 ? [hit, ...breakpoints] : breakpoints) {
      this.#expiry.set(blocks[index].key, now + LIFETIME_MS);
    }

    const read = hit >= 0 ? blocks[hit].tokens : 0;
    const cached = blocks[Math.max(...breakpoints)].tokens;
    return { input: tokens - cached, read, created: cached - read };
  }
}

export { PromptCache, checkCacheMarkers };
