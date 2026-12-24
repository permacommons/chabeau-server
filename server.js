import http from 'http';
import fs from 'fs';
import { ElizaBot } from './eliza-bot.js';

const MODEL_ID = 'eliza-1.0';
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

function sendCompletion(res, content) {
  const completionTokens = content.split(' ').length;
  sendJson(res, 200, {
    id: `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: MODEL_ID,
    choices: [{
      index: 0,
      message: { role: 'assistant', content },
      finish_reason: 'stop'
    }],
    usage: {
      prompt_tokens: 10,
      completion_tokens: completionTokens,
      total_tokens: 10 + completionTokens
    }
  });
}

function streamCompletion(res, content) {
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
  sendChunk({ role: 'assistant', content: '' });

  // Tokens are words, each keeping its trailing space
  const tokens = content.split(/(?<= )/);
  let tokenIndex = 0;
  const interval = Math.max(1, Math.floor(BASE_TOKEN_INTERVAL_MS / global.streamingSpeedMultiplier));

  const timer = setInterval(() => {
    if (tokenIndex < tokens.length) {
      sendChunk({ content: tokens[tokenIndex++] });
      return;
    }
    clearInterval(timer);
    sendChunk({}, 'stop');
    res.end('data: [DONE]\n\n');
  }, interval);

  // Stop generating if the client disconnects mid-stream
  res.on('close', () => clearInterval(timer));
}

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

function handleChatCompletion(req, res, body, eliza, logStream) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    sendError(res, 401, "You didn't provide an API key.", { code: 'invalid_api_key' });
    return;
  }
  if (authHeader === 'Bearer badtoken') {
    sendError(res, 401, 'Invalid API key provided.', { code: 'invalid_api_key' });
    return;
  }

  let requestData;
  try {
    requestData = JSON.parse(body);
  } catch {
    sendError(res, 400, 'Invalid JSON in request body.');
    return;
  }
  logStream.write(`Body: ${JSON.stringify(requestData, null, 2)}\n`);

  const messages = requestData?.messages ?? [];
  if (!Array.isArray(messages)) {
    sendError(res, 400, "'messages' must be an array.");
    return;
  }

  const lastMessage = messages.filter(msg => msg?.role === 'user').pop();
  if (!lastMessage) {
    sendError(res, 400, 'No user message found.');
    return;
  }

  const input = getContentText(lastMessage.content);
  if (input === null) {
    sendError(res, 400, 'Message content must be a string or an array of content parts.');
    return;
  }

  const systemMessage = messages.find(msg => msg?.role === 'system');
  const response = eliza.respond(input, {
    systemPrompt: getContentText(systemMessage?.content),
    rawPayload: requestData
  });

  if (requestData.stream) {
    streamCompletion(res, response);
  } else {
    sendCompletion(res, response);
  }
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
        data: [{
          id: MODEL_ID,
          object: 'model',
          created: 1677610602,
          owned_by: 'eliza-org',
          permission: [],
          root: MODEL_ID,
          parent: null
        }]
      });
      return;
    }

    if (path === '/v1/chat/completions' && method === 'POST') {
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
            handleChatCompletion(req, res, Buffer.concat(chunks).toString('utf8'), eliza, logStream);
          } catch (error) {
            console.error('Failed to handle chat completion:', error);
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
