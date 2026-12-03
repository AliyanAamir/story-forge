// Storyforge preview host: runs inside the editor's iframe. Plays the composed project in <hyperframes-player>
// and lets the user select, move and resize what is on screen (a port of the old Remotion editor layer).
// Speaks the same postMessage protocol with the app as before:
//   app -> here:  project, select, seek {frame}, play, pause, toggle
//   here -> app:  ready, frame, playing, pick {id, shift}, update {id, patch}, edit {id}, key
(function () {
  'use strict';
  var player = document.getElementById('player');
  var ed = document.getElementById('ed');
  var selBox = document.getElementById('sel');
  var hoverBox = document.getElementById('hover');
  var gv = document.getElementById('gv');
  var gh = document.getElementById('gh');
  var post = function (msg) { window.parent.postMessage(Object.assign({source: 'vs-preview'}, msg), '*'); };
  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };

  var saved = null; // the app's project
  var local = null; // {id, patch}: a drag in progress, shown before the app saves it
  var selected = null;
  var hover = null;
  var hash = null;
  var loadedHash = null;
  // the playhead survives a reload of this page (new scene files reload it)
  var frame = +(sessionStorage.getItem('sf-frame') || 0);
  var wanted = frame; // frame to show after a reload
  var playing = false;

  var project = function () {
    if (!saved || !local) return saved;
    return Object.assign({}, saved, {clips: saved.clips.map(function (c) { return c.id === local.id ? Object.assign({}, c, local.patch) : c; })});
  };
  var win = function () {
    try { return player.iframeElement && player.iframeElement.contentWindow; } catch (e) { return null; }
  };
  var doc = function () {
    var w = win();
    try { return w && w.document; } catch (e) { return null; }
  };
  // live values into the composition without a reload
  var pushLive = function () {
    var w = win();
    var p = project();
    if (w && w.__SF && w.__SF.setProject && p) w.__SF.setProject(p);
  };

  // ---------- project -> composition ----------
  var composing = null, pending = null;
  function compose(p) {
    pending = p;
    if (composing) return;
    composing = fetch('/__sf/compose', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(p)})
      .then(function (r) { return r.json(); })
      .then(function (r) {
        hash = r.structureHash;
        if (hash !== loadedHash) load();
        else pushLive();
      })
      .catch(function () {})
      .then(function () {
        composing = null;
        if (pending && pending !== p) compose(pending);
        else pending = null;
      });
  }
  function load() {
    wanted = frame;
    loadedHash = hash;
    player.setAttribute('src', '/composition.html?v=' + hash);
  }
  // after a (re)load: back to where the playhead was, and current live values
  var lastReady = false;
  function onReady() {
    if (!saved) return;
    pushLive();
    player.seek(wanted / saved.fps);
  }

  // ---------- messages from the app ----------
  window.addEventListener('message', function (e) {
    var m = e.data;
    if (!m || m.source !== 'vs-app') return;
    if (m.type === 'project') {
      var first = !saved;
      saved = m.project;
      compose(saved);
      // a reload after a scene edit comes back into the same scene, same element selected
      var keep = sessionStorage.getItem('sf-scene');
      if (first && keep && enterScene(keep)) (scene.sel = sessionStorage.getItem('sf-scene-sel'), post({type: 'sceneMode', scene: scene.name, clip: scene.clip, sel: scene.sel}));
    }
    if (m.type === 'select') selected = m.id || null;
    if (m.type === 'sceneSelect' && scene) scene.sel = m.id || null;
    if (m.type === 'sceneLeave') leaveScene();
    if (m.type === 'sceneEnter' && m.clip && saved) enterScene(m.clip);
    if (!saved) return;
    if (m.type === 'seek') {
      frame = wanted = m.frame;
      player.seek(m.frame / saved.fps);
    }
    if (m.type === 'play') player.play();
    if (m.type === 'pause') player.pause();
    if (m.type === 'toggle') (player.paused ? player.play() : player.pause());
  });

  // keys pressed over the preview still drive the editor (play, delete, nudge, undo)
  var onKey = function (e) {
    if (!/^( |Backspace|Delete|Escape|ArrowLeft|ArrowRight|Home|End|z|Z|s|S|d|D|t|T)$/.test(e.key)) return;
    e.preventDefault();
    post({type: 'key', key: e.key, code: e.code, shift: e.shiftKey, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey});
  };
  window.addEventListener('keydown', onKey);

  // ---------- playhead and play state ----------
  player.addEventListener('timeupdate', function (e) {
    if (!saved) return;
    var f = Math.round((e.detail && typeof e.detail.currentTime === 'number' ? e.detail.currentTime : player.currentTime) * saved.fps);
    if (f !== frame) {
      frame = f;
      sessionStorage.setItem('sf-frame', String(f));
      post({type: 'frame', frame: f});
    }
  });
  player.addEventListener('ended', function () { post({type: 'playing', playing: false}); });

  // ---------- editor layer ----------
  var compRect = function () {
    var f = player.iframeElement;
    if (!f) return null;
    var r = f.getBoundingClientRect();
    var w = win();
    var iw = (w && w.innerWidth) || r.width;
    return {left: r.left, top: r.top, k: r.width / iw};
  };
  var editable = function (id) {
    var p = project();
    var c = p && p.clips.find(function (x) { return x.id === id; });
    var t = c && p.tracks.find(function (x) { return x.id === c.track; });
    return !!c && !(t && (t.hidden || t.locked));
  };
  var boxOf = function (id) {
    var d = doc(), cr = compRect();
    if (!d || !cr) return null;
    var el = d.querySelector('[data-clip-box="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
    if (!el) return null;
    // only boxes on screen at this frame
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) if (n.style && n.style.visibility === 'hidden') return null;
    var r = el.getBoundingClientRect();
    if (r.width < 2) return null;
    return {left: cr.left + r.left * cr.k, top: cr.top + r.top * cr.k, width: r.width * cr.k, height: r.height * cr.k};
  };
  // the smallest on-screen element under the pointer wins, so a caption is picked over the footage behind it
  var hit = function (x, y) {
    var d = doc();
    if (!d) return null;
    var best = null;
    d.querySelectorAll('[data-clip-box]').forEach(function (el) {
      var id = el.getAttribute('data-clip-box');
      if (!editable(id)) return;
      var r = boxOf(id);
      if (!r || x < r.left || x > r.left + r.width || y < r.top || y > r.top + r.height) return;
      var area = r.width * r.height;
      // ties go to the top layer (tracks come later in the page the higher they are)
      if (!best || area <= best.area) best = {id: id, area: area};
    });
    return best ? best.id : null;
  };
  var place = function (el, id) {
    var r = id ? boxOf(id) : null;
    el.style.display = r ? 'block' : 'none';
    if (r) {
      el.style.left = r.left + 'px';
      el.style.top = r.top + 'px';
      el.style.width = r.width + 'px';
      el.style.height = r.height + 'px';
    }
  };
  (function loop() {
    if (scene) {
      var put = function (box, id) {
        var r = id ? rectOf(sceneEl(id)) : null;
        box.style.display = r ? 'block' : 'none';
        if (r) { box.style.left = r.left + 'px'; box.style.top = r.top + 'px'; box.style.width = r.width + 'px'; box.style.height = r.height + 'px'; }
      };
      put(selBox, scene.sel);
      put(hoverBox, scene.hover && scene.hover !== scene.sel ? scene.hover : null);
    } else {
      place(selBox, selected);
      place(hoverBox, hover && hover !== selected ? hover : null);
    }
    var nowPlaying = !player.paused;
    if (nowPlaying !== playing) {
      playing = nowPlaying;
      post({type: 'playing', playing: playing});
    }
    var ready = !!player.ready;
    if (ready && !lastReady) onReady();
    lastReady = ready;
    requestAnimationFrame(loop);
  })();

  // ---------- scene mode: edit the elements inside one motion graphic ----------
  // Double-click a scene clip to enter it: click an element to select it, drag to move, drag a corner to resize,
  // double-click text to retype it, Esc to leave. Edits are saved into scenes/<Name>.html by the app.
  var scene = null; // {clip, name}
  var badge = document.createElement('div');
  badge.id = 'scene-badge';
  badge.style.cssText = 'position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:20;display:none;padding:6px 12px;border-radius:999px;background:#7c5cff;color:#fff;font:600 12px system-ui;box-shadow:0 4px 16px rgba(0,0,0,.4);pointer-events:none';
  document.body.appendChild(badge);
  var sceneRoot = function () {
    var d = doc();
    return d && scene ? d.querySelector('[data-composition-id="' + scene.name + '"]') : null;
  };
  var sceneEl = function (id) {
    var r = sceneRoot();
    return r ? r.querySelector('#' + (window.CSS && CSS.escape ? CSS.escape(id) : id)) : null;
  };
  var rectOf = function (el) {
    var cr = compRect();
    if (!el || !cr) return null;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return null;
    return {left: cr.left + r.left * cr.k, top: cr.top + r.top * cr.k, width: r.width * cr.k, height: r.height * cr.k};
  };
  var sceneHit = function (x, y) {
    var root = sceneRoot();
    if (!root) return null;
    var best = null;
    root.querySelectorAll('[id]').forEach(function (el) {
      if (el.id === 'root' || el.closest('svg') && el.tagName.toLowerCase() !== 'svg') return;
      var r = rectOf(el);
      if (!r || x < r.left || x > r.left + r.width || y < r.top || y > r.top + r.height) return;
      var cs = el.ownerDocument.defaultView.getComputedStyle(el);
      if (cs.visibility === 'hidden' || +cs.opacity === 0) return;
      var area = r.width * r.height;
      if (!best || area < best.area) best = {id: el.id, area: area};
    });
    return best ? best.id : null;
  };
  // the element's hand edits: HyperFrames position edits (data-x/y over a baseline), font size or scale
  var offsets = function (el) {
    var n = function (a) { return parseFloat(el.getAttribute(a)) || 0; };
    var text = !el.children.length && !!el.textContent.trim();
    return {x: n('data-x') - n('data-hf-edit-base-x'), y: n('data-y') - n('data-hf-edit-base-y'), scale: parseFloat(el.style.scale) || 1, text: text, fontSize: parseFloat(el.ownerDocument.defaultView.getComputedStyle(el).fontSize) || 16};
  };
  function enterScene(clipId) {
    var p = project();
    var c = p && p.clips.find(function (x) { return x.id === clipId; });
    if (!c || c.type !== 'scene') return false;
    scene = {clip: c.id, name: c.scene, sel: null, hover: null};
    sessionStorage.setItem('sf-scene', c.id);
    player.pause();
    badge.textContent = 'Editing ' + c.scene + ' · click an element · Esc to finish';
    badge.style.display = 'block';
    post({type: 'sceneMode', scene: c.scene, clip: c.id, sel: null});
    return true;
  }
  function leaveScene() {
    if (scene) post({type: 'sceneMode', scene: null});
    scene = null;
    sessionStorage.removeItem('sf-scene');
    sessionStorage.removeItem('sf-scene-sel');
    badge.style.display = 'none';
  }
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && scene) {
      e.stopImmediatePropagation();
      leaveScene();
    }
  }, true);
  var sceneEdit = function (id, patch) {
    sessionStorage.setItem('sf-scene-sel', id);
    post({type: 'sceneEdit', scene: scene.name, id: id, patch: patch});
  };

  var drag = null;
  ed.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    var handle = e.target && e.target.getAttribute && e.target.getAttribute('data-handle');
    if (scene) {
      var sid = handle && scene.sel ? scene.sel : sceneHit(e.clientX, e.clientY);
      if (sid !== scene.sel) post({type: 'sceneMode', scene: scene.name, clip: scene.clip, sel: sid});
      scene.sel = sid;
      if (!sid) return;
      var sel = sceneEl(sid), sr = rectOf(sel);
      if (!sel || !sr) return;
      var scx = sr.left + sr.width / 2, scy = sr.top + sr.height / 2;
      drag = {scene: true, id: sid, el: sel, mode: handle ? 'resize' : 'move', x0: e.clientX, y0: e.clientY, o: offsets(sel), cx: scx, cy: scy, d0: Math.max(8, Math.hypot(e.clientX - scx, e.clientY - scy)), patch: null};
      ed.setPointerCapture(e.pointerId);
      return;
    }
    var id = handle && selected ? selected : hit(e.clientX, e.clientY);
    selected = id;
    post({type: 'pick', id: id, shift: e.shiftKey});
    if (!id) return;
    var p = project();
    var c = p.clips.find(function (x) { return x.id === id; });
    var r = boxOf(id);
    if (!c || !r) return;
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    drag = {id: id, mode: handle ? 'resize' : 'move', x0: e.clientX, y0: e.clientY, c: c, cx: cx, cy: cy, d0: Math.max(8, Math.hypot(e.clientX - cx, e.clientY - cy)), patch: null};
    ed.setPointerCapture(e.pointerId);
  });
  ed.addEventListener('pointermove', function (e) {
    var d = drag;
    if (scene && !d) {
      scene.hover = sceneHit(e.clientX, e.clientY);
      ed.style.cursor = scene.hover ? 'move' : 'default';
      return;
    }
    if (d && d.scene) {
      if (!d.patch && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 3) return;
      var kk = (compRect() || {k: 1}).k;
      if (d.mode === 'resize') {
        var fac = Math.hypot(e.clientX - d.cx, e.clientY - d.cy) / d.d0;
        if (d.o.text) {
          // text grows by font size: crisp, and nothing for GSAP to fight over
          var fsz = Math.round(Math.max(8, Math.min(800, d.o.fontSize * fac)));
          d.patch = {fontSize: fsz};
          d.el.style.fontSize = fsz + 'px';
        } else {
          var sc = +Math.max(0.05, Math.min(8, d.o.scale * fac)).toFixed(3);
          d.patch = {scale: sc};
          d.el.style.scale = String(sc);
        }
      } else {
        var nx = Math.round(d.o.x + (e.clientX - d.x0) / kk), ny = Math.round(d.o.y + (e.clientY - d.y0) / kk);
        d.patch = {x: nx, y: ny};
        d.el.style.translate = nx + 'px ' + ny + 'px';
      }
      return;
    }
    if (!d) {
      hover = hit(e.clientX, e.clientY);
      ed.style.cursor = hover ? 'move' : 'default';
      return;
    }
    var cr = compRect();
    var p = project();
    if (!cr || !p) return;
    var k = (player.iframeElement.getBoundingClientRect().width || 1) / p.width;
    var hpx = p.height * k;
    var dx = (e.clientX - d.x0) / k, dy = (e.clientY - d.y0) / k;
    if (!d.patch && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 3) return;
    var snap = 10 / k;
    var patch, v = false, hz = false;
    if (d.mode === 'resize') {
      var f = Math.hypot(e.clientX - d.cx, e.clientY - d.cy) / d.d0;
      // text grows by font size (scaling the layer would pull it toward the frame centre); captions by their own size
      patch = d.c.type === 'captions' ? {captionScale: +clamp((d.c.captionScale || 1) * f, 0.3, 4).toFixed(3)}
        : d.c.type === 'text' ? {fontSize: Math.round(clamp((d.c.fontSize || 64) * f, 12, 600))}
          : {scale: +clamp((d.c.scale == null ? 1 : d.c.scale) * f, 0.05, 8).toFixed(3)};
    } else {
      var x = Math.round((d.c.x || 0) + dx);
      if (Math.abs(x) < snap) { x = 0; v = true; }
      if (d.c.type === 'captions') {
        var y = clamp((d.c.captionY == null ? 0.7 : d.c.captionY) + (e.clientY - d.y0) / hpx, 0.04, 0.96);
        if (Math.abs(y - 0.5) < snap / p.height) { y = 0.5; hz = true; }
        patch = {x: x, captionY: +y.toFixed(4)};
      } else {
        var yy = Math.round((d.c.y || 0) + dy);
        if (Math.abs(yy) < snap) yy = 0;
        patch = {x: x, y: yy};
      }
    }
    d.patch = patch;
    gv.style.display = v ? 'block' : 'none';
    gh.style.display = hz ? 'block' : 'none';
    local = {id: d.id, patch: patch};
    pushLive();
  });
  var up = function () {
    var d = drag;
    drag = null;
    if (d && d.scene) {
      if (d.patch) sceneEdit(d.id, d.patch);
      return;
    }
    gv.style.display = gh.style.display = 'none';
    if (d && d.patch) {
      post({type: 'update', id: d.id, patch: d.patch});
      // the app's saved project replaces the local one; drop the override once it is sent
      setTimeout(function () { if (!drag) { local = null; pushLive(); } }, 600);
    }
  };
  ed.addEventListener('pointerup', up);
  ed.addEventListener('pointercancel', up);
  ed.addEventListener('pointerleave', function () { if (!drag) hover = null; });
  ed.addEventListener('dblclick', function (e) {
    if (scene) {
      var tid = sceneHit(e.clientX, e.clientY);
      var el = tid && sceneEl(tid);
      // retype an element that holds only text
      if (!el || el.children.length) return;
      var was = el.textContent;
      var sceneName = scene.name;
      el.contentEditable = 'true';
      el.focus();
      var sel = el.ownerDocument.getSelection();
      var range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      ed.style.pointerEvents = 'none';
      var done = function (save) {
        el.removeEventListener('keydown', onKeyText, true);
        el.removeEventListener('blur', onBlur);
        el.contentEditable = 'false';
        ed.style.pointerEvents = '';
        var next = el.textContent;
        if (!save) el.textContent = was;
        else if (next !== was) (sessionStorage.setItem('sf-scene-sel', tid), post({type: 'sceneEdit', scene: sceneName, id: tid, patch: {text: next}}));
      };
      var onKeyText = function (ev) {
        ev.stopPropagation();
        if (ev.key === 'Enter') (ev.preventDefault(), el.blur());
        if (ev.key === 'Escape') (ev.preventDefault(), el.removeEventListener('blur', onBlur), done(false));
      };
      var onBlur = function () { done(true); };
      el.addEventListener('keydown', onKeyText, true);
      el.addEventListener('blur', onBlur);
      return;
    }
    var id = hit(e.clientX, e.clientY);
    if (id && enterScene(id)) return;
    if (id) post({type: 'edit', id: id});
  });

  // ---------- element toolbar (scene mode): edit the selected element by hand ----------
  var bar = document.createElement('div');
  bar.id = 'scene-bar';
  bar.style.cssText = 'position:fixed;z-index:21;display:none;gap:4px;align-items:center;padding:5px;border-radius:10px;background:rgba(20,20,24,.94);border:1px solid rgba(255,255,255,.12);box-shadow:0 8px 24px rgba(0,0,0,.5);font:600 11px system-ui;color:#eee';
  bar.innerHTML =
    '<input type="color" data-k="color" title="Colour" style="width:24px;height:22px;border:0;padding:0;background:none">' +
    '<button data-k="smaller" title="Smaller">A−</button><button data-k="bigger" title="Bigger">A+</button>' +
    '<button data-k="bold" title="Bold / regular"><b>B</b></button>' +
    '<button data-k="fade" title="Opacity">◐</button>' +
    '<button data-k="reset" title="Back to where the scene put it">⟲</button>' +
    '<button data-k="hide" title="Hide this element">✕</button>';
  [].forEach.call(bar.querySelectorAll('button'), function (b) { b.style.cssText = 'min-width:24px;height:22px;border:0;border-radius:6px;background:rgba(255,255,255,.08);color:#eee;font:700 11px system-ui;cursor:pointer;padding:0 6px'; });
  document.body.appendChild(bar);
  bar.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  var toHex = function (c) {
    var m = String(c).match(/\d+(\.\d+)?/g);
    return m ? '#' + m.slice(0, 3).map(function (v) { return ('0' + Math.round(+v).toString(16)).slice(-2); }).join('') : '#ffffff';
  };
  var selStyle = function () {
    var el = scene && scene.sel && sceneEl(scene.sel);
    return el ? {el: el, cs: el.ownerDocument.defaultView.getComputedStyle(el)} : null;
  };
  var styleEdit = function (changes) {
    var s0 = selStyle();
    if (!s0) return;
    Object.keys(changes).forEach(function (k) { s0.el.style.setProperty(k, changes[k] === null ? '' : changes[k]); });
    sceneEdit(scene.sel, {style: changes});
  };
  bar.querySelector('[data-k=color]').addEventListener('change', function (e) { styleEdit({color: e.target.value}); });
  bar.addEventListener('click', function (e) {
    var k = e.target.closest('button') && e.target.closest('button').getAttribute('data-k');
    var s0 = selStyle();
    if (!k || !s0) return;
    var fs = parseFloat(s0.cs.fontSize) || 16;
    if (k === 'bigger' || k === 'smaller') {
      var n = Math.round(fs * (k === 'bigger' ? 1.1 : 1 / 1.1));
      s0.el.style.fontSize = n + 'px';
      sceneEdit(scene.sel, {fontSize: n});
    }
    if (k === 'bold') styleEdit({'font-weight': +s0.cs.fontWeight >= 600 ? '400' : '800'});
    if (k === 'fade') {
      var op = parseFloat(s0.el.style.opacity || '1');
      styleEdit({opacity: String(op > 0.75 ? 0.6 : op > 0.45 ? 0.3 : 1)});
    }
    if (k === 'reset') {
      s0.el.style.translate = '';
      sceneEdit(scene.sel, {x: 0, y: 0});
    }
    if (k === 'hide') {
      styleEdit({visibility: 'hidden'});
      scene.sel = null;
    }
  });
  function placeBar() {
    var s0 = selStyle();
    var r = s0 && rectOf(s0.el);
    if (!scene || !r || drag) return (bar.style.display = 'none');
    bar.style.display = 'flex';
    bar.style.left = Math.max(6, Math.min(innerWidth - bar.offsetWidth - 6, r.left)) + 'px';
    bar.style.top = (r.top > 44 ? r.top - 36 : Math.min(innerHeight - 40, r.top + r.height + 8)) + 'px';
    var hex = toHex(s0.cs.color);
    var input = bar.querySelector('[data-k=color]');
    if (document.activeElement !== input && input.value !== hex) input.value = hex;
  }
  (function barLoop() {
    placeBar();
    requestAnimationFrame(barLoop);
  })();

  // ---------- agent cursors on the stage ----------
  // One big cursor per agent, shown only while it acts: it glides to the clip (or scene) it is changing, clicks,
  // and fades out. Agents working at the same time each get their own. No idle cursors.
  var cursorLayer = document.createElement('div');
  cursorLayer.style.cssText = 'position:fixed;inset:0;z-index:15;pointer-events:none;overflow:hidden';
  document.body.appendChild(cursorLayer);
  var cursorStyle = document.createElement('style');
  cursorStyle.textContent = '.sfc{position:absolute;left:0;top:0;transition:transform .85s cubic-bezier(.65,0,.35,1),opacity .35s;will-change:transform}' +
    '.sfc svg{display:block;width:34px;height:42px;filter:drop-shadow(0 3px 6px rgba(0,0,0,.55)) drop-shadow(0 0 10px var(--c))}' +
    '.sfc .lab{position:absolute;left:26px;top:30px;white-space:nowrap;padding:4px 10px;border-radius:10px 10px 10px 3px;background:var(--c);color:#111;font:700 12px system-ui;box-shadow:0 4px 14px rgba(0,0,0,.45)}' +
    '.sfc .rip{position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;border:3px solid var(--c);opacity:0}' +
    '.sfc.click .rip{animation:sfrip .6s ease-out}' +
    '.sfc.click svg{animation:sfpress .25s ease}' +
    '.sfbox{position:fixed;border:2.5px solid var(--c);border-radius:6px;box-shadow:0 0 0 4px color-mix(in srgb,var(--c) 25%,transparent),0 0 24px var(--c);opacity:0;transition:opacity .3s}' +
    '@keyframes sfrip{0%{opacity:.9;transform:scale(.3)}100%{opacity:0;transform:scale(2.6)}}' +
    '@keyframes sfpress{50%{transform:scale(.82)}}';
  document.head.appendChild(cursorStyle);
  var VERB = {move: 'moving', trim: 'trimming', split: 'splitting', add: 'adding', delete: 'removing', update: 'editing'};
  var cursors = {}; // agentId -> {el, box, timer, x, y}
  var shown = {};
  function showGesture(g) {
    if (shown[g.id]) return;
    shown[g.id] = 1;
    var r = boxOf(g.clipId);
    var cr = compRect();
    if (!cr) return;
    // where the hand goes: the clip's box on screen; a clip not on screen at this frame gets the stage centre
    var view = player.getBoundingClientRect();
    var tx = r ? r.left + r.width / 2 : view.left + view.width / 2;
    var ty = r ? r.top + Math.min(r.height / 2, 80) : view.top + view.height / 2;
    var c = cursors[g.agentId];
    if (!c) {
      var el = document.createElement('div');
      el.className = 'sfc';
      el.innerHTML = '<div class="rip"></div><svg viewBox="0 0 18 22"><path d="M1 1 L1 17 L5.5 13 L8.5 20.5 L11.5 19.2 L8.6 12 L15 12 Z" fill="var(--c)" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="lab"></span>';
      var box = document.createElement('div');
      box.className = 'sfbox';
      cursorLayer.appendChild(box);
      cursorLayer.appendChild(el);
      // arrive from the nearest edge, not from nowhere
      var sx = tx < innerWidth / 2 ? -40 : innerWidth + 40, sy = ty;
      el.style.transition = 'none';
      el.style.transform = 'translate(' + sx + 'px,' + sy + 'px)';
      el.offsetWidth;
      el.style.transition = '';
      c = cursors[g.agentId] = {el: el, box: box, timer: 0};
    }
    c.el.style.setProperty('--c', g.color || '#7c5cff');
    c.box.style.setProperty('--c', g.color || '#7c5cff');
    var lab = c.el.querySelector('.lab');
    lab.textContent = g.name + ' · ' + (VERB[g.kind] || 'editing');
    // near the right edge the label goes on the left of the hand
    lab.style.left = tx > innerWidth - 170 ? 'auto' : '26px';
    lab.style.right = tx > innerWidth - 170 ? '6px' : 'auto';
    c.el.style.opacity = '1';
    c.el.style.transform = 'translate(' + tx + 'px,' + ty + 'px)';
    c.el.classList.remove('click');
    clearTimeout(c.timer);
    c.box.style.opacity = '0';
    // the click lands when the hand arrives; the clip it touched lights up
    c.timer = setTimeout(function () {
      c.el.classList.add('click');
      if (r) {
        c.box.style.left = r.left + 'px';
        c.box.style.top = r.top + 'px';
        c.box.style.width = r.width + 'px';
        c.box.style.height = r.height + 'px';
        c.box.style.opacity = '1';
      }
      c.timer = setTimeout(function () {
        c.el.style.opacity = '0';
        c.box.style.opacity = '0';
        c.timer = setTimeout(function () {
          c.el.remove();
          c.box.remove();
          delete cursors[g.agentId];
        }, 400);
      }, 1700);
    }, 850);
  }
  window.addEventListener('message', function (e) {
    var m = e.data;
    if (m && m.source === 'vs-app' && m.type === 'gestures') (m.list || []).forEach(showGesture);
  });

  // for tests and debugging
  window.__sfHost = {hit: function (x, y) { return hit(x, y); }, sceneHit: function (x, y) { return sceneHit(x, y); }, enterScene: enterScene, leaveScene: leaveScene, state: function () { return {scene: scene, selected: selected, frame: frame}; }};
  post({type: 'ready'});
})();
