# 家园（Homestead）设计

> 基线：`origin/p42-turnbattle-fixes`。复用 `mp/hall.js` 的 `Floor`（cave 分支）、`mp/teambattle.js`（单人/队伍回合制 PvE）、`mp/wallet.js`、`mp/mail.js`、`mp/store.js`；新增 `mp/homestead.js`、`game/js/homestead.js`。
> 规格关键词：个人实例、关卡编辑器（放置怪物/障碍/奖励）、访客进入、金币与钻石奖励托管、防刷与上限、持久化、UI。

---

## 1. 目标与范围

### 1.1 目标

- 每个玩家拥有一个**个人家园**：9×9 小关卡，可放置墙/障碍、怪物、奖励箱。
- 家园发布后，其他玩家可进入挑战；访客清怪后可领取奖励。
- 奖励**由园主从服务端钱包预先托管**，访客领取只做“转移”，系统不增发。
- 编辑器服务端校验（连通性、预算、怪物合法性、奖励上限），校验通过才可发布。
- 访客实例相互隔离（每人一份），进度、击杀、领取都按 `visitId` 幂等持久化。

### 1.2 范围

| 纳入 P0 | 说明 |
|---|---|
| 9×9 家园布局 | 墙/地板/出生点/出口；1 个出生点、1 个出口 |
| 怪物放置 | 3–8 只，模板来自 `monsters.json`，等级受园主等级限制 |
| 障碍放置 | 墙（阻挡）/火盆/雕像（装饰，P0 只做阻挡墙） |
| 奖励放置 | 金币/钻石箱，1–6 个；金额上限 |
| 发布/下架 | 发布时托管奖励；下架退回剩余托管 |
| 访客进入 | 按园主 `pid` 或家园码进入；个人实例 |
| 回合制战斗 | 复用 `teambattle.js` 的单人回合制（TBB） |
| 领取奖励 | 清怪条件满足后逐个领取；服务端校验 |
| 防刷/上限 | 园主/访客账号门槛、每日次数、每日收益、同设备检测 |
| 持久化 | `homes.json` + `home-visits.json` + `home-journal.json` |

| 不纳入 P0 | 计划 |
|---|---|
| 家园浏览大厅/点赞/排行 | P1 |
| 园主在线接待/留言 | P1 |
| 装备/材料奖励 | P1（需服务端掉落凭据） |
| 主题皮肤/家具/装饰 | P1 |
| 多人同时进入同一家园实例 | 不做（每人独立实例） |
| 家园产出金币的“打工”玩法 | 不做（避免通胀） |

### 1.3 入口与门槛

- 入口：联机大厅“家园”按钮。
- 园主发布门槛：`level >= 10`、`walletImportedAt > 0`、账号创建 ≥ 24 小时。
- 访客领取门槛：`level >= 5`、账号创建 ≥ 24 小时。
- 仅回合制模式可进入/战斗（复用 TBB）；点击模式提示切换。

---

## 2. 关键决策（ADR）

| ADR | 决策 | 理由 | 代价 |
|---|---|---|---|
| H1 | **奖励发布即托管** | 防超发、防园主离线、防并发领取 | 园主要先掏钱；下架需退回 |
| H2 | **每个访客独立实例** | 无争抢、无同步、无“占坑”；实现简单 | 不能看到园主/其他访客；P1 再加热闹感 |
| H3 | **9×9 固定网格** | 1080 画布、`TILE=120`、手机可读；编辑器简单 | 布局自由度有限；P1 可扩 9×12 |
| H4 | **P0 只发金币/钻石** | 装备来源与属性不可证；避免复制 | 长线激励弱；P1 用掉落凭据 |
| H5 | **清怪条件 = 击败全部怪物** | 防“绕怪直取奖励”；规则直观 | 小号可能打不过；用等级门槛/怪物预算控制 |
| H6 | **复用 `Floor` + `teambattle`** | 移动、快照、战斗、TBB 都已成熟 | `Floor` 需要 home 分支；战斗掉落需禁用 |

---

## 3. 数据模型

### 3.1 家园记录

```ts
interface Home {
  pid: string;
  name: string;                 // 家园名，12 字
  version: number;             // 每次发布 +1
  status: 'draft' | 'published' | 'disabled';
  layout: HomeLayout;
  budget: {
    monsterPoints: number;     // 上限
    monsterUsed: number;
    rewardGoldMax: number;
    rewardDiamondMax: number;
  };
  escrow: {
    gold: number;              // 本次发布托管总额
    diamond: number;
    remainingGold: number;
    remainingDiamond: number;
    fundedAt: number;
  };
  rules: {
    minLevel: number;          // 访客最低等级，默认 5
    clearRule: 'all';          // P0 只支持 all
    maxVisitorsPerDay: number; // 默认 50
  };
  stats: { visitsTotal: number; clearsTotal: number; likes: number };
  flags: { suspect: boolean; reason: string };
  publishedAt: number;
  updatedAt: number;
  createdAt: number;
}
```

### 3.2 HomeLayout

```ts
interface HomeLayout {
  cols: 9; rows: 9;
  tiles: string[];             // 9 行 × 9 字符：# 墙 . 地板 S 出生 E 出口
  spawn: { x: number; y: number };
  exit: { x: number; y: number };
  monsters: HomeMonster[];
  obstacles: HomeObstacle[];
  rewards: HomeReward[];
  hash: string;                // 服务端计算 sha1，发布后冻结
}

interface HomeMonster {
  id: string;                  // "hm1"
  x: number; y: number;
  tplId: number;               // monsters.json 的 skin id / 模板 id
  level: number;               // 1..(owner.level+5)
  tier: 0|1|2;                 // 小怪/精英/区域 BOSS（P0 只 0/1）
  cost: number;                // 服务端计算
}

interface HomeObstacle {
  id: string;                  // "ho1"
  x: number; y: number;
  kind: 'wall' | 'brazier' | 'statue' | 'fence';
  block: boolean;              // P0 只有 wall 阻挡
}

interface HomeReward {
  id: string;                  // "hr1"
  x: number; y: number;
  kind: 'gold' | 'diamond';
  amount: number;
  requiresKills: number;       // P0 = 怪物总数；P1 可配置
}
```

### 3.3 HomeVisit

```ts
interface HomeVisit {
  id: string;                  // "hv_000001"
  homePid: string;
  visitorPid: string;
  version: number;             // 进入时冻结的家园版本
  layoutHash: string;
  enteredAt: number;
  leftAt?: number;
  state: 'active' | 'cleared' | 'left' | 'expired';
  killed: string[];            // 已击败的 monster id
  claimed: Record<string, number>; // rewardId -> 领取时间
  rewardGranted: { gold: number; diamond: number };
  result?: 'cleared' | 'left' | 'failed';
}
```

### 3.4 档案增量

```ts
profile.homeVersion: number;       // 家园数据版本，默认 1
profile.homeDay: string;           // 访客每日计数
profile.homeVisitDay: number;      // 当日访问家园数
profile.homeClaimDay: number;      // 当日领取次数
profile.homeGoldDay: number;       // 当日家园金币收益
profile.homeDiamondDay: number;    // 当日家园钻石收益
profile.homeLastAt: number;        // 频率限制
```

### 3.5 持久化文件

| 文件 | 内容 | 保留 |
|---|---|---|
| `QM_DATA_DIR/homes.json` | `{ seq, homes: { pid: Home } }` | 全量 |
| `QM_DATA_DIR/home-visits.json` | `{ seq, visits: { id: Visit }, byPid: { pid: [ids] } }` | 30 天 |
| `QM_DATA_DIR/home-journal.json` | 发布/下架/进入/领取/异常 | 10000 条 |
| `profiles.json` | 每日计数/冷却 | 复用 |
| `wallet-tx.json` | `home_fund/home_reward/home_refund` | 复用 |

### 3.6 预算与上限

| 项 | 规则 |
|---|---|
| 怪物数量 | 3–8 只 |
| 怪物点数 | `budget = min(400, 40 + 4 * owner.maxFloor)`；每只 `cost = 10 + 2*level + 20*tier` |
| 怪物等级 | `1 .. min(60, owner.level + 5)` |
| 奖励箱数量 | 1–6 个 |
| 单箱金币 | 1–5000 |
| 单箱钻石 | 1–20 |
| 单次发布托管上限 | 金币 50,000 / 钻石 200 |
| 家园金币/钻石总额 | `sum(rewards) <= 托管上限` |
| 访客每日访问 | 3 个家园 |
| 访客单家园领取 | 1 次/天（按 homePid+日期） |
| 访客每日家园收益 | 金币 10,000 / 钻石 50 |
| 家园每日访客 | 50 人（超过不再创建实例） |

> 所有上限均为服务端常量，可通过环境变量覆盖；客户端只做展示。

---

## 4. 协议字段

### 4.1 家园管理

| 方向 | 消息 | 字段 | 说明 |
|---|---|---|---|
| C2S | `homeGet` | `{ reqId, pid? }` | 查自己/他人（他人只读概览） |
| S2C | `homeState` | `{ t, home: HomeView, mine:boolean, budget, escrow }` | 家园快照 |
| C2S | `homeSaveDraft` | `{ reqId, layout }` | 保存草稿（不校验连通性，只做结构校验） |
| S2C | `homeDraftAck` | `{ reqId, ok, code, draftVersion }` | 草稿保存 |
| C2S | `homeValidate` | `{ reqId, layout }` | 发布前校验 |
| S2C | `homeValidateAck` | `{ reqId, ok, code, errors:[], budget }` | 校验结果 |
| C2S | `homePublish` | `{ reqId, layout, name?, minLevel? }` | 发布并托管奖励 |
| S2C | `homePublishAck` | `{ reqId, ok, code, version, escrow, wallet }` | 发布成功 |
| C2S | `homeUnpublish` | `{ reqId }` | 下架并退回剩余托管 |
| S2C | `homeUnpublishAck` | `{ reqId, ok, refund, wallet }` | 下架成功 |

### 4.2 访客进入/离开

| 方向 | 消息 | 字段 | 说明 |
|---|---|---|---|
| C2S | `homeEnter` | `{ reqId, homePid }` | 进入（或 `homeCode`） |
| S2C | `homeEnterAck` | `{ reqId, ok, code, visitId, layout, you:{x,y}, progress }` | 进入成功 |
| S2C | `layout` | 复用 `Floor.sendLayout`，`scene:'home'`, `homePid`, `visitId` | 地图 |
| S2C | `snap` | 复用 `Floor.snapshot`，`scene:'home'`, `mons` 为家园怪 | 快照 |
| C2S | `homeStep` | `{ x, y }` | 逐格移动（也可复用 `step`） |
| C2S | `homeLeave` | `{ reqId }` | 离开 |
| S2C | `homeLeft` | `{ visitId, result }` | 离开确认 |

### 4.3 战斗/领取

| 方向 | 消息 | 字段 | 说明 |
|---|---|---|---|
| C2S | `tbStart` | `{ target: monsterId }` | 复用 p42；在 home 实例中开战 |
| C2S | `tbAct` | `{ action }` | 复用 p42 |
| S2C | `tbState/tbEnd` | 复用 p42 | 战斗过程/结算 |
| S2C | `homeKill` | `{ visitId, monsterId, killed, total }` | 击败一只，更新进度 |
| C2S | `homeClaim` | `{ reqId, visitId, rewardId }` | 领取奖励箱 |
| S2C | `homeClaimAck` | `{ reqId, ok, code, reward, wallet, remaining }` | 领取结果 |
| S2C | `homeProgress` | `{ killed, total, cleared, claimed:[ids] }` | 进度同步 |

### 4.4 园主查看

| 方向 | 消息 | 字段 | 说明 |
|---|---|---|---|
| C2S | `homeVisits` | `{ reqId, page }` | 访客记录 |
| S2C | `homeVisits` | `{ rows:[{visitorName, at, result, reward}], total }` | 最近 50 条 |
| C2S | `homeTopUp` | `{ reqId, gold, diamond }` | P1：追加托管 |
| S2C | `homeTopUpAck` | `{ reqId, ok, escrow, wallet }` | P1 |

### 4.5 错误码

| code | 场景 |
|---|---|
| `E_HOME_NOT_FOUND` | 家园不存在/未发布 |
| `E_HOME_DISABLED` | 已下架/封禁 |
| `E_HOME_OWN` | 不能访问自己的家园（测试模式除外） |
| `E_HOME_LEVEL` | 等级不足 |
| `E_HOME_AGE` | 账号未满 24 小时 |
| `E_HOME_VISIT_LIMIT` | 当日访问/领取超限 |
| `E_HOME_LAYOUT` | 布局非法（详见 errors） |
| `E_HOME_BUDGET` | 怪物/奖励超预算 |
| `E_HOME_REWARD` | 奖励金额越界 |
| `E_HOME_ESCROW` | 托管不足/发布失败 |
| `E_HOME_NOT_CLEARED` | 未清怪，不能领取 |
| `E_HOME_CLAIMED` | 已领取 |
| `E_HOME_BAG_FULL` | 背包满（P1 装备奖励） |
| `E_WALLET` | 钱包未迁移/余额不足 |
| `E_BUSY` | 已在战斗/实例中 |
| `E_RATE` | 操作频繁 |

### 4.6 `homeValidate` 的 `errors`

```js
[
  { field:'spawn', code:'SPAWN_BLOCKED', msg:'出生点被墙/障碍占用' },
  { field:'exit', code:'EXIT_UNREACHABLE', msg:'出口不可达' },
  { field:'rewards[2]', code:'REWARD_UNREACHABLE', msg:'奖励箱不可达' },
  { field:'monsters[0]', code:'MONSTER_INVALID', msg:'怪物模板不存在' },
  { field:'budget', code:'OVER_BUDGET', msg:'怪物点数 320/240' }
]
```

---

## 5. 状态机

### 5.1 家园生命周期

```mermaid
stateDiagram-v2
  [*] --> Draft: 创建/首次编辑
  Draft --> Validating: homeValidate
  Validating --> Draft: 有错误
  Validating --> Published: homePublish + 托管成功
  Published --> Disabled: homeUnpublish
  Disabled --> Draft: 重新编辑
  Published --> Published: P1 追加托管
  Disabled --> Published: 重新发布（新版本）
```

### 5.2 访客实例

```mermaid
stateDiagram-v2
  [*] --> Active: homeEnter
  Active --> Fighting: tbStart
  Fighting --> Active: tbEnd 胜/败
  Active --> Cleared: 击败全部怪物
  Cleared --> Active: 继续开箱
  Active --> Left: homeLeave/掉线超时
  Cleared --> Left: 领完/离开
  Left --> [*]
```

### 5.3 奖励领取

```mermaid
stateDiagram-v2
  [*] --> Locked: 进入实例
  Locked --> Claimable: killed >= requiresKills
  Claimable --> Claiming: homeClaim
  Claiming --> Claimed: wallet.credit 成功 + escrow 扣减
  Claiming --> Claimable: 钱包失败/托管不足（回滚）
  Claimed --> [*]
```

### 5.4 发布事务

```
homePublish
  → 校验布局（结构/连通性/预算/模板）
  → 校验园主等级/账号年龄/钱包
  → 计算 rewardPool = sum(rewards)
  → wallet.debit(owner, pool, 'home_fund', homePid)
  → 写 Home(status=published, version+1, escrow=pool, remaining=pool)
  → store.flush()
  → homePublishAck
失败：
  → 任一步失败，回滚钱包（若已扣）并返回错误
```

### 5.5 领取事务

```
homeClaim
  → 校验 visit 属于该 visitor、状态 active/cleared
  → 校验 killed >= requiresKills
  → 校验 reward 未领取（visit.claimed[rewardId] 不存在）
  → 校验 escrow.remaining >= amount
  → wallet.credit(visitor, amount, 'home_reward', visitId+':'+rewardId)
  → 扣减 escrow.remaining；写 visit.claimed；写 journal
  → store.flush()
  → homeClaimAck
失败：
  → 不扣 escrow、不写 claimed；返回错误
```

---

## 6. 边界与异常

| # | 场景 | 行为 |
|---|---|---|
| 1 | 出生点/出口被墙或障碍占用 | 校验失败 `SPAWN_BLOCKED/EXIT_BLOCKED` |
| 2 | 出口不可达 | BFS 从出生点四向；不可达 `EXIT_UNREACHABLE` |
| 3 | 奖励箱被墙围死 | 每个奖励箱做可达性校验 |
| 4 | 怪物放在出生点/出口 | 拒绝 |
| 5 | 怪物模板不存在/等级超限 | 拒绝 `MONSTER_INVALID` |
| 6 | 怪物点数超预算 | 拒绝 `OVER_BUDGET`，返回已用/上限 |
| 7 | 奖励金额为负/0/超上限 | 拒绝 `E_HOME_REWARD` |
| 8 | 托管金额 > 园主余额 | 拒绝 `E_HOME_ESCROW`，提示差额 |
| 9 | 发布时钱包未迁移 | 拒绝 `E_WALLET` |
| 10 | 同一家园重复发布 | 先生成新版本；旧版本访客继续用旧快照，结束后不能再领 |
| 11 | 发布后园主编辑草稿 | 不影响已发布版本；重新发布才生效 |
| 12 | 下架时仍有访客 | 已进入的访客可继续玩，但不能领取新奖励；剩余托管退回园主 |
| 13 | 下架后重新发布 | 必须重新托管；旧 `remaining` 已退，不能复用 |
| 14 | 访客中途离开 | 实例 60 秒后回收；已领取奖励保留；未领取回托管 |
| 15 | 访客掉线 | 30 秒内重连回实例；超时按离开处理 |
| 16 | 访客重复进入同一家园 | 同一天复用未结束的 `visitId`；已领取的不能重复领 |
| 17 | 两个访客同时领最后一个奖励 | Node 单线程顺序；先到者扣减，后到者 `E_HOME_ESCROW`（显示“已被领完”） |
| 18 | 领取时钱包异常 | 不扣托管、不写 claimed；可重试 |
| 19 | 托管扣减成功但 credit 失败 | 立即回滚 `remaining`，写 journal 告警 |
| 20 | 服务重启时有活跃实例 | 实例不持久化；重启后 `visit.state='expired'`；已领取保留，未领取回托管 |
| 21 | 园主删除家园 | P0 只允许下架；P1 提供删除并退剩余托管 |
| 22 | 园主被封禁 | 家园 `disabled`；访客不能新进；已进访客可离开 |
| 23 | 访客等级不足 | 拒绝 `E_HOME_LEVEL` |
| 24 | 账号未满 24 小时 | 拒绝 `E_HOME_AGE`（园主/访客都适用） |
| 25 | 园主/访客同 `clientId` | 拒绝发放奖励，标记 `suspect` |
| 26 | 互刷（A 访问 B、B 访问 A） | 每日互相领取 >2 次，后续奖励为 0 |
| 27 | 家园每日访客超 50 | 拒绝新实例，提示“今日已满” |
| 28 | 访客每日 3 个家园/1 次领取 | 超限拒绝 |
| 29 | 访客每日收益超 10k 金/50 钻 | 超出部分不发，提示上限 |
| 30 | 战斗超时/全队倒地 | 回出生点 50% 血；已击杀保留；怪物不重置（个人实例） |
| 31 | 点击模式进入家园 | 提示切换回合制；不自动切 |
| 32 | 家园内使用传送/上楼 | 服务端拒绝；只有出口/离开按钮 |
| 33 | 布局 JSON 过大 | 请求体上限（ws 2MB）；布局字段只接受白名单，未知字段丢弃 |
| 34 | 布局 hash 不一致 | 客户端展示用服务端返回的 `hash`；不一致以服务端为准 |

---

## 7. 防刷与上限

### 7.1 奖励不增发

- 发布：园主钱包 `-pool`，家园 `escrow.remaining=pool`。
- 领取：访客钱包 `+amount`，`escrow.remaining -= amount`。
- 下架：园主 `+remaining`，`remaining=0`。
- 恒等式：`funded = sum(rewardGranted) + remaining + refunded`；每日对账必须成立。

### 7.2 账号门槛

| 角色 | 门槛 |
|---|---|
| 园主发布 | 等级 ≥10、账号 ≥24h、钱包已迁移 |
| 访客进入 | 等级 ≥5、账号 ≥24h |
| 访客领取 | 同上 + 当日额度未用完 |

### 7.3 每日上限

| 项 | 值 |
|---|---|
| 访客访问家园数 | 3 |
| 访客单家园领取 | 1 次/天 |
| 访客家园金币收益 | 10,000/天 |
| 访客家园钻石收益 | 50/天 |
| 家园每日访客 | 50 |
| 发布/下架频率 | 每账号 10 分钟 1 次 |

### 7.4 同设备/互刷

- `hello` 新增 `clientId`（客户端 localStorage 随机串，非指纹）；服务端记录 `profile.clientId`。
- 园主与访客 `clientId` 相同 → 不发奖励，标记 `suspect`。
- `profile.homePairDay[homePid]` 记录当日领取次数；同一对账号 >2 次 → 后续奖励 0。
- 异常指标：某家园 24h 内领取人数 >30 且奖励总额接近托管上限、同一 clientId 多账号 → 人工审核。
- P1 接入 IP 段/设备指纹与风控名单。

### 7.5 反“绕怪”

- `requiresKills` 由服务端写死为怪物总数（P0），客户端不能改。
- 击杀由 `teambattle` 结算后调用 `home.onMonsterKilled(visitId, monsterId)`，不是客户端上报。
- 奖励箱在 `requiresKills` 未满足时不可交互；服务端 `homeClaim` 再次校验。
- 出口在未清怪前不可离开（可走但提示“还有怪物未击败”）；防止刷重置。

---

## 8. 持久化与恢复

### 8.1 写入时机

| 操作 | 写入 | 是否 flush |
|---|---|---|
| 保存草稿 | `homes.json`（layout.draft） | 防抖即可 |
| 发布 | `homes.json` + `wallet-tx.json` + `home-journal.json` | 是 |
| 下架 | `homes.json` + `wallet-tx.json` + journal | 是 |
| 进入 | `home-visits.json`（visit active） | 防抖 |
| 击杀 | `home-visits.json`（killed） | 防抖 |
| 领取 | `home-visits.json` + `wallet-tx.json` + journal | 是 |
| 离开 | `home-visits.json`（leftAt/state） | 防抖 |

### 8.2 恢复

- 启动加载 `homes.json`：`status==='published'` 且 `escrow.remaining < 0` → 修正 0 并告警。
- 加载 `home-visits.json`：`state==='active'` 且 `enteredAt` 超过 2 小时 → 标记 `expired`。
- 实例不持久化：重启后玩家重新 `homeEnter`，生成新 `visitId`；旧 `visit` 的 `claimed` 仍有效，防止重复领取（按 `homePid+visitorPid+day` 查重）。
- 钱包对账：`home_fund == home_reward + home_refund + remaining`；不等告警。

### 8.3 版本迁移

- `profile.homeVersion` 默认 1；旧档无家园 → 创建空 `draft`。
- 布局结构变更（例如行列数）时提升 `homeVersion`，迁移函数补默认值；已发布旧版本仍按旧快照运行，直到园主重新发布。
- `layout.hash` 用 `sha1(JSON.stringify(规范化布局))`；发布后不可改。

---

## 9. UI 规格

### 9.1 家园主面板（960×1500）

```
┌ 家 园 ─────────────────────────────────────────────── × ┐
│ 头 132：家园名 · Lv · 状态 · 金币/钻石 · 关闭              │
├──────────────────────────────────────────────────────────┤
│ Tab 96：[概览] [编辑] [访客] [奖励]                        │
├──────────────────────────────────────────────────────────┤
│ 内容区 1120（滚动）                                        │
│  概览：缩略图 9×9、怪物/奖励数量、预算、托管余额、访客统计 │
│  编辑：9×9 网格 + 工具栏 + 预算条 + 校验/发布              │
│  访客：最近 50 条（访客名/时间/结果/领取）                 │
│  奖励：托管总额/剩余/已发/下架退回                         │
├──────────────────────────────────────────────────────────┤
│ 底 110：规则说明 · 发布/下架按钮                           │
└──────────────────────────────────────────────────────────┘
```

### 9.2 编辑器

- 网格：`9×9`，单元格 `96×96`，总 `864×864`，左右各 48px，居中。
- 顶部工具栏 96px：`墙` `地板` `出生点` `出口` `怪物` `奖励` `橡皮` `清空`。
- 右侧/底部预算条：
  - 怪物点数 `240/240`（超了红字）。
  - 金币池 `3,000/50,000`；钻石池 `20/200`。
  - 怪物 `5/8`；奖励 `3/6`。
- 放置：
  - 点工具栏选类型 → 点格子放置；右键/长按擦除。
  - 怪物：弹出模板列表（按等级过滤），选中后放；显示等级/点数。
  - 奖励：弹出金额输入（金币/钻石切换），确认后放。
  - 出生点/出口各唯一；放第二个时自动移动并提示。
- 校验：点“校验”调用 `homeValidate`，错误在网格上高亮 + 底部列表；通过后“发布”可点。
- 发布确认：显示“将托管金币 3,000 / 钻石 20，发布后访客可领取；下架退回剩余”，确认后扣款。
- 草稿自动保存：每 5 秒或切换 Tab 时 `homeSaveDraft`；失败提示但不丢本地。

### 9.3 访客视角

- 进入后场景 HUD：顶部“XX 的家园 · 已击败 2/5 · 奖励箱 1/3”；右侧“离开”。
- 怪物：点击弹“挑战”确认，进入 TBB；击败后头顶消失，进度 +1。
- 奖励箱：未清怪显示锁图标；清怪后可点，弹“领取 500 金币”。
- 出口：清怪前提示“还有 3 只怪物”；清怪后点出口结算并离开。
- 结算页：击败数、领取奖励、用时；按钮“返回大厅”“再逛一家”。

### 9.4 状态与空态

- 未创建：引导“先布置一个 9×9 小家”。
- 草稿未发布：显示“仅自己可见 · 发布后访客可进入”。
- 已下架：显示“已下架 · 剩余托管已退回”。
- 托管不足/为 0：奖励箱灰显“已被领完”。
- 加载/错误：骨架 + 顶部错误条 + 重试。

---

## 10. 分阶段实施

### 10.1 P0

| 步骤 | 内容 | 依赖 |
|---|---|---|
| P0-1 | `store.js` 增加 `homes/homeVisits/homeJournal` 文件与 CRUD | — |
| P0-2 | 新增 `homestead.js`：布局校验、预算、发布/下架、托管、领取、tick | wallet/mail |
| P0-3 | `hall.js` `Floor` 增加 `home` 分支：`G.buildHome(layout)`、mons/rewards、tick 跳过怪物自然攻击、`attack/take/stairs` 分支 | `hall.js` |
| P0-4 | `gamedata.js` 增加 `buildHome(layout)`：tiles→layout、怪物 stats 用 `monsterStats`、奖励实体 | — |
| P0-5 | `server.js` 路由 `homeGet/SaveDraft/Validate/Publish/Unpublish/Enter/Leave/Claim/Visits` | — |
| P0-6 | 战斗接入：`tbStart` 在 home 实例中开战；胜利回调 `home.onMonsterKilled`；禁用掉落 | `teambattle.js` |
| P0-7 | 托管与领取：`wallet.debit/credit`、幂等、回滚、对账 | `wallet.js` |
| P0-8 | 客户端 `game/js/homestead.js`：960 面板、9×9 编辑器、访客 HUD | `game/js/mp.js` |
| P0-9 | 防刷：账号门槛、每日上限、clientId、互刷、清怪条件 | — |

### 10.2 P1

- 家园浏览大厅：按热度/最新/等级筛选，分页。
- 点赞/收藏/留言；园主在线接待（同实例）。
- 装备/材料奖励：接入服务端掉落凭据，走邮件附件。
- 主题皮肤/家具/装饰；非阻挡障碍。
- 家园排行榜（访客数/通关率/点赞）。
- 托管追加 `homeTopUp`；奖励池模板。
- 反作弊：IP/设备风险、异常收益告警。

---

## 11. 验收标准

### 11.1 编辑器与发布

- [ ] 9×9 网格可放置/擦除墙、出生点、出口、怪物、奖励；出生点/出口唯一。
- [ ] 怪物模板/等级/数量/点数超限时校验失败，错误定位到具体格子。
- [ ] 出生点到出口不可达、奖励箱不可达、出生点被占用时校验失败。
- [ ] 奖励金额为 0/负/超上限时校验失败。
- [ ] 校验通过后可发布；发布时按奖励总额扣园主钱包，托管余额正确。
- [ ] 余额不足/钱包未迁移时发布失败，不产生半发布状态。
- [ ] 发布后版本 +1，布局 hash 冻结；再次编辑不影响已发布版本。
- [ ] 下架后退回剩余托管；已发放奖励不回收。

### 11.2 访客

- [ ] 访客按园主 pid 进入，生成独立实例；看不到其他访客。
- [ ] 移动/战斗复用现有手感；点击怪物进入 TBB，胜利后进度 +1。
- [ ] 未清怪时奖励箱锁住，出口提示剩余怪物；服务端拒绝提前领取/离开结算。
- [ ] 清怪后可逐个领取；奖励到账钱包，托管余额减少，流水 type=`home_reward`。
- [ ] 已领取的奖励不能重复领；同日再次进入不能重复领。
- [ ] 奖励被其他访客领完后显示“已被领完”，不发钱。
- [ ] 访客中途离开/掉线，已领取保留，未领取回托管。
- [ ] 访客每日 3 个家园/单家园 1 次/10k 金/50 钻上限生效。
- [ ] 园主不能领取自己家园的奖励（测试模式无奖励）。

### 11.3 防刷/持久化

- [ ] 园主/访客账号 <24h 或等级不足被拒。
- [ ] 同 `clientId` 互访不发奖励，标记 suspect。
- [ ] 同一对账号互刷 >2 次/日，后续奖励为 0。
- [ ] 服务重启后家园/托管/已领取记录不丢；活跃实例标记 expired。
- [ ] 对账恒等式 `funded = granted + remaining + refunded` 成立。
- [ ] 布局 JSON 非法/超长/未知字段被拒绝或丢弃，不影响服务端。

### 11.4 UI

- [ ] 960×1500 家园面板在 1080×1920 画布内不溢出，Tab/网格/按钮可点。
- [ ] 编辑器单元格 96×96，触控目标足够；拖拽/点选不误触。
- [ ] 访客 HUD 进度、奖励箱状态、出口提示正确。
- [ ] 空态/草稿/已下架/托管为 0 均有明确文案。

---

## 12. 对现有模块的改动点

| 文件 | 改动 | 具体位置/接口 |
|---|---|---|
| `mp/store.js` | 新增 `FILES.homes/homeVisits/homeJournal`；`load/flush/stats`；CRUD：`homeOf/homeSave/homeAll/homeVisitAdd/homeVisitOf/homeVisitUpdate/homeJournalAdd` | `FILES`、`load()`、`flush()`、`stats()` |
| `mp/homestead.js`（新） | `validateLayout/estimateBudget/publish/unpublish/enter/leave/claim/onMonsterKilled/tick/recover`；`HomeManager` | — |
| `mp/gamedata.js` | 新增 `buildHome(layout)`：tiles→`layout`、`mons`（复用 `monsterStats`）、`rewards` 实体、`stairDown=spawn`、`stairUp=exit` | 文件末尾 |
| `mp/hall.js` | `Floor` 构造支持 `opts.home`；`buildRuntime` 分支；`tick` 跳过 `monsterTick/respawnTick/drops`；`take` 识别 `homeReward`；`stairs` 在 home 中触发离开校验；`Hall` 增加 `homes` 实例 Map、`enterHome/leaveHome` | `Floor` 构造函数、`buildRuntime()`、`take()`、`stairs()`、`tick()`；`Hall` 构造函数 |
| `mp/teambattle.js` | 结算后调用 `floor.homeOnKill(monsterId)`；home 实例禁用 `spawnDrop/award/checkStairsOpen` | `finish()` 胜利分支 |
| `mp/server.js` | 路由 `home*`；`tbStart` 支持 home 目标；hello 下发 `homeState` 摘要 | `handleMessage()` hall 分支、`hello` |
| `mp/wallet.js` | 增加 `home_fund/home_reward/home_refund` 流水；`transfer`（可选） | `TX_KINDS`、`apply` |
| `mp/social.js` | `inBattle` 判断加入 `homeBusy`；家园内交易限制（P0 禁止） | `ask()`、`offer()` |
| `game/js/mp.js` | 新增家园入口、`MP.home` 状态、`homeState/homeProgress/homeClaimAck` 处理；`applyLoot` 保留装备快照（为 P1 准备） | `MP.onLayout/onSnap`、入口按钮 |
| `game/js/homestead.js`（新） | 960 面板、Tab、9×9 编辑器、访客 HUD、协议 | — |
| `game/css/style.css` | `.home-mask/.home-panel/.home-grid/.home-cell/.home-tool/.home-budget/.home-hud`；960 规范 | 文件末尾 |
| `index.html` | 增加 `js/homestead.js` | `files=[...]` |

### 12.1 兼容性

- 旧客户端无 `home*`：不显示入口，不推送。
- 旧存档无 `homeVersion`：默认 1，创建空草稿。
- `Floor` 的 home 分支只在 `opts.home` 存在时生效，塔层/洞窟/竞技场不受影响。
- 家园奖励 P0 只发金币/钻石，不触碰装备 uid；P1 装备奖励必须走 `mail` 完整快照。

---

## 13. 观测与运维

- `/health` 增加：`homes.published`、`homes.visits24h`、`homes.escrowGold`、`homes.escrowDiamond`、`homes.claims24h`。
- 每日对账：`home_fund == home_reward + home_refund + remaining`；差异告警。
- 管理接口：按 `homePid` 查托管/访客/领取；强制下架并退款；冻结可疑家园。
- 日志：`[home] publish/unpublish/enter/claim/recover`，含 `homePid/visitId/rewardId/amount/remaining`。
- 监控指标：发布成功率、领取失败率（托管不足/钱包异常）、平均通关率、每日访客收益分布。
