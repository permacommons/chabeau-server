// What the wire formats have in common. A reply has either `content` (text) or
// `toolCalls` (in OpenAI's format).

const MODEL_ID = 'eliza-1.0';
const MODEL_CREATED = 1677610602; // Unix time
const PROMPT_TOKENS = 10;

/** Split text into tokens: words, each keeping its trailing space. */
const splitText = text => text.split(/(?<= )/);

/** Split tool call arguments into the pieces to stream. */
const splitArguments = args => args.match(/.{1,8}/gsu) ?? [];

const countTokens = ({ content, toolCalls }) => (content ?? JSON.stringify(toolCalls)).split(' ').length;

export { MODEL_CREATED, MODEL_ID, PROMPT_TOKENS, countTokens, splitArguments, splitText };
