import { EPS, mergeIntervals, projectSegment, segmentKind } from './timeline.js';

export class QueryStats {
  constructor() {
    this.counts = {};
  }
  inc(key, n = 1) {
    this.counts[key] = (this.counts[key] ?? 0) + n;
  }
  add(key, n) {
    this.counts[key] = (this.counts[key] ?? 0) + n;
  }
  toJSON() {
    return { ...this.counts };
  }
}

// 按音频时间排序的音符数组上的二分范围查找。
// 每个比较都计入 stats，用于统计显隐热点的运算量。
export function notesInTimeRanges(sortedNotes, ranges, stats = null) {
  const out = [];
  for (const range of ranges) {
    const rawA = Array.isArray(range) ? range[0] : range.a;
    const rawB = Array.isArray(range) ? range[1] : range.b;
    const a = Math.min(rawA, rawB);
    const b = Math.max(rawA, rawB);
    const lo = lowerBound(sortedNotes, a - 1e-7, stats);
    const hi = upperBound(sortedNotes, b + 1e-7, stats);
    for (let i = lo; i < hi; i++) {
      const n = sortedNotes[i];
      if (n.time >= a - EPS && n.time <= b + EPS) out.push(n);
    }
  }
  return out;
}

function lowerBound(notes, t, stats) {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    stats?.inc('binarySearchComparisons');
    if (notes[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound(notes, t, stats) {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    stats?.inc('binarySearchComparisons');
    if (notes[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// 段反向索引：逐速度段把里程窗口反解为时间区间，保留每段边界。
export function segmentProjectionRanges(timeline, mLo, mHi, stats = null) {
  const ranges = [];
  timeline.segments.forEach((seg, segmentIndex) => {
    stats?.inc('segmentEvaluations');
    const p = projectSegment(seg, mLo, mHi);
    if (!p) return;
    ranges.push({
      a: p.a,
      b: p.b,
      segmentIndex,
      kind: segmentKind(seg),
      reversed: p.reversed,
      stop: p.stop,
    });
  });
  return ranges;
}

// 合并区间策略：先把各段投影合并为可见时间范围，再交给有序音符索引。
export function mergedProjectionRanges(timeline, mLo, mHi, stats = null) {
  stats?.inc('mergedRangeQueries');
  return timeline.inverseMileageRange(mLo, mHi).map(([a, b]) => ({ a, b, merged: true }));
}

// 重叠（合并）边界：把一次投影得到的段区间按时间相接/相交聚成簇，
// 每个簇记录成员速度段与原始边界，即“重叠段”的区间边界。
export function buildOverlapBoundaries(projections) {
  const sorted = projections
    .map((p) => ({ ...p, lo: Math.min(p.a, p.b), hi: Math.max(p.a, p.b) }))
    .sort((x, y) => x.lo - y.lo || x.segmentIndex - y.segmentIndex);
  const clusters = [];
  for (const p of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && p.lo <= last.tEnd + EPS) {
      last.tEnd = Math.max(last.tEnd, p.hi);
      last.members.push({
        segmentIndex: p.segmentIndex,
        kind: p.kind,
        tStart: p.lo,
        tEnd: p.hi,
      });
    } else {
      clusters.push({
        id: `ovl-${p.segmentIndex}`,
        tStart: p.lo,
        tEnd: p.hi,
        members: [{
          segmentIndex: p.segmentIndex,
          kind: p.kind,
          tStart: p.lo,
          tEnd: p.hi,
        }],
      });
    }
  }
  return clusters.map((c, i) => ({ ...c, id: `overlap-${i}`, segmentIndices: c.members.map((m) => m.segmentIndex) }));
}

// BoundaryStore 分别维护：
//  - reverseBounds：每个负速度段的反向区间边界（结构缓存，改曲线时局部失效）；
//  - overlapBounds：最近一次投影的合并簇边界（带成员溯源）。
export class BoundaryStore {
  constructor(timeline) {
    this.timeline = timeline;
    this.reverseBounds = new Map();
    this.overlapBounds = [];
    this.invalidationLog = [];
    this.syncedVersion = -1;
    this.rebuildStructural();
  }

  reverseBoundaryFor(seg, segmentIndex) {
    const m0 = seg.m0;
    const m1 = m0 + seg.speed * (seg.t1 - seg.t0);
    return {
      segmentIndex,
      kind: 'reverse',
      tStart: seg.t0,
      tEnd: seg.t1,
      speed: seg.speed,
      mileageLow: Math.min(m0, m1),
      mileageHigh: Math.max(m0, m1),
      direction: -1,
    };
  }

  rebuildStructural() {
    this.reverseBounds.clear();
    this.timeline.segments.forEach((seg, i) => {
      if (segmentKind(seg) === 'reverse') {
        this.reverseBounds.set(i, this.reverseBoundaryFor(seg, i));
      }
    });
    this.syncedVersion = this.timeline.version;
  }

  // 外部直接改了 timeline 后，查询前同步；版本变化时重建结构边界。
  sync() {
    if (this.syncedVersion !== this.timeline.version) {
      this.rebuildStructural();
      return true;
    }
    return false;
  }

  // 局部失效：只丢弃与被改段相关的反向边界和重叠簇，其余缓存保留。
  invalidateSegment(segmentIndex, reason = 'speed-curve-change') {
    this.sync();
    const dropped = [];
    const rebuilt = [];

    if (this.reverseBounds.has(segmentIndex)) {
      this.reverseBounds.delete(segmentIndex);
      dropped.push(`reverse#${segmentIndex}`);
    }

    const keptOverlaps = [];
    for (const c of this.overlapBounds) {
      if (c.segmentIndices.includes(segmentIndex)) {
        dropped.push(`overlap:${c.id}`);
      } else {
        keptOverlaps.push(c);
      }
    }
    this.overlapBounds = keptOverlaps;

    const seg = this.timeline.segments[segmentIndex];
    if (seg && segmentKind(seg) === 'reverse') {
      this.reverseBounds.set(segmentIndex, this.reverseBoundaryFor(seg, segmentIndex));
      rebuilt.push(`reverse#${segmentIndex}`);
    }

    // 重叠簇依赖具体查询窗口；曲线变更后旧簇已删，标记需要下次查询重建。
    this.overlapBounds = [];
    this.overlapDirty = true;
    this.syncedVersion = this.timeline.version;

    const entry = {
      seq: this.invalidationLog.length + 1,
      segmentIndex,
      reason,
      timelineVersion: this.timeline.version,
      droppedKeys: dropped,
      rebuiltKeys: rebuilt,
      untouchedReverseBounds: [...this.reverseBounds.keys()].filter((i) => i !== segmentIndex),
    };
    this.invalidationLog.push(entry);
    return entry;
  }

  // 用当前窗口的投影刷新重叠边界表。
  refreshOverlapBounds(mLo, mHi, stats = null) {
    const projections = segmentProjectionRanges(this.timeline, mLo, mHi, stats);
    this.overlapBounds = buildOverlapBoundaries(projections);
    this.overlapDirty = false;
    return this.overlapBounds;
  }

  snapshot() {
    return {
      timelineVersion: this.timeline.version,
      reverseBoundaries: [...this.reverseBounds.values()],
      overlapBoundaries: this.overlapBounds,
      invalidationLog: this.invalidationLog,
    };
  }
}

export function mergeRanges(ranges) {
  return mergeIntervals(ranges.map((r) => [r.a, r.b]));
}
