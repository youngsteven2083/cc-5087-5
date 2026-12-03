const FORMAT_VERSION = 1;

function safeStorage() {
  try {
    if (typeof localStorage !== 'undefined') {
      const k = '__rhythm_probe__';
      localStorage.setItem(k, '1');
      localStorage.removeItem(k);
      return localStorage;
    }
  } catch { /* fall through */ }
  return null;
}

const memoryStore = new Map();
const backend = safeStorage();

function write(key, value) {
  if (backend) backend.setItem(key, value);
  else memoryStore.set(key, value);
}

function read(key) {
  if (backend) return backend.getItem(key);
  return memoryStore.has(key) ? memoryStore.get(key) : null;
}

export function saveRun(report, inputs, key = 'rhythm-station.run') {
  const payload = {
    formatVersion: FORMAT_VERSION,
    savedAt: new Date().toISOString(),
    inputs: inputs.map((i) => ({ ...i })),
    report,
  };
  write(key, JSON.stringify(payload));
  return key;
}

export function loadRun(key = 'rhythm-station.run') {
  const raw = read(key);
  if (raw === null) return null;
  const payload = JSON.parse(raw);
  if (payload.formatVersion !== FORMAT_VERSION) {
    throw new Error(`unsupported save format ${payload.formatVersion}`);
  }
  return payload;
}

const RECORDS_FORMAT_VERSION = 1;

export function saveBeatRecords(records, meta = {}, key = 'rhythm-station.beat-records') {
  const payload = {
    formatVersion: RECORDS_FORMAT_VERSION,
    savedAt: new Date().toISOString(),
    meta,
    records,
  };
  write(key, JSON.stringify(payload));
  return key;
}

export function loadBeatRecords(key = 'rhythm-station.beat-records') {
  const raw = read(key);
  if (raw === null) return null;
  const payload = JSON.parse(raw);
  if (payload.formatVersion !== RECORDS_FORMAT_VERSION) {
    throw new Error(`unsupported beat records format ${payload.formatVersion}`);
  }
  return payload;
}

export function assertReportsMatch(replayReport, restored, messagePrefix = 'reload') {
  const fields = [
    'chartId', 'inputCount', 'clockRate', 'finalViewMiles',
    'finalVisibleCount', 'totalNotes', 'judgedVisible', 'judgedHidden',
  ];
  for (const f of fields) {
    if (replayReport[f] !== restored.report[f]) {
      throw new Error(`${messagePrefix}: field ${f} differs after reload`);
    }
  }
  const a = replayReport.visibilityLog;
  const b = restored.report.visibilityLog;
  if (a.length !== b.length) {
    throw new Error(`${messagePrefix}: visibility log length differs after reload`);
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i].time !== b[i].time || a[i].count !== b[i].count
      || JSON.stringify(a[i].ids) !== JSON.stringify(b[i].ids)) {
      throw new Error(`${messagePrefix}: visibility row ${i} differs after reload`);
    }
  }
  const clicksA = JSON.stringify(replayReport.clicks);
  const clicksB = JSON.stringify(restored.report.clicks);
  if (clicksA !== clicksB) {
    throw new Error(`${messagePrefix}: click settlement differs after reload`);
  }
}
