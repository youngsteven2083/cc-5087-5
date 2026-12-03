export function createBeatGrid({ bpm = 120, startTime = 0, beatsPerBar = 4 } = {}) {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new Error('beat grid bpm must be positive');
  if (!Number.isInteger(beatsPerBar) || beatsPerBar < 1) {
    throw new Error('beatsPerBar must be a positive integer');
  }
  const beatDur = 60 / bpm;

  function beatAtTime(t) {
    const rel = (t - startTime) / beatDur;
    const index = Math.floor(rel + 1e-9);
    const safeIndex = Number.isFinite(index) ? index : 0;
    const inBar = ((safeIndex % beatsPerBar) + beatsPerBar) % beatsPerBar;
    const bar = Math.floor(safeIndex / beatsPerBar) + 1;
    return {
      index: safeIndex,
      bar,
      beatInBar: inBar + 1,
      phase: rel - safeIndex,
      beatTime: startTime + safeIndex * beatDur,
      beatRef: `bar${bar}.beat${inBar + 1}`,
    };
  }

  return {
    bpm,
    beatDur,
    startTime,
    beatsPerBar,
    timeAtBeat(index) {
      return startTime + index * beatDur;
    },
    beatAtTime,
    beatRefAt(t) {
      return beatAtTime(t).beatRef;
    },
  };
}

// 把显隐快照行增强为可回指拍位的记录：每行带拍号/小节/拍内位置，
// 并列出同一拍位网格上的谱面音符 id，使计数记录能回指具体拍位事件。
export function buildVisibilityRecords(rows, chart) {
  const grid = chart?.beatGrid ?? null;
  const notesByBeatIndex = new Map();
  if (grid) {
    for (const n of chart.notes) {
      const bi = grid.beatAtTime(n.time).index;
      if (!notesByBeatIndex.has(bi)) notesByBeatIndex.set(bi, []);
      notesByBeatIndex.get(bi).push(n.id);
    }
  }

  return rows.map((row, seq) => {
    const beat = grid ? grid.beatAtTime(row.time) : null;
    const beatIndex = beat ? beat.index : (row.beatIndex ?? null);
    return {
      seq,
      time: Number(row.time.toFixed(4)),
      viewMiles: row.viewMiles,
      count: row.count,
      ids: row.ids,
      beatIndex,
      bar: beat ? beat.bar : (row.bar ?? null),
      beatInBar: beat ? beat.beatInBar : (row.beatInBar ?? null),
      beatRef: beat ? beat.beatRef : (row.beatRef ?? null),
      beatTime: beat ? Number(beat.beatTime.toFixed(4)) : null,
      beatNoteIds: beatIndex !== null ? (notesByBeatIndex.get(beatIndex) ?? []) : [],
    };
  });
}
