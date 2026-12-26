import { createServer } from './server.js';

const PORT = process.env.PORT || 3000;

// Start server
const server = createServer();

server.listen(PORT, () => {
  console.log(`Chabeau Server running on http://localhost:${PORT}`);
  console.log('Available endpoints:');
  console.log('  POST /v1/chat/completions - Chat with ELIZA');
  console.log('  POST /v1/messages - Chat with ELIZA (Anthropic format)');
  console.log('  POST /v1beta/openai/chat/completions - Chat with ELIZA (Gemini\'s OpenAI-compatible format)');
  console.log('  POST /v1/images/generations - Generate a fake image');
  console.log('  POST /v1/images/edits - Edit images');
  console.log('  GET  /v1/models - List available models');
  console.log('  GET  /health - Health check');
});
