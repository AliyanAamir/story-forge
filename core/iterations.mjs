// The clock of one job. A whole video is done in five to ten minutes: a short preparation, then a fixed number of
// iterations, one after another, each with its own limit. Iteration 1 makes the whole cut; every later one critiques
// it and fixes what matters most. Time a step saves goes to the next one, never on top of the total. When an
// iteration runs out of time its unfinished steps are stopped, what they made is kept, and the next iteration starts
// by itself. After the last one the job has to finish, so a run always ends, and it ends inside JOB_MS.
const s = 1000;
export const JOB_MS = 10 * 60 * s; // everything together: preparation, iterations, the report and the final check
export const PREP_MS = 90 * s; // understand the goal, write the story, hand over
export const ITERATION_MS = [200 * s, 165 * s, 45 * s]; // make the whole cut; critique and fix; last touches
export const CRITIQUE_MS = 95 * s; // render, measure and judge a reel: a critique only starts when this much time is left
export const MAX_ITERATIONS = ITERATION_MS.length;
export const SETTLE_MS = 4 * s; // a stopped step gets this long to hand back what it has
export const GRACE_MS = 14 * s; // after the last iteration: time to write the report
export const FINAL_CHECK_MS = 50 * s; // the Slop Killer's pass over the finished video
export const ASK_MS = 90 * s; // a question to the user during a job waits this long, then the agent decides

const ASLEEP_MS = 15 * s; // the clock looks at the time every second: a hole this long means the computer slept

const share = (ms, n) => (Array.isArray(ms) ? ms[Math.min(n, ms.length) - 1] : ms);
const mmss = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

const TIME_UP = Symbol('time up');

export class Iterations {
  // ms: one limit for every iteration, or a limit for each. prep: start with a preparation slot (number 0); true or its limit
  constructor({max = MAX_ITERATIONS, ms = ITERATION_MS, settle = SETTLE_MS, prep = false, onStart, onTimeUp, onOver, onClock} = {}) {
    Object.assign(this, {max, ms, settle, onStart, onTimeUp, onOver, onClock});
    this.n = prep ? 0 : 1;
    this.over = false;
    this.paused = 0;
    this.told = new Map(); // agent id -> the iteration it last heard about
    this.stop = new AbortController();
    this.left = !prep ? share(ms, 1) : prep === true ? (Array.isArray(ms) ? PREP_MS : ms) : prep;
    this.run();
  }

  // aborts when the current iteration runs out of time
  get signal() {
    return this.stop.signal;
  }

  get last() {
    return this.n >= this.max;
  }

  run() {
    clearTimeout(this.timer);
    if (this.over || this.closed || this.paused) return;
    this.since = this.seen = Date.now();
    this.timer = setTimeout(() => this.look() || this.timeUp(), this.left);
    this.beat ??= setInterval(() => this.look(), 1000).unref();
    this.onClock?.(this.face());
  }

  // Time the computer spent asleep (a closed lid) is not working time: it is given back and the clock goes on from
  // where it stood. True when that happened.
  look() {
    const now = Date.now(), hole = now - this.seen;
    this.seen = now;
    if (hole < ASLEEP_MS || this.paused || this.over || this.closed) return false;
    this.since += hole;
    this.left = this.remaining();
    this.run();
    return true;
  }

  remaining() {
    if (this.over) return 0;
    return Math.max(0, this.paused ? this.left : this.left - (Date.now() - this.since));
  }

  // what the app shows: which iteration, how long it has, and whether the clock is standing still for the user
  face() {
    const left = this.remaining();
    return {n: this.n, max: this.max, label: this.label(), left, of: this.left > left ? this.left : left, endsAt: this.paused ? null : Date.now() + left, paused: !!this.paused};
  }

  // waiting for the user is not working time
  pause() {
    if (!this.paused) this.left = this.remaining();
    this.paused++;
    clearTimeout(this.timer);
    this.onClock?.(this.face());
  }

  resume() {
    if (this.paused && !--this.paused) this.run();
  }

  // how long the next iteration would have if this one ended now; 0 when there is none
  ahead() {
    return this.over || this.last ? 0 : share(this.ms, this.n + 1) + this.remaining();
  }

  // the work of this iteration is done: the next one starts with its own time plus what this one saved.
  // False when there is none left.
  next() {
    if (this.over || this.last) return false;
    const saved = this.remaining();
    this.n++;
    this.left = share(this.ms, this.n) + saved;
    this.run();
    this.onStart?.(this.n);
    return true;
  }

  timeUp() {
    const ended = this.n, stop = this.stop;
    if (this.last) (this.over = true), clearInterval(this.beat);
    else this.stop = new AbortController();
    this.onTimeUp?.(ended);
    stop.abort();
    if (this.over) this.onOver?.();
    else this.next();
  }

  // A step's result, or TIME_UP shortly after its iteration ended, also when the step itself never returns.
  async race(promise) {
    const {signal} = this;
    let timer, onAbort;
    const limit = new Promise((res) => {
      const check = () => (this.paused && !this.closed ? (timer = setTimeout(check, 1000)) : res(TIME_UP));
      onAbort = () => (timer = setTimeout(check, this.settle));
      signal.aborted ? onAbort() : signal.addEventListener('abort', onAbort, {once: true});
    });
    promise.catch(() => {});
    try {
      return await Promise.race([promise, limit]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
  static TIME_UP = TIME_UP;

  label() {
    return this.n ? `Iteration ${this.n} of ${this.max}` : 'Preparation';
  }

  // what an agent reads with each tool result: the time left, and once per iteration what it is for
  note(agentId) {
    if (this.over) return OVER;
    const line = `[${this.label()}: ${mmss(this.remaining())} left]`;
    if (this.told.get(agentId) === this.n) return line;
    this.told.set(agentId, this.n);
    if (this.n <= 1) return line;
    return `${line} A new iteration has started. Keep everything that is done and do not start over: first finish what is still missing, then the most important fixes that fit in the time.${this.last ? ' This is the last iteration: leave the cut complete.' : ''}`;
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.beat);
  }
}

export const OVER = 'All iterations are finished. The work so far is saved on the timeline. Call no more tools: write your final report now, and list honestly what is still open.';

const min = (ms) => `${+(ms / 60000).toFixed(1)} min`;
export const ITERATION_RULES = `The clock: the whole video is finished in five to ten minutes, in at most ${MAX_ITERATIONS} iterations, one after another. Iteration 1 has ${min(ITERATION_MS[0])}, iteration 2 ${min(ITERATION_MS[1])}, iteration 3 ${min(ITERATION_MS[2])}; time you save goes to the next one. Every tool result tells you which one you are in and the time left.
- Iteration 1 makes the whole cut, complete and watchable, start to end. Do not polish one part while another is missing.
- critique_render closes the current iteration and starts the next: critique, then carry out its most important fixes, the ones that fit in the time. Call it as soon as the cut is complete. When it passes, stop: write the report.
- Work side by side: steps that do not need each other go out as several tool calls in ONE message and run at the same time (build_plan with soundtrack, the Editor's cut with the graphics). One call per message makes the video wait for each of them.
- Decide once and move. Do not look at the same thing twice, do not re-plan a story that works, and give a step only the work that fits in the time left: a build takes one to two minutes however many scenes it has, a cut or an effects pass one to two, a critique about one.
- When an iteration runs out of time, the steps still running are stopped, what they finished is kept, and the next iteration starts by itself.
- After the last iteration you only write the report. These limits come before any other number of rounds you are told.`;
