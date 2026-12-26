// Wire format of OpenAI's Chat Completions API
import { IMAGE_MODEL_ID } from './fake-image.js';
import { MODEL_CREATED, MODEL_ID, PROMPT_TOKENS, countTokens, splitArguments, splitText } from './reply.js';

const getFinishReason = reply => (reply.toolCalls ? 'tool_calls' : 'stop');

function getApiKey(headers) {
  return /^Bearer (.*)$/.exec(headers.authorization ?? '')?.[1] ?? null;
}

/**
 * Check a request. Its format is the one the rest of the server works with.
 * @returns {{request: Object}|{error: string}}
 */
function parseRequest(data) {
  const messages = data?.messages ?? [];
  return Array.isArray(messages)
    ? { request: { ...data, messages } }
    : { error: "'messages' must be an array." };
}

function encodeError(status, message) {
  return {
    error: {
      message,
      type: status >= 500 ? 'server_error' : 'invalid_request_error',
      ...(status === 401 && { code: 'invalid_api_key' })
    }
  };
}

function encodeReply(reply) {
  const completionTokens = countTokens(reply);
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
    usage: {
      prompt_tokens: PROMPT_TOKENS,
      completion_tokens: completionTokens,
      total_tokens: PROMPT_TOKENS + completionTokens
    }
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

/**
 * Encode a reply as server-sent events.
 * @returns {{start: string, tokens: string[], end: string}}
 */
function encodeStream(reply) {
  const id = `chatcmpl-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const encodeChunk = (delta, finishReason = null) => `data: ${JSON.stringify({
    id,
    object: 'chat.completion.chunk',
    created,
    model: MODEL_ID,
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  })}\n\n`;

  return {
    start: encodeChunk({ role: 'assistant', content: reply.toolCalls ? null : '' }),
    tokens: getDeltas(reply).map(delta => encodeChunk(delta)),
    end: `${encodeChunk({}, getFinishReason(reply))}data: [DONE]\n\n`
  };
}

const models = [MODEL_ID, IMAGE_MODEL_ID].map(id => ({
  id,
  object: 'model',
  created: MODEL_CREATED,
  owned_by: 'eliza-org',
  permission: [],
  root: id,
  parent: null
}));

const encodeModelList = () => ({ object: 'list', data: models });

export { encodeError, encodeModelList, encodeReply, encodeStream, getApiKey, models, parseRequest };
