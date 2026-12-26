// Wire format of OpenAI's Responses API, without its storage of responses.
// Requests are converted to the format of Chat Completions, which the rest of
// the server works with.
import crypto from 'crypto';
import { extendHash, hash } from './anthropic-prompt.js';
import { encodeError, encodeModelList, getApiKey, models } from './openai-chat.js';
import { MODEL_ID, countTokens, estimateTokens, splitArguments, splitText } from './reply.js';
import { decodeSignature, encodeSignature } from './thinking.js';

const MIN_OUTPUT_TOKENS = 16;
const ROLES = ['user', 'assistant', 'system', 'developer'];

const createId = prefix => `${prefix}_${crypto.randomBytes(12).toString('hex')}`;

/** Replies always have reasoning if asked to think. Its text is opt-in. */
const supportsThinking = () => true;
const requestsThinkingText = data => Boolean(data.reasoning?.summary);

/** Get the input as a list of items. Text is short for a user message. */
const getItems = ({ input }) => (typeof input === 'string' ? [{ role: 'user', content: input }] : input);

const getType = item => item?.type ?? 'message';

function convertContent(content) {
  if (!Array.isArray(content)) {
    return content;
  }
  return content.flatMap(part => {
    switch (part?.type) {
      case 'input_text':
      case 'output_text':
        return [{ type: 'text', text: part.text }];
      case 'refusal':
        return [{ type: 'text', text: part.refusal }];
      case 'input_image':
        return [{ type: 'image_url', image_url: { url: part.image_url } }];
      default:
        return [];
    }
  });
}

/** Convert a tool result. Its images follow in a user message. */
function convertResult({ call_id: id, output }) {
  const content = convertContent(output);
  const images = Array.isArray(content) ? content.filter(({ type }) => type === 'image_url') : [];
  return [
    { role: 'tool', tool_call_id: id, content: images.length > 0 ? content.filter(part => !images.includes(part)) : content },
    ...(images.length > 0 ? [{ role: 'user', content: images }] : [])
  ];
}

function convertItems(items) {
  const messages = [];
  let previousType = null;
  for (const item of items) {
    const type = getType(item);
    if (type === 'message') {
      messages.push({ role: item.role === 'developer' ? 'system' : item.role, content: convertContent(item.content) });
    } else if (type === 'function_call') {
      if (previousType !== 'function_call') {
        messages.push({ role: 'assistant', content: null, tool_calls: [] });
      }
      messages.at(-1).tool_calls.push({
        id: item.call_id,
        type: 'function',
        function: { name: item.name, arguments: item.arguments }
      });
    } else if (type === 'function_call_output') {
      messages.push(...convertResult(item));
    }
    previousType = type;
  }
  return messages;
}

/** Get the message for an input item the API would reject, or null. */
function checkItem(item, index) {
  const param = `input[${index}]`;
  switch (getType(item)) {
    case 'message':
      if (!ROLES.includes(item?.role)) {
        return `Invalid value: '${param}.role'. Supported values are: ${ROLES.join(', ')}.`;
      }
      return typeof item.content === 'string' || Array.isArray(item.content)
        ? null
        : `Invalid type for '${param}.content': expected a string or an array.`;
    case 'function_call':
      return ['call_id', 'name', 'arguments'].every(field => typeof item[field] === 'string')
        ? null
        : `'${param}' must have a 'call_id', 'name' and 'arguments'.`;
    case 'function_call_output':
      return typeof item.call_id === 'string' && (typeof item.output === 'string' || Array.isArray(item.output))
        ? null
        : `'${param}' must have a 'call_id' and 'output'.`;
    case 'reasoning':
      return null;
    default:
      return `Invalid value: '${item.type}'. '${param}.type' is not supported.`;
  }
}

/** Check that every tool call has a result after it, and the other way around. */
function checkCalls(items) {
  const open = new Set();
  for (const item of items) {
    if (item.type === 'function_call') {
      open.add(item.call_id);
    } else if (item.type === 'function_call_output' && !open.delete(item.call_id)) {
      return `No tool call found for function call output with call_id ${item.call_id}.`;
    }
  }
  const [missing] = open;
  return missing === undefined ? null : `No tool output found for function call ${missing}.`;
}

/** Hash what comes before a position in the input, except for reasoning. */
function hashPrefix({ tools, instructions }, items) {
  return [
    ...(Array.isArray(tools) ? tools : []).map(block => ({ section: 'tools', block })),
    ...(instructions ? [{ section: 'instructions', block: instructions }] : []),
    ...items.filter(({ type }) => type !== 'reasoning').map(block => ({ section: 'input', block }))
  ].reduce(extendHash, '');
}

/** Check that reasoning was sent back unchanged, after the same input as before. */
function checkReasoning(data, items) {
  for (const [index, item] of items.entries()) {
    if (item.type !== 'reasoning') {
      continue;
    }
    const encrypted = decodeSignature(item.encrypted_content ?? '');
    const summary = item.summary?.[0]?.text;
    if (!encrypted || (summary !== undefined && hash(summary) !== encrypted.thinking)) {
      return `The encrypted content for item ${item.id} could not be verified.`;
    }
    if (encrypted.prefix !== hashPrefix(data, items.slice(0, index))) {
      return `The input before reasoning item ${item.id} has changed.`;
    }
  }
  return null;
}

/**
 * Check a request and convert it to the format of Chat Completions.
 * @returns {{request: Object}|{error: string}}
 */
function parseRequest(data) {
  const items = getItems(data ?? {});
  if (!Array.isArray(items)) {
    return { error: "'input' must be a string or an array." };
  }
  if (data.store === true || data.previous_response_id) {
    return { error: "Responses are not stored. Leave out 'store' and 'previous_response_id'." };
  }
  const maxTokens = data.max_output_tokens ?? Infinity;
  if (maxTokens !== Infinity && (!Number.isInteger(maxTokens) || maxTokens < MIN_OUTPUT_TOKENS)) {
    return { error: `'max_output_tokens' must be an integer of at least ${MIN_OUTPUT_TOKENS}.` };
  }
  let error = null;
  for (const [index, item] of items.entries()) {
    error ??= checkItem(item, index);
  }
  error ??= checkCalls(items) ?? checkReasoning(data, items);
  if (error) {
    return { error };
  }

  const { instructions, tools } = data;
  return {
    request: {
      stream: data.stream,
      maxTokens,
      messages: [
        ...(instructions ? [{ role: 'system', content: instructions }] : []),
        ...convertItems(items)
      ],
      tools: (Array.isArray(tools) ? tools : []).filter(tool => tool?.type === 'function').map(tool => ({
        type: 'function',
        function: { name: tool.name, description: tool.description, parameters: tool.parameters }
      }))
    }
  };
}

/** Get the finished output items of a reply. */
function encodeItems(reply, data) {
  const { thinking, content, toolCalls, refused, cutOff } = reply;
  const status = cutOff ? 'incomplete' : 'completed';
  const items = [];
  if (thinking) {
    items.push({
      id: createId('rs'),
      type: 'reasoning',
      summary: requestsThinkingText(data) ? [{ type: 'summary_text', text: thinking }] : [],
      encrypted_content: encodeSignature({ prefix: hashPrefix(data, getItems(data)), thinking: hash(thinking) })
    });
  }
  if (toolCalls) {
    items.push(...toolCalls.map(({ id, function: { name, arguments: args } }) => ({
      id: createId('fc'), type: 'function_call', status, call_id: id, name, arguments: args
    })));
  } else if (content) {
    items.push({
      id: createId('msg'),
      type: 'message',
      status,
      role: 'assistant',
      phase: 'final_answer',
      content: [refused ? { type: 'refusal', refusal: content } : { type: 'output_text', text: content, annotations: [], logprobs: [] }]
    });
  }
  return items;
}

const encodeResponse = (data, fields) => ({
  id: createId('resp'),
  object: 'response',
  created_at: Math.floor(Date.now() / 1000),
  status: 'in_progress',
  error: null,
  incomplete_details: null,
  instructions: data.instructions ?? null,
  max_output_tokens: data.max_output_tokens ?? null,
  model: MODEL_ID,
  output: [],
  previous_response_id: null,
  store: false,
  tools: data.tools ?? [],
  usage: null,
  ...fields
});

function encodeOutcome(reply, data, output) {
  const inputTokens = estimateTokens([data.instructions, data.input, data.tools]);
  const outputTokens = countTokens(reply);
  return {
    status: reply.cutOff ? 'incomplete' : 'completed',
    incomplete_details: reply.cutOff ? { reason: 'max_output_tokens' } : null,
    output,
    usage: {
      input_tokens: inputTokens,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: outputTokens,
      output_tokens_details: { reasoning_tokens: splitText(reply.thinking).length },
      total_tokens: inputTokens + outputTokens
    }
  };
}

const encodeReply = (reply, data) => encodeResponse(data, encodeOutcome(reply, data, encodeItems(reply, data)));

/** Get the events for the parts of an output item, as [type, fields] pairs. */
function getItemEvents(item) {
  if (item.type === 'function_call') {
    return [
      ...splitArguments(item.arguments).map(delta => ['function_call_arguments.delta', { delta }]),
      ['function_call_arguments.done', { arguments: item.arguments }]
    ];
  }
  if (item.type === 'reasoning') {
    return item.summary.flatMap((part, index) => [
      ['reasoning_summary_part.added', { summary_index: index, part: { ...part, text: '' } }],
      ...splitText(part.text).map(delta => ['reasoning_summary_text.delta', { summary_index: index, delta }]),
      ['reasoning_summary_text.done', { summary_index: index, text: part.text }],
      ['reasoning_summary_part.done', { summary_index: index, part }]
    ]);
  }
  return item.content.flatMap((part, index) => {
    const [name, field] = part.type === 'refusal' ? ['refusal', 'refusal'] : ['output_text', 'text'];
    return [
      ['content_part.added', { content_index: index, part: { ...part, [field]: '' } }],
      ...splitText(part[field]).map(delta => [`${name}.delta`, { content_index: index, delta }]),
      [`${name}.done`, { content_index: index, [field]: part[field] }],
      ['content_part.done', { content_index: index, part }]
    ];
  });
}

/** Get an output item as it is before its parts arrive. */
const startItem = item => ({
  ...item,
  ...(item.type === 'reasoning' && { summary: [], encrypted_content: '' }),
  ...(item.type === 'function_call' && { status: 'in_progress', arguments: '' }),
  ...(item.type === 'message' && { status: 'in_progress', content: [] })
});

/**
 * Encode a reply as server-sent events.
 * @returns {{start: string, tokens: string[], end: string}}
 */
const encodeStreamError = (status, message) =>
  `event: error\ndata: ${JSON.stringify({ type: 'error', code: 'server_error', message, param: null })}\n\n`;

function encodeStream(reply, data) {
  let sequenceNumber = 0;
  const encodeEvent = (name, fields) => {
    const type = `response.${name}`;
    return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields, sequence_number: sequenceNumber++ })}\n\n`;
  };
  const response = encodeResponse(data);
  const items = encodeItems(reply, data);
  const outcome = encodeOutcome(reply, data, items);
  return {
    start: encodeEvent('created', { response }) + encodeEvent('in_progress', { response }),
    tokens: items.flatMap((item, index) => [
      encodeEvent('output_item.added', { output_index: index, item: startItem(item) }),
      ...getItemEvents(item).map(([name, fields]) => encodeEvent(name, { item_id: item.id, output_index: index, ...fields })),
      encodeEvent('output_item.done', { output_index: index, item })
    ]),
    end: encodeEvent(outcome.status, { response: { ...response, ...outcome } })
  };
}

export { encodeError, encodeModelList, encodeReply, encodeStream, encodeStreamError, getApiKey, models, parseRequest, requestsThinkingText, supportsThinking };
