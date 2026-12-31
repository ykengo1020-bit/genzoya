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
];
export const MASK_SHAPE = [
  p('feather', 'ぼかし', 0, 100, 50, 1, 'Edge softness of a radial mask'),
  p('lumMin', '明るさの下限', 0, 100, 0, 1, 'Only affect tones brighter than this (0-100)'),
  p('lumMax', '明るさの上限', 0, 100, 100, 1, 'Only affect tones darker than this (0-100)'),
];
export const MASK_TYPES = { linear: '線形グラデーション', radial: '円形グラデーション', luminance: '明るさの範囲' };
export const MAX_MASKS = 8;

const line = () => [[0, 0], [1, 1]];
export function defaults(kind = 'raw') {
  const e = {};
  for (const q of PARAMS) e[q.key] = kind === 'jpeg' && 'jpegDef' in q ? q.jpegDef : q.def;
  e.monochrome = false; e.rotate = 0; e.flipH = false;
  e.crop = { x: 0, y: 0, w: 1, h: 1 };
  e.curve = { rgb: line(), r: line(), g: line(), b: line() };
  e.masks = [];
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
    } else throw new Error(`Unknown setting "${k}". Valid: ${[...PARAMS.map(q => q.key), ...EXTRA].join(', ')}`);
  }
  return e;
}
/** 初期値と違う項目だけを返す(AIへの報告や保存用)。 */
export function diff(e, base) {
  const o = {};
  for (const k of [...PARAMS.map(q => q.key), ...EXTRA, 'masks']) if (JSON.stringify(e[k]) !== JSON.stringify(base[k])) o[k] = e[k];
  return o;
}
const GEOMETRY = new Set(['angle', 'crop', 'rotate', 'flipH', 'distortion', 'masks']);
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
