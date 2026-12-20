# 成就与称号 · 详细设计

> 版本 v1.0 ｜ 2026-12-20 ｜ 基线 main `d0cfc5b`（工作区 `86f5eec`，仅缓存版本差异）
> 交付范围：**只出设计与落地清单，不改代码、不部署**
> 关联设计稿：`season-achievement-ui/02-achievement-title.html`、`SPEC.md` §3（成就与称号）
> 已确认产品决策：段位不细分星星；赛季奖励不含限定遗物（金币 / 钻石 / 称号）；队伍上限 5 人；观战延迟 3.5s、回放保留 7 天

---

## 0. 结论先行

| 编号 | 结论 | 理由 |
|---|---|---|
| A1 | 成就系统**完全服务端权威**，客户端只发「查询 / 领取 / 佩戴」三类请求，**不接收任何进度上报** | 现有 `daily.js` 已是同构模式，进度一旦可由客户端上报即等于可刷 |
| A2 | 新增独立模块 `mp/achievements.js` + `mp/mod-registry.js`，`server.js` 只加 **3 行**（`require` / 注册 / 分发，外加可选的退出 `flush`），**不动 switch 内的任何 case** | 现有 `handleMessage` 的 `switch` 已 800+ 行，继续加 case 会与并行开发冲突 |
| A3 | 状态独立落盘 `data/achievement-state.json`；称号写入 `profiles.achTitles / achWorn`，**不复用也不覆盖 `seasonTitle`** | `season.js` 的 `seasonTitle` 表示「当前赛季称号」，语义是赛季结算快照；成就称号是终身收藏，混用会在跨季时互相覆盖 |
| A4 | 称号**单槽位**，且赛季称号在首次登录时**一次性并入**同一称号库（只读导入，不改赛季逻辑） | 设计稿要求「三处展示位共用 `renderTitlePill`」，多槽位会让展示规则发散 |
| A5 | 称号属性加成采用**加成点预算制**：珍 3 点 / 秘 4 点 / 绝 6 点，1 点 = 0.5% 单属性；PvE 全额，PvP 减半且封顶 1.5% | 需要「有获得感但不破坏竞技公平」；用预算制而不是逐条配数值，避免 30 条成就后期数值失控 |
| A6 | 首批 30 条：探索 6 / 战斗 6 / 社交 5 / 家园 5 / 拍卖 4 / 竞技 4，其中 9 条产出称号 | 与设计稿 6 个分类 tab 对齐，且每个分类都有可验证的事件源 |
| A7 | 联机可达上限是 **99 层**（`hall.enterFloor` 明确拒绝 `>99`），所以「登顶」类成就按 99 层判定，100 层只在单机档案 `maxFloor` 中出现 | 直接照设计稿写 100 层会导致该成就**永远无法达成** |

---

## 1. 基线事实（已核对代码）

| 事实 | 位置 |
|---|---|
| 消息分发是单个大 `switch (t)`，大厅分支 600+ 行，`default: break` 在 1082 行 | `mp/server.js:497-1083` |
| 现有「事件驱动 + 独立落盘 + 幂等领取」的参考实现 | `mp/daily.js`（`bump`/`claimTask`/`schedulePush`） |
| 击杀埋点已存在，且带 `m.dead` 去重、`respawned` 重生标记、`m.mon.tier` 分级 | `mp/hall.js:1502-1545`（`daily.onKill` 在 1538） |
| 清层埋点已存在，带「本层所有真人各计一次」 | `mp/hall.js:1802-1815`（`daily.onFloorClear` 在 1812） |
| 竞技结算唯一收口，含 `practice`（AI/陪练）判定与 `season.recordArena` | `mp/arena.js:1101-1145` |
| 组队入队埋点 | `mp/hall.js:2818`（AI 入队）、`mp/hall.js:2873`（真人入队） |
| 客户端属性校验会用「服务端 stats vs 客户端上报」比对，不一致就下发 notice | `mp/hall.js` 的 `statsMismatch`（`mp/heroes.js`）与 `makePlayer` 内调用 |
| 赛季称号写入 `seasonTitle`，库表 `seasonTitles`，上限 20 条 | `mp/season.js:154-174`、`TITLE_KEEP=20` |
| 资料卡已有 `card.season = season.profileOf(pid)`，是称号展示的天然挂点 | `mp/social.js:276` |
| 钱包 `credit/debit` **不按 refId 去重**，幂等必须由业务侧保证 | `mp/wallet.js:83-101` |
| 公开身份脱敏在出站统一做、入站按白名单键还原 | `mp/pubid.js:PEER_KEYS` |
| 服务器每 4 小时一个掉落周期，`cycle` 可作为「首杀」类计数口径 | `mp/hall.js:CYCLE_MS` |

---

## 2. 模块与文件规划

```
mp/
├── achievements.js          # 新增：成就与称号（约 700 行，单文件闭环）
├── mod-registry.js          # 新增：极简消息模块注册表（约 40 行）
├── data/
│   └── achievement-config.json   # 可选：30 条配置外置（缺省用模块内 DEFAULT_ACHS）
└── test/
    └── achievements.test.js      # 新增：纯逻辑单测（node mp/test/achievements.test.js）
data/                        # QM_DATA_DIR
├── achievement-state.json   # 运行时状态（临时文件 + rename 原子落盘）
└── achievement-journal.json # 审计流水（领取/称号变更，环形 5000 条，P1）
```

设计约束（与现有模块一致）：

- CommonJS、零第三方依赖、Node 14 兼容（不用 `?.` / `??`）。
- 落盘只走「临时文件 + rename」，参照 `mp/season.js` 的 `save()`。
- 不修改 `store.js` 的 `FILES` 表；模块自己算 `path.join(store.DATA_DIR, ...)`。

---

## 3. 分类与首批 30 条清单

### 3.1 分类定义

| cat | 名称 | 设计稿 tab | 语义 |
|---|---|---|---|
| `explore` | 探索 | 探索 | 楼层推进、开箱、洞窟 |
| `battle` | 战斗 | 战斗 | 击杀、精英/BOSS、暴击、回合制胜利 |
| `social` | 社交 | 社交 | 好友、发言、交易、救援 |
| `home` | 家园 | 家园 | 发布、拜访、点赞、被拜访、模板 |
| `trade` | 拍卖 | 拍卖 | 拍卖行与摆摊的买卖、竞价 |
| `arena` | 竞技 | 竞技 | 排位场次、胜场、连胜、段位 |

> 注：设计稿的「拍卖」分类服务端合并统计 `auction`（拍卖行）与 `stalls`（摆摊），对外仍展示为「拍卖」，避免玩家分不清两个入口。

### 3.2 稀有度与条目

稀有度 `grade`：1 凡 / 2 珍 / 3 秘 / 4 绝（对应设计稿 `data-rarity`）。每条固定 **10 成就点**，总计 300 点。

| # | id | 分类 | 名称 | 达成条件（展示文案） | 计数器 | 目标 | grade | 奖励 | 称号 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `ex_step` | 探索 | 初见千层 | 首次进入联机楼层 | `enterFlag` | 1 | 1 | 100 金 | — |
| 2 | `ex_f10` | 探索 | 十层灯火 | 抵达第 10 层 | `floorMax` | 10 | 1 | 150 金 | — |
| 3 | `ex_f30` | 探索 | 三十层风 | 抵达第 30 层 | `floorMax` | 30 | 1 | 250 金 | — |
| 4 | `ex_f60` | 探索 | 半塔之上 | 抵达第 60 层 | `floorMax` | 60 | 2 | 400 金 + 2 钻 | — |
| 5 | `ex_f99` | 探索 | 千层之巅 | 抵达第 99 层（联机上限） | `floorMax` | 99 | 4 | 1200 金 + 10 钻 | `t_climber` 登临者（秘） |
| 6 | `ex_chest` | 探索 | 开箱成瘾 | 累计开启宝箱 50 次 | `chestOpen` | 50 | 2 | 300 金 | — |
| 7 | `bt_k100` | 战斗 | 百战余生 | 累计击杀魔物 100 只 | `kill` | 100 | 1 | 200 金 | — |
| 8 | `bt_k1000` | 战斗 | 千斩 | 累计击杀魔物 1000 只 | `kill` | 1000 | 3 | 800 金 + 5 钻 | `t_slayer` 千斩（秘） |
| 9 | `bt_elite` | 战斗 | 破甲者 | 击杀精英魔物 50 只 | `killElite` | 50 | 2 | 400 金 | — |
| 10 | `bt_boss` | 战斗 | 屠龙者 | 击杀区域首领 20 只 | `killBoss` | 20 | 4 | 1000 金 + 8 钻 | `t_dragon` 屠龙（绝） |
| 11 | `bt_crit` | 战斗 | 会心一击 | 累计暴击 500 次 | `crit` | 500 | 2 | 350 金 | — |
| 12 | `bt_tb` | 战斗 | 同心破阵 | 回合制组队战斗胜利 20 场 | `tbWin` | 20 | 2 | 500 金 | — |
| 13 | `so_friend1` | 社交 | 初识 | 添加 1 位好友 | `friendMax` | 1 | 1 | 100 金 | — |
| 14 | `so_friend10` | 社交 | 知交满座 | 好友达到 10 位 | `friendMax` | 10 | 2 | 400 金 | `t_friend` 知交（珍） |
| 15 | `so_chat100` | 社交 | 言谈有物 | 世界/队伍频道发言 100 条 | `chat` | 100 | 1 | 250 金 | — |
| 16 | `so_trade10` | 社交 | 以物易物 | 完成玩家交易 10 次 | `tradeDone` | 10 | 2 | 300 金 | — |
| 17 | `so_rescue10` | 社交 | 生死相托 | 救援倒地队友 10 次 | `rescue` | 10 | 3 | 600 金 + 3 钻 | `t_aid` 援手（珍） |
| 18 | `hm_pub1` | 家园 | 安家落户 | 首次发布家园 | `homePublish` | 1 | 1 | 150 金 | — |
| 19 | `hm_visit20` | 家园 | 登门 | 拜访他人家园 20 次 | `homeVisit` | 20 | 2 | 300 金 | — |
| 20 | `hm_like50` | 家园 | 不吝赞赏 | 为他人点赞 50 次 | `homeLike` | 50 | 1 | 200 金 | — |
| 21 | `hm_guest10` | 家园 | 门庭若市 | 自己家园被拜访 10 次 | `homeGuest` | 10 | 3 | 800 金 + 5 钻 | `t_host` 雅居之主（秘） |
| 22 | `hm_tpl5` | 家园 | 匠心布置 | 应用家园模板 5 次 | `homeTpl` | 5 | 1 | 200 金 | — |
| 23 | `au_sell1` | 拍卖 | 初试买卖 | 首次售出物品 | `auSell` | 1 | 1 | 150 金 | — |
| 24 | `au_sell20` | 拍卖 | 富甲一方 | 累计售出 20 单（拍卖 + 摆摊） | `auSell` | 20 | 4 | 1500 金 + 12 钻 | `t_merchant` 陶朱（绝） |
| 25 | `au_buy20` | 拍卖 | 慧眼识珍 | 累计买入 20 单 | `auBuy` | 20 | 2 | 500 金 | — |
| 26 | `au_bidwin10` | 拍卖 | 一锤定音 | 竞价成交 10 次 | `auBidWin` | 10 | 3 | 600 金 + 3 钻 | — |
| 27 | `ar_play1` | 竞技 | 初登赛场 | 完成 1 场排位 | `arenaPlayed` | 1 | 1 | 150 金 | — |
| 28 | `ar_win50` | 竞技 | 五十胜 | 排位累计胜利 50 场 | `arenaWin` | 50 | 3 | 900 金 + 6 钻 | — |
| 29 | `ar_streak5` | 竞技 | 势如破竹 | 最高连胜达到 5 | `arenaStreak` | 5 | 2 | 500 金 | `t_streak` 连胜者（珍） |
| 30 | `ar_tier` | 竞技 | 金石为开 | 达到黄金段位 | `arenaTier` | 4 | 3 | 700 金 + 4 钻 | `t_gold` 金石为开（秘） |

> 段位映射：`arenaTier` 存 1..8（凡铁=1 … 王者=8），目标 4 = 黄金，与 `season.js:TIERS` 顺序严格一致，**不引入星星**（已确认产品决策）。

### 3.3 称号清单（9 条）

| 称号 id | 名称 | 稀有度 | 来源成就 | 加成（预算制） |
|---|---|---|---|---|
| `t_climber` | 登临者 | 秘 | `ex_f99` | 生命 +2% |
| `t_slayer` | 千斩 | 秘 | `bt_k1000` | 攻击 +2% |
| `t_dragon` | 屠龙 | 绝 | `bt_boss` | 攻击 +3% |
| `t_friend` | 知交 | 珍 | `so_friend10` | 生命 +1.5% |
| `t_aid` | 援手 | 珍 | `so_rescue10` | 防御 +1.5% |
| `t_host` | 雅居之主 | 秘 | `hm_guest10` | 生命 +2% |
| `t_merchant` | 陶朱 | 绝 | `au_sell20` | 生命 +3% |
| `t_streak` | 连胜者 | 珍 | `ar_streak5` | 攻击 +1.5% |
| `t_gold` | 金石为开 | 秘 | `ar_tier` | 防御 +2% |

---

## 4. 触发事件与计数口径

### 4.1 计数器字典

| 计数器 | 语义 | 更新方式 | 唯一可信来源 |
|---|---|---|---|
| `enterFlag` | 是否进过联机楼层 | `max(1)` | `Hall.enterFloor` 成功分支 |
| `floorMax` | 历史最高层（高水位） | `max` | `Floor.checkStairsOpen` / `enterFloor` 成功后取 `maxFloor` |
| `chestOpen` | 开箱次数 | 累加 | `handleChestOpen`（`server.js`）成功且 `total>0` |
| `kill` | 真人击杀数 | 累加 | `Floor.killMonster`（`hall.js:1538` 前） |
| `killElite` | tier==1 击杀 | 累加 | 同上，`m.mon.tier===1` |
| `killBoss` | tier>=2 击杀 | 累加 | 同上，`m.mon.tier>=2` |
| `crit` | 暴击次数 | 累加 | `Floor.attack` / `teambattle` 伤害结算中 `crit` 为真 |
| `tbWin` | 回合制战斗胜利 | 累加 | `BattleManager.finish`（队伍胜，逐成员计） |
| `friendMax` | 好友数高水位 | `max` | `Social.friendAdd` / `friendAccept` 成功 |
| `chat` | 发言条数 | 累加 | `Social.chatSend` 且频道为世界 / 队伍 |
| `tradeDone` | 完成交易次数 | 累加 | `Social.ready` 双方就绪并互换成功 |
| `rescue` | 救援成功次数 | 累加 | `teambattle` 救援成功（目标≠自己） |
| `homePublish` | 发布家园次数 | 累加 | `HomeManager.publish` 成功 |
| `homeVisit` | 拜访他人家园次数 | 累加（按 visitId 去重） | `HomeManager.enter` 成功（目标≠自己） |
| `homeLike` | 点赞次数 | 累加（按 homePid+day 去重） | `HomeManager.like` 成功 |
| `homeGuest` | 自家被拜访次数 | 累加（按 visitId 去重） | `HomeManager.enter` 成功时给房主计 |
| `homeTpl` | 应用模板次数 | 累加 | `HomeManager.applyTemplate` 成功 |
| `auSell` | 售出单数 | 累加 | 拍卖 `sold` 与 `stalls.buy` 成交分支 |
| `auBuy` | 买入单数 | 累加 | 拍卖立即购买/竞价成交、摆摊购买 |
| `auBidWin` | 竞价成交次数 | 累加 | 拍卖竞价结算成功分支 |
| `arenaPlayed` | 排位场次 | 累加 | `arena.finish` 内 `season.recordArena` 成功且非 `practice` |
| `arenaWin` | 排位胜场 | 累加 | 同上且 `winnerPid===pid` |
| `arenaStreak` | 最高连胜 | `max` | 同上，取 `seasonRes.streak` |
| `arenaTier` | 最高段位序号 | `max` | `season.profileOf(pid).tier.id` 映射到 1..8 |

### 4.2 口径细则（必须按此实现，否则会出现「刷得动」）

1. **只认真人**：`isBot(pid)` = `/^ai[_:]/` 或 `p.bot`，AI 击杀 / AI 入队 / AI 交易一律不计（与 `daily.js:isBot` 一致）。
2. **只认首杀**：`kill/killElite/killBoss` 仅在 `m.first !== false` 时累加吗？—— **不**。战斗类成就统计「击杀数量」，重生怪也算；「首杀」语义留给掉落系统。但 `m.dead` 去重必须保留（`killMonster` 已有），因此同一次击杀不会重复计数。
3. **洞窟 / 副本计入探索与战斗**（`floor.cave`、`floor.inst`），**不计入 `floorMax`**（它们不改变楼层推进）。
4. **竞技只认排位**：`practice=true`（对手是 AI / 陪练）不计场次与胜场，但**计入** `arenaTier` 观察（段位本身不会被练习赛推高）。
5. **拍卖/摆摊只认成交**：`auSell/auBuy/auBidWin` 在「资金与物品均已结算」后累加；取消、流拍、退款、撤单不计。**排除自买自卖**（`sellerPid===buyerPid`，含同账号 `auth` 关联）。
6. **交易只认 `tradeDone`**：双方 `ready` 且物品/金币互换成功；任一方取消不计。
7. **家园去重**：`homeVisit` 按 `visitId`；`homeGuest` 按 `visitId` 计给房主；`homeLike` 每「访客-房主-自然日」最多 1 次（与 `homeSocial.voterDay` 一致）。
8. **发言**：仅 `world` / `team`，长度 2–80 字；私聊不计数（避免刷私聊）；同文 10 秒内不重复计数（`social` 已有 DUP 限流，命中即不计数）。
9. **高水位类**（`floorMax/friendMax/arenaStreak/arenaTier`）只增不减。

### 4.3 事件到计数器的映射（实现层）

```js
/* achievements.js 内部：计数器 -> 成就 id 倒排索引，避免每次事件遍历 30 条 */
this.byCounter = { kill: ['bt_k100','bt_k1000'], killElite: ['bt_elite'], /* ... */ };
```

事件入口统一为：

```js
ach.on(pid, counter, deltaOrValue, opts)
// deltaOrValue 语义由计数器 kind 决定：'add' 累加，'max' 取大
// opts = { bizId, floor, tier, practice, self, src }
```

---

## 5. 解锁、领取与幂等

### 5.1 时序

```
事件源(hall/arena/home/auction/social)
   │  ach.on(pid, counter, n, {bizId})
   ▼
bump()  ──►  counters 更新（内存）
   │
   ├─► evaluate(pid, counter)  仅遍历该 counter 关联的 1~3 条成就
   │        │ 达标且未解锁
   │        ▼
   │     u[achId] = { at }        ← 先落标记
   │     schedulePush(pid)        ← 300ms 合并推送
   │
   └─► saveDebounced()            ← 1500ms 合并落盘
```

领取：

```
客户端 achClaim{id}
   ▼
校验 id 合法 → 已解锁？ → 未领取？ → 限频(300ms)
   ▼
u[id].cl = 1 先写「已领取」标记（内存 + 立即落盘）
   ▼
wallet.credit(pid, reward, 'achievement', 'ach:'+id)   ← 金币/钻石
   ▼
奖励含称号 → grantTitle()（按称号 id 幂等，重复不重复入库）
   ▼
失败(如钱包异常) → 回滚 u[id].cl
   ▼
achAck { ok, id, gold, diamond, title?, state }
```

**幂等边界（关键）**：`wallet.credit` 不按 `refId` 去重（`mp/wallet.js:83`），所以：

- 必须先写 `cl` 标记、再发钱；任何「先发钱后写标记」的实现都会在断线重试时双发。
- `cl` 标记落盘失败时，回滚内存标记并返回 `E_ACH_RATE`，让客户端重试。
- 同一 `id` 的第二次请求直接返回 `ALREADY`（与 `daily.claimTask` 一致），不算错误。

### 5.2 解锁推送

- 单次事件可能解锁多条（如 `bt_k1000` 同时带 `bt_k100` 已解锁），推送内容为数组，最多 3 条；超出部分客户端按设计稿「进红点」处理。
- 推送帧 `achUnlocked { rows: [{id,name,cat,grade,reward,title}], points, serverNow }`，客户端负责排队播 1.2s 间隔弹窗。

---

## 6. 防刷与限流

| 风险 | 手段 |
|---|---|
| 客户端伪造进度 | 无 `achReport` 类上行；所有计数器只由服务端事件累加；上行仅 `achState/achClaim/achWear` |
| 重复击杀刷数 | 复用 `killMonster` 的 `m.dead` 去重；一次 `killMonster` 只产生一次事件 |
| 自买自卖刷 `auSell/auBuy` | `sellerPid===buyerPid` 直接跳过；同账号 `auth` 关联（`authId` 相同）也跳过 |
| 低价对刷 | 成交额门槛：拍卖/摆摊/交易单笔 ≥ 200 金币（含税后）才计数；低于门槛只走经济，不计成就 |
| 家园互刷 | `homeVisit/homeGuest` 按 `visitId` 去重 + 每日每对玩家 1 次；`homeLike` 每「访客-房主-日」1 次；`homeGuest` 每日上限 30 |
| 聊天刷屏 | 只计 `world/team`，长度 ≥2，命中 `social` 的 2s/重复限流即不计数；单日上限 100 条 |
| 交易对刷 | `tradeDone` 需双方就绪且金额/物品总价值 ≥ 200 金币；每日上限 20 次 |
| 重复领取 | `u[id].cl` 标记 + `ALREADY` 返回；限频 300ms |
| 事件重放/重连 | `bizId` 去重（内存 LRU 256/人，TTL 24h）：`kill:<floor>:<monId>:<deadAt>`、`visit:<visitId>`、`order:<listingId>`、`trade:<tradeId>` |
| 称号加成被滥用 | 单槽位 + 预算上限 + PvP 减半封顶，见 §7 |
| 接口洪泛 | 每连接 10s 内 `achState` ≤ 10 次、`achClaim` ≤ 20 次，超限 `RATE`（复用 `moderation` 思路，模块内自建滑动窗口） |

---

## 7. 称号：加成、佩戴与展示

### 7.1 属性加成上限（预算制）

| 稀有度 | 预算点 | 单属性上限 | 说明 |
|---|---|---|---|
| 凡 | 0 | — | 仅收藏 |
| 珍 | 3 | 1.5% | 单条属性 |
| 秘 | 4 | 2.0% | 单条属性 |
| 绝 | 6 | 3.0% | 单条属性 |

规则：

1. **只生效一个称号**（`profiles.achWorn` 单槽），不存在叠加。
2. 1 点 = 该属性 +0.5%；只允许 `atk`（atkMin/atkMax 同乘）、`hp`（hpMax）、`def`（defMin/defMax 同乘）三种，禁止速度/暴击/幸运（这三项对战斗节奏影响过大）。
3. **PvE / 大厅层**全额；**PvP**（竞技场 1v1、KOF、同屏团队战）**减半且总上限 1.5%**。
4. 赛季称号（`seasonTitles` 导入项）**不加属性**，`effect.pct = 0`，避免赛季奖励变成数值付费点。
5. 加成不参与 `statsMismatch` 反作弊比对：服务端保留 `p.baseStats`（纯 `computeStats` 结果）用于比对，`p.stats` 为叠加称号后的展示值。

实现点（共 3 处属性重算收口）：

```js
/* ① hall.js makePlayer（makePlayer 内 computeStats 之后）
   ② hall.js reattachPlayer（重连重算之后）
   ③ server.js:288 updateStats()（客户端同步属性时，先比对再叠加）
   注意：hall.setHero（2234）只改 hero 字段、不重算属性，不是收口点 */
const base = computeStats(build, hero, level);
p.baseStats = base.stats;                       // 反作弊比对基准（与客户端上报比这一份）
p.stats = ach.applyTitleBonus(pid, base.stats); // 叠加称号（封顶后）
p.titleBuff = ach.titleBuffOf(pid);             // {stat, pct} 供 UI 展示
```

`applyTitleBonus` 必须是**纯函数 + 深拷贝**，不允许原地改 `base.stats`（`Floor` 多玩家共享 `stats` 引用的情况要避免污染）。

### 7.2 佩戴

- 请求 `achWear { id }`；`id===''` 表示卸下。
- 校验：必须已拥有（`t` 或导入的赛季称号）。
- 佩戴立即生效：重算 `p.stats`（`p.baseStats` → 叠加），推送 `statsAck` + `achWearAck`。
- 断线重连不丢失（`achWorn` 落 `profiles`）。

### 7.3 三处展示位

| 位置 | 数据字段 | 服务端改动点 | 客户端 |
|---|---|---|---|
| 资料卡（名下方） | `profileCard.card.title = {id,name,rarity,color}` | `mp/social.js:225-279` `card()` 内追加一行 | `renderTitlePill(title, 'card')` |
| 聊天（名字右侧） | 消息 `from.title` | `mp/social.js:807-811` 组包时带上 | `renderTitlePill(title, 'chat')` |
| 排行榜（名称下方第二行） | 行内 `title` | `mp/rank.js` 组装真人行时取 `titleOf(pid)` | 名次 34 宽、分数右对齐不动 |

性能注意：排行榜每页 20 行、60s 缓存，`titleOf` 是 O(1) 内存查表，可接受；**不要**在排行榜里读 `store.profile`（会产生 20 次磁盘/内存档案读取）。

### 7.4 赛季称号并入（一次性）

- 触发：`achState` 首次访问或登录后首次 `hall`。
- 条件：`store.profile(pid).seasonTitles` 存在且 `achImportAt` 为空。
- 行为：把 `seasonTitles` 逐条写入 `ach.t`，`src:'season'`、`rarity:3`、`effect:{stat:'hp',pct:0}`；**不改 `seasonTitle`、不清 `seasonTitles`**（赛季面板仍按原逻辑读取）。
- 写入 `achImportAt` 保证只做一次；失败不影响主流程（下次再试）。

---

## 8. 服务端数据结构

### 8.1 运行时状态 `data/achievement-state.json`

```json
{
  "v": 1,
  "seq": 0,
  "players": {
    "p_7f3a91": {
      "at": 1766232000000,
      "c": {
        "kill": 1284, "killElite": 61, "killBoss": 22, "crit": 540,
        "floorMax": 63, "chestOpen": 57, "tbWin": 24, "friendMax": 12,
        "chat": 143, "tradeDone": 11, "rescue": 13,
        "homePublish": 2, "homeVisit": 26, "homeLike": 58, "homeGuest": 11,
        "homeTpl": 6, "auSell": 22, "auBuy": 9, "auBidWin": 11,
        "arenaPlayed": 74, "arenaWin": 51, "arenaStreak": 5, "arenaTier": 4,
        "enterFlag": 1
      },
      "u": {
        "bt_k100":  { "at": 1766000000000, "cl": 1, "ct": 1766000100000 },
        "bt_k1000": { "at": 1766230000000, "cl": 0 }
      },
      "t": {
        "t_slayer": { "at": 1766230000000, "src": "bt_k1000" },
        "s07_king": { "at": 1765000000000, "src": "season", "rarity": 3 }
      },
      "w": "t_slayer",
      "d": { "kill": "kill:63:912:1766231500000" }
    }
  }
}
```

字段说明：

| 字段 | 含义 |
|---|---|
| `at` | 记录最后活跃时间（用于冷数据裁剪） |
| `c` | 计数器（number） |
| `u` | 已解锁成就：`at` 解锁时间、`cl` 是否已领取、`ct` 领取时间 |
| `t` | 已拥有称号（含赛季导入项） |
| `w` | 当前佩戴称号 id（空串表示未佩戴） |
| `d` | 去重键 LRU（最多 8 条/人，仅存活 24h 内存即可；落盘只为重启不重放） |

单账号体积估算：24 个计数器 + 30 条解锁 + 9 个称号 ≈ **450–700 B**。1 万活跃账号约 **5–7 MB**，全局内存常驻可接受（`season-state.json` 同量级）。

### 8.2 配置 `mp/data/achievement-config.json`

```json
{
  "pointsPerAch": 10,
  "titles": [
    { "id": "t_slayer", "name": "千斩", "rarity": 3, "effect": { "stat": "atk", "pct": 2 } }
  ],
  "achs": [
    { "id": "bt_k1000", "cat": "battle", "name": "千斩", "desc": "累计击杀魔物 1000 只",
      "counter": "kill", "kind": "add", "target": 1000, "grade": 3, "hidden": false,
      "reward": { "gold": 800, "diamond": 5 }, "title": "t_slayer" }
  ]
}
```

- 缺省值内置于 `achievements.js`（`DEFAULT_ACHS` / `DEFAULT_TITLES`），文件缺失或损坏时回落。
- 覆盖路径：`QM_ACH_CONFIG`（与 `QM_DAILY_CONFIG` 同风格）。
- `hidden`：隐藏成就（本批 30 条暂不启用，字段预留，客户端按 `？？？？` 展示）。

### 8.3 内存结构

```js
class Achievements {
  constructor(opts) {
    this.hall = opts.hall;            // 需要 wallet / players
    this.sessions = opts.sessions;    // () => Set<session>
    this.pids = {};                   // pid -> record（与文件同构）
    this.byCounter = {};              // counter -> [achId]
    this.defs = new Map();            // id -> def
    this.saving = null;               // debounce timer
    this.pushTimers = new Map();
    this.rateAt = new Map();
  }
}
```

所有方法返回普通对象，不抛异常（异常在 `handle` 层兜底并回 `notice`）。

---

## 9. 协议

### 9.1 上行 / 下行

| 上行 `t` | 参数 | 下行 | 说明 |
|---|---|---|---|
| `achState` | `{reqId}` | `achState` | 全量快照：分类、30 条进度/状态、成就点、佩戴、称号库 |
| `achClaim` | `{id, reqId}` | `achAck` | 领取单条奖励 |
| `achWear` | `{id, reqId}` | `achWearAck` | 佩戴 / 卸下（`id:''`） |
| — | — | `achUnlocked` | 服务端推送解锁（最多 3 条/次） |
| — | — | `achState`（节流 800ms） | 计数器变化后的轻量同步（仅 `case:'delta'`） |

### 9.2 下行结构示例

```json
{
  "t": "achState", "reqId": 12, "serverNow": 1766232000000,
  "points": 180, "maxPoints": 300, "done": 18, "total": 30,
  "worn": "t_slayer",
  "cats": [
    { "id": "explore", "name": "探索", "done": 3, "total": 6 },
    { "id": "battle", "name": "战斗", "done": 5, "total": 6 }
  ],
  "list": [
    { "id": "bt_k1000", "cat": "battle", "name": "千斩", "desc": "累计击杀魔物 1000 只",
      "grade": 3, "progress": 1000, "target": 1000,
      "state": "claimed", "claimedAt": 1766000100000,
      "reward": { "gold": 800, "diamond": 5, "title": "t_slayer" },
      "title": { "id": "t_slayer", "name": "千斩", "rarity": 3, "color": "#C58CFF" } }
  ],
  "titles": [
    { "id": "t_slayer", "name": "千斩", "rarity": 3, "owned": true, "worn": true,
      "effect": { "stat": "atk", "pct": 2 }, "src": "bt_k1000" },
    { "id": "t_dragon", "name": "屠龙", "rarity": 4, "owned": false, "worn": false,
      "effect": { "stat": "atk", "pct": 3 }, "unlock": "击杀区域首领 20 只" }
  ]
}
```

`state` 取值：`locked` / `done`（已达成待领取）/ `claimed`。隐藏成就统一 `hidden:true` 且 `name/desc` 置空，由客户端渲染 `？？？？`。

### 9.3 错误码

| code | 场景 | 客户端表现 |
|---|---|---|
| `BAD_ACH` | 成就 id 不存在 | 静默刷新列表 |
| `LOCKED` | 未达成 | 卡片抖动 + 「条件未达成」 |
| `ALREADY` | 已领取 | 卡片直接转「已领取」（不弹错误） |
| `RATE` | 请求过频 | 按钮置灰 1s |
| `BAD_TITLE` / `NOT_OWNED` | 称号 id 非法 / 未拥有 | 提示「尚未获得该称号」 |
| `WALLET` | 钱包写入失败 | 提示重试，卡片保持待领取 |
| `E_AUTH_REQUIRED` | 未握手 | 复用现有全局处理 |

---

## 10. 客户端落地要点（衔接设计稿）

- 类名/切图沿用 `SPEC.md` §3.4：`.p90-ac-*` / `.p90-ti` / `ui/ach/ico_{id}.png`。
- 数据映射：`ach.list` 直接对应设计稿 `ach:{id,cat,grade,progress,target,state,rewards[]}`；`titles` 对应 `title:{id,name,rarity,owned,worn,effect}`。
- 三处展示统一走 `renderTitlePill(title, size)`；`size ∈ {card, chat, rank}`，对应 h 46 / 38 / 38。
- 达成弹窗队列：收到 `achUnlocked` 按 1.2s 间隔播放，最多 3 个，其余进红点（与设计稿 §3.3 一致）。
- 称号加成展示：资料卡「属性」区加一行「称号加成 攻击 +2%（竞技场减半）」，避免玩家误以为面板数值虚高。
- 缓存版本号需随发布更新（现有约定 `?v=2026xxxxpNN`）。

---

## 11. 接入点（与现有 `hall.js` / 路由）

### 11.1 模块注册表（新增 `mp/mod-registry.js`，40 行）

```js
/* 极简消息模块注册表：新模块不改 server.js 的 switch */
const list = [];
function register(mod) {
  if (!mod || typeof mod.handle !== 'function' || !Array.isArray(mod.handles)) return null;
  list.push(mod);
  list.sort(function (a, b) { return (b.priority || 0) - (a.priority || 0); });
  return mod;
}
function dispatch(session, msg) {
  const t = msg && msg.t;
  if (!t) return false;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (m.handles.indexOf(t) < 0) continue;
    try {
      if (m.handle(session, msg) === true) return true;
    } catch (e) {
      console.error('[mod] ' + (m.name || '?') + ' ' + t + ' failed: ' + (e && e.stack));
      try { session.conn.send({ t: 'notice', msg: '操作失败，请稍后重试' }); } catch (e2) {}
      return true;
    }
  }
  return false;
}
module.exports = { register: register, dispatch: dispatch, list: list };
```

约定：`handle` **只有真正处理了消息才返回 `true`**；返回 `false`/`undefined` 表示不接管，继续走后续分发。

### 11.2 `server.js` 的改动（3 行 + 1 段注册 + 可选 flush）

| 位置 | 改动 |
|---|---|
| 顶部 require 区（约 122 行 `season` 之后） | `const mods = require('./mod-registry');`（1 行） |
| `hall` / `season` 创建之后（约 130 行） | `hall.achievements = mods.register(require('./achievements').create({ hall: hall, sessions: function () { return sessions; } }));`（1 行，注意行长） |
| `handleMessage` 内，大厅 `switch` 结束后、`// 房间制...` 注释之前（约 1083/1085 行之间） | `if (hallMode && mods.dispatch(session, msg)) return;`（1 行） |
| `SIGTERM` / `SIGINT` 处理（1416/1417 行） | 各加 `try { hall.achievements.flush(); } catch (e) {}`（可选，防丢 ≤1.5s 增量） |

**不改**：`switch` 内任何 `case`、`hallPayload`、`/health` 结构（仅在 `season` 旁追加 `achievements: ...stats()` 可选，1 行）。

### 11.3 `hall.js` 钩子（每处 1 行，均放在已有 `daily.*` 调用旁）

| 位置 | 插入 |
|---|---|
| `hall.js:1538`（`daily.onKill` 旁） | `if (this.hall.ach) this.hall.ach.onKill(killer, m);` |
| `hall.js:1812`（`daily.onFloorClear` 旁） | `if (this.hall.ach) this.hall.ach.onFloorClear(q);` |
| `hall.js:2818` / `2873`（`daily.onTeam` 旁） | 组队成就不做（本批无组队类成就），**不加** |
| `Floor.attack` 暴击结算处 | `this.hall.ach && this.hall.ach.onCrit(p);` |
| `Hall.enterFloor` 的 `store.raiseMaxFloor` 旁（2209） | `if (this.hall.ach) this.hall.ach.onEnterFloor(p);`（同时刷 `floorMax` 与 `enterFlag`） |

为避免「`hall.js` 出现大量 `this.hall.ach &&` 判断」，统一在 `Achievements` 上暴露空实现友好的方法即可（模块一定存在，无需判空；用 `hall.achievements` 命名与 `hall.daily` 对齐）。

### 11.4 其他模块钩子

| 模块 | 位置 | 事件 |
|---|---|---|
| `mp/arena.js` | `finish()` 内 `season.recordArena` 之后（1121-1132） | `arenaPlayed/arenaWin/arenaStreak`（`practice` 为真时跳过），`arenaTier` 用最高段位观察 |
| `mp/arena.js` | `finish()` 胜利分支（1133 之后） | 无（金币奖励已存在，成就不重复发钱） |
| `mp/social.js` | `friendAdd`/`friendAccept` 成功（612/660） | `friendMax` 取 `Math.max` |
| `mp/social.js` | `chatSend` 成功投递后（813 `record` 之后） | `chat` |
| `mp/social.js` | `ready()` 交换成功分支（415 起） | `tradeDone` |
| `mp/teambattle.js` | 救援成功分支（`action==='rescue'` 成功、目标≠自己） | `rescue` |
| `mp/teambattle.js` | `finish()` 队伍胜利结算 | `tbWin` |
| `mp/homestead.js` | `publish`(959) / `enter`(1035) / `like`(1367) / `applyTemplate`(948) | `homePublish/homeVisit/homeGuest/homeLike/homeTpl` |
| `mp/auction.js` | 立即购买成交(≈921-1017) / 竞价成交(≈1127-1189) / 求购成交(≈1459) | `auBuy/auSell/auBidWin` |
| `mp/stalls.js` | `buy()` 成交分支（1035 起） | `auBuy/auSell`（与拍卖合并计数） |
| `mp/server.js` | `handleChestOpen` 成功分支 | `chestOpen`（也可由模块提供 `onChest`，在 server 里 1 行调用） |

> 若某个模块暂时不想改，可先用「钱包流水回放」兜底：`walletTx` 里已有 `auction_buy/auction_sale/stall_buy/stall_sale/arena` 类型与 `refId`，模块可在启动时对最近流水做一次补偿扫描。**但只作为 P0 兜底，不作为长期方案**（流水只有最近 100 条/人）。

### 11.5 与 `pubid` 的关系

- 成就/称号下行里**不出现他人 pid**（只有自己的 `titles` 与 `list`），无需脱敏键。
- 资料卡/聊天/排行榜的 `title` 是纯对象（`id/name/rarity`），不涉及身份。
- 若后续做「成就排行榜」，行内 pid 必须用 `leaderPid`/`pid` 等 `PEER_KEYS` 白名单键，否则入站不会被还原。

---

## 12. 迁移

| 场景 | 策略 |
|---|---|
| 新账号 | 首次 `achState` 懒创建记录（`{at,c:{},u:{},t:{},w:''}`），不预写全量 |
| 老账号（有 `seasonTitles`） | 一次性导入称号库，见 §7.4；不改 `seasonTitle` |
| 老账号（有 `profiles.maxFloor/arenaWins` 等） | **不做进度回溯**（除 `arenaTier` 与 `friendMax` 可从现有档案推导）。理由：回溯会让「千斩」类成就一夜达成，破坏首批体验；但 `floorMax`/`arenaTier` 属于「既有事实」，允许一次高水位初始化 |
| 版本字段 | 文件 `v:1`；未来字段新增只加不删，读取时缺省填充 |
| 回滚 | 删除 `achievement-state.json` 即可重置；`profiles.achTitles/achWorn` 保留但无模块读取，不影响其他系统 |
| 赛季切换 | 称号库不随赛季清空；赛季称号继续按月累积（`TITLE_KEEP=20` 只作用于 `seasonTitles`） |

一次性高水位初始化白名单（`initFromProfile`，只跑一次，标记 `initAt`）：

```text
floorMax  ← profiles.maxFloor（clamp 1..99）
arenaTier ← season.profileOf(pid).tier 序号
friendMax ← 好友列表长度
```

其余计数器从 0 开始。

---

## 13. 性能与容量

| 指标 | 估算 | 手段 |
|---|---|---|
| 事件开销 | O(1) 计数器 + O(k) 评估（k=该计数器关联成就数 ≤3） | 倒排索引 `byCounter` |
| 落盘 | 1500ms 防抖 + 退出 flush；单次全量写（5–7 MB）约 20–40ms | 与 `season.js` 同策略；写失败只告警不阻塞 |
| 推送 | 800ms 节流/人；解锁即时推 | `pushTimers` Map，`unref()` |
| 启动加载 | 5–7 MB JSON，`JSON.parse` ≈ 60–120ms | 与 `store.load()` 并行；失败回落空表 |
| 冷数据 | `at` 超 180 天且无 `u/t` 的记录整条删除（只保留计数器的休眠账号可删） | 每日 03:00 扫描一次（模块内 `setInterval`，`unref()`） |
| 内存 | 1 万账号 ≈ 15–25 MB（对象开销 > JSON） | 可接受；若超 5 万账号，把 `c` 改为定长数组（见下） |

> 扩展到 5 万账号时的降级方案（不在首版实现）：`c` 从对象改为 `[24]` 定长数组 + `COUNTER_INDEX` 映射，体积下降约 40%。

---

## 14. 分阶段实施

| 阶段 | 内容 | 交付物 |
|---|---|---|
| A | `mod-registry.js` + `achievements.js` 骨架（state/config/record/bump/evaluate）+ `server.js` 2 行接入 | `achState` 可返回空表；单测覆盖 bump/evaluate |
| B | 30 条配置 + 全部事件钩子（hall/arena/social/home/auction/stalls/chest） | 计数器能涨；`achUnlocked` 推送正确 |
| C | 领取与称号（wallet 幂等、`grantTitle`、佩戴、加成、`statsAck`） | `achClaim`/`achWear` 可用；属性面板正确 |
| D | 展示三处（profileCard/chat/rank）+ 赛季称号导入 | 三处同款胶囊 |
| E | 迁移、冷数据裁剪、`/health` 计数、埋点 | 上线可用 |

依赖顺序：A 必须先行（注册表被招募板复用）；D 依赖 C；B 与 C 可并行（不同文件）。

---

## 15. 验收标准

### 15.1 服务端（`node mp/test/achievements.test.js`）

1. `bump` 对 `add` / `max` 两类计数器语义正确，超目标截断。
2. 同一 `bizId` 重复上报只计一次（LRU 去重）。
3. AI pid（`ai_*`）调用任何 `on*` 均不产生记录。
4. `bt_k1000` 在 `kill` 达到 1000 的同一事件中解锁，且 `achUnlocked.rows` 只含未解锁项。
5. 重复 `claim` 返回 `ALREADY`，钱包只加一次。
6. `claim` 时钱包失败 → `cl` 回滚，可重试成功。
7. 称号未拥有 `achWear` 返回 `NOT_OWNED`；佩戴后 `applyTitleBonus` 输出符合预算上限（攻击 +2% 等）。
8. PvP 场景加成减半且 ≤1.5%。
9. `statsMismatch` 仍以 `baseStats` 比对，叠加称号不触发误报。
10. 状态文件落盘后重启可完整恢复 `c/u/t/w`。

### 15.2 端到端 / 客户端

1. 成就墙 6 个 tab 均非空，四态（进行中 / 待领取 / 已领取 / 隐藏）3 秒内可区分（对齐 SPEC §8）。
2. 达成弹窗 1.6s 完成，点「领取」后卡片转已领取、成就点 +10。
3. 称号在资料卡 / 聊天 / 排行榜三处名称与稀有度色一致，超宽截断一致。
4. 佩戴「千斩」后角色面板攻击数值提升 2%，竞技场内提升 1%（减半），且 UI 有说明文案。
5. 未获得的称号可见但灰显并显示解锁条件。
6. 断线重连后成就进度、佩戴状态不丢失。

### 15.3 防刷回归

1. 自买自卖 20 次，`auSell/auBuy` 均不增加。
2. 同一 `visitId` 重复上报 10 次，`homeVisit` 只 +1。
3. 世界频道连发相同内容，`chat` 不重复计数。
4. 客户端伪造 `achClaim {id:'bt_k1000'}`（未解锁）返回 `LOCKED`，不发奖。

---

## 16. 风险与待确认

| 风险 | 影响 | 措施 |
|---|---|---|
| 属性加成进入 PvP 引发公平争议 | 中 | 已定 PvP 减半 + 1.5% 封顶；预留 `ACH_TITLE_PVP=0` 开关可一键关闭 PvP 加成 |
| `stats` 与客户端本地计算不一致 | 高 | 服务端`baseStats`比对、`statsAck` 下发 `titleBuff`，客户端必须实现同一公式；发布前用 `p90-regression` 用例覆盖 |
| 30 条成就的事件钩子分散在 8 个文件 | 中 | 钩子统一 1 行、集中在已有埋点旁；用 `grep 'ach.on'` 可审计全部埋点 |
| `achievement-state.json` 全量写随账号数线性变慢 | 低（首版） | 防抖 + 冷数据裁剪；>5 万账号再引入按月分片 |
| 称号与赛季称号双库 | 中 | 导入后单槽位；赛季面板读取逻辑不变，避免回归 |
| 「拍卖」分类与摆摊合并口径 | 低 | 展示文案统一「拍卖」，服务端计数合并，避免玩家困惑 |

**待确认**

1. 称号加成是否允许在 PvP 生效（本文默认「减半生效」，可一键关闭）。
2. 是否需要对老账号做 `floorMax` 高水位回溯（本文默认回溯，白名单 3 项）。
3. 成就点是否有消费出口（本文只做展示与总进度，不做成就商店）。
4. 隐藏成就在首批是否启用（字段已预留，默认关闭）。
