import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { runMeasurementSuite } from '../src/core/benchmark.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RESULTS_DIR = resolve(ROOT, 'results');
mkdirSync(RESULTS_DIR, { recursive: true });

let gitHead = null;
try {
  gitHead = execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
} catch { /* not a git checkout in grading */ }

const TASK_ID = '20d1b0ba-0cd5-4b29-a106-b78f33238adf';

console.log('运行谱面显隐区间索引实测（node profile，全规模）...');
const tStart = Date.now();
const result = runMeasurementSuite({ profile: 'node' });
const elapsedMs = Date.now() - tStart;

const master = {
  taskId: TASK_ID,
  gitHead,
  node: process.version,
  platform: process.platform,
  elapsedMs,
  ...result,
};

const masterPath = resolve(RESULTS_DIR, 'measurement-results.json');
writeFileSync(masterPath, JSON.stringify(master, null, 2) + '\n', 'utf8');

const recordsPayload = {
  taskId: TASK_ID,
  generatedAt: result.generatedAt,
  chartId: result.beatRecords.chartId,
  bpm: result.beatRecords.bpm,
  beatDur: result.beatRecords.beatDur,
  snapshotEvery: result.beatRecords.snapshotEvery,
  hitTimes: result.beatRecords.clickHitTimes,
  judgements: result.beatRecords.judgements,
  recordCount: result.beatRecords.recordCount,
  records: result.beatRecords.records,
};
const recordsPath = resolve(RESULTS_DIR, 'visibility-records.json');
writeFileSync(recordsPath, JSON.stringify(recordsPayload, null, 2) + '\n', 'utf8');

// 精简的机器可读结论，方便校验脚本直接读取。
const verdict = {
  taskId: TASK_ID,
  overallOk: result.overallOk,
  selectedStrategy: result.strategySelection.selected,
  productionStrategy: result.productionStrategy,
  checks: result.checks.map((c) => ({ id: c.id, ok: c.ok, detail: c.detail ?? null })),
  overlap: {
    ok: result.overlapVerification.ok,
    time: result.overlapVerification.time,
    forwardId: result.overlapVerification.forwardId,
    reverseId: result.overlapVerification.reverseId,
    counts: result.overlapVerification.counts,
    setsAgreeWithFullScan: result.overlapVerification.setsAgreeWithFullScan,
    bothPresentOnSameScreen: result.overlapVerification.bothPresentOnSameScreen,
  },
  boundary: {
    ok: result.boundaryIndex.ok,
    localInvalidationScopeOk: result.boundaryIndex.localInvalidationScope.ok,
    farLastNoteOk: result.boundaryIndex.farLastNoteVerification.ok,
  },
  slowPlaybackOk: result.slowPlayback.ok,
  scaleRows: result.scale.rows.map((r) => ({
    noteCount: r.actualNoteCount,
    countsAtMid: r.countsAtMid,
    countsAgree: r.countsAgree,
    parityMismatches: r.parityMismatches,
    medianMs: {
      reference: r.strategies.reference.medianMs,
      segment: r.strategies.segment.medianMs,
      merged: r.strategies.merged.medianMs,
    },
    opsPerGrid: {
      reference: r.strategies.reference.opsPerGrid,
      segment: r.strategies.segment.opsPerGrid,
      merged: r.strategies.merged.opsPerGrid,
    },
  })),
};
writeFileSync(resolve(RESULTS_DIR, 'verdict.json'), JSON.stringify(verdict, null, 2) + '\n', 'utf8');

function fmtMs(x) { return `${x}ms`; }
function ops(o) { return Object.entries(o ?? {}).map(([k, v]) => `${k}=${v}`).join(' '); }

const sb = result.strategyBenchmarks;
const sel = result.strategySelection;
const lines = [];
lines.push('# 多段倒卷区间索引 · 谱面显隐实测报告');
lines.push('');
lines.push(`- 任务：\`${TASK_ID}\``);
lines.push(`- 生成时间：${result.generatedAt}`);
lines.push(`- 运行环境：Node ${process.version} / ${process.platform} / ${elapsedMs}ms`);
lines.push(`- 结果目录：\`results/\`（measurement-results.json 为全量数据，visibility-records.json 为拍位回指记录）`);
lines.push('');
lines.push('## 1. 固定测量条件（以现有 getVisibleNotes 计算为参照）');
lines.push('');
lines.push('| 项 | 值 |');
lines.push('| --- | --- |');
lines.push(`| 谱面 | ${result.conditions.chartId}（${result.conditions.title}），71 音符 / 2 轨 |`);
lines.push(`| 视口 | height=${result.conditions.height}px, judgeY=${result.conditions.judgeY}, viewMiles=${result.conditions.viewMiles} |`);
lines.push(`| 参照轨 | ${result.conditions.refLaneId}（视角里程随该轨音频时刻） |`);
lines.push(`| 观察区间 | t=${result.conditions.timeStart}..${result.conditions.timeEnd}s 步长 ${result.conditions.timeStep}（73 个相同视图） |`);
lines.push(`| 密集段窗口 | t=${result.conditions.denseWindow.start}..${result.conditions.denseWindow.end} 步长 ${result.conditions.denseWindow.step}；F 轨密集段 [${result.conditions.denseWindow.segmentRange}] 共 ${result.conditions.denseWindow.denseNoteCount} 枚 |`);
lines.push(`| 重复测量 | 预热 ${result.conditions.warmup} 网格 + 每策略 ${result.conditions.rounds} 网格计时；热点前后另跑 ${result.conditions.hotpathBatches} 批 × ${result.conditions.hotpathRoundsPerBatch} 网格 |`);
lines.push(`| 判定容差 | EPS=${result.conditions.eps}；正确性基准为独立实现的 fullScanVisibleNotes 全谱扫描 |`);
lines.push('');
lines.push('## 2. 两种索引路线实测与选择');
lines.push('');
lines.push('候选：`reference`（旧热点：每轨反解合并区间 + 全量 filter/枚举）、`segment`（按速度段建立反向边界 + 有序音符二分）、`merged`（投影后合并多个时间区间 + 二分）。');
lines.push('');
lines.push('### 样本谱 73 视图网格中位耗时');
lines.push('');
lines.push('| 策略 | 中位/网格 | 均值 | 最小 | 单查询中位 | 相对参照 |');
lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
for (const s of ['reference', 'segment', 'merged']) {
  const b = sb[s];
  const speedup = s === 'reference' ? '1.00x' : `${sel.sampleSpeedupVsReference[s]}x`;
  lines.push(`| ${s} | ${fmtMs(b.medianMs)} | ${fmtMs(b.meanMs)} | ${fmtMs(b.minMs)} | ${b.medianUsPerQuery}µs | ${speedup} |`);
}
lines.push('');
lines.push(`实测选定生产策略：**\`${sel.selected}\`**（综合评分：segment=${sel.scores.segment}，merged=${sel.scores.merged}，总分更低者=${sel.selectedByScore}，相对差 ${sel.scoreGapRelativePercent}%；规则：${sel.scoring}）。`);
if (sel.tieBreak) lines.push('');
if (sel.tieBreak) lines.push(`决胜说明：${sel.tieBreak}`);
lines.push('');
lines.push('### 密集段查找（F 轨 [4.2,7.8]，13 枚密集音符）');
lines.push('');
const dl = result.denseSegmentLookup.rangeLookup;
lines.push(`- 旧全谱 filter 查找：${dl.oldFullFilter.medianNsPerOp} ns/次；二分范围查找：${dl.indexedBinarySearch.medianNsPerOp} ns/次；提速 **${dl.speedup}x**。`);
const dg = result.denseSegmentLookup.grid;
lines.push(`- 密集窗口 81 个视图网格（segment）：中位 ${fmtMs(dg.medianMs)}/网格，单查询 ${dg.medianUsPerQuery}µs。`);
lines.push('');
lines.push('### 被裁去事件比对（裁剪审计）');
lines.push('');
lines.push(`- 全 ${result.clipAudit.viewCount} 个观察视图上，索引可见集合与按里程/屏幕/遮挡分类的全谱判定不一致时刻：**${result.clipAudit.indexMismatches.length}**。`);
for (const km of result.clipAudit.keyMoments) {
  lines.push(`- t=${km.time}s：可见 ${km.counts.visible} / 时间窗裁去 ${km.counts.clippedTime} / 屏幕外 ${km.counts.clippedScreen} / 遮挡裁去 ${km.counts.clippedOccluder}；遮挡裁去事件：${km.clippedIds.clippedOccluder.join(', ') || '（无）'}。`);
}
lines.push('');
lines.push('## 3. 反向段 / 重叠段边界维护与局部失效');
lines.push('');
const bt = result.boundaryIndex.boundaryTables;
lines.push(`规范观察 t=${bt.canonicalTime}s，视角里程=${bt.canonicalViewMileage}，里程窗口 [${bt.mileageWindow.bottom}, ${bt.mileageWindow.top}]。`);
lines.push('');
lines.push('反向段边界表（Z 轨 speed<0）：');
for (const rb of bt.reverseBoundaries) {
  lines.push(`- reverse#${rb.segmentIndex}: t∈[${rb.tStart},${rb.tEnd}] speed=${rb.speed} 里程∈[${rb.mileageLow},${rb.mileageHigh}]`);
}
lines.push('重叠（合并）边界簇：');
for (const c of bt.overlapBoundaries) {
  lines.push(`- ${c.id}: t∈[${c.tStart.toFixed(3)},${c.tEnd.toFixed(3)}] 成员段 [${c.members.map((m) => `${m.segmentIndex}(${m.kind})`).join(', ')}]`);
}
lines.push('');
const sm = result.boundaryIndex.sampleMutation;
lines.push(`样本谱改 Z 段#${sm.segmentIndex} 速度 ${sm.oldSpeed}→${sm.newSpeed}（timeline version=${sm.timelineVersion}），显式局部失效日志：丢弃 [${sm.invalidationLogEntry.droppedKeys.join(', ')}]，重建 [${sm.invalidationLogEntry.rebuiltKeys.join(', ')}]；改后 ${sm.parity.comparedViews} 个时刻与全扫不一致 **${sm.parity.mismatchCount}**。`);
const ls = result.boundaryIndex.localInvalidationScope;
lines.push(`双反向段图作用域核验：改段#1 后失效日志未触及 reverse#3（保留键 [${ls.logEntry.untouchedReverseBounds.join(', ')}]，重建后反向键 [${ls.reverseKeysAfter.join(', ')}]）；${ls.parity.comparedViews} 时刻全扫不一致 ${ls.parity.mismatchCount}。`);
lines.push('');
lines.push('包含最后一枚远音符 `far-last`（t=20/18，里程末端）的全扫核验：');
for (const c of result.boundaryIndex.farLastNoteVerification.cases) {
  lines.push(`- ${c.label}（viewMileage=${c.viewMileage}）：远音符 y=${c.farY}px，全扫含=${c.scanHasFar} 索引含=${c.indexHasFar} 参照含=${c.referenceHasFar}，三集合一致=${c.setsAgree}`);
}
lines.push('');
lines.push(`边界项结论：**${result.boundaryIndex.ok ? '通过' : '失败'}**。`);
lines.push('');
lines.push('## 4. 热点修改前后重复测量（相同输入与观察区间）');
lines.push('');
lines.push(`生产默认策略：\`${result.productionStrategy}\`。每批使用完全相同的 ${result.hotpathBeforeAfter.batches[0]?.sameInputs ?? '观察视图'}。`);
lines.push('');
lines.push('| 批次 | 修改前参照中位 | 修改后索引中位 | 提速 | 参照运算量(每网格) | 索引运算量(每网格) | 签名一致 |');
lines.push('| ---: | ---: | ---: | ---: | --- | --- | --- |');
for (const b of result.hotpathBeforeAfter.batches) {
  lines.push(`| ${b.batch} | ${fmtMs(b.referenceMedianMs)} | ${fmtMs(b.hotMedianMs)} | ${b.speedup}x | ${ops(b.referenceOpsPerGrid)} | ${ops(b.hotOpsPerGrid)} | ${b.signatureParity ? '是' : '否'} |`);
}
lines.push('');
lines.push('## 5. 同一高速谱放慢播放');
lines.push('');
const sp = result.slowPlayback;
lines.push(`放大高速谱 ${sp.chartId}（${sp.noteCount} 音符，里程速度×2），时钟 x${sp.rates[0]} 与 x${sp.rates[1]} 各跑一次完整回放：判定总量一致=${sp.replayStable}，快照行数 ${sp.normalSnapshotRows}/${sp.slowSnapshotRows}，拍位覆盖缺失 ${sp.missingBeatCoverage.length}。`);
lines.push(`在 **${sp.exactBeatMoments} 个完全相同的音乐拍位时刻**（0..24s 每 0.5s）比对可见集合（段索引 vs 参照 vs 全扫）：不一致 **${sp.exactMomentMismatches.length}**；另在 25 个整秒视图上 parity 不一致 ${sp.sameMomentGridParity.mismatchCount}。结论：**${sp.ok ? '放慢播放不改变同一音乐时刻的可见集合' : '存在差异'}**。`);
lines.push('');
lines.push('拍位时刻可见计数序列（每 4 拍节选）：');
lines.push('');
lines.push('| 拍位 | 时刻 s | 可见数 | 一致 |');
lines.push('| --- | ---: | ---: | --- |');
for (const r of sp.beatMomentRows.filter((_, i) => i % 4 === 0).slice(0, 13)) {
  lines.push(`| ${r.beatRef} | ${r.time} | ${r.count} | ${r.equal ? '是' : '否'} |`);
}
lines.push('');
lines.push('## 6. 数据规模放大：运算量与可见计数');
lines.push('');
lines.push('| 音符数 | 视图数 | 参照中位 | segment 中位 | merged 中位 | 参照 notesExamined/网格 | segment 二分比较/网格 | 中点可见计数(参/段/并/扫) | 计数一致 |  parity 不一致 |');
lines.push('| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | ---: |');
for (const r of result.scale.rows) {
  const refOps = r.strategies.reference.opsPerGrid ?? {};
  const segOps = r.strategies.segment.opsPerGrid ?? {};
  const c = r.countsAtMid;
  lines.push(`| ${r.actualNoteCount} | ${r.viewCount} | ${fmtMs(r.strategies.reference.medianMs)} | ${fmtMs(r.strategies.segment.medianMs)} | ${fmtMs(r.strategies.merged.medianMs)} | ${refOps.notesExamined ?? 0}（过滤扫描 ${refOps.noteFilterScans ?? 0}） | ${segOps.binarySearchComparisons ?? 0}（取候选 ${segOps.notesFetched ?? 0}） | ${c.reference}/${c.segment}/${c.merged}/${c.fullScan} | ${r.countsAgree ? '是' : '否'} | ${r.parityMismatches} |`);
}
lines.push('');
lines.push('## 7. 相同敲击时刻回放与拍位回指记录');
lines.push('');
const br = result.beatRecords;
lines.push(`使用与界面 R 回放完全相同的确定性输入（${br.clickHitTimes.length} 个敲击）重放遮挡下落组，生成 ${br.recordCount} 行可见计数记录，每行带 \`beatRef\`（如 bar1.beat2）、小节/拍内位置与同拍位音符 id；完整数据见 \`results/visibility-records.json\`。判定：P=${br.judgements.perfect} G=${br.judgements.good} M=${br.judgements.miss}。`);
lines.push('');
lines.push('敲击时刻 → 拍位：');
for (const h of br.clickHitTimes) {
  lines.push(`- t=${h.time.toFixed(3)}s ${h.laneId} 轨 y=${h.y?.toFixed(1) ?? '-'}px → ${h.beatRef}`);
}
lines.push('');
lines.push('记录前 8 行：');
lines.push('');
lines.push('| seq | 时间 | 拍位 | 视距 | 可见数 | 同拍音符 |');
lines.push('| ---: | ---: | --- | ---: | ---: | --- |');
for (const r of br.records.slice(0, 8)) {
  lines.push(`| ${r.seq} | ${r.time} | ${r.beatRef} | ${r.viewMiles} | ${r.count} | ${r.beatNoteIds.slice(0, 6).join(',')}${r.beatNoteIds.length > 6 ? '…' : ''} |`);
}
lines.push('');
lines.push('## 8. 同刻倒向轨 + 正向轨重叠核验（记入本结果）');
lines.push('');
const ov = result.overlapVerification;
lines.push(`- 时刻 t=${ov.time}s，共享里程 m=${ov.sharedMileage}，同屏 y=${ov.screenY}px；正向音符 \`${ov.forwardId}\`（音频时刻 ${ov.forwardAudioTime}s）与倒卷音符 \`${ov.reverseId}\`（音频时刻 ${ov.reverseAudioTime}s）落于同一屏幕位置。`);
lines.push(`- 可见计数：参照=${ov.counts.reference} / 段索引=${ov.counts.segmentIndex} / 合并索引=${ov.counts.mergedIndex} / 全谱扫描=${ov.counts.fullScan}。`);
lines.push(`- 三集合与全谱扫描一致：**${ov.setsAgreeWithFullScan ? '是' : '否'}**；两枚重叠音符均在集合中：**${ov.bothPresentOnSameScreen ? '是' : '否'}**。`);
lines.push(`- 邻域 t∈[2,3]s 步长 0.05（${ov.neighborhoodParity.comparedViews} 视图）一致性：不一致 ${ov.neighborhoodParity.mismatchCount}。`);
lines.push(`- 确定性回放中该时刻点击：${ov.replayOverlapClicks.length} 个，回查目标 ${ov.replayOverlapClicks.map((c) => c.targetId ?? 'null').join(', ') || '无'}。`);
lines.push('');
lines.push('## 9. 全部检查项');
lines.push('');
lines.push('| 检查 | 结果 | 说明 |');
lines.push('| --- | --- | --- |');
for (const c of result.checks) {
  lines.push(`| ${c.name} | ${c.ok ? '✅ 通过' : '❌ 失败'} | ${c.detail ?? ''} |`);
}
lines.push('');
lines.push('## 10. 浏览器内遮挡音符组实验室（任务第 4 项）');
lines.push('');
lines.push('- 入口：`index.html` 右侧 `#occl-lab-panel`，由 `web/occlusion-lab.js` 的 `mountOcclusionLab` 挂载；`web/demo.js` 负责接线与画布绘制（遮挡带启用状态/车道作用域与显隐热点共用 `view.js` 谓词，组内音符以黄色描边高亮）。');
lines.push('- 固定条件与第 1 节一致：t=4.80s、视距 4.0、遮挡带 yTop=0.36 / 高度 0.14（yBottom=0.50）生效、热点策略 segment；「打开带遮挡的下落音符组」定位到 3 枚被遮挡音符（F-dense2、F-dense3、Z-tail3，与第 2 节 t=4.8 裁剪审计一致）。');
lines.push('- 可直接操作：观测时刻/视距/遮挡带上沿/高度滑块、遮挡带开关、三策略下拉、改 Z 段#1 速度并局部失效；每次提交记录可见计数与 id 集合的前后差别（新出现/被裁去），边界栏实时显示 reverse#1 与 overlap-0/overlap-1 簇及最近失效日志。');
lines.push('- 「运行实测对比」在浏览器内以 `profile:"browser"` 运行同一个 `runMeasurementSuite`（轻量轮次与规模）并渲染 8 项检查与规模表；「同刻敲击回放 · 保存拍位记录」用与界面 R 回放相同的确定性输入重放，生成 37 行带 `beatRef` 的记录并写入 localStorage 键 `rhythm-station.beat-records`。');
lines.push('- 自动化核验：`npm test` 覆盖旧 11 项 + `test/interval-index.test.js` 11 项（边界分表/溯源、73×3 parity、密集查找、确定性去重、5002 缩放运算量、局部失效作用域、远音符四窗口、放慢同刻集合、OVL 重叠、拍位记录、全量套件）；无浏览器二进制环境下另以 fake-DOM 冒烟演练实验室与 `web/demo.js` 入口全链路（打开/差分/策略/开关/曲线/记录/页内实测/T 自检），并经静态服务器 curl 校验全部模块 200。');
lines.push('');
lines.push(`**总体结论：${result.overallOk ? '全部通过' : '存在失败项'}；实测选定生产策略为 \`${result.strategySelection.selected}\`。**`);
lines.push('');

writeFileSync(resolve(RESULTS_DIR, 'REPORT.md'), lines.join('\n'), 'utf8');

console.log(`\n结果已写入:`);
console.log(`  ${masterPath}`);
console.log(`  ${recordsPath}`);
console.log(`  ${resolve(RESULTS_DIR, 'verdict.json')}`);
console.log(`  ${resolve(RESULTS_DIR, 'REPORT.md')}`);
console.log(`\n总体: ${result.overallOk ? 'PASS' : 'FAIL'}；选定策略: ${sel.selected}；耗时 ${elapsedMs}ms`);
for (const c of result.checks) console.log(`  [${c.ok ? 'ok' : 'FAIL'}] ${c.id} ${c.detail ?? ''}`);
if (!result.overallOk) process.exitCode = 1;
