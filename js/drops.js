/*
 * 雨滴生成（CPU）
 *
 * 1. generateDrops()  —— 生成与分辨率无关的雨滴列表（单位：画面短边 = 1）
 *    同一个种子在预览和 4K 导出时布局完全一致。
 * 2. rasterize()      —— 把列表栅格化成像素图（解析法线，边缘亚像素抗锯齿）
 *       A: RGBA16F  (gx, gy, hn, rPx)   gx/gy = 高度场斜率, hn = 归一化高度(0..1), rPx = 水珠半径(像素)
 *       B: RG8      (alpha, clear)      alpha = 覆盖率, clear = 水痕擦拭(玻璃更清晰)
 * 3. maskToMap()      —— 用户上传蒙版（白=水珠）转成同样格式
 *
 * 尺寸以 4K（短边 2160px）为基准设计：
 *   大水珠 ≈ 22–36px 直径，中 ≈ 12–22px，小 ≈ 6–12px，细 ≈ 3–6px，雾珠 ≈ 1–3px
 */
(function (global) {
  'use strict';

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 平滑值噪声，输入为任意坐标 / 尺度
  function makeNoise(rng, cells) {
    const n = cells + 1;
    const g = new Float32Array(n * n);
    for (let i = 0; i < g.length; i++) g[i] = rng();
    return function (u, v) {
      const x = Math.min(Math.max(u, 0), 0.99999) * cells;
      const y = Math.min(Math.max(v, 0), 0.99999) * cells;
      const xi = x | 0, yi = y | 0;
      const fx = x - xi, fy = y - yi;
      const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const a = g[yi * n + xi], b = g[yi * n + xi + 1];
      const c = g[(yi + 1) * n + xi], d = g[(yi + 1) * n + xi + 1];
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
    };
  }

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  // float32 -> float16 bits
  const _f = new Float32Array(1), _u = new Uint32Array(_f.buffer);
  function toHalf(v) {
    _f[0] = v;
    const x = _u[0];
    const sign = (x >>> 16) & 0x8000;
    const e = ((x >>> 23) & 0xff) - 112;
    const m = x & 0x7fffff;
    if (e <= 0) {
      if (e < -10) return sign;
      return sign | (((m | 0x800000) >> (1 - e)) + 0x1000) >> 13;
    }
    if (e >= 31) return sign | 0x7c00;
    return sign | ((e << 10) + ((m + 0x1000) >> 13));
  }

  // r: 半径（短边=1）；n: 每单位面积（短边²）的数量
  const TIERS = [
    { n: 40, r0: 0.0052, r1: 0.0084, asp: [1.02, 1.26], wob: 0.06, big: true },
    { n: 260, r0: 0.0029, r1: 0.0052, asp: [0.98, 1.18], wob: 0.045, big: true },
    { n: 1700, r0: 0.0015, r1: 0.0029, asp: [0.95, 1.1], wob: 0.02 },
    { n: 7000, r0: 0.0007, r1: 0.0015, asp: [0.94, 1.06], wob: 0 },
    { n: 20000, r0: 0.00026, r1: 0.0007, asp: [0.95, 1.05], wob: 0, mist: true },
  ];

  /**
   * p: { seed, density, size, sizeVar, cluster, trails }
   * W,H: 画面宽高比（短边 = 1）
   * 返回 { W, H, drops: Float32Array[x,y,r,asp,wob,ph]*, clears: Float32Array[x,y,r]* }
   */
  function generateDrops(W, H, p) {
    const rng = mulberry32(p.seed);
    const area = W * H;
    const sizeK = p.size;
    const nLow = makeNoise(rng, 3), nMid = makeNoise(rng, 9), nHi = makeNoise(rng, 27);
    const nMist = makeNoise(rng, 14);

    const drops = [], clears = [], segs = [];
    // 空间哈希：避免重叠 / 查询水痕擦拭
    const cell = 0.03 * Math.max(1, sizeK);
    const gw = Math.ceil(W / cell) + 2, gh = Math.ceil(H / cell) + 2;
    const gridD = new Array(gw * gh), gridC = new Array(gw * gh);
    const key = (x, y) => (clamp(Math.floor(y / cell) + 1, 0, gh - 1)) * gw + clamp(Math.floor(x / cell) + 1, 0, gw - 1);
    const push = (grid, x, y, idx) => { const k = key(x, y); (grid[k] || (grid[k] = [])).push(idx); };

    function addDrop(x, y, r, asp, wob, ph) {
      const idx = drops.length;
      drops.push(x, y, r, asp, wob, ph);
      push(gridD, x, y, idx);
    }
    function addClear(x, y, r) {
      const idx = clears.length;
      clears.push(x, y, r);
      push(gridC, x, y, idx);
    }
    function near(x, y, fn) {
      const cx = Math.floor(x / cell) + 1, cy = Math.floor(y / cell) + 1;
      for (let j = cy - 1; j <= cy + 1; j++) {
        if (j < 0 || j >= gh) continue;
        for (let i = cx - 1; i <= cx + 1; i++) {
          if (i < 0 || i >= gw) continue;
          fn(j * gw + i);
        }
      }
    }
    function occupied(x, y, r) {
      let hit = false;
      near(x, y, (k) => {
        const list = gridD[k];
        if (!list || hit) return;
        for (const idx of list) {
          const dx = x - drops[idx], dy = (y - drops[idx + 1]) / drops[idx + 3];
          const rr = drops[idx + 2] + r * 0.6;
          if (dx * dx + dy * dy < rr * rr) { hit = true; return; }
        }
      });
      return hit;
    }
    function clearAt(x, y) {
      let v = 0;
      near(x, y, (k) => {
        const list = gridC[k];
        if (!list) return;
        for (const idx of list) {
          const dx = x - clears[idx], dy = y - clears[idx + 1], r = clears[idx + 2];
          const d2 = (dx * dx + dy * dy) / (r * r);
          if (d2 < 1) v = Math.max(v, 1 - d2);
        }
      });
      return v;
    }

    const densityAt = (u, v) => {
      const n = 0.55 * nLow(u, v) + 0.3 * nMid(u, v) + 0.15 * nHi(u, v);
      const shaped = Math.pow(smooth(0.18, 0.82, n), 1.3);
      return 1 - p.cluster + p.cluster * shaped * 1.6;
    };

    // ---- 1. 下滑水痕 ----
    const trailCount = Math.round(p.trails * W * H);
    for (let t = 0; t < trailCount; t++) {
      const x0 = rng() * W;
      const yStart = (rng() * 0.9 - 0.15) * H;
      const len = H * (0.1 + Math.pow(rng(), 0.7) * 0.55);
      const yEnd = Math.min(H * 1.05, yStart + len);
      const rHead = (0.0032 + rng() * 0.0032) * sizeK;
      const step = rHead * 0.45;
      const ph = rng() * 100, freq = 6 + rng() * 18;
      const amp = rHead * (0.5 + rng() * 2.2);
      let drift = 0, driftV = (rng() - 0.5) * 0.08;
      const total = yEnd - yStart;
      let x = x0, prev = null;
      for (let y = yStart; y < yEnd; y += step) {
        const prog = (y - yStart) / total;
        driftV = clamp(driftV + (rng() - 0.5) * 0.02, -0.15, 0.15);
        drift += driftV * step;
        x = x0 + drift + Math.sin(y * freq + ph) * amp * (0.4 + prog * 0.6);
        addClear(x, y, rHead * (1.1 + 0.5 * prog));
        // 水痕本身：连续的细水柱，越往上越细，偶尔断开
        const brk = nHi(clamp((x / W) * 1.7 + t * 0.13, 0, 1), clamp((y / H) * 2.3, 0, 1));
        const on = brk > 0.3 || prog > 0.8;
        const rt = rHead * (0.14 + 0.3 * prog) * (0.8 + 0.4 * brk);
        if (on && prev) segs.push(prev[0], prev[1], prev[2], x, y, rt);
        prev = on ? [x, y, rt] : null;
        if (rng() < 0.05 * (1 - prog * 0.5)) {
          const off = (rng() < 0.5 ? -1 : 1) * rHead * (0.6 + rng() * 1.2);
          addDrop(x + off, y, rHead * (0.15 + rng() * 0.28), 1.05, 0, 0);
        }
      }
      if (prev) segs.push(prev[0], prev[1], prev[2], x, yEnd, prev[2]);
      addDrop(x, yEnd, rHead * (1.05 + rng() * 0.3), 1.15 + rng() * 0.18, 0.035, rng() * 6);
    }

    // ---- 2. 静态水珠：从大到小 ----
    for (const tier of TIERS) {
      const k = tier.big ? 1 + p.sizeVar * 1.2 : tier.mist ? 1 - p.sizeVar * 0.3 : 1 - p.sizeVar * 0.35;
      const count = Math.round(tier.n * p.density * area * k);
      let placed = 0, tries = 0;
      while (placed < count && tries < count * 5) {
        tries++;
        const x = rng() * W, y = rng() * H;
        const u = x / W, v = y / H;
        let dens = densityAt(u, v);
        if (tier.mist) dens *= 0.4 + 0.9 * nMist(u, v); // 雾珠自带一层更细的疏密
        if (rng() > dens * 0.72) continue;
        const rr = tier.r0 + (tier.r1 - tier.r0) * Math.pow(rng(), 1.7);
        const r = rr * sizeK;
        if (clearAt(x, y) > 0.12 && rng() > 0.04) continue;
        if (occupied(x, y, r)) continue;
        const asp = tier.asp[0] + (tier.asp[1] - tier.asp[0]) * rng();
        const wob = tier.wob * (0.4 + rng() * 0.8);
        addDrop(x, y, r, asp, wob, rng() * 6.283);
        placed++;
      }
    }

    return { W, H, drops: new Float32Array(drops), clears: new Float32Array(clears), segs: new Float32Array(segs) };
  }

  function newMap(w, h) {
    return {
      w, h,
      Hm: new Float32Array(w * h),     // 绝对高度（仅用于取最高的水珠）
      A: new Uint16Array(w * h * 4),   // half float
      B: new Uint8Array(w * h * 2),
    };
  }

  function splatDrop(M, cx, cy, r, asp, wob, ph, op) {
    const { w, h, Hm, A, B } = M;
    const rx = r, ry = r * asp;
    const ext = 1 + wob * 1.7;
    const x0 = Math.max(0, Math.floor(cx - rx * ext - 1));
    const x1 = Math.min(w - 1, Math.ceil(cx + rx * ext + 1));
    const y0 = Math.max(0, Math.floor(cy - ry * ext * 1.06 - 1));
    const y1 = Math.min(h - 1, Math.ceil(cy + ry * ext * 1.2 + 1));
    const hR = toHalf(r);
    for (let y = y0; y <= y1; y++) {
      let dy = (y + 0.5 - cy) / ry;
      const ky = dy > 0 ? 0.87 : 1.05; // 重心偏下
      dy *= ky;
      for (let x = x0; x <= x1; x++) {
        const dx = (x + 0.5 - cx) / rx;
        let d2 = dx * dx + dy * dy;
        if (d2 > ext * ext) continue;
        let kk = 1;
        if (wob > 0) {
          const th = Math.atan2(dy, dx);
          kk = 1 + wob * Math.sin(3 * th + ph) + wob * 0.6 * Math.sin(5 * th + ph * 1.7);
          d2 /= kk * kk;
        }
        if (d2 >= 1) continue;
        const s = Math.sqrt(1 - d2);
        const i = y * w + x;
        const habs = r * s;
        if (habs <= Hm[i]) continue;
        Hm[i] = habs;
        const inv = 1 / (Math.max(s, 0.05) * kk * kk);
        const gx = -dx * inv;
        const gy = -dy * ky * inv / asp;
        const a = Math.min(1, (1 - Math.sqrt(d2)) * r * kk + 0.5) * op;
        const o = i * 4;
        A[o] = toHalf(gx); A[o + 1] = toHalf(gy); A[o + 2] = toHalf(s); A[o + 3] = hR;
        B[i * 2] = Math.round(a * 255);
      }
    }
  }

  // 水痕：圆台形胶囊（a→b，半径 ra→rb），横截面为半圆柱
  function splatSeg(M, ax, ay, ra, bx, by, rb) {
    const { w, h, Hm, A, B } = M;
    const rmax = Math.max(ra, rb);
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - rmax - 1)), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + rmax + 1));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - rmax - 1)), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + rmax + 1));
    const abx = bx - ax, aby = by - ay, L2 = abx * abx + aby * aby || 1e-6;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - ax, py = y + 0.5 - ay;
        const t = clamp((px * abx + py * aby) / L2, 0, 1);
        const dx = px - abx * t, dy = py - aby * t;
        const rr = ra + (rb - ra) * t;
        const d2 = (dx * dx + dy * dy) / (rr * rr);
        if (d2 >= 1) continue;
        const sq = Math.sqrt(1 - d2);
        const i = y * w + x;
        const habs = rr * sq;
        if (habs <= Hm[i]) continue;
        Hm[i] = habs;
        const inv = 1 / (Math.max(sq, 0.05) * rr);
        const o = i * 4;
        A[o] = toHalf(-dx * inv); A[o + 1] = toHalf(-dy * inv); A[o + 2] = toHalf(sq); A[o + 3] = toHalf(rr);
        B[i * 2] = Math.round(Math.min(1, (1 - Math.sqrt(d2)) * rr + 0.5) * 255);
      }
    }
  }

  function splatClear(M, cx, cy, r) {
    const { w, h, B } = M;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d2 = ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2) / r2;
        if (d2 >= 1) continue;
        const v = Math.round((1 - d2) * (1 - d2 * 0.5) * 0.5 * 255);
        const j = (y * w + x) * 2 + 1;
        if (v > B[j]) B[j] = v;
      }
    }
  }

  // 栅格化到 w×h 像素
  function rasterize(list, w, h) {
    const M = newMap(w, h);
    const S = Math.min(w, h);
    const sx = w / list.W, sy = h / list.H; // == S
    const { drops, clears } = list;
    for (let i = 0; i < clears.length; i += 3) {
      splatClear(M, clears[i] * sx, clears[i + 1] * sy, Math.max(1.5, clears[i + 2] * S));
    }
    const { segs } = list;
    for (let i = 0; i < segs.length; i += 6) {
      splatSeg(M, segs[i] * sx, segs[i + 1] * sy, Math.max(0.6, segs[i + 2] * S),
        segs[i + 3] * sx, segs[i + 4] * sy, Math.max(0.6, segs[i + 5] * S));
    }
    const MIN_R = 0.75;
    for (let i = 0; i < drops.length; i += 6) {
      let r = drops[i + 2] * S, op = 1;
      if (r < MIN_R) { op = (r / MIN_R) * (r / MIN_R); r = MIN_R; } // 亚像素水珠：缩小 → 变淡
      if (op < 0.04) continue;
      splatDrop(M, drops[i] * sx, drops[i + 1] * sy, r, drops[i + 3], r > 2.5 ? drops[i + 4] : 0, drops[i + 5], op);
    }
    M.Hm = null;
    return M;
  }

  // 单通道盒式模糊
  function blur1(arr, w, h, r, passes) {
    r = Math.round(r);
    if (r < 1) return arr;
    const tmp = new Float32Array(arr.length);
    const inv = 1 / (2 * r + 1);
    for (let p = 0; p < passes; p++) {
      for (let y = 0; y < h; y++) {
        const o = y * w;
        let acc = 0;
        for (let k = -r; k <= r; k++) acc += arr[o + clamp(k, 0, w - 1)];
        for (let x = 0; x < w; x++) {
          tmp[o + x] = acc * inv;
          acc += arr[o + Math.min(w - 1, x + r + 1)] - arr[o + Math.max(0, x - r)];
        }
      }
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = -r; k <= r; k++) acc += tmp[clamp(k, 0, h - 1) * w + x];
        for (let y = 0; y < h; y++) {
          arr[y * w + x] = acc * inv;
          acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
        }
      }
    }
    return arr;
  }

  // 用户蒙版 → map
  function maskToMap(rgba, w, h, size) {
    const S = Math.min(w, h), n = w * h;
    const g = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      g[i] = ((0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]) / 255) * (rgba[j + 3] / 255);
    }
    blur1(g, w, h, Math.max(1, S * 0.0008), 2);
    const Rm = S * 0.006 * size;
    const M = newMap(w, h);
    const hR = toHalf(Rm);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const v = g[i];
        if (v < 0.02) continue;
        const hn = Math.sqrt(v);
        const hl = Math.sqrt(g[i - (x > 0 ? 1 : 0)]), hr = Math.sqrt(g[i + (x < w - 1 ? 1 : 0)]);
        const hu = Math.sqrt(g[i - (y > 0 ? w : 0)]), hd = Math.sqrt(g[i + (y < h - 1 ? w : 0)]);
        const o = i * 4;
        M.A[o] = toHalf(((hr - hl) * 0.5 * Rm));
        M.A[o + 1] = toHalf(((hd - hu) * 0.5 * Rm));
        M.A[o + 2] = toHalf(hn);
        M.A[o + 3] = hR;
        M.B[i * 2] = Math.round(smooth(0.02, 0.1, v) * 255);
      }
    }
    M.Hm = null;
    return M;
  }

  // half -> float（导出蒙版用）
  function fromHalf(hb) {
    const s = hb & 0x8000 ? -1 : 1, e = (hb >> 10) & 0x1f, m = hb & 0x3ff;
    if (e === 0) return s * m * 5.960464477539063e-8;
    if (e === 31) return m ? NaN : s * Infinity;
    return s * (1 + m / 1024) * Math.pow(2, e - 15);
  }

  // map → 灰度蒙版 RGBA（白=水珠）
  function mapToMask(M) {
    const { w, h, A, B } = M;
    const out = new Uint8ClampedArray(w * h * 4);
    for (let i = 0, j = 0; i < w * h; i++, j += 4) {
      const a = B[i * 2] / 255;
      const hn = a > 0 ? fromHalf(A[i * 4 + 2]) : 0;
      out[j] = out[j + 1] = out[j + 2] = hn * hn * a * 255;
      out[j + 3] = 255;
    }
    return out;
  }

  global.RainDrops = { generateDrops, rasterize, maskToMap, mapToMask };
})(typeof window !== 'undefined' ? window : globalThis);
