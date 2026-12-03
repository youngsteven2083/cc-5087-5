export const EPS = 1e-9;

// 视图约定：viewMileage 是判定线（judgeY 分数处）对应的里程；
// viewMiles 是整个屏幕高度对应的里程跨度。
export function noteScreenY(note, view) {
  return view.height * (view.judgeY - (note.mileage - view.viewMileage) / view.viewMiles);
}

export function mileageWindow(view) {
  const mTop = view.viewMileage + view.judgeY * view.viewMiles;
  const mBottom = view.viewMileage - (1 - view.judgeY) * view.viewMiles;
  return {
    mTop: Math.max(mTop, mBottom),
    mBottom: Math.min(mTop, mBottom),
    judgeLineMileage: view.viewMileage,
  };
}

export function occluderPixelRanges(occluders, height) {
  const ranges = [];
  for (const o of occluders ?? []) {
    if (o.enabled === false) continue;
    const top = height * o.yTop;
    const bottom = height * o.yBottom;
    ranges.push({
      id: o.id,
      laneId: o.laneId ?? null,
      top: Math.min(top, bottom),
      bottom: Math.max(top, bottom),
    });
  }
  return ranges;
}

export function isNoteOccluded(ranges, note, y) {
  for (const o of ranges) {
    if (o.laneId !== null && o.laneId !== note.laneId) continue;
    if (y >= o.top - EPS && y <= o.bottom + EPS) return true;
  }
  return false;
}

export function classifyNote(note, view, occRanges = occluderPixelRanges()) {
  const { mBottom, mTop } = mileageWindow(view);
  const y = noteScreenY(note, view);
  const inMileageWindow = note.mileage >= mBottom - EPS && note.mileage <= mTop + EPS;
  if (!inMileageWindow) return { category: 'clippedTime', y };
  if (y < -EPS || y > view.height + EPS) return { category: 'clippedScreen', y };
  if (isNoteOccluded(occRanges, note, y)) return { category: 'clippedOccluder', y };
  return { category: 'visible', y };
}
