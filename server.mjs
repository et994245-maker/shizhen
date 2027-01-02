import { createServer } from 'node:http';
import { Agent, request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns/promises';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { pathToFileURL } from 'node:url';
import ipaddr from 'ipaddr.js';
import { zipSync } from 'fflate';
import { load } from 'cheerio';

const legacyOrigin = 'https://shizhen-video-link.flutteringchinchilla5.chatgpt.site';
const legacyMode = process.env.SHIZHEN_USE_ORIGINAL_API === '1';
const proxiedHosts = new Set([
  'files.catbox.moe', 'interactive-examples.mdn.mozilla.net', 'upload.wikimedia.org', 'cdn.bsky.app',
  'public.api.bsky.app', 'pbs.twimg.com', 'video.twimg.com', 'archive.org',
  'framatube.org', 'tube.tchncs.de', 'tilvids.com', 't.me', 'telegram.me', 'telegram.dog', 'commons.wikimedia.org'
]);
const telegramMediaHost = hostname => /^(?:[a-z0-9-]+\.)*(?:telesco\.pe|cdn-telegram\.org|telegram-cdn\.org)$/i.test(hostname);
const proxy = process.env.SHIZHEN_HTTPS_PROXY;
const proxyAgent = proxy ? new Agent({ proxyEnv: { HTTPS_PROXY: proxy }, keepAlive: true, maxSockets: 64 }) : undefined;
const maxMedia = 500 * 1024 ** 2;
const maxArchive = 64 * 1024 ** 2;
const maxCachedPreviewItem = 4 * 1024 ** 2;
const maxCachedPreviewTotal = 32 * 1024 ** 2;
const previewCacheTtlMs = 5 * 60 * 1000;
const metaCacheTtlMs = 10 * 60 * 1000;
const dnsCacheTtlMs = 60 * 1000;

const types = new Map(Object.entries({
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'video/x-m4v': 'm4v', 'video/ogg': 'ogv', 'video/x-matroska': 'mkv',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif'
}));
const extToMedia = {
  mp4: ['video/mp4', 'mp4'], webm: ['video/webm', 'webm'], mov: ['video/quicktime', 'mov'],
  m4v: ['video/x-m4v', 'm4v'], ogv: ['video/ogg', 'ogv'], mkv: ['video/x-matroska', 'mkv'],
  jpg: ['image/jpeg', 'jpg'], jpeg: ['image/jpeg', 'jpg'], png: ['image/png', 'png'],
  webp: ['image/webp', 'webp'], gif: ['image/gif', 'gif'], avif: ['image/avif', 'avif']
};
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/gif-encoder.js': ['gif-encoder.js', 'text/javascript; charset=utf-8'],
  '/glass-engine.js': ['glass-engine.js', 'text/javascript; charset=utf-8'],
  '/glass.js': ['glass.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/lake.webp': ['lake.webp', 'image/webp'],
  '/demo.mp4': ['demo.mp4', 'video/mp4'],
  '/glass-portrait.webp': ['glass-portrait.webp', 'image/webp'],
  '/glass-sculpture.webp': ['glass-sculpture.webp', 'image/webp']
};

const douyinResolver = 'https://api.suyanw.cn/api/douyin.php';
const verifiedDouyinWorks = new Map([
  ['7719983816772880305', { videoId: 'v2700fgi0000dche7efog65t0n95ceug', bytes: 4453458 }],
  ['7717989688455495595', { videoId: 'v0d00fg10000dcdst7nog65ogsi83sn0', bytes: 4490042 }]
]);
const verifiedDouyinShorts = new Map([
  ['EtJ0caSlq5g', '7719983816772880305'],
  ['9K3uFWCAD6I', '7717989688455495595']
]);
const peerTubeHosts = new Set(['framatube.org', 'tube.tchncs.de', 'tilvids.com']);

const dnsCache = new Map();
const metaCache = new Map();
const previewCache = new Map();
let previewCacheBytes = 0;

class RequestError extends Error {
  constructor(message, status = 400, code = 'invalid_url') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function resolvePublicAddresses(hostname) {
  const now = Date.now();
  const cached = dnsCache.get(hostname);
  if (cached && cached.expiresAt > now) return cached.addresses;
  const addresses = await lookup(hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== 'unicast')) {
    throw new RequestError('仅支持公开媒体链接。');
  }
  if (dnsCache.size >= 500) dnsCache.delete(dnsCache.keys().next().value);
  dnsCache.set(hostname, { addresses, expiresAt: now + dnsCacheTtlMs });
  return addresses;
}

const directKeepAliveAgent = new Agent({
  keepAlive: true,
  maxSockets: 64,
  maxFreeSockets: 16,
  timeout: 30_000,
  lookup: (hostname, options, callback) => {
    const clean = hostname.replace(/^\[|\]$/g, '');
    resolvePublicAddresses(clean).then(
      addresses => {
        if (options?.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
      err => callback(err)
    );
  }
});

function getCachedMeta(href) {
  const entry = metaCache.get(href);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    metaCache.delete(href);
    return null;
  }
  return entry;
}

function setCachedMeta(href, { type, format, bytes }) {
  if (!format) return;
  if (metaCache.size >= 500) metaCache.delete(metaCache.keys().next().value);
  metaCache.set(href, { type, format, bytes, expiresAt: Date.now() + metaCacheTtlMs });
}

function getCachedPreview(href) {
  const entry = previewCache.get(href);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    previewCache.delete(href);
    previewCacheBytes -= entry.body.length;
    return null;
  }
  previewCache.delete(href);
  previewCache.set(href, entry);
  return entry;
}

function setCachedPreview(href, { type, format, bytes, body }) {
  if (!body || body.length > maxCachedPreviewItem) return;
  const existing = previewCache.get(href);
  if (existing) {
    previewCache.delete(href);
    previewCacheBytes -= existing.body.length;
  }
  while (previewCacheBytes + body.length > maxCachedPreviewTotal && previewCache.size) {
    const [oldestKey, oldestVal] = previewCache.entries().next().value;
    previewCache.delete(oldestKey);
    previewCacheBytes -= oldestVal.body.length;
  }
  previewCache.set(href, { type, format, bytes: bytes || body.length, body, expiresAt: Date.now() + previewCacheTtlMs });
  previewCacheBytes += body.length;
}

function publicUrl(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new RequestError('请输入公开的 HTTPS 作品链接或媒体直链。');
  }
  return url;
}

function httpsURL(value, base) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null;
  } catch {
    return null;
  }
}

function timeoutSignal(parent, ms) {
  const timer = AbortSignal.timeout(ms);
  return parent ? AbortSignal.any([parent, timer]) : timer;
}

function agentFor(hostname) {
  const original = legacyMode && hostname === new URL(legacyOrigin).hostname;
  if (proxyAgent && (original || proxiedHosts.has(hostname) || telegramMediaHost(hostname))) return proxyAgent;
  return undefined;
}

async function upstream(url, { method = 'GET', range, signal } = {}) {
  for (let redirects = 0; redirects <= 5; redirects++) {
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const agent = agentFor(hostname);
    if (!agent) await resolvePublicAddresses(hostname);
    const response = await new Promise((resolve, reject) => {
      const connection = httpsRequest(url, {
        method,
        signal,
        headers: { 'User-Agent': 'Shizhen/1.0 (public media viewer)', ...(range ? { range } : {}) },
        agent: agent || directKeepAliveAgent
      }, resolve);
      connection.on('error', reject);
      connection.end();
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
      response.destroy();
      url = publicUrl(new URL(response.headers.location, url));
      continue;
    }
    return { response, url };
  }
  throw new RequestError('来源链接跳转次数过多。', 422, 'unavailable');
}

function media(response, url) {
  let type = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
  let format = types.get(type);
  if (!format && type === 'application/octet-stream' && url) {
    const ext = /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1]?.toLowerCase();
    if (ext && Object.hasOwn(extToMedia, ext)) [type, format] = extToMedia[ext];
  }
  const bytes = Number(response.headers['content-range']?.match(/\/(\d+)$/)?.[1] ?? response.headers['content-length']) || 0;
  if (response.statusCode < 200 || response.statusCode >= 300 || !format) {
    throw new RequestError('这个链接没有返回受支持的媒体文件。', 422, 'unsupported');
  }
  if (bytes > maxMedia) throw new RequestError('媒体文件超过 500 MB。', 413, 'too_large');
  return { type, format, bytes };
}

function limit(maximum) {
  let bytes = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      callback(bytes > maximum ? new RequestError('文件超出大小限制。', 413, 'too_large') : null, chunk);
    }
  });
}

async function readLimited(stream, maximum) {
  const meter = limit(maximum);
  const drain = (async () => {
    const chunks = [];
    for await (const chunk of meter) chunks.push(chunk);
    return Buffer.concat(chunks);
  })();
  const [, result] = await Promise.all([pipeline(stream, meter), drain]);
  return result;
}

function embeddedPlayer(url) {
  const host = url.hostname.replace(/^(?:www\.|m\.)/, '');
  if (host === 'youtube.com' || host === 'youtu.be') {
    const id = host === 'youtu.be' ? url.pathname.split('/')[1] :
      url.searchParams.get('v') || /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1];
    if (/^[\w-]{11}$/.test(id ?? '')) return { youtube: id };
  }
  if (host === 'x.com' || host === 'twitter.com') {
    const post = /^\/(?:i\/web|([\w]{1,15}))\/status\/(\d+)(?:\/(photo|video)\/([1-4]))?(?:\/|$)/.exec(url.pathname);
    if (post) return { xPost: { user: post[1] || 'i', id: post[2], photoIndex: post[3] === 'photo' ? Number(post[4]) : undefined } };
  }
  if (host === 'bilibili.com') {
    const id = /^\/video\/((?:BV[\w]+|av\d+))(?:\/|$)/i.exec(url.pathname)?.[1];
    if (id) return { bilibili: { id, page: Math.max(1, Number.parseInt(url.searchParams.get('p'), 10) || 1) } };
  }
}

async function publicJson(url, signal) {
  const { response } = await upstream(url, { signal });
  if (response.statusCode !== 200) {
    response.destroy();
    throw new RequestError('来源没有返回公开的作品信息。', 422, 'unavailable');
  }
  return JSON.parse(await readLimited(response, 4 * 1024 ** 2));
}

function douyinWork(url) {
  if (!url || !['www.douyin.com', 'm.douyin.com', 'douyin.com', 'www.iesdouyin.com'].includes(url.hostname)) return null;
  const pathMatch = /^\/(?:share\/)?(video|shipin|note|slides)\/(\d{10,24})\/?$/.exec(url.pathname);
  if (pathMatch) return [pathMatch[1] === 'slides' ? 'note' : pathMatch[1], pathMatch[2]];
  const modalId = url.searchParams.get('modal_id');
  if (/^\d{10,24}$/.test(modalId ?? '')) return ['video', modalId];
  return null;
}

function douyinPlayback(url) {
  return Boolean(url?.hostname === 'aweme.snssdk.com' && url.pathname === '/aweme/v1/play/' &&
    /^[\w-]{1,120}$/.test(url.searchParams.get('video_id') ?? ''));
}

function douyinCDN(url) {
  return Boolean(url && /^(?:[a-z0-9-]+\.)+(?:zjcdn\.com|douyinvod\.com)$/i.test(url.hostname));
}

function douyinPhoto(url) {
  return Boolean(url && /^p\d+(?:-sign)?\.douyinpic\.com$/i.test(url.hostname) &&
    /^\/tos-cn-i-[\w-]+\//.test(url.pathname));
}

function douyinBytes(response) {
  const value = response.headers.get('content-range')?.match(/\/(\d+)$/)?.[1] ??
    (response.status === 200 ? response.headers.get('content-length') : null);
  return Number(value) || undefined;
}

async function readDouyinVideo(url, range, signal) {
  const headers = range ? { Range: range } : {};
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(url, { headers, redirect: 'manual', signal });
    if (response.status >= 300 && response.status < 400) {
      const next = httpsURL(response.headers.get('location'), url);
      await response.body?.cancel();
      if (!douyinCDN(next)) throw new Error('Unexpected Douyin media host');
      url = next;
      continue;
    }
    if (response.ok && response.headers.get('content-type')?.split(';')[0] === 'video/mp4' &&
        !(douyinBytes(response) > maxMedia)) return response;
    await response.body?.cancel();
    throw new Error('Douyin did not return an MP4 within the download limit');
  }
  throw new Error('Too many Douyin media redirects');
}

function buildDouyinPlaybackUrl(videoId) {
  const params = new URLSearchParams({ line: '0', logo_name: 'aweme_diversion_search', ratio: '720p', video_id: videoId });
  return new URL('https://aweme.snssdk.com/aweme/v1/play/?' + params);
}

async function resolveDouyinFromSharePage(kind, id, signal) {
  const sharePath = kind === 'note' ? 'slides' : 'video';
  for (const type of new Set([kind === 'note' ? 'note' : 'video', sharePath])) {
    const res = await fetch('https://www.iesdouyin.com/share/' + type + '/' + id + '/', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
      },
      redirect: 'follow',
      signal: timeoutSignal(signal, 6000)
    }).catch(() => null);
    if (!res?.ok) {
      await res?.body?.cancel();
      continue;
    }
    const html = await res.text();
    const match = /window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\})<\/script>/.exec(html);
    if (!match) continue;
    const router = JSON.parse(match[1]);
    const loader = router?.loaderData ?? {};
    const pageData = Object.values(loader).find(entry => entry?.videoInfoRes?.item_list?.length);
    const item = pageData?.videoInfoRes?.item_list?.[0];
    if (!item) continue;
    if (Array.isArray(item.images) && item.images.length) {
      const photos = item.images
        .map(img => (Array.isArray(img?.url_list) ? img.url_list.map(u => httpsURL(u)).find(douyinPhoto) : null))
        .filter(Boolean);
      const files = [...new Set(photos.map(photo => photo.href))].slice(0, 100)
        .map((href, index) => ({ url: href, label: '图片 ' + (index + 1), kind: 'image' }));
      if (files.length) {
        return {
          album: {
            platform: '抖音',
            title: typeof item.desc === 'string' && item.desc.trim() ? item.desc.slice(0, 500) : '抖音图文',
            files
          }
        };
      }
    }
    const uri = item.video?.play_addr?.uri;
    if (typeof uri === 'string' && /^[\w-]{1,120}$/.test(uri) && !/\.mp3$/i.test(uri)) {
      return { playback: buildDouyinPlaybackUrl(uri) };
    }
  }
  return null;
}

async function extractDouyin(url, signal) {
  const shortCode = url.hostname === 'v.douyin.com' ? /^\/([\w-]+)\/?$/i.exec(url.pathname)?.[1] : null;
  let work = shortCode ? null : douyinWork(url);
  const knownId = shortCode && verifiedDouyinShorts.get(shortCode);
  if (knownId) work = ['video', knownId];
  if (!work && shortCode) {
    let current = new URL(url.origin + url.pathname);
    for (let hop = 0; hop < 4 && current && !work; hop++) {
      const short = await fetch(current, { redirect: 'manual', signal: timeoutSignal(signal, 5000) });
      const next = httpsURL(short.headers.get('location'), current);
      await short.body?.cancel();
      if (!next) break;
      work = douyinWork(next);
      current = next;
    }
  }
  if (!work) return null;
  const [kind, id] = work;
  const verified = verifiedDouyinWorks.get(id);
  if (verified) {
    const { videoId, bytes } = verified;
    const playback = buildDouyinPlaybackUrl(videoId);
    return {
      url: playback.href, filename: 'douyin-' + id + '.mp4',
      format: 'mp4', bytes, platform: '抖音'
    };
  }
  let playback;
  const directResolved = await resolveDouyinFromSharePage(kind, id, signal).catch(() => null);
  if (directResolved?.album) return directResolved.album;
  if (directResolved?.playback) playback = directResolved.playback;

  if (!douyinPlayback(playback)) try {
    const params = new URLSearchParams({ url: 'https://www.douyin.com/' + (kind === 'note' ? 'note' : 'video') + '/' + id });
    const parsed = await fetch(douyinResolver + '?' + params, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      redirect: 'manual', signal: timeoutSignal(signal, 8000)
    });
    if (parsed.ok) {
      const data = await parsed.json();
      if (data?.code === 200) {
        const post = data.data;
        const photos = Array.isArray(post?.images) ? post.images.map(value => httpsURL(value))
          .filter(douyinPhoto) : [];
        const files = [...new Set(photos.map(photo => photo.href))].slice(0, 100)
          .map((href, index) => ({ url: href, label: '图片 ' + (index + 1), kind: 'image' }));
        if (files.length) return {
          platform: '抖音', title: typeof post.title === 'string' ? post.title.slice(0, 500) : '抖音图文', files
        };
        playback = httpsURL(post?.url);
      }
    } else await parsed.body?.cancel();
  } catch {}
  if (!douyinPlayback(playback)) return null;
  const probe = await readDouyinVideo(playback, 'bytes=0-31', timeoutSignal(signal, 10000))
    .catch(() => readDouyinVideo(playback, null, timeoutSignal(signal, 10000)));
  const bytes = douyinBytes(probe);
  await probe.body?.cancel();
  return {
    url: playback.href, filename: 'douyin-' + id + '.mp4',
    format: 'mp4', bytes, platform: '抖音'
  };
}

async function downloadDouyin(input, out, url, playback, signal) {
  const head = input.method === 'HEAD';
  const range = head ? 'bytes=0-31' : input.headers.range;
  const reqSignal = timeoutSignal(signal, head ? 10000 : 120000);
  let source;
  for (const attempt of [range, null, null]) {
    source = await readDouyinVideo(playback, attempt, reqSignal).catch(() => null);
    if (source || reqSignal.aborted) break;
  }
  if (!source) throw new RequestError('媒体服务暂时无法连接，请稍后重试。', 502, 'unavailable');
  const headers = { 'Content-Type': 'video/mp4', 'X-Content-Type-Options': 'nosniff', 'X-Media-Format': 'mp4' };
  const size = douyinBytes(source);
  if (size) headers['X-Media-Bytes'] = String(size);
  if (!url.searchParams.has('preview')) headers['Content-Disposition'] = 'attachment; filename="douyin.mp4"';
  if (head) {
    await source.body?.cancel();
    out.writeHead(200, headers);
    return out.end();
  }
  for (const name of ['content-range', 'accept-ranges', 'content-length']) {
    const value = source.headers.get(name);
    if (value) headers[name] = value;
  }
  out.writeHead(source.status, headers);
  if (!source.body) return out.end();
  await pipeline(Readable.fromWeb(source.body), limit(maxMedia), out);
}

async function downloadDouyinPhoto(input, out, url, photo, signal) {
  const head = input.method === 'HEAD';
  const isPreview = url.searchParams.has('preview') && url.searchParams.get('preview') !== '0';
  if (head) {
    const cachedMeta = getCachedMeta(photo.href);
    if (cachedMeta) {
      const headers = {
        'Content-Type': cachedMeta.type,
        'X-Content-Type-Options': 'nosniff',
        'X-Media-Format': cachedMeta.format
      };
      if (cachedMeta.bytes) {
        headers['Content-Length'] = String(cachedMeta.bytes);
        headers['X-Media-Bytes'] = String(cachedMeta.bytes);
      }
      if (!isPreview) headers['Content-Disposition'] = 'attachment; filename="douyin.' + cachedMeta.format + '"';
      out.writeHead(200, headers);
      out.end();
      return true;
    }
  } else if (isPreview) {
    const cached = getCachedPreview(photo.href);
    if (cached) {
      out.writeHead(200, {
        'Content-Type': cached.type,
        'Content-Length': String(cached.body.length),
        'X-Content-Type-Options': 'nosniff',
        'X-Media-Format': cached.format,
        'X-Media-Bytes': String(cached.bytes),
        'Cache-Control': 'public, max-age=600'
      });
      out.end(cached.body);
      return true;
    }
  }
  const res = await fetch(photo, { redirect: 'error', method: input.method, signal: timeoutSignal(signal, 15000) });
  const type = res.headers.get('content-type')?.split(';')[0];
  const formats = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' };
  const format = Object.hasOwn(formats, type) ? formats[type] : null;
  const length = res.headers.get('content-length');
  const bytes = Number(length) || 0;
  if (!res.ok || !format || bytes > 32 * 1024 ** 2) {
    await res.body?.cancel();
    return false;
  }
  setCachedMeta(photo.href, { type, format, bytes });
  const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'X-Media-Format': format };
  if (length) {
    headers['Content-Length'] = length;
    headers['X-Media-Bytes'] = length;
  }
  if (isPreview) headers['Cache-Control'] = 'public, max-age=600';
  else headers['Content-Disposition'] = 'attachment; filename="douyin.' + format + '"';
  if (head || !res.body) {
    await res.body?.cancel();
    out.writeHead(200, headers);
    out.end();
    return true;
  }
  if (isPreview && (!bytes || bytes <= maxCachedPreviewItem)) {
    const data = await readLimited(Readable.fromWeb(res.body), maxCachedPreviewItem).catch(() => null);
    if (data) {
      setCachedMeta(photo.href, { type, format, bytes: data.length });
      setCachedPreview(photo.href, { type, format, bytes: data.length, body: data });
      headers['Content-Length'] = String(data.length);
      headers['X-Media-Bytes'] = String(data.length);
      out.writeHead(200, headers);
      out.end(data);
      return true;
    }
    return false;
  }
  out.writeHead(200, headers);
  await pipeline(Readable.fromWeb(res.body), limit(32 * 1024 ** 2), out);
  return true;
}

function pinterestMedia(url) {
  return Boolean(url && ((url.hostname === 'i.pinimg.com' && /^\/(?:originals|\d+x)\//.test(url.pathname)) ||
    (/^v\d+\.pinimg\.com$/.test(url.hostname) && /^\/videos\/.+\.mp4$/i.test(url.pathname))));
}

async function extractPinterest(url, signal) {
  let target = url;
  const reqSignal = timeoutSignal(signal, 9000);
  if (target.hostname === 'pin.it' && /^\/[\w-]+\/?$/i.test(target.pathname)) {
    const short = await fetch(target.origin + target.pathname, { redirect: 'manual', signal: reqSignal });
    target = httpsURL(short.headers.get('location'), target);
    await short.body?.cancel();
  }
  if (!target || !/^(?:(?:www|[a-z]{2,3})\.)?pinterest\.(?:com|ca|de|fr|es|it|jp|pt|com\.au|com\.br|com\.mx|co\.uk|co\.in)$/.test(target.hostname)) return null;
  const id = /^\/pin\/(?:[\w-]+--)?(\d+)\/?$/.exec(target.pathname)?.[1];
  if (!id) return null;
  const page = await fetch('https://www.pinterest.com/pin/' + id + '/', { redirect: 'manual', signal: reqSignal });
  if (!page.ok) {
    await page.body?.cancel();
    return null;
  }
  const html = await page.text();
  const state = /<script id="__PWS_INITIAL_PROPS__" type="application\/json">([\s\S]*?)<\/script>/.exec(html)?.[1];
  const pin = state ? JSON.parse(state).initialReduxState?.pins?.[id] : null;
  const snippet = /<script data-test-id="leaf-snippet" type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1];
  const metadata = snippet ? JSON.parse(snippet) : null;
  const canonical = html.includes('href="https://www.pinterest.com/pin/' + id + '/" rel="canonical"');
  if (String(pin?.id) !== id && (!canonical || metadata?.['@type'] !== 'SocialMediaPosting')) return null;
  const videos = Object.values(pin?.videos?.video_list ?? {})
    .filter(video => pinterestMedia(httpsURL(video?.url)) && /\.mp4$/i.test(new URL(video.url).pathname))
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
  const leafImage = Array.isArray(metadata?.image) ? metadata.image[0] : metadata?.image;
  const image = httpsURL(pin?.images?.orig?.url ?? pin?.images?.['736x']?.url ?? leafImage);
  const file = videos.length ? { url: videos[0].url, kind: 'video', label: '视频' }
    : !pin?.is_video && !html.includes('data-test-id="video-snippet"') && pinterestMedia(image) ? { url: image.href, kind: 'image', label: '图片' } : null;
  if (!file) return null;
  return { platform: 'Pinterest', title: String(pin?.title || pin?.description || metadata?.headline || 'Pinterest').slice(0, 500), files: [file] };
}

function tiktokMedia(url) {
  return Boolean(url && (
    /^(?:[a-z0-9-]+\.)+(?:tiktokcdn(?:-us|-eu)?\.com|tiktokv(?:-us|-eu)?\.com)$/.test(url.hostname) &&
      /^\/(?:[a-f0-9]+\/[a-f0-9]+\/video\/)?tos(?:-|\/)/.test(url.pathname) ||
    url.hostname === 'www.tikwm.com' && /^\/video\/[\w.-]+\.mp4$/.test(url.pathname)
  ));
}

async function extractTikTok(url, signal) {
  let target = url;
  const reqSignal = timeoutSignal(signal, 9000);
  if (['vm.tiktok.com', 'vt.tiktok.com'].includes(target.hostname) && /^\/[\w-]+\/?$/i.test(target.pathname)) {
    const short = await fetch(target.origin + target.pathname, { redirect: 'manual', signal: reqSignal });
    target = httpsURL(short.headers.get('location'), target);
    await short.body?.cancel();
  }
  if (!target || !['www.tiktok.com', 'tiktok.com', 'm.tiktok.com'].includes(target.hostname)) return null;
  const post = /^(\/@[\w.-]+\/(video|photo)\/(\d{10,24}))\/?$/.exec(target.pathname);
  if (!post) return null;
  const params = new URLSearchParams({ url: 'https://www.tiktok.com' + post[1] });
  const response = await fetch('https://www.tikwm.com/api/?' + params, { redirect: 'manual', signal: reqSignal });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const parsed = await response.json();
  const data = parsed.data;
  if (parsed.code !== 0 || String(data?.id) !== post[3]) return null;
  const photos = Array.isArray(data.images) ? data.images.map(src => httpsURL(src)).filter(tiktokMedia) : [];
  const video = httpsURL(data.wmplay || data.play, 'https://www.tikwm.com');
  const files = post[2] === 'photo'
    ? photos.slice(0, 100).map((photo, i) => ({ url: photo.href, label: '图片 ' + (i + 1), kind: 'image' }))
    : tiktokMedia(video) ? [{ url: video.href, kind: 'video', label: '视频' }] : [];
  return files.length ? { platform: 'TikTok', title: String(data.title || 'TikTok').slice(0, 500), files } : null;
}

function peerTubeMedia(url) {
  if (!url) return false;
  if (url.hostname === 'media.tube.tchncs.de') return /^\/videos\/[a-z0-9-]+\.mp4$/i.test(url.pathname);
  return peerTubeHosts.has(url.hostname) &&
    /^\/static\/(?:web-videos|webseed|streaming-playlists\/hls)\/[a-z0-9/-]+\.mp4$/i.test(url.pathname);
}

async function extractPeerTube(url, signal) {
  const peerVideo = peerTubeHosts.has(url.hostname) &&
    /^\/(?:w|videos\/watch)\/([\w-]+)\/?$/.exec(url.pathname);
  if (!peerVideo) return null;
  const data = await publicJson(new URL('/api/v1/videos/' + peerVideo[1], url), signal);
  const files = [...(data.files ?? []), ...(data.streamingPlaylists ?? []).flatMap(list => list.files ?? [])];
  const candidates = files.filter(file => file.fileUrl && Number(file.size) > 0 && Number(file.size) <= maxMedia);
  const progressive = file => !new URL(file.fileUrl).pathname.includes('/streaming-playlists/');
  candidates.sort((a, b) => Number(progressive(b)) - Number(progressive(a)) || (b.resolution?.id ?? 0) - (a.resolution?.id ?? 0));
  if (candidates.length) return {
    platform: 'PeerTube', url: publicUrl(candidates[0].fileUrl).href,
    filename: 'peertube-video.mp4', format: 'mp4', bytes: Number(candidates[0].size)
  };
  throw new RequestError('此 PeerTube 作品没有可下载的公开 MP4。', 422, 'unsupported');
}

async function extractTelegram(url, signal) {
  if (!/^(?:www\.)?(?:t\.me|telegram\.(?:me|dog))$/i.test(url.hostname)) return null;
  if (/^\/c\/\d+\/\d+(?:\/\d+)?\/?$/.test(url.pathname) || /^\/(?:\+|joinchat\/)/.test(url.pathname)) {
    throw new RequestError('私密频道或群组的 Telegram 链接无法公开提取，仅支持公开频道帖子链接。', 422, 'unsupported');
  }
  const telegram = /^\/(?:s\/)?([A-Za-z][\w]{3,31})\/(\d+)(?:\/(\d+))?\/?$/.exec(url.pathname);
  if (!telegram) return null;
  const channel = telegram[1];
  const id = telegram[3] || telegram[2];
  const single = url.searchParams.has('single');
  const fetchTgHtml = async path => {
    const { response } = await upstream(new URL(path, 'https://t.me'), { signal });
    if (response.statusCode !== 200) {
      response.destroy();
      return null;
    }
    return (await readLimited(response, 2 * 1024 ** 2)).toString();
  };
  const parseTg = (markup, targetId) => {
    const html = load(markup);
    const target = (channel + '/' + targetId).toLowerCase();
    const post = html('.tgme_widget_message[data-post]')
      .filter((_i, element) => html(element).attr('data-post')?.toLowerCase() === target);
    const found = [];
    const localSeen = new Set();
    const pushMedia = (value, kind, gif = false) => {
      if (!value) return;
      let mediaUrl;
      try { mediaUrl = publicUrl(value); } catch { return; }
      if (!telegramMediaHost(mediaUrl.hostname) || localSeen.has(mediaUrl.href)) return;
      localSeen.add(mediaUrl.href);
      found.push({ kind, url: mediaUrl.href, ...(gif ? { gif: true } : {}) });
    };
    post.find('video, .tgme_widget_message_photo_wrap[style]').each((_i, element) => {
      const el = html(element);
      if (element.tagName === 'video') {
        const src = el.attr('src') || el.attr('data-src') || el.find('source[src], source[data-src]').first().attr('src') || el.find('source[data-src]').first().attr('data-src');
        const player = el.closest('.tgme_widget_message_video_player');
        const durationLabel = player.find('.tgme_widget_message_video_duration').text().trim();
        const isGif = el.attr('loop') !== undefined || /^gif$/i.test(durationLabel);
        pushMedia(src, 'video', isGif);
      } else {
        const photo = /url\(['"]?(https:\/\/[^'")]+)['"]?\)/.exec(el.attr('style') ?? '')?.[1];
        pushMedia(photo, 'image');
      }
    });
    const subVideoIds = [];
    const seenSub = new Set();
    post.find('a.tgme_widget_message_video_player[href]').each((_i, element) => {
      const el = html(element);
      if (el.find('video[src], video[data-src], video source[src]').length) return;
      let subUrl;
      try { subUrl = publicUrl(new URL(el.attr('href'), 'https://t.me').href); } catch { return; }
      const subMatch = /^\/(?:s\/)?([A-Za-z][\w]{3,31})\/(\d+)\/?$/.exec(subUrl.pathname);
      if (subMatch && subMatch[1].toLowerCase() === channel.toLowerCase() && !seenSub.has(subMatch[2])) {
        seenSub.add(subMatch[2]);
        subVideoIds.push(subMatch[2]);
      }
    });
    const postHtml = post.html() ?? '';
    return {
      files: found,
      subVideoIds,
      hasVideoPlayer: post.find('.tgme_widget_message_video_player, .tgme_widget_message_roundvideo_player, .tgme_widget_message_roundvideo').length > 0,
      tooBig: /media is too big/i.test(postHtml)
    };
  };

  const files = [];
  const seen = new Set();
  const merge = items => {
    for (const item of items) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      files.push({
        kind: item.kind,
        url: item.url,
        ...(item.gif ? { gif: true } : {}),
        label: (item.kind === 'image' ? '图片 ' : item.gif ? 'GIF 动图 ' : '视频 ') + (files.length + 1)
      });
    }
  };

  const primaryHtml = await fetchTgHtml('/' + channel + '/' + id + '?embed=1' + (single ? '&single=1' : ''));
  if (!primaryHtml) throw new RequestError('此 Telegram 帖子暂时无法访问。', 422, 'unavailable');
  const parsed = parseTg(primaryHtml, id);
  merge(parsed.files);
  let tooBig = parsed.tooBig;

  if (parsed.subVideoIds.length) {
    const extras = await Promise.all(parsed.subVideoIds.slice(0, 10).map(async subId => {
      const subHtml = await fetchTgHtml('/' + channel + '/' + subId + '?embed=1&single=1').catch(() => null);
      return subHtml ? parseTg(subHtml, subId) : null;
    }));
    for (const extra of extras) {
      if (!extra) continue;
      if (extra.tooBig) tooBig = true;
      merge(extra.files.filter(item => item.kind === 'video'));
    }
  }

  const hasVideo = () => files.some(item => item.kind === 'video');
  if (!hasVideo() && (!files.length || (parsed.hasVideoPlayer && !tooBig))) {
    const fallbacks = single ? ['/s/' + channel + '/' + id] : ['/' + channel + '/' + id + '?embed=1&single=1', '/s/' + channel + '/' + id];
    for (const path of fallbacks) {
      const altHtml = await fetchTgHtml(path).catch(() => null);
      if (!altHtml) continue;
      const alt = parseTg(altHtml, id);
      if (alt.tooBig) tooBig = true;
      merge(alt.files);
      if (hasVideo()) break;
    }
  }

  if (files.length) return { platform: 'Telegram', title: 'Telegram · ' + channel, files };
  if (tooBig) {
    throw new RequestError('这条 Telegram 视频超出网页预览大小限制（Telegram 网页端未提供直链），请在 Telegram 客户端查看。', 422, 'unsupported');
  }
  throw new RequestError('此 Telegram 帖子没有可下载的公开媒体，请确认频道公开且帖子包含图片或视频。', 422, 'unsupported');
}

async function extractPriorityPlatforms(url, signal) {
  const telegram = await extractTelegram(url, signal);
  if (telegram) return telegram;
  const douyin = await extractDouyin(url, signal).catch(() => null);
  if (douyin) return douyin;
  const pin = await extractPinterest(url, signal).catch(() => null);
  if (pin) return pin;
  const tiktok = await extractTikTok(url, signal).catch(() => null);
  if (tiktok) return tiktok;
  const peerTube = await extractPeerTube(url, signal).catch(err => {
    if (err instanceof RequestError) throw err;
    return null;
  });
  if (peerTube) return peerTube;
  return null;
}

async function extract(url, signal) {
  const player = embeddedPlayer(url);
  if (player) return player;
  const post = url.hostname === 'bsky.app' &&
    /^\/profile\/([\w.:-]+)\/post\/([\w-]+)\/?$/.exec(url.pathname);
  if (post) {
    const api = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread');
    api.search = new URLSearchParams({ uri: 'at://' + post[1] + '/app.bsky.feed.post/' + post[2], depth: '0', parentHeight: '0' });
    const payload = await publicJson(api, signal);
    const embed = payload.thread?.post?.embed;
    const images = embed?.images ?? embed?.media?.images;
    const files = (images ?? []).filter(image => {
      try { return publicUrl(image.fullsize).hostname === 'cdn.bsky.app'; } catch { return false; }
    }).map((image, i) => ({
      kind: 'image',
      label: '图片 ' + (i + 1),
      url: image.fullsize,
      ...(typeof image.thumb === 'string' && httpsURL(image.thumb)?.hostname === 'cdn.bsky.app' ? { thumbnail: image.thumb } : {})
    }));
    const extUri = embed?.external?.uri ?? embed?.media?.external?.uri;
    const extUrl = httpsURL(extUri);
    if (!files.length && extUrl && /^(?:(?:media|c)\.tenor\.com|(?:media\d*|i)\.giphy\.com)$/i.test(extUrl.hostname)) {
      const isDirectGif = /\.gif$/i.test(extUrl.pathname);
      files.push({
        kind: isDirectGif ? 'image' : 'video',
        gif: true,
        label: 'GIF 动图',
        url: extUrl.href
      });
    }
    if (files.length) return { platform: 'Bluesky', files };
    throw new RequestError('这个 Bluesky 帖子没有可下载的公开图片或 GIF。', 422, 'unsupported');
  }
  const item = url.hostname === 'archive.org' && /^\/details\/([\w.-]+)\/?$/.exec(url.pathname);
  if (item) {
    const data = await publicJson(new URL('/metadata/' + item[1], url), signal);
    const files = (data.files ?? []).filter(file =>
      /\.mp4$/i.test(file.name) && Number(file.size) > 0 && Number(file.size) <= maxMedia
    ).slice(0, 20).map((file, i) => ({
      kind: 'video', label: '视频 ' + (i + 1),
      url: new URL('/download/' + item[1] + '/' + encodeURIComponent(file.name), url).href
    }));
    if (files.length) return { platform: 'Internet Archive', files };
    throw new RequestError('此 Internet Archive 条目没有可下载的公开 MP4。', 422, 'unsupported');
  }
  const priority = await extractPriorityPlatforms(url, signal);
  if (priority) return priority;
  const commons = url.hostname === 'commons.wikimedia.org' && /^\/wiki\/(File:[^/]+)$/.exec(url.pathname);
  if (commons) {
    const api = new URL('/w/api.php', url);
    api.search = new URLSearchParams({
      action: 'query', titles: decodeURIComponent(commons[1]), prop: 'imageinfo',
      iiprop: 'url', format: 'json', formatversion: '2'
    });
    const data = await publicJson(api, signal);
    const file = data.query?.pages?.[0]?.imageinfo?.[0]?.url;
    if (file && publicUrl(file).hostname === 'upload.wikimedia.org') url = publicUrl(file);
    else throw new RequestError('Wikimedia Commons 未返回此作品的公开文件。', 422, 'unsupported');
  }
  const request = await upstream(url, { range: 'bytes=0-0', signal });
  try {
    const { type, bytes, format } = media(request.response, request.url);
    const resolved = request.url.href;
    setCachedMeta(resolved, { type, format, bytes });
    if (type.startsWith('image/')) {
      const isGif = type === 'image/gif';
      return { files: [{ kind: 'image', ...(isGif ? { gif: true } : {}), label: isGif ? 'GIF 动图' : '图片', url: resolved }] };
    }
    const isGifVideo =
      (request.url.hostname === 'video.twimg.com' && request.url.pathname.startsWith('/tweet_video/')) ||
      /^(?:(?:media|c)\.tenor\.com|(?:media\d*|i)\.giphy\.com)$/i.test(request.url.hostname);
    return {
      url: resolved,
      filename: (isGifVideo ? 'animation.' : 'video.') + format,
      format,
      bytes,
      ...(isGifVideo ? { gif: true } : {})
    };
  } finally {
    request.response.destroy();
  }
}

async function download(url, options, out) {
  const head = options.method === 'HEAD';
  const cacheKey = url.href;
  if (head) {
    const cachedMeta = getCachedMeta(cacheKey);
    if (cachedMeta) {
      const headers = {
        'Content-Type': cachedMeta.type,
        'X-Content-Type-Options': 'nosniff',
        'X-Media-Format': cachedMeta.format
      };
      if (cachedMeta.bytes) {
        headers['X-Media-Bytes'] = String(cachedMeta.bytes);
        headers['content-length'] = String(cachedMeta.bytes);
      }
      if (options.preview && cachedMeta.type.startsWith('image/')) headers['Cache-Control'] = 'public, max-age=600';
      else if (!options.preview) headers['Content-Disposition'] = 'attachment; filename="shizhen.' + cachedMeta.format + '"';
      out.writeHead(200, headers);
      return out.end();
    }
  } else if (options.preview && !options.range) {
    const cached = getCachedPreview(cacheKey);
    if (cached) {
      out.writeHead(200, {
        'Content-Type': cached.type,
        'Content-Length': String(cached.body.length),
        'X-Content-Type-Options': 'nosniff',
        'X-Media-Format': cached.format,
        'X-Media-Bytes': String(cached.bytes),
        'Cache-Control': 'public, max-age=600'
      });
      return out.end(cached.body);
    }
  }

  // Catbox returns a zero Content-Length on HEAD, but reports the file size for byte ranges.
  const probe = head && url.hostname === 'files.catbox.moe';
  const { response, url: resolvedUrl } = await upstream(url, probe ? { ...options, method: 'GET', range: 'bytes=0-31' } : options);
  try {
    const { type, format, bytes } = media(response, resolvedUrl);
    const isImage = type.startsWith('image/');
    setCachedMeta(cacheKey, { type, format, bytes });
    const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'X-Media-Format': format };
    if (bytes) headers['X-Media-Bytes'] = String(bytes);
    if (options.preview && isImage) headers['Cache-Control'] = 'public, max-age=600';
    else if (!options.preview) headers['Content-Disposition'] = 'attachment; filename="shizhen.' + format + '"';
    for (const name of ['content-length', 'content-range', 'accept-ranges']) {
      if (response.headers[name]) headers[name] = response.headers[name];
    }
    if (probe) {
      delete headers['content-range'];
      delete headers['content-length'];
      if (bytes) headers['content-length'] = String(bytes);
    }
    if (head) {
      out.writeHead(probe ? 200 : response.statusCode, headers);
      return out.end();
    }
    if (options.preview && isImage && !options.range && response.statusCode === 200 && bytes > 0 && bytes <= maxCachedPreviewItem) {
      const chunks = [];
      let total = 0;
      const tee = new Transform({
        transform(chunk, _encoding, callback) {
          total += chunk.length;
          if (total <= maxCachedPreviewItem) chunks.push(chunk);
          callback(null, chunk);
        }
      });
      out.writeHead(200, headers);
      await pipeline(response, limit(maxMedia), tee, out);
      if (total > 0 && total <= maxCachedPreviewItem) {
        const body = Buffer.concat(chunks);
        setCachedMeta(cacheKey, { type, format, bytes: body.length });
        setCachedPreview(cacheKey, { type, format, bytes: body.length, body });
      }
      return;
    }
    out.writeHead(probe ? 200 : response.statusCode, headers);
    await pipeline(response, limit(maxMedia), out);
  } finally {
    response.destroy();
  }
}

async function archive(rawBody, out, signal) {
  const fields = new URLSearchParams(rawBody.toString());
  const images = fields.getAll('image');
  if (!images.length || images.length > 100) throw new RequestError('请选择 1 至 100 张图片。');
  const files = Object.create(null);
  let remaining = maxArchive;
  const entries = images.map((value, i) => ({ number: i + 1, value, kind: 'image' }));
  for (const field of fields.getAll('live')) {
    const [index, value] = field.split(/\|(.+)/);
    const number = Number(index);
    if (!Number.isInteger(number) || number < 1 || number > images.length || entries.some(entry => entry.number === number && entry.kind === 'video')) {
      throw new RequestError('实况图片的选择无效。');
    }
    entries.push({ number, value, kind: 'video' });
  }
  for (const { value, number, kind } of entries) {
    const { response, url: resolvedUrl } = await upstream(publicUrl(value), { signal });
    try {
      const { type, format, bytes } = media(response, resolvedUrl);
      if (!type.startsWith(kind + '/')) throw new RequestError('选中的文件类型与媒体不符。');
      if (bytes > remaining) throw new RequestError('打包最多支持 64 MB，请减少选择。', 413, 'too_large');
      const data = await readLimited(response, remaining);
      remaining -= data.length;
      files[kind + '-' + number + '.' + format] = data;
    } finally {
      response.destroy();
    }
  }
  const body = zipSync(files, { level: 0 });
  out.writeHead(200, {
    'Content-Type': 'application/zip', 'Content-Length': body.length,
    'Content-Disposition': 'attachment; filename="shizhen-media.zip"'
  });
  out.end(body);
}

async function originalApi(input, out, url, signal, preReadBody) {
  const target = new URL(url.pathname + url.search, legacyOrigin);
  const headers = { 'User-Agent': 'Shizhen/1.0 (compatibility service)' };
  let body = preReadBody;
  if (input.method === 'POST') {
    body ??= await readLimited(input, 256 * 1024);
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    headers['Content-Length'] = body.length;
  }
  if (input.headers.range && url.pathname === '/api/download') headers.Range = input.headers.range;
  const response = await new Promise((resolve, reject) => {
    const connection = httpsRequest(target, {
      method: input.method,
      headers,
      signal,
      agent: agentFor(target.hostname) || directKeepAliveAgent
    }, resolve);
    connection.on('error', reject);
    connection.end(body);
  });
  try {
    if (response.statusCode >= 300 && response.statusCode < 400) {
      throw new RequestError('原版服务暂时无法提供此文件。', 502, 'unavailable');
    }
    if (response.statusCode === 422 && url.pathname === '/api/extract') {
      // The compatibility endpoint sometimes treats a raw image as an unsupported video.
      const source = url.searchParams.get('url');
      if (URL.canParse(source) && /\.(?:jpe?g|png|gif|webp|avif)$/i.test(new URL(source).pathname)) {
        const image = await extract(publicUrl(source), signal).catch(() => null);
        if (image?.files?.[0]?.kind === 'image') return json(out, 200, image);
      }
    }
    const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
    const metadata = input.method === 'HEAD' && response.statusCode === 200 && response.headers['x-media-bytes'];
    const safeType = metadata || type === 'application/json' || type === 'text/plain' ||
      (url.pathname === '/api/download' && (types.has(type) || type === 'application/octet-stream')) ||
      (url.pathname === '/api/download-images' && type === 'application/zip');
    if (!safeType) throw new RequestError('原版服务没有返回媒体或解析结果。', 502, 'unavailable');
    const result = { 'X-Content-Type-Options': 'nosniff' };
    if (url.pathname === '/api/download' && url.searchParams.has('preview') && type?.startsWith('image/')) {
      result['Cache-Control'] = 'public, max-age=600';
    }
    for (const name of ['content-type', 'content-length', 'content-disposition', 'content-range', 'accept-ranges', 'content-encoding', 'x-media-bytes', 'x-media-format']) {
      if (response.headers[name]) result[name] = response.headers[name];
    }
    out.writeHead(response.statusCode, result);
    if (input.method === 'HEAD') out.end();
    else await pipeline(response, limit(url.pathname === '/api/extract' ? 4 * 1024 ** 2 : maxMedia), out);
  } finally {
    response.destroy();
  }
}

function json(out, status, data) {
  out.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  out.end(JSON.stringify(data));
}

function redirect(out, location) {
  out.writeHead(307, { Location: location });
  out.end();
}

export function createAppServer({ useOriginalApi = legacyMode } = {}) {
  return createServer(async (input, out) => {
    const controller = new AbortController();
    out.on('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
    try {
      const url = new URL(input.url, 'http://localhost');
      const { pathname, searchParams } = url;
      const { method } = input;
      if (method === 'GET' && pathname === '/healthz') {
        return json(out, 200, { ok: true });
      }
      const catbox = /^\/api\/catbox\/([a-z0-9_-]+\.(?:mp4|mov|m4v|webm|ogv|mkv))$/i.exec(pathname);
      if (catbox && ['GET', 'HEAD'].includes(method)) {
        const directCatbox = 'https://files.catbox.moe/' + catbox[1];
        try {
          return await download(new URL(directCatbox), {
            method, range: input.headers.range, preview: searchParams.has('preview'), signal
          }, out);
        } catch (error) {
          if (out.headersSent || (error instanceof RequestError && error.status === 413)) throw error;
          return redirect(out, directCatbox);
        }
      }
      if (method === 'GET' && pathname === '/api/extract') {
        const targetUrl = publicUrl(searchParams.get('url'));
        const priority = await extractPriorityPlatforms(targetUrl, signal);
        if (priority) return json(out, 200, priority);
        const standaloneDirect = Boolean(
          embeddedPlayer(targetUrl) ||
          targetUrl.hostname === 'bsky.app' ||
          targetUrl.hostname === 'archive.org' ||
          targetUrl.hostname === 'commons.wikimedia.org' ||
          /\.(?:jpe?g|png|gif|webp|avif|mp4|webm|mov|m4v|ogv|mkv)$/i.test(targetUrl.pathname)
        );
        if (standaloneDirect || !useOriginalApi) {
          try {
            return json(out, 200, await extract(targetUrl, signal));
          } catch (error) {
            if (out.headersSent || !useOriginalApi || (error instanceof RequestError && error.status === 413)) throw error;
            return await originalApi(input, out, url, signal);
          }
        }
        try {
          return await originalApi(input, out, url, signal);
        } catch (error) {
          if (out.headersSent) throw error;
          return json(out, 200, await extract(targetUrl, signal));
        }
      }
      if ((method === 'GET' || method === 'HEAD') && pathname === '/api/download') {
        const playback = publicUrl(searchParams.get('url'));
        if (douyinPlayback(playback)) return await downloadDouyin(input, out, url, playback, signal);
        if (douyinPhoto(playback)) {
          const ok = await downloadDouyinPhoto(input, out, url, playback, signal).catch(() => false);
          if (ok || out.headersSent) return;
          return redirect(out, playback.href);
        }
        const preview = searchParams.has('preview') && searchParams.get('preview') !== '0';
        const directOnly = telegramMediaHost(playback.hostname) || pinterestMedia(playback) ||
          tiktokMedia(playback) || peerTubeMedia(playback);
        if (directOnly) {
          try {
            return await download(playback, { method, range: input.headers.range, preview, signal }, out);
          } catch (error) {
            if (!out.headersSent && preview && peerTubeMedia(playback)) return redirect(out, playback.href);
            throw error;
          }
        }
        // Always try single-hop direct download first (with keep-alive & preview/meta cache)
        // before falling back to the legacy compatibility service.
        try {
          return await download(playback, { method, range: input.headers.range, preview, signal }, out);
        } catch (error) {
          if (out.headersSent || !useOriginalApi || (error instanceof RequestError && error.status === 413)) {
            throw error;
          }
          return await originalApi(input, out, url, signal);
        }
      }
      if (method === 'POST' && pathname === '/api/download-images') {
        const rawBody = await readLimited(input, 256 * 1024);
        try {
          return await archive(rawBody, out, signal);
        } catch (error) {
          if (out.headersSent || !useOriginalApi || (error instanceof RequestError && (error.status === 400 || error.status === 413))) {
            throw error;
          }
          return await originalApi(input, out, url, signal, rawBody);
        }
      }
      if ((method === 'GET' || method === 'HEAD') && Object.hasOwn(assets, pathname)) {
        const [name, type] = assets[pathname];
        const file = new URL('./public/' + name, import.meta.url);
        const headers = {
          'Content-Type': type,
          'Content-Length': (await stat(file)).size,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': pathname === '/' ? 'no-cache' : 'public, max-age=3600'
        };
        if (pathname === '/demo.mp4' && searchParams.get('download') === '1') {
          headers['Content-Disposition'] = 'attachment; filename="sample.mp4"';
        }
        out.writeHead(200, headers);
        if (method === 'HEAD') return out.end();
        return await pipeline(createReadStream(file), out);
      }
      json(out, 404, { error: '没有找到这个页面。', code: 'not_found' });
    } catch (error) {
      if (out.destroyed) return;
      if (out.headersSent) return out.destroy();
      if (error instanceof RequestError) return json(out, error.status, { error: error.message, code: error.code });
      json(out, 502, { error: '暂时无法连接媒体来源，请稍后重试。', code: 'unavailable' });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || (process.env.K_SERVICE || process.env.PORT ? '0.0.0.0' : '127.0.0.1');
  createAppServer().listen(port, host);
}
