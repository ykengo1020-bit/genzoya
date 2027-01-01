import * as S from './shaders.js';
import { REC_SRGB, toneCurve, curveLUT, GREY, LUMA } from './color.js';
import { COLORS } from './params.js';

const colMajor = m => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const FULL = { x: 0, y: 0, w: 1, h: 1 };

/** 回転後も画像の外が入らないよう、切り抜きを中心へ縮める */
export function effectiveCrop(e, W, H) {
  const c = e.crop, a = e.angle * Math.PI / 180;
  if (!a) return c;
  const cx = (c.x + c.w / 2 - 0.5) * W, cy = (c.y + c.h / 2 - 0.5) * H, co = Math.cos(a), si = Math.sin(a);
  let k = 1;
  // 中心が外に出る場合は中央へ寄せる
  let ox = cx, oy = cy; const rot = (x, y) => [co * x + si * y, -si * x + co * y];
  const [rx, ry] = rot(cx, cy), m = Math.max(Math.abs(rx) / (W * 0.45), Math.abs(ry) / (H * 0.45), 1); ox /= m; oy /= m;
  const [px, py] = rot(ox, oy);
  for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const [dx, dy] = rot(sx * c.w * W / 2, sy * c.h * H / 2);
    if (dx) k = Math.min(k, (W / 2 - Math.sign(dx) * px) / Math.abs(dx));
    if (dy) k = Math.min(k, (H / 2 - Math.sign(dy) * py) / Math.abs(dy));
  }
  const w = c.w * k, h = c.h * k;
  return { x: ox / W + 0.5 - w / 2, y: oy / H + 0.5 - h / 2, w, h };
}
export function oriented(photo, e) { return e.rotate % 180 ? [photo.h, photo.w] : [photo.w, photo.h]; }
export function outputSize(photo, e) { const [W, H] = oriented(photo, e), c = effectiveCrop(e, W, H); return [Math.max(1, Math.round(c.w * W)), Math.max(1, Math.round(c.h * H))]; }

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('このブラウザではWebGL2が使えません。最新のChrome、Edge、Firefox、Safariで開いてください。');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('このGPUは高精度な描画に対応していません。');
    gl.getExtension('OES_texture_float_linear');
    this.fullFloat = !!(gl.getExtension('EXT_color_buffer_float') && gl.getExtension('OES_texture_float_linear'));
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.vao = gl.createVertexArray();
    this.P = Object.fromEntries(Object.entries({ geo: S.GEO, noise: S.NOISE, logmap: S.LOGMAP, blur: S.BLUR, guide: S.GUIDE, erode: S.ERODE, logl: S.LOGL, final: S.FINAL }).map(([k, f]) => [k, this.#program(f, k)]));
    this.T = {}; this.keys = {}; this.version = 0;
    gl.disable(gl.DITHER);
  }
  #program(fs, name) {
    const gl = this.gl, pr = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, S.VERT], [gl.FRAGMENT_SHADER, fs]]) {
      const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`${name}: ${gl.getShaderInfoLog(sh)}`);
      gl.attachShader(pr, sh);
    }
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(pr)}`);
    const u = {}, n = gl.getProgramParameter(pr, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(pr, i); u[a.name.replace('[0]', '')] = { loc: gl.getUniformLocation(pr, a.name), type: a.type, size: a.size }; }
    return { pr, u };
  }
  /** 画素データをGPUへ。data は RGBA half float */
  upload(photo, data, w, h) {
    const gl = this.gl;
    if (photo.tex) gl.deleteTexture(photo.tex);
    const t = photo.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
    const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, w, h);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.HALF_FLOAT, data);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.#params(gl.LINEAR_MIPMAP_LINEAR);
    const err = gl.getError(); if (err === gl.OUT_OF_MEMORY) throw new Error('GPUのメモリが足りません。他のタブを閉じてください。');
    photo.tw = w; photo.th = h; photo.version = ++this.version;
    photo.scene = null;
  }
  release(photo) { if (photo.tex) this.gl.deleteTexture(photo.tex); photo.tex = null; }
  #params(min) { const gl = this.gl; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); }
  target(name, w, h, fmt) {
    const gl = this.gl; let t = this.T[name];
    if (t && t.w === w && t.h === h) return t;
    if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    t = this.T[name] = { w, h, tex: gl.createTexture(), fb: gl.createFramebuffer() };
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.texStorage2D(gl.TEXTURE_2D, 1, fmt ?? gl.RGBA16F, w, h); this.#params(gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    for (const k in this.keys) if (this.keys[k].name === name) delete this.keys[k];
    return t;
  }
  pass(prog, uni, dst, vp) {
    const gl = this.gl, { pr, u } = this.P[prog]; gl.useProgram(pr); gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
    gl.viewport(...(vp ?? [0, 0, dst.w, dst.h]));
    let unit = 0; uni = { uFlipY: dst ? 1 : -1, ...uni };
    for (const [k, { loc, type, size }] of Object.entries(u)) {
      const x = uni[k]; if (x === undefined) throw new Error(`uniform ${k}`);
      switch (type) {
        case gl.SAMPLER_2D: gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, x.tex ?? x); gl.uniform1i(loc, unit++); break;
        case gl.FLOAT: gl.uniform1f(loc, x); break;
        case gl.INT: case gl.BOOL: gl.uniform1i(loc, x); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(loc, x); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(loc, x); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(loc, x); break;
        case gl.FLOAT_MAT3: gl.uniformMatrix3fv(loc, false, colMajor(x)); break;
      }
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  #blur(name, src, w, h, r, fmt) {
    const a = this.target(name + 'H', w, h, fmt), b = this.target(name, w, h, fmt);
    this.pass('blur', { uTex: src, uStep: [r / w, 0] }, a); this.pass('blur', { uTex: a, uStep: [0, r / h] }, b); return b;
  }
  #lut(name, data, w) {
    const gl = this.gl, t = this.T[name] ??= { tex: gl.createTexture() };
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, 1, 0, gl.RGBA, gl.FLOAT, data); this.#params(gl.LINEAR);
    if (name === 'mix') gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    return t;
  }
  #cached(id, key, fn) { const k = this.keys[id]; if (k?.key === key) return k.val; const val = fn(); this.keys[id] = { key, val }; return val; }

  #geo(photo, e, crop, rect, w, h, name) {
    const [W, H] = oriented(photo, e), srcPerOut = crop.w * rect.w * W / w * (photo.tw / photo.w);
    const dst = this.target(name, w, h);
    this.pass('geo', { uSrc: photo.tex, uCrop: [crop.x, crop.y, crop.w, crop.h], uRect: [rect.x, rect.y, rect.w, rect.h], uImg: [W, H], uAng: e.angle * Math.PI / 180, uDist: -e.distortion / 100 * 0.18, uRef: e.distortion > 0 ? Math.min(W, H) ** 2 / (W * W + H * H) : 1,
      uLod: Math.max(0, Math.log2(srcPerOut) - 0.4), uRot: e.rotate / 90, uFlip: e.flipH, uWB: photo.profile.matrix(e.temp, e.tint) }, dst);
    return dst;
  }
  /** 写真の明るさの分布(自動補正・かすみ除去の基準) */
  scene(photo) {
    if (photo.scene) return photo.scene;
    const gl = this.gl, s = 160 / Math.max(photo.w, photo.h), w = Math.max(1, Math.round(photo.w * s)), h = Math.max(1, Math.round(photo.h * s));
    const e = { angle: 0, rotate: 0, flipH: false, distortion: 0, temp: null, tint: null };
    const t = this.#geo(photo, e, FULL, FULL, w, h, 'scene'), px = new Float32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
    const Y = new Float32Array(w * h); for (let i = 0; i < Y.length; i++) Y[i] = px[i * 4] * LUMA[0] + px[i * 4 + 1] * LUMA[1] + px[i * 4 + 2] * LUMA[2];
    Y.sort(); const q = f => Math.max(1e-5, Y[Math.floor(f * (Y.length - 1))]);
    return photo.scene = { p1: q(.01), p5: q(.05), p25: q(.25), p50: q(.5), p75: q(.75), p95: q(.95), p99: q(.99), p999: q(.999) };
  }
  /** 撮影時WBのリニア値(スポイト用)。x,y は切り抜き後の0..1 */
  sample(photo, e, x, y) {
    const gl = this.gl, [W, H] = oriented(photo, e), c = effectiveCrop(e, W, H), r = 6 / Math.max(W * c.w, H * c.h);
    const t = this.#geo(photo, { ...e, temp: null, tint: null }, c, { x: x - r, y: y - r, w: 2 * r, h: 2 * r }, 4, 4, 'pick'), px = new Float32Array(64);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.readPixels(0, 0, 4, 4, gl.RGBA, gl.FLOAT, px);
    return [0, 1, 2].map(i => { let s = 0; for (let j = 0; j < 16; j++) s += px[j * 4 + i]; return s / 16; });
  }
  /**
   * 1枚を現像する。rect は切り抜き後の座標での描画範囲。
   * opt: { clip, showMask, frame(切り抜き前の全体を描く), dst, vp, seed, map(明るさの地図を共有する枠) }
   */
  render(photo, e, rect, w, h, opt = {}) {
    const gl = this.gl, F = this.fullFloat ? gl.RGBA32F : gl.RGBA16F, slot = opt.slot ?? '', mslot = opt.map ?? slot;
    const [W, H] = oriented(photo, e), crop = opt.frame ? FULL : effectiveCrop(e, W, H);
    const scale = crop.w * rect.w * W / w; // 出力1pxあたりの元画像px
    const geo = JSON.stringify([photo.id, photo.version, crop, e.angle, e.rotate, e.flipH, e.distortion, e.temp, e.tint]);
    const nl = e.noiseLuma / 100, nc = scale < 2.5 ? e.noiseColor / 100 : 0;
    const linKey = geo + JSON.stringify([rect, w, h, nl, nc]);
    const lin = this.#cached('lin' + slot, linKey, () => {
      const g = this.#geo(photo, e, crop, rect, w, h, 'geo' + slot);
      if (!nl && !nc) return g;
      const d = this.target('nr' + slot, w, h); this.pass('noise', { uTex: g, uPx: [Math.max(1 / scale, 0.7) / w, Math.max(1 / scale, 0.7) / h], uL: nl * Math.min(1, 1.6 / scale), uC: nc }, d); return d;
    });
    const ratio = crop.w * W / (crop.h * H), mw = Math.max(8, Math.round(ratio >= 1 ? 768 : 768 * ratio)), mh = Math.max(8, Math.round(ratio >= 1 ? 768 / ratio : 768));
    const map = this.#cached('map' + mslot, geo, () => {
      const g = this.#geo(photo, e, crop, FULL, mw, mh, 'mapgeo'), l = this.target('maplog', mw, mh, F); this.pass('logmap', { uTex: g }, l);
      const big = this.#blur('mapbig', l, mw, mh, 22, F), small = this.#blur('mapsmall', l, mw, mh, 9, F);
      const ab = this.target('mapab', mw, mh, F); this.pass('guide', { uBig: big, uSmall: small }, ab);
      const out = this.#blur('mapabb' + mslot, ab, mw, mh, 8, F);
      const er = this.target('erode', mw >> 1, mh >> 1); this.pass('erode', { uTex: l, uPx: [2 / mw, 2 / mh] }, er);
      return { ab: out, dark: this.#blur('dark' + mslot, er, mw >> 1, mh >> 1, 8) };
    });
    const texL = this.#cached('texl' + slot, linKey + (e.texture ? 1 : 0), () => {
      if (!e.texture) return lin;
      const l = this.target('logl', w, h), r = Math.max(0.6, 0.0016 * Math.max(W, H) / scale); this.pass('logl', { uTex: lin }, l); return this.#blur('texl' + slot, l, w, h, r);
    });
    const cur = this.#cached('curve', JSON.stringify(e.curve), () => {
      const a = curveLUT(e.curve.rgb), d = new Float32Array(1024), at = x => { const i = Math.min(254, Math.floor(x * 255)), f = x * 255 - i; return a[i] * (1 - f) + a[i + 1] * f; };
      ['r', 'g', 'b'].forEach((c, k) => { const l = curveLUT(e.curve[c]); for (let i = 0; i < 256; i++) d[i * 4 + k] = at(l[i]); });
      return this.#lut('curve', d, 256);
    });
    const mix = this.#cached('mix', JSON.stringify(COLORS.map(([c]) => [e['hue' + c], e['sat' + c], e['lum' + c]])), () => {
      const n = 256, d = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        const h = (i + 0.5) / n * 360; let j = COLORS.length - 1; for (let k = 0; k < COLORS.length; k++) if (h >= COLORS[k][2]) j = k;
        const a = COLORS[j], b = COLORS[(j + 1) % COLORS.length], span = (b[2] - a[2] + 360) % 360, f = ((h - a[2] + 360) % 360) / span, s = f * f * (3 - 2 * f);
        ['hue', 'sat', 'lum'].forEach((q, k) => { d[i * 4 + k] = (e[q + a[0]] * (1 - s) + e[q + b[0]] * s) / 100 * (k === 0 ? 0.6 : 1); });
      }
      return this.#lut('mix', d, n);
    });
    const tc = toneCurve(e.contrast, e.whites), grade = (z, k) => { const a = this.#gradeHue(e[`grade${z}Hue`]), s = e[`grade${z}Sat`] / 100 * k; return [Math.cos(a) * s, Math.sin(a) * s, 0]; };
    const ms = e.masks.filter(m => m.on).slice(0, 8), arr = (n, f) => { const o = new Float32Array(8 * n); ms.forEach((m, i) => o.set(f(m), i * n)); return o; };
    this.pass('final', {
      uLin: lin, uAB: map.ab, uDark: map.dark, uTexL: texL, uCurve: cur, uMix: mix,
      uCrop: [crop.x, crop.y, crop.w, crop.h], uRect: [rect.x, rect.y, rect.w, rect.h], uTone: [tc.c, tc.k, tc.n, 0], uPx: [1 / w / scale, 1 / h / scale], uImg: [W, H], uToSRGB: REC_SRGB,
      uEV: e.exposure + photo.baseEV, uHi: e.highlights / 100, uSh: e.shadows / 100, uBl: e.blacks / 100, uTexture: e.texture / 100, uClarity: e.clarity / 100, uDehaze: e.dehaze / 100, uAir: this.scene(photo).p99,
      uVib: e.vibrance / 100, uSat: e.saturation / 100, uSharp: e.sharpen / 40 * Math.max(0, Math.min(1, 1.6 - scale * 0.4)), uSharpR: e.sharpenRadius, uVig: e.vignette / 100, uGrain: e.grain / 100, uGrainS: e.grainSize / 100, uHueKeep: photo.kind === 'raw' ? 0.4 : 0, uSeed: opt.seed ?? 0, uCurveOn: Object.values(e.curve).some(c => c.length > 2 || c[0][1] !== c[0][0] || c[1][0] !== c[1][1] || c[0][0] || c[1][0] !== 1), uDither: opt.deep ? 0 : 1 / 255,
      uGS: grade('Shadow', 0.16), uGM: grade('Mid', 0.12), uGH: grade('High', 0.14), uMono: e.monochrome, uClip: !!opt.clip, uNM: ms.length, uShow: opt.showMask ? ms.findIndex(m => m.id === opt.showMask) : -1,
      uMG: arr(4, m => m.type === 'linear' ? [m.x0, m.y0, m.x1, m.y1] : [m.cx, m.cy, m.rx, m.ry]), uMH: arr(4, m => [{ linear: 0, radial: 1, luminance: 2 }[m.type], m.feather / 100, +m.invert, 0]), uMR: arr(2, m => [m.lumMin / 100, m.lumMax / 100]),
      uMA: arr(4, m => [m.exposure, m.contrast / 100, m.highlights / 100, m.shadows / 100]), uMB: arr(4, m => [m.temp / 100, m.tint / 100, m.saturation / 100, m.clarity / 100]),
    }, opt.dst, opt.vp);
  }
  // 見慣れた色相環(HSL)の角度を知覚的な色相へ
  #gradeHue(h) { const t = [[0, 29], [30, 55], [60, 110], [120, 142], [180, 195], [240, 264], [300, 328], [360, 389]]; let i = 0; while (h > t[i + 1][0]) i++; return (t[i][1] + (h - t[i][0]) / (t[i + 1][0] - t[i][0]) * (t[i + 1][1] - t[i][1])) * Math.PI / 180; }

  /** 8bit RGBA で読み出す(ヒストグラム・AI用プレビュー・書き出し) */
  read(photo, e, w, h, rect = FULL, opt = {}) {
    const gl = this.gl, dst = this.target(opt.deep ? 'out16' : 'out8', w, h, opt.deep ? (this.fullFloat ? gl.RGBA32F : gl.RGBA16F) : gl.RGBA8);
    this.render(photo, e, rect, w, h, { slot: 'R', ...opt, dst });
    const px = opt.deep ? new Float32Array(w * h * 4) : new Uint8ClampedArray(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb); gl.readPixels(0, 0, w, h, gl.RGBA, opt.deep ? gl.FLOAT : gl.UNSIGNED_BYTE, px);
    return px;
  }
  /** read と同じ内容を、GPUの完了を待って画面を止めることなく読み出す */
  async readAsync(photo, e, w, h, rect = FULL, opt = {}) {
    const gl = this.gl, dst = this.target('out8', w, h, gl.RGBA8);
    this.render(photo, e, rect, w, h, { slot: 'R', ...opt, dst });
    const buf = gl.createBuffer(), px = new Uint8ClampedArray(w * h * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.bufferData(gl.PIXEL_PACK_BUFFER, px.length, gl.STREAM_READ);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const f = this.fence(); while (!f.ready()) await new Promise(r => setTimeout(r, 4));
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); gl.deleteBuffer(buf);
    return px;
  }
  /** ここまでのGPU処理が終わったかを、待たずに調べる */
  fence() {
    const gl = this.gl, s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), t = performance.now(); let end = false; gl.flush();
    return { t, ready: () => { if (!end && (!s || gl.isContextLost() || gl.clientWaitSync(s, 0, 0) !== gl.TIMEOUT_EXPIRED)) { end = true; if (s) gl.deleteSync(s); } return end; } };
  }
  /** 小さく描いてから画面へ引き伸ばす(ドラッグ中だけ使う) */
  renderScaled(photo, e, rect, w, h, q, x, y, opt) {
    const gl = this.gl, sw = Math.max(1, Math.round(w * q)), sh = Math.max(1, Math.round(h * q)), t = this.target('live', sw, sh, gl.RGBA8);
    this.render(photo, e, rect, sw, sh, { ...opt, slot: 'L', map: '', dst: t });
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.fb); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, sw, sh, x, y + h, x + w, y, gl.COLOR_BUFFER_BIT, gl.LINEAR);
  }
  /** 大きな画像はタイルに分けて描き、GPUメモリを抑える */
  async tiles(photo, e, w, h, deep, onTile) {
    const N = 1536, P = 48, total = Math.ceil(w / N) * Math.ceil(h / N); let done = 0;
    for (let y = 0; y < h; y += N) for (let x = 0; x < w; x += N) {
      const tw = Math.min(N, w - x), th = Math.min(N, h - y), W = N + 2 * P;
      const px = this.read(photo, e, W, W, { x: (x - P) / w, y: (y - P) / h, w: W / w, h: W / h }, { deep, slot: 'X', seed: x * 7 + y });
      onTile(px, W, P, x, y, tw, th, ++done / total); await new Promise(r => setTimeout(r));
    }
  }
}
export { FULL, GREY };
