import { buildSampleChart, buildDeterministicInputs, SIMULATION_OPTIONS, DEFAULT_VIEW } from '../sample-chart.js';
import { buildTimeline, EPS } from './timeline.js';
import {
  createChart,
  getVisibleNotes,
  getVisibleNotesReference,
  fullScanVisibleNotes,
  rebuildNoteMileages,
  getVisibilityStrategy,
} from './chart.js';
import { getChartVisibilityIndex } from './visibility-index.js';
import { QueryStats } from './interval-index.js';
import { buildVisibilityRecords } from './beat.js';
import { runSimulation, Simulation } from './simulation.js';
import {
  classifyNote,
  isNoteOccluded,
  mileageWindow,
  noteScreenY,
  occluderPixelRanges,
} from './view.js';

export const MEASURE_CONDITIONS = Object.freeze({
  chartId: 'occluded-fall-01',
  title: '遮挡下落 · 倒卷与停拍',
  height: DEFAULT_VIEW.height,
  judgeY: DEFAULT_VIEW.judgeY,
  viewMiles: DEFAULT_VIEW.viewMiles,
  refLaneId: SIMULATION_OPTIONS.refLaneId,
  timeStart: 0,
  timeEnd: 18,
  timeStep: 0.25,
  denseWindow: { start: 4.0, end: 8.0, step: 0.05, laneId: 'F', segmentRange: [4.2, 7.8], denseNoteCount: 13 },
  canonicalOcclusionTime: 4.8,
  overlapTime: 2.5,
  beatBpm: 120,
  warmup: 12,
  rounds: 120,
  hotpathBatches: 3,
  hotpathRoundsPerBatch: 60,
  scaleSizes: [64, 1000, 5000, 20000, 100000],
  scaleViews: 25,
  scaleRoundsDefault: 24,
  scaleRoundsLarge: 12,
  slowPlaybackRates: [1, 0.5],
  eps: EPS,
});

const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

function median(arr) {
  const a = [...arr].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function summarize(samples) {
  return {
    medianMs: Number(median(samples).toFixed(4)),
    meanMs: Number((samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(4)),
    minMs: Number(Math.min(...samples).toFixed(4)),
    maxMs: Number(Math.max(...samples).toFixed(4)),
  };
}

export function viewAtTime(chart, t, overrides = {}) {
  const lane = chart.laneById.get(overrides.refLaneId ?? MEASURE_CONDITIONS.refLaneId) ?? chart.lanes[0];
  return {
    height: overrides.height ?? MEASURE_CONDITIONS.height,
    judgeY: overrides.judgeY ?? MEASURE_CONDITIONS.judgeY,
    viewMiles: overrides.viewMiles ?? MEASURE_CONDITIONS.viewMiles,
    viewMileage: lane.timeline.mileageAt(t),
    time: t,
  };
}

export function timeGrid(t0, t1, step) {
  const out = [];
  for (let t = t0; t <= t1 + 1e-9; t += step) out.push(Number(t.toFixed(4)));
  return out;
}

// 旧热点的带计数版本：与 chart.getVisibleNotesReference 同构，
// 额外统计全谱过滤扫描、区间比较、遮挡检查等运算量。
export function referenceQueryInstrumented(chart, view, stats) {
  const result = [];
  const occRanges = occluderPixelRanges(chart.occluders, view.height);
  for (const lane of chart.lanes) {
    const mTop = view.viewMileage + view.judgeY * view.viewMiles;
    const mBottom = view.viewMileage - (1 - view.judgeY) * view.viewMiles;
    const intervals = lane.timeline.inverseMileageRange(mBottom, mTop);
    stats.inc('intervalComputations');
    const laneNotes = chart.notes.filter((n) => n.laneId === lane.id);
    stats.add('noteFilterScans', chart.notes.length);
    for (const note of laneNotes) {
      stats.inc('notesExamined');
      let inside = false;
      for (const [a, b] of intervals) {
        stats.inc('intervalComparisons');
        if (note.time >= a - EPS && note.time <= b + EPS) {
          inside = true;
          break;
        }
      }
      if (!inside) {
        stats.inc('clippedByTime');
        continue;
      }
      const y = noteScreenY(note, view);
      if (y < -EPS || y > view.height + EPS) {
        stats.inc('clippedByScreen');
        continue;
      }
      stats.inc('occluderChecks');
      if (isNoteOccluded(occRanges, note, y)) {
        stats.inc('clippedByOccluder');
        continue;
      }
      stats.inc('visibleNotes');
      result.push({ note, y });
    }
  }
  result.sort((a, b) => a.y - b.y || a.note.id.localeCompare(b.note.id));
  return result;
}

function runGridOnce(chart, views, strategy, stats) {
  const sigs = [];
  let totalVisible = 0;
  for (const view of views) {
    let items;
    if (strategy === 'reference') {
      items = referenceQueryInstrumented(chart, view, stats);
    } else {
      const res = getChartVisibilityIndex(chart).query(view, { strategy, stats });
      items = res.items;
    }
    const ids = items.map((v) => v.note.id).sort();
    sigs.push(ids.join('|'));
    totalVisible += ids.length;
  }
  return { sigs, totalVisible };
}

export function benchmarkStrategy(chart, views, strategy, { warmup = 8, rounds = 60 } = {}) {
  for (let i = 0; i < warmup; i++) {
    runGridOnce(chart, views, strategy, new QueryStats());
  }
  const samples = [];
  let lastStats = new QueryStats();
  let lastSigs = [];
  let lastTotal = 0;
  for (let r = 0; r < rounds; r++) {
    const stats = new QueryStats();
    const t0 = now();
    const run = runGridOnce(chart, views, strategy, stats);
    const dt = now() - t0;
    samples.push(dt);
    lastStats = stats;
    lastSigs = run.sigs;
    lastTotal = run.totalVisible;
  }
  const summary = summarize(samples);
  return {
    strategy,
    gridQueries: views.length,
    rounds,
    ...summary,
    medianUsPerQuery: Number((summary.medianMs * 1000 / views.length).toFixed(3)),
    totalVisibleAcrossGrid: lastTotal,
    opsPerGrid: lastStats.toJSON(),
    signatures: lastSigs,
  };
}

export function verifyGridParity(chart, views, strategies = ['segment', 'merged']) {
  const mismatches = [];
  for (const view of views) {
    const scanIds = fullScanVisibleNotes(chart, view).map((v) => v.note.id).sort();
    const refIds = getVisibleNotesReference(chart, view.time ?? 0, view).map((v) => v.note.id).sort();
    if (JSON.stringify(refIds) !== JSON.stringify(scanIds)) {
      mismatches.push({ time: view.time, kind: 'reference-vs-fullscan', refIds, scanIds });
    }
    for (const s of strategies) {
      const ids = getVisibleNotes(chart, view.time ?? 0, view, { strategy: s })
        .map((v) => v.note.id).sort();
      if (JSON.stringify(ids) !== JSON.stringify(scanIds)) {
        mismatches.push({ time: view.time, kind: `${s}-vs-fullscan`, strategy: s, ids, scanIds });
      }
    }
  }
  return { comparedViews: views.length, mismatchCount: mismatches.length, mismatches };
}

function mulberry32(a) {
  return function rnd() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 放大场景：保持“正向轨 + 倒卷/停拍轨 + 遮挡带 + 末尾远音符”的同构形状，
// 用确定性伪随机放大音符规模。highSpeed 时整体提高里程速度（高速谱）。
export function buildScaledChart({ noteCount = 1000, seed = 1, highSpeed = false } = {}) {
  const rnd = mulberry32(seed);
  const duration = 24;
  const k = highSpeed ? 2 : 1;
  const F = buildTimeline([
    { t0: 0, t1: 6, speed: 1 * k },
    { t0: 6, t1: 12, speed: 1.4 * k },
    { t0: 12, t1: 18, speed: 0.9 * k },
    { t0: 18, t1: 24, speed: 1.2 * k },
  ]);
  const Z = buildTimeline([
    { t0: 0, t1: 5, speed: 1 * k },
    { t0: 5, t1: 10, speed: -1 * k },
    { t0: 10, t1: 14, speed: 1 * k },
    { t0: 14, t1: 17, speed: 0 },
    { t0: 17, t1: 24, speed: 1 * k },
  ]);
  const lanes = [
    { id: 'F', label: '放大正向轨', timeline: F },
    { id: 'Z', label: '放大倒卷轨', timeline: Z },
  ];
  const notes = [];
  const perLane = Math.floor(noteCount / 2);
  let idc = 0;
  for (const laneId of ['F', 'Z']) {
    for (let i = 0; i < perLane; i++) {
      const t = i % 5 === 0 ? 5 + rnd() * 5 : rnd() * duration;
      notes.push({ id: `${laneId}-n${idc++}`, laneId, time: Number(t.toFixed(4)) });
    }
  }
  notes.push({ id: 'F-far-last', laneId: 'F', time: duration });
  notes.push({ id: 'Z-far-last', laneId: 'Z', time: duration });
  return createChart({
    id: `scaled-${noteCount}-${highSpeed ? 'high' : 'std'}-${seed}`,
    title: '放大遮挡场景',
    lanes,
    notes,
    occluders: [{ id: 'blind-band', yTop: 0.36, yBottom: 0.5 }],
    beat: { bpm: MEASURE_CONDITIONS.beatBpm, beatsPerBar: 4 },
  });
}

export function benchmarkDenseRangeLookup(chart, { batches = 7, iters = 5000, warmup = 200 } = {}) {
  const sortedF = getChartVisibilityIndex(chart).lanes.get('F').notes;
  const oldLookup = () => chart.notes.filter(
    (n) => n.laneId === 'F' && n.time >= 4.2 - EPS && n.time <= 7.8 + EPS,
  ).length;
  const indexedLookup = () => {
    const ranges = [{ a: 4.2, b: 7.8 }];
    // 与索引相同的二分路径（直接调用以单独测量密集段查找）。
    let lo = 0;
    let hi = sortedF.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sortedF[mid].time < 4.2 - 1e-7) lo = mid + 1; else hi = mid;
    }
    let lo2 = 0;
    let hi2 = sortedF.length;
    while (lo2 < hi2) {
      const mid = (lo2 + hi2) >> 1;
      if (sortedF[mid].time <= 7.8 + 1e-7) lo2 = mid + 1; else hi2 = mid;
    }
    return lo2 - lo;
  };
  const batchNs = (fn) => {
    for (let i = 0; i < warmup; i++) fn();
    const samples = [];
    let sink = 0;
    for (let b = 0; b < batches; b++) {
      const t0 = now();
      for (let i = 0; i < iters; i++) sink += fn();
      samples.push(((now() - t0) / iters) * 1e6);
    }
    return { medianNsPerOp: Number(median(samples).toFixed(3)), sink };
  };
  const foundCount = oldLookup();
  const old = batchNs(oldLookup);
  const indexed = batchNs(indexedLookup);
  return {
    segmentRange: [4.2, 7.8],
    foundCount,
    oldFullFilter: { medianNsPerOp: old.medianNsPerOp },
    indexedBinarySearch: { medianNsPerOp: indexed.medianNsPerOp },
    speedup: Number((old.medianNsPerOp / indexed.medianNsPerOp).toFixed(2)),
  };
}

function buildClipAudit(chart, views, keyTimes) {
  const perView = views.map((v) => {
    const occ = occluderPixelRanges(chart.occluders, v.height);
    const counts = { visible: 0, clippedTime: 0, clippedScreen: 0, clippedOccluder: 0 };
    const ids = { visible: [], clippedTime: [], clippedScreen: [], clippedOccluder: [] };
    for (const n of chart.notes) {
      const c = classifyNote(n, v, occ);
      counts[c.category] += 1;
      ids[c.category].push(n.id);
    }
    return { time: v.time, viewMiles: v.viewMiles, counts, ids };
  });
  const indexMismatches = [];
  for (const r of perView) {
    const v = views.find((vv) => vv.time === r.time);
    const idxIds = getVisibleNotes(chart, r.time, v, { strategy: 'segment' })
      .map((x) => x.note.id).sort();
    if (JSON.stringify(idxIds) !== JSON.stringify([...r.ids.visible].sort())) {
      indexMismatches.push(r.time);
    }
  }
  const keyMoments = keyTimes.map((t) => {
    const v = viewAtTime(chart, t);
    const occ = occluderPixelRanges(chart.occluders, v.height);
    const counts = { visible: 0, clippedTime: 0, clippedScreen: 0, clippedOccluder: 0 };
    const ids = { visible: [], clippedTime: [], clippedScreen: [], clippedOccluder: [] };
    for (const n of chart.notes) {
      const c = classifyNote(n, v, occ);
      counts[c.category] += 1;
      ids[c.category].push(n.id);
    }
    return { time: t, counts, clippedIds: { ...ids } };
  });
  return {
    viewCount: perView.length,
    perViewCounts: perView.map((r) => ({ time: r.time, ...r.counts })),
    keyMoments,
    indexMismatches,
  };
}

// 专用曲线变更图：含两条反向段与末尾远音符，用于验证局部失效的作用域。
function buildMutationChart() {
  const tl = buildTimeline([
    { t0: 0, t1: 3, speed: 1 },
    { t0: 3, t1: 5, speed: -1 },
    { t0: 5, t1: 9, speed: 1 },
    { t0: 9, t1: 12, speed: -1 },
    { t0: 12, t1: 15, speed: 0 },
    { t0: 15, t1: 20, speed: 1 },
  ]);
  const notes = [
    { id: 'm-fwd0', laneId: 'Z', time: 1.5 },
    { id: 'm-rev1', laneId: 'Z', time: 4 },
    { id: 'm-fwd2', laneId: 'Z', time: 7 },
    { id: 'm-rev3', laneId: 'Z', time: 10.5 },
    { id: 'm-stop4', laneId: 'Z', time: 13.5 },
    { id: 'm-tail5', laneId: 'Z', time: 18 },
    { id: 'm-far-last', laneId: 'Z', time: 20 },
  ];
  return createChart({
    id: 'mutation-local-invalidation',
    lanes: [{ id: 'Z', label: '双倒卷轨', timeline: tl }],
    notes,
    occluders: [{ id: 'band', yTop: 0.36, yBottom: 0.5 }],
    beat: { bpm: 120 },
  });
}

function buildFarNoteChart() {
  const tl = buildTimeline([
    { t0: 0, t1: 4, speed: 1 },
    { t0: 4, t1: 8, speed: -1 },
    { t0: 8, t1: 11, speed: 1 },
    { t0: 11, t1: 14, speed: 0 },
    { t0: 14, t1: 18, speed: 1 },
  ]);
  return createChart({
    id: 'far-last-note-check',
    lanes: [{ id: 'Z', label: '远音符轨', timeline: tl }],
    notes: [
      { id: 'far-last', laneId: 'Z', time: 18 },
      { id: 'reverse-mid', laneId: 'Z', time: 5.5 },
    ],
    occluders: [],
    beat: { bpm: 120 },
  });
}

function runBoundaryMutationCheck() {
  // 1) 样本谱：规范观察窗口下的反向段/重叠段边界表。
  const sample = buildSampleChart();
  const chart = sample.chart;
  const zIndex = getChartVisibilityIndex(chart).lanes.get('Z');
  const canonicalView = viewAtTime(chart, MEASURE_CONDITIONS.canonicalOcclusionTime);
  const win = mileageWindow(canonicalView);
  const overlapTable = zIndex.boundaries.refreshOverlapBounds(win.mBottom, win.mTop);
  const boundaryTables = {
    canonicalTime: MEASURE_CONDITIONS.canonicalOcclusionTime,
    canonicalViewMileage: Number(canonicalView.viewMileage.toFixed(4)),
    mileageWindow: { bottom: Number(win.mBottom.toFixed(4)), top: Number(win.mTop.toFixed(4)) },
    reverseBoundaries: [...zIndex.boundaries.reverseBounds.values()],
    overlapBoundaries: overlapTable,
  };

  // 2) 样本谱改 Z 倒卷段速度并局部失效，全时间轴全扫核验。
  const zz = chart.laneById.get('Z').timeline;
  const oldSpeed = zz.segments[1].speed;
  const versionAfterSet = zz.setSegmentSpeed(1, -2);
  const invalidation = getChartVisibilityIndex(chart).invalidateLaneSegment('Z', 1);
  rebuildNoteMileages(chart, 'Z');
  const mutationViews = timeGrid(0, 18, 0.5).map((t) => viewAtTime(chart, t));
  const sampleMutationParity = verifyGridParity(chart, mutationViews);

  // 3) 双反向段专用图：验证局部失效作用域（另一反向段边界保留）。
  const mc = buildMutationChart();
  const mcIndex = getChartVisibilityIndex(mc);
  const beforeKeys = [...mcIndex.lanes.get('Z').boundaries.reverseBounds.keys()];
  const mcTl = mc.laneById.get('Z').timeline;
  mcTl.setSegmentSpeed(1, -2);
  const mcLog = mcIndex.invalidateLaneSegment('Z', 1);
  rebuildNoteMileages(mc, 'Z');
  const afterKeys = [...mcIndex.lanes.get('Z').boundaries.reverseBounds.keys()];
  const mcViews = timeGrid(0, 20, 0.5).map((t) => viewAtTime(mc, t));
  const localParity = verifyGridParity(mc, mcViews);

  // 4) 包含最后一枚远音符的全扫核验：窗口边缘恰好覆盖 m=7。
  const fc = buildFarNoteChart();
  const farResults = [];
  const farCases = [
    { label: 'window-below-far', viewMileage: 0, expectFar: false },
    { label: 'window-mid', viewMileage: 3, expectFar: false },
    { label: 'window-edge-covers-far', viewMileage: 3.6, expectFar: true },
    { label: 'camera-at-far', viewMileage: 7, expectFar: true },
  ];
  for (const c of farCases) {
    const view = {
      height: MEASURE_CONDITIONS.height,
      judgeY: MEASURE_CONDITIONS.judgeY,
      viewMiles: MEASURE_CONDITIONS.viewMiles,
      viewMileage: c.viewMileage,
      time: 18,
    };
    const scanIds = fullScanVisibleNotes(fc, view).map((v) => v.note.id);
    const indexIds = getVisibleNotes(fc, 18, view, { strategy: 'segment' }).map((v) => v.note.id);
    const refIds = getVisibleNotesReference(fc, 18, view).map((v) => v.note.id);
    farResults.push({
      label: c.label,
      viewMileage: c.viewMileage,
      expectFar: c.expectFar,
      farY: Number(noteScreenY(fc.notes.find((n) => n.id === 'far-last'), view).toFixed(2)),
      scanHasFar: scanIds.includes('far-last'),
      indexHasFar: indexIds.includes('far-last'),
      referenceHasFar: refIds.includes('far-last'),
      setsAgree: JSON.stringify([...scanIds].sort()) === JSON.stringify([...indexIds].sort())
        && JSON.stringify([...scanIds].sort()) === JSON.stringify([...refIds].sort()),
    });
  }

  const farOk = farResults.every((r) => r.setsAgree && r.scanHasFar === r.expectFar
    && r.indexHasFar === r.expectFar && r.referenceHasFar === r.expectFar);
  const localScopeOk = mcLog.droppedKeys.includes('reverse#1')
    && !mcLog.droppedKeys.some((k) => k === 'reverse#3')
    && mcLog.untouchedReverseBounds.includes(3)
    && afterKeys.includes(3)
    && afterKeys.includes(1);

  return {
    boundaryTables,
    sampleMutation: {
      laneId: 'Z',
      segmentIndex: 1,
      oldSpeed,
      newSpeed: zz.segments[1].speed,
      timelineVersion: versionAfterSet,
      invalidationLogEntry: invalidation,
      parity: { comparedViews: sampleMutationParity.comparedViews, mismatchCount: sampleMutationParity.mismatchCount, mismatches: sampleMutationParity.mismatches.slice(0, 5) },
      ok: sampleMutationParity.mismatchCount === 0,
    },
    localInvalidationScope: {
      reverseKeysBefore: beforeKeys,
      reverseKeysAfter: afterKeys,
      logEntry: mcLog,
      parity: { comparedViews: localParity.comparedViews, mismatchCount: localParity.mismatchCount },
      ok: localScopeOk && localParity.mismatchCount === 0,
    },
    farLastNoteVerification: { cases: farResults, ok: farOk },
    ok: sampleMutationParity.mismatchCount === 0 && localScopeOk && localParity.mismatchCount === 0 && farOk,
  };
}

function runSlowPlaybackCheck(profile) {
  const chart = buildScaledChart({ noteCount: profile === 'browser' ? 1000 : 2000, seed: 7, highSpeed: true });
  const runAtRate = (rate) => {
    const sim = new Simulation(chart, [], { refLaneId: 'Z', snapshotEvery: 0.5 });
    sim.clockRate = rate;
    return sim.run();
  };
  const normal = runAtRate(MEASURE_CONDITIONS.slowPlaybackRates[0]);
  const slow = runAtRate(MEASURE_CONDITIONS.slowPlaybackRates[1]);

  // 两次完整回放的端到端稳定性：判定总量与快照行数（按音频时刻每 0.5s
  // 一个快照）应当一致；固定步长越界只影响行内实际采样时刻，不影响
  // “同一音乐时刻”的集合比对（下面在精确拍位时刻重采样）。
  const replayStable = JSON.stringify(normal.judgements) === JSON.stringify(slow.judgements)
    && normal.visibilityLog.length === slow.visibilityLog.length;

  // 核心比对：把同一高速谱分别按 x1 / x0.5 播放，在完全相同的音乐时刻
  // （每个拍位 0.5s，覆盖 0..24s）取视角并比对可见集合。可见性是
  // (chart, view@t) 的纯函数，时钟速率不进入该函数。
  const beatTimes = [];
  const beatDur = chart.beatGrid.beatDur;
  for (let i = 0; i * beatDur <= 24 + 1e-9; i++) beatTimes.push(Number((i * beatDur).toFixed(4)));
  const beatViews = beatTimes.map((t) => viewAtTime(chart, t));
  const exactMomentMismatches = [];
  const momentRows = [];
  for (let i = 0; i < beatViews.length; i++) {
    const view = beatViews[i];
    const scanIds = fullScanVisibleNotes(chart, view).map((v) => v.note.id).sort();
    const indexIds = getVisibleNotes(chart, beatTimes[i], view, { strategy: 'segment' })
      .map((v) => v.note.id).sort();
    const refIds = getVisibleNotesReference(chart, beatTimes[i], view).map((v) => v.note.id).sort();
    const equal = JSON.stringify(indexIds) === JSON.stringify(scanIds)
      && JSON.stringify(refIds) === JSON.stringify(scanIds);
    momentRows.push({ beatIndex: i, beatRef: chart.beatGrid.beatRefAt(beatTimes[i]), time: beatTimes[i], count: scanIds.length, equal });
    if (!equal) exactMomentMismatches.push({ time: beatTimes[i], beatRef: chart.beatGrid.beatRefAt(beatTimes[i]) });
  }

  // 回放日志按拍位覆盖核对（x1 与 x0.5 都应覆盖全部拍位）。
  const normalBeats = new Set(normal.visibilityLog.map((r) => r.beatIndex));
  const slowBeats = new Set(slow.visibilityLog.map((r) => r.beatIndex));
  const missingBeatCoverage = beatTimes.map((_, i) => i)
    .filter((i) => !normalBeats.has(i) || !slowBeats.has(i));

  const directTimes = timeGrid(0, 24, 1);
  const views = directTimes.map((t) => viewAtTime(chart, t));
  const parity = verifyGridParity(chart, views);

  return {
    chartId: chart.id,
    noteCount: chart.notes.length,
    rates: MEASURE_CONDITIONS.slowPlaybackRates,
    normalSnapshotRows: normal.visibilityLog.length,
    slowSnapshotRows: slow.visibilityLog.length,
    replayStable,
    judgementTotals: { normal: normal.judgements, slow: slow.judgements },
    exactBeatMoments: beatTimes.length,
    exactMomentMismatches,
    beatMomentRows: momentRows.map((r) => ({ beatRef: r.beatRef, time: r.time, count: r.count, equal: r.equal })),
    missingBeatCoverage,
    sameMomentGridParity: { comparedViews: parity.comparedViews, mismatchCount: parity.mismatchCount },
    ok: replayStable
      && exactMomentMismatches.length === 0
      && missingBeatCoverage.length === 0
      && parity.mismatchCount === 0,
  };
}

function runOverlapVerification() {
  const built = buildSampleChart();
  const { chart, probes } = built;
  const { overlap } = probes;
  const view = viewAtTime(chart, overlap.audioTime, { viewMiles: MEASURE_CONDITIONS.viewMiles });

  const refItems = getVisibleNotesReference(chart, overlap.audioTime, view);
  const idxItems = getVisibleNotes(chart, overlap.audioTime, view, { strategy: 'segment' });
  const mergedItems = getVisibleNotes(chart, overlap.audioTime, view, { strategy: 'merged' });
  const scanItems = fullScanVisibleNotes(chart, view);
  const refIds = refItems.map((v) => v.note.id).sort();
  const idxIds = idxItems.map((v) => v.note.id).sort();
  const mergedIds = mergedItems.map((v) => v.note.id).sort();
  const scanIds = scanItems.map((v) => v.note.id).sort();

  const neighborhood = timeGrid(2, 3, 0.05)
    .map((t) => viewAtTime(chart, t));
  const parity = verifyGridParity(chart, neighborhood);

  const inputs = buildDeterministicInputs(probes);
  const report = runSimulation(chart, inputs, SIMULATION_OPTIONS);
  const overlapClicks = report.clicks.filter((c) => Math.abs(c.time - overlap.audioTime) < 0.02);

  const setsAgree = JSON.stringify(refIds) === JSON.stringify(scanIds)
    && JSON.stringify(idxIds) === JSON.stringify(scanIds)
    && JSON.stringify(mergedIds) === JSON.stringify(scanIds);
  const bothPresent = scanIds.includes(overlap.forwardId) && scanIds.includes(overlap.reverseId);

  return {
    time: overlap.audioTime,
    sharedMileage: overlap.sharedMileage,
    screenY: Number(overlap.y.toFixed(2)),
    forwardId: overlap.forwardId,
    reverseId: overlap.reverseId,
    forwardAudioTime: Number(overlap.forwardAudioTime.toFixed(4)),
    reverseAudioTime: Number(overlap.reverseAudioTime.toFixed(4)),
    counts: { reference: refIds.length, segmentIndex: idxIds.length, mergedIndex: mergedIds.length, fullScan: scanIds.length },
    ids: { reference: refIds, segmentIndex: idxIds, mergedIndex: mergedIds, fullScan: scanIds },
    bothPresentOnSameScreen: bothPresent,
    setsAgreeWithFullScan: setsAgree,
    neighborhoodParity: { comparedViews: parity.comparedViews, mismatchCount: parity.mismatchCount, mismatches: parity.mismatches.slice(0, 5) },
    replayOverlapClicks: overlapClicks,
    ok: setsAgree && bothPresent && parity.mismatchCount === 0,
  };
}

export function buildBeatRecordArtifact() {
  const built = buildSampleChart();
  const inputs = buildDeterministicInputs(built.probes);
  const report = runSimulation(built.chart, inputs, SIMULATION_OPTIONS);
  const records = buildVisibilityRecords(report.visibilityLog, built.chart);
  const clickHitTimes = inputs
    .filter((i) => i.type === 'click')
    .map((i) => ({
      time: i.time,
      laneId: i.laneId,
      y: i.y,
      beatRef: built.chart.beatGrid.beatRefAt(i.time),
    }));
  return {
    chartId: built.chart.id,
    bpm: MEASURE_CONDITIONS.beatBpm,
    beatDur: built.chart.beatGrid.beatDur,
    snapshotEvery: 0.5,
    clickHitTimes,
    judgements: report.judgements,
    records,
  };
}

function runScaleBenchmark(profile) {
  const sizes = profile === 'browser' ? [64, 1000, 5000] : MEASURE_CONDITIONS.scaleSizes;
  const rows = [];
  for (const n of sizes) {
    const chart = buildScaledChart({ noteCount: n, seed: 1000 + n });
    const times = timeGrid(0, 24, 24 / (MEASURE_CONDITIONS.scaleViews - 1));
    const views = times.map((t) => viewAtTime(chart, t));
    const large = n >= 20000;
    const rounds = profile === 'browser' ? 10 : (large ? MEASURE_CONDITIONS.scaleRoundsLarge : MEASURE_CONDITIONS.scaleRoundsDefault);
    const warmup = large ? 1 : 3;
    const strategies = {};
    for (const s of ['reference', 'segment', 'merged']) {
      const b = benchmarkStrategy(chart, views, s, { warmup, rounds });
      strategies[s] = {
        medianMs: b.medianMs,
        meanMs: b.meanMs,
        minMs: b.minMs,
        maxMs: b.maxMs,
        medianUsPerQuery: b.medianUsPerQuery,
        opsPerGrid: b.opsPerGrid,
      };
    }
    const parity = verifyGridParity(chart, views);
    const mid = views[Math.floor(views.length / 2)];
    const countsAtMid = {
      reference: getVisibleNotesReference(chart, mid.time, mid).length,
      segment: getVisibleNotes(chart, mid.time, mid, { strategy: 'segment' }).length,
      merged: getVisibleNotes(chart, mid.time, mid, { strategy: 'merged' }).length,
      fullScan: fullScanVisibleNotes(chart, mid).length,
    };
    rows.push({
      targetNoteCount: n,
      actualNoteCount: chart.notes.length,
      viewCount: views.length,
      rounds,
      strategies,
      parityMismatches: parity.mismatchCount,
      countsAtMid,
      countsAgree: new Set(Object.values(countsAtMid)).size === 1,
    });
  }
  return { rows };
}

function selectStrategy(sampleBench, scaleRows) {
  const candidates = ['segment', 'merged'];
  const scores = {};
  for (const s of candidates) {
    let score = sampleBench[s].medianMs;
    for (const row of scaleRows) score += row.strategies[s].medianMs * 2;
    scores[s] = Number(score.toFixed(4));
  }
  const selectedByScore = candidates.sort((a, b) => scores[a] - scores[b])[0];
  const refMedian = sampleBench.reference.medianMs;
  const scoreGapRelative = Math.abs(scores.segment - scores.merged) / Math.min(scores.segment, scores.merged);
  // 综合耗时差距落在测量波动带（5%）内时，按任务第 3 项的结构需要决胜：
  // segment 路线天然维护反向段/重叠段边界分表并支持局部失效。
  const withinNoise = scoreGapRelative < 0.05;
  const selected = withinNoise ? 'segment' : selectedByScore;
  return {
    candidates: ['reference', ...candidates],
    scoring: '样本谱 73 个观察时刻的网格中位耗时 + 各放大规模网格中位耗时×2，取总分最小者；正确性必须全部一致。',
    scores,
    selectedByScore,
    scoreGapRelativePercent: Number((scoreGapRelative * 100).toFixed(2)),
    withinNoiseBand: withinNoise,
    tieBreak: withinNoise
      ? `segment 与 merged 综合耗时差 ${(scoreGapRelative * 100).toFixed(2)}%，处于计时波动带内；segment 路线同时维护反向段与重叠段边界表并支持改曲线局部失效（任务第 3 项），故实测选定 segment。`
      : null,
    selected,
    sampleMedianMs: {
      reference: sampleBench.reference.medianMs,
      segment: sampleBench.segment.medianMs,
      merged: sampleBench.merged.medianMs,
    },
    sampleSpeedupVsReference: {
      segment: Number((refMedian / sampleBench.segment.medianMs).toFixed(2)),
      merged: Number((refMedian / sampleBench.merged.medianMs).toFixed(2)),
    },
    note: 'reference 是修改前的全谱枚举热点，仅作基准；生产默认策略在 chart.js 中按本次实测选定。',
  };
}

function runHotpathRepeat(chart, views, strategy) {
  const batches = [];
  for (let b = 0; b < MEASURE_CONDITIONS.hotpathBatches; b++) {
    const before = benchmarkStrategy(chart, views, 'reference', {
      warmup: 2, rounds: MEASURE_CONDITIONS.hotpathRoundsPerBatch,
    });
    const after = benchmarkStrategy(chart, views, strategy, {
      warmup: 2, rounds: MEASURE_CONDITIONS.hotpathRoundsPerBatch,
    });
    batches.push({
      batch: b + 1,
      sameInputs: `${views.length} 个相同观察视图`,
      referenceMedianMs: before.medianMs,
      hotMedianMs: after.medianMs,
      speedup: Number((before.medianMs / after.medianMs).toFixed(2)),
      referenceOpsPerGrid: before.opsPerGrid,
      hotOpsPerGrid: after.opsPerGrid,
      signatureParity: JSON.stringify(before.signatures) === JSON.stringify(after.signatures),
    });
  }
  return { productionStrategy: strategy, batches };
}

export function runMeasurementSuite(options = {}) {
  const profile = options.profile ?? 'node';
  const built = buildSampleChart();
  const chart = built.chart;
  const gridTimes = timeGrid(MEASURE_CONDITIONS.timeStart, MEASURE_CONDITIONS.timeEnd, MEASURE_CONDITIONS.timeStep);
  const views = gridTimes.map((t) => viewAtTime(chart, t));
  const denseViews = timeGrid(
    MEASURE_CONDITIONS.denseWindow.start,
    MEASURE_CONDITIONS.denseWindow.end,
    MEASURE_CONDITIONS.denseWindow.step,
  ).map((t) => viewAtTime(chart, t));

  const roundCfg = profile === 'browser'
    ? { warmup: 5, rounds: 40 }
    : { warmup: MEASURE_CONDITIONS.warmup, rounds: MEASURE_CONDITIONS.rounds };

  const strategyBenchmarks = {};
  for (const s of ['reference', 'segment', 'merged']) {
    strategyBenchmarks[s] = benchmarkStrategy(chart, views, s, roundCfg);
    delete strategyBenchmarks[s].signatures;
  }

  const denseGrid = benchmarkStrategy(chart, denseViews, 'segment', {
    warmup: profile === 'browser' ? 3 : 8,
    rounds: profile === 'browser' ? 30 : 60,
  });
  delete denseGrid.signatures;
  const denseLookup = benchmarkDenseRangeLookup(chart);

  const parity = verifyGridParity(chart, views);
  const clipAudit = buildClipAudit(chart, views, [
    MEASURE_CONDITIONS.canonicalOcclusionTime,
    MEASURE_CONDITIONS.overlapTime,
    12.5,
    18,
  ]);

  const boundary = runBoundaryMutationCheck();
  const slowPlayback = runSlowPlaybackCheck(profile);
  const overlap = runOverlapVerification();
  const beatRecords = buildBeatRecordArtifact();
  const scale = runScaleBenchmark(profile);
  const selection = selectStrategy(strategyBenchmarks, scale.rows);
  const hotpath = runHotpathRepeat(chart, views, getVisibilityStrategy());

  const checks = [
    { id: 'grid-parity', name: '样本谱全时间轴索引集合与全谱扫描一致', ok: parity.mismatchCount === 0, detail: `${parity.comparedViews} 视图 × 3 策略` },
    { id: 'clip-audit', name: '裁剪事件分类与索引可见集合一致', ok: clipAudit.indexMismatches.length === 0, detail: `不一致时刻 ${clipAudit.indexMismatches.length}` },
    { id: 'boundary-local-invalidation', name: '反向/重叠边界分表维护，改曲线局部失效且全扫核验通过（含最后远音符）', ok: boundary.ok },
    { id: 'slow-playback', name: '高速谱常速/放慢在相同音乐时刻可见集合一致', ok: slowPlayback.ok, detail: `${slowPlayback.exactBeatMoments} 个精确拍位时刻，不一致 ${slowPlayback.exactMomentMismatches.length}；回放稳定=${slowPlayback.replayStable}` },
    { id: 'overlap-coexist', name: '同刻倒向+正向轨可见集合与全谱扫描一致（OVL-F/OVL-R）', ok: overlap.ok },
    { id: 'scale-counts', name: '放大各规模三策略可见计数一致', ok: scale.rows.every((r) => r.countsAgree && r.parityMismatches === 0) },
    { id: 'hotpath-repeat', name: '修改热点后相同输入/观察区间重复测量签名一致', ok: hotpath.batches.every((b) => b.signatureParity) },
    { id: 'beat-records', name: '拍位回指记录生成完整', ok: beatRecords.records.length > 0 && beatRecords.records.every((r) => r.beatRef !== null) },
  ];

  return {
    profile,
    generatedAt: new Date().toISOString(),
    conditions: MEASURE_CONDITIONS,
    productionStrategy: getVisibilityStrategy(),
    strategySelection: selection,
    strategyBenchmarks,
    denseSegmentLookup: { grid: denseGrid, rangeLookup: denseLookup },
    parity,
    clipAudit,
    boundaryIndex: boundary,
    slowPlayback,
    overlapVerification: overlap,
    beatRecords: {
      chartId: beatRecords.chartId,
      bpm: beatRecords.bpm,
      beatDur: beatRecords.beatDur,
      snapshotEvery: beatRecords.snapshotEvery,
      clickHitTimes: beatRecords.clickHitTimes,
      judgements: beatRecords.judgements,
      recordCount: beatRecords.records.length,
      records: beatRecords.records,
    },
    scale,
    hotpathBeforeAfter: hotpath,
    checks,
    overallOk: checks.every((c) => c.ok),
  };
}
