// Fix the words inside a captions clip without re-transcribing: replace a word or phrase (the new words take over
// its timing), and stretch words too short to read. Frames are relative to the captions clip start.
const clean = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

// replacements: [{find, replace, near?: frame (relative), all?: boolean}]; minFrames: shortest a word may show
export function editCaptionWords(words, {replacements = [], minFrames = 0} = {}) {
  let out = words.map((w) => ({...w}));
  const changed = [];
  const missing = [];
  for (const r of replacements) {
    const find = String(r.find ?? '').trim().split(/\s+/).map(clean).filter(Boolean);
    const repl = String(r.replace ?? '').trim().split(/\s+/).filter(Boolean);
    if (!find.length) continue;
    const hits = [];
    for (let i = 0; i + find.length <= out.length; i++) if (find.every((f, k) => clean(out[i + k].text) === f)) hits.push(i);
    if (!hits.length) {
      missing.push(r.find);
      continue;
    }
    // one hit unless all: the one nearest the given time, else the first
    const pick = r.all ? hits : [r.near === undefined ? hits[0] : hits.reduce((a, b) => (Math.abs(out[b].start - r.near) < Math.abs(out[a].start - r.near) ? b : a))];
    // replace from the last hit back so earlier indexes stay valid
    for (const i of [...pick].sort((a, b) => b - a)) {
      const old = out.slice(i, i + find.length);
      const start = old[0].start, end = old[old.length - 1].end;
      let fresh;
      if (repl.length === old.length) fresh = old.map((w, k) => ({...w, text: repl[k]}));
      else {
        const total = repl.reduce((n, t) => n + t.length + 1, 0) || 1;
        const span = Math.max(repl.length, end - start);
        let at = start;
        fresh = repl.map((t, k) => {
          const len = k === repl.length - 1 ? Math.max(1, end - at) : Math.max(1, Math.round((span * (t.length + 1)) / total));
          const w = {text: t, start: at, end: Math.max(at + 1, Math.min(end, at + len))};
          at = w.end;
          return w;
        });
      }
      out = [...out.slice(0, i), ...fresh, ...out.slice(i + find.length)];
      changed.push({from: old.map((w) => w.text).join(' '), to: repl.join(' ') || '(removed)', at: start});
    }
  }
  // words shorter than minFrames borrow time from the gap after them (never overlapping the next word)
  let stretched = 0;
  if (minFrames > 0) {
    out = out.map((w, i) => {
      if (w.end - w.start >= minFrames) return w;
      const limit = out[i + 1]?.start ?? w.start + minFrames;
      const end = Math.max(w.end, Math.min(w.start + minFrames, limit));
      if (end > w.end) stretched++;
      return {...w, end};
    });
  }
  return {words: out, changed, missing, stretched};
}
