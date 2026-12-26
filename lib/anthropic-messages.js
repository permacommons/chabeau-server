// Wire format of Anthropic's Messages API. Requests are converted to OpenAI's
// format, which the rest of the server works with.
import crypto from 'crypto';
import { MODEL_CREATED, MODEL_ID, PROMPT_TOKENS, countTokens, splitArguments, splitText } from './reply.js';

const ROLES = ['user', 'assistant', 'system'];
const ERROR_TYPES = {
  401: 'authentication_error',
  404: 'not_found_error',
  500: 'api_error'
};

const getStopReason = reply => (reply.toolCalls ? 'tool_use' : 'end_turn');

function getApiKey(headers) {
  return headers['x-api-key'] || (/^Bearer (.*)$/.exec(headers.authorization ?? '')?.[1] ?? null);
}

const isContent = content => typeof content === 'string' || Array.isArray(content);

const getBlocks = (content, type) => (Array.isArray(content) ? content : []).filter(block => block?.type === type);

function getText(content) {
  return typeof content === 'string'
    ? content
    : getBlocks(content, 'text').map(block => block.text).filter(text => typeof text === 'string').join('\n');
}

const convertImages = content => getBlocks(content, 'image').map(({ source }) => ({
  type: 'image_url',
  image_url: { url: source?.type === 'base64' ? `data:${source.media_type};base64,${source.data}` : source?.url }
}));

function convertAssistantMessage({ role, content }) {
  const toolCalls = getBlocks(content, 'tool_use').map(({ id, name, input }) => ({
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(input) }
  }));
  return { role, content: getText(content), ...(toolCalls.length > 0 && { tool_calls: toolCalls }) };
}

/**
 * Convert a user message, which holds tool results and what the user wrote.
 * Text goes last and by itself, as an image right after tool results is taken
 * to belong to them.
 */
function convertUserMessage({ role, content }) {
  const results = getBlocks(content, 'tool_result');
  const images = [...results.flatMap(result => convertImages(result.content)), ...convertImages(content)];
  const text = getText(content);
  return [
    ...results.map(result => ({
      role: 'tool',
      tool_call_id: result.tool_use_id,
      content: getText(result.content)
    })),
    ...(images.length > 0 ? [{ role, content: images }] : []),
    ...(text !== '' ? [{ role, content: text }] : [])
  ];
}

/**
 * Check a request and convert it to OpenAI's format.
 * @returns {{request: Object}|{error: string}}
 */
function parseRequest(data) {
  for (const field of ['model', 'messages', 'max_tokens']) {
    if (data?.[field] === undefined) {
      return { error: `${field}: Field required` };
    }
  }
  const { system, messages, tools } = data;
  if (!Number.isInteger(data.max_tokens) || data.max_tokens < 1) {
    return { error: 'max_tokens: Input should be a positive integer' };
  }
  if (!Array.isArray(messages)) {
    return { error: 'messages: Input should be a valid list' };
  }
  for (const [index, message] of messages.entries()) {
    if (!ROLES.includes(message?.role)) {
      return { error: `messages.${index}.role: Input should be one of ${ROLES.join(', ')}` };
    }
    if (!isContent(message.content)) {
      return { error: `messages.${index}.content: Input should be a string or a list of content blocks` };
    }
  }

  return {
    request: {
      stream: data.stream,
      messages: [
        ...(system ? [{ role: 'system', content: getText(system) }] : []),
        ...messages.flatMap(message => (message.role === 'assistant'
          ? [convertAssistantMessage(message)]
          : convertUserMessage(message)))
      ],
      tools: (Array.isArray(tools) ? tools : []).map(tool => ({
        type: 'function',
        function: { name: tool?.name, description: tool?.description, parameters: tool?.input_schema }
      }))
    }
  };
}

function encodeError(status, message, requestId) {
  return {
    type: 'error',
    error: { type: ERROR_TYPES[status] ?? 'invalid_request_error', message },
    request_id: requestId
  };
}

const encodeMessage = fields => ({
  id: `msg_${crypto.randomBytes(12).toString('hex')}`,
  type: 'message',
  role: 'assistant',
  model: MODEL_ID,
  content: [],
  stop_reason: null,
  stop_sequence: null,
  ...fields
});

const encodeUsage = outputTokens => ({
  input_tokens: PROMPT_TOKENS,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: outputTokens
});

/** Parse tool arguments. Malformed ones stay a string, to test how clients cope. */
function parseArguments(args) {
  try {
    return JSON.parse(args);
  } catch {
    return args;
  }
}

const encodeToolUse = ({ id, function: { name } }, input) => ({
  type: 'tool_use',
  id: id.replace(/^call_/, 'toolu_'),
  name,
  input
});

function encodeReply(reply) {
  return encodeMessage({
    content: reply.toolCalls
      ? reply.toolCalls.map(call => encodeToolUse(call, parseArguments(call.function.arguments)))
      : [{ type: 'text', text: reply.content }],
    stop_reason: getStopReason(reply),
    usage: encodeUsage(countTokens(reply))
  });
}

/**
 * Encode a reply as server-sent events.
 * @returns {{start: string, tokens: string[], end: string}}
 */
function encodeStream(reply) {
  const encodeEvent = (type, fields) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
  const encodeBlock = (index, block, deltas) => [
    encodeEvent('content_block_start', { index, content_block: block }),
    ...deltas.map(delta => encodeEvent('content_block_delta', { index, delta })),
    encodeEvent('content_block_stop', { index })
  ];

  return {
    start: encodeEvent('message_start', { message: encodeMessage({ usage: encodeUsage(1) }) }) + encodeEvent('ping'),
    tokens: reply.toolCalls
      ? reply.toolCalls.flatMap((call, index) => encodeBlock(
        index,
        encodeToolUse(call, {}),
        splitArguments(call.function.arguments).map(part => ({ type: 'input_json_delta', partial_json: part }))
      ))
      : encodeBlock(
        0,
        { type: 'text', text: '' },
        splitText(reply.content).map(text => ({ type: 'text_delta', text }))
      ),
    end: encodeEvent('message_delta', {
      delta: { stop_reason: getStopReason(reply), stop_sequence: null },
      usage: { output_tokens: countTokens(reply) }
    }) + encodeEvent('message_stop')
  };
}

const models = [{
  type: 'model',
  id: MODEL_ID,
  display_name: 'ELIZA 1.0',
  created_at: new Date(MODEL_CREATED * 1000).toISOString(),
  max_input_tokens: 200000,
  max_tokens: 64000
}];

const encodeModelList = () => ({
  data: models,
  has_more: false,
  first_id: models[0].id,
  last_id: models.at(-1).id
});

export { encodeError, encodeModelList, encodeReply, encodeStream, getApiKey, models, parseRequest };
