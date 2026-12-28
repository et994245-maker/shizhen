const form = document.querySelector('#extract');
const input = document.querySelector('#url');
const submit = document.querySelector('#submit');
const submitLabel = document.querySelector('#submit-label');
const status = document.querySelector('#status');
const result = document.querySelector('#result');
const singlePreview = document.querySelector('#single-preview');
const album = document.querySelector('#album');
const download = document.querySelector('#download');
const copy = document.querySelector('#copy');
const videoSaveArea = document.querySelector('#video-save-area');
const cancelFilePreparations = new Set();
const extractProgress = document.querySelector('#extract-progress');
const downloadStatus = document.querySelector('#download-status');
const downloadMessage = document.querySelector('#download-message');
const downloadProgress = document.querySelector('#download-progress');
const recentDownloads = new WeakMap();
let downloadStatusTimer;
const resultTools = document.querySelector('#result-tools');
const resultCount = document.querySelector('#result-count');
const viewer = document.querySelector('#photo-viewer');
const photoTitle = document.querySelector('#photo-title');
const photoLarge = document.querySelector('#photo-large');
const photoError = document.querySelector('#photo-error');
const photoDownload = document.querySelector('#photo-download');
const photoPrev = document.querySelector('#photo-prev');
const photoNext = document.querySelector('#photo-next');
let currentPhoto = 0;
let gallery = [];
let cancelImagePreparation;
let direct;
let request;
const platformHint = document.querySelector('#platform-hint');
const resultPlatform = document.querySelector('#result-platform');
const retry = document.querySelector('#retry');
const openSource = document.querySelector('#open-source');
let sourcePlatform = '';
const platformDomains = [
  ['Catbox', /^files\.catbox\.moe$/],
  ['Wikimedia Commons', /^commons\.wikimedia\.org$/],
  ['PeerTube', /^(?:framatube\.org|tube\.tchncs\.de|tilvids\.com)$/],
  ['Internet Archive', /^archive\.org$/],
  ['抖音', /(?:^|\.)(?:douyin|iesdouyin)\.com$/],
  ['TikTok', /(?:^|\.)tiktok\.com$/],
  ['快手', /(?:^|\.)(?:kuaishou|gifshow)\.com$/],
  ['Instagram', /(?:^|\.)(?:instagram\.com|instagr\.am)$/],
  ['Telegram', /(?:^|\.)(?:t\.me|telegram\.(?:me|dog))$/],
  ['X', /(?:^|\.)(?:x\.com|twitter\.com|twimg\.com)$/],
  ['Bluesky', /(?:^|\.)bsky\.app$/],
  ['Facebook', /(?:^|\.)(?:facebook\.com|fb\.com|fb\.watch)$/],
  ['Pinterest', /^(?:[a-z]{2,3}\.)?(?:pinterest\.(?:com|ca|de|fr|es|it|jp|pt|com\.au|com\.br|com\.mx|co\.uk|co\.in)|pin\.it)$/],
  ['Reddit', /(?:^|\.)(?:reddit\.com|redd\.it)$/],
  ['YouTube', /(?:^|\.)(?:youtube\.com|youtu\.be)$/],
  ['哔哩哔哩', /(?:^|\.)(?:bilibili\.com|b23\.tv)$/],
];

function platformFor(link) {
  if (!link) return '';
  const host = new URL(link).hostname;
  return platformDomains.find(([, pattern]) => pattern.test(host))?.[0] ?? '';
}

function updatePlatformHint() {
  const link = shareLink(input.value);
  const name = link === demoURL ? '示例视频' : platformFor(link);
  platformHint.textContent = name ? '已识别 · ' + name : link ? '公开网页或媒体直链' : '支持平台';
  document.querySelector('.platform-icons').hidden = Boolean(link);
  document.querySelector('#clear').hidden = !input.value;
}
input.addEventListener('input', () => {
  if (request) {
    request.abort();
    request = null;
    setExtracting(false);
  }
  if (!resultTools.hidden) {
    clearPreviews();
    result.hidden = true;
  }
  showStatus('');
  updatePlatformHint();
});
const demoURL = new URL('/demo.mp4', location.href).href;

function shareLink(text) {
  const socialHost = /^(?:(?:v|www|m)\.)?douyin\.com$|^(?:www\.)?iesdouyin\.com$|^(?:(?:vt|vm|www|m)\.)?tiktok\.com$|^(?:(?:www|mobile|m)\.)?(?:x|twitter|youtube)\.com$|^youtu\.be$|^(?:(?:www|m)\.)?bilibili\.com$|^b23\.tv$|^pbs\.twimg\.com$|^(?:(?:v|www|m)\.)?(?:kuaishou|gifshow)\.com$|^bsky\.app$|^(?:(?:www|m)\.)?instagram\.com$|^(?:www\.)?instagr\.am$|^(?:(?:www|m|web|mobile)\.)?(?:facebook|fb)\.com$|^fb\.watch$|^(?:[a-z]{2,3}\.)?pinterest\.(?:com|ca|de|fr|es|it|jp|pt|com\.au|com\.br|com\.mx|co\.uk|co\.in)$|^pin\.it$|^(?:www\.)?(?:t\.me|telegram\.(?:me|dog))$|^(?:(?:www|old|new|m|np)\.)?reddit\.com$|^redd\.it$/i;
  const matches = text.matchAll(/https?:\/\/[^\s<>"'，。！？；、“”‘’《》【】（）]+|(?<![\w.@/:-])(?:(?:v|vt|vm|www|m|mobile|old|web|new|np)\.)?(?:douyin\.com|iesdouyin\.com|tiktok\.com|x\.com|twitter\.com|youtube\.com|youtu\.be|bilibili\.com|b23\.tv|pbs\.twimg\.com|kuaishou\.com|gifshow\.com|bsky\.app|instagram\.com|instagr\.am|facebook\.com|fb\.com|fb\.watch|(?:framatube\.org|tube\.tchncs\.de|tilvids\.com|commons\.wikimedia\.org|archive\.org)|pinterest\.com|pin\.it|t\.me|telegram\.me|telegram\.dog|reddit\.com|redd\.it)\/[^\s<>"'，。！？；、“”‘’《》【】（）]+/gi);
  let first;
  for (const [candidate] of matches) {
    let link = candidate;
    if (text.trim() !== link) {
      link = link.replace(/[.,!?;]+$/, '');
      while (link.endsWith(')') && (link.match(/\)/g)?.length ?? 0) > (link.match(/\(/g)?.length ?? 0)) {
        link = link.slice(0, -1);
      }
    }
    try {
      const url = new URL(/^https?:\/\//i.test(link) ? link : 'https://' + link);
      if (socialHost.test(url.hostname) && (url.pathname !== '/' || url.searchParams.has('modal_id'))) {
        if (url.protocol === 'http:') url.protocol = 'https:';
        return url.href;
      }
      first ??= url.href;
    } catch {
      continue;
    }
  }
  return first ?? null;
}

function showStatus(message, error = false, retryable = false) {
  retry.hidden = !retryable;
  openSource.hidden = true;
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle('error', error);
}

const pendingPreviews = new WeakMap();
const proxyPreferredHosts = new Set();
const cancelPreviewTimers = new Set();
const directPreviewTimeoutMs = 2200;
const preloadedPhotos = new Set();

function urlHost(link) {
  try { return new URL(link, location.href).hostname; } catch { return ''; }
}

function isSameOriginProxy(link) {
  try {
    const parsed = new URL(link, location.href);
    return parsed.origin === location.origin && parsed.pathname === '/api/download';
  } catch {
    return false;
  }
}

const previewObserver = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver((entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const media = entry.target;
        observer.unobserve(media);
        const load = pendingPreviews.get(media);
        pendingPreviews.delete(media);
        load?.();
      }
    }, { rootMargin: '450px' })
  : null;

function imageThumbnail(file) {
  if (file.thumbnail) return file.thumbnail;
  let url;
  try { url = new URL(file.url); } catch { return null; }
  if (url.origin === 'https://pbs.twimg.com' && url.pathname.startsWith('/media/')) {
    url.searchParams.set('name', 'small');
    return url.href;
  }
  if (url.hostname === 'cdn.bsky.app' && url.pathname.startsWith('/img/feed_fullsize/')) {
    url.pathname = url.pathname.replace('/img/feed_fullsize/', '/img/feed_thumbnail/');
    return url.href;
  }
  if (url.hostname === 'i.pinimg.com' && url.pathname.startsWith('/originals/')) {
    url.pathname = url.pathname.replace('/originals/', '/474x/');
    return url.href;
  }
  return null;
}

function isKnownGifVideoUrl(href) {
  if (!href) return false;
  try {
    const url = new URL(href, location.href);
    return (
      (url.hostname === 'video.twimg.com' && url.pathname.startsWith('/tweet_video/')) ||
      /^(?:media|c)\.tenor\.com$/i.test(url.hostname) ||
      /^(?:media\d*|i)\.giphy\.com$/i.test(url.hostname)
    );
  } catch {
    return false;
  }
}

function mediaPreview(kind, label, src, thumbnail = null, fallback = null, { highPriority = false, gif = false } = {}) {
  const frame = document.createElement('div');
  frame.className = 'media-preview';
  const isImage = kind === 'image';
  const media = document.createElement(isImage ? 'img' : 'video');
  media.referrerPolicy = 'no-referrer';
  let lazyLoad;
  if (isImage) {
    const pending = document.createElement('span');
    pending.className = 'preview-pending';
    pending.textContent = '等待预览';
    frame.append(pending);
    media.alt = label;
    media.decoding = 'async';
    if (highPriority) media.fetchPriority = 'high';
    const recovery = document.createElement('div');
    recovery.className = 'preview-recovery';
    recovery.hidden = true;
    const message = document.createElement('p');
    message.textContent = '暂时无法预览';
    const retryImage = document.createElement('button');
    retryImage.type = 'button';
    retryImage.textContent = '重试图片';
    recovery.append(message, retryImage);
    frame.append(recovery);

    const directCandidates = [...new Set([thumbnail, fallback].filter(Boolean))];
    const proxyThumb = thumbnail && thumbnail !== fallback && isSameOriginProxy(src)
      ? '/api/download?' + new URLSearchParams({ url: thumbnail, social: '1', preview: '1' })
      : null;
    const proxyCandidates = [...new Set([proxyThumb, src].filter(Boolean))];
    const primaryDirectHost = urlHost(directCandidates[0] || '');

    const buildSources = () => {
      const preferProxy = primaryDirectHost && proxyPreferredHosts.has(primaryDirectHost);
      return preferProxy
        ? [...new Set([...proxyCandidates, ...directCandidates])]
        : [...new Set([...directCandidates, ...proxyCandidates])];
    };

    let sources = buildSources();
    let position = 0;
    let retried = false;
    let stallTimer;
    let activeDirect = false;
    let activeHost = '';

    const clearStall = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = undefined;
      }
    };
    cancelPreviewTimers.add(clearStall);

    const advance = () => {
      clearStall();
      if (activeDirect && activeHost) proxyPreferredHosts.add(activeHost);
      const next = sources[++position];
      if (next) return start(next);
      if (!retried) {
        retried = true;
        pending.textContent = '正在重试…';
        stallTimer = setTimeout(() => {
          stallTimer = undefined;
          if (frame.isConnected) start(src + (src.includes('?') ? '&' : '?') + 'retry=1');
        }, 450);
        return;
      }
      pending.remove();
      media.hidden = true;
      recovery.hidden = false;
    };

    const start = url => {
      clearStall();
      media.hidden = false;
      recovery.hidden = true;
      if (!pending.isConnected) frame.append(pending);
      pending.textContent = '加载预览中…';
      activeDirect = !isSameOriginProxy(url);
      activeHost = activeDirect ? urlHost(url) : '';
      if (activeDirect && proxyCandidates.length) {
        stallTimer = setTimeout(() => {
          stallTimer = undefined;
          if (!frame.isConnected || (media.complete && media.naturalWidth > 0)) return;
          advance();
        }, directPreviewTimeoutMs);
      }
      media.src = url;
    };

    media.addEventListener('load', () => {
      clearStall();
      pending.remove();
    });
    media.addEventListener('error', advance);
    retryImage.addEventListener('click', event => {
      event.stopPropagation();
      sources = [...proxyCandidates, ...directCandidates];
      position = 0;
      retried = false;
      start(src + (src.includes('?') ? '&' : '?') + 'retry=' + Date.now());
    });
    lazyLoad = () => {
      sources = buildSources();
      position = 0;
      start(sources[0]);
    };
  } else {
    media.controls = true;
    media.playsInline = true;
    if (gif) {
      media.autoplay = true;
      media.loop = true;
      media.muted = true;
      media.preload = 'auto';
      frame.dataset.gifPreview = '1';
    } else {
      media.preload = 'none';
    }
    media.setAttribute('aria-label', label);
    const recovery = document.createElement('div');
    recovery.className = 'preview-recovery';
    recovery.hidden = true;
    const message = document.createElement('p');
    message.textContent = '视频预览加载失败，可重试或直接下载。';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = '重试预览';
    recovery.append(message, retry);
    frame.append(recovery);
    let attemptedFallback = false;
    let wantsPlayback = false;
    media.addEventListener('play', () => { wantsPlayback = true; });
    media.addEventListener('error', () => {
      if (fallback && !attemptedFallback) {
        attemptedFallback = true;
        media.src = fallback;
        if (wantsPlayback) media.play().catch(() => {});
        return;
      }
      media.hidden = true;
      recovery.hidden = false;
    });
    retry.addEventListener('click', () => {
      attemptedFallback = false;
      wantsPlayback = true;
      recovery.hidden = true;
      media.hidden = false;
      media.src = src;
      media.load();
      media.play().catch(() => {});
    });
    media.src = src;
    if (thumbnail) lazyLoad = () => { media.poster = thumbnail; };
  }
  frame.append(media);
  if (lazyLoad) {
    if (previewObserver) {
      pendingPreviews.set(media, lazyLoad);
      previewObserver.observe(media);
    } else lazyLoad();
  }
  return frame;
}

function showResultTools(text) {
  resultPlatform.textContent = sourcePlatform;
  resultCount.textContent = text;
  resultTools.hidden = false;
}

let photoStallTimer;
function clearPhotoStall() {
  if (photoStallTimer) {
    clearTimeout(photoStallTimer);
    photoStallTimer = undefined;
  }
}

function preferredPhotoUrl(photo) {
  if (!photo) return '';
  const host = urlHost(photo.original || '');
  return photo.original && (!host || !proxyPreferredHosts.has(host)) ? photo.original : photo.preview;
}

function preloadAdjacentPhotos(index) {
  for (const neighbor of [index + 1, index - 1]) {
    const item = gallery[neighbor];
    if (!item) continue;
    const target = preferredPhotoUrl(item);
    if (!target || preloadedPhotos.has(target)) continue;
    if (preloadedPhotos.size >= 60) preloadedPhotos.clear();
    preloadedPhotos.add(target);
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.src = target;
  }
}

function selectPhoto(index, retry = false) {
  const photo = gallery[index];
  if (!photo) return;
  clearPhotoStall();
  currentPhoto = index;
  photoTitle.textContent = '图片 ' + (index + 1) + ' / ' + gallery.length;
  photoLarge.alt = photo.label;
  photoLarge.referrerPolicy = 'no-referrer';
  photoLarge.hidden = false;
  photoError.hidden = true;
  if (retry) {
    photoLarge.src = photo.preview + '&retry=' + Date.now();
  } else {
    const primary = preferredPhotoUrl(photo);
    if (!isSameOriginProxy(primary) && photo.preview) {
      const host = urlHost(primary);
      photoStallTimer = setTimeout(() => {
        photoStallTimer = undefined;
        if (!viewer.open || currentPhoto !== index || (photoLarge.complete && photoLarge.naturalWidth > 0)) return;
        if (host) proxyPreferredHosts.add(host);
        photoLarge.src = photo.preview;
      }, directPreviewTimeoutMs);
    }
    photoLarge.src = primary;
  }
  photoDownload.href = photo.download;
  photoPrev.disabled = index === 0;
  photoNext.disabled = index === gallery.length - 1;
  preloadAdjacentPhotos(index);
}

photoLarge.addEventListener('load', clearPhotoStall);
photoLarge.addEventListener('error', () => {
  clearPhotoStall();
  if (!viewer.open) return;
  const photo = gallery[currentPhoto];
  if (photo) {
    const current = photoLarge.src;
    if (photo.original && current === photo.original && photo.preview && current !== photo.preview) {
      const host = urlHost(photo.original);
      if (host) proxyPreferredHosts.add(host);
      photoLarge.src = photo.preview;
      return;
    }
    if (photo.original && isSameOriginProxy(current) && !current.includes('retry=')) {
      photoLarge.src = photo.original;
      return;
    }
  }
  photoLarge.hidden = true;
  photoError.hidden = false;
});
document.querySelector('#photo-retry').addEventListener('click', () => selectPhoto(currentPhoto, true));
photoPrev.addEventListener('click', () => selectPhoto(currentPhoto - 1));
photoNext.addEventListener('click', () => selectPhoto(currentPhoto + 1));
document.querySelector('#photo-close').addEventListener('click', () => viewer.close());
viewer.addEventListener('keydown', event => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  selectPhoto(currentPhoto + (event.key === 'ArrowLeft' ? -1 : 1));
});
viewer.addEventListener('close', () => {
  clearPhotoStall();
  photoLarge.removeAttribute('src');
});

function clearPreviews() {
  clearPhotoStall();
  for (const clear of cancelPreviewTimers) clear();
  cancelPreviewTimers.clear();
  cancelImagePreparation?.();
  cancelImagePreparation = undefined;
  for (const cancel of cancelFilePreparations) cancel();
  cancelFilePreparations.clear();
  videoSaveArea.replaceChildren();
  if (viewer.open) viewer.close();
  gallery = [];
  previewObserver?.disconnect();
  resultTools.hidden = true;
  for (const container of [album, singlePreview, document.querySelector('#post-text')]) {
    container.querySelectorAll('video').forEach(video => video.pause());
    container.replaceChildren();
    container.hidden = true;
  }
}

const albumImageExtensions = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'],
  ['image/avif', 'avif'], ['image/gif', 'gif']
]);

const albumVideoExtensions = new Map([
  ['video/mp4', 'mp4'], ['video/quicktime', 'mov'], ['video/x-m4v', 'm4v']
]);
const albumSizeLimit = 100 * 1024 * 1024;

async function prepareShareFile(url, { extensions, name, remaining, readError, sizeError, onProgress }, signal) {
  const source = new URL(url, location.href);
  const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]) };
  let response;
  if (source.origin === location.origin && source.pathname.startsWith('/api/catbox/')) {
    response = await fetch(source, options).catch(() => null);
    if (!response?.ok) {
      await response?.body?.cancel();
      response = await fetch('https://files.catbox.moe/' + source.pathname.split('/').pop(), options);
    }
  } else {
    response = await fetch(source, options);
  }
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  const extension = extensions.get(type);
  if (!response.ok || !extension || !response.body) {
    await response.body?.cancel();
    throw new Error(readError);
  }
  const total = Number(response.headers.get('Content-Length'));
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    if (total > remaining) throw new Error(sizeError);
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > remaining) throw new Error(sizeError);
      chunks.push(value);
      onProgress?.(size, total);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!size || (total > 0 && size !== total)) throw new Error(readError);
  return new File(chunks, name + '.' + extension, { type });
}

function albumImage(href, index, remaining, signal) {
  return prepareShareFile(href + '&preview=1', {
    extensions: albumImageExtensions,
    name: 'image-' + String(index).padStart(2, '0'),
    remaining,
    readError: '有图片暂时无法读取，请重新提取或尝试打包 ZIP。',
    sizeError: '所选图片超过 100 MB，请分批存相册或改用 ZIP。'
  }, signal);
}

function fileSaveActions(link, name, { auxiliary, image = false, gif = false, allowGifConvert = false } = {}) {
  const kind = image ? '图片' : gif ? 'GIF 动图' : '视频';
  const container = document.createElement('div');
  container.className = 'video-save-actions';
  const row = document.createElement('div');
  row.className = 'actions video-save-row';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = gif ? 'video-share-secondary' : 'video-save';
  button.textContent = gif ? '存 GIF 到相册' : '存到相册';
  const message = document.createElement('p');
  message.className = 'video-save-message';
  message.setAttribute('role', 'status');
  message.hidden = true;
  const progress = document.createElement('progress');
  progress.className = 'wait-progress';
  progress.setAttribute('aria-label', kind + '准备进度');
  progress.hidden = true;
  const canShare = typeof navigator.share === 'function';
  let gifButton;
  if (!image && (gif || allowGifConvert)) {
    gifButton = document.createElement('button');
    gifButton.type = 'button';
    gifButton.className = gif ? 'video-save gif-action' : 'gif-action';
    gifButton.textContent = gif ? '下载 GIF 动图' : '转为 GIF';
  }
  link.classList.toggle('primary-download', !canShare && !gif);
  if (gif && gifButton) row.append(gifButton);
  if (canShare) row.append(button);
  row.append(link);
  if (!gif && gifButton) row.append(gifButton);
  if (auxiliary) row.append(auxiliary);
  container.append(row, message, progress);

  let preparing;
  let ready;
  let gifPreparing;
  let readyGif;
  const report = text => {
    message.textContent = text;
    message.hidden = !text;
  };
  const reset = () => {
    preparing?.abort();
    preparing = undefined;
    ready = undefined;
    gifPreparing?.abort();
    gifPreparing = undefined;
    readyGif = undefined;
    progress.hidden = true;
    progress.removeAttribute('value');
    button.disabled = false;
    button.textContent = gif ? '存 GIF 到相册' : '存到相册';
    if (gifButton) {
      gifButton.disabled = false;
      gifButton.textContent = gif ? '下载 GIF 动图' : '转为 GIF';
    }
    report('');
  };
  cancelFilePreparations.add(reset);

  const triggerGifDownload = file => {
    const anchor = document.createElement('a');
    const blobUrl = URL.createObjectURL(file);
    anchor.href = blobUrl;
    anchor.download = file.name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
  };

  if (gifButton) {
    gifButton.addEventListener('click', async () => {
      if (readyGif) {
        triggerGifDownload(readyGif);
        report('已重新下载 GIF 动图（' + sizeLabel(readyGif.size) + '）。');
        return;
      }
      const active = new AbortController();
      gifPreparing = active;
      gifButton.disabled = true;
      gifButton.textContent = '正在生成 GIF…';
      progress.hidden = false;
      progress.removeAttribute('value');
      report('正在读取画面并生成标准 GIF 动图…');
      const sourceUrl = new URL(link.href, location.href);
      if (sourceUrl.pathname === '/demo.mp4') sourceUrl.searchParams.delete('download');
      else if (sourceUrl.origin === location.origin) sourceUrl.searchParams.set('preview', '1');
      try {
        const { convertVideoToGif } = await import('/gif-encoder.js');
        if (gifPreparing !== active) return;
        const { file, clipped } = await convertVideoToGif(sourceUrl.href, {
          name: name.replace(/\.[^.]+$/, ''),
          signal: active.signal,
          onProgress: state => {
            if (gifPreparing !== active) return;
            if (state.phase === 'encode' && state.total > 0) {
              progress.max = state.total;
              progress.value = state.current;
              const pct = Math.round(state.ratio * 100);
              report('正在生成 GIF 动图 · ' + pct + '%（' + state.current + ' / ' + state.total + ' 帧）');
            }
          }
        });
        if (gifPreparing !== active) return;
        readyGif = file;
        triggerGifDownload(file);
        gifButton.textContent = '再次下载 GIF';
        report('GIF 动图已生成（' + sizeLabel(file.size) + '）并开始下载' + (clipped ? '（已截取前 15 秒）' : '') + '。');
      } catch (error) {
        if (gifPreparing === active && error?.name !== 'AbortError') {
          report(error?.message || 'GIF 生成失败，请重试或直接下载 MP4。');
        }
      } finally {
        if (gifPreparing === active) {
          gifPreparing = undefined;
          progress.hidden = true;
          progress.removeAttribute('value');
          gifButton.disabled = false;
          if (!readyGif) gifButton.textContent = gif ? '下载 GIF 动图' : '转为 GIF';
        }
      }
    });
  }

  const manual = '可点「下载到文件」，再到 iPhone 的「文件」App 打开' + kind + '，选择「分享」→「存储' + kind + '」。';
  const openShare = async () => {
    const file = ready;
    button.disabled = true;
    try {
      await navigator.share({ files: [file] });
      if (ready === file) report('已交给系统分享菜单处理。');
    } catch (error) {
      if (ready === file && error.name !== 'AbortError') report('系统分享菜单无法打开。' + manual);
    } finally {
      if (ready === file) button.disabled = false;
    }
  };
  button.addEventListener('click', async () => {
    if (ready) {
      await openShare();
      return;
    }
    const active = new AbortController();
    preparing = active;
    button.disabled = true;
    button.textContent = gif ? '正在生成 GIF…' : '正在准备…';
    progress.hidden = false;
    report(gif ? '正在生成标准 GIF 动图以存入相册…' : '正在准备' + kind + '，请稍候…');
    const url = new URL(link.href, location.href);
    if (url.pathname === '/demo.mp4') url.searchParams.delete('download');
    else if (url.origin === location.origin) url.searchParams.set('preview', '1');
    try {
      let file;
      if (gif) {
        if (readyGif) {
          file = readyGif;
        } else {
          const { convertVideoToGif } = await import('/gif-encoder.js');
          if (preparing !== active) return;
          const converted = await convertVideoToGif(url.href, {
            name: name.replace(/\.[^.]+$/, ''),
            signal: active.signal,
            onProgress: state => {
              if (preparing !== active) return;
              if (state.phase === 'encode' && state.total > 0) {
                progress.max = state.total;
                progress.value = state.current;
                report('正在生成 GIF 动图 · ' + Math.round(state.ratio * 100) + '%');
              }
            }
          });
          file = converted.file;
          readyGif = file;
        }
      } else {
        file = await prepareShareFile(url, {
          extensions: image ? albumImageExtensions : albumVideoExtensions,
          name: name.replace(/\.[^.]+$/, ''),
          remaining: albumSizeLimit,
          readError: image ? '暂时无法准备此图片。' : '暂时无法准备此视频，存相册支持 MP4、MOV 和 M4V。',
          sizeError: kind + '超过 100 MB，建议先下载到文件。',
          onProgress: (size, total) => {
            if (preparing === active && total > 0) {
              progress.max = total;
              progress.value = size;
            }
          }
        }, active.signal);
      }
      if (preparing !== active) return;
      if (navigator.canShare && !navigator.canShare({ files: [file] })) {
        report('系统无法分享这个格式。' + manual);
        return;
      }
      ready = file;
      button.textContent = '打开分享菜单';
      report(kind + '已准备好。点「打开分享菜单」，再选「存储' + (gif ? '图像' : kind) + '」。');
    } catch (error) {
      if (preparing === active) report((error.name === 'TimeoutError' ? '准备' + kind + '超时。' : error.message) + manual);
    } finally {
      if (preparing === active) {
        preparing = undefined;
        progress.hidden = true;
        progress.removeAttribute('value');
        button.disabled = false;
        if (!ready) button.textContent = gif ? '存 GIF 到相册' : '存到相册';
      }
    }
  });
  return { container, reset };
}

function isDouyinPhotoDownload(target) {
  if (target.origin !== location.origin || target.pathname !== '/api/download') return false;
  const source = target.searchParams.get('url');
  return URL.canParse(source) && /^p\d+(?:-sign)?\.douyinpic\.com$/i.test(new URL(source).hostname);
}

async function downloadDouyinPhoto(href) {
  showDownloadWait('正在下载图片…', { busy: true, persistent: true });
  try {
    const file = await albumImage(href, 1, 32 * 1024 ** 2, new AbortController().signal);
    const anchor = document.createElement('a');
    const blob = URL.createObjectURL(file);
    anchor.href = blob;
    anchor.download = file.name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(blob), 60000);
    showDownloadWait('已交给浏览器下载。');
  } catch {
    showDownloadWait('图片下载失败，请重新解析作品后再试。', { error: true });
  }
}

function downloadImagesIndividually(items) {
  for (const item of items) {
    const anchor = document.createElement('a');
    anchor.href = item.download;
    anchor.download = '';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  }
}

function enableImageSelection(list, items) {
  const archive = document.createElement('form');
  archive.method = 'post';
  archive.action = '/api/download-images';
  const tools = document.createElement('div');
  tools.className = 'image-tools';
  const all = document.createElement('button');
  all.type = 'button';
  const separate = document.createElement('button');
  separate.type = 'button';
  const zip = document.createElement('button');
  zip.type = 'submit';
  const message = document.createElement('p');
  message.className = 'image-save-status';
  message.setAttribute('role', 'status');
  message.hidden = true;
  const progress = document.createElement('progress');
  progress.className = 'wait-progress';
  progress.setAttribute('aria-label', '相册图片准备进度');
  progress.hidden = true;
  const liveLabel = document.createElement('label');
  liveLabel.className = 'image-picker live-archive';
  const includeLive = document.createElement('input');
  includeLive.type = 'checkbox';
  const liveDescription = document.createElement('span');
  liveLabel.append(includeLive, liveDescription);
  const liveFields = document.createElement('div');
  liveFields.hidden = true;
  const hasLive = items.some(item => item.liveVideo);
  liveLabel.hidden = !hasLive;
  const selection = () => items.filter(item => item.box.checked);
  const maximum = Math.min(items.length, 100);
  let canShare = typeof navigator.share === 'function';
  let preparing;
  let prepared;

  const report = text => {
    message.textContent = text;
    message.hidden = !text;
  };
  const totalSize = document.createElement('p');
  totalSize.className = 'download-size';
  totalSize.setAttribute('aria-live', 'polite');
  let sizeRevision = 0;
  const update = () => {
    const revision = ++sizeRevision;
    const selected = selection();
    const count = selected.length;
    const countText = '已选择 ' + count + ' / ' + items.length + ' 张图片';
    totalSize.textContent = countText;
    if (count) Promise.all(selected.map(item => item.size())).then(sizes => {
      if (revision !== sizeRevision) return;
      const known = sizes.filter(Boolean);
      const total = known.reduce((sum, bytes) => sum + bytes, 0);
      totalSize.textContent = countText + ' · ' + (known.length === count ? '预计总大小 ' + sizeLabel(total)
        : known.length ? '已知 ' + sizeLabel(total) + '，' + (count - known.length) + ' 张大小暂不可用' : '总大小暂不可用');
    });
    const liveCount = selected.filter(item => item.liveVideo).length;
    includeLive.disabled = liveCount === 0;
    liveDescription.textContent = 'ZIP 包含对应实况' + (liveCount ? '（' + liveCount + '）' : '');
    all.textContent = count >= maximum ? '取消全选' : (items.length > maximum ? '选择前 100 张' : '全选图片');
    zip.textContent = count > maximum ? '每次最多 100 张' : '打包 ZIP（' + count + '）';
    separate.classList.toggle('album-primary', canShare);
    zip.classList.toggle('album-primary', !canShare);
    separate.textContent = preparing ? '正在准备…' : prepared ? '打开分享菜单' :
      (canShare ? '存到相册' : '逐张下载') + '（' + count + '）';
    zip.disabled = count === 0 || count > maximum;
    separate.disabled = zip.disabled || Boolean(preparing);
  };
  const stop = () => {
    preparing?.abort();
    preparing = undefined;
    prepared = undefined;
    progress.hidden = true;
  };
  cancelImagePreparation = stop;
  const selectionChanged = () => {
    stop();
    report('');
    update();
  };
  all.addEventListener('click', () => {
    const select = selection().length < maximum;
    items.forEach(({ box }, index) => { box.checked = select && index < maximum; });
    selectionChanged();
  });
  archive.addEventListener('change', event => {
    if (items.some(({ box }) => box === event.target)) selectionChanged();
  });
  archive.addEventListener('submit', event => {
    if (zip.disabled) {
      event.preventDefault();
      return;
    }
    const paired = [];
    if (includeLive.checked) {
      selection().forEach((item, index) => {
        if (!item.liveVideo) return;
        const field = document.createElement('input');
        field.type = 'hidden';
        field.name = 'live';
        field.value = (index + 1) + '|' + item.liveVideo;
        paired.push(field);
      });
    }
    liveFields.replaceChildren(...paired);
    showDownloadWait('正在请求打包，请在浏览器的下载列表查看结果。');
  });
  separate.addEventListener('click', async () => {
    if (separate.disabled) return;
    const selected = selection();
    if (!canShare) {
      report('已请求逐张下载。浏览器可能会询问是否允许下载多个文件。');
      downloadImagesIndividually(selected);
      return;
    }
    if (prepared) {
      try {
        await navigator.share({ files: prepared });
        report('已交给系统分享菜单处理。');
      } catch (error) {
        if (error.name !== 'AbortError') {
          canShare = false;
          prepared = undefined;
          report('此浏览器无法批量存到相册，可改用逐张下载或 ZIP。');
          update();
        }
      }
      return;
    }

    const controller = new AbortController();
    preparing = controller;
    progress.value = 0;
    progress.max = selected.length;
    progress.hidden = false;
    report('正在准备图片 0 / ' + selected.length);
    update();
    try {
      const files = [];
      let failed = 0;
      let remaining = albumSizeLimit;
      for (const [index, item] of selected.entries()) {
        try {
          const file = await albumImage(item.download, index + 1, remaining, controller.signal);
          if (preparing !== controller) return;
          remaining -= file.size;
          files.push(file);
        } catch {
          if (preparing !== controller) return;
          failed++;
        }
        progress.value = index + 1;
        report('共 ' + selected.length + ' 张 · 已准备 ' + files.length + ' · 失败 ' + failed + ' · 剩余 ' + (selected.length - index - 1));
      }
      if (!files.length) {
        report('所选图片均未准备成功。可在图集里逐张重试。');
      } else if (navigator.canShare && !navigator.canShare({ files })) {
        canShare = false;
        report('此浏览器不支持分享这组图片，可改用逐张下载或 ZIP。');
      } else {
        prepared = files;
        report('已准备 ' + files.length + ' 张 · 失败 ' + failed + ' 张。打开分享菜单可保存已准备图片。');
      }
    } catch (error) {
      if (preparing === controller) report(error.message || '图片准备失败，请尝试打包 ZIP。');
    } finally {
      if (preparing === controller) {
        preparing = undefined;
        progress.hidden = true;
        update();
      }
    }
  });
  update();
  tools.append(all, separate, zip);
  archive.append(tools, totalSize, liveLabel, liveFields, message, progress, list);
  return archive;
}

const sizeCache = new Map();
const sizeQueue = [];
let sizeActive = 0;

function sizeLabel(bytes) {
  if (!(bytes > 0)) return '大小暂不可用';
  const unit = bytes >= 1024 ** 3 ? 'GB' : bytes >= 1024 ** 2 ? 'MB' : 'KB';
  const scale = { GB: 1024 ** 3, MB: 1024 ** 2, KB: 1024 }[unit];
  return (bytes / scale).toFixed(bytes >= scale * 100 ? 1 : 2) + ' ' + unit;
}

async function readFileInfo(href) {
  const signal = AbortSignal.timeout(8500);
  const url = new URL(href, location.href);
  let response = await fetch(url, { method: 'HEAD', signal }).catch(() => null);
  if (url.origin === location.origin && url.pathname.startsWith('/api/catbox/') &&
      !(response?.ok && Number(response.headers.get('X-Media-Bytes') || response.headers.get('Content-Length')) > 0)) {
    // Some Catbox servers only expose the total length on GET. Stop at the headers.
    response = await fetch(url, { headers: { Range: 'bytes=0-' }, signal });
    await response.body?.cancel();
  }
  if (!response?.ok) return {};
  return {
    bytes: Number(response.headers.get('X-Media-Bytes') || response.headers.get('Content-Length')),
    format: (response.headers.get('X-Media-Format') || response.headers.get('Content-Type')?.split(';')[0].split('/')[1])?.toUpperCase()
  };
}

function checkNextSize() {
  if (sizeActive >= 3 || !sizeQueue.length) return;
  const { href, resolve } = sizeQueue.shift();
  sizeActive++;
  readFileInfo(href)
    .catch(() => ({}))
    .then(resolve)
    .finally(() => {
      sizeActive--;
      checkNextSize();
    });
}

function fileInfo(href) {
  if (sizeCache.has(href)) return sizeCache.get(href);
  const pending = new Promise(resolve => {
    sizeQueue.push({ href, resolve });
    checkNextSize();
  });
  if (sizeCache.size >= 150) sizeCache.delete(sizeCache.keys().next().value);
  sizeCache.set(href, pending);
  pending.then(info => { if (!info.bytes && sizeCache.get(href) === pending) sizeCache.delete(href); });
  return pending;
}

function expectedDownload(bytes) {
  if (!bytes) return '暂时无法获取文件大小';
  const note = bytes > 500 * 1024 ** 2 ? ' · 超过本站 500 MB 下载上限'
    : bytes >= 100 * 1024 ** 2 ? ' · 文件较大，建议使用 Wi-Fi' : '';
  return '预计下载大小 · ' + sizeLabel(bytes) + note;
}

function showAlbum(data) {
  const title = document.createElement('strong');
  title.textContent = data.title || '';
  const list = document.createElement('div');
  list.className = 'album-files';
  const selection = [];
  const multi = data.files.filter(file => file.kind === 'image').length > 1 || data.files.some(file => file.liveVideo);
  data.files.forEach((file, index) => {
    const card = document.createElement('div');
    card.className = 'album-card';
    const link = document.createElement('a');
    link.textContent = file.kind === 'video' ? '下载到文件' : '下载' + file.label;
    if (file.kind === 'video') link.dataset.videoDownload = '';
    link.href = '/api/download?' + new URLSearchParams({
      url: file.url, social: '1', name: 'media-' + file.kind + '-' + (index + 1)
    });
    const preview = link.href + '&preview=1';
    if (file.kind === 'image') {
      const frame = mediaPreview('image', file.label, preview, imageThumbnail(file), file.url, { highPriority: index < 4 });
      const photoIndex = gallery.length;
      gallery.push({ label: file.label, preview, original: file.url, download: link.href });
      const zoom = document.createElement('button');
      zoom.type = 'button';
      zoom.className = 'photo-zoom';
      zoom.setAttribute('aria-label', '查看大图：' + file.label);
      const recovery = frame.querySelector('.preview-recovery');
      zoom.append(frame);
      zoom.addEventListener('click', () => {
        selectPhoto(photoIndex);
        viewer.showModal();
      });
      const info = document.createElement('span');
      info.className = 'image-size';
      info.textContent = '等待核对大小';
      let pendingSize;
      const size = () => {
        if (!pendingSize) {
          info.textContent = '正在核对大小…';
          pendingSize = fileInfo(link.href).then(data => {
            info.textContent = sizeLabel(data.bytes);
            return data.bytes || null;
          });
        }
        return pendingSize;
      };
      frame.querySelector('img').addEventListener('load', size, { once: true });
      if (multi) {
        const picker = document.createElement('label');
        picker.className = 'image-picker';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.name = 'image';
        checkbox.value = file.url;
        checkbox.setAttribute('aria-label', '选择' + file.label);
        selection.push({ box: checkbox, download: link.href, liveVideo: file.liveVideo, size });
        picker.append(checkbox, document.createTextNode(file.liveVideo ? '选择实况图' : '选择'));
        const actions = document.createElement('div');
        actions.className = 'image-actions';
        actions.append(picker, link);
        card.append(zoom, recovery, info, actions);
      } else {
        link.textContent = '下载到文件';
        const save = fileSaveActions(link, 'image-' + (index + 1), { image: true });
        card.append(zoom, recovery, info, save.container);
      }
    } else {
      const isGif = Boolean(file.gif || isKnownGifVideoUrl(file.url));
      if (isGif) link.textContent = '下载原视频 (MP4)';
      const region = document.createElement('div');
      const save = fileSaveActions(link, (isGif ? 'gif-' : 'video-') + (index + 1), { gif: isGif, allowGifConvert: true });
      const detail = document.createElement('div');
      detail.className = 'media-meta';
      const detailText = document.createElement('span');
      const expectation = document.createElement('p');
      expectation.className = 'download-size';
      expectation.setAttribute('role', 'status');
      detail.append(detailText, expectation);
      let generation = 0;
      let actual = {};
      let resolution = '';
      let duration = '';
      const updateDetail = () => {
        const formatLabel = isGif ? 'GIF 动图' : actual.format;
        detailText.textContent = [formatLabel, resolution, duration].filter(Boolean).join(' · ');
      };
      const variants = [file, ...(file.variants ?? [])];
      const downloadHref = variant => '/api/download?' + new URLSearchParams({
        url: variant.url, social: '1', name: 'media-' + (isGif ? 'gif-' : 'video-') + (index + 1)
      });
      const choose = variant => {
        const current = ++generation;
        duration = '';
        resolution = variant.quality || '';
        actual = {};
        updateDetail();
        expectation.textContent = '正在核对文件大小…';
        fileInfo(new URL(downloadHref(variant), location.href).href).then(info => {
          if (current !== generation) return;
          actual = info;
          expectation.textContent = expectedDownload(info.bytes);
          updateDetail();
        });
        save.reset();
        const previous = region.querySelector('video');
        if (previous) {
          previous.pause();
          previewObserver?.unobserve(previous);
          pendingPreviews.delete(previous);
          previous.removeAttribute('src');
          previous.load();
        }
        link.href = downloadHref(variant);
        const originalPreview = link.href + '&preview=1';
        const compatible = variant.playback ? '/api/download?' + new URLSearchParams({
          url: variant.playback, social: '1', preview: '1'
        }) : null;
        const preview = mediaPreview('video', file.label, compatible || originalPreview, file.poster, compatible ? originalPreview : null, { gif: isGif });
        const video = preview.querySelector('video');
        if (!isGif && data.files.length === 1 && !file.poster) video.preload = 'metadata';
        video.addEventListener('loadedmetadata', () => {
          if (current !== generation || !Number.isFinite(video.duration)) return;
          if (video.videoWidth && video.videoHeight) preview.style.aspectRatio = video.videoWidth + ' / ' + video.videoHeight;
          if (!compatible && video.videoWidth && video.videoHeight) resolution = video.videoWidth + ' × ' + video.videoHeight;
          const seconds = Math.floor(video.duration);
          duration = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
          updateDetail();
        });
        region.replaceChildren(preview);
      };
      choose(file);
      card.append(region);
      if (variants.length > 1) {
        const quality = document.createElement('div');
        quality.className = 'quality-options';
        variants.forEach((variant, position) => {
          const option = document.createElement('button');
          option.type = 'button';
          option.setAttribute('aria-pressed', String(position === 0));
          const label = variant.quality || (position === 0 ? '默认清晰度' : '备用版本 ' + position);
          option.textContent = label + ' · 查询中';
          fileInfo(new URL(downloadHref(variant), location.href).href).then(info => {
            option.textContent = label + ' · ' + sizeLabel(info.bytes);
          });
          option.addEventListener('click', () => {
            if (option.getAttribute('aria-pressed') === 'true') return;
            for (const sibling of quality.children) sibling.setAttribute('aria-pressed', String(sibling === option));
            choose(variant);
          });
          quality.append(option);
        });
        card.append(quality);
      }
      card.append(detail, save.container);
      addTrackedSave(save.container, link);
    }
    list.append(card);
  });
  const heading = data.title && data.title !== sourcePlatform ? [title] : [];
  if (typeof data.author === 'string' && data.author.trim()) {
    const author = document.createElement('p');
    author.className = 'media-meta';
    author.textContent = data.author;
    heading.push(author);
  }
  album.replaceChildren(...heading, multi ? enableImageSelection(list, selection) : list);
  album.hidden = false;
  const gifVideoCount = data.files.filter(file => file.kind !== 'image' && (file.gif || isKnownGifVideoUrl(file.url))).length;
  const gifImageCount = data.files.filter(file => file.kind === 'image' && (file.gif || /\.gif(?:[?#]|$)/i.test(file.url))).length;
  const gifCount = gifVideoCount + gifImageCount;
  const imageCount = gallery.length - gifImageCount;
  const videoCount = data.files.length - gallery.length - gifVideoCount;
  showResultTools([
    imageCount ? imageCount + ' 张图片' : '',
    gifCount ? gifCount + ' 张 GIF 动图' : '',
    videoCount ? videoCount + ' 段视频' : ''
  ].filter(Boolean).join(' · '));
  showStatus('');
}

function xPostFromLink(link) {
  const url = new URL(link);
  if (!/^(?:(?:www|m|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname)) return null;
  const match = /^\/(?:i\/web|([\w]{1,15}))\/status\/(\d{1,20})(?:\/(photo|video)\/([1-4]))?(?:\/|$)/.exec(url.pathname);
  return match && { user: match[1] || 'i', id: match[2], photoIndex: match[3] === 'photo' ? Number(match[4]) : 0 };
}

function showPostText(content) {
  const container = document.querySelector('#post-text');
  const heading = document.createElement('h2');
  heading.textContent = content.title;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = '复制正文';
  const header = document.createElement('div');
  header.className = 'post-text-header';
  header.append(heading, copy);
  const body = document.createElement('div');
  body.className = 'post-text-body';
  for (const block of content.blocks) {
    const tag = /^header-(one|two|three)$/.test(block.type) ? 'h3' : block.type === 'blockquote' ? 'blockquote' : 'p';
    const part = document.createElement(tag);
    part.textContent = block.text;
    body.append(part);
  }
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.hidden = true;
  copy.addEventListener('click', async () => {
    try {
      const text = content.blocks.map(block => block.text).join('\n\n');
      await navigator.clipboard.writeText(content.article ? content.title + '\n\n' + text : text);
      status.textContent = '已复制';
    } catch {
      status.textContent = '无法访问剪贴板，请选中文字后手动复制。';
    }
    status.hidden = false;
  });
  container.replaceChildren(header, body, status);
  container.hidden = false;
}

function showXResult(result) {
  if (result.files.length) showAlbum(result);
  if (result.content) {
    showPostText(result.content);
    const kind = result.content.article ? '文章正文' : '帖子正文';
    showResultTools(result.files.length ? kind + ' · ' + resultCount.textContent : kind);
    showStatus('');
  }
}

async function resolveXInBrowser(post, signal) {
  const path = '/' + encodeURIComponent(post.user) + '/status/' + encodeURIComponent(post.id);
  for (const host of ['api.fxtwitter.com', 'api.vxtwitter.com']) {
    try {
      const response = await fetch('https://' + host + path, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
        credentials: 'omit'
      });
      if (!response.ok) continue;
      const data = await response.json();
      const media = data.tweet?.media;
      const candidates = media?.all ?? data.media_extended ?? [...(media?.photos ?? []), ...(media?.videos ?? [])];
      const article = data.tweet?.article ?? data.article;
      const articleBlocks = Array.isArray(article?.content?.blocks) ? article.content.blocks.filter(block => typeof block?.text === 'string' && block.text.trim()) : [];
      const postText = data.tweet?.text ?? data.text;
      const content = articleBlocks.length ? { article: true, title: article.title || 'X 文章', blocks: articleBlocks }
        : !article && typeof postText === 'string' && postText.trim() ? { title: 'X 帖子正文', blocks: [{ text: postText }] } : null;
      let pictures = 0;
      let videos = 0;
      let gifs = 0;
      const files = (Array.isArray(candidates) ? candidates : []).flatMap(item => {
        const itemType = String(item?.type || '').toLowerCase();
        const isImage = ['photo', 'image'].includes(itemType);
        if (isImage) {
          pictures += 1;
          if (post.photoIndex && post.photoIndex !== pictures) return [];
        } else if (post.photoIndex || !['video', 'gif', 'animated_gif'].includes(itemType)) {
          return [];
        }
        try {
          const url = new URL(item.url);
          if (url.username || url.password) return [];
          if (isImage) {
            if (url.origin !== 'https://pbs.twimg.com' || !/^\/media\/[\w-]+(?:\.[a-z0-9]+)?$/i.test(url.pathname)) return [];
            url.searchParams.set('name', 'orig');
            return [{ url: url.href, label: '图片 ' + pictures, kind: 'image' }];
          }
          if (url.origin !== 'https://video.twimg.com') return [];
          const isGif = ['gif', 'animated_gif'].includes(itemType) ||
            String(item?.format || '').toLowerCase() === 'gif' ||
            url.pathname.includes('/tweet_video/');
          if (isGif) gifs += 1;
          else videos += 1;
          const poster = typeof item.thumbnail_url === 'string' && item.thumbnail_url.startsWith('https://pbs.twimg.com/')
            ? item.thumbnail_url : undefined;
          return [{ url: url.href, label: isGif ? 'GIF 动图 ' + gifs : '视频 ' + videos, kind: 'video', gif: isGif, poster }];
        } catch { return []; }
      });
      if (files.length || content) return { title: content ? 'X 媒体' : postText || 'X 帖子', files, content };
    } catch {
      if (signal.aborted) return null;
    }
  }
  return null;
}

function showPlatformPlayer({ name, player, source }) {
  const frame = document.createElement('iframe');
  frame.className = 'youtube-preview';
  frame.title = name + ' 视频预览';
  frame.src = player;
  frame.setAttribute('allowfullscreen', '');
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  const original = document.createElement('a');
  original.className = 'youtube-source';
  original.href = source;
  original.target = '_blank';
  original.rel = 'noopener';
  original.textContent = '在 ' + name + ' 打开';
  singlePreview.replaceChildren(frame, original);
  singlePreview.hidden = false;
  showResultTools('在线播放');
  showStatus(name + ' 当前没有可下载的文件，可使用官方播放器预览。');
}

function showYouTube(id) {
  const videoID = encodeURIComponent(id);
  showPlatformPlayer({
    name: 'YouTube',
    player: 'https://www.youtube-nocookie.com/embed/' + videoID,
    source: 'https://www.youtube.com/watch?v=' + videoID
  });
}

function showBilibili({ id, page }) {
  const params = new URLSearchParams({ page, autoplay: 0 });
  if (/^av/i.test(id)) params.set('aid', id.slice(2));
  else params.set('bvid', id);
  showPlatformPlayer({
    name: '哔哩哔哩',
    player: 'https://player.bilibili.com/player.html?' + params,
    source: 'https://www.bilibili.com/video/' + encodeURIComponent(id) + '?p=' + encodeURIComponent(page)
  });
}

const catboxFormats = new Map([
  ...albumVideoExtensions, ['video/webm', 'webm'], ['video/ogg', 'ogv'], ['video/x-matroska', 'mkv']
]);
const maxVideoBytes = 500 * 1024 * 1024;

function catboxVideo(link) {
  const url = new URL(link);
  if (url.origin !== 'https://files.catbox.moe' || url.username || url.password ||
      !/^\/[a-z0-9_-]+\.(mp4|mov|m4v|webm|ogv|mkv)$/i.test(url.pathname)) return null;
  const filename = url.pathname.slice(1);
  return { url: link, filename, format: filename.split('.').pop(), relay: '/api/catbox/' + filename };
}

async function saveCatboxVideo(url) {
  showDownloadWait('正在下载视频…', { busy: true, persistent: true });
  try {
    const file = await prepareShareFile(url, {
      extensions: catboxFormats, name: url.pathname.split('/').pop().replace(/\.[^.]+$/, ''),
      remaining: maxVideoBytes, readError: '视频读取失败，请重试。', sizeError: '视频超过 500 MB。'
    }, new AbortController().signal);
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(file);
    anchor.download = file.name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 60000);
    showDownloadWait('已交给浏览器下载。');
  } catch (error) {
    showDownloadWait(error.name === 'Error' ? error.message : '视频下载失败，请重试。', { error: true });
  }
}

function showVideo(video, href) {
  direct = video.url;
  const isGif = Boolean(video.gif || isKnownGifVideoUrl(video.url));
  document.querySelector('#filename').textContent = isGif ? video.filename.replace(/\.[^.]+$/, '.gif') : video.filename;
  document.querySelector('#meta').textContent = isGif ? 'GIF 动图' : video.format.toUpperCase();
  download.href = href;
  download.textContent = isGif ? '下载原视频 (MP4)' : '下载到文件';
  const save = fileSaveActions(download, video.filename, { auxiliary: copy, gif: isGif, allowGifConvert: true });
  const expectation = document.createElement('p');
  expectation.className = 'download-size';
  expectation.textContent = video.bytes ? expectedDownload(video.bytes) : '正在核对文件大小…';
  if (!video.bytes) fileInfo(download.href).then(info => {
    expectation.textContent = expectedDownload(info.bytes);
  });
  save.container.prepend(expectation);
  addTrackedSave(save.container, download);
  videoSaveArea.replaceChildren(save.container);
  const preview = video.relay ? href + '?preview=1' : href.startsWith('/api/') ? href + '&preview=1' : video.url;
  const frame = mediaPreview('video', video.filename, preview, null, video.relay ? video.url : null, { gif: isGif });
  const player = frame.querySelector('video');
  if (!isGif) player.preload = 'metadata';
  player.addEventListener('loadedmetadata', () => {
    if (!Number.isFinite(player.duration)) return;
    const seconds = Math.floor(player.duration);
    const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    frame.style.aspectRatio = player.videoWidth + ' / ' + player.videoHeight;
    if (frame.isConnected) document.querySelector('#meta').textContent =
      [isGif ? 'GIF 动图' : video.format.toUpperCase(), player.videoWidth + ' × ' + player.videoHeight, time].join(' · ');
  });
  singlePreview.replaceChildren(frame);
  singlePreview.hidden = false;
  result.hidden = false;
  showResultTools(isGif ? '1 张 GIF 动图' : '1 段视频');
  showStatus('');
}

function showDownloadWait(message, { busy = false, error = false, persistent = false } = {}) {
  downloadStatus.hidden = false;
  downloadStatus.toggleAttribute('data-error', error);
  downloadMessage.textContent = message;
  const taskState = document.querySelector('#task-state');
  taskState.closest('details').hidden = false;
  taskState.textContent = message;
  downloadProgress.hidden = !busy;
  downloadProgress.removeAttribute('value');
  clearTimeout(downloadStatusTimer);
  if (!persistent) downloadStatusTimer = setTimeout(() => { downloadStatus.hidden = true; }, 6500);
}

function addTrackedSave(container, link) {
  if (typeof window.showSaveFilePicker !== 'function') return;
  const button = document.createElement('button');
  button.className = 'file-picker';
  button.type = 'button';
  button.textContent = '选择保存位置';
  button.addEventListener('click', async () => {
    const href = link.href;
    let file;
    try {
      const media = new URL(href).searchParams.get('url');
      const extension = media && /\.(mp4|webm|mov|m4v|ogv|mkv)$/i.exec(new URL(media).pathname)?.[0];
      file = await window.showSaveFilePicker({ suggestedName: 'shizhen-video' + (extension || '') });
    } catch (error) {
      if (error.name !== 'AbortError') showDownloadWait('浏览器无法选择保存位置。请使用「下载到文件」。', { error: true });
      return;
    }
    button.disabled = true;
    try {
      showDownloadWait('正在下载到所选位置…', { busy: true, persistent: true });
      const response = await fetch(href);
      if (!response.ok || !response.body) throw new Error();
      let received = 0;
      let lastUpdate = 0;
      const total = Number(response.headers.get('Content-Length'));
      const meter = new TransformStream({
        transform(chunk, controller) {
          received += chunk.byteLength;
          if (performance.now() - lastUpdate > 200) {
            lastUpdate = performance.now();
            downloadMessage.textContent = '正在下载 · ' + sizeLabel(received) + (total > 0 ? ' / ' + sizeLabel(total) : '');
            document.querySelector('#task-state').textContent = downloadMessage.textContent;
            if (total > 0) {
              downloadProgress.max = total;
              downloadProgress.value = received;
            }
          }
          controller.enqueue(chunk);
        }
      });
      await response.body.pipeThrough(meter).pipeTo(await file.createWritable());
      showDownloadWait('文件已保存。');
    } catch {
      showDownloadWait('文件保存失败。请重试，或使用「下载到文件」。', { error: true });
    } finally {
      button.disabled = false;
    }
  });
  const options = document.createElement('details');
  options.className = 'save-options';
  const summary = document.createElement('summary');
  summary.textContent = '更多保存方式';
  options.append(summary, button);
  container.append(options);
}

document.addEventListener('click', event => {
  const link = event.target.closest('a[data-video-download][href], .album-card a[href], #photo-download[href]');
  if (!link || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  if (recentDownloads.get(link) === link.href) {
    event.preventDefault();
    return;
  }
  const url = link.href;
  recentDownloads.set(link, url);
  setTimeout(() => {
    if (recentDownloads.get(link) === url) recentDownloads.delete(link);
  }, 1600);
  document.querySelectorAll('video').forEach(video => {
    if (!video.paused) video.pause();
  });
  const target = new URL(url);
  if (isDouyinPhotoDownload(target)) {
    event.preventDefault();
    downloadDouyinPhoto(url);
    return;
  }
  if (target.origin === location.origin && target.pathname.startsWith('/api/catbox/')) {
    event.preventDefault();
    saveCatboxVideo(target);
    return;
  }
  showDownloadWait('已交给浏览器下载。进度及结果请查看浏览器的下载列表。');
});

function setExtracting(active) {
  if (submitLabel) submitLabel.textContent = active ? '解析中' : '解析内容';
  submit.disabled = active;
  extractProgress.hidden = !active;
  form.setAttribute('aria-busy', String(active));
  if (active) showStatus('正在提取，请等待…');
}

function replaceLink(link) {
  if (link == null || link.length > input.maxLength) {
    showStatus('剪贴板里没有可用的作品链接。请在原平台复制分享链接后重试。', true);
    return false;
  }
  request?.abort();
  request = null;
  clearPreviews();
  result.hidden = true;
  setExtracting(false);
  input.value = link;
  updatePlatformHint();
  showStatus('');
  return true;
}

input.addEventListener('paste', event => {
  const text = event.clipboardData?.getData('text/plain');
  const link = text && shareLink(text);
  if (!link) return;
  event.preventDefault();
  replaceLink(link);
});

function clearLink() {
  replaceLink('');
  input.focus();
  form.scrollIntoView({ block: 'center' });
}

document.querySelector('#clear').addEventListener('click', clearLink);
document.querySelector('#next-link').addEventListener('click', clearLink);

document.querySelector('#paste').addEventListener('click', async () => {
  try {
    replaceLink(shareLink(await navigator.clipboard.readText()));
  } catch {
    input.focus();
    input.select();
    showStatus('请长按输入框选「粘贴」，或使用键盘粘贴。');
  }
});

form.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !submit.disabled) {
    event.preventDefault();
    form.requestSubmit();
  }
});

retry.addEventListener('click', () => form.requestSubmit());

form.addEventListener('submit', async event => {
  event.preventDefault();
  clearPreviews();
  const link = shareLink(input.value);
  if (!link) {
    result.hidden = true;
    showStatus('分享文案里没有完整的网页链接。请在 App 里点「复制链接」，再粘贴到这里。', true);
    return;
  }
  if (link === demoURL) return loadDemo();
  sourcePlatform = platformFor(link);
  updatePlatformHint();
  request?.abort();
  const active = new AbortController();
  request = active;
  result.hidden = true;
  setExtracting(true);
  try {
    const catbox = catboxVideo(link);
    const post = xPostFromLink(link);
    const xResult = post && await resolveXInBrowser(post, active.signal);
    if (active.signal.aborted) return;
    if (catbox) {
      sourcePlatform = 'Catbox';
      showVideo(catbox, catbox.relay);
    } else if (xResult) {
      showXResult(xResult);
    } else {
      const response = await fetch('/api/extract?' + new URLSearchParams({ url: link }), { signal: active.signal });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        const failure = new Error(data?.error || '解析服务暂时没有响应，请稍后重试。');
        failure.code = data?.code;
        throw failure;
      }
      if (active.signal.aborted) return;
      sourcePlatform = data.platform || sourcePlatform;
      if (data.xPost) {
        const resolved = await resolveXInBrowser(data.xPost, active.signal);
        if (active.signal.aborted) return;
        if (!resolved) throw new Error('这条 X 帖子暂时无法读取正文或媒体。');
        showXResult(resolved);
      } else if (data.youtube) showYouTube(data.youtube);
      else if (data.bilibili) showBilibili(data.bilibili);
      else if (Array.isArray(data.files)) showAlbum(data);
      else showVideo(data, '/api/download?' + new URLSearchParams({ url: data.url }));
    }
    if (matchMedia('(max-width: 680px)').matches) input.blur();
    document.querySelector('.results').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  } catch (error) {
    if (!active.signal.aborted) {
      if (sourcePlatform === '抖音' && error.code === 'reported_missing') {
        showStatus('拾帧暂时无法从抖音获取这条作品的视频文件。即使作品能在抖音 App 播放，也可能无法通过网页提取。', true, true);
        openSource.href = link;
        openSource.hidden = false;
        return;
      }
      const message = error.name === 'TypeError' ? '网络连接中断。请检查网络后重试。' : error.message;
      showStatus(message, true, !['invalid_url', 'not_found', 'reported_missing', 'unsupported'].includes(error.code));
    }
  } finally {
    if (request === active) setExtracting(false);
  }
});

async function loadDemo() {
  request?.abort();
  const active = new AbortController();
  request = active;
  setExtracting(true);
  result.hidden = true;
  clearPreviews();
  input.value = demoURL;
  sourcePlatform = '示例';
  updatePlatformHint();
  try {
    const demo = await fetch('/demo.mp4', { method: 'HEAD', signal: active.signal });
    if (!demo.ok) throw new Error('示例视频暂时无法访问。');
    if (active.signal.aborted) return;
    showVideo({ url: demoURL, filename: 'sample.mp4', format: 'mp4', bytes: Number(demo.headers.get('content-length')) }, '/demo.mp4?download=1');
    document.querySelector('.results').scrollIntoView({ block: 'start' });
  } catch (error) {
    if (!active.signal.aborted) showStatus(error.message, true);
  } finally {
    if (request === active) setExtracting(false);
  }
}

const help = document.querySelector('#formats');
function openHelp(guide) {
  help.querySelector('.guide-text').hidden = !guide;
  document.querySelector('#help-title').textContent = guide ? '使用说明' : '支持平台与格式';
  help.showModal();
  help.scrollTop = 0;
}
document.querySelector('#support-link').addEventListener('click', () => openHelp(false));
document.querySelector('#guide').addEventListener('click', () => openHelp(true));
for (const dialog of [help, viewer]) {
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
}
document.querySelector('#demo').addEventListener('click', loadDemo);

copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(direct);
    copy.textContent = '已复制';
    setTimeout(() => { copy.textContent = '复制直链'; }, 2000);
  } catch {
    input.value = direct;
    input.focus();
    input.select();
    showStatus('已选中视频直链，可以手动复制。');
  }
});
