// AIからの依頼をこのタブで実行する。GUIと同じ編集状態・履歴を使う。
import { FIT, LAYER_TYPES, cleanLayer, cleanWarp, WARPS, MAX_WARPS, PARAM, PRESETS, cleanHeal, MAX_HEALS, MASK_PARAMS, MASK_TYPES, MAX_MASKS, defaults, merge, diff, lookOnly, cleanMask, clone } from './params.js';
import { mapper, effectiveCrop, outputSize, oriented, toSource } from './geom.js';
import { maskSize, invert, polygon, blur, grow, coverage } from './mask.js';
import { layerSize } from './layers.js';
import { exportPhoto, download } from './export.js';

const b64 = async blob => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); return btoa(s); };
const text = o => ({ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o) });
export function toneStats(px) {
  const H = new Uint32Array(256); let n = 0, lo = 0, hi = 0, sum = 0, r = 0, g = 0, b = 0;
  for (let i = 0; i < px.length; i += 4) { if (!px[i + 3]) continue; const y = (px[i] * 54 + px[i + 1] * 183 + px[i + 2] * 19) >> 8; H[y]++; n++; sum += y; r += px[i]; g += px[i + 1]; b += px[i + 2]; if (Math.max(px[i], px[i + 1], px[i + 2]) <= 1) lo++; if (Math.min(px[i], px[i + 1], px[i + 2]) >= 254) hi++; }
  const q = f => { let a = 0; for (let i = 0; i < 256; i++) if ((a += H[i]) >= n * f) return i; return 255; }; n ||= 1;
  return { mean: Math.round(sum / n), p5: q(.05), p50: q(.5), p95: q(.95), blackClippedPct: +(lo / n * 100).toFixed(2), whiteClippedPct: +(hi / n * 100).toFixed(2), meanRGB: [r, g, b].map(x => Math.round(x / n)) };
}

export class Agent {
  constructor(app) { this.app = app; }
  need() { const p = this.app.current; if (!p) throw new Error('No photo is open. Ask the person to drop a RAW file into Genzoya (or press the sample button).'); if (!p.tex) throw new Error('The photo is still being read. Try again in a few seconds.'); return p; }
  async picture(p, e, long = 1024, region) {
    await this.app.healed(p, e);
    const [W, H] = outputSize(p, e), r = region ?? { x: 0, y: 0, w: 1, h: 1 }, k = Math.min(1, long / Math.max(W * r.w, H * r.h)), w = Math.max(1, Math.round(W * r.w * k)), h = Math.max(1, Math.round(H * r.h * k));
    const px = this.app.engine.read(p, e, w, h, r, { checker: !!e.cut }), c = new OffscreenCanvas(w, h); c.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
    let q = .86, blob; do { blob = await c.convertToBlob({ type: 'image/jpeg', quality: q }); q -= .15; } while (blob.size > 650000 && q > .3);
    return { image: { type: 'image', data: await b64(blob), mimeType: 'image/jpeg' }, stats: toneStats(px), w, h };
  }
  masksOut(p, e) { // 保存は全体座標、AIには見えている範囲の座標で伝える
    const c = effectiveCrop(e, ...oriented(p, e)), f = v => +v.toFixed(3);
    return e.masks.map(m => { const o = { id: m.id, type: m.type, name: m.name, on: m.on, invert: m.invert };
      if (m.type === 'linear') Object.assign(o, { x0: f((m.x0 - c.x) / c.w), y0: f((m.y0 - c.y) / c.h), x1: f((m.x1 - c.x) / c.w), y1: f((m.y1 - c.y) / c.h) });
      if (m.type === 'radial') Object.assign(o, { cx: f((m.cx - c.x) / c.w), cy: f((m.cy - c.y) / c.h), rx: f(m.rx / c.w), ry: f(m.ry / c.h), feather: m.feather });
      if (m.type === 'area') o.feather = m.feather; if (m.type === 'brush') { o.strokes = m.strokes.length; o.feather = m.feather; }
      if (m.lumMin > 0) o.lumMin = m.lumMin; if (m.lumMax < 100) o.lumMax = m.lumMax;
      for (const q of MASK_PARAMS) if (m[q.key]) o[q.key] = m[q.key]; return o; });
  }
  layersOut(p, e) { // 下にあるものから順に、見えている範囲の座標で伝える
    const [W, H] = oriented(p, e), L = Math.max(W, H), c = effectiveCrop(e, W, H), f = v => +v.toFixed(3);
    return e.layers.map(l => { const { id, type, name, on, under, opacity, blend, x, y, rot } = l, s = layerSize(l), o = { id, type, name: name || undefined, hidden: !on || undefined, behindPhoto: under || undefined, opacity, blend }; if (s) Object.assign(o, { x: f((x - c.x) / c.w), y: f((y - c.y) / c.h), rot, width: f(s[0] * L / (c.w * W)), height: f(s[1] * L / (c.h * H)) }); for (const k of ['text', 'font', 'color', 'shape', 'vertical', 'stroke', 'shadow', 'gradient', ...FIT.map(q => q.key)]) if (l[k]) o[k] = l[k]; if (l.mask) o.mask = l.maskInvert ? 'hidden inside selection' : 'visible inside selection'; return o; });
  }
  info(p, e) {
    const m = p.meta, s = diff(e, defaults(p.kind)); if (s.masks) s.masks = this.masksOut(p, e); if (s.heals) s.heals = `${s.heals.length} removal strokes`; if (s.warp) s.warp = `${s.warp.length} warp strokes`; if (s.layers) s.layers = this.layersOut(p, e); if (s.cut) s.cut = 'background removed (transparent)'; if (s.sel) s.sel = 'an area is selected'; if (s.persp) s.persp = 'corrected from 4 corners';
    const [w, h] = outputSize(p, e);
    return { photo: { id: p.id, name: p.name, size: [w, h], camera: m?.camera, lens: m?.lens || undefined, iso: m?.iso, aperture: m?.aperture, shutter: m?.shutter, focalLength: m?.focal, taken: m?.date?.toISOString(), asShotWhiteBalance: p.profile.asShot }, changedSettings: s, note: 'Settings not listed are at their defaults.' };
  }
  async result(p, show = true, extra = {}) {
    const i = { ...this.info(p, p.edit), ...extra };
    if (show === false) return [text(i)];
    const v = await this.picture(p, p.edit); return [text({ ...i, statistics: v.stats }), v.image];
  }
  async call(name, a = {}) {
    const { app } = this, fn = this['do_' + name]; if (!fn) throw new Error(`Unknown tool ${name}`);
    if (app.busyWithInput?.()) await new Promise(r => setTimeout(r, 400));
    return fn.call(this, a);
  }
  async do_view_photo({ before, region, longEdge = 1024 }) {
    const p = this.need(), long = Math.min(1600, Math.max(256, longEdge)); let r;
    if (region) { const x = Math.min(.98, Math.max(0, region.x)), y = Math.min(.98, Math.max(0, region.y)); r = { x, y, w: Math.min(1 - x, Math.max(.02, region.w)), h: Math.min(1 - y, Math.max(.02, region.h)) }; }
    const v = await this.picture(p, before ? app_before(p) : p.edit, long, r); return [text({ ...this.info(p, p.edit), showing: before ? 'before edits' : 'current edit', region: r, statistics: v.stats }), v.image];
  }
  async do_adjust({ settings, note, preview }) { const p = this.need(), e = merge(p.edit, settings); this.app.commit(e, note ? String(note).slice(0, 120) : null, 'ai'); return this.result(p, preview); }
  async do_compare_variants({ variants }) {
    const p = this.need(); if (!Array.isArray(variants) || variants.length < 2 || variants.length > 4) throw new Error('Pass 2 to 4 variants');
    const es = variants.map(v => merge(p.edit, v.settings)), cells = [];
    for (const e of es) { const [W, H] = outputSize(p, e), k = Math.min(1, 640 / Math.max(W, H)), w = Math.round(W * k), h = Math.round(H * k), px = this.app.engine.read(p, e, w, h); cells.push({ w, h, px }); }
    const cw = Math.max(...cells.map(c => c.w)), ch = Math.max(...cells.map(c => c.h)) + 30, cols = cells.length === 3 && ch < cw ? 1 : 2, rows = Math.ceil(cells.length / cols);
    const c = new OffscreenCanvas(cw * cols + 8 * (cols - 1), ch * rows), g = c.getContext('2d'); g.fillStyle = '#474747'; g.fillRect(0, 0, c.width, c.height); g.font = '18px sans-serif';
    cells.forEach((q, i) => { const x = (i % cols) * (cw + 8), y = Math.floor(i / cols) * ch; g.putImageData(new ImageData(q.px, q.w, q.h), x, y + 28); g.fillStyle = '#fff'; g.fillText(`${i + 1}. ${String(variants[i].label ?? '').slice(0, 40)}`, x + 6, y + 20); });
    return [text(cells.map((q, i) => ({ variant: i + 1, label: variants[i].label, statistics: toneStats(q.px) }))), { type: 'image', data: await b64(await c.convertToBlob({ type: 'image/jpeg', quality: .82 })), mimeType: 'image/jpeg' }];
  }
  async do_auto_adjust({ preview }) { const p = this.need(); this.app.commit(merge(p.edit, this.app.auto(p)), '自動補正', 'ai'); return this.result(p, preview); }
  async do_set_mask({ id, preview, ...m }) {
    const p = this.need(), e = clone(p.edit), old = id && e.masks.find(x => x.id === id); if (id && !old) throw new Error(`No mask with id ${id}`);
    if (!old && e.masks.length >= MAX_MASKS) throw new Error(`At most ${MAX_MASKS} masks`);
    const c = effectiveCrop(e, ...oriented(p, e));
    for (const k of ['x0', 'x1', 'cx']) if (typeof m[k] === 'number') m[k] = c.x + m[k] * c.w; for (const k of ['y0', 'y1', 'cy']) if (typeof m[k] === 'number') m[k] = c.y + m[k] * c.h;
    if (typeof m.rx === 'number') m.rx *= c.w; if (typeof m.ry === 'number') m.ry *= c.h;
    const n = cleanMask(m, old); if (old) e.masks[e.masks.indexOf(old)] = n; else e.masks.push(n);
    this.app.commit(e, `部分補正「${n.name || MASK_TYPES[n.type]}」`, 'ai'); return this.result(p, preview, { mask: n.id });
  }
  async do_remove_object({ points, radius, note, preview }) {
    const p = this.need(), e = clone(p.edit); if (e.heals.length >= MAX_HEALS) throw new Error(`At most ${MAX_HEALS} removal strokes`);
    if (!Array.isArray(points) || !points.length || points.some(q => !Array.isArray(q) || q.length !== 2 || !q.every(v => typeof v === 'number' && v >= 0 && v <= 1))) throw new Error('points must be [x,y] pairs from 0 to 1'); if (typeof radius !== 'number' || !(radius > 0)) throw new Error('radius must be a positive number');
    const [w, h] = outputSize(p, e); e.heals.push(cleanHeal({ r: radius * Math.max(w, h) / Math.max(p.w, p.h), pts: points.map(([x, y]) => toSource(p, e, x, y)) }));
    this.app.commit(e, note ? String(note).slice(0, 120) : '不要なものを消す', 'ai'); await this.app.healed(p); return this.result(p, preview);
  }
  /* ---- 選択範囲、レイヤー、変形 ---- */
  async do_select_area({ method, mode = 'new', box, points, tolerance = 20, contiguous = true, amount = 8, preview }) {
    const p = this.need(), { studio: S } = this.app, [w, h] = maskSize(p), M = mapper(p, p.edit), inside = a => { if (!Array.isArray(a) || a.length !== 2 || !a.every(v => typeof v === 'number' && v >= 0 && v <= 1)) throw new Error('points must be [x,y] pairs from 0 to 1'); return M.to(...a); }; if (!['new', 'add', 'sub'].includes(mode)) throw new Error('mode must be new, add or sub');
    const round = (tool, b) => { if (!b) throw new Error('box is required'); for (const k of ['x', 'y', 'w', 'h']) if (typeof b[k] !== 'number') throw new Error('box needs x, y, w, h'); const c = v => Math.min(1, Math.max(0, v)); return S.draft({ tool, pts: [[c(b.x), c(b.y)], [c(b.x + b.w), c(b.y + b.h)]] }).map(a => inside(a.map(c))); }, need = async f => { if (!await f) throw new Error('Nothing is selected yet'); };
    await this.app.untilFull(p);
    if (method === 'subject') await S.subject(box && round('rect', box), mode, 'ai'); else if (method === 'rect' || method === 'ellipse') await S.applySel(polygon(round(method, box), w, h), mode, '範囲を選択', 'ai');
    else if (method === 'polygon') { if (!Array.isArray(points) || points.length < 3 || points.length > 400) throw new Error('polygon needs 3-400 points'); await S.applySel(polygon(points.map(inside), w, h), mode, '範囲を選択', 'ai'); } else if (method === 'color') { if (!points?.length) throw new Error('color needs one point'); await S.wand(...inside(points[0]), mode, Math.min(100, Math.max(1, tolerance)), contiguous, 'ai', '似た色を選択'); }
    else if (method === 'all') S.all('ai'); else if (method === 'none') S.setSel(null, '選択を解除', 'ai'); else if (method === 'invert') await need(S.change('選択を反転', invert, 'ai')); else if (method === 'expand') await need(S.change('選択を広げる', (a, w, h) => grow(a, w, h, amount), 'ai')); else if (method === 'contract') await need(S.change('選択を縮める', (a, w, h) => grow(a, w, h, -amount), 'ai')); else if (method === 'feather') await need(S.change('選択の境目をぼかす', (a, w, h) => blur(a, w, h, amount), 'ai')); else throw new Error('Unknown method');
    const a = await S.selData(p), o = { selection: a ? { coversPctOfPhoto: +(coverage(a) * 100).toFixed(1) } : 'nothing selected' }; if (preview === false || !a) return [text(o)];
    const e = clone(p.edit); e.layers = []; e.cut = null; e.masks = [cleanMask({ type: 'area', area: e.sel })]; await this.app.store.ready(e); const [W, H] = outputSize(p, e), k = Math.min(1, 900 / Math.max(W, H)), cw = Math.round(W * k), ch = Math.round(H * k), px = this.app.engine.read(p, e, cw, ch, undefined, { showMask: e.masks[0].id }), c = new OffscreenCanvas(cw, ch); c.getContext('2d').putImageData(new ImageData(px, cw, ch), 0, 0);
    return [text({ ...o, note: 'The selected area is tinted red in this picture only.' }), { type: 'image', data: await b64(await c.convertToBlob({ type: 'image/jpeg', quality: .82 })), mimeType: 'image/jpeg' }];
  }
  async do_use_selection({ action, settings = {}, preview }) {
    const p = this.need(), S = this.app.studio, x = {}; if (action === 'restore_background') { if (!p.edit.cut) throw new Error('The background has not been removed'); this.app.commit({ ...clone(p.edit), cut: null }, '背景を元に戻す', 'ai'); return this.result(p, preview); }
    if (!await S.selData(p)) throw new Error('Select something first with select_area'); const { type: _, area: __, id: ___, ...set } = settings;
    if (action === 'adjust') x.mask = S.toMask(set, 'ai'); else if (action === 'blur_background') x.mask = S.blurBack(typeof set.blur === 'number' ? set.blur : 50, 'ai'); else if (action === 'remove_background') S.cutOut({}, 'ai'); else if (action === 'copy_to_layer') x.layer = await S.toLayer('ai'); else if (action === 'crop') await S.cropTo('ai'); else throw new Error('Unknown action'); return this.result(p, preview, x);
  }
  async do_set_layer({ id, preview, width, height, fontSize, selectionMask, behindPhoto, order, ...o }) {
    const p = this.need(), e = clone(p.edit), old = id && e.layers.find(l => l.id === id); if (id && !old) throw new Error(`No layer with id ${id}`); if (!old && o.type === 'image') throw new Error('The person adds picture layers themselves in the レイヤー tab (写真を重ねる). You can move and style them afterwards, or use use_selection copy_to_layer.');
    const [W, H] = oriented(p, e), L = Math.max(W, H), c = effectiveCrop(e, W, H), num = v => typeof v === 'number'; if (num(o.x)) o.x = c.x + o.x * c.w; if (num(o.y)) o.y = c.y + o.y * c.h; if (!old) { o.x ??= c.x + c.w / 2; o.y ??= c.y + c.h / 2; } if (num(width)) o.w = width * c.w * W / L; if (num(height)) o.h = height * c.h * H / L; if (old?.type === 'image' && num(width) !== num(height)) { if (num(width)) o.h = o.w * old.h / old.w; else o.w = o.h * old.w / old.h; }
    if (num(fontSize)) o.size = fontSize * c.h * H / L; if (behindPhoto !== undefined) o.under = behindPhoto; for (const k of ['src', 'mask', 'size']) if (k !== 'size') delete o[k]; if (selectionMask === 'none') o.mask = null; else if (selectionMask) { if (!e.sel) throw new Error('Select something first with select_area'); o.mask = e.sel; o.maskInvert = selectionMask === 'hide_inside'; }
    const was = old && e.layers.indexOf(old), n = cleanLayer(o, old); if (old) e.layers[was] = n; else { if (this.app.studio.full('ai')) return; e.layers.push(n); } if (order === 'front' || order === 'back') { e.layers = e.layers.filter(l => l !== n); order === 'front' ? e.layers.push(n) : e.layers.unshift(n); }
    this.app.commit(e, `レイヤー「${n.name || (n.type === 'text' ? n.text.slice(0, 12) : LAYER_TYPES[n.type])}」`, 'ai'); return this.result(p, preview, { layer: n.id });
  }
  async do_blend_layer({ id, strength = 1, preview }) { const p = this.need(), l = p.edit.layers.find(x => x.id === id); if (!l) throw new Error(`No layer with id ${id}`); if (typeof strength !== 'number') throw new Error('strength must be a number'); const set = await this.app.studio.blendIn(id, 'ai', strength); return this.result(p, preview, { layer: id, matched: set }); }
  async do_remove_layer({ id, preview }) { const p = this.need(); if (!p.edit.layers.some(l => l.id === id)) throw new Error(`No layer with id ${id}`); this.app.studio.dropLayer(id, 'ai'); return this.result(p, preview); }
  async do_warp({ tool, points, radius, strength = .5, note, preview }) {
    const p = this.need(), e = clone(p.edit); if (e.warp.length >= MAX_WARPS) throw new Error(`At most ${MAX_WARPS} warp strokes`); if (!Array.isArray(points) || !points.length || points.some(a => !Array.isArray(a) || a.length !== 2 || !a.every(v => typeof v === 'number' && v >= 0 && v <= 1))) throw new Error('points must be [x,y] pairs from 0 to 1'); if (tool === 'push' && points.length < 2) throw new Error('push needs at least two points'); if (!(radius > 0)) throw new Error('radius must be a positive number');
    const [w, h] = outputSize(p, e), M = mapper(p, e); let pts = points.map(a => M.toFlat(...a)); if (tool !== 'push') { const n = Math.max(1, Math.min(20, Math.floor(400 / pts.length))); pts = pts.flatMap(a => Array(n).fill(a)); } // 1点につき、しばらく押さえ続けたのと同じだけ効かせる
    e.warp.push(cleanWarp({ tool, r: radius * Math.max(w, h) / Math.max(p.w, p.h), k: strength, pts })); this.app.commit(e, note ? String(note).slice(0, 120) : `ゆがみ: ${WARPS[tool]}`, 'ai'); return this.result(p, preview);
  }
  async do_fix_perspective({ corners, note, preview }) { const p = this.need(); if (!Array.isArray(corners) || corners.length !== 4 || corners.some(a => !Array.isArray(a) || a.length !== 2 || !a.every(v => typeof v === 'number' && v >= 0 && v <= 1))) throw new Error('corners must be four [x,y] pairs from 0 to 1'); const c = effectiveCrop(p.edit, ...oriented(p, p.edit)); this.app.studio.applyQuad(corners.map(([x, y]) => [c.x + x * c.w, c.y + y * c.h]), 'ai', note ? String(note).slice(0, 120) : undefined); return this.result(p, preview); }
  async do_remove_mask({ id }) { const p = this.need(), e = clone(p.edit), i = e.masks.findIndex(x => x.id === id); if (i < 0) throw new Error(`No mask with id ${id}`); e.masks.splice(i, 1); this.app.commit(e, '部分補正を削除', 'ai'); return this.result(p); }
  async do_apply_preset({ preset, preview }) { const p = this.need(), q = PRESETS.find(x => x.id === preset); if (!q) throw new Error('Unknown preset'); this.app.commit(merge(p.edit, q.set), `プリセット「${q.name}」`, 'ai'); return this.result(p, preview); }
  async do_history({ action, preview }) {
    const p = this.need();
    if (action === 'reset') this.app.commit(defaults(p.kind), 'すべてリセット', 'ai'); else if (action === 'undo' || action === 'redo') { if (!this.app.step(action === 'undo' ? -1 : 1)) throw new Error(`Nothing to ${action}`); } else throw new Error('action must be undo, redo or reset');
    return this.result(p, preview);
  }
  async do_list_photos() { return [text(this.app.photos.map(p => ({ id: p.id, name: p.name, open: p === this.app.current, edited: Object.keys(diff(p.edit, defaults(p.kind))).length > 0, camera: p.meta?.camera, iso: p.meta?.iso, taken: p.meta?.date?.toISOString() })))]; }
  async do_open_photo({ id, preview }) { const p = this.app.photos.find(x => x.id === id); if (!p) throw new Error(`No photo with id ${id}`); await this.app.open(p); if (!p.tex) throw new Error(p.error || 'Could not read this photo'); return this.result(p, preview); }
  async do_copy_look({ to }) { const p = this.need(), t = this.app.photos.filter(x => x !== p && (!to || to.includes(x.id))); this.app.copyLook(p, t, 'ai'); return [text({ copiedTo: t.map(x => x.name) })]; }
  async do_export_photo({ format = 'jpeg', quality = 92, longEdge = null }) { const p = this.need(); await this.app.untilFull(p); await this.app.healed(p); const r = await exportPhoto(this.app.engine, p, clone(p.edit), { format, quality, longEdge }); download(r); this.app.said(`${r.name} を書き出しました`); return [text({ saved: r.name, size: [r.w, r.h], megabytes: +(r.blob.size / 1e6).toFixed(1), where: "The person's browser downloads folder" })]; }
}
function app_before(p) { const d = defaults(p.kind); for (const k of ['crop', 'angle', 'rotate', 'flipH', 'distortion', 'perspV', 'perspH', 'persp']) d[k] = p.edit[k]; return d; }
export { app_before as beforeEdit };
/** 変更点を短い日本語で */
export function describe(a, b) {
  const o = [];
  for (const k in PARAM) if (a[k] !== b[k]) { const q = PARAM[k], v = b[k], pre = k.startsWith('sat') && k !== 'saturation' ? 'の彩度' : k.startsWith('lum') ? 'の輝度' : k.startsWith('hue') ? 'の色相' : '', gr = k.startsWith('grade') ? { S: 'シャドウ', M: '中間調', H: 'ハイライト' }[k[5]] + 'の' : ''; o.push(`${gr}${q.label}${pre} ${v === null ? '撮影時' : k === 'temp' ? v + 'K' : v > 0 && q.min < 0 ? '+' + v : String(v).replace('-', '−')}`); }
  if (JSON.stringify(a.curve) !== JSON.stringify(b.curve)) o.push('トーンカーブ'); if (JSON.stringify(a.crop) !== JSON.stringify(b.crop)) o.push('切り抜き');
  if (a.monochrome !== b.monochrome) o.push(b.monochrome ? 'モノクロ' : 'カラー'); if (a.rotate !== b.rotate || a.flipH !== b.flipH) o.push('回転と反転'); if (JSON.stringify(a.masks) !== JSON.stringify(b.masks)) o.push('部分補正'); if (JSON.stringify(a.heals) !== JSON.stringify(b.heals)) o.push('不要なものを消す');
  for (const [k, n] of [['persp', '遠近の補正'], ['warp', 'ゆがみ'], ['layers', 'レイヤー'], ['cut', '背景の切り抜き'], ['sel', '選択範囲']]) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) o.push(n);
  return o.length > 3 ? `${o.slice(0, 3).join('、')} ほか${o.length - 3}項目` : o.join('、') || '変更なし';
}

/** 中継サーバーとの接続。鍵はこのタブだけが持ち、URLには鍵のハッシュだけが載る */
export class Link {
  constructor(relay, agent, onState) { this.relay = relay; this.agent = agent; this.onState = onState; this.on = false; this.calls = 0; }
  async start(fresh) {
    let key = !fresh && localStorage.getItem('gz.key'); if (!key) { key = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join(''); localStorage.setItem('gz.key', key); }
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))), id = [...d.slice(0, 16)].map(x => x.toString(16).padStart(2, '0')).join('');
    this.stop(); this.on = true; this.key = key; this.id = id; this.url = `${this.relay}/${id}/mcp`; this.wait = 500; this.#open();
  }
  stop() { this.on = false; clearTimeout(this.timer); clearInterval(this.ping); const w = this.ws; this.ws = null; w?.close(); this.onState('off'); }
  #open() {
    this.onState('connecting'); const ws = this.ws = new WebSocket(`${this.relay.replace(/^http/, 'ws')}/${this.id}/tab`, ['genzoya', this.key]);
    ws.onopen = () => { this.wait = 500; this.onState('ready'); clearInterval(this.ping); this.ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), 25000); };
    ws.onmessage = async ({ data }) => {
      if (data === 'pong') return; const m = JSON.parse(data); this.onState('working', m.name); let r;
      try { r = { content: await this.agent.call(m.name, m.args) }; } catch (e) { r = { content: [text(e.message)], isError: true }; }
      this.calls++; if (ws.readyState === 1) ws.send(JSON.stringify({ id: m.id, result: r })); this.onState('ready');
    };
    ws.onclose = e => { clearInterval(this.ping); if (this.ws !== ws || !this.on) return; if (e.code === 4001) { this.on = false; this.ws = null; this.onState('replaced'); return; } this.onState('connecting', null, true); this.timer = setTimeout(() => this.#open(), this.wait = Math.min(15000, this.wait * 2)); };
  }
}
