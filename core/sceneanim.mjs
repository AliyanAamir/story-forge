// The animations inside a scene file, as editable timings. A scene's script builds one GSAP timeline from kit
// helpers (sf.reveal(tl, '#a', {at: 0.2, dur: 0.6})) and plain tweens (tl.fromTo('#a', {...}, {duration: 0.5}, 0.4)).
// This finds each one with its target, start, length and exit, and rewrites exactly those numbers, so a user can
// re-time an entrance without touching code.
import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

const prop = (obj, name) => obj?.type === 'ObjectExpression' ? obj.properties.find((p) => p.type === 'Property' && (p.key.name ?? p.key.value) === name) : null;

// constants the script declares (const LOGO = '#x'; const F = 1 / 30), so `22 * F` and LOGO resolve
function scope(ast) {
  const k = {};
  walk.simple(ast, {
    VariableDeclarator(d) {
      if (d.id.type !== 'Identifier' || !d.init) return;
      const v = evalNode(d.init, k);
      if (v !== undefined) k[d.id.name] = v;
    },
  });
  return k;
}
function evalNode(n, k) {
  if (!n) return undefined;
  if (n.type === 'Literal' && (typeof n.value === 'number' || typeof n.value === 'string')) return n.value;
  if (n.type === 'TemplateLiteral' && !n.expressions.length) return n.quasis[0].value.cooked;
  if (n.type === 'Identifier') return k[n.name];
  if (n.type === 'UnaryExpression' && n.operator === '-') {
    const v = evalNode(n.argument, k);
    return typeof v === 'number' ? -v : undefined;
  }
  if (n.type === 'BinaryExpression' && /^[-+*/]$/.test(n.operator)) {
    const a = evalNode(n.left, k), b = evalNode(n.right, k);
    if (typeof a !== 'number' || typeof b !== 'number') return n.operator === '+' && typeof a === 'string' && typeof b === 'string' ? a + b : undefined;
    return n.operator === '+' ? a + b : n.operator === '-' ? a - b : n.operator === '*' ? a * b : b ? a / b : undefined;
  }
  return undefined;
}

// where the (single) <script> body sits inside the file
function scriptOf(src) {
  const m = /<script\b[^>]*>([\s\S]*?)<\/script>/i.exec(src);
  return m ? {code: m[1], offset: m.index + m[0].indexOf(m[1])} : null;
}

// Helpers whose third argument carries {at, out, dur}; defaults are the kit's (template/kit/kit.js).
const HELPER_DUR = {reveal: 0.66, kinetic: 0.72, highlight: 0.46, counter: 1.2, draw: 0.8, scribble: 0.46, progress: 1.3, exit: 0.4, text3d: 0.7, bars: 0.8, checklist: 0.5, typeOn: null, punch: null, slideStack: 0.53, camera: 6};
const TWEENS = new Set(['to', 'from', 'fromTo', 'set']);

// [{id, kind, target, at, dur, out, fields: {at|dur|out: {start, end} | {insertAt}}}] — offsets are in the whole file
export function sceneAnimations(src) {
  const s = scriptOf(src);
  if (!s) return [];
  let ast;
  try {
    ast = acorn.parse(s.code, {ecmaVersion: 'latest', sourceType: 'script'});
  } catch {
    return [];
  }
  const out = [];
  const k = scope(ast);
  const at = (n) => ({start: s.offset + n.start, end: s.offset + n.end});
  const num = (n) => (n && typeof evalNode(n, k) === 'number' ? n : null);
  const value = (n) => Math.round(evalNode(n, k) * 1000) / 1000;
  const str = (n) => {
    const v = evalNode(n, k);
    return typeof v === 'string' ? v : null;
  };
  walk.simple(ast, {
    CallExpression(n) {
      const c = n.callee;
      if (c.type !== 'MemberExpression' || c.property.type !== 'Identifier') return;
      const name = c.property.name;
      // sf.helper(tl, 'selector', {at, out, dur})
      if (c.object.type === 'Identifier' && c.object.name === 'sf' && name in HELPER_DUR) {
        const target = str(n.arguments[1]);
        const opts = n.arguments[2];
        if (!target) return;
        const f = {};
        const row = {kind: name, target, at: 0, dur: HELPER_DUR[name], out: null, fields: f};
        for (const [k, key] of [['at', 'at'], ['dur', 'dur'], ['out', 'out']]) {
          const p = prop(opts, key);
          const v = p && num(p.value);
          if (v) (row[k] = value(v), (f[k] = at(v)));
          else if (opts?.type === 'ObjectExpression') f[k] = {insertAt: s.offset + opts.end - 1, key};
          else if (!opts) f[k] = {insertAfter: s.offset + n.arguments[1].end, key};
        }
        out.push(row);
        return;
      }
      // tl.fromTo('selector', from, to, position) and friends
      if (TWEENS.has(name) && c.object.type === 'Identifier') {
        const target = str(n.arguments[0]);
        if (!target) return;
        const vars = name === 'fromTo' ? n.arguments[2] : n.arguments[1];
        const pos = n.arguments[name === 'fromTo' ? 3 : 2];
        const f = {};
        const row = {kind: name === 'set' ? 'set' : `tween ${name}`, target, at: 0, dur: name === 'set' ? 0 : 0.5, out: null, fields: f};
        const p = num(pos);
        if (p) (row.at = value(p), (f.at = at(p)));
        const d = prop(vars, 'duration');
        const dv = d && num(d.value);
        if (dv) (row.dur = value(dv), (f.dur = at(dv)));
        else if (vars?.type === 'ObjectExpression' && name !== 'set') f.dur = {insertAt: s.offset + vars.end - 1, key: 'duration'};
        out.push(row);
      }
    },
  });
  return out.sort((a, b) => a.at - b.at).map((r, i) => ({...r, id: `${i}:${r.kind}:${r.target}`}));
}

// edits: [{id, field: 'at' | 'dur' | 'out', value}]. Returns the new source.
export function setAnimationTimes(src, edits) {
  const rows = new Map(sceneAnimations(src).map((r) => [r.id, r]));
  const todo = [];
  for (const e of edits) {
    const r = rows.get(e.id);
    if (!r) throw new Error('That animation is no longer in the scene; reload it');
    const f = r.fields[e.field];
    const v = Math.round(Math.max(0, Number(e.value)) * 1000) / 1000;
    if (!f || !Number.isFinite(v)) throw new Error(`Cannot set ${e.field} on this animation`);
    if ('start' in f) todo.push({start: f.start, end: f.end, text: String(v)});
    else if ('insertAt' in f) todo.push({start: f.insertAt, end: f.insertAt, text: `${/\{\s*$/.test(src.slice(0, f.insertAt)) ? '' : ', '}${f.key}: ${v}`});
    else todo.push({start: f.insertAfter, end: f.insertAfter, text: `, {${f.key}: ${v}}`});
  }
  let out = src;
  for (const t of todo.sort((a, b) => b.start - a.start)) out = out.slice(0, t.start) + t.text + out.slice(t.end);
  return out;
}

// The elements of a scene as a tree for the layers list: [{id, tag, depth, text, animations: n}]
export function sceneLayers(src) {
  const anims = sceneAnimations(src);
  const body = src.replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi, (m) => ' '.repeat(m.length));
  const out = [];
  let depth = 0;
  let base = 0; // depth of the scene root: layers count from its children
  for (const m of body.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrs, self] = m;
    if (close) { depth = Math.max(0, depth - 1); continue; }
    const id = attrs.match(/\bid=["']([^"']+)["']/)?.[1];
    // svg plumbing (filters, clip paths, gradients, masks) is not a layer anyone moves
    const plumbing = /^(filter|clippath|defs|mask|lineargradient|radialgradient|pattern|symbol|marker|fe[a-z]+|stop)$/i.test(tag);
    if (id === 'root') base = depth + 1;
    if (id && id !== 'root' && tag !== 'template' && !plumbing) {
      const text = body.slice(m.index + m[0].length).match(/^([^<]*)/)?.[1].trim().slice(0, 40) ?? '';
      out.push({id, tag, depth: Math.max(0, depth - base), text, animations: anims.filter((a) => a.target === `#${id}` || a.target.startsWith(`#${id} `)).length});
    }
    if (!self && !/^(br|img|input|meta|link|hr|source|path|circle|rect|line|polyline|polygon|ellipse|use|stop)$/i.test(tag) && tag !== 'template') depth++;
  }
  return out;
}

// The variables a scene declares (HyperFrames data-composition-variables on its root):
// [{id, type: string|number|color|boolean|enum, label, default, min, max, step, options}]
export function sceneVariables(src) {
  const m = /<div\b[^>]*\bid=["']root["'][^>]*>/i.exec(src);
  const raw = m && /data-composition-variables=(["'])([\s\S]*?)\1/i.exec(m[0]);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw[2].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
    return Array.isArray(list) ? list.filter((v) => v && typeof v.id === 'string') : [];
  } catch {
    return [];
  }
}
