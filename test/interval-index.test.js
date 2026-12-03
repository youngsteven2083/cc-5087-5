import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildSampleChart, buildDeterministicInputs, SIMULATION_OPTIONS } from '../src/sample-chart.js';
import { buildTimeline } from '../src/core/timeline.js';
import {
  createChart,
  getVisibleNotes,
  getVisibleNotesReference,
  fullScanVisibleNotes,
  rebuildNoteMileages,
} from '../src/core/chart.js';
import { Simulation } from '../src/core/simulation.js';
import { buildVisibilityRecords } from '../src/core/beat.js';
import { saveBeatRecords, loadBeatRecords } from '../src/core/storage.js';
import { getChartVisibilityIndex } from '../src/core/visibility-index.js';
import { QueryStats, notesInTimeRanges, buildOverlapBoundaries } from '../src/core/interval-index.js';
import { noteScreenY } from '../src/core/view.js';
import {
  buildScaledChart,
  benchmarkDenseRangeLookup,
  referenceQueryInstrumented,
  runMeasurementSuite,
} from '../src/core/benchmark.js';

const H = 600;
const JUDGE_Y = 0.85;

function viewFor(chart, time, viewMiles = 4, laneId = 'Z') {
  const lane = chart.laneById.get(laneId) ?? chart.lanes[0];
  return {
    height: H,
    judgeY: JUDGE_Y,
    viewMiles,
    viewMileage: lane.timeline.mileageAt(time),
    time,
  };
}

function idSet(items) {
  return items.map((v) => v.note.id).sort();
}

function buildDualReverseChart() {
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
    id: 'mutation-local-invalidation-test',
    lanes: [{ id: 'Z', label: '双倒卷轨', timeline: tl }],
    notes,
    occluders: [{ id: 'band', yTop: 0.36, yBottom: 0.5 }],
    beat: { bpm: 120, beatsPerBar: 4 },
  });
}

test('反向段与重叠段边界分表维护，重叠簇带成员溯源', () => {
  const { chart } = buildSampleChart();
  const idx = getChartVisibilityIndex(chart);
  const view = viewFor(chart, 4.8);
  idx.query(view, { strategy: 'segment' });

  const snap = idx.boundarySnapshot('Z');
  assert.equal(snap.timelineVersion, 0);

  assert.equal(snap.reverseBoundaries.length, 1);
  const rb = snap.reverseBoundaries[0];
  assert.equal(rb.segmentIndex, 1);
  assert.equal(rb.tStart, 4);
  assert.equal(rb.tEnd, 8);
  assert.equal(rb.speed, -1);
  assert.equal(rb.mileageLow, 0);
  assert.equal(rb.mileageHigh, 4);
  assert.equal(rb.direction, -1);

  const clusterByMembers = (members) => snap.overlapBoundaries.find(
    (c) => JSON.stringify(c.segmentIndices) === JSON.stringify(members),
  );
  const c01 = clusterByMembers([0, 1]);
  assert.ok(c01, '重叠簇应包含段 0(正向)+1(倒卷)');
  assert.ok(Math.abs(c01.tStart - 2.6) < 1e-6);
  assert.ok(Math.abs(c01.tEnd - 5.4) < 1e-6);
  assert.deepEqual(c01.members.map((m) => m.kind), ['forward', 'reverse']);

  const c234 = clusterByMembers([2, 3, 4]);
  assert.ok(c234, '重叠簇应包含段 2(正向)+3(停拍)+4(正向)');
  assert.ok(Math.abs(c234.tStart - 10.6) < 1e-6);
  assert.ok(Math.abs(c234.tEnd - 17.6) < 1e-6);
  assert.deepEqual(c234.members.map((m) => m.kind), ['forward', 'stop', 'forward']);

  // buildOverlapBoundaries 对相接簇的 EPS 合并是纯函数，空投影返回空表。
  assert.deepEqual(buildOverlapBoundaries([]), []);
});

test('三种策略在 73 时刻 × 3 视距网格上与全谱扫描集合一致且无重复', () => {
  const { chart } = buildSampleChart();
  for (const viewMiles of [2, 4, 8]) {
    for (let t = 0; t <= 18 + 1e-9; t += 0.25) {
      const view = viewFor(chart, Number(t.toFixed(4)), viewMiles);
      const scan = idSet(fullScanVisibleNotes(chart, view));
      for (const strategy of ['segment', 'merged', 'reference']) {
        const ids = idSet(getVisibleNotes(chart, view.time, view, { strategy }));
        assert.deepEqual(ids, scan, `${strategy} t=${view.time} v=${viewMiles} 与全扫不一致`);
        assert.equal(new Set(ids).size, ids.length, `${strategy} t=${view.time} 出现重复 id`);
      }
    }
  }
});

test('时间区间查找兼容元组/对象两种区间格式，密集段二分显著快于全 filter', () => {
  const { chart } = buildSampleChart();
  const sortedF = getChartVisibilityIndex(chart).lanes.get('F').notes;
  const stats = new QueryStats();
  const fromTuples = notesInTimeRanges(sortedF, [[4.2, 7.8]], stats).map((n) => n.id).sort();
  const fromObjects = notesInTimeRanges(
    sortedF,
    [{ a: 4.2, b: 7.8, segmentIndex: 0 }],
    stats,
  ).map((n) => n.id).sort();
  assert.deepEqual(fromObjects, fromTuples);
  assert.equal(fromTuples.length, 13, 'F 轨 [4.2,7.8] 密集段应为 13 枚');
  assert.ok(stats.counts.binarySearchComparisons > 0);

  const lookup = benchmarkDenseRangeLookup(chart);
  assert.equal(lookup.foundCount, 13);
  assert.ok(lookup.indexedBinarySearch.medianNsPerOp < lookup.oldFullFilter.medianNsPerOp);
  assert.ok(lookup.speedup >= 1.5, `密集查找提速应明显: ${lookup.speedup}x`);
});

test('段边界上的音符被相邻区间重复命中时按 id 去重（回归）', () => {
  // 两段在 t=4 / 里程 m=4 相接：窗口 [2.6,6.6] 下两段投影都以 EPS 覆盖 t=4。
  const tl = buildTimeline([
    { t0: 0, t1: 4, speed: 1 },
    { t0: 4, t1: 8, speed: -1 },
  ]);
  const chart = createChart({
    id: 'boundary-dedupe',
    lanes: [{ id: 'Z', label: '边界轨', timeline: tl }],
    notes: [{ id: 'boundary-note', laneId: 'Z', time: 4 }],
    occluders: [],
  });
  const view = { height: H, judgeY: JUDGE_Y, viewMiles: 4, viewMileage: 3.2, time: 4 };
  const stats = new QueryStats();
  const { items } = getChartVisibilityIndex(chart).query(view, { strategy: 'segment', stats });
  assert.equal(stats.counts.duplicateCandidates, 1, '边界音符应在两个段区间中各被取到一次');
  assert.equal(items.length, 1);
  assert.equal(items[0].note.id, 'boundary-note');
  assert.deepEqual(
    idSet(getVisibleNotes(chart, 4, view, { strategy: 'segment' })),
    idSet(fullScanVisibleNotes(chart, view)),
  );
  assert.deepEqual(
    idSet(getVisibleNotes(chart, 4, view, { strategy: 'merged' })),
    idSet(fullScanVisibleNotes(chart, view)),
  );
});

test('5002 音符放大谱：三策略 parity、边界去重回归与运算量下降', () => {
  // 与 results/verdict.json 的 5002 行同参数：目标 5000（每轨 2500）+ 2 枚末端远音符。
  const chart = buildScaledChart({ noteCount: 5000, seed: 6000 });
  assert.equal(chart.notes.length, 5002);
  const times = [];
  for (let i = 0; i < 25; i++) times.push(Number(i.toFixed(4)));

  const segStats = new QueryStats();
  for (const t of times) {
    const view = viewFor(chart, t, 4, 'Z');
    const scan = idSet(fullScanVisibleNotes(chart, view));
    for (const strategy of ['segment', 'merged', 'reference']) {
      const stats = strategy === 'segment' ? segStats : new QueryStats();
      const ids = idSet(getVisibleNotes(chart, t, view, { strategy, stats }));
      assert.deepEqual(ids, scan, `${strategy} 放大谱 t=${t} 与全扫不一致`);
      assert.equal(new Set(ids).size, ids.length);
    }
  }
  // 该种子/网格下相邻段 EPS 重叠产生 14 个边界重复候选，全部按 id 去重。
  assert.equal(segStats.counts.duplicateCandidates, 14);
  assert.equal(segStats.counts.binarySearchComparisons, 2968);

  const midView = viewFor(chart, 12);
  const refStats = new QueryStats();
  referenceQueryInstrumented(chart, midView, refStats);
  const idx = getChartVisibilityIndex(chart);
  const midSegStats = new QueryStats();
  idx.query(midView, { strategy: 'segment', stats: midSegStats });
  assert.equal(refStats.counts.notesExamined, chart.notes.length, '参照单视图枚举全部音符');
  assert.ok(
    midSegStats.counts.binarySearchComparisons < refStats.counts.intervalComparisons,
    '二分比较次数应远少于逐音符区间比较',
  );
});

test('样本谱改速度曲线后局部失效，全时间轴全扫核验通过并可恢复', () => {
  const { chart } = buildSampleChart();
  const idx = getChartVisibilityIndex(chart);
  const zz = chart.laneById.get('Z').timeline;

  const canonical = viewFor(chart, 4.8);
  idx.query(canonical, { strategy: 'segment' });
  const version = zz.setSegmentSpeed(1, -2);
  assert.equal(version, 1);
  const log = idx.invalidateLaneSegment('Z', 1, 'interval-index-test');
  assert.ok(log.droppedKeys.includes('reverse#1'));
  assert.ok(log.droppedKeys.some((k) => k.startsWith('overlap:')));
  assert.ok(log.rebuiltKeys.includes('reverse#1'));
  rebuildNoteMileages(chart, 'Z');

  for (let t = 0; t <= 18 + 1e-9; t += 0.5) {
    const view = viewFor(chart, Number(t.toFixed(4)));
    const seg = idSet(getVisibleNotes(chart, view.time, view, { strategy: 'segment' }));
    const scan = idSet(fullScanVisibleNotes(chart, view));
    assert.deepEqual(seg, scan, `改速后 t=${view.time} segment 与全扫不一致`);
  }

  zz.setSegmentSpeed(1, -1);
  idx.invalidateLaneSegment('Z', 1, 'restore');
  rebuildNoteMileages(chart, 'Z');
  const restored = idSet(getVisibleNotes(chart, 4.8, viewFor(chart, 4.8), { strategy: 'segment' }));
  assert.deepEqual(restored, idSet(fullScanVisibleNotes(chart, viewFor(chart, 4.8))));
});

test('双反向段图：改段#1 的失效不触及 reverse#3，含最后远音符的四窗口三实现一致', () => {
  const chart = buildDualReverseChart();
  const idx = getChartVisibilityIndex(chart);
  const li = idx.lanes.get('Z');
  assert.deepEqual([...li.boundaries.reverseBounds.keys()].sort(), [1, 3]);

  // 宽窗口让全部段投影成一个重叠簇，验证簇级丢弃与反向表作用域。
  li.boundaries.refreshOverlapBounds(0, 20);
  assert.equal(li.boundaries.overlapBounds.length, 1);
  const tl = chart.laneById.get('Z').timeline;
  tl.setSegmentSpeed(1, -2);
  const log = li.invalidateSegment(1, 'dual-scope-test');

  assert.ok(log.droppedKeys.includes('reverse#1'));
  assert.ok(log.droppedKeys.includes('overlap:overlap-0'));
  assert.deepEqual(log.untouchedReverseBounds, [3]);
  assert.deepEqual([...li.boundaries.reverseBounds.keys()].sort(), [1, 3]);
  assert.equal(li.boundaries.reverseBounds.get(3).speed, -1, 'reverse#3 边界缓存必须原样保留');
  assert.equal(li.boundaries.reverseBounds.get(1).speed, -2, 'reverse#1 按新曲线重建');

  rebuildNoteMileages(chart, 'Z');
  for (let t = 0; t <= 20 + 1e-9; t += 0.5) {
    const view = viewFor(chart, Number(t.toFixed(4)), 4, 'Z');
    assert.deepEqual(
      idSet(getVisibleNotes(chart, view.time, view, { strategy: 'segment' })),
      idSet(fullScanVisibleNotes(chart, view)),
      `双反向图改速后 t=${view.time}`,
    );
  }

  // 全新未改速图：最后一枚远音符 m-far-last（t=20，里程=7）的边缘窗口。
  const fresh = buildDualReverseChart();
  const far = fresh.notes.find((n) => n.id === 'm-far-last');
  const cases = [
    { viewMileage: 0, expectedY: -540, expectedIn: false },
    { viewMileage: 3, expectedY: -90, expectedIn: false },
    { viewMileage: 3.6, expectedY: 0, expectedIn: true },
    { viewMileage: 7, expectedY: 510, expectedIn: true },
  ];
  for (const c of cases) {
    const view = { height: H, judgeY: JUDGE_Y, viewMiles: 4, viewMileage: c.viewMileage, time: 20 };
    const y = (H * (JUDGE_Y - (far.mileage - c.viewMileage) / 4));
    assert.ok(Math.abs(y - c.expectedY) < 1e-6, `远音符 y=${y} 期望 ${c.expectedY}`);
    const scanHas = fullScanVisibleNotes(fresh, view).some((v) => v.note.id === 'm-far-last');
    const indexHas = getVisibleNotes(fresh, 20, view, { strategy: 'segment' })
      .some((v) => v.note.id === 'm-far-last');
    const refHas = getVisibleNotesReference(fresh, 20, view)
      .some((v) => v.note.id === 'm-far-last');
    assert.equal(scanHas, c.expectedIn, `viewMileage=${c.viewMileage} 全扫包含性`);
    assert.equal(indexHas, c.expectedIn, `viewMileage=${c.viewMileage} 索引包含性`);
    assert.equal(refHas, c.expectedIn, `viewMileage=${c.viewMileage} 参照包含性`);
  }
});

test('同一高速谱常速/放慢：相同音乐拍位时刻三实现集合一致，回放稳定', () => {
  const chart = buildScaledChart({ noteCount: 2000, seed: 7, highSpeed: true });
  const runAt = (rate) => {
    const sim = new Simulation(chart, [], { refLaneId: 'Z', snapshotEvery: 0.5 });
    sim.clockRate = rate;
    return sim.run();
  };
  const normal = runAt(1);
  const slow = runAt(0.5);
  assert.deepEqual(normal.judgements, slow.judgements);
  assert.equal(normal.visibilityLog.length, slow.visibilityLog.length);

  const beatTimes = [];
  for (let i = 0; i * chart.beatGrid.beatDur <= 24 + 1e-9; i++) {
    beatTimes.push(Number((i * chart.beatGrid.beatDur).toFixed(4)));
  }
  assert.equal(beatTimes.length, 49);
  for (const t of beatTimes) {
    const view = viewFor(chart, t, 4, 'Z');
    const scan = idSet(fullScanVisibleNotes(chart, view));
    assert.deepEqual(idSet(getVisibleNotes(chart, t, view, { strategy: 'segment' })), scan, `放慢比对 segment t=${t}`);
    assert.deepEqual(idSet(getVisibleNotesReference(chart, t, view)), scan, `放慢比对 reference t=${t}`);
    assert.ok(chart.beatGrid.beatRefAt(t).startsWith('bar'));
  }
  const normalBeats = new Set(normal.visibilityLog.map((r) => r.beatIndex));
  const slowBeats = new Set(slow.visibilityLog.map((r) => r.beatIndex));
  for (let i = 0; i < beatTimes.length; i++) {
    assert.ok(normalBeats.has(i) && slowBeats.has(i), `拍位 ${i} 应被两次回放快照覆盖`);
  }
});

test('同刻倒向+正向轨重叠：OVL-F/OVL-R 在四实现中与全扫一致（任务第 10 项）', () => {
  const { chart, probes } = buildSampleChart();
  const { overlap } = probes;
  const view = viewFor(chart, overlap.audioTime);
  const scan = idSet(fullScanVisibleNotes(chart, view));
  assert.deepEqual(idSet(getVisibleNotesReference(chart, overlap.audioTime, view)), scan);
  assert.deepEqual(idSet(getVisibleNotes(chart, overlap.audioTime, view, { strategy: 'segment' })), scan);
  assert.deepEqual(idSet(getVisibleNotes(chart, overlap.audioTime, view, { strategy: 'merged' })), scan);
  assert.ok(scan.includes(overlap.forwardId) && scan.includes(overlap.reverseId));

  const yf = chart.notes.find((n) => n.id === overlap.forwardId);
  const yr = chart.notes.find((n) => n.id === overlap.reverseId);
  assert.ok(Math.abs(noteScreenY(yf, view) - noteScreenY(yr, view)) < 1);

  for (let t = 2; t <= 3 + 1e-9; t += 0.05) {
    const nv = viewFor(chart, Number(t.toFixed(4)));
    assert.deepEqual(
      idSet(getVisibleNotes(chart, nv.time, nv, { strategy: 'segment' })),
      idSet(fullScanVisibleNotes(chart, nv)),
      `重叠邻域 t=${t}`,
    );
  }
});

test('相同敲击时刻回放的可见计数记录可回指拍位与同拍音符，并可持久化', () => {
  const { chart, probes } = buildSampleChart();
  const inputs = buildDeterministicInputs(probes);
  const report = new Simulation(chart, inputs, { ...SIMULATION_OPTIONS }).run();
  const records = buildVisibilityRecords(report.visibilityLog, chart);

  assert.equal(records.length, report.visibilityLog.length);
  assert.ok(records.length > 30);
  for (const r of records) {
    assert.ok(/^bar\d+\.beat[1-4]$/.test(r.beatRef), `beatRef 格式: ${r.beatRef}`);
    assert.equal(r.bar, Math.floor(r.beatIndex / 4) + 1);
    assert.equal(r.beatInBar, (r.beatIndex % 4) + 1);
    assert.ok(Array.isArray(r.beatNoteIds));
    assert.equal(r.count, r.ids.length);
  }
  const atOverlap = records.find((r) => Math.abs(r.time - 2.5) < 1e-6);
  assert.ok(atOverlap && atOverlap.beatRef === 'bar2.beat2');
  assert.ok(atOverlap.beatNoteIds.includes('OVL-F'));

  const key = saveBeatRecords(records, { source: 'interval-index-test', chartId: chart.id }, 'rhythm-station.beat-records.test');
  const restored = loadBeatRecords(key);
  assert.equal(restored.records.length, records.length);
  assert.deepEqual(restored.records[0], records[0]);
});

test('全量实测套件 overallOk 且任务第 1/2/10 项结果结构完整', { timeout: 180000 }, () => {
  const suite = runMeasurementSuite({ profile: 'node' });
  const failed = suite.checks.filter((c) => !c.ok);
  assert.deepEqual(failed, [], `存在失败检查: ${failed.map((c) => c.id).join(', ')}`);
  assert.equal(suite.overallOk, true);

  const sel = suite.strategySelection;
  assert.ok(['segment', 'merged'].includes(sel.selected));
  assert.ok(Number.isFinite(sel.scores.segment) && Number.isFinite(sel.scores.merged));
  assert.ok(suite.strategyBenchmarks.segment.medianMs > 0);
  assert.ok(suite.denseSegmentLookup.rangeLookup.speedup >= 1.5);

  const ov = suite.overlapVerification;
  assert.equal(ov.ok, true);
  assert.equal(ov.counts.reference, ov.counts.fullScan);
  assert.equal(ov.counts.segmentIndex, ov.counts.fullScan);
  assert.equal(ov.counts.mergedIndex, ov.counts.fullScan);
  assert.equal(ov.bothPresentOnSameScreen, true);
  assert.equal(ov.neighborhoodParity.mismatchCount, 0);

  assert.equal(suite.boundaryIndex.ok, true);
  assert.equal(suite.boundaryIndex.localInvalidationScope.ok, true);
  assert.equal(suite.boundaryIndex.farLastNoteVerification.ok, true);
  assert.equal(suite.slowPlayback.ok, true);
  assert.ok(suite.scale.rows.every((r) => r.parityMismatches === 0 && r.countsAgree));
  assert.equal(suite.beatRecords.recordCount, 37);
});
