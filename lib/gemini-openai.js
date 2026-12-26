// Wire format of Gemini's OpenAI-compatible API: Chat Completions with thought
// signatures, and with the differences that clients of the real API run into.
import * as openaiChat from './openai-chat.js';
import { MODEL_ID, splitText } from './reply.js';
import { decodeSignature, encodeSignature } from './thinking.js';

const MODEL_NAME = `models/${MODEL_ID}`;
// Google documents these for tool calls that its models didn't make
const PLACEHOLDER_SIGNATURES = ['context_engineering_is_the_way_to_go', 'skip_thought_signature_validator'];
const STATUS_NAMES = {
  400: 'INVALID_ARGUMENT',
  401: 'UNAUTHENTICATED',
  404: 'NOT_FOUND',
  429: 'RESOURCE_EXHAUSTED',
  500: 'INTERNAL',
  503: 'UNAVAILABLE'
};

const { getApiKey, supportsThinking } = openaiChat;

const sign = value => ({
  extra_content: { google: { thought_signature: encodeSignature({ value }) } }
});

/** Sign the first tool call, as only that one has a signature. */
const signCalls = toolCalls => toolCalls
  .map((call, index) => (index === 0 ? { ...sign(call.function), ...call } : call));

/**
 * Check the signature of each step in the current turn, which starts at the
 * last user message. Earlier turns may lack theirs.
 * @returns {string|null} Error message, or null if there is nothing wrong
 */
function checkSignatures(messages) {
  const turnStart = messages.findLastIndex(message => message?.role === 'user');
  for (const [index, message] of messages.entries()) {
    const call = message?.tool_calls?.[0];
    if (!call) {
      continue;
    }
    const signature = call.extra_content?.google?.thought_signature;
    if (!signature) {
      if (index < turnStart) {
        continue;
      }
      return 'Function call is missing a thought_signature in functionCall parts. This is required for tools to work ' +
        'correctly, and missing thought_signature may lead to degraded model performance. Additional data, ' +
        `function call \`default_api:${call.function?.name}\`, position ${index + 1}.`;
    }
    if (!PLACEHOLDER_SIGNATURES.includes(signature) && !decodeSignature(signature)) {
      return 'Thought signature is not valid.';
    }
  }
  return null;
}

function parseRequest(data) {
  const parsed = openaiChat.parseRequest(data);
  const error = parsed.error ?? checkSignatures(parsed.request.messages);
  return error ? { error } : parsed;
}

/** Unlike OpenAI's, errors are in an array. */
function encodeError(status, message) {
  return [{ error: { code: status, message, status: STATUS_NAMES[status] ?? 'UNKNOWN' } }];
}

const encodeStreamError = (status, message) => `data: ${JSON.stringify(encodeError(status, message))}\n\n`;

function encodeReply(reply, data) {
  const signed = reply.toolCalls ? { ...reply, toolCalls: signCalls(reply.toolCalls) } : reply;
  const encoded = openaiChat.encodeReply(signed, data);
  const [choice] = encoded.choices;
  if (!reply.toolCalls) {
    Object.assign(choice.message, sign(reply.content));
  }
  return { ...encoded, model: MODEL_NAME };
}

/** Get the deltas to stream. Tool calls come whole, and without an index. */
function getDeltas({ content, toolCalls }) {
  if (toolCalls) {
    return signCalls(toolCalls).map(call => ({ role: 'assistant', tool_calls: [call] }));
  }
  const tokens = splitText(content);
  return (tokens.length > 0 ? tokens : ['']).map((token, index, { length }) => ({
    role: 'assistant',
    content: token,
    ...(index === length - 1 && sign(content))
  }));
}

function encodeStream(reply, data) {
  const { encodeChunk, usage } = openaiChat.createChunkEncoder(reply, data, MODEL_NAME);
  const [start, ...tokens] = getDeltas(reply).map(delta => encodeChunk(delta));
  // The real API also ends streams of tool calls with `stop`
  const finishReason = openaiChat.getFinishReason({ ...reply, toolCalls: undefined });
  return {
    start,
    tokens,
    end: `${encodeChunk({ role: 'assistant', content: '' }, finishReason)}${usage}data: [DONE]\n\n`
  };
}

const models = [{ id: MODEL_NAME, object: 'model', owned_by: 'eliza-org' }];

const encodeModelList = () => ({ object: 'list', data: models });

export { encodeError, encodeModelList, encodeReply, encodeStream, encodeStreamError, getApiKey, models, parseRequest, supportsThinking };
