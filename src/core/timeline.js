const EPS = 1e-9;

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

  let mileage = 0;
  for (const s of segs) {
    s.m0 = mileage;
    mileage += s.speed * (s.t1 - s.t0);
  }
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
    const mLo = Math.min(lo, hi);
    const mHi = Math.max(lo, hi);
    const raw = [];
    for (const s of segs) {
      if (Math.abs(s.speed) < EPS) {
        if (s.m0 >= mLo - EPS && s.m0 <= mHi + EPS) {
          raw.push([s.t0, s.t1]);
        }
        continue;
      }
      const tA = s.t0 + (mLo - s.m0) / s.speed;
      const tB = s.t0 + (mHi - s.m0) / s.speed;
      const a = Math.max(s.t0, Math.min(tA, tB));
      const b = Math.min(s.t1, Math.max(tA, tB));
      if (b - a >= -EPS) raw.push([a, Math.max(a, b)]);
    }
    return mergeIntervals(raw);
  }

  return {
    segments: segs,
    duration,
    mileageAt,
    inverseMileageRange,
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
