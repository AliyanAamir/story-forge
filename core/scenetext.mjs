// The words a motion-graphic scene shows, as editable fields. Scenes are code the builders write, so their text
// lives in string literals, JSX text and letter arrays. This finds the ones a viewer reads (not colours, paths,
// CSS or ids) and rewrites exactly those spots, so the user can change a word without rebuilding the scene.
import {parse} from '@babel/parser';

// props and object keys that hold words on screen
const TEXT_PROPS = new Set(['text', 'title', 'sub', 'subtitle', 'kicker', 'label', 'caption', 'heading', 'headline', 'prefix', 'suffix', 'words', 'items', 'lines', 'name', 'tag', 'badge', 'cta', 'quote', 'body', 'eyebrow', 'line', 'word', 'value', 'children']);
// variable names that usually hold words on screen
const UPPER = /^[A-Z][A-Z0-9_]*$/;
const TEXT_NAME = /(^|_)(text|title|label|name|caption|cap|word|words|line|lines|headline|heading|kicker|sub|quote|cta|tag|letters|copy|message|items)(_|$)|^(text|title|label|name|caption|words?|lines?|headline|heading|kicker|subtitle|quote|cta|letters|copy|message|items)[A-Z0-9]?/i;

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

function walk(node, visit, parent = null, key = null) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent, key);
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'start' || k === 'end' || k === 'extra' || k === 'leadingComments' || k === 'trailingComments') continue;
    const v = node[k];
    if (Array.isArray(v)) for (const c of v) walk(c, visit, node, k);
    else if (v && typeof v.type === 'string') walk(v, visit, node, k);
  }
}

const strValue = (n) => (n?.type === 'StringLiteral' ? n.value : n?.type === 'TemplateLiteral' && !n.expressions.length ? n.quasis.map((q) => q.value.cooked).join('') : null);
const keyName = (k) => (k?.type === 'Identifier' ? k.name : k?.type === 'StringLiteral' ? k.value : k?.type === 'JSXIdentifier' ? k.name : null);
const lineOf = (src, i) => src.slice(0, i).split('\n').length;

// Fields: {id, value, label, kind, line, start, end, quote}
export function sceneTexts(src) {
  const ast = parse(src, {sourceType: 'module', plugins: ['jsx', 'typescript'], errorRecovery: true});
  const out = [];
  const seen = new Set();
  const add = (f) => {
    if (seen.has(f.start)) return;
    seen.add(f.start);
    out.push({...f, id: `${f.kind}:${f.start}`, line: lineOf(src, f.start)});
  };
  // what a literal is assigned to: a JSX prop, a variable, an object key (looking through arrays and {...})
  const ctx = new Map();
  walk(ast.program, (n, parent) => {
    if (n.type === 'JSXAttribute') ctx.set(n.value, {kind: 'prop', name: keyName(n.name), attr: n.value?.type === 'StringLiteral'});
    if (n.type === 'JSXExpressionContainer' && ctx.has(n)) ctx.set(n.expression, ctx.get(n));
    if (n.type === 'VariableDeclarator' && n.init) ctx.set(n.init, {kind: 'const', name: keyName(n.id)});
    if (n.type === 'ObjectProperty') ctx.set(n.value, {kind: 'key', name: keyName(n.key), parent});
    if ((n.type === 'TSAsExpression' || n.type === 'TSSatisfiesExpression') && ctx.has(n)) ctx.set(n.expression, ctx.get(n));
    if (n.type === 'ArrayExpression' && ctx.has(n)) for (const e of n.elements) e && !ctx.has(e) && ctx.set(e, {...ctx.get(n), inArray: true});
    if (n.type === 'ObjectExpression' && ctx.has(n)) for (const p of n.properties) p.type === 'ObjectProperty' && !ctx.has(p.value) && ctx.set(p.value, {kind: 'key', name: keyName(p.key), parent: n, owner: ctx.get(n)});
  });
  // each array element -> all string values of its array (to spot lookup tables)
  const arrays = new Map();
  walk(ast.program, (n) => {
    if (n.type !== 'ArrayExpression') return;
    const vals = n.elements.map(strValue);
    if (vals.every((v) => v !== null)) for (const e of n.elements) arrays.set(e, vals);
  });
  // the TEXT = {...} convention: every value in it is on screen
  const inTextObject = (c) => {
    for (let o = c; o; o = o.owner) if (o.kind === 'const' && o.name === 'TEXT') return true;
    return false;
  };
  walk(ast.program, (n, parent) => {
    if (n.type === 'JSXText') {
      const raw = src.slice(n.start, n.end);
      const lead = raw.length - raw.trimStart().length;
      const trimmed = raw.trim();
      // shown decoded (&amp; -> &); the range covers the raw text
      const value = n.value.trim().replace(/\s+/g, ' ');
      if (value && /[\p{L}\p{N}]/u.test(value)) add({value, label: 'text', kind: 'jsx', start: n.start + lead, end: n.start + lead + trimmed.length});
      return;
    }
    if (n.type === 'JSXExpressionContainer' && (parent?.type === 'JSXElement' || parent?.type === 'JSXFragment')) {
      // {"text"} as an element's child: written that way when the words contain { } < >
      const v = strValue(n.expression);
      if (v !== null && /[\p{L}\p{N}]/u.test(v)) {
        add({value: v, label: 'text', kind: 'jsxexpr', start: n.start, end: n.end});
        seen.add(n.expression.start);
      }
      return;
    }
    if (n.type === 'ArrayExpression') {
      // a word spelt as letters: ['F', 'A', 'A', 'H', '!'] is edited as "FAAH!"
      const els = n.elements;
      if (els.length >= 2 && els.every((e) => e && strValue(e) !== null && [...strValue(e)].length <= 2) && els.some((e) => /\p{L}/u.test(strValue(e)))) {
        const c = ctx.get(n);
        add({value: els.map(strValue).join(''), label: c?.name ? `${c.name} (letters)` : 'letters', kind: 'letters', start: n.start, end: n.end, quote: src[els[0].start]});
        for (const e of els) seen.add(e.start);
      }
      return;
    }
    const v = strValue(n);
    if (v === null || seen.has(n.start)) return;
    const c = ctx.get(n);
    if (!c) return;
    // props and object keys: only the known text names; constants: SCREAMING_CASE or a text-ish name
    const named = c.name && (c.kind === 'const' ? UPPER.test(c.name) || TEXT_NAME.test(c.name) : TEXT_PROPS.has(c.name));
    if (!(inTextObject(c) || named) || !readable(v)) return;
    if (!inTextObject(c) && c.kind === 'const') {
      // constants that hold styling, not copy
      if (/FONT|FAMILY|COLOU?R|RGB|EASE|SRC|IMG|IMAGE|CLIP|ORIGIN|(^|_)ID$|KEY|GRADIENT|SHADOW|BLEND/i.test(c.name)) return;
      if (c.inArray) {
        const sib = arrays.get(n);
        // a list mixed with numbers or objects, or of lowercase ids (['star', 'squig', 'x']), is a lookup table
        if (!sib && !TEXT_NAME.test(c.name)) return;
        if (sib?.every((x) => /^[a-z]+$/.test(x)) && !TEXT_NAME.test(c.name)) return;
      }
    }
    if (c.kind === 'prop' && /^(className|style|id|key|src|href|d|fill|stroke|font|fontFamily|family|preset|kind|name)$/.test(c.name) && c.name !== 'name') return;
    add({value: v, label: c.name ?? 'text', kind: n.type === 'TemplateLiteral' ? 'template' : c.attr ? 'attr' : 'string', start: n.start, end: n.end, quote: src[n.start]});
  });
  return out.sort((a, b) => a.start - b.start).map(({id, value, label, kind, line, start, end, quote}) => ({id, value, label, kind, line, start, end, quote}));
}

const escapeIn = (value, quote) => {
  if (quote === '`') return value.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  return value.replace(/\\/g, '\\\\').replace(new RegExp(quote, 'g'), `\\${quote}`).replace(/\n/g, '\\n');
};

function literalFor(f, value) {
  if (f.kind === 'jsx') return /[{}<>]/.test(value) ? `{${JSON.stringify(value)}}` : value;
  if (f.kind === 'jsxexpr') return `{${JSON.stringify(value)}}`;
  // a JSX attribute string has no escapes: anything awkward becomes an expression
  if (f.kind === 'attr') return /["\\\n]/.test(value) ? `{${JSON.stringify(value)}}` : `"${value}"`;
  if (f.kind === 'letters') {
    const q = f.quote === '"' ? '"' : "'";
    return `[${Array.from(value).map((ch) => `${q}${escapeIn(ch, q)}${q}`).join(', ')}]`;
  }
  const q = f.kind === 'template' ? '`' : f.quote;
  return `${q}${escapeIn(value, q)}${q}`;
}

// edits: [{id, from, to}]. `from` must still be the field's value (the file may have changed since it was read).
export function setSceneTexts(src, edits) {
  const fields = new Map(sceneTexts(src).map((f) => [f.id, f]));
  const todo = [];
  for (const e of edits) {
    const f = fields.get(e.id) ?? [...fields.values()].find((x) => x.value === e.from);
    if (!f) throw new Error(`"${e.from}" is no longer in this scene; reload its text`);
    if (e.from !== undefined && f.value !== e.from) throw new Error(`"${e.from}" changed to "${f.value}" since it was read; reload its text`);
    if (f.kind === 'letters' && !String(e.to).trim()) throw new Error('A spelt-out word cannot be empty');
    if (f.value !== e.to) todo.push({f, to: String(e.to)});
  }
  let out = src;
  for (const {f, to} of todo.sort((a, b) => b.f.start - a.f.start)) out = out.slice(0, f.start) + literalFor(f, to) + out.slice(f.end);
  // never write a scene that no longer parses
  parse(out, {sourceType: 'module', plugins: ['jsx', 'typescript']});
  return {source: out, changed: todo.length};
}
