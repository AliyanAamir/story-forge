// Storyforge timeline runtime for HyperFrames. index.html (written by core/compose.mjs from project.json) holds
// one box per clip (and per transition pre/post roll); HyperFrames plays the media inside them. This script paints
// everything that is a function of the frame on top: transitions, camera moves, frame treatments, the look,
// text clips, 3D text and captions. It is a port of the old Remotion Timeline.tsx and kit/captions.tsx, with the
// same maths (Remotion's seeded random and spring included) so videos look the same.
// Every value is a pure function of the frame. No timers, no Math.random.
(function () {
  'use strict';
  var SF = (window.__SF = window.__SF || {});

  // ---------- maths (ported from remotion) ----------
  function mulberry32(a) {
    var t = a + 1831565813;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function hashCode(str) {
    var hash = 0;
    for (var i = 0; i < str.length; i++) {
      hash = (hash << 5) - hash + str.charCodeAt(i);
      hash |= 0;
    }
    return hash;
  }
  var random = function (seed) {
    return typeof seed === 'number' ? mulberry32(seed * 10000000000) : mulberry32(hashCode(String(seed)));
  };
  var noise = function (seed, t) {
    var i = Math.floor(t);
    var a = random(seed + i) * 2 - 1;
    var b = random(seed + (i + 1)) * 2 - 1;
    var u = t - i;
    return a + (b - a) * (u * u * (3 - 2 * u));
  };
  var clamp01 = function (v) {
    return Math.max(0, Math.min(1, v));
  };
  // cubic-bezier easing (same curve as CSS / remotion Easing.bezier)
  function bezier(x1, y1, x2, y2) {
    var A = function (a1, a2) { return 1 - 3 * a2 + 3 * a1; };
    var B = function (a1, a2) { return 3 * a2 - 6 * a1; };
    var C = function (a1) { return 3 * a1; };
    var calc = function (t, a1, a2) { return ((A(a1, a2) * t + B(a1, a2)) * t + C(a1)) * t; };
    var slope = function (t, a1, a2) { return 3 * A(a1, a2) * t * t + 2 * B(a1, a2) * t + C(a1); };
    var tFor = function (x) {
      var t = x;
      for (var i = 0; i < 8; i++) {
        var s = slope(t, x1, x2);
        if (Math.abs(s) < 1e-6) break;
        t -= (calc(t, x1, x2) - x) / s;
      }
      if (t < 0 || t > 1 || Math.abs(calc(t, x1, x2) - x) > 1e-5) {
        var lo = 0, hi = 1;
        t = x;
        for (var j = 0; j < 30; j++) {
          var v = calc(t, x1, x2);
          if (Math.abs(v - x) < 1e-7) break;
          if (x > v) lo = t; else hi = t;
          t = (lo + hi) / 2;
        }
      }
      return t;
    };
    return function (x) {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      return calc(tFor(x), y1, y2);
    };
  }
  var E = {
    out: bezier(0.16, 1, 0.3, 1),
    inOut: bezier(0.65, 0, 0.35, 1),
    in: bezier(0.7, 0, 0.84, 0),
    slide: bezier(0.76, 0, 0.24, 1),
  };
  var interp = function (x, xs, ys) {
    if (x <= xs[0]) return ys[0];
    for (var i = 1; i < xs.length; i++) {
      if (x <= xs[i]) {
        var span = xs[i] - xs[i - 1];
        return span ? ys[i - 1] + ((ys[i] - ys[i - 1]) * (x - xs[i - 1])) / span : ys[i];
      }
    }
    return ys[ys.length - 1];
  };
  var tween = function (f, at, dur, e) {
    return (e || E.out)(clamp01((f - at) / Math.max(1, dur)));
  };
  // remotion spring(), frame-stepped the same way so values match
  var springCache = {};
  function spring(frame, fps, cfg) {
    var c = cfg.damping, m = cfg.mass, k = cfg.stiffness;
    var key = fps + '-' + c + '-' + m + '-' + k;
    var memo = springCache[key] || (springCache[key] = []);
    var fc = Math.max(0, frame);
    var last = Math.floor(fc);
    var anim = {t: 0, current: 0, velocity: 0};
    var start = 0;
    for (var g = Math.min(last, memo.length - 1); g >= 0; g--) {
      if (memo[g]) {
        anim = memo[g];
        start = g + 1;
        break;
      }
    }
    var adv = function (a, now) {
      var dt = Math.min(now - a.t, 64) / 1000;
      var v0 = -a.velocity, x0 = 1 - a.current;
      var zeta = c / (2 * Math.sqrt(k * m)), w0 = Math.sqrt(k / m), w1 = w0 * Math.sqrt(1 - zeta * zeta);
      if (zeta < 1) {
        var env = Math.exp(-zeta * w0 * dt), s1 = Math.sin(w1 * dt), c1 = Math.cos(w1 * dt);
        var frag = env * (s1 * ((v0 + zeta * w0 * x0) / w1) + x0 * c1);
        return {t: now, current: 1 - frag, velocity: zeta * w0 * frag - env * (c1 * (v0 + zeta * w0 * x0) - w1 * x0 * s1)};
      }
      var ce = Math.exp(-w0 * dt);
      return {t: now, current: 1 - ce * (x0 + (v0 + w0 * x0) * dt), velocity: ce * (v0 * (dt * w0 - 1) + dt * x0 * w0 * w0)};
    };
    for (var f = start; f <= last; f++) {
      anim = adv(anim, (f / fps) * 1000);
      memo[f] = anim;
    }
    var rest = fc % 1;
    if (rest > 0) anim = adv(anim, (fc / fps) * 1000);
    return anim.current;
  }
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (ch) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[ch]; });
  };
  var fill = 'position:absolute;inset:0;';

  // ---------- theme and fonts ----------
  var DEFAULT_THEME = {accent: '#FFD400', accent2: '#FF4D2E', bg: '#111111', surface: '#1C1C1C', text: '#F4F1EA', muted: '#A39F96', font: 'Anton', body: 'Bricolage Grotesque'};
  var font = function (name) {
    return "'" + String(name || 'Inter').replace(/['"\\]/g, '') + "', system-ui, sans-serif";
  };
  var theme = function () {
    var t = Object.assign({}, DEFAULT_THEME, SF.project.theme || {});
    t.display = font(t.font);
    t.sans = font(t.body);
    t.mono = font('JetBrains Mono');
    return t;
  };

  // ---------- look ----------
  // The grade is a real curve per colour channel (kit/grade.js), applied as one SVG filter: the look's on all
  // footage, a clip's own grade on that clip. The filters are written once per project change, not per frame.
  var G = window.SF_GRADE;
  var gradeIds = {};
  var gradeFilter = function (c) {
    var look = SF.project.look || {};
    // cut-out speakers keep their real colour when the look says so
    if (c && c.matteOf && look.subject === 'natural' && !c.grade) return '';
    var id = c && c.grade ? 'sfg-' + c.id : 'sfg-look';
    return gradeIds[id] ? 'url(#' + id + ')' : '';
  };
  function writeGrades() {
    gradeIds = {};
    if (!G) return;
    var p = SF.project, html = '';
    var add = function (id, g) { var f = G.filter(id, G.resolve(g)); if (f) { html += f; gradeIds[id] = true; } };
    add('sfg-look', p.look);
    (p.clips || []).forEach(function (c) { if (c.grade) add('sfg-' + c.id, c.grade); });
    // the edge of a cut-out pulled in a touch and softened, so no fringe of the old room shows on a matte backdrop
    var k = (p.width || 1080) / 1080;
    // the band just inside that edge still carries the old room's light (a red wall rims a beard red): it keeps its
    // own light and dark but takes its colour from the subject a little further in, bled outward
    var n = function (v) { return (v * k).toFixed(2); };
    var bleed = function (from, to) { return '<feGaussianBlur in="' + from + '" stdDeviation="' + n(5) + '"/><feComponentTransfer result="' + to + '"><feFuncA type="linear" slope="8"/></feComponentTransfer>'; };
    html += '<filter id="sf-choke" x="-5%" y="-5%" width="110%" height="110%" color-interpolation-filters="sRGB"><feMorphology in="SourceAlpha" operator="erode" radius="' + n(2.4) + '" result="e"/><feGaussianBlur in="e" stdDeviation="' + n(1.1) + '" result="s"/><feComposite in="SourceGraphic" in2="s" operator="in" result="cut"/>' +
      '<feMorphology in="SourceAlpha" operator="erode" radius="' + n(14) + '" result="e2"/><feGaussianBlur in="e2" stdDeviation="' + n(2) + '" result="s2"/><feComposite in="SourceGraphic" in2="s2" operator="in" result="core"/>' +
      bleed('core', 'x1') + bleed('x1', 'x2') +
      '<feBlend in="x2" in2="cut" mode="color" result="tint"/><feComposite in="tint" in2="cut" operator="atop" result="rim"/>' +
      '<feMerge><feMergeNode in="rim"/><feMergeNode in="core"/></feMerge></filter>';
    var host = document.getElementById('sf-grade-defs');
    if (!host) {
      host = document.createElement('div');
      host.id = 'sf-grade-defs';
      host.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
      document.body.appendChild(host);
    }
    host.innerHTML = '<svg width="0" height="0">' + html + '</svg>';
  }

  // ---------- matte backdrop: a clean studio surface between the footage and the speaker's cut-out ----------
  // how much of it shows at this frame of the clip (it fades in and out over 6 frames inside its window)
  function backdropAt(c, local) {
    var b = c.backdrop;
    if (!b) return 0;
    var at = b.at || 0, n = b.frames == null ? c.duration - at : b.frames;
    if (local < at || local >= at + n) return 0;
    var edge = function (k, whole) { return whole ? 1 : clamp01((k + 1) / 6); };
    return Math.min(edge(local - at, at === 0), edge(at + n - 1 - local, at + n >= c.duration));
  }
  // a canvas of glowing lines: a dark surface, a fine grid and a wider one in the line colour, each with its own
  // soft bloom, brightest behind the speaker and gone at the edges; it drifts very slowly so it is alive
  function gridHtml(b, o, f, at) {
    var gx = at[0].toFixed(1) + '% ', gy = at[1];
    var line = b.line || theme().accent || '#5cf2ff', d = ((f || 0) * 0.35) % 180;
    var lines = function (size, w, a) {
      var col = 'color-mix(in srgb, ' + line + ' ' + a + '%, transparent)';
      return 'background-image:linear-gradient(' + col + ' ' + w + 'px, transparent ' + w + 'px),linear-gradient(90deg, ' + col + ' ' + w + 'px, transparent ' + w + 'px);background-size:' + size + 'px ' + size + 'px;background-position:50% ' + d.toFixed(2) + 'px;';
    };
    var mg = 'radial-gradient(95% 70% at ' + gx + (gy + 2).toFixed(1) + '%, #000 28%, transparent 88%);';
    var mask = 'mask-image:' + mg + '-webkit-mask-image:' + mg;
    return '<div style="' + fill + 'opacity:' + o + ';background:radial-gradient(90% 60% at ' + gx + gy.toFixed(1) + '%, color-mix(in srgb, ' + line + ' 16%, ' + b.color + '), ' + b.color + ' 72%);overflow:hidden">' +
      '<div style="' + fill + lines(180, 5, 70) + mask + 'filter:blur(9px);opacity:.75"></div>' +
      '<div style="' + fill + lines(60, 1, 22) + mask + '"></div>' +
      '<div style="' + fill + lines(180, 2, 85) + mask + '"></div>' +
      '<div style="' + fill + 'background:radial-gradient(130% 95% at 50% 42%, transparent 45%, rgba(0,0,0,.55))"></div></div>';
  }
  function backdropHtml(b, o, f, at) {
    var st = b.style || 'seamless', c = b.color;
    at = at || [50, 40];
    if (st === 'grid') return gridHtml(b, o, f, at);
    var gx = at[0].toFixed(1) + '% ', gy = at[1];
    var bg = st === 'flat' ? c
      : st === 'spot' ? 'radial-gradient(75% 52% at ' + gx + gy.toFixed(1) + '%, rgba(255,255,255,.17), transparent 70%), radial-gradient(140% 100% at 50% 44%, transparent 42%, rgba(0,0,0,.42)), ' + c
      : st === 'room' ? 'color-mix(in srgb, ' + c + ' 74%, transparent)'
      : 'radial-gradient(120% 70% at ' + gx + (gy - 6).toFixed(1) + '%, rgba(255,255,255,.11), transparent 62%), linear-gradient(180deg, transparent 52%, rgba(0,0,0,.13)), ' + c;
    return '<div style="' + fill + 'opacity:' + o + ';background:' + bg + ';' + (st === 'room' ? 'backdrop-filter:blur(34px) saturate(.55);-webkit-backdrop-filter:blur(34px) saturate(.55);' : '') + '"></div>';
  }

  // ---------- transitions ----------
  var smooth = function (x) { x = clamp01(x); return x * x * (3 - 2 * x); };
  function transitionStyle(type, role, p, seed, f) {
    var a = clamp01(p * 2), b = clamp01(p * 2 - 1), bell = Math.sin(Math.PI * p);
    switch (type) {
      case 'crossfade':
        return role === 'in' ? {opacity: E.inOut(p)} : {};
      case 'dip':
        return role === 'out' ? {opacity: 1 - a} : {opacity: b};
      case 'flash': {
        var white = '<div style="' + fill + 'background:#fff;opacity:' + Math.pow(bell, 1.6) * 0.96 + '"></div>';
        return role === 'out'
          ? {hidden: p >= 0.5, filter: 'brightness(' + (1 + 1.5 * a) + ') saturate(' + (1 - 0.5 * a) + ')', transform: 'scale(' + (1 + 0.05 * a) + ')', overlay: white}
          : {hidden: p < 0.5, filter: 'brightness(' + (1 + 1.5 * (1 - b)) + ')', transform: 'scale(' + (1.05 - 0.05 * E.out(b)) + ')', overlay: white};
      }
      // zoom and blur melt into each other across the middle instead of switching on one frame
      case 'zoom': {
        var zi = clamp01((p - 0.34) / 0.66), zm = smooth((p - 0.34) / 0.3);
        return role === 'out'
          ? {transform: 'scale(' + (1 + 0.5 * Math.pow(clamp01(p / 0.66), 3)) + ')', filter: 'blur(' + 16 * bell + 'px) brightness(' + (1 + 0.25 * bell) + ')'}
          : {opacity: zm, transform: 'scale(' + (1.5 - 0.5 * E.out(zi)) + ')', filter: 'blur(' + 16 * bell + 'px) brightness(' + (1 + 0.25 * bell) + ')'};
      }
      case 'blur': {
        var bm = smooth((p - 0.3) / 0.4);
        return role === 'out'
          ? {filter: 'blur(' + 30 * bell + 'px)', transform: 'scale(' + (1 + 0.04 * p) + ')'}
          : {opacity: bm, filter: 'blur(' + 30 * bell + 'px)', transform: 'scale(' + (1.04 - 0.04 * E.out(p)) + ')'};
      }
      // one continuous push forward: the old shot flies past the camera while the new one arrives from the distance
      case 'zoom-through': {
        var zt = E.inOut(p);
        return role === 'out'
          ? {transform: 'scale(' + (1 + 1.3 * zt) + ')', filter: 'blur(' + 12 * bell + 'px)'}
          : {opacity: smooth((p - 0.25) / 0.45), transform: 'scale(' + (0.62 + 0.38 * zt) + ')', filter: 'blur(' + 12 * bell + 'px)'};
      }
      // both shots travel the same way at the same speed and dissolve on the move
      case 'glide':
      case 'glide-up': {
        var ge = E.inOut(p), gv = type === 'glide-up';
        var go = role === 'out' ? -ge * 22 : (1 - ge) * 22;
        var gs = {transform: (gv ? 'translateY(' : 'translateX(') + go + '%) scale(' + (1.06 + 0.04 * bell) + ')', blur: gv ? [0, 34 * bell] : [34 * bell, 0]};
        // a short dissolve under the peak of the blur: two similar shots never show as a double image
        if (role === 'in') gs.opacity = smooth((p - 0.36) / 0.28);
        return gs;
      }
      // a dissolve through soft focus with a slow drift: the calm one
      case 'melt': {
        var me = E.inOut(p);
        return role === 'out'
          ? {transform: 'scale(' + (1 + 0.06 * me) + ')', filter: 'blur(' + 14 * bell + 'px)'}
          : {opacity: me, transform: 'scale(' + (1.06 - 0.06 * me) + ')', filter: 'blur(' + 14 * bell + 'px)'};
      }
      case 'whip':
      case 'whip-up': {
        var e = E.inOut(p), v = type === 'whip-up';
        var off = role === 'out' ? -e * 100 : (1 - e) * 100;
        return {transform: v ? 'translateY(' + off + '%)' : 'translateX(' + off + '%)', blur: v ? [0, 110 * bell] : [110 * bell, 0]};
      }
      case 'push': {
        var e2 = E.inOut(p);
        return role === 'out' ? {transform: 'translateX(' + -e2 * 35 + '%) scale(' + (1 - 0.08 * e2) + ')', filter: 'brightness(' + (1 - 0.5 * e2) + ')'} : {transform: 'translateX(' + (1 - e2) * 100 + '%)'};
      }
      case 'glitch': {
        var j = function (k) { return (random(seed + k + f) * 2 - 1) * bell; };
        var bars = '';
        for (var i = 0; i < 5; i++) bars += '<div style="position:absolute;left:0;right:0;top:' + random(seed + 'b' + i + f) * 100 + '%;height:' + (0.6 + random(seed + 't' + i + f) * 2.6) + '%;background:' + (i % 2 ? 'rgba(0,229,255,0.5)' : 'rgba(255,0,110,0.5)') + ';transform:translateX(' + j('o' + i) * 60 + 'px)"></div>';
        var base = {transform: 'scale(' + (1 + 0.1 * bell) + ') translate(' + j('x') * 28 + 'px, ' + j('y') * 6 + 'px) skewX(' + j('s') * 4 + 'deg)', filter: 'hue-rotate(' + j('h') * 30 + 'deg) saturate(' + (1 + bell * 0.6) + ') contrast(' + (1 + bell * 0.25) + ')', overlay: '<div style="' + fill + 'mix-blend-mode:screen;opacity:' + bell * 0.7 + '">' + bars + '</div>'};
        base.hidden = role === 'out' ? p >= 0.5 : p < 0.5;
        return base;
      }
      case 'slide':
      case 'slide-up': {
        var e3 = E.slide(p), v2 = type === 'slide-up';
        var off2 = role === 'out' ? -e3 * 100 : (1 - e3) * 100;
        return {transform: v2 ? 'translateY(' + off2 + '%)' : 'translateX(' + off2 + '%)', blur: v2 ? [0, 26 * bell] : [26 * bell, 0]};
      }
      case 'panel': {
        if (role === 'out') return {filter: 'brightness(' + (1 - 0.45 * clamp01(p * 1.6)) + ')', transform: 'scale(' + (1 - 0.05 * E.inOut(p)) + ')'};
        return {transform: 'translateX(' + (1 - E.out(a)) * 115 + '%) scale(' + (0.62 + 0.38 * E.inOut(b)) + ')', radius: 56 * (1 - E.inOut(b))};
      }
      case 'light-leak':
        return role === 'in'
          ? {opacity: E.inOut(p), overlay: '<div style="' + fill + 'mix-blend-mode:screen;opacity:' + bell * 0.9 + ';background:radial-gradient(70% 60% at ' + (20 + p * 60) + '% 40%, rgba(255,170,80,0.95), rgba(255,60,90,0.45) 45%, transparent 75%)"></div>'}
          : {filter: 'brightness(' + (1 + bell * 0.5) + ')'};
      default:
        return {};
    }
  }

  // ---------- frame treatments ----------
  function speedLines(seed, color) {
    var cx = 50, cy = 46, n = 64, poly = '';
    var pt = function (ang, rad) { return (cx + Math.cos(ang) * rad).toFixed(2) + ',' + (cy + Math.sin(ang) * rad).toFixed(2); };
    for (var i = 0; i < n; i++) {
      var a = (i / n) * Math.PI * 2 + (random(seed + 'a' + i) - 0.5) * 0.09;
      var w = 0.004 + random(seed + 'w' + i) * 0.016;
      var r = 26 + random(seed + 'r' + i) * 22;
      if (random(seed + 'k' + i) > 0.18) poly += '<polygon points="' + pt(a - w, 160) + ' ' + pt(a + w, 160) + ' ' + pt(a, r) + '" fill="' + color + '"/>';
    }
    return '<div style="' + fill + '"><svg viewBox="0 0 100 100" preserveAspectRatio="none" style="width:100%;height:100%">' + poly + '</svg></div>';
  }

  function fxLook(c, f, local, accent, height, width) {
    var k = local - f.at;
    var p = k / Math.max(1, f.frames);
    if (f.type === 'impact' && f.style === 'punch') {
      var am = f.amount == null ? 0.06 : f.amount;
      var s = p < 0.3 ? 1 + am * E.out(clamp01(p / 0.3)) : 1 + am * (1 - E.inOut(clamp01((p - 0.3) / 0.7)));
      return {transform: 'scale(' + s + ')'};
    }
    if (f.type === 'streak') {
      var color = f.color || accent;
      var env = (p < 0.25 ? E.out(clamp01(p / 0.25)) : 1 - E.inOut(clamp01((p - 0.25) / 0.75))) * (f.strength == null ? 0.85 : f.strength);
      var spread = 0.35 + 0.9 * E.out(clamp01(p / 0.6));
      var cx = f.x == null ? width / 2 : f.x;
      var w = width * 1.6 * spread;
      var line = function (h, bg, blur, o) {
        return '<div style="position:absolute;left:' + (cx - w / 2) + 'px;top:' + ((f.y == null ? height / 2 : f.y) - h / 2) + 'px;width:' + w + 'px;height:' + h + 'px;background:' + bg + ';' + (blur ? 'filter:blur(' + blur + 'px);' : '') + 'opacity:' + o * env + ';border-radius:' + h + 'px"></div>';
      };
      return {overlay: '<div style="' + fill + 'mix-blend-mode:screen;pointer-events:none">' +
        line(height * 0.05, 'linear-gradient(90deg, transparent, ' + color + '55 30%, ' + color + '88 50%, ' + color + '55 70%, transparent)', height * 0.012, 0.7) +
        line(height * 0.008, 'linear-gradient(90deg, transparent, ' + color + ' 25%, #ffffff 50%, ' + color + ' 75%, transparent)', height * 0.002, 1) +
        line(Math.max(2, height * 0.0012), 'linear-gradient(90deg, transparent 5%, #ffffff 50%, transparent 95%)', 0, 1) + '</div>'};
    }
    if (f.type === 'glow') {
      var gc = f.color || accent;
      var genv = (p < 0.35 ? E.out(clamp01(p / 0.35)) : p < 0.8 ? 1 - 0.55 * E.inOut(clamp01((p - 0.35) / 0.45)) : 0.45 * (1 - clamp01((p - 0.8) / 0.2))) * (f.strength == null ? 0.8 : f.strength);
      var r = (f.radius == null ? height * 0.12 : f.radius) * (0.92 + 0.08 * E.out(clamp01(p / 0.5)));
      var gx = f.x == null ? width / 2 : f.x, gy = f.y == null ? height / 2 : f.y;
      return {overlay: '<div style="' + fill + 'mix-blend-mode:screen;pointer-events:none;opacity:' + genv + '">' +
        '<div style="' + fill + 'background:radial-gradient(circle at ' + gx + 'px ' + gy + 'px, transparent ' + r * 0.82 + 'px, ' + gc + 'cc ' + r + 'px, ' + gc + '44 ' + r * 1.25 + 'px, transparent ' + r * 1.9 + 'px)"></div>' +
        '<div style="' + fill + 'background:radial-gradient(circle at ' + gx + 'px ' + gy + 'px, transparent ' + r * 0.97 + 'px, #ffffffaa ' + r + 'px, transparent ' + r * 1.03 + 'px)"></div></div>'};
    }
    if (f.type === 'impact') {
      var invert = f.style === 'invert' && k % 2 === 0;
      var filter = 'grayscale(1) contrast(4) brightness(1.1)' + (invert ? ' invert(1)' : '');
      var sh = (f.shake == null ? 0.5 : f.shake) * 24;
      var jx = (random(c.id + 'sx' + local) * 2 - 1) * sh, jy = (random(c.id + 'sy' + local) * 2 - 1) * sh * 0.6;
      var transform = 'translate(' + jx + 'px, ' + jy + 'px) scale(' + (1 + 0.06 * (1 - p)) + ')';
      // the speaker's cut-out keeps its real colours through the hit: only the room behind goes high-contrast.
      // subject 'hit' is the old look, where the whole picture changes
      if (c.alpha) return f.subject === 'hit' ? {filter: filter, transform: transform} : {transform: transform};
      var over = '';
      if (f.style === 'tint') over += '<div style="' + fill + 'background:' + (f.color || accent) + ';mix-blend-mode:multiply"></div>';
      if (f.lines !== false) over += speedLines(c.id + local, invert ? '#fff' : '#000');
      if (k === 0 && f.flash !== false) over += '<div style="' + fill + 'background:#fff;opacity:0.85"></div>';
      return {filter: filter, transform: transform, overlay: over};
    }
    var ramp = clamp01(Math.min((k + 1) / 6, (f.frames - k) / 6));
    if (f.type === 'aura') {
      var st = (f.strength == null ? 0.7 : f.strength) * ramp * (1 + 0.15 * noise(c.id + 'au', local / 9));
      var ac = f.color || accent;
      var rr = height * 0.01 * st;
      var under = '<div style="' + fill + 'background:#000;opacity:' + (f.dim == null ? 0.35 : f.dim) * ramp + '"></div>';
      if (f.rays) {
        var mask = 'radial-gradient(60% 55% at 50% 42%, #000 20%, transparent 75%)';
        under += '<div style="' + fill + 'mix-blend-mode:screen;opacity:' + 0.8 * ramp + ';background:repeating-conic-gradient(from ' + local * 0.6 + 'deg at 50% 42%, ' + ac + 'cc 0deg 4deg, transparent 4deg 15deg);mask-image:' + mask + ';-webkit-mask-image:' + mask + '"></div>';
      }
      return {filter: 'drop-shadow(0 0 ' + rr * 0.5 + 'px #ffffff) drop-shadow(0 0 ' + rr * 0.8 + 'px ' + ac + ') drop-shadow(0 0 ' + rr * 0.8 + 'px ' + ac + ') drop-shadow(0 0 ' + rr * 3 + 'px ' + ac + ') drop-shadow(0 0 ' + rr * 8 + 'px ' + ac + ')', underlay: under};
    }
    // blank: the subject as one flat colour on a plain background
    var id = 'blank-' + c.id;
    var bloom = '';
    if (f.glow) { var bc = f.fill || '#ffffff', br = height * 0.012 * f.glow * ramp; bloom = ' drop-shadow(0 0 ' + br * 0.6 + 'px ' + bc + ') drop-shadow(0 0 ' + br * 2 + 'px ' + bc + ') drop-shadow(0 0 ' + br * 6 + 'px ' + bc + 'aa)'; }
    return {
      filter: 'url(#' + id + ')' + bloom + (f.outline ? ' drop-shadow(0 0 3px ' + (f.fill === '#000000' || !f.fill ? '#fff' : '#000') + ')' : ''),
      defs: '<svg style="position:absolute;width:0;height:0"><filter id="' + id + '" color-interpolation-filters="sRGB"><feFlood flood-color="' + (f.fill || '#ffffff') + '"/><feComposite in2="SourceAlpha" operator="in"/></filter></svg>',
      underlay: f.bg === 'none' ? (f.glow ? '<div style="' + fill + 'background:#000;opacity:' + 0.25 * ramp + '"></div>' : '') : '<div style="' + fill + 'background:' + (f.bg || '#000000') + '"></div>',
    };
  }

  // ---------- 3D text (kit Text3D) ----------
  var FACES = {
    chrome: {stops: ['#ffffff', '#cfd4dc', '#f7f9fb', '#7f8894', '#e6eaef'], side: '#3f454e'},
    gold: {stops: ['#fff7c2', '#ffd84a', '#e3a300', '#fff0a0', '#8a5a00'], side: '#5e3a00'},
    candy: {stops: ['#ffe6f7', '#ff7ad9', '#c03bff', '#ffd3f6', '#7a1fd1'], side: '#45107f'},
    ice: {stops: ['#ffffff', '#c4f5ff', '#5fd3ff', '#eafdff', '#2a8fd6'], side: '#16497c'},
  };
  var STAR = 'M0 -1 C0.12 -0.12 0.12 -0.12 1 0 C0.12 0.12 0.12 0.12 0 1 C-0.12 0.12 -0.12 0.12 -1 0 C-0.12 -0.12 -0.12 -0.12 0 -1Z';
  function text3d(o, f, fps) {
    var t = theme();
    var text = o.text, size = o.size || 140, face = o.face || 'chrome', at = o.at || 0, sparkle = o.sparkle == null ? 0.6 : o.sparkle, glint = o.glint !== false, family = o.family || 'display';
    var enter = spring(f - at, fps, {damping: 12, stiffness: 180, mass: 0.6});
    var exit = o.out === undefined ? 0 : tween(f, o.out, 8, E.in);
    var shown = clamp01(enter) * (1 - exit);
    var fam = family === 'display' ? t.display : family === 'sans' ? t.sans : family === 'mono' ? t.mono : font(family) + ', ' + t.display;
    var spec = face === 'accent'
      ? {stops: ['#ffffff', 'color-mix(in srgb, ' + t.accent + ' 55%, white)', t.accent, 'color-mix(in srgb, ' + t.accent + ' 35%, white)', 'color-mix(in srgb, ' + t.accent + ' 60%, black)'], side: 'color-mix(in srgb, ' + t.accent + ' 35%, black)'}
      : FACES[face] || FACES.chrome;
    var d = Math.round((o.depth == null ? Math.max(6, size * 0.09) : o.depth) * clamp01(enter));
    var ex = [];
    for (var i = 0; i < d; i++) ex.push(((i + 1) * 0.35).toFixed(2) + 'px ' + (i + 1) + 'px 0 ' + spec.side);
    ex.push('0 ' + (d + size * 0.06) + 'px ' + size * 0.12 + 'px rgba(0,0,0,.45)');
    var base = 'font-family:' + fam + ';font-size:' + size + 'px;font-weight:' + (o.weight || 900) + ';line-height:1;letter-spacing:-0.01em;white-space:pre;margin:0;';
    var layer = base + 'position:absolute;inset:0;';
    var clipText = function (bg, extra) { return layer + 'background:' + bg + ';-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;color:transparent;' + (extra || ''); };
    var sweep = glint ? tween(f, at + 10, 26, E.inOut) : 0;
    var html = '<div style="position:relative;display:inline-block;opacity:' + shown + ';transform:translateY(' + (1 - Math.min(1, enter)) * size * 0.3 + 'px) scale(' + (0.6 + 0.4 * enter) + ')">';
    html += '<div style="' + base + 'color:' + spec.side + ';text-shadow:' + ex.join(', ') + '">' + esc(text) + '</div>';
    html += '<div style="' + layer + 'color:rgba(255,255,255,.75);transform:translateY(' + -size * 0.015 + 'px)">' + esc(text) + '</div>';
    html += '<div style="' + clipText('linear-gradient(180deg, ' + spec.stops[0] + ' 0%, ' + spec.stops[1] + ' 38%, ' + spec.stops[2] + ' 52%, ' + spec.stops[3] + ' 70%, ' + spec.stops[4] + ' 100%)') + '">' + esc(text) + '</div>';
    if (glint && sweep > 0 && sweep < 1) html += '<div style="' + clipText('linear-gradient(105deg, transparent 42%, rgba(255,255,255,.95) 50%, transparent 58%)', 'background-size:250% 100%;background-position:' + (150 - sweep * 200) + '% 0;') + '">' + esc(text) + '</div>';
    var n = Math.round(4 + 10 * sparkle);
    for (var s = 0; sparkle > 0 && s < n; s++) {
      var x = -8 + random('sx' + text + s) * 116, y = -18 + random('sy' + text + s) * 136, ph = random('sp' + text + s) * Math.PI * 2;
      var tw = Math.pow(Math.max(0, Math.sin(f * 0.16 + ph)), 3) * shown;
      var sz = size * (0.14 + random('ss' + text + s) * 0.16) * tw;
      if (sz < 0.5) continue;
      html += '<svg viewBox="-1 -1 2 2" style="position:absolute;left:' + x + '%;top:' + y + '%;width:' + sz + 'px;height:' + sz + 'px;transform:translate(-50%, -50%) rotate(' + (f * 2 + ph * 40) + 'deg);filter:drop-shadow(0 0 ' + sz * 0.35 + 'px #fff);mix-blend-mode:screen;pointer-events:none"><path d="' + STAR + '" fill="#fff"/></svg>';
    }
    return html + '</div>';
  }

  // ---------- captions (kit Captions) ----------
  var clean = function (w) { return String(w).toLowerCase().replace(/[^\p{L}\p{N}']/gu, ''); };
  function pagesOf(words, max, fps) {
    var pages = [], cur = [];
    words.forEach(function (w) {
      var prev = cur[cur.length - 1];
      var gap = prev ? w.start - prev.end : 0;
      var chars = cur.reduce(function (n, x) { return n + x.text.length + 1; }, 0);
      if (cur.length && (cur.length >= max || gap > fps * 0.3 || /[.!?,:;]$/.test(prev.text) || chars + w.text.length > max * 7)) {
        pages.push(cur);
        cur = [];
      }
      cur.push(w);
    });
    if (cur.length) pages.push(cur);
    return pages;
  }
  // light around type, the way bright letters bloom in a lens: a tight core, a wide soft halo, and a quiet dark
  // seat underneath so the words still read on a bright picture
  function haloOf(color, fs, g) {
    var mix = function (a) { return 'color-mix(in srgb, ' + color + ' ' + Math.round(a * g) + '%, transparent)'; };
    return '0 0 ' + (fs * 0.07).toFixed(1) + 'px ' + mix(90) + ', 0 0 ' + (fs * 0.26).toFixed(1) + 'px ' + mix(60) + ', 0 0 ' + (fs * 0.7).toFixed(1) + 'px ' + mix(34) + ', 0 ' + (fs * 0.05).toFixed(1) + 'px ' + (fs * 0.3).toFixed(1) + 'px rgba(0,0,0,.45)';
  }
  function captions(c, f, fps, width, boxId) {
    var th = theme();
    var style = c.captionStyle || 'pop';
    var acc = c.captionAccent || th.accent, acc2 = c.captionAccent || th.accent2;
    var ink = c.captionColor || '#fff';
    var marks = {};
    (c.highlight || []).forEach(function (h) { marks[clean(h)] = 1; });
    var max = style === 'karaoke' || style === 'minimal' ? 6 : style === 'editorial' ? 5 : style === 'keyword' ? 4 : style === 'stack' ? 2 : 3;
    var pages = pagesOf(c.words || [], max, fps);
    var i = -1;
    for (var k = 0; k < pages.length; k++) {
      var p = pages[k];
      var end = pages[k + 1] ? pages[k + 1][0].start : p[p.length - 1].end + fps * 0.4;
      if (f >= p[0].start - 2 && f < end - 2) { i = k; break; }
    }
    if (i < 0) return '';
    var page = pages[i];
    var enter = spring(f - (page[0].start - 2), fps, {damping: 13, stiffness: 220, mass: 0.5});
    var quiet = style === 'editorial' || style === 'keyword';
    var serif = font(c.captionSerif || 'Instrument Serif');
    var fs = Math.round((c.captionSize || width * (style === 'editorial' ? 0.05 : style === 'keyword' ? 0.092 : style === 'minimal' ? 0.052 : style === 'karaoke' ? 0.06 : style === 'stack' ? 0.1 : 0.082)) * (c.captionScale || 1));
    var box = c.captionBg && c.captionBg !== 'none' ? c.captionBg : '';
    var outline = Math.max(3, fs * 0.075) + 'px';
    var word = function (w) {
      var active = f >= w.start - 1 && f < w.end + 1, said = f >= w.start - 1, isMark = !!marks[clean(w.text)];
      var pop = spring(f - w.start + 1, fps, {damping: 10, stiffness: 300, mass: 0.4});
      var base = 'display:inline-block;margin:0 ' + fs * 0.07 + 'px;white-space:pre;';
      if (style === 'boxed') return '<span style="' + base + 'padding:0 ' + fs * 0.18 + 'px;border-radius:' + fs * 0.18 + 'px;background:' + (active ? (isMark ? acc2 : acc) : 'transparent') + ';color:' + ink + ';transform:scale(' + (active ? 1 + 0.06 * pop : 1) + ');opacity:' + (said ? 1 : 0) + '">' + esc(w.text) + '</span>';
      // editorial: a calm sans line that appears word by word; the key words switch to an italic serif, a size up
      if (style === 'editorial') {
        var on = spring(f - w.start + 1, fps, {damping: 16, stiffness: 240, mass: 0.4});
        return '<span style="' + base + 'opacity:' + (said ? Math.min(1, on * 1.4) : 0) + ';transform:translateY(' + (said ? (1 - on) * fs * 0.18 : fs * 0.18) + 'px);filter:blur(' + (said ? ((1 - Math.min(1, on)) * fs * 0.12).toFixed(2) : 0) + 'px);' + (isMark ? 'font-family:' + serif + ';font-style:italic;font-weight:400;font-size:1.34em;line-height:0.8;letter-spacing:-0.01em;color:' + (c.captionAccent || ink) + ';' : 'color:' + ink + ';') + '">' + esc(w.text) + '</span>';
      }
      if (style === 'karaoke' || style === 'minimal') return '<span style="' + base + 'color:' + (isMark && said ? acc : ink) + ';opacity:' + (active ? 1 : said ? 0.92 : 0.45) + '">' + esc(w.text) + '</span>';
      return '<span style="' + base + 'color:' + (active || isMark ? (isMark ? acc2 : acc) : ink) + ';opacity:' + (said ? 1 : 0) + ';transform:translateY(' + (said ? (1 - pop) * fs * 0.25 : fs * 0.25) + 'px) scale(' + (active ? 1.06 + 0.06 * (1 - pop) : 1) + ')">' + esc(w.text) + '</span>';
    };
    var upper = style === 'pop' || style === 'stack';
    var stroke = c.captionStroke !== false && !quiet;
    var fam = c.captionFont ? font(c.captionFont) : quiet ? font('Inter Tight') : style === 'minimal' || style === 'karaoke' ? th.sans : th.display;
    var css = 'position:absolute;left:7%;right:7%;top:' + (c.captionY == null ? 0.7 : c.captionY) * 100 + '%;';
    if (box) css += 'left:50%;right:auto;width:max-content;max-width:86%;background:' + box + ';padding:' + fs * 0.12 + 'px ' + fs * 0.32 + 'px;border-radius:' + fs * 0.22 + 'px;';
    css += 'transform:' + (box ? 'translateX(-50%) ' : '') + 'translateY(-50%) scale(' + (style === 'minimal' ? 1 : interp(enter, [0, 1], [0.86, 1])) + ');opacity:' + Math.min(1, enter * 2) + ';text-align:center;';
    css += 'font-family:' + fam + ';font-weight:' + (style === 'keyword' ? 700 : style === 'editorial' ? 500 : style === 'minimal' ? 600 : 900) + ';font-size:' + fs + 'px;line-height:' + (style === 'stack' ? 0.95 : 1.12) + ';letter-spacing:' + (quiet ? '-0.03em' : upper ? '-0.01em' : '-0.005em') + ';' + (upper ? 'text-transform:uppercase;' : '');
    var glow = Math.max(0, Math.min(1, +c.captionGlow || 0));
    if (glow) stroke = false;
    if (c.captionFocus) { var soft = (1 - Math.min(1, enter)) * fs * 0.22; if (soft > 0.3) css += 'filter:blur(' + soft.toFixed(2) + 'px);'; }
    if (stroke && !box && style !== 'minimal' && style !== 'boxed') css += '-webkit-text-stroke:' + outline + ' #000;';
    css += 'paint-order:stroke fill;text-shadow:' + (glow ? haloOf(c.captionGlowColor || ink, fs, glow) : quiet && !box ? '0 1px ' + (fs * 0.3).toFixed(1) + 'px rgba(0,0,0,.5), 0 0 ' + (fs * 0.5).toFixed(1) + 'px rgba(255,255,255,.18)' : !stroke || box ? 'none' : style === 'minimal' ? '0 2px 18px rgba(0,0,0,.65)' : '0 ' + fs * 0.06 + 'px ' + fs * 0.22 + 'px rgba(0,0,0,.55)') + ';';
    var inner;
    if (style === 'keyword') {
      // the key word carries the weight; the connector words sit small, light and italic just above it
      var keyI = -1;
      page.forEach(function (w, n) { if (marks[clean(w.text)] && keyI < 0) keyI = n; });
      if (keyI < 0) keyI = page.reduce(function (b, w, n) { return w.text.length >= page[b].text.length ? n : b; }, 0);
      var vis = function (w) { var on = spring(f - w.start + 1, fps, {damping: 15, stiffness: 230, mass: 0.4}); return 'opacity:' + (f >= w.start - 1 ? Math.min(1, on * 1.4) : 0) + ';filter:blur(' + (f >= w.start - 1 ? ((1 - Math.min(1, on)) * fs * 0.1).toFixed(2) : 0) + 'px);'; };
      var small = page.filter(function (_, n) { return n !== keyI; }).map(function (w) { return '<span style="display:inline-block;margin:0 0.12em;' + vis(w) + '">' + esc(w.text) + '</span>'; }).join('');
      inner = (small ? '<div style="font-size:0.36em;font-weight:400;font-style:italic;letter-spacing:-0.01em;line-height:1.3;opacity:.92;color:' + ink + '">' + small + '</div>' : '') +
        '<div style="' + vis(page[keyI]) + 'color:' + (c.captionAccent || ink) + ';">' + esc(page[keyI].text.replace(/[.,!?;:]+$/, '')) + '</div>';
    } else inner = style === 'stack' ? page.map(function (w) { return '<div>' + word(w) + '</div>'; }).join('') : page.map(word).join(' ');
    return '<div' + (boxId ? ' data-clip-box="' + boxId + '"' : '') + ' style="' + css + '">' + inner + '</div>';
  }

  // ---------- text clips ----------
  function textClip(c, f, fps, mark) {
    var just = c.align === 'top' ? 'flex-start' : c.align === 'center' ? 'center' : 'flex-end';
    var wrap = '<div style="' + fill + 'display:flex;flex-direction:column;align-items:center;justify-content:' + just + ';padding:6% 8%;box-sizing:border-box">';
    if (c.textFx) return wrap + '<div' + (mark ? ' data-clip-box="' + c.id + '"' : '') + ' style="text-align:center">' + text3d({text: c.text || '', size: c.fontSize || 140, face: String(c.textFx).replace(/^3d-/, ''), family: c.font || 'display', out: c.duration - 8}, f, fps) + '</div></div>';
    var css = 'font-family:' + font(c.font || 'Inter') + ';font-size:' + (c.fontSize || 64) + 'px;font-weight:' + (c.fontWeight || 700) + ';color:' + (c.color || '#fff') + ';background:' + (c.background || 'transparent') + ';padding:' + (c.background ? '0.2em 0.5em' : '0') + ';border-radius:12px;text-align:center;line-height:1.2;text-shadow:' + (c.background ? 'none' : c.glow ? haloOf(c.glowColor || c.color || '#fff', c.fontSize || 64, Math.min(1, c.glow)) : '0 2px 12px rgba(0,0,0,.6)') + ';white-space:pre-wrap';
    if (c.focus) { var fin = clamp01(f / (fps * 0.45)), fout = clamp01((c.duration - f) / (fps * 0.3)), soft = (1 - smooth(Math.min(fin, fout))) * (c.fontSize || 64) * 0.3; if (soft > 0.3) css += ';filter:blur(' + soft.toFixed(2) + 'px);transform:scale(' + (1 + 0.04 * (1 - smooth(fin))).toFixed(4) + ')'; }
    return wrap + '<div' + (mark ? ' data-clip-box="' + c.id + '"' : '') + ' style="' + css + '">' + esc(c.text) + '</div></div>';
  }

  // ---------- keyframes (the same sampling as core/motionkeys.mjs) ----------
  var KEY_PROPS = {x: 0, y: 0, scale: 1, rotate: 0, opacity: 1, blur: 0};
  var KEY_EASE = {
    linear: function (t) { return t; },
    'in': function (t) { return t * t * t; },
    out: function (t) { return 1 - Math.pow(1 - t, 3); },
    inOut: function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; },
    expo: function (t) { return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t); },
    back: function (t) { return 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2); },
    hold: function (t) { return t >= 1 ? 1 : 0; },
  };
  function keyedProp(keys, prop, local) {
    var a = null, b = null;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k[prop] == null) continue;
      if (k.at <= local) a = k;
      else { b = k; break; }
    }
    if (!a && !b) return KEY_PROPS[prop];
    if (!a) return b[prop];
    if (!b) return a[prop];
    return a[prop] + (b[prop] - a[prop]) * (KEY_EASE[b.ease] || KEY_EASE.inOut)((local - a.at) / (b.at - a.at));
  }
  function keyedAt(keys, local) {
    var out = {};
    for (var p in KEY_PROPS) out[p] = keys && keys.length ? keyedProp(keys, p, local) : KEY_PROPS[p];
    return out;
  }
  SF.keyedAt = keyedAt;

  // ---------- one box ----------
  var byId = {};
  var twins = {}; // footage clip id → its subject cut-out clip
  function clipOf(id) { return byId[id]; }
  function paintBox(el, b, abs) {
    var c = clipOf(b.clip);
    var p = SF.project;
    var fps = p.fps, width = p.width, height = p.height;
    var show = c && abs >= b.from && abs < b.from + b.frames;
    var under = el.children[0], inner = el.children[1], over = el.children[2];
    if (!show) {
      if (el.style.visibility !== 'hidden') {
        el.style.visibility = 'hidden';
        under.innerHTML = over.innerHTML = '';
      }
      return;
    }
    var local = abs - c.start;
    var tIn = c.fadeIn ? clamp01(local / c.fadeIn) : 1;
    var tOut = c.fadeOut ? clamp01((local - (c.duration - c.fadeOut)) / c.fadeOut) : 0;
    var kind = c.transition || 'fade';
    var fade = kind === 'fade' || kind === 'zoom' ? tIn * (1 - tOut) : 1;
    var slide = kind === 'slide' ? (1 - tIn) * 100 - tOut * 100 : 0;
    var zoom = kind === 'zoom' ? 1 + 0.15 * (1 - tIn) - 0.15 * tOut : 1;
    var wipe = kind === 'wipe' ? 'inset(0 ' + (1 - tIn) * 100 + '% 0 ' + tOut * 100 + '%)' : '';
    var u = local / Math.max(1, c.duration);
    var a = c.motionAmount != null ? c.motionAmount : c.motion === 'punch' ? 0.12 : c.motion === 'handheld' ? 0.04 : 0.08;
    var move = '', mk = 1, mtx = 0;
    if (c.motion === 'push-in') move = 'scale(' + (1 + a * u) + ')';
    else if (c.motion === 'pull-out') move = 'scale(' + (1 + a * (1 - u)) + ')';
    else if (c.motion === 'drift-left') move = 'scale(' + (1 + a) + ') translateX(' + (0.5 - u) * a * 100 + '%)';
    else if (c.motion === 'drift-right') move = 'scale(' + (1 + a) + ') translateX(' + (u - 0.5) * a * 100 + '%)';
    else if (c.motion === 'handheld') move = 'scale(' + (1 + a * 1.5) + ') translate(' + noise('hx' + c.id, local / 14) * a * 60 + '%, ' + noise('hy' + c.id, local / 17) * a * 40 + '%) rotate(' + noise('hr' + c.id, local / 21) * a * 20 + 'deg)';
    else if (c.motion === 'punch') move = 'scale(' + (1 + a) + ')';
    // the same move as numbers (zoom and sideways shift), to keep the footage inside its own rectangle below
    if (c.motion === 'push-in') mk = 1 + a * u;
    else if (c.motion === 'pull-out') mk = 1 + a * (1 - u);
    else if (c.motion === 'drift-left') { mk = 1 + a; mtx = (0.5 - u) * a; }
    else if (c.motion === 'drift-right') { mk = 1 + a; mtx = (u - 0.5) * a; }
    else if (c.motion === 'handheld') mk = 1 + a * 1.5;
    else if (c.motion === 'punch') mk = 1 + a;

    var fx = {};
    var win = function (t) { return (abs - (t.cut - Math.floor(t.frames / 2))) / t.frames; };
    // shader transitions are blended by HyperShader on the GPU, not styled here
    var shader = function (t) { return t && String(t.type).indexOf('shader:') === 0; };
    if (b.tin && !shader(b.tin)) {
      var pi = win(b.tin);
      if (pi >= 0 && pi < 1) fx = transitionStyle(b.tin.type, 'in', pi, c.id, abs);
    }
    if (b.tout && !shader(b.tout)) {
      var po = win(b.tout);
      if (po >= 0 && po < 1) fx = transitionStyle(b.tout.type, 'out', po, c.id, abs);
    }
    if (fx.hidden) {
      el.style.visibility = 'hidden';
      under.innerHTML = over.innerHTML = '';
      return;
    }
    el.style.visibility = 'visible';
    var accent = (p.theme && p.theme.accent) || DEFAULT_THEME.accent;
    var looks = (c.fx || []).filter(function (x) { return local >= x.at && local < x.at + x.frames; }).map(function (x) { return fxLook(c, x, local, accent, height, width); });
    var join = function (key) { return looks.map(function (l) { return l[key]; }).filter(Boolean).join(' '); };
    var graded = c.type === 'video' || c.type === 'image' ? gradeFilter(c) : '';
    // matte backdrop: painted over the footage when the speaker's cut-out is there to stand on it; the cut-out gets
    // a clean edge and a soft shadow onto the surface
    var drop = '', matte = '', dropOn = false;
    if (c.backdrop && !c.alpha) {
      var tw = twins[c.id], bo = backdropAt(c, local);
      dropOn = bo > 0 && tw && abs >= tw.start && abs < tw.start + tw.duration;
    } else if (c.matteOf && byId[c.matteOf] && byId[c.matteOf].backdrop) {
      var bs = byId[c.matteOf], so = backdropAt(bs, abs - bs.start);
      if (so > 0) {
        var sh = (bs.backdrop.shadow == null ? 0.3 : bs.backdrop.shadow) * so;
        matte = 'url(#sf-choke)' + (sh > 0 && bs.backdrop.style !== 'room' ? ' drop-shadow(' + height * 0.006 + 'px ' + height * 0.012 + 'px ' + height * 0.022 + 'px rgba(0,0,0,' + sh.toFixed(3) + '))' : '');
      }
    }
    var blurId = fx.blur && (fx.blur[0] > 0.5 || fx.blur[1] > 0.5) ? 'db-' + c.id + '-' + abs : null;
    var key = keyedAt(c.keys, local);
    if (dropOn) {
      // the footage may sit low, small or pushed in, but the surface is the whole frame: the box's own placement is
      // undone for it, and its glow is centred where the speaker actually is
      var bx = (c.x || 0) + key.x, by = (c.y || 0) + key.y, bsc = (c.scale == null ? 1 : c.scale) * key.scale * zoom || 1;
      var ox = c.origin ? c.origin[0] : 0.5, oy = c.origin ? c.origin[1] : 0.5;
      var at = [Math.max(15, Math.min(85, (ox + (0.5 - ox) * bsc) * 100 + bx / width * 100)), Math.max(15, Math.min(85, (oy + (0.4 - oy) * bsc) * 100 + by / height * 100))];
      drop = '<div style="' + fill + 'transform-origin:' + ox * 100 + '% ' + oy * 100 + '%;transform:scale(' + 1 / bsc + ')' + (key.rotate ? ' rotate(' + -key.rotate + 'deg)' : '') + ' translate(' + -bx + 'px, ' + -by + 'px)">' + backdropHtml(c.backdrop, bo, abs, at) + '</div>';
    }
    var filter = [graded, matte, fx.filter, join('filter'), blurId && 'url(#' + blurId + ')', key.blur > 0.05 && 'blur(' + key.blur.toFixed(2) + 'px)'].filter(Boolean).join(' ');
    var lf = abs - b.from; // frame inside this box's sequence

    el.style.opacity = String((c.opacity == null ? 1 : c.opacity) * key.opacity * fade * (fx.opacity == null ? 1 : fx.opacity));
    el.style.clipPath = wipe;
    el.style.borderRadius = fx.radius ? fx.radius + 'px' : '';
    el.style.boxShadow = fx.radius ? '0 30px 80px rgba(0,0,0,.55)' : '';
    el.style.transformOrigin = c.origin ? c.origin[0] * 100 + '% ' + c.origin[1] * 100 + '%' : '';
    el.style.transform = (fx.transform || '') + ' translate(calc(' + slide + '% + ' + ((c.x || 0) + key.x) + 'px), ' + ((c.y || 0) + key.y) + 'px)' + (key.rotate ? ' rotate(' + key.rotate + 'deg)' : '') + ' scale(' + (c.scale == null ? 1 : c.scale) * key.scale * zoom + ')';
    inner.style.transform = [move, join('transform')].filter(Boolean).join(' ');
    // while the surface is up the box lets it reach the frame's edges; the footage is held to its rectangle instead
    el.style.overflow = dropOn ? 'visible' : '';
    var mi = (1 - 1 / mk) / 2;
    inner.style.clipPath = dropOn && mk > 1 ? 'inset(' + mi * 100 + '% ' + (mi + mtx) * 100 + '% ' + mi * 100 + '% ' + (mi - mtx) * 100 + '%)' : '';
    inner.style.filter = filter;
    var defs = blurId ? '<svg style="position:absolute;width:0;height:0"><filter id="' + blurId + '" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="' + fx.blur[0] + ' ' + fx.blur[1] + '" edge-mode="duplicate"/></filter></svg>' : '';
    under.innerHTML = defs + join('defs') + join('underlay');
    over.innerHTML = drop + (fx.overlay || '') + join('overlay');
    // painted content
    if (c.type === 'text') inner.firstElementChild.innerHTML = textClip(c, lf, fps, b.role === 'main');
    else if (c.type === 'captions') inner.firstElementChild.innerHTML = captions(c, lf, fps, width, b.role === 'main' ? c.id : null);
  }

  // ---------- frame loop ----------
  var lastFrame = -1;
  function paint(time) {
    var p = SF.project;
    if (!p) return;
    var abs = Math.round(time * p.fps);
    lastFrame = abs;
    (SF.boxes || []).forEach(function (b) {
      var el = document.getElementById(b.id);
      if (el) paintBox(el, b, abs);
    });
    var grain = document.getElementById('sf-grain');
    if (grain) {
      var seed = abs % 8;
      grain.innerHTML = '<svg width="100%" height="100%"><filter id="sfg' + seed + '"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="' + seed + '" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="100%" height="100%" filter="url(#sfg' + seed + ')"/></svg>';
    }
  }
  function index() {
    byId = {};
    twins = {};
    (SF.project.clips || []).forEach(function (c) { byId[c.id] = c; if (c.matteOf) twins[c.matteOf] = c; });
    writeGrades();
    // footage layers inside scenes take the same grade as the footage on the timeline (kit.css reads --sf-grade)
    var root = document.getElementById('root');
    if (root) root.style.setProperty('--sf-grade', gradeFilter(null) || 'none');
  }
  // live edits from the editor: same structure, new values (positions, motion, fx, text)
  SF.setProject = function (p) {
    SF.project = p;
    index();
    if (lastFrame >= 0) paint(lastFrame / p.fps);
  };
  SF.paint = paint;
  SF.random = random;
  SF.noise = noise;
  SF.spring = spring;
  SF.bezier = bezier;
  index();
  window.addEventListener('hf-seek', function (e) { paint(e.detail && typeof e.detail.time === 'number' ? e.detail.time : 0); });
  // the root timeline drives the paint too, so playback and seeks both repaint
  window.__timelines = window.__timelines || {};
  var proxy = {t: 0};
  var duration = SF.duration || 1;
  var tl = gsap.timeline({paused: true});
  tl.to(proxy, {t: duration, duration: duration, ease: 'none', onUpdate: function () { paint(tl.time()); }}, 0);
  window.__timelines.main = tl;
  paint(0);
})();
