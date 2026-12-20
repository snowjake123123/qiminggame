# 千层魔塔 · 迭代路线图 P93（p90 之后的增量盘点）

> 盘点对象：团队仓库 `qiminggame`，main `d9cea2692e7bbaa54bf771f2132b9d7222678e17`（工作树含 p87–p91）。
> 性质：只分析，不改代码、不部署。所有结论均带代码位置或测试结果作为证据。

## 0. 结论先行

1. **p91 是这一版真正的分水岭**：服务端第一次有了"身份"（令牌绑定）和"原子持久化"（journal+fsync+rename），但它只完成了"自己人看得见的那一半"。公开快照脱敏了，**通信/交易/竞技场/摊位/观战仍在裸发内部 pid**：静态扫描 `mp/*.js` 共 186 处 pid 类赋值，其中约 100 处会经 `send`/`broadcast` 到达客户端。
2. **publicId 必须整体收口，不能半程发版**。半程状态是"既泄露、又破坏寻址"的最差组合：世界频道仍在广播每个人的 pid（`mp/social.js:805`），而老客户端离线可被安全重绑一次（`mp/auth.js:163-176`）——两者相接就是"知道 pid 即可抢号"的完整攻击链。
3. **不建议逐点改这约 100 处**。在 `conn.send` 出口做**统一的出站脱敏中间件**（字段名白名单 + 递归映射 + 自己例外）、在 dispatch 入口做**统一的入站还原**，服务端部分约 3.5 人日（不含客户端键迁移），比逐点改省一半且不会漏。这是本轮最重要的一条架构决策（ADR-010）。
4. **入站还原名单确实漏了 `to`**（`mp/server.js:440`）。这是当前唯一"必然寻址失败"的入站字段，私聊/私聊历史全走它（`game/js/social.js:755/979/1054`）。属于 30 分钟级修复，但必须和出站脱敏同批发，否则聊天直接不可用。
5. **发版前必须做 publicId 收口（含客户端唯一键）**，理由不是"洁癖"，而是协议不可逆 + 账号可被劫持 + 客户端键迁移越晚越贵。判断：**排在发版前**，预算 5.5 人日（含回归），可与 p92 并行。
6. **比 publicId 更该怕的是备份**。部署脚本只备份代码 + `profiles.json` + `homes.json`（`deploy/deploy-p79.sh:14-18`），而 `data/` 下已有 19 个数据文件 + 2 个 journal 文件（`mp/store.js:6-33`），包含 `auth.json`、`stalls.json`、`auction-listings.json`、`escrow.json`、`mail.json`、`wallet-tx.json`。**一次磁盘故障 = 资产与身份全灭且不可回滚**。p92 的小时级备份是发版前硬门槛，但要补"全 data + 恢复演练"。
7. **战斗状态四副本 + `p.battleId` 这个"影子引用"仍是最大的一类线上脏状态源**。p91 让账本权威化之后，重复结算从"数值错误"升级为"真实资产损失"，因此**结算幂等 + 登录/切层对账必须在发版前**（2.5 人日），完整 BattleRegistry 重构可以放发版后。
8. **观战帧完整性（seq+关键帧+重同步）确认未做**：`mp/spectate.js:62-63` 只存 `{at, payload}`，新观众取"当前最新帧"（`:157/:203`），无帧序号、无关键帧、无 resync。发版后可推，但它是"观战=看幻灯片"的根因。
9. **上次列的"同屏团队战接入观战"要降级为"复核"**：`teambattle` 已接入（`mp/teambattle.js:1474`），队伍 PK 走 `arena.start`（`mp/arena.js:789`）也已接入；真正缺的是 `arenateam.js` 这条链路的观战入口与元数据。别按"从零新建"排期。
10. **公会/战队维持"本版不做"**，段位赛季、回合制 P2、跨层组队、成就称号全部在 P2；**拍卖求购放宽 + 离线提醒、HUD 性能**降为 P1 小项，因为它们不阻断发版，但直接影响首周口碑。

---

## 1. 盘点范围与基线可信度

| 项 | 结论 |
| --- | --- |
| 仓库状态 | 单条压缩提交 `d9cea26`（`git rev-list --count HEAD` = 1），无历史可考古；分支 `trae/agent-ba4968f030f5fdc9`，工作树干净 |
| 上一份 `iteration-roadmap-p90.md` | **仓库 `docs/` 与共享目录 `/trae/shared/agv2_…/` 均不存在该文件**（仅有 `live-systems/`、`turnbattle-spec/` 四份设计稿）。本文件第 3 节按本次任务清单 + 代码现状重建基线，凡属"重建"的条目均已标注 |
| 测试基线 | `mp/test/` 共 28 个用例文件；本次实跑 `p91-auth`(21 断言)、`p91-persistence`(88)、`p91-stacks`(42)、`p90-regression`(43)、`stalls-p2`(106)、`p88-home-p2`(105) **全部 PASS** |
| 运行形态 | 单机 VPS（`114.55.154.26`），systemd `qiminggame-ws` / `qiminggame-web`，静态前端 `:18081`、WS `:18082`；数据为 `data/*.json` 全内存 + 全量落盘（`mp/store.js`） |

> 可信度声明：第 2 节全部为"我读到的代码事实"；第 3 节中"与 p90 的差异"部分依赖任务清单重建，若与旧版原文有出入，以本文件为准并以代码为准。

---

## 2. 现状核对（p87–p92）

### 2.1 已合入（有代码/测试证据）

| 版本 | 交付 | 证据 |
| --- | --- | --- |
| p87 | 大厅移除「市集（摆摊·观战）」入口，5 卡 3+2 重排；「进入高塔/踏入塔中」整行撑开 | `game/js/p83.js:1343`（入口统一到竞技场地图）、`game/css/style.css:4023-4049`（3+2 两行，末行不留空洞，390 同样） |
| p88 | 家园 P2：编辑器双指缩放 0.8–2.0；新增霜庭院迷阵/熔岩地窟，共 **7 套**模板；访客点赞（10/天）与 40 字留言（5s 间隔、敏感词、XSS、园主可删）；用时榜 + 点赞榜 | `mp/homestead.js:39-44`（限次常量）、`:86`（留言清洗）、`:334-340`（7 套模板，含 `frost`/`ember`）、`:1349-1462`（点赞/留言/删）、`:1463+`（rank）；测试 `p88-home-p2` 105 断言通过 |
| p89 | 摆摊 P2：竞技场地图摊位热点、议价（60s 超时、接受按一口价税费与托管）、批量上架（服务端逐件校验/裁剪）、离线营业 30m/2h/4h + 自动收摊退还 | `mp/stalls.js:47`（`OFFER_TIMEOUT_MS`）、`:14`（离线时长）、`:318-334`（`mapRows` + 广播）、批量上架分支 `:695-796`、离线结算 `:844-883`；测试 `stalls-p2` 106 断言通过 |
| p90 | 390 行囊 2 列横卡；AI 队伍邀请队列化（单卡/去重/10s 过期/可关闭）；摆摊 Lv.5 置灰 | `game/js/mp.js:1664-1752`（队列、去重键、10s、开关）、`game/js/p83.js:323`（置灰文案）；`reports/p90-regression/summary.txt` 实测三档分辨率 |
| p91 | `hello` 令牌绑定（sha256 落盘）、公开快照改用 publicId、journal prepare/commit + fsync + rename、摆摊服务端权威账本（只减不增）、竞价扣款崩溃窗口收口 | `mp/auth.js:16-30/98-177`；`mp/server.js:1030-1082`；`mp/store.js:57-145`（journal 恢复）；`mp/stacks.js`（账本 clamp/持久化）；测试 `p91-*` 全通过 |

### 2.2 未合入 / 在跑

| 版本 | 内容 | 核实结论 |
| --- | --- | --- |
| p92 | 小时级备份、`/health` 增强、告警、日志轮转；前端掉帧治理（HUD 差量、P72 字号重算降本） | **未合入**。全仓无备份 cron/systemd timer、无日志轮转、`updateHUD` 仍是全量 DOM 写入（`game/js/map.js:718`）。`/health` 已有较全的业务 stats（`mp/server.js:136-158`），但**不含**备份新鲜度、磁盘水位、写入耗时、journal 残留 |

---

## 3. 与 p90 路线图的差异

### 3.1 已完成（可关闭）

- p87/p88/p89/p90 全部 UI 与玩法项 → 关闭。
- p91 的四个子项（令牌、publicId（部分）、原子持久化、摆摊账本、竞价崩溃窗口）→ 关闭；**唯一遗留是 publicId 的覆盖度**，单独立项（P0-1）。
- 曾经列过的"备份监控"从"可做"升级为"发版前必须"（原因见 §5.2）。

### 3.2 新增（p91 引入，上一版不存在）

| 编号 | 新风险 | 级别 |
| --- | --- | --- |
| N1 | publicId 只改一半：约 100 处出站帧仍发内部 pid，且 `to` 未入还原名单 | **P0** |
| N2 | 老客户端无令牌 + 账号离线 = 可被安全重绑一次（24h 5 次、审计）→ 与 N1 组合成抢号链 | **P0** |
| N3 | 备份范围不含 `data/` 全量 → 资产/身份灾难性不可恢复 | **P0** |
| N4 | 账本权威化后，"重复结算"从数值错误变成真实资产损失 → 结算幂等 + 战斗引用对账 | **P0** |
| N5 | journal 全量落盘 + 每帧 `flush()` 的写放大：`auth.persist` 每次登录都 `store.flush()`（`mp/auth.js:96`） | P1（观测后定） |
| N6 | `publicIdOf` 无记录时回退原文 pid（`mp/auth.js:71`）→ 未迁移账号仍泄露；同时 `hello` 把 pid 截断到 40（`mp/server.js:1033`）与 `PID_MAX=64` 不一致 | P1 |
| N7 | 协议双写期：服务端同时接受 pid/publicId，客户端缓存里也混着两种 key | P1（随 P0-1 收尾） |

### 3.3 失效 / 降级 / 升级（对上次清单的重新排序）

| 上次条目 | 本次判断 | 理由 |
| --- | --- | --- |
| 战斗状态四副本与 BattleRegistry 对账 | **拆成两条**：发版前做"对账 + 结算幂等"（P0-4），发版后做"注册表重构"（P1-6） | 资产风险已经前置，架构重构不必卡发版 |
| 同屏团队战接入观战 | **降级为复核**（P1-2，1 人日） | `teambattle`(`:1474`) 与 `arena.start`(`:789`) 都已 attach，只差 `arenateam` 链路 |
| 观战帧完整性（seq+关键帧+重同步） | P1，不变 | 体验问题，不阻断发版；但"看幻灯片"根因未除 |
| 公会/战队 | **本版不做**（P2-4，9 人日，有明确启动门槛） | 无社交承载数据支撑，且会引入新的权限/资产维度 |
| 段位赛季 | P1（3 人日），发版后第一个迭代 | 需要线上段位分布才能调软重置系数 |
| 回合制 P2（集火/指挥/AI 指令） | P2（5 人日） | 全仓无相关实现（grep `集火|focus|指挥` 为空），依赖 P0-4 |
| 跨层组队与招募板 | P2（5 人日） | 硬限制写死在邀请与接受（`mp/hall.js:2779`、`:2847`），跟随/传送大量同层假设 |
| 成就称号 | P2（3 人日） | 缺统一事件总线，先补事件再谈成就 |
| 拍卖求购规格放宽与离线提醒 | **P1 小项**（1.5 人日） | p81 已上线且限额按信誉分（`mp/auction.js:120-122`），放宽是运营优化；离线提醒缺失是体感问题 |
| HUD 性能 | P1（1.5 人日），与 p92 前端项合并验收 | `updateHUD` 全量重绘 + 战斗事件高频调用 |

---

## 4. publicId 收口专项（本轮重点）

### 4.1 现状：只做了一半

**已脱敏（p91 做的）**

| 位置 | 说明 |
| --- | --- |
| `mp/hall.js:973-978` `playerPublic` | 同层快照 `players[].pid` → publicId（自己与 bot 保留内部 pid） |
| `mp/hall.js:1874` | `snap.home.ownerPid` → 访客视角 publicId |
| `mp/hall.js:2740` `teamState` | 队伍成员 pid、`leader` 已脱敏 |
| `mp/hall.js:2945-2946` `teamKicked` | `byPid`/`targetPid` 已脱敏 |
| `mp/server.js:437-446` | 入站还原：`pid/fromPid/targetPid/homePid/friendPid/peerPid/target` |

**未脱敏（仍裸发内部 pid，按攻击面归类）**

| 面 | 代码位置 | 影响 |
| --- | --- | --- |
| 世界/队伍/私聊 | `mp/social.js:805`（`from.pid`）、`:765`（`to`）、`:832-892`（历史） | **世界频道 = 全服 pid 广播**，最严重 |
| 名片/好友/屏蔽 | `mp/social.js:274`、`:228`、`:566/:582`（好友行）、`:123/:128`（屏蔽） | 名片比较 `pid` 与客户端 `cardPid`（`game/js/social.js:85`），一旦单向脱敏名片直接打不开 |
| 交易 | `mp/social.js:336`（`tradeAsk.fromPid`）、`:504-505`（`tradeState.a/b.pid`）、`:290` | 交易双方寻址 + 界面显示 |
| 组队 | `mp/hall.js:2832`（`invite.fromPid`）、`:2779/:2822/:2887`（`teamInviteResult.pid`）、`:2899/:2911/:2955`（`teamKickResult.targetPid`） | 邀请卡、踢人回执 |
| 场景广播 | `mp/hall.js:954`（`peerLeft`）、`:1617/:1621`（`down`/`hitP`）、`:1697`（`strike`）、`:1721-1754`（`homeTrapFx`）、`:1913`（`revive`） | 每次受伤/倒地/陷阱都会广播目标 pid |
| 竞技场 | `mp/arena.js:259/275/290/320`（列表行）、`:706`（KOF 出战）、`:793`（观战 participants）、`:840`（行动条）、`:1201/:1272/:1290/:1303/:1322`（战斗帧） | 挑战/观战/回合归属 |
| 队伍 PK | `mp/arenateam.js:200` 等（行动条与 targetPid） | PvP 目标寻址 |
| 团队战 | `mp/teambattle.js:160/227` 等（members / order） | 成员与回合 |
| 摊位 | `mp/stalls.js:327`（`mapRows.ownerPid`）、`:391`（`stallView.ownerPid`）、`:369`（`offerView.buyerPid`） | 地图热点、议价面板 |
| 家园 | `mp/hall.js:1102`（`layout.home.ownerPid`，**与 `:1874` 的 snap 脱敏不一致**）、`mp/homestead.js:1482/:1524`（榜单） | 同一份数据两个字段两种口径 |
| 观战 | `mp/arena.js:1303`（winner）、`mp/spectate.js` 元数据 | 观战者可见全部参赛者 pid |

**客户端把 pid 当唯一键的地方（迁移成本所在）**

| 位置 | 用法 |
| --- | --- |
| `game/js/social.js:773/788/838` | `m.from.pid === MP.pid` 判自己；`m.to` 作私聊会话 key；`contacts[m.to]` 作联系人表 |
| `game/js/social.js:81/85` | `Social.cardPid` 与 `profileCard.pid` 相等才渲染名片 |
| `game/js/mp.js:866/2524/2570/3067` | 队伍成员、同层玩家按 pid 匹配自己/队友 |
| `game/js/mp.js:3370-3384` | 点头像 → `peerMenu(pid)` → 挑战/邀请/交易 |
| `game/js/tbattle.js`（77 处） | 团队战按成员 pid 定位回合归属 |
| `game/js/social.js:8` / `blocked` 集合 | 屏蔽集合存的是服务端下发的 id |

> 规模：`mp/*.js` 中 pid 类赋值静态扫描 **186 处**，其中约 100 处属出站帧（含观战缓冲帧与列表行），其余为内部流水/存储结构；客户端依赖 pid 的引用 `mp.js` 70 处、`tbattle.js` 77 处、`social.js` 26 处。逐点改必漏。

### 4.2 为什么必须整体做（攻击链）

```
① 任何玩家在世界频道发言（social.js:805 裸发 from.pid）
        ↓  旁观者/机器人被动收到"全服 pid 花名册"
② 攻击者拿到目标 pid，且目标当前离线（老客户端未存令牌）
        ↓
③ hello 不带令牌 → auth.js:163 判无在线会话 → :174 issue(legacyRebind)
        ↓  令牌轮换，受害者旧令牌立即失效（p91-auth.test 已证明）
④ 攻击者以受害者身份登录：钱包、摊位、拍卖、邮件全部可动
        ↓
⑤ 受害者回来只能再抢一次（24h 内 5 次上限），形成互踢 DoS
```

这条链的每一环单独看都"可接受"，串起来就是**账号接管**。因此：

- 只做出站、不补入站 → 寻址失败，功能崩；
- 只补入站、不做脱敏 → 泄露照旧，攻击链完整；
- 半程发版 = 两头的坏处都拿到。

**结论：publicId 收口必须作为一个整体交付，不允许"先发一半"。**

### 4.3 方案：三段式（出站中间件 + 入站白名单 + 客户端唯一键）

#### 第一段：出站脱敏中间件（取代 90 处逐点改）

在 `mp/server.js` 的 `conn.send` 与 `hall` 的 `Player.send` 出口挂一层 `sanitizeOutbound(obj, viewerPid)`：

```js
/* 出口脱敏：只在发送前做一次，不改业务代码 */
const PID_FIELDS = new Set([
  'pid', 'fromPid', 'targetPid', 'ownerPid', 'buyerPid', 'byPid',
  'homePid', 'friendPid', 'peerPid', 'leaderPid', 'to'
]);

function sanitizeOutbound(obj, viewerPid, depth) {
  if (!obj || typeof obj !== 'object' || (depth || 0) > 6) return obj;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) obj[i] = sanitizeOutbound(obj[i], viewerPid, (depth || 0) + 1);
    return obj;
  }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (typeof v === 'string' && PID_FIELDS.has(k)) {
      /* 自己 / AI 保留内部 pid：客户端要用它识别 self、AI 没有账号 */
      obj[k] = (v === viewerPid || isBotPid(v)) ? v : authIds.publicIdOf(v);
    } else if (v && typeof v === 'object') {
      obj[k] = sanitizeOutbound(v, viewerPid, (depth || 0) + 1);
    }
  }
  return obj;
}
```

要点：
- **单一收口**：所有出站帧（含 `broadcast`、`spectate` 缓冲帧、`stalls.broadcastMap`）都经过 `send`，天然覆盖。
- **自己保留内部 pid** 是过渡期的兼容策略；同时下发 `self: true`（快照已隐含），第三批再把自我例外也切到 publicId。
- 字段名白名单**集中在一处**，新增字段只需改这张表；配套 CI 检查：`mp/*.js` 中形如 `pid: <非 publicIdOf 表达式>` 的出站赋值数量不得增加（防止有人绕开）。
- 性能：仅遍历对象/数组，深度 ≤ 6；战斗帧每帧几十个字段，单帧成本微秒级。为防误伤，`spectate` 的缓冲帧保持"存原始、发送时脱敏"，不做双份存储。

> 备选方案（已否决）：逐点改成 `authIds.publicIdOf(...)`。约 90 处 × 每处都要判断"自己/bot/观战者视角"，回归面比中间件大一个数量级。

#### 第二段：入站还原（补 `to` + 严格化）

```js
const KEYS = ['pid', 'fromPid', 'targetPid', 'homePid', 'friendPid',
              'peerPid', 'target', 'to'];   // ← 新增 to

for (const k of KEYS) {
  const v = msg[k];
  if (typeof v !== 'string' || !v) continue;
  const resolved = auth.resolveId(v);
  if (resolved !== v) { msg[k] = resolved; continue; }
  /* 形状像 publicId 但解析不到：说明是过期/他人标识，直接拒绝，禁止落库 */
  if (/^u[0-9a-f]{24}$/.test(v)) {
    conn.send({ t: 'notice', msg: '对方状态已变化，请刷新面板后重试' });
    return;
  }
}
```

- 覆盖 `chatSend/chatHistory`（`mp/server.js` dispatch 未拦，进 `social.send` 前还原）、`tradeAsk`、`profileGet`、`homeEnter/homeLike/homeComment`、`teamKick`。
- **拒绝而不是透传**：避免把别人的 publicId 当内部 pid 写进好友列表/邮件/交易记录（否则脏数据要清洗）。
- 轮询字段（`msg.target` 兼容怪物 id）无副作用：`resolveId` 对非 publicId 形状原样返回。

#### 第三段：客户端唯一键

- 引入 `MP.peerKey(id)`：统一把"可能是 pid 也可能是 publicId"的值归一，所有 Map/Set/contacts/blocked/`cardPid` 只用这一种 key。
- **自己判定**改为 `m.from.pid === MP.pid || m.from.pid === MP.publicId`（或服务端下发 `self: true`），不再硬编码 `=== MP.pid`。
- `profileCard` 回包必须**回显请求时的 wire id**（服务端把内部 pid 再映射回 publicId），否则 `social.js:85` 的名片比较会永远不相等。
- 一次性迁移：`localStorage` 里已有的 `contacts` / `blocked` 旧 key（内部 pid）在启动时做一次映射（服务端在 `hello` 后下发 `idMap: {旧→新}`，或客户端直接丢弃并重建，成本更低——推荐丢弃 + 保留最近 20 个会话）。

### 4.4 迁移顺序（5 批，每批可独立合并 + 回归）

| 批次 | 内容 | 风险 | 人日 |
| --- | --- | --- | --- |
| B1 | 入站白名单集中化 + 补 `to` + 严格拒绝未知 publicId（**不改任何出站**） | 极低 | 0.5 |
| B2 | 出站中间件上线，白名单先只开"聊天/好友/名片/交易/屏蔽"（`social.js` 全域） | 中（私聊/名片最敏感） | 1.5 |
| B3 | 客户端 `peerKey` + self 判定 + 名片回显 + 会话 key 迁移 | 中（前端回归面大） | 1.5 |
| B4 | 白名单扩到组队/场景广播/竞技场/队伍 PK/团队战/观战/摊位/家园榜单（即全部） | 中 | 1.0 |
| B5 | 收紧自我例外：自己条目也发 publicId（可选，长期） | 低 | 0.5 |

**B1–B4 必须在同一次发版窗口内完成**（可分批合并到 main，但只发一次版）；B5 可延后。B1–B4 合计 4.5 人日，再加 1.0 人日的 e2e 与门禁脚本，即 P0-1 的 5.5 人日。

### 4.5 验收标准（可执行断言）

| 维度 | 验收断言 | 验证方式 |
| --- | --- | --- |
| 伪造/冒用 | ① 无令牌 hello 命中已绑定账号且该账号有在线认证会话 → `E_AUTH`；② 带他人 publicId 作为 `pid` 握手 → `E_AUTH`（`mp/auth.js:138` 已实现，需回归）；③ 用他人 publicId 调 `profileGet/tradeAsk/teamKick/homeCommentDelete` 不能读到/改到他人数据 | 扩 `mp/test/p91-auth.test.js`，新增越权用例 ≥ 12 条 |
| 寻址不失败 | 双客户端 e2e 覆盖 12 条链路：组队邀请/接受/拒绝/踢人、私聊发送/历史、交易发起/状态、名片打开、竞技场挑战、观战进入、团队战回合、家园进入/点赞/留言、摊位议价/购买、排行榜跳转。全部用**服务端下发的 wire id** 作为寻址值 | 新增 `mp/test/p93-identity-e2e.test.js` |
| 无内部 pid 泄露 | 对 `snap / chat / chatHistory / invite / teamList / teamKicked / stallMap / stallView / arenaList / arenaState / spectatorFrame / friendList / blockList / profileCard / tradeState / homeRankData / homeComments` 17 类帧，断言 `JSON.stringify(frame)` 中**不含其他玩家的内部 pid**（自己与 `ai_`/`rk_` 前缀 bot 除外） | 同上，逐帧断言，任一类失败即红 |
| 回归不退化 | `node mp/test/*.test.js` 28 个用例全绿；尤其 `p85-arena`、`p83-ws`、`p86-hall-chat-return`、`stalls-p2`、`p88-home-p2` | CI 脚本 |
| 门禁 | 新增静态检查：`mp/*.js` 出站 `pid:` 直接透传的行数 ≤ 基线（本次扫描约 100 行），只允许下降；白名单表变更需 code review | `node tools/lint-pid-egress.js`（新增） |

### 4.6 排期判断：发版前，还是发版后？

**结论：排在发版前（P0），预算 5.5 人日，与 p92 并行。**

判断依据（三条，按权重）：

1. **协议不可逆**：一旦有客户端把"半程 id"写进 `localStorage`（contacts/blocked/会话 key），后续每次收口都要再做一次迁移，成本随用户数线性上涨。现在是最便宜的时刻。
2. **账号劫持窗口正在最大化**：p91 刚上线，绝大多数老客户端没有令牌 → 重绑窗口对"知道 pid 的人"完全敞开；而泄露面（世界频道）恰好是全服广播。
3. **改动集中、可回归**：出站中间件 + 入站白名单 + 客户端 key 三段都在协议边界，不碰玩法逻辑，回归用例可穷举。

**如果排期被硬顶住**，允许的最小降级（不推荐，且必须在 7 天内补齐）：
- 先关重绑（`auth.js` 里对 `rec.tokenHash` 存在的账号一律拒绝无令牌登录），把"抢号"降级为"登不上"；
- 同时屏蔽 `social.js:805` 世界频道的 `from.pid`（只改这一处，泄露面最大的一处）；
- 但**入站 `to` 必须随第一次发版带上**，否则私聊不可用。

### 4.7 风险点与规避

| 风险 | 说明 | 规避 |
| --- | --- | --- |
| 中间件误伤 | `pid` 字段在少数路径表示"怪物/摊位/条目 id"（如 `attack.target`） | 白名单只收 pid 语义字段；`target` 不入出站表；以 17 类帧断言兜底 |
| 自己例外残留 | 自己保留内部 pid，客户端仍可推断"我的 pid"（无害） | 无害，B5 再收；但**不能**把他人帧回退成内部 pid |
| publicId 回退原文 | 无账号记录时 `publicIdOf` 返回原文（`mp/auth.js:71`） | 加告警：非 bot 且无记录时打日志并计数；P1-6 改为确定性哈希兜底 |
| 多端登录 | 同一 pid 多端，publicId 稳定 → 无影响 | 无需处理 |
| 观战缓冲帧 | 帧在内存里存原始数据 | 只在发送出口脱敏，缓冲不脱敏（避免二次映射） |
| 旧客户端 | 收不到 publicId（无 token 但有 pid） | 服务端始终下发 `publicId`；客户端 `mp.js:102` 已持久化 |
| 性能 | 每帧递归 | 深度 ≤ 6、字段白名单 O(1)，单帧 < 50µs；压测 200 并发观战验证 |

---

## 5. 其余高风险专项

### 5.1 重绑窗口（N2）

现状：`mp/auth.js:163-176` —— 已绑定但无令牌时，只要该 pid 没有"已认证在线会话"，就允许重绑并轮换令牌，24h 内最多 5 次（`REBIND_MAX_PER_DAY`），写审计。

问题：这是"迁移期兼容"设计，但没有**结束条件**。上线越久，被抢的账号越多，且受害者无法自证（旧令牌已作废）。

建议（P0-3，1 人日）：
1. 记录 `lastTokenLoginAt`：**只有从未用令牌成功登录过的账号**（即真·老账号）才允许无令牌重绑；已被现代客户端认证过的账号一律 `E_AUTH_REQUIRED`。
2. `hello` 增加客户端版本字段，低于 p91 的客户端直接返回"请刷新页面"（刷新即拿到令牌，成本极低）。
3. 重绑成功向该账号发站内信 + 审计告警（当前只有 `onAudit` 日志）。
4. 迁移期结束后（建议 7 天，以"令牌握手占比 ≥ 99%"为判据）**彻底关闭重绑**，代码保留开关但默认关。

验收：① 老账号（从未令牌登录）可重绑 1 次并拿到新令牌；② 已被现代客户端认证过的账号，离线时无令牌登录被拒；③ 关闭开关后，任何无令牌登录都返回 `E_AUTH_REQUIRED` 且给出刷新指引；④ 审计能查到最近 24h 的每次重绑来源。

### 5.2 备份与回滚（N3，最容易被忽视的 P0）

现状证据：
- `deploy/deploy-p79.sh:14-18`：只 `tar` 了 `server`、`frontend` 目录 + `cp profiles.json` + `cp homes.json`。
- `mp/store.js:6-33`：`data/` 实际有 19 个数据文件 + 2 个 journal 文件（`commit-journal.json` / `.commit`），含 `auth.json`（身份）、`stalls.json` + `stall-journal.json`（摆摊托管）、`auction-listings.json` + `escrow.json` + `auction-wanted.json`（拍卖托管与求购预付款）、`mail.json`、`wallet-tx.json`、`home-social.json`、`trade_journal.json`、`drops-ledger.json`。
- 也就是说：**代码可回滚，数据不能**。而 p91 之后数据里第一次有了"身份"和"托管资产"。

要求（P0-2，2 人日）：
1. 每小时全量快照整个 `data/`（不是挑文件）→ 本地保留 48 份小时 + 7 份日；异地至少 1 份（对象存储/另一台机）。
2. **恢复演练脚本**：解包到临时目录 → 逐文件 `JSON.parse` → 校验 `auth.accounts` 数、`wallet` 总额、摊位/拍卖托管条目数与快照一致 → 输出差异报告。演练必须能在 10 分钟内跑完并有记录。
3. 部署脚本同步改造：发布前快照改为"全 data"，回滚 = 代码回滚 + data 恢复（两段式，且回滚前再次快照）。
4. `/health` 增加 `backup: { lastOkAt, ageSec, sizeBytes }`、`data: { lastFlushAt, journalPending }`、`disk: { freePct }`。

验收：① 手工删掉一个 data 文件后能从最近小时快照恢复且校验通过；② `backup.ageSec > 7200` 触发告警；③ 回滚演练（上一个版本代码 + 发布前 data）在 15 分钟内完成，登录/钱包/摊位数据无丢失；④ p92 若已实现备份，必须确认其范围覆盖全 `data/` 且包含 `auth.json`。

### 5.3 战斗状态四副本（N4）

现状：同一场战斗的状态散落在 5 处（上次口径的"四副本"= 4 张表 + 1 个影子引用 `p.battleId`），彼此没有对账：

| 副本 | 位置 | 作用 |
| --- | --- | --- |
| `p.battleId` | `mp/arena.js:633/782/1174`、`mp/teambattle.js:1459`、`mp/arenateam.js:657/722/838` | 玩家身上的"影子引用" |
| `hall.battles.byPid` | `mp/teambattle.js:1298-1301` | PvE/组队战权威表 |
| `hall.arena.byPid` | `mp/arena.js:224` | 回合制 1v1/KOF/队伍 PK 权威表 |
| `hall.spectate.byPid` | `mp/spectate.js:25` | 观战者 → battleId |
| `claim.battleId` | `mp/claim.js:119-169` | 怪物归属票据 |

已有自愈只有一处：登录重连时清掉"已结算/不存在"的 `battleId`（`mp/server.js:1114-1117`、`mp/hall.js:2183`）。

发版前最小集（P0-4，2.5 人日）：
1. **结算幂等**：`settle(battleId, nonce)`，用 `battleId + 结算类型` 做去重键，重复调用直接返回上次结果；资产侧统一走 wallet/mail 的既有幂等键，禁止二次 `credit/debit`。
2. **三个对账时机**：登录、切层/进战斗前、战斗结束后 5s 巡检。规则：`p.battleId` 有值但三张权威表都查不到 → 清空并回大厅；权威表有值但玩家不在 participants → 从表中摘除。
3. **启动一致性**：服务启动后遍历所有 `p.battleId`，与权威表比对并打点计数（`staleBattleRefs`），这个指标进 `/health`。
4. 观战表与战斗表联动：战斗结束必须清理 `spectate.byPid`（已有 `detach` 路径，需补断言）。

验收：① `kill -9` 随机时刻重启 20 次，玩家 100% 能重新进层/进战斗，无"幽灵战斗中"；② 同一战斗重复触发结算 10 次，钱包总额只变化 1 次；③ 压力：200 人并发进战斗/结算，`staleBattleRefs` 收敛到 0。

发版后（P1-6）：抽 `BattleRegistry`（`battleId → {kind, phase, participants}`）作为唯一权威，`p.battleId` 降级为派生缓存。

### 5.4 观战帧完整性

现状：`mp/spectate.js:62-63` 帧结构是 `{ at, payload }`；新观众取"当前最新帧"（`:157`、`:203`）；`FRAME_KEEP` 截断；无 `seq`、无关键帧、无 resync。掉帧 = 花屏，切后台回来 = 画面跳跃。

P1-1（2 人日）：
1. 帧加单调 `seq`，每 10 帧或状态跃迁（`round`/`phase`/`turn` 变化）打 `key: true` 全量帧。
2. 观众加入带 `fromSeq`，服务端回 `resync`（最近关键帧 + 关键帧之后的增量）。
3. 客户端按 `seq` 去重与补帧；`spectatorEnd` 带 `finalSeq`，客户端据此判定"播完"。
4. 验收：丢 30% 帧不花屏；切后台 30s 回来 1 帧内恢复；观战侧回合数与战斗侧一致；200 观众同场 CPU 增幅 < 15%。

---

## 6. 更新后的 P0 / P1 / P2 清单

> 人日按"1 后端 + 1 前端可并行"估算，含自测，不含联调等待。

### P0（发版前必须，合计 ≈ 13.5 人日）

| 编号 | 目标 | 关键设计点 | 依赖 | 人日 | 风险 |
| --- | --- | --- | --- | --- | --- |
| P0-1 | publicId 整体收口：出站无内部 pid、入站可还原、客户端键统一 | 出口中间件（ADR-010）+ 入站白名单（补 `to`，ADR-011）+ `peerKey`/self/名片回显；17 类帧断言 | p91 auth（已具备） | 5.5 | 前端回归面大；旧客户端会话 key 迁移 |
| P0-2 | 数据可恢复：全 `data/` 小时备份 + 恢复演练 + 回滚 SOP | 整目录快照、异一份、JSON 校验 + 资产对账、部署脚本两段式回滚 | 与 p92 合并 | 2.0 | 恢复脚本本身出错 → 必须先演练再上线 |
| P0-3 | 关闭"抢号"窗口 | `lastTokenLoginAt` 门禁、版本门禁、重绑站内信 + 告警、到期硬关 | P0-1 的 publicId 下发 | 1.0 | 老客户端被挡在门外 → 文案必须给"刷新页面"路径 |
| P0-4 | 战斗引用对账 + 结算幂等 | `settle(battleId, nonce)`、三时机对账、`staleBattleRefs` 指标 | 无 | 2.5 | 误清有效 battleId → 需保守规则 + 回归 |
| P0-5 | 可回滚发布 | `VERSION`/`DEPLOY_STAMP`、发布前快照、灰度（先内测号 10 分钟）、一键回滚 | P0-2 | 1.0 | 回滚忘记回 data |
| P0-6 | 可观测最小集 | `/health` 加备份新鲜度/磁盘/journal 残留/flush 耗时；告警（备份超 2h、ws 掉线、flush 失败）；日志轮转 | p92 | 1.5 | 日志轮转配置错 → 丢日志或撑爆磁盘 |

### P1（发版后 1–2 周，合计 ≈ 12 人日）

| 编号 | 目标 | 关键设计点 | 依赖 | 人日 | 风险 |
| --- | --- | --- | --- | --- | --- |
| P1-1 | 观战帧完整性 | `seq` + 关键帧 + `resync` + `finalSeq` | 无 | 2.0 | 客户端播放器改造 |
| P1-2 | 团队/同屏观战缺口复核补齐 | 先核查 `arenateam` 链路，再决定是否新增 attach 与元数据 | P1-1 | 1.0 | 可能"已基本完成"，避免重复建设 |
| P1-3 | 段位赛季 MVP | `profile.season{tier, points, peak}`、月度软重置（points×0.6、tier 降 1 保 peak）、赛季奖励走 mail | 线上段位分布数据 | 3.0 | 重置引发投诉 → peak 称号保留 |
| P1-4 | 求购规格放宽 + 离线提醒 | 按信誉/等级提额；撮合/达标 → 站内信 + 上线摘要 | p81 求购 | 1.5 | 放宽后刷单 → 保留每日次数 |
| P1-5 | HUD 性能（含 p92 前端项） | `updateHUD` 差量（缓存上次值 + rAF 合并 + 离屏跳过）；P72 字号重算降本 | p92 未合入部分 | 1.5 | 差量漏字段 → 需"全量兜底"开关 |
| P1-6 | `BattleRegistry` 重构 + publicId 兜底硬化 | 战斗唯一权威表；`publicIdOf` 无记录时确定性哈希兜底 + 告警 | P0-4 | 2.0 | 重构面大，必须带开关 |
| P1-7 | journal 写放大观测与调优 | 统计 `flush` 次数/耗时；`auth.persist` 合并到批量提交 | P0-6 指标 | 1.0 | 调优过度 → 掉电丢最近写 |

### P2（2–4 周，合计 ≈ 24 人日）

| 编号 | 目标 | 关键设计点 | 依赖 | 人日 | 风险 |
| --- | --- | --- | --- | --- | --- |
| P2-1 | 跨层组队 + 招募板 | 队伍脱离 floor 绑定（`followFloor`）、邀请按 `teamId` 寻址、招募列表 + 30s 过期 | P1-6 | 5.0 | 跟随/传送大量同层假设（`hall.js:3166+`） |
| P2-2 | 回合制 P2：集火/指挥/AI 指令 | 指令队列（每回合一次）、指令广播、AI 服从度与超时 | P0-4 | 5.0 | 回合制卡死风险（已有 `turn-guard` 用例，需扩展） |
| P2-3 | 成就称号 | 统一事件总线（复用 daily 埋点）+ 配置表 + 称号展示位 | P1-3 | 3.0 | 刷成就 → 服务端计数唯一入口 |
| P2-4 | 公会/战队（**本版不做**） | 组织架构、权限、公会资产与日志、跨公会战 | DAU/留存数据达标 | 9.0 | 长期运营与合规成本；启动门槛：周留存 ≥ 20% 且组队使用率 ≥ 40% |
| P2-5 | 压测与容量基线 | 200/500 并发脚本、内存与 flush 耗时曲线、扩容阈值 | P0-6 | 2.0 | 单机 JSON 全量落盘是硬上限，先量化再谈分片 |

---

## 7. 未来 2–3 周：三条轨道

> 假设 1 后端 + 1 前端 + 架构评审；每周 5 个工作日。轨道之间只在"协议变更"处串行，其余并行。

### 轨道 A · 身份与协议（负责人：后端 + 前端）

| 阶段 | 内容 | 验收标准 |
| --- | --- | --- |
| A-1（第 1 周前半） | B1 入站白名单 + `to`；B2 出站中间件（仅 social 面） | 私聊/世界/名片/交易/好友全链路 e2e 绿；`chat` 帧不含他人内部 pid |
| A-2（第 1 周后半） | B3 客户端 `peerKey`/self/名片回显/会话 key | 名片能打开；自己的世界消息判定为 self；联系人列表不串人 |
| A-3（第 1 周后半） | B4 白名单扩全（组队/场景/竞技场/团队战/观战/摊位/家园） | 17 类帧泄露断言全绿；28 个测试全绿 |
| A-4（第 2 周前半） | P0-3 重绑门禁 + 版本门禁 + 审计告警 | 老账号可迁移 1 次；现代账号被拒；开关关闭后无重绑 |

### 轨道 B · 数据与稳定性（负责人：后端 + 运维）

| 阶段 | 内容 | 验收标准 |
| --- | --- | --- |
| B-1（第 1 周） | P0-2 全 data 小时备份 + 恢复演练脚本 | 删文件可恢复、校验通过、演练 ≤ 10 分钟 |
| B-2（第 1 周） | P0-6 `/health` 扩展 + 告警 + 日志轮转 | 备份超 2h 告警；磁盘水位进 health；日志按日切且总量受控 |
| B-3（第 2 周前半） | P0-4 结算幂等 + 三时机对账 | 重复结算 10 次资产只变 1 次；20 次 kill -9 重启无幽灵战斗 |
| B-4（第 2 周后半） | P0-5 回滚 SOP + 灰度 + 一次真实演练 | 15 分钟内完成"代码回滚 + data 恢复" |

### 轨道 C · 玩法与体验（负责人：前端为主）

| 阶段 | 内容 | 验收标准 |
| --- | --- | --- |
| C-1（第 2 周） | P1-1 观战帧完整性 | 丢 30% 帧不花屏；切后台 30s 1 帧内恢复 |
| C-2（第 3 周） | P1-2 观战缺口复核 + P1-4 求购放宽/离线提醒 | 团队战观战可用；求购达成有站内信 + 上线摘要 |
| C-3（第 3 周） | P1-5 HUD 差量 + P1-3 赛季方案定稿（先出设计，不上线） | 390 设备战斗帧率提升可量化（≥ 15%）；赛季参数有线上分布依据 |

**发版窗口建议**：轨道 A 的 A-1~A-4 + 轨道 B 的 B-1~B-4 **全部完成**才具备发版条件（与 §8.2 一致）。若时间被压缩，只允许把 B-4 的"自动化"降级为"人工演练记录"，**不得跨过"备份可恢复"和"入站 `to`"这两条线**。

---

## 8. 这一版发版前「必须做」与「可以推后」的分界

### 8.1 判据（三问，任一为"是"即必须）

1. **会造成不可逆的资产或账号损失？**（备份、重绑、结算幂等）
2. **发版后无法回滚？**（协议/数据格式不可逆，如 publicId 半程、data 格式）
3. **会阻断核心闭环或让事故无法定位？**（入站 `to`、`/health`、日志轮转、回滚 SOP）

### 8.2 必须做（发版门槛）

- ✅ **P0-1 publicId 整体收口**（含入站 `to`、客户端唯一键、17 类帧断言）——判据 2+1
- ✅ **P0-2 全 data 备份 + 恢复演练**——判据 1
- ✅ **P0-3 重绑门禁**——判据 1
- ✅ **P0-4 结算幂等 + 战斗引用对账（最小集）**——判据 1
- ✅ **P0-5 回滚 SOP + 灰度 + 版本号**——判据 2+3
- ✅ **P0-6 `/health` 关键指标 + 告警 + 日志轮转**——判据 3（磁盘打满 = 直接停机）

**合计 ≈ 13.5 人日**，按 1.5 人并行约 2 周（含回归与演练），与轨道计划一致。

### 8.3 可以推后（明确不进发版）

- ⏸ P1-1 观战帧完整性、P1-2 团队观战缺口、P1-5 HUD 性能（体验类，不影响资产与寻址）
- ⏸ P1-3 段位赛季、P1-4 求购放宽/离线提醒（运营类，需要线上数据）
- ⏸ P1-6 `BattleRegistry` 重构、P1-7 journal 调优（架构类，有 P0-4 兜底）
- ⏸ P2 全部：跨层组队与招募板、回合制 P2、成就称号、公会/战队、压测基线
- ⏸ publicId 的 B5（自我例外也切 publicId）

### 8.4 发布检查清单（每次发版照抄）

1. `git rev-parse HEAD` 记录到 `VERSION`；`DEPLOY_STAMP` 写入。
2. 发布前：全 `data/` 快照（含 `auth.json`）+ 异地副本；记录 `walletTotals()` 与托管条目数。
3. 部署：代码切换 → 启动 → `/health` 校验（`backup.ageSec < 3600`、`journalPending=false`、`staleBattleRefs=0`）→ 内测号 10 分钟灰度。
4. 发布后 30 分钟观测：`hello rejected` 计数、重绑次数、`flush` 失败、ws 断线率、公开帧泄露断言（抽样）。
5. 回滚条件（任一即回滚）：登录失败率 > 2%、资产对账不平、`backup.ageSec` 超限、出现 publicId 泄露告警。

---

## 9. ADR 摘要

| 编号 | 决策 | 理由 | 代价 |
| --- | --- | --- | --- |
| ADR-009 | 对外身份用不透明 `publicId`（`u`+24hex），内部 pid 只存在服务端与自己的帧里 | pid 是客户端可自选字符串，等于账号名；公开即等于把账号名广播给全服 | 客户端所有键要迁移；服务端要有映射层 |
| ADR-010 | 出站脱敏放在 `send` 出口做中间件，字段名白名单集中维护 | 约 100 处出站帧逐点改必漏；出口是唯一必经之路 | 每帧一次浅遍历；白名单需要防绕过门禁 |
| ADR-011 | 入站还原集中在一个白名单，并对"形状像 publicId 但解析不到"直接拒绝 | 避免把他人标识当 pid 落库产生脏数据 | 需要覆盖所有新增消息字段的评审纪律 |
| ADR-012 | 存储层"不迁移存量数据，只在出口映射" | 聊天/好友/交易/摊位存量都存内部 pid，迁移数据风险远高于映射 | 出口映射必须 100% 覆盖（靠帧断言兜底） |
| ADR-013 | 备份以"整个 data 目录"为最小单位，不做按文件挑选 | 文件间有引用（托管↔挂单↔流水），挑文件恢复必产生孤儿资产 | 单份体积变大（可接受） |
| ADR-014 | 结算必须幂等（battleId+类型 去重），并在登录/切层/结束三时机对账 | p91 之后重复结算 = 真实资产损失 | 需要给 wallet/mail 补幂等键 |

---

## 10. 附录：证据索引

**核心代码**
- 身份：`mp/auth.js`（sha256/`publicIdOf`/`resolveId`/`authenticate`）、`mp/server.js:437-446`（入站还原）、`:1030-1082`（hello）
- 持久化：`mp/store.js:57-145`（journal prepare/commit/replay）、`:6-33`（data 文件清单）
- 摆摊/账本：`mp/stalls.js`、`mp/stacks.js`
- 战斗：`mp/arena.js`、`mp/arenateam.js`、`mp/teambattle.js:1295-1461`、`mp/claim.js:191-199`
- 观战：`mp/spectate.js:62-63/157/203`、`mp/arena.js:789/1267/1288-1305`
- 社交：`mp/social.js:120-145/228/274/504-505/560-610/765-892`

**测试基线（本次实跑）**
- `mp/test/p91-auth.test.js` → 21 断言 PASS（含"公开快照改用 publicId""publicId 可被服务端还原""离线重绑轮换令牌"）
- `mp/test/p91-persistence.test.js` → 88 PASS
- `mp/test/p91-stacks.test.js` → 42 PASS
- `mp/test/p90-regression.test.js` → 43 PASS
- `mp/test/stalls-p2.test.js` → 106 PASS
- `mp/test/p88-home-p2.test.js` → 105 PASS

**未合入核实**
- 无备份定时任务、无日志轮转配置；`/health`（`mp/server.js:136-158`）无备份/磁盘/写入字段；`updateHUD`（`game/js/map.js:718`）仍全量重绘。
