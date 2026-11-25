// Silence finding on the cached waveform peaks (core/project.mjs: PEAKS_PER_SEC values per second of source, 0-1).
export const PEAKS_PER_SEC = 50;

// Quiet stretches inside [from, from+seconds) of the source, in seconds relative to `from`.
// threshold: peak level below which it counts as silence; minSec: shortest gap worth cutting; pad: speech kept on each side.
export function silentRanges(peaks, {from = 0, seconds, threshold = 0.04, minSec = 0.4, pad = 0.08} = {}) {
  const a = Math.floor(from * PEAKS_PER_SEC);
  const b = Math.min(peaks.length, Math.ceil((from + (seconds ?? peaks.length / PEAKS_PER_SEC)) * PEAKS_PER_SEC));
  const out = [];
  let run = -1;
  for (let i = a; i <= b; i++) {
    const quiet = i < b && peaks[i] < threshold;
    if (quiet && run < 0) run = i;
    if (!quiet && run >= 0) {
      const s = (run - a) / PEAKS_PER_SEC + (run > a ? pad : 0);
      const e = (i - a) / PEAKS_PER_SEC - (i < b ? pad : 0);
      if (e - s >= minSec - 2 * pad && e > s) out.push([s, e]);
      run = -1;
    }
  }
  return out;
}
