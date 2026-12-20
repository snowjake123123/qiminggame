# p90 架构盘点与迭代路线图

> 基线：`qiminggame` main @ `52748bfa151835137797c92b72737f35bd5622bf`，线上 p84（已含 p85/p86 主干）。
> 范围：只做架构盘点与方案，不改代码、不部署。文中行号对应当前 main。
> 方法：通读 `mp/`（服务端 19.5k 行）与 `game/js`（客户端 28.2k 行 JS + 4.9k 行 CSS），抽取模块边界、状态归属与事务路径；本地复跑 `mp/test/` 全部 21 个单测，均通过（合计约 1200 条断言），确认基线可用。
> 沿用设计：共享目录 `live-systems/`（拍卖/竞技场/家园三份设计）与 `turnbattle-spec/` 仍有效，本文件只做“对照现网实现的偏差与补齐”，不重复其数据模型。

---

## 0. 结论先行（10 条）

1. **底座是“单进程内存 + 17 个 JSON 全量快照”，不是数据库**。一致性靠 800ms 防抖 + 关键路径手动 `store.flush()`，且 `flush()` 逐文件 `rename`，跨文件不原子。这是当前一切经济风险的上限约束（[store.js](file:///workspace/qiminggame-8u9u0x5u/mp/store.js#L581-L603)）。
2. **身份没有鉴权**：`hello` 直接采用客户端传来的 `pid`（[server.js](file:///workspace/qiminggame-8u9u0x5u/mp/server.js#L955-L957)），而 `pid` 在公开快照里对同层所有人可见（[hall.js](file:///workspace/qiminggame-8u9u0x5u/mp/hall.js#L1856-L1884)）。任何人可冒用他人 `pid` 操作其钱包、挂单、邮件。这是比“拍卖扣款窗口”高一档的风险，但一直没进 backlog。
3. **`hall.js` 是神对象兼服务定位器**（3357 行，Floor + Hall 双职责，[hall.js](file:///workspace/qiminggame-8u9u0x5u/mp/hall.js#L1945-L1980)），所有子系统经 `this.hall` 互相取用；`server.js` 约 120 个 `case` 分支把协议与业务粘在一起。p87–p90 四路并行，冲突点几乎必然落在 `hall.js` 构造函数与 `server.js` switch。
4. **玩家战斗状态有四份副本**：`p.pkBusy / p.battleId / arena.byPid / teamBattles|kofs`，收尾靠各模块自己清理。p79 的看门狗只补了“不结束”，没解决“一处清、别处残留”，这就是团队战队友残留、卡在 `pkBusy` 不能摆摊/观战的根。
5. **客户端是 28k 行零构建全局脚本 + p 系列补丁叠加**（`p55/p58/p59/p62/p63/p71/p72b/p83` + 4 个补丁 CSS），`mp.js` 单文件 3958 行。UI 适配靠运行时 JS 遍历全树抬字号（[main.js](file:///workspace/qiminggame-8u9u0x5u/game/js/main.js#L38-L102)），与 10Hz HUD 全量 `innerHTML` 重建叠加，是“长回合偶发掉帧”的主因之一。
6. **同屏团队战不进观战是“没接线”，不是“做不到”**：`startTeamBattle` 只做 `pkBroadcast + begin`（[arena.js](file:///workspace/qiminggame-8u9u0x5u/mp/arena.js#L603-L649)），`ArenaTeamBattle` 没有 `spectatorFrame/End`；`teambattle.js` 已有可复用的同口径实现（[teambattle.js](file:///workspace/qiminggame-8u9u0x5u/mp/teambattle.js#L1242-L1282)）。补齐约 3 人日。
7. **观战只推最新帧是显式取舍，不是 bug**：`tick` 把到期帧全部取出后只发最后一帧（[spectate.js](file:///workspace/qiminggame-8u9u0x5u/mp/spectate.js#L263-L294)），回合制下会表现为“漏动作/瞬移”。需要 `seq + 关键帧 + 缺口重同步`，不能靠加带宽硬扛。
8. **摆摊库存的权威源仍是客户端**：开业时 `syncStacks` 用客户端上报覆盖服务端档案（[stalls.js](file:///workspace/qiminggame-8u9u0x5u/mp/stalls.js#L277-L291)），上架才用这份快照做裁剪。药水/卷轴/锻造材料没有服务端账本（只有钥匙有），属于可刷物品的口子。装备侧已走 `items.registerEscrow`，是安全的。
9. **备份/监控是手工脚本 + 无告警**：部署脚本手工 `tar` + `cp profiles.json/homes.json`（[deploy-p79.sh](file:///workspace/qiminggame-8u9u0x5u/deploy/deploy-p79.sh#L10-L19)），`/health` 有指标但没人盯，日志进 journald 无轮转。这是“上线产品”的第一优先级，不该排在技术债末尾。
10. **顺序结论**：先止血（身份绑定、经济一致性、可观测、p84 回归清账），再放大已有系统（观战、摆摊、家园 P2 收口），最后才是新系统（段位/赛季、回合制 P2、成就、跨层组队）；**公会/战队本版不做**。

---

## 1. 现网系统盘点

### 1.1 运行形态与规模

```mermaid
flowchart LR
  subgraph Client["客户端 game/（零构建，1080×1920 舞台缩放）"]
    UI[mp.js 大厅/HUD<br/>3958 行]
    AU[auction.js 1249]
    HS[homestead.js 1547]
    TB[tbattle.js 1710]
    P83[p83.js 摆摊/观战 1051]
    MAP[map.js 2881 / art.js 2606]
    P72[main.js P72 运行时字号适配]
  end
  subgraph Server["服务端 mp/（单进程 Node，零依赖）"]
    WS[ws.js + server.js 路由 1266]
    HALL[hall.js Floor+Hall 3357]
    SUB[arena 1348 / arenateam 873 / teambattle 1727]
    ECON[auction 1913 / stalls 962 / homestead 1315]
    BASE[wallet 157 / mail 181 / items 268 / inventory 187 / keys 96]
    SPEC[spectate 303]
  end
  subgraph Data["数据层 /opt/qiminggame/data（17 个 JSON 全量快照）"]
    F[profiles · mail · wallet-tx · auction-listings · auction-escrow<br/>auction-journal · auction-wanted · stalls · stall-journal<br/>homes · home-visits · home-journal · drops-ledger · trade_journal …]
  end
  UI --> WS --> HALL
  HALL --> SUB & ECON & BASE & SPEC
  ECON --> BASE
  BASE --> F
  P72 -. MutationObserver 全树扫描 .-> UI
```

| 维度 | 现网事实 |
|---|---|
| 进程模型 | 单 Node 进程（systemd `qiminggame-ws`），所有状态在堆内存；无多实例、无共享缓存 |
| 时钟 | 楼层 tick 10Hz（`setInterval 100ms`）、大厅计数 3s、拍卖扫描 5s、举报 30s、心跳 25s |
| 持久化 | 17 个 JSON 文件，写时 `tmp + rename`，全局 800ms 防抖，`flush` 一次写全部脏文件 |
| 协议 | 单 WS 通道，明文 JSON，`t` 字段分发；经济请求带 `reqId`（10 分钟幂等） |
| 客户端 | 30 个脚本串行加载 + `?v=p86` 缓存键；无构建、无模块化、全局命名空间 |
| 配置 | `game/data/*.json`（15 个）由服务端 `gamedata.js` 加载，与客户端同源 |
| 测试 | `mp/test/` 21 个 Node 脚本（非框架），本地可直接跑；无 CI |

### 1.2 模块边界

**服务端（按职责，不按文件）**

| 层 | 模块 | 职责 | 边界是否清晰 |
|---|---|---|---|
| 接入 | `server.js`、`ws.js`、`room.js` | 握手、会话、消息分发、`/health`、`/admin/*` | 差：业务逻辑大量内联（开箱、战技、天赋、钱包导入） |
| 场景 | `hall.js`（Floor/Hall）、`claim.js` | 楼层实例、移动/攻击/拾取、怪物占用、家园/竞技场场景分支 | 差：一个类承载 4 种场景 |
| 战斗 | `teambattle.js`、`arena.js`、`arenateam.js`、`tbconfig.js`、`buff.js` | 回合制 PvE/PvP、KOF、同屏团队战、Buff | 中：三套战斗各自维护状态机与超时 |
| 经济 | `wallet.js`、`auction.js`、`stalls.js`、`shop.js`、`daily.js` | 余额、挂单/竞价/求购、摆摊、商店、任务 | 中：钱包是唯一入口，但事务边界不跨模块 |
| 资产 | `inventory.js`、`items.js`、`mail.js`、`keys.js` | 背包账本、托管、邮件交割、钥匙 | 中：装备有托管，材料/药水没有服务端账本 |
| 社交 | `social.js`、`moderation.js`、`rank.js`、`solorank.js` | 好友/私聊/交易、举报、榜单 | 好：基本独立 |
| 观战 | `spectate.js` | 延迟帧缓冲、观看席、重连 | 好：接口干净，缺“帧完整性” |
| 家园 | `homestead.js` | 布局校验、发布托管、实例、访客领取 | 好：独立模块，只耦合 hall.Floor |
| 数据 | `store.js` | 17 文件 CRUD、脏标记、`flush` | 差：全局单例 + 全局变量，所有模块直接读写 |

**客户端（按界面域）**

| 域 | 文件 | 现状 |
|---|---|---|
| 大厅/联机/HUD | `mp.js`（3958） | 协议、HUD、面板、竞技场、摆摊、观战入口全在一个文件 |
| 拍卖 | `auction.js`（1249） | 独立，960 面板 |
| 家园 | `homestead.js`（1547）+ `p83.js` | 编辑器、访客、HUD |
| 回合制 | `tbattle.js`（1710） | 已按“状态整包重绘”实现 |
| 补丁层 | `p55/p58/p59/p62/p63/p71/p72b/p83` | 通过覆盖全局对象函数实现，加载顺序敏感 |

### 1.3 关键耦合点（改一处会震到哪）

1. **`Hall` 构造函数是注册表**：新增系统必须改 [hall.js](file:///workspace/qiminggame-8u9u0x5u/mp/hall.js#L1960-L1985)；p87–p90 并行时这是第一冲突面。
2. **`server.js` 的 notifier 内联了 5 份相同循环**（遍历 `sessions` 找 `pid` 推送，[server.js](file:///workspace/qiminggame-8u9u0x5u/mp/server.js#L50-L90)），任何“多端登录/多实例”需求都要改 5 处。
3. **`Floor` 场景分支**：`home/arena/cave/普通层` 共用 `snapshot/tick/attack/stairs`，行为差异靠 `if` 分叉（[hall.js](file:///workspace/qiminggame-8u9u0x5u/mp/hall.js#L1856-L1930)）。加新场景 = 再改一次这个巨型方法。
4. **物品归属三套语义**：客户端 `uid`（存档内唯一）、服务端托管 `itemId`（永不复用）、交易/拍卖下发的新 `uid`（≥900000000）。`stalls`、`auction`、`homestead`、`mail` 都要接 `items.registerEscrow/materialize`，漏一处就是复制或丢件。
5. **钱包 + 托管 + 邮件是跨 3 文件的隐式事务**：`buy()` 里 `debit → credit → materialize/system mail → auctionSave → flush`，任一步失败靠手写回滚（[auction.js](file:///workspace/qiminggame-8u9u0x5u/mp/auction.js#L726-L868)）。
6. **战斗状态四副本**：见结论 4；`stalls.open` 为了判断“能否开业”要同时查 `p.battleId`、`p.pkBusy`、`arena.inBattle`（[stalls.js](file:///workspace/qiminggame-8u9u0x5u/mp/stalls.js#L382-L385)），说明状态没有单一真相。
7. **观战注册是白名单式**：只有 `arena.start` 与 `teambattle.start` 调 `spectate.attach`；新战斗类型不加就永远不可观战。
8. **`gamedata.js` 同时被服务端与客户端复用**（同源 `game/data`），配置字段改动会影响两侧计算口径——p84 的“行囊战力两处不一致”“快速结算等级双口径”都是这个耦合的产物。

### 1.4 最脆弱的三个地方

#### A. 服务端状态机（影响面：全玩法；修复成本：中）

| 项 | 内容 |
|---|---|
| 失效模式 | 玩家卡在 `pkBusy` 或 `battleId`，无法摆摊、无法进家园、无法被邀请；团队战异常结束后队友残留在 HUD；KOF 与团队战共用 `pkKind` 导致展示错乱 |
| 触发条件 | 进程在战斗中途重启、队员掉线超时、`forceEnd` 走了但某成员 `p` 已被移出 `hall.players`、看门狗与人工退出竞态 |
| 证据 | 状态四副本；`arena.js` 与 `arenateam.js` 各自 `forceEnd/finish` 清理；`pkBusy` 由三处写入 |
| 爆炸半径 | 单人卡死 + 队伍无法继续 + 客服无法自助解锁（只能等重启） |
| 处置方向 | 引入单一 `BattleRegistry`（`pid → {battleId, kind, since}`）+ 心跳校验：每 5s 对账战斗实例存活，实例不存在则无条件清锁并推 `pkAbort`；所有入口只查这一处 |

#### B. 持久化（影响面：经济与资产；修复成本：中高）

| 项 | 内容 |
|---|---|
| 失效模式 | 扣款成功但重启后余额回滚；挂单 `sold` 但托管仍 `escrow`（物品悬空）；求购托管已扣、订单丢失；`flush` 中途崩溃导致部分文件新、部分文件旧 |
| 触发条件 | 800ms 窗口内 `kill -9`/OOM/宿主机重启；`flush` 写第 6 个文件时断电；并发写同一文件（多实例） |
| 证据 | [store.js](file:///workspace/qiminggame-8u9u0x5u/mp/store.js#L585-L603) 逐文件 `rename`，无 fsync、无 WAL；`recover()` 用 journal 反推（[auction.js](file:///workspace/qiminggame-8u9u0x5u/mp/auction.js#L1553-L1614)），但 journal 本身也在同一批 flush 里 |
| 爆炸半径 | 金币/装备凭空增减；只能人工按流水对账修复 |
| 处置方向 | 关键经济路径改“先写 append-only WAL（fsync）→ 再改内存”，启动重放；JSON 快照降级为“物化视图”，可随时重建（方案见 4.1） |

#### C. 客户端 UI 适配（影响面：全部手机用户；修复成本：中）

| 项 | 内容 |
|---|---|
| 失效模式 | 长回合战斗掉帧；面板偶发溢出/截断；键盘弹出后字号不回落（p86 已修一例，机制仍脆弱）；新界面必须重新打 p84 补丁 |
| 触发条件 | 窄屏（≤560px）下任意 DOM 变更 → `MutationObserver` → `P72.apply()` 遍历 `stage.querySelectorAll('*')` 并逐个 `getComputedStyle`；同时 10Hz 快照触发 HUD `innerHTML` 重建 |
| 证据 | [main.js](file:///workspace/qiminggame-8u9u0x5u/game/js/main.js#L38-L102)；[mp.js](file:///workspace/qiminggame-8u9u0x5u/game/js/mp.js#L2872-L2960)（每次快照重建队伍/同层列表）；`style.css` 4491 行 + 30+ 处 `@media` 临时规则 |
| 爆炸半径 | 全部移动端体验；且每次发版都要回归 390 审计 |
| 处置方向 | HUD 增量更新（结构一次、字段 diff）；`P72` 只对“标记元素”生效并在快照路径跳过（见 4.5） |

---

## 2. 待实现功能清单

> 工作量单位：人日。假设 3 条并行工作流（架构/服务端、全栈功能、前端/UI），1 人日 = 1 人专注 1 天；含自测与联调，不含美术。
> 排序原则：**先闭环已上线系统的“半成品”与现网风险，再上新系统**。理由见 2.2。

### P0（本迭代必须完成，否则后续都在放大风险）

| # | 功能项 | 目标 | 关键设计点 | 依赖 | 人日 | 风险 |
|---|---|---|---|---|---|---|
| P0-1 | 身份绑定与最小鉴权 | 阻断 `pid` 冒用 | 首次握手签发 `secret`（存 localStorage），服务端存 `sha256(secret)`；后续 `hello` 带 `HMAC(secret, pid+ts)`；老账号首个成功握手即绑定，冲突 `pid` 标记待人工 | 无 | 4 | 老用户换设备会丢账号，需要“恢复码”兜底；灰度期双写 |
| P0-2 | 经济事务地基（WAL + 对账） | 崩溃后资产守恒 | append-only `data/wal.jsonl`（每笔 `reqId` + 前后余额 + 单号），`fsync` 后再改内存；启动重放；JSON 只作物化视图 | P0-1（reqId 可信） | 4 | 写放大与磁盘增长；需按日切分 + 保留 7 天 |
| P0-3 | 摆摊库存服务端化（第一步“只减不增”） | 关闭刷物品口子 | `syncStacks` 取 `min(客户端上报, 服务端档案)`；上架原子扣减并写 journal；收摊按 journal 归还 | 无 | 2 | 老档首次进入会“库存变少”，需一次性迁移提示 |
| P0-4 | 团队战接入观战 | 同屏 2v2–4v4 可观战 | `ArenaTeamBattle` 增 `spectatorFrame/End`（复用 teambattle 公开字段）；`startTeamBattle` 调 `spectate.attach('arenateam')`；`battleParticipants` 加分支 | 无 | 3 | 观战人数上限/断线重连要复用现有 20 人逻辑 |
| P0-5 | 观战帧完整性（seq + 关键帧） | 不丢动作、可重同步 | 帧加 `seq/full`；回合开始推 full，行动推 delta；`tick` 检测缺口先补 full；新增 `spectateResync`；观战限频 5Hz | P0-4（同一协议改动窗口） | 3 | 客户端 `p83.js` 观战渲染需同步改，旧端要降级 |
| P0-6 | 可观测与备份（最小可用） | RPO≤1h、故障 2 分钟内可知 | systemd timer 每小时 `tar` + JSON 可解析校验 + 24h/7d 两级保留；`/admin/flush` 供备份前落盘；外部 cron 拉 `/health` 断言并 webhook；日志 JSON lines + logrotate | 无 | 3 | 备份占用磁盘；需监控自身存活（dead man switch） |
| P0-7 | p84 回归 P2 清账（7 项） | 线上可见错误归零 | 求购完成单倒计时/状态去重；行囊战力统一走 `computeStats`；家园快速结算等级单口径；宝箱重复领取文案幂等；等级门槛加“如何升级”指引；拍卖价格区间空值兜底（[auction.js](file:///workspace/qiminggame-8u9u0x5u/game/js/auction.js#L735-L742)）；390 地图名标签换行 | p88/p89 分支状态 | 2 | 与并行分支冲突，需按文件切分 |
| P0-8 | 前端首屏与 HUD 性能第一批 | 4v4 稳定 ≥50fps | HUD 结构复用 + 字段 diff；血量用 `transform: scaleX`；快照驱动 HUD 节流 250ms；`P72` 跳过 `[data-p84-skip]` | 无 | 4 | 回归面大，需 390/430/768 三档截图审计 |

**P0 合计 ≈ 25 人日**（3 人并行约 2 周，含 P0-7 与并行分支合流）。

### P1（下一迭代，价值明确但可等）

| # | 功能项 | 目标 | 关键设计点 | 依赖 | 人日 | 风险 |
|---|---|---|---|---|---|---|
| P1-1 | 段位与赛季（MVP） | 竞技场长期目标 | 只做“战绩 → 积分 → 段位 → 赛季结算”；`profiles` 增 `arena: {rating, wins, losses, byMode, seasonId}`；赛季表单独文件；先展示后匹配 | P0-2、P0-6 | 7 | 赛季重置会引发“掉段”舆情，需保底继承规则 |
| P1-2 | 回合制 P2：集火标记 + 快捷指挥 | 降低团队战沟通成本 | 标记是战斗内易失状态（不落盘）；指挥用预设短语 + 30s 冷却；观战要能看到标记 | P0-5 | 5 | 与 AI 托管冲突（AI 要不要跟标记）需明确 |
| P1-3 | 自动战斗策略 + AI 指令 | 减少长局操作疲劳 | 策略为声明式规则（目标优先级/技能保留/药水阈值），服务端执行；AI 队友读同一套 | P1-2 | 7 | 策略过强会削弱手动价值，需数值上限 |
| P1-4 | 跨层组队 + 招募板 | 解决“同层才能组队” | 队伍从 `floor` 解耦到 `Hall`；跨层只共享聊天/招募，不共享战斗；招募板按层过滤 + 30s 频控 | P0-1 | 6 | 队伍跨层后 `Floor` 的复活/带队逻辑要复检 |
| P1-5 | 成就与称号 | 留存与展示 | 事件总线（击杀/拍卖/家园/观战时长）→ 成就定义表 → 一次性发放；称号只做展示 + 可关闭 | P0-2 | 6 | 成就触发点散落，需先补埋点 |
| P1-6 | 求购“规格匹配” | 求购不再只认模板 | 求购单支持 `enh 区间 / 词条白名单 / 战力下限`；匹配逻辑抽成 `wantedMatch(snapshot, order)` | 无 | 2 | UI 复杂化，需默认“不限制” |

### P2（本版不做，登记待评估）

| # | 功能项 | 目标 | 依赖 | 人日 | 风险 |
|---|---|---|---|---|---|
| P2-1 | 公会/战队 | 组织化社交 | P1-1/P1-4 | 12 | 职位、共享仓库、审批、解散清算，等于一个新的持久化子系统 |
| P2-2 | 观战回放/倍速 | 内容传播 | P0-5 | 6 | 需录像存储与时间轴，收益低于成本 |
| P2-3 | 拍卖钻石计价 / 成交历史 / 捆绑包 | 交易深度 | P0-2 | 5 | 引入第二货币会重写税与价格上限模型 |
| P2-4 | 跨服/分线 | 扩容 | 全部 | — | 当前单进程架构不具备，属于重写级 |

### 2.2 为什么是这个顺序

- **P0-1/P0-2 先行**：这两项不改玩法，但决定“后面所有经济功能能不能安全上线”。拍卖 P1、摆摊 P1、家园 P2 都在加重同一块地基；地基不补，功能越多，事故越难对账。
- **P0-4/P0-5 紧接**：团队战是 p80 的主玩法，观战是它唯一的“外部可见性”。两者共用一次协议改动窗口，拆开做要改两遍客户端。
- **P0-6 提前到 P0**：不是“运维优化”，而是上线型产品的准入项。当前 RPO 未定义，一次磁盘故障就是全服回档。
- **P0-7/P0-8 与前六项并行**：纯前端与文案，冲突面小，可以立刻消掉线上可见问题，为后面的改动争取信任。
- **P1 才有“新玩法”**：段位、成就、跨层组队都依赖“战绩/事件/队伍”三张新的状态表，必须等 WAL 与监控就位。
- **P2 明确压后**：公会会同时引入权限、共享资产、解散清算三条新事务链，在单进程 + JSON 下风险最高，收益最慢。

---

## 3. 待优化清单（影响面 × 修复成本）

评分：影响面 1–5（5=全服/付费/资产安全），成本 1–5（5=需要改协议或跨模块）。**优先做“影响高、成本低”**。

| 排序 | 问题 | 影响面 | 成本 | 建议 | 窗口 |
|---|---|---|---|---|---|
| 1 | 拍卖上架价格区间显示 `100 ~ 0` | 3 | 1 | `cap` 空值兜底为 `MAX_PRICE` 或延迟渲染 | 第 1 周 |
| 2 | 求购完成单倒计时/状态重复 | 3 | 1 | 服务端只下发终态，客户端按 `orderId` 去重 | 第 1 周 |
| 3 | 宝箱重复领取文案（实际幂等，文案误导） | 3 | 1 | 区分 `NO_CHEST` 与 `ALREADY` | 第 1 周 |
| 4 | 家园/摆摊等级门槛缺升级指引 | 3 | 1 | 置灰按钮附“还差 N 级 / 去升级”入口 | 第 1 周 |
| 5 | 行囊战力两处不一致 | 4 | 2 | 统一调 `computeStats`，禁止本地二次公式 | 第 1 周 |
| 6 | 家园快速结算等级双口径 | 3 | 2 | 只认服务端 `leveling` 结果，客户端不参与判定 | 第 1 周 |
| 7 | 390 地图名字标签截断 | 3 | 1 | 换行 + 省略号 + 点击展开 | 第 1 周 |
| 8 | 关注到期只在线提醒 | 3 | 2 | 到期前 10 分钟补一封系统邮件（复用 `mail.system`） | 第 2 周 |
| 9 | 移动端键盘/安全区适配 | 5 | 3 | 键盘态单独一套“紧凑布局”，禁用 P72 抬字 | 第 1 周 |
| 10 | 长回合战斗偶发掉帧 | 5 | 3 | HUD diff + P72 收敛 + 战斗日志限行 | 第 1 周 |
| 11 | 摆摊数量取客户端快照 | 5 | 2 | 只减不增（P0-3） | 第 1 周 |
| 12 | 同屏团队战不进观战列表 | 4 | 3 | P0-4 | 第 2 周 |
| 13 | 观战只推最新帧 | 4 | 3 | P0-5 | 第 2 周 |
| 14 | 拍卖竞价扣款崩溃窗口 | 5 | 4 | P0-2 | 第 1 周 |
| 15 | 求购要求模板完全一致 | 3 | 2 | P1-6 | 第 2 周 |
| 16 | 备份手动、无告警、无轮转 | 5 | 3 | P0-6 | 第 1 周 |
| 17 | 断线重连（25s 保留）后状态回填无统一提示（观察项，需产品确认） | 4 | 3 | 统一 `resume` 状态机，重连先拉全量 | 第 3 周 |
| 18 | 观战无回放/倍速 | 2 | 5 | 本版不做 | — |

---

## 4. 技术债专项

### 4.1 拍卖扣款窗口（资产安全，P0）

**问题**：`buy()` 里 `debit → credit → materialize → auctionSave → flush` 全在内存完成，最后一次 flush 才落盘；`flush` 逐文件写，崩溃可能停在任意文件之间。`recover()` 只能按 journal 反推，而 journal 与钱包在同一个 flush 批里（[auction.js](file:///workspace/qiminggame-8u9u0x5u/mp/auction.js#L1553-L1614)）。

**根因**：没有事务边界。`wallet.apply` 先写流水再改余额（[wallet.js](file:///workspace/qiminggame-8u9u0x5u/mp/wallet.js#L83-L95)），但两步都只是改内存。

**方案（4 步，可增量上线）**

1. **WAL**：新增 `mp/wal.js`，`append(record)` = 单行 JSON + `fs.writeSync` + `fs.fsyncSync`（句柄常开）。记录形如：
   ```json
   {"ts":1766000000000,"reqId":"au-8f2","op":"auctionBuy","pid":"p1","dGold":-1200,"ref":"al_000123","pre":5300,"post":4100,"peer":[{"pid":"p2","dGold":1140}]}
   ```
2. **写入顺序**：`wal → 内存余额/挂单/托管 → 返回 ack`。JSON 快照不再承担一致性，只做定期物化（每 60s 或每 500 条 WAL）。
3. **重放**：启动时 `store.load()` 后先重放 WAL，按 `reqId` 去重；`pre/post` 与快照余额不符则进入 `quarantine` 并告警（不自动改，交人工）。
4. **对账脚本**：`mp/tools/reconcile.js --dry-run` 输出四类差异——挂单 `sold` 但托管 `escrow`、托管 `sold` 但背包无该 `uid`、`walletTx` 合计 ≠ `profiles.gold`、求购 `escrowedGold` ≠ 活跃订单合计。

**验收**：在 `buy` 的 `debit / credit / deliver / save` 四个阶段分别 `kill -9` 注入 20 次，重启后满足 `buyer + seller + tax` 总额守恒、无重复交割、无悬空托管；`reconcile` 零差异。**工时 4 人日**（含故障注入脚本）。

### 4.2 摆摊快照（刷物品风险，P0）

**问题**：`syncStacks(pid, msg.stacks)` 用客户端上报直接覆盖 `p.stallStacks`（[stalls.js](file:///workspace/qiminggame-8u9u0x5u/mp/stalls.js#L277-L291)），后续 `stackAvailable` 只在这份快照上做裁剪。药水/卷轴/锻造材料没有服务端账本。

**方案**

1. **第一步（2 人日，本迭代）**：`syncStacks` 改为合并取小——`min(上报值, 档案值)`；老档首次进入时用“档案值 + 上报值”做一次性初始化并打 `stallStacksMigrated` 标记。上架走 `setStackAvailable(-count)` 原子扣减并写 `stallJournal`；收摊按 journal 归还，**永不接受客户端回流数量**。
2. **第二步（P1，5 人日）**：照抄 `keys.js` 的账本模式，为 `potion/scroll/forge` 建 `materialLedger`（`profiles.materials = {kind:id -> count}`），所有发放（掉落/宝箱/商店）与消耗（使用/上架/锻造）都走账本。此前这些材料只在客户端存档里，属于“来源不可证”。
3. **装备不变**：已走 `items.registerEscrow` + `originUid` 锁，是当前最规范的一条链路，可作为材料账本的模板。

**验收**：伪造 `stacks` 为 999 只能上架服务端持有量；重复 `open` 不产生负库存；重启后剩余量与收摊归还一致；`stall-journal` 可完整还原单个摊位生命周期。**工时 2 人日（第一步）**。

### 4.3 观战帧同步（体验，P0）

**问题**：`tick()` 把到期帧全部取出后只下发最后一帧（[spectate.js](file:///workspace/qiminggame-8u9u0x5u/mp/spectate.js#L263-L294)），`FRAME_KEEP=40` 无序号、无关键帧。回合制里丢一帧就丢一次行动与血条变化，观感为“瞬移”。

**方案**

1. **帧协议**：`spectateState` 增 `seq`（单调递增）与 `full: true|false`。战斗侧在“回合开始 / 有人倒地 / 复活”推 `full`；普通行动推 `delta`（只带变化成员的 hp/条/技能名）。
2. **缺口修复**：观战端发现 `seq` 跳号 → 发 `spectateResync {battleId, fromSeq}`；服务端回最近 `full` 帧 + 当前 `seq`。服务端在 `due.length > 1` 时也主动补一帧 `full`。
3. **限频与内存**：观战帧固定 5Hz；`FRAME_KEEP` 改为 30 秒环形缓冲（按时间淘汰，不按条数），避免长局堆内存。
4. **不做的部分**：回放/倍速需要持久录像与客户端时间轴，本版不做，只保证“实时不丢+断线可补”。

**验收**：30 分钟对局观战端无“漏行动”；断线 60 秒内重连能补齐当前局面；单场 20 观战者时服务端 CPU 增幅 <10%；进程内存不随对局时长增长。**工时 3 人日**。

### 4.4 团队战观战接入（功能缺口，P0）

**问题**：`startTeamBattle` 只广播开战并 `begin`（[arena.js](file:///workspace/qiminggame-8u9u0x5u/mp/arena.js#L603-L649)），`ArenaTeamBattle`（[arenateam.js](file:///workspace/qiminggame-8u9u0x5u/mp/arenateam.js#L69)）没有观战三件套。`spectate.battleParticipants` 也只区分 `arena` 与“其它”。另外 KOF 每局是独立 1v1，会以“单场对战”出现在观战列表，缺“第几局/比分”上下文。

**方案**

1. `ArenaTeamBattle` 增 `spectatorFrame()`（复用 `publicMembers()` 的公开字段：昵称/英雄/血量/行动条/技能名/公开日志）与 `spectatorEnd(result)`。
2. `startTeamBattle` 在建实例后 `this.hall.spectate.attach('arenateam', battle.id, battle, { title, participants })`；`broadcast()` 内 `push`；`finish()/forceEnd()` 内 `end`。
3. `spectate.battleParticipants` 增加 `arenateam` 分支，便于“观战人数”回推给战斗内成员。
4. `spectate.list` 的标题与 `kind` 映射补 `arenateam → 团队战`，前端 `p83.js` 观战面板只按 `kind` 渲染，不改结构。
5. 顺手补 KOF 上下文：`start()` 已有 `opts.kof`，观战 meta 加 `kofRound/kofScore`，标题显示“KOF 第 3 局 2:1”，避免列表里出现一串无上下文的 1v1。

**验收**：团队战开战后 `spectateList` 可见；4v4 下 3 人同时观战不串场；观战不泄漏精确攻防/背包/金币；进程重启后无残留观战席。**工时 3 人日**（与 4.3 同窗口，合计约 5–6 人日）。

### 4.5 前端性能（体验，P0）

**问题**：① 每次快照 `MP.updateHud()` 重建队伍与同层列表的 `innerHTML`（[mp.js](file:///workspace/qiminggame-8u9u0x5u/game/js/mp.js#L2872-L2960)）；② `MutationObserver` 把任意 DOM 变更转成 `P72.apply()`，后者遍历 `stage` 全部元素并逐个 `getComputedStyle`（[main.js](file:///workspace/qiminggame-8u9u0x5u/game/js/main.js#L38-L102)）；③ 回合制客户端按“整包状态”重绘日志与队伍列表。

**方案（按收益排序）**

1. **HUD 结构复用**：首次渲染建 DOM，之后只更新文本节点与 `style.width`；成员集合变化才增删节点（用 `key → element` 映射）。
2. **快照节流**：`MP.onSnap` 保留 10Hz 处理逻辑（位置插值需要），但 HUD 更新合并到 250ms 一次（`dirty` 标记 + `rAF`）。
3. **P72 收敛**：只处理带 `data-p84-lift` 且未测量过的元素；给高频更新的 HUD 容器加 `data-p84-skip`；`MutationObserver` 只观察面板容器，不观察 `#stage` 全树。
4. **战斗渲染**：`tbattle.js` 的日志用 `DocumentFragment` 追加并保留 200 行；队伍列表按 `hp` 变化写 `style`，不重建 HTML。
5. **服务端配合（可选）**：单层人数 >20 时快照降到 5Hz，观战/战斗内成员保持 10Hz。

**验收**：中端安卓（4GB，Chrome）4v4 团队战 ≥50fps；单次 HUD 更新 <2ms（Performance 面板）；390/430/768 三档 0 溢出；连续 300 帧无强制同步布局告警。**工时 4 人日**。

### 4.6 备份与监控（稳定性，P0）

**现状**：部署脚本手工打包，只备份 `profiles.json`/`homes.json`；`/health` 有丰富指标（sessions/auction/store/wallet/llm）但无采集；日志进 journald，无轮转与结构化。

**方案（3 人日）**

1. **备份**：`qiminggame-backup.timer` 每小时执行：`curl -s localhost:18082/admin/flush`（新增内部端点，仅 127.0.0.1）→ `tar czf backup/hourly/$(date).tgz data/` → 校验每个 JSON 可解析且关键计数非零 → 保留 24 份小时 + 7 份日备；每日一次异地（对象存储或另一台机器）。
2. **监控**：一个 60 行 Node 脚本 + 5 分钟 cron，断言：`ok === true`、`uptime` 递增、`store.dataDir` 可写、`profiles` 计数不骤降（>5%）、`auction.listings` 与 `walletTotals` 在合理区间、`/health` 响应 <3s；失败 webhook 告警；脚本自身由“反向 dead-man”（未收到心跳则告警）覆盖。
3. **日志**：服务端 `log()` 改为 JSON lines 写 `logs/ws-YYYYMMDD.log`，`logrotate` 每日轮转、保留 7 天、压缩；异常（`uncaughtException`/`unhandledRejection`）单独 `error.log` 并触发告警。
4. **恢复演练**：每月一次在测试机用最近备份启动并跑 `mp/test` smoke + 手工登录；记录 RTO。

**验收**：删除 `profiles.json` 后 10 分钟内可恢复到最近一小时；`/health` 超时或 `ok:false` 在 2 分钟内告警；单日志文件 ≤100MB；演练记录入库。**工时 3 人日**。

---

## 5. 迭代路线图（3 周，3 条并行轨道）

> 前提：p87/p88/p89/p90 四条并行分支在第 1 周内合入主干；架构轨道不阻塞它们，只按文件切分（`hall.js`/`server.js` 由架构轨道统一改，功能分支只改各自的独立模块）。
> 容量：3 人 × 15 个工作日 = 45 人日；本计划排入 P0 25 人日 + P1 约 15 人日，另留 5 人日缓冲。超出部分（第 3 周集火标记）为可顺延项。

```mermaid
flowchart LR
  subgraph W1["第 1 周：止血"]
    A1[WAL + 对账 4d]
    A2[摆摊只减不增 2d]
    B1[p84 回归 7 项 2d]
    B2[HUD/P72 性能 4d]
    C1[p87/p88/p89/p90 合流 2d]
    C3[身份绑定与鉴权 4d]
  end
  subgraph W2["第 2 周：观战 + 可观测"]
    A3[团队战观战 3d]
    A4[观战 seq/关键帧 3d]
    B3[战斗渲染 + 键盘/安全区 4d]
    C4[备份/监控/日志 3d]
    C5[关注到期邮件 + 求购口径 2d]
    C2[p89 摆摊 P2 上线 1d]
  end
  subgraph W3["第 3 周：新玩法最小闭环"]
    A5[段位与赛季 MVP 7d]
    B5[回合制 P2 集火/指挥 5d]
    C6[缓冲与发布准备 3d]
  end
  A1 --> A3 --> A4
  A2 --> C2
  C4 --> A5
  A1 --> A5
  B2 --> B5
```

### 第 1 周（止损）

| 轨道 | 内容 | 依赖 | 验收标准 |
|---|---|---|---|
| A 架构/服务端 | P0-2 WAL + 对账脚本（4d）→ P0-3 摆摊只减不增（2d） | 无 | 故障注入 20 次资产守恒；`reconcile --dry-run` 零差异；伪造库存无效 |
| B 前端/UI | P0-7 p84 回归 7 项（2d）→ P0-8 HUD/P72 第一批（4d） | 与 C 轨道的文件切分 | 390 审计 0 overflow/0 截断；4v4 帧率 ≥50；战力两处一致 |
| C 功能/运维 | p87–p90 合流（2d）→ P0-1 身份绑定与鉴权（4d） | A 轨道先改 `hall.js`/`server.js`，C 只改独立模块 | 每条分支单独可回滚；合流后跑全量 `mp/test`；冒用 `pid` 被拒 |

### 第 2 周（观战 + 可观测）

| 轨道 | 内容 | 依赖 | 验收标准 |
|---|---|---|---|
| A | P0-4 团队战观战（3d）→ P0-5 帧 seq/关键帧（3d） | 第 1 周 A 轨道合并完成（避免 `arena.js` 二次冲突） | 团队战出现在观战列表；30 分钟对局无漏帧；重连 60s 补齐；20 观战者 CPU 增幅 <10% |
| B | 战斗渲染重构（日志/队伍增量）+ 移动端键盘/安全区（4d） | P0-8 已合入 | 团队战日志 200 行不卡；键盘态无字号残留、无溢出 |
| C | P0-6 备份/监控/日志（3d）+ 关注到期邮件/求购规格最小匹配（2d）+ p89 上线（1d） | A 轨道 WAL（`/admin/flush`） | 删档演练恢复 ≤10 分钟；告警 2 分钟内到达；离线玩家能收到到期提醒 |

### 第 3 周（新玩法最小闭环 + 缓冲）

| 轨道 | 内容 | 依赖 | 验收标准 |
|---|---|---|---|
| A | P1-1 段位与赛季 MVP（只做展示与结算，7d） | P0-2 战绩可持久化、P0-6 可回滚 | 赛季榜与 `byMode` 战绩一致；重置规则可回滚；不影响现有匹配逻辑 |
| B | P1-2 集火标记 + 快捷指挥（5d，可顺延） | P0-5（观战要看到标记） | 2v2–4v4 生效；标记不落盘；不破坏 AI 托管 |
| C | 缓冲：回归修复、发布检查单、回滚演练（3d） | 全部 | 全量 `mp/test` 通过；发布检查单（缓存键、版本号、回滚脚本）就绪 |

**关键依赖（不可并行）**

1. `P0-2 WAL` → 所有经济新功能（求购、摆摊 P2、段位奖励）。
2. `P0-3 摆摊只减不增` → p89 摆摊 P2 上线（否则 P2 会放大刷物品口子）。
3. `P0-4 团队战观战` → `P0-5 帧完整性`（一次协议改动窗口）。
4. `P0-6 备份/监控` → 任何“不可逆数据结构变更”（段位赛季表、身份绑定）。
5. `P1-2 集火标记` → `P1-3 自动战斗策略`（策略要读标记语义）。

**可并行**：p84 回归 / 前端性能 / 备份监控 / 求购口径互不依赖；p88 家园 P2 与 p89 摆摊 P2 只共享 `items.js`，需约定“托管 API 不改签名”。

---

## 6. 这一版不建议做

| 项 | 理由 | 替代做法 |
|---|---|---|
| **公会/战队** | 同时引入职位权限、共享仓库、审批、解散清算四条新事务链，在单进程 + JSON 下会直接压垮状态机与对账能力；12 人日只是起步 | 先用“跨层组队 + 招募板”满足组织化需求（P1-4） |
| **数据库迁移（Postgres/Redis）** | 当前量级与团队规模不支持运维一个新中间件；迁移期双写风险高于收益 | WAL + 小时级备份 + 对账脚本，把 RPO 压到 1 小时 |
| **观战回放/倍速** | 需要录像存储与客户端时间轴，收益远低于“实时不丢帧” | 先把 P0-5 做扎实，回放登记为 P2 |
| **拍卖钻石计价/捆绑包/跨服交易** | 第二货币会重写税、价格上限与信誉模型；跨服与单进程架构冲突 | 金币单货币 + 一物一卖，维持现状 |
| **段位驱动匹配算法重构** | 匹配是当前唯一“能跑”的复杂逻辑，赛季初期样本不足，改算法只会放大不公平感 | 段位先做展示与结算，匹配阈值不动 |
| **家园产出装备** | 直接冲击拍卖与经济总量，且装备来源仍不可证 | 家园奖励维持金币/钻石托管 |
| **大规模 UI 重构（组件化/构建链）** | 28k 行零构建代码一次性迁移风险极高，且会冻结功能开发 | 只做 P0-8 的“局部增量渲染”，构建链登记为长期项 |

---

## 附录 A：风险登记册（Top 6）

| 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|
| `pid` 冒用导致资产被盗 | 中 | 极高 | P0-1 身份绑定，灰度 10%→50%→100% |
| 宕机回档（无 WAL） | 中 | 高 | P0-2 WAL + P0-6 小时备份 |
| 拍卖/摆摊对账不可追 | 中 | 高 | 四本账（walletTx / auctionJournal / stallJournal / WAL）按 `refId` 串联 |
| 并行分支冲突（`hall.js`/`server.js`） | 高 | 中 | 架构轨道独占两文件，功能分支只改独立模块 |
| 移动端性能回归 | 高 | 中 | 三档机型 + 390 审计纳入发布门禁 |
| 赛季重置舆情 | 中 | 中 | 保底继承 + 提前一赛季公告 |

## 附录 B：验收度量

| 指标 | 目标 |
|---|---|
| 崩溃恢复资产守恒率 | 100%（故障注入 20 次） |
| 对账差异（`reconcile`） | 0 |
| 备份 RPO / RTO | ≤1h / ≤10min |
| 4v4 团队战中端机帧率 | ≥50fps |
| HUD 单次更新耗时 | <2ms |
| 观战漏帧率（30 分钟局） | 0 |
| 390/430/768 溢出项 | 0 |
| 单测通过率 | `mp/test` 保持 21/21 全绿（当前基线已全绿） |

## 附录 C：ADR 摘要

- **ADR-01 继续使用 JSON + WAL，不引数据库**：团队 3 人、日活量级低、无运维；引入 DB 的迁移与双写风险 > 收益。触发重估条件：单文件 >200MB 或 `flush` 单次 >200ms。
- **ADR-02 观战采用“关键帧 + delta + 重同步”，不做录像**：回合制状态可整包重建，回放需要额外存储与时间轴，优先级低于实时正确性。
- **ADR-03 摆摊/拍卖/家园共用 `items` 托管层**：已有 `itemId/originUid/status` 三态，新增材料账本也走同一模式，避免第二套发号器。
- **ADR-04 段位先做展示层**：匹配算法与段位解耦，避免赛季初期样本不足导致的匹配质量下降。
- **ADR-05 公会推迟**：需要新的持久化子系统与权限模型，当前不满足“团队能维护”的标准。

---

*本文件为只读盘点产物，未修改任何业务代码；所有行号基于 `52748bf`，并行分支合入后需按模块重新核对。*
