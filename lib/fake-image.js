// Deterministic PNG images standing in for an image model's output
import crypto from 'crypto';
import zlib from 'zlib';

// Clients recognize OpenAI image models by the "gpt-image" prefix
const IMAGE_MODEL_ID = 'gpt-image-eliza';
const DEFAULT_SIZE = 512;
const MAX_SIZE = 4096;
const GRID = 8; // cells along the shorter edge of a pattern
const PNG_SIGNATURE = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');

// Images are { width, height, pixels }, with pixels as packed 8-bit RGB

function createImage(width, height, [r, g, b] = [0, 0, 0]) {
  const pixels = Buffer.alloc(width * height * 3, Buffer.from([r, g, b]));
  return { width, height, pixels };
}

function hslToRgb(hue, saturation, lightness) {
  const channel = offset => {
    const k = (offset + hue / 30) % 12;
    const amplitude = saturation * Math.min(lightness, 1 - lightness);
    return Math.round(255 * (lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}

const hash = data => crypto.createHash('sha256').update(data).digest();
const hueFrom = digest => digest.readUInt16BE(0) % 360;

/**
 * Get the image size from the `size` field or a size in the prompt, such as
 * "a red fox 1536x640".
 */
function parseSize(size, prompt) {
  const match = /^(\d{1,4})x(\d{1,4})$/i.exec(size ?? '') ?? /\b(\d{1,4})x(\d{1,4})\b/i.exec(prompt);
  if (!match) {
    return null;
  }
  const [width, height] = match.slice(1).map(edge => Math.min(Math.max(Number(edge), 1), MAX_SIZE));
  return { width, height };
}

/**
 * Draw a symmetric pattern of square cells, repeated along the longer edge.
 * The same seed always gives the same pattern and colors.
 */
function drawPattern(seed, { width, height }) {
  const digest = hash(seed);
  const hue = hueFrom(digest);
  const colors = [hslToRgb(hue, 0.35, 0.15), hslToRgb(hue, 0.7, 0.5), hslToRgb((hue + 60) % 360, 0.8, 0.65)];
  const image = createImage(width, height);
  const cell = Math.min(width, height) / GRID;

  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / cell) % GRID;
    for (let x = 0; x < width; x++) {
      const column = Math.floor(x / cell) % GRID;
      const mirrored = Math.min(column, GRID - 1 - column);
      const color = colors[digest[row * (GRID / 2) + mirrored] % colors.length];
      const offset = (y * width + x) * 3;
      image.pixels[offset] = color[0];
      image.pixels[offset + 1] = color[1];
      image.pixels[offset + 2] = color[2];
    }
  }
  return image;
}

/** Scale an image to fit a box, keeping its proportions, and center it there. */
function drawInto(target, source, box) {
  const scale = Math.min(box.width / source.width, box.height / source.height);
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const left = box.x + Math.floor((box.width - width) / 2);
  const top = box.y + Math.floor((box.height - height) / 2);

  for (let y = 0; y < height; y++) {
    const sourceRow = Math.floor(y * source.height / height) * source.width;
    for (let x = 0; x < width; x++) {
      const from = (sourceRow + Math.floor(x * source.width / width)) * 3;
      source.pixels.copy(target.pixels, ((top + y) * target.width + left + x) * 3, from, from + 3);
    }
  }
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 'latin1');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(zlib.crc32(chunk.subarray(4, data.length + 8)), data.length + 8);
  return chunk;
}

function encodePng({ width, height, pixels }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB, not interlaced

  const stride = width * 3;
  const rows = Buffer.alloc((stride + 1) * height); // each row starts with filter type 0
  for (let y = 0; y < height; y++) {
    pixels.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft;
  const [a, b, c] = [left, up, upLeft].map(value => Math.abs(estimate - value));
  if (a <= b && a <= c) {
    return left;
  }
  return b <= c ? up : upLeft;
}

/**
 * Decode an 8-bit RGB or RGBA PNG, ignoring transparency.
 * @returns {Object|null} Image, or null if it uses another PNG pixel format
 * @throws If the PNG is damaged
 */
function decodePng(data) {
  let header = null;
  const compressed = [];
  for (let offset = PNG_SIGNATURE.length; offset < data.length;) {
    const length = data.readUInt32BE(offset);
    const type = data.toString('latin1', offset + 4, offset + 8);
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      header = body;
    } else if (type === 'IDAT') {
      compressed.push(body);
    }
    offset += length + 12;
  }

  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const [depth, colorType, , , interlace] = header.subarray(8);
  if (depth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    return null;
  }

  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const rows = zlib.inflateSync(Buffer.concat(compressed));
  if (width === 0 || height === 0 || rows.length < (stride + 1) * height) {
    throw new Error('Incomplete PNG image data');
  }

  const image = createImage(width, height);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = rows[start];
    const row = rows.subarray(start + 1, start + 1 + stride);
    for (let i = 0; filter !== 0 && i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0;
      const up = previous[i];
      const upLeft = i >= channels ? previous[i - channels] : 0;
      row[i] += [0, left, up, (left + up) >> 1, filter === 4 ? paeth(left, up, upLeft) : 0][filter];
    }
    for (let x = 0; x < width; x++) {
      row.copy(image.pixels, (y * width + x) * 3, x * channels, x * channels + 3);
    }
    previous = row;
  }
  return image;
}

/**
 * Read a source image. JPEG, WebP and unusual PNG files can't be decoded
 * here, so a pattern derived from their bytes stands in for them.
 * @returns {Object|null} Image, or null if the data isn't a usable image
 */
function readImage(data) {
  const isPng = data.subarray(0, 8).equals(PNG_SIGNATURE);
  const isJpeg = data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const isWebp = data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP';
  if (!isPng && !isJpeg && !isWebp) {
    return null;
  }
  try {
    const decoded = isPng ? decodePng(data) : null;
    return decoded ?? drawPattern(data, { width: DEFAULT_SIZE, height: DEFAULT_SIZE });
  } catch {
    return null;
  }
}

/** Create an image whose pattern and colors depend on the prompt. */
function generateImage(prompt, size) {
  return drawPattern(prompt, parseSize(size, prompt) ?? { width: DEFAULT_SIZE, height: DEFAULT_SIZE });
}

/**
 * Put the source images side by side in a frame whose color depends on the
 * prompt, so each edit in a series stays visible.
 */
function editImages(prompt, sources, size) {
  const { width, height } = parseSize(size, prompt) ?? sources[0];
  const image = createImage(width, height, hslToRgb(hueFrom(hash(prompt)), 0.9, 0.55));
  const frame = Math.floor(Math.min(width, height) / 16);
  const panelWidth = (width - frame * (sources.length + 1)) / sources.length;
  sources.forEach((source, index) => {
    drawInto(image, source, {
      x: Math.floor(frame + index * (panelWidth + frame)),
      y: frame,
      width: Math.max(1, Math.floor(panelWidth)),
      height: height - frame * 2
    });
  });
  return image;
}

export { IMAGE_MODEL_ID, decodePng, editImages, encodePng, generateImage, readImage };
