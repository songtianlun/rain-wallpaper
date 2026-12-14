(function () {
  'use strict';
  const RG = window.RainGlass;
  const $ = (id) => document.getElementById(id);

  // ---------- 参数定义 ----------
  const SLIDERS = [
    { group: '雨滴' },
    { k: 'density', label: '密度', min: 0.1, max: 2.5, step: 0.05, v: 1, drop: true },
    { k: 'size', label: '大小', min: 0.4, max: 2.2, step: 0.05, v: 1, drop: true },
    { k: 'sizeVar', label: '大小层次', min: 0, max: 1, step: 0.05, v: 0.45, drop: true },
    { k: 'cluster', label: '聚散', min: 0, max: 1, step: 0.05, v: 0.6, drop: true },
    { k: 'trails', label: '水痕数量', min: 0, max: 40, step: 1, v: 6, drop: true },
    { group: '玻璃' },
    { k: 'blur', label: '背景虚化', min: 0, max: 30, step: 0.5, v: 4 },
    { k: 'fog', label: '雾气', min: 0, max: 1, step: 0.05, v: 0.2 },
    { k: 'refraction', label: '折射', min: 0.5, max: 8, step: 0.1, v: 4 },
    { k: 'clarity', label: '通透度', min: 0, max: 1, step: 0.05, v: 0.7 },
    { k: 'rim', label: '水珠暗边', min: 0, max: 0.85, step: 0.05, v: 0.45 },
    { k: 'highlight', label: '高光', min: 0, max: 1.6, step: 0.05, v: 1 },
    { k: 'shadow', label: '投影', min: 0, max: 0.5, step: 0.02, v: 0.12 },
    { group: '色调' },
    { k: 'desat', label: '去饱和', min: 0, max: 1, step: 0.05, v: 0.2 },
    { k: 'cool', label: '冷调', min: 0, max: 1.5, step: 0.05, v: 0.4 },
    { k: 'brightness', label: '亮度', min: -60, max: 40, step: 1, v: -4 },
    { k: 'contrast', label: '对比度', min: 0.7, max: 1.4, step: 0.01, v: 1.05 },
    { k: 'vignette', label: '暗角', min: 0, max: 0.8, step: 0.05, v: 0.3 },
  ];

  const PRESETS = {
    drizzle: { density: 1.6, size: 0.65, sizeVar: 0.15, cluster: 0.45, trails: 2 },
    shower: { density: 1, size: 1, sizeVar: 0.45, cluster: 0.6, trails: 6 },
    storm: { density: 2.1, size: 1.15, sizeVar: 0.8, cluster: 0.35, trails: 22 },
    sparse: { density: 0.35, size: 1.25, sizeVar: 0.7, cluster: 0.85, trails: 3 },
  };

  const params = {};
  const inputs = {};
  SLIDERS.forEach((s) => { if (s.k) params[s.k] = s.v; });

  const state = {
    img: null,
    maskImg: null,
    source: 'proc',
    seed: +$('seed').value,
    cache: {},
  };

  // ---------- UI 构建 ----------
  const box = $('sliders');
  SLIDERS.forEach((s) => {
    if (s.group) {
      const h = document.createElement('h2');
      h.className = 'group-title';
      h.textContent = s.group;
      box.appendChild(h);
      return;
    }
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span>${s.label}</span><input type="range" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.v}"><output>${s.v}</output>`;
    const inp = row.querySelector('input'), out = row.querySelector('output');
    inp.addEventListener('input', () => {
      params[s.k] = +inp.value;
      out.textContent = inp.value;
      if (s.drop) document.querySelectorAll('[data-preset]').forEach((b) => b.classList.remove('on'));
      schedule();
    });
    inputs[s.k] = { inp, out };
    box.appendChild(row);
  });

  function setParam(k, v) {
    params[k] = v;
    inputs[k].inp.value = v;
    inputs[k].out.textContent = v;
  }

  document.querySelectorAll('[data-preset]').forEach((b) =>
    b.addEventListener('click', () => {
      const p = PRESETS[b.dataset.preset];
      Object.keys(p).forEach((k) => setParam(k, p[k]));
      document.querySelectorAll('[data-preset]').forEach((x) => x.classList.toggle('on', x === b));
      schedule();
    })
  );

  document.querySelectorAll('[data-src]').forEach((b) =>
    b.addEventListener('click', () => {
      state.source = b.dataset.src;
      document.querySelectorAll('[data-src]').forEach((x) => x.classList.toggle('on', x === b));
      $('procCtrls').hidden = state.source !== 'proc';
      $('maskCtrls').hidden = state.source !== 'mask';
      schedule();
    })
  );

  $('seed').addEventListener('change', () => { state.seed = (+$('seed').value) >>> 0; schedule(); });
  $('dice').addEventListener('click', () => {
    state.seed = (Math.random() * 1e9) >>> 0;
    $('seed').value = state.seed;
    schedule();
  });
  ['outSize', 'cropX', 'cropY'].forEach((id) => $(id).addEventListener('input', schedule));

  // ---------- 图片加载 ----------
  function loadImage(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = rej;
      img.src = url;
    });
  }

  function useImage(img, label, credit) {
    state.img = img;
    state.cache = {};
    $('dropText').textContent = `${label}  (${img.naturalWidth}×${img.naturalHeight})`;
    $('empty').style.display = 'none';
    $('preview').style.display = 'block';
    $('credit').innerHTML = credit || '';
    ['exportBtn', 'exportJpg', 'exportMask'].forEach((id) => ($(id).disabled = false));
    schedule(0);
  }

  async function setMainImage(file) {
    if (!file || !file.type.startsWith('image/')) return;
    document.querySelectorAll('.gallery .on').forEach((x) => x.classList.remove('on'));
    useImage(await loadImage(file), file.name, '');
  }

  // ---------- 示例图库 ----------
  // file:// 直接打开时，浏览器禁止读取本地图片像素，示例图需要通过本地服务器访问
  function canReadPixels(img) {
    try {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0, 1, 1);
      x.getImageData(0, 0, 1, 1);
      return true;
    } catch (e) {
      return false;
    }
  }

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function loadSample(s, el) {
    status(`正在加载示例：${s.name}…`);
    const img = new Image();
    img.onload = () => {
      if (!canReadPixels(img)) {
        status('示例图需要通过本地服务器打开：在项目目录运行 ./start.sh（或 python3 -m http.server），再访问 http://localhost:8080');
        return;
      }
      document.querySelectorAll('.gallery button').forEach((x) => x.classList.toggle('on', x === el));
      if (s.preset && PRESETS[s.preset]) {
        const b = document.querySelector(`[data-preset="${s.preset}"]`);
        if (b) b.click();
      }
      useImage(img, s.name,
        `${esc(s.name)} · 摄影 ${esc(s.author)} · <a href="${esc(s.source)}" target="_blank" rel="noopener">${esc(s.license)}</a>`);
    };
    img.onerror = () => status('示例图加载失败：' + s.file);
    img.src = s.file;
  }

  const samples = window.RAIN_SAMPLES || [];
  const gal = $('gallery');
  samples.forEach((s) => {
    const b = document.createElement('button');
    b.title = s.name;
    b.innerHTML = `<img src="${esc(s.thumb)}" alt="" loading="lazy"><span>${esc(s.name)}</span>`;
    b.addEventListener('click', () => loadSample(s, b));
    gal.appendChild(b);
  });
  if (!samples.length) gal.parentElement.hidden = true;

  $('fileInput').addEventListener('change', (e) => setMainImage(e.target.files[0]));
  $('maskInput').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    state.maskImg = await loadImage(f);
    state.maskId = (state.maskId || 0) + 1;
    $('maskName').textContent = f.name;
    schedule(0);
  });
  const dz = $('dropZone');
  ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((t) => document.addEventListener(t, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
  document.addEventListener('drop', (e) => setMainImage(e.dataTransfer.files[0]));

  // ---------- 渲染管线（分阶段缓存，拖动滑块时只重算受影响的阶段） ----------
  function outputSize() {
    const v = $('outSize').value;
    const img = state.img;
    if (v === 'orig') {
      const k = Math.min(1, 6000 / Math.max(img.naturalWidth, img.naturalHeight));
      return [Math.round(img.naturalWidth * k), Math.round(img.naturalHeight * k)];
    }
    return v.split('x').map(Number);
  }

  function drawCover(img, w, h, fx, fy) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const k = Math.max(w / iw, h / ih);
    const dw = iw * k, dh = ih * k;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (w - dw) * fx, (h - dh) * fy, dw, dh);
    return ctx.getImageData(0, 0, w, h).data;
  }

  function cached(name, key, fn) {
    const c = state.cache[name];
    if (c && c.key === key) return c.val;
    const val = fn();
    state.cache[name] = { key, val };
    return val;
  }

  // scale: 预览时缩小；所有效果参数都相对于画面短边，所以预览与导出一致
  function build(maxDim, useCache) {
    let [W, H] = outputSize();
    const k = maxDim ? Math.min(1, maxDim / Math.max(W, H)) : 1;
    const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    const S = Math.min(w, h);
    const cx = +$('cropX').value, cy = +$('cropY').value;
    const run = useCache ? cached : (_n, _k, fn) => fn();

    const srcKey = [w, h, cx, cy].join('|');
    const sharp = run('sharp', srcKey, () => RG.rgbaToRgbF(drawCover(state.img, w, h, cx, cy)));
    const blurKey = srcKey + '|' + params.blur;
    const blurred = run('blur', blurKey, () =>
      RG.blurFloat(new Float32Array(sharp), w, h, 3, (params.blur * S) / 1000, 3)
    );

    let map;
    if (state.source === 'mask' && state.maskImg) {
      const mk = [w, h, state.maskId, params.size].join('|');
      map = run('drops', 'm|' + mk, () =>
        RG.dropsFromMask(drawCover(state.maskImg, w, h, 0.5, 0.5), w, h, { size: params.size })
      );
    } else {
      const dp = { seed: state.seed, density: params.density, size: params.size, sizeVar: params.sizeVar, cluster: params.cluster, trails: params.trails };
      const dk = [w, h, dp.seed, dp.density, dp.size, dp.sizeVar, dp.cluster, dp.trails].join('|');
      map = run('drops', 'p|' + dk, () => RG.generateDrops(w, h, dp));
    }
    return { w, h, sharp, blurred, map };
  }

  function renderTo(canvas, maxDim, useCache) {
    const { w, h, sharp, blurred, map } = build(maxDim, useCache);
    const px = RG.compose(sharp, blurred, map, params);
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
    return map;
  }

  let timer = 0;
  function schedule(delay) {
    if (!state.img) return;
    clearTimeout(timer);
    timer = setTimeout(renderPreview, delay == null ? 60 : delay);
  }

  function renderPreview() {
    const t0 = performance.now();
    document.body.classList.add('busy');
    requestAnimationFrame(() => {
      try {
        const maxDim = Math.min(1400, Math.ceil(Math.max(window.innerWidth, window.innerHeight) * (window.devicePixelRatio || 1) * 0.8));
        renderTo($('preview'), maxDim, true);
        const [W, H] = outputSize();
        status(`预览 ${$('preview').width}×${$('preview').height}，导出 ${W}×${H} · ${Math.round(performance.now() - t0)}ms`);
      } catch (err) {
        console.error(err);
        status('渲染出错：' + err.message);
      }
      document.body.classList.remove('busy');
    });
  }

  function status(t) { $('status').textContent = t; }

  // ---------- 导出 ----------
  function download(canvas, type, ext, quality) {
    canvas.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `rain-wallpaper-${state.seed}.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      status(`已导出 ${canvas.width}×${canvas.height}`);
    }, type, quality);
  }

  function exportFull(type, ext, q) {
    status('正在生成全尺寸壁纸，请稍候…');
    setTimeout(() => {
      try {
        const c = document.createElement('canvas');
        renderTo(c, 0, false);
        download(c, type, ext, q);
      } catch (err) {
        console.error(err);
        status('导出失败：' + err.message);
      }
    }, 30);
  }

  $('exportBtn').addEventListener('click', () => exportFull('image/png', 'png'));
  $('exportJpg').addEventListener('click', () => exportFull('image/jpeg', 'jpg', 0.93));
  $('exportMask').addEventListener('click', () => {
    status('正在生成雨滴蒙版…');
    setTimeout(() => {
      const { w, h, map } = build(0, false);
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').putImageData(new ImageData(RG.dropsToMask(map), w, h), 0, 0);
      download(c, 'image/png', 'mask.png');
    }, 30);
  });

  // 打开页面即展示第一张示例（file:// 下会提示改用本地服务器）
  if (samples.length) loadSample(samples[0], gal.firstChild);

  // 测试/自动化用
  window.__rainApp = { setMainImage, params, state, renderTo };
})();
