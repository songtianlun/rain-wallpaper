/*
 * RainGlass —— 雨滴玻璃效果引擎（纯 CPU，无依赖）
 *
 * 管线：
 *   1. 生成雨滴「高度图」H（每个像素是玻璃上水层的厚度，单位：像素）以及半径图 R
 *      —— 程序化随机生成（聚簇噪声 + 幂律尺寸 + 下滑水痕），或由用户上传的蒙版转换
 *   2. 背景 = 模糊(原图) 与 原图 按「擦拭图」C 混合（水痕划过的地方玻璃更清晰）
 *   3. 每个雨滴像素按高度图法线做折射（倒像 + 缩小视野），叠加暗边、高光、焦散、投影
 *   4. 整体调色（去饱和 / 冷调 / 雾气 / 暗角）
 */
(function (global) {
  'use strict';

  // ---------- 工具 ----------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 平滑值噪声，u,v ∈ [0,1]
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

  // ---------- 模糊（多通道 Float32，滑动窗口盒式模糊 ×3 ≈ 高斯） ----------
  function blurPass(src, dst, w, h, ch, r, horizontal) {
    const inv = 1 / (2 * r + 1);
    const outer = horizontal ? h : w;
    const len = horizontal ? w : h;
    const step = horizontal ? ch : w * ch;
    const acc = new Float32Array(ch);
    for (let o = 0; o < outer; o++) {
      const base = horizontal ? o * w * ch : o * ch;
      acc.fill(0);
      for (let k = -r; k <= r; k++) {
        const p = base + clamp(k, 0, len - 1) * step;
        for (let c = 0; c < ch; c++) acc[c] += src[p + c];
      }
      for (let i = 0; i < len; i++) {
        const p = base + i * step;
        for (let c = 0; c < ch; c++) dst[p + c] = acc[c] * inv;
        const pa = base + Math.min(len - 1, i + r + 1) * step;
        const pr = base + Math.max(0, i - r) * step;
        for (let c = 0; c < ch; c++) acc[c] += src[pa + c] - src[pr + c];
      }
    }
  }

  function blurFloat(arr, w, h, ch, radius, passes) {
    const r = Math.round(radius);
    if (r < 1) return arr;
    passes = passes || 3;
    const tmp = new Float32Array(arr.length);
    for (let p = 0; p < passes; p++) {
      blurPass(arr, tmp, w, h, ch, r, true);
      blurPass(tmp, arr, w, h, ch, r, false);
    }
    return arr;
  }

  function rgbaToRgbF(data) {
    const n = data.length >> 2;
    const out = new Float32Array(n * 3);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      out[i * 3] = data[j];
      out[i * 3 + 1] = data[j + 1];
      out[i * 3 + 2] = data[j + 2];
    }
    return out;
  }

  // ---------- 雨滴 splat ----------
  // 椭圆 + 下沉的水滴形 + 边缘轻微不规则；高度 = r*sqrt(1-d²)（球冠）
  function splatDrop(map, cx, cy, r, aspect, wob, phase) {
    const { H, R, w, h } = map;
    const rx = r, ry = r * aspect;
    const ext = 1 + wob * 1.6 + 0.2;
    const x0 = Math.max(0, Math.floor(cx - rx * ext - 1));
    const x1 = Math.min(w - 1, Math.ceil(cx + rx * ext + 1));
    const y0 = Math.max(0, Math.floor(cy - ry * ext - 1));
    const y1 = Math.min(h - 1, Math.ceil(cy + ry * ext * 1.15 + 1));
    for (let y = y0; y <= y1; y++) {
      let dy = (y + 0.5 - cy) / ry;
      dy = dy > 0 ? dy * 0.87 : dy * 1.05; // 重心偏下
      for (let x = x0; x <= x1; x++) {
        const dx = (x + 0.5 - cx) / rx;
        let d2 = dx * dx + dy * dy;
        if (d2 > ext * ext) continue;
        if (wob > 0) {
          const th = Math.atan2(dy, dx);
          const k = 1 + wob * Math.sin(3 * th + phase) + wob * 0.6 * Math.sin(5 * th + phase * 1.7);
          d2 /= k * k;
        }
        if (d2 >= 1) continue;
        const hh = r * Math.sqrt(1 - d2);
        const i = y * w + x;
        if (hh > H[i]) {
          H[i] = hh;
          R[i] = r;
        }
      }
    }
  }

  function splatClear(map, cx, cy, r) {
    const { C, w, h } = map;
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(w - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(h - 1, Math.ceil(cy + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d2 = ((x - cx) * (x - cx) + (y - cy) * (y - cy)) / r2;
        if (d2 >= 1) continue;
        const v = 1 - d2;
        const i = y * w + x;
        if (v > C[i]) C[i] = v;
      }
    }
  }

  /**
   * 程序化生成雨滴
   * p: { seed, density, size, trails, cluster, sizeVar }
   */
  function generateDrops(w, h, p) {
    const rng = mulberry32(p.seed);
    const S = Math.min(w, h);
    const areaF = (w * h) / (S * S);
    const map = {
      w, h,
      H: new Float32Array(w * h),
      R: new Float32Array(w * h),
      C: new Float32Array(w * h), // 擦拭（清晰）图
    };
    const nLow = makeNoise(rng, 3);
    const nMid = makeNoise(rng, 9);
    const nHi = makeNoise(rng, 23);
    const sizeK = p.size;
    const minR = 0.9;

    // 聚簇密度：cluster=0 均匀，cluster=1 强烈成团、留白
    const densityAt = (u, v) => {
      const n = 0.55 * nLow(u, v) + 0.3 * nMid(u, v) + 0.15 * nHi(u, v);
      const shaped = Math.pow(smooth(0.18, 0.82, n), 1.3);
      return 1 - p.cluster + p.cluster * shaped * 1.6;
    };

    // ---- 1. 下滑水痕（最先生成，后续的小水珠会避开水痕轨迹） ----
    const trailCount = Math.round(p.trails * areaF);
    for (let t = 0; t < trailCount; t++) {
      const x0 = rng() * w;
      const yStart = (rng() * 0.9 - 0.15) * h;
      const len = h * (0.12 + Math.pow(rng(), 0.7) * 0.55);
      const yEnd = Math.min(h * 1.05, yStart + len);
      const rHead = Math.max(minR * 2, S * (0.006 + rng() * 0.008) * sizeK);
      const step = Math.max(0.5, rHead * 0.22);
      const ph = rng() * 100, freq = 0.004 + rng() * 0.01;
      const amp = rHead * (0.6 + rng() * 2.5);
      let drift = 0, driftV = (rng() - 0.5) * 0.08;
      const total = yEnd - yStart;
      let x = x0;
      for (let y = yStart; y < yEnd; y += step) {
        const prog = (y - yStart) / total; // 0=顶部(旧) 1=底部(水头)
        driftV += (rng() - 0.5) * 0.02;
        driftV = clamp(driftV, -0.15, 0.15);
        drift += driftV * step;
        x = x0 + drift + Math.sin(y * freq + ph) * amp * (0.4 + prog * 0.6);
        splatClear(map, x, y, rHead * (1.3 + 0.6 * prog));
        // 水痕本身：越靠上越细，偶尔断开
        const brk = nHi((x / w) * 1.7 + t * 0.13, (y / h) * 2.3);
        if (brk > 0.3 || prog > 0.8) {
          const rt = rHead * (0.18 + 0.32 * prog) * (0.75 + 0.5 * brk);
          if (rt >= minR * 0.7) splatDrop(map, x, y, Math.max(rt, minR), 1, 0, 0);
        }
        // 残留的小水珠
        if (rng() < 0.035 * (1 - prog * 0.5)) {
          const off = (rng() - 0.5) * rHead * 2.2;
          splatDrop(map, x + off, y, Math.max(minR, rHead * (0.2 + rng() * 0.35)), 1.05, 0, 0);
        }
      }
      // 水头：饱满的水滴
      splatDrop(map, x, yEnd, rHead * (1.05 + rng() * 0.3), 1.15 + rng() * 0.2, 0.04, rng() * 6);
    }

    // ---- 2. 静态水珠：从大到小，幂律分布 ----
    const tiers = [
      { n: 26, r0: 0.010, r1: 0.020, asp: [1.0, 1.3], wob: 0.07 },
      { n: 150, r0: 0.0055, r1: 0.010, asp: [0.95, 1.22], wob: 0.05 },
      { n: 700, r0: 0.0028, r1: 0.0055, asp: [0.92, 1.12], wob: 0.025 },
      { n: 2600, r0: 0.0011, r1: 0.0028, asp: [0.9, 1.1], wob: 0 },
    ];
    for (const tier of tiers) {
      // sizeVar 越大，大水珠越多、小水珠越少（画面更有层次）
      const k = tier.r0 >= 0.0055 ? 1 + p.sizeVar : 1 - p.sizeVar * 0.4;
      const count = Math.round(tier.n * p.density * areaF * k);
      let placed = 0, tries = 0;
      while (placed < count && tries < count * 6) {
        tries++;
        const x = rng() * w, y = rng() * h;
        const u = x / w, v = y / h;
        if (rng() > densityAt(u, v) * 0.75) continue;
        const ci = (y | 0) * w + (x | 0);
        // 水痕划过处玻璃是干净的，仅极少量残留
        if (map.C[ci] > 0.15 && rng() > 0.05) continue;
        // 避免与已有水珠重叠（大水珠吞并小水珠）
        if (map.H[ci] > 0) continue;
        const rr = tier.r0 + (tier.r1 - tier.r0) * Math.pow(rng(), 1.8);
        const r = Math.max(minR, S * rr * sizeK);
        const asp = tier.asp[0] + (tier.asp[1] - tier.asp[0]) * rng();
        const wob = r > 3 ? tier.wob * (0.4 + rng() * 0.8) : 0;
        splatDrop(map, x, y, r, asp, wob, rng() * 6.28);
        placed++;
      }
    }

    blurFloat(map.C, w, h, 1, S * 0.004, 2);
    return map;
  }

  /**
   * 由用户蒙版（白=水珠，黑=无）生成高度图
   * maskData: 与输出同尺寸的 RGBA Uint8ClampedArray
   */
  function dropsFromMask(maskData, w, h, p) {
    const S = Math.min(w, h);
    const n = w * h;
    const g = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const lum = (0.299 * maskData[j] + 0.587 * maskData[j + 1] + 0.114 * maskData[j + 2]) / 255;
      g[i] = lum * (maskData[j + 3] / 255);
    }
    blurFloat(g, w, h, 1, Math.max(1, S * 0.0012), 2);
    const Rm = S * 0.012 * p.size;
    const H = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = g[i] < 0.04 ? 0 : g[i];
      // 灰度 → 球冠形高度
      H[i] = v > 0 ? Rm * Math.sqrt(v) : 0;
      R[i] = Rm;
    }
    return { w, h, H, R, C: new Float32Array(n) };
  }

  // 高度图导出为灰度蒙版（白=水珠）
  function dropsToMask(map) {
    const { w, h, H, R } = map;
    const out = new Uint8ClampedArray(w * h * 4);
    for (let i = 0, j = 0; i < w * h; i++, j += 4) {
      const v = H[i] > 0 ? Math.round(Math.pow(H[i] / R[i], 2) * 255) : 0;
      out[j] = out[j + 1] = out[j + 2] = v;
      out[j + 3] = 255;
    }
    return out;
  }

  /**
   * 合成
   * sharp:   原图 Float32 RGB
   * blurred: 模糊后 Float32 RGB
   * map:     雨滴数据
   * p: { refraction, clarity, rim, highlight, shadow, fog, desat, cool, vignette, brightness, contrast }
   */
  function compose(sharp, blurred, map, p) {
    const { w, h, H, R, C } = map;
    const S = Math.min(w, h);
    const out = new Uint8ClampedArray(w * h * 4);

    // 光照
    let Lx = -0.45, Ly = -0.75, Lz = 1;
    let ln = Math.hypot(Lx, Ly, Lz); Lx /= ln; Ly /= ln; Lz /= ln;
    let Hx = Lx, Hy = Ly, Hz = Lz + 1;
    ln = Math.hypot(Hx, Hy, Hz); Hx /= ln; Hy /= ln; Hz /= ln;
    let Cx = 0.15, Cy = 0.8, Cz = 0.55;
    ln = Math.hypot(Cx, Cy, Cz); Cx /= ln; Cy /= ln; Cz /= ln;

    const shX = Math.round(S * 0.0012) + 1, shY = Math.round(S * 0.0022) + 1;
    const maxSlope = 2.4;
    const refr = p.refraction;
    const fogCol = [196, 202, 212];
    const fogA = p.fog * 0.35;
    const desat = p.desat, cool = p.cool, vig = p.vignette;
    const bright = p.brightness, contrast = p.contrast;
    const cxImg = w / 2, cyImg = h / 2, diag = Math.hypot(cxImg, cyImg);

    function sample(arr, fx, fy, outc) {
      fx = clamp(fx, 0, w - 1.001);
      fy = clamp(fy, 0, h - 1.001);
      const x0 = fx | 0, y0 = fy | 0;
      const ax = fx - x0, ay = fy - y0;
      const i00 = (y0 * w + x0) * 3, i10 = i00 + 3, i01 = i00 + w * 3, i11 = i01 + 3;
      for (let c = 0; c < 3; c++) {
        const top = arr[i00 + c] + (arr[i10 + c] - arr[i00 + c]) * ax;
        const bot = arr[i01 + c] + (arr[i11 + c] - arr[i01 + c]) * ax;
        outc[c] = top + (bot - top) * ay;
      }
    }

    const s = [0, 0, 0];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const k3 = i * 3;
        // 背景：模糊 ↔ 清晰（水痕擦过处）
        const c = C[i];
        let r = blurred[k3] + (sharp[k3] - blurred[k3]) * c;
        let g = blurred[k3 + 1] + (sharp[k3 + 1] - blurred[k3 + 1]) * c;
        let b = blurred[k3 + 2] + (sharp[k3 + 2] - blurred[k3 + 2]) * c;
        // 玻璃雾气
        const fa = fogA * (1 - c);
        r += (fogCol[0] - r) * fa; g += (fogCol[1] - g) * fa; b += (fogCol[2] - b) * fa;

        // 投影（光从左上，影子落右下）
        if (p.shadow > 0 && x >= shX && y >= shY) {
          const si = i - shY * w - shX;
          if (H[si] > 0) {
            const sh = p.shadow * Math.min(1, (H[si] / R[si]) * 2.2) * (H[i] > 0 ? 0.4 : 1);
            r *= 1 - sh; g *= 1 - sh; b *= 1 - sh;
          }
        }

        const hh = H[i];
        if (hh > 0) {
          const Ri = R[i];
          const hl = x > 0 ? H[i - 1] : hh, hr = x < w - 1 ? H[i + 1] : hh;
          const hu = y > 0 ? H[i - w] : hh, hd = y < h - 1 ? H[i + w] : hh;
          let gx = (hr - hl) * 0.5, gy = (hd - hu) * 0.5;
          let gm = Math.hypot(gx, gy);
          if (gm > maxSlope) { gx *= maxSlope / gm; gy *= maxSlope / gm; gm = maxSlope; }

          // 折射：水珠像一枚小鱼眼透镜 —— 倒像、视野更广、对焦清晰
          // 轻微色散：R/G/B 折射率略有不同，边缘更有玻璃感
          const ox = gx * Ri * refr, oy = gy * Ri * refr;
          sample(sharp, x + ox * 0.985, y + oy * 0.985, s); let dr = s[0];
          sample(sharp, x + ox, y + oy, s); let dg = s[1];
          sample(sharp, x + ox * 1.018, y + oy * 1.018, s); let db = s[2];

          // 通透：水珠聚光，内部更亮、更艳、对比更高（抵消背景雾气与去饱和）
          const cl = p.clarity;
          const lumD = 0.299 * dr + 0.587 * dg + 0.114 * db;
          const satK = 1 + 0.35 * cl + desat * 0.6 * cl;
          dr = lumD + (dr - lumD) * satK; dg = lumD + (dg - lumD) * satK; db = lumD + (db - lumD) * satK;
          const conK = 1 + 0.25 * cl, lift = 14 * cl;
          dr = (dr - 110) * conK + 110 + lift;
          dg = (dg - 110) * conK + 110 + lift;
          db = (db - 110) * conK + 110 + lift * 1.1;

          // 法线
          let nx = -gx, ny = -gy, nz = 1;
          const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;

          // 归一化半径 d：0=中心 1=边缘
          const hn = Math.min(1, hh / Ri);
          const d = Math.sqrt(1 - hn * hn);
          const small = smooth(1, 3.5, Ri); // 极小水珠弱化暗边，避免变成灰点

          // 细暗边：只在最外圈（全反射区），上沿略重
          const rim = smooth(0.8, 0.985, d) * p.rim * (ny < 0 ? 1 : 0.75) * (0.35 + 0.65 * small);
          dr *= 1 - rim; dg *= 1 - rim; db *= 1 - rim * 0.9;

          // 底部内侧亮月牙：光从上方穿过水珠在下沿聚焦
          const cres = smooth(0.45, 0.85, d) * (1 - smooth(0.9, 0.99, d)) * Math.max(0, ny);
          const ca = Math.max(0, nx * Cx + ny * Cy + nz * Cz);
          const caus = (Math.pow(ca, 6) * 22 + cres * 70) * p.highlight * (0.4 + 0.6 * small);
          // 镜面高光：小而锐利的亮点 + 很弱的光晕
          const sp = Math.max(0, nx * Hx + ny * Hy + nz * Hz);
          const spec = (Math.pow(sp, 160) * 300 + Math.pow(sp, 40) * 10) * p.highlight;
          dr += spec + caus; dg += spec + caus; db += spec + caus * 0.95;

          // 边缘抗锯齿：约 1px 过渡（不再让外圈半透明发灰）
          const a = Math.min(1, hh / Math.sqrt(2 * Ri));
          r += (dr - r) * a; g += (dg - g) * a; b += (db - b) * a;
        }

        // ---- 调色 ----
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        r = lum + (r - lum) * (1 - desat);
        g = lum + (g - lum) * (1 - desat);
        b = lum + (b - lum) * (1 - desat);
        const dark = 1 - Math.min(1, lum / 255);
        r -= cool * 14 * dark; g += cool * 2 * dark; b += cool * 16 * dark;
        r = (r - 128) * contrast + 128 + bright;
        g = (g - 128) * contrast + 128 + bright;
        b = (b - 128) * contrast + 128 + bright;
        if (vig > 0) {
          const d = Math.hypot(x - cxImg, y - cyImg) / diag;
          const vf = 1 - vig * smooth(0.45, 1.05, d);
          r *= vf; g *= vf; b *= vf;
        }
        const o = i * 4;
        out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255;
      }
    }
    return out;
  }

  global.RainGlass = {
    mulberry32,
    blurFloat,
    rgbaToRgbF,
    generateDrops,
    dropsFromMask,
    dropsToMask,
    compose,
  };
})(typeof window !== 'undefined' ? window : globalThis);
