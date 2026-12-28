// Lightweight pure-JS GIF89a encoder (RGB555 median-cut quantizer + LZW)
// and browser <video>-to-GIF converter for turning short MP4 animations
// (e.g. X/Twitter, Telegram, Tenor/Giphy memes) into standard .gif files.

const MAX_COLORS = 256;
const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
const MAX_GIF_DIMENSION = 480;
const MAX_GIF_DURATION_SEC = 15;

class ByteBuffer {
  constructor(initialSize = 65536) {
    this.buf = new Uint8Array(initialSize);
    this.pos = 0;
  }
  ensure(extra) {
    const needed = this.pos + extra;
    if (needed <= this.buf.length) return;
    let nextSize = this.buf.length * 2;
    while (nextSize < needed) nextSize *= 2;
    const next = new Uint8Array(nextSize);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }
  writeByte(b) {
    this.ensure(1);
    this.buf[this.pos++] = b & 0xff;
  }
  writeUint16LE(v) {
    this.ensure(2);
    this.buf[this.pos++] = v & 0xff;
    this.buf[this.pos++] = (v >>> 8) & 0xff;
  }
  writeBytes(arr) {
    this.ensure(arr.length);
    this.buf.set(arr, this.pos);
    this.pos += arr.length;
  }
  writeAscii(str) {
    this.ensure(str.length);
    for (let i = 0; i < str.length; i++) this.buf[this.pos++] = str.charCodeAt(i) & 0x7f;
  }
  toUint8Array() {
    return this.buf.slice(0, this.pos);
  }
}

function quantizeFrame(rgba, pixelCount) {
  const hist = new Uint32Array(32768);
  const step = pixelCount > 45000 ? 2 : 1;
  for (let i = 0; i < pixelCount; i += step) {
    const o = i * 4;
    const key = ((rgba[o] & 0xf8) << 7) | ((rgba[o + 1] & 0xf8) << 2) | (rgba[o + 2] >> 3);
    hist[key]++;
  }

  const colors = [];
  for (let key = 0; key < 32768; key++) {
    const count = hist[key];
    if (count) {
      colors.push({
        key,
        r: (key >> 10) & 31,
        g: (key >> 5) & 31,
        b: key & 31,
        count
      });
    }
  }

  const makeBox = list => {
    let rMin = 31, rMax = 0, gMin = 31, gMax = 0, bMin = 31, bMax = 0;
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.r < rMin) rMin = c.r;
      if (c.r > rMax) rMax = c.r;
      if (c.g < gMin) gMin = c.g;
      if (c.g > gMax) gMax = c.g;
      if (c.b < bMin) bMin = c.b;
      if (c.b > bMax) bMax = c.b;
      total += c.count;
    }
    const rRange = rMax - rMin;
    const gRange = gMax - gMin;
    const bRange = bMax - bMin;
    const range = Math.max(rRange, gRange, bRange);
    const channel = range === rRange ? 'r' : range === gRange ? 'g' : 'b';
    return { list, total, range, channel };
  };

  const boxes = colors.length ? [makeBox(colors)] : [];
  while (boxes.length < MAX_COLORS) {
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.list.length < 2 || box.range === 0) continue;
      const score = box.range * box.total;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    const box = boxes[bestIdx];
    const ch = box.channel;
    box.list.sort((a, b) => a[ch] - b[ch]);
    const half = box.total / 2;
    let acc = 0;
    let split = 1;
    for (let i = 0; i < box.list.length - 1; i++) {
      acc += box.list[i].count;
      split = i + 1;
      if (acc >= half) break;
    }
    boxes.splice(bestIdx, 1, makeBox(box.list.slice(0, split)), makeBox(box.list.slice(split)));
  }

  const palette = new Uint8Array(MAX_COLORS * 3);
  const lut = new Int16Array(32768).fill(-1);
  const palCount = Math.max(1, boxes.length);

  for (let i = 0; i < boxes.length; i++) {
    const list = boxes[i].list;
    let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
    for (let j = 0; j < list.length; j++) {
      const c = list[j];
      rSum += ((c.r << 3) | (c.r >> 2)) * c.count;
      gSum += ((c.g << 3) | (c.g >> 2)) * c.count;
      bSum += ((c.b << 3) | (c.b >> 2)) * c.count;
      wSum += c.count;
      lut[c.key] = i;
    }
    palette[i * 3] = Math.round(rSum / wSum);
    palette[i * 3 + 1] = Math.round(gSum / wSum);
    palette[i * 3 + 2] = Math.round(bSum / wSum);
  }

  const indices = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const key = ((r & 0xf8) << 7) | ((g & 0xf8) << 2) | (b >> 3);
    let idx = lut[key];
    if (idx === -1) {
      let bestDist = Infinity;
      let best = 0;
      for (let p = 0; p < palCount; p++) {
        const dr = r - palette[p * 3];
        const dg = g - palette[p * 3 + 1];
        const db = b - palette[p * 3 + 2];
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
          bestDist = dist;
          best = p;
          if (dist === 0) break;
        }
      }
      lut[key] = best;
      idx = best;
    }
    indices[i] = idx;
  }
  return { palette, indices };
}

function lzwEncode(indices, out) {
  const minCodeSize = 8;
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  out.writeByte(minCodeSize);

  const subBlock = new Uint8Array(256);
  let subLen = 0;
  let bitAcc = 0;
  let bitCount = 0;

  const flushSubBlock = () => {
    if (!subLen) return;
    out.writeByte(subLen);
    out.writeBytes(subBlock.subarray(0, subLen));
    subLen = 0;
  };

  const writeCode = (code, size) => {
    bitAcc |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      subBlock[subLen++] = bitAcc & 0xff;
      bitAcc >>>= 8;
      bitCount -= 8;
      if (subLen === 255) flushSubBlock();
    }
  };

  // Open-addressed hash table for (prefix << 8 | suffix) -> code
  const tableSize = 8192;
  const tableMask = tableSize - 1;
  const keys = new Int32Array(tableSize);
  const vals = new Int16Array(tableSize);
  keys.fill(-1);

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  let maxCode = 1 << codeSize;

  writeCode(clearCode, codeSize);
  if (indices.length > 0) {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const compound = (prefix << 8) | k;
      let slot = ((compound * 2654435761) >>> 19) & tableMask;
      let found = -1;
      while (true) {
        const entry = keys[slot];
        if (entry === -1) break;
        if (entry === compound) {
          found = vals[slot];
          break;
        }
        slot = (slot + 1) & tableMask;
      }
      if (found !== -1) {
        prefix = found;
      } else {
        writeCode(prefix, codeSize);
        if (nextCode < 4096) {
          keys[slot] = compound;
          vals[slot] = nextCode++;
          if (nextCode > maxCode && codeSize < 12) {
            codeSize++;
            maxCode = 1 << codeSize;
          }
        } else {
          writeCode(clearCode, codeSize);
          keys.fill(-1);
          codeSize = minCodeSize + 1;
          nextCode = eoiCode + 1;
          maxCode = 1 << codeSize;
        }
        prefix = k;
      }
    }
    writeCode(prefix, codeSize);
  }
  writeCode(eoiCode, codeSize);
  if (bitCount > 0) {
    subBlock[subLen++] = bitAcc & 0xff;
  }
  flushSubBlock();
  out.writeByte(0);
}

export function createGifEncoder(width, height) {
  const out = new ByteBuffer(Math.max(65536, width * height));
  out.writeAscii('GIF89a');
  out.writeUint16LE(width);
  out.writeUint16LE(height);
  out.writeByte(0x70); // No Global Color Table, 8-bit color resolution
  out.writeByte(0);
  out.writeByte(0);

  // NETSCAPE2.0 infinite loop extension
  out.writeBytes([
    0x21, 0xff, 0x0b,
    0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
    0x03, 0x01, 0x00, 0x00, 0x00
  ]);

  return {
    addFrame(rgba, delayCs = 8) {
      const { palette, indices } = quantizeFrame(rgba, width * height);
      // Graphic Control Extension
      out.writeBytes([0x21, 0xf9, 0x04, 0x04]);
      out.writeUint16LE(Math.max(2, Math.round(delayCs)));
      out.writeBytes([0x00, 0x00]);
      // Image Descriptor with 256-color Local Color Table
      out.writeByte(0x2c);
      out.writeUint16LE(0);
      out.writeUint16LE(0);
      out.writeUint16LE(width);
      out.writeUint16LE(height);
      out.writeByte(0x87);
      out.writeBytes(palette);
      lzwEncode(indices, out);
    },
    finish() {
      out.writeByte(0x3b);
      return out.toUint8Array();
    }
  };
}

export function encodeGif(frames, width, height) {
  const encoder = createGifEncoder(width, height);
  for (const frame of frames) {
    encoder.addFrame(frame.rgba, frame.delayCs ?? 8);
  }
  return encoder.finish();
}

function waitEvent(target, eventName, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(eventName, onOk);
      target.removeEventListener('error', onErr);
      signal?.removeEventListener('abort', onAbort);
    };
    const onOk = () => { cleanup(); resolve(); };
    const onErr = () => { cleanup(); reject(new Error('视频解码失败，无法生成 GIF 动图。')); };
    const onAbort = () => { cleanup(); reject(new DOMException('Aborted', 'AbortError')); };
    timer = setTimeout(() => { cleanup(); resolve(); }, timeoutMs);
    target.addEventListener(eventName, onOk, { once: true });
    target.addEventListener('error', onErr, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function convertVideoToGif(sourceUrl, { name = 'shizhen', onProgress, signal } = {}) {
  const response = await fetch(sourceUrl, { signal });
  if (!response.ok) throw new Error('无法读取视频源，请重试。');
  const contentType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() || '';
  const safeName = (name || 'shizhen').replace(/\.[^.]+$/, '') + '.gif';
  if (contentType === 'image/gif') {
    const blob = await response.blob();
    return { file: new File([blob], safeName, { type: 'image/gif' }), clipped: false };
  }
  const declaredBytes = Number(response.headers.get('Content-Length') || response.headers.get('X-Media-Bytes'));
  if (declaredBytes > MAX_VIDEO_BYTES) {
    await response.body?.cancel();
    throw new Error('视频超过 30 MB，不适合直接转为 GIF 动图，建议直接下载视频文件。');
  }
  onProgress?.({ phase: 'fetch', ratio: 0 });
  const blob = await response.blob();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (blob.size > MAX_VIDEO_BYTES) {
    throw new Error('视频超过 30 MB，不适合直接转为 GIF 动图，建议直接下载视频文件。');
  }

  const blobUrl = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.preload = 'auto';
  video.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  document.body.append(video);
  video.src = blobUrl;
  video.load();

  try {
    await waitEvent(video, 'loadeddata', 10000, signal);
    if (video.readyState < 2) {
      await video.play().catch(() => {});
      video.pause();
    }
    const srcW = video.videoWidth;
    const srcH = video.videoHeight;
    const rawDuration = video.duration;
    if (!srcW || !srcH || !Number.isFinite(rawDuration) || rawDuration <= 0) {
      throw new Error('无法读取视频画面尺寸或时长。');
    }

    const scale = Math.min(1, MAX_GIF_DIMENSION / Math.max(srcW, srcH));
    const width = Math.max(2, Math.round((srcW * scale) / 2) * 2);
    const height = Math.max(2, Math.round((srcH * scale) / 2) * 2);
    const clipped = rawDuration > MAX_GIF_DURATION_SEC;
    const duration = Math.min(rawDuration, MAX_GIF_DURATION_SEC);
    const fps = duration <= 8 ? 12 : 10;
    const delayCs = Math.round(100 / fps);
    const frameCount = Math.max(2, Math.min(160, Math.round(duration * fps)));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('浏览器不支持画布渲染，无法生成 GIF。');

    const encoder = createGifEncoder(width, height);
    for (let i = 0; i < frameCount; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const targetTime = frameCount === 1 ? 0 : Math.min(Math.max(0, duration - 0.02), (i / frameCount) * duration);
      if (Math.abs(video.currentTime - targetTime) > 0.005) {
        const seeked = waitEvent(video, 'seeked', 2500, signal);
        video.currentTime = targetTime;
        await seeked;
      }
      ctx.drawImage(video, 0, 0, width, height);
      const { data } = ctx.getImageData(0, 0, width, height);
      encoder.addFrame(data, delayCs);
      onProgress?.({ phase: 'encode', current: i + 1, total: frameCount, ratio: (i + 1) / frameCount });
      if (i % 3 === 2) await new Promise(resolve => setTimeout(resolve, 0));
    }

    const bytes = encoder.finish();
    return { file: new File([bytes], safeName, { type: 'image/gif' }), clipped };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
    URL.revokeObjectURL(blobUrl);
  }
}
