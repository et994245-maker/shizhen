const root = document.documentElement;
const toggle = document.querySelector('#theme');
const scene = document.querySelector('.scene');

function syncThemeControl() {
  const dark = root.dataset.theme === 'dark';
  const label = dark ? '切换浅色模式' : '切换深色模式';
  toggle.setAttribute('aria-label', label);
  toggle.setAttribute('aria-pressed', String(dark));
  toggle.title = label;
}
syncThemeControl();

toggle.addEventListener('click', () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('shizhen-theme', root.dataset.theme); } catch {}
  syncThemeControl();
});

function paintBackdrop(ctx, sceneBox, canvasX, canvasY, width, height) {
  const scale = Math.max(sceneBox.width / scene.naturalWidth, sceneBox.height / scene.naturalHeight);
  const imageWidth = scene.naturalWidth * scale;
  const imageHeight = scene.naturalHeight * scale;
  ctx.drawImage(scene,
    sceneBox.left - canvasX + (sceneBox.width - imageWidth) * .5,
    sceneBox.top - canvasY + (sceneBox.height - imageHeight) * .5,
    imageWidth, imageHeight);
  const y = sceneBox.top - canvasY;
  const veil = ctx.createLinearGradient(0, y, 0, y + sceneBox.height);
  if (root.dataset.theme === 'dark') {
    veil.addColorStop(0, '#041534c9');
    veil.addColorStop(.65, '#0b2145ab');
    veil.addColorStop(1, '#0816309c');
  } else {
    veil.addColorStop(0, '#effaff33');
    veil.addColorStop(.73, '#fff0');
  }
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, width, height);
}

async function enableOptics() {
  // CSS provides the fallback on devices without WebGL2 or when the image fails.
  await scene.decode();
  const { getGlassEngine } = await import('/glass-engine.js');
  const engine = getGlassEngine();
  const host = document.querySelector('[data-optics="panel"]');
  if (!engine || !host) return;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  canvas.className = 'glass-optics';
  canvas.setAttribute('aria-hidden', 'true');
  host.prepend(canvas);

  let geometry, paintKey;
  let lost = false;
  const view = {
    canvas, ctx, dirty: true, visible: true,
    step() { return false; },
    lens(refresh) {
      if (refresh || !geometry) {
        const box = host.getBoundingClientRect();
        const sceneBox = scene.getBoundingClientRect();
        geometry = { box, sceneBox, radius: parseFloat(getComputedStyle(host).borderRadius) };
      }
      const { box, sceneBox, radius } = geometry;
      const w = host.offsetWidth;
      const h = host.offsetHeight;
      if (!w || !h) return null;
      const dark = root.dataset.theme === 'dark';
      const padding = 5;
      const width = w + padding * 2;
      const height = h + padding * 2;
      const x = box.left + (box.width - w) / 2 - padding;
      const y = box.top + (box.height - h) / 2 - padding;
      const tint = dark ? [.12, .19, .30] : [.94, .97, 1];
      const nextPaint = [scene.currentSrc, dark, width, height, x - sceneBox.left, y - sceneBox.top, sceneBox.width, sceneBox.height].join(':');
      return {
        left: -padding - host.clientLeft, top: -padding - host.clientTop,
        width, height, unit: h / 120, cx: width / 2, cy: height / 2,
        hx: w / 2, hy: h / 2, radius, bodyX: 0,
        bevel: 18, shadow: .12, shadowSoftness: 18, shadowOffset: 9,
        strength: .9, color: tint, surface: tint, edgeClear: .15,
        border: [1, 1, 1], borderAlpha: dark ? .62 : .9, borderWidth: 1.15,
        cursorLight: false, pointerLight: false,
        screenX: box.left + box.width / 2, screenY: box.top + box.height / 2,
        refraction: {
          paint(back) {
            if (nextPaint === paintKey) return false;
            paintKey = nextPaint;
            paintBackdrop(back, sceneBox, x, y, width, height);
          },
          refract: 0, magnify: 0, dispersion: 0, blurCenter: 0, blurEdge: 0,
          frost: dark ? .4 : .42, blur: 6, blurMix: .7,
          bezel: { depth: 35, bend: 43, zoom: 1.025, split: .075, shine: .98 }
        }
      };
    },
    drawn() { if (!lost) host.dataset.opticsReady = ''; },
    lost() {
      lost = true;
      delete host.dataset.opticsReady;
      canvas.remove();
      resize.disconnect();
      visibility.disconnect();
      theme.disconnect();
      window.removeEventListener('scroll', invalidate);
    },
  };
  function invalidate() {
    view.dirty = true;
    if (view.visible) engine.wake();
  }
  const resize = new ResizeObserver(invalidate);
  resize.observe(scene);
  resize.observe(host);
  const visibility = new IntersectionObserver(entries => {
    view.visible = entries[entries.length - 1].isIntersecting;
    invalidate();
  });
  visibility.observe(host);
  const theme = new MutationObserver(invalidate);
  theme.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  window.addEventListener('scroll', invalidate, { passive: true });
  engine.add(view);
}

// Let the functional UI paint before loading the shared graphics engine.
if ('requestIdleCallback' in window) requestIdleCallback(() => enableOptics().catch(() => {}), { timeout: 900 });
else requestAnimationFrame(() => enableOptics().catch(() => {}));
