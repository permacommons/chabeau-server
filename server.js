import http from 'http';
import fs from 'fs';
import { ElizaBot } from './eliza-bot.js';
import { IMAGE_MODEL_ID, editImages, encodePng, generateImage, readImage } from './lib/fake-image.js';
import { findUserMessage, getContentText, handleToolCommand } from './lib/tool-calls.js';

const MODEL_ID = 'eliza-1.0';
const MAX_SOURCE_IMAGES = 16;
const MAX_LOGGED_DATA_URI_LENGTH = 100;
const BASE_TOKEN_INTERVAL_MS = 20; // 50 tokens/second

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...CORS_HEADERS });
  res.end(JSON.stringify(payload));
}

function sendError(res, status, message, extra = {}) {
  sendJson(res, status, { error: { message, type: 'invalid_request_error', ...extra } });
}

// A reply has either `content` or `toolCalls`
const getFinishReason = reply => (reply.toolCalls ? 'tool_calls' : 'stop');

function sendCompletion(res, reply) {
  const message = reply.toolCalls
    ? { role: 'assistant', content: null, tool_calls: reply.toolCalls }
    : { role: 'assistant', content: reply.content };
  const completionTokens = (reply.content ?? JSON.stringify(reply.toolCalls)).split(' ').length;
  sendJson(res, 200, {
    id: `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: MODEL_ID,
    choices: [{
      index: 0,
      message,
      finish_reason: getFinishReason(reply)
    }],
    usage: {
      prompt_tokens: 10,
      completion_tokens: completionTokens,
      total_tokens: 10 + completionTokens
    }
  });
}

/** Split a reply into the deltas to stream, one per token. */
function getDeltas({ content, toolCalls }) {
  if (!toolCalls) {
    // Tokens are words, each keeping its trailing space
    return content.split(/(?<= )/).map(token => ({ content: token }));
  }
  return toolCalls.flatMap(({ function: { name, arguments: args }, ...call }, index) => [
    { tool_calls: [{ index, ...call, function: { name, arguments: '' } }] },
    ...args.match(/.{1,8}/gsu).map(part => ({ tool_calls: [{ index, function: { arguments: part } }] }))
  ]);
}

function streamCompletion(res, reply) {
  const id = `chatcmpl-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const sendChunk = (delta, finishReason = null) => {
    res.write(`data: ${JSON.stringify({
      id,
      object: 'chat.completion.chunk',
      created,
      model: MODEL_ID,
      choices: [{ index: 0, delta, finish_reason: finishReason }]
    })}\n\n`);
  };

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    ...CORS_HEADERS
  });
  sendChunk({ role: 'assistant', content: reply.toolCalls ? null : '' });

  const deltas = getDeltas(reply);
  let deltaIndex = 0;
  const interval = Math.max(1, Math.floor(BASE_TOKEN_INTERVAL_MS / global.streamingSpeedMultiplier));

  const timer = setInterval(() => {
    if (deltaIndex < deltas.length) {
      sendChunk(deltas[deltaIndex++]);
      return;
    }
    clearInterval(timer);
    sendChunk({}, getFinishReason(reply));
    res.end('data: [DONE]\n\n');
  }, interval);

  // Stop generating if the client disconnects mid-stream
  res.on('close', () => clearInterval(timer));
}

/**
 * Check the API key and parse the JSON body, answering the request itself if
 * either is unusable.
 * @returns {{data: any}|null} Parsed body, or null if an error was sent
 */
function readRequest(req, res, body, logStream) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    sendError(res, 401, "You didn't provide an API key.", { code: 'invalid_api_key' });
    return null;
  }
  if (authHeader === 'Bearer badtoken') {
    sendError(res, 401, 'Invalid API key provided.', { code: 'invalid_api_key' });
    return null;
  }

  let data;
  try {
    data = JSON.parse(body);
  } catch {
    sendError(res, 400, 'Invalid JSON in request body.');
    return null;
  }
  logStream.write(`Body: ${JSON.stringify(data, shortenDataUri, 2)}\n`);
  return { data };
}

/** Keep inline images from flooding the request log. */
function shortenDataUri(key, value) {
  if (typeof value === 'string' && value.startsWith('data:') && value.length > MAX_LOGGED_DATA_URI_LENGTH) {
    return `${value.slice(0, MAX_LOGGED_DATA_URI_LENGTH)}... (${value.length} characters)`;
  }
  return value;
}

function handleChatCompletion(res, requestData, eliza) {
  const messages = requestData?.messages ?? [];
  if (!Array.isArray(messages)) {
    sendError(res, 400, "'messages' must be an array.");
    return;
  }

  const userIndex = findUserMessage(messages);
  if (userIndex === -1) {
    sendError(res, 400, 'No user message found.');
    return;
  }

  const input = getContentText(messages[userIndex].content);
  if (input === null) {
    sendError(res, 400, 'Message content must be a string or an array of content parts.');
    return;
  }

  const systemMessage = messages.find(msg => msg?.role === 'system');
  const reply = handleToolCommand(requestData, userIndex) ?? {
    content: eliza.respond(input, {
      systemPrompt: getContentText(systemMessage?.content),
      rawPayload: requestData
    })
  };

  if (requestData.stream) {
    streamCompletion(res, reply);
  } else {
    sendCompletion(res, reply);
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

  const postHandlers = {
    '/v1/chat/completions': (res, data) => handleChatCompletion(res, data, eliza),
    '/v1/images/generations': handleImageGeneration,
    '/v1/images/edits': handleImageEdit
  };

  const server = http.createServer((req, res) => {
    const { method } = req;
    const path = req.url.split('?')[0];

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

    if (path === '/v1/models' && method === 'GET') {
      sendJson(res, 200, {
        object: 'list',
        data: [MODEL_ID, IMAGE_MODEL_ID].map(id => ({
          id,
          object: 'model',
          created: 1677610602,
          owned_by: 'eliza-org',
          permission: [],
          root: id,
          parent: null
        }))
      });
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
            const request = readRequest(req, res, Buffer.concat(chunks).toString('utf8'), logStream);
            if (request) {
              postHandlers[path](res, request.data);
            }
          } catch (error) {
            console.error(`Failed to handle ${path}:`, error);
            if (res.headersSent) {
              res.end();
            } else {
              sendError(res, 500, 'Internal server error.', { type: 'server_error' });
            }
          }
        }, global.requestLatency);
      });
      return;
    }

    sendError(res, 404, 'Not found.');
  });

  server.on('close', () => logStream.end());
  return server;
}

export { createServer };
