import * as S from './shaders.js';
import { REC_SRGB, toneCurve, curveLUT, GREY, LUMA } from './color.js';
import { COLORS, BLENDS, FIT } from './params.js';
import { units } from './heal.js';
import { FULL, FLAT, oriented, effectiveCrop, geoMatrix, outputSize, warpField, toSource, fromSource } from './geom.js';
import { layerSize, rasterize, rasterKey, shapeOf } from './layers.js';
import { blur as soften, resize } from './mask.js';

const colMajor = m => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const MASK_TYPE = { linear: 0, radial: 1, luminance: 2, brush: 3, area: 4 }, BLEND = Object.keys(BLENDS);
const NOFIT = { uFitOn: false, uGain: [1, 1, 1], uTone: [1, 0, 1, 0], uFit: [0, 0, 0, 0], uFoot: [0, 0, 0, 0], uSoft: [1, 1], uGrainS: 1, uPt: new Float32Array(96) };
const hex = (c, a = 1) => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255).concat(a);

export class Engine {
  constructor(canvas, store) {
    this.canvas = canvas; this.store = store;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('このブラウザではWebGL2が使えません。最新のChrome、Edge、Firefox、Safariで開いてください。');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('このGPUは高精度な描画に対応していません。');
    gl.getExtension('OES_texture_float_linear');
    this.fullFloat = !!(gl.getExtension('EXT_color_buffer_float') && gl.getExtension('OES_texture_float_linear'));
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.vao = gl.createVertexArray();
    this.P = Object.fromEntries(Object.entries({ geo: S.GEO, defocus: S.DEFOCUS, layer: S.LAYER, show: S.SHOW, copy: S.COPY, heal: S.HEAL, noise: S.NOISE, logmap: S.LOGMAP, blur: S.BLUR, guide: S.GUIDE, erode: S.ERODE, logl: S.LOGL, final: S.FINAL }).map(([k, f]) => [k, this.#program(f, k)]));
    this.T = {}; this.keys = {}; this.version = 0; this.maskT = new Map(); this.layerT = new Map();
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
    this.release(photo);
    const t = photo.tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t);
    const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA16F, w, h);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.HALF_FLOAT, data);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.#params(gl.LINEAR_MIPMAP_LINEAR);
    const err = gl.getError(); if (err === gl.OUT_OF_MEMORY) throw new Error('GPUのメモリが足りません。他のタブを閉じてください。');
    photo.tw = w; photo.th = h; photo.version = photo.up = ++this.version;
    photo.scene = null; photo.healed = []; photo.healMaps = new Map();
  }
  release(photo) { if (photo.tex) this.gl.deleteTexture(photo.tex); photo.tex = null; if (photo.warpT) this.gl.deleteTexture(photo.warpT.tex); photo.warpT = null; for (const h of photo.healed ?? []) if (h.tex) this.gl.deleteTexture(h.tex); photo.healed = []; photo.healMaps = new Map(); }

  /* ---- 消す ---- */
  #healUnits(photo, heals) {
    const all = []; let chain = ''; const C = this.unitCache ??= new WeakMap();
    for (const h of heals) { chain += h.id + '/'; let c = C.get(h); if (!c || c.up !== photo.up) C.set(h, c = { up: photo.up, list: units(h, photo.tw, photo.th) }); c.list.forEach((u, i) => all.push({ u, key: chain + i })); }
    return all;
  }
  #copyTo(tex, src, sx, sy, x, y, w, h) { // src の一部を tex へ写す
    const gl = this.gl, fb = this.copyFB ??= gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src, 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, x, y, sx, sy, w, h); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
  }
  #half(w, h) { const gl = this.gl, t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h); this.#params(gl.LINEAR); return t; }
  /** 元画像を「消す」の一覧どおりの状態にする。計算済みの分だけを反映し、全部そろっていれば true。写す前の画素は控えておき、取り消しで戻す */
  ensureHeals(photo, heals = []) {
    const gl = this.gl, A = photo.healed; if (!photo.tex || (!heals.length && !A.length)) return true;
    const U = this.#healUnits(photo, heals); let n = 0; while (n < A.length && n < U.length && A[n].key === U[n].key) n++;
    let dirty = false;
    while (A.length > n) { const a = A.pop(); if (!a.tex) continue; this.#copyTo(photo.tex, a.tex, 0, 0, a.x, a.y, a.w, a.h); gl.deleteTexture(a.tex); dirty = true; }
    for (; n < U.length; n++) {
      const { u, key } = U[n], m = photo.healMaps.get(key); if (!m) break; if (m.skip) { A.push({ key }); continue; }
      const { x, y, w, h } = u.box, back = this.#half(w, h), out = this.#half(w, h), fb = this.healFB ??= gl.createFramebuffer(); this.#copyTo(back, photo.tex, x, y, 0, 0, w, h);
      const map = d => { const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, m.w, m.h, 0, gl.RGBA, gl.FLOAT, d); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); return t; }, off = map(m.off), cor = map(m.cor);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out, 0);
      this.pass('heal', { uSrc: photo.tex, uOff: off, uCor: cor, uBox: [x, y, w, h], uLow: m.low, uSize: [photo.tw, photo.th], uEdge: [u.mode === 'clone' ? u.r * .7 : u.r, u.mode === 'clone' ? u.r : u.R] }, { fb, w, h });
      this.#copyTo(photo.tex, out, 0, 0, x, y, w, h); for (const t of [out, off, cor]) gl.deleteTexture(t); A.push({ key, tex: back, x, y, w, h }); dirty = true;
    }
    if (dirty) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, photo.tex); gl.generateMipmap(gl.TEXTURE_2D); photo.version = ++this.version; }
    return A.length === U.length;
  }
  #healRead(photo, g, w, h, dx = 0, dy = 0) {
    const gl = this.gl, t = this.target('healread', w, h, this.fullFloat ? gl.RGBA32F : gl.RGBA16F), px = new Float32Array(w * h * 4);
    this.pass('copy', { uSrc: photo.tex, uRect: [(g.x + dx) / photo.tw, (g.y + dy) / photo.th, g.w / photo.tw, g.h / photo.th], uLod: Math.max(0, Math.log2(g.w / w)) }, t);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px); return px;
  }
  /** まだ計算していない「消す」を裏で計算する。get は最新の一覧を返す関数 */
  heal(photo, get) {
    return this.healQ = (this.healQ ?? Promise.resolve()).then(async () => {
      for (;;) {
        const heals = get(); if (!photo.tex || this.ensureHeals(photo, heals)) return;
        const { u, key } = this.#healUnits(photo, heals)[photo.healed.length], maps = photo.healMaps, px = this.#healRead(photo, u.reg, u.lw, u.lh), px2 = u.mode === 'fill' ? null : this.#healRead(photo, u.reg, u.lw, u.lh, u.dx, u.dy);
        const w = this.healWorker ??= new Worker(new URL('./heal-worker.js', import.meta.url), { type: 'module' });
        const d = await new Promise(ok => { w.onmessage = e => ok(e.data); w.onerror = e => { this.healWorker = null; w.terminate(); ok({ error: e.message || 'worker' }); }; w.postMessage({ u, px, px2 }, [px.buffer, ...(px2 ? [px2.buffer] : [])]); });
        if (d.error) console.error('heal', d.error); maps.set(key, d.error ? { skip: true } : d.r);
        if (maps.size > 400) for (const k of maps.keys()) { if (maps.size <= 300) break; if (!this.#healUnits(photo, get()).some(x => x.key === k)) maps.delete(k); else break; }
      }
    }).catch(e => console.error(e));
  }

  /** ブラシで塗った範囲を、部分補正ごとに1枚の画像にする */
  #brushes(ms, W, H) {
    const gl = this.gl, k = 1024 / Math.max(W, H), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k)), any = ms.some(m => m.type === 'brush'); let B = this.B;
    if (!B || (any && (B.w !== w || B.h !== h))) { if (B) gl.deleteTexture(B.tex); B = this.B = { w: any ? w : 1, h: any ? h : 1, keys: [], base: [], tex: gl.createTexture(), array: true }; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, B.tex); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, B.w, B.h, any ? 8 : 1); for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, a, b); }
    ms.forEach((m, i) => {
      if (m.type !== 'brush') return; const key = m.feather + JSON.stringify(m.strokes); if (B.keys[i] === key) return; B.keys[i] = key;
      const draw = (g, s) => {
        g.lineCap = g.lineJoin = 'round'; g.beginPath(); s.pts.forEach(([x, y], j) => j ? g.lineTo(x * w, y * h) : g.moveTo(x * w, y * h)); if (s.pts.length === 1) g.lineTo(s.pts[0][0] * w + .01, s.pts[0][1] * h); g.globalCompositeOperation = s.erase ? 'darken' : 'lighten';
        const soft = m.feather / 100 * .97, N = soft ? Math.max(6, Math.min(48, Math.ceil(s.r * 1024 * soft))) : 1;
        for (let n = 1; n <= N; n++) { const t = n / N, v = Math.round(t * t * (3 - 2 * t) * 255), q = s.erase ? 255 - v : v; g.lineWidth = Math.max(.7, 2 * s.r * 1024 * (1 - (N === 1 ? 0 : (n - 1) / (N - 1)) * soft)); g.strokeStyle = `rgb(${q},${q},${q})`; g.stroke(); }
      };
      const sheet = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }, black = g => { g.globalCompositeOperation = 'source-over'; g.fillStyle = '#000'; g.fillRect(0, 0, w, h); };
      // 塗っている最中に全部描き直さないよう、最後の1筆より前はまとめて控えておく
      const baseKey = m.feather + JSON.stringify(m.strokes.slice(0, -1)); let b = B.base[i];
      if (b?.key !== baseKey) { b = B.base[i] = { key: baseKey, c: b?.c ?? sheet() }; const g = b.c.getContext('2d'); black(g); for (const s of m.strokes.slice(0, -1)) draw(g, s); }
      // 塗り続けている間は、前回から増えた線分だけを描き足す(重ねても濃くならない描き方なので、結果は全体を描いた場合と同じ)
      const c = B.sheet ??= sheet(), g = c.getContext('2d', { willReadFrequently: true }), last = m.strokes.at(-1), L = B.live, n = last?.pts.length ?? 0, same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];
      if (last && L && L.i === i && L.key === baseKey && L.n <= n && L.r === last.r && L.erase === !!last.erase && same(L.a, last.pts[0]) && same(L.z, last.pts[L.n - 1])) { if (n > L.n) draw(g, { ...last, pts: last.pts.slice(L.n - 1) }); }
      else { black(g); g.drawImage(b.c, 0, 0); if (last) draw(g, last); }
      B.live = last && { i, key: baseKey, n, r: last.r, erase: !!last.erase, a: last.pts[0], z: last.pts[n - 1] };
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, B.tex); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, w, h, 1, gl.RED, gl.UNSIGNED_BYTE, c);
    });
    return B;
  }
  #r8(target, i, w, h, data) { const gl = this.gl; gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); if (i === null) gl.texSubImage2D(target, 0, 0, 0, w, h, gl.RED, gl.UNSIGNED_BYTE, data); else gl.texSubImage3D(target, 0, 0, 0, i, w, h, 1, gl.RED, gl.UNSIGNED_BYTE, data); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); }
  #soft(a, f) { return f ? soften(a.data, a.w, a.h, (f / 100) ** 1.5 * .08 * Math.max(a.w, a.h)) : a.data; }
  /** 選択範囲を使う部分補正を、1枚の配列テクスチャにまとめる。読み込み中の範囲は空として扱う */
  #areas(ms) {
    const gl = this.gl, got = ms.map(m => m.type === 'area' ? this.store.get(m.area) : null), first = got.find(Boolean), w = first?.w ?? 1, h = first?.h ?? 1; let A = this.A;
    if (!A || (first && (A.w !== w || A.h !== h))) { if (A) gl.deleteTexture(A.tex); A = this.A = { w, h, keys: [], tex: gl.createTexture() }; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, A.tex); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, w, h, first ? 8 : 1); for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, a, b); }
    if (first) ms.forEach((m, i) => {
      if (m.type !== 'area') return; const a = got[i], key = a ? m.area + m.feather : ''; if (A.keys[i] === key) return; A.keys[i] = key;
      const d = !a ? new Uint8Array(w * h) : a.w === w && a.h === h ? this.#soft(a, m.feather) : resize(this.#soft(a, m.feather), a.w, a.h, w, h); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, A.tex); this.#r8(gl.TEXTURE_2D_ARRAY, i, w, h, d);
    });
    return A;
  }
  /** 選択範囲1つのテクスチャ(レイヤーのマスクと背景の切り抜き用)。まだ読めていなければ null */
  #mask(id, feather) {
    const gl = this.gl, k = id + '/' + feather, M = this.maskT; let t = M.get(k); if (t) { M.delete(k); M.set(k, t); return t; } const a = this.store.get(id); if (!a) return null;
    t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, a.w, a.h); this.#params(gl.LINEAR); this.#r8(gl.TEXTURE_2D, null, a.w, a.h, this.#soft(a, feather));
    M.set(k, t); if (M.size > 10) { const [o, x] = M.entries().next().value; gl.deleteTexture(x); M.delete(o); } return t;
  }
  /** レイヤーの画像。表示の大きさが大きく変わったときだけ描き直す */
  #layer(l, scale) {
    const gl = this.gl, T = this.layerT, key = rasterKey(l), a = l.type === 'image' ? this.store.get(l.src) : null; if (l.type === 'image' && !a) return null;
    let best = null; for (const [k, t] of T) if (t.key === key && t.want >= scale * .98 && t.want <= scale * 3.2 && (!best || t.want < best.want)) { best = t; best.k = k; } if (best) { T.delete(best.k); T.set(best.k, best); return best; }
    const want = 2 ** (Math.ceil(Math.log2(scale) * 2) / 2), r = rasterize(l, want, Math.min(4096, this.maxTex), a), c = r.canvas, t = { key, want, pad: r.pad, tex: gl.createTexture(), px: c.width * c.height };
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, t.tex); gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(c.width, c.height))) + 1, gl.RGBA8, c.width, c.height); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.generateMipmap(gl.TEXTURE_2D); this.#params(gl.LINEAR_MIPMAP_LINEAR);
    T.set(key + want, t); let sum = 0; for (const x of T.values()) sum += x.px; for (const [k, x] of T) { if (sum <= 6e7 && T.size <= 60) break; if (x === t || this.using?.has(x)) continue; gl.deleteTexture(x.tex); T.delete(k); sum -= x.px; } this.using?.add(t); return t;
  }
  #geoUni(photo, e) {
    const gl = this.gl, [W, H] = oriented(photo, e), F = warpField(photo, e.warp), N = this.none ??= this.#half(1, 1); let W2 = photo.warpT;
    if (F && (W2?.v !== F.version || W2.f !== F)) { if (!W2 || W2.w !== F.w || W2.h !== F.h) { if (W2) gl.deleteTexture(W2.tex); W2 = photo.warpT = { w: F.w, h: F.h, tex: gl.createTexture() }; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, W2.tex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG16F, F.w, F.h); this.#params(gl.LINEAR); } gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, W2.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, F.w, F.h, gl.RG, gl.FLOAT, F.d); W2.v = F.version; W2.f = F; }
    const Ls = Math.max(photo.w, photo.h);
    return { uImg: [W, H], uGeo: geoMatrix(e), uDist: -e.distortion / 100 * 0.18, uRef: e.distortion > 0 ? Math.min(W, H) ** 2 / (W * W + H * H) : 1, uRot: e.rotate / 90, uFlip: e.flipH, uWarpOn: !!F, uWarp: F ? W2.tex : N, uIso: [Ls / photo.w, Ls / photo.h] };
  }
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
        case gl.SAMPLER_2D_ARRAY: gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D_ARRAY, x.tex); gl.uniform1i(loc, unit++); break;
        case gl.FLOAT: size > 1 ? gl.uniform1fv(loc, x) : gl.uniform1f(loc, x); break;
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
    this.pass('geo', { uSrc: photo.tex, uCrop: [crop.x, crop.y, crop.w, crop.h], uRect: [rect.x, rect.y, rect.w, rect.h], ...this.#geoUni(photo, e),
      uLod: Math.max(0, Math.log2(srcPerOut) - 0.4), uWB: photo.profile.matrix(e.temp, e.tint) }, dst);
    return dst;
  }
  /** 写真の明るさの分布(自動補正・かすみ除去の基準) */
  scene(photo) {
    if (photo.scene) return photo.scene;
    const gl = this.gl, s = 160 / Math.max(photo.w, photo.h), w = Math.max(1, Math.round(photo.w * s)), h = Math.max(1, Math.round(photo.h * s));
    const e = { ...FLAT, temp: null, tint: null };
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
    const gl = this.gl, slot = opt.slot ?? '', ls = (e.layers ?? []).filter(l => l.on && l.opacity > 0), cut = e.cut && this.#mask(e.cut.mask, e.cut.feather); if (!ls.length && !cut) return this.#develop(photo, e, rect, w, h, opt);
    // 現像した写真は覚えておき、レイヤーを動かしている間は重ね直すだけにする
    const fmt = opt.deep ? gl.RGBA16F : gl.RGBA8, name = (opt.deep ? 'deep' : 'base') + slot, key = JSON.stringify([photo.id, photo.version, photo.baseEV, this.store.version, { ...e, layers: 0, cut: 0, sel: 0 }, rect, w, h, opt.frame, opt.clip, opt.showMask, opt.seed]);
    const base = this.#cached(name, key, () => { const t = this.target(name, w, h, fmt); this.#develop(photo, e, rect, w, h, { ...opt, dst: t, vp: undefined }); return t; });
    const [W, H] = oriented(photo, e), L = Math.max(W, H), crop = opt.frame ? FULL : effectiveCrop(e, W, H), G = this.#geoUni(photo, e), scale = crop.w * rect.w * W / w; let A = this.target('accA' + slot, w, h), B = this.target('accB' + slot, w, h);
    const held = this.using; gl.bindFramebuffer(gl.FRAMEBUFFER, A.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); this.using = new Set(held);
    const put = o => { this.pass('layer', { ...G, uCrop: [crop.x, crop.y, crop.w, crop.h], uRect: [rect.x, rect.y, rect.w, rect.h], uScale: scale, uDst: A, uTex: this.none, uMask: this.none, uBox: [0, 0, 1, 1], uC1: [0, 0, 0, 0], uC2: [0, 0, 0, 0], uTurn: [1, 0], uGrad: [1, 0, 0], uEdge: [0, 1], uOp: 1, uKind: 0, uBlend: 0, uMirror: false, uMaskOn: false, uMaskInv: false, ...NOFIT, uCtx: this.none, uSeam: this.none, ...o }, o.to ?? B); if (!o.to) [A, B] = [B, A]; };
    // 光の回り込みと境目の計算には、その下に見えている写真全体が要る。小さく一度だけ重ねて控えておく
    const needs = l => l.type === 'image' && (l.wrap || l.melt), ctx = opt.ctx ?? (ls.some(needs) ? this.#context(photo, e, W, H) : null);
    const layer = l => {
      let m = null; if (l.mask && !(m = this.#mask(l.mask, l.maskFeather))) return; const o = { uOp: l.opacity / 100, uBlend: BLEND.indexOf(l.blend), ...(m ? { uMask: m, uMaskOn: true, uMaskInv: l.maskInvert } : {}) };
      if (l.type === 'fill') { const a = l.gradAngle * Math.PI / 180; put({ ...o, uKind: 2, uC1: hex(l.color), uC2: l.gradient ? l.fade ? hex(l.color, 0) : hex(l.color2) : hex(l.color), uGrad: [Math.cos(a), Math.sin(a), +l.radial] }); return; }
      const t = this.#layer(l, L / scale); if (!t) return; const [lw, lh] = layerSize(l), a = l.rot * Math.PI / 180; put({ ...o, uTex: t, uMirror: !!l.flip, uBox: [l.x * W, l.y * H, (lw + 2 * t.pad) * L, (lh + 2 * t.pad) * L], uTurn: [Math.cos(a), Math.sin(a)] , ...(l.type === 'image' && FIT.some(q => l[q.key]) ? this.#fit(l, t, W, H, needs(l) && ctx, A, opt.ctx, put, photo) : {}) });
    };
    ls.filter(l => l.under).forEach(layer); const s = (e.cut?.shift ?? 0) / 100;
    put({ uKind: 1, uTex: base, ...(cut ? { uMask: cut, uMaskOn: true, uMaskInv: e.cut.invert, uEdge: [Math.max(0, s) * .9, 1 + Math.min(0, s) * .9] } : {}) }); ls.filter(l => !l.under).forEach(layer); this.using = held ?? null;
    if (opt.ctx) return; this.pass('show', { uTex: A, uOut: opt.checker ? 2 : opt.dst ? 1 : 0, uCell: opt.cell ?? 10 }, opt.dst, opt.vp);
  }
  /** なじませるレイヤーごとに、その下の見た目を長辺512で控える。鍵はレイヤーの番号 */
  #context(photo, e, W, H) {
    const k = 512 / Math.max(W, H), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k)), key = JSON.stringify([photo.id, photo.version, photo.baseEV, this.store.version, { ...e, sel: 0 }]);
    return this.#cached('ctx', key, () => { const m = new Map(); this.render(photo, e, FULL, w, h, { slot: 'C', frame: true, ctx: m }); return m; });
  }
  /** 重ねた写真をなじませる補正の値を、シェーダーの形にする */
  #fit(l, t, W, H, ctx, below, making, put, photo) {
    const L = Math.max(W, H), P = 1 / 100, s = shapeOf(this.store.get(l.src)), a = l.rot * Math.PI / 180, T = l.temp * P * .6, M = l.tint * P, g = 2 ** l.exposure, m = Math.min(l.w, l.h) * L, k = l.flip ? -1 : 1, fx = l.w / (l.w + 2 * t.pad), fy = l.h / (l.h + 2 * t.pad), bx = (s.box.x - .5) * l.w * L * k, bw = s.box.w * l.w * L * k;
    const pts = new Float32Array(96); for (let i = 0; i < 96; i += 2) { pts[i] = s.pts[i] * k * fx; pts[i + 1] = s.pts[i + 1] * fy; }
    const o = { uFitOn: true, uGain: [g * 2 ** (T + M * .2), g * 2 ** (-M * .4), g * 2 ** (-T + M * .2)], uTone: [2 ** (l.contrast * P), l.blacks * P * .3, 1 + l.saturation * P, l.grain * P * .12], uFit: [Math.min(l.edge * P * .005 * L, m * .05), (l.blur * P) ** 1.5 * .02 * L, l.wrap * P, l.melt * P], uFoot: [Math.min(bx, bx + bw), Math.max(bx, bx + bw), (s.box.y + s.box.h - .5) * l.h * L, l.ground * P], uSoft: [Math.max(1, m * .07), Math.max(1, Math.min(.012 * L, m * .06))], uGrainS: Math.max(1, L / 4200), uPt: pts };
    if (!ctx) return o; let c = ctx.get(l.id); if (making) { c = this.target('ctx' + ctx.size, below.w, below.h); this.pass('copy', { uSrc: below, uRect: [0, 0, 1, 1], uLod: 0 }, c); ctx.set(l.id, c); } if (!c) return o; o.uCtx = c;
    if (l.melt) { const q = this.target('seam', 48, 1); put({ ...o, uTex: t, uMirror: !!l.flip, uBox: [l.x * W, l.y * H, (l.w + 2 * t.pad) * L, (l.h + 2 * t.pad) * L], uTurn: [Math.cos(a), Math.sin(a)], uKind: 3, to: q }); o.uSeam = q; } return o;
  }
  #develop(photo, e, rect, w, h, opt) {
    const gl = this.gl, F = this.fullFloat ? gl.RGBA32F : gl.RGBA16F, slot = opt.slot ?? '', mslot = opt.map ?? slot;
    this.ensureHeals(photo, e.heals);
    const [W, H] = oriented(photo, e), crop = opt.frame ? FULL : effectiveCrop(e, W, H);
    const scale = crop.w * rect.w * W / w; // 出力1pxあたりの元画像px
    const geo = JSON.stringify([photo.id, photo.version, crop, e.angle, e.rotate, e.flipH, e.distortion, e.perspV, e.perspH, e.persp, warpField(photo, e.warp)?.key, e.temp, e.tint]);
    const nl = e.noiseLuma / 100, nc = scale < 2.5 ? e.noiseColor / 100 : 0;
    const ms = e.masks.filter(m => m.on).slice(0, 8), arr = (n, f) => { const o = new Float32Array(8 * n); ms.forEach((m, i) => { const x = f(m); o.set(n === 1 ? [x] : x, i * n); }); return o; }, G = this.#geoUni(photo, e), brush = this.#brushes(ms, W, H), area = this.#areas(ms);
    const shapes = { ...G, uBrush: brush, uArea: area, uNM: ms.length, uMG: arr(4, m => m.type === 'linear' ? [m.x0, m.y0, m.x1, m.y1] : [m.cx, m.cy, m.rx, m.ry]), uMH: arr(4, m => [MASK_TYPE[m.type], m.feather / 100, +m.invert, 0]) };
    const bl = ms.some(m => m.blur) ? JSON.stringify([ms.map(m => m.blur ? [m.type, m.blur, m.invert, m.feather, m.x0, m.y0, m.x1, m.y1, m.cx, m.cy, m.rx, m.ry, m.strokes, m.area] : 0), this.store.version]) : '';
    const linKey = geo + JSON.stringify([rect, w, h, nl, nc]) + bl;
    const lin = this.#cached('lin' + slot, linKey, () => {
      let g = this.#geo(photo, e, crop, rect, w, h, 'geo' + slot);
      if (bl) { const d = this.target('blur' + slot, w, h), per = photo.tw / photo.w; this.pass('defocus', { ...shapes, uSrc: photo.tex, uTex: g, uCrop: [crop.x, crop.y, crop.w, crop.h], uRect: [rect.x, rect.y, rect.w, rect.h], uLod: Math.max(0, Math.log2(scale * per) - .4), uPer: per, uRad: .04 * Math.max(W, H), uMBl: arr(1, m => (m.blur / 100) ** 1.3), uWB: photo.profile.matrix(e.temp, e.tint) }, d); g = d; }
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
    this.pass('final', {
      ...shapes,
      uLin: lin, uAB: map.ab, uDark: map.dark, uTexL: texL, uCurve: cur, uMix: mix,
      uCrop: [crop.x, crop.y, crop.w, crop.h], uRect: [rect.x, rect.y, rect.w, rect.h], uTone: [tc.c, tc.k, tc.n, 0], uPx: [1 / w / scale, 1 / h / scale], uToSRGB: REC_SRGB,
      uEV: e.exposure + photo.baseEV, uHi: e.highlights / 100, uSh: e.shadows / 100, uBl: e.blacks / 100, uTexture: e.texture / 100, uClarity: e.clarity / 100, uDehaze: e.dehaze / 100, uAir: this.scene(photo).p99,
      uVib: e.vibrance / 100, uSat: e.saturation / 100, uSharp: e.sharpen / 40 * Math.max(0, Math.min(1, 1.6 - scale * 0.4)), uSharpR: e.sharpenRadius, uVig: e.vignette / 100, uGrain: e.grain / 100, uGrainS: e.grainSize / 100, uHueKeep: photo.kind === 'raw' ? 0.4 : 0, uSeed: opt.seed ?? 0, uCurveOn: Object.values(e.curve).some(c => c.length > 2 || c[0][1] !== c[0][0] || c[1][0] !== c[1][1] || c[0][0] || c[1][0] !== 1), uDither: opt.deep ? 0 : 1 / 255,
      uGS: grade('Shadow', 0.16), uGM: grade('Mid', 0.12), uGH: grade('High', 0.14), uMono: e.monochrome, uClip: !!opt.clip, uShow: opt.showMask ? ms.findIndex(m => m.id === opt.showMask) : -1,
      uMR: arr(2, m => [m.lumMin / 100, m.lumMax / 100]),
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
export { FULL, GREY, oriented, effectiveCrop, outputSize, toSource, fromSource };
