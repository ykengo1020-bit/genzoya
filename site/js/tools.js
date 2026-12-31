// AIに見せる道具の一覧。中継サーバーとブラウザの両方がこれを読む。
import { PARAMS, MASK_PARAMS, MASK_SHAPE, PRESETS } from './params.js';
const num = q => ({ type: q.def === null ? ['number', 'null'] : 'number', minimum: q.min, maximum: q.max, description: q.en });
const props = list => Object.fromEntries(list.map(q => [q.key, num(q)]));
const pts = { type: ['array', 'null'], items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, description: '[x,y] points from 0 to 1, e.g. [[0,0],[0.25,0.2],[0.75,0.8],[1,1]]' };
export const SETTINGS = {
  type: 'object', additionalProperties: false, properties: {
    ...props(PARAMS), monochrome: { type: 'boolean', description: 'Black and white. lum* sliders then control how bright each colour becomes' },
    rotate: { type: 'number', enum: [0, 90, 180, 270], description: 'Clockwise rotation' }, flipH: { type: 'boolean', description: 'Mirror horizontally' },
    crop: { type: ['object', 'null'], description: 'Crop as fractions of the whole uncropped frame. null = no crop', properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }, required: ['x', 'y', 'w', 'h'] },
    curve: { type: ['object', 'null'], description: 'Tone curves on the display-encoded image', properties: { rgb: pts, r: pts, g: pts, b: pts } },
  },
};
const n01 = d => ({ type: 'number', description: d });
const MASK = {
  type: { type: 'string', enum: ['linear', 'radial', 'luminance'] }, name: { type: 'string', description: 'Short Japanese label shown to the person, e.g. 空' },
  x0: n01('linear: x where the effect is full'), y0: n01('linear: y where the effect is full'), x1: n01('linear: x where it has faded to nothing'), y1: n01('linear: y where it has faded to nothing'),
  cx: n01('radial: centre x'), cy: n01('radial: centre y'), rx: n01('radial: horizontal radius'), ry: n01('radial: vertical radius'),
  invert: { type: 'boolean', description: 'Affect the outside instead' }, on: { type: 'boolean' }, ...props(MASK_SHAPE), ...props(MASK_PARAMS),
};
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const RO = { readOnlyHint: true, openWorldHint: false }, RW = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const preview = { type: 'boolean', description: 'Return the resulting picture (default true)' };

export const TOOLS = [
  { name: 'view_photo', title: '写真を見る', annotations: RO, description: 'Look at the open photo as it is currently developed, with current settings, camera data and tone statistics. Start here. Use region to zoom in and judge focus, noise or detail.',
    inputSchema: obj({ before: { type: 'boolean', description: 'Show it without edits' }, region: { type: 'object', description: 'Part of the picture to zoom into, as fractions 0-1', properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } }, required: ['x', 'y', 'w', 'h'] }, longEdge: { type: 'number', minimum: 256, maximum: 1600, description: 'Pixels, default 1024' } }) },
  { name: 'adjust', title: '調整する', annotations: RW, description: 'Change development settings of the open photo. Only the settings you pass change; values are absolute, not relative. The person sees the change live and can undo it. Returns the new picture, so check it and refine.',
    inputSchema: obj({ settings: SETTINGS, note: { type: 'string', description: 'One short Japanese sentence telling the person why, shown in the app' }, preview }, ['settings']) },
  { name: 'compare_variants', title: '案を見比べる', annotations: RO, description: 'Render 2-4 alternative settings side by side on one sheet without changing the photo. Good for choosing a direction before calling adjust.',
    inputSchema: obj({ variants: { type: 'array', minItems: 2, maxItems: 4, items: obj({ label: { type: 'string' }, settings: SETTINGS }, ['settings']) } }, ['variants']) },
  { name: 'auto_adjust', title: '自動補正', annotations: RW, description: 'Set exposure, highlights, shadows, whites, blacks and vibrance automatically from the photo. A useful starting point.', inputSchema: obj({ preview }) },
  { name: 'set_mask', title: '部分補正', annotations: RW, description: 'Add a local adjustment, or update one by id. Coordinates are fractions (0-1) of the picture as returned by view_photo. linear = gradient (skies, foregrounds), radial = ellipse (faces, subjects), luminance = everything within lumMin-lumMax.',
    inputSchema: obj({ id: { type: 'string', description: 'Existing mask to update. Omit to add' }, ...MASK, preview }) },
  { name: 'remove_mask', title: '部分補正を消す', annotations: RW, description: 'Remove a local adjustment by id.', inputSchema: obj({ id: { type: 'string' } }, ['id']) },
  { name: 'apply_preset', title: 'プリセット', annotations: RW, description: `Apply a built-in look on top of the current settings. ${PRESETS.map(q => `${q.id}: ${q.en}`).join('; ')}.`, inputSchema: obj({ preset: { type: 'string', enum: PRESETS.map(q => q.id) }, preview }, ['preset']) },
  { name: 'history', title: '元に戻す', annotations: RW, description: 'Undo, redo, or reset every edit of the open photo.', inputSchema: obj({ action: { type: 'string', enum: ['undo', 'redo', 'reset'] }, preview }, ['action']) },
  { name: 'list_photos', title: '写真の一覧', annotations: RO, description: 'List the photos loaded in the app, with camera data and which one is open.', inputSchema: obj({}) },
  { name: 'open_photo', title: '写真を切り替える', annotations: RW, description: 'Open another loaded photo by id.', inputSchema: obj({ id: { type: 'string' }, preview }, ['id']) },
  { name: 'copy_look', title: '調整を他の写真へ', annotations: RW, description: 'Copy the look of the open photo (everything except crop, rotation and masks) to other loaded photos.', inputSchema: obj({ to: { type: 'array', items: { type: 'string' }, description: 'Photo ids. Omit for all other photos' } }) },
  { name: 'export_photo', title: '書き出す', annotations: RW, description: "Develop at full quality and save to the person's downloads folder. Only call when they ask to save or export.", inputSchema: obj({ format: { type: 'string', enum: ['jpeg', 'png', 'tiff'] }, quality: { type: 'number', minimum: 40, maximum: 100 }, longEdge: { type: 'number', minimum: 256, maximum: 20000, description: 'Resize so the longer side has this many pixels' } }) },
];
export const INSTRUCTIONS = `Genzoya is a RAW photo developer running in the person's browser. Their photo stays there; you see reduced previews.
Work like a careful retoucher: view_photo first, decide what the picture needs, adjust in a few purposeful steps, and look at each returned image before going on. Judge skin, skies and clipped areas. Prefer restrained values (most sliders within ±40) unless asked for a strong look. The statistics report how much is clipped to pure white or black.
The person watches the edit live and may move sliders between your calls, so trust the settings in the latest result. If a tool says the app is not open, ask them to open the Genzoya page and turn on the AI connection. Reply in the person's language.`;
