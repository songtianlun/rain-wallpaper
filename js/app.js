(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);

  // ---------- 参数定义 ----------
  const SLIDERS = [
    { group: '雨滴' },
    { k: 'density', label: '密度', min: 0.1, max: 2.5, step: 0.05, v: 1, drop: true },
    { k: 'size', label: '大小', min: 0.4, max: 2.5, step: 0.05, v: 1, drop: true },
    { k: 'sizeVar', label: '大小层次', min: 0, max: 1, step: 0.05, v: 0.45, drop: true },
    { k: 'cluster', label: '聚散', min: 0, max: 1, step: 0.05, v: 0.6, drop: true },
    { k: 'trails', label: '水痕数量', min: 0, max: 60, step: 1, v: 8, drop: true },
    { group: '玻璃' },
    { k: 'blur', label: '背景虚化', min: 0, max: 30, step: 0.5, v: 5 },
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
    drizzle: { density: 1.5, size: 0.75, sizeVar: 0.2, cluster: 0.45, trails: 3 },
    shower: { density: 1, size: 1, sizeVar: 0.45, cluster: 0.6, trails: 8 },
    storm: { density: 1.8, size: 1.2, sizeVar: 0.75, cluster: 0.35, trails: 28 },
    sparse: { density: 0.45, size: 1.15, sizeVar: 0.6, cluster: 0.85, trails: 4 },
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
  const GROUP_TAB = { '雨滴': 'drops', '玻璃': 'glass', '色调': 'tone' };
  let groupEl = box;
  SLIDERS.forEach((s) => {
    if (s.group) {
      groupEl = document.createElement('div');
      groupEl.className = 'slider-group';
      groupEl.dataset.tab = GROUP_TAB[s.group];
      groupEl.innerHTML = `<h2>${s.group}</h2>`;
      box.appendChild(groupEl);
      return;
    }
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<span>${s.label}</span><input type="range" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.v}"><output>${s.v}</output>`;
    const inp = row.querySelector('input'), out = row.querySelector('output');
    inp.addEventListener('input', () => {
      params[s.k] = +inp.value;
      out.textContent = inp.value;
      if (s.drop) {
        document.querySelectorAll('[data-preset]').forEach((b) => b.classList.remove('on'));
        schedule();
      } else scheduleFast();
    });
    inputs[s.k] = { inp, out };
    groupEl.appendChild(row);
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

  // ---------- 移动端 ----------
  const isMobile = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900;
  // 底部工具栏 + 上滑参数面板（窄屏）
  const narrow = matchMedia('(max-width: 760px)');
  const panel = $('panel');
  const sheetOpen = () => panel.classList.contains('open');
  function setSheet(tab) {
    const open = !!tab;
    if (tab) panel.dataset.active = tab;
    panel.classList.toggle('open', open);
    document.querySelectorAll('#toolbar [data-sheet]').forEach((b) => b.classList.toggle('on', open && b.dataset.sheet === tab));
    if (open) document.querySelector('.panel-body').scrollTop = 0;
    fitPreview();
  }
  document.querySelectorAll('#toolbar [data-sheet]').forEach((b) =>
    b.addEventListener('click', () => setSheet(sheetOpen() && panel.dataset.active === b.dataset.sheet ? null : b.dataset.sheet))
  );
  $('diceBar').addEventListener('click', () => $('dice').click());
  $('saveBar').addEventListener('click', () => { setSheet(null); $('exportBtn').click(); });

  // 面板打开时，把效果图（仅 CSS 变换，无需重新渲染）缩放到面板上方的可见区域
  function fitPreview() {
    const cv = $('preview');
    if (!narrow.matches || !sheetOpen() || !cv.offsetHeight) { cv.style.transform = ''; return; }
    const st = $('stage'), cs = getComputedStyle(st);
    const top = parseFloat(cs.paddingTop);
    const sheetTop = panel.offsetTop - 8; // offsetTop 不受 transform 影响
    const avail = Math.max(60, sheetTop - top);
    const h = cv.offsetHeight;
    const s = Math.min(1, avail / h);
    const cur = cv.offsetTop + h / 2;
    const target = top + avail / 2;
    cv.style.transform = `translateY(${(target - cur).toFixed(1)}px) scale(${s.toFixed(4)})`;
  }
  narrow.addEventListener && narrow.addEventListener('change', () => setSheet(null));

  // 「本机屏幕」尺寸：手机上默认选中，直接生成适配本机的壁纸
  (function addScreenSize() {
    const dpr = window.devicePixelRatio || 1;
    let w = Math.round(screen.width * dpr), h = Math.round(screen.height * dpr);
    if (isMobile && w > h) [w, h] = [h, w];
    if (w < 320 || h < 320) return;
    const opt = document.createElement('option');
    opt.value = `${w}x${h}`;
    opt.textContent = `本机屏幕 ${w}×${h}`;
    $('outSize').insertBefore(opt, $('outSize').options[1]);
    if (isMobile) $('outSize').value = opt.value;
  })();

  $('seed').addEventListener('change', () => { state.seed = (+$('seed').value) >>> 0; schedule(); });
  $('diceFloat').addEventListener('click', () => $('dice').click());
  $('dice').addEventListener('click', () => {
    state.seed = (Math.random() * 1e9) >>> 0;
    $('seed').value = state.seed;
    schedule();
  });
  $('outSize').addEventListener('input', () => schedule(0));
  ['cropX', 'cropY'].forEach((id) => $(id).addEventListener('input', () => scheduleFast()));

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
    lastMap = null;
    if (renderer) renderer.setImage(img);
    $('dropText').textContent = `${label}  (${img.naturalWidth}×${img.naturalHeight})`;
    $('empty').style.display = 'none';
    $('preview').style.display = 'block';
    document.body.classList.add('has-img');
    $('credit').innerHTML = credit || '';
    ['exportBtn', 'exportJpg', 'exportMask', 'saveBar'].forEach((id) => ($(id).disabled = false));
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
        status('示例图需要通过本地服务器打开：在项目目录运行 ./start.sh（或 python3 -m http.server），再访问 http://localhost:8080', true);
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
    img.onerror = () => status('示例图加载失败：' + s.file, true);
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

  // ---------- 渲染管线 ----------
  // 雨滴列表与分辨率无关（短边=1）；预览按屏幕真实像素（含 DPR）栅格化，GPU 合成
  let renderer = null;
  try {
    renderer = new RainRenderer($('preview'));
  } catch (err) {
    console.error(err);
    $('empty').textContent = '当前浏览器不支持 WebGL2，无法渲染（请使用新版 Chrome / Edge / Safari / Firefox）';
  }

  function outputSize() {
    const v = $('outSize').value;
    const img = state.img;
    if (v === 'orig') {
      const k = Math.min(1, 6000 / Math.max(img.naturalWidth, img.naturalHeight));
      return [Math.round(img.naturalWidth * k), Math.round(img.naturalHeight * k)];
    }
    return v.split('x').map(Number);
  }

  function drawCoverPixels(img, w, h, fx, fy) {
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

  function dropParams() {
    return { seed: state.seed, density: params.density, size: params.size, sizeVar: params.sizeVar, cluster: params.cluster, trails: params.trails };
  }

  // 生成 w×h 的雨滴图（useCache=false 用于导出）
  function buildMap(W, H, w, h, useCache) {
    const run = useCache ? cached : (_n, _k, fn) => fn();
    if (state.source === 'mask' && state.maskImg) {
      return run('map', ['m', w, h, state.maskId, params.size].join('|'), () =>
        RainDrops.maskToMap(drawCoverPixels(state.maskImg, w, h, 0.5, 0.5), w, h, params.size));
    }
    const S = Math.min(W, H);
    const dp = dropParams();
    const lk = [W / S, H / S, dp.seed, dp.density, dp.size, dp.sizeVar, dp.cluster, dp.trails].join('|');
    const list = run('list', lk, () => RainDrops.generateDrops(W / S, H / S, dp));
    return run('map', ['p', w, h, lk].join('|'), () => RainDrops.rasterize(list, w, h));
  }

  // 预览尺寸：按舞台大小 × devicePixelRatio，4K 屏上接近原生分辨率
  function previewSize() {
    const [W, H] = outputSize();
    const dpr = window.devicePixelRatio || 1;
    const st = $('stage'), cs = getComputedStyle(st);
    const cw = Math.max(50, st.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    const ch = Math.max(50, st.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom));
    const k = Math.min(cw / W, ch / H, 1 / dpr);
    const cssW = W * k, cssH = H * k;
    // 手机 GPU/内存有限：预览像素上限 ~2.5MP（桌面 ~9MP，足够 4K 屏原生显示）
    const cap = isMobile ? 2.5e6 : 9e6;
    const r = Math.min(dpr, Math.sqrt(cap / (cssW * cssH)));
    return { W, H, cssW, cssH, w: Math.max(1, Math.round(cssW * r)), h: Math.max(1, Math.round(cssH * r)) };
  }

  let mapTimer = 0, frame = 0, lastMap = null;
  // 改雨滴参数/尺寸 → 重新栅格化（稍作防抖）；改玻璃/色调 → 仅 GPU 重绘（逐帧）
  function schedule(delay) {
    if (!state.img || !renderer) return;
    clearTimeout(mapTimer);
    mapTimer = setTimeout(renderPreview, delay == null ? 80 : delay);
  }
  function scheduleFast() {
    if (!state.img || !renderer || !lastMap) return schedule();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      renderer.render(params, +$('cropX').value, +$('cropY').value);
    });
  }

  function renderPreview() {
    const t0 = performance.now();
    try {
      const ps = previewSize();
      const cv = $('preview');
      cv.style.width = ps.cssW + 'px';
      cv.style.height = ps.cssH + 'px';
      const map = buildMap(ps.W, ps.H, ps.w, ps.h, true);
      if (map !== lastMap) { renderer.setMap(map); lastMap = map; }
      renderer.render(params, +$('cropX').value, +$('cropY').value);
      fitPreview();
      status(`预览 ${ps.w}×${ps.h}（屏幕原生像素），导出 ${ps.W}×${ps.H} · ${Math.round(performance.now() - t0)}ms`);
    } catch (err) {
      console.error(err);
      status('渲染出错：' + err.message, true);
    }
  }
  window.addEventListener('resize', () => schedule(150));

  // 拖动预览图调整裁切位置（鼠标 / 触摸通用）
  (function cropDrag() {
    const cv = $('preview');
    let drag = null;
    cv.addEventListener('pointerdown', (e) => {
      if (!state.img) return;
      try { cv.setPointerCapture(e.pointerId); } catch (_) {}
      cv.classList.add('dragging');
      drag = { x: e.clientX, y: e.clientY, cx: +$('cropX').value, cy: +$('cropY').value, moved: false };
    });
    cv.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 6) drag.moved = true;
      const [W, H] = outputSize();
      const iw = state.img.naturalWidth, ih = state.img.naturalHeight;
      const k = Math.max(W / iw, H / ih);
      const css = cv.getBoundingClientRect().width / W;      // 输出像素 → 屏幕像素
      const exX = (iw * k - W) * css, exY = (ih * k - H) * css; // 可平移的范围（屏幕像素）
      const cl = (v) => Math.min(1, Math.max(0, v));
      if (exX > 1) $('cropX').value = cl(drag.cx - (e.clientX - drag.x) / exX);
      if (exY > 1) $('cropY').value = cl(drag.cy - (e.clientY - drag.y) / exY);
      scheduleFast();
    });
    const end = () => { drag = null; cv.classList.remove('dragging'); };
    cv.addEventListener('pointerup', () => {
      if (drag && !drag.moved && sheetOpen()) setSheet(null); // 轻点效果图收起面板
      end();
    });
    cv.addEventListener('pointercancel', end);
  })();

  let toastTimer = 0;
  function status(t, important) {
    $('status').textContent = t;
    if (!isMobile || !important) return;
    let el = $('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; $('stage').appendChild(el); }
    el.textContent = t;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
  }

  // ---------- 导出 ----------
  let sheetUrl = null;
  function showSheet(blob, name) {
    if (sheetUrl) URL.revokeObjectURL(sheetUrl);
    sheetUrl = URL.createObjectURL(blob);
    $('sheetImg').src = sheetUrl;
    $('sheetDl').href = sheetUrl;
    $('sheetDl').download = name;
    const file = new File([blob], name, { type: blob.type });
    const canShare = navigator.canShare && navigator.canShare({ files: [file] });
    $('shareBtn').hidden = !canShare;
    $('shareBtn').onclick = () => navigator.share({ files: [file] }).catch(() => {});
    $('sheet').hidden = false;
  }
  $('sheetClose').addEventListener('click', () => { $('sheet').hidden = true; });
  $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) $('sheet').hidden = true; });

  function download(canvas, type, ext, quality, done) {
    canvas.toBlob((blob) => {
      if (!blob) { status('导出失败：图片过大，请换小一点的输出尺寸', true); if (done) done(); return; }
      const name = `rain-wallpaper-${state.seed}.${ext}`;
      if (isMobile) {
        // 手机上 <a download> 体验差：弹出结果页，可长按存相册或走系统分享
        showSheet(blob, name);
        status(`已生成 ${canvas.width}×${canvas.height}`);
        if (done) done();
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      status(`已导出 ${canvas.width}×${canvas.height}`);
      if (done) done();
    }, type, quality);
  }

  function renderFull() {
    const [W, H] = outputSize();
    const c = document.createElement('canvas');
    const r = new RainRenderer(c);
    r.setImage(state.img);
    r.setMap(buildMap(W, H, W, H, false));
    r.render(params, +$('cropX').value, +$('cropY').value);
    return { canvas: c, renderer: r };
  }

  function exportFull(type, ext, q) {
    status('正在生成全尺寸壁纸，请稍候…', true);
    setTimeout(() => {
      try {
        const { canvas, renderer: r } = renderFull();
        download(canvas, type, ext, q, () => r.dispose());
      } catch (err) {
        console.error(err);
        status('导出失败：' + err.message, true);
      }
    }, 30);
  }

  $('exportBtn').addEventListener('click', () => exportFull('image/png', 'png'));
  $('exportJpg').addEventListener('click', () => exportFull('image/jpeg', 'jpg', 0.95));
  $('exportMask').addEventListener('click', () => {
    status('正在生成雨滴蒙版…');
    setTimeout(() => {
      const [W, H] = outputSize();
      const M = buildMap(W, H, W, H, false);
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      c.getContext('2d').putImageData(new ImageData(RainDrops.mapToMask(M), W, H), 0, 0);
      download(c, 'image/png', 'mask.png');
    }, 30);
  });

  // 打开页面即展示第一张示例（file:// 下会提示改用本地服务器）
  if (samples.length) loadSample(samples[0], gal.firstChild);

  // 测试/自动化用
  window.__rainApp = { setMainImage, params, state, renderFull };
})();
