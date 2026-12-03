import { getVisibleNotes, hitTest, noteScreenY, fullScanVisibleNotes } from '../src/core/chart.js';
import { Simulation } from '../src/core/simulation.js';
import {
  assertInverseMatchesBruteForce,
  assertVisibleSetsAgree,
  assertMultiInterval,
} from '../src/core/verify.js';
import { saveRun, loadRun, assertReportsMatch } from '../src/core/storage.js';
import { occluderPixelRanges, isNoteOccluded } from '../src/core/view.js';
import { getChartVisibilityIndex } from '../src/core/visibility-index.js';
import { mountOcclusionLab } from './occlusion-lab.js';
import {
  buildSampleChart,
  buildDeterministicInputs,
  DEFAULT_VIEW,
  SIMULATION_OPTIONS,
} from '../src/sample-chart.js';

const canvas = document.getElementById('screen');
const ctx = canvas.getContext('2d');
const W = canvas.width;
const H = canvas.height;
const LANE_W = W / 2;
const LANE_X = { F: 0, Z: LANE_W };
const LANE_COLORS = { F: '#57d9a3', Z: '#7aa2ff' };
const WARN = '#ffd166';
const BAD = '#ef6f6c';
const DIM = '#93a0b4';

const built = buildSampleChart();
const { chart, probes } = built;
const scriptedInputs = buildDeterministicInputs(probes);

const el = (id) => document.getElementById(id);
const statusEl = el('status');
const reportEl = el('report');
const traceEl = el('trace');

function setStatus(text, tone = 'normal') {
  statusEl.textContent = text;
  statusEl.style.borderLeftColor = tone === 'bad' ? 'var(--bad)'
    : tone === 'warn' ? 'var(--warn)' : 'var(--accent)';
}

let sim = null;
let playing = false;
let lastFrame = null;
let liveInputs = [];
let seq = 0;

function makeSimulation() {
  liveInputs = [];
  seq = 0;
  sim = new Simulation(chart, [], { ...SIMULATION_OPTIONS });
  el('btn-rate').textContent = '停拍边界时钟 x1.00';
  return sim;
}
makeSimulation();

function currentView() {
  return sim.view;
}

function draw() {
  const view = currentView();
  ctx.clearRect(0, 0, W, H);

  for (const lane of chart.lanes) {
    const x = LANE_X[lane.id];
    ctx.fillStyle = lane.id === 'F' ? 'rgba(87,217,163,0.05)' : 'rgba(122,162,255,0.05)';
    ctx.fillRect(x, 0, LANE_W, H);
    ctx.strokeStyle = '#2a3242';
    ctx.strokeRect(x + 0.5, 0, LANE_W, H);

    const speed = lane.timeline.speedAt(sim.audioTime);
    ctx.fillStyle = speed < 0 ? WARN : speed === 0 ? BAD : DIM;
    ctx.font = '12px sans-serif';
    const tag = speed < 0 ? '倒卷' : speed === 0 ? '停拍' : '正向';
    ctx.fillText(`${lane.label} · ${tag} x${speed.toFixed(2)}`, x + 10, 22);
  }

  const judgeY = H * view.judgeY;
  ctx.strokeStyle = '#e8ecf3';
  ctx.beginPath();
  ctx.moveTo(0, judgeY);
  ctx.lineTo(W, judgeY);
  ctx.stroke();

  const occRanges = occluderPixelRanges(chart.occluders, H);
  for (const o of chart.occluders) {
    if (o.enabled === false) continue;
    const top = H * o.yTop;
    const bottom = H * o.yBottom;
    ctx.fillStyle = 'rgba(239,111,108,0.22)';
    ctx.fillRect(0, top, W, bottom - top);
    ctx.strokeStyle = 'rgba(239,111,108,0.75)';
    ctx.setLineDash([6, 6]);
    ctx.strokeRect(0.5, top + 0.5, W - 1, bottom - top - 1);
    ctx.setLineDash([]);
    ctx.fillStyle = '#ef6f6c';
    ctx.fillText(`遮挡带${o.laneId ? ` · ${o.laneId} 轨` : ' · 全轨'}`, 10, top + 16);
  }

  const visible = getVisibleNotes(chart, sim.audioTime, view);
  const visibleIds = new Set(visible.map((v) => v.note.id));

  for (const { note, y } of visible) {
    const x = LANE_X[note.laneId] + LANE_W / 2;
    const result = sim.results.get(note.id);
    let color = LANE_COLORS[note.laneId];
    if (result.status === 'perfect') color = '#ffffff';
    else if (result.status === 'good') color = WARN;
    else if (result.status === 'miss') color = '#5a6478';
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, LANE_W * 0.32, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    if (note.id.startsWith('OVL')) {
      ctx.strokeStyle = '#ffd166';
      ctx.stroke();
    }
  }

  // 遮挡带内的音符画为虚影，表示存在但不可见；判定与显隐热点共用 view.js 谓词。
  for (const note of chart.notes) {
    if (visibleIds.has(note.id)) continue;
    const y = noteScreenY(note, view);
    if (y < 0 || y > H) continue;
    if (!isNoteOccluded(occRanges, note, y)) continue;
    const x = LANE_X[note.laneId] + LANE_W / 2;
    ctx.fillStyle = 'rgba(239,111,108,0.35)';
    ctx.beginPath();
    ctx.ellipse(x, y, LANE_W * 0.32, 9, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // 遮挡实验室打开的组：黄色描边环标出被遮挡/被操作的音符（含已变为可见者）。
  if (labState.highlightIds.size > 0) {
    for (const note of chart.notes) {
      if (!labState.highlightIds.has(note.id)) continue;
      const y = noteScreenY(note, view);
      if (y < -20 || y > H + 20) continue;
      const x = LANE_X[note.laneId] + LANE_W / 2;
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(x, y, LANE_W * 0.38, 13, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 1;
    }
  }

  el('hud-time').textContent = `音频时刻 ${sim.audioTime.toFixed(2)}s`;
  el('hud-visible').textContent = `可见音符 ${visible.length}`;
  el('hud-rate').textContent = `时钟 x${sim.clockRate.toFixed(2)}`;
  el('hud-miles').textContent = `视距 ${view.viewMiles.toFixed(1)} 里程`;
  const j = currentJudgements();
  el('hud-score').textContent = `P ${j.perfect} / G ${j.good} / M ${j.miss}`;
}

function currentJudgements() {
  const j = { perfect: 0, good: 0, miss: 0 };
  for (const r of sim.results.values()) j[r.status] += 1;
  return j;
}

function pushInput(input) {
  liveInputs.push({ seq: seq++, ...input });
  sim.setInputs(liveInputs);
}

function handleClick(laneId, y) {
  const view = currentView();
  const hit = hitTest(chart, sim.audioTime, laneId, y, view, {
    tolerancePx: 14,
    timingWindow: sim.timingWindow,
  });
  if (playing) pushInput({ time: sim.audioTime, type: 'click', laneId, y });

  const lines = [
    `点击 t=${sim.audioTime.toFixed(3)}s ${laneId} 轨 y=${y.toFixed(1)}px`,
    `候选 ${hit.candidates.length} 个：`,
    ...hit.candidates.map((c) => `  - ${c.note.id} 音频时刻=${c.note.time.toFixed(3)}s `
      + `y=${c.y.toFixed(1)} 时差=${c.timeError.toFixed(3)} 可判定=${c.judgeable}`),
    hit.target ? `回查目标：${hit.target.note.id}` : '当前音频时刻无可判定音符。',
  ];
  traceEl.textContent = lines.join('\n');
  return hit;
}

canvas.addEventListener('click', (e) => {
  const rect = canvas.getBoundingClientRect();
  const x = (e.clientX - rect.left) * (W / rect.width);
  const y = (e.clientY - rect.top) * (H / rect.height);
  const laneId = x < LANE_W ? 'F' : 'Z';
  handleClick(laneId, y);
});

el('view-miles').addEventListener('input', (e) => {
  const viewMiles = Number(e.target.value);
  el('view-miles-val').textContent = viewMiles.toFixed(1);
  sim.view.viewMiles = viewMiles;
  if (playing) pushInput({ time: sim.audioTime, type: 'view', viewMiles });
  draw();
});

function setPlaying(on) {
  playing = on;
  el('btn-play').textContent = on ? '暂停' : '播放';
  lastFrame = null;
}

el('btn-play').addEventListener('click', () => {
  if (sim.finished) makeSimulation();
  setPlaying(!playing);
});

el('btn-rate').addEventListener('click', () => {
  const next = sim.clockRate === 1 ? probes.stop.rate : 1;
  sim.clockRate = next;
  if (playing) pushInput({ time: sim.audioTime, type: 'rate', rate: next });
  el('btn-rate').textContent = `停拍边界时钟 x${next.toFixed(2)}`;
  setStatus(next === 1 ? '时钟恢复常速。' : `已在 t=${sim.audioTime.toFixed(2)}s 加快音频时钟。`);
  draw();
});

function frame(now) {
  if (playing) {
    if (lastFrame !== null) {
      const dt = Math.min(0.05, (now - lastFrame) / 1000);
      let remaining = dt;
      while (remaining > 0 && !sim.finished) {
        const step = Math.min(sim.dt * sim.clockRate, remaining);
        sim.audioTime = Math.min(sim.duration, sim.audioTime + step);
        remaining -= step;
        sim.advanceFrame();
        if (sim.audioTime >= sim.duration - 1e-9) {
          for (const r of sim.results.values()) {
            if (r.status === 'pending') r.status = 'miss';
          }
          sim.finished = true;
          setPlaying(false);
          showReport(sim.report(), liveInputs, '手动演奏结算');
        }
      }
    }
    lastFrame = now;
    draw();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function showReport(report, inputs, title) {
  const summary = [
    title,
    `输入 ${report.inputCount} 个 · 时钟 x${report.clockRate} · 最终视距 ${report.finalViewMiles}`,
    `判定 perfect=${report.judgements.perfect} good=${report.judgements.good} miss=${report.judgements.miss}`,
    `判定时可见 ${report.judgedVisible} · 判定时隐藏 ${report.judgedHidden}`,
    `最终可见计数 ${report.finalVisibleCount} / 总音符 ${report.totalNotes}`,
    '',
    '显隐快照（时间 → 可见计数）：',
    ...report.visibilityLog.map((r) => `  t=${r.time.toFixed(2)} 视距=${r.viewMiles} 可见=${r.count}`),
  ].join('\n');
  reportEl.textContent = summary;
  setStatus(`${title}完成，可保存或回放核对。`);
  return report;
}

el('btn-replay').addEventListener('click', () => {
  setPlaying(false);
  sim = new Simulation(chart, scriptedInputs, { ...SIMULATION_OPTIONS });
  const report = sim.run();
  liveInputs = scriptedInputs.map((i) => ({ ...i }));
  el('btn-rate').textContent = `停拍边界时钟 x${sim.clockRate.toFixed(2)}`;
  draw();
  showReport(report, scriptedInputs, '确定性输入回放（可重复）');
});

el('btn-save').addEventListener('click', () => {
  const report = sim.report();
  const key = saveRun(report, liveInputs);
  setStatus(`已保存到 ${key}，输入 ${liveInputs.length} 个。`);
});

el('btn-load').addEventListener('click', () => {
  const restored = loadRun();
  if (!restored) {
    setStatus('没有找到存档。', 'warn');
    return;
  }
  const replayed = new Simulation(chart, restored.inputs, { ...SIMULATION_OPTIONS });
  const report = replayed.run();
  try {
    assertReportsMatch(report, restored);
    sim = replayed;
    liveInputs = restored.inputs.map((i) => ({ ...i }));
    el('btn-rate').textContent = `停拍边界时钟 x${sim.clockRate.toFixed(2)}`;
    draw();
    showReport(report, restored.inputs, '存档载入回放');
    setStatus('载入核对通过：可见音符计数与判定仍绑定原先的输入。');
  } catch (err) {
    setStatus(`载入核对失败：${err.message}`, 'bad');
  }
});

el('btn-selftest').addEventListener('click', () => {
  try {
    for (const lane of chart.lanes) assertInverseMatchesBruteForce(lane.timeline, 800);
    const zz = chart.laneById.get('Z').timeline;
    assertMultiInterval(zz, 1.5, 3.5, 3);
    for (let t = 0; t <= 18; t += 0.5) {
      const view = {
        height: H,
        judgeY: DEFAULT_VIEW.judgeY,
        viewMiles: sim.view.viewMiles,
        viewMileage: zz.mileageAt(t),
        time: t,
      };
      assertVisibleSetsAgree(chart, view, `t=${t}`);
    }

    // 区间索引三策略与独立全谱扫描逐时刻比对（遮挡带可能已被实验室改动）。
    const idx = getChartVisibilityIndex(chart);
    for (const strategy of ['segment', 'merged', 'reference']) {
      for (let t = 0; t <= 18; t += 0.5) {
        const view = {
          height: H,
          judgeY: DEFAULT_VIEW.judgeY,
          viewMiles: 4,
          viewMileage: zz.mileageAt(t),
          time: t,
        };
        const ids = getVisibleNotes(chart, t, view, { strategy }).map((v) => v.note.id).sort();
        const scan = fullScanVisibleNotes(chart, view).map((v) => v.note.id).sort();
        if (ids.length !== scan.length || ids.some((id, i) => id !== scan[i])) {
          throw new Error(`${strategy} t=${t} 可见集合与全谱扫描不一致`);
        }
      }
    }

    // 反向/重叠边界分表与局部失效：丢弃日志必须包含 reverse#1，失效后查询仍一致。
    const snapBefore = idx.boundarySnapshot('Z');
    if (!snapBefore.reverseBoundaries.some((b) => b.segmentIndex === 1)) {
      throw new Error('Z 轨反向段#1 边界表缺失');
    }
    const logEntry = idx.invalidateLaneSegment('Z', 1, 'browser-selftest');
    if (!logEntry.droppedKeys.includes('reverse#1')) {
      throw new Error('局部失效日志未记录丢弃 reverse#1');
    }
    const canonView = {
      height: H, judgeY: DEFAULT_VIEW.judgeY, viewMiles: 4,
      viewMileage: zz.mileageAt(4.8), time: 4.8,
    };
    const afterInvalidate = getVisibleNotes(chart, 4.8, canonView, { strategy: 'segment' })
      .map((v) => v.note.id).sort();
    const canonScan = fullScanVisibleNotes(chart, canonView).map((v) => v.note.id).sort();
    if (afterInvalidate.length !== canonScan.length || afterInvalidate.some((id, i) => id !== canonScan[i])) {
      throw new Error('局部失效后 segment 集合与全扫不一致');
    }

    setStatus('浏览器自检通过：反解、多区间、三策略索引集合=全谱扫描，边界局部失效后仍一致。');
  } catch (err) {
    setStatus(`浏览器自检失败：${err.message}`, 'bad');
  }
});

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    e.preventDefault();
    if (sim.finished) makeSimulation();
    setPlaying(!playing);
  } else if (e.code === 'KeyR') {
    el('btn-replay').click();
  } else if (e.code === 'KeyT') {
    el('btn-selftest').click();
  } else if (e.code === 'Digit1') {
    handleClick('F', H * DEFAULT_VIEW.judgeY);
  } else if (e.code === 'Digit2') {
    handleClick('Z', H * DEFAULT_VIEW.judgeY);
  } else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
    const delta = e.code === 'ArrowRight' ? 0.2 : -0.2;
    const next = Math.min(8, Math.max(2, sim.view.viewMiles + delta));
    el('view-miles').value = next;
    el('view-miles').dispatchEvent(new Event('input'));
  }
});

const labState = { highlightIds: new Set() };

window.__RHYTHM__ = {
  chart,
  probes,
  get sim() { return sim; },
  draw,
  labState,
  getVisibleNotes,
  fullScanVisibleNotes,
  getChartVisibilityIndex,
};

mountOcclusionLab({
  chart,
  probes,
  getSim: () => sim,
  redraw: draw,
  setStatus,
  labState,
});

draw();
