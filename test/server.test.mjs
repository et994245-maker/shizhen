import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server.mjs';

async function withServer(options, fn) {
  const server = createAppServer(options);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    await fn(base);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('serves healthz, homepage, and static assets', async () => {
  await withServer({ useOriginalApi: false }, async base => {
    const health = await fetch(base + '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await home.text(), /拾帧/);

    const demoHead = await fetch(base + '/demo.mp4?download=1', { method: 'HEAD' });
    assert.equal(demoHead.status, 200);
    assert.equal(demoHead.headers.get('content-disposition'), 'attachment; filename="sample.mp4"');

    const missing = await fetch(base + '/does-not-exist');
    assert.equal(missing.status, 404);
  });
});

test('extracts embedded YouTube, Bilibili, and X links without external calls', async () => {
  await withServer({ useOriginalApi: false }, async base => {
    const yt = await fetch(base + '/api/extract?' + new URLSearchParams({ url: 'https://youtu.be/dQw4w9WgXcQ' }));
    assert.equal(yt.status, 200);
    assert.deepEqual(await yt.json(), { youtube: 'dQw4w9WgXcQ' });

    const bili = await fetch(base + '/api/extract?' + new URLSearchParams({ url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2' }));
    assert.equal(bili.status, 200);
    assert.deepEqual(await bili.json(), { bilibili: { id: 'BV1xx411c7mD', page: 2 } });

    const x = await fetch(base + '/api/extract?' + new URLSearchParams({ url: 'https://x.com/jack/status/20' }));
    assert.equal(x.status, 200);
    assert.deepEqual(await x.json(), { xPost: { user: 'jack', id: '20' } });
  });
});

test('rejects private Telegram channels and non-HTTPS URLs', async () => {
  await withServer({ useOriginalApi: false }, async base => {
    const priv = await fetch(base + '/api/extract?' + new URLSearchParams({ url: 'https://t.me/c/1234567890/42' }));
    assert.equal(priv.status, 422);
    assert.match((await priv.json()).error, /私密频道/);

    const httpUrl = await fetch(base + '/api/extract?' + new URLSearchParams({ url: 'http://127.0.0.1/secret.mp4' }));
    assert.equal(httpUrl.status, 400);
  });
});

test('extracts verified Douyin work and rejects invalid archive selections', async () => {
  await withServer({ useOriginalApi: false }, async base => {
    const dy = await fetch(base + '/api/extract?' + new URLSearchParams({ url: 'https://v.douyin.com/EtJ0caSlq5g/' }));
    assert.equal(dy.status, 200);
    const body = await dy.json();
    assert.equal(body.platform, '抖音');
    assert.equal(body.filename, 'douyin-7719983816772880305.mp4');
    assert.equal(body.format, 'mp4');

    const emptyZip = await fetch(base + '/api/download-images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: ''
    });
    assert.equal(emptyZip.status, 400);
  });
});
