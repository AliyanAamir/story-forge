// Music fitting: land the track's drop on the video's payoff, and end the music on a downbeat at the last frame.
// Everything here is pure (track facts in, a plan out), so the rules are tested without audio.
//   track: {duration, bpm, drops: [s], onsets: [s]}  (seconds in the track)
//   video: {seconds, payoff?: s}                      (seconds on the timeline)

// The bar grid: beats every 60/bpm, phased so a beat sits on the strongest drop (drops land on downbeats).
export function barGrid({bpm, drops = [], onsets = [], duration}) {
  if (!bpm) return {beat: null, downbeats: []};
  const beat = 60 / bpm;
  const anchor = drops[0] ?? onsets[0] ?? 0;
  const downbeats = [];
  for (let t = anchor - Math.floor(anchor / (beat * 4)) * beat * 4; t <= duration + 1e-6; t += beat * 4) downbeats.push(+t.toFixed(3));
  return {beat, downbeats};
}

// The plan: start_second (skip into the track), at_second (where it starts on the timeline), seconds (how long),
// fade_out, and the drop it aligned. endSnap = how far the video's end is from a downbeat (seconds; + means the
// video could run that much longer, - means trim it) when that is under half a bar: the editor can snap the cut.
export function fitPlan(track, video, {maxLateEntry = 0.3, maxLateSeconds = 4} = {}) {
  const {duration} = track;
  const len = video.seconds;
  const notes = [];
  let start = 0, at = 0, drop = null;
  if (video.payoff != null && track.drops?.length) {
    // every drop that fits; prefer one where the music is there from the start (skip into the track), and allow a
    // late entry only for a short intro gap (silence under the opening is worse than a later drop)
    const fits = [];
    for (const d of track.drops) {
      let s = d - video.payoff, a = 0;
      if (s < 0) (a = -s), (s = 0);
      if (a > Math.min(len * maxLateEntry, maxLateSeconds)) continue;
      if (s + (len - a) > duration) continue;
      fits.push({s, a, d});
    }
    fits.sort((x, y) => x.a - y.a || x.d - y.d);
    if (fits[0]) ({s: start, a: at, d: drop} = fits[0]);
    if (drop == null) notes.push('No drop of this track can land on the payoff and still last to the end: pick another track or shorten the video.');
  } else if (video.payoff != null) notes.push('No clear drop found in this track: the payoff will not get a lift from the music.');
  const play = Math.min(len - at, duration - start);
  if (play < len - at - 0.05) notes.push(`The track runs out ${(len - at - play).toFixed(1)}s before the end.`);
  const tEnd = start + play;
  const {beat, downbeats} = barGrid({...track});
  let fadeOut = 1.5, endSnap = null, endsOnBeat = false;
  if (beat) {
    const bar = beat * 4;
    const near = downbeats.reduce((b, d) => (Math.abs(d - tEnd) < Math.abs(b - tEnd) ? d : b), downbeats[0] ?? tEnd);
    const delta = near - tEnd;
    if (Math.abs(delta) <= 0.08) {
      // the last frame is on a downbeat: a short tail, a clean ending
      endsOnBeat = true;
      fadeOut = 0.25;
    } else {
      if (Math.abs(delta) <= bar / 2) endSnap = +delta.toFixed(3);
      // fade from the last downbeat before the end, so the music lets go on the bar line
      const last = [...downbeats].reverse().find((d) => d < tEnd - 0.05);
      fadeOut = last != null ? Math.min(2.5, Math.max(0.4, tEnd - last)) : 1.5;
    }
  }
  return {start_second: +start.toFixed(3), at_second: +at.toFixed(3), seconds: +play.toFixed(3), fade_out: +fadeOut.toFixed(2), drop, dropOnTimeline: drop == null ? null : +(at + (drop - start)).toFixed(3), endsOnBeat, endSnap, bpm: track.bpm ?? null, notes};
}

// Score one candidate for the shortlist (0-100) with the reasons, against a brief.
export function scoreTrack(track, video, {bpmMin, bpmMax, matchZ} = {}) {
  const plan = fitPlan(track, video);
  let score = 0;
  const why = [];
  if (track.duration >= video.seconds) (score += 25), why.push('long enough');
  else why.push(`too short by ${(video.seconds - track.duration).toFixed(0)}s`);
  if (video.payoff == null || plan.drop != null) (score += 25), why.push(plan.drop != null ? `drop lands on the payoff at ${plan.dropOnTimeline}s` : 'no payoff to land');
  else why.push('no drop fits the payoff');
  if (bpmMin && track.bpm) {
    const off = track.bpm < bpmMin ? bpmMin - track.bpm : track.bpm > (bpmMax ?? bpmMin) ? track.bpm - (bpmMax ?? bpmMin) : 0;
    const pts = Math.max(0, 20 - off);
    score += pts;
    why.push(off ? `${track.bpm} BPM (${off} off the brief)` : `${track.bpm} BPM, on brief`);
  } else score += 10;
  if (plan.endsOnBeat) (score += 10), why.push('ends on a downbeat');
  else if (plan.endSnap != null) (score += 5), why.push(`ends on a downbeat if the cut moves ${Math.round(plan.endSnap * 1000)}ms`);
  if (matchZ != null) {
    score += Math.max(0, Math.min(20, (matchZ - 1.5) * 10));
    why.push(`sounds like the brief (z ${matchZ})`);
  } else score += 10;
  return {score: Math.round(score), why, plan};
}
