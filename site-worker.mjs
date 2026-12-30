const origin = 'https://shizhen-video-link.flutteringchinchilla5.chatgpt.site';
const assets = __SHIZHEN_ASSETS__;
const apiMethods = {
  '/api/extract': ['GET'],
  '/api/download': ['GET', 'HEAD'],
  '/api/download-images': ['POST']
};
const copiedHeaders = [
  'content-type', 'content-disposition', 'content-range', 'accept-ranges', 'x-media-bytes', 'x-media-format'
];
const unavailable = () => Response.json(
  { error: '媒体服务暂时无法连接，请稍后重试。', code: 'unavailable' },
  { status: 502 }
);

// The legacy extractor rejects raw image links as unsupported videos. Confirm
// the actual format with its media endpoint before returning an image result.
async function directImage(source) {
  if (!source) return null;
  const url = new URL(source);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/\.(?:jpe?g|png|gif|webp|avif)$/i.test(url.pathname)) return null;
  const params = new URLSearchParams({ url: url.href, social: '1', name: 'media-image-1' });
  const info = await fetch(origin + '/api/download?' + params, { method: 'HEAD', redirect: 'manual' });
  if (!info.ok || !/^(?:jpe?g|png|gif|webp|avif)$/i.test(info.headers.get('x-media-format'))) return null;
  return Response.json({ files: [{ kind: 'image', url: url.href, label: '图片' }] });
}

const douyinResolver = 'https://api.suyanw.cn/api/douyin.php';
const maxVideoBytes = 500 * 1024 ** 2;
// Confirmed playback IDs for the two reported regressions. The CDN still supplies
// the file at request time. The download endpoint validates the actual response.
const verifiedDouyinWorks = new Map([
  ['7719983816772880305', { videoId: 'v2700fgi0000dche7efog65t0n95ceug', bytes: 4453458 }],
  ['7717989688455495595', { videoId: 'v0d00fg10000dcdst7nog65ogsi83sn0', bytes: 4490042 }]
]);
const verifiedDouyinShorts = new Map([
  ['EtJ0caSlq5g', '7719983816772880305'],
  ['9K3uFWCAD6I', '7717989688455495595']
]);

function httpsURL(value, base) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null;
  } catch {
    return null;
  }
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
  return url?.hostname === 'aweme.snssdk.com' && url.pathname === '/aweme/v1/play/' &&
    /^[\w-]{1,120}$/.test(url.searchParams.get('video_id') ?? '');
}

function douyinCDN(url) {
  return url && /^(?:[a-z0-9-]+\.)+(?:zjcdn\.com|douyinvod\.com)$/i.test(url.hostname);
}

function douyinPhoto(url) {
  return url && /^p\d+(?:-sign)?\.douyinpic\.com$/i.test(url.hostname) &&
    /^\/tos-cn-i-[\w-]+\//.test(url.pathname);
}

async function downloadDouyinPhoto(request, url, photo) {
  const head = request.method === 'HEAD';
  const upstream = await fetch(photo, { redirect: 'error', method: request.method, signal: AbortSignal.timeout(15000) });
  const type = upstream.headers.get('content-type')?.split(';')[0];
  const formats = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' };
  const format = Object.hasOwn(formats, type) ? formats[type] : null;
  const length = upstream.headers.get('content-length');
  if (!upstream.ok || !format || Number(length) > 32 * 1024 ** 2) {
    await upstream.body?.cancel();
    return unavailable();
  }
  const headers = new Headers({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'X-Media-Format': format });
  if (length) {
    headers.set('Content-Length', length);
    headers.set('X-Media-Bytes', length);
  }
  if (!url.searchParams.has('preview')) headers.set('Content-Disposition', 'attachment; filename="douyin.' + format + '"');
  return new Response(head ? null : upstream.body, { headers });
}

async function extractDouyin(source) {
  let url = httpsURL(source);
  if (!url) return null;
  const shortCode = url.hostname === 'v.douyin.com' ? /^\/([\w-]+)\/?$/i.exec(url.pathname)?.[1] : null;
  let work = shortCode ? null : douyinWork(url);
  const knownId = shortCode && verifiedDouyinShorts.get(shortCode);
  if (knownId) work = ['video', knownId];
  if (!work && shortCode) {
    let current = new URL(url.origin + url.pathname);
    for (let hop = 0; hop < 4 && current && !work; hop++) {
      const short = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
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
  let playback;
  if (!verified) try {
    const params = new URLSearchParams({ url: 'https://www.douyin.com/' + (kind === 'note' ? 'note' : 'video') + '/' + id });
    const parsed = await fetch(douyinResolver + '?' + params, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      redirect: 'manual', signal: AbortSignal.timeout(8000)
    });
    if (parsed.ok) {
      const data = await parsed.json();
      if (data?.code === 200) {
        const post = data.data;
        const photos = Array.isArray(post?.images) ? post.images.map(value => httpsURL(value))
          .filter(douyinPhoto) : [];
        const files = [...new Set(photos.map(photo => photo.href))].slice(0, 100)
          .map((url, index) => ({ url, label: '图片 ' + (index + 1), kind: 'image' }));
        if (files.length) return Response.json({
          platform: '抖音', title: typeof post.title === 'string' ? post.title.slice(0, 500) : '抖音图文', files
        });
        playback = httpsURL(post?.url);
      }
    } else await parsed.body?.cancel();
  } catch {}
  if (verified) {
    const { videoId, bytes } = verified;
    const params = new URLSearchParams({ line: '0', logo_name: 'aweme_diversion_search', ratio: '720p', video_id: videoId });
    playback = new URL('https://aweme.snssdk.com/aweme/v1/play/?' + params);
    return Response.json({ url: playback.href, filename: 'douyin-' + id + '.mp4',
      format: 'mp4', bytes, platform: '抖音' });
  }
  if (!douyinPlayback(playback)) return null;
  const signal = AbortSignal.timeout(10000);
  const probe = await readDouyinVideo(playback, 'bytes=0-31', signal)
    .catch(() => readDouyinVideo(playback, null, AbortSignal.timeout(10000)));
  const bytes = douyinBytes(probe);
  await probe.body?.cancel();
  return Response.json({ url: playback.href, filename: 'douyin-' + id + '.mp4',
    format: 'mp4', bytes, platform: '抖音' });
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
        !(douyinBytes(response) > maxVideoBytes)) return response;
    await response.body?.cancel();
    throw new Error('Douyin did not return an MP4 within the download limit');
  }
  throw new Error('Too many Douyin media redirects');
}

async function downloadDouyin(request, url, playback) {
  const head = request.method === 'HEAD';
  const range = head ? 'bytes=0-31' : request.headers.get('range');
  const signal = AbortSignal.timeout(head ? 10000 : 120000);
  let source;
  for (const attempt of [range, null, null]) {
    source = await readDouyinVideo(playback, attempt, signal).catch(() => null);
    if (source || signal.aborted) break;
  }
  if (!source) return unavailable();
  const headers = new Headers({ 'Content-Type': 'video/mp4', 'X-Content-Type-Options': 'nosniff' });
  const size = douyinBytes(source);
  if (size) headers.set('X-Media-Bytes', String(size));
  headers.set('X-Media-Format', 'mp4');
  if (!url.searchParams.has('preview')) headers.set('Content-Disposition', 'attachment; filename="douyin.mp4"');
  if (head) {
    await source.body?.cancel();
    return new Response(null, { headers });
  }
  for (const name of ['content-range', 'accept-ranges', 'content-length']) {
    const value = source.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(source.body, { status: source.status, headers });
}

function pinterestMedia(url) {
  return url && ((url.hostname === 'i.pinimg.com' && /^\/(?:originals|\d+x)\//.test(url.pathname)) ||
    (/^v\d+\.pinimg\.com$/.test(url.hostname) && /^\/videos\/.+\.mp4$/i.test(url.pathname)));
}

async function extractPinterest(source) {
  let url = httpsURL(source);
  if (!url) return null;
  const signal = AbortSignal.timeout(9000);
  if (url.hostname === 'pin.it' && /^\/[\w-]+\/?$/i.test(url.pathname)) {
    const short = await fetch(url.origin + url.pathname, { redirect: 'manual', signal });
    url = httpsURL(short.headers.get('location'), url);
    await short.body?.cancel();
  }
  if (!url || !/^(?:(?:www|[a-z]{2,3})\.)?pinterest\.(?:com|ca|de|fr|es|it|jp|pt|com\.au|com\.br|com\.mx|co\.uk|co\.in)$/.test(url.hostname)) return null;
  const id = /^\/pin\/(?:[\w-]+--)?(\d+)\/?$/.exec(url.pathname)?.[1];
  if (!id) return null;
  const page = await fetch('https://www.pinterest.com/pin/' + id + '/', { redirect: 'manual', signal });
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
  return Response.json({ platform: 'Pinterest', title: String(pin?.title || pin?.description || metadata?.headline || 'Pinterest').slice(0, 500), files: [file] });
}

function tiktokMedia(url) {
  return url && (
    /^(?:[a-z0-9-]+\.)+(?:tiktokcdn(?:-us|-eu)?\.com|tiktokv(?:-us|-eu)?\.com)$/.test(url.hostname) &&
      /^\/(?:[a-f0-9]+\/[a-f0-9]+\/video\/)?tos(?:-|\/)/.test(url.pathname) ||
    url.hostname === 'www.tikwm.com' && /^\/video\/[\w.-]+\.mp4$/.test(url.pathname)
  );
}

async function extractTikTok(source) {
  let url = httpsURL(source);
  if (!url) return null;
  const signal = AbortSignal.timeout(9000);
  if (['vm.tiktok.com','vt.tiktok.com'].includes(url.hostname) && /^\/[\w-]+\/?$/i.test(url.pathname)) {
    const short = await fetch(url.origin + url.pathname, { redirect: 'manual', signal });
    url = httpsURL(short.headers.get('location'), url);
    await short.body?.cancel();
  }
  if (!url || !['www.tiktok.com', 'tiktok.com', 'm.tiktok.com'].includes(url.hostname)) return null;
  const post = /^(\/@[\w.-]+\/(video|photo)\/(\d{10,24}))\/?$/.exec(url.pathname);
  if (!post) return null;
  const params = new URLSearchParams({ url: 'https://www.tiktok.com' + post[1] });
  const response = await fetch('https://www.tikwm.com/api/?' + params, { redirect: 'manual', signal });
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
  return files.length ? Response.json({ platform: 'TikTok', title: String(data.title || 'TikTok').slice(0, 500), files }) : null;
}

async function downloadSocialMedia(request, url, source, platform, allowRedirect) {
  const head = request.method === 'HEAD';
  const range = request.headers.get('range');
  const signal = AbortSignal.timeout(60000);
  let target = source;
  let upstream;
  for (let hop = 0; hop < 4; hop++) {
    upstream = await fetch(target, {
      method: request.method,
      redirect: allowRedirect ? 'manual' : 'error',
      headers: range ? { Range: range } : {},
      signal
    });
    if (allowRedirect && upstream.status >= 300 && upstream.status < 400) {
      const next = httpsURL(upstream.headers.get('location'), target);
      await upstream.body?.cancel();
      if (!allowRedirect(next)) return unavailable();
      target = next;
      continue;
    }
    break;
  }
  let type = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const formats = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v',
    'video/ogg': 'ogv', 'video/x-matroska': 'mkv'
  };
  let format = Object.hasOwn(formats, type) ? formats[type] : null;
  if (!format && type === 'application/octet-stream') {
    const ext = /\.([a-z0-9]+)$/i.exec(target.pathname)?.[1]?.toLowerCase();
    const byExt = {
      mp4: ['video/mp4', 'mp4'], webm: ['video/webm', 'webm'], mov: ['video/quicktime', 'mov'],
      m4v: ['video/x-m4v', 'm4v'], ogv: ['video/ogg', 'ogv'], mkv: ['video/x-matroska', 'mkv'],
      jpg: ['image/jpeg', 'jpg'], jpeg: ['image/jpeg', 'jpg'], png: ['image/png', 'png'],
      webp: ['image/webp', 'webp'], gif: ['image/gif', 'gif'], avif: ['image/avif', 'avif']
    };
    if (ext && Object.hasOwn(byExt, ext)) [type, format] = byExt[ext];
  }
  const size = douyinBytes(upstream);
  if (!upstream.ok || !format || size > maxVideoBytes) {
    await upstream.body?.cancel();
    return unavailable();
  }
  const headers = new Headers({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'X-Media-Format': format });
  if (size) headers.set('X-Media-Bytes', String(size));
  for (const name of ['content-range', 'accept-ranges', 'content-length']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!url.searchParams.has('preview')) headers.set('Content-Disposition', 'attachment; filename="' + platform + '.' + format + '"');
  return new Response(head ? null : upstream.body, { status: upstream.status, headers });
}

function telegramMedia(url) {
  return Boolean(url && /^(?:[a-z0-9-]+\.)*(?:telesco\.pe|cdn-telegram\.org|telegram-cdn\.org)$/i.test(url.hostname));
}

function decodeHtmlUrl(value) {
  return value.replace(/&amp;/gi, '&').replace(/&#x26;|&#38;/gi, '&').trim();
}

function parseTelegramPostHtml(html, channel, id) {
  const target = (channel + '/' + id).toLowerCase();
  const blocks = html.split(/(?=<div\b[^>]*\bclass="[^"]*\btgme_widget_message\b)/i);
  const block = blocks.find(part => {
    const match = /\bdata-post="([^"]+)"/i.exec(part);
    return match && match[1].toLowerCase() === target;
  }) ?? (html.toLowerCase().includes('data-post="' + target + '"') ? html : '');
  if (!block) return { files: [], subVideoIds: [], hasVideoPlayer: false, tooBig: false };

  const files = [];
  const seen = new Set();
  const add = (raw, kind) => {
    if (!raw) return;
    const mediaUrl = httpsURL(decodeHtmlUrl(raw));
    if (!telegramMedia(mediaUrl) || seen.has(mediaUrl.href)) return;
    seen.add(mediaUrl.href);
    files.push({ kind, url: mediaUrl.href, label: (kind === 'image' ? '图片 ' : '视频 ') + (files.length + 1) });
  };

  for (const match of block.matchAll(/<video\b([^>]*)>([\s\S]*?)<\/video>|<video\b([^>]*)>/gi)) {
    const attrs = match[1] ?? match[3] ?? '';
    const inner = match[2] ?? '';
    const src = /\b(?:src|data-src)=["']([^"']+)["']/i.exec(attrs)?.[1]
      ?? /<source\b[^>]*\b(?:src|data-src)=["']([^"']+)["']/i.exec(inner)?.[1];
    if (src) add(src, 'video');
  }

  for (const match of block.matchAll(/<a\b[^>]*\bclass="[^"]*\btgme_widget_message_photo_wrap\b[^"]*"[^>]*>/gi)) {
    const style = /\bstyle=["']([^"']+)["']/i.exec(match[0])?.[1] ?? '';
    const photo = /url\(['"]?(https:\/\/[^'")]+)['"]?\)/i.exec(decodeHtmlUrl(style))?.[1];
    if (photo) add(photo, 'image');
  }

  const subVideoIds = [];
  const seenSub = new Set();
  for (const match of block.matchAll(/<a\b([^>]*\btgme_widget_message_video_player\b[^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = match[1];
    const inner = match[2];
    if (/<video\b[^>]*\b(?:src|data-src)=/i.test(inner)) continue;
    const href = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1];
    const subUrl = httpsURL(href ? decodeHtmlUrl(href) : null, 'https://t.me');
    const subMatch = subUrl && /^\/(?:s\/)?([A-Za-z][\w]{3,31})\/(\d+)\/?$/.exec(subUrl.pathname);
    if (subMatch && subMatch[1].toLowerCase() === channel.toLowerCase() && !seenSub.has(subMatch[2])) {
      seenSub.add(subMatch[2]);
      subVideoIds.push(subMatch[2]);
    }
  }

  const hasVideoPlayer = /tgme_widget_message_(?:video_player|roundvideo)/i.test(block);
  const tooBig = /media is too big/i.test(block);
  return { files, subVideoIds, hasVideoPlayer, tooBig };
}

async function fetchTelegramPage(path, signal) {
  const response = await fetch('https://t.me' + path, {
    redirect: 'manual',
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Shizhen/1.0)' }
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  return response.text();
}

async function extractTelegram(source) {
  const url = httpsURL(source);
  if (!url || !/^(?:www\.)?(?:t\.me|telegram\.(?:me|dog))$/i.test(url.hostname)) return null;
  if (/^\/c\/\d+\/\d+(?:\/\d+)?\/?$/.test(url.pathname) || /^\/(?:\+|joinchat\/)/.test(url.pathname)) {
    return Response.json(
      { error: '私密频道或群组的 Telegram 链接无法公开提取，仅支持公开频道帖子链接。', code: 'unsupported' },
      { status: 422 }
    );
  }
  const match = /^\/(?:s\/)?([A-Za-z][\w]{3,31})\/(\d+)(?:\/(\d+))?\/?$/.exec(url.pathname);
  if (!match) return null;
  const channel = match[1];
  const id = match[3] || match[2];
  const single = url.searchParams.has('single');
  const signal = AbortSignal.timeout(12000);

  const primaryHtml = await fetchTelegramPage('/' + channel + '/' + id + '?embed=1' + (single ? '&single=1' : ''), signal);
  if (primaryHtml == null) return null;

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

  let parsed = parseTelegramPostHtml(primaryHtml, channel, id);
  merge(parsed.files);
  let tooBig = parsed.tooBig;

  if (parsed.subVideoIds.length) {
    const extras = await Promise.all(parsed.subVideoIds.slice(0, 10).map(async subId => {
      const subHtml = await fetchTelegramPage('/' + channel + '/' + subId + '?embed=1&single=1', signal).catch(() => null);
      return subHtml ? parseTelegramPostHtml(subHtml, channel, subId) : null;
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
      const altHtml = await fetchTelegramPage(path, signal).catch(() => null);
      if (!altHtml) continue;
      const alt = parseTelegramPostHtml(altHtml, channel, id);
      if (alt.tooBig) tooBig = true;
      merge(alt.files);
      if (hasVideo()) break;
    }
  }

  if (files.length) {
    return Response.json({ platform: 'Telegram', title: 'Telegram · ' + channel, files });
  }
  if (tooBig) {
    return Response.json(
      { error: '这条 Telegram 视频超出网页预览大小限制（Telegram 网页端未提供直链），请在 Telegram 客户端查看。', code: 'unsupported' },
      { status: 422 }
    );
  }
  return Response.json(
    { error: '此 Telegram 帖子没有可下载的公开媒体，请确认频道公开且帖子包含图片或视频。', code: 'unsupported' },
    { status: 422 }
  );
}

const peerTubeInstances = new Set(['framatube.org', 'tube.tchncs.de', 'tilvids.com']);

function peerTubeMedia(url) {
  if (!url) return false;
  if (url.hostname === 'media.tube.tchncs.de') return /^\/videos\/[a-z0-9-]+\.mp4$/i.test(url.pathname);
  return peerTubeInstances.has(url.hostname) &&
    /^\/static\/(?:web-videos|webseed|streaming-playlists\/hls)\/[a-z0-9/-]+\.mp4$/i.test(url.pathname);
}

async function extractPeerTube(source) {
  const url = httpsURL(source);
  if (!url || !peerTubeInstances.has(url.hostname)) return null;
  const id = /^\/(?:w|videos\/watch)\/([a-z0-9-]{10,40})\/?$/i.exec(url.pathname)?.[1];
  if (!id) return null;
  const response = await fetch(url.origin + '/api/v1/videos/' + id, {
    redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' }
  });
  if (!response.ok) {
    await response.body?.cancel();
    return null;
  }
  const data = await response.json();
  const files = [...(data.files ?? []), ...(data.streamingPlaylists ?? []).flatMap(list => list.files ?? [])];
  const matches = files.filter(file => file.resolution?.id > 0 && file.size > 0 &&
    file.size <= maxVideoBytes && peerTubeMedia(httpsURL(file.fileUrl)));
  const progressive = file => !new URL(file.fileUrl).pathname.includes('/streaming-playlists/');
  matches.sort((a, b) => Number(progressive(b)) - Number(progressive(a)) || b.resolution.id - a.resolution.id);
  const file = matches[0];
  return file ? Response.json({ platform: 'PeerTube', url: file.fileUrl,
    filename: 'peertube.mp4', format: 'mp4', bytes: file.size }) : null;
}

async function relay(request, url) {
  if (url.pathname === '/api/extract') {
    const source = url.searchParams.get('url');
    const telegram = await extractTelegram(source).catch(() => null);
    if (telegram) return telegram;
    const douyin = await extractDouyin(source).catch(() => null);
    if (douyin) return douyin;
    const pin = await extractPinterest(source).catch(() => null);
    if (pin) return pin;
    const tiktok = await extractTikTok(source).catch(() => null);
    if (tiktok) return tiktok;
    const peerTube = await extractPeerTube(source).catch(() => null);
    if (peerTube) return peerTube;
    const image = await directImage(source).catch(() => null);
    if (image) return image;
  }
  if (url.pathname === '/api/download') {
    const playback = httpsURL(url.searchParams.get('url'));
    if (telegramMedia(playback)) return downloadSocialMedia(request, url, playback, 'telegram', telegramMedia);
    if (pinterestMedia(playback)) return downloadSocialMedia(request, url, playback, 'pinterest');
    if (tiktokMedia(playback)) return downloadSocialMedia(request, url, playback, 'tiktok');
    if (peerTubeMedia(playback)) {
      const media = await downloadSocialMedia(request, url, playback, 'peertube').catch(() => null);
      if (media?.ok) return media;
      if (url.searchParams.has('preview')) return Response.redirect(playback.href, 307);
    }
    if (douyinPlayback(playback)) return downloadDouyin(request, url, playback);
    if (douyinPhoto(playback)) {
      const photo = await downloadDouyinPhoto(request, url, playback).catch(() => null);
      return photo?.ok ? photo : Response.redirect(playback.href, 307);
    }
  }
  const headers = new Headers();
  const range = request.headers.get('range');
  if (range && url.pathname === '/api/download') headers.set('range', range);
  let body;
  if (request.method === 'POST') {
    headers.set('content-type', 'application/x-www-form-urlencoded');
    body = request.body;
  }
  const response = await fetch(origin + url.pathname + url.search, {
    method: request.method, headers, body, redirect: 'manual'
  });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  // The original service returns metadata-only HEAD responses without Content-Type.
  const metadata = request.method === 'HEAD' && response.ok && response.headers.has('x-media-bytes');
  const safeType = metadata || ['application/json', 'text/plain'].includes(type) ||
    (url.pathname === '/api/download' && /^(?:video\/|image\/|application\/octet-stream$)/.test(type) && type !== 'image/svg+xml') ||
    (url.pathname === '/api/download-images' && type === 'application/zip');
  if (!safeType || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel();
    return unavailable();
  }
  const result = new Headers({ 'x-content-type-options': 'nosniff' });
  for (const name of copiedHeaders) {
    const value = response.headers.get(name);
    if (value) result.set(name, value);
  }
  const size = response.headers.get('content-length');
  if (size && !response.headers.has('content-encoding')) result.set('content-length', size);
  return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers: result });
}

async function catbox(request, url, filename) {
  const headers = new Headers();
  const range = request.headers.get('range');
  const head = request.method === 'HEAD';
  if (head) headers.set('Range', 'bytes=0-31');
  else if (range) headers.set('Range', range);
  const upstream = await fetch('https://files.catbox.moe/' + filename, {
    headers, redirect: 'manual'
  });
  const type = upstream.headers.get('content-type')?.split(';')[0];
  const total = upstream.headers.get('content-range')?.split('/')[1] || upstream.headers.get('content-length');
  if (Number(total) > 500 * 1024 ** 2) {
    await upstream.body?.cancel();
    return Response.json({ code: 'too_large', error: '视频超过 500 MB。' }, { status: 413 });
  }
  if (!upstream.ok || !type?.startsWith('video/')) {
    await upstream.body?.cancel();
    // Catbox may reject the hosting network while serving the same file to browsers.
    return Response.redirect('https://files.catbox.moe/' + filename, 307);
  }
  const result = new Headers({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes' });
  if (!url.searchParams.has('preview')) result.set('Content-Disposition', 'attachment; filename="' + filename + '"');
  const size = head ? total : upstream.headers.get('content-length');
  if (size) result.set('Content-Length', size);
  if (head) {
    await upstream.body?.cancel();
    if (total) result.set('X-Media-Bytes', total);
    result.set('X-Media-Format', filename.split('.').pop());
    return new Response(null, { headers: result });
  }
  if (upstream.headers.has('content-range')) result.set('Content-Range', upstream.headers.get('content-range'));
  return new Response(upstream.body, { status: upstream.status, headers: result });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const file = /^\/api\/catbox\/([a-z0-9_-]+\.(?:mp4|mov|m4v|webm|ogv|mkv))$/i.exec(path);
    if (file && ['GET', 'HEAD'].includes(request.method)) {
      try { return await catbox(request, url, file[1]); } catch {
        return Response.redirect('https://files.catbox.moe/' + file[1], 307);
      }
    }
    if (Object.hasOwn(apiMethods, path) && apiMethods[path].includes(request.method)) {
      try { return await relay(request, url); } catch { return unavailable(); }
    }
    if (!Object.hasOwn(assets, path) || !['GET', 'HEAD'].includes(request.method)) {
      return new Response('没有找到这个页面。', { status: 404 });
    }
    const [type, encoded] = assets[path];
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    const headers = { 'content-type': type, 'content-length': String(bytes.length), 'x-content-type-options': 'nosniff' };
    if (path === '/demo.mp4' && url.searchParams.get('download') === '1') {
      headers['content-disposition'] = 'attachment; filename="sample.mp4"';
    }
    return new Response(request.method === 'HEAD' ? null : bytes, { headers });
  }
};
