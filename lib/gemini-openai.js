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

const { getApiKey } = openaiChat;

const getThinkingConfig = data => data.extra_body?.google?.thinking_config;
const requestsThinkingText = data => getThinkingConfig(data)?.include_thoughts === true;
/** There is no sign of thinking unless its text is requested. */
const supportsThinking = requestsThinkingText;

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
  if (data?.reasoning_effort != null && getThinkingConfig(data)) {
    return { error: 'Only one of reasoning_effort and thinking_config can be set.' };
  }
  const parsed = openaiChat.parseRequest(data);
  const error = parsed.error ?? checkSignatures(parsed.request.messages);
  return error ? { error } : parsed;
}

/** Unlike OpenAI's, errors are in an array. */
function encodeError(status, message) {
  return [{ error: { code: status, message, status: STATUS_NAMES[status] ?? 'UNKNOWN' } }];
}

const encodeStreamError = (status, message) => `data: ${JSON.stringify(encodeError(status, message))}\n\n`;

/** Thinking is only part of the total. */
function encodeUsage(reply, data) {
  const { completion_tokens: completionTokens, cost: _, ...usage } = openaiChat.encodeUsage(reply, data);
  return { ...usage, completion_tokens: completionTokens - splitText(reply.thinking).length };
}

function encodeReply(reply, data) {
  const signed = reply.toolCalls ? { ...reply, toolCalls: signCalls(reply.toolCalls) } : reply;
  const encoded = openaiChat.encodeReply(signed, data);
  const [choice] = encoded.choices;
  if (!reply.toolCalls) {
    Object.assign(choice.message, sign(reply.content));
  }
  if (reply.thinking) {
    choice.message.content = `<thought>${reply.thinking}</thought>${reply.content ?? ''}`;
  }
  return { ...encoded, model: MODEL_NAME, usage: encodeUsage(reply, data) };
}

/**
 * Get the deltas to stream. Tool calls come whole, and without an index.
 * Thinking is part of the text, where the closing tag comes with the answer.
 */
function getDeltas({ thinking, content, toolCalls }) {
  const thoughts = splitText(thinking && `<thought>${thinking}`).map(token => ({ role: 'assistant', content: token }));
  if (toolCalls) {
    return [
      ...thoughts,
      ...(thinking ? [{ role: 'assistant', content: '</thought>' }] : []),
      ...signCalls(toolCalls).map(call => ({ role: 'assistant', tool_calls: [call] }))
    ];
  }
  const tokens = splitText(thinking ? `</thought>${content}` : content);
  const answer = (tokens.length > 0 ? tokens : ['']).map((token, index, { length }) => ({
    role: 'assistant',
    content: token,
    ...(index === length - 1 && sign(content))
  }));
  return [...thoughts, ...answer];
}

function encodeStream(reply, data) {
  const { encodeChunk, usage } = openaiChat.createChunkEncoder(reply, data, MODEL_NAME, encodeUsage(reply, data));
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

export { encodeError, encodeModelList, encodeReply, encodeStream, encodeStreamError, getApiKey, models, parseRequest, requestsThinkingText, supportsThinking };
