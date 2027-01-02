// 調整項目の唯一の定義。GUI・描画エンジン・MCP(中継サーバー)が同じものを使う。
const p = (key, label, min, max, def, step, en, extra = {}) => ({ key, label, min, max, def, step, en, ...extra });

export const COLORS = [
  ['Red', 'レッド', 29], ['Orange', 'オレンジ', 55], ['Yellow', 'イエロー', 105], ['Green', 'グリーン', 142],
  ['Aqua', 'アクア', 195], ['Blue', 'ブルー', 260], ['Purple', 'パープル', 300], ['Magenta', 'マゼンタ', 340],
];

export const PARAMS = [
  p('temp', '色温度', 2000, 15000, null, 50, 'White balance in Kelvin. Higher = warmer picture. null = as shot'),
  p('tint', '色かぶり補正', -150, 150, null, 1, 'Green(-) to magenta(+) balance. null = as shot'),
  p('exposure', '露光量', -5, 5, 0, 0.05, 'Exposure in stops (EV)'),
  p('contrast', 'コントラスト', -100, 100, 0, 1, 'Global contrast around middle grey'),
  p('highlights', 'ハイライト', -100, 100, 0, 1, 'Bright areas. Negative recovers detail in skies'),
  p('shadows', 'シャドウ', -100, 100, 0, 1, 'Dark areas. Positive opens shadows'),
  p('whites', '白レベル', -100, 100, 0, 1, 'White point'),
  p('blacks', '黒レベル', -100, 100, 0, 1, 'Black point. Negative deepens blacks'),
  p('texture', 'テクスチャ', -100, 100, 0, 1, 'Fine detail contrast. Negative smooths skin'),
  p('clarity', '明瞭度', -100, 100, 0, 1, 'Midtone local contrast'),
  p('dehaze', 'かすみの除去', -100, 100, 0, 1, 'Removes(+) or adds(-) atmospheric haze'),
  p('vibrance', '自然な彩度', -100, 100, 0, 1, 'Saturation that favours muted colours and protects skin'),
  p('saturation', '彩度', -100, 100, 0, 1, 'Overall saturation'),
  p('sharpen', 'シャープ', 0, 150, 40, 1, 'Capture sharpening amount', { jpegDef: 0 }),
  p('sharpenRadius', '半径', 0.5, 3, 1, 0.1, 'Sharpening radius in pixels'),
  p('noiseLuma', 'ノイズ軽減', 0, 100, 0, 1, 'Luminance noise reduction'),
  p('noiseColor', 'カラーノイズ軽減', 0, 100, 25, 1, 'Colour noise reduction', { jpegDef: 0 }),
  p('vignette', '周辺光量', -100, 100, 0, 1, 'Darkens(-) or brightens(+) the corners'),
  p('grain', '粒子', 0, 100, 0, 1, 'Film grain amount'),
  p('grainSize', '粒子サイズ', 10, 100, 30, 1, 'Film grain size'),
  p('distortion', 'ゆがみ補正', -100, 100, 0, 1, 'Manual barrel(+)/pincushion(-) lens correction'),
  p('angle', '傾き', -45, 45, 0, 0.1, 'Straighten in degrees, clockwise positive. The crop shrinks automatically to stay inside the photo'),
  p('perspV', '縦の遠近', -100, 100, 0, 1, 'Vertical perspective. Negative widens the top: use it when a building photographed from below leans backwards'),
  p('perspH', '横の遠近', -100, 100, 0, 1, 'Horizontal perspective. Negative widens the left side'),
  ...['Shadow', 'Mid', 'High'].flatMap((z, i) => [
    p(`grade${z}Hue`, '色相', 0, 360, 0, 1, `Colour grading hue for ${['shadows', 'midtones', 'highlights'][i]} (0 red, 60 yellow, 120 green, 180 cyan, 240 blue, 300 magenta)`),
    p(`grade${z}Sat`, '強さ', 0, 100, 0, 1, `Colour grading strength for ${['shadows', 'midtones', 'highlights'][i]}`),
  ]),
  ...COLORS.flatMap(([en, ja]) => [
    p(`hue${en}`, ja, -100, 100, 0, 1, `Shift hue of ${en.toLowerCase()}s`),
    p(`sat${en}`, ja, -100, 100, 0, 1, `Saturation of ${en.toLowerCase()}s`),
    p(`lum${en}`, ja, -100, 100, 0, 1, `Brightness of ${en.toLowerCase()}s`),
  ]),
];
export const PARAM = Object.fromEntries(PARAMS.map(x => [x.key, x]));

export const MASK_PARAMS = [
  p('exposure', '露光量', -4, 4, 0, 0.05, 'Stops'),
  p('contrast', 'コントラスト', -100, 100, 0, 1, 'Local contrast'),
  p('highlights', 'ハイライト', -100, 100, 0, 1, 'Highlights'),
  p('shadows', 'シャドウ', -100, 100, 0, 1, 'Shadows'),
  p('temp', '色温度', -100, 100, 0, 1, 'Relative: cooler(-) warmer(+)'),
  p('tint', '色かぶり補正', -100, 100, 0, 1, 'Relative: green(-) magenta(+)'),
  p('saturation', '彩度', -100, 100, 0, 1, 'Saturation'),
  p('clarity', '明瞭度', -100, 100, 0, 1, 'Midtone local contrast'),
  p('blur', 'ぼかし(ボケ)', 0, 100, 0, 1, 'Lens-like background blur inside the mask. Pixels outside the mask do not bleed in'),
];
export const MASK_SHAPE = [
  p('feather', '境目のぼかし', 0, 100, 50, 1, 'Edge softness of a radial, brushed or selection mask'),
  p('lumMin', '明るさの下限', 0, 100, 0, 1, 'Only affect tones brighter than this (0-100)'),
  p('lumMax', '明るさの上限', 0, 100, 100, 1, 'Only affect tones darker than this (0-100)'),
];
export const MASK_TYPES = { linear: '線形グラデーション', radial: '円形グラデーション', luminance: '明るさの範囲', brush: 'ブラシ', area: '選択範囲' };
export const HEAL_MODES = { fill: '自動で消す', heal: '見本をなじませる', clone: '見本をそのまま写す' };
export const MAX_HEALS = 200, MAX_POINTS = 400;
const points = v => { if (!Array.isArray(v) || !v.length || v.length > MAX_POINTS) throw new Error(`points must be 1-${MAX_POINTS} [x,y] pairs`); return v.map(q => { if (!Array.isArray(q) || q.length !== 2) throw new Error('points must be [x,y] pairs'); return q.map(x => +num(x, -1, 2, 'point').toFixed(5)); }); };
const shortId = id => typeof id === 'string' && id ? id.slice(0, 12) : Math.random().toString(36).slice(2, 8);
/** 「消す」の1筆。座標は回転や切り抜きをする前の元画像を0..1とする。r は長辺に対する半径 */
export function cleanHeal(h) {
  const mode = h.mode ?? 'fill'; if (!HEAL_MODES[mode]) throw new Error(`heal mode must be one of ${Object.keys(HEAL_MODES).join(', ')}`);
  return { id: shortId(h.id), mode, r: +num(h.r, .0005, .25, 'r').toFixed(5), pts: points(h.pts), ...(mode === 'fill' ? {} : { dx: +num(h.dx, -1, 1, 'dx').toFixed(5), dy: +num(h.dy, -1, 1, 'dy').toFixed(5) }) };
}
export const MAX_MASKS = 8;

/* ---- レイヤー ---- */
export const BLENDS = { normal: '通常', multiply: '乗算', darken: '比較(暗)', burn: '焼き込み', screen: 'スクリーン', lighten: '比較(明)', dodge: '覆い焼き', overlay: 'オーバーレイ', softlight: 'ソフトライト', hardlight: 'ハードライト', difference: '差の絶対値', hue: '色相', saturation: '彩度', color: 'カラー', luminosity: '輝度' };
export const LAYER_TYPES = { image: '写真', text: '文字', shape: '図形', fill: '塗りつぶし' };
export const SHAPES = { rect: '四角', ellipse: '円', triangle: '三角', star: '星', bubble: '吹き出し', line: '線', arrow: '矢印' };
export const FONTS = { gothic: 'ゴシック', mincho: '明朝', round: '丸ゴシック', pop: '太い見出し', serif: '欧文セリフ', script: '手書き風', mono: '等幅' };
export const MAX_LAYERS = 40;
const pick = (v, set, name) => { if (!Object.hasOwn(set, v)) throw new Error(`${name} must be one of ${Object.keys(set).join(', ')}`); return v; };
const hex = (v, name) => { if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) throw new Error(`${name} must be a colour like #ff8800`); return v.toLowerCase(); };
const asset = (v, name) => { if (v == null) return null; if (!/^[0-9a-f]{16}$/.test(v)) throw new Error(`${name} is not a stored item`); return v; };
const R = (lo, hi, d = 4) => (v, k) => +num(v, lo, hi, k).toFixed(d), B = v => !!v;
const COMMON = { name: v => String(v).slice(0, 40), on: B, under: B, opacity: R(0, 100, 1), blend: v => pick(v, BLENDS, 'blend'), x: R(-3, 4, 5), y: R(-3, 4, 5), rot: (v, k) => { const a = ((num(v, -3600, 3600, k) + 180) % 360 + 360) % 360 - 180; return +a.toFixed(2); }, mask: v => asset(v, 'mask'), maskInvert: B, maskFeather: R(0, 100, 1) };
/** 重ねた写真を周りになじませる補正。どれも0なら元のまま */
export const FIT = [['exposure', '明るさ', -3, 3, .05, 'Stops'], ['contrast', 'コントラスト', -100, 100, 1, 'Contrast'], ['blacks', '黒の浅さ', -100, 100, 1, 'Raise (+) blacks to match haze, or deepen (-)'], ['temp', '色温度', -100, 100, 1, 'Cooler (-) or warmer (+)'], ['tint', '色かぶり', -100, 100, 1, 'Green (-) or magenta (+)'], ['saturation', '彩度', -100, 100, 1, 'Saturation'],
  ['blur', 'ぼけ', 0, 100, 1, 'Soften to match the focus of the photo'], ['grain', '粒子', 0, 100, 1, 'Add noise to match the photo'], ['edge', '縁の色残りを消す', 0, 100, 1, 'Trim and clean leftover background colour along a cut-out edge'], ['wrap', '光の回り込み', 0, 100, 1, 'Light from the background spills over the edge'], ['melt', '境目を溶かす', 0, 100, 1, 'Shift colours so the border disappears into the photo, like a patch. For pasted skin, sky, ground or walls; not for cut-out objects'], ['ground', '足元の影', 0, 100, 1, 'Contact shadow on the ground under the object']].map(([key, label, min, max, step, en]) => ({ key, label, min, max, step, def: 0, en }));
const SHADOW = { shadow: R(0, 100, 1), shadowColor: hex, stroke: R(0, 100, 1), strokeColor: hex };
// x,y は中心(切り抜き前の枠 0..1)。大きさはどれも写真の長辺に対する割合
const LAYER = {
  image: { src: v => asset(v, 'src'), w: R(.002, 10, 5), h: R(.002, 10, 5), flip: B, ...SHADOW, ...Object.fromEntries(FIT.map(q => [q.key, R(q.min, q.max, 2)])) },
  text: { text: v => String(v).slice(0, 2000), font: v => pick(v, FONTS, 'font'), fontName: v => String(v).replace(/["'\\;{}]/g, '').slice(0, 60), size: R(.002, 2, 5), color: hex, bold: B, italic: B, align: v => pick(v, { left: 1, center: 1, right: 1 }, 'align'), vertical: B, leading: R(.6, 4, 2), spacing: R(-.5, 2, 3), ...SHADOW },
  shape: { shape: v => pick(v, SHAPES, 'shape'), w: R(.002, 10, 5), h: R(.002, 10, 5), color: hex, filled: B, radius: R(0, 100, 1), ...SHADOW },
  fill: { color: hex, gradient: B, color2: hex, fade: B, gradAngle: R(-360, 360, 1), radial: B },
};
const LAYER_DEF = { common: { name: '', on: true, under: false, opacity: 100, blend: 'normal', x: .5, y: .5, rot: 0, mask: null, maskInvert: false, maskFeather: 0 }, shadow: { shadow: 0, shadowColor: '#000000', stroke: 0, strokeColor: '#000000' },
  image: { src: null, w: .5, h: .33, flip: false, ...Object.fromEntries(FIT.map(q => [q.key, 0])) }, text: { text: '文字', font: 'gothic', fontName: '', size: .07, color: '#ffffff', bold: true, italic: false, align: 'center', vertical: false, leading: 1.3, spacing: 0 },
  shape: { shape: 'rect', w: .3, h: .2, color: '#ffffff', filled: true, radius: 0 }, fill: { color: '#ffffff', gradient: false, color2: '#000000', fade: false, gradAngle: 90, radial: false } };
export const layerKeys = type => Object.keys({ ...COMMON, ...LAYER[type] });
export function cleanLayer(l, base) {
  const type = pick(base?.type ?? l.type, LAYER_TYPES, 'layer type'), F = { ...COMMON, ...LAYER[type] }, o = base ? clone(base) : { id: shortId(l.id), type, ...LAYER_DEF.common, ...(type === 'fill' ? {} : LAYER_DEF.shadow), ...LAYER_DEF[type] };
  for (const k in F) if (l[k] !== undefined) o[k] = F[k](l[k], k);
  if (type === 'image' && !o.src) throw new Error('image layers need a picture chosen by the person'); return o;
}
/* ---- 変形と背景の切り抜き ---- */
export const WARPS = { push: '押し動かす', bloat: 'ふくらませる', pinch: 'すぼめる', twirl: '右に渦', untwirl: '左に渦', restore: '元に戻す' };
export const MAX_WARPS = 300;
export const cleanWarp = s => ({ id: shortId(s.id), tool: pick(s.tool, WARPS, 'warp tool'), r: +num(s.r, .003, .5, 'r').toFixed(5), k: +num(s.k ?? .5, .02, 1, 'k').toFixed(3), pts: points(s.pts) });
export const cleanCut = c => c == null ? null : { mask: asset(c.mask, 'cut.mask') ?? (() => { throw new Error('cut.mask is required'); })(), invert: !!c.invert, feather: R(0, 100, 1)(c.feather ?? 0, 'feather'), shift: R(-100, 100, 1)(c.shift ?? 0, 'shift') };
const cleanPersp = v => { if (v === null) return null; if (!Array.isArray(v) || v.length !== 9) throw new Error('persp must be 9 numbers'); return v.map(x => num(x, -1e4, 1e4, 'persp')); };

const line = () => [[0, 0], [1, 1]];
export function defaults(kind = 'raw') {
  const e = {};
  for (const q of PARAMS) e[q.key] = kind === 'jpeg' && 'jpegDef' in q ? q.jpegDef : q.def;
  e.monochrome = false; e.rotate = 0; e.flipH = false;
  e.crop = { x: 0, y: 0, w: 1, h: 1 };
  e.curve = { rgb: line(), r: line(), g: line(), b: line() };
  e.persp = null; e.masks = []; e.heals = []; e.warp = []; e.layers = []; e.cut = null; e.sel = null;
  return e;
}
export const clone = o => structuredClone(o);
const num = (v, lo, hi, name) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${name} must be a number`);
  return Math.min(hi, Math.max(lo, v));
};
const snap = (v, step) => +(Math.round(v / step) * step).toFixed(3);

function cleanCurve(c, name) {
  if (!Array.isArray(c) || c.length < 2 || c.length > 16) throw new Error(`curve.${name} must be 2-16 [x,y] points in 0..1`);
  const pts = c.map(q => {
    if (!Array.isArray(q) || q.length !== 2) throw new Error(`curve.${name} points must be [x,y]`);
    return [num(q[0], 0, 1, 'curve x'), num(q[1], 0, 1, 'curve y')];
  }).sort((a, b) => a[0] - b[0]);
  return pts.filter((q, i) => i === 0 || q[0] - pts[i - 1][0] > 0.002);
}
export function cleanMask(m, base) {
  const type = m.type ?? base?.type;
  if (!MASK_TYPES[type]) throw new Error(`mask type must be one of ${Object.keys(MASK_TYPES).join(', ')}`);
  const o = base ? clone(base) : { id: Math.random().toString(36).slice(2, 8), type, name: '', on: true, invert: false,
    x0: 0.5, y0: 0, x1: 0.5, y1: 0.5, cx: 0.5, cy: 0.5, rx: 0.25, ry: 0.25,
    ...Object.fromEntries([...MASK_SHAPE, ...MASK_PARAMS].map(q => [q.key, q.def])) };
  for (const k of ['x0', 'y0', 'x1', 'y1', 'cx', 'cy']) if (m[k] !== undefined) o[k] = num(m[k], -1, 2, k);
  for (const k of ['rx', 'ry']) if (m[k] !== undefined) o[k] = num(m[k], 0.01, 2, k);
  for (const q of [...MASK_SHAPE, ...MASK_PARAMS]) if (m[q.key] !== undefined) o[q.key] = snap(num(m[q.key], q.min, q.max, q.key), q.step);
  if (type === 'area') { o.area = asset(m.area ?? o.area, 'area'); if (!o.area) throw new Error('area masks need a selection'); if (!base && m.feather === undefined) o.feather = 0; }
  if (type === 'brush') { const s = m.strokes ?? o.strokes ?? []; if (!Array.isArray(s) || s.length > 300) throw new Error('strokes must be an array of at most 300'); o.strokes = s.map(k => ({ r: +num(k.r, .001, .5, 'r').toFixed(5), ...(k.erase ? { erase: true } : {}), pts: points(k.pts) })); }
  if (m.name !== undefined) o.name = String(m.name).slice(0, 40);
  if (m.invert !== undefined) o.invert = !!m.invert;
  if (m.on !== undefined) o.on = !!m.on;
  return o;
}
const EXTRA = ['monochrome', 'rotate', 'flipH', 'crop', 'curve'];
/** 部分的な変更を検証して合成し、新しい編集状態を返す。未知のキーは黙殺せず知らせる。 */
export function merge(edit, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('settings must be an object');
  const e = clone(edit);
  for (const [k, v] of Object.entries(patch)) {
    if (Object.hasOwn(PARAM, k)) {
      const q = PARAM[k];
      e[k] = v === null ? q.def : snap(num(v, q.min, q.max, k), q.step);
    } else if (k === 'monochrome' || k === 'flipH') e[k] = !!v;
    else if (k === 'rotate') {
      if (![0, 90, 180, 270].includes(v)) throw new Error('rotate must be 0, 90, 180 or 270');
      e.rotate = v;
    } else if (k === 'crop') {
      if (v === null) { e.crop = { x: 0, y: 0, w: 1, h: 1 }; continue; }
      const w = num(v.w, 0.02, 1, 'crop.w'), h = num(v.h, 0.02, 1, 'crop.h');
      e.crop = { x: num(v.x, 0, 1 - w, 'crop.x'), y: num(v.y, 0, 1 - h, 'crop.y'), w, h };
    } else if (k === 'curve') {
      if (v === null) { e.curve = defaults().curve; continue; }
      for (const [c, pts] of Object.entries(v)) {
        if (!['rgb', 'r', 'g', 'b'].includes(c)) throw new Error('curve channels are rgb, r, g, b');
        e.curve[c] = pts === null ? line() : cleanCurve(pts, c);
      }
    } else if (k === 'masks') {
      if (!Array.isArray(v) || v.length > MAX_MASKS) throw new Error(`masks must be an array of at most ${MAX_MASKS}`);
      e.masks = v.map(m => ({ ...cleanMask(m), ...(typeof m.id === 'string' ? { id: m.id.slice(0, 12) } : {}) }));
    } else if (k === 'heals') {
      if (!Array.isArray(v) || v.length > MAX_HEALS) throw new Error(`heals must be an array of at most ${MAX_HEALS}`);
      e.heals = v.map(cleanHeal);
    } else if (k === 'persp') e.persp = cleanPersp(v);
    else if (k === 'cut') e.cut = cleanCut(v);
    else if (k === 'sel') e.sel = asset(v, 'sel');
    else if (k === 'warp' || k === 'layers') {
      const max = k === 'warp' ? MAX_WARPS : MAX_LAYERS; if (!Array.isArray(v) || v.length > max) throw new Error(`${k} must be an array of at most ${max}`);
      e[k] = v.map(k === 'warp' ? cleanWarp : l => cleanLayer(l));
    } else throw new Error(`Unknown setting "${k}". Valid: ${[...PARAMS.map(q => q.key), ...EXTRA].join(', ')}`);
  }
  return e;
}
const PARTS = ['persp', 'masks', 'heals', 'warp', 'layers', 'cut', 'sel'];
/** 初期値と違う項目だけを返す(AIへの報告や保存用)。 */
export function diff(e, base) {
  const o = {};
  for (const k of [...PARAMS.map(q => q.key), ...EXTRA, ...PARTS]) if (JSON.stringify(e[k]) !== JSON.stringify(base[k])) o[k] = e[k];
  return o;
}
const GEOMETRY = new Set(['angle', 'crop', 'rotate', 'flipH', 'distortion', 'perspV', 'perspH', ...PARTS]);
export const lookOnly = o => Object.fromEntries(Object.entries(o).filter(([k]) => !GEOMETRY.has(k)));

export const PRESETS = [
  { id: 'natural', name: '自然に整える', en: 'Gentle all-round polish', set: { highlights: -30, shadows: 20, blacks: -8, vibrance: 14, clarity: 6 } },
  { id: 'landscape', name: '風景をくっきり', en: 'Crisp landscape', set: { highlights: -55, shadows: 30, whites: 12, blacks: -18, clarity: 22, dehaze: 14, vibrance: 28, texture: 12, lumBlue: -12 } },
  { id: 'portrait', name: 'やわらかい人物', en: 'Soft portrait', set: { contrast: -8, highlights: -20, shadows: 18, texture: -22, clarity: -8, vibrance: 8, satOrange: -6, lumOrange: 10 } },
  { id: 'film', name: 'フィルム調', en: 'Faded colour film', set: { contrast: -6, highlights: -25, saturation: -10, grain: 28, gradeShadowHue: 190, gradeShadowSat: 14, gradeHighHue: 45, gradeHighSat: 16, curve: { rgb: [[0, 0.045], [0.25, 0.235], [0.75, 0.77], [1, 0.965]] } } },
  { id: 'evening', name: '夕景をあたたかく', en: 'Warm golden hour', set: { highlights: -40, shadows: 16, vibrance: 18, gradeHighHue: 40, gradeHighSat: 26, gradeShadowHue: 255, gradeShadowSat: 14, satOrange: 10 } },
  { id: 'night', name: '夜景を澄ませる', en: 'Clean cool night', set: { highlights: -45, shadows: 14, blacks: -20, clarity: 12, dehaze: 10, noiseLuma: 30, noiseColor: 45, gradeShadowHue: 235, gradeShadowSat: 14 } },
  { id: 'mono', name: 'モノクロ', en: 'Classic black and white', set: { monochrome: true, contrast: 18, highlights: -20, clarity: 14, lumBlue: -25, lumOrange: 8 } },
  { id: 'mono-hard', name: '硬調モノクロ', en: 'Hard black and white', set: { monochrome: true, contrast: 48, blacks: -35, whites: 20, clarity: 30, grain: 34, lumBlue: -45, lumRed: 15 } },
];
