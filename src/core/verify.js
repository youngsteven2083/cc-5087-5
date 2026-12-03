import { fullScanVisibleNotes, getVisibleNotes } from './chart.js';

function mileageBruteForce(timeline, t) {
  let m = 0;
  for (const s of timeline.segments) {
    if (t >= s.t1) {
      m += s.speed * (s.t1 - s.t0);
    } else if (t > s.t0) {
      m += s.speed * (Math.min(t, s.t1) - s.t0);
      break;
    } else {
      break;
    }
  }
  return m;
}

export function assertInverseMatchesBruteForce(timeline, samples = 4000) {
  for (let i = 0; i <= samples; i++) {
    const t = timeline.duration * i / samples;
    if (Math.abs(timeline.mileageAt(t) - mileageBruteForce(timeline, t)) > 1e-7) {
      throw new Error(`mileage mismatch at t=${t}`);
    }
  }

  const ranges = [
    [-6, -4], [-4, -2], [-2, 0], [0, 0.5], [0.5, 2], [2, 4], [4, 6],
    [-1, 1], [-6, 6], [0, 0],
  ];
  const EPS_INV = 1e-4;
  for (const [lo, hi] of ranges) {
    const intervals = timeline.inverseMileageRange(lo, hi);
    for (let i = 0; i <= 2000; i++) {
      const t = timeline.duration * i / 2000;
      const m = timeline.mileageAt(t);
      const expected = m >= Math.min(lo, hi) - 1e-7 && m <= Math.max(lo, hi) + 1e-7;
      const actual = intervals.some(([a, b]) => t >= a - EPS_INV && t <= b + EPS_INV);
      if (expected !== actual) {
        throw new Error(`inverse mismatch t=${t} m=${m} range=[${lo},${hi}]`);
      }
    }
  }
}

export function assertVisibleSetsAgree(chart, view, label = '') {
  const byTime = getVisibleNotes(chart, view.time ?? 0, view).map((v) => v.note.id).sort();
  const byScan = fullScanVisibleNotes(chart, view).map((v) => v.note.id).sort();
  if (JSON.stringify(byTime) !== JSON.stringify(byScan)) {
    throw new Error(`visible set mismatch ${label}: ${byTime.join(',')} vs ${byScan.join(',')}`);
  }
  return byTime.length;
}

export function assertMultiInterval(timeline, mLo, mHi, minCount) {
  const intervals = timeline.inverseMileageRange(mLo, mHi);
  if (intervals.length < minCount) {
    throw new Error(`expected >=${minCount} candidate intervals, got ${intervals.length}`);
  }
  return intervals;
}
