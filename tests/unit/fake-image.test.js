import { describe, it, expect } from 'vitest';
import zlib from 'zlib';
import { decodePng, editImages, encodePng, generateImage, readImage } from '../../lib/fake-image.js';

const pixel = (image, x, y) => {
  const offset = (y * image.width + x) * 3;
  return [...image.pixels.subarray(offset, offset + 3)];
};

const solid = (width, height, color) => ({
  width, height, pixels: Buffer.alloc(width * height * 3, Buffer.from(color))
});

/** Build a PNG from raw rows; readers here don't check chunk checksums. */
function buildPng(width, height, colorType, rows) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, colorType], 8);
  return Buffer.concat([
    encodePng(solid(1, 1, [0, 0, 0])).subarray(0, 8),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.from(rows.flat()))),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

describe('Fake images', () => {
  it('should depend only on the prompt', () => {
    const fox = generateImage('a fox');
    expect(fox).toMatchObject({ width: 512, height: 512 });
    expect(generateImage('a fox').pixels.equals(fox.pixels)).toBe(true);
    expect(generateImage('a cat').pixels.equals(fox.pixels)).toBe(false);
  });

  it.each([
    ['a fox 96x64', undefined, 96, 64],
    ['a fox 96x64', '32x48', 32, 48],
    ['a fox', 'auto', 512, 512],
    ['a dot 1x1', undefined, 1, 1],
    ['a strip 9999x0', undefined, 4096, 1]
  ])('should size %j with size %j', (prompt, size, width, height) => {
    expect(generateImage(prompt, size)).toMatchObject({ width, height });
  });

  it('should round-trip through PNG', () => {
    const image = generateImage('a fox 37x21');
    const decoded = decodePng(encodePng(image));
    expect(decoded).toMatchObject({ width: 37, height: 21 });
    expect(decoded.pixels.equals(image.pixels)).toBe(true);
  });

  it('should undo every PNG row filter', () => {
    const image = decodePng(buildPng(2, 5, 6, [
      [0, 10, 20, 30, 255, 40, 50, 60, 255],
      [1, 10, 20, 30, 255, 30, 30, 30, 0],
      [2, 0, 0, 0, 0, 0, 0, 0, 0],
      [3, 5, 10, 15, 128, 15, 15, 15, 0],
      [4, 0, 0, 0, 0, 0, 0, 0, 0]
    ]));
    for (let y = 0; y < 5; y++) {
      expect(pixel(image, 0, y)).toEqual([10, 20, 30]);
      expect(pixel(image, 1, y)).toEqual([40, 50, 60]);
    }
  });

  it('should place sources side by side inside a frame', () => {
    const red = solid(32, 32, [255, 0, 0]);
    const blue = solid(32, 32, [0, 0, 255]);
    const edited = editImages('combine 64x32', [red, blue]);
    expect(edited).toMatchObject({ width: 64, height: 32 });
    expect(pixel(edited, 16, 16)).toEqual([255, 0, 0]);
    expect(pixel(edited, 48, 16)).toEqual([0, 0, 255]);
    expect([[255, 0, 0], [0, 0, 255]]).not.toContainEqual(pixel(edited, 0, 0));
  });

  it('should edit tiny images', () => {
    const sources = Array.from({ length: 16 }, () => solid(1, 1, [1, 2, 3]));
    expect(editImages('x', sources)).toMatchObject({ width: 1, height: 1 });
  });

  it('should stand in for formats it cannot decode, but reject damaged data', () => {
    const grayscale = buildPng(1, 1, 0, [[0, 128]]);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
    expect(readImage(grayscale)).toMatchObject({ width: 512, height: 512 });
    expect(readImage(jpeg)).toMatchObject({ width: 512, height: 512 });
    expect(readImage(encodePng(generateImage('x')).subarray(0, 60))).toBeNull();
    expect(readImage(Buffer.from('hello'))).toBeNull();
  });
});
