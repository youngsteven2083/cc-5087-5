import {
  getVisibleNotes,
  setVisibilityStrategy,
  rebuildNoteMileages,
} from '../src/core/chart.js';
import { getChartVisibilityIndex } from '../src/core/visibility-index.js';
import { runMeasurementSuite, MEASURE_CONDITIONS } from '../src/core/benchmark.js';
import { buildDeterministicInputs, SIMULATION_OPTIONS } from '../src/sample-chart.js';
import { Simulation } from '../src/core/simulation.js';
import { buildVisibilityRecords } from '../src/core/beat.js';
import { saveBeatRecords } from '../src/core/storage.js';
import { mileageWindow, noteScreenY, classifyNote, occluderPixelRanges } from '../src/core/view.js';

const H = MEASURE_CONDITIONS.height;
const JUDGE_Y = MEASURE_CONDITIONS.judgeY;

const CANON = Object.freeze({
  time: MEASURE_CONDITIONS.canonicalOcclusionTime,
  viewMiles: MEASURE_CONDITIONS.viewMiles,
  bandTop: 0.36,
  bandHeight: 0.14,
  bandEnabled: true,
  strategy: 'segment',
  curveSegment: 1,
  curveOriginalSpeed: -1,
  curveMutatedSpeed: -2,
});

function fmtCountDiff(entry) {
  const sign = entry.delta > 0 ? `+${entry.delta}` : String(entry.delta);
  const lines = [
    `[${entry.action}] t=${entry.t.toFixed(2)}s`,
    `可见计数 ${entry.before} → ${entry.after}（${sign}）`,
  ];
  if (entry.added.length) lines.push(`  新出现: ${entry.added.slice(0, 12).join(', ')}${entry.added.length > 12 ? ` 等 ${entry.added.length} 枚` : ''}`);
  if (entry.removed.length) lines.push(`  被裁去: ${entry.removed.slice(0, 12).join(', ')}${entry.removed.length > 12 ? ` 等 ${entry.removed.length} 枚` : ''}`);
  return lines.join('\n');
}

export function mountOcclusionLab(deps) {
  const { chart, probes, getSim, redraw, setStatus, labState } = deps;
  const $ = (id) => document.getElementById(id);
  const els = {
    conditions: $('lab-conditions'),
    readout: $('lab-count-readout'),
    boundary: $('lab-boundary'),
    diff: $('lab-diff'),
    out: $('lab-out'),
    open: $('lab-open'),
    measure: $('lab-measure'),
    records: $('lab-records'),
    reset: $('lab-reset'),
    curve: $('lab-curve'),
    time: $('lab-time'),
    timeVal: $('lab-time-val'),
    viewMiles: $('lab-view-miles'),
    viewVal: $('lab-view-val'),
    bandTop: $('lab-band-top'),
    bandTopVal: $('lab-band-top-val'),
    bandHeight: $('lab-band-height'),
    bandHVal: $('lab-band-h-val'),
    bandEnabled: $('lab-band-enabled'),
    strategy: $('lab-strategy'),
  };

  const refLane = chart.laneById.get(MEASURE_CONDITIONS.refLaneId) ?? chart.lanes[0];
  const band = chart.occluders[0];
  const state = {
    time: CANON.time,
    viewMiles: CANON.viewMiles,
    bandTop: CANON.bandTop,
    bandHeight: CANON.bandHeight,
    bandEnabled: CANON.bandEnabled,
    strategy: CANON.strategy,
    curveMutated: false,
  };
  let history = [];
  let armedBefore = null;

  if (labState?.highlightIds) labState.highlightIds.clear();

  function labView() {
    return {
      height: H,
      judgeY: JUDGE_Y,
      viewMiles: state.viewMiles,
      viewMileage: refLane.timeline.mileageAt(state.time),
      time: state.time,
    };
  }

  function snapshotCount(strategy = state.strategy) {
    const items = getVisibleNotes(chart, state.time, labView(), { strategy });
    return { count: items.length, ids: new Set(items.map((v) => v.note.id)), items };
  }

  function applyBand() {
    band.yTop = state.bandTop;
    band.yBottom = state.bandTop + state.bandHeight;
    band.enabled = state.bandEnabled;
  }

  function applyViewToSim() {
    const sim = getSim();
    sim.audioTime = state.time;
    sim.view.viewMiles = state.viewMiles;
    sim.view.viewMileage = refLane.timeline.mileageAt(state.time);
    const mainSlider = $('view-miles');
    if (mainSlider) {
      mainSlider.value = String(state.viewMiles);
      const mainVal = $('view-miles-val');
      if (mainVal) mainVal.textContent = state.viewMiles.toFixed(1);
    }
  }

  function syncControlValues() {
    els.time.value = String(state.time);
    els.timeVal.textContent = `${state.time.toFixed(2)}s`;
    els.viewMiles.value = String(state.viewMiles);
    els.viewVal.textContent = state.viewMiles.toFixed(1);
    els.bandTop.value = String(state.bandTop);
    els.bandTopVal.textContent = state.bandTop.toFixed(2);
    els.bandHeight.value = String(state.bandHeight);
    els.bandHVal.textContent = state.bandHeight.toFixed(2);
    els.bandEnabled.checked = state.bandEnabled;
    els.strategy.value = state.strategy;
  }

  function updateReadout() {
    const snap = snapshotCount();
    els.readout.textContent = `t=${state.time.toFixed(2)}s · 视距 ${state.viewMiles.toFixed(1)} · 策略 ${state.strategy} · 当前可见 ${snap.count} 枚`;
    updateBoundary();
  }

  function updateBoundary() {
    const idx = getChartVisibilityIndex(chart);
    const laneIndex = idx.lanes.get(refLane.id);
    if (!laneIndex) return;
    const win = mileageWindow(labView());
    laneIndex.boundaries.refreshOverlapBounds(win.mBottom, win.mTop);
    const snap = laneIndex.boundaries.snapshot();
    const rb = snap.reverseBoundaries
      .map((b) => `reverse#${b.segmentIndex}[t${b.tStart}–${b.tEnd},v${b.speed}]`).join(' ');
    const ob = snap.overlapBoundaries
      .map((c) => `${c.id}[t${c.tStart.toFixed(2)}–${c.tEnd.toFixed(2)}|段${c.segmentIndices.join('+')}]`).join(' ');
    const log = snap.invalidationLog.at(-1);
    els.boundary.textContent = `反向段边界：${rb || '无'}　|　重叠段边界：${ob || '—'}`
      + (log ? `　|　最近局部失效：段#${log.segmentIndex} 丢弃[${log.droppedKeys.join(', ')}]` : '');
  }

  function renderDiff() {
    if (history.length === 0) {
      els.diff.innerHTML = '<div class="lab-diff-empty">执行任意直接操作后，这里记录可见计数与集合的前后差别。</div>';
      return;
    }
    els.diff.textContent = history.map(fmtCountDiff).join('\n\n');
  }

  function pushDiff(action, before, after) {
    const entry = {
      action,
      t: state.time,
      before: before.count,
      after: after.count,
      delta: after.count - before.count,
      added: [...after.ids].filter((id) => !before.ids.has(id)),
      removed: [...before.ids].filter((id) => !after.ids.has(id)),
    };
    history.unshift(entry);
    history = history.slice(0, 8);
    renderDiff();
    return entry;
  }

  function armBefore() {
    armedBefore = snapshotCount();
  }

  function commitDiff(action) {
    if (!armedBefore) return;
    const before = armedBefore;
    armedBefore = null;
    const after = snapshotCount();
    pushDiff(action, before, after);
    updateReadout();
    redraw();
  }

  function restoreCurve() {
    if (!state.curveMutated) return null;
    refLane.timeline.setSegmentSpeed(CANON.curveSegment, CANON.curveOriginalSpeed);
    const log = getChartVisibilityIndex(chart).invalidateLaneSegment(refLane.id, CANON.curveSegment);
    rebuildNoteMileages(chart, refLane.id);
    state.curveMutated = false;
    els.curve.textContent = '改 Z 倒卷速度 · 局部失效';
    return log;
  }

  function applyCanonicalConditions({ restoreCurveFlag = true } = {}) {
    state.time = CANON.time;
    state.viewMiles = CANON.viewMiles;
    state.bandTop = CANON.bandTop;
    state.bandHeight = CANON.bandHeight;
    state.bandEnabled = CANON.bandEnabled;
    state.strategy = CANON.strategy;
    if (restoreCurveFlag) restoreCurve();
    setVisibilityStrategy(state.strategy);
    applyBand();
    syncControlValues();
    applyViewToSim();
  }

  function findOccludedGroup() {
    const view = labView();
    const occ = occluderPixelRanges(chart.occluders, view.height);
    const group = [];
    for (const note of chart.notes) {
      const c = classifyNote(note, view, occ);
      if (c.category === 'clippedOccluder') {
        group.push({ note, y: c.y, beatRef: chart.beatGrid ? chart.beatGrid.beatRefAt(note.time) : null });
      }
    }
    group.sort((a, b) => a.y - b.y || a.note.id.localeCompare(b.note.id));
    return group;
  }

  function renderConditions() {
    els.conditions.textContent = `固定测量条件：谱面 ${chart.id}；${H}px / judgeY=${JUDGE_Y} / 视距 ${MEASURE_CONDITIONS.viewMiles}；参照轨 ${MEASURE_CONDITIONS.refLaneId}；观察区间 t=0–18s 步长 ${MEASURE_CONDITIONS.timeStep}（73 视图）；计时预热 ${MEASURE_CONDITIONS.warmup} 轮 + ${MEASURE_CONDITIONS.rounds} 轮；以现有 getVisibleNotes 与全谱扫描为参照。`;
  }

  function renderGroupOutput(group) {
    const lines = [
      `带遮挡的下落音符组（规范条件 t=${CANON.time}s，视角里程=${refLane.timeline.mileageAt(CANON.time).toFixed(2)}）：${group.length} 枚当前被遮挡带裁去。`,
      ...group.map((g) => `  ${g.note.id.padEnd(10)} ${g.note.laneId} 轨  t=${g.note.time.toFixed(2)}s  y=${g.y.toFixed(1)}px  拍位=${g.beatRef ?? '-'}`),
      '',
      '画布中黄色描边即本组音符（红色虚影表示遮挡带内存在但不可见）。',
      '可直接拖动时刻/遮挡带/视距或切换热点策略，计数前后差别见上方面板。',
    ];
    els.out.textContent = lines.join('\n');
  }

  // ---- 控件绑定 ----
  els.time.addEventListener('input', () => {
    state.time = Number(els.time.value);
    els.timeVal.textContent = `${state.time.toFixed(2)}s`;
    applyViewToSim();
    updateReadout();
    redraw();
  });
  els.time.addEventListener('pointerdown', armBefore);
  els.time.addEventListener('focusin', armBefore);
  els.time.addEventListener('change', () => commitDiff('拖动观测时刻'));

  els.viewMiles.addEventListener('input', () => {
    state.viewMiles = Number(els.viewMiles.value);
    els.viewVal.textContent = state.viewMiles.toFixed(1);
    applyViewToSim();
    updateReadout();
    redraw();
  });
  els.viewMiles.addEventListener('pointerdown', armBefore);
  els.viewMiles.addEventListener('focusin', armBefore);
  els.viewMiles.addEventListener('change', () => commitDiff('拖动视距'));

  const mainSlider = $('view-miles');
  if (mainSlider) {
    mainSlider.addEventListener('input', () => {
      state.viewMiles = Number(mainSlider.value);
      els.viewMiles.value = mainSlider.value;
      els.viewVal.textContent = state.viewMiles.toFixed(1);
      updateReadout();
    });
    mainSlider.addEventListener('pointerdown', armBefore);
    mainSlider.addEventListener('focusin', armBefore);
    mainSlider.addEventListener('change', () => commitDiff('主面板视距滑块'));
  }

  els.bandTop.addEventListener('input', () => {
    state.bandTop = Number(els.bandTop.value);
    els.bandTopVal.textContent = state.bandTop.toFixed(2);
    applyBand();
    updateReadout();
    redraw();
  });
  els.bandTop.addEventListener('pointerdown', armBefore);
  els.bandTop.addEventListener('focusin', armBefore);
  els.bandTop.addEventListener('change', () => commitDiff('移动遮挡带上沿'));

  els.bandHeight.addEventListener('input', () => {
    state.bandHeight = Number(els.bandHeight.value);
    els.bandHVal.textContent = state.bandHeight.toFixed(2);
    applyBand();
    updateReadout();
    redraw();
  });
  els.bandHeight.addEventListener('pointerdown', armBefore);
  els.bandHeight.addEventListener('focusin', armBefore);
  els.bandHeight.addEventListener('change', () => commitDiff('调整遮挡带高度'));

  els.bandEnabled.addEventListener('pointerdown', armBefore);
  els.bandEnabled.addEventListener('change', () => {
    state.bandEnabled = els.bandEnabled.checked;
    applyBand();
    commitDiff(state.bandEnabled ? '启用遮挡带' : '关闭遮挡带（显隐热点不再裁遮挡事件）');
    redraw();
  });

  els.strategy.addEventListener('pointerdown', armBefore);
  els.strategy.addEventListener('focusin', armBefore);
  els.strategy.addEventListener('change', () => {
    state.strategy = els.strategy.value;
    setVisibilityStrategy(state.strategy);
    commitDiff(`切换显隐热点策略 → ${state.strategy}`);
    redraw();
  });

  els.open.addEventListener('click', () => {
    const before = snapshotCount();
    applyCanonicalConditions();
    const group = findOccludedGroup();
    labState.highlightIds.clear();
    for (const g of group) labState.highlightIds.add(g.note.id);
    const after = snapshotCount();
    pushDiff('打开带遮挡的下落音符组（建立固定测量条件）', before, after);
    renderConditions();
    renderGroupOutput(group);
    updateReadout();
    redraw();
    setStatus?.(`遮挡组已打开：${group.length} 枚被遮挡音符已在画布黄色描边，计数前后差别已记录。`);
  });

  els.reset.addEventListener('click', () => {
    const before = snapshotCount();
    applyCanonicalConditions();
    labState.highlightIds.clear();
    const after = snapshotCount();
    pushDiff('复位到固定测量条件', before, after);
    els.out.textContent = '已复位：时刻 4.80s、视距 4.0、遮挡带 0.36–0.50 生效、策略 segment、Z 倒卷速度 -1。';
    updateReadout();
    redraw();
    setStatus?.('遮挡实验室条件已复位。');
  });

  els.curve.addEventListener('click', () => {
    const before = snapshotCount();
    const idx = getChartVisibilityIndex(chart);
    if (!state.curveMutated) {
      refLane.timeline.setSegmentSpeed(CANON.curveSegment, CANON.curveMutatedSpeed);
      const log = idx.invalidateLaneSegment(refLane.id, CANON.curveSegment);
      rebuildNoteMileages(chart, refLane.id);
      state.curveMutated = true;
      els.curve.textContent = '恢复 Z 倒卷速度 -1';
      const after = snapshotCount();
      pushDiff(`改 Z 段#${CANON.curveSegment} 速度 -1→-2（局部失效：${log.droppedKeys.join(', ')}）`, before, after);
      els.out.textContent = [
        '速度曲线已修改，区间索引局部失效：',
        `  timeline version=${refLane.timeline.version}`,
        `  失效日志：${JSON.stringify(log, null, 2)}`,
        '  已按新曲线重建 Z 轨音符里程；下一次查询自动使用新边界。',
        '  正确性由 Node 实测中的全扫核验保证（见 results/REPORT.md 第 3 节）。',
      ].join('\n');
    } else {
      const log = restoreCurve();
      const after = snapshotCount();
      pushDiff(`恢复 Z 段#${CANON.curveSegment} 速度 -2→-1（局部失效：${log?.droppedKeys.join(', ') ?? '无'}）`, before, after);
      els.out.textContent = `Z 倒卷速度已恢复 -1，边界局部重建：${log?.droppedKeys.join(', ') ?? '无'}。`;
    }
    updateReadout();
    redraw();
    setStatus?.(state.curveMutated ? '已修改速度曲线并局部失效区间边界。' : '已恢复速度曲线。');
  });

  els.measure.addEventListener('click', () => {
    els.measure.disabled = true;
    const oldText = els.measure.textContent;
    els.measure.textContent = '测量中…';
    setTimeout(() => {
      try {
        const suite = runMeasurementSuite({ profile: 'browser' });
        if (window.__RHYTHM__) window.__RHYTHM__.lastSuite = suite;
        const sb = suite.strategyBenchmarks;
        const sel = suite.strategySelection;
        const lines = [
          '浏览器内实测（browser 轻量 profile；权威全规模数据见 npm run measure → results/）',
          `选定策略：${sel.selected}（综合评分 segment=${sel.scores.segment} / merged=${sel.scores.merged}，总分更低者=${sel.selectedByScore}，相对差 ${sel.scoreGapRelativePercent}%）`,
          sel.tieBreak ? `决胜：${sel.tieBreak}` : '',
          '',
          '样本谱 73 视图网格中位耗时：',
          `  reference ${sb.reference.medianMs}ms（${sb.reference.medianUsPerQuery}µs/查询）`,
          `  segment   ${sb.segment.medianMs}ms（${sb.segment.medianUsPerQuery}µs/查询）`,
          `  merged    ${sb.merged.medianMs}ms（${sb.merged.medianUsPerQuery}µs/查询）`,
          '',
          '检查项：',
          ...suite.checks.map((c) => `  [${c.ok ? 'ok' : 'FAIL'}] ${c.name}${c.detail ? ` — ${c.detail}` : ''}`),
          '',
          '规模放大（中点可见计数 参/段/并/扫）：',
          ...suite.scale.rows.map((r) => `  N=${r.actualNoteCount}：${r.strategies.reference.medianMs}/${r.strategies.segment.medianMs}/${r.strategies.merged.medianMs}ms；计数 ${r.countsAtMid.reference}/${r.countsAtMid.segment}/${r.countsAtMid.merged}/${r.countsAtMid.fullScan}；parity 不一致 ${r.parityMismatches}`),
          '',
          `同刻重叠核验：t=${suite.overlapVerification.time} 计数=${suite.overlapVerification.counts.fullScan}，集合一致=${suite.overlapVerification.setsAgreeWithFullScan}，OVL-F+OVL-R 同屏=${suite.overlapVerification.bothPresentOnSameScreen}。`,
          `总体：${suite.overallOk ? '全部通过' : '存在失败项'}。`,
        ].filter((l) => l !== '');
        els.out.textContent = lines.join('\n');
        setStatus?.(`页内实测完成：${suite.overallOk ? '全部检查通过' : '有失败项'}，选定 ${sel.selected}。`);
      } catch (err) {
        els.out.textContent = `页内实测失败：${err.message}\n${err.stack ?? ''}`;
        setStatus?.('页内实测失败，详见实验室输出。', 'bad');
      } finally {
        els.measure.disabled = false;
        els.measure.textContent = oldText;
      }
    }, 40);
  });

  els.records.addEventListener('click', () => {
    try {
      const inputs = buildDeterministicInputs(probes);
      const report = new Simulation(chart, inputs, { ...SIMULATION_OPTIONS }).run();
      const records = buildVisibilityRecords(report.visibilityLog, chart);
      const key = saveBeatRecords(records, {
        chartId: chart.id,
        bpm: chart.beatGrid?.bpm ?? null,
        source: 'occlusion-lab-browser',
        curveMutated: state.curveMutated,
        inputCount: inputs.length,
      });
      if (window.__RHYTHM__) window.__RHYTHM__.beatRecords = records;
      const rows = records.slice(0, 16).map((r) => (
        `  #${String(r.seq).padStart(2)} t=${r.time.toFixed(2).padStart(6)} ${r.beatRef ?? '-'} 视距=${r.viewMiles} 可见=${r.count} 同拍=[${(r.beatNoteIds ?? []).slice(0, 5).join(',')}]`
      ));
      els.out.textContent = [
        `已用相同敲击时刻（${inputs.filter((i) => i.type === 'click').length} 个点击）回放遮挡下落音符组。`,
        `可见计数记录 ${records.length} 行已保存到 localStorage 键 \`${key}\`，每行 beatRef 可回指拍位与同拍音符。`,
        `判定 P=${report.judgements.perfect} G=${report.judgements.good} M=${report.judgements.miss}；曲线状态：${state.curveMutated ? '已改速' : '原始'}。`,
        '',
        '记录节选：',
        ...rows,
        records.length > 16 ? `  … 其余 ${records.length - 16} 行见存储 / results/visibility-records.json（Node 权威产物）。` : '',
      ].join('\n');
      setStatus?.(`拍位回指记录已保存（${records.length} 行，键 ${key}）。`);
    } catch (err) {
      els.out.textContent = `拍位记录生成失败：${err.message}`;
      setStatus?.(`拍位记录失败：${err.message}`, 'bad');
    }
  });

  renderConditions();
  syncControlValues();
  applyBand();
  updateReadout();
  renderDiff();

  // 初次挂载不移动主舞台（仍停在 t=0 的原有开场）；用户点击「打开」或
  // 直接拖动实验室控件时，applyViewToSim 才把舞台同步到实验室观察条件。

  if (window.__RHYTHM__) {
    window.__RHYTHM__.lab = {
      state,
      snapshotCount,
      findOccludedGroup,
      runSuite: () => runMeasurementSuite({ profile: 'browser' }),
    };
  }
}
