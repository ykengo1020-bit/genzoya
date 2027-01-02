// 選択範囲・レイヤー・変形の画面と操作。画面の部品(ボタンなど)は main.js から受け取る
import { FIT, BLENDS, LAYER_TYPES, SHAPES, FONTS, WARPS, MAX_LAYERS, MAX_WARPS, MAX_MASKS, MASK_TYPES, cleanLayer, cleanMask, cleanWarp, cleanCut, clone } from './params.js';
import { FULL, FLAT, mapper, geoMatrix, homography, mul, inv, oriented, outputSize, effectiveCrop } from './geom.js';
import { maskSize, combine, invert, isEmpty, polygon, strokeArea, blur, grow, similar, bounds, outline } from './mask.js';
import { layerSize, toLayer, shapeOf } from './layers.js';
import { match } from './match.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), q = (key, label, min, max, def, step = 1) => ({ key, label, min, max, def, step });
const SEL = { subject: '囲んで自動選択', lasso: 'なげなわ', rect: '四角', ellipse: '円', wand: '似た色', brush: 'ブラシ' };
const SEL_HINT = { subject: '選びたいものを四角で囲むと、その中の主役だけを自動で選びます。', lasso: '選びたいものの輪郭をなぞってください。離すと、始点と自動でつながります。', rect: 'ドラッグして四角く選びます。', ellipse: 'ドラッグして丸く選びます。', wand: '写真の中の色をクリックすると、似た色の部分を選びます。', brush: '選びたい所を塗ってください。' };
const MODES = { new: '選び直す', add: '足す', sub: '除く' };

export class Studio {
  constructor(ui) { Object.assign(this, ui); Object.assign(this.app, { layer: null, selTool: 'lasso', selMode: 'new', tol: 20, near: true, edge: 8, warpTool: null, warpPower: 50, quad: null }); for (const k of ['paneWarp', 'paneSelect', 'paneLayer']) this[k] = this[k].bind(this); this.ants = { id: null, paths: [] }; }
  get p() { return this.app.current; }
  layerNow() { return this.p?.edit.layers.find(l => l.id === this.app.layer); }
  once(edit, label, who, p = this.p) { const { app } = this; app.single = true; try { app.commit(edit, label, who, p); } finally { app.single = false; } }
  cancel() { clearInterval(this.hold); this.act = null; this.app.quad = null; this.app.warpTool = null; }
  brush() { const { app } = this; return app.tab === 'warp' && app.warpTool && !app.quad ? 'warp' : app.tab === 'select' && app.selTool === 'brush' ? 'select' : null; }

  /* ========== 変形 ========== */
  paneWarp(p) {
    const { app, el, button, slider, section } = this, e = p.edit, P = (key, label) => slider(q(key, label, -100, 100, 0), () => p.edit[key], v => this.live({ [key]: v }), () => this.done());
    const quad = app.quad ? [el('p', { className: 'hint', textContent: '4つの点を、建物や書類の四隅に合わせてください。まっすぐな長方形になるように写真を変形し、その範囲で切り抜きます。' }), el('div', { className: 'tools' }, button('この4点で補正', () => this.applyQuad()), button('やめる', () => { app.quad = null; this.rebuild(); this.draw(); }))] : [el('div', { className: 'tools', style: 'margin-top:8px' }, button('4点を合わせて補正', () => { const c = effectiveCrop(e, ...oriented(p, e)), at = (u, v) => [c.x + u * c.w, c.y + v * c.h]; app.warpTool = null; app.quad = [at(.2, .2), at(.8, .2), at(.8, .8), at(.2, .8)]; this.rebuild(); this.draw(); }))];
    return [
      section('persp', '遠近の補正', ['perspV', 'perspH', 'persp'], () => [P('perspV', '縦'), P('perspH', '横'), el('p', { className: 'hint', style: 'padding-bottom:0', textContent: '見上げて撮った建物がすぼまるときは、縦を−へ動かします。' }), ...quad], true),
      section('warp', 'ゆがみ', ['warp'], () => [el('div', { className: 'tools' }, ...Object.entries(WARPS).map(([k, n]) => button(n, () => { app.warpTool = app.warpTool === k ? null : k; app.quad = null; this.rebuild(); this.draw(); }, app.warpTool === k))),
        el('p', { className: 'hint', textContent: app.warpTool === 'push' ? '動かしたい所を押さえて、動かしたい向きへドラッグします。' : app.warpTool === 'restore' ? 'ゆがめた所をなぞると、少しずつ元の形に戻ります。' : app.warpTool ? '変えたい所を押さえ続けると、だんだん強くかかります。' : '道具を選んでから、写真の上をなぞってください。' }), this.brushSlider('warp', 40), slider(q('warpPower', '強さ', 5, 100, 50), () => app.warpPower, v => { app.warpPower = v; }, () => {})], true),
    ];
  }
  startStroke(kind, s, e) {
    const { app, p } = this; if (kind === 'select') { s.how = e.altKey ? 'sub' : e.shiftKey ? 'add' : app.selMode; app.painting = s; return true; }
    if (p.edit.warp.length >= MAX_WARPS) { app.said(`ゆがみは${MAX_WARPS}回までです。「リセット」でやり直せます`); return false; }
    Object.assign(s, { id: Math.random().toString(36).slice(2, 8), tool: app.warpTool, k: app.warpPower / 100 }); this.warpN = p.edit.warp.length; p.edit.warp.push(s);
    // 押さえ続けている間も効かせる
    if (s.tool !== 'push') { this.hot = s; this.hold = setInterval(() => { const t = this.hot; if (t.pts.length < 380) { t.pts.push([...t.pts.at(-1)]); this.draw(); } }, 40); } return true;
  }
  /** 1筆の点が増えすぎる前に、続きを新しい筆として始める */
  nextStroke(s) { const n = { ...s, id: Math.random().toString(36).slice(2, 8), pts: [s.pts.at(-1)] }; if (this.p.edit.warp.length < MAX_WARPS) { this.p.edit.warp.push(n); this.hot = n; return n; } s.pts.length -= 40; return s; }
  endStroke(kind, s, cancel) {
    const { p, app } = this; clearInterval(this.hold); app.painting = null;
    if (kind === 'warp') { if (cancel) { p.edit.warp.length = this.warpN; this.draw(); return; } p.edit.warp = p.edit.warp.filter(w => w.tool !== 'push' || w.pts.length > 1).map(cleanWarp); this.doneOne(`ゆがみ: ${WARPS[s.tool]}`); return; }
    if (cancel) return this.draw(); const [w, h] = maskSize(p); this.applySel(strokeArea(s.pts, s.r, w, h), s.how === 'new' && s.pts.length ? 'add' : s.how, 'ブラシで選択');
  }
  applyQuad(corners = this.app.quad, who = 'you', note = '4点で遠近を補正') {
    const { app, p } = this, e = p.edit, [W, H] = oriented(p, e), L = Math.max(W, H), un = ([x, y]) => [(x - .5) * W / L, (y - .5) * H / L], back = ([x, y]) => [x * L / W + .5, y * L / H + .5], Q = corners.map(un), d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const turn = i => { const a = Q[i], b = Q[(i + 1) % 4], c = Q[(i + 2) % 4]; return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]); }; if (![0, 1, 2, 3].every(i => turn(i) > 1e-5)) { const m = '4つの点を、左上・右上・右下・左下の順に、へこみのない四角になるように置いてください'; if (who === 'ai') throw new Error('corners must be top-left, top-right, bottom-right, bottom-left and form a convex quadrilateral'); app.said(m); return; }
    let w = Math.max(d(Q[0], Q[1]), d(Q[3], Q[2])), h = Math.max(d(Q[0], Q[3]), d(Q[1], Q[2])); const k = Math.min(1, W / L / w, H / L / h); w *= k; h *= k;
    const mx = (W / L - w) / 2, my = (H / L - h) / 2, cx = clamp(Q.reduce((s, a) => s + a[0], 0) / 4, -mx, mx), cy = clamp(Q.reduce((s, a) => s + a[1], 0) / 4, -my, my), R = [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]];
    const T = geoMatrix(e), at = (m, [x, y]) => { const z = m[6] * x + m[7] * y + m[8]; return [(m[0] * x + m[1] * y + m[2]) / z, (m[3] * x + m[4] * y + m[5]) / z]; }, M = homography(R, Q.map(a => at(T, a))); if (!M) return;
    // これまでの部分補正とレイヤーも、写真の同じ場所に付いていくように動かす
    const go = mul(inv(M), T), mv = (x, y) => back(at(go, un([x, y]))).map(v => clamp(v, -1, 2)), n = { ...clone(e), persp: M, perspV: 0, perspH: 0, angle: 0, crop: { x: clamp(back(R[0])[0], 0, 1), y: clamp(back(R[0])[1], 0, 1), w: w * L / W, h: h * L / H } };
    n.crop.w = Math.min(n.crop.w, 1 - n.crop.x); n.crop.h = Math.min(n.crop.h, 1 - n.crop.y); n.masks = this.mapMasks(e.masks, mv); n.layers = e.layers.map(l => { const [x, y] = mv(l.x, l.y); return { ...l, x, y }; }); app.quad = null; app.view.fit = true; this.once(n, note, who);
  }

  /* ========== 選択範囲 ========== */
  paneSelect(p) {
    const { app, el, button, slider, section } = this, s = p.edit.sel, tools = (...b) => el('div', { className: 'tools' }, ...b), need = f => () => p.edit.sel ? f() : app.said('先に、写真の上で範囲を選んでください');
    const auto = button('被写体を自動で選ぶ', () => this.subject()); auto.className = 'wide primary'; auto.disabled = !!this.busy;
    const use = [['この範囲を補正', () => this.toMask()], ['背景をぼかす', () => this.blurBack()], ['背景を消す', () => this.cutOut()], ['新しいレイヤーに写す', () => this.toLayer()], ['この範囲に切り抜く', () => this.cropTo()]];
    return [el('div', { style: 'padding:12px 0 4px' }, auto), tools(...Object.entries(SEL).map(([k, n]) => button(n, () => { app.selTool = k; this.rebuild(); this.draw(); }, app.selTool === k))), el('p', { className: 'hint', textContent: SEL_HINT[app.selTool] }),
      tools(...Object.entries(MODES).map(([k, n]) => button(n, () => { app.selMode = k; this.rebuild(); }, app.selMode === k))),
      ...(app.selTool === 'wand' ? [slider(q('tol', '色の幅', 1, 100, 20), () => app.tol, v => { app.tol = v; }, () => this.again()), tools(button('つながった所だけ', () => { app.near = !app.near; this.rebuild(); this.again(); }, app.near))] : app.selTool === 'brush' ? [this.brushSlider('select', 30)] : []),
      ...(s ? [el('h3', { textContent: '選んだ範囲を使う' }), tools(...use.map(([n, f]) => button(n, need(f)))), el('h3', { textContent: '範囲を整える' }), tools(button('反転', () => this.change('選択を反転', invert)), button('広げる', () => this.change('選択を広げる', (a, w, h) => grow(a, w, h, app.edge))), button('縮める', () => this.change('選択を縮める', (a, w, h) => grow(a, w, h, -app.edge))), button('境目をぼかす', () => this.change('選択の境目をぼかす', (a, w, h) => blur(a, w, h, app.edge)))), slider(q('edge', '動かす幅', 1, 60, 8), () => app.edge, v => { app.edge = v; }, () => {}), tools(button('選択を解除', () => this.setSel(null, '選択を解除')))] : [tools(button('すべて選択', () => this.all()))]),
      ...(p.edit.cut ? [section('cut', '消した背景', ['cut'], () => this.cutUI(p), true)] : []), el('p', { className: 'hint', textContent: 'Shiftキーを押しながら選ぶと足し、Altキーを押しながら選ぶと除きます。' })];
  }
  cutUI(p) { const { slider, el, button } = this, S = (k, n, lo) => slider(q(k, n, lo, 100, 0), () => p.edit.cut?.[k] ?? 0, v => { if (p.edit.cut) { p.edit.cut = { ...p.edit.cut, [k]: v }; this.draw(); } }, () => this.done('背景の境目')); return [el('p', { className: 'hint', textContent: '市松模様の所が透明です。レイヤーで写真や色を「写真の後ろ」に置くと、背景になります。透明のまま保存するには、PNGで書き出してください。' }), S('shift', '縁を内側へ', -100), S('feather', '境目のぼかし', 0), el('div', { className: 'tools', style: 'margin-top:8px' }, button('残す側を反転', () => { const e = clone(p.edit); e.cut.invert = !e.cut.invert; this.once(e, '残す側を反転'); }, p.edit.cut.invert), button('背景を元に戻す', () => this.once({ ...clone(p.edit), cut: null }, '背景を元に戻す')))]; }
  setSel(data, label, who = 'you', p = this.p) { const [w, h] = maskSize(p); if (data && isEmpty(data)) { data = null; this.app.said('選ばれた所がありません'); } this.once({ ...clone(p.edit), sel: data ? this.app.store.addMask(data, w, h) : null }, label, who, p); }
  async selData(p = this.p) { const a = p.edit.sel && await this.app.store.load(p.edit.sel); if (!a) return null; const [w, h] = maskSize(p); return a.w === w && a.h === h ? a.data : null; }
  async applySel(b, how, label, who, p = this.p) { const a = how === 'new' ? null : await this.selData(p); this.setSel(combine(a, b, how), label, who, p); }
  async change(label, f, who) { const p = this.p, a = await this.selData(p); if (a) this.setSel(f(a, ...maskSize(p)), label, who, p); return !!a; }
  all(who) { const [w, h] = maskSize(this.p); this.setSel(new Uint8Array(w * h).fill(255), 'すべて選択', who); }
  /** 見えている色を、形を変える前の並びで読む(似た色と被写体の判定用) */
  async flat(p, w, h, extra) { const e = { ...p.edit, ...FLAT, crop: FULL, masks: [], layers: [], cut: null, sel: null, vignette: 0, grain: 0, ...extra }; await this.app.healed(p, e); return this.app.engine.readAsync(p, e, w, h, FULL, { slot: 'S' }); }
  async wand(s, t, how, tol = this.app.tol, near = this.app.near, who = 'you', label = '似た色を選択') {
    const p = this.p, [w, h] = maskSize(p), key = JSON.stringify([p.id, p.version, p.baseEV, { ...p.edit, masks: 0, layers: 0, cut: 0, sel: 0, crop: 0, warp: 0 }]); if (this.colors?.key !== key) this.colors = { key, px: await this.flat(p, w, h) };
    const before = how === 'new' ? null : await this.selData(p); this.last = { p, s, t, how, before }; this.setSel(combine(before, similar(this.colors.px, w, h, s, t, tol, near, w, h), how), label, who, p);
  }
  again() { const L = this.last, { app } = this; if (!L || L.p !== this.p || !this.p.edit.sel || this.p.log[this.p.at].label !== '似た色を選択') return; const [w, h] = maskSize(L.p); if (this.colors) this.setSel(combine(L.before, similar(this.colors.px, w, h, L.s, L.t, app.tol, app.near, w, h), L.how), '似た色を選択'); }
  /** 被写体を自動で選ぶ。box は元画像 0..1 の四角の4隅(囲んだ範囲だけを調べるとき) */
  async subject(box, how = this.app.selMode, who = 'you') {
    if (this.busy) { if (who === 'ai') throw new Error('Still looking for the previous subject'); return this.app.said('今の自動選択が終わるまで、少しお待ちください'); }
    const { app } = this, p = this.p; this.busy = true; this.rebuild();
    try {
      app.said('被写体を探しています', true); const turn = { rotate: p.edit.rotate, flipH: p.edit.flipH }, e0 = { ...p.edit, ...FLAT, ...turn, crop: FULL }, M = mapper(p, e0), [w, h] = maskSize(p); let r = FULL;
      if (box) { const a = box.map(c => M.from(...c)), X = a.map(c => c[0]), Y = a.map(c => c[1]), x0 = Math.min(...X), y0 = Math.min(...Y), bw = Math.max(...X) - x0, bh = Math.max(...Y) - y0, x = clamp(x0 - bw * .08, 0, .99), y = clamp(y0 - bh * .08, 0, .99); r = { x, y, w: clamp(bw * 1.16, .01, 1 - x), h: clamp(bh * 1.16, .01, 1 - y) }; }
      const px = await this.flat(p, 1024, 1024, { ...turn, crop: r }), guide = await this.flat(p, w, h), at = (s, t) => { const [u, v] = M.from(s, t); return [(u - r.x) / r.w, (v - r.y) / r.h]; }, o = at(0, 0), a = at(1, 0), b = at(0, 1);
      const W = this.worker ??= new Worker(new URL('./subject-worker.js', import.meta.url), { type: 'module' }), d = await new Promise(ok => { W.onmessage = ({ data }) => { if (data.progress === undefined) ok(data); else if (data.progress < 1) app.said(`自動選択の準備中(初回だけ) ${Math.round(data.progress * 100)}%`, true); else app.said('被写体を探しています', true); }; W.onerror = x => { this.worker = null; W.terminate(); ok({ error: x.message || 'worker' }); }; W.postMessage({ px, guide, w, h, toBox: [o[0], a[0] - o[0], b[0] - o[0], o[1], a[1] - o[1], b[1] - o[1]] }, [px.buffer, guide.buffer]); });
      if (d.error) throw new Error(d.error); app.said(null); if (isEmpty(d.mask)) { if (who === 'ai') throw new Error('No clear subject was found'); app.said('はっきりした被写体が見つかりませんでした。「囲んで自動選択」で、選びたいものを囲んでみてください'); return; }
      let m = d.mask; if (box) { const only = polygon(box, w, h); m = combine(m, blur(grow(only, w, h, 12), w, h, 4), 'and'); } await this.applySel(m, how, '被写体を選択', who, p);
    } catch (e) { console.error(e); if (who === 'ai') { app.said(null); throw e; } app.said('自動選択を使えませんでした。通信状態を確かめて、もう一度試してください'); } finally { this.busy = false; this.rebuild(); }
  }
  async bbox(p = this.p) { const a = await this.selData(p); return a && bounds(a, ...maskSize(p)); }
  /** 選択範囲を囲む四角を、画面の向きで求める(切り抜き前の枠 0..1) */
  async frameBox(p = this.p) { const M = mapper(p, p.edit, true), a = await this.selData(p); if (!a) return null; let x0 = 9, y0 = 9, x1 = -9, y1 = -9; for (const o of outline(a, ...maskSize(p))) for (const c of o) { const [u, v] = M.from(...c); x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); } return x1 > x0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null; }
  toMask(set = {}, who = 'you', note = '選択範囲を補正') { const { app, p } = this; if (p.edit.masks.length >= MAX_MASKS) { const m = `部分補正は${MAX_MASKS}個までです`; if (who === 'ai') throw new Error(`At most ${MAX_MASKS} masks`); return app.said(m); } const e = clone(p.edit), m = cleanMask({ name: MASK_TYPES.area, ...set, type: 'area', area: e.sel }); e.masks.push(m); if (who === 'you') e.sel = null; app.mask = m.id; this.once(e, note, who); app.mask = m.id; if (who === 'you') this.setTab('mask'); return m.id; }
  blurBack(amount = 50, who) { return this.toMask({ invert: true, blur: amount, feather: 4, name: '背景のぼかし' }, who, '背景をぼかす'); }
  cutOut(o = {}, who = 'you') { const e = clone(this.p.edit); e.cut = cleanCut({ mask: e.sel, shift: 8, ...o }); e.sel = null; this.app.open.cut = true; this.once(e, '背景を消す', who); }
  async cropTo(who) { const p = this.p, b = await this.frameBox(p); if (!b) return; const x = clamp(b.x, 0, .98), y = clamp(b.y, 0, .98), e = { ...clone(p.edit), crop: { x, y, w: clamp(b.x + b.w - x, .02, 1 - x), h: clamp(b.y + b.h - y, .02, 1 - y) } }; e.crop = effectiveCrop(e, ...oriented(p, e)); this.app.view.fit = true; this.once(e, '選択範囲に切り抜く', who); }
  async toLayer(who = 'you') {
    const { app } = this, p = this.p, b = await this.frameBox(p); if (!b || this.full(who)) return; const [W, H] = oriented(p, p.edit), L = Math.max(W, H), x = clamp(b.x - .003, 0, 1), y = clamp(b.y - .003, 0, 1), c = { x, y, w: Math.min(1 - x, b.w + .006), h: Math.min(1 - y, b.h + .006) }, k = Math.min(1, 4096 / Math.max(c.w * W, c.h * H)), w = Math.max(1, Math.round(c.w * W * k)), h = Math.max(1, Math.round(c.h * H * k));
    await app.healed(p); const e = { ...p.edit, layers: [], cut: { mask: p.edit.sel, invert: false, feather: 0, shift: 0 }, vignette: 0 }, px = app.engine.read(p, e, w, h, c, { slot: 'X', frame: true }), cv = new OffscreenCanvas(w, h); cv.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
    const src = await app.store.addImage(await cv.convertToBlob({ type: 'image/png' })), l = cleanLayer({ type: 'image', src, name: '写した部分', x: c.x + c.w / 2, y: c.y + c.h / 2, w: c.w * W / L, h: c.h * H / L }), n = clone(p.edit); n.layers.push(l); if (who === 'you') n.sel = null; this.once(n, '選択範囲をレイヤーに写す', who, p); app.layer = l.id; if (who === 'you') this.setTab('layer'); return l.id;
  }
  async antPaths(id) { this.ants = { id, paths: [] }; const a = await this.app.store.load(id); if (a?.data && this.ants.id === id) { this.ants = { id, paths: outline(a.data, a.w, a.h) }; this.draw(); } }

  /* ========== レイヤー ========== */
  full(who) { if (this.p.edit.layers.length < MAX_LAYERS) return false; if (who === 'ai') throw new Error(`At most ${MAX_LAYERS} layers`); this.app.said(`レイヤーは${MAX_LAYERS}枚までです`); return true; }
  addLayer(o, label, who) { if (this.full(who)) return; const { p, app } = this, c = effectiveCrop(p.edit, ...oriented(p, p.edit)), l = cleanLayer({ x: c.x + c.w / 2, y: c.y + c.h / 2, ...o }), e = clone(p.edit), i = e.layers.findIndex(x => x.id === app.layer); e.layers.splice(i < 0 || e.layers[i].under !== l.under ? e.layers.length : i + 1, 0, l); this.once(e, label ?? `${LAYER_TYPES[l.type]}のレイヤーを追加`, who); app.layer = l.id; this.rebuild(); this.draw(); return l; }
  async addImage(file) {
    const { app } = this, p = this.p; if (this.full()) return; let id; try { app.said('写真を読み込んでいます', true); id = await app.store.addImage(file); app.said(null); } catch { return app.said('この画像は重ねられません。JPEG、PNG、WebPを選んでください'); } if (p !== this.p) return;
    const [aw, ah] = app.store.size(id), [W, H] = oriented(p, p.edit), L = Math.max(W, H), c = effectiveCrop(p.edit, W, H), k = Math.min(c.w * W / aw, c.h * H / ah) * (p.edit.cut ? 1 : .6) / L; this.addLayer({ type: 'image', src: id, name: file.name?.replace(/\.[^.]+$/, '') ?? '写真', w: aw * k, h: ah * k });
  }
  dropLayer(id, who) { const e = clone(this.p.edit); e.layers = e.layers.filter(l => l.id !== id); this.once(e, 'レイヤーを削除', who); }
  move(id, d) { // 上下に1つ動かす。現像した写真をまたぐと、写真の前後が入れ替わる
    const e = clone(this.p.edit), U = e.layers.filter(l => l.under), O = e.layers.filter(l => !l.under), a = [...U, null, ...O], i = a.findIndex(l => l?.id === id), j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; const b = a.indexOf(null); e.layers = a.filter(Boolean); a.forEach((l, k) => { if (l) l.under = k < b; }); this.once(e, 'レイヤーの順番');
  }
  cover(l) { const { p } = this, [W, H] = oriented(p, p.edit), L = Math.max(W, H), c = effectiveCrop(p.edit, W, H), a = l.w / l.h, w = Math.max(c.w * W, c.h * H * a) / L; return { x: c.x + c.w / 2, y: c.y + c.h / 2, w, h: w / a, rot: 0 }; }
  paneLayer(p) {
    const { app, el, button, slider } = this, e = p.edit, sel = this.layerNow(), tools = (...b) => el('div', { className: 'tools' }, ...b), name = l => l.name || (l.type === 'text' ? l.text.split('\n')[0].slice(0, 14) || '文字' : l.type === 'shape' ? SHAPES[l.shape] : LAYER_TYPES[l.type]);
    const row = l => { const up = button('↑', () => this.move(l.id, 1)), dn = button('↓', () => this.move(l.id, -1)); up.ariaLabel = `${name(l)}を前へ`; dn.ariaLabel = `${name(l)}を後ろへ`; up.title = '前へ'; dn.title = '後ろへ'; return el('div', { className: 'mask' + (l === sel ? ' sel' : '') + (l.on ? '' : ' off') }, button(name(l), () => { app.layer = l === sel ? null : l.id; this.rebuild(); this.draw(); }), up, dn, button(l.on ? '隠す' : '表示', () => { const n = clone(e); n.layers.find(x => x.id === l.id).on = !l.on; this.once(n, 'レイヤーの表示'); }), button('削除', () => this.dropLayer(l.id))); };
    const file = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/avif,image/gif', hidden: true }); file.onchange = () => file.files[0] && this.addImage(file.files[0]);
    const shape = el('select', { ariaLabel: '図形を追加' }, el('option', { value: '', textContent: '図形' }), ...Object.entries(SHAPES).map(([k, n]) => el('option', { value: k, textContent: n }))); shape.onchange = () => shape.value && this.addLayer({ type: 'shape', shape: shape.value, ...(shape.value === 'line' ? { h: .006 } : shape.value === 'arrow' ? { h: .08 } : ['star', 'ellipse'].includes(shape.value) ? { w: .2 } : shape.value === 'bubble' ? { radius: 40 } : {}) });
    const over = e.layers.filter(l => !l.under).reverse(), under = e.layers.filter(l => l.under).reverse();
    return [el('div', { className: 'tools', style: 'padding-top:12px' }, button('写真を重ねる', () => file.click()), button('文字', () => { this.addLayer({ type: 'text' }); setTimeout(() => { const t = this.$('#layer-text'); t?.focus(); t?.select(); }); }), shape, button('塗りつぶし', () => this.addLayer(e.cut ? { type: 'fill', under: true } : { type: 'fill', color: '#1e3a5f', blend: 'softlight', opacity: 50 })), file),
      el('div', { className: 'stack' }, ...over.map(row), el('div', { className: 'mask base' }, el('span', { textContent: e.cut ? '現像した写真(背景は透明)' : '現像した写真' })), ...under.map(row)),
      ...(sel ? this.layerUI(p, sel, tools) : [el('p', { className: 'hint', textContent: e.layers.length ? '一覧か、写真の上のものをクリックすると選べます。↓で写真より下へ動かすと、写真の後ろに回ります。' : '写真、文字、図形、色を重ねられます。「選択」タブで人を選んで「背景を消す」と、後ろに別の写真を置けます。' })])];
  }
  layerUI(p, l, tools) {
    const { app, el, button, slider } = this, now = () => this.layerNow(), upd = (o, end) => { const x = now(); if (!x) return; Object.assign(x, cleanLayer(o, x)); this.draw(); if (end) { this.doneOne(typeof end === 'string' ? end : 'レイヤーの設定'); } }, S = (k, n, lo, hi, d, st = 1, mul = 1) => slider(q(k, n, lo, hi, d, st), () => +(now()?.[k] * mul).toFixed(3), v => upd({ [k]: v / mul }), () => this.done('レイヤーの設定')), T = (n, k) => button(n, () => upd({ [k]: !l[k] }, true), l[k]);
    const color = (k, n) => { const i = el('input', { type: 'color', value: l[k], ariaLabel: n }); i.oninput = () => upd({ [k]: i.value }); i.onchange = () => this.doneOne('レイヤーの色'); return el('label', { className: 'color' }, i, el('span', { textContent: n })); }, list = (k, o, n) => { const s = el('select', { ariaLabel: n }, ...Object.entries(o).map(([v, t]) => el('option', { value: v, textContent: t, selected: l[k] === v }))); s.onchange = () => upd({ [k]: s.value }, true); return el('label', { className: 'pick' }, el('span', { textContent: n }), s); };
    const out = [el('h3', { textContent: `${LAYER_TYPES[l.type]}の設定` })];
    if (l.type === 'text') {
      const t = el('textarea', { id: 'layer-text', rows: 2, value: l.text, ariaLabel: '文字' }); t.oninput = () => upd({ text: t.value }); t.onchange = () => this.doneOne('文字を変更');
      const f = el('input', { type: 'text', value: l.fontName, placeholder: 'PCにあるフォント名', ariaLabel: 'PCにあるフォント名' }); f.onchange = () => upd({ fontName: f.value.trim() }, true); f.onkeydown = e => e.key === 'Enter' && f.blur();
      out.push(t, list('font', FONTS, '書体'), el('label', { className: 'pick' }, el('span', { textContent: '指定' }), f), tools(color('color', '文字の色'), T('太字', 'bold'), T('斜体', 'italic'), T('縦書き', 'vertical')), tools(...[['left', l.vertical ? '上ぞろえ' : '左ぞろえ'], ['center', '中央'], ['right', l.vertical ? '下ぞろえ' : '右ぞろえ']].map(([v, n]) => button(n, () => upd({ align: v }, true), l.align === v))), S('size', '大きさ', .5, 60, 7, .1, 100), S('leading', '行の間隔', .6, 3, 1.3, .05), S('spacing', '文字の間隔', -30, 100, 0, 1, 100));
    }
    if (l.type === 'shape') out.push(list('shape', SHAPES, '形'), tools(color('color', '色'), ...(['line', 'arrow'].includes(l.shape) ? [] : [T('中を塗る', 'filled')])), ...(['rect', 'bubble'].includes(l.shape) ? [S('radius', '角の丸み', 0, 100, 0)] : []));
    if (l.type === 'image') out.push(tools(button('画面いっぱいに', () => upd(this.cover(l), 'レイヤーの大きさ')), T('左右反転', 'flip'), ...(l.under ? [] : [button('写真の後ろへ', () => upd({ under: true, ...this.cover(l) }, '写真の後ろへ'))])));
    if (l.type === 'fill') out.push(tools(color('color', '色'), T('グラデーション', 'gradient'), ...(l.gradient ? [...(l.fade ? [] : [color('color2', '2つ目の色')]), T('透明へ', 'fade'), T('円形', 'radial')] : [])), ...(l.gradient && !l.radial ? [S('gradAngle', '向き', -180, 180, 90)] : []));
    out.push(S('opacity', '不透明度', 0, 100, 100), list('blend', BLENDS, '合成')); if (l.type !== 'fill') out.push(S('rot', '回転', -180, 180, 0, .5));
    if (l.type !== 'fill') { const line = l.type === 'shape' && (!l.filled || ['line', 'arrow'].includes(l.shape)); out.push(S('stroke', line && l.shape !== 'line' && l.shape !== 'arrow' ? '線の太さ' : '縁取り', 0, 100, 0), S('shadow', '影', 0, 100, 0), ...((l.stroke && !line) || l.shadow ? [tools(...(l.stroke && !line ? [color('strokeColor', '縁の色')] : []), ...(l.shadow ? [color('shadowColor', '影の色')] : []))] : [])); }
    if (l.type === 'image') {
      const any = FIT.some(f => l[f.key]), go = button('周りになじませる', async () => { go.disabled = true; try { await this.blendIn(l.id); } catch (e) { console.warn(e); app.said('なじませられませんでした。重ねた写真が、画面の中にあるか確かめてください'); } finally { go.disabled = false; } }); go.className = 'wide primary';
      const d = el('details', { open: app.open.fit ?? any }, el('summary', { textContent: 'なじませ方の調整' }), el('div', { className: 'body' }, ...FIT.map(f => S(f.key, f.label, f.min, f.max, 0, f.step)), el('p', { className: 'hint', textContent: '空や地面、壁の一部を貼ったときは「境目を溶かす」、物や人を置いたときは「足元の影」を足すと、より自然になります。' }))); d.ontoggle = () => { app.open.fit = d.open; };
      out.push(el('h3', { textContent: '周りとのなじみ' }), go, el('p', { className: 'hint', textContent: '光の色、明るさ、ピント、粒子を周りに合わせます。動かしたあとは、もう一度押してください。' }), ...(any ? [tools(button('なじませる前に戻す', () => upd(Object.fromEntries(FIT.map(f => [f.key, 0])), 'なじみをリセット')))] : []), d);
    }
    out.push(el('h3', { textContent: '見せる範囲(マスク)' }), l.mask ? tools(button('見せる側を反転', () => upd({ maskInvert: !l.maskInvert }, true), l.maskInvert), button('マスクを外す', () => upd({ mask: null, maskInvert: false }, true))) : tools(button('選択範囲の中だけ見せる', () => this.maskLayer(l.id, false)), button('選択範囲の中を隠す', () => this.maskLayer(l.id, true)))); if (l.mask) out.push(S('maskFeather', '境目のぼかし', 0, 100, 0)); else out.push(el('p', { className: 'hint', textContent: '人を選んで「選択範囲の中を隠す」と、文字や写真が人の後ろに回ったように見えます。' }));
    out.push(tools(button('複製', () => { if (this.full()) return; const e = clone(p.edit), i = e.layers.findIndex(x => x.id === l.id), c = cleanLayer({ ...l, id: undefined, x: l.x + .02, y: l.y + .02 }); e.layers.splice(i + 1, 0, c); this.once(e, 'レイヤーを複製'); app.layer = c.id; this.rebuild(); this.draw(); }), ...(l.type === 'fill' ? [] : [button('中央に置く', () => { const c = effectiveCrop(p.edit, ...oriented(p, p.edit)); upd({ x: c.x + c.w / 2, y: c.y + c.h / 2 }, 'レイヤーを中央へ'); })])));
    return out;
  }
  /** 重ねた写真を、周りの光の色・明るさ・ピント・粒子に合わせる */
  async blendIn(id, who = 'you', strength = 1) {
    const { app, p } = this, l = p.edit.layers.find(x => x.id === id); if (l?.type !== 'image') throw new Error('Only picture layers can be matched');
    await app.healed(p); const a = await app.store.load(l.src); if (!a?.bitmap) throw new Error('The picture of this layer is missing'); const e = p.edit, [W, H] = oriented(p, e), L = Math.max(W, H), S = Math.min(1600, L), w = Math.round(W * S / L), h = Math.round(H * S / L), i = e.layers.indexOf(l);
    // 写真の後ろに置いたものは手前の写真に、手前に置いたものはその下に見えているものに合わせる
    const under = { ...clone(e), sel: null, layers: l.under ? [] : clone(e.layers.filter((x, j) => x.under || j < i)) }, back = { px: app.engine.read(p, under, w, h, FULL, { slot: 'X', frame: true }), w, h };
    const k = Math.min(1, 1600 / (Math.max(l.w, l.h) * S)), fw = Math.max(8, Math.round(l.w * S * k)), fh = Math.max(8, Math.round(l.h * S * k)), g = new OffscreenCanvas(fw, fh).getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(a.bitmap, 0, 0, fw, fh);
    const front = { px: g.getImageData(0, 0, fw, fh).data, w: fw, h: fh }, m = l.mask && await app.store.load(l.mask), M = m && mapper(p, e, true), r = l.rot * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), size = Math.max(Math.min(l.w, l.h), .05);
    const near = (x, y) => { const [u, v] = toLayer(l, x / w * W, y / h * H, W, H), dx = Math.max(0, Math.abs(u) - l.w / 2), dy = Math.max(0, Math.abs(v) - l.h / 2), d = Math.hypot(dx, dy); return l.under ? 1 : (.2 + Math.exp(-((d / (size * .6)) ** 2))) * (d ? 1 : .5); };
    const seen = (x, y) => { const q = (x / fw - .5) * l.w * (l.flip ? -1 : 1), t = (y / fh - .5) * l.h, u = l.x + (c * q - s * t) * L / W, v = l.y + (s * q + c * t) * L / H; if (u < 0 || v < 0 || u > 1 || v > 1) return 0; if (!m) return 1; const [X, Y] = M.to(u, v); if (X < 0 || Y < 0 || X > 1 || Y > 1) return l.maskInvert ? 1 : 0; const z = m.data[Math.min(m.h - 1, Y * m.h | 0) * m.w + Math.min(m.w - 1, X * m.w | 0)] / 255; return l.maskInvert ? 1 - z : z; };
    const o = match(back, front, { near, seen, scale: S, full: L, solid: shapeOf(a).solid, behind: l.under, strength }); if (!o) throw new Error('The layer is outside the picture'); if (p !== this.p || p.edit !== e) return null;
    const n = clone(e); Object.assign(n.layers[i], cleanLayer(o, n.layers[i])); this.once(n, '周りになじませる', who, p); return o;
  }
  maskLayer(id, hide, who = 'you') { const { p, app } = this; if (!p.edit.sel) { if (who === 'ai') throw new Error('Select something first with select_area'); app.said('先に「選択」タブで範囲を選んでから、この画面に戻って押してください'); return; } const e = clone(p.edit), l = e.layers.find(x => x.id === id); Object.assign(l, { mask: e.sel, maskInvert: hide }); if (who === 'you') e.sel = null; this.once(e, 'レイヤーのマスク', who); }

  /* ========== 写真の上の操作 ========== */
  overlayMode() { const { app, p } = this; if (app.quad && app.tab === 'warp') return 'quad'; if (app.tab === 'warp') return 'warp'; if (app.tab === 'select') return 'select'; if (app.tab === 'layer') { const l = this.layerNow(); return 'layer' + (l?.on && l.type !== 'fill' ? l.id + l.type : '') + (p.edit.sel ? 's' : ''); } return null; }
  overlay(L, X, Y, { O, line, dot }) {
    const { app, p } = this, e = p.edit, c = effectiveCrop(e, ...oriented(p, e)), U = x => X((x - c.x) / c.w), V = y => Y((y - c.y) / c.h);
    if (app.tab === 'warp') { if (!app.quad) return; const a = app.quad.map(([x, y]) => [U(x), V(y)]), d = `M${a.join('L')}Z`, mid = (i, j, t) => [a[i][0] + (a[j][0] - a[i][0]) * t, a[i][1] + (a[j][1] - a[i][1]) * t]; O('grid', 'path', { class: 'ln thin', d: [1 / 3, 2 / 3].map(t => `M${mid(0, 1, t)}L${mid(3, 2, t)}M${mid(0, 3, t)}L${mid(1, 2, t)}`).join('') }); line('quad', 'path', 'ln', { d }); a.forEach(([x, y], i) => dot('q' + i, x, y)); return; }
    if (e.sel || app.tab === 'select') {
      if (e.sel && this.ants.id !== e.sel) this.antPaths(e.sel); const key = JSON.stringify([e.sel, this.ants.paths.length, L, c, e.angle, e.rotate, e.flipH, e.distortion, e.perspV, e.perspH, e.persp, e.warp.length]);
      if (this.antKey !== key) { this.antKey = key; const M = e.sel && mapper(p, e); this.antD = e.sel ? this.ants.paths.map(o => 'M' + o.map(a => { const [u, v] = M.from(...a); return X(u).toFixed(1) + ' ' + Y(v).toFixed(1); }).join('L') + 'Z').join('') || 'M0 0' : 'M0 0'; } O('ant0', 'path', { class: 'ant0', d: this.antD }); O('ant1', 'path', { class: 'ant1', d: this.antD });
    }
    if (app.tab === 'select') { const A = this.act, P = A?.k === 'sel' ? this.draft(A) : []; line('draft', 'path', 'ln', { d: P.length ? `M${P.map(([u, v]) => [X(u), Y(v)]).join('L')}${A.tool === 'lasso' ? '' : 'Z'}` : 'M0 0' }); const s = app.painting; O('dab', 'path', s ? { class: 'stroke', d: 'M' + s.pts.map(a => { const [u, v] = mapper(p, e).from(...a); return X(u) + ' ' + Y(v); }).join('L') + (s.pts.length < 2 ? 'h.01' : ''), 'stroke-width': 2 * s.r * Math.max(p.w, p.h) * L.s / L.dpr, style: '' } : { class: 'stroke', style: 'display:none' }); return; }
    const l = this.layerNow(); if (!l?.on || l.type === 'fill') return; const B = this.corners(l).map(([x, y]) => [U(x), V(y)]), m = (i, j) => [(B[i][0] + B[j][0]) / 2, (B[i][1] + B[j][1]) / 2], t = m(0, 1), d = Math.hypot(t[0] - m(2, 3)[0], t[1] - m(2, 3)[1]) || 1, o = [t[0] + (t[0] - m(2, 3)[0]) / d * 28, t[1] + (t[1] - m(2, 3)[1]) / d * 28], G = this.guides ?? {};
    O('gx', 'path', { class: 'guide', d: G.x != null ? `M${U(G.x)} 0V9999` : 'M0 0' }); O('gy', 'path', { class: 'guide', d: G.y != null ? `M0 ${V(G.y)}H9999` : 'M0 0' });
    O('area', 'path', { class: 'area', d: `M${B.join('L')}Z`, style: 'cursor:move' }, 'mv'); line('box', 'path', 'ln', { d: `M${B.join('L')}ZM${t}L${o}` }); const cur = a => ['ew', 'nwse', 'ns', 'nesw'][Math.round(((a + l.rot) % 180 + 180) % 180 / 45) % 4] + '-resize';
    if (l.type !== 'text') for (const [k, i, j, a] of [['n', 0, 1, 90], ['s', 2, 3, 90], ['e', 1, 2, 0], ['w', 3, 0, 0]]) O('e' + k, 'path', { class: 'hit', d: `M${B[i]}L${B[j]}`, style: `cursor:${cur(a)}` }, k);
    [['nw', 45], ['ne', 135], ['se', 45], ['sw', 135]].forEach(([k, a], i) => dot(k, ...B[i], cur(a))); dot('rot', ...o, 'grab');
  }
  corners(l) { const [W, H] = oriented(this.p, this.p.edit), L = Math.max(W, H), [w, h] = layerSize(l), a = l.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => [l.x + (c * x - s * y) / 2 * L / W, l.y + (s * x + c * y) / 2 * L / H]); }
  hit(x, y) { const [W, H] = oriented(this.p, this.p.edit); return [...this.p.edit.layers].reverse().find(l => { if (!l.on || l.type === 'fill' || l.under) return false; const [a, b] = toLayer(l, x * W, y * H, W, H), [w, h] = layerSize(l); return Math.abs(a) <= w / 2 && Math.abs(b) <= h / 2; }); }
  draft({ tool, pts, square }) {
    if (tool === 'lasso') return pts; const [x0, y0] = pts[0]; let [x1, y1] = pts.at(-1); if (square) { const [w, h] = outputSize(this.p, this.p.edit), s = Math.max(Math.abs(x1 - x0) * w, Math.abs(y1 - y0) * h); x1 = x0 + Math.sign(x1 - x0 || 1) * s / w; y1 = y0 + Math.sign(y1 - y0 || 1) * s / h; }
    if (tool === 'ellipse') return Array.from({ length: 72 }, (_, i) => { const a = i / 36 * Math.PI; return [(x0 + x1) / 2 + Math.cos(a) * (x1 - x0) / 2, (y0 + y1) / 2 + Math.sin(a) * (y1 - y0) / 2]; });
    const o = [], N = 12, c = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; c.forEach((a, i) => { const b = c[(i + 1) % 4]; for (let k = 0; k < N; k++) o.push([a[0] + (b[0] - a[0]) * k / N, a[1] + (b[1] - a[1]) * k / N]); }); return o;
  }
  /** ドラッグの始まり。受け取ったら true。uv は画面、xy は切り抜き前の枠 */
  down(e, h, uv) {
    const { app, p } = this, c = effectiveCrop(p.edit, ...oriented(p, p.edit)), xy = [c.x + uv[0] * c.w, c.y + uv[1] * c.h];
    if (app.tab === 'warp' && app.quad && h?.[0] === 'q') { this.act = { k: 'quad', i: +h[1], c, d: [app.quad[+h[1]][0] - xy[0], app.quad[+h[1]][1] - xy[1]] }; return true; }
    if (app.tab === 'select') { const how = e.altKey ? 'sub' : e.shiftKey ? 'add' : app.selMode; this.act = { k: 'sel', tool: app.selTool, how, pts: [uv], sh: e.shiftKey }; return true; }
    if (app.tab !== 'layer') return false; let l = this.layerNow(); if (!h) { l = this.hit(...xy); if (!l) { if (app.layer) { app.layer = null; this.rebuild(); this.draw(); } return false; } app.layer = l.id; this.rebuild(); h = 'mv'; }
    this.act = { k: 'layer', h, xy, c, o: clone(l), moved: false }; return true;
  }
  move(e, uv) {
    const A = this.act, { app, p } = this; if (!A) return; const xy = A.c && [A.c.x + uv[0] * A.c.w, A.c.y + uv[1] * A.c.h];
    if (A.k === 'quad') { app.quad[A.i] = [clamp(xy[0] + A.d[0], 0, 1), clamp(xy[1] + A.d[1], 0, 1)]; return; }
    if (A.k === 'sel') { A.square = e.shiftKey && !A.sh; if (A.tool === 'lasso') { const a = A.pts.at(-1), L = app.L; if (Math.hypot((uv[0] - a[0]) * L.w, (uv[1] - a[1]) * L.h) > 2) A.pts.push(uv); } else A.pts[1] = uv; return; }
    const l = this.layerNow(); if (!l) return; A.moved = true; Object.assign(l, this.drag(A, xy, e.shiftKey, e.altKey)); this.sync();
  }
  drag({ h, xy: from, o, c }, to, shift, free) {
    const { p, app } = this, [W, H] = oriented(p, p.edit), L = Math.max(W, H), r = v => +v.toFixed(5); this.guides = null;
    if (h === 'mv') { let x = o.x + to[0] - from[0], y = o.y + to[1] - from[1]; if (shift) Math.abs((x - o.x) * W) > Math.abs((y - o.y) * H) ? y = o.y : x = o.x; const g = this.guides = {}, mx = c.x + c.w / 2, my = c.y + c.h / 2, near = 7 * app.L.dpr / app.L.s; if (!free) { if (Math.abs(x - mx) * W < near) x = g.x = mx; if (Math.abs(y - my) * H < near) y = g.y = my; } return { x: r(clamp(x, -3, 4)), y: r(clamp(y, -3, 4)) }; }
    const [px, py] = toLayer(o, to[0] * W, to[1] * H, W, H), a = o.rot * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a), [w, ht] = layerSize(o);
    if (h === 'rot') { let d = o.rot + Math.atan2(px, -py) * 180 / Math.PI; d = shift ? Math.round(d / 15) * 15 : Math.abs(d - Math.round(d / 90) * 90) < 2 ? Math.round(d / 90) * 90 : d; d = ((d + 180) % 360 + 360) % 360 - 180; return { rot: +d.toFixed(1) }; }
    // つかんだ角や辺の反対側を動かさずに拡縮する
    const sx = h.includes('e') ? 1 : h.includes('w') ? -1 : 0, sy = h.includes('s') ? 1 : h.includes('n') ? -1 : 0, ax = -sx * w / 2, ay = -sy * ht / 2; let nw = sx ? Math.max(.004, (px - ax) * sx) : w, nh = sy ? Math.max(.004, (py - ay) * sy) : ht;
    if (sx && sy && (o.type !== 'shape' || shift)) { const k = Math.max(.02, ((px - ax) * sx * w + (py - ay) * sy * ht) / (w * w + ht * ht)); nw = w * k; nh = ht * k; }
    const k = nw / w, mx = ax + sx * nw / 2, my = ay + sy * nh / 2, pos = { x: r(o.x + (cs * mx - sn * my) * L / W), y: r(o.y + (sn * mx + cs * my) * L / H) }; return o.type === 'text' ? { ...pos, size: r(clamp(o.size * k, .002, 2)) } : { ...pos, w: r(clamp(nw, .002, 10)), h: r(clamp(nh, .002, 10)) };
  }
  end(cancel) {
    const A = this.act, { app, p } = this; this.act = null; this.guides = null; if (!A) return;
    if (A.k === 'layer') { const l = this.layerNow(); if (cancel) { if (l) Object.assign(l, A.o); this.draw(); return; } if (A.moved && l) this.doneOne(A.h === 'mv' ? 'レイヤーを移動' : A.h === 'rot' ? 'レイヤーを回転' : 'レイヤーの大きさ'); return; }
    if (A.k !== 'sel' || cancel) return; const M = mapper(p, p.edit), [w, h] = maskSize(p), L = app.L, a = A.pts[0], b = A.pts.at(-1), small = A.tool === 'lasso' ? A.pts.length < 4 : Math.hypot((b[0] - a[0]) * L.w, (b[1] - a[1]) * L.h) < 6 * L.dpr;
    if (A.tool === 'wand') { if (a[0] >= 0 && a[1] >= 0 && a[0] <= 1 && a[1] <= 1) this.wand(...M.to(...a), A.how); return; }
    if (small) { if (A.how === 'new' && p.edit.sel) this.setSel(null, '選択を解除'); return; } // 何もない所のクリックは解除
    const clip = ([u, v]) => [clamp(u, 0, 1), clamp(v, 0, 1)], P = this.draft(A).map(c => M.to(...clip(c))); if (A.tool === 'subject') this.subject(P, A.how); else this.applySel(polygon(P, w, h), A.how, `${SEL[A.tool]}で選択`);
  }
  dbl(e) { if (this.app.tab === 'select') return true; if (this.app.tab !== 'layer' || !this.layerNow()) return false; const t = this.$('#layer-text'); if (t) { t.focus(); t.select(); } return true; }
  escape() { const { app, p } = this; if (app.quad) { app.quad = null; this.rebuild(); this.draw(); return true; } if (app.warpTool) { app.warpTool = null; this.rebuild(); this.draw(); return true; } if (app.tab === 'select' && p.edit.sel) { this.setSel(null, '選択を解除'); return true; } if (app.tab === 'layer' && app.layer) { app.layer = null; this.rebuild(); this.draw(); return true; } return false; }
  keys(e) {
    const { app, p } = this, l = app.tab === 'layer' ? this.layerNow() : null; if (!l) return {}; const nud = (x, y) => () => { const [W, H] = oriented(p, p.edit), k = (e.shiftKey ? 10 : 1) * Math.max(1, app.L.dpr / app.L.s); l.x += x * k / W; l.y += y * k / H; this.done('レイヤーを移動'); };
    return { delete: () => this.dropLayer(l.id), backspace: () => this.dropLayer(l.id), ...(l.type === 'fill' ? {} : { arrowleft: nud(-1, 0), arrowright: nud(1, 0), arrowup: nud(0, -1), arrowdown: nud(0, 1) }) };
  }
  ctrlKeys(e) { const { app, p } = this; return app.tab === 'select' ? { a: () => this.all(), d: () => p.edit.sel && this.setSel(null, '選択を解除'), j: () => p.edit.sel && this.toLayer(), ...(e.shiftKey ? { i: () => this.change('選択を反転', invert) } : {}) } : {}; }
}
