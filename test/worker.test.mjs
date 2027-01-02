import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../dist/server/index.js';

const call = (path, init) => worker.fetch(new Request('https://example.org' + path, init));
const image = 'https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg';
const extractImage = '/api/extract?' + new URLSearchParams({ url: image });
const catbox = '/api/catbox/vypeue.mp4?preview=1';

test('HEAD retains metadata even when the upstream omits Content-Type', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, {
    headers: { 'x-media-format': 'jpg', 'x-media-bytes': '9022' }
  }));
  const result = await call('/api/download?url=' + encodeURIComponent(image), { method: 'HEAD' });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('x-media-format'), 'jpg');
  assert.equal(result.headers.get('x-media-bytes'), '9022');
  assert.equal(result.body, null);
});

test('image fallback requires a verified image format', async t => {
  let format = 'jpg';
  t.mock.method(globalThis, 'fetch', async (url, init) => init.method === 'HEAD'
    ? new Response(null, { headers: { 'x-media-format': format } })
    : Response.json({ code: 'unavailable' }, { status: 422 }));
  const result = await call(extractImage);
  assert.deepEqual((await result.json()).files[0], { kind: 'image', label: '图片', url: image });
  format = 'mp4';
  assert.equal((await call(extractImage)).status, 422);
});

test('Catbox reports total file bytes rather than probe length and carries through range playback', async t => {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.get('Range'), 'bytes=0-31');
    return new Response(new Uint8Array(32), { status: 206, headers: {
      'content-range': 'bytes 0-31/51556806', 'content-length': '32', 'content-type': 'video/mp4'
    } });
  });
  const head = await call(catbox, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('x-media-bytes'), '51556806');
  const range = await call(catbox, { headers: { Range: 'bytes=0-31' } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 32);
});

test('Catbox 520 fallback preserves the file and does not redirect to arbitrary hosts', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('offline', { status: 520 }));
  const result = await call(catbox);
  assert.equal(result.status, 307);
  assert.equal(result.headers.get('location'), 'https://files.catbox.moe/vypeue.mp4');
  assert.equal((await call('/api/catbox/other.example/video.mp4')).status, 404);
});

test('Catbox refuses videos over the size limit', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { headers: {
    'content-length': '524288001', 'content-type': 'video/mp4'
  } }));
  assert.equal((await call(catbox)).status, 413);
});

test('TikTok photo posts return images without treating their music as a video', async t => {
  const id = '7557376330036153622';
  const image = 'https://p16-common-sign.tiktokcdn-us.com/tos-no1a-i-photomode-no/example.webp';
  t.mock.method(globalThis, 'fetch', async input => {
    const resolver = new URL(input);
    assert.equal(resolver.hostname, 'www.tikwm.com');
    assert.equal(resolver.searchParams.get('url'), 'https://www.tiktok.com/@hullcity/photo/' + id);
    return Response.json({ code: 0, data: { id, images: [image, 'https://example.org/other.jpg'] } });
  });
  const result = await call('/api/extract?' + new URLSearchParams({ url: 'https://www.tiktok.com/@hullcity/photo/' + id }));
  assert.deepEqual((await result.json()).files, [{ url: image, label: '图片 1', kind: 'image' }]);
});

test('Pinterest image metadata is accepted only for the requested canonical pin', async t => {
  const id = '858146903966145189';
  const photo = 'https://i.pinimg.com/originals/d4/f4/7f/d4f47fa2fce4c4c28475af5d94972904.jpg';
  t.mock.method(globalThis, 'fetch', async input => {
    assert.equal(new URL(input).hostname, 'www.pinterest.com');
    return new Response(
      '<link href="https://www.pinterest.com/pin/' + id + '/" rel="canonical"/>' +
      '<script data-test-id="leaf-snippet" type="application/ld+json">' +
      JSON.stringify({ '@type': 'SocialMediaPosting', image: photo, headline: 'Photo' }) + '</script>'
    );
  });
  const result = await call('/api/extract?' + new URLSearchParams({ url: 'https://www.pinterest.com/pin/' + id + '/' }));
  assert.deepEqual((await result.json()).files, [{ url: photo, label: '图片', kind: 'image' }]);
});

test('Telegram extracts 4-char channels, cdn-telegram.org, attribute-ordered videos, and grouped sub-videos', async t => {
  const v1 = 'https://cdn4.cdn-telegram.org/file/video1.mp4?token=abc&sig=1';
  const v2 = 'https://cdn1.telesco.pe/file/video2.mp4?token=def';
  t.mock.method(globalThis, 'fetch', async input => {
    const u = new URL(input);
    assert.equal(u.hostname, 't.me');
    if (u.pathname === '/mash/101' && u.search === '?embed=1') {
      return new Response(
        '<div class="tgme_widget_message" data-post="mash/101">' +
        '<video class="tgme_widget_message_video" src="https://cdn4.cdn-telegram.org/file/video1.mp4?token=abc&amp;sig=1"></video>' +
        '<a class="tgme_widget_message_video_player" href="https://t.me/mash/102?single"><i class="tgme_widget_message_video_thumb"></i></a>' +
        '</div>'
      );
    }
    if (u.pathname === '/mash/102' && u.search === '?embed=1&single=1') {
      return new Response(
        '<div class="tgme_widget_message" data-post="mash/102">' +
        '<video><source src="' + v2 + '"></video>' +
        '</div>'
      );
    }
    return new Response('', { status: 404 });
  });
  const result = await call('/api/extract?' + new URLSearchParams({ url: 'https://t.me/mash/101' }));
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.platform, 'Telegram');
  assert.deepEqual(body.files, [
    { kind: 'video', url: v1, label: '视频 1' },
    { kind: 'video', url: v2, label: '视频 2' }
  ]);
});

test('Telegram supports telegram.dog, topic links, and falls back to /s/ channel view', async t => {
  const video = 'https://cdn4.telesco.pe/file/topic-vid.mp4?token=xyz';
  t.mock.method(globalThis, 'fetch', async input => {
    const u = new URL(input);
    if (u.pathname === '/news/456' && u.search.startsWith('?embed=1')) {
      return new Response('<div class="tgme_widget_message" data-post="news/456"><a class="tgme_widget_message_video_player"></a></div>');
    }
    if (u.pathname === '/s/news/456') {
      return new Response(
        '<div class="tgme_widget_message" data-post="news/455"><video src="https://cdn4.telesco.pe/file/other.mp4"></video></div>' +
        '<div class="tgme_widget_message" data-post="news/456"><video data-src="' + video + '"></video></div>'
      );
    }
    return new Response('', { status: 404 });
  });
  const result = await call('/api/extract?' + new URLSearchParams({ url: 'https://telegram.dog/news/12/456' }));
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).files, [{ kind: 'video', url: video, label: '视频 1' }]);
});

test('Telegram reports clear errors for private channels and oversized web-preview videos', async t => {
  const priv = await call('/api/extract?' + new URLSearchParams({ url: 'https://t.me/c/1234567890/42' }));
  assert.equal(priv.status, 422);
  assert.match((await priv.json()).error, /私密频道/);

  t.mock.method(globalThis, 'fetch', async () => new Response(
    '<div class="tgme_widget_message" data-post="durov/552">' +
    '<a class="tgme_widget_message_video_player not_supported"><div class="message_media_not_supported_label">Media is too big</div></a>' +
    '</div>'
  ));
  const big = await call('/api/extract?' + new URLSearchParams({ url: 'https://t.me/durov/552' }));
  assert.equal(big.status, 422);
  assert.match((await big.json()).error, /网页预览大小限制/);
});

test('Telegram CDN download handles cdn-telegram.org and octet-stream mp4 responses', async t => {
  const cdnUrl = 'https://cdn4.cdn-telegram.org/file/clip.mp4?token=ok';
  t.mock.method(globalThis, 'fetch', async input => {
    assert.equal(String(input), cdnUrl);
    return new Response(new Uint8Array(16), {
      status: 206,
      headers: {
        'content-type': 'application/octet-stream',
        'content-range': 'bytes 0-15/1024',
        'content-length': '16'
      }
    });
  });
  const res = await call('/api/download?' + new URLSearchParams({ url: cdnUrl, social: '1', preview: '1' }), {
    headers: { Range: 'bytes=0-15' }
  });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('x-media-format'), 'mp4');
  assert.equal(res.headers.get('x-media-bytes'), '1024');
});

test('Douyin resolves short links containing underscores and modal_id URLs', async t => {
  const id = '7717108009989623066';
  const playback = 'https://aweme.snssdk.com/aweme/v1/play/?line=0&ratio=720p&video_id=v0300fg10000dccao97og65o3koeljeg';
  t.mock.method(globalThis, 'fetch', async input => {
    const u = new URL(input);
    if (u.hostname === 'v.douyin.com' && u.pathname === '/BnQPe_PdkQ4/') {
      return new Response(null, { status: 302, headers: { location: 'https://www.iesdouyin.com/share/video/' + id + '/' } });
    }
    if (u.hostname === 'api.suyanw.cn') {
      return Response.json({ code: 200, data: { url: playback, images: [] } });
    }
    if (u.hostname === 'aweme.snssdk.com') {
      return new Response(null, { status: 302, headers: { location: 'https://v5-dy.zjcdn.com/clip.mp4' } });
    }
    if (u.hostname === 'v5-dy.zjcdn.com') {
      return new Response(new Uint8Array(32), {
        status: 206,
        headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-31/18450158', 'content-length': '32' }
      });
    }
    return new Response('', { status: 404 });
  });

  const shortRes = await call('/api/extract?' + new URLSearchParams({ url: 'https://v.douyin.com/BnQPe_PdkQ4/' }));
  assert.equal(shortRes.status, 200);
  const shortBody = await shortRes.json();
  assert.equal(shortBody.platform, '抖音');
  assert.equal(shortBody.filename, 'douyin-' + id + '.mp4');
  assert.equal(shortBody.bytes, 18450158);

  const modalRes = await call('/api/extract?' + new URLSearchParams({ url: 'https://www.douyin.com/jingxuan?modal_id=' + id }));
  assert.equal(modalRes.status, 200);
  assert.equal((await modalRes.json()).filename, 'douyin-' + id + '.mp4');
});

