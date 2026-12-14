/*
 * WebGL2 合成器：背景虚化（降采样高斯）+ 雨滴折射/光照 + 调色
 * 所有像素运算在 GPU 上完成，4K 下滑块调节也能实时刷新。
 */
(function (global) {
  'use strict';

  const VS = `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  // 原图按 cover 裁切后绘制到 FBO（利用 mipmap 做高质量降采样）
  const FS_CROP = `#version 300 es
precision highp float;
uniform sampler2D uImg;
uniform vec2 uSize, uCropOff, uCropScale;
out vec4 o;
void main(){
  vec2 uv = gl_FragCoord.xy / uSize;
  o = vec4(texture(uImg, uCropOff + uv * uCropScale).rgb, 1.0);
}`;

  const FS_BLUR = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uDir;
uniform float uSigma;
out vec4 o;
void main(){
  vec2 px = 1.0 / vec2(textureSize(uTex, 0));
  vec2 uv = gl_FragCoord.xy * px;
  vec3 acc = texture(uTex, uv).rgb;
  float ws = 1.0;
  for (int i = 1; i <= 40; i++) {
    float fi = float(i);
    if (fi > uSigma * 3.0) break;
    float w = exp(-fi * fi / (2.0 * uSigma * uSigma));
    acc += (texture(uTex, uv + uDir * px * fi).rgb + texture(uTex, uv - uDir * px * fi).rgb) * w;
    ws += 2.0 * w;
  }
  o = vec4(acc / ws, 1.0);
}`;

  const FS_MAIN = `#version 300 es
precision highp float;
uniform sampler2D uImg, uBlur, uMapA, uMapB;
uniform vec2 uRes, uCropOff, uCropScale, uShadowOff;
uniform float uRefr, uClar, uRim, uHi, uShadow, uFog, uDesat, uCool, uBright, uContrast, uVig;
out vec4 o;

vec3 img(vec2 p){ return texture(uImg, uCropOff + clamp(p / uRes, 0.0, 1.0) * uCropScale).rgb; }
vec4 mapA(ivec2 q){ return texelFetch(uMapA, clamp(q, ivec2(0), ivec2(uRes) - 1), 0); }
vec4 mapB(ivec2 q){ return texelFetch(uMapB, clamp(q, ivec2(0), ivec2(uRes) - 1), 0); }

void main(){
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);   // 左上角为原点
  ivec2 ip = ivec2(p);
  vec4 A = mapA(ip);
  vec4 B = mapB(ip);
  float alpha = B.x, clear = B.y;

  // 背景：虚化 ↔ 清晰（水痕擦过处）+ 玻璃雾气
  vec3 sharp = img(p);
  vec3 blur = texture(uBlur, p / uRes).rgb;
  vec3 col = mix(blur, sharp, clear);
  col = mix(col, vec3(0.77, 0.79, 0.83), uFog * 0.32 * (1.0 - clear));

  // 柔和投影（光从左上来）
  if (uShadow > 0.0) {
    float sh = 0.0;
    for (int k = 0; k < 5; k++) {
      vec2 jt = vec2(float(k % 3) - 1.0, float(k / 3) - 0.5) * 0.6;
      ivec2 q = ivec2(p - uShadowOff + jt * length(uShadowOff));
      vec4 As = mapA(q); vec4 Bs = mapB(q);
      sh += min(1.0, As.z * 2.0) * Bs.x;
    }
    col *= 1.0 - uShadow * (sh / 5.0) * (1.0 - alpha * 0.7);
  }

  if (alpha > 0.0) {
    vec2 g = A.xy;
    float hn = A.z, R = A.w;
    float gm = length(g);
    const float MAXS = 2.6;
    if (gm > MAXS) { g *= MAXS / gm; gm = MAXS; }

    // 折射（倒像、广角、对焦清晰）+ 轻微色散
    vec2 off = g * R * uRefr;
    vec3 d = vec3(img(p + off * 0.985).r, img(p + off).g, img(p + off * 1.02).b);

    // 通透：聚光提亮、增艳、提对比（抵消雾气与去饱和）
    float lum = dot(d, vec3(0.299, 0.587, 0.114));
    d = mix(vec3(lum), d, 1.0 + 0.35 * uClar + uDesat * 0.6 * uClar);
    d = (d - 0.43) * (1.0 + 0.22 * uClar) + 0.43 + 0.05 * uClar;

    vec3 n = normalize(vec3(-g, 1.0));
    float rr = sqrt(max(0.0, 1.0 - hn * hn));            // 0=中心 1=边缘
    float small = smoothstep(0.8, 3.0, R);                // 极小水珠弱化描边

    // 外圈细暗边（全反射区），上沿略重
    float rim = smoothstep(0.78, 0.99, rr) * uRim * (n.y < 0.0 ? 1.0 : 0.72) * mix(0.3, 1.0, small);
    d *= 1.0 - rim * vec3(1.0, 1.0, 0.92);

    // 底部内侧亮月牙 + 焦散
    float cres = smoothstep(0.42, 0.82, rr) * (1.0 - smoothstep(0.88, 0.985, rr)) * max(0.0, n.y);
    vec3 C = normalize(vec3(0.15, 0.8, 0.55));
    float caus = (pow(max(0.0, dot(n, C)), 6.0) * 0.08 + cres * 0.26) * uHi * mix(0.4, 1.0, small);

    // 镜面高光：小而锐利
    vec3 L = normalize(vec3(-0.45, -0.75, 1.0));
    vec3 Hh = normalize(L + vec3(0.0, 0.0, 1.0));
    float sp = max(0.0, dot(n, Hh));
    float spec = (pow(sp, 180.0) * 1.25 + pow(sp, 40.0) * 0.04) * uHi;
    // 太小的水珠没有像素能落在高光上 → 给中心一个微亮点
    spec += (1.0 - small) * hn * hn * 0.08 * uHi;

    d += vec3(spec + caus, spec + caus, spec + caus * 0.95);
    col = mix(col, d, alpha);
  }

  // 调色
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(l), col, 1.0 - uDesat);
  float dark = 1.0 - clamp(l, 0.0, 1.0);
  col += vec3(-0.055, 0.008, 0.063) * uCool * dark;
  col = (col - 0.5) * uContrast + 0.5 + uBright / 255.0;
  if (uVig > 0.0) {
    float dd = length(p - uRes * 0.5) / length(uRes * 0.5);
    col *= 1.0 - uVig * smoothstep(0.45, 1.05, dd);
  }
  o = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

  function compile(gl, vs, fs) {
    const mk = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  class RainRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false, premultipliedAlpha: false });
      if (!gl) throw new Error('当前浏览器不支持 WebGL2');
      this.gl = gl;
      this.progCrop = compile(gl, VS, FS_CROP);
      this.progBlur = compile(gl, VS, FS_BLUR);
      this.progMain = compile(gl, VS, FS_MAIN);
      this.vao = gl.createVertexArray();
      this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      this.blurKey = null;
    }

    _tex(filter, wrap) {
      const gl = this.gl, t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter[0]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter[1]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      return t;
    }

    setImage(img) {
      const gl = this.gl;
      let src = img;
      const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
      if (Math.max(iw, ih) > this.maxTex) {
        const k = this.maxTex / Math.max(iw, ih);
        src = document.createElement('canvas');
        src.width = Math.floor(iw * k); src.height = Math.floor(ih * k);
        src.getContext('2d').drawImage(img, 0, 0, src.width, src.height);
      }
      if (this.imgTex) gl.deleteTexture(this.imgTex);
      this.imgTex = this._tex([gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR], gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
      gl.generateMipmap(gl.TEXTURE_2D);
      const ext = gl.getExtension('EXT_texture_filter_anisotropic');
      if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      this.iw = iw; this.ih = ih;
      this.blurKey = null;
    }

    setMap(M) {
      const gl = this.gl;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      if (this.mapA) { gl.deleteTexture(this.mapA); gl.deleteTexture(this.mapB); }
      this.mapA = this._tex([gl.NEAREST, gl.NEAREST], gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, M.w, M.h, 0, gl.RGBA, gl.HALF_FLOAT, M.A);
      this.mapB = this._tex([gl.NEAREST, gl.NEAREST], gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, M.w, M.h, 0, gl.RG, gl.UNSIGNED_BYTE, M.B);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      this.mapW = M.w; this.mapH = M.h;
    }

    _fbo(w, h) {
      const gl = this.gl;
      const tex = this._tex([gl.LINEAR, gl.LINEAR], gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fb, w, h };
    }

    _crop(w, h, cx, cy) {
      const k = Math.max(w / this.iw, h / this.ih);
      const sx = w / k / this.iw, sy = h / k / this.ih;
      return { off: [(1 - sx) * cx, (1 - sy) * cy], scale: [sx, sy] };
    }

    _updateBlur(w, h, crop, sigma) {
      const key = [w, h, crop.off, crop.scale, sigma].join('|');
      if (key === this.blurKey) return;
      const gl = this.gl;
      const f = sigma > 6 ? Math.pow(2, Math.floor(Math.log2(sigma / 6))) : 1;
      const bw = Math.max(1, Math.round(w / f)), bh = Math.max(1, Math.round(h / f));
      if (!this.fbA || this.fbA.w !== bw || this.fbA.h !== bh) {
        [this.fbA, this.fbB].forEach((b) => { if (b) { gl.deleteTexture(b.tex); gl.deleteFramebuffer(b.fb); } });
        this.fbA = this._fbo(bw, bh);
        this.fbB = this._fbo(bw, bh);
      }
      gl.bindVertexArray(this.vao);
      gl.viewport(0, 0, bw, bh);
      // crop
      let P = this.progCrop;
      gl.useProgram(P.p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbA.fb);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.imgTex);
      gl.uniform1i(P.u.uImg, 0);
      gl.uniform2f(P.u.uSize, bw, bh);
      gl.uniform2fv(P.u.uCropOff, crop.off);
      gl.uniform2fv(P.u.uCropScale, crop.scale);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // gaussian H + V
      const s = sigma / f;
      if (s > 0.3) {
        P = this.progBlur;
        gl.useProgram(P.p);
        gl.uniform1i(P.u.uTex, 0);
        gl.uniform1f(P.u.uSigma, s);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbB.fb);
        gl.bindTexture(gl.TEXTURE_2D, this.fbA.tex);
        gl.uniform2f(P.u.uDir, 1, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbA.fb);
        gl.bindTexture(gl.TEXTURE_2D, this.fbB.tex);
        gl.uniform2f(P.u.uDir, 0, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      this.blurKey = key;
    }

    /** 渲染到画布；w,h 必须与 setMap 的尺寸一致 */
    render(p, cropX, cropY) {
      const gl = this.gl;
      const w = this.mapW, h = this.mapH;
      if (this.canvas.width !== w) this.canvas.width = w;
      if (this.canvas.height !== h) this.canvas.height = h;
      const S = Math.min(w, h);
      const crop = this._crop(w, h, cropX, cropY);
      this._updateBlur(w, h, crop, (p.blur * S) / 1000);

      const P = this.progMain, u = P.u;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.bindVertexArray(this.vao);
      gl.useProgram(P.p);
      const bind = (unit, tex, loc) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(loc, unit); };
      bind(0, this.imgTex, u.uImg);
      bind(1, this.fbA.tex, u.uBlur);
      bind(2, this.mapA, u.uMapA);
      bind(3, this.mapB, u.uMapB);
      gl.uniform2f(u.uRes, w, h);
      gl.uniform2fv(u.uCropOff, crop.off);
      gl.uniform2fv(u.uCropScale, crop.scale);
      gl.uniform2f(u.uShadowOff, S * 0.0007 + 0.6, S * 0.0012 + 0.8);
      gl.uniform1f(u.uRefr, p.refraction);
      gl.uniform1f(u.uClar, p.clarity);
      gl.uniform1f(u.uRim, p.rim);
      gl.uniform1f(u.uHi, p.highlight);
      gl.uniform1f(u.uShadow, p.shadow);
      gl.uniform1f(u.uFog, p.fog);
      gl.uniform1f(u.uDesat, p.desat);
      gl.uniform1f(u.uCool, p.cool);
      gl.uniform1f(u.uBright, p.brightness);
      gl.uniform1f(u.uContrast, p.contrast);
      gl.uniform1f(u.uVig, p.vignette);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    dispose() {
      const ext = this.gl.getExtension('WEBGL_lose_context');
      if (ext) ext.loseContext();
    }
  }

  global.RainRenderer = RainRenderer;
})(window);
