// AIからの依頼をこのタブで実行する。GUIと同じ編集状態・履歴を使う。
import { PARAM, PRESETS, MASK_PARAMS, MASK_TYPES, MAX_MASKS, defaults, merge, diff, lookOnly, cleanMask, clone } from './params.js';
import { effectiveCrop, outputSize, oriented } from './engine.js';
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
    const [W, H] = outputSize(p, e), r = region ?? { x: 0, y: 0, w: 1, h: 1 }, k = Math.min(1, long / Math.max(W * r.w, H * r.h)), w = Math.max(1, Math.round(W * r.w * k)), h = Math.max(1, Math.round(H * r.h * k));
    const px = this.app.engine.read(p, e, w, h, r), c = new OffscreenCanvas(w, h); c.getContext('2d').putImageData(new ImageData(px, w, h), 0, 0);
    let q = .86, blob; do { blob = await c.convertToBlob({ type: 'image/jpeg', quality: q }); q -= .15; } while (blob.size > 650000 && q > .3);
    return { image: { type: 'image', data: await b64(blob), mimeType: 'image/jpeg' }, stats: toneStats(px), w, h };
  }
  masksOut(p, e) { // 保存は全体座標、AIには見えている範囲の座標で伝える
    const c = effectiveCrop(e, ...oriented(p, e)), f = v => +v.toFixed(3);
    return e.masks.map(m => { const o = { id: m.id, type: m.type, name: m.name, on: m.on, invert: m.invert };
      if (m.type === 'linear') Object.assign(o, { x0: f((m.x0 - c.x) / c.w), y0: f((m.y0 - c.y) / c.h), x1: f((m.x1 - c.x) / c.w), y1: f((m.y1 - c.y) / c.h) });
      if (m.type === 'radial') Object.assign(o, { cx: f((m.cx - c.x) / c.w), cy: f((m.cy - c.y) / c.h), rx: f(m.rx / c.w), ry: f(m.ry / c.h), feather: m.feather });
      if (m.lumMin > 0) o.lumMin = m.lumMin; if (m.lumMax < 100) o.lumMax = m.lumMax;
      for (const q of MASK_PARAMS) if (m[q.key]) o[q.key] = m[q.key]; return o; });
  }
  info(p, e) {
    const m = p.meta, s = diff(e, defaults(p.kind)); if (s.masks) s.masks = this.masksOut(p, e);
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
  async do_export_photo({ format = 'jpeg', quality = 92, longEdge = null }) { const p = this.need(); await this.app.untilFull(p); const r = await exportPhoto(this.app.engine, p, clone(p.edit), { format, quality, longEdge }); download(r); this.app.said(`${r.name} を書き出しました`); return [text({ saved: r.name, size: [r.w, r.h], megabytes: +(r.blob.size / 1e6).toFixed(1), where: "The person's browser downloads folder" })]; }
}
function app_before(p) { const d = defaults(p.kind); for (const k of ['crop', 'angle', 'rotate', 'flipH', 'distortion']) d[k] = p.edit[k]; return d; }
export { app_before as beforeEdit };
/** 変更点を短い日本語で */
export function describe(a, b) {
  const o = [];
  for (const k in PARAM) if (a[k] !== b[k]) { const q = PARAM[k], v = b[k], pre = k.startsWith('sat') && k !== 'saturation' ? 'の彩度' : k.startsWith('lum') ? 'の輝度' : k.startsWith('hue') ? 'の色相' : '', gr = k.startsWith('grade') ? { S: 'シャドウ', M: '中間調', H: 'ハイライト' }[k[5]] + 'の' : ''; o.push(`${gr}${q.label}${pre} ${v === null ? '撮影時' : k === 'temp' ? v + 'K' : v > 0 && q.min < 0 ? '+' + v : String(v).replace('-', '−')}`); }
  if (JSON.stringify(a.curve) !== JSON.stringify(b.curve)) o.push('トーンカーブ'); if (JSON.stringify(a.crop) !== JSON.stringify(b.crop)) o.push('切り抜き');
  if (a.monochrome !== b.monochrome) o.push(b.monochrome ? 'モノクロ' : 'カラー'); if (a.rotate !== b.rotate || a.flipH !== b.flipH) o.push('回転と反転'); if (JSON.stringify(a.masks) !== JSON.stringify(b.masks)) o.push('部分補正');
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
