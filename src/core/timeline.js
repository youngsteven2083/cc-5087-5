export const EPS = 1e-9;

export function segmentKind(s) {
  if (Math.abs(s.speed) < EPS) return 'stop';
  return s.speed < 0 ? 'reverse' : 'forward';
}

// 单个速度段把里程窗口 [mLo,mHi] 投影回音频时间区间（含停拍整段命中）。
// 返回的区间带段内方向与端点顺序信息，供段反向索引与重叠边界分别维护。
export function projectSegment(seg, mLo, mHi) {
  const mLow = Math.min(mLo, mHi);
  const mHigh = Math.max(mLo, mHi);
  const { t0, t1, speed, m0 } = seg;
  if (Math.abs(speed) < EPS) {
    if (m0 >= mLow - EPS && m0 <= mHigh + EPS) {
      return { a: t0, b: t1, reversed: false, stop: true };
    }
    return null;
  }
  const m1 = m0 + speed * (t1 - t0);
  const tA = t0 + (mLow - m0) / speed;
  const tB = t0 + (mHigh - m0) / speed;
  const a = Math.max(t0, Math.min(tA, tB));
  const b = Math.min(t1, Math.max(tA, tB));
  if (b - a < -EPS) return null;
  return { a, b: Math.max(a, b), reversed: speed < 0, stop: false, m1 };
}

export function buildTimeline(segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new Error('timeline needs at least one segment');
  }
  const segs = segments.map((s) => ({ t0: s.t0, t1: s.t1, speed: s.speed, m0: 0 }));
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (!(s.t1 > s.t0)) throw new Error(`segment ${i} has non-positive duration`);
    if (i > 0 && Math.abs(s.t0 - segs[i - 1].t1) > EPS) {
      throw new Error(`segment ${i} not contiguous with previous segment`);
    }
  }

  let version = 0;

  function recomputeMileage() {
    let mileage = 0;
    for (const s of segs) {
      s.m0 = mileage;
      mileage += s.speed * (s.t1 - s.t0);
    }
  }
  recomputeMileage();
  const duration = segs[segs.length - 1].t1;

  function segmentAt(t) {
    if (t <= 0) return segs[0];
    if (t >= duration) return segs[segs.length - 1];
    for (const s of segs) {
      if (t >= s.t0 - EPS && t <= s.t1 + EPS) return s;
    }
    return segs[segs.length - 1];
  }

  function mileageAt(t) {
    const x = Math.min(Math.max(t, 0), duration);
    const s = segmentAt(x);
    return s.m0 + s.speed * (x - s.t0);
  }

  function inverseMileageRange(lo, hi) {
    const raw = [];
    segs.forEach((s, i) => {
      const p = projectSegment(s, lo, hi);
      if (p) raw.push([p.a, p.b]);
      void i;
    });
    return mergeIntervals(raw);
  }

  // 改速度曲线：只替换指定段的速度并重算里程链，版本号递增。
  // 区间索引据此做局部失效（见 interval-index.js 的 BoundaryStore）。
  function setSegmentSpeed(index, speed) {
    const s = segs[index];
    if (!s) throw new Error(`segment ${index} does not exist`);
    if (!Number.isFinite(speed)) throw new Error('speed must be finite');
    if (Math.abs(speed) < EPS) speed = 0;
    s.speed = speed;
    recomputeMileage();
    version += 1;
    return version;
  }

  return {
    segments: segs,
    duration,
    get version() { return version; },
    mileageAt,
    inverseMileageRange,
    setSegmentSpeed,
    speedAt(t) {
      return segmentAt(t).speed;
    },
  };
}

export function mergeIntervals(intervals) {
  if (intervals.length === 0) return [];
  const sorted = intervals.map(([a, b]) => [Math.min(a, b), Math.max(a, b)])
    .sort((a, b) => a[0] - b[0]);
  const out = [sorted[0].slice()];
  for (const [lo, hi] of sorted.slice(1)) {
    const last = out[out.length - 1];
    if (lo <= last[1] + EPS) {
      last[1] = Math.max(last[1], hi);
    } else {
      out.push([lo, hi]);
    }
  }
  return out;
}

export function insideAnyInterval(intervals, t) {
  return intervals.some(([a, b]) => t >= a - EPS && t <= b + EPS);
}
