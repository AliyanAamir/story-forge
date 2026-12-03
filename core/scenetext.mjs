// The words a motion-graphic scene shows, as editable fields. Scenes are HyperFrames HTML (scenes/<Name>.html):
// the words are the text inside elements (each phrase its own element, ideally marked data-sf-text="key").
// This finds the text a viewer reads (not CSS, scripts, ids or attribute values) and rewrites exactly those spots,
// so the user can change a word without rebuilding the scene.

// a string a viewer would read, not a colour, file, CSS value, id or easing
export function readable(s) {
  const v = String(s).trim();
  if (!v || !/[\p{L}\p{N}!?]/u.test(v)) return false;
  if (/^#[0-9a-f]{3,8}$/i.test(v) || /^(rgba?|hsla?|var|url|calc|linear-gradient|radial-gradient|conic-gradient|polygon|inset|circle|ellipse|cubic-bezier|translate[XYZ3d]*|scale[XYZ3d]*|rotate[XYZ3d]*|skew[XY]?|perspective|matrix(3d)?|blur|drop-shadow|steps)\(/i.test(v)) return false;
  if (/^(media\/|https?:\/\/|\.{0,2}\/)|\.(png|jpe?g|gif|webp|svg|mp4|mov|webm|mp3|wav|m4a|ttf|otf|woff2?)$/i.test(v)) return false;
  // CSS sizes and number lists ('12px', '0 0 1'); a lone number ('404', '28') is copy
  if (!/^-?[\d.]+$/.test(v) && /^-?[\d.]+(px|%|deg|em|rem|vh|vw|s|ms|fr)?(\s+-?[\d.]+(px|%|deg|em|rem|vh|vw|s|ms|fr)?)*$/i.test(v)) return false;
  if (/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(v) || /^[a-z]+[A-Z][A-Za-z]*$/.test(v)) return false; // kebab ids, camelCase keys
  if (/^(absolute|relative|fixed|flex|block|inline|none|center|left|right|top|bottom|row|column|hidden|visible|nowrap|pre|bold|normal|italic|uppercase|lowercase|auto|transparent|solid|cover|contain|screen|multiply|overlay|round|butt|middle|start|end)$/i.test(v)) return false;
  if (/^M\s*-?[\d.]/.test(v)) return false; // SVG path data
  if (/^\d{1,3}(\s*,\s*\d{1,3}){2,3}$/.test(v)) return false; // "244,242,238" colour channels
  return true;
}

const lineOf = (src, i) => src.slice(0, i).split('\n').length;
const decode = (s) => s.replace(/&nbsp;/g, '\u00a0').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const encode = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Fields: {id, value, label, kind, line, start, end}
export function sceneTexts(src) {
  if (!/^\s*</.test(src)) return []; // not an HTML scene (a legacy .tsx one waits for conversion)
  const out = [];
  // what is not text: style/script bodies and comments are blanked (same length, so offsets hold)
  const blank = src.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi, (m) => m.replace(/[^\n]/g, ' '));
  const skipped = () => false;
  // the open element that each text sits in (its data-sf-text key or id labels the field)
  const stack = [];
  const tag = /<\/?([a-zA-Z][\w-]*)([^>]*)>/g;
  let last = 0;
  const textAt = (from, to) => {
    const raw = blank.slice(from, to);
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    if (!body) return;
    const value = decode(body).replace(/\s+/g, ' ');
    if (!readable(value)) return;
    const owner = [...stack].reverse().find((e) => e.key || e.id) ?? stack[stack.length - 1];
    const start = from + lead;
    out.push({id: `text:${start}`, value, label: owner?.key ?? owner?.id ?? owner?.name ?? 'text', kind: 'text', line: lineOf(src, start), start, end: start + body.length});
  };
  for (const m of blank.matchAll(tag)) {
    if (skipped(m.index)) {
      last = m.index + m[0].length;
      continue;
    }
    if (m.index > last && !skipped(last)) textAt(last, m.index);
    last = m.index + m[0].length;
    const name = m[1].toLowerCase();
    if (m[0][1] === '/') {
      const i = stack.map((e) => e.name).lastIndexOf(name);
      if (i >= 0) stack.length = i;
    } else if (!/\/>$/.test(m[0]) && !/^(br|img|input|meta|link|hr|source|path|circle|rect|line|polyline|polygon|ellipse|use|stop)$/.test(name)) {
      stack.push({name, key: m[2].match(/data-sf-text=["']([^"']+)["']/)?.[1], id: m[2].match(/\bid=["']([^"']+)["']/)?.[1]});
    }
  }
  return out;
}

// edits: [{id, from, to}]. `from` must still be the field's value (the file may have changed since it was read).
export function setSceneTexts(src, edits) {
  const fields = new Map(sceneTexts(src).map((f) => [f.id, f]));
  const todo = [];
  for (const e of edits) {
    const f = fields.get(e.id) ?? [...fields.values()].find((x) => x.value === e.from);
    if (!f) throw new Error(`"${e.from}" is no longer in this scene; reload its text`);
    if (e.from !== undefined && f.value !== e.from) throw new Error(`"${e.from}" changed to "${f.value}" since it was read; reload its text`);
    if (f.value !== e.to) todo.push({f, to: String(e.to)});
  }
  let out = src;
  for (const {f, to} of todo.sort((a, b) => b.f.start - a.f.start)) out = out.slice(0, f.start) + encode(to) + out.slice(f.end);
  return {source: out, changed: todo.length};
}
