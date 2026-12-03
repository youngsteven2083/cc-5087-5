import {
  BoundaryStore,
  QueryStats,
  buildOverlapBoundaries,
  mergedProjectionRanges,
  notesInTimeRanges,
  segmentProjectionRanges,
} from './interval-index.js';
import {
  EPS,
  isNoteOccluded,
  mileageWindow,
  noteScreenY,
  occluderPixelRanges,
} from './view.js';

export const STRATEGIES = ['segment', 'merged', 'reference'];

export class LaneVisibilityIndex {
  constructor(lane, notes) {
    this.lane = lane;
    this.notes = notes
      .slice()
      .sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
    this.boundaries = new BoundaryStore(lane.timeline);
  }

  query(view, strategy, stats) {
    this.boundaries.sync();
    const { mBottom, mTop } = mileageWindow(view);
    let ranges;
    if (strategy === 'merged') {
      ranges = mergedProjectionRanges(this.lane.timeline, mBottom, mTop, stats);
    } else {
      const projections = segmentProjectionRanges(this.lane.timeline, mBottom, mTop, stats);
      // 维护重叠段边界表（合并簇带成员溯源），与反向段边界表分开。
      this.boundaries.overlapBounds = buildOverlapBoundaries(projections);
      this.boundaries.overlapDirty = false;
      ranges = projections;
    }

    stats?.inc('timeRangeCount', ranges.length);
    const fetched = notesInTimeRanges(this.notes, ranges, stats);
    // 相邻速度段的时间域在边界相接，EPS 容差可能让边界音符同时落入两个
    // 段区间；合并区间策略也可能在窄缝隙处重复命中。按音符去重，保证
    // 每个音符在可见集合中至多出现一次（与全谱扫描不变量一致）。
    const seen = new Set();
    const candidates = [];
    for (const note of fetched) {
      if (seen.has(note.id)) {
        stats?.inc('duplicateCandidates');
        continue;
      }
      seen.add(note.id);
      candidates.push(note);
    }
    stats?.add('notesFetched', candidates.length);

    const occRanges = occluderPixelRanges(this.chartOccluders, view.height);
    const visible = [];
    for (const note of candidates) {
      stats?.inc('candidateNotes');
      const y = noteScreenY(note, view);
      if (y < -EPS || y > view.height + EPS) {
        stats?.inc('clippedByScreen');
        continue;
      }
      stats?.inc('occluderChecks');
      if (isNoteOccluded(occRanges, note, y)) {
        stats?.inc('clippedByOccluder');
        continue;
      }
      stats?.inc('visibleNotes');
      visible.push({ note, y });
    }
    return visible;
  }

  // 由 ChartVisibilityIndex 注入当前遮挡物（允许运行时改遮挡带）。
  attachOccluders(occluders) {
    this.chartOccluders = occluders;
  }

  invalidateSegment(segmentIndex) {
    return this.boundaries.invalidateSegment(segmentIndex);
  }
}

export class ChartVisibilityIndex {
  constructor(chart) {
    this.chart = chart;
    this.lanes = new Map();
    for (const lane of chart.lanes) {
      const notes = chart.notes.filter((n) => n.laneId === lane.id);
      const li = new LaneVisibilityIndex(lane, notes);
      li.attachOccluders(chart.occluders);
      this.lanes.set(lane.id, li);
    }
  }

  query(view, options = {}) {
    const strategy = options.strategy ?? 'segment';
    const stats = options.stats ?? new QueryStats();
    const result = [];
    for (const lane of this.chart.lanes) {
      const li = this.lanes.get(lane.id);
      li.attachOccluders(this.chart.occluders);
      const items = li.query(view, strategy, stats);
      for (const item of items) result.push(item);
    }
    result.sort((a, b) => a.y - b.y || a.note.id.localeCompare(b.note.id));
    return { items: result, stats };
  }

  queryIds(view, options = {}) {
    const { items, stats } = this.query(view, options);
    return { ids: items.map((v) => v.note.id).sort(), count: items.length, items, stats };
  }

  invalidateLaneSegment(laneId, segmentIndex, reason) {
    return this.lanes.get(laneId)?.invalidateSegment(segmentIndex, reason) ?? null;
  }

  boundarySnapshot(laneId) {
    return this.lanes.get(laneId)?.boundaries.snapshot() ?? null;
  }
}

const indexCache = new WeakMap();

export function getChartVisibilityIndex(chart) {
  let idx = indexCache.get(chart);
  if (!idx) {
    idx = new ChartVisibilityIndex(chart);
    indexCache.set(chart, idx);
  }
  return idx;
}

// 谱面显隐热点的索引版入口：与旧计算逐一枚举等价，但用段反向边界 +
// 有序音符二分收窄候选，避免每帧全谱扫描。reference 策略由 chart.js
// 中的 getVisibleNotesReference 承担（基准对照）。
export function getVisibleNotesIndexed(chart, view, options = {}) {
  const { items } = getChartVisibilityIndex(chart).query(view, options);
  return items;
}
