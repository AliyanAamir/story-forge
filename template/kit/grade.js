// Colour grading shared by the app and the page: named grades, the maths that turns a grade into per-channel
// curves, and the SVG filter that applies them. Plain script (it runs in the composition page) that Node and the
// editor also import; everything hangs off SF_GRADE.
(function (g) {
  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  var rgb = function (h) { var m = /^#?([0-9a-f]{6})$/i.exec(h || ''); if (!m) return null; var n = parseInt(m[1], 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
  // exposure in stops, contrast and saturation as multipliers, temperature (warm +) and tint (magenta +) -1..1,
  // fade 0..1 lifts the blacks and softens the top, shadows / highlights are split-toning colours mixed by split 0..1
  var NEUTRAL = {exposure: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0, fade: 0, shadows: null, highlights: null, split: 0};
  var PRESETS = {
    none: {},
    clean: {contrast: 1.05, saturation: 1.05},
    warm: {temperature: 0.3, contrast: 1.05, saturation: 1.06},
    cool: {temperature: -0.3, contrast: 1.06, saturation: 1.02},
    'teal-orange': {contrast: 1.1, saturation: 1.14, shadows: '#0e7c86', highlights: '#ff9a3c', split: 0.45},
    moody: {exposure: -0.12, contrast: 1.16, saturation: 0.82, fade: 0.2, shadows: '#1b2a3a', split: 0.25},
    mono: {saturation: 0, contrast: 1.15},
    vivid: {saturation: 1.32, contrast: 1.08},
    'film-warm': {temperature: 0.18, contrast: 1.08, saturation: 0.94, fade: 0.35, shadows: '#1f5d6b', highlights: '#ffb36b', split: 0.3},
    'film-cool': {temperature: -0.14, contrast: 1.06, saturation: 0.9, fade: 0.3, shadows: '#2a4d8f', highlights: '#ffe9c9', split: 0.3},
    faded: {contrast: 0.95, saturation: 0.84, fade: 0.7},
    bleach: {contrast: 1.28, saturation: 0.55, fade: 0.1},
    golden: {temperature: 0.42, tint: 0.08, contrast: 1.06, saturation: 1.1, highlights: '#ffc46b', split: 0.3},
    night: {exposure: -0.18, temperature: -0.4, contrast: 1.18, saturation: 0.85, shadows: '#16306b', split: 0.4},
    pastel: {exposure: 0.08, contrast: 0.9, saturation: 0.88, fade: 0.5},
  };
  var LIMITS = {exposure: [-1.5, 1.5], contrast: [0.5, 1.6], saturation: [0, 2], temperature: [-1, 1], tint: [-1, 1], fade: [0, 1], split: [0, 1]};
  // a look (or a clip's own grade): the named grade, moved by the sliders set next to it
  function resolve(look) {
    look = look || {};
    var base = Object.assign({}, NEUTRAL, PRESETS[look.grade || 'none'] || {});
    var num = function (k) { return typeof look[k] === 'number' && isFinite(look[k]) ? look[k] : null; };
    ['contrast', 'saturation'].forEach(function (k) { if (num(k) != null) base[k] *= look[k]; });
    ['exposure', 'temperature', 'tint', 'fade'].forEach(function (k) { if (num(k) != null) base[k] += look[k]; });
    if (rgb(look.shadows)) base.shadows = look.shadows;
    if (rgb(look.highlights)) base.highlights = look.highlights;
    if (num('split') != null) base.split = look.split;
    Object.keys(LIMITS).forEach(function (k) { base[k] = clamp(base[k], LIMITS[k][0], LIMITS[k][1]); });
    return base;
  }
  var neutral = function (p) { return !p.exposure && p.contrast === 1 && p.saturation === 1 && !p.temperature && !p.tint && !p.fade && !(p.split && (p.shadows || p.highlights)); };
  // one output value per channel for an input value: the whole grade except saturation
  function curve(p, ch, v) {
    v *= Math.pow(2, p.exposure);
    v *= [1 + 0.12 * p.temperature + 0.04 * p.tint, 1 - 0.08 * p.tint, 1 - 0.12 * p.temperature + 0.04 * p.tint][ch];
    v = (v - 0.45) * p.contrast + 0.45;
    v = clamp(v, 0, 1);
    if (p.split) {
      var tone = function (hex, w) { var c = rgb(hex); if (!c) return 0; var l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; return (c[ch] - l) * w * p.split * 0.6; };
      v += tone(p.shadows, (1 - v) * (1 - v)) + tone(p.highlights, v * v);
    }
    if (p.fade) v = p.fade * 0.11 + v * (1 - p.fade * 0.16);
    return clamp(v, 0, 1);
  }
  function tables(p, n) {
    n = n || 17;
    return [0, 1, 2].map(function (ch) { var t = []; for (var i = 0; i < n; i++) t.push(+curve(p, ch, i / (n - 1)).toFixed(4)); return t; });
  }
  // the <filter> for a resolved grade, or '' when it changes nothing
  function filter(id, p) {
    if (neutral(p)) return '';
    var t = tables(p);
    return '<filter id="' + id + '" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feComponentTransfer>' +
      ['R', 'G', 'B'].map(function (c, i) { return '<feFunc' + c + ' type="table" tableValues="' + t[i].join(' ') + '"/>'; }).join('') +
      '</feComponentTransfer>' + (p.saturation !== 1 ? '<feColorMatrix type="saturate" values="' + p.saturation.toFixed(3) + '"/>' : '') + '</filter>';
  }
  g.SF_GRADE = {PRESETS: PRESETS, LIMITS: LIMITS, NEUTRAL: NEUTRAL, resolve: resolve, neutral: neutral, curve: curve, tables: tables, filter: filter, rgb: rgb};
})(typeof globalThis !== 'undefined' ? globalThis : window);
