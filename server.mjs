import { createServer } from 'node:http';
import { Agent, request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns/promises';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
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
const proxyAgent = proxy ? new Agent({ proxyEnv: { HTTPS_PROXY: proxy } }) : undefined;
const maxMedia = 500 * 1024 ** 2;
const maxArchive = 64 * 1024 ** 2;
const types = new Map(Object.entries({
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'video/x-m4v': 'm4v', 'video/ogg': 'ogv', 'video/x-matroska': 'mkv',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif'
}));
const assets = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/glass-engine.js': ['glass-engine.js', 'text/javascript; charset=utf-8'],
  '/glass.js': ['glass.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/lake.webp': ['lake.webp', 'image/webp'],
  '/demo.mp4': ['demo.mp4', 'video/mp4']
};

class RequestError extends Error {
  constructor(message, status = 400, code = 'invalid_url') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function publicUrl(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new RequestError('请输入公开的 HTTPS 作品链接或媒体直链。');
  }
  return url;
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
    const addresses = agent ? [] : await lookup(hostname, { all: true });
    if (!agent && (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== 'unicast'))) {
      throw new RequestError('仅支持公开媒体链接。');
    }
    const response = await new Promise((resolve, reject) => {
      const connection = httpsRequest(url, {
        method, signal, headers: { 'User-Agent': 'Shizhen/1.0 (public media viewer)', ...(range ? { range } : {}) },
        ...(agent ? { agent } : {
          agent: false,
          lookup: (_hostname, options, callback) => {
            if (options.all) callback(null, addresses);
            else callback(null, addresses[0].address, addresses[0].family);
          }
        })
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

function media(response) {
  const type = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
  const format = types.get(type);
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
    const post = /^\/([\w]{1,15})\/status\/(\d+)(?:\/photo\/([1-4]))?(?:\/|$)/.exec(url.pathname);
    if (post) return { xPost: { user: post[1], id: post[2], photoIndex: Number(post[3]) || undefined } };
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

const peerTubeHosts = new Set(['framatube.org', 'tube.tchncs.de', 'tilvids.com']);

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
    }).map((image, i) => ({ kind: 'image', label: '图片 ' + (i + 1), url: image.fullsize }));
    if (files.length) return { platform: 'Bluesky', files };
    throw new RequestError('这个 Bluesky 帖子没有可下载的公开图片。', 422, 'unsupported');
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
  const peerVideo = peerTubeHosts.has(url.hostname) &&
    /^\/(?:w|videos\/watch)\/([\w-]+)\/?$/.exec(url.pathname);
  if (peerVideo) {
    const data = await publicJson(new URL('/api/v1/videos/' + peerVideo[1], url), signal);
    const files = [...(data.files ?? []), ...(data.streamingPlaylists ?? []).flatMap(list => list.files ?? [])];
    const candidates = files.filter(file => file.fileUrl && Number(file.size) > 0 && Number(file.size) <= maxMedia)
      .sort((a, b) => (b.resolution?.id ?? 0) - (a.resolution?.id ?? 0));
    if (candidates.length) return {
      platform: 'PeerTube', url: publicUrl(candidates[0].fileUrl).href,
      filename: 'peertube-video.mp4', format: 'mp4', bytes: Number(candidates[0].size)
    };
    throw new RequestError('此 PeerTube 作品没有可下载的公开 MP4。', 422, 'unsupported');
  }
  if (/^(?:www\.)?(?:t\.me|telegram\.(?:me|dog))$/i.test(url.hostname)) {
    if (/^\/c\/\d+\/\d+(?:\/\d+)?\/?$/.test(url.pathname) || /^\/(?:\+|joinchat\/)/.test(url.pathname)) {
      throw new RequestError('私密频道或群组的 Telegram 链接无法公开提取，仅支持公开频道帖子链接。', 422, 'unsupported');
    }
    const telegram = /^\/(?:s\/)?([A-Za-z][\w]{3,31})\/(\d+)(?:\/(\d+))?\/?$/.exec(url.pathname);
    if (telegram) {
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
        const pushMedia = (value, kind) => {
          if (!value) return;
          let mediaUrl;
          try { mediaUrl = publicUrl(value); } catch { return; }
          if (!telegramMediaHost(mediaUrl.hostname) || localSeen.has(mediaUrl.href)) return;
          localSeen.add(mediaUrl.href);
          found.push({ kind, url: mediaUrl.href });
        };
        post.find('video, .tgme_widget_message_photo_wrap[style]').each((_i, element) => {
          const el = html(element);
          if (element.tagName === 'video') {
            const src = el.attr('src') || el.attr('data-src') || el.find('source[src], source[data-src]').first().attr('src') || el.find('source[data-src]').first().attr('data-src');
            pushMedia(src, 'video');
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
            label: (item.kind === 'image' ? '图片 ' : '视频 ') + (files.length + 1)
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
  }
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
    const { type, bytes, format } = media(request.response);
    const resolved = request.url.href;
    if (type.startsWith('image/')) return { files: [{ kind: 'image', label: '图片', url: resolved }] };
    return { url: resolved, filename: 'video.' + format, format, bytes };
  } finally {
    request.response.destroy();
  }
}

async function download(url, options, out) {
  const head = options.method === 'HEAD';
  // Catbox returns a zero Content-Length on HEAD, but reports the file size for byte ranges.
  const probe = head && url.hostname === 'files.catbox.moe';
  const { response } = await upstream(url, probe ? { ...options, method: 'GET', range: 'bytes=0-31' } : options);
  try {
    const { type, format, bytes } = media(response);
    const headers = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' };
    if (head) {
      if (bytes) headers['X-Media-Bytes'] = String(bytes);
      headers['X-Media-Format'] = format;
    }
    if (!options.preview) headers['Content-Disposition'] = 'attachment; filename="shizhen.' + format + '"';
    for (const name of ['content-length', 'content-range', 'accept-ranges']) {
      if (response.headers[name]) headers[name] = response.headers[name];
    }
    if (probe) {
      delete headers['content-range'];
      delete headers['content-length'];
      if (bytes) headers['content-length'] = String(bytes);
    }
    out.writeHead(probe ? 200 : response.statusCode, headers);
    if (head) out.end();
    else await pipeline(response, limit(maxMedia), out);
  } finally {
    response.destroy();
  }
}

async function archive(input, out, signal) {
  const fields = new URLSearchParams((await readLimited(input, 256 * 1024)).toString());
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
    const { response } = await upstream(publicUrl(value), { signal });
    try {
      const { type, format, bytes } = media(response);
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

async function originalApi(input, out, url, signal) {
  const target = new URL(url.pathname + url.search, legacyOrigin);
  const headers = { 'User-Agent': 'Shizhen/1.0 (compatibility service)' };
  let body;
  if (input.method === 'POST') {
    body = await readLimited(input, 256 * 1024);
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    headers['Content-Length'] = body.length;
  }
  if (input.headers.range && url.pathname === '/api/download') headers.Range = input.headers.range;
  const response = await new Promise((resolve, reject) => {
    const connection = httpsRequest(target, { method: input.method, headers, signal, agent: agentFor(target.hostname) }, resolve);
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

createServer(async (input, out) => {
  const controller = new AbortController();
  out.on('close', () => controller.abort());
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
  try {
    const url = new URL(input.url, 'http://localhost');
    const { pathname, searchParams } = url;
    const { method } = input;
    const catbox = /^\/api\/catbox\/([a-z0-9_-]+\.(?:mp4|mov|m4v|webm|ogv|mkv))$/i.exec(pathname);
    if (catbox && ['GET', 'HEAD'].includes(method)) {
      return await download(new URL('https://files.catbox.moe/' + catbox[1]), {
        method, range: input.headers.range, preview: searchParams.has('preview'), signal
      }, out);
    }
    if (legacyMode && (
      (method === 'GET' && pathname === '/api/extract') ||
      ((method === 'GET' || method === 'HEAD') && pathname === '/api/download') ||
      (method === 'POST' && pathname === '/api/download-images')
    )) return await originalApi(input, out, url, signal);
    if (method === 'GET' && pathname === '/api/extract') {
      return json(out, 200, await extract(publicUrl(searchParams.get('url')), signal));
    }
    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/download') {
      return await download(publicUrl(searchParams.get('url')), {
        method, range: input.headers.range, preview: searchParams.get('preview') === '1', signal
      }, out);
    }
    if (method === 'POST' && pathname === '/api/download-images') return await archive(input, out, signal);
    if ((method === 'GET' || method === 'HEAD') && Object.hasOwn(assets, pathname)) {
      const [name, type] = assets[pathname];
      const file = new URL('./public/' + name, import.meta.url);
      const headers = { 'Content-Type': type, 'Content-Length': (await stat(file)).size };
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
}).listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1');
