// A small job queue: work is added to named lanes, each lane runs up to its own limit at once, in order.
// Exports, imports, cutouts and agent runs go through it, so a batch of them can be fired off and runs safely.
import {EventEmitter} from 'node:events';

const KEEP = 40; // finished jobs kept for the list

export class JobQueue extends EventEmitter {
  constructor(limits = {}) {
    super();
    this.limits = limits;
    this.jobs = [];
    this.seq = 0;
    this.timer = null;
  }

  // run(job) does the work; cancel() stops it while running. Resolves or rejects with the job's own result.
  add({lane = 'default', kind = lane, label = kind, run, cancel}) {
    const job = {id: `j${++this.seq}`, lane, kind, label, status: 'queued', progress: 0, createdAt: Date.now(), run, cancel};
    const done = new Promise((resolve, reject) => Object.assign(job, {resolve, reject}));
    job.setProgress = (p) => {
      const v = Math.max(0, Math.min(1, Number(p) || 0));
      if (Math.abs(v - job.progress) < 0.01 && v < 1) return;
      job.progress = v;
      this.changed();
    };
    this.jobs.push(job);
    this.changed(true);
    this.pump();
    return done;
  }

  limit(lane) {
    return this.limits[lane] ?? 1;
  }

  pump() {
    for (const job of this.jobs) {
      if (job.status !== 'queued') continue;
      const running = this.jobs.filter((j) => j.lane === job.lane && j.status === 'running').length;
      if (running >= this.limit(job.lane)) continue;
      // keep each lane in order: an earlier queued job in the same lane goes first
      if (this.jobs.some((j) => j.lane === job.lane && j.status === 'queued' && j !== job && this.jobs.indexOf(j) < this.jobs.indexOf(job))) continue;
      this.start(job);
    }
  }

  async start(job) {
    job.status = 'running';
    job.startedAt = Date.now();
    this.changed(true);
    try {
      const r = await job.run(job);
      if (job.status === 'running') job.status = 'done';
      job.progress = 1;
      job.resolve(r);
    } catch (e) {
      if (job.status === 'running') job.status = job.cancelled ? 'cancelled' : 'error';
      job.error = String(e?.message ?? e);
      job.reject(e);
    } finally {
      job.endedAt = Date.now();
      this.trim();
      this.changed(true);
      this.pump();
    }
  }

  // queued: dropped at once; running: asked to stop through its cancel()
  cancel(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return false;
    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.endedAt = Date.now();
      job.reject(new Error('Cancelled before it started'));
      this.changed(true);
      this.pump();
      return true;
    }
    if (job.status === 'running' && job.cancel) {
      job.cancelled = true;
      job.cancel();
      return true;
    }
    return false;
  }

  cancelQueued(lane) {
    for (const j of this.jobs.filter((x) => x.status === 'queued' && (!lane || x.lane === lane))) this.cancel(j.id);
  }

  clearFinished() {
    this.jobs = this.jobs.filter((j) => j.status === 'queued' || j.status === 'running');
    this.changed(true);
  }

  trim() {
    const finished = this.jobs.filter((j) => j.status !== 'queued' && j.status !== 'running');
    for (const j of finished.slice(0, Math.max(0, finished.length - KEEP))) this.jobs.splice(this.jobs.indexOf(j), 1);
  }

  list() {
    return this.jobs.map(({id, lane, kind, label, status, progress, createdAt, startedAt, endedAt, error, cancel}) => ({id, lane, kind, label, status, progress, createdAt, startedAt, endedAt, error, cancellable: status === 'queued' || (status === 'running' && !!cancel)}));
  }

  // progress ticks are batched; status changes go out right away
  changed(now = false) {
    if (now) {
      clearTimeout(this.timer);
      this.timer = null;
      return this.emit('change', this.list());
    }
    this.timer ??= setTimeout(() => ((this.timer = null), this.emit('change', this.list())), 150);
  }
}
