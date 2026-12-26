# Chabeau Server

A lightweight Node.js server providing an ELIZA chatbot through OpenAI- and Anthropic-compatible APIs. Perfect for testing chatbot applications without requiring an actual LLM. A fake image model covers image generation and editing.

## Quick Start

```bash
npm install
npm start
```

Server runs on `http://localhost:3000` (set `PORT` environment variable to customize).

## API Endpoints

### Chat Completions
`POST /v1/chat/completions` - OpenAI-compatible chat endpoint

**Authentication:** `Authorization: Bearer <any-token>` (use "badtoken" to test auth failures)

**Request:**
```json
{
  "model": "eliza-1.0",
  "messages": [{"role": "user", "content": "Hello!"}],
  "stream": false
}
```

**Response:**
```json
{
  "id": "chatcmpl-1234567890",
  "object": "chat.completion",
  "created": 1677610602,
  "model": "eliza-1.0",
  "choices": [{
    "index": 0,
    "message": {
      "role": "assistant",
      "content": "Hello... I'm glad you could drop by today."
    },
    "finish_reason": "stop"
  }],
  "usage": {
    "prompt_tokens": 12,
    "completion_tokens": 8,
    "total_tokens": 20
  }
}
```

Replies are cut off at `max_completion_tokens` or `max_tokens`, if set. Streams end with token usage if `stream_options` has `include_usage`. As on OpenRouter, usage has a (made-up) `cost`, and the model list has a `context_length`.

### OpenAI Responses
`POST /v1/responses` - OpenAI-compatible endpoint with the newer Responses format

It uses the same authentication as Chat Completions.

```bash
curl http://localhost:3000/v1/responses \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer test-token" \
  -d '{"model": "eliza-1.0", "input": "Hello!"}'
```

The chat commands below work here too, including streaming, tool calls and the image sequences. Text and image input, function tools, `instructions` and `max_output_tokens` (at least 16) are supported. Responses are not stored, so `store: true` and `previous_response_id` are errors.

- **Tool calls** and their results must come in pairs, as in the real API.
- **Reasoning** starts replies to messages that begin with `think`. Its text is empty unless the request sets `reasoning.summary`. Changing reasoning that is sent back is an error, and so is changing anything that came before it. In the second case, the real API may instead ignore the reasoning without an error.

To use it with Chabeau, set `api_protocol = "openai-responses"` for the server's provider.

### Anthropic Messages
`POST /v1/messages` - Anthropic-compatible chat endpoint

**Authentication:** `x-api-key: <any-token>` or `Authorization: Bearer <any-token>` (use "badtoken" to test auth failures)

```bash
curl http://localhost:3000/v1/messages \
  -H "Content-Type: application/json" \
  -H "x-api-key: test-token" \
  -H "anthropic-version: 2023-06-01" \
  -d '{"model": "eliza-1.0", "max_tokens": 1024, "messages": [{"role": "user", "content": "Hello!"}]}'
```

The chat commands below work here too, including streaming and tool calls. The exception is the image sequences (`;` to `;;;`): they use the fake image model, which is only offered through the OpenAI-compatible API. As in the real API, `model`, `messages` and `max_tokens` are required, and replies are cut off at that limit. The token counting endpoint is not supported.

- **Prompt caching** works as in the real API: prompts are cached for five minutes at blocks marked with `cache_control`, and `usage` reports what was read and written. The one difference is that there is no minimum length, so short chats are cached too.
- **Thinking** starts replies to messages that begin with `think`. Its text is empty unless the request sets `display` to `summarized`. Blocks sent back are checked as by current Claude models: changing them, or anything that came before them, is an error. The `block_binding` setting is not supported.

To use it with Chabeau, add a provider to its `config.toml`:

```toml
[[custom_providers]]
id = "eliza-anthropic"
display_name = "ELIZA (Anthropic)"
base_url = "http://localhost:3000/v1"
auth_mode = "anthropic"
api_protocol = "anthropic-messages"
```

### Gemini's OpenAI-Compatible API
`POST /v1beta/openai/chat/completions` - Chat Completions as offered by the Gemini API

It uses the same authentication and commands as Chat Completions, except for the image sequences (`;` to `;;;`), which need the fake image model. It differs where the real API does:

- **Thought signatures** come with replies, in `extra_content.google.thought_signature`. Tool calls that run together only have one on the first call. If it isn't sent back with the results, the request fails, as with Gemini 3 and later. Only tool calls since the last user message are checked for missing signatures.
- **Streamed tool calls** arrive whole and without an `index`, and the stream ends with the finish reason `stop`.
- **Thoughts** start replies to messages that begin with `think`, if the request sets `include_thoughts` in `extra_body.google.thinking_config`. They are part of the text, between `<thought>` tags. As in the real API, `reasoning_effort` can't be used at the same time.
- **Token usage** only counts thinking in `total_tokens`, not in `completion_tokens`.
- **Errors** are wrapped in an array.

Google's documentation only covers the signatures and how to request thoughts. The `<thought>` tags follow a [report](https://discuss.ai.google.dev/t/how-can-i-get-thinking-content-from-gemini-2-5-pro-or-flash-with-openai-sdk/93130). The rest follows [recorded](https://github.com/googleapis/python-genai/issues/2868) [responses](https://github.com/BerriAI/litellm/pull/54650), and may change. Gemini's native API is not supported.

To use it with Chabeau, set `base_url = "http://localhost:3000/v1beta/openai"` for a custom provider.

### Image Generation and Editing
- `POST /v1/images/generations` - Generate an image from a `prompt`
- `POST /v1/images/edits` - Edit up to 16 `images`, sent as JSON

The fake image model is `gpt-image-eliza`. It uses the same authentication and simulated latency as chat, and returns one PNG as `data[0].b64_json`.

- **Generated images** are colorful patterns. The same prompt always gives the same image.
- **Edited images** show the source images side by side in a colored frame that depends on the prompt. Repeated edits add more frames, so you can tell which image was edited.
- **Size** is 512x512 for generated images, and that of the first source for edits. Put a size of up to 4096x4096 in the prompt (`a red fox 1536x640`) or in the `size` field to change it.

Source images must be base64 data URLs:

```json
{
  "model": "gpt-image-eliza",
  "prompt": "Add a hat",
  "images": [{"image_url": "data:image/png;base64,..."}]
}
```

Edits need 8-bit RGB or RGBA PNGs to show the source itself. JPEG, WebP and other PNG images are accepted, but appear as a pattern. Multipart form uploads, `file_id`, masks and `n` are not supported.

To use the image model in Chabeau, set `image_protocol` for the server's provider in Chabeau's `config.toml`:

```toml
[[custom_providers]]
id = "eliza"
display_name = "ELIZA"
base_url = "http://localhost:3000/v1"
image_protocol = "openai-images"
```

### Other Endpoints
- `GET /v1beta/openai/models` - List the model of the Gemini endpoint
- `GET /v1/models` - List available models, in Anthropic's format if the request has an `anthropic-version` header
- `GET /v1/models/<id>` - Get one model
- `GET /health` - Health check

## Testing Features

### Long Response Generation
- `!` - Single long paragraph (~85 tokens)
- `!!` - Two paragraphs (~170 tokens)
- `!!!` - Three paragraphs (~260 tokens)

Perfect for testing "re-generate reply" functionality with varied content.

### Code Block Generation
- `@` - Single random code block in various programming languages
- `@@` - Three random code blocks in various programming languages
- `@@@` - Five random code blocks in various programming languages

Each code block is formatted as a fenced markdown code block. Supported languages include Python, SQL, Bash, JavaScript, HTML, CSS, Java, C++, Go, and Rust.


### Streaming Speed Control
- `>` / `>>` / `>>>` - Increase speed (5x/10x/100x baseline)
- `<` / `<<` / `<<<` - Decrease speed / reset to baseline (50 tokens/sec)

### Request Latency Control
- `)` / `))` / `)))` - Add latency (500ms/2.5s/5s)
- `(` / `((` / `(((` - Reduce latency / reset to baseline (50ms)

### Markdown Table Generation
- `|` - Single random markdown table with varied content
- `||` - Three random markdown tables with varied content
- `|||` - Four random markdown tables with varied content

Each table includes different markdown formatting features like complex content, code snippets, links, line breaks, and various table structures for comprehensive testing.

### Link Generation
- `%` - Simple text with plain URLs and basic markdown links
- `%%` - Multiple paragraphs with various link formats and styles
- `%%%` - Complex content including markdown tables with embedded links

Generates content with links in various formats (plain URLs, markdown links in paragraphs, and links within tables) with flavor text inspired by the intersection of Douglas Adams' wit, Ted Nelson's Xanadu vision, and Tim Berners-Lee's web invention.

### Rich Markdown Paragraphs
- `$` - A single wry markdown paragraph about money, adorned with visuals
- `$$` - Two rich paragraphs with imagery, horizontal rules, and emojis
- `$$$` - Three richly formatted paragraphs for maximum markdown variety

These responses focus on reflective, tongue-in-cheek commentary about money—no tables or code fences—while showcasing markdown images, horizontal rules, and expressive emoji.

### Terminal-Breaking Emoji
- `&` - Single file with complex emoji modifiers (skin tones, ZWJ sequences)
- `&&` - Two files with diverse emoji combinations
- `&&&` - Three files with maximum emoji complexity

Content featuring human-animal relationships with extensive use of emoji modifiers including skin tone variations (👨🏾‍💼 👩🏻‍🔬), gender+profession ZWJ sequences (🐕‍🦺 👨🏽‍⚕️), multi-person families (👨‍👩‍👧‍👦), keycap sequences (#️⃣ *️⃣), flag tags (🏴󠁧󠁢󠁳󠁣󠁴󠁿), and variation selectors (☀️). Includes tables, formatted prose, and unformatted prose to stress-test terminal rendering.

### International Text
- `~` - Single file with CJK, Arabic, or mixed scripts
- `~~` - Two files with diverse language combinations
- `~~~` - Three files with maximum script complexity

Multilingual content testing complex text rendering including CJK (Chinese 中文, Japanese 日本語, Korean 한국어), RTL scripts (Arabic العربية, Hebrew עברית), South Asian scripts (Devanagari हिन्दी, Bengali বাংলা), Southeast Asian (Thai ไทย, Khmer ភាសាខ្មែរ), Cyrillic (Русский), and others. Features bidirectional text, multiple number systems (١٢٣ ๑๒๓ १२३), currency symbols (﷼ ₪ ₹ ฿), and complex tables mixing scripts.

### Terminal Edge Cases
- `^` - A random edge case
- `^^` - List all edge cases
- `^<name>` - One specific edge case, for reproducing a bug

| Command | Failure mode it exposes |
|---------|-------------------------|
| `^ansi-escapes` | Escape sequences reaching the terminal: colors, screen clearing, title changes, mouse modes |
| `^control-characters` | Carriage returns, backspaces, NUL, CRLF line endings |
| `^deep-nesting` | Indentation using up the available width |
| `^fence-confusion` | Nested, empty and unusual code fences |
| `^invisible-characters` | Width miscalculation from zero-width characters, combining marks and bidi overrides |
| `^long-unbroken-lines` | Wrapping of long words, URLs and wide characters |
| `^malformed-markdown` | Unclosed or invalid markup, as seen mid-stream |
| `^tabs-and-whitespace` | Tab expansion, trailing spaces and blank lines |
| `^tall-output` | Scrolling, autoscroll and rendering speed |
| `^unclosed-fence` | A reply cut off inside a code block |
| `^wide-table` | Tables with more columns than fit |

**Note:** `^ansi-escapes` and `^control-characters` send live control characters. If your client doesn't sanitize them, they can garble your terminal; run `reset` to recover.

### Limits, Refusals and Thinking
- `refuse` - A reply that stops partway with a refusal (`refusal` or `content_filter`)
- `think <message>` - Think before replying to the message, which can be another command, such as `think call ...` (Chat Completions just replies, and so does Gemini's API unless thoughts are requested)

To test cut-off replies, set a low token limit in the client. Words count as one token each. Prompt tokens are estimated from the length of the prompt.

### Failures
- `fail <status> [times] [after <seconds>]` - Fail with an HTTP status such as 429, 503 or 529, once or as often as given, then reply. `after` adds a `Retry-After` header.
- `fail drop [times]` - Close the connection without a response
- `fail stream [times]` - Start to stream, then report an overload before any text
- `fail thinking` - Reject requests that ask for the text of the model's thinking, as OpenAI does if the organization isn't verified. Others get a reply.

For example, `fail 529 2` fails twice if the client sends the same conversation again, and `fail 429 1 after 5` asks it to wait for five seconds. After the reply, the count starts over.

### Tool Calls
- `;` - Generate an image
- `;;` - Generate an image, edit it, then view the result
- `;;;` - Generate two images at once, combine them, view the result, then edit it while generating another image, and view both

These run Chabeau's **Run prompt** and **View image** tools with the fake image model, using random subjects and sizes. Enable the tools with `/tools` first.

- `tools` - List the tools offered in the request, with their arguments
- `call <tool> <JSON arguments>` - Call a tool, then report what it returned

Arguments go on the same line and can be left out if the tool needs none. Write several `call` lines to make the calls together, or put `then` between them to wait for the results first:

```
call builtin_run_prompt {"model": "gpt-image-eliza", "prompt": "a red fox"}
then
call builtin_run_prompt {"model": "gpt-image-eliza", "prompt": "add a hat", "input_images": ["$image"]}
then
call builtin_view_image {"images": ["$image"]}
```

`$image` stands for the newest image ID (`img_...`) in the conversation, `$image2` for the one before it, and so on. If the client sends images along with a tool result, the reply lists their type and dimensions.

Tool names and arguments are not checked, so you can also test how a client handles unknown tools and malformed JSON. Tools are only called if the request offers some.

### API Debugging Commands
- `system` - Returns the system prompt from the API request (if any) in a markdown code block
- `raw` - Returns the complete raw API payload as formatted JSON in a markdown code block

These commands help debug API integrations by showing exactly what data was sent to the server. If no system prompt was provided, the `system` command returns "No system prompt was submitted."

## Example Usage

### cURL
```bash
# Basic chat
curl -X POST http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer test-token" \
  -d '{"model": "eliza-1.0", "messages": [{"role": "user", "content": "Hello!"}]}'

# Streaming
curl -X POST http://localhost:3000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer test-token" \
  -d '{"model": "eliza-1.0", "messages": [{"role": "user", "content": "Hello!"}], "stream": true}'
```

```bash
# Image generation
curl -X POST http://localhost:3000/v1/images/generations \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer test-token" \
  -d '{"model": "gpt-image-eliza", "prompt": "A red fox"}' | jq -r '.data[0].b64_json' | base64 -d > fox.png
```

### JavaScript
```javascript
const response = await fetch('http://localhost:3000/v1/chat/completions', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer test-token'
  },
  body: JSON.stringify({
    model: 'eliza-1.0',
    messages: [{ role: 'user', content: 'Hello!' }]
  })
});

const data = await response.json();
console.log(data.choices[0].message.content);
```

## ELIZA Patterns

The chatbot recognizes classic ELIZA patterns:
- **Needs:** "I need..." → "Why do you need...?"
- **Feelings:** "I feel..." → "Tell me more about these feelings."
- **Questions:** "Why..." → "Why don't you tell me the reason why...?"
- **Statements:** "I am..." → "How long have you been...?"

## Server Development

### Content Management System

The server uses a filesystem-based content management system that allows server developers to easily add new test content without modifying the core bot logic.

#### Directory Structure

```
test-content/
├── config.toml                 # Main configuration file
├── code-blocks/                # Programming language examples
│   ├── python/                 # Python code samples
│   ├── javascript/             # JavaScript code samples
│   ├── sql/                    # SQL query examples
│   ├── bash/                   # Shell script examples
│   ├── html/                   # HTML markup examples
│   ├── css/                    # CSS styling examples
│   ├── java/                   # Java code examples
│   ├── cpp/                    # C++ code examples
│   ├── go/                     # Go code examples
│   └── rust/                   # Rust code examples
├── long-responses/             # Extended paragraph content
├── rich-markdown/              # Rich markdown paragraphs with imagery
├── tables/                     # Markdown table examples
├── links/                      # Content with embedded links
├── terminal-breaking-emoji/    # Complex emoji with modifiers
├── international-text/         # Multilingual and multi-script content
└── terminal-edge-cases/        # Input that commonly breaks TUIs
```

#### Adding New Content

**Code Blocks:** Add new files to the appropriate language directory under `test-content/code-blocks/`. Files should contain complete, runnable code examples with proper file extensions (`.py`, `.js`, `.sql`, etc.).

**Long Responses:** Add `.txt` files to `test-content/long-responses/`. Each file should contain one coherent paragraph of 80-120 words.

**Rich Markdown:** Add `.md` files to `test-content/rich-markdown/`. Each file should feature expressive paragraphs without tables or code fences, optionally including horizontal rules, images, and emoji for visual richness.

**Tables:** Add `.md` files to `test-content/tables/`. Each file should contain one complete markdown table with headers and data.

**Links:** Add content files to `test-content/links/`. Support plain URLs, markdown links, and table-embedded links.

**Terminal-Breaking Emoji:** Add `.md` files to `test-content/terminal-breaking-emoji/`. Content should include complex emoji with skin tone modifiers, ZWJ sequences, multi-person groupings, keycap sequences, and flag tags to stress-test terminal rendering.

**International Text:** Add `.md` files to `test-content/international-text/`. Include content in various scripts (CJK, Arabic, Hebrew, Devanagari, Thai, Cyrillic, etc.) with bidirectional text, multiple number systems, and mixed-script tables.

**Terminal Edge Cases:** Add `.md` files to `test-content/terminal-edge-cases/`. The filename without its extension becomes the `^<name>` command, so use only lowercase letters, digits and hyphens. Write control characters as `\u{1b}`-style escapes.

#### Configuration

The `test-content/config.toml` file documents the content categories and commands. Only the `max_paragraphs` settings currently affect behavior. The system automatically discovers new content files without requiring configuration changes.

#### File Organization Standards

- Use descriptive filenames that indicate the content purpose
- Maintain consistent file extensions for each content type
- Organize code blocks by programming language
- Keep content files focused on single examples or concepts
- Ensure all content is properly formatted and readable

## Project Structure

The server is organized into focused, single-responsibility modules:

- **`index.js`** - Main entry point, starts the server
- **`server.js`** - HTTP server logic and API endpoints  
- **`eliza-bot.js`** - ELIZA chatbot implementation using ContentManager
- **`lib/content-manager.js`** - Content loading and management system
- **`lib/config-loader.js`** - TOML configuration file handling
- **`lib/openai-chat.js`**, **`lib/openai-responses.js`**, **`lib/gemini-openai.js`**, **`lib/anthropic-messages.js`** - Request and response formats of the four chat APIs
- **`lib/reply.js`** - What the formats have in common, including token counts and limits
- **`lib/anthropic-prompt.js`** - Splits Anthropic prompts into blocks, for the next two
- **`lib/prompt-cache.js`** - Simulated prompt caching
- **`lib/thinking.js`** - Signing and checking of thinking blocks, and signatures for the other formats
- **`lib/tool-calls.js`** - Tool call commands and replies to tool results
- **`lib/fake-image.js`** - Fake image generation and editing, with PNG encoding and decoding
- **`test-content/`** - Filesystem-based content organization
  - **`config.toml`** - Content system configuration
  - **`code-blocks/`** - Programming language examples by language
  - **`long-responses/`** - Extended paragraph content files
  - **`rich-markdown/`** - Rich markdown paragraphs with imagery and emoji
  - **`tables/`** - Markdown table examples
  - **`links/`** - Content with various link formats
  - **`terminal-breaking-emoji/`** - Complex emoji with modifiers and ZWJ sequences
  - **`international-text/`** - Multilingual content with diverse scripts
  - **`terminal-edge-cases/`** - Input that commonly breaks TUIs

## Development

### Dependencies

The server uses minimal dependencies:
- **`smol-toml`** - TOML configuration file parsing
- Node.js built-in modules (`http`, `fs`, `path`, `crypto`, `zlib`); `zlib.crc32` needs Node.js 22.2 or later

### Request Log

The server appends every request, including headers and message bodies, to `eliza.log` in the working directory. Inline images are shortened. Headers are logged unredacted, so don't send real API keys.

### Modifying Content

**ELIZA Patterns:** Edit the `patterns` array in the `ElizaBot` class within `eliza-bot.js`.

**Test Content:** Add files to appropriate directories under `test-content/`. The system automatically discovers and loads new content.

**API Endpoints:** Modify the request handling logic in `server.js`.

**Server Configuration:** Update the startup logic in `index.js`.

**Content System:** Modify `lib/content-manager.js` for content loading behavior or `test-content/config.toml` for content settings.

## License

[CC0-1.0](LICENSE) - Public Domain
