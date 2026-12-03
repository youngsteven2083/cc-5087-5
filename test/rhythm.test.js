import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildTimeline, insideAnyInterval } from '../src/core/timeline.js';
import {
  createChart, getVisibleNotes, fullScanVisibleNotes, hitTest, noteScreenY,
} from '../src/core/chart.js';
import { runSimulation, Simulation } from '../src/core/simulation.js';
import {
  assertInverseMatchesBruteForce,
  assertMultiInterval,
  assertVisibleSetsAgree,
} from '../src/core/verify.js';
import { saveRun, loadRun, assertReportsMatch } from '../src/core/storage.js';
import { buildSampleChart, buildDeterministicInputs, DEFAULT_VIEW, SIMULATION_OPTIONS } from '../src/sample-chart.js';

const HEIGHT = DEFAULT_VIEW.height;
const JUDGE_FRAC = DEFAULT_VIEW.judgeY;

function viewAt(chart, time, overrides = {}) {
  return {
    height: HEIGHT,
    judgeY: JUDGE_FRAC,
    viewMiles: overrides.viewMiles ?? 4,
    viewMileage: chart.lanes[0].timeline.mileageAt(time),
    time,
    ...overrides,
  };
}

test('里程在停拍/反转段正确，且区间反解与暴力扫描一致', () => {
  const { chart } = buildSampleChart();
  for (const lane of chart.lanes) {
    assertInverseMatchesBruteForce(lane.timeline);
  }

  const zz = chart.laneById.get('Z').timeline;
  assert.equal(zz.mileageAt(0), 0);
  assert.equal(zz.mileageAt(4), 4);
  assert.equal(zz.mileageAt(8), 0);
  assert.equal(zz.mileageAt(11), 3);
  assert.equal(zz.mileageAt(12.5), 3);
  assert.equal(zz.mileageAt(14), 3);
  assert.equal(zz.mileageAt(18), 7);
});

test('倒卷与停拍会产生多个候选区间，不能只用单调索引', () => {
  const { chart } = buildSampleChart();
  const zz = chart.laneById.get('Z').timeline;
  const intervals = assertMultiInterval(zz, 1.5, 3.5, 3);
  assert.equal(intervals.length, 3);

  const stopIntervals = zz.inverseMileageRange(3 - 0.01, 3 + 0.01);
  assert.ok(stopIntervals.some(([a, b]) => a <= 11 && b >= 14), '停拍整段应命中同一里程');
});

test('可见事件集合与全谱扫描在整条时间轴上一致（含遮挡）', () => {
  const { chart } = buildSampleChart();
  for (const viewMiles of [2.5, 4, 6]) {
    for (let t = 0; t <= 18; t += 0.25) {
      const view = viewAt(chart, t, { viewMiles });
      const count = assertVisibleSetsAgree(chart, view, `t=${t} v=${viewMiles}`);
      const ids = getVisibleNotes(chart, t, view).map((v) => v.note.id);
      assert.equal(new Set(ids).size, ids.length, '可见集合不应重复');
      assert.ok(count >= 0);
    }
  }
});

test('遮挡带真实隐藏音符，且可见计数随视距拖动而变化', () => {
  const { chart } = buildSampleChart();
  const time = 5.0;
  const probeNote = chart.notes.find((n) => n.id === 'F-dense3'); // t=5.1 密集组
  const withoutBlind = createChart({
    ...chart,
    occluders: [],
  });

  for (const viewMiles of [2.5, 4, 6]) {
    const view = viewAt(chart, time, { viewMiles });
    const y = noteScreenY(probeNote, view);
    const inBand = y >= HEIGHT * 0.36 && y <= HEIGHT * 0.5;
    if (inBand) {
      const withBand = getVisibleNotes(chart, time, view).some((v) => v.note.id === probeNote.id);
      const noBand = getVisibleNotes(withoutBlind, time, view).some((v) => v.note.id === probeNote.id);
      assert.equal(withBand, false);
      assert.equal(noBand, true);
    }
  }

  const counts = [2.5, 4, 6].map((viewMiles) => {
    const view = viewAt(chart, 6.0, { viewMiles });
    return getVisibleNotes(chart, 6.0, view).length;
  });
  assert.ok(new Set(counts).size > 1, `视距变化应改变可见计数: ${counts.join(',')}`);
  assert.ok(counts[0] < counts[2], `拉远视距应看到更多音符: ${counts.join(',')}`);
});

test('同一屏幕位置两种滚动方向，可按音频时刻找回各自音符', () => {
  const { chart, probes } = buildSampleChart();
  const { overlap } = probes;
  const view = viewAt(chart, overlap.audioTime);

  const yf = noteScreenY(chart.notes.find((n) => n.id === overlap.forwardId), view);
  const yr = noteScreenY(chart.notes.find((n) => n.id === overlap.reverseId), view);
  assert.ok(Math.abs(yf - yr) < 1, `同屏 y 应一致: ${yf} vs ${yr}`);

  const fHit = hitTest(chart, overlap.audioTime, 'F', overlap.y, view);
  const zHit = hitTest(chart, overlap.audioTime, 'Z', overlap.y, view);

  assert.ok(fHit.candidates.some((c) => c.note.id === overlap.forwardId));
  assert.ok(zHit.candidates.some((c) => c.note.id === overlap.reverseId));
  assert.ok(fHit.target, '正向轨同屏点击应找到可判定音符');
  assert.equal(fHit.target.note.id, overlap.forwardId);
  assert.ok(zHit.candidates.length >= 1);
  assert.equal(
    Math.abs(zHit.candidates.find((c) => c.note.id === overlap.reverseId).note.time
      - overlap.reverseAudioTime) < 1e-6,
    true,
  );

  // 倒卷轨上的音符音频时刻与当前播放时刻不同：它是候选但此刻不可判定。
  const reverseCandidate = zHit.candidates.find((c) => c.note.id === overlap.reverseId);
  assert.equal(reverseCandidate.judgeable, false);
  assert.equal(
    Math.abs(reverseCandidate.note.time - overlap.audioTime) > 0.18,
    true,
  );
});

test('停拍边界加快音频时钟后，同一屏幕位置回查到真正可判定的音符', () => {
  const { chart, probes } = buildSampleChart();
  const { stop } = probes;
  const view = {
    ...viewAt(chart, stop.noteTime),
    viewMileage: chart.laneById.get('Z').timeline.mileageAt(stop.noteTime),
  };

  // 停拍区中多个 Z 轨音符共享相同显示里程/屏幕 y。
  const zNotes = chart.notes.filter((n) => n.laneId === 'Z' && n.id.startsWith('Z-stop'));
  const ys = zNotes.map((n) => noteScreenY(n, view));
  assert.ok(Math.max(...ys) - Math.min(...ys) < 1e-6, '停拍音符应叠在同一屏幕位置');

  const hit = hitTest(chart, stop.noteTime, 'Z', stop.y, view, {
    timingWindow: 0.18,
    tolerancePx: 14,
  });
  assert.ok(hit.candidates.length >= 2, '同屏候选应包含多个停拍音符');
  assert.ok(hit.target, '加快时钟后应回查到当前音频时刻真正可判定的音符');
  assert.equal(hit.target.note.id, stop.noteId);
  assert.ok(Math.abs(hit.target.note.time - stop.noteTime) <= 0.18);

  // 较早/较晚的叠放音符即使同屏也不可判定。
  const others = hit.candidates.filter((c) => c.note.id !== stop.noteId);
  assert.ok(others.every((c) => c.judgeable === false));
});

test('候选区间裁剪与直接显示里程判定在反转时刻等价', () => {
  const { chart } = buildSampleChart();
  const zz = chart.laneById.get('Z').timeline;
  const time = 6;
  const view = viewAt(chart, time);
  const intervals = zz.inverseMileageRange(
    view.viewMileage - (1 - JUDGE_FRAC) * view.viewMiles,
    view.viewMileage + JUDGE_FRAC * view.viewMiles,
  );
  for (const note of chart.notes.filter((n) => n.laneId === 'Z')) {
    const y = noteScreenY(note, view);
    const onScreen = y >= 0 && y <= HEIGHT;
    assert.equal(insideAnyInterval(intervals, note.time), onScreen);
  }
});

test('确定性输入回放产生稳定判定与可见音符计数', () => {
  const built = buildSampleChart();
  const inputs = buildDeterministicInputs(built.probes);
  const r1 = runSimulation(built.chart, inputs, SIMULATION_OPTIONS);
  const r2 = runSimulation(built.chart, inputs, SIMULATION_OPTIONS);
  assert.deepEqual(r1, r2);

  assert.ok(r1.judgements.perfect + r1.judgements.good >= 2, '停拍与正向点击应被判定');
  assert.equal(r1.judgements.miss + r1.judgements.perfect + r1.judgements.good, r1.totalNotes);
  assert.ok(r1.visibilityLog.length > 10);
  const judged = r1.noteResults.filter((x) => x.status === 'perfect' || x.status === 'good');
  assert.ok(judged.every((x) => typeof x.visibleAtJudgement === 'boolean'), '判定必须结算显隐');
  assert.ok(judged.every((x) => x.visibleAtJudgement === true), '本套输入的判定点均在遮挡带之外');
  assert.ok(r1.clicks.some((c) => c.targetId === built.probes.stop.noteId));
  assert.ok(r1.clicks.some((c) => c.targetId === built.probes.overlap.forwardId));
  assert.ok(r1.clicks.some((c) => c.candidateIds.includes(built.probes.overlap.reverseId)));

  // 视距输入确实改变了可见计数。
  const at = (t) => r1.visibilityLog.filter((row) => Math.abs(row.time - t) < 0.25);
  assert.ok(new Set(at(4.5).map((r) => r.count)).size >= 1);
  const wide = r1.visibilityLog.find((r) => Math.abs(r.time - 7.2) < 0.5).count;
  const narrow = r1.visibilityLog.find((r) => Math.abs(r.time - 6.0) < 0.5).count;
  assert.notEqual(wide, narrow);
});

test('保存并重新载入后，可见音符计数仍绑定原先的输入', () => {
  const built = buildSampleChart();
  const inputs = buildDeterministicInputs(built.probes);
  const report = runSimulation(built.chart, inputs, SIMULATION_OPTIONS);
  const key = saveRun(report, inputs, 'rhythm-station.test');

  const restored = loadRun('rhythm-station.test');
  assert.deepEqual(restored.inputs, inputs);
  assertReportsMatch(report, restored);

  const replayed = runSimulation(built.chart, restored.inputs, SIMULATION_OPTIONS);
  assertReportsMatch(report, { report: replayed });
  assert.equal(
    JSON.stringify(replayed.visibilityLog),
    JSON.stringify(restored.report.visibilityLog),
  );
});

test('遮挡只影响显隐，不影响点选判定，且结算记录判定时可见性', () => {
  const { chart } = buildSampleChart();
  const target = chart.notes.find((n) => n.id === 'F-dense2'); // t=4.8，倒卷段下落在遮挡带
  // 视角以 Z 轨为参照（模拟器一致）；t=4.8 落在倒卷段，里程=3.2。
  const view = {
    height: HEIGHT,
    judgeY: JUDGE_FRAC,
    viewMiles: 4,
    viewMileage: chart.laneById.get('Z').timeline.mileageAt(target.time),
  };
  const y = noteScreenY(target, view);
  assert.ok(y >= HEIGHT * 0.36 && y <= HEIGHT * 0.5, '该视角下音符应位于遮挡带内');
  assert.equal(
    getVisibleNotes(chart, target.time, view).some((v) => v.note.id === target.id),
    false,
    '遮挡带内的音符不可见',
  );
  const hit = hitTest(chart, target.time, 'F', y, view);
  assert.equal(hit.target.note.id, target.id);
  assert.equal(hit.target.judgeable, true);

  const sim = new Simulation(chart, [
    { seq: 0, time: 0, type: 'view', viewMiles: 4 },
    { seq: 1, time: target.time, type: 'click', laneId: 'F', y },
  ], { refLaneId: 'Z' });
  const report = sim.run();
  const res = report.noteResults.find((x) => x.noteId === target.id);
  assert.equal(res.status, 'perfect');
  assert.equal(res.visibleAtJudgement, false, '被遮挡的判定必须结算为判定时隐藏');
  assert.equal(report.judgedHidden, 1);
});

test('全谱扫描在停拍段也不重复计数', () => {
  const { chart } = buildSampleChart();
  const view = viewAt(chart, 12.5);
  const visible = fullScanVisibleNotes(chart, view);
  const ids = visible.map((v) => v.note.id);
  assert.equal(new Set(ids).size, ids.length);
  const zVisible = visible.filter((v) => v.note.laneId === 'Z');
  assert.ok(zVisible.every((v) => {
    const inBand = v.y >= HEIGHT * 0.36 && v.y <= HEIGHT * 0.5;
    return !inBand;
  }));
});
