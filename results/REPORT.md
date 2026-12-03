# 多段倒卷区间索引 · 谱面显隐实测报告

- 任务：`20d1b0ba-0cd5-4b29-a106-b78f33238adf`
- 生成时间：2026-12-03T22:18:15.450Z
- 运行环境：Node v22.23.4 / linux / 21744ms
- 结果目录：`results/`（measurement-results.json 为全量数据，visibility-records.json 为拍位回指记录）

## 1. 固定测量条件（以现有 getVisibleNotes 计算为参照）

| 项 | 值 |
| --- | --- |
| 谱面 | occluded-fall-01（遮挡下落 · 倒卷与停拍），71 音符 / 2 轨 |
| 视口 | height=600px, judgeY=0.85, viewMiles=4 |
| 参照轨 | Z（视角里程随该轨音频时刻） |
| 观察区间 | t=0..18s 步长 0.25（73 个相同视图） |
| 密集段窗口 | t=4..8 步长 0.05；F 轨密集段 [4.2,7.8] 共 13 枚 |
| 重复测量 | 预热 12 网格 + 每策略 120 网格计时；热点前后另跑 3 批 × 60 网格 |
| 判定容差 | EPS=1e-9；正确性基准为独立实现的 fullScanVisibleNotes 全谱扫描 |

## 2. 两种索引路线实测与选择

候选：`reference`（旧热点：每轨反解合并区间 + 全量 filter/枚举）、`segment`（按速度段建立反向边界 + 有序音符二分）、`merged`（投影后合并多个时间区间 + 二分）。

### 样本谱 73 视图网格中位耗时

| 策略 | 中位/网格 | 均值 | 最小 | 单查询中位 | 相对参照 |
| --- | ---: | ---: | ---: | ---: | ---: |
| reference | 0.496ms | 0.5214ms | 0.4548ms | 6.795µs | 1.00x |
| segment | 0.3961ms | 0.4252ms | 0.3798ms | 5.426µs | 1.25x |
| merged | 0.3374ms | 0.3957ms | 0.3228ms | 4.622µs | 1.47x |

实测选定生产策略：**`segment`**（综合评分：segment=786.7071，merged=826.4532，总分更低者=segment，相对差 5.05%；规则：样本谱 73 个观察时刻的网格中位耗时 + 各放大规模网格中位耗时×2，取总分最小者；正确性必须全部一致。）。

### 密集段查找（F 轨 [4.2,7.8]，13 枚密集音符）

- 旧全谱 filter 查找：120.392 ns/次；二分范围查找：18.767 ns/次；提速 **6.42x**。
- 密集窗口 81 个视图网格（segment）：中位 0.4621ms/网格，单查询 5.705µs。

### 被裁去事件比对（裁剪审计）

- 全 73 个观察视图上，索引可见集合与按里程/屏幕/遮挡分类的全谱判定不一致时刻：**0**。
- t=4.8s：可见 24 / 时间窗裁去 42 / 屏幕外 0 / 遮挡裁去 3；遮挡裁去事件：F-dense2, F-dense3, Z-tail3。
- t=2.5s：可见 28 / 时间窗裁去 39 / 屏幕外 0 / 遮挡裁去 2；遮挡裁去事件：F-dense0, Z-tail1。
- t=12.5s：可见 26 / 时间窗裁去 40 / 屏幕外 0 / 遮挡裁去 3；遮挡裁去事件：F-dense1, F-dense2, Z-tail2。
- t=18s：可见 9 / 时间窗裁去 59 / 屏幕外 0 / 遮挡裁去 1；遮挡裁去事件：F-mid0。

## 3. 反向段 / 重叠段边界维护与局部失效

规范观察 t=4.8s，视角里程=3.2，里程窗口 [2.6, 6.6]。

反向段边界表（Z 轨 speed<0）：
- reverse#1: t∈[4,8] speed=-1 里程∈[0,4]
重叠（合并）边界簇：
- overlap-0: t∈[2.600,5.400] 成员段 [0(forward), 1(reverse)]
- overlap-1: t∈[10.600,17.600] 成员段 [2(forward), 3(stop), 4(forward)]

样本谱改 Z 段#1 速度 -1→-2（timeline version=1），显式局部失效日志：丢弃 [reverse#1, overlap:overlap-0]，重建 [reverse#1]；改后 37 个时刻与全扫不一致 **0**。
双反向段图作用域核验：改段#1 后失效日志未触及 reverse#3（保留键 [3]，重建后反向键 [3, 1]）；41 时刻全扫不一致 0。

包含最后一枚远音符 `far-last`（t=20/18，里程末端）的全扫核验：
- window-below-far（viewMileage=0）：远音符 y=-540px，全扫含=false 索引含=false 参照含=false，三集合一致=true
- window-mid（viewMileage=3）：远音符 y=-90px，全扫含=false 索引含=false 参照含=false，三集合一致=true
- window-edge-covers-far（viewMileage=3.6）：远音符 y=0px，全扫含=true 索引含=true 参照含=true，三集合一致=true
- camera-at-far（viewMileage=7）：远音符 y=510px，全扫含=true 索引含=true 参照含=true，三集合一致=true

边界项结论：**通过**。

## 4. 热点修改前后重复测量（相同输入与观察区间）

生产默认策略：`segment`。每批使用完全相同的 73 个相同观察视图。

| 批次 | 修改前参照中位 | 修改后索引中位 | 提速 | 参照运算量(每网格) | 索引运算量(每网格) | 签名一致 |
| ---: | ---: | ---: | ---: | --- | --- | --- |
| 1 | 0.4675ms | 0.3988ms | 1.17x | intervalComputations=146 noteFilterScans=10074 notesExamined=5037 intervalComparisons=6538 occluderChecks=1973 visibleNotes=1723 clippedByOccluder=250 clippedByTime=3064 | segmentEvaluations=438 timeRangeCount=384 binarySearchComparisons=3906 notesFetched=1973 candidateNotes=1973 occluderChecks=1973 visibleNotes=1723 clippedByOccluder=250 | 是 |
| 2 | 0.4584ms | 0.3824ms | 1.2x | intervalComputations=146 noteFilterScans=10074 notesExamined=5037 intervalComparisons=6538 occluderChecks=1973 visibleNotes=1723 clippedByOccluder=250 clippedByTime=3064 | segmentEvaluations=438 timeRangeCount=384 binarySearchComparisons=3906 notesFetched=1973 candidateNotes=1973 occluderChecks=1973 visibleNotes=1723 clippedByOccluder=250 | 是 |
| 3 | 0.4551ms | 0.3828ms | 1.19x | intervalComputations=146 noteFilterScans=10074 notesExamined=5037 intervalComparisons=6538 occluderChecks=1973 visibleNotes=1723 clippedByOccluder=250 clippedByTime=3064 | segmentEvaluations=438 timeRangeCount=384 binarySearchComparisons=3906 notesFetched=1973 candidateNotes=1973 occluderChecks=1973 visibleNotes=1723 clippedByOccluder=250 | 是 |

## 5. 同一高速谱放慢播放

放大高速谱 scaled-2000-high-7（2002 音符，里程速度×2），时钟 x1 与 x0.5 各跑一次完整回放：判定总量一致=true，快照行数 49/49，拍位覆盖缺失 0。
在 **49 个完全相同的音乐拍位时刻**（0..24s 每 0.5s）比对可见集合（段索引 vs 参照 vs 全扫）：不一致 **0**；另在 25 个整秒视图上 parity 不一致 0。结论：**放慢播放不改变同一音乐时刻的可见集合**。

拍位时刻可见计数序列（每 4 拍节选）：

| 拍位 | 时刻 s | 可见数 | 一致 |
| --- | ---: | ---: | --- |
| bar1.beat1 | 0 | 243 | 是 |
| bar2.beat1 | 2 | 301 | 是 |
| bar3.beat1 | 4 | 355 | 是 |
| bar4.beat1 | 6 | 355 | 是 |
| bar5.beat1 | 8 | 301 | 是 |
| bar6.beat1 | 10 | 243 | 是 |
| bar7.beat1 | 12 | 301 | 是 |
| bar8.beat1 | 14 | 355 | 是 |
| bar9.beat1 | 16 | 355 | 是 |
| bar10.beat1 | 18 | 171 | 是 |
| bar11.beat1 | 20 | 145 | 是 |
| bar12.beat1 | 22 | 135 | 是 |
| bar13.beat1 | 24 | 80 | 是 |

## 6. 数据规模放大：运算量与可见计数

| 音符数 | 视图数 | 参照中位 | segment 中位 | merged 中位 | 参照 notesExamined/网格 | segment 二分比较/网格 | 中点可见计数(参/段/并/扫) | 计数一致 |  parity 不一致 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | ---: |
| 66 | 25 | 0.457ms | 0.2534ms | 0.0998ms | 1650（过滤扫描 3300） | 1368（取候选 445） | 17/17/17/17 | 是 | 0 |
| 1002 | 25 | 2.4205ms | 1.2143ms | 1.1758ms | 25050（过滤扫描 50100） | 2342（取候选 7006） | 333/333/333/333 | 是 | 0 |
| 5002 | 25 | 14.9135ms | 8.2825ms | 7.8843ms | 125050（过滤扫描 250100） | 2968（取候选 35074） | 1684/1684/1684/1684 | 是 | 0 |
| 20002 | 25 | 72.2691ms | 41.5016ms | 41.5064ms | 500050（过滤扫描 1000100） | 3485（取候选 139892） | 6719/6719/6719/6719 | 是 | 0 |
| 100002 | 25 | 473.8796ms | 341.9037ms | 362.3916ms | 2500050（过滤扫描 5000100） | 4102（取候选 702388） | 33437/33437/33437/33437 | 是 | 0 |

## 7. 相同敲击时刻回放与拍位回指记录

使用与界面 R 回放完全相同的确定性输入（4 个敲击）重放遮挡下落组，生成 37 行可见计数记录，每行带 `beatRef`（如 bar1.beat2）、小节/拍内位置与同拍位音符 id；完整数据见 `results/visibility-records.json`。判定：P=3 G=0 M=66。

敲击时刻 → 拍位：
- t=11.560s Z 轨 y=510.0px → bar6.beat4
- t=12.600s Z 轨 y=510.0px → bar7.beat2
- t=2.500s F 轨 y=510.0px → bar2.beat2
- t=2.500s Z 轨 y=510.0px → bar2.beat2

记录前 8 行：

| seq | 时间 | 拍位 | 视距 | 可见数 | 同拍音符 |
| ---: | ---: | --- | ---: | ---: | --- |
| 0 | 0.0167 | bar1.beat1 | 4 | 24 |  |
| 1 | 0.5 | bar1.beat2 | 4 | 28 | F-e0,Z-up0 |
| 2 | 1 | bar1.beat3 | 4 | 30 | F-e1,Z-up1 |
| 3 | 1.5 | bar1.beat4 | 4 | 25 | F-e2,Z-up2 |
| 4 | 2 | bar2.beat1 | 4 | 28 | F-e3,Z-up3 |
| 5 | 2.5 | bar2.beat2 | 4 | 28 | OVL-F |
| 6 | 3 | bar2.beat3 | 4 | 26 | F-e5,Z-up5 |
| 7 | 3.5 | bar2.beat4 | 4 | 25 | F-e6,Z-up6 |

## 8. 同刻倒向轨 + 正向轨重叠核验（记入本结果）

- 时刻 t=2.5s，共享里程 m=2.5，同屏 y=509.97px；正向音符 `OVL-F`（音频时刻 2.5002s）与倒卷音符 `OVL-R`（音频时刻 5.5s）落于同一屏幕位置。
- 可见计数：参照=28 / 段索引=28 / 合并索引=28 / 全谱扫描=28。
- 三集合与全谱扫描一致：**是**；两枚重叠音符均在集合中：**是**。
- 邻域 t∈[2,3]s 步长 0.05（21 视图）一致性：不一致 0。
- 确定性回放中该时刻点击：2 个，回查目标 OVL-F, null。

## 9. 全部检查项

| 检查 | 结果 | 说明 |
| --- | --- | --- |
| 样本谱全时间轴索引集合与全谱扫描一致 | ✅ 通过 | 73 视图 × 3 策略 |
| 裁剪事件分类与索引可见集合一致 | ✅ 通过 | 不一致时刻 0 |
| 反向/重叠边界分表维护，改曲线局部失效且全扫核验通过（含最后远音符） | ✅ 通过 |  |
| 高速谱常速/放慢在相同音乐时刻可见集合一致 | ✅ 通过 | 49 个精确拍位时刻，不一致 0；回放稳定=true |
| 同刻倒向+正向轨可见集合与全谱扫描一致（OVL-F/OVL-R） | ✅ 通过 |  |
| 放大各规模三策略可见计数一致 | ✅ 通过 |  |
| 修改热点后相同输入/观察区间重复测量签名一致 | ✅ 通过 |  |
| 拍位回指记录生成完整 | ✅ 通过 |  |

## 10. 浏览器内遮挡音符组实验室（任务第 4 项）

- 入口：`index.html` 右侧 `#occl-lab-panel`，由 `web/occlusion-lab.js` 的 `mountOcclusionLab` 挂载；`web/demo.js` 负责接线与画布绘制（遮挡带启用状态/车道作用域与显隐热点共用 `view.js` 谓词，组内音符以黄色描边高亮）。
- 固定条件与第 1 节一致：t=4.80s、视距 4.0、遮挡带 yTop=0.36 / 高度 0.14（yBottom=0.50）生效、热点策略 segment；「打开带遮挡的下落音符组」定位到 3 枚被遮挡音符（F-dense2、F-dense3、Z-tail3，与第 2 节 t=4.8 裁剪审计一致）。
- 可直接操作：观测时刻/视距/遮挡带上沿/高度滑块、遮挡带开关、三策略下拉、改 Z 段#1 速度并局部失效；每次提交记录可见计数与 id 集合的前后差别（新出现/被裁去），边界栏实时显示 reverse#1 与 overlap-0/overlap-1 簇及最近失效日志。
- 「运行实测对比」在浏览器内以 `profile:"browser"` 运行同一个 `runMeasurementSuite`（轻量轮次与规模）并渲染 8 项检查与规模表；「同刻敲击回放 · 保存拍位记录」用与界面 R 回放相同的确定性输入重放，生成 37 行带 `beatRef` 的记录并写入 localStorage 键 `rhythm-station.beat-records`。
- 自动化核验：`npm test` 覆盖旧 11 项 + `test/interval-index.test.js` 11 项（边界分表/溯源、73×3 parity、密集查找、确定性去重、5002 缩放运算量、局部失效作用域、远音符四窗口、放慢同刻集合、OVL 重叠、拍位记录、全量套件）；无浏览器二进制环境下另以 fake-DOM 冒烟演练实验室与 `web/demo.js` 入口全链路（打开/差分/策略/开关/曲线/记录/页内实测/T 自检），并经静态服务器 curl 校验全部模块 200。

**总体结论：全部通过；实测选定生产策略为 `segment`。**
