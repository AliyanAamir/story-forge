// Direct edits to one element of a scene file (scenes/<Name>.html), made by hand in the preview.
// Move: HyperFrames' own position edits (data-x / data-y against a data-hf-edit-base-x/y baseline). Its runtime
// applies the delta as a CSS `translate` after the timeline binds, so it adds to whatever GSAP animates.
// Resize: a text element changes its font size; anything else gets CSS `scale`. Retype: the element's text.
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const encode = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// the opening tag of the element with this id: {start, end, tag, name}
export function findElement(src, id) {
  const re = new RegExp(`<([a-zA-Z][\\w-]*)(\\s[^>]*?\\bid=["']${esc(id)}["'][^>]*)>`);
  const m = re.exec(src);
  return m ? {start: m.index, end: m.index + m[0].length, tag: m[0], name: m[1], attrs: m[2]} : null;
}

const parseStyle = (s) => Object.fromEntries(String(s ?? '').split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
  const i = d.indexOf(':');
  return [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()];
}));
const writeStyle = (o) => Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${k}: ${v}`).join('; ');

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}=["']([^"']*)["']`))?.[1];
const setAttr = (tag, name, value) => {
  const re = new RegExp(`\\s${name}=["'][^"']*["']`);
  if (value === null) return tag.replace(re, '');
  return re.test(tag) ? tag.replace(re, ` ${name}="${value}"`) : tag.replace(/\s*\/?>$/, (end) => ` ${name}="${value}"${end.trim()}`);
};
const setStyle = (tag, changes) => {
  const m = tag.match(/\sstyle=(["'])(.*?)\1/s);
  const style = {...parseStyle(m?.[2]), ...changes};
  const body = writeStyle(style).replace(/"/g, "'");
  if (m) return tag.replace(m[0], body ? ` style="${body}"` : '');
  return body ? tag.replace(/\s*\/?>$/, (end) => ` style="${body}"${end.trim()}`) : tag;
};

// The element's current hand edits: {x, y, scale, fontSize}
export function handOffsets(src, id) {
  const el = findElement(src, id);
  if (!el) return null;
  const style = parseStyle(el.tag.match(/\sstyle=(["'])(.*?)\1/s)?.[2]);
  const num = (v) => parseFloat(v) || 0;
  return {x: num(attr(el.tag, 'data-x')) - num(attr(el.tag, 'data-hf-edit-base-x')), y: num(attr(el.tag, 'data-y')) - num(attr(el.tag, 'data-hf-edit-base-y')), scale: parseFloat(style.scale) || 1, fontSize: parseFloat(style['font-size']) || null};
}

// patch: {x, y} (px in the scene), {scale} or {fontSize} (px), {style: {color, ...}}, {text}. Returns the new source.
export function editElement(src, id, patch) {
  const el = findElement(src, id);
  if (!el) throw new Error(`No element #${id} in this scene`);
  let tag = el.tag;
  if ('x' in patch || 'y' in patch) {
    const cur = handOffsets(src, id);
    const x = Math.round('x' in patch ? patch.x : cur.x), y = Math.round('y' in patch ? patch.y : cur.y);
    if (!x && !y) for (const a of ['data-x', 'data-y', 'data-hf-edit-base-x', 'data-hf-edit-base-y']) tag = setAttr(tag, a, null);
    else {
      tag = setAttr(setAttr(tag, 'data-x', x), 'data-y', y);
      if (attr(tag, 'data-hf-edit-base-x') === undefined) tag = setAttr(setAttr(tag, 'data-hf-edit-base-x', 0), 'data-hf-edit-base-y', 0);
    }
    // an older hand edit written as a plain translate gives way to the position edit
    tag = setStyle(tag, {translate: null});
  }
  if ('scale' in patch) {
    const sc = +Number(patch.scale).toFixed(3);
    tag = setStyle(tag, {scale: sc !== 1 ? String(sc) : null});
  }
  if ('fontSize' in patch) tag = setStyle(tag, {'font-size': `${Math.round(patch.fontSize)}px`});
  // any other style the toolbar sets (colour, weight, opacity, visibility); null removes it
  if (patch.style) {
    const ok = Object.fromEntries(Object.entries(patch.style).filter(([k, v]) => /^(color|font-weight|opacity|visibility|font-family|letter-spacing|text-transform|background-color)$/.test(k) && (v === null || /^[#\w\s.,()%'-]+$/.test(String(v)))));
    tag = setStyle(tag, ok);
  }
  let out = src.slice(0, el.start) + tag + src.slice(el.end);
  if ('text' in patch) {
    const from = el.start + tag.length;
    const close = out.indexOf(`</${el.name}`, from);
    const inner = out.slice(from, close);
    if (close < 0 || /<[a-zA-Z]/.test(inner)) throw new Error('This element holds other elements: edit its words one by one');
    out = out.slice(0, from) + encode(patch.text) + out.slice(close);
  }
  return out;
}
