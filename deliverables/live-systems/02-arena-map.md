# 竞技场地图（Arena Map）设计

> 基线：`origin/p42-turnbattle-fixes`。复用 `mp/hall.js` 的 `Floor`（cave 分支）、`mp/arena.js`（1v1 回合制）、`mp/teambattle.js`（回合调度/TBB 协议）、`mp/social.js`（聊天/交易）、`mp/claim.js`（排队状态机）。
> 规格关键词：共享场景、自由走动、对话、交易、组队、队伍 PK 挑战与匹配、进入与退出战斗、hall/arena/teambattle 复用、防刷与冷却。

---

## 1. 目标与范围

### 1.1 目标

- 提供一个**独立于百层塔**的共享社交场景：玩家进入后自由走动、见面、对话、交易、组队。
- 在场景内发起 **1v1 挑战** 与 **队伍 PK**；支持指定对手挑战与快速匹配。
- 战斗复用现有回合制规则与 TBB 客户端表现；战斗期间玩家不离开场景，结束后回到场景。
- 不产出装备、不与塔层怪物/掉落/楼梯混用；奖励有限、冷却明确、可对账。

### 1.2 范围

| 纳入 P0 | 说明 |
|---|---|
| 共享竞技场场景 | 单实例 `arena:1`，上限 30 人，满员排队 |
| 自由走动 | 复用 `Floor.step` 的逐格移动与 `snap` 快照 |
| 对话/表情 | 场景气泡 + 复用世界/队伍/私聊 |
| 交易/组队 | 复用 `social.js` 与 `hall.teams`，限制同场景、非战斗 |
| 1v1 指定挑战 | 复用 `arena.challenge/answer/start/finish` |
| 1v1 快速匹配 | 新增轻量匹配队列，按战力分档 |
| 队伍 PK（擂台制 KOF） | 队长发起，3v3 以内，串行 1v1，先倒完的一方输 |
| 进入/退出战斗 | 场景内标记 `pkBusy`，TBB 覆盖层；结束回场景 |
| 防刷/冷却 | 同对手 10 分钟、同阵容 30 分钟、每日场次、无装备掉落 |

| 不纳入 P0 | 计划 |
|---|---|
| 同屏 3v3 多目标战斗 | P1，新增 `mp/pvp.js` |
| 观战、段位、赛季 | P1 |
| 场景频道、表情包、动作 | P1 |
| 塔层与竞技场互通 | 不做（避免经济/掉落串联） |
| PvP 装备掉落 | 不做 |

### 1.3 入口与模式

- 入口：联机大厅“竞技场”按钮 / 主界面 NPC“执戟人”。
- 仅**回合制模式**开放：进入时若 `session.mode !== 'turn'`，提示先切换（p42 `switchMode` 有 5 秒冷却）。
- 进入前若在塔层，先 `hall.leaveFloor(session)`；若在战斗中/竞技场战斗中，拒绝。
- 进入后 `session.floorRef = arenaScene`、`session.floorNum = 0`、`p.floor = scene`，复用现有同层判断（组队/交易都按 `floor` 相同）。

---

## 2. 关键决策（ADR）

| ADR | 决策 | 理由 | 代价 |
|---|---|---|---|
| P1 | **地图层复用 `Floor`，加 `scene:'arena'` 分支** | 移动/快照/玩家管理/组队跟随已经成熟，重写成本高 | `Floor` 更臃肿；P1 抽 `Scene` 基类 |
| P2 | **1v1 原样复用 `arena.js`** | 已有挑战/接受/20 回合/断线重连/奖励/冷却 | `start()` 当前会强制离层，需要 `keepScene` |
| P3 | **队伍 PK P0 用擂台制（KOF）串行 1v1** | 不需要多目标 PvP，直接复用现有战斗与 TBB；平衡可控 | 不是同屏团战；P1 再做 3v3 |
| P4 | **战斗期间不离开场景，只标记 `pkBusy`** | 玩家感知连续；结束后原地/回出生点 | 场景快照要广播 busy 状态；移动/交易/组队需守卫 |
| P5 | **匹配按战力分档，10 秒逐步放宽** | 避免高战力秒排低战力；小服也能排到 | 需要队列 tick 与战力计算 |
| P6 | **奖励只发金币/钻石，不发装备** | 防止 PvP 成为装备产出口；与 p42 竞技场一致 | 长线激励靠段位/称号（P1） |

---

## 3. 数据模型

### 3.1 ArenaScene

```ts
interface ArenaScene {
  id: 'arena:1';
  mode: 'turn';
  cap: 30;
  cols: number; rows: number;
  tiles: string[];              // 静态地图，服务端权威
  spawns: Array<{x:number,y:number}>;
  npcs: Array<{ id:string; x:number; y:number; name:string; kind:'match'|'shop'|'duel' }>;
  players: Map<pid, Player>;    // 复用 hall.players 的对象
  busy: Set<pid>;               // 战斗中/切场景中
  seats: Array<{ id:string; x:number; y:number; pid:string|null }>; // 观战/休息位（P1）
  createdAt: number;
  updatedAt: number;
}
```

- 建议地图 17×17 或 19×19，四周墙，中央擂台区，四个入口；客户端按 `TILE=120` 渲染，视口跟随玩家。
- 不生成 `mons/items/drops/stairs`；`snapshot` 中对应字段为空。
- `Floor` 实例的 `key='arena:1'`，不进入 `hall.floors`（避免大厅层列表/排队污染），放 `hall.arenaScene`。

### 3.2 PkChallenge

```ts
interface PkChallenge {
  id: string;                 // "pc_0001"
  kind: '1v1' | 'team';
  fromPid: string;
  fromTeamId?: string;
  toPid: string;              // 1v1 对手；team 时为对方队长
  toTeamId?: string;
  at: number;
  expireAt: number;           // 30s
  state: 'pending' | 'accepted' | 'declined' | 'expired' | 'cancelled';
}
```

### 3.3 PkTicket（匹配）

```ts
interface PkTicket {
  id: string;                 // "pt_0001"
  kind: '1v1' | 'team';
  leaderPid: string;
  teamId?: string;
  memberPids: string[];       // 1v1 只有 leader
  power: number;              // 队伍平均战力
  bracket: number;            // 0..N，按战力/等级分档
  joinedAt: number;
  state: 'queued' | 'matched' | 'cancelled' | 'timeout';
  matchId?: string;
}
```

### 3.4 PkMatch（一场 PK）

```ts
interface PkMatch {
  id: string;                 // "pm_0001"
  kind: '1v1' | 'team';
  a: { teamId?: string; leaderPid: string; members: string[] };
  b: { teamId?: string; leaderPid: string; members: string[] };
  state: 'matched' | 'starting' | 'fighting' | 'settled';
  duelIndex: number;          // KOF 第几场
  score: { a: number; b: number };
  currentBattleId?: string;   // arena.js 的 "ar_x"
  winner?: 'a' | 'b' | 'draw';
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  reason?: string;
}
```

### 3.5 档案增量

```ts
profile.pkWins: number;
profile.pkLosses: number;
profile.pkDay: string;          // YYYYMMDD
profile.pkDayCount: number;     // 当日参与场次（1v1+team）
profile.pkLast: Record<pid, number>;        // 1v1 同对手冷却
profile.pkTeamLast: Record<teamKey, number>; // 同阵容冷却
profile.pkPairDay: Record<pid, number>;      // 当日对同一对手次数（防对刷）
profile.pkRating: number;       // P1 段位分
```

### 3.6 与现有对象的关系

| 现有对象 | 复用方式 | 注意 |
|---|---|---|
| `hall.players` | 场景玩家就是 hall 玩家对象 | 不重复创建；`ensure(pid)` 复用 |
| `hall.teams` | 组队/队伍 PK 直接用 | 队伍最多 4 人；PK 上场最多 3 人 |
| `Floor.players` | 场景 `players` 直接引用同一批对象 | `addPlayer/removePlayer` 复用 |
| `Floor.step` | 场景移动直接复用 | 需要 `scene` 分支跳过拾取/怪物 |
| `social.inv/locks` | 交易复用 | 增加 `pkBusy` 守卫 |
| `arena.byPid/battles` | 1v1 战斗复用 | `keepScene` 改造 |
| `teambattle` | P1 3v3 的调度参考 | P0 不复用其怪物逻辑 |

---

## 4. 协议字段

### 4.1 场景进入/离开

| 方向 | 消息 | 字段 | 说明 |
|---|---|---|---|
| C2S | `arenaSceneEnter` | `{ reqId, mode:'turn' }` | 进入共享场景；非 turn 拒绝 |
| S2C | `arenaSceneState` | `{ t, scene:{id,cap,count,mapId}, you:{x,y}, players:[...], busy:[pid] }` | 进入成功 |
| S2C | `layout` | 复用 `Floor.sendLayout`，`scene:'arena'`, `floor:0` | 地图与出生点 |
| S2C | `snap` | 复用 `Floor.snapshot`，`scene:'arena'`, `mons:[]`, `drops:[]` | 10Hz 快照 |
| C2S | `arenaStep` | `{ x, y }` | 逐格移动；服务端校验邻格/可走/非 busy |
| C2S | `arenaSceneLeave` | `{}` | 回大厅；战斗中先判负 |
| S2C | `arenaSceneLeft` | `{ reason }` | 离开确认 |

> 也可以复用现有 `step`，由 `session.floorRef.scene==='arena'` 分流；推荐新增 `arenaStep` 以免和塔层逻辑混淆。服务端两者都接受，内部走同一 `scene.step`。

### 4.2 对话/表情

| 方向 | 消息 | 字段 | 说明 |
|---|---|---|---|
| C2S | `arenaSay` | `{ text, ch:'scene'\|'world'\|'team'\|'dm', to? }` | 场景气泡或复用聊天 |
| S2C | `arenaBubble` | `{ pid, text, ts }` | 头顶气泡，3 秒消失 |
| C2S | `arenaEmote` | `{ id }` | P1，表情/动作 |
| S2C | `arenaEmote` | `{ pid, id }` | P1 |

- 场景气泡限频 1 条 / 2 秒；长度 40 字；复用 `social.cleanText`。
- 世界/队伍/私聊继续走 p42 `chatSend`，不另建一套；`social.chatSend` 增加 `pkBusy` 只读限制（战斗中世界频道只读，队伍/私聊可用）。

### 4.3 组队/交易

| 方向 | 消息 | 说明 |
|---|---|---|
| C2S/S2C | `teamInvite/teamAccept/teamDecline/teamLeave/teamKick` | 复用 p42；校验同场景、非 busy、非跨模式 |
| C2S/S2C | `tradeAsk/tradeAnswer/tradeOffer/tradeReady/tradeCancel` | 复用 p42；校验同场景、双方非 busy、非战斗 |
| S2C | `team` | 复用，增加 `scene:'arena'` 与 `busy` 字段 |

### 4.4 PK 挑战

| 方向 | 消息 | 字段 | 说明 |
|---|---|---|---|
| C2S | `pkChallenge` | `{ reqId, targetPid, kind:'1v1'\|'team' }` | 指定挑战；team 时 target 为对方队长 |
| S2C | `pkAsk` | `{ fromPid, fromName, kind, power, teamSize, ttl:30000 }` | 被挑战方弹窗 |
| C2S | `pkAnswer` | `{ reqId, fromPid, ok }` | 接受/拒绝 |
| C2S | `pkCancel` | `{ reqId }` | 取消自己发出的挑战 |
| S2C | `pkChallengeResult` | `{ reqId, ok, code, matchId? }` | 结果 |
| S2C | `pkStart` | `{ matchId, kind, a:[...], b:[...] }` | 开战，客户端收起场景 HUD |
| S2C | `tbState/tbEnd` | 复用 arena/TBB | 战斗过程与结算 |

### 4.5 匹配

| 方向 | 消息 | 字段 | 说明 |
|---|---|---|---|
| C2S | `pkQueueJoin` | `{ reqId, kind:'1v1'\|'team' }` | 入队；team 仅队长可发 |
| C2S | `pkQueueLeave` | `{ reqId }` | 取消排队 |
| S2C | `pkQueueState` | `{ kind, state:'queued'\|'matched'\|'cancelled'\|'timeout', pos, waitedMs, bracket, matchId? }` | 进度 |
| S2C | `pkMatchFound` | `{ matchId, a, b, countdown:3000 }` | 匹配成功，3 秒倒计时 |

### 4.6 战斗操作

| 方向 | 消息 | 说明 |
|---|---|---|
| C2S | `tbAct` | 复用 p42：`attack/skill/potion/defend/flee`；路由到 `arena.act` 或 KOF 当前 duel |
| C2S | `tbState` | 复用，补发当前战斗 |
| S2C | `tbState/tbEnd` | 复用；`arena:true`，增加 `pk:{matchId,duelIndex,score}` |

### 4.7 错误码

| code | 场景 |
|---|---|
| `E_MODE` | 非回合制 |
| `E_SCENE_FULL` | 场景满员（进入排队） |
| `E_BUSY` | 自己/对方在战斗中 |
| `E_NOT_SAME_SCENE` | 不在同一场景 |
| `E_TARGET_OFFLINE` | 对方离线 |
| `E_SELF` | 挑战自己 |
| `E_BLOCKED` | 屏蔽关系 |
| `E_CD_OPPONENT` | 同对手 10 分钟冷却 |
| `E_CD_TEAM` | 同阵容 30 分钟冷却 |
| `E_DAILY` | 当日场次上限 |
| `E_TEAM_SIZE` | 队伍人数不符（1–3） |
| `E_TEAM_NOT_READY` | 队员不在场景/离线/busy |
| `E_QUEUE` | 已在队列 |
| `E_RATE` | 操作过于频繁 |

---

## 5. 状态机

### 5.1 场景玩家

```mermaid
stateDiagram-v2
  [*] --> Entering: arenaSceneEnter
  Entering --> Idle: 进入成功
  Idle --> Moving: arenaStep
  Moving --> Idle: 到达
  Idle --> Challenging: pkChallenge 发出
  Challenging --> Idle: 拒绝/超时/取消
  Idle --> Queued: pkQueueJoin
  Queued --> Idle: 取消/超时
  Challenging --> Starting: 对方接受
  Queued --> Starting: 匹配成功
  Starting --> Fighting: pkStart
  Fighting --> Result: tbEnd
  Result --> Idle: 3 秒后回场景
  Idle --> Leaving: arenaSceneLeave
  Leaving --> [*]
  Fighting --> Leaving: 强退 = 判负
```

### 5.2 指定挑战

```mermaid
stateDiagram-v2
  [*] --> Pending: pkChallenge
  Pending --> Accepted: pkAnswer ok
  Pending --> Declined: pkAnswer false
  Pending --> Expired: 30s
  Pending --> Cancelled: pkCancel/离场
  Accepted --> Starting: 双方 busy + 倒计时 3s
  Starting --> Fighting: pkStart
  Fighting --> Settled: tbEnd
```

### 5.3 匹配队列

```mermaid
stateDiagram-v2
  [*] --> Queued: pkQueueJoin
  Queued --> Queued: tick 匹配失败，10s 放宽 bracket
  Queued --> Matched: 找到对手
  Queued --> Timeout: 120s 未匹配
  Queued --> Cancelled: pkQueueLeave/离场/队伍变化
  Matched --> Starting: 3s 倒计时
  Starting --> Fighting
  Fighting --> [*]
```

**匹配规则**

- `bracket = floor(avgPower / 800)`；同 bracket 优先，等待 10 秒放宽 ±1，20 秒 ±2，40 秒不限但仍优先相近。
- 1v1 取 `power`；team 取上场成员平均战力。
- 同一对账号 30 分钟内不重复匹配（防对刷）。
- 队列每 1 秒 tick；`claim.js` 的 `nextTicket` 可作为实现参考。

### 5.4 队伍 PK（KOF）

```mermaid
stateDiagram-v2
  [*] --> Matched: 挑战接受/匹配成功
  Matched --> Duel1: 双方第 1 人上场
  Duel1 --> Duel2: 胜者留，败者换下一位
  Duel2 --> Duel3: 2:0 或 1:1
  Duel1 --> Settled: 一方无人可换
  Duel2 --> Settled: 一方无人可换
  Duel3 --> Settled: 决出胜负
  Settled --> [*]: 奖励/冷却/回场景
```

- 上场顺序：队长在发起时提交 `order:[pid,...]`（1–3 人）；未提交则按队伍成员顺序。
- 每场 duel 双方**满血**开始（避免滚雪球；P0 简化）。每场最多 20 回合，超时按剩余生命比例判胜。
- 胜者留在场上，但每场开始前回满血；败者下场，下一名队员 3 秒后上场。
- 一方 3 人全部败北 → 对方获胜；2:0 时提前结束。
- 队伍不足 3 人可参战，按实际人数；空位不补 AI（P0）。
- 战斗期间队员可观看 TBB；未上场队员不能操作，只能看。

### 5.5 进入/退出战斗

**进入**

1. 服务端确认双方 `pkBusy=false`、同场景、非交易中、非排队中。
2. 双方 `pkBusy=true`；取消交易/邀请；从匹配队列移除。
3. `arena.start(a, b, { keepScene:true })`：不调用 `hall.leaveFloor`，保留 `session.floorRef`。
4. 广播 `pkStart`；客户端打开 TBB 覆盖层；场景快照把双方标 `busy`。
5. 3 秒倒计时后 `begin`。

**退出**

1. `tbEnd` 后按结果恢复 HP：胜者 100%，败者 50%，平局 50%（p42 arena 已按 50% 处理）。
2. `pkBusy=false`；若 KOF 还有下一场，等待 3 秒后自动开下一场；否则回场景出生点/原地。
3. 广播 `pkEnd` + `team`/`snap`；客户端关闭 TBB。
4. 冷却写入 `profile.pkLast/pkTeamLast/pkDayCount`。
5. 掉线：30 秒内重连回原战斗；超时判负（p42 `arena.onOffline` 已有）。

---

## 6. 边界与异常

| # | 场景 | 行为 |
|---|---|---|
| 1 | 玩家在塔层点竞技场 | 先 `leaveFloor`，清掉落保护/队伍跟随，再进场景；战斗中拒绝 |
| 2 | 玩家在点击模式 | 提示“竞技场仅回合制开放”，引导 `switchMode`；不自动切 |
| 3 | 场景满 30 人 | 进入排队（复用 hall 排队提示），有人离开时按序补位 |
| 4 | 挑战者发出后对方进战斗 | `pkAnswer` 时再次校验，返回 `E_BUSY` |
| 5 | 双方同时互相挑战 | 允许，但只保留先到的一条；后到者提示“对方正在处理其他挑战” |
| 6 | 挑战自己 | `E_SELF` |
| 7 | 屏蔽关系 | 复用 `social.isBlocked`，双向拒绝 |
| 8 | 对方在交易中 | 允许挑战？P0 拒绝 `E_BUSY`，避免交易被强制取消 |
| 9 | 自己在交易中 | 拒绝，先取消交易 |
| 10 | 队伍 PK 时队员离线 | 开战前校验全部在线且同场景；战斗中离线按 p42 托管/30 秒判负 |
| 11 | 队伍 PK 时队员退队 | 开战前退队 → 取消匹配；战斗中退队 → 该员判负，队伍继续（少人） |
| 12 | 队长退场 | 队伍 PK 中队长退场视为全队认输；匹配队列中队长退场取消票据 |
| 13 | 队伍 4 人 | PK 只允许 1–3 人上场；队长需指定 3 人，未指定则取前 3 |
| 14 | 同阵容重复匹配 | 30 分钟冷却 `E_CD_TEAM` |
| 15 | 同对手重复挑战 | 10 分钟冷却 `E_CD_OPPONENT` |
| 16 | 当日场次超限 | 默认 20 场；超出只可观战/自由走动，不再匹配 |
| 17 | 20 回合未分胜负 | 按剩余生命比例判胜；完全相同判平，双方无奖励 |
| 18 | 双方同时倒地 | 判平；无奖励；回场景 50% 血 |
| 19 | 战斗中断线 30 秒 | 判负；对手获胜；奖励按胜场结算 |
| 20 | 双方都断线 | 战斗 60 秒后清理，判平；无奖励；不写冷却 |
| 21 | 服务重启 | 场景重建；进行中战斗丢失，按“断线判负”补偿性处理；队列清空并提示 |
| 22 | 玩家在场景中挂机 | 90 秒无移动/操作，标记 AFK；180 秒踢回大厅（P1 可配置） |
| 23 | 场景内移动请求跨格/穿墙 | `Floor.step` 已校验邻格/可走；非法返回 `correct` 位置 |
| 24 | 移动加速外挂 | 服务端限速：每 200ms 最多 1 格；连续超速记录并踢出 |
| 25 | 交易中装备被战斗状态影响 | 开战前 `social.cancelBy(pid,'pk',true)` 取消交易；战斗期间交易入口置灰 |
| 26 | 场景内拾取/攻击/上楼 | 服务端拒绝；`take/attack/stairs` 在 `scene` 分支直接 return |
| 27 | 匹配成功但一方离线 | 3 秒倒计时内离线 → 取消匹配，另一方回队列并优先匹配 |
| 28 | 玩家观战 | P1；P0 不提供，避免额外快照压力 |

---

## 7. 防刷与冷却

### 7.1 奖励

| 模式 | 胜方 | 败方 | 备注 |
|---|---|---|---|
| 1v1 | `gold = min(1600, 400 + 12*level)`；`diamond = 5` | 无 | 每天前 3 场全额，之后 ×0.2（沿用 p42） |
| 队伍 KOF | 每名上场成员 `gold = round((400 + 10*avgLevel)*0.6)`；`diamond = 3` | 无 | 同样每日前 3 场全额，之后 ×0.2 |
| 平局 | 无 | 无 | 不计胜场，计场次 |

- 奖励走 `wallet.credit(pid, amount, 'arena', matchId)`；同时写 `store.addLedger({type:'pk', ...})` 与 `mail.system` 战报。
- **不产生任何装备掉落**；不扣装备耐久；失败不掉金币。

### 7.2 冷却与上限

| 规则 | 值 |
|---|---|
| 同对手 1v1 冷却 | 10 分钟（`profile.pkLast[pid]`） |
| 同阵容队伍 PK 冷却 | 30 分钟（`profile.pkTeamLast[teamKey]`） |
| 每日参与场次 | 20 场（`profile.pkDayCount`） |
| 每日全额奖励场次 | 3 场（沿用 `DAILY_FULL`） |
| 挑战频率 | 每账号 10 秒最多 3 次 |
| 匹配取消惩罚 | 连续 3 次匹配成功拒绝/超时 → 60 秒禁排 |
| 挂机 | 90 秒 AFK 标记，180 秒踢回大厅 |

### 7.3 对刷识别

- `profile.pkPairDay[opponentPid]` 记录当日交手次数；≥3 次后本场奖励 ×0.2，≥5 次为 0。
- 同一 `clientId`（hello 新增）互相挑战 → 标记 `suspect`，奖励为 0，写审计。
- 胜率异常（>85% 且场次 >30）进入人工审核队列（P1 自动限流）。
- 队伍 KOF 同阵容重复奖励衰减；换人可重置阵容键，但每日总场次仍受限。

---

## 8. 与 hall / arena / teambattle 的复用关系

| 模块 | 复用点 | 必须改动 |
|---|---|---|
| `hall.js` `Floor` | `addPlayer/removePlayer/step/snapshot/broadcast/sendLayout`、队伍跟随 | 增加 `opts.scene='arena'`：布局、tick 跳过怪物/掉落、`attack/take/stairs` 拒绝、`spawn` 用场景出生点 |
| `hall.js` `Hall` | `players/teams/invites/queues/social` | 新增 `arenaScene` 单例、`enterArena/leaveArena`、`inPvp(pid)` 守卫、`counts()` 排除场景 |
| `arena.js` | 挑战/接受/1v1 回合/奖励/断线重连 | `start(a,b,{keepScene})` 不强制离层；`finish` 支持 KOF 回调；`opponent` 在 KOF 中仍是一对一 |
| `teambattle.js` | 回合顺序、TBB `tbState/tbEnd` 协议、托管 | P0 不改；P1 3v3 抽 `pvp.js` 复用调度与快照结构 |
| `social.js` | 聊天/交易/屏蔽/资料卡 | 交易/组队增加 `scene==='arena'` 同场景校验与 `pkBusy` 守卫；世界频道战斗中只读 |
| `claim.js` | 队列票/超时/提升 | 参考其状态机实现 `PkQueue`；不直接复用怪物占用 |
| `server.js` | `tbAct/tbState/arena*` 路由 | 新增 `arenaScene*/pk*` 路由；`tbAct` 在 KOF 中路由到当前 duel |
| `tbconfig.js` | `MAX_ROUNDS_PVP/POTION_LIMIT_PVP/ARENA_RECONNECT_MS` | KOF 沿用；新增 `PK_QUEUE_*` 常量 |

**不建议**直接把竞技场做成 `hall.floors['turn:0']`：会污染大厅楼层列表、排队、人数统计和 AI 生成逻辑。用独立 `arenaScene` 字段最清晰。

---

## 9. UI 规格

### 9.1 场景 HUD（1080×1920）

```
┌ 顶部 180：竞技场 · 在线 18/30 · 回合制 · [匹配] [挑战] [离开] ┐
│                                                              │
│                     共享场景 Canvas                          │
│        玩家/NPC/擂台/装饰；点击地面移动；点击玩家出菜单        │
│                                                              │
│ 左下：场景气泡/聊天入口      右下：队伍/交易/表情              │
└ 底部 160：快捷栏 [队伍][交易][聊天][匹配][1v1][离开]          ┘
```

- 移动：点击/方向键逐格；与塔层一致的手感。
- 玩家头顶：名字、战力、队伍标记、`busy` 战斗图标。
- NPC：执戟人（匹配）、寄卖人（P1 拍卖入口）、药师（P1）。
- 气泡：`arenaBubble` 3 秒淡出；最多同屏 8 条，超出合并。

### 9.2 挑战面板（960×1500）

- 标题“竞 技 场 · 挑 战”；说明“同对手 10 分钟冷却 · 每天前 3 场全额”。
- 列表：在线玩家/队伍，显示名字、职业、战力、胜场、状态（空闲/战斗中/冷却）。
- 操作：`挑战` / `资料卡` / `屏蔽`；自己置灰。
- 刷新按钮；空态“场景里暂时没有其他玩家”。

### 9.3 匹配面板（960×900）

- 选择 `1v1` / `队伍 PK`；显示预计等待、当前分档、已等待秒数。
- 排队中：转圈 + “预计 30 秒内”；可取消。
- 匹配成功：3 秒倒计时，双方头像/名字/战力；倒计时结束自动进战斗。
- 失败：超时/取消/人数不足提示。

### 9.4 队伍 PK 编队

- 队长打开“出战顺序”：拖拽 1–3 人；显示每人战力/职业。
- 未上场队员灰显；开战后不可改。
- 确认后写入 `PkMatch.a.order`；对方看不到顺序（P0），P1 可亮牌。

### 9.5 战斗界面

- 直接复用 p42 `TBB`（`game/js/tbattle.js`）全屏覆盖层。
- 顶部加 `PK` 标识、比分 `1:0`、当前第几场；底部“认输”即本场认负。
- KOF 换人：3 秒过场，显示“下一场：XX vs XX”。

---

## 10. 分阶段实施

### 10.1 P0

| 步骤 | 内容 | 依赖 |
|---|---|---|
| P0-1 | `G.buildArena()` 静态地图；`Floor` 增加 `scene:'arena'` 分支 | `gamedata.js`/`hall.js` |
| P0-2 | `Hall.enterArena/leaveArena`；`arenaScene` 单例；场景排队 | `hall.js` |
| P0-3 | `server.js` 路由 `arenaSceneEnter/Leave/Step/Say`；`arenaStep` 限速 | `server.js` |
| P0-4 | `arena.js` `start(...,{keepScene})`；`finish` 回场景/HP 恢复 | `arena.js` |
| P0-5 | 挑战复用：`pkChallenge/pkAnswer/pkCancel`；同场景/冷却/屏蔽校验 | `arena.js` + 新 `pk.js` |
| P0-6 | 1v1 快速匹配：`PkQueue`、分档、10 秒放宽、120 秒超时 | 新 `pk.js` |
| P0-7 | 队伍 KOF：队长发起、出战顺序、串行 duel、比分、结算 | `pk.js` + `arena.js` |
| P0-8 | 奖励/冷却/每日上限/战报邮件 | wallet/mail |
| P0-9 | 客户端场景 HUD、挑战/匹配/编队面板；交易/组队入口 | `game/js/mp.js`、`game/js/arena.js`（新） |
| P0-10 | 防刷：同对手/同阵容/每日场次/AFK/移动限速 | `pk.js` |

### 10.2 P1

- 同屏 3v3：新增 `mp/pvp.js`，复用 `teambattle` 的回合调度与 `TBB` 渲染，扩展 `state` 的 `enemies[]`。
- 观战：`pkSpectate`，只读快照，延迟 3 秒，隐藏血量精确值。
- 段位/赛季：`pkRating`、赛季重置、奖励邮件。
- 场景频道/表情/动作/座椅。
- 场景分线（`arena:1/2`）与自动切线。
- 战斗回放（最近 20 场，脱敏）。

---

## 11. 验收标准

### 11.1 场景与社交

- [ ] 从大厅进入竞技场地图，角色出现在出生点；可从塔层进入（自动离层）。
- [ ] 点击相邻格移动，穿墙/跨格/战斗中移动被拒绝并纠正。
- [ ] 同场景玩家可见彼此位置、名字、战力、队伍标记；10Hz 快照无明显跳动。
- [ ] 场景内可发起组队、交易；跨场景/战斗中/屏蔽关系被拒绝。
- [ ] 场景气泡 3 秒消失，限频 2 秒 1 条；世界/队伍/私聊复用现有频道。
- [ ] 场景满 30 人时进入排队，有人离开自动补位。
- [ ] 场景内不能攻击怪物、不能拾取、不能上楼；服务端拒绝。

### 11.2 1v1

- [ ] 指定挑战 30 秒内可接受/拒绝；超时自动取消；双方收到提示。
- [ ] 同对手 10 分钟冷却；冷却剩余时间提示正确。
- [ ] 接受后 3 秒倒计时进战斗；TBB 正常显示；战斗期间不能移动/交易/组队。
- [ ] 20 回合按生命比例判胜；双方倒地判平。
- [ ] 胜者金币/钻石到账，每日前 3 场全额、之后 ×0.2；败者无损失。
- [ ] 断线 30 秒内可重连回战斗；超时判负。
- [ ] 战斗结束回场景，HP 胜者满、败者 50%，`busy` 解除。

### 11.3 队伍 PK

- [ ] 队长可发起队伍挑战/匹配；队员不在场景/离线/busy 时拒绝。
- [ ] 出战顺序 1–3 人可调；开战后不可改。
- [ ] KOF 串行 1v1，胜者留场、败者换人；2:0 提前结束。
- [ ] 比分、当前场次、下一场双方在 TBB 顶部正确显示。
- [ ] 队伍胜利每名上场成员获得奖励；未上场无奖励；每日场次按人计。
- [ ] 同阵容 30 分钟冷却；换人可重置阵容键。
- [ ] 队长退场/全队离线按认输处理；奖励给对手。

### 11.4 防刷

- [ ] 同对手当日第 3 次起奖励 ×0.2，第 5 次起为 0。
- [ ] 同 `clientId` 互打标记 suspect，奖励 0，写审计。
- [ ] 每日 20 场后只能走动/观战，不能匹配。
- [ ] 连续 3 次匹配拒绝/超时，60 秒禁排。
- [ ] 移动超速被记录并踢出；重连后位置以服务端为准。
- [ ] 竞技场不产生任何装备掉落。

---

## 12. 对现有模块的改动点

| 文件 | 改动 | 具体位置/接口 |
|---|---|---|
| `mp/hall.js` | `Floor` 构造增加 `opts.scene='arena'`；`buildRuntime` 用 `G.buildArena`；`tick/attack/take/stairs/snapshot/sendLayout` 分支；`Hall` 增加 `arenaScene`、`enterArena/leaveArena`、`inPvp`；`counts()` 排除场景 | `Floor` 构造函数、`buildRuntime()`、`tick()`、`snapshot()`；`Hall` 构造函数 |
| `mp/gamedata.js` | 新增 `buildArena(seed)`：静态 tiles、出生点、NPC、擂台区；导出 | 文件末尾 |
| `mp/arena.js` | `start(a,b,opts)` 支持 `keepScene`；`finish` 增加 `onSettled` 回调给 KOF；`state` 增加 `pk` 字段；挑战校验 `inPvp` | `start()`、`finish()`、`state()` |
| `mp/pk.js`（新） | `PkManager`：挑战、队列、匹配、KOF 编排、奖励、冷却、AFK、审计 | — |
| `mp/social.js` | `ask/offer` 增加 `pkBusy`/`scene==='arena'` 校验；`chatSend` 战斗中世界只读；`onPlayerGone` 清理 PK 票据 | `ask()`、`offer()`、`chatSend()` |
| `mp/hall.js` 队伍 | 队伍邀请/接受增加同场景校验；`leaveTeam` 取消 PK 票据；队伍 PK 出战名单 | `invite()`、`accept()`、`leaveTeam()` |
| `mp/server.js` | 路由 `arenaSceneEnter/Leave/Step/Say`、`pkChallenge/pkAnswer/pkCancel/pkQueueJoin/pkQueueLeave`；`tbAct` 路由 KOF 当前 duel；hello 重连回场景 | `handleMessage()` hall 分支、hello |
| `mp/tbconfig.js` | 新增 `PK_QUEUE_TIMEOUT_MS/PK_CD_OPPONENT/PK_CD_TEAM/PK_DAILY/PK_AFK_MS` | 文件末尾 |
| `mp/claim.js` | 参考 `ticket/nextTicket` 实现 PK 队列；不直接改 | 只读参考 |
| `game/js/mp.js` | 新增场景入口、HUD、挑战/匹配/编队面板；`MP.onLayout/onSnap` 识别 `scene==='arena'`；`pkBusy` 禁用交互 | `MP.onLayout`、`MP.onSnap`、HUD |
| `game/js/arena.js`（新） | 客户端 PK 状态、面板、协议处理 | — |
| `game/js/tbattle.js` | 顶部加 PK 标识/比分/下一场；KOF 过场 | `TBB.render`、`TBB.showResult` |
| `game/css/style.css` | `.arena-scene-*`、`.pk-panel`、`.pk-queue`、`.pk-order`；960 宽规范 | 文件末尾 |
| `index.html` | 增加 `js/arena.js` | `files=[...]` |

### 12.1 兼容性

- 旧客户端不认识 `arenaScene*`/`pk*`：不显示入口，不推送，不影响塔层。
- `arena.js` 现有 1v1 入口保留；大厅“竞技场”列表仍可用，场景入口是新增路径。
- `Floor` 的 `scene` 分支默认关闭，只有 `opts.scene==='arena'` 才生效，塔层行为不变。
- 场景内 `floor:0`，现有按 `floor` 比较的组队/交易逻辑天然同场景；跨场景（塔层 floor 1）会被拒绝。
