// Signatures of Anthropic thinking blocks. Each one records what came before
// its block, so that changes to the conversation are noticed without keeping
// any state.
import crypto from 'crypto';
import { extendHash, hash, isThinking, listBlocks } from './anthropic-prompt.js';

// Fixed, so that conversations survive a restart. It protects nothing.
const SIGNING_KEY = 'eliza';

const getMac = text => crypto.createHmac('sha256', SIGNING_KEY).update(text).digest('hex');

function encodeSignature(fields) {
  const payload = JSON.stringify(fields);
  return Buffer.from(JSON.stringify([payload, getMac(payload)])).toString('base64');
}

/** @returns {Object|null} What was signed, or null if the signature is invalid */
function decodeSignature(signature) {
  try {
    const [payload, mac] = JSON.parse(Buffer.from(signature, 'base64').toString('utf8'));
    return mac === getMac(payload) ? JSON.parse(payload) : null;
  } catch {
    return null;
  }
}

/** Sign the thinking that a reply to this request starts with. */
function signThinking(data, thinking) {
  const blocks = listBlocks(data);
  const previous = blocks.findLast(({ block }) => isThinking(block))?.block;
  return encodeSignature({
    prefix: blocks.filter(({ block }) => !isThinking(block)).reduce(extendHash, ''),
    previous: previous ? hash(previous.signature) : null,
    thinking: hash(thinking)
  });
}

/**
 * Check that thinking blocks were sent back unchanged, after the same
 * conversation as before. Leaving out the oldest ones is allowed, but not one
 * between others.
 * @returns {string|null} Error message, or null if there is nothing wrong
 */
function checkThinking(data) {
  let prefix = '';
  let previous = null;
  for (const entry of listBlocks(data)) {
    const { section, path, block } = entry;
    if (!isThinking(block)) {
      prefix = extendHash(prefix, entry);
      continue;
    }
    if (section !== 'messages.assistant') {
      return `${path}: \`${block.type}\` blocks are only allowed in \`assistant\` messages`;
    }
    const signed = decodeSignature(block.signature);
    if (!signed) {
      return `${path}: Invalid \`signature\` in \`thinking\` block`;
    }
    // An empty block had its thinking left out, and may stay that way
    if (block.thinking && hash(String(block.thinking)) !== signed.thinking) {
      return `${path}: \`thinking\` blocks cannot be modified. They must remain as they were in the original response.`;
    }
    if (signed.prefix !== prefix || (previous !== null && signed.previous !== previous)) {
      return `${path}: Invalid \`signature\` in \`thinking\` block. The block is bound to a different conversation. Remove the block.`;
    }
    previous = hash(block.signature);
  }
  return null;
}

export { checkThinking, decodeSignature, encodeSignature, signThinking };
