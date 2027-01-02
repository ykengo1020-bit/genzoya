import { PARAM, COLORS, PRESETS, MASK_PARAMS, MASK_SHAPE, MASK_TYPES, MAX_MASKS, HEAL_MODES, MAX_HEALS, MAX_POINTS, cleanHeal, defaults, merge, diff, lookOnly, cleanMask, clone } from './params.js';
import { Engine } from './engine.js';
import { FULL, mapper, mul, hasPersp, effectiveCrop, outputSize, oriented } from './geom.js';
import { Store, usedAssets } from './store.js';
import { Studio } from './studio.js';
import { load, readThumb, isRaw, isPhoto } from './decode.js';
import { exportPhoto, download } from './export.js';
import { Agent, Link, describe, beforeEdit, toneStats } from './agent.js';
import { curveLUT, GREY } from './color.js';
import { RELAY } from './config.js';

const $ = s => document.querySelector(s), SVG = 'http://www.w3.org/2000/svg';
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) k in n && k !== 'list' ? n[k] = v : n.setAttribute(k, v); n.append(...kids.filter(x => x != null)); return n; };
const svg = (tag, props = {}) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(props)) n.setAttribute(k, v); return n; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const press = (box, attr, val) => box.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset[attr] === String(val)));

const stage = $('#stage'), canvas = $('#view'), overlay = $('#overlay');
const app = {
  photos: [], current: null, tab: 'adjust', dragging: false,
  view: { fit: true, scale: 1, x: .5, y: .5 }, clip: false, before: false, split: null, mask: null, showMask: false, picking: false, aspect: 'free', mixer: 'sat', grade: 'Shadow', curveCh: 'rgb',
  open: {}, size: { heal: 2, mask: 6, warp: 10, select: 4 }, healMode: 'fill', healSrc: null, healOff: null, srcPick: false, erase: false,
};
window.genzoya = app;

/* ---------- 描画 ---------- */
let raf = 0;
const draw = () => { raf ||= requestAnimationFrame(() => { raf = 0; paint(); }); };
function layout() {
  const p = app.current, dpr = devicePixelRatio || 1, W = Math.round(stage.clientWidth * dpr), H = Math.round(stage.clientHeight * dpr);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  if (!p?.tex) return null;
  const crop = app.tab === 'crop', [iw, ih] = crop ? oriented(p, p.edit) : outputSize(p, p.edit), pad = (crop ? 36 : 14) * dpr;
  const fit = Math.min((W - 2 * pad) / iw, (H - 2 * pad) / ih), v = app.view, s = v.fit || crop ? fit : v.scale, w = iw * s, h = ih * s;
  const place = (len, box, c) => len <= box ? (box - len) / 2 : clamp(box / 2 - c * len, box - len, 0);
  return { x: place(w, W, v.x), y: place(h, H, v.y), w, h, W, H, s, fit, dpr, crop };
}
// ドラッグ中にGPUが追いつかないときだけ、画質を一段ずつ下げる。離すと必ず元の画質で描き直す
const QUALITY = [1, .7, .5, .35]; let qi = 0, slow = 0, qSlow = false, wasDragging = false, pending = null, painted = '';
const idleMask = m => m && m.on && MASK_PARAMS.every(q => !m[q.key]);
function shownMask(p) { if (app.tab !== 'mask' || app.before) return null; const m = p.edit.masks.find(k => k.id === app.mask); return m && (app.showMask || idleMask(m)) ? m.id : null; }
function paint() {
  const p = app.current, L = app.L = layout(), gl = app.engine.gl;
  const clear = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); };
  if (!L) { painted = ''; clear(); paintOverlay(null); $('#split').hidden = true; return; }
  // 「消す」は計算できた分から反映し、残りは裏で計算する
  if (!app.engine.ensureHeals(p, app.before ? [] : p.edit.heals) && !p.loading && !p.healing) startHeal(p);
  // 枠や円の線は、写真の現像を待たずに必ず指へ追従させる
  paintOverlay(L);
  const splitOn = app.split !== null && !L.crop, sp = $('#split'); sp.hidden = !splitOn; if (splitOn) { sp.style.left = app.split * 100 + '%'; sp.setAttribute('aria-valuenow', Math.round(app.split * 100)); }
  if (app.dragging && !wasDragging) { if (!qSlow && qi) qi--; qSlow = false; } wasDragging = app.dragging;
  if (pending) {
    const ready = pending.ready(), ms = performance.now() - pending.t;
    if (app.dragging && !ready) { draw(); return; }
    slow = app.dragging && ms > 22 && ms < 400 ? slow + 1 : 0; if (slow > 2 && qi < QUALITY.length - 1) { qi++; qSlow = true; slow = 0; } // 一瞬の遅れでは下げない
    pending = null;
  }
  const q = app.dragging && !splitOn && !app.before ? QUALITY[qi] : 1, show = shownMask(p);
  // 切り抜き画面の写真は枠の位置に左右されないので、枠を動かすだけなら現像し直さない
  const e = L.crop ? { ...p.edit, crop: 0 } : p.edit, key = JSON.stringify([p.id, p.version, p.baseEV, app.store.version, { ...e, sel: 0 }, L, q, show, app.clip, app.before, splitOn && app.split]);
  if (key !== painted) {
    painted = key; clear();
    const x0 = Math.max(0, Math.round(L.x)), y0 = Math.max(0, Math.round(L.y)), x1 = Math.min(L.W, Math.round(L.x + L.w)), y1 = Math.min(L.H, Math.round(L.y + L.h));
    const part = (e, a, b, slot) => { if (b <= a || y1 <= y0) return; const w = b - a, h = y1 - y0, r = { x: (a - L.x) / L.w, y: (y0 - L.y) / L.h, w: w / L.w, h: h / L.h }, opt = { frame: L.crop, clip: app.clip, showMask: show, checker: !!e.cut, cell: 9 * L.dpr * (q < 1 ? q : 1) }; if (q < 1) app.engine.renderScaled(p, e, r, w, h, q, a, L.H - y1, opt); else app.engine.render(p, e, r, w, h, { ...opt, vp: [a, L.H - y1, w, h], slot }); };
    const was = { ...beforeEdit(p), heals: p.edit.heals, warp: p.edit.warp };
    if (app.before) part(beforeEdit(p), x0, x1, 'B');
    else if (splitOn) { const m = Math.round(clamp(app.split * L.W, x0, x1)); part(p.edit, m, x1, ''); part(was, x0, m, 'B'); }
    else part(p.edit, x0, x1, '');
    if (app.dragging) pending = app.engine.fence();
  }
  stats();
}
function startHeal(p) {
  p.healing = (async () => { const t = setTimeout(() => p === app.current && app.said('消しています', true), 250); await app.engine.heal(p, () => p.edit.heals); clearTimeout(t); p.healing = null; if (p === app.current) { if ($('#status').textContent === '消しています') app.said(null); draw(); } if (p.tex) thumb(p); })();
  return p.healing;
}
app.healed = async (p, e = p.edit) => { await app.store.ready(e); await app.untilFull(p); while (p.loading) await new Promise(r => setTimeout(r, 50)); if (p.healing) await p.healing; await app.engine.heal(p, () => e.heals); };
let statT = 0, statLast = 0, statBusy = false, statKey = '';
function stats() {
  clearTimeout(statT); if (statBusy || (app.dragging && app.tab === 'crop')) return; // 切り抜き中は離したときに1回だけ計算する
  const p = app.current; if (!p?.tex) return; const key = JSON.stringify([p.id, p.version, p.baseEV, app.store.version, app.before, { ...p.edit, sel: 0 }]); if (key === statKey) return;
  const wait = 70 - (performance.now() - statLast); if (wait > 0) { statT = setTimeout(stats, wait); return; }
  const [w, h] = outputSize(p, p.edit), k = 256 / Math.max(w, h); statLast = performance.now(); statBusy = true;
  app.engine.readAsync(p, app.before ? beforeEdit(p) : p.edit, Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)), FULL, { slot: 'H' }).then(px => {
    if (p !== app.current) return; statKey = key; app.px = px; histogram(); const t = toneStats(px); $('#facts').textContent = `${p.name}、${w}×${h}px。明るさの平均 ${t.mean}/255、白とび ${t.whiteClippedPct}%、黒つぶれ ${t.blackClippedPct}%`;
  }).catch(e => { statKey = key; console.error(e); }).finally(() => { statBusy = false; stats(); });
}

/* ---------- 編集と履歴 ---------- */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function live(patch) { const p = app.current; if (!p) return; Object.assign(p.edit, patch); draw(); sync(); }
app.commit = (edit, label, who = 'you', p = app.current) => {
  const prev = p.log[p.at].edit; if (same(edit, prev)) { p.edit = clone(edit); if (p === app.current) { draw(); sync(); } return; }
  const what = describe(prev, edit), last = p.log[p.at];
  p.log.length = p.at + 1;
  // 同じ項目を続けて動かしたら1件にまとめる
  if (!app.single && who === 'you' && last.who === 'you' && p.at > 0 && Date.now() - last.t < 1500 && Object.keys(diff(edit, prev)).join() === last.keys) { last.edit = clone(edit); last.t = Date.now(); last.label = label || describe(p.log[p.at - 1].edit, edit); }
  else { p.log.push({ edit: clone(edit), label: label || what, what, who, t: Date.now(), keys: Object.keys(diff(edit, prev)).join() }); if (p.log.length > 100) p.log.shift(); p.at = p.log.length - 1; }
  p.edit = clone(edit); if (p === app.current) lost(p);
  after(p); if (who === 'ai') ticket(label && !label.startsWith(what) ? `${label}(${what})` : label || what);
};
const done = label => app.current && app.commit(app.current.edit, label);
const doneOne = label => { app.single = true; try { done(label); } finally { app.single = false; } };
app.step = d => { const p = app.current; if (!p || !p.log[p.at + d]) return false; goto(p.at + d); return true; };
function goto(i) { const p = app.current; $('#ticket').hidden = true; p.at = i; p.edit = clone(p.log[i].edit); lost(p); after(p); }
const lost = p => { if (!p.edit.masks.some(m => m.id === app.mask)) app.mask = null; if (!p.edit.layers.some(l => l.id === app.layer)) app.layer = null; };
function after(p) {
  try { const d = diff(p.edit, defaults(p.kind)); Object.keys(d).length ? localStorage.setItem('gz.e.' + p.key, JSON.stringify(d)) : localStorage.removeItem('gz.e.' + p.key); } catch { /* 保存領域がなくても編集は続けられる */ }
  if (p === app.current) { draw(); rebuild(); } thumb(p);
}
let ticketT; function ticket(s) { const t = $('#ticket'); t.hidden = true; t.offsetWidth; t.querySelector('p').textContent = s; t.hidden = false; clearTimeout(ticketT); ticketT = setTimeout(() => t.hidden = true, 9000); }
$('#ticket button').onclick = () => { app.step(-1); $('#ticket').hidden = true; };
let sayT; app.said = (s, keep) => { const n = $('#status'); n.textContent = s ?? ''; n.hidden = !s; clearTimeout(sayT); if (s && !keep) sayT = setTimeout(() => n.hidden = true, 5000); };
app.busyWithInput = () => app.dragging;

app.auto = p => {
  const s = app.engine.scene(p), st = (v, ev = 0) => Math.log2(v * 2 ** (p.baseEV + ev) / GREY);
  const ev = clamp(-st(s.p50) * .55 - .1, -1.5, 1.8), hi = st(s.p99, ev), lo = st(s.p5, ev), r = v => Math.round(v);
  return { exposure: ev, contrast: 0, highlights: hi > 1.7 ? r(clamp((1.7 - hi) * 42, -85, 0)) : 0, shadows: lo < -3 ? r(clamp((-3 - lo) * 20 + 8, 0, 60)) : 0, whites: hi < 1.7 ? r(clamp((1.7 - hi) * 18, 0, 35)) : 0, blacks: lo > -3.2 ? r(clamp(-(lo + 3.2) * 14, -35, 0)) : -5, vibrance: 14 };
};
app.copyLook = (from, to, who = 'you') => { const look = lookOnly(from.edit); for (const p of to) app.commit({ ...clone(p.edit), ...clone(look) }, `${from.name} の調整を貼り付け`, 'you', p); if (to.length) app.said(`${to.length}枚に調整を貼り付けました`); };
app.untilFull = async p => { for (let i = 0; i < 600 && p.kind === 'raw' && !p.full && p.loading; i++) await new Promise(r => setTimeout(r, 100)); };

/* ---------- 写真の読み込み ---------- */
let nextId = 1, thumbQ = Promise.resolve();
async function addFiles(files) {
  const list = [...files].filter(f => isPhoto(f.name)); if (!list.length) { app.said('対応している写真が見つかりません。RAWかJPEGを選んでください'); return; }
  const add = list.filter(f => !app.photos.some(p => p.name === f.name && p.file.size === f.size)).map(f => {
    const kind = isRaw(f.name) ? 'raw' : 'jpeg', key = `${f.name}.${f.size}`, p = { id: String(nextId++), file: f, name: f.name, kind, key, edit: defaults(kind), meta: null, baseEV: 0 };
    p.log = [{ edit: clone(p.edit), label: '読み込み', who: 'you', t: 0 }]; p.at = 0;
    try { const s = localStorage.getItem('gz.e.' + key); if (s) { p.edit = merge(p.edit, JSON.parse(s)); p.log.push({ edit: clone(p.edit), label: '前回の続き', who: 'you', t: 0 }); p.at = 1; } } catch { /* 壊れた保存は無視 */ }
    return p;
  });
  app.photos.push(...add); document.body.classList.remove('empty'); film();
  for (const p of add) { p.ready = thumbQ = thumbQ.then(async () => { try { const t = await readThumb(p.file); p.thumbBlob = t.blob; p.meta ??= t.meta; if (t.blob && !p.tex) { const b = await createImageBitmap(t.blob, { resizeWidth: 192 }).catch(() => null); if (b) setThumb(p, c => { c.canvas.width = b.width; c.canvas.height = b.height; c.drawImage(b, 0, 0); }); } } catch (e) { console.warn(p.name, e); } }); }
  await app.open(add[0] ?? app.photos.find(p => p.name === list[0].name));
}
app.open = async p => {
  if (app.current !== p) { app.current = p; app.view = { ...app.view, fit: true }; app.mask = app.layer = null; app.picking = false; app.studio.cancel(); }
  app.store.ready(p.edit).then(n => n && p === app.current && app.said('重ねた写真か選択範囲の一部が、このブラウザに残っていません。作り直してください'));
  film(); rebuild(); draw(); $('#photo-name').textContent = p.name;
  if (p.tex) return;
  if (p.loading) return p.loading;
  p.error = null; const say = (s, warn) => app.current === p && app.said(s ?? warn, !!s);
  let first; const shown = new Promise(r => first = r);
  p.loading = (async () => {
    await p.ready; let once = false;
    try { await load(p, app.engine, (s, warn) => { say(s, warn); if (p.tex) { if (!once) { once = true; first(); } if (app.current === p) { draw(); rebuild(); } } }); thumb(p); }
    catch (e) { console.error(e); p.error = `${p.name} を読み込めませんでした。ファイルが壊れているか、未対応の形式です`; if (app.current === p) app.said(p.error); }
    finally { p.loading = null; first(); if (app.current === p) { draw(); rebuild(); } evict(); }
  })();
  await shown;
};
// GPUメモリを使いすぎないよう、直近3枚だけ保持
let recent = []; function evict() { recent = [app.current, ...recent.filter(p => p !== app.current)]; for (const p of recent.slice(3)) if (!p.loading) { app.engine.release(p); p.full = false; } recent.length = Math.min(3, recent.length); }

function setThumb(p, fn) { const c = p.canvas ??= el('canvas'); fn(c.getContext('2d')); p.thumb = c.toDataURL('image/jpeg', .8); const n = document.querySelector(`.cell[data-id="${p.id}"]`); if (n) { n.style.backgroundImage = `url(${p.thumb})`; n.classList.toggle('edited', edited(p)); } }
const edited = p => Object.keys(diff(p.edit, defaults(p.kind))).length > 0;
let thumbT; function thumb(p) { if (!p.tex) { film(); return; } clearTimeout(thumbT); thumbT = setTimeout(async () => { if (!p.tex) return; const [W, H] = outputSize(p, p.edit), k = 192 / Math.max(W, H), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k)), px = await app.engine.readAsync(p, p.edit, w, h, FULL, { slot: 'T', checker: !!p.edit.cut, cell: 6 }); setThumb(p, c => { c.canvas.width = w; c.canvas.height = h; c.putImageData(new ImageData(px, w, h), 0, 0); }); }, 250); }
function film() {
  $('#film').replaceChildren(...app.photos.map(p => { const b = el('button', { className: 'cell' + (edited(p) ? ' edited' : ''), title: p.name, onclick: () => app.open(p) }, el('span', { textContent: p.name })); b.dataset.id = p.id; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', p === app.current); if (p.thumb) b.style.backgroundImage = `url(${p.thumb})`; return b; }));
  $('#film').querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/* ---------- スライダー ---------- */
let widgets = [];
const TRACKS = { temp: 'linear-gradient(90deg,#4f86d9,#b9b9b9,#e0b23e)', tint: 'linear-gradient(90deg,#4fae5c,#b9b9b9,#c45bb5)' };
const HUES = 'linear-gradient(90deg,#e5484d,#e0c23a,#46b85c,#3fbcc4,#4a74e0,#c14fc7,#e5484d)';
function slider(q, get, set, commit, { track, label, name = label ?? q.label } = {}) {
  const r = el('input', { type: 'range', min: q.min, max: q.max, step: q.step, ariaLabel: name }), t = el('input', { type: 'text', inputMode: 'decimal', ariaLabel: `${name}の数値(${q.min}〜${q.max})` }), l = el('label', { textContent: label ?? q.label, title: 'ダブルクリックで初期値に戻す' }), row = el('div', { className: 'sl' }, l, r, t);
  const base = () => q.def ?? app.current?.profile?.asShot[q.key] ?? (q.key === 'temp' ? 5500 : 0), pos = v => (v - q.min) / (q.max - q.min) * 100;
  if (track) r.style.setProperty('--track', track);
  // 色温度は低い側ほど細かく効くよう、ミレッドで割り振る
  const mired = q.key === 'temp' && q.min === 2000, toR = v => mired ? q.min + (1 / q.min - 1 / v) / (1 / q.min - 1 / q.max) * (q.max - q.min) : v, fromR = x => mired ? Math.round(1 / (1 / q.min - (x - q.min) / (q.max - q.min) * (1 / q.min - 1 / q.max)) / q.step) * q.step : x;
  // 色温度のつまみは内部の目盛りがKと一致しないので、読み上げやAIには数値欄だけを見せる
  if (mired) { r.ariaHidden = 'true'; r.tabIndex = -1; r.ariaLabel = `${name}のつまみ(目盛りはKではない。値は数値欄に入れる)`; }
  const refresh = () => { const raw = get(), v = raw ?? base(); r.value = toR(v); const a = pos(clamp(base(), q.min, q.max)), b = pos(toR(v)); r.style.setProperty('--a', Math.min(a, b) + '%'); r.style.setProperty('--b', Math.max(a, b) + '%'); if (document.activeElement !== t) t.value = q.step < .1 ? v.toFixed(2) : q.step < 1 ? v.toFixed(1) : Math.round(v); if (q.min < 0 && v > 0 && document.activeElement !== t) t.value = '+' + t.value; row.classList.toggle('changed', raw !== q.def); };
  r.oninput = () => { app.dragging = true; set(+(+fromR(+r.value)).toFixed(3)); refresh(); }; r.onchange = () => { app.dragging = false; commit(); };
  t.onfocus = () => t.select(); t.onchange = () => { const v = parseFloat(t.value.replace('−', '-').replace(/[^\d.+-]/g, '')); if (Number.isFinite(v)) { set(clamp(v, q.min, q.max)); commit(); } t.blur(); refresh(); };
  t.onkeydown = e => { const d = { ArrowUp: 1, ArrowDown: -1 }[e.key]; if (e.key === 'Enter') t.blur(); if (d) { e.preventDefault(); set(clamp(+((get() ?? base()) + d * q.step * (e.shiftKey ? 10 : 1)).toFixed(3), q.min, q.max)); commit(); t.value = get(); } };
  l.ondblclick = () => { set(q.def); commit(); refresh(); };
  widgets.push(refresh); refresh(); return row;
}
const P = (k, opt) => slider(PARAM[k], () => app.current.edit[k], v => live({ [k]: v }), () => done(), { track: TRACKS[k], ...opt });
const sync = () => { for (const w of widgets) w(); };
const button = (text, onclick, pressed) => { const b = el('button', { textContent: text, onclick }); if (pressed !== undefined) b.setAttribute('aria-pressed', !!pressed); return b; };

/* ---------- 右パネル ---------- */
const TABS = [['adjust', '調整', 'M3 6h8m4 0h2M3 14h2m4 0h8M13 4v4M7 12v4'], ['preset', 'プリセット', 'M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z'], ['crop', '切り抜き', 'M6 2v12h12M2 6h12v12'], ['warp', '変形', 'M3 4c5 2 9 2 14 0v12c-5-2-9-2-14 0zM10 5.500v9'], ['heal', '消す', 'm8 16-5-5 8-8 6 6-7 7zM6 8l6 6M8 16h9'], ['select', '選択', 'M3 6V3h3M9 3h2M14 3h3v3M17 9v2M17 14v3h-3M11 17H9M6 17H3v-3M3 11V9'], ['mask', '部分補正', 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM10 3v14M10 7h6M10 10h7M10 13h6'], ['layer', 'レイヤー', 'm10 3 8 4-8 4-8-4zM2.500 10.500 10 14l7.500-3.500M2.500 14 10 17.500 17.500 14'], ['log', '履歴', 'M3.500 7a7 7 0 1 1-.4 4.500M3 3v4h4M10 6v4l3 2']];
$('#tabs').append(...TABS.map(([id, t, d]) => { const i = svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' }); i.append(svg('path', { d })); const b = el('button', { onclick: () => setTab(id) }, i, el('span', { textContent: t })); b.dataset.t = id; b.setAttribute('role', 'tab'); return b; }));
function setTab(id) { app.tab = id; app.picking = app.srcPick = false; app.hoverHeal = null; app.studio.cancel(); $('#pane').scrollTop = 0; rebuild(); draw(); $('#tabs').querySelector(`[data-t=${id}]`)?.scrollIntoView({ block: 'nearest', inline: 'center' }); }
function section(id, title, keys, build, open = false) {
  const p = app.current, d0 = defaults(p.kind), d = el('details', { open: app.open[id] ?? open }), s = el('summary', { textContent: title });
  d.ontoggle = () => { app.open[id] = d.open; };
  const reset = el('button', { textContent: 'リセット', onclick: e => { e.preventDefault(); const r = {}; for (const k of keys) r[k] = clone(d0[k]); live(r); done(`${title}をリセット`); } }); s.append(reset);
  widgets.push(() => { reset.hidden = keys.every(k => same(app.current.edit[k], d0[k])); });
  d.append(s, el('div', { className: 'body' }, ...build())); return d;
}
function rebuild() {
  const p = app.current; widgets = []; if (!p) return;
  document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === app.tab));
  const m = p.meta, f = v => v >= .4 ? `${+v.toFixed(1)}秒` : `1/${Math.round(1 / v)}秒`;
  $('#exif').replaceChildren(...(m ? [el('span', { textContent: m.camera, title: m.lens }), el('span', { textContent: [m.focal && `${m.focal}mm`, m.aperture && `f/${m.aperture}`, m.shutter && f(m.shutter), m.iso && `ISO ${m.iso}`].filter(Boolean).join('  ') })] : []));
  $('#b-undo').disabled = p.at === 0; $('#b-redo').disabled = p.at >= p.log.length - 1;
  stage.classList.toggle('pick', app.picking || app.srcPick); ringUI();
  const pane = $('#pane'), top = pane.scrollTop; pane.replaceChildren(...({ adjust: paneAdjust, crop: paneCrop, heal: paneHeal, warp: app.studio.paneWarp, select: app.studio.paneSelect, layer: app.studio.paneLayer, mask: paneMask, preset: panePreset, log: paneLog })[app.tab](p)); pane.scrollTop = top; sync();
}
function paneAdjust(p) {
  const L = 'exposure contrast highlights shadows whites blacks'.split(' '), T = 'texture clarity dehaze'.split(' '), D = 'sharpen sharpenRadius noiseLuma noiseColor'.split(' '), X = 'vignette grain grainSize'.split(' ');
  return [
    section('light', 'ライト', L, () => [el('div', { className: 'tools' }, button('自動補正', () => p.tex && app.commit(merge(p.edit, app.auto(p)), '自動補正'))), ...L.map(k => P(k))], true),
    section('color', 'カラー', ['temp', 'tint', 'vibrance', 'saturation', 'monochrome'], () => [
      el('div', { className: 'tools' }, button('スポイト', () => { app.picking = !app.picking; rebuild(); if (app.picking) app.said('写真の中の、白かグレーのはずの場所をクリックしてください'); }, app.picking), button('モノクロ', () => { live({ monochrome: !p.edit.monochrome }); done(); }, p.edit.monochrome)),
      P('temp'), P('tint'), P('vibrance'), P('saturation')], true),
    section('presence', '質感', T, () => T.map(k => P(k)), true),
    section('curve', 'トーンカーブ', ['curve'], curveUI),
    section('mixer', 'カラーミキサー', COLORS.flatMap(([c]) => ['hue' + c, 'sat' + c, 'lum' + c]), () => {
      const names = { hue: '色相', sat: '彩度', lum: '輝度' };
      return [el('div', { className: 'tools' }, ...Object.entries(names).map(([k, n]) => button(n, () => { app.mixer = k; rebuild(); }, app.mixer === k))), ...COLORS.map(([c, ja, h], i) => {
        const at = d => `oklch(.68 .15 ${h + d})`; return P(app.mixer + c, { label: ja, name: `${ja}の${names[app.mixer]}`, track: { hue: `linear-gradient(90deg,${at(-34)},${at(0)},${at(34)})`, sat: `linear-gradient(90deg,oklch(.68 0 0),oklch(.68 .19 ${h}))`, lum: `linear-gradient(90deg,oklch(.3 .08 ${h}),oklch(.88 .09 ${h}))` }[app.mixer] });
      })];
    }),
    section('grade', 'カラーグレーディング', ['Shadow', 'Mid', 'High'].flatMap(z => [`grade${z}Hue`, `grade${z}Sat`]), () => [['Shadow', 'シャドウ'], ['Mid', '中間調'], ['High', 'ハイライト']].flatMap(([z, n]) => [P(`grade${z}Hue`, { label: `${n}の色`, track: HUES }), P(`grade${z}Sat`, { label: '強さ', name: `${n}の強さ` })])),
    section('detail', 'ディテール', D, () => D.map(k => P(k))),
    section('effect', '効果', X, () => X.map(k => P(k))),
    section('lens', 'レンズ', ['distortion'], () => [P('distortion')]),
    section('bulk', 'まとめて入力', [], bulkUI),
    el('div', { className: 'tools', style: 'padding-top:14px' }, button('調整をコピー', copyEdit), button('貼り付け', pasteEdit), button('すべてリセット', () => app.commit(defaults(p.kind), 'すべてリセット'))),
  ];
}
// 「露光量 +0.5」のような行か、JSONを受け取る。人にもAIにも使える
const NAMES = {}; for (const [k, q] of Object.entries(PARAM)) { NAMES[k.toLowerCase()] = k; if (!/^(hue|sat|lum)[A-Z]|^grade/.test(k)) NAMES[q.label] = k; }
for (const [c, ja] of COLORS) for (const [m, n] of [['hue', '色相'], ['sat', '彩度'], ['lum', '輝度']]) NAMES[`${ja}の${n}`] = m + c;
for (const [z, n] of [['Shadow', 'シャドウ'], ['Mid', '中間調'], ['High', 'ハイライト']]) { NAMES[`${n}の色`] = `grade${z}Hue`; NAMES[`${n}の強さ`] = `grade${z}Sat`; }
function parseBulk(t) {
  t = t.trim(); if (!t) throw new Error('調整する項目を入力してください'); if (t.startsWith('{')) { try { return JSON.parse(t); } catch { throw new Error('JSONの書き方が正しくありません'); } }
  return Object.fromEntries(t.normalize('NFKC').split(/[\n,、;]+/).map(x => x.trim()).filter(Boolean).map(x => { const m = x.match(/^(.+?)[\s:=]*([+\-−]?\d+(?:\.\d+)?)\s*(?:K|%|EV)?$/i), k = m && NAMES[m[1].trim().toLowerCase()]; if (!k) throw new Error(`「${x}」がわかりません。「露光量 +0.5」のように書いてください`); return [k, +m[2].replace('−', '-')]; }));
}
app.set = settings => { const p = app.agent.need(); app.commit(merge(p.edit, settings), 'まとめて入力'); return { ...app.agent.info(p, p.edit), statistics: toneStats(app.engine.read(p, p.edit, 256, 256)) }; };
function bulkUI() {
  const t = el('textarea', { rows: 4, value: app.bulk ?? '', ariaLabel: 'まとめて入力。1行に1項目、またはJSON', placeholder: '露光量 +0.5\nハイライト -40\n色温度 6200', oninput: () => app.bulk = t.value }), msg = el('p', { className: 'hint', textContent: app.bulkMsg ?? '1行に1項目ずつ、または {"exposure":0.5} の形で書きます。値は足し算ではなく、設定後の値です。' }); msg.setAttribute('role', 'status');
  const go = () => { app.bulk = t.value; const before = clone(app.current.edit); try { const v = parseBulk(t.value); app.set(v); app.bulkMsg = `適用しました: ${describe(before, app.current.edit)}`; } catch (e) { app.bulkMsg = `適用できませんでした: ${e.message}`; } rebuild(); };
  t.onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } };
  return [t, el('div', { className: 'tools', style: 'margin-top:8px' }, button('まとめて適用', go)), msg];
}
const ASPECTS = [['free', '自由', 0], ['orig', '元の比率', -1], ['1', '1:1', 1], ['3:2', '3:2', 3 / 2], ['4:3', '4:3', 4 / 3], ['5:4', '5:4', 5 / 4], ['16:9', '16:9', 16 / 9]];
function aspectOf(p) { const a = ASPECTS.find(x => x[0] === app.aspect)[2], [W, H] = oriented(p, p.edit); if (!a) return 0; if (a < 0) return W / H; return app.tall ? 1 / a : a; }
// 写真の向きを変えたとき、部分補正も一緒に動かす
const mapMasks = (ms, f, swap) => ms.map(m => { const [x0, y0] = f(m.x0, m.y0), [x1, y1] = f(m.x1, m.y1), [cx, cy] = f(m.cx, m.cy); return { ...m, x0, y0, x1, y1, cx, cy, ...(m.strokes ? { strokes: m.strokes.map(s => ({ ...s, pts: s.pts.map(q => f(...q)) })) } : {}), ...(swap ? { rx: m.ry, ry: m.rx } : {}) }; });
const turnMasks = (ms, d) => mapMasks(ms, d > 0 ? (x, y) => [1 - y, x] : (x, y) => [y, 1 - x], true), flipMasks = ms => mapMasks(ms, (x, y) => [1 - x, y]);
/** 写真を回転(d=1 右、-1 左)または左右反転(d=0)したときに、補正・レイヤー・遠近も同じだけ動かす */
function reorient(e, d) {
  const A = d > 0 ? [0, 1, 0, -1, 0, 0, 0, 0, 1] : d < 0 ? [0, -1, 0, 1, 0, 0, 0, 0, 1] : [-1, 0, 0, 0, 1, 0, 0, 0, 1], B = d ? [A[0], A[3], 0, A[1], A[4], 0, 0, 0, 1] : A, f = d > 0 ? (x, y) => [1 - y, x] : d < 0 ? (x, y) => [y, 1 - x] : (x, y) => [1 - x, y];
  return { masks: d ? turnMasks(e.masks, d) : flipMasks(e.masks), layers: e.layers.map(l => { const [x, y] = f(l.x, l.y), wrap = a => (a > 180 ? a - 360 : a <= -180 ? a + 360 : a) || 0; return { ...l, x, y, rot: wrap(d ? l.rot + 90 * d : -l.rot), ...(l.type === 'fill' ? { gradAngle: wrap(d ? l.gradAngle + 90 * d : 180 - l.gradAngle) } : {}) }; }), persp: e.persp && mul(mul(B, e.persp), A), perspV: (d > 0 ? e.perspH : d < 0 ? -e.perspH : e.perspV) || 0, perspH: (d > 0 ? -e.perspV : d < 0 ? e.perspV : -e.perspH) || 0 };
}
function paneCrop(p) {
  // 比率を次々に選んでも枠が縮み続けないよう、自分で決めた枠を基準に合わせ直す
  const base = () => { const f = app.cropFit; return f && f.id === p.id && same(f.out, p.edit.crop) ? f.from : p.edit.crop; };
  const fitAspect = () => { const r = aspectOf(p); if (!r) return; const [W, H] = oriented(p, p.edit), from = clone(base()), cx = from.x + from.w / 2, cy = from.y + from.h / 2; let w = from.w, h = w * W / r / H; if (h > from.h) { h = from.h; w = h * H * r / W; } const out = { x: cx - w / 2, y: cy - h / 2, w, h }; app.cropFit = { id: p.id, from, out }; live({ crop: { ...out } }); done('切り抜きの比率'); };
  const turn = d => { const q = reorient(p.edit, Math.sign(d)), c = p.edit.crop, r = (p.edit.rotate + (p.edit.flipH ? -d : d) + 360) % 360, k = d > 0 ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w }; live({ ...q, rotate: r, crop: k }); done('回転'); };
  const reset = () => { let e = p.edit; if (e.flipH) e = { ...e, ...reorient(e, 0) }; for (let i = 0; i < p.edit.rotate; i += 90) e = { ...e, ...reorient(e, -1) }; app.aspect = 'free'; live({ ...e, crop: { ...FULL }, angle: 0, rotate: 0, flipH: false }); done('切り抜きをリセット'); };
  const size = el('p', { className: 'hint' }); widgets.push(() => { const [w, h] = outputSize(p, p.edit); size.textContent = p.tex ? `切り抜き後の大きさ ${w} × ${h}px` : ''; });
  return [el('p', { className: 'hint', textContent: '枠の角や辺をドラッグして切り抜きます。枠の中をドラッグすると位置が動きます。' }), el('div', { className: 'tools' }, ...ASPECTS.map(([k, n]) => button(n, () => { const b = base(), [W, H] = oriented(p, p.edit); app.aspect = k; app.tall = b.h * H > b.w * W; rebuild(); fitAspect(); }, app.aspect === k)), button('縦横を入れ替え', () => { app.tall = !app.tall; const c = p.edit.crop, [W, H] = oriented(p, p.edit), k = Math.min(1, W / (c.h * H), H / (c.w * W)), nw = c.h * H * k / W, nh = c.w * W * k / H; live({ crop: { w: nw, h: nh, x: clamp(c.x + c.w / 2 - nw / 2, 0, 1 - nw), y: clamp(c.y + c.h / 2 - nh / 2, 0, 1 - nh) } }); done('縦横を入れ替え'); })),
    P('angle'), el('div', { className: 'tools', style: 'margin-top:10px' }, button('左に90度', () => turn(-90)), button('右に90度', () => turn(90)), button('左右反転', () => { live({ ...reorient(p.edit, 0), flipH: !p.edit.flipH, crop: { ...p.edit.crop, x: 1 - p.edit.crop.x - p.edit.crop.w }, angle: -p.edit.angle || 0 }); done('左右反転'); }), button('リセット', reset)), size];
}
const brushSlider = (kind, max) => slider({ key: 'brushSize', label: 'ブラシの大きさ', min: .2, max, step: .1, def: { heal: 2, mask: 6, warp: 10, select: 4 }[kind] }, () => app.size[kind], v => { app.size[kind] = v; ringUI(); }, () => {});
function paneHeal(p) {
  const hs = p.edit.heals, mode = app.healMode, drop = (list, label) => { const e = clone(p.edit); e.heals = list; app.hoverHeal = null; app.single = true; app.commit(e, label); app.single = false; };
  const how = { fill: '消したいものを、少しはみ出すくらいに塗ってください。離すと、周りの模様で埋めます。影も一緒に塗ると自然に消えます。', heal: '見本の場所の模様を写し、塗った場所の明るさと色になじませます。自動でうまく消えないときに使います。', clone: '見本の場所を、明るさも色もそのまま写します。' }[mode];
  return [el('div', { className: 'tools', style: 'padding-top:12px' }, ...Object.entries(HEAL_MODES).map(([k, n]) => button(n, () => { app.healMode = k; app.srcPick = k !== 'fill' && !app.healSrc; rebuild(); draw(); }, k === mode))), el('p', { className: 'hint', textContent: how }),
    ...(mode === 'fill' ? [] : [el('div', { className: 'tools' }, button(app.srcPick ? '写真の上で見本の場所をクリック' : '見本の場所を選び直す', () => { app.srcPick = !app.srcPick; rebuild(); }, app.srcPick))]), brushSlider('heal', 15),
    ...(hs.length ? [el('div', { className: 'tools', style: 'margin-top:12px' }, button('すべてやめる', () => drop([], '消した所をすべて戻す'))), ...hs.map((h, i) => { const n = el('div', { className: 'mask' }, el('span', { textContent: `${i + 1}. ${HEAL_MODES[h.mode]}` }), button('元に戻す', () => drop(hs.filter(x => x.id !== h.id), '消した所を戻す'))); n.onpointerenter = () => { app.hoverHeal = h.id; draw(); }; n.onpointerleave = () => { app.hoverHeal = null; draw(); }; return n; }).reverse()] : []),
    el('p', { className: 'hint', textContent: '[ と ] でブラシの大きさ、スペースを押しながらドラッグで写真の移動、ホイールで拡大できます。' })];
}
function paneMask(p) {
  const ms = p.edit.masks, sel = ms.find(m => m.id === app.mask), c = effectiveCrop(p.edit, ...oriented(p, p.edit));
  const add = type => { if (ms.length >= MAX_MASKS) return app.said(`部分補正は${MAX_MASKS}個までです`); const L = app.L, vu = L ? [clamp(-L.x / L.w, 0, 1), clamp((L.W - L.x) / L.w, 0, 1)] : [0, 1], vv = L ? [clamp(-L.y / L.h, 0, 1), clamp((L.H - L.y) / L.h, 0, 1)] : [0, 1], sw = (vu[1] - vu[0]) * c.w, sh = (vv[1] - vv[0]) * c.h; // 拡大中でも見えている範囲の中央に置く
    const at = (u, v) => [c.x + vu[0] * c.w + u * sw, c.y + vv[0] * c.h + v * sh], [x0, y0] = at(.5, .1), [x1, y1] = at(.5, .55), [cx, cy] = at(.5, .5), [W, H] = oriented(p, p.edit), rr = Math.min(sw * W, sh * H) * .3; const m = cleanMask({ type, x0, y0, x1, y1, cx, cy, rx: rr / W, ry: rr / H, name: MASK_TYPES[type], ...(type === 'luminance' ? { lumMin: 60 } : type === 'brush' ? { strokes: [] } : {}) }); app.mask = m.id; const e = clone(p.edit); e.masks.push(m); app.commit(e, `${MASK_TYPES[type]}を追加`); };
  const upd = (o, end) => { const m = p.edit.masks.find(x => x.id === app.mask); if (m) { Object.assign(m, o); draw(); sync(); } if (end) done(); }, S = q => slider(q, () => p.edit.masks.find(x => x.id === app.mask)?.[q.key] ?? q.def, v => upd({ [q.key]: v }), () => done(), { track: q.key === 'temp' || q.key === 'tint' ? TRACKS[q.key] : null });
  const hint = el('p', { className: 'hint', textContent: sel?.type === 'brush' ? '写真の上を塗ってください。赤い部分が補正の範囲です。下の「露光量」などを動かすと赤は消え、効果が見えます。' : '赤い部分が補正の範囲です。下の「露光量」などを動かすと赤は消え、効果が見えます。' }); if (sel) widgets.push(() => { hint.hidden = !idleMask(p.edit.masks.find(m => m.id === app.mask)); });
  return [el('div', { className: 'tools', style: 'padding-top:12px' }, ...Object.entries(MASK_TYPES).filter(([t]) => t !== 'area').map(([t, n]) => button(`${n}を追加`, () => add(t))), button('選択範囲から追加', () => p.edit.sel ? app.studio.toMask() : (setTab('select'), app.said('先に範囲を選び、「この範囲を補正」を押してください')))),
    ...(ms.length ? ms.map(m => { const n = el('div', { className: 'mask' + (m === sel ? ' sel' : '') }, button(m.name || MASK_TYPES[m.type], () => { app.mask = m === sel ? null : m.id; rebuild(); draw(); }), button(m.on ? '隠す' : '表示', () => { m.on = !m.on; done('部分補正の表示'); }), button('削除', () => { const e = clone(p.edit); e.masks = e.masks.filter(x => x.id !== m.id); app.commit(e, '部分補正を削除'); })); return n; }) : [el('p', { className: 'hint', textContent: '空だけ暗く、顔だけ明るく、のように場所を決めて補正します。上のボタンで追加し、写真の上で位置と大きさを決めてください。' })]),
    ...(sel?.type === 'brush' ? [el('div', { className: 'tools', style: 'margin-top:12px' }, button('塗る', () => { app.erase = false; rebuild(); }, !app.erase), button('塗った所を消す', () => { app.erase = true; rebuild(); }, app.erase)), brushSlider('mask', 30)] : []), ...(sel ? [hint, el('div', { className: 'tools', style: 'margin:12px 0 6px' }, button('範囲を赤で表示', () => { app.showMask = !app.showMask; rebuild(); draw(); }, app.showMask), button('範囲を反転', () => { sel.invert = !sel.invert; done('範囲を反転'); rebuild(); }, sel.invert)), ...MASK_PARAMS.map(S), ...MASK_SHAPE.filter(q => q.key !== 'feather' || ['radial', 'brush', 'area'].includes(sel.type)).map(q => S(sel.type === 'area' && q.key === 'feather' ? { ...q, def: 0 } : q))] : [])];
}
function panePreset(p) {
  const box = el('div', { className: 'presets' });
  for (const q of PRESETS) { const c = el('canvas', { width: 150, height: 100 }), b = el('button', { onclick: () => app.commit(merge(p.edit, q.set), `プリセット「${q.name}」`) }, c, el('span', { textContent: q.name })); box.append(b);
    if (p.tex) { const [W, H] = outputSize(p, p.edit), k = Math.min(300 / W, 200 / H), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k)); c.width = w; c.height = h; c.getContext('2d').putImageData(new ImageData(app.engine.read(p, merge(p.edit, q.set), w, h, FULL, { slot: 'T' }), w, h), 0, 0); } }
  return [el('p', { className: 'hint', textContent: '今の調整に重ねて適用します。' }), box];
}
function paneLog(p) { const ul = el('ol', { className: 'log' }); p.log.forEach((h, i) => { const b = el('button', { onclick: () => goto(i), className: i > p.at ? 'future' : '' }, el('span', { className: 'who', textContent: i === 0 ? '' : h.who === 'ai' ? 'AI' : '自分' }), el('span', { textContent: h.label, title: h.what ?? '' })); if (i === p.at) b.setAttribute('aria-current', 'true'); ul.prepend(el('li', { className: h.who }, b)); }); return [ul]; }

/* ---------- トーンカーブ ---------- */
function curveUI() {
  const names = { rgb: '全体', r: '赤', g: '緑', b: '青' }, cv = el('canvas', { id: 'curve', width: 600, height: 600, tabIndex: 0, ariaLabel: 'トーンカーブ。クリックで点を追加、ダブルクリックで点を削除' }), g = cv.getContext('2d'); let drag = -1;
  const get = () => app.current.edit.curve[app.curveCh], set = pts => live({ curve: { ...app.current.edit.curve, [app.curveCh]: pts } });
  const paintC = () => { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, 600, 600); g.setTransform(.95, 0, 0, .95, 15, 15); g.strokeStyle = '#444'; g.lineWidth = 1; for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(i * 150, 0); g.lineTo(i * 150, 600); g.moveTo(0, i * 150); g.lineTo(600, i * 150); g.stroke(); }
    const pts = get(), l = curveLUT(pts); g.strokeStyle = { rgb: '#fff', r: '#ff6b6b', g: '#5fd47a', b: '#6c9bff' }[app.curveCh]; g.lineWidth = 3; g.beginPath(); l.forEach((y, i) => g.lineTo(i / 255 * 600, 600 - y * 600)); g.stroke(); g.fillStyle = '#fff'; for (const [x, y] of pts) { g.beginPath(); g.arc(x * 600, 600 - y * 600, 9, 0, 7); g.fill(); } };
  const at = e => { const r = cv.getBoundingClientRect(); const f = v => clamp((v - .025) / .95, 0, 1); return [f((e.clientX - r.left) / r.width), 1 - f((e.clientY - r.top) / r.height)]; }, near = q => get().findIndex(k => Math.hypot(k[0] - q[0], k[1] - q[1]) < .05);
  cv.onpointerdown = e => { cv.setPointerCapture(e.pointerId); app.dragging = true; const q = at(e); drag = near(q); if (drag < 0) { if (get().length >= 16) return; const pts = [...get(), q].sort((a, b) => a[0] - b[0]); drag = pts.indexOf(q); set(pts); } };
  cv.onpointermove = e => { if (drag < 0) return; const q = at(e), pts = get().map(k => [...k]), a = drag ? pts[drag - 1][0] + .01 : 0, b = drag < pts.length - 1 ? pts[drag + 1][0] - .01 : 1; pts[drag] = [clamp(q[0], a, b), q[1]]; set(pts); };
  cv.onpointerup = cv.onpointercancel = () => { if (drag < 0) return; drag = -1; app.dragging = false; done(); };
  cv.ondblclick = e => { const i = near(at(e)), pts = get(); if (i > 0 && i < pts.length - 1) { set(pts.filter((_, j) => j !== i)); done(); } };
  widgets.push(paintC); return [el('div', { className: 'tools' }, ...Object.entries(names).map(([k, n]) => button(n, () => { app.curveCh = k; rebuild(); }, app.curveCh === k))), cv];
}

/* ---------- ヒストグラム(つかんで動かせる) ---------- */
const ZONES = ['blacks', 'shadows', 'exposure', 'highlights', 'whites']; let zone = -1, zdrag = null;
function histogram() {
  const c = $('#histo canvas'), d = devicePixelRatio || 1, W = c.width = Math.round(c.clientWidth * d), H = c.height = Math.round(c.clientHeight * d), g = c.getContext('2d'), px = app.px; if (!px || !W) return;
  const h = [0, 1, 2].map(() => new Float32Array(256)); for (let i = 0; i < px.length; i += 4) if (px[i + 3]) for (let k = 0; k < 3; k++) h[k][px[i + k]]++;
  const sm = h.map(a => a.map((_, i) => { let s = 0, w = 0; for (let j = -2; j <= 2; j++) if (i + j >= 0 && i + j < 256) { const q = 3 - Math.abs(j); s += a[i + j] * q; w += q; } return s / w; })), srt = [].concat(...sm.map(a => [...a.slice(2, 254)])).sort((a, b) => a - b), top = Math.max(1, srt[Math.floor(srt.length * .985)] * 1.15);
  if (zone >= 0) { g.fillStyle = '#3a3a3a'; g.fillRect(zone / 5 * W, 0, W / 5, H); }
  g.globalCompositeOperation = 'lighter'; ['#c8403c', '#3f9e4d', '#3e63c9'].forEach((f, k) => { g.fillStyle = f; g.beginPath(); g.moveTo(0, H); for (let i = 0; i < 256; i++) g.lineTo(i / 255 * W, H - Math.min(1, sm[k][i] / top) * (H - 4 * d)); g.lineTo(W, H); g.fill(); }); g.globalCompositeOperation = 'source-over';
  const k = ZONES[zone]; if (k && app.current) { const v = app.current.edit[k]; $('#zone').textContent = `${PARAM[k].label} ${v > 0 ? '+' : ''}${k === 'exposure' ? v.toFixed(2) : v}`; } else $('#zone').textContent = '';
}
{ const h = $('#histo'); h.title = '左右にドラッグすると、その明るさの部分を調整できます';
  h.onpointerdown = e => { if (!app.current?.tex) return; h.setPointerCapture(e.pointerId); zdrag = { x: e.clientX, v: app.current.edit[ZONES[zone]] ?? 0 }; app.dragging = true; };
  h.onpointermove = e => { const r = h.getBoundingClientRect(); if (zdrag) { const k = ZONES[zone], q = PARAM[k], d = (e.clientX - zdrag.x) / r.width; live({ [k]: clamp(Math.round((zdrag.v + d * (k === 'exposure' ? 5 : 200)) / q.step) * q.step, q.min, q.max) }); } else { const z = clamp(Math.floor((e.clientX - r.left) / r.width * 5), 0, 4); if (z !== zone) { zone = z; histogram(); } } };
  h.onpointerup = h.onpointercancel = () => { if (zdrag) { zdrag = null; app.dragging = false; done(); } }; h.onpointerleave = () => { if (!zdrag) { zone = -1; histogram(); } }; }

/* ---------- 写真の上の操作 ---------- */
const uvAt = e => { const r = stage.getBoundingClientRect(), L = app.L; return [((e.clientX - r.left) * L.dpr - L.x) / L.w, ((e.clientY - r.top) * L.dpr - L.y) / L.h]; };
// 線や点は作り直さず位置だけ書き換える(作り直すとドラッグが重くなり、カーソルもちらつく)
let ovMode = ''; const ov = new Map();
function O(id, tag, attrs, h) { let n = ov.get(id); if (!n) { n = svg(tag); n.old = {}; if (h) n.dataset.h = h; overlay.append(n); ov.set(id, n); } for (const k in attrs) if (n.old[k] !== attrs[k]) n.setAttribute(k, n.old[k] = attrs[k]); return n; }
const line = (id, tag, cls, a) => { O(id + '_', tag, { class: 'sh', ...a }); O(id, tag, { class: cls, ...a }); };
const dot = (h, x, y, cur = 'grab') => { O('d' + h, 'circle', { class: 'dot', cx: x, cy: y, r: 7 }); O('t' + h, 'circle', { class: 'grip', cx: x, cy: y, r: 16, style: `cursor:${cur}` }, h); };
function paintOverlay(L) {
  const p = app.current, m = L && !L.crop && app.tab === 'mask' ? p.edit.masks.find(k => k.id === app.mask && k.on) : null, studio = L && !app.before && !L.crop ? app.studio.overlayMode() : null, mode = !L || app.before ? '' : L.crop ? 'crop' : studio ? studio : app.tab === 'heal' ? 'heal' : m ? m.type + m.id : '';
  if (mode !== ovMode) { ovMode = mode; ov.clear(); overlay.replaceChildren(); } if (!mode) return;
  const X = u => (L.x + u * L.w) / L.dpr, Y = v => (L.y + v * L.h) / L.dpr, c = effectiveCrop(p.edit, ...oriented(p, p.edit));
  if (studio) return app.studio.overlay(L, X, Y, { O, line, dot });
  if (L.crop) {
    const x = X(c.x), y = Y(c.y), w = c.w * L.w / L.dpr, h = c.h * L.h / L.dpr;
    O('shade', 'path', { class: 'shade', d: `M0 0H${L.W}V${L.H}H0ZM${x} ${y}h${w}v${h}h${-w}Z` });
    O('thirds', 'path', { class: 'ln thin', d: [1, 2].map(i => `M${x + w * i / 3} ${y}v${h}M${x} ${y + h * i / 3}h${w}`).join('') }); line('box', 'rect', 'ln', { x, y, width: w, height: h });
    O('area', 'rect', { class: 'area', x, y, width: w, height: h, style: 'cursor:move' }, 'move');
    for (const [k, d, cur] of [['n', `M${x} ${y}h${w}`, 'ns'], ['s', `M${x} ${y + h}h${w}`, 'ns'], ['w', `M${x} ${y}v${h}`, 'ew'], ['e', `M${x + w} ${y}v${h}`, 'ew']]) O(k, 'path', { class: 'hit', d, style: `cursor:${cur}-resize` }, k);
    for (const [k, a, b, cur] of [['nw', 0, 0, 'nwse'], ['ne', 1, 0, 'nesw'], ['sw', 0, 1, 'nesw'], ['se', 1, 1, 'nwse']]) dot(k, x + a * w, y + b * h, cur + '-resize');
    return;
  }
  if (mode === 'heal') {
    const M = mapper(p, p.edit), at = q => { const [u, v] = M.from(...q); return [X(u), Y(v)]; }, path = (id, h) => O(id, 'path', h ? { class: 'stroke', d: h.pts.map((q, i) => (i ? 'L' : 'M') + at(q)).join('') + (h.pts.length < 2 ? 'h.01' : ''), 'stroke-width': 2 * h.r * Math.max(p.w, p.h) * L.s / L.dpr, style: '' } : { class: 'stroke', style: 'display:none' });
    path('live', act?.k === 'paint' ? act.s : p.healing ? p.edit.heals.at(-1) : null); path('hover', p.edit.heals.find(h => h.id === app.hoverHeal));
    const src = app.healMode !== 'fill' && app.healSrc ? act?.k === 'paint' && app.healOff ? [act.s.pts.at(-1)[0] + app.healOff[0], act.s.pts.at(-1)[1] + app.healOff[1]] : app.healSrc : null, [sx, sy] = src ? at(src) : [0, 0], show = src ? '' : 'display:none'; for (const [k, cl] of [['src_', 'sh'], ['src', 'ln']]) O(k, 'path', { class: cl, d: `M${sx - 11} ${sy}h22M${sx} ${sy - 11}v22`, style: show });
    return;
  }
  if (['brush', 'luminance', 'area'].includes(m.type)) return;
  const U = x => X((x - c.x) / c.w), V = y => Y((y - c.y) / c.h);
  if (m.type === 'linear') {
    const a = [U(m.x0), V(m.y0)], b = [U(m.x1), V(m.y1)], dx = b[0] - a[0], dy = b[1] - a[1], n = Math.hypot(dx, dy) || 1, px = -dy / n * 3000, py = dx / n * 3000;
    for (const [k, q, cl] of [['p0', a, 'ln'], ['p1', b, 'ln dash']]) { const d = `M${q[0] - px} ${q[1] - py}L${q[0] + px} ${q[1] + py}`; line('l' + k, 'path', cl, { d }); O('h' + k, 'path', { class: 'hit', d, style: 'cursor:grab' }, k); }
    O('axis', 'path', { class: 'ln thin', d: `M${a}L${b}` }); dot('mid', (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 'move'); dot('p0', ...a); dot('p1', ...b);
  }
  if (m.type === 'radial') {
    const cx = U(m.cx), cy = V(m.cy), rx = U(m.cx + m.rx) - cx, ry = V(m.cy + m.ry) - cy, f = 1 - m.feather / 100 * .98, W = L.W / L.dpr, H = L.H / L.dpr;
    // 拡大中に円が画面全体を覆うときは、写真を動かせるよう円の中をつかめなくする
    const covers = [[0, 0], [W, 0], [0, H], [W, H]].every(([x, y]) => Math.hypot((x - cx) / rx, (y - cy) / ry) < 1);
    O('area', 'ellipse', { class: covers ? '' : 'area', cx, cy, rx, ry, fill: 'transparent', style: 'cursor:move' }, 'c'); line('ring', 'ellipse', 'ln', { cx, cy, rx, ry }); O('soft', 'ellipse', { class: 'ln thin dash', cx, cy, rx: rx * f, ry: ry * f });
    O('edge', 'ellipse', { class: 'hit', cx, cy, rx, ry, style: 'cursor:nwse-resize' }, 'ring');
    dot('c', cx, cy, 'move'); dot('lx', cx - rx, cy, 'ew-resize'); dot('rx', cx + rx, cy, 'ew-resize'); dot('ty', cx, cy - ry, 'ns-resize'); dot('ry', cx, cy + ry, 'ns-resize');
  }
}
let act = null, space = false; const pts = new Map(), ring = $('#ring');
/* ---------- ブラシ ---------- */
const brushKind = () => app.before || !app.current?.tex ? null : app.tab === 'heal' ? 'heal' : app.tab === 'mask' && maskNow()?.type === 'brush' && maskNow().on ? 'mask' : app.studio.brush();
function ringUI(e) {
  const k = brushKind(), L = app.L, on = k && L && !app.srcPick && !space; stage.classList.toggle('brush', !!on); if (e) ring.at = [e.clientX, e.clientY, e.target]; const at = ring.at;
  ring.hidden = !on || !at || !at[2] || !!at[2].closest?.('button,#split'); if (ring.hidden) return;
  const r = stage.getBoundingClientRect(), d = 2 * app.size[k] / 100 * Math.max(app.current.w, app.current.h) * L.s / L.dpr; ring.style.cssText = `width:${d}px;height:${d}px;transform:translate(${at[0] - r.left - d / 2}px,${at[1] - r.top - d / 2}px)`;
}
stage.addEventListener('pointermove', ringUI); stage.addEventListener('pointerleave', () => { ring.at = null; ring.hidden = true; });
/** 画面の位置を筆の座標へ。消すは元画像、部分補正は切り抜き前の枠が基準 */
function brushAt(kind, uv) { const p = app.current; if (kind === 'heal') return mapper(p, p.edit).to(...uv); if (kind === 'warp' || kind === 'select') return mapper(p, p.edit)[kind === 'warp' ? 'toFlat' : 'to'](...uv); const c = effectiveCrop(p.edit, ...oriented(p, p.edit)); return [c.x + uv[0] * c.w, c.y + uv[1] * c.h]; }
function addPoint(s, q, W, H) { const a = s.pts.at(-1); q = q.map(v => +clamp(v, -1, 2).toFixed(5)); if (a && Math.hypot((q[0] - a[0]) * W, (q[1] - a[1]) * H) < s.r * Math.max(W, H) * .2) return; if (s.pts.length >= MAX_POINTS - 1) s.pts = s.pts.filter((_, i) => i % 2 === 0); s.pts.push(q); }
function startPaint(e, kind) {
  const p = app.current, q = brushAt(kind, uvAt(e)), r = app.size[kind] / 100, [W, H] = kind !== 'mask' ? [p.w, p.h] : oriented(p, p.edit);
  if (kind === 'heal') {
    if (app.srcPick || e.altKey) { app.healSrc = q; app.healOff = null; app.srcPick = false; if (app.healMode === 'fill') app.healMode = 'heal'; rebuild(); draw(); return; }
    if (app.healMode !== 'fill' && !app.healSrc) { app.said('先に、見本にする場所を写真の上でクリックしてください'); app.srcPick = true; rebuild(); return; }
    if (p.edit.heals.length >= MAX_HEALS) return app.said(`消せるのは${MAX_HEALS}か所までです`);
    if (app.healMode !== 'fill') app.healOff ??= [app.healSrc[0] - q[0], app.healSrc[1] - q[1]];
  }
  const s = { r, pts: [] }; addPoint(s, q, W, H); if (kind === 'warp' || kind === 'select') { if (!app.studio.startStroke(kind, s, e)) return; }
  if (kind === 'mask') { const m = maskNow(); if (m.strokes.length >= 300) return app.said('1つのブラシに塗れるのは300筆までです。新しいブラシを追加してください'); if (e.altKey !== app.erase) s.erase = true; m.strokes.push(s); }
  act = { k: 'paint', id: e.pointerId, kind, s, W, H }; app.dragging = true; draw();
}
function endPaint(cancel) {
  const { kind, s } = act, p = app.current; act = null; app.dragging = false; if (kind === 'warp' || kind === 'select') return app.studio.endStroke(kind, s, cancel);
  if (kind === 'mask') { if (cancel) { const m = maskNow(); if (m) m.strokes = m.strokes.filter(x => x !== s); draw(); } else doneOne(s.erase ? 'ブラシの範囲を消す' : 'ブラシで塗る'); return; }
  if (cancel) return draw();
  try { p.edit.heals = [...p.edit.heals, cleanHeal({ mode: app.healMode, ...s, ...(app.healOff ? { dx: app.healOff[0], dy: app.healOff[1] } : {}) })]; doneOne(HEAL_MODES[app.healMode]); } catch (e) { console.error(e); app.said('見本の場所が遠すぎます。選び直してください'); draw(); }
}
const maskNow = () => app.current.edit.masks.find(m => m.id === app.mask);
stage.addEventListener('pointerdown', e => {
  if (!app.L || e.button > 1 || e.target.closest('button,#split')) return; const p = app.current, h = e.target.dataset?.h; if (e.button === 1) e.preventDefault(); stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
  if (pts.size === 2 && !app.L.crop) { if (act?.k === 'paint') endPaint(true); if (act?.k === 'studio') { app.studio.end(true); app.dragging = false; stage.style.cursor = ''; } if (act?.k === 'mask') { const m = maskNow(); if (m) Object.assign(m, act.m); app.dragging = false; stage.style.cursor = ''; draw(); } const [a, b] = [...pts.values()]; act = { k: 'pinch', d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: app.L.s }; return; }
  if (act) return; // 2本目の指で枠が飛ばないように
  if (app.picking) { const [u, v] = uvAt(e); if (u > 0 && v > 0 && u < 1 && v < 1) { const { temp, tint } = p.profile.pick(app.engine.sample(p, p.edit, u, v)); app.picking = false; live({ temp, tint }); done('スポイトで色温度を合わせる'); rebuild(); app.said(null); } return; }
  const kind = brushKind(); if (kind && !space && e.button === 0) { ringUI(e); startPaint(e, kind); return; }
  if (!space && e.button === 0 && app.studio.down(e, h, uvAt(e))) { act = { k: 'studio', id: e.pointerId }; app.dragging = true; if (h) stage.style.cursor = e.target.style.cursor; draw(); return; }
  const uv = uvAt(e), c = { ...effectiveCrop(p.edit, ...oriented(p, p.edit)) }, id = e.pointerId; if (h && app.L.crop) act = { k: 'crop', id, h, uv, c };
  else if (h) act = { k: 'mask', id, h, uv, m: { ...maskNow() }, c };
  else if (!app.L.crop) { act = { k: 'pan', id, x: e.clientX, y: e.clientY, vx: app.view.x, vy: app.view.y }; if (!app.view.fit) stage.classList.add('panning'); }
  if (h) { app.dragging = true; stage.style.cursor = e.target.style.cursor === 'grab' ? 'grabbing' : e.target.style.cursor; }
});
stage.addEventListener('pointermove', e => {
  if (!act || !app.L) return; const p = app.current, L = app.L; if (pts.has(e.pointerId)) pts.set(e.pointerId, [e.clientX, e.clientY]);
  if (act.k === 'pinch') { if (pts.size === 2) { const [a, b] = [...pts.values()]; zoomTo(act.s * Math.hypot(a[0] - b[0], a[1] - b[1]) / act.d, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); } return; }
  if (e.pointerId !== act.id) return;
  if (act.k === 'paint') { const warp = act.kind === 'warp'; for (const q of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) { if (warp && act.s.pts.length > MAX_POINTS - 20) act.s = app.studio.nextStroke(act.s); addPoint(act.s, brushAt(act.kind, uvAt(q)), act.W, act.H); } draw(); return; }
  if (act.k === 'studio') { app.studio.move(e, uvAt(e)); draw(); return; }
  if (act.k === 'pan') { if (app.view.fit) return; app.view.x = clamp(act.vx - (e.clientX - act.x) * L.dpr / L.w, 0, 1); app.view.y = clamp(act.vy - (e.clientY - act.y) * L.dpr / L.h, 0, 1); draw(); return; }
  const [u, v] = uvAt(e);
  if (act.k === 'crop') live({ crop: dragCrop(p, act.c, act.h, u - act.uv[0], v - act.uv[1]) });
  else { const m = maskNow(); if (m) { Object.assign(m, dragMask(act.m, act.h, act.c, act.uv, [u, v], e.shiftKey)); draw(); } }
});
function dragMask(o, h, c, from, to, both) {
  const dx = (to[0] - from[0]) * c.w, dy = (to[1] - from[1]) * c.h, P = (...k) => Object.fromEntries(k.map(n => [n, clamp(o[n] + (n.includes('x') ? dx : dy), -1, 2)]));
  if (h === 'p0') return P('x0', 'y0'); if (h === 'p1') return P('x1', 'y1'); if (h === 'mid') return P('x0', 'y0', 'x1', 'y1'); if (h === 'c') return P('cx', 'cy');
  const dist = q => Math.hypot((c.x + q[0] * c.w - o.cx) / o.rx, (c.y + q[1] * c.h - o.cy) / o.ry);
  let kx = h === 'rx' ? 1 + dx / o.rx : h === 'lx' ? 1 - dx / o.rx : 1, ky = h === 'ry' ? 1 + dy / o.ry : h === 'ty' ? 1 - dy / o.ry : 1;
  if (h === 'ring') kx = ky = dist(to) / Math.max(.01, dist(from)); else if (both) kx = ky = 'rxlx'.includes(h) ? kx : ky;
  if (kx === ky) kx = ky = clamp(kx, .01 / Math.min(o.rx, o.ry), 2 / Math.max(o.rx, o.ry)); // 縦横の形を保ったまま上限・下限で止める
  return { rx: clamp(o.rx * kx, .01, 2), ry: clamp(o.ry * ky, .01, 2) };
}
const up = e => { pts.delete(e.pointerId); if (act?.k === 'paint' && act.id === e.pointerId) endPaint(e.type === 'pointercancel'); if (act?.k === 'studio' && act.id === e.pointerId) { act = null; app.dragging = false; stage.style.cursor = ''; app.studio.end(e.type === 'pointercancel'); draw(); } if (act && act.id === e.pointerId && (act.k === 'crop' || act.k === 'mask')) { app.dragging = false; stage.style.cursor = ''; const k = act.k; act = null; if (k === 'crop') app.current.edit.crop = effectiveCrop(app.current.edit, ...oriented(app.current, app.current.edit)); done(); } if (!pts.size) act = null; stage.classList.remove('panning'); };
stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
// 傾けた写真では、枠が写真の外へ出る手前で止め、動ける向きへは滑らせる
function dragCrop(p, c, h, dx, dy) {
  const to = rawCrop(p, c, h, dx, dy); if (!p.edit.angle && !hasPersp(p.edit)) return to; const [W, H] = oriented(p, p.edit);
  const ok = q => { const r = effectiveCrop({ ...p.edit, crop: q }, W, H); return ['x', 'y', 'w', 'h'].every(k => Math.abs(r[k] - q[k]) < 1e-5); };
  const keep = (a, b) => { if (ok(b)) return b; const mix = t => Object.fromEntries(['x', 'y', 'w', 'h'].map(k => [k, a[k] + (b[k] - a[k]) * t])); let lo = 0, hi = 1; for (let i = 0; i < 16; i++) { const t = (lo + hi) / 2; ok(mix(t)) ? lo = t : hi = t; } return mix(lo); };
  let q = keep(c, to); if (h !== 'move' && aspectOf(p)) return q; q = keep(q, { ...q, x: to.x, w: to.w }); return keep(q, { ...q, y: to.y, h: to.h });
}
function rawCrop(p, c, h, dx, dy) {
  if (h === 'move') return { ...c, x: clamp(c.x + dx, 0, 1 - c.w), y: clamp(c.y + dy, 0, 1 - c.h) };
  let l = c.x, t = c.y, r = c.x + c.w, b = c.y + c.h; const [W, H] = oriented(p, p.edit), a = aspectOf(p), M = .04;
  if (h.includes('w')) l = clamp(l + dx, 0, r - M); if (h.includes('e')) r = clamp(r + dx, l + M, 1); if (h.includes('n')) t = clamp(t + dy, 0, b - M); if (h.includes('s')) b = clamp(b + dy, t + M, 1);
  if (a) { let w = r - l, hh = b - t; const k = a * H / W; if (h.length === 1 ? 'ns'.includes(h) : w / hh > k) w = hh * k; else hh = w / k;
    const mw = h.includes('w') ? c.x + c.w : h.includes('e') ? 1 - c.x : 2 * Math.min(c.x + c.w / 2, 1 - c.x - c.w / 2), mh = h.includes('n') ? c.y + c.h : h.includes('s') ? 1 - c.y : 2 * Math.min(c.y + c.h / 2, 1 - c.y - c.h / 2), s = Math.min(1, mw / w, mh / hh); w *= s; hh *= s;
    l = h.includes('w') ? c.x + c.w - w : h.includes('e') ? c.x : c.x + c.w / 2 - w / 2; t = h.includes('n') ? c.y + c.h - hh : h.includes('s') ? c.y : c.y + c.h / 2 - hh / 2; return { x: l, y: t, w, h: hh }; }
  return { x: l, y: t, w: r - l, h: b - t };
}
function zoomTo(s, cx, cy) {
  const L = app.L; if (!L || L.crop) return; const r = stage.getBoundingClientRect(); cx = ((cx ?? r.left + r.width / 2) - r.left) * L.dpr; cy = ((cy ?? r.top + r.height / 2) - r.top) * L.dpr;
  const u = clamp((cx - L.x) / L.w, 0, 1), v = clamp((cy - L.y) / L.h, 0, 1); s = clamp(s, L.fit, 8); if (s <= L.fit * 1.001) app.view.fit = true; else { const w = L.w / L.s * s, h = L.h / L.s * s; app.view = { fit: false, scale: s, x: clamp(u + (L.W / 2 - cx) / w, 0, 1), y: clamp(v + (L.H / 2 - cy) / h, 0, 1) }; } zoomUI(); draw();
}
const zoomUI = () => { press($('#zoom'), 'z', app.view.fit ? 'fit' : app.view.scale); stage.classList.toggle('pan', !app.view.fit); };
stage.addEventListener('wheel', e => { e.preventDefault(); if (app.L) zoomTo(app.L.s * Math.exp(-e.deltaY * (e.deltaMode ? .05 : .0016)), e.clientX, e.clientY); }, { passive: false });
stage.addEventListener('dblclick', e => { if (!e.target.closest('button,#split') && !e.target.dataset?.h && !brushKind() && !app.studio.dbl(e)) zoomTo(app.view.fit ? 1 : 0, e.clientX, e.clientY); });
$('#zoom').onclick = e => { const z = e.target.dataset.z; if (z) z === 'fit' ? zoomTo(0) : zoomTo(+z); };

/* ---------- 表示の切り替え ---------- */
const hold = on => { if (app.before !== on) { app.before = on; draw(); } };
{ const b = $('#compare [data-c=hold]'); b.onpointerdown = e => { b.setPointerCapture(e.pointerId); hold(true); }; b.onpointerup = b.onpointercancel = b.onblur = () => hold(false); b.onkeydown = e => (e.key === ' ' || e.key === 'Enter') && hold(true); b.onkeyup = () => hold(false); }
$('#compare [data-c=split]').onclick = e => { app.split = app.split === null ? .5 : null; e.currentTarget.setAttribute('aria-pressed', app.split !== null); draw(); };
{ const s = $('#split'); s.onpointerdown = e => { s.setPointerCapture(e.pointerId); s.onpointermove = m => { const r = stage.getBoundingClientRect(); app.split = clamp((m.clientX - r.left) / r.width, .02, .98); draw(); }; }; s.onpointerup = () => s.onpointermove = null; s.onkeydown = e => { const d = { ArrowLeft: -.02, ArrowRight: .02 }[e.key]; if (d) { e.stopPropagation(); app.split = clamp(app.split + d, .02, .98); draw(); } }; }
const toggleClip = () => { app.clip = !app.clip; $('#b-clip').setAttribute('aria-pressed', app.clip); draw(); }; $('#b-clip').onclick = toggleClip;
const surround = c => { document.documentElement.style.setProperty('--surround', c); press($('#surround'), 's', c); localStorage.setItem('gz.surround', c); };
$('#surround').onclick = e => e.target.dataset.s && surround(e.target.dataset.s); surround(localStorage.getItem('gz.surround') || '#474747');
$('#b-undo').onclick = () => app.step(-1); $('#b-redo').onclick = () => app.step(1);
let clipboard = null;
function copyEdit() { clipboard = lookOnly(clone(app.current.edit)); app.said('調整をコピーしました(切り抜きと部分補正を除く)'); }
function pasteEdit() { if (!clipboard) return app.said('先に「調整をコピー」を押してください'); app.commit({ ...clone(app.current.edit), ...clone(clipboard) }, '調整を貼り付け'); }
addEventListener('keydown', e => {
  if (!app.current || document.querySelector('dialog[open]') || e.target.matches('input[type=text],textarea,select')) return; const c = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  const next = d => { const i = app.photos.indexOf(app.current) + d; if (app.photos[i]) app.open(app.photos[i]); };
  const f = c ? { z: () => app.step(e.shiftKey ? 1 : -1), y: () => app.step(1), e: openExport, ...app.studio.ctrlKeys(e), c: () => getSelection().isCollapsed && copyEdit(), v: pasteEdit }[k] : e.altKey ? null : { '\\': () => hold(true), '¥': () => hold(true), j: toggleClip, z: () => zoomTo(app.view.fit ? 1 : 0), r: () => setTab(app.tab === 'crop' ? 'adjust' : 'crop'), m: () => setTab(app.tab === 'mask' ? 'adjust' : 'mask'), h: () => setTab(app.tab === 'heal' ? 'adjust' : 'heal'), s: () => setTab(app.tab === 'select' ? 'adjust' : 'select'), l: () => setTab(app.tab === 'layer' ? 'adjust' : 'layer'), w: () => setTab(app.tab === 'warp' ? 'adjust' : 'warp'), ...(brushKind() || app.tab === 'select' ? { '[': () => resize(1 / 1.15), ']': () => resize(1.15), ' ': () => { if (!space) { space = true; stage.classList.add('pan'); ringUI(); } } } : {}), escape: () => { if (app.studio.escape()) return; app.picking = false; setTab('adjust'); }, ...(e.target.matches('input[type=range],[role=slider]') ? {} : { arrowleft: () => next(-1), arrowright: () => next(1), ...app.studio.keys(e) }) }[k];
  if (f) { e.preventDefault(); f(); }
});
const resize = k => { const b = brushKind(); if (!b) return; app.size[b] = clamp(+(app.size[b] * k).toFixed(1) + (k > 1 && app.size[b] < .7 ? .1 : 0), .2, b === 'heal' ? 15 : 30); sync(); ringUI(); };
addEventListener('keyup', e => ['\\', '¥'].includes(e.key) && hold(false)); const spaceUp = () => { if (space) { space = false; zoomUI(); ringUI(); } }; addEventListener('keyup', e => e.key === ' ' && spaceUp()); addEventListener('blur', spaceUp);
new ResizeObserver(draw).observe(stage);

/* ---------- 開く ---------- */
const pick = () => $('#file').click(); $('#b-open').onclick = $('#w-open').onclick = pick; $('#file').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
$('#w-sample').onclick = async e => { const b = e.currentTarget; b.disabled = true; b.textContent = '読み込んでいます'; try { const r = await fetch('samples/lake.dng'); if (!r.ok) throw 0; await addFiles([new File([await r.blob()], 'サンプル.dng')]); } catch { b.textContent = '読み込めませんでした。もう一度試す'; } b.disabled = false; };
let depth = 0; const hasFiles = e => e.dataTransfer?.types.includes('Files');
addEventListener('dragenter', e => { if (hasFiles(e)) { depth++; $('#drop').hidden = false; } }); addEventListener('dragleave', e => { if (hasFiles(e) && --depth <= 0) { depth = 0; $('#drop').hidden = true; } }); addEventListener('dragover', e => e.preventDefault());
stage.addEventListener('dragstart', e => e.preventDefault());
addEventListener('drop', async e => { const ok = hasFiles(e); e.preventDefault(); depth = 0; $('#drop').hidden = true; if (!ok) return; const out = [], walk = async n => { if (n.isFile) out.push(await new Promise((r, j) => n.file(r, j))); else if (n.isDirectory) { const rd = n.createReader(); for (;;) { const l = await new Promise((r, j) => rd.readEntries(r, j)); if (!l.length) break; for (const x of l) await walk(x); } } }; const items = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean), files = [...e.dataTransfer.files]; if (items.length) for (const i of items) await walk(i); addFiles(out.length ? out : files); });

/* ---------- 書き出し ---------- */
const ex = { format: 'jpeg', quality: 92, longEdge: null };
function openExport() { if (!app.current?.tex) return; exInfo(); $('#ex-alpha').hidden = !app.current.edit.cut; $('#ex-allf').hidden = app.photos.length < 2; $('#d-export').showModal(); }
const exInfo = () => { const [w, h] = outputSize(app.current, app.current.edit), k = ex.longEdge ? Math.min(1, ex.longEdge / Math.max(w, h)) : 1; $('#ex-info').textContent = `${Math.round(w * k)} × ${Math.round(h * k)}px、sRGB`; };
$('#b-export').onclick = openExport; $('#ex-format').onclick = e => { const f = e.target.dataset.f; if (f) { ex.format = f; press($('#ex-format'), 'f', f); $('#ex-qf').hidden = f !== 'jpeg'; } }; $('#ex-q').oninput = e => { ex.quality = +e.target.value; $('#ex-qo').textContent = ex.quality; }; $('#ex-size').onchange = e => { ex.longEdge = +e.target.value || null; exInfo(); };
$('#ex-go').onclick = async () => {
  const b = $('#ex-go'), start = app.current, list = $('#ex-all').value === 'all' && app.photos.length > 1 ? [...app.photos] : [start]; b.disabled = true; let n = 0;
  try { for (const p of list) { if (!p.tex) await app.open(p); if (!p.tex) continue; b.textContent = '細部の現像を待っています'; await app.untilFull(p); await app.healed(p); const r = await exportPhoto(app.engine, p, clone(p.edit), ex, q => b.textContent = `${list.length > 1 ? `${n + 1}/${list.length}枚目 ` : ''}${Math.round(q * 100)}%`); download(r); n++; } if (list.length > 1) await app.open(start); $('#d-export').close(); app.said(n > 1 ? `${n}枚を書き出しました` : n ? '書き出しました' : '書き出せる写真がありませんでした'); }
  catch (e) { console.error(e); $('#ex-info').textContent = `書き出せませんでした。大きさを小さくしてもう一度試してください(${e.message})`; } b.disabled = false; b.textContent = '書き出す';
};

/* ---------- AI接続 ---------- */
app.agent = new Agent(app); let connectedOnce = false;
const HOW = {
  claude: () => '<ol><li>Claudeの「カスタマイズ」から「コネクタ」を開く</li><li>「カスタムコネクタを追加」を選び、上のURLを貼って追加する</li><li>チャットで「Genzoyaの写真を自然に仕上げて」と頼む</li></ol>',
  chatgpt: () => '<ol><li>ChatGPTの設定で「アプリ」(または「コネクタ」)の詳細設定を開き、開発者モードを有効にする</li><li>新しいアプリを作成し、上のURLを貼る。認証は「なし」を選ぶ</li><li>チャットでGenzoyaを選び、「写真を自然に仕上げて」と頼む</li></ol><p class="small" style="margin:8px 0 0">プランによっては、AIが見るだけで調整はできない場合があります。</p>',
  code: u => `<p style="margin:0 0 4px">ターミナルで次を実行します。</p><code>claude mcp add --transport http genzoya ${u}</code>`,
};
let how = 'claude'; const link = app.link = new Link(RELAY, app.agent, (s, tool, retry) => {
  document.body.dataset.link = s; const on = s !== 'off' && s !== 'replaced'; $('#b-ai span').textContent = s === 'ready' ? 'AI接続中' : s === 'working' ? 'AIが作業中' : s === 'connecting' ? '接続しています' : 'AIとつなぐ';
  $('#ai-off').hidden = on || !RELAY; $('#ai-none').hidden = !!RELAY; $('#ai-on').hidden = !on; if (s === 'ready') connectedOnce = true;
  $('#ai-state').textContent = s === 'ready' || s === 'working' ? 'AIからの依頼を待っています。' : retry ? '中継サーバーにつながりません。自動でつなぎ直しています。' : '接続しています。';
  if (s === 'replaced') app.said('別のタブでAI接続を始めたため、このタブの接続を切りました'); if (on) { $('#ai-url').value = link.url; $('#ai-how').innerHTML = HOW[how](link.url); localStorage.setItem('gz.ai', '1'); }
});
link.onState('off');
$('#b-ai').onclick = () => $('#d-ai').showModal(); $('#ai-start').onclick = () => link.start(); $('#ai-stop').onclick = () => { localStorage.removeItem('gz.ai'); link.stop(); }; $('#ai-new').onclick = () => link.start(true);
$('#ai-copy').onclick = async e => { const b = e.currentTarget; try { await navigator.clipboard.writeText(link.url); } catch { $('#ai-url').select(); document.execCommand('copy'); } b.textContent = 'コピーしました'; setTimeout(() => b.textContent = 'コピー', 1600); };
$('#ai-app').onclick = e => { const a = e.target.dataset.a; if (a) { how = a; press($('#ai-app'), 'a', a); $('#ai-how').innerHTML = HOW[a](link.url); } };

/* ---------- 起動 ---------- */
app.store = new Store(() => { app.store.version++; draw(); }); app.store.version = 0; app.store.onFull = () => app.said('保存領域が足りないため、重ねた写真や選択範囲は、ページを閉じると消えます');
app.studio = new Studio({ app, $, el, button, slider, section, brushSlider, live, done, doneOne, draw, rebuild, sync, setTab, mapMasks, widgets: () => widgets, press });
{ const ids = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('gz.e.')) try { const d = JSON.parse(localStorage.getItem(k)); ids.push(...usedAssets(d)); } catch { /* 壊れた保存は無視 */ } } app.store.sweep(ids); }
try { app.engine = new Engine(canvas, app.store); zoomUI(); if (RELAY && localStorage.getItem('gz.ai')) link.start(); }
catch (e) { console.error(e); $('#welcome .copy').replaceChildren(el('h1', { textContent: 'このブラウザでは動きません' }), el('p', { textContent: e.message })); }
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); app.said('GPUの処理が中断されました。ページを再読み込みしてください。編集内容は保存されています', true); });
