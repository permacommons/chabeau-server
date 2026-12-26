import http from 'http';
import crypto from 'crypto';
import fs from 'fs';
import { ElizaBot } from './eliza-bot.js';
import * as anthropicMessages from './lib/anthropic-messages.js';
import { editImages, encodePng, generateImage, readImage } from './lib/fake-image.js';
import { FailureCounter, THINKING_REFUSAL, getFailureMessage, parseFailCommand } from './lib/failures.js';
import * as geminiOpenai from './lib/gemini-openai.js';
import * as openaiChat from './lib/openai-chat.js';
import * as openaiResponses from './lib/openai-responses.js';
import { PromptCache } from './lib/prompt-cache.js';
import { limitReply } from './lib/reply.js';
import { findUserMessage, getContentText, handleToolCommand } from './lib/tool-calls.js';

const GEMINI_PATH = '/v1beta/openai';
const MAX_SOURCE_IMAGES = 16;
const MAX_LOGGED_IMAGE_LENGTH = 100;
const BASE_TOKEN_INTERVAL_MS = 20; // 50 tokens/second
const THINKING = 'The user would like a reply. I should consider what they said and put my answer in the form of a question.';
const REFUSAL = 'I can tell you more about that, but first';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-api-key, anthropic-version, anthropic-beta, anthropic-dangerous-direct-browser-access'
};

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...CORS_HEADERS });
  res.end(JSON.stringify(payload));
}

function sendError(res, status, message, protocol = openaiChat) {
  sendJson(res, status, protocol.encodeError(status, message, res.getHeader('request-id')));
}

function streamReply(res, { start, tokens, end }) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    ...CORS_HEADERS
  });
  res.write(start);

  let tokenIndex = 0;
  const interval = Math.max(1, Math.floor(BASE_TOKEN_INTERVAL_MS / global.streamingSpeedMultiplier));

  const timer = setInterval(() => {
    if (tokenIndex < tokens.length) {
      res.write(tokens[tokenIndex++]);
      return;
    }
    clearInterval(timer);
    res.end(end);
  }, interval);

  // Stop generating if the client disconnects mid-stream
  res.on('close', () => clearInterval(timer));
}

/**
 * Check the API key and parse the JSON body, answering the request itself if
 * either is unusable.
 * @returns {{data: any}|null} Parsed body, or null if an error was sent
 */
function readRequest(req, res, body, logStream, protocol) {
  const apiKey = protocol.getApiKey(req.headers);
  if (apiKey === null || apiKey === 'badtoken') {
    const message = apiKey === null ? "You didn't provide an API key." : 'Invalid API key provided.';
    sendError(res, 401, message, protocol);
    return null;
  }

  let data;
  try {
    data = JSON.parse(body);
  } catch {
    sendError(res, 400, 'Invalid JSON in request body.', protocol);
    return null;
  }
  logStream.write(`Body: ${JSON.stringify(data, shortenImage, 2)}\n`);
  return { data };
}

/** Keep inline images from flooding the request log. */
function shortenImage(key, value) {
  // OpenAI's format has data URLs, Anthropic's has the bare data
  const isImage = typeof value === 'string'
    && (value.startsWith('data:') || (key === 'data' && this.type === 'base64'));
  return isImage && value.length > MAX_LOGGED_IMAGE_LENGTH
    ? `${value.slice(0, MAX_LOGGED_IMAGE_LENGTH)}... (${value.length} characters)`
    : value;
}

/** Reply to a message, which may be a command. */
function getReply(input, request, userIndex, eliza, requestData) {
  if (input.trim() === 'refuse') {
    return { content: REFUSAL, refused: true };
  }
  const failure = parseFailCommand(input);
  if (failure?.kind === 'thinking') {
    return { content: "The request didn't ask to see my thinking." };
  }
  if (failure) {
    return { content: `Failures before this reply: ${failure.times}` };
  }
  const systemMessage = request.messages.find(msg => msg?.role === 'system');
  return handleToolCommand(request, userIndex) ?? {
    content: eliza.respond(input, {
      systemPrompt: getContentText(systemMessage?.content),
      rawPayload: requestData
    })
  };
}

/** Fail the way a message asked for. */
function sendFailure(res, { kind, retryAfter }, request, protocol, encodeStart) {
  if (kind === 'drop') {
    res.destroy();
    return;
  }
  if (kind === 'stream' && request.stream) {
    streamReply(res, {
      start: encodeStart(),
      tokens: [],
      end: protocol.encodeStreamError(529, getFailureMessage(529), res.getHeader('request-id'))
    });
    return;
  }
  const status = kind === 'stream' ? 529 : kind;
  if (retryAfter !== undefined) {
    res.setHeader('Retry-After', retryAfter);
  }
  sendError(res, status, getFailureMessage(status), protocol);
}

function handleChat(res, requestData, { eliza, promptCache, failures }, protocol) {
  const { request, error } = protocol.parseRequest(requestData);
  if (error) {
    sendError(res, 400, error, protocol);
    return;
  }

  const { messages } = request;
  const userIndex = findUserMessage(messages);
  if (userIndex === -1) {
    sendError(res, 400, 'No user message found.', protocol);
    return;
  }

  const input = getContentText(messages[userIndex].content);
  if (input === null) {
    sendError(res, 400, 'Message content must be a string or an array of content parts.', protocol);
    return;
  }

  const failure = parseFailCommand(input);
  if (failure?.kind === 'thinking' && protocol.requestsThinkingText(requestData)) {
    sendError(res, 400, THINKING_REFUSAL, protocol);
    return;
  }
  if (failure && failures.shouldFail([res.req.url, messages], failure.times)) {
    const encodeStart = () => protocol.encodeStream({ content: '' }, requestData, new PromptCache()).start;
    sendFailure(res, failure, request, protocol, encodeStart);
    return;
  }

  // `think` can go before any other message
  const [, afterThink] = /^\s*think\s+(\S.*)$/s.exec(input) ?? [];
  const message = afterThink ?? input;
  const reply = limitReply({
    ...getReply(message, {
      ...request,
      messages: messages.with(userIndex, { ...messages[userIndex], content: message })
    }, userIndex, eliza, requestData),
    ...(afterThink && protocol.supportsThinking(requestData) && { thinking: THINKING })
  }, request.maxTokens);

  if (request.stream) {
    streamReply(res, protocol.encodeStream(reply, requestData, promptCache));
  } else {
    sendJson(res, 200, protocol.encodeReply(reply, requestData, promptCache));
  }
}

function sendImage(res, image) {
  sendJson(res, 200, {
    created: Math.floor(Date.now() / 1000),
    data: [{ b64_json: encodePng(image).toString('base64') }],
    output_format: 'png',
    size: `${image.width}x${image.height}`
  });
}

function getImagePrompt(res, requestData) {
  const prompt = requestData?.prompt;
  if (typeof prompt === 'string' && prompt.trim() !== '') {
    return prompt;
  }
  sendError(res, 400, "'prompt' must be a non-empty string.");
  return null;
}

function handleImageGeneration(res, requestData) {
  const prompt = getImagePrompt(res, requestData);
  if (prompt !== null) {
    sendImage(res, generateImage(prompt, requestData.size));
  }
}

function handleImageEdit(res, requestData) {
  const prompt = getImagePrompt(res, requestData);
  if (prompt === null) {
    return;
  }

  const { images } = requestData;
  if (!Array.isArray(images) || images.length === 0 || images.length > MAX_SOURCE_IMAGES) {
    sendError(res, 400, `'images' must be an array of 1 to ${MAX_SOURCE_IMAGES} images.`);
    return;
  }

  const sources = [];
  for (const [index, image] of images.entries()) {
    const [, data] = /^data:image\/[\w.+-]+;base64,(.+)$/s.exec(image?.image_url) ?? [];
    const source = data && readImage(Buffer.from(data, 'base64'));
    if (!source) {
      sendError(res, 400, `'images[${index}].image_url' must be a base64 data URL of a PNG, JPEG or WebP image.`);
      return;
    }
    sources.push(source);
  }
  sendImage(res, editImages(prompt, sources, requestData.size));
}

/**
 * Create the HTTP server
 * @param {Object} options
 * @param {ElizaBot} options.eliza - Bot that generates responses
 * @param {string} options.logPath - File that requests are appended to
 */
function createServer({ eliza = new ElizaBot(), logPath = 'eliza.log' } = {}) {
  const logStream = fs.createWriteStream(logPath, { flags: 'a' });
  logStream.on('error', error => {
    console.error(`Request logging to ${logPath} failed:`, error.message);
  });

  const context = { eliza, promptCache: new PromptCache(), failures: new FailureCounter() };
  const postHandlers = {
    '/v1/chat/completions': (res, data) => handleChat(res, data, context, openaiChat),
    '/v1/responses': (res, data) => handleChat(res, data, context, openaiResponses),
    '/v1/messages': (res, data) => handleChat(res, data, context, anthropicMessages),
    [`${GEMINI_PATH}/chat/completions`]: (res, data) => handleChat(res, data, context, geminiOpenai),
    '/v1/images/generations': handleImageGeneration,
    '/v1/images/edits': handleImageEdit
  };

  const server = http.createServer((req, res) => {
    const { method } = req;
    const path = req.url.split('?')[0];
    // The APIs share some paths, where only Anthropic's clients send a version
    const isGemini = path.startsWith(`${GEMINI_PATH}/`);
    const isAnthropic = path === '/v1/messages'
      || (!isGemini && !Object.hasOwn(postHandlers, path) && 'anthropic-version' in req.headers);
    const openaiProtocol = path === '/v1/responses' ? openaiResponses : openaiChat;
    const otherProtocol = isGemini ? geminiOpenai : openaiProtocol;
    const protocol = isAnthropic ? anthropicMessages : otherProtocol;
    const modelsPath = isGemini ? `${GEMINI_PATH}/models` : '/v1/models';
    if (isAnthropic) {
      res.setHeader('request-id', `req_${crypto.randomBytes(12).toString('hex')}`);
    }

    logStream.write(`${'-'.repeat(70)}\n[${new Date().toISOString()}] ${method} ${path}\nHeaders: ${JSON.stringify(req.headers, null, 2)}\n`);

    if (method === 'OPTIONS') {
      res.writeHead(200, CORS_HEADERS);
      res.end();
      return;
    }

    if (path === '/health' && method === 'GET') {
      sendJson(res, 200, { status: 'healthy', timestamp: new Date().toISOString() });
      return;
    }

    if (path === modelsPath && method === 'GET') {
      sendJson(res, 200, protocol.encodeModelList());
      return;
    }

    const model = protocol.models.find(({ id }) => path === `${modelsPath}/${id.replace(/^models\//, '')}`);
    if (model && method === 'GET') {
      sendJson(res, 200, model);
      return;
    }

    if (method === 'POST' && Object.hasOwn(postHandlers, path)) {
      // Decode only once complete: a chunk may end inside a multibyte character
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        // Simulated request latency
        setTimeout(() => {
          if (res.destroyed) {
            return;
          }
          try {
            const request = readRequest(req, res, Buffer.concat(chunks).toString('utf8'), logStream, protocol);
            if (request) {
              postHandlers[path](res, request.data);
            }
          } catch (error) {
            console.error(`Failed to handle ${path}:`, error);
            if (res.headersSent) {
              res.end();
            } else {
              sendError(res, 500, 'Internal server error.', protocol);
            }
          }
        }, global.requestLatency);
      });
      return;
    }

    sendError(res, 404, 'Not found.', protocol);
  });

  server.on('close', () => logStream.end());
  return server;
}

export { createServer };
