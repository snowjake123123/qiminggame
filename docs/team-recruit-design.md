# 跨层组队与招募板 · 详细设计

> 版本 v1.0 ｜ 2026-12-20 ｜ 基线 main `d0cfc5b`（工作区 `86f5eec`）
> 交付范围：**只出设计与落地清单，不改代码、不部署**
> 关联设计稿：`season-achievement-ui/03-team-recruit.html`、`SPEC.md` §4（跨层组队与招募板）
> 已确认产品决策：**队伍上限 5 人**；段位不细分星星；赛季奖励不含限定遗物；观战延迟 3.5s / 回放 7 天

---

## 0. 结论先行

| 编号 | 结论 | 理由 |
|---|---|---|
| T1 | **不新建第二套队伍系统**。队伍事实源仍是 `hall.teams`，招募板只是「索引 + 视图 + 跨层邀请」 | 现有 `hall.js` 已有 `newTeam/invite/accept/kick/leaveTeam/broadcastTeam/enforceTeamFloors` 全套逻辑，重建会与 `teambattle`、掉落保护、竞技场 KOF 全部脱钩 |
| T2 | 招募单**不落盘成员列表**，只落审计流水；进程重启后招募板为空 | `hall.teams` 本身是内存态（重启即失效），持久化招募单会留下悬空 `teamId` |
| T3 | 同层招募沿用现有 `teamInvite/teamAccept` 链路；**跨层邀请走新协议 `recruitInvite/recruitInviteAnswer`**，独立邀请表 | 「只能邀请同一层」的硬校验在 `invite` 内（`hall.js:2767`），且 `hall.invites` 是 `pid -> Map(fromPid -> ts)`，无 id、无状态、不可撤销，改造它会牵连既有同层组队回归 |
| T4 | 跨层入队落点 = **队长当前所在层**（不是招募单上写的目标层），入队后由 `enforceTeamFloors` 每秒拉齐 | 队伍必须同层才有怪物锁定/掉落保护；写「目标层」只用于列表展示与排序 |
| T5 | 5 人上限要改 **6 个文件 9 处硬编码**，其中 `mp/teambattle.js:45`、`mp/arenateam.js:31/104/115`、`game/js/tbattle.js:403` 是必须同步改的「4 人假设」 | 只改 `TEAM_MAX` 会让第 5 人在回合制/团队战里站位标签重复、甚至被 `slice(0,4)` 直接丢弃 |
| T6 | 跨界许可消耗**新道具「跨界符」= `scroll:7`**（`stacks.js` 的 `isValid('scroll', 1..10)` 已覆盖，无需改账本代码） | 现有钥匙是 1–6 号，卷轴 1–6 已占用；`scroll:7` 可直接走现有服务端堆叠账本，避免新增物品类型 |
| T7 | 队列/容量冲突在**接受前预检**，不接受「先入队再排队」 | `enterFloor` 满员会走 `queueFor`（`hall.js:2164`），若先入队再排队，会出现「在队伍里但不在同一层」，`enforceTeamFloors` 每秒重试并反复推送 notice |
| T8 | 招募单 TTL 30 分钟；队伍满员 → `full`（保留展示、禁用按钮）；队伍解散/换层/进战斗 → 状态派生，不删除记录 | 对齐设计稿「满员行 opacity .62 + 已满员禁用」与「战斗中」状态 |

---

## 1. 基线事实（已核对代码）

| 事实 | 位置 |
|---|---|
| 队伍人数上限常量 `TEAM_MAX = 4` | `mp/hall.js:43`（导出在 3378） |
| 建队 | `hall.js:2730 newTeam`（`state:'idle' / revision / lastKickAt`） |
| 队伍公开态（含 `maxSize`） | `hall.js:2738 teamState` |
| 同层邀请（校验 7 项，含「只能邀请同一层」「不同模式不能组队」「洞窟内不能组队」「屏蔽关系」） | `hall.js:2767 invite` |
| 接受邀请（30s TTL、模式/洞窟校验、满员、30s 请离冷却） | `hall.js:2835 accept`（TTL 校验在 2846） |
| 邀请数据结构 `this.invites: Map<pid, Map<fromPid, ts>>` | `hall.js:1976` |
| 队长离队自动移交真人；只剩 AI 直接解散 | `hall.js:3047 leaveTeam` |
| 同队成员强制同层（每秒一次，调 `enterFloor(..., {followLeader:true})`） | `hall.js:3241 enforceTeamFloors` |
| 队长带队换层 | `hall.js:3194 moveTeamToFloor` |
| 进层容量上限与排队 | `hall.js:2096 enterFloor`（容量判断在 2165，`queueFor` 在 2672） |
| 联机禁止第 100 层 | `hall.js:2107`（`raw > 99` 直接拒绝） |
| 队员单独选层会被强制跟随队长 | `hall.js:2129-2136` |
| 掉线保留 25s 后 `removePlayer(reason:'timeout')` → `leaveTeam` | `hall.js:OFFLINE_GRACE_MS` / `removePlayer`(941) |
| 回合制站位 `SLOT_MAP` 最多 4 人；`clamp(len,1,4)`；`row = slot<2?'front':'back'` | `mp/teambattle.js:45 / 192 / 195-196` |
| 团队战 `SLOT_MAP` 最多 4；`pids.slice(0,4)`；`clamp(built.length,1,4)` | `mp/arenateam.js:31 / 104 / 115` |
| 客户端站位标签用 `slot % 2` 拼「前1/后2」 | `game/js/tbattle.js:403` |
| 客户端 4 人硬编码文案 5 处 | `game/js/mp.js:917 / 1461 / 3052 / 3079` |
| 入站身份白名单键（**没有 `toPid`**） | `mp/pubid.js:PEER_KEYS` |
| 卷轴堆叠合法 id 1–10 | `mp/stacks.js:isValid` |
| 消息分发大 switch + `default: break` | `mp/server.js:497-1083` |

---

## 2. 文件规划

```
mp/
├── recruit.js              # 新增：招募板 + 跨层邀请（约 600 行）
├── mod-registry.js         # 复用（见 docs/achievements-design.md §11.1，本次一并落地）
└── test/
    └── recruit.test.js     # 新增：状态派生 / 过滤排序 / 邀请状态机 / 原子性
data/
└── recruit-journal.json    # 审计流水（环形 5000 条）
```

约束：CommonJS、零第三方依赖、Node 14 兼容；招募单与邀请均为内存态，**不新增 `store.FILES` 项**。

---

## 3. 与现有 hall / team 的关系（最重要的一节）

### 3.1 单一事实源

| 数据 | 事实源 | 招募板的角色 |
|---|---|---|
| 队伍成员 | `hall.teams.get(id).members: Set<pid>` | **只读投影**，绝不复制成员数组 |
| 队长 | `hall.teams.get(id).leader` | 冗余 `leaderPid` 仅用于索引与快速校验；**授权永远以 `team.leader` 为准** |
| 人数 | `team.members.size` | `size` 每次读取时计算，不入库 |
| 队伍状态 | `team.state`（`solo/idle`）+ `p.battleId` + `team.floor` 派生 | `recruit.status` 由派生函数产出，不落盘 |
| 同层邀请 | `hall.invites`（30s，无 id） | 不读写 |
| 跨层邀请 | 新增 `board.invites`（有 id、有状态、可撤销） | 独占 |
| 招募单 | 新增 `board.entries`（内存） | 独占 |

### 3.2 数据流

```
发布:  client ──recruitPublish──► RecruitBoard.publish()
                                   │ 1. 校验队长身份/在层/人数/职业需求/备注
                                   │ 2. 跨层开启 → 扣 scroll:7 ×1
                                   │ 3. entries.set(id, entry)（status='open'）
                                   ▼
                                 hall.teams 不变（只记录 teamId 引用）

列表:  client ──recruitList──► board.list(filter) ──► 读 hall.teams 派生 size/status
                                 │ 过滤：模式/层数差/职业缺口/战力/屏蔽/满员
                                 │ 排序：未满 → 补缺口 → 层差 → 队长活跃
                                 ▼
                                 rows[]（leaderPid 出站自动脱敏为 publicId）

加入:  client ──recruitJoin──► board.join()
                                 │ 1. 取 team，二次校验（人数/状态/屏蔽/冷却）
                                 │ 2. 同层：hall.addMember(team, pid) + tryEnterLeaderFloor
                                 │ 3. 跨层：拒绝，提示走邀请

邀请:  captain ──recruitInvite{recruitId,to}──► board.invite()
                                 │ 扣 scroll:7 ×1（跨层成本）
                                 ▼
                               invite 表（pending）──推送──► 目标玩家邀请卡
                                 ▼
目标 ──recruitInviteAnswer{inviteId,accept:true}──► board.answer()
                                 │ 预检容量/模式/战斗/屏蔽 → 入队 → enterFloor(followLeader)
                                 ▼
                               accepted + broadcastTeam + 招募单 revision++
```

### 3.3 加人的唯一入口：`Hall.addMember`

`Hall.accept`（2835）末尾那段「加成员 + revision++ + broadcastTeam + clusterBehind + daily.onTeam」会被招募板的两条路径（同层 `recruitJoin`、跨层接受）复用。为避免复制粘贴出三份不一致逻辑，**建议把这段抽成 `Hall.addMember(team, pid)`（约 12 行）**，`accept` 改为调用它：

```js
/* hall.js 新增（从 accept 尾部抽出，行为不变） */
addMember(team, pid) {
  const p = this.players.get(pid);
  if (!team || !p) return false;
  if (team.members.size >= TEAM_MAX) return false;
  team.members.add(pid);
  team.revision = (team.revision || 0) + 1;
  p.teamId = team.id;
  this.broadcastTeam(team.id);
  if (this.daily) this.daily.onTeam(pid);
  const lead = this.players.get(team.leader);
  if (lead) this.clusterBehind(lead, p);
  if (this.recruit) this.recruit.onTeamChanged(team.id);
  return true;
}
```

这是本设计对 `hall.js` 的**唯一结构性改动**（其余均为 1 行钩子）。若不想抽函数，则招募板内部复制这 8 行，但必须在注释里标注「与 `Hall.accept` 保持同步」。

### 3.4 边界：招募板**不能**做的事

- 不改 `team.members`（除通过 `board.join/answer` 走与 `Hall.accept` 等价的加人动作）。
- 不改 `team.state`（`state` 由 `hall` 维护；招募板只读）。
- 不自己解散队伍（解散仍是 `Hall.leaveTeam` 的职责）。
- 不接管同层 `teamInvite`（避免与既有 UI 双入口打架）。

---

## 4. 数据模型

### 4.1 招募单 `recruit`

```js
{
  id: 'R1042',              // 模块内自增，字符串，永不复用
  teamId: 'T37',            // 关联 hall.teams（唯一外键）
  leaderPid: 'p_7f3a91',    // 冗余索引；授权仍查 team.leader
  targetFloor: 42,          // 发布者选择的目标层（1..99）
  leaderFloor: 41,          // 派生：队长当前层（每 tick 刷新，用于显示/容量预检）
  mode: 'click',            // click|turn|arena 之外的常规模式；arena 单独限制
  minPower: 0,              // 入队门槛（战力）
  voice: false,             // 是否要求语音
  need: [ { hero: 'li', n: 1 }, { hero: 'wu', n: 1 } ],  // 最多 3 项，hero ∈ sheng|jin|wu|li
  memo: '缺个砺，速来',      // ≤24 字，过滤敏感词与换行
  crossFloor: true,         // 是否开启跨层（发布时已扣 1 个跨界符）
  createdAt: 1766232000000,
  updatedAt: 1766232600000,
  expireAt: 1766233800000,  // createdAt + 30min
  rev: 7,                   // 每次可见变化 +1，客户端据此判断是否需要重绘
  stats: { views: 0, invites: 0, joins: 0 },
  status: 'open'            // open|full|battle|closed|expired
}
```

**派生字段（不入库）**：`size = team.members.size`、`cap = 5`、`remain = cap - size`、`needMiss = need 中尚未被满足的项`。

状态派生规则（`statusOf(entry)`，按顺序短路）：

| 顺序 | 条件 | status |
|---|---|---|
| 1 | `expireAt <= now` | `expired` |
| 2 | `!hall.teams.has(teamId)` | `closed` |
| 3 | 任一成员 `battleId` 或 `arena.isBusy` | `battle` |
| 4 | `members.size >= 5` | `full` |
| 5 | 其余 | `open` |

> 客户端展示映射：`open` 绿 / `battle` 赤 / `full` 62% 透明 + 「已满员」禁用 / `closed|expired` 直接过滤掉。

### 4.2 跨层邀请 `recruitInvite`

```js
{
  id: 'I8801',
  entryId: 'R1042',
  teamId: 'T37',
  fromPid: 'p_7f3a91',      // 必须是队长
  toPid: 'p_2c9e33',        // 目标（内部 pid，仅服务端保存）
  fromFloor: 41,
  toFloor: 55,              // 目标当前层（用于文案与合法性）
  mode: 'click',
  state: 'pending',         // pending|accepted|declined|expired|cancelled|failed
  reason: '',               // failed 原因码，见 §6.3
  createdAt: 1766232000000,
  expireAt: 1766232030000,  // +30s，与现有同层邀请 TTL 对齐
  cost: { kind: 'scroll', id: 7, count: 1 }
}
```

### 4.3 持久化

| 文件 | 内容 | 说明 |
|---|---|---|
| `data/recruit-journal.json` | 发布 / 撤销 / 邀请 / 接受 / 失败 / 扣符 | 环形 5000 条，用于纠纷与刷单审计 |
| `data/recruit-state.json` | **不创建** | 招募单与邀请均为内存态；重启即空 |

重启行为：招募板空，玩家重新发布；`hall.teams` 同样为空，语义一致。**不要**尝试从 `profiles` 恢复，否则会出现「队伍不存在但招募单还在」。

---

## 5. 队伍 5 人上限

### 5.1 必改清单（缺一不可）

| 文件:行 | 现值 | 改为 | 不改的后果 |
|---|---|---|---|
| `mp/hall.js:43` | `TEAM_MAX = 4` | `5` | 邀请/接受仍拒绝第 5 人 |
| `mp/hall.js:2755` | `maxSize: TEAM_MAX` | 自动跟随（无需改） | — |
| `mp/teambattle.js:45` | `SLOT_MAP = {1..4}` | 增加 `5: [0,1,2,3,4]` | `SLOT_MAP[5]` 为 `undefined`，回落到 4 人站位 |
| `mp/teambattle.js:192` | `clamp(len, 1, 4)` / `SLOT_MAP[4]` | `clamp(len, 1, 5)` / `SLOT_MAP[5]` | 第 5 人 `slot = i`（=4），行为未定义 |
| `mp/teambattle.js:195-196` | `row = slot<2?'front':'back'`、`col = slot%2` | 见 §5.2 的 `slotOf()` | 后排 3 人时 `col` 冲突（slot 2 与 4 都是 col 0） |
| `mp/arenateam.js:31` | `SLOT_MAP` 最多 4 | 增加 `5: [0,1,2,3,4]` | 团队战人数上限卡在 4 |
| `mp/arenateam.js:104` | `pids.slice(0, 4)` | `slice(0, 5)` | **第 5 人被静默丢弃**（最隐蔽的坑） |
| `mp/arenateam.js:115` | `clamp(built.length, 1, 4)` / `SLOT_MAP[4]` | `1, 5` / `SLOT_MAP[5]` | 同上 |
| `game/js/tbattle.js:403` | `slotLabel = 前/后 + (slot%2)+1` | 用服务端下发的 `row/col` 生成「前1/前2/后1/后2/后3」 | 第 5 人显示成「后1」，与 2 号位重名 |
| `game/js/mp.js:917/1461/3052/3079` | 「最多 4 人」「/4」 | 「最多 5 人」「/5」 | 文案与实际不符 |

### 5.2 站位定义（5 人）

```js
/* 统一放在 tbconfig 或各模块顶部，避免两处 SLOT_MAP 漂移 */
const SLOT_MAP = { 1:[0], 2:[0,2], 3:[0,1,2], 4:[0,1,2,3], 5:[0,1,2,3,4] };
const SLOT_POS = {
  0: { row:'front', col:0 }, 1: { row:'front', col:1 },
  2: { row:'back',  col:0 }, 3: { row:'back',  col:1 }, 4: { row:'back', col:2 }
};
function slotOf(slot) { return SLOT_POS[slot] || { row:'back', col:2 }; }
/* 替换 teambattle.js:195-196 与 arenateam.js:118-119 的 row/col 计算 */
```

`slotDistance` 目前基于 `row/col` 计算（`teambattle.js:89`），5 人时后排 3 列会让「救援距离 2」的实际可达范围变化：

- 后排 0/1/2 三列之间的最远距离变为 2，仍在 `HEAL_RANGE=2` 内（需回归确认 `PROTECT_RANGE`）。
- 建议在验收用例中固定「1 号位（前1）救援 5 号位（后3）」的期望结果，防止平衡被动变化。

### 5.3 数值与平衡

| 项 | 4 人现状 | 5 人调整 | 说明 |
|---|---|---|---|
| 队伍上限 | 4 | 5 | 已确认 |
| 怪物难度 | `diffMuls()` 按人数曲线（`hall.js:817`） | 不改公式，仅确认 5 人档存在 | 若曲线在 4 人封顶，需补 5 人档 |
| 回合制最大回合 | `TBC.MAX_ROUNDS_PVE` | 不改 | 人数增加不该延长单场时长 |
| 前排承伤 | 前 1、前 2 | 不变（仍 2 人） | 第 5 人进后排，不改变前排分摊 |
| 保护转移 | `PROTECT_TRANSFER` | 回归验证 | 5 人时保护链更长，需确认不会无限传递 |
| 竞技场团队战 | 4v4 | 5v5 | `arenateam.js` 三处同步 |

---

## 6. 跨层邀请状态机

### 6.1 状态图

```
                    ┌──────────┐
          publish   │  (无)    │
                    └────┬─────┘
                         │ recruitInvite（队长，扣 1 跨界符）
                         ▼
                    ┌──────────┐   推送失败/目标离线     ┌────────┐
                    │ pending  ├──────────────────────► │ failed │
                    └────┬─────┘   （reason=OFFLINE）    └────────┘
        TTL 30s / 撤销 /  │
        队伍解散 / 满员   │ 目标点击接受
             │           ▼
             │      ┌────────────┐  预检不通过   ┌────────┐
             │      │ validating ├─────────────► │ failed │
             │      └─────┬──────┘               └────────┘
             │            │ 通过（入队 + 换层）
             │            ▼
             │      ┌──────────┐
             ├─────►│ accepted │
             │      └──────────┘
             ▼
      ┌───────────┬───────────┬──────────┐
      │ cancelled │  expired  │ declined │
      └───────────┴───────────┴──────────┘
```

### 6.2 迁移表

| 当前 | 触发 | 守卫 | 动作 | 通知 |
|---|---|---|---|---|
| `pending` | `recruitInviteAnswer{accept:true}` | 见 §6.3 预检全部通过 | 入队 → `enterFloor(followLeader)` → `broadcastTeam` → `entry.rev++` | 目标 `recruitAnswerAck{ok:true}`；队长 `notice`「X 已跨层入队」 |
| `pending` | `recruitInviteAnswer{accept:false}` | — | 标记 `declined` | 队长 `notice`「X 拒绝了邀请」 |
| `pending` | `recruitRevoke`（队长） | 仅队长 | 标记 `cancelled` | 目标邀请卡转「已撤回」 |
| `pending` | 30s 到期 | `now > expireAt` | 标记 `expired` | 目标邀请卡转「已失效」（设计稿要求倒计时结束原地变灰） |
| `pending` | 队伍满员 / 解散 / 进入战斗 | `statusOf !== 'open'` | 标记 `failed`，`reason=FULL/CLOSED/BATTLE` | 双方各一条 |
| `pending` | 目标进队 / 下线 | `to.teamId` 或 `!to.ws` | 标记 `failed` | 队长一条 |
| `pending` | 队长换层 | 队长层变化 | **不改状态**，刷新 `fromFloor` 并重新计算 ETA | 无 |

所有终态（`accepted/declined/expired/cancelled/failed`）保留 5 分钟后回收，便于客户端展示「已失效」。

### 6.3 接受预检（顺序不可调）

```js
/* 顺序：便宜的校验在前，避免无谓磁盘/广播 */
1. invite 存在且 state==='pending' 且未过期
2. toPid === session.pid                        // 防冒充
3. team 仍存在 且 team.leader === invite.fromPid // 防队长变更后旧邀请生效
4. to.teamId 为空                                // 已组队不允许
5. !social.isBlocked(from, to)                   // 屏蔽关系
6. !to.battleId && !arena.isBusy(to)             // 战斗中不能换层
7. team.members.size < 5                         // 人数
8. 模式一致：invite.mode === team.floor.mode     // 不同模式不能组队（沿用 hall.invite 规则）
9. 目标层已存在且 !floor.cave                     // 洞窟不能拉人（沿用 hall.invite 规则）
10. 容量：leaderFloor 实例 humanCount() < hall.cap  // 满员直接拒绝，不进队列
11. 请离冷却：team.lastKickAt[to] 未满 30s        // 沿用 KICK_REINVITE_CD
```

> 第 10 步是本设计的关键取舍：**先预检容量、再加入队伍**。若先加入再 `enterFloor` 触发排队，会出现「队伍成员不同层」，`enforceTeamFloors` 会每秒重试并持续推 notice，体验极差。

### 6.4 接受时的落点

```js
/* 等价实现，不新增换层 API */
const leader = hall.players.get(team.leader);
if (!hall.addMember(team, to.pid)) return fail('FULL');
hall.battles.cancelWaitByPid(to.pid, 'team');   // 退出原来的战斗等待队列
hall.enterFloor(to.session, leader.floor.floor, { mode: leader.floor.mode },
  { followLeader: true, leaderPid: team.leader });
hall.clusterBehind(leader, to);                  // 立刻站到队长身后
```

注意 `enterFloor` 内部会先 `detach` 旧层、再 `makePlayer/reattachPlayer`；由于 `to.teamId` 已设置，进层时的「队员跟随队长」分支（`hall.js:2129-2136`）会再次把层数校正到队长层，属于幂等行为。

---

## 7. 职业需求

### 7.1 职业枚举必须用现有四角色

设计稿的 `role_{sword,mage,priest,scout}.png` 是**占位符号**，游戏内并无这四个职业。服务端只认：

| id | 名称 | 定位 | 招募 chip 文案 |
|---|---|---|---|
| `sheng` | 笙 · 执刀 | 均衡 | 执刀 · 需求 |
| `jin` | 烬 · 焚心 | 爆发 | 焚心 · 需求 |
| `wu` | 芜 · 拾念 | 续航 | 拾念 · 需求 |
| `li` | 砺 · 守拙 | 坦克 | 守拙 · 需求 |

> 美术侧：`role_*` 五张占位图映射到 `hero_{sheng,jin,wu,li}` 头像裁切 + `any`；不要新增第五个职业。

### 7.2 规则

- `need` 最多 3 项，每项 `{hero, n}`，`n` 在本期固定为 1（UI 是 chip 多选，不支持数量）。
- 同职业重复选择自动合并（服务端以 `Map<hero, 1>` 归一化）。
- 缺口计算：`needMiss = need.filter(x => 队内该 hero 人数 < n)`；队伍里已有该职业则视为满足。
- 展示：列表行最多 3 个 chip，`职业 · 缺/足` 两段文案（设计稿 §4.4 明确禁止只写职业名）。
- 校验时机：发布时只做格式与数量校验；**加入/邀请时不强制职业匹配**（职业需求是「期望」不是「门禁」），但排序会优先补缺口的人。

---

## 8. 匹配与排序

### 8.1 过滤（服务端）

```text
同模式（mode 相等）
且 |targetFloor - 我的层| <= 3（无层则不过滤）
且 我的战力 >= minPower
且 status === 'open'（full/battle 可选展示，默认不返回；客户端「显示满员」开关走 includeFull）
且 双方无屏蔽关系
且 不在我的队伍里（teamId 不同）
且 招募单未过期
```

参数：`recruitList { floor, mode, includeFull, page, pageSize }`，`pageSize` 固定 20，最多 5 页（100 条）。

### 8.2 排序键（稳定，避免刷新跳动）

```text
sort by:
  1. needMe       降序   // 我的职业正好命中缺口 → 置顶（最强的转化率信号）
  2. remain       升序?  → 否。改为：remain 越小越靠前（差 1 人最容易成团）
  3. floorGap     升序   // |targetFloor - 我的层|
  4. leaderActive 降序   // 队长最近操作时间 updatedAt
  5. createdAt    降序   // 兜底，保证稳定
```

即：`needMe desc → remain asc → floorGap asc → updatedAt desc → createdAt desc`。

### 8.3 刷新

- 客户端 60s 自动刷新（设计稿：顶部 2px 细线进度）；服务端 `board.rev` 变化时也可推送 `recruitChanged {rev}`，客户端据此决定是否重拉。
- 手动刷新限频：每人 10s 3 次，超限 `RATE`。
- 列表快照缓存 3 秒（按 `filterKey`），避免 60s 内多人重复计算。

---

## 9. 过期、撤销与生命周期

| 事件 | 处理 |
|---|---|
| 发布 | `expireAt = now + 30min`；同一队伍**只允许 1 张有效招募单**（重复发布返回 `ALREADY` 并返回旧单 id） |
| 队伍满员 | `status` 派生为 `full`，不删单；队长离队/被踢后自动回到 `open` |
| 队伍解散 | `entry.status = 'closed'`，从列表过滤；5 分钟后回收 |
| 队长换层 | 刷新 `leaderFloor/updatedAt`，`rev++`；`targetFloor` 不变 |
| 进入战斗 | `status='battle'`，禁止加入与邀请；战斗结束自动回 `open` |
| 队长离线 | 现有实现 25s 即 `removePlayer→leaveTeam→队长移交`（`hall.js:OFFLINE_GRACE_MS=25000`）。**移交后招募单 `leaderPid` 改为新队长**；无人接手则 `closed` |
| 撤销 | `recruitCancel{id}` 仅队长；`status='closed'`，未决邀请全部 `cancelled`；**不退还跨界符** |
| 30 分钟到期 | 定时扫描（模块内 60s `setInterval`，`unref()`）；`status='expired'`；未决邀请 `expired` |

> 与设计稿差异：设计稿写「队长离线 5 分钟移交、30 分钟无操作自动解散」，现有服务端是 **25 秒掉线即移交**、且**没有「无操作解散」**。本设计按现有实现落地，并把「无操作解散」列入不做项（见 §16）。若坚持 5 分钟，需要单独调 `QM_OFFLINE_GRACE_MS`，会影响全部大厅逻辑，不建议为招募板单点修改。

---

## 10. 防刷与限流

| 风险 | 手段 |
|---|---|
| 刷屏发布 | 每账号 10 分钟内最多发布 3 次；同队伍同时仅 1 张有效单 |
| 反复邀请骚扰 | 同一「队长→目标」24h 内被拒绝 3 次后，当日禁止再邀请（`declineAt` map）；被请离 30s 冷却沿用 `team.lastKickAt` |
| 邀请轰炸 | 每队长同时最多 3 条 pending 邀请；每目标同时最多 5 条；每队 10 分钟最多 10 次邀请 |
| 跨界符刷单 | 发布扣 1、每次跨层邀请扣 1（见 §11），撤销/过期不退；`scroll:7` 数量 <1 直接 `NO_PASS` |
| 列表爬取 | `recruitList` 每人 10s 内 ≤6 次；分页上限 100 条；返回字段不含任何非必要身份（只有 `publicId`、昵称、职业、战力档） |
| 备注注入/广告 | 复用 `moderation` 敏感词；去换行、去控制字符、截断 24 字（按字符数组截断，避免截半字） |
| 战力造假 | `minPower` 校验用服务端 `powerOf(stats)`，不信任客户端上报 |
| 邀请重放 | `inviteId` 一次性；终态不可逆；接受时二次校验 `team.leader` |
| 跨层刷层 | 接受前容量预检 + 目标模式一致 + 洞窟禁止；每人 10 分钟最多接受 5 次跨层邀请 |

---

## 11. 跨界符（`scroll:7`）

| 项 | 方案 |
|---|---|
| 物品定义 | `kind:'scroll', id:7`，名「跨界符」，图标 `ui/party/pass.png` |
| 账本 | 复用 `mp/stacks.js`：`isValid('scroll',7)` 为真（1..10），**无需改 `stacks.js`** |
| 获取 | 商店（钻石/金币）、每日活跃度档位、洞窟掉落（`gamedata.js:333` 的 `scrollId: rndInt(1,6)` 可扩为 1..7，需灰度） |
| 消耗 | 发布开启跨层 −1；每次跨层邀请 −1 |
| 失败回滚 | 扣符成功但发布失败（如备注非法）→ 原路返还并写 `recruit` 流水 |
| 展示 | 发布表单「跨层许可」开关右侧显示「持有 N」；N=0 时开关禁用并给获取入口（设计稿要求禁用必须写原因） |

> 产品待确认：设计稿写「发布时消耗 ×1」，本文建议「发布 1 + 每次邀请 1」。理由：否则 1 张符可在 30 分钟内把 4 个不同层的人全部拉进同一队，跨层成本失去意义。若不接受，把 `invite` 的扣符分支去掉即可（1 行）。

---

## 12. 协议

### 12.1 上行 / 下行

| 上行 `t` | 参数 | 下行 | 说明 |
|---|---|---|---|
| `recruitList` | `{floor, mode, includeFull, page, reqId}` | `recruitListAck` | 招募列表（20/页） |
| `recruitPublish` | `{targetFloor, need[], minPower, voice, memo, crossFloor, reqId}` | `recruitPublishAck` | 发布；成功返回 `entry` 与钱包/背包快照 |
| `recruitCancel` | `{id, reqId}` | `recruitCancelAck` | 撤销（队长） |
| `recruitJoin` | `{id, reqId}` | `recruitJoinAck` | 同层直接加入 |
| `recruitInvite` | `{id, to, reqId}` | `recruitInviteAck` | 队长发起跨层邀请（`to` 必须用白名单键） |
| `recruitInviteAnswer` | `{inviteId, accept, reqId}` | `recruitAnswerAck` | 目标接受/拒绝 |
| `recruitRevoke` | `{inviteId, reqId}` | `recruitRevokeAck` | 队长撤回邀请 |
| `recruitMine` | `{reqId}` | `recruitMineAck` | 我的队伍当前招募单 + 未决邀请 |
| — | — | `recruitInvite` | 推送给目标（含邀请卡数据） |
| — | — | `recruitChanged` | `{rev}`，列表需要刷新 |
| — | — | `recruitEntryClosed` | 招募单因满员/解散/战斗关闭 |

### 12.2 关键帧示例

```json
// recruitListAck
{
  "t": "recruitListAck", "reqId": 7, "ok": true, "rev": 42,
  "serverNow": 1766232000000, "page": 1, "total": 13,
  "rows": [{
    "id": "R1042", "leaderPid": "pub_9f2c", "leaderName": "芜名",
    "leaderHero": "wu", "targetFloor": 42, "leaderFloor": 41, "mode": "click",
    "size": 4, "cap": 5, "need": [{"hero":"li","state":"miss"}],
    "minPower": 1200, "voice": false, "memo": "缺个砺",
    "status": "open", "crossFloor": true, "expireAt": 1766233800000,
    "joined": false, "invited": false
  }]
}

// recruitInvite（推送给目标）
{
  "t": "recruitInvite", "inviteId": "I8801", "entryId": "R1042",
  "fromPid": "pub_9f2c", "fromName": "芜名", "fromHero": "wu",
  "fromFloor": 41, "toFloor": 55, "teamSize": 4, "cap": 5,
  "expireAt": 1766232030000, "cost": {"kind":"scroll","id":7,"count":1}
}

// recruitJoinAck
{
  "t": "recruitJoinAck", "reqId": 8, "ok": true, "entryId": "R1042",
  "teamId": "T37", "floor": 41, "team": { /* teamState 同构 */ }
}
```

### 12.3 错误码

| code | 触发 | 客户端文案/行为 |
|---|---|---|
| `BAD_RECRUIT` | 招募单不存在 | 刷新列表 |
| `EXPIRED` | 已过期 | 行置灰并刷新 |
| `CLOSED` | 已撤销/解散 | 同上 |
| `FULL` | 队伍满员（含并发挤入） | 「已满员」禁用 |
| `BATTLE` | 队伍/本人在战斗中 | 「战斗中」 |
| `NOT_LEADER` | 非队长操作 | 隐藏按钮 |
| `ALREADY` | 已有有效招募单 / 已在队伍 | 跳到我的招募单 |
| `RATE` | 频率限制 | 按钮置灰并倒计时 |
| `NO_PASS` | 跨界符不足 | 「跨界符不足，去获取」 |
| `FLOOR_FULL` | 队长所在层满员 | 「目标层已满，稍后再试」 |
| `MODE_MISMATCH` | 模式不同 | 「不同模式无法组队」 |
| `IN_CAVE` | 洞窟内 | 「洞窟中无法组队」 |
| `BLOCKED` | 屏蔽关系 | 静默拒绝 |
| `TARGET_BUSY` | 目标在战斗/竞技场 | 「对方正在战斗中」 |
| `TARGET_GONE` | 目标离线/已入队 | 「对方已不在」 |
| `NO_TEAM` | 无队伍时发布 | 「请先创建队伍」 |
| `BAD_MEMO` / `BAD_NEED` | 备注/职业需求非法 | 表单内联报错 |

> 错误码风格对齐现有 `daily/auction`：短大写下划线，**不加 `E_` 前缀**（`E_*` 目前只用于身份握手类全局错误）。

### 12.4 `pubid` 兼容（易踩坑）

- 入站白名单键只有 `pid/fromPid/targetPid/homePid/friendPid/peerPid/to/byPid/ownerPid/buyerPid/sellerPid/leaderPid/visitorPid/inviterPid/matePid/hostPid`（`mp/pubid.js:PEER_KEYS`）。
- **没有 `toPid`**：邀请目标字段必须叫 `to`（或 `inviterPid`），否则客户端回传的 `publicId` 不会被还原成内部 pid，服务端会当成陌生字符串。
- 出站 `leaderPid` 会自动脱敏为 `publicId`；招募板**不要**额外做手工脱敏，避免双重转换。

---

## 13. 接入点（与 `hall.js` / 路由）

### 13.1 复用 `mod-registry`（见 `docs/achievements-design.md` §11.1）

`server.js` 侧同样只需 3 行：

```js
const mods = require('./mod-registry');                                   // 顶部
hall.recruit = mods.register(require('./recruit').create({                // hall 创建后
  hall: hall, sessions: function () { return sessions; }
}));
if (hallMode && mods.dispatch(session, msg)) return;                      // 大厅 switch 之后
```

`recruit` 模块声明的类型（`handles`）：

```js
['recruitList','recruitPublish','recruitCancel','recruitJoin',
 'recruitInvite','recruitInviteAnswer','recruitRevoke','recruitMine']
```

**不改**任何既有 `case`；同层 `teamInvite/teamAccept/teamLeave/teamKick` 保持原样。

### 13.2 `hall.js` 钩子（3 处钩子 + 1 处抽取）

| 位置 | 插入 | 用途 |
|---|---|---|
| `hall.js:2835 accept` | 改为调用新抽出的 `Hall.addMember(team, to.pid)` | 加人逻辑单点，招募板复用 |
| `hall.js:3047 leaveTeam` 末尾 | `if (this.recruit) this.recruit.onTeamChanged(team.id);` | 成员变化 → 满员/空队时同步招募单状态；队长变更时改 `leaderPid` |
| `hall.js:3262`（`tick` 内，`enforceTeamFloors` 之后） | `try { this.recruit.tick(now); } catch (e) {}` | 过期扫描、队长层刷新、终态回收（也可模块内自调度，二选一） |

> 若不想动 `hall.js`，可全部改为「模块内 60s 轮询 + 读时派生」；代价是满员状态最多延迟 60s 才推给客户端。**推荐保留这 3 行**，实时性更好且风险可控。

### 13.3 其他模块

| 模块 | 是否需要改 | 说明 |
|---|---|---|
| `mp/teambattle.js` | 是 | §5.1 的 4 处（SLOT_MAP / clamp / row / col） |
| `mp/arenateam.js` | 是 | §5.1 的 3 处（SLOT_MAP / slice / clamp） |
| `mp/social.js` | 否 | 屏蔽关系只读调用 `isBlocked` |
| `mp/moderation.js` | 否 | 备注文案过滤直接复用现有敏感词函数（若未导出，则模块内自带最小词表） |
| `mp/store.js` | 否 | 不新增 `FILES` 项，模块自算路径 |
| `game/js/mp.js` | 是 | 文案 5 处 + 招募板 UI 入口 |
| `game/js/tbattle.js` | 是 | 站位标签 1 处 |
| `css/*` | 是 | 新增 `p90` 前缀样式（见设计稿 SPEC §7 接入方式） |

### 13.4 与 `/health` 的关系

建议在 `server.js` 的 health 响应里加 1 行：`recruit: LEGACY_ROOMS ? null : hall.recruit.stats()`，`stats()` 返回 `{entries, invites, pending, oldest}`，便于线上观察积压。

---

## 14. 分阶段实施

| 阶段 | 内容 | 可独立验证 |
|---|---|---|
| A | `mod-registry` 复用 + `recruit.js` 骨架（entries/invites/状态派生/审计流水）+ `server.js` 3 行 | `recruitPublish/recruitList/recruitCancel` 可跑 |
| B | 5 人上限：`TEAM_MAX` + `SLOT_MAP` + `slice(0,4)` + `row/col` + 客户端文案 | 5 人组队、5 人回合制战斗、5v5 团队战全部正常 |
| C | 同层加入（`recruitJoin`）+ 职业需求 + 排序/过滤/分页 | 列表可筛选、可加入 |
| D | 跨层邀请状态机 + 跨界符扣费 + 容量预检 + 撤销/过期 | 邀请卡全状态可复现 |
| E | 防刷限流、审计、`/health`、埋点（`recruit_open/publish/join/invite_accept`） | 刷不动、可观测 |

依赖顺序：**B 必须先于 C/D**（人数上限不改，招募板「5 人」永远是假的）；A 可与 B 并行。

---

## 15. 验收标准

### 15.1 服务端（`node mp/test/recruit.test.js`）

1. 发布校验：非队长 `NOT_LEADER`；无队伍 `NO_TEAM`；备注 >24 字截断而非报错；`need` 超过 3 项被截断为 3。
2. 同一队伍重复发布返回 `ALREADY` 且不产生第二条记录。
3. 跨层开启时扣 `scroll:7` ×1；不足返回 `NO_PASS` 且不创建招募单；创建失败时符退回。
4. 列表过滤：模式不同、层差 >3、屏蔽、满员（默认）均不返回。
5. 排序：`needMe` 的队伍排第一；同分按 `remain` 升序。
6. 满员后 `status==='full'`，`recruitJoin` 返回 `FULL`。
7. 跨层邀请：扣符、TTL 30s、撤回、拒绝、过期五种终态各有断言。
8. 接受时容量已满返回 `FLOOR_FULL`，且**队伍成员数不变**（原子性）。
9. 接受成功后：`team.members` 含新成员、`revision+1`、新成员层数等于队长层数。
10. 队长离队后招募单 `leaderPid` 指向新队长；队伍解散后 `status==='closed'`。
11. 被拒绝 3 次后当日再邀请返回 `RATE`。
12. `pubid` 往返：列表里的 `leaderPid` 回传 `recruitInvite{to}` 能被正确还原（不出现「对方已离开」）。
13. 5 人：`expect(teamState.maxSize).toBe(5)`；`SLOT_MAP[5]` 长度为 5 且 `SLOT_POS` 无重复 `(row,col)`。

### 15.2 端到端（客户端 + 设计稿对齐）

1. 招募列表行 5 段信息在 960 宽不换行；备注超长省略不撑破行（SPEC §8）。
2. 满员行整体 62% 透明、按钮「已满员」不可点。
3. 发布表单 5 项必填 + 1 开关；缺项或符不足时主按钮禁用并写明原因。
4. 邀请卡倒计时 ≤10s 转赤色；结束自动变「已失效」；接受后原地转「已加入」。
5. 5 人队伍：槽位区显示 5 格；第 5 人进队后队伍面板立刻出现，且与队长同层。
6. 390×844 下：招募行改三列网格，操作按钮热区 ≥44；发布弹窗宽度 342，按钮纵向堆叠主按钮在下。
7. 「开始爬塔」未满员禁用并显示「还缺 N 人」；满员转金并闪烁 600ms。

### 15.3 回归（必须一起跑）

- `node mp/test/p85-arena.test.js`（团队战 4 人假设）
- `node mp/test/arena-team.test.js`（`slice(0,4)` 改动影响）
- `node mp/test/p90-regression.test.js`（大厅整体）
- `node mp/test/daily.test.js`（组队埋点 `daily.onTeam` 仍需触发）

---

## 16. 风险与待确认

| 风险 | 等级 | 措施 |
|---|---|---|
| 5 人改动遗漏 `arenateam.js:104 slice(0,4)` → 第 5 人静默消失 | 高 | 单测断言 `built.length===5`；UI 槽位与服务端成员数一致性校验 |
| 5 人后排 `col` 冲突 → 救援/保护距离判定漂移 | 高 | 统一 `SLOT_POS`，并回归 `slotDistance` 的 5 人矩阵 |
| 跨层入队与 `enforceTeamFloors` 竞争 | 中 | 入队与换层在同一同步调用栈内完成；容量预检；失败即回滚成员 |
| 招募单引用已解散队伍 | 中 | 只存 `teamId` 且读时派生；`leaveTeam` 钩子即时关闭 |
| 队长 25s 离线移交与设计稿「5 分钟」不一致 | 中 | 按现有实现；如需 5 分钟，改 `QM_OFFLINE_GRACE_MS` 全局配置并单独回归大厅 |
| 跨界符经济被刷（小号互相拉） | 中 | 每日跨层邀请上限 10；拒绝冷却；`scroll:7` 不drop 绑定 |
| 招募板重启清空导致玩家困惑 | 低 | 客户端空态文案「大厅已重置，请重新发布」；与队伍重置语义一致 |
| 设计稿职业图标与实际四角色不符 | 低 | 用 `hero_*` 头像映射；`any` 保留 |

**待确认（需产品拍板）**

1. 跨界符消耗：发布 1 次 vs 发布 + 每次邀请各 1（本文建议后者）。
2. 是否开放「公开加入」以外的「申请制」（队长审批）。本期只做公开加入 + 跨层邀请，不做审批队列。
3. 队伍无操作自动解散（设计稿 30 分钟）是否要落地。本期不做，理由是现有大厅没有该机制，贸然加入会与掉线移交冲突。
4. 招募单是否允许「目标层 ≠ 队长层」（本文允许，落点仍为队长层）。若不允许，发布时校验队长必须在该层。
5. 5 人上限是否同步放开「竞技场团队战 5v5」。本文默认放开（否则第 5 人无法参战），需与竞技平衡一起验证。
