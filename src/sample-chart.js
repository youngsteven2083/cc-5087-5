import { buildTimeline } from './core/timeline.js';
import { createChart, noteScreenY } from './core/chart.js';

export const DEFAULT_VIEW = {
  height: 600,
  judgeY: 0.85,
  viewMiles: 4,
};

function forwardTimeline() {
  return buildTimeline([{ t0: 0, t1: 18, speed: 1 }]);
}

function zigzagTimeline() {
  return buildTimeline([
    { t0: 0, t1: 4, speed: 1 },
    { t0: 4, t1: 8, speed: -1 },
    { t0: 8, t1: 11, speed: 1 },
    { t0: 11, t1: 14, speed: 0 },
    { t0: 14, t1: 18, speed: 1 },
  ]);
}

function findTimeForMileage(timeline, targetM, tMin, tMax, steps = 20000) {
  let bestT = tMin;
  let bestDiff = Infinity;
  for (let i = 0; i <= steps; i++) {
    const t = tMin + (tMax - tMin) * i / steps;
    const diff = Math.abs(timeline.mileageAt(t) - targetM);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestT = t;
    }
  }
  return bestT;
}

export function buildSampleChart() {
  const forward = forwardTimeline();
  const zigzag = zigzagTimeline();
  const lanes = [
    { id: 'F', label: '正向轨', timeline: forward },
    { id: 'Z', label: '倒向/停拍轨', timeline: zigzag },
  ];

  const notes = [];
  function add(id, laneId, time) {
    notes.push({ id, laneId, time });
  }

  for (let t = 0.5, i = 0; t <= 2.0; t += 0.5, i++) add(`F-e${i}`, 'F', t);
  for (let t = 3.0, i = 0; t <= 3.5; t += 0.5, i++) add(`F-e${i + 5}`, 'F', t);
  for (let t = 4.2, i = 0; t <= 7.8; t += 0.3, i++) add(`F-dense${i}`, 'F', t);
  for (let t = 8.5, i = 0; t <= 10.5; t += 0.5, i++) add(`F-mid${i}`, 'F', t);
  for (let t = 11.25, i = 0; t <= 13.75; t += 0.5, i++) add(`F-stop${i}`, 'F', t);
  for (let t = 14.5, i = 0; t <= 17.5; t += 0.5, i++) add(`F-tail${i}`, 'F', t);

  for (let t = 0.5, i = 0; t <= 2.0; t += 0.5, i++) add(`Z-up${i}`, 'Z', t);
  for (let t = 3.0, i = 0; t <= 3.5; t += 0.5, i++) add(`Z-up${i + 5}`, 'Z', t);
  for (let t = 4.5, i = 0; t <= 7.5; t += 0.5, i++) add(`Z-down${i}`, 'Z', t);
  for (let t = 8.5, i = 0; t <= 10.5; t += 0.5, i++) add(`Z-recover${i}`, 'Z', t);
  for (let i = 0; i < 5; i++) add(`Z-stop${i}`, 'Z', 11.5 + i * 0.55);
  for (let t = 14.5, i = 0; t <= 17.5; t += 0.5, i++) add(`Z-tail${i}`, 'Z', t);

  // 同刻：正向轨当前音频时刻的音符，与倒卷轨上共享显示里程的音符落于同一屏幕 y。
  const audioTime = 2.5;
  const targetMileage = 2.5;
  const forwardTime = findTimeForMileage(forward, targetMileage, 0, 18);
  const reverseTime = findTimeForMileage(zigzag, targetMileage, 4, 8);
  add('OVL-F', 'F', forwardTime);
  add('OVL-R', 'Z', reverseTime);

  const chart = createChart({
    id: 'occluded-fall-01',
    title: '遮挡下落 · 倒卷与停拍',
    lanes,
    notes,
    occluders: [
      { id: 'blind-band', yTop: 0.36, yBottom: 0.5 },
    ],
    beat: { bpm: 120, beatsPerBar: 4 },
  });

  const { height, judgeY, viewMiles } = DEFAULT_VIEW;
  const baseView = {
    height,
    judgeY,
    viewMiles,
    viewMileage: forward.mileageAt(audioTime),
  };
  const ovlY = noteScreenY(chart.notes.find((n) => n.id === 'OVL-F'), baseView);

  // 停拍时显示里程冻结在 m=3；视角以停拍轨为参照，停拍音符始终停在判定线上方。
  const stopNoteTime = chart.notes.find((n) => n.id === 'Z-stop0').time;
  const stopView = {
    height,
    judgeY,
    viewMiles,
    viewMileage: zigzag.mileageAt(stopNoteTime),
  };
  const stopY = noteScreenY(chart.notes.find((n) => n.id === 'Z-stop0'), stopView);

  return {
    chart,
    probes: {
      overlap: {
        audioTime,
        forwardId: 'OVL-F',
        reverseId: 'OVL-R',
        forwardAudioTime: forwardTime,
        reverseAudioTime: reverseTime,
        sharedMileage: targetMileage,
        y: ovlY,
      },
      stop: {
        laneId: 'Z',
        boundary: 11,
        rate: 2.2,
        noteId: 'Z-stop0',
        noteTime: stopNoteTime,
        y: stopY,
      },
      dense: { laneId: 'F', start: 4.2, end: 7.8, count: 13 },
    },
  };
}

export function buildDeterministicInputs(probes) {
  return [
    { seq: 0, time: 11, type: 'rate', rate: probes.stop.rate },
    { seq: 1, time: 4.5, type: 'view', viewMiles: 4 },
    { seq: 2, time: 6.0, type: 'view', viewMiles: 2.5 },
    { seq: 3, time: 7.2, type: 'view', viewMiles: 6 },
    { seq: 4, time: probes.stop.noteTime + 0.06, type: 'click', laneId: 'Z', y: probes.stop.y },
    { seq: 5, time: 12.6, type: 'click', laneId: 'Z', y: probes.stop.y },
    { seq: 6, time: probes.overlap.audioTime, type: 'click', laneId: 'F', y: probes.overlap.y },
    { seq: 7, time: probes.overlap.audioTime, type: 'click', laneId: 'Z', y: probes.overlap.y },
  ];
}

export const SIMULATION_OPTIONS = {
  refLaneId: 'Z',
};
