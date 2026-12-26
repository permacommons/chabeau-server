// What the wire formats have in common. A reply has either `content` (text) or
// `toolCalls` (in OpenAI's format), and may have `thinking` that comes first.
// `refused` and `cutOff` mark replies that ended early.

const MODEL_ID = 'eliza-1.0';
const MODEL_CREATED = 1677610602; // Unix time
const CONTEXT_LENGTH = 32768;
const CHARACTERS_PER_TOKEN = 4;
const IMAGE_TOKENS = 1500;

/** Split text into tokens: words, each keeping its trailing space. */
const splitText = text => (text ? text.split(/(?<= )/) : []);

/** Split tool call arguments into the pieces to stream. */
const splitArguments = args => args.match(/.{1,8}/gsu) ?? [];

/** Count the tokens of a reply. The name of a tool call counts as one. */
const countTokens = ({ thinking, content, toolCalls = [] }) => splitText(thinking).length
  + splitText(content).length
  + toolCalls.reduce((sum, call) => sum + 1 + splitArguments(call.function.arguments).length, 0);

/** Estimate the tokens of a part of the prompt, given as parsed JSON. */
function estimateTokens(value) {
  let images = 0;
  const text = JSON.stringify(value, function skipImages(key, item) {
    const isImage = typeof item === 'string'
      && (item.startsWith('data:') || (key === 'data' && this.type === 'base64'));
    images += isImage ? 1 : 0;
    return isImage ? '' : item;
  });
  return Math.ceil((text?.length ?? 0) / CHARACTERS_PER_TOKEN) + images * IMAGE_TOKENS;
}

/** Cut a reply off once it has used up its tokens. */
function limitReply(reply, maxTokens) {
  if (countTokens(reply) <= maxTokens) {
    return reply;
  }
  let left = maxTokens;
  const take = tokens => {
    const taken = tokens.slice(0, left);
    left -= taken.length;
    return taken.join('');
  };

  const limited = { ...reply, cutOff: true };
  if (reply.thinking) {
    limited.thinking = take(splitText(reply.thinking));
  }
  if (!reply.toolCalls) {
    return { ...limited, content: take(splitText(reply.content)) };
  }
  limited.toolCalls = [];
  for (const call of reply.toolCalls) {
    if (left === 0) {
      break;
    }
    left -= 1;
    const args = take(splitArguments(call.function.arguments));
    limited.toolCalls.push({ ...call, function: { ...call.function, arguments: args } });
  }
  return limited.toolCalls.length > 0 ? limited : { ...limited, toolCalls: undefined, content: '' };
}

export { CONTEXT_LENGTH, MODEL_CREATED, MODEL_ID, countTokens, estimateTokens, limitReply, splitArguments, splitText };
