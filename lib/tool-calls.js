// Tool calls scripted by the user, and replies that report their results
import crypto from 'crypto';
import { IMAGE_MODEL_ID } from './fake-image.js';

const MAX_RESULT_LENGTH = 1000;
const CALL_LINE = /^call\s+([\w.-]+)(?:\s+(\{.*))?$/;
const USAGE = 'Write one tool call per line, as `call <tool> {"argument": "value"}`. ' +
  'Calls on neighboring lines run together; put `then` on a line of its own to wait for their results first.';

const SUBJECTS = [
  'a red fox', 'a lighthouse', 'a teapot', 'a paper boat', 'a sleepy owl', 'a hot-air balloon',
  'a cactus', 'a steam train', 'a jellyfish', 'a mountain hut', 'a robot gardener', 'a violin'
];
const SIZES = ['512x512', '640x360', '360x640', '800x300'];
const EDITS = ['add a hat', 'make it night', 'add falling snow', 'paint it in watercolors', 'add a rainbow'];

/** Pick distinct random entries. */
const pick = (list, count) => list
  .map(value => ({ value, order: Math.random() }))
  .sort((a, b) => a.order - b.order)
  .slice(0, count)
  .map(({ value }) => value);

// Commands that work with images in rounds of tool calls. Each request builds
// the rounds anew, so only the calls it returns get their random choices used.
const IMAGE_SEQUENCES = {
  ';': ({ generate }) => [
    generate(1)
  ],
  ';;': ({ generate, edit, view }) => [
    generate(1),
    [edit('$image')],
    [view('$image')]
  ],
  ';;;': ({ generate, combine, edit, view }) => [
    generate(2),
    [combine('$image2', '$image')],
    [view('$image')],
    [edit('$image'), ...generate(1)],
    [view('$image2', '$image')]
  ]
};

/**
 * Get the text of a message's content, which the OpenAI API allows to be
 * either a string or an array of typed parts.
 * @returns {string|null} Text, or null if the content is neither
 */
function getContentText(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter(part => part?.type === 'text' && typeof part.text === 'string')
      .map(part => part.text)
      .join('\n');
  }
  return null;
}

const getImageUrls = message => (Array.isArray(message?.content) ? message.content : [])
  .filter(part => part?.type === 'image_url')
  .map(part => part.image_url?.url);

/**
 * Find the message to reply to: the last one from the user. Tool results can't
 * hold images in this API, so clients put those in a user message right after
 * the results, which is not a message to reply to.
 * @returns {number} Index, or -1 if there is no user message
 */
function findUserMessage(messages) {
  return messages.findLastIndex((message, index) => message?.role === 'user'
    && !(messages[index - 1]?.role === 'tool' && getImageUrls(message).length > 0));
}

const getOfferedTools = request => (Array.isArray(request.tools) ? request.tools : [])
  .map(tool => tool?.function)
  .filter(tool => typeof tool?.name === 'string');

function listTools(tools) {
  if (tools.length === 0) {
    return 'No tools were offered in this request.';
  }
  const lines = tools.map(({ name, parameters }) => {
    const args = Object.keys(parameters?.properties ?? {})
      .map(arg => `\`${arg}\`${parameters.required?.includes(arg) ? '' : ' (optional)'}`);
    return `- \`${name}\`: ${args.join(', ') || 'no arguments'}`;
  });
  return `Tools offered in this request:\n\n${lines.join('\n')}`;
}

/**
 * Parse a script of tool calls into rounds of calls that run together.
 * @returns {Array|null|undefined} Rounds, null if the script has a mistake, or
 *   undefined if the input isn't a script
 */
function parseScript(input, tools) {
  const parseCall = line => {
    const [, name, args] = CALL_LINE.exec(line) ?? [];
    // Without arguments, only a known tool sets a call apart from "call me"
    return name && (args || tools.some(tool => tool.name === name)) ? { name, args: args ?? '{}' } : null;
  };

  const lines = input.split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.length || !parseCall(lines[0])) {
    return undefined;
  }
  const rounds = [[]];
  for (const line of lines) {
    if (line === 'then') {
      rounds.push([]);
      continue;
    }
    const call = parseCall(line);
    if (!call) {
      return null;
    }
    rounds.at(-1).push(call);
  }
  return rounds.every(round => round.length > 0) ? rounds : null;
}

/**
 * Build the rounds of an image sequence for the tools the client offers.
 * @returns {{rounds: Array}|{missing: string[]}} Rounds, or the tools it lacks
 */
function buildImageSequence(command, tools) {
  const missing = new Set();
  const call = (suffix, args) => {
    const tool = tools.find(({ name }) => name.endsWith(suffix));
    if (!tool) {
      missing.add(suffix);
    }
    return { name: tool?.name, args: JSON.stringify(args) };
  };
  const prompt = (text, images) => call('run_prompt', {
    model: IMAGE_MODEL_ID, prompt: text, ...(images && { input_images: images })
  });

  const rounds = IMAGE_SEQUENCES[command]({
    generate: count => pick(SUBJECTS, count).map(subject => prompt(`${subject} ${pick(SIZES, 1)[0]}`)),
    edit: image => prompt(pick(EDITS, 1)[0], [image]),
    combine: (...images) => prompt('combine these images', images),
    view: (...images) => call('view_image', { images })
  });
  return missing.size > 0 ? { missing: [...missing] } : { rounds };
}

/**
 * Replace `$image` with the ID of the image the client mentioned last,
 * `$image2` with the one before it, and so on.
 */
function fillInImageIds(args, messages) {
  const text = messages.map(message => getContentText(message?.content) ?? '').join('\n');
  const newestFirst = [...new Set((text.match(/\bimg_[0-9a-f]+\b/g) ?? []).reverse())];
  return args.replace(/\$image(\d*)/g, (placeholder, number) => newestFirst[(number || 1) - 1] ?? placeholder);
}

function describeImage(url) {
  const [, type, data] = /^data:([^;,]+);base64,(.*)$/s.exec(url) ?? [];
  if (!data) {
    return `not inline: ${url}`;
  }
  const bytes = Buffer.from(data, 'base64');
  const isPng = bytes.length >= 24 && bytes.toString('latin1', 1, 4) === 'PNG';
  const size = isPng ? `, ${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}` : '';
  return `${type}${size}, ${bytes.length} bytes`;
}

function reportResults(messages) {
  const names = new Map(messages
    .flatMap(message => message?.tool_calls ?? [])
    .map(call => [call?.id, call?.function?.name]));

  const sections = messages.filter(message => message?.role === 'tool').map(message => {
    const text = getContentText(message.content) ?? '';
    const shown = text.length > MAX_RESULT_LENGTH
      ? `${text.slice(0, MAX_RESULT_LENGTH)}\n... (${text.length} characters)`
      : text;
    const longestFence = Math.max(2, ...(shown.match(/`+/g) ?? []).map(run => run.length));
    const fence = '`'.repeat(longestFence + 1);
    return `\`${names.get(message.tool_call_id) ?? 'unknown tool'}\` returned:\n\n${fence}\n${shown}\n${fence}`;
  });

  const images = messages.flatMap(getImageUrls);
  if (images.length > 0) {
    sections.push(`Images I was shown:\n\n${images.map(url => `- ${describeImage(url)}`).join('\n')}`);
  }
  return sections.join('\n\n') || 'I called the tools, but got no results.';
}

/**
 * Reply to the tool commands: `tools` lists the offered tools, a script of
 * `call` lines runs them, and `;` to `;;;` run ready-made image sequences. Finished rounds are counted from the conversation,
 * so the server keeps no state between requests.
 * @param {Object} request - Chat completion request
 * @param {number} userIndex - Index of the message to reply to
 * @returns {{content: string}|{toolCalls: Array}|null} Reply, or null if the
 *   message isn't a tool command
 */
function handleToolCommand(request, userIndex) {
  const { messages } = request;
  const input = (getContentText(messages[userIndex].content) ?? '').trim();
  const tools = getOfferedTools(request);
  if (input === 'tools') {
    return { content: listTools(tools) };
  }

  const followUps = messages.slice(userIndex + 1);
  const finished = followUps.filter(message => message?.tool_calls?.length > 0).length;

  let rounds;
  if (Object.hasOwn(IMAGE_SEQUENCES, input)) {
    const sequence = buildImageSequence(input, tools);
    if (sequence.missing) {
      const names = sequence.missing.map(name => `\`${name}\``).join(' and ');
      return { content: `\`${input}\` needs a tool named like ${names}. ${listTools(tools)}` };
    }
    ({ rounds } = sequence);
  } else {
    rounds = parseScript(input, tools);
  }
  if (rounds === undefined) {
    return null;
  }
  if (rounds === null) {
    return { content: USAGE };
  }

  if (finished >= rounds.length) {
    return { content: reportResults(followUps) };
  }
  if (tools.length === 0) {
    return { content: listTools(tools) };
  }
  return {
    toolCalls: rounds[finished].map(({ name, args }) => ({
      id: `call_${crypto.randomBytes(12).toString('hex')}`,
      type: 'function',
      function: { name, arguments: fillInImageIds(args, messages) }
    }))
  };
}

export { findUserMessage, getContentText, handleToolCommand };
