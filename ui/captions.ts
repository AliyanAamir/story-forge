// Editing word-timed captions by line: words are grouped into short lines (broken on pauses and sentence ends),
// a line is edited as plain text, and the new words take over the old line's timing.
export type Word = {text: string; start: number; end: number};
export type Line = {from: number; to: number; start: number; end: number; text: string};

export function linesOf(words: Word[], fps: number, max = 7): Line[] {
  const out: Line[] = [];
  let from = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = words[i + 1];
    const brk = !next || i - from + 1 >= max || /[.!?]$/.test(w.text) || next.start - w.end > fps * 0.35;
    if (brk) {
      const part = words.slice(from, i + 1);
      out.push({from, to: i + 1, start: part[0].start, end: part[part.length - 1].end, text: part.map((x) => x.text).join(' ')});
      from = i + 1;
    }
  }
  return out;
}

// the line on screen at a frame (frames from the captions clip start), or the nearest one
export function lineAt(lines: Line[], f: number) {
  return lines.find((l) => f >= l.start && f < l.end) ?? lines.find((l) => l.start > f) ?? lines[lines.length - 1];
}

// Replace one line's words with new text. Same word count: each word keeps its timing. Otherwise the line's
// time is shared out by word length. Empty text removes the line.
export function replaceLine(words: Word[], line: Line, text: string): Word[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  const old = words.slice(line.from, line.to);
  let fresh: Word[];
  if (tokens.length === old.length) fresh = old.map((w, i) => ({...w, text: tokens[i]}));
  else {
    const total = tokens.reduce((n, t) => n + t.length + 1, 0);
    const span = Math.max(tokens.length, line.end - line.start);
    let at = line.start;
    fresh = tokens.map((t, i) => {
      const len = i === tokens.length - 1 ? line.end - at : Math.max(1, Math.round((span * (t.length + 1)) / total));
      const w = {text: t, start: at, end: Math.min(line.end, at + len)};
      at = w.end;
      return w;
    });
  }
  return [...words.slice(0, line.from), ...fresh, ...words.slice(line.to)];
}
