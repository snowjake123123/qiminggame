# 三套联机系统设计总览

> 基线：`qiminggame` 仓库 `origin/p42-turnbattle-fixes`（已只读 fetch）。
> 对照代码：`mp/wallet.js`、`mp/mail.js`、`mp/claim.js`、`mp/cave` 相关实现（`mp/hall.js`）、`mp/arena.js`、`mp/teambattle.js`、`mp/social.js`、`mp/store.js`、`game/js/mp.js`、`game/js/social.js`、`game/js/state.js`、`game/css/style.css`。
> 版本口径：p42 已有服务端钱包、邮箱、钥匙账本、等级、签到、单人榜、洞窟实例与怪物占用/等待队列；**尚无拍卖行、竞技场地图、家园**。本组设计是在这些底座上增量实现，不另起一套经济系统。

---

## 0. 结论先行

1. **三套系统共用同一块底座**：服务端权威钱包（`wallet.js`）+ 邮箱交割（`mail.js`）+ 服务端物品托管（新增 `items.js`）+ 实例化场景（复用 `Floor` 的 cave 模式）。
2. **拍卖行不是“摆摊”**：必须是“服务端托管 + 一口价 + 到期邮件退回”，否则客户端可伪造 `uid` 复制装备。P0 先做金币单一货币、装备单件、固定 24 小时。
3. **竞技场地图不是新战斗系统**：地图层复用 `Floor` 的移动/快照/组队/交易；1v1 复用 `arena.js`；队伍 PK 在 P0 用“擂台制（KOF）串行 1v1”，P1 再上同屏 3v3。这样避免重写回合制战斗。
4. **家园的核心不是编辑器，而是奖励托管**：奖励必须由园主从服务端钱包预先托管，访客领取只能“转移”不能“增发”；编辑器只允许在预算与连通性校验通过后发布。
5. **最大风险是装备来源不可证**：p42 的装备 `uid` 与属性仍由客户端上报，服务端只能校验模板、强化区间与词条白名单。拍卖/家园 P0 只能保证“一物一卖、奖励不超发”，不能证明装备是合法掉落。P1 用“服务端掉落凭据（dropEnt）”闭环。

**建议上线顺序**：钱包/邮件（p42 已有，先补审计）→ 拍卖行 P0 → 竞技场地图 P0 → 家园 P0 → 三套 P1。

---

## 1. 现状基线（p42 可直接复用的能力）

| 能力 | 现有实现 | 对本组的价值 | 缺口 |
|---|---|---|---|
| 服务端钱包 | `mp/wallet.js`：`state/importOnce/apply/credit/debit/trade/recent`，流水 `store.addWalletTx` | 拍卖扣款、卖家到账、家园托管、竞技奖励 | `TX_KINDS` 未含拍卖/家园；无系统托管账户；无强制落盘 |
| 邮箱 | `mp/mail.js`：`add/list/read/claim/remove/system/pm`，附件支持金币/钻石/物品/宝箱 | 拍卖到期退回、成交通知、家园奖励异常兜底 | `claim` 对装备只下发 `tplId`，会丢强化/词条；无装备快照字段 |
| 物品归属 | `mp/social.js`：`inv`、`locks`、`syncInv`、交易时 `uidSeq` 重分配 | 拍卖托管可复用“玩家+uid”锁与重分配思路 | 仅内存、随登录重建；无持久化托管表 |
| 实例/场景 | `mp/hall.js` 的 `Floor` + `cave` 分支；`caves` 独立 Map；`moveInto/leaveCave` | 家园个人实例、竞技场地图可直接套用 | `Floor` 与塔层逻辑耦合，需加 scene 分支 |
| 回合制战斗 | `mp/arena.js`（1v1）、`mp/teambattle.js`（队伍 PvE）、`mp/tbconfig.js` | 竞技场 1v1 原样复用；团队 KOF 串行复用 | 无多目标 PvP、无队伍匹配 |
| 占用/排队 | `mp/claim.js`：怪物占用与等待队列 | 竞技场匹配队列、家园实例占位可借鉴状态机 | 面向怪物，不面向玩家/房间 |
| 客户端钱包/邮箱 UI | `game/js/mp.js`：`MP.applyWallet`、`MP.mail`、960×1500 大弹窗 | 拍卖/家园 UI 统一 960 宽规格 | 无拍卖/家园入口与面板 |
| 装备应用 | `game/js/social.js` 的 `Social.applyTrade` 保留 `stats/enh/affixes/uid` | 拍卖交割应复用同一套“保留快照”逻辑 | `MP.applyLoot` 的 `equip` 分支只认 `tplId` |

---

## 2. 共用底座设计

### 2.1 钱包与流水（直接扩展 `mp/wallet.js`）

**统一原则**

- 余额只存 `store.profile(pid).gold/diamond`，所有变更走 `wallet.apply`。
- 先写 `walletTx`，再改余额；失败不改状态。
- 新增流水类型：`auction_fee`、`auction_buy`、`auction_sale`、`auction_tax`、`home_fund`、`home_reward`、`home_refund`。
- 经济关键操作（拍卖成交、家园发布/领取）在返回 ack 前调用 `store.flush()`，避免 800ms 防抖窗口内进程崩溃导致“钱扣了、状态没落盘”。
- 所有金额 `Math.round` + 非负裁剪；价格、税率、上限全部服务端常量，客户端只传意图。

**建议新增接口**

```js
// mp/wallet.js
transfer(fromPid, toPid, amount, type, refId) // 原子双边；任一方失败则整体失败
fundEscrow(pid, amount, refId)                // 扣园主，记 home_fund
refundEscrow(pid, amount, refId)              // 退园主，记 home_refund
```

### 2.2 服务端物品托管（新增 `mp/items.js`）

p42 的 `Social.inv` 是“登录后由客户端 card 重建”的内存表，不能直接承载跨重启的拍卖托管。新增一个**持久化托管层**，只负责“被系统接管的物品”，不试图接管整个背包。

```js
// mp/items.js 核心数据
{
  itemId: "ai_000001",          // 服务端全局物品 id，永不复用
  ownerPid: "p...",             // 当前归属（托管时为卖家）
  originUid: "37",             // 客户端 uid，仅审计/对账
  snapshot: { tplId, name, slot, rarity, enh, stats, affixes, power },
  status: "escrow" | "sold" | "returned" | "mail" | "void",
  refType: "auction" | "home" | "mail",
  refId: "au_000001",
  createdAt, updatedAt
}
```

**与现有 `uid` 的关系**

- 客户端 `uid` 由 `Sys.nextUid()` 生成，只在单个存档内唯一，**不能跨玩家当主键**。
- 交易已用 `social.uidSeq`（`900000000` 起）重分配；拍卖沿用同一思路，抽出 `itemflow.allocClientUid()`，交易/拍卖/邮件共用，避免两套发号器撞号。
- 托管物品用 `itemId` 标识；交割时下发新的 `uid`（`>= 900000000`），客户端 `addStack` 直接采用。
- 上架后客户端 card 仍可能上报旧 `uid`：`social.syncInv` 必须把“托管中的 originUid”视为不可见，不能因为快照抖动把物品复活。

### 2.3 邮箱交割（扩展 `mp/mail.js`）

- 拍卖到期/下架、成交通知、家园异常补偿统一走邮箱。
- 装备附件必须带完整快照：

```js
attach: {
  items: [{
    kind: "equip", tplId: 12, name: "…", rarity: 4, enh: 3,
    stats: { hp, atkMin, atkMax, defMin, defMax, spd, crit, luk },
    affixes: [{ id: "crit", v: 0.12 }], uid: "900001234"
  }]
}
```

- **必须修改** `mail.claim` 与客户端 `MP.applyLoot`：当前装备附件只发 `{kind:'equip', tplId}`，客户端 `addEquip` 会重新随机属性/词条，拍卖的高强化装备会被“洗掉”。交割必须走 `addEquip(tplId, stats, { uid, enh, affixes })`。
- 领取幂等：`mailId + attachmentIndex`；装备领取前校验 `social.inv.bagCount < BAG_MAX`，满了保留附件并返回 `BAG_FULL`。

### 2.4 实例与场景框架

复用 p42 `Floor` 的 `cave` 分支模式，新增两类 `opts`：

| 场景 | opts | 布局 | 生命周期 |
|---|---|---|---|
| 竞技场地图 | `scene: 'arena'` | `G.buildArena(seed)` 固定社交地图 | 常驻，按需创建；空场景 5 分钟回收 |
| 家园实例 | `home: { ownerPid, version, layout }` | 由园主布局生成 | 每个访客一份；访客离开/掉线 60 秒回收 |

**必须给 `Floor` 加的分支**

- `buildRuntime()`：`scene==='arena'` 用 `G.buildArena`；`home` 用 `G.buildHome(layout)`；二者都不生成塔层怪物/宝箱/楼梯。
- `tick()`：两类场景跳过 `reviveTick/respawnTick/botTick/monsterTick/drops`，只广播快照。
- `attack/take/stairs`：竞技场地图直接拒绝；家园只允许攻击“家园怪物”和领取“家园奖励”。
- `snapshot()`：带 `scene` 字段，客户端据此切换 HUD 与可交互集合。

### 2.5 协议与错误码规范

- 所有经济/交易请求带 `reqId`（客户端随机串），服务端按 `pid+reqId` 做 10 分钟幂等。
- 统一错误：

```js
{ t: 'err', reqId, code: 'E_BALANCE', msg: '金币不足', detail: {} }
```

- 错误码前缀：`E_WALLET_*`、`E_ITEM_*`、`E_AUCTION_*`、`E_PK_*`、`E_HOME_*`。
- 服务端只下发展示字段；`pid`、`uid`、余额等敏感字段按现有资料卡规则裁剪。

### 2.6 防刷总原则

1. **能托管就托管**：拍卖物品、家园奖励先进入服务端状态，客户端只发意图。
2. **能转移就不增发**：家园奖励是园主钱包 → 访客钱包的转移；竞技奖励是有限产出（每日前 3 场全额）。
3. **所有产出有上限**：每日场次、每日件数、价格上下限、奖励池上限、每日领取上限。
4. **所有异常可对账**：`walletTx` + `tradeJournal` + `auction/listings` + `home/visits` 四本账，客服可按 `refId` 串起来。
5. **承认边界**：P0 不能证明装备合法来源；P1 用服务端掉落凭据闭环。

---

## 3. 三套系统关系

```mermaid
flowchart LR
  W[wallet.js 服务端钱包] --> A[拍卖行]
  W --> H[家园]
  W --> P[竞技场地图]
  M[mail.js 邮箱] --> A
  M --> H
  I[items.js 物品托管] --> A
  I --> H
  F[Floor 实例框架] --> S[ArenaScene 竞技场地图]
  F --> HI[HomeInstance 家园实例]
  AR[arena.js 1v1] --> S
  TB[teambattle.js 回合制] -.P1 3v3.-> S
  CL[claim.js 占用/队列] --> S
  SO[social.js 交易/聊天] --> S
  ST[store.js 持久化] --> A
  ST --> H
  ST --> I
```

**边界关系**

- 拍卖行只处理**装备**，不处理金币直售、材料、药水；金币只作为计价货币。
- 竞技场地图不产出装备、不与塔层共享怪物；只产出有限金币/钻石与战绩。
- 家园不产出装备 P0；奖励只发金币/钻石，且来自园主托管。
- 三套系统都要求 `walletImportedAt` 已存在（p42 登录时自动迁移）；未迁移时拒绝经济操作并提示。

---

## 4. 分阶段路线

| 阶段 | 拍卖行 | 竞技场地图 | 家园 |
|---|---|---|---|
| **P0** | 托管/上架/一口价/5% 税/24h/到期邮件/5 件上限/960 UI | 共享场景/自由走动/对话/交易/组队/1v1 挑战/排队/擂台制队伍 PK/冷却 | 个人实例/9×9 编辑器/怪物+障碍+奖励/发布校验/访客/托管奖励/每日上限/持久化 |
| **P1** | 搜索排序/钻石计价/价格建议/成交历史/洗钱检测/服务端掉落凭据 | 同屏 3v3/观战/段位/赛季/场景频道/表情/匹配放宽 | 家园浏览/点赞/园主在场/装备奖励/主题皮肤/访客留言/排行榜 |
| **不做** | 竞价、捆绑包、跨服 | 塔层与竞技场互通、PvP 掉落 | 家园产出装备/资源 | 

---

## 5. 对现有模块的总改动

| 文件 | 改动 | 所属 |
|---|---|---|
| `mp/wallet.js` | 增加 `auction_*`/`home_*` 流水类型、`transfer/fundEscrow/refundEscrow`、关键操作 `flush` | 共用 |
| `mp/mail.js` | 装备附件保留完整快照；领取校验背包；`mailFull` 对拍卖/家园重试 | 共用 |
| `mp/social.js` | `syncInv` 忽略托管 `originUid`；交易发号器抽到 `itemflow`；交易/组队/聊天判断 `pkBusy` | 共用 |
| `mp/store.js` | 新增 `auctions/escrow/homeVisits/homes` 文件与 CRUD；`stats()` 增加计数 | 共用 |
| `mp/server.js` | 路由 `auction*`、`home*`、`arenaScene*`、`pk*`；`hello` 下发拍卖/家园状态 | 共用 |
| `mp/hall.js` | `Floor` 增加 `scene/home` 分支；新增 `arenaScene`、`homes` 实例管理；`inPvp` 守卫 | 竞技场/家园 |
| `mp/arena.js` | `start` 支持 `keepScene`；`finish` 走 `wallet.credit`（p42 已做）；增加队伍 KOF 编排接口 | 竞技场 |
| `mp/items.js` | 新增：托管物品、快照校验、交割发号 | 拍卖/家园 |
| `mp/auction.js` | 新增：上架/购买/下架/过期/结算/审计 | 拍卖 |
| `mp/pk.js` | 新增：挑战、匹配队列、KOF 编排、战绩与冷却 | 竞技场 |
| `mp/homestead.js` | 新增：布局校验、发布/托管、实例、访客领取 | 家园 |
| `game/js/mp.js` | 新增拍卖/家园入口与 960 面板；`applyLoot` 保留装备快照；`pkBusy` HUD | 客户端 |
| `game/js/auction.js` | 新增：拍卖 UI 与协议 | 拍卖 |
| `game/js/homestead.js` | 新增：家园 UI、9×9 编辑器 | 家园 |
| `game/css/style.css`（`game/css/style.css`） | 新增 `.auction-*`、`.home-*`、`.pk-*`，统一 960×1500 大弹窗 | 客户端 |
| `index.html` | 增加 `js/auction.js`、`js/homestead.js` 加载 | 客户端 |

---

## 6. 风险与取舍

| 风险 | 说明 | 措施 |
|---|---|---|
| 装备来源不可证 | 客户端可伪造 tplId/属性/词条 | P0 模板+区间+白名单校验；P1 服务端掉落凭据 |
| 拍卖变洗钱通道 | 高价买低价卖、双向对刷 | 价格上下限、成交税、同 clientId 审计、异常成交告警 |
| 家园奖励超发 | 园主离线、访客并发领取 | 发布即托管、剩余额度原子扣减、幂等键 |
| 场景与塔层耦合 | `Floor` 承担太多塔层逻辑 | 用 `scene/home` 分支显式隔离；P1 再抽 `Scene` 基类 |
| 960 面板在手机端过密 | 1080 画布缩放到手机 | 设计分辨率 960，触控目标 ≥ 96px；列表虚拟滚动/分页 |
| 经济操作落盘窗口 | 800ms 防抖 | 关键操作 `store.flush()`；启动时对账修复 `locked` 残留 |
| 竞技场对刷 | 小号/演员/同对手 | 同对手 CD、同阵容 CD、每日场次、胜率异常告警 |

---

## 7. 文档索引

| 文档 | 内容 |
|---|---|
| [01-auction-house.md](./01-auction-house.md) | 拍卖行：托管、一口价、手续费、到期、结算、防复制、960 UI |
| [02-arena-map.md](./02-arena-map.md) | 竞技场地图：共享场景、走动、对话、交易、组队、PK 挑战/匹配、战斗进出 |
| [03-homestead.md](./03-homestead.md) | 家园：个人实例、9×9 编辑器、访客、奖励托管、防刷、持久化、UI |

> 每份文档均包含：目标与范围、数据模型、协议字段、状态机、边界与异常、P0/P1 实施、验收标准、对现有模块的改动点。
