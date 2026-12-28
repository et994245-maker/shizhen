import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeGif } from '../public/gif-encoder.js';

test('encodeGif produces a valid looping GIF89a multi-frame image', () => {
  const width = 16;
  const height = 12;
  const makeFrame = (r, g, b) => {
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = (r + (i % width) * 8) & 0xff;
      rgba[i * 4 + 1] = (g + Math.floor(i / width) * 12) & 0xff;
      rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = 255;
    }
    return { rgba, delayCs: 8 };
  };

  const bytes = encodeGif([makeFrame(20, 40, 200), makeFrame(200, 30, 50), makeFrame(40, 210, 80)], width, height);
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.length > 800, 'GIF output should contain headers, color tables, and compressed frames');

  // Header "GIF89a"
  const header = String.fromCharCode(...bytes.subarray(0, 6));
  assert.equal(header, 'GIF89a');

  // Logical screen width & height (LE16)
  assert.equal(bytes[6] | (bytes[7] << 8), width);
  assert.equal(bytes[8] | (bytes[9] << 8), height);

  // NETSCAPE2.0 loop extension present
  const ascii = Buffer.from(bytes).toString('latin1');
  assert.ok(ascii.includes('NETSCAPE2.0'));

  // Count Graphic Control Extension blocks (0x21 0xF9 0x04) -> 3 frames
  let gceCount = 0;
  for (let i = 0; i < bytes.length - 2; i++) {
    if (bytes[i] === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04) gceCount++;
  }
  assert.equal(gceCount, 3);

  // Trailer byte 0x3B
  assert.equal(bytes[bytes.length - 1], 0x3b);
});
