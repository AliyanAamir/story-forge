// Word-timed captions for talking footage. Words carry frames relative to the captions clip.
import React from 'react';
import {AbsoluteFill, interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {useTheme} from './index';
import {font} from './fonts';

export type Word = {text: string; start: number; end: number};
export type CaptionStyle = 'pop' | 'karaoke' | 'boxed' | 'minimal' | 'stack';
const clean = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

// Pages of 1-3 words (up to 6 for karaoke/minimal), broken on pauses and sentence ends.
export const pagesOf = (words: Word[], max: number, fps: number) => {
  const pages: Word[][] = [];
  let cur: Word[] = [];
  for (const w of words) {
    const prev = cur[cur.length - 1];
    const gap = prev ? w.start - prev.end : 0;
    const chars = cur.reduce((n, x) => n + x.text.length + 1, 0);
    if (cur.length && (cur.length >= max || gap > fps * 0.3 || /[.!?,:;]$/.test(prev.text) || chars + w.text.length > max * 7)) (pages.push(cur), (cur = []));
    cur.push(w);
  }
  if (cur.length) pages.push(cur);
  return pages;
};

// color: the words' colour; accent: the spoken / highlighted word; bg: a box behind the line ('' or 'none' = no box); stroke: false drops the outline
export const Captions: React.FC<{words: Word[]; captionStyle?: CaptionStyle; highlight?: string[]; y?: number; size?: number; scale?: number; color?: string; accent?: string; bg?: string; stroke?: boolean; family?: string; boxId?: string}> = ({words, captionStyle = 'pop', highlight = [], y = 0.7, size, scale = 1, color, accent, bg, stroke = true, family, boxId}) => {
  const theme = useTheme();
  const t = {...theme, accent: accent || theme.accent, accent2: accent || theme.accent2};
  const ink = color || '#fff';
  const f = useCurrentFrame();
  const {fps, width} = useVideoConfig();
  const marks = new Set(highlight.map(clean));
  const max = captionStyle === 'karaoke' || captionStyle === 'minimal' ? 6 : captionStyle === 'stack' ? 2 : 3;
  const pages = pagesOf(words, max, fps);
  // a page stays up until the next one starts (or 0.4s after its last word)
  const i = pages.findIndex((p, k) => f >= p[0].start - 2 && f < (pages[k + 1]?.[0].start ?? p[p.length - 1].end + fps * 0.4) - 2);
  if (i < 0) return null;
  const page = pages[i];
  const since = f - (page[0].start - 2);
  const enter = spring({frame: since, fps, config: {damping: 13, stiffness: 220, mass: 0.5}});
  const fs = Math.round((size ?? width * (captionStyle === 'minimal' ? 0.052 : captionStyle === 'karaoke' ? 0.06 : captionStyle === 'stack' ? 0.1 : 0.082)) * (scale || 1));
  const box = bg && bg !== 'none' ? bg : undefined;
  const outline = `${Math.max(3, fs * 0.075)}px`;
  const word = (w: Word, k: number) => {
    const active = f >= w.start - 1 && f < w.end + 1;
    const said = f >= w.start - 1;
    const isMark = marks.has(clean(w.text));
    const pop = spring({frame: f - w.start + 1, fps, config: {damping: 10, stiffness: 300, mass: 0.4}});
    const base: React.CSSProperties = {display: 'inline-block', margin: `0 ${fs * 0.07}px`, whiteSpace: 'pre'};
    if (captionStyle === 'boxed') return (
      <span key={k} style={{...base, padding: `0 ${fs * 0.18}px`, borderRadius: fs * 0.18, background: active ? (isMark ? t.accent2 : t.accent) : 'transparent', color: ink, transform: `scale(${active ? 1 + 0.06 * pop : 1})`, opacity: said ? 1 : 0.0}}>{w.text}</span>
    );
    if (captionStyle === 'karaoke' || captionStyle === 'minimal') return (
      <span key={k} style={{...base, color: isMark && said ? t.accent : ink, opacity: active ? 1 : said ? 0.92 : 0.45}}>{w.text}</span>
    );
    // pop / stack: each word lands as it is said; the spoken word is accent-coloured and lifts
    return (
      <span key={k} style={{...base, color: active || isMark ? (isMark ? t.accent2 : t.accent) : ink, opacity: said ? 1 : 0, transform: `translateY(${said ? (1 - pop) * fs * 0.25 : fs * 0.25}px) scale(${active ? 1.06 + 0.06 * (1 - pop) : 1})`}}>{w.text}</span>
    );
  };
  const upper = captionStyle === 'pop' || captionStyle === 'stack';
  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      <div data-clip-box={boxId} style={{position: 'absolute', left: '7%', right: '7%', top: `${y * 100}%`, ...(box && {left: '50%', right: 'auto', width: 'max-content', maxWidth: '86%', background: box, padding: `${fs * 0.12}px ${fs * 0.32}px`, borderRadius: fs * 0.22}), transform: `${box ? 'translateX(-50%) ' : ''}translateY(-50%) scale(${captionStyle === 'minimal' ? 1 : interpolate(enter, [0, 1], [0.86, 1])})`, opacity: Math.min(1, enter * 2), textAlign: 'center',
        fontFamily: family ? font(family) : captionStyle === 'minimal' || captionStyle === 'karaoke' ? t.sans : t.display, fontWeight: captionStyle === 'minimal' ? 600 : 900, fontSize: fs, lineHeight: captionStyle === 'stack' ? 0.95 : 1.12,
        letterSpacing: upper ? '-0.01em' : '-0.005em', textTransform: upper ? 'uppercase' : undefined,
        WebkitTextStroke: !stroke || box || captionStyle === 'minimal' || captionStyle === 'boxed' ? undefined : `${outline} #000`, paintOrder: 'stroke fill',
        textShadow: !stroke || box ? 'none' : captionStyle === 'minimal' ? '0 2px 18px rgba(0,0,0,.65)' : `0 ${fs * 0.06}px ${fs * 0.22}px rgba(0,0,0,.55)`}}>
        {captionStyle === 'stack' ? page.map((w, k) => <div key={k}>{word(w, k)}</div>) : page.map((w, k) => <React.Fragment key={k}>{k > 0 && ' '}{word(w, k)}</React.Fragment>)}
      </div>
    </AbsoluteFill>
  );
};
