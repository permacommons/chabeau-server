// Wire format of OpenAI's Chat Completions API
import { IMAGE_MODEL_ID } from './fake-image.js';
import { CONTEXT_LENGTH, MODEL_CREATED, MODEL_ID, countTokens, estimateTokens, splitArguments, splitText } from './reply.js';

// US dollars for a million tokens
const INPUT_PRICE = 1;
const OUTPUT_PRICE = 5;

function getFinishReason({ toolCalls, refused, cutOff }) {
  if (cutOff) {
    return 'length';
  }
  if (refused) {
    return 'content_filter';
  }
  return toolCalls ? 'tool_calls' : 'stop';
}

/** Chat Completions has no field for thinking. */
const supportsThinking = () => false;
const requestsThinkingText = () => false;

/** The cost is an addition of OpenRouter's. */
function encodeUsage(reply, { messages, tools }) {
  const promptTokens = estimateTokens([messages, tools]);
  const completionTokens = countTokens(reply);
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
    cost: (promptTokens * INPUT_PRICE + completionTokens * OUTPUT_PRICE) / 1e6
  };
}

function getApiKey(headers) {
  return /^Bearer (.*)$/.exec(headers.authorization ?? '')?.[1] ?? null;
}

/**
 * Check a request. Its format is the one the rest of the server works with.
 * @returns {{request: Object}|{error: string}}
 */
function parseRequest(data) {
  const messages = data?.messages ?? [];
  if (!Array.isArray(messages)) {
    return { error: "'messages' must be an array." };
  }
  const field = data?.max_completion_tokens == null ? 'max_tokens' : 'max_completion_tokens';
  const maxTokens = data?.[field] ?? Infinity;
  if (maxTokens !== Infinity && (!Number.isInteger(maxTokens) || maxTokens < 1)) {
    return { error: `'${field}' must be a positive integer.` };
  }
  return { request: { ...data, messages, maxTokens } };
}

const ERROR_TYPES = { 429: 'requests' };
const ERROR_CODES = { 401: 'invalid_api_key', 429: 'rate_limit_exceeded' };

function encodeError(status, message) {
  return {
    error: {
      message,
      type: ERROR_TYPES[status] ?? (status >= 500 ? 'server_error' : 'invalid_request_error'),
      ...(ERROR_CODES[status] && { code: ERROR_CODES[status] })
    }
  };
}

const encodeStreamError = (status, message) => `data: ${JSON.stringify(encodeError(status, message))}\n\n`;

function encodeReply(reply, data) {
  return {
    id: `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: MODEL_ID,
    choices: [{
      index: 0,
      message: reply.toolCalls
        ? { role: 'assistant', content: null, tool_calls: reply.toolCalls }
        : { role: 'assistant', content: reply.content },
      finish_reason: getFinishReason(reply)
    }],
    usage: encodeUsage(reply, data)
  };
}

/** Get the deltas to stream, one per token. */
function getDeltas({ content, toolCalls }) {
  if (!toolCalls) {
    return splitText(content).map(token => ({ content: token }));
  }
  return toolCalls.flatMap(({ function: { name, arguments: args }, ...call }, index) => [
    { tool_calls: [{ index, ...call, function: { name, arguments: '' } }] },
    ...splitArguments(args).map(part => ({ tool_calls: [{ index, function: { arguments: part } }] }))
  ]);
}

/** Prepare the encoding of a reply's chunks, and of its usage if requested. */
function createChunkEncoder(reply, data, model = MODEL_ID, usage = encodeUsage(reply, data)) {
  const includeUsage = data.stream_options?.include_usage === true;
  const id = `chatcmpl-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const encodeEvent = (choices, reported = null) => `data: ${JSON.stringify({
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices,
    ...(includeUsage && { usage: reported })
  })}\n\n`;
  const encodeChunk = (delta, finishReason = null) => encodeEvent([{ index: 0, delta, finish_reason: finishReason }]);
  return { encodeChunk, usage: includeUsage ? encodeEvent([], usage) : '' };
}

/**
 * Encode a reply as server-sent events.
 * @returns {{start: string, tokens: string[], end: string}}
 */
function encodeStream(reply, data) {
  const { encodeChunk, usage } = createChunkEncoder(reply, data);
  return {
    start: encodeChunk({ role: 'assistant', content: reply.toolCalls ? null : '' }),
    tokens: getDeltas(reply).map(delta => encodeChunk(delta)),
    end: `${encodeChunk({}, getFinishReason(reply))}${usage}data: [DONE]\n\n`
  };
}

const models = [MODEL_ID, IMAGE_MODEL_ID].map(id => ({
  id,
  object: 'model',
  created: MODEL_CREATED,
  owned_by: 'eliza-org',
  context_length: CONTEXT_LENGTH,
  permission: [],
  root: id,
  parent: null
}));

const encodeModelList = () => ({ object: 'list', data: models });

export {
  createChunkEncoder, encodeError, encodeUsage, encodeModelList, encodeReply, encodeStream, encodeStreamError, getApiKey, getFinishReason,
  models, parseRequest, requestsThinkingText, supportsThinking
};
