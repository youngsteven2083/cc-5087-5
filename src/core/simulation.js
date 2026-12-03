import { getVisibleNotes, hitTest } from './chart.js';

const EPS = 1e-9;

export class Simulation {
  constructor(chart, inputs, options = {}) {
    this.chart = chart;
    this.inputs = inputs.slice().sort((a, b) => a.time - b.time || a.seq - b.seq);
    this.dt = options.dt ?? 1 / 60;
    this.timingWindow = options.timingWindow ?? 0.18;
    this.tolerancePx = options.tolerancePx ?? 14;
    this.snapshotEvery = options.snapshotEvery ?? 0.5;
    this.refLane = chart.laneById.get(options.refLaneId ?? chart.lanes[0].id) ?? chart.lanes[0];

    const height = options.height ?? 600;
    this.judgeY = options.judgeY ?? 0.85;
    this.view = {
      height,
      judgeY: this.judgeY,
      viewMiles: options.viewMiles ?? 4,
      viewMileage: this.refLane.timeline.mileageAt(0),
    };
    this.audioTime = 0;
    this.clockRate = 1;
    this.nextInput = 0;
    this.nextSnapshot = 0;
    this.results = new Map(chart.notes.map((n) => [n.id, {
      noteId: n.id,
      laneId: n.laneId,
      time: n.time,
      status: 'pending',
      timeError: null,
      yError: null,
      judgedAt: null,
      visibleAtJudgement: null,
    }]));
    this.clicks = [];
    this.visibilityLog = [];
    this.finished = false;
    this.duration = Math.max(...chart.lanes.map((l) => l.timeline.duration));
  }

  setInputs(inputs) {
    this.inputs = inputs.slice().sort((a, b) => a.time - b.time || a.seq - b.seq);
    this.nextInput = 0;
  }

  applyInput(input) {
    if (input.type === 'rate') {
      this.clockRate = input.rate;
      return;
    }
    if (input.type === 'view') {
      this.view.viewMiles = input.viewMiles;
      return;
    }
    if (input.type !== 'click') return;

    const hit = hitTest(this.chart, this.audioTime, input.laneId, input.y, this.view, {
      tolerancePx: this.tolerancePx,
      timingWindow: this.timingWindow,
    });
    const visibleIds = new Set(
      getVisibleNotes(this.chart, this.audioTime, this.view).map((v) => v.note.id),
    );
    let target = hit.target;
    if (target && this.results.get(target.note.id).status !== 'pending') target = null;
    if (target) {
      const r = this.results.get(target.note.id);
      const absError = Math.abs(target.note.time - this.audioTime);
      r.status = absError <= this.timingWindow / 2 ? 'perfect' : 'good';
      r.timeError = target.note.time - this.audioTime;
      r.yError = target.y - input.y;
      r.judgedAt = this.audioTime;
      r.visibleAtJudgement = visibleIds.has(target.note.id);
    }
    this.clicks.push({
      time: this.audioTime,
      laneId: input.laneId,
      y: input.y,
      targetId: target ? target.note.id : null,
      candidateIds: hit.candidates.map((c) => c.note.id),
    });
  }

  recordSnapshot() {
    const visible = getVisibleNotes(this.chart, this.audioTime, this.view);
    const beat = this.chart.beatGrid ? this.chart.beatGrid.beatAtTime(this.audioTime) : null;
    this.visibilityLog.push({
      time: this.audioTime,
      viewMiles: this.view.viewMiles,
      count: visible.length,
      ids: visible.map((v) => v.note.id),
      beatIndex: beat ? beat.index : null,
      beatRef: beat ? beat.beatRef : null,
    });
  }

  markMisses() {
    for (const note of this.chart.notes) {
      const r = this.results.get(note.id);
      if (r.status === 'pending' && this.audioTime > note.time + this.timingWindow + EPS) {
        r.status = 'miss';
      }
    }
  }

  advanceFrame() {
    while (this.nextInput < this.inputs.length
      && this.inputs[this.nextInput].time <= this.audioTime + EPS) {
      this.applyInput(this.inputs[this.nextInput]);
      this.nextInput += 1;
    }
    this.view.viewMileage = this.refLane.timeline.mileageAt(this.audioTime);
    this.markMisses();
    while (this.nextSnapshot <= this.audioTime + EPS) {
      this.recordSnapshot();
      this.nextSnapshot += this.snapshotEvery;
    }
  }

  step() {
    if (this.finished) return false;
    this.audioTime += this.dt * this.clockRate;
    if (this.audioTime >= this.duration) {
      this.audioTime = this.duration;
    }

    this.advanceFrame();

    if (this.audioTime >= this.duration - EPS) {
      for (const note of this.chart.notes) {
        const r = this.results.get(note.id);
        if (r.status === 'pending') r.status = 'miss';
      }
      this.finished = true;
    }
    return !this.finished;
  }

  run() {
    while (this.step()) { /* fixed-step replay */ }
    return this.report();
  }

  report() {
    const noteResults = [...this.results.values()];
    const judgements = { perfect: 0, good: 0, miss: 0 };
    for (const r of noteResults) judgements[r.status] += 1;
    const visibleAtEnd = getVisibleNotes(this.chart, this.audioTime, this.view);
    return {
      chartId: this.chart.id,
      duration: this.duration,
      inputCount: this.inputs.length,
      clockRate: this.clockRate,
      finalViewMiles: this.view.viewMiles,
      judgements,
      noteResults,
      clicks: this.clicks,
      visibilityLog: this.visibilityLog,
      finalVisibleCount: visibleAtEnd.length,
      totalNotes: noteResults.length,
      judgedVisible: noteResults.filter((r) => r.visibleAtJudgement === true).length,
      judgedHidden: noteResults.filter((r) => r.visibleAtJudgement === false).length,
    };
  }
}

export function runSimulation(chart, inputs, options = {}) {
  return new Simulation(chart, inputs, options).run();
}
