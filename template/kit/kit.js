// Storyforge scene kit for HyperFrames scenes (window.sf). A scene writes its elements in HTML (each with an id)
// and builds ONE paused GSAP timeline from these helpers; nothing here plays on its own.
//   const tl = sf.timeline();
//   sf.kinetic(tl, '#hook-title', {at: 0.2, by: 'word', preset: 'mask'});
//   sf.done('Hook', tl);           // registers window.__timelines.Hook last
// Times are SECONDS from the scene's start. Every tween is fromTo, so seeking back and forth is exact.
// Theme colours and fonts are CSS variables (kit/theme.css): var(--sf-accent), var(--sf-display), ...
(function () {
  'use strict';
  if (window.sf) return;
  var g = window.gsap;

  // ---------- seeded randomness (same algorithm as the timeline runtime) ----------
  function mulberry32(a) {
    var t = a + 1831565813;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function hashCode(str) {
    var h = 0;
    for (var i = 0; i < str.length; i++) {
      h = (h << 5) - h + str.charCodeAt(i);
      h |= 0;
    }
    return h;
  }
  var rand = function (seed) { return mulberry32(hashCode(String(seed))); };
  var noise = function (seed, t) {
    var i = Math.floor(t), a = rand(seed + i) * 2 - 1, b = rand(seed + (i + 1)) * 2 - 1, u = t - i;
    return a + (b - a) * (u * u * (3 - 2 * u));
  };

  // ---------- eases (the motion doctrine's names) ----------
  if (window.CustomEase && g) {
    g.registerPlugin(window.CustomEase);
    window.CustomEase.create('cut', '0.16,1,0.3,1'); // expo-out arrival, the default
    window.CustomEase.create('carry', '0.65,0,0.35,1'); // in-out, a carrier crossing a seam
    window.CustomEase.create('launch', '0.7,0,0.84,0'); // exit that hands momentum on
    window.CustomEase.create('nudge', 'M0,0 C0.2,0 0.1,1.08 0.5,1.02 0.8,0.99 0.9,1 1,1'); // small overshoot
    window.CustomEase.create('slide', '0.76,0,0.24,1');
  }
  ['SplitText', 'DrawSVGPlugin', 'MorphSVGPlugin', 'MotionPathPlugin', 'TextPlugin', 'ScrambleTextPlugin', 'Flip', 'CustomWiggle', 'CustomBounce', 'Physics2DPlugin'].forEach(function (n) {
    if (window[n] && g) g.registerPlugin(window[n]);
  });
  var EASE = {out: 'cut', inOut: 'carry', in: 'launch', back: 'back.out(1.6)'};
  var easeOf = function (e, d) { return EASE[e] || e || d || 'cut'; };

  var all = function (sel, root) {
    if (!sel) return [];
    if (typeof sel !== 'string') return sel.length !== undefined ? Array.prototype.slice.call(sel) : [sel];
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  };
  var one = function (sel) { return all(sel)[0] || null; };

  // ---------- presets: from-state for an element entering (to-state is its natural state) ----------
  var PRESET = {
    rise: {opacity: 0, y: 48, filter: 'blur(10px)'},
    down: {opacity: 0, y: -48, filter: 'blur(10px)'},
    blur: {opacity: 0, scale: 1.08, filter: 'blur(24px)'},
    scale: {opacity: 0, scale: 0.82},
    pop: {opacity: 0, scale: 0},
    left: {opacity: 0, x: -80, filter: 'blur(8px)'},
    right: {opacity: 0, x: 80, filter: 'blur(8px)'},
    mask: {yPercent: 110},
    fade: {opacity: 0},
  };
  var TO = {opacity: 1, x: 0, y: 0, xPercent: 0, yPercent: 0, scale: 1, filter: 'blur(0px)'};
  var toFor = function (from) {
    var t = {};
    Object.keys(from).forEach(function (k) { t[k] = TO[k]; });
    return t;
  };
  // wrap each target in an overflow:hidden span so a 'mask' entry slides up from behind an edge
  var masked = function (els) {
    els.forEach(function (el) {
      if (el.parentElement && el.parentElement.classList.contains('sf-mask')) return;
      var w = document.createElement('span');
      w.className = 'sf-mask';
      el.parentNode.insertBefore(w, el);
      w.appendChild(el);
    });
  };

  var sf = {
    rand: rand,
    noise: noise,
    timeline: function () { return g.timeline({paused: true}); },
    // register the scene's timeline (call it LAST, after every tween is added)
    done: function (id, tl) {
      window.__timelines = window.__timelines || {};
      window.__timelines[id] = tl;
      return tl;
    },

    // in (and optionally out) for any element(s): {at, out, dur, preset, stagger, ease, bouncy}
    reveal: function (tl, sel, o) {
      o = o || {};
      var els = all(sel);
      if (!els.length) return tl;
      var preset = o.preset || 'rise';
      var from = PRESET[preset] || PRESET.rise;
      if (preset === 'mask') masked(els);
      var ease = o.bouncy || preset === 'pop' ? 'back.out(1.7)' : easeOf(o.ease);
      els.forEach(function (el) { el.style.display = el.style.display || (getComputedStyle(el).display === 'inline' ? 'inline-block' : ''); });
      tl.fromTo(els, from, Object.assign(toFor(from), {duration: o.dur || 0.66, ease: ease, stagger: o.stagger || 0, immediateRender: true}), o.at || 0);
      if (o.out != null) sf.exit(tl, els, {at: o.out, dur: o.outDur});
      return tl;
    },
    // leave: fade, blur and drop away (or {to} your own vars)
    exit: function (tl, sel, o) {
      o = o || {};
      var els = all(sel);
      if (!els.length) return tl;
      tl.fromTo(els, {opacity: 1, filter: 'blur(0px)'}, Object.assign({opacity: 0, filter: 'blur(12px)', duration: o.dur || 0.4, ease: 'launch', stagger: o.stagger || 0, immediateRender: false}, o.to || {}), o.at || 0);
      return tl;
    },

    // headline type per word, char or line: {at, out, by, preset, stagger, dur, accent: ['words']}
    kinetic: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var by = o.by || 'word';
      var accent = (o.accent || []).map(function (w) { return String(w).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); });
      var split = window.SplitText ? new window.SplitText(el, {type: by === 'char' ? 'words,chars' : by === 'line' ? 'lines' : 'words', wordsClass: 'sf-w', charsClass: 'sf-c', linesClass: 'sf-l'}) : null;
      var parts = split ? (by === 'char' ? split.chars : by === 'line' ? split.lines : split.words) : [el];
      if (split && accent.length) split.words.forEach(function (w) {
        if (accent.indexOf(w.textContent.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')) >= 0) w.classList.add('sf-accent');
      });
      var step = o.stagger != null ? o.stagger : by === 'char' ? 0.04 : by === 'line' ? 0.27 : 0.12;
      return sf.reveal(tl, parts, {at: o.at, out: o.out, dur: o.dur || 0.72, preset: o.preset || 'mask', stagger: step, ease: o.ease});
    },

    // playful type: letters (or words) pop up one after another, each from its own tilt, overshoot and settle; with
    // wobble they keep bobbing like stickers. {at, out, by: char|word, stagger, dur, tilt deg, wobble: true|deg, accent: ['words']}
    pop: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var by = o.by || 'char';
      var accent = (o.accent || []).map(function (w) { return String(w).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); });
      var split = window.SplitText ? new window.SplitText(el, {type: by === 'char' ? 'words,chars' : 'words', wordsClass: 'sf-w', charsClass: 'sf-c'}) : null;
      var parts = split ? (by === 'char' ? split.chars : split.words) : [el];
      if (split && accent.length) split.words.forEach(function (w) {
        if (accent.indexOf(w.textContent.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')) >= 0) w.classList.add('sf-accent');
      });
      var at = o.at || 0, step = o.stagger != null ? o.stagger : by === 'char' ? 0.035 : 0.09, dur = o.dur || 0.5, tilt = o.tilt == null ? 14 : o.tilt;
      // the same letter always gets the same tilt, so a render never differs from the preview
      var rnd = function (i, k) { var x = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; };
      var wob = o.wobble === true ? 5 : o.wobble || 0;
      parts.forEach(function (part, i) {
        var t = at + i * step, rest = rnd(i, 1) * tilt * 0.25;
        part.style.transformOrigin = '50% 88%';
        tl.fromTo(part, {scale: 0, rotation: rnd(i, 2) * tilt * 2.2, yPercent: 55, opacity: 0}, {scale: 1, rotation: rest, yPercent: 0, opacity: 1, duration: dur, ease: 'back.out(2.4)', immediateRender: true}, t);
        // a squash as it lands, like something with weight
        tl.fromTo(part, {scaleY: 1}, {scaleY: 0.88, duration: 0.07, ease: 'power1.out', yoyo: true, repeat: 1, immediateRender: false}, t + dur * 0.62);
        if (wob) {
          var end = o.out != null ? o.out : t + dur + 2.4, n = Math.max(1, Math.floor((end - (t + dur)) / 0.55));
          tl.to(part, {rotation: rest + (i % 2 ? wob : -wob), yPercent: i % 2 ? -5 : 5, duration: 0.55, ease: 'sine.inOut', yoyo: true, repeat: n - 1}, t + dur);
        }
      });
      if (o.out != null) tl.to(parts, {scale: 0, opacity: 0, duration: 0.22, ease: 'back.in(2)', stagger: step * 0.4, overwrite: 'auto'}, o.out);
      return tl;
    },

    // ---- motion objects (classes sf-o-*): how interface pieces arrive, idle and get used ----
    // an object arrives with weight: it travels a short way, tilts in space and settles; `float` keeps it gently alive.
    // {at, out, from: bottom|top|left|right|pop, dur, tilt deg, float px, stagger}
    place: function (tl, sel, o) {
      o = o || {};
      var els = all(sel);
      if (!els.length) return tl;
      var from = o.from || 'bottom', at = o.at || 0, dur = o.dur || 0.7, tilt = o.tilt == null ? 10 : o.tilt, step = o.stagger == null ? 0.09 : o.stagger;
      var v = {bottom: {y: 140, rotationX: -tilt * 2}, top: {y: -140, rotationX: tilt * 2}, left: {x: -180, rotationY: tilt * 2.4}, right: {x: 180, rotationY: -tilt * 2.4}, pop: {scale: 0.6, rotation: -tilt * 0.6}}[from] || {y: 140};
      els.forEach(function (el, i) {
        var t = at + i * step, rest = el.getAttribute('data-tilt') ? parseFloat(el.getAttribute('data-tilt')) : 0;
        tl.fromTo(el, Object.assign({opacity: 0, scale: 0.92, x: 0, y: 0, rotationX: 0, rotationY: 0, rotation: rest, transformPerspective: 1400}, v), {opacity: 1, scale: 1, x: 0, y: 0, rotationX: 0, rotationY: 0, rotation: rest, duration: dur, ease: from === 'pop' ? 'back.out(1.9)' : 'cut', immediateRender: true}, t);
        tl.fromTo(el, {opacity: 0}, {opacity: 1, duration: Math.min(0.22, dur), ease: 'none', immediateRender: false}, t);
        var fl = o.float == null ? 10 : o.float;
        if (fl) {
          var end = o.out != null ? o.out : t + dur + 2.5, n = Math.max(1, Math.round((end - (t + dur)) / 1.3));
          tl.to(el, {y: i % 2 ? fl : -fl, rotation: rest + (i % 2 ? -0.6 : 0.6), duration: 1.3, ease: 'sine.inOut', yoyo: true, repeat: n - 1}, t + dur);
        }
      });
      if (o.out != null) tl.to(els, {opacity: 0, scale: 0.94, y: '+=40', duration: 0.3, ease: 'launch', stagger: 0.04, overwrite: 'auto'}, o.out);
      return tl;
    },
    // a button is pressed: it dips, springs back and sends a ring out. {at, ring: false}
    // words that flow: each word enters far away (small, soft, dim), travels along a curve through the sharp plane,
    // and drifts on while the next arrives, so a sentence streams past the speaker with depth. The element's words
    // are split; `path` is frame-pixel points the stream passes through [[x,y],[x,y],[x,y]] (start, middle, end).
    // {at, path, step: seconds between words, life, per: words per wave (3), bend: how much the line arcs, blur px, tilt deg, out}
    flow: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var split = window.SplitText ? new window.SplitText(el, {type: 'words', wordsClass: 'sf-w'}) : null;
      var parts = split ? split.words : [el];
      var p = o.path || [[160, 760], [540, 520], [920, 640]];
      var at = o.at || 0, step = o.step || 0.28, life = o.life || 1.5, blur = o.blur == null ? 14 : o.blur, tilt = o.tilt == null ? 10 : o.tilt;
      el.style.position = 'absolute'; el.style.left = '0'; el.style.top = '0'; el.style.width = '0'; el.style.height = '0';
      // words travel in waves of up to `per` words: each wave is a short line laid along the curve around the
      // middle point, so every word has its own place and nothing piles up
      var per = o.per || 3, bend = o.bend == null ? 0.00042 : o.bend, gap = o.gap == null ? 0.36 : o.gap;
      parts.forEach(function (w) { w.style.position = 'absolute'; w.style.left = '0'; w.style.top = '0'; w.style.whiteSpace = 'nowrap'; w.style.willChange = 'transform, filter'; });
      var fsz = parseFloat(getComputedStyle(el).fontSize) || 80;
      for (var a = 0; a < parts.length; a += per) {
        var wave = parts.slice(a, a + per), widths = wave.map(function (w) { return w.offsetWidth; });
        var total = widths.reduce(function (x, y) { return x + y; }, 0) + fsz * gap * (wave.length - 1), cum = -total / 2;
        var leave = at + (a + per) * step - 0.12;
        wave.forEach(function (w, n) {
          var i = a + n, t = at + i * step, dx = cum + widths[n] / 2;
          cum += widths[n] + fsz * gap;
          // the slot on the curve: an arc that rises over the middle point, the word turned to follow it
          var sx = p[1][0] + dx, sy = p[1][1] + bend * dx * dx * (p[1][1] < (p[0][1] + p[2][1]) / 2 ? 1 : -1), rot = Math.atan(2 * bend * dx) * 57.3 * (p[1][1] < (p[0][1] + p[2][1]) / 2 ? 1 : -1);
          tl.fromTo(w, {x: p[0][0], y: p[0][1], xPercent: -50, yPercent: -50, scale: 0.4, rotation: rot - tilt, opacity: 0, filter: 'blur(' + blur + 'px)'},
            {x: sx, y: sy, scale: 1, rotation: rot, opacity: 1, filter: 'blur(0px)', duration: life * 0.36, ease: 'power3.out', immediateRender: true}, t);
          // it keeps drifting along the curve while it is read, then passes the lens: bigger, softer, gone
          tl.to(w, {x: '+=' + (p[2][0] - p[0][0]) * 0.03, duration: Math.max(0.05, leave - t - life * 0.36), ease: 'none'}, t + life * 0.36);
          tl.to(w, {x: p[2][0] + dx * 0.5, y: p[2][1], scale: 1.45, rotation: rot + tilt * 0.6, opacity: 0, filter: 'blur(' + blur * 1.2 + 'px)', duration: life * 0.3, ease: 'power2.in'}, (a + per >= parts.length && o.out != null ? o.out : leave) + n * 0.05);
        });
      }
      return tl;
    },
    // rack focus: the type starts as a soft blur of light and the lens finds it; with `out` it softens away again.
    // Looks shot, not typed. {at, dur, from: blur px (default 0.3 of the font size), out, drift: scale it loses while focusing}
    focus: function (tl, sel, o) {
      o = o || {};
      all(sel).forEach(function (el, i) {
        var fs = parseFloat(getComputedStyle(el).fontSize) || 80, b = o.from != null ? o.from : fs * 0.3, at = (o.at || 0) + i * (o.stagger || 0.12), dur = o.dur || 0.7;
        tl.fromTo(el, {filter: 'blur(' + b + 'px)', opacity: 0, scale: 1 + (o.drift == null ? 0.06 : o.drift)}, {filter: 'blur(0px)', opacity: 1, scale: 1, duration: dur, ease: 'power2.out', immediateRender: true}, at);
        if (o.out != null) tl.to(el, {filter: 'blur(' + b * 0.8 + 'px)', opacity: 0, duration: 0.35, ease: 'power2.in', overwrite: 'auto'}, o.out);
      });
      return tl;
    },
    // light on type (class sf-glowtype): the glow comes up after the word lands, like a sign switching on; `pulse`
    // lets it breathe once. {at, dur, amount 0-1, color, pulse}
    glow: function (tl, sel, o) {
      o = o || {};
      all(sel).forEach(function (el) {
        el.classList.add('sf-glowtype');
        if (o.color) el.style.setProperty('--sf-glow', o.color);
        var amt = o.amount == null ? 0.8 : o.amount, at = o.at || 0, dur = o.dur || 0.5;
        tl.fromTo(el, {'--g': 0}, {'--g': amt, duration: dur, ease: 'power2.out', immediateRender: true}, at);
        if (o.pulse) tl.to(el, {'--g': Math.min(1, amt * 1.35), duration: 0.45, ease: 'sine.inOut', yoyo: true, repeat: 1}, at + dur);
        if (o.out != null) tl.to(el, {'--g': 0, duration: 0.3, ease: 'power2.in'}, o.out);
      });
      return tl;
    },
    press: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var at = o.at || 0;
      tl.to(el, {scale: 0.93, duration: 0.09, ease: 'power2.out'}, at);
      tl.to(el, {scale: 1, duration: 0.5, ease: 'elastic.out(1, 0.45)'}, at + 0.09);
      if (o.ring !== false) {
        var ring = document.createElement('i');
        ring.className = 'sf-o-ripple';
        ring.style.left = '50%'; ring.style.top = '50%';
        el.appendChild(ring);
        tl.fromTo(ring, {scale: 0.3, opacity: 0.9}, {scale: 2.6, opacity: 0, duration: 0.55, ease: 'power2.out', immediateRender: false}, at + 0.05);
      }
      return tl;
    },
    // a switch flips on (or off with on: false). {at, on}
    toggle: function (tl, sel, o) {
      o = o || {};
      var on = o.on === false ? 0 : 1;
      tl.fromTo(all(sel), {'--on': 1 - on}, {'--on': on, duration: 0.32, ease: 'back.out(1.6)', immediateRender: true}, o.at || 0);
      return tl;
    },
    // the pointer travels on a curve from one point to another (frame pixels) and clicks. Give it an empty element:
    // <div id="ptr" class="sf-o-cursor"></div>. {at, from: [x, y], to: [x, y], dur, click: true, out}
    cursor: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      if (!el.firstElementChild) el.innerHTML = '<svg viewBox="0 0 24 24" width="100%" height="100%"><path d="M5 3l14 8.2-6.2 1.5L9.6 19 5 3z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
      var a = o.from || [900, 1700], b = o.to || [540, 960], at = o.at || 0, dur = o.dur || 0.7;
      tl.fromTo(el, {x: a[0], opacity: 0}, {x: b[0], opacity: 1, duration: dur, ease: 'carry', immediateRender: true}, at);
      // x and y on different eases: the path bends like a hand, not a ruler
      tl.fromTo(el, {y: a[1]}, {y: b[1], duration: dur, ease: 'power3.out', immediateRender: true}, at);
      if (o.click !== false) {
        tl.to(el, {scale: 0.82, duration: 0.08, ease: 'power2.out', transformOrigin: '20% 12%'}, at + dur + 0.06);
        tl.to(el, {scale: 1, duration: 0.22, ease: 'back.out(2)'}, at + dur + 0.14);
      }
      if (o.out != null) tl.to(el, {opacity: 0, duration: 0.2, ease: 'none'}, o.out);
      return tl;
    },

    // marker swipe behind a word: the element gets a highlight bar that scales in
    highlight: function (tl, sel, o) {
      o = o || {};
      all(sel).forEach(function (el) {
        el.classList.add('sf-hl');
        if (o.color) el.style.setProperty('--sf-hl', o.color);
        tl.fromTo(el, {'--sf-hl-p': 0}, {'--sf-hl-p': 1, duration: o.dur || 0.46, ease: 'carry', immediateRender: true}, o.at || 0);
      });
      return tl;
    },

    // a number that rolls: {from, to, at, dur, decimals, prefix, suffix}
    counter: function (tl, sel, o) {
      var el = one(sel);
      if (!el) return tl;
      var st = {v: o.from || 0};
      var fmt = function (v) { return (o.prefix || '') + Number(v).toLocaleString('en-US', {minimumFractionDigits: o.decimals || 0, maximumFractionDigits: o.decimals || 0}) + (o.suffix || ''); };
      el.textContent = fmt(st.v);
      tl.fromTo(st, {v: o.from || 0}, {v: o.to, duration: o.dur || 1.2, ease: o.ease || 'power3.out', immediateRender: true, onUpdate: function () { el.textContent = fmt(st.v); }}, o.at || 0);
      return tl;
    },

    // typewriter: {at, cps (chars per second), caret}
    typeOn: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var text = el.getAttribute('data-sf-full') || el.textContent;
      el.setAttribute('data-sf-full', text);
      var st = {n: 0};
      var paint = function () { el.textContent = text.slice(0, Math.round(st.n)) + (o.caret !== false && st.n < text.length ? '▍' : ''); };
      tl.fromTo(st, {n: 0}, {n: text.length, duration: text.length / (o.cps || 28), ease: 'none', immediateRender: true, onUpdate: paint}, o.at || 0);
      return tl;
    },

    // draw SVG strokes (paths, lines, circles): {at, dur, ease}
    draw: function (tl, sel, o) {
      o = o || {};
      var els = all(sel);
      if (!els.length) return tl;
      if (window.DrawSVGPlugin) tl.fromTo(els, {drawSVG: '0%'}, {drawSVG: '100%', duration: o.dur || 0.8, ease: easeOf(o.ease, 'carry'), stagger: o.stagger || 0, immediateRender: true}, o.at || 0);
      return tl;
    },

    // a hand-drawn mark around/under an element: {kind: circle|underline|double|scribble|strike|check|cross|box, at, dur, color, width, pad, seed}
    scribble: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var kind = o.kind || 'circle', seed = o.seed || el.id || 'sc', pad = o.pad == null ? 18 : o.pad;
      var j = function (k, n) { return (rand(seed + k) * 2 - 1) * (n || 1); };
      var P = {
        circle: 'M ' + (4 + j('a', 2)) + ' ' + (46 + j('b', 4)) + ' C ' + (3 + j('c', 2)) + ' ' + (6 + j('d', 3)) + ', ' + (96 + j('e', 2)) + ' ' + (4 + j('f', 3)) + ', ' + (97 + j('g', 2)) + ' ' + (50 + j('h', 3)) + ' C ' + (98 + j('i', 2)) + ' ' + (94 + j('k', 3)) + ', ' + (5 + j('l', 2)) + ' ' + (97 + j('m', 3)) + ', ' + (3 + j('n', 2)) + ' ' + (54 + j('o', 3)) + ' C ' + (2 + j('p', 2)) + ' ' + (34 + j('q', 3)) + ', ' + (14 + j('r', 3)) + ' ' + (18 + j('s', 3)) + ', ' + (32 + j('t', 3)) + ' ' + (12 + j('u', 3)),
        underline: 'M 2 ' + (92 + j('a', 2)) + ' Q 50 ' + (86 + j('b', 4)) + ' 98 ' + (93 + j('c', 2)),
        double: 'M 2 ' + (88 + j('a', 2)) + ' Q 50 ' + (84 + j('b', 3)) + ' 98 ' + (89 + j('c', 2)) + ' M 8 ' + (97 + j('d', 2)) + ' Q 52 ' + (93 + j('e', 3)) + ' 94 ' + (98 + j('f', 2)),
        scribble: 'M 4 ' + (60 + j('a', 6)) + ' ' + [0, 1, 2, 3, 4, 5, 6].map(function (i) { return 'L ' + (10 + i * 13 + j('x' + i, 3)) + ' ' + (i % 2 ? 30 + j('y' + i, 8) : 75 + j('y' + i, 8)); }).join(' '),
        strike: 'M 0 ' + (52 + j('a', 3)) + ' Q 50 ' + (46 + j('b', 4)) + ' 100 ' + (50 + j('c', 3)),
        check: 'M 18 ' + (54 + j('a', 3)) + ' L ' + (42 + j('b', 2)) + ' ' + (80 + j('c', 3)) + ' L ' + (88 + j('d', 3)) + ' ' + (14 + j('e', 3)),
        cross: 'M 15 15 L 85 85 M 85 ' + (15 + j('a', 3)) + ' L ' + (15 + j('b', 3)) + ' 85',
        box: 'M ' + (4 + j('a', 2)) + ' ' + (6 + j('b', 2)) + ' L ' + (96 + j('c', 2)) + ' ' + (4 + j('d', 2)) + ' L ' + (97 + j('e', 2)) + ' ' + (95 + j('f', 2)) + ' L ' + (3 + j('g', 2)) + ' ' + (96 + j('h', 2)) + ' Z',
      };
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      if (getComputedStyle(el).display === 'inline') el.style.display = 'inline-block';
      var w = el.offsetWidth + pad * 2, h = el.offsetHeight + pad * 2;
      var d = (P[kind] || P.circle).replace(/(-?[\d.]+)\s+(-?[\d.]+)/g, function (_, x, y) { return ((+x / 100) * w).toFixed(1) + ' ' + ((+y / 100) * h).toFixed(1); });
      var ns = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('width', w);
      svg.setAttribute('height', h);
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      svg.setAttribute('class', 'sf-scribble');
      svg.style.cssText = 'position:absolute;left:' + -pad + 'px;top:' + -pad + 'px;overflow:visible;pointer-events:none';
      var path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      path.setAttribute('pathLength', '1');
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', o.color || 'var(--sf-accent)');
      path.setAttribute('stroke-width', o.width || 7);
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute('stroke-dasharray', '1 1');
      svg.appendChild(path);
      el.appendChild(svg);
      tl.fromTo(path, {attr: {'stroke-dashoffset': 1}}, {attr: {'stroke-dashoffset': 0}, duration: o.dur || 0.46, ease: 'carry', immediateRender: true}, o.at || 0);
      return tl;
    },

    // children of sel hard-cut in one per beat (each replaces the last): {at, every}
    punch: function (tl, sel, o) {
      o = o || {};
      var kids = all(sel);
      if (kids.length === 1) kids = Array.prototype.slice.call(kids[0].children);
      var every = o.every || 0.27, at = o.at || 0;
      kids.forEach(function (k, i) {
        tl.fromTo(k, {autoAlpha: 0, scale: 1.18}, {autoAlpha: 1, scale: 1, duration: 0.12, ease: 'power4.out', immediateRender: true}, at + i * every);
        if (i < kids.length - 1 && !o.stack) tl.set(k, {autoAlpha: 0}, at + (i + 1) * every);
      });
      return tl;
    },

    // slow camera over the scene with parallax: children with data-depth="0..1" move more the nearer they are
    // {push (scale gain), drift: [x, y] px, shake (0..1), dur (seconds, the scene length)}
    camera: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var dur = o.dur || 6, push = o.push == null ? 0.06 : o.push, drift = o.drift || [0, 0];
      tl.fromTo(el, {scale: 1, x: 0, y: 0}, {scale: 1 + push, x: drift[0], y: drift[1], duration: dur, ease: 'none', immediateRender: true}, 0);
      all('[data-depth]', el).forEach(function (layer) {
        var d = +layer.getAttribute('data-depth') || 0;
        tl.fromTo(layer, {x: 0, y: 0}, {x: drift[0] * d * 1.5, y: drift[1] * d * 1.5, duration: dur, ease: 'none', immediateRender: true}, 0);
      });
      if (o.shake) {
        var n = Math.round(dur * 12), st = {t: 0}, amp = o.shake * 14;
        tl.fromTo(st, {t: 0}, {t: n, duration: dur, ease: 'none', immediateRender: true, onUpdate: function () {
          g.set(el, {rotation: noise('cr' + (el.id || ''), st.t / 3) * o.shake * 0.8, xPercent: noise('cx' + (el.id || ''), st.t / 2) * amp / 20, yPercent: noise('cy' + (el.id || ''), st.t / 2.4) * amp / 30});
        }}, 0);
      }
      return tl;
    },

    // bars that grow from 0: children of sel with data-value="0..1" (or a number with o.max): {at, stagger, dur, horizontal}
    bars: function (tl, sel, o) {
      o = o || {};
      var bars = all(sel);
      if (bars.length === 1 && bars[0].children.length) bars = Array.prototype.slice.call(bars[0].querySelectorAll('[data-value]'));
      var max = o.max || Math.max.apply(null, bars.map(function (b) { return +b.getAttribute('data-value') || 0; }).concat(1));
      bars.forEach(function (b, i) {
        var v = (+b.getAttribute('data-value') || 0) / max;
        var p = o.horizontal ? {scaleX: 0, transformOrigin: 'left center'} : {scaleY: 0, transformOrigin: 'center bottom'};
        var q = o.horizontal ? {scaleX: v} : {scaleY: v};
        tl.fromTo(b, p, Object.assign(q, {duration: o.dur || 0.8, ease: 'cut', immediateRender: true}), (o.at || 0) + i * (o.stagger || 0.2));
      });
      return tl;
    },
    // a fill bar: {value 0..1, at, dur}
    progress: function (tl, sel, o) {
      var el = one(sel);
      if (!el) return tl;
      tl.fromTo(el, {scaleX: 0, transformOrigin: 'left center'}, {scaleX: o.value == null ? 1 : o.value, duration: o.dur || 1.3, ease: 'carry', immediateRender: true}, o.at || 0);
      return tl;
    },
    // list rows in one by one: {at, step}
    checklist: function (tl, sel, o) {
      o = o || {};
      return sf.reveal(tl, all(sel).length === 1 ? one(sel).children : sel, {at: o.at, preset: o.preset || 'left', stagger: o.step || 0.4, dur: 0.5});
    },
    // frames sliding through one after another: children of sel, {at, every, dur, direction: left|up}
    slideStack: function (tl, sel, o) {
      o = o || {};
      var items = Array.prototype.slice.call(one(sel).children);
      var at = o.at || 0, every = o.every || 1, dur = o.dur || 0.53, up = o.direction === 'up';
      var axis = up ? 'yPercent' : 'xPercent';
      items.forEach(function (it, i) {
        var s = at + i * every;
        var from = {}, mid = {}, out = {};
        from[axis] = i === 0 ? 0 : 100;
        mid[axis] = 0;
        out[axis] = -100;
        tl.fromTo(it, from, Object.assign(mid, {duration: i === 0 ? 0.001 : dur, ease: 'slide', immediateRender: true}), i === 0 ? 0 : s - dur);
        if (i < items.length - 1) tl.to(it, Object.assign(out, {duration: dur, ease: 'slide'}), s + every - dur);
      });
      return tl;
    },

    // extruded 3D type: the element's text gets side, bevel, face and glint layers; it springs in at `at`
    // {at, out, face: chrome|gold|candy|ice|accent, depth, glint}
    text3d: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var text = el.getAttribute('data-sf-full') || el.textContent.trim();
      el.setAttribute('data-sf-full', text);
      var face = o.face || 'chrome';
      el.classList.add('sf-3d', 'sf-3d-' + face);
      var size = parseFloat(getComputedStyle(el).fontSize) || 140;
      var d = Math.round(o.depth || Math.max(6, size * 0.09));
      var sh = [];
      for (var i = 0; i < d; i++) sh.push(((i + 1) * 0.35).toFixed(2) + 'px ' + (i + 1) + 'px 0 var(--sf-3d-side)');
      sh.push('0 ' + (d + size * 0.06) + 'px ' + size * 0.12 + 'px rgba(0,0,0,.45)');
      var esc = function (s) { return s.replace(/[&<>]/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;'}[c]; }); };
      el.innerHTML = '<span class="sf-3d-side" style="text-shadow:' + sh.join(',') + '">' + esc(text) + '</span><span class="sf-3d-bevel">' + esc(text) + '</span><span class="sf-3d-face">' + esc(text) + '</span><span class="sf-3d-glint">' + esc(text) + '</span>';
      tl.fromTo(el, {opacity: 0, y: size * 0.3, scale: 0.6}, {opacity: 1, y: 0, scale: 1, duration: 0.7, ease: 'back.out(1.8)', immediateRender: true}, o.at || 0);
      if (o.glint !== false) tl.fromTo(el.querySelector('.sf-3d-glint'), {backgroundPosition: '150% 0'}, {backgroundPosition: '-50% 0', duration: 0.87, ease: 'carry', immediateRender: true}, (o.at || 0) + 0.33);
      if (o.out != null) sf.exit(tl, el, {at: o.out, dur: 0.27});
      return tl;
    },

    // shrink big type until it fits the frame, so a wider font or a longer word never runs off the edge.
    // Call it before animating the element: sf.fit('#word', {width: 0.88}) (share of the frame width)
    fit: function (sel, o) {
      o = o || {};
      all(sel).forEach(function (el) {
        var root = el.closest('[data-composition-id]') || document.body;
        var room = root.getBoundingClientRect().width * (o.width || 0.88);
        var range = document.createRange();
        range.selectNodeContents(el);
        var w = range.getBoundingClientRect().width;
        if (w > room && room > 0) el.style.fontSize = (parseFloat(getComputedStyle(el).fontSize) * room / w).toFixed(1) + 'px';
      });
    },

    // solid 3D type: real depth built from stacked layers, so the word can turn in space and show its side.
    // It swings in from `from` to `to` degrees, then keeps turning slowly by `drift` degrees over `hold` seconds.
    // {at, dur, from, to, drift, hold, tilt, depth px, color, side, perspective, origin, out}
    extrude: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var text = el.getAttribute('data-sf-full') || el.textContent.trim();
      if (!text) return tl;
      el.setAttribute('data-sf-full', text);
      var size = parseFloat(getComputedStyle(el).fontSize) || 200;
      var depth = o.depth || Math.round(size * 0.16);
      var n = Math.max(4, Math.min(48, Math.round(depth / 2)));
      var step = depth / n;
      var face = o.color || 'var(--sf-text)';
      var side = o.side || 'color-mix(in srgb, ' + face + ' 42%, #000)';
      var esc = function (x) { return x.replace(/[&<>]/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;'}[c]; }); };
      var html = '';
      // deepest layer first; the side darkens towards the back the way a lit solid does
      for (var i = n; i >= 1; i--) html += '<span class="sf-ex-l" style="transform:translateZ(' + (-i * step).toFixed(2) + 'px);color:color-mix(in srgb, ' + side + ', #000 ' + Math.round((i / n) * 38) + '%)">' + esc(text) + '</span>';
      el.classList.add('sf-ex');
      el.innerHTML = '<span class="sf-ex-body">' + html + '<span class="sf-ex-face" style="color:' + face + '">' + esc(text) + '</span></span>';
      el.style.perspective = (o.perspective || 1600) + 'px';
      var body = el.firstElementChild;
      body.style.transformOrigin = o.origin || '50% 50%';
      var at = o.at || 0, dur = o.dur || 0.9, to = o.to == null ? -24 : o.to, tilt = o.tilt == null ? 8 : o.tilt;
      tl.fromTo(body, {rotationY: o.from == null ? to - 55 : o.from, rotationX: tilt * 2.2, z: -size * 0.8}, {rotationY: to, rotationX: tilt, z: 0, duration: dur, ease: 'cut', immediateRender: true}, at);
      tl.fromTo(el, {opacity: 0}, {opacity: 1, duration: Math.min(0.3, dur), ease: 'none', immediateRender: true}, at);
      var drift = o.drift == null ? 16 : o.drift;
      if (drift) tl.to(body, {rotationY: to + drift, duration: o.hold || 2.4, ease: 'none'}, at + dur);
      if (o.out != null) tl.to(el, {opacity: 0, duration: 0.25, ease: 'none'}, o.out);
      return tl;
    },

    // type on a ring that turns in 3D around something (a head, a product). One call paints one side of the ring:
    // put a 'back' element BEFORE the subject layer in the HTML and a 'front' element AFTER it, so the words pass
    // behind the subject and come round in front of it. The element's text is repeated to fill the ring.
    // {at, dur, turns (per dur, negative = the other way), radius px, tilt deg, roll deg, side: front|back|both,
    //  copy: selector whose text this ring repeats (so one element holds the editable words), gap, mirror, out}
    orbit: function (tl, sel, o) {
      o = o || {};
      var el = one(sel);
      if (!el) return tl;
      var srcEl = o.copy ? one(o.copy) : el;
      var text = ((srcEl && (srcEl.getAttribute('data-sf-full') || srcEl.textContent)) || '').replace(/\s+/g, ' ').trim();
      if (!text) return tl;
      el.setAttribute('data-sf-full', text);
      var side = o.side || 'front';
      var radius = o.radius || 320;
      var unit = text + (o.gap == null ? '  \u2022  ' : o.gap);
      // measure the glyphs in the element's own font
      var probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;left:0;top:0';
      el.textContent = '';
      el.appendChild(probe);
      var widths = [], total = 0;
      for (var i = 0; i < unit.length; i++) {
        probe.textContent = unit[i];
        var w = probe.getBoundingClientRect().width || 1;
        widths.push(w);
        total += w;
      }
      el.removeChild(probe);
      var reps = Math.max(1, Math.round((2 * Math.PI * radius) / total));
      var ring = total * reps;
      var esc = function (ch) { return ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch; };
      var chars = function (back) {
        var html = '', x = 0;
        for (var r = 0; r < reps; r++) for (var k = 0; k < unit.length; k++) {
          var a = ((x + widths[k] / 2) / ring) * 360;
          x += widths[k];
          if (unit[k] === ' ') continue;
          html += '<span class="sf-orbit-c" style="transform:translate(-50%,-50%) rotateY(' + a.toFixed(3) + 'deg) translateZ(' + radius + 'px)' + (back ? ' rotateY(180deg)' + (o.mirror === false ? '' : ' scaleX(-1)') : '') + '">' + esc(unit[k]) + '</span>';
        }
        return html;
      };
      el.classList.add('sf-orbit');
      el.innerHTML = '<div class="sf-orbit-spin" style="transform:perspective(' + (o.perspective || 1800) + 'px) rotateZ(' + (o.roll || 0) + 'deg) rotateX(' + (o.tilt == null ? -14 : o.tilt) + 'deg)"><div class="sf-orbit-spin">' +
        (side !== 'back' ? chars(false) : '') + (side !== 'front' ? chars(true) : '') + '</div></div>';
      var spin = el.firstElementChild.firstElementChild;
      var at = o.at || 0, dur = o.dur || 3, turns = o.turns == null ? 1 : o.turns;
      tl.fromTo(spin, {rotationY: o.from || 0}, {rotationY: (o.from || 0) - 360 * turns, duration: dur, ease: o.ease || 'none', immediateRender: true}, at);
      tl.fromTo(el, {opacity: 0}, {opacity: 1, duration: o.fade == null ? 0.2 : o.fade, ease: 'none', immediateRender: true}, at);
      if (o.out != null) tl.to(el, {opacity: 0, duration: o.fade == null ? 0.2 : o.fade, ease: 'none'}, o.out);
      return tl;
    },

    // an icon's SVG markup: <span id="x" data-sf-icon="rocket"></span> is filled by sf.icons(); or sf.icon('rocket', {size, color, stroke})
    icon: function (name, o) {
      o = o || {};
      var p = (window.SF_ICONS || {})[name];
      if (!p) return '';
      return '<svg viewBox="0 0 24 24" width="' + (o.size || 64) + '" height="' + (o.size || 64) + '" fill="none" stroke="' + (o.color || 'currentColor') + '" stroke-width="' + (o.stroke || 1.75) + '" stroke-linecap="round" stroke-linejoin="round">' + p.map(function (d) { return '<path d="' + d + '"/>'; }).join('') + '</svg>';
    },
    icons: function (root) {
      all('[data-sf-icon]', root).forEach(function (el) {
        if (!el.firstElementChild) el.innerHTML = sf.icon(el.getAttribute('data-sf-icon'), {size: el.getAttribute('data-size') || undefined, stroke: el.getAttribute('data-stroke') || undefined});
      });
    },
  };
  window.sf = sf;
})();
