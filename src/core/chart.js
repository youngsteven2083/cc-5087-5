import { insideAnyInterval } from './timeline.js';
import { createBeatGrid } from './beat.js';
import {
  EPS,
  isNoteOccluded,
  noteScreenY,
  occluderPixelRanges,
} from './view.js';
import { getChartVisibilityIndex } from './visibility-index.js';

export { noteScreenY };
export { EPS };

export function createChart(def) {
  const lanes = def.lanes.map((lane) => ({
    id: lane.id,
    label: lane.label ?? lane.id,
    timeline: lane.timeline,
  }));
  const laneById = new Map(lanes.map((l) => [l.id, l]));

  const notes = def.notes.map((n) => {
    if (!laneById.has(n.laneId)) throw new Error(`note on unknown lane ${n.laneId}`);
    if (!Number.isFinite(n.time) || n.time < 0) throw new Error('invalid note time');
    return {
      id: n.id,
      laneId: n.laneId,
      time: n.time,
      mileage: laneById.get(n.laneId).timeline.mileageAt(n.time),
    };
  });

  const occluders = (def.occluders ?? []).map((o) => ({
    id: o.id,
    laneId: o.laneId ?? null,
    yTop: o.yTop,
    yBottom: o.yBottom,
    enabled: o.enabled !== false,
  }));

  return {
    id: def.id,
    title: def.title ?? def.id,
    lanes,
    laneById,
    notes,
    occluders,
    beatGrid: def.beat ? createBeatGrid(def.beat) : null,
  };
}

// 速度曲线修改后，音符的显示里程来自其所在轨时间线，需要按新曲线重建。
// 音符的音频时刻与排序不变，因此时间索引本身无需重建，只刷新 mileage。
export function rebuildNoteMileages(chart, laneId = null) {
  let rebuilt = 0;
  for (const note of chart.notes) {
    if (laneId && note.laneId !== laneId) continue;
    const lane = chart.laneById.get(note.laneId);
    note.mileage = lane.timeline.mileageAt(note.time);
    rebuilt += 1;
  }
  return rebuilt;
}

function candidateIntervals(lane, view) {
  const mTop = view.viewMileage + view.judgeY * view.viewMiles;
  const mBottom = view.viewMileage - (1 - view.judgeY) * view.viewMiles;
  return lane.timeline.inverseMileageRange(mBottom, mTop);
}

function occluded(chart, note, view, y) {
  return isNoteOccluded(occluderPixelRanges(chart.occluders, view.height), note, y);
}

// 现有计算（参照实现）：每轨反解合并区间后全量枚举该轨音符。
// 测量条件固定时它是索引版热点的正确性与耗时基准。
export function getVisibleNotesReference(chart, time, view) {
  const result = [];
  for (const lane of chart.lanes) {
    const intervals = candidateIntervals(lane, view);
    const notes = chart.notes.filter((n) => n.laneId === lane.id);
    for (const note of notes) {
      if (!insideAnyInterval(intervals, note.time)) continue;
      const y = noteScreenY(note, view);
      if (y < -EPS || y > view.height + EPS) continue;
      if (occluded(chart, note, view, y)) continue;
      result.push({ note, y });
    }
  }
  result.sort((a, b) => a.y - b.y || a.note.id.localeCompare(b.note.id));
  return result;
}

// 生产热点策略由实测选定（见 results/measurement-results.json 的
// strategySelection）。可通过 setVisibilityStrategy 切换对照。
let defaultStrategy = 'segment';

export function setVisibilityStrategy(strategy) {
  if (!['segment', 'merged', 'reference'].includes(strategy)) {
    throw new Error(`unknown visibility strategy ${strategy}`);
  }
  defaultStrategy = strategy;
}

export function getVisibilityStrategy() {
  return defaultStrategy;
}

// view: { height(px), judgeY(fraction), viewMiles(miles per full height), viewMileage }
// time 参数保留 API 对称；显隐只依赖 view 所表达的观察窗口。
export function getVisibleNotes(chart, time, view, options = {}) {
  const strategy = options.strategy ?? defaultStrategy;
  if (strategy === 'reference') {
    return getVisibleNotesReference(chart, time, view);
  }
  return getChartVisibilityIndex(chart).query(view, {
    strategy,
    stats: options.stats,
  }).items;
}

export function getVisibleNotesWithStats(chart, time, view, options = {}) {
  const strategy = options.strategy ?? defaultStrategy;
  if (strategy === 'reference') {
    return { items: getVisibleNotesReference(chart, time, view), stats: null };
  }
  return getChartVisibilityIndex(chart).query(view, { strategy });
}

export function fullScanVisibleNotes(chart, view) {
  const result = [];
  const occRanges = occluderPixelRanges(chart.occluders, view.height);
  for (const note of chart.notes) {
    const y = noteScreenY(note, view);
    if (y < -EPS || y > view.height + EPS) continue;
    if (isNoteOccluded(occRanges, note, y)) continue;
    result.push({ note, y });
  }
  result.sort((a, b) => a.y - b.y || a.note.id.localeCompare(b.note.id));
  return result;
}

export function hitTest(chart, time, laneId, y, view, options = {}) {
  const lane = chart.laneById.get(laneId);
  if (!lane) throw new Error(`unknown lane ${laneId}`);
  const tolerancePx = options.tolerancePx ?? 14;
  const timingWindow = options.timingWindow ?? 0.18;

  // 点选回查以显示里程（像素 y）为准：停拍区同屏叠放的音符全部列为候选，
  // 再由音频时刻决定谁真正可判定，不能只做单调索引筛选。
  const candidates = chart.notes
    .filter((n) => n.laneId === laneId)
    .map((n) => ({ note: n, y: noteScreenY(n, view) }))
    .filter((c) => Math.abs(c.y - y) <= tolerancePx)
    .map((c) => ({
      ...c,
      timeError: Math.abs(c.note.time - time),
      judgeable: Math.abs(c.note.time - time) <= timingWindow,
    }))
    .sort((a, b) => (
      (a.timeError - b.timeError)
      || (Math.abs(a.y - y) - Math.abs(b.y - y))
      || a.note.id.localeCompare(b.note.id)
    ));

  const target = candidates.find((c) => c.judgeable) ?? null;
  return {
    clicked: { laneId, y, time },
    candidates,
    target,
  };
}
