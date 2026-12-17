# 千层魔塔 · 同层联机实现规格（v1.0）

- 日期：2026-12-17
- 状态：实现规格（可直接拆分给前端/全栈）
- 前置：首个联机版本确定为 **同层一起探索、打怪、上楼**，不是只做 BOSS 房。
- 边界：本文只做设计，不改代码、不改数据、不部署；所有 JSON/配置均为规格示例。
- 关联文档：`docs/online-coop-design.md`（角色、立绘、每层层主、美术与长期架构）。本文替代该文档中“首版只做 BOSS 房”的相关描述。
- **更新（2026-12-17）**：联机方向已调整为“全局大厅 + 楼层频道 + 共享世界 + 交易 + 回合制组队”。本文的房间制内容作为 Phase 1 基线与迁移参考；新实现以 `docs/online-coop-v2-spec.md` 为准。

---

## 0. 结论摘要

1. **权威模型选服务端权威**：房间、楼层、怪物、宝箱、门、楼梯、玩家位置、战斗结算、掉落、进度全部由 Node 服务端决定；客户端只负责输入、预测、动画与 UI。房主权威在联机经济与防作弊上不可接受。
2. **服务器形态**：单个 Node 进程，只监听 `127.0.0.1:18082`，路径 `/ws`；Nginx 负责 TLS 与 `/ws` 反代。**不使用 Redis、不使用数据库、不连接服务器上现有任何服务**；房间状态在内存，个人档案与房间快照写本地 JSON 文件，单进程运行。
3. **房间**：4 位房间码，2–4 人；创建/加入/准备/开始；同一房间同一层，楼层实例由 `roomId + floor + contentVersion` 生成种子，服务端与客户端生成同一布局并校验 `layoutHash`。
4. **共享内容**：普通怪、区域之主、层主、宝箱、门、楼梯是房间共享实体；怪物 HP 与击杀归属由服务端维护；钥匙/石板/遗物是个人任务物品，按参与者各发一份；装备走个人 roll 或队伍 roll。
5. **同步**：服务端 10Hz tick；玩家位置 10Hz 快照，客户端 100ms 插值 + 本地预测；移动用“目标格/单步”意图，服务端算路与校验，不信任客户端坐标；战斗攻击/受击/死亡用事件 + 10Hz 快照。
6. **断线重连**：120 秒宽限，离线角色留在场上，战斗中由服务端 AI 普攻；重连下发全量快照；超时踢出；房主（队长）30 秒未回自动迁移；服务器重启从房间快照恢复。
7. **存档分离**：个人档案（角色、层数、装备、天赋、货币、任务）由服务端按玩家存 JSON；房间进度（当前层、种子、怪物/宝箱/门状态）只在房间内，不写回个人档案；多人掉落先写个人档案再通知客户端，`grantId` 幂等。
8. **落地顺序**：Phase 1 双人同层跑通（探索/共享怪/宝箱/楼梯）→ Phase 2 四人（战斗加入、分配、4 人战斗 UI）→ Phase 3 断线重连/超时/房主迁移/崩溃恢复 → Phase 4 压测与加固。

---

## 1. 权威模型与部署边界

### 1.1 服务端权威 vs 房主权威

| 维度 | 服务端权威 | 房主权威（Host） | 结论 |
|---|---|---|---|
| 作弊难度 | 高：所有结果在服务端算 | 低：房主改内存/改包即可 | 服务端胜 |
| 状态一致性 | 单一真源 | 房主与客机易分叉 | 服务端胜 |
| 断线恢复 | 服务端快照可恢复 | 房主掉线即丢状态 | 服务端胜 |
| 房主迁移 | 只迁移“队长”社交角色 | 需要迁移完整世界状态 | 服务端胜 |
| 延迟 | 多一次 RTT；可用预测缓解 | 房主本地低，客机仍要 RTT | 服务端可接受 |
| 成本 | 需要 Node 进程与存储 | 几乎为零 | 房主便宜 |
| 适合现有游戏 | 网格移动 + 自动战斗，服务端模拟很轻 | 需要把整套 Canvas 逻辑搬进浏览器主机，且不可信 | 服务端更适合 |

**选型：服务端权威。**

- 共享状态：房间、楼层、怪物 HP/状态、宝箱/门/楼梯、玩家位置/HP/战斗状态、战斗伤害、掉落、个人进度写入。
- 客户端只负责：键鼠/触摸输入、本地移动预测、相机、动画、音效、UI 展示。
- 队长（房主）只拥有社交权限：邀请、踢人、开始、发起楼梯；**没有世界状态修改权**。
- 客户端上报的 `hp/atk/loot/position` 一律不作为真值；服务端从个人档案重算属性。

### 1.2 延迟处理

现有游戏是网格寻路 + 自动战斗，不需要 FPS 级同步：

- 服务端 tick：10Hz（100ms）。
- 玩家状态快照：10Hz。
- 客户端远程玩家插值：100ms 缓冲。
- 本地玩家：立即沿路径预测，服务端位置偏差 >24px（0.2 格）时平滑纠正。
- 战斗：服务端结算，客户端播放事件；不做伤害预测，避免回滚。
- 交互/战斗输入：客户端立即播放预备动画，服务端确认后出伤害数字。

### 1.3 服务器边界（硬约束）

- 只运行一个 Node 进程，监听 `127.0.0.1:18082`。
- 该进程只做 WebSocket 服务与同端口的最小 `healthz`；不跑其他业务、不挂静态站、不接数据库。
- 只暴露 WebSocket 路径 `/ws`；Nginx 反代并终止 TLS。
- **不使用 Redis**，不连接服务器上现有 Redis、消息队列、数据库或其他服务。
- 单进程内存状态；不做 Node cluster、不做多实例。
- 持久化只用本地文件：
  - `server/storage/profiles/<playerId>.json`
  - `server/storage/rooms/<roomId>.json`
  - `server/storage/ledger.jsonl`
- 文件目录在应用自己的目录下；不写系统目录，不改其他服务配置。
- Nginx 只新增/修改 `/ws` 的 location；不动现有站点与其他反代。
- 服务端校验 `Origin` 白名单（生产静态站域名 + 本地开发地址），拒绝陌生来源；WebSocket 不依赖 CORS。
- 同一 IP 的并发连接数与每秒消息数限流；超限断开，不拖垮进程。

### 1.4 Nginx 反代示例

```nginx
# 只新增这一段；不要改现有 server 的其他 location
location = /ws {
    proxy_pass http://127.0.0.1:18082;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
    client_max_body_size 64k;
}
```

要求：

- 客户端统一连 `wss://<当前域名>/ws`；本地开发连 `ws://127.0.0.1:18082/ws`。
- Nginx 必须支持 Upgrade；`proxy_read_timeout` 要大于心跳间隔。
- 服务端只信任来自 127.0.0.1 的连接；用 `X-Forwarded-For` 仅做日志/限流，不作为身份。
- 可选：`limit_conn`/`limit_req` 防暴力连接；不要影响现有站点。

### 1.5 进程管理

- 使用 systemd 或 PM2，**单实例**。
- 环境变量：
  - `HOST=127.0.0.1`
  - `PORT=18082`
  - `WS_PATH=/ws`
  - `CONTENT_VERSION=2026.12.1`
  - `PROFILE_DIR=./storage/profiles`
  - `ROOM_DIR=./storage/rooms`
  - `LEDGER_FILE=./storage/ledger.jsonl`
  - `SESSION_SECRET=<随机 32 字节>`
- 启动时检查目录、端口、内容版本；失败快速退出。
- 启动时获取 `storage/server.lock`（写入 PID）；若已有存活进程则拒绝启动，防止两个进程同时写档案。
- 优雅关闭：停止接收新连接，保存所有房间快照，关闭文件句柄。
- 日志：JSON Lines 到 `storage/logs/server.log`，按天滚动；不记录玩家密钥。
- 健康检查：`GET http://127.0.0.1:18082/healthz`，只返回 `{ok,rooms,players,uptime}`，不对外暴露。

### 1.6 为什么不用现有 Redis

- 需求明确“不碰服务器上现有 Redis 和其他服务”。
- 2–4 人小房间、单进程、内存状态足够；Redis 会引入额外故障面与权限风险。
- 单进程的限制是“不能水平扩容”；首版接受。若未来要扩容，另立项目评估，不复用现有 Redis。

---

## 2. 房间与楼层

### 2.1 房间生命周期

```text
LOBBY（创建/加入/准备）
  → STARTING（校验/载入档案/生成楼层）
  → FLOOR（探索/战斗/宝箱/楼梯）
  → SETTLEMENT（战斗或楼层结算，可选）
  → FLOOR（下一层）
  → CLOSED（解散/全员离开/超时）
```

- 房间码：4 位，字符集 `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`（去掉 I/O/0/1），大小写不敏感。
- 房间容量：2–4；创建者为队长。
- 房间码在所有活跃房间中唯一；冲突重试 10 次，仍冲突返回 `SERVER_BUSY`。
- 空房间保留 10 分钟供重连；超时关闭；房间码 TTL 30 分钟。
- 加入限制：**首版只允许在 LOBBY 加入**；FLOOR 阶段只允许原成员用 `resumeToken` 重连，避免中途加入的状态同步复杂度。Phase 2 可评估“允许中途加入”，但需要额外的快照/加入窗口设计。
- 同一 IP 每分钟加入尝试 ≤10 次，防止房间码被暴力枚举。
- 队长权限：邀请/踢人/开始/发起楼梯/切换楼梯策略；不拥有世界状态。

### 2.2 创建/加入/开始

1. 客户端 `hello`，服务端校验 `playerId + playerSecret`，加载个人档案。
2. `room.create {floor, stairsPolicy}`：
   - 校验 `floor` 在 1–100，且 `profile.maxFloor >= floor`。
   - 创建房间，生成房间码，队长入座。
3. 其他玩家 `room.join {code}`：
   - 校验房间存在、LOBBY、未满、`maxFloor >= room.floor`。
   - 加入成员列表；广播 `room.member`。
4. 全员 `room.ready {ready:true}`；队长 `room.start`。
5. 服务端校验 **至少 2 人**（单人请走离线单机），重新加载/校验所有成员档案（角色、装备、天赋、版本）。
   - 生成 `floorSeed` 与 `FloorState`。
   - 广播 `room.started` + `floor.state`。
   - 所有玩家在楼层出生点/下行楼梯口出生；3 秒倒计时后可移动。

**同层玩家列表字段**（`room.state.members[]`，客户端只读）：

`playerId`、`name`、`charId`、`appearance`、`hp/hpMax`、`state`、`online`、`leader`、`ready`、`joinedAt`。

- 客户端按 `joinedAt` 排序，队长标记、离线标记、战斗中标记单独展示。
- 只有服务端能修改成员列表；客户端不能直接改 `leader/ready/online`。

**握手时序**

```text
A: hello ─────────────▶ 服务端：校验/建档
A: room.create ───────▶ 服务端：生成房间码
A: ◀── room.state ──── 服务端
B: hello ─────────────▶ 服务端
B: room.join(code) ───▶ 服务端：校验/加入
A/B: ◀── room.state ── 服务端
A/B: room.ready ──────▶ 服务端
A: room.start ────────▶ 服务端：载入档案/生成楼层
A/B: ◀── room.started + floor.state ── 服务端
```

**校验失败码**：`ROOM_NOT_FOUND`、`ROOM_FULL`、`ROOM_IN_PROGRESS`、`FLOOR_LOCKED`、`NOT_READY`、`NOT_LEADER`、`VERSION_MISMATCH`。

### 2.3 楼层实例与种子

**种子**

```text
floorSeed = fnv1a32(`${roomId}:${floor}:${CONTENT_VERSION}`)
layoutHash = fnv1a32(tiles + "|" + entitySpawnList)
```

- 同一房间、同一层、同一内容版本 → 同一 `floorSeed` / `layoutHash`。
- 服务端生成 `FloorState`，客户端用 `floorSeed` 重建布局；若 `layoutHash` 不一致，客户端请求 `floor.layout` 全量。
- 种子用于：怪物组合、怪物初始朝向/巡逻点、宝箱内容、装饰变化；**v1 的瓦片布局仍来自 `data/floors.json` 的手工模板**，不做全程序化地图，避免 100 层手工关卡被破坏。
- 未来若要做全程序化楼层，保留 `layoutMode:'procedural'`，但不在本版范围。

**FloorState 设计**

```json
{
  "roomId": "room_xxx",
  "floor": 10,
  "seed": 1837465921,
  "layoutHash": 99887766,
  "contentVersion": "2026.12.1",
  "layoutMode": "authored",
  "spawn": {"x": 1, "y": 2},
  "stairs": {"x": 7, "y": 12, "state": "locked"},
  "cleared": false,
  "entities": {
    "10:3": {
      "entityId": "10:3",
      "kind": "monster",
      "tplId": "mon_n047",
      "name": "偷闲枭妖",
      "x": 5,
      "y": 5,
      "tier": 0,
      "hp": 830,
      "hpMax": 830,
      "state": "idle",
      "encounterId": null,
      "damage": {},
      "killerId": null,
      "optional": false
    },
    "10:chest:2": {
      "entityId": "10:chest:2",
      "kind": "chest",
      "x": 6,
      "y": 4,
      "level": 10,
      "opened": false,
      "openedBy": null
    },
    "10:door:1": {
      "entityId": "10:door:1",
      "kind": "door",
      "x": 3,
      "y": 8,
      "keyTier": 2,
      "open": false
    }
  }
}
```

**实体 ID 规则**

- 手工实体：`<floor>:<原 eid>`，例如 `10:3`。
- 种子生成实体：`<floor>:g:<index>`，例如 `10:g:0`。
- 宝箱/门/楼梯：`<floor>:chest:<eid>`、`<floor>:door:<eid>`。
- 同一层内唯一；跨层可重复前缀，但服务端以房间+层为作用域。

**生成步骤（服务端执行，客户端可复算校验）**

1. 读取 `data/floors.json` 第 N 层模板，克隆瓦片与手工实体。
2. 用 `mulberry32(floorSeed)` 初始化 PRNG；禁止使用 `Math.random()`。
3. 按主题怪物池抽取 2–4 组“种子变体”：替换/追加普通怪，位置从可走空格中选取；不遮挡楼梯、门、宝箱。
4. 按种子决定宝箱内容档位、门钥匙档位、怪物初始朝向/巡逻点（v1 怪物不巡逻，只保留字段）。
5. 生成实体 ID、HP/攻击/防御（共享 `stats.js` 公式）、宝箱/门状态。
6. 计算 `layoutHash`，写入 `FloorState`；服务端广播 `floor.state`。
7. 客户端用同一 `floorSeed` 复算布局，比对 `layoutHash`；不一致时请求 `floor.layout` 全量。

> v1 不替换手工瓦片，只做“模板 + 种子变体”。这样 100 层手工关卡不会被程序化生成破坏，同时保证同房间同层完全一致。

**楼层共享/个人边界**

| 内容 | 共享 | 个人 | 说明 |
|---|---|---|---|
| 瓦片、楼梯位置 | ✅ | — | 同种子同布局 |
| 普通怪、精英、区域之主、层主 | ✅ | — | 共享 HP、共享击杀 |
| 宝箱、门 | ✅ | — | 共享开关状态 |
| 装备掉落 | — | ✅ | 个人 roll / 队伍 roll |
| 金币 | 部分共享 | ✅ | 均分 + 贡献加成 |
| 钥匙 | — | ✅ | 每个参与者各一份 |
| 石板/遗物 | — | ✅ | 每个参与者各一份，避免卡进度 |
| 楼层清空标记 | ✅ | — | 房间内共享 |
| 个人层数/最大层 | — | ✅ | 个人档案 |

### 2.4 怪物共享血量与击杀归属

- 服务端是怪物 HP 的唯一真源；客户端不计算怪物掉血。
- 玩家接触怪物/点击怪物 → `interact {entityId, action:'attack'}`：
  - `idle`：创建 encounter，发起者自动加入。
  - `engaged`：若 encounter 仍可加入且未满 4 人，加入；否则提示“战斗中”。
  - `dead`：无操作。
- 普通怪：发起后 5 秒加入窗口；同层队友都可加入，8 格内给强提示；已在其他 encounter 的玩家不可加入。
- 区域之主/层主：房间内所有在线且在同层的玩家自动加入（强制团队战），避免有人在外面清小怪。
- 怪物 HP 不因加入/退出重置；击杀由服务端结算。
- 击杀归属：
  - `killerId`：最后一击。
  - `participants`：造成 ≥5% 总伤害或治疗 ≥5% 总伤害的玩家。
  - 击杀奖励：参与者都有；killer 额外 1 次个人 roll。
- 所有参与者离开且怪物未死：5 秒后怪物回满血并恢复 `idle`，防止“打一半跑掉重置刷”。
- 怪物死亡：`entity.remove` 广播；`cleared` 重新计算；宝箱/门不受影响。
- 层主 `optional:true` 不计入 `cleared`；区域之主计入。

**人数缩放（相对单人基准）**

共享怪物是“一份怪、全队打”，必须随房间人数上调，否则 4 人会把怪瞬间融化：

| 房间人数 | 普通怪 HP | 普通怪 ATK | BOSS HP | BOSS ATK | BOSS 机制数 |
|---:|---:|---:|---:|---:|---:|
| 1（仅调试/单机） | 1.00 | 1.00 | 1.00 | 1.00 | 1 |
| 2 | 1.50 | 1.08 | 1.65 | 1.10 | 2 |
| 3 | 2.00 | 1.15 | 2.30 | 1.18 | 3 |
| 4 | 2.50 | 1.20 | 2.95 | 1.25 | 4 |

- 缩放以 **房间开始时的在线人数** 为准，写入 `FloorState.scaleFor`；中途掉线/退出不重算，防止“退一人降难度”。
- 普通怪只温和上调攻击，压力主要来自数量与机制；BOSS 机制数 = 人数（锁链/祭坛按人分配）。
- 单人不在联机房间内玩；上表 1 人列仅用于调试和单人兼容测试。

### 2.5 宝箱、掉落、钥匙、石板归属

| 来源 | 金币 | 装备 | 钥匙 | 石板/遗物 | 说明 |
|---|---|---|---|---|---|
| 普通怪 | 全队均分 70%，30% 按贡献 | 每个参与者个人 roll | 每个参与者各 1 | 不产 | 无地面拾取，自动入包 |
| 精英/区域之主/层主 | 全队均分 + 贡献 | 个人 roll + 保底 | 参与者各 1 | 首通参与者各 1 | 层主孤行档奖励较低 |
| 宝箱 | 全队均分，开启者 +10% | **队伍 roll**：1 件，参与者掷点最高者得；未掷点自动贪婪 | 每个参与者各 1 | 按宝箱配置，参与者各 1 | 宝箱只能开一次 |
| 石板/遗物台 | — | — | — | 每个参与者各 1 | 台座共享消耗，个人各得一份 |
| 门 | — | — | 开启者消耗 1 把，门对全队永久打开 | — | 其他人无钥匙也可通过 |

**为什么钥匙/石板按人各一份**

- 如果只有一把钥匙/一块石板，先拿的人会卡住其他人的主线进度；按人各一份最稳。
- 门是共享状态：一个人用钥匙打开，全队通过；不会出现“每个人都要开一次门”的重复消耗。
- 石板/遗物台是共享消耗：第一个人拿走后台座消失，但每个参与者都收到个人副本；已拥有者转换为金币。

**装备分配**

- 普通怪：个人 roll，互不影响；每人独立掉落，避免抢装备。
- 宝箱：队伍 roll，一件装备，所有在线参与者可掷点；30 秒未掷点自动贪婪；点数相同按加入房间顺序；全员放弃则分解为金币均分。
- 队长不能单独分配；不做队长分配，避免纠纷。
- 掉落先写个人档案，再发 `loot.grant`；断线/满包进邮件。

**幂等键**

```text
grantId = `${roomId}:${sourceEntityId}:${playerId}:${slot}`
```

- 同一 `grantId` 只发一次；个人档案保存最近 1000 个 `grantId`。
- 服务端 `ledger.jsonl` 追加记录，供审计与客服找回。
- 客户端按 `grantId` 去重，重复消息只提示一次。

### 2.6 楼梯通行规则

房间级策略 `stairsPolicy`：

- `leader`（默认）：队长发起，所有在线成员在楼梯 2 格内，3 秒倒计时；任何成员可取消；离线成员不阻塞。
- `unanimous`：队长发起，所有在线成员 15 秒内投票同意；离线成员视为弃权；任一人反对则取消。

通行前置：

1. `room.cleared === true`：所有 `optional:false` 的怪物死亡；层主可选，不阻塞；区域之主必须死。
2. 没有进行中的 encounter。
3. 所有在线成员在楼梯 2 格内（队长策略）或已完成投票（全票策略）。
4. 楼梯未被锁定（第 100 层最终 BOSS/剧情锁按现有规则）。

成功后：

- `floor += 1`；生成新 `floorSeed`；广播 `floor.change`。
- 在线成员传送到新层出生点；离线成员记录 `pendingFloor`，重连后直接进新层。
- 个人 `maxFloor = max(maxFloor, 新层)`；个人 `floor` 不因组队降低；房间 `cleared` 重置。
- 若有人未准备好/在战斗，队长收到 `STAIRS_BLOCKED` 与原因列表。

### 2.7 房间进度与个人进度分离

| 数据 | 归属 | 生命周期 | 示例 |
|---|---|---|---|
| 房间当前层、种子、怪物/宝箱/门/楼梯 | 房间 | 房间关闭即丢弃 | 第 10 层、seed=1837… |
| 房间清空标记 | 房间 | 换层重置 | 本层怪全清 |
| 个人层数/最大层 | 个人档案 | 持久 | floor=10, maxFloor=23 |
| 个人装备/背包/天赋/货币 | 个人档案 | 持久 | 装备 uid、金币 |
| 个人任务物品（钥匙/石板/遗物） | 个人档案 | 持久 | 每人各一份 |
| 多人掉落 | 个人档案 + 账本 | 持久 | grantId |

- 房间进度**不写回**个人 `cleared` 字段，避免“组队清层”覆盖单机进度。
- 上楼时只更新个人 `maxFloor`（取最大值）；个人 `floor` 是单机续关层，**不因加入低层房间而降低**。
- 离开房间时可选“把单机续关层同步到当前房间层”，默认不自动覆盖，避免低层组队把个人进度拉回。
- 房间关闭后，个人已获得的掉落/层数保留；未领取的邮件保留。

---

## 3. 玩家同步

### 3.1 玩家状态模型

```json
{
  "playerId": "p_xxx",
  "name": "旅人-7F3A",
  "charId": "sheng",
  "appearance": {
    "palette": "gold",
    "weapon": "blade",
    "armorTplId": 10,
    "helmetTplId": 12,
    "artSet": "a"
  },
  "x": 360,
  "y": 600,
  "tileX": 3,
  "tileY": 5,
  "dir": "down",
  "hp": 520,
  "hpMax": 780,
  "state": "idle",
  "encounterId": null,
  "online": true,
  "leader": true,
  "ready": true,
  "joinedAt": 1766000000000
}
```

- `state`：`idle` / `walking` / `battle` / `down` / `dead` / `offline`。
- 装备外观只同步摘要（模板 ID/配色/套装），不同步完整属性，避免泄露与带宽浪费。
- 玩家名字 2–12 字符，过滤 HTML/控制字符；重名允许，显示 `名字#后四位`。

### 3.2 移动与寻路同步

现有移动是网格寻路，速度常量 `680 px/s`、格子 `120 px`。不要同步每帧坐标。

**输入**

- 点击移动：`move.to {tx, ty}`。
- 键盘单步：`move.step {dx, dy}`。
- 停止：`move.stop`。

**服务端**

1. 校验目标格在边界内、可走、没有共享怪物占据（怪物格不可走，需交互）。
2. 用共享 A* 算路；路径逐格可走；最多 200 格，超过拒绝。
3. 广播 `player.move {playerId, pathId, path, x, y, dir, speed, t0}`。
4. 服务端按 `680 px/s` 沿路径推进，每 tick 更新 `x/y`。
5. 校验客户端上报的路径/时间与速度偏差 ≤5%；偏差大则 `player.move.correct` 强制回到服务端位置。

**客户端**

- 本地玩家：收到 `player.move` 后立即沿路径预测；服务端 `player.state` 到达时，若偏差 >24px，平滑纠正（100ms）。
- 远程玩家：缓存最近 10 帧，渲染延迟 100ms 插值；断帧 >500ms 直接吸附。
- 朝向：按路径方向取 4 向；停止时保留最后朝向。
- 玩家之间不碰撞，避免堵路/恶意卡位；怪物格阻挡，接触触发交互。

**频率**

| 消息 | 频率 | 说明 |
|---|---|---|
| `move.to` / `move.step` | 输入时，≤10 次/秒 | 超限丢弃并提示 |
| `player.move` | 每次路径开始/变更 | 含路径与起始时间 |
| `player.state` | 10Hz | 所有玩家位置/HP/状态 |
| `player.stop` | 停止时 | 可选，状态快照也会纠正 |

### 3.3 装备外观摘要

- 进入房间/换装/换角色时，服务端下发 `player.appearance`。
- **房间内换装/换角色只在安全区**（出生点/楼梯口 2 格内，且不在 encounter）允许；服务端重算属性并广播 `player.appearance` + `profile.sync`；战斗中禁止换装，防止临场换装重置 HP/冷却。
- 其他客户端用 `Art.drawHero` 的扩展参数绘制：`charId + palette + weapon + armorTplId + helmetTplId + artSet`。
- 只同步外观，不同步攻击/防御/暴击等数值；战斗数字以服务端事件为准。
- 队友名字、血条、角色图标、战斗/离线状态显示在头顶；按 y 排序遮挡。

### 3.4 战斗同步

**战斗形态**

- 探索在共享地图；战斗进入共享战斗层（沿用现有 `BattleScreen` 的 Canvas 演出），不是地图上实时砍怪。
- 普通怪：发起者 + 5 秒内自愿加入的队友（最多 4 人）。
- 区域之主/层主：同层在线玩家自动加入。
- 非参战玩家留在地图，可继续探索；被 engagement 的怪物在地图上显示“战斗中”，不可重复发起。

**为什么 v1 不做地图实时砍怪**

- 现有战斗是独立 Canvas + 自动攻击 + 独立结算；改成地图实时需要重写攻击、碰撞、相机、伤害飘字、死亡与掉落，并重新做同步。
- 共享战斗层可以复用现有演出与数值，Phase 1 风险最低；地图实时战斗作为后续可选，不阻塞同层联机。
- 玩家在战斗层里仍然是“同屏”的：4 个英雄、共享怪物血条、共享倒地/复活，符合“一起打怪”的核心体验。

**服务端结算**

- 玩家属性从个人档案重算：角色乘区 → 装备 → 天赋 → 套装。
- 攻速：`attackInterval = 6.2 / spd` 秒；服务端按 tick 累积，不信任客户端时间。
- 伤害公式沿用现有 `rollHit`：攻击随机 − 防御随机，暴击 ×2，幸运判定。
- RNG：`mulberry32(encounterSeed + tick + playerId)`；服务端记录种子与动作序列，可回放。
- 技能/药水：服务端校验冷却、背包、目标；成功后广播事件并扣减。
- 怪物 HP 只在服务端变化；客户端收到 `battle.event` 播放伤害数字，收到 `encounter.state` 修正血条。

**事件**

| 事件 | 字段 | 说明 |
|---|---|---|
| `attack` | sourceId, targetId, anim | 出手 |
| `hit` | targetId, value, crit, luck | 伤害/暴击/幸运 |
| `heal` | targetId, value, sourceId | 治疗 |
| `skill` | sourceId, skillId, targets[] | 技能 |
| `down` | playerId, downUntil | 倒地 |
| `revive` | playerId, hp | 复活 |
| `death` | playerId | 出局 |
| `monster.dead` | entityId, killerId | 怪物死亡 |
| `wipe` | encounterId | 团灭 |

**战斗层 UI（4 人）**

- 怪物居中；4 个英雄分列左右（左侧 2、右侧 2），按加入顺序排位。
- 顶部：怪物血条 + 阶段；两侧：每个英雄的名字、角色图标、HP 条、倒地/复活按钮。
- 底部：普攻自动，技能/药水按钮；冷却由服务端快照修正。
- 伤害数字/暴击/治疗只由 `battle.event` 触发；客户端不自行计算。
- 队友倒地时头像变灰，点击头像开始 3 秒复活引导；已复活过的显示“已归塔”。

**倒地/死亡**

- 玩家 HP=0 → `down`，持续 20 秒；队友点击头像引导 3 秒复活，复活 35% HP。
- 每人每场最多被复活 1 次；治疗角色技能可额外复活 1 次。
- 全员倒地/出局 → `wipe`；参战玩家回到本层出生点，HP=1；怪物回满血；不爆装备，只扣少量金币。
- 死亡玩家在队伍胜利时仍可获得参与奖励（按贡献）；失败无掉落。
- 断线玩家由服务端 AI 普攻，不能放技能/吃药；奖励进邮件。

### 3.5 战斗入场、加入与退出

- `encounter.start` 广播给房间；参战客户端切到战斗层，非参战玩家看到地图提示。
- 加入窗口 5 秒；窗口结束后仍可加入，直到怪物死亡或 4 人满。
- 参战玩家不能主动离开战斗；断线/退出按 3.6。
- 战斗结束：`battle.result` + `loot.grant`；参战客户端回地图，位置保持在怪物旁；怪物尸体消失。
- 非参战玩家不受战斗影响，可继续走/开箱/等队友。

---

## 4. 断线重连

### 4.1 会话与宽限

- `hello` 返回 `resumeToken`（HMAC 签名，含 `playerId + roomId + exp`，有效期 10 分钟）。
- WebSocket 断开后：
  - 0–120 秒：`offline` 状态；角色留在原地；战斗内由 AI 普攻；地图上显示离线图标。
  - 120 秒：移出房间；角色消失；若在战斗中，从 encounter 移除；若队长，触发迁移。
- 心跳：客户端 5 秒 `ping`；服务端 15 秒无消息标记可疑，30 秒标记离线，120 秒踢出。
- 重连：`hello {playerId, playerSecret, resumeToken}` → `room.rejoin {code}` → 服务端校验 token 与房间 → 下发全量快照。

### 4.2 快照恢复

服务端下发：

1. `room.state`：房间、楼层、种子、策略、成员、队长。
2. `floor.state`：实体（怪物 HP/状态、宝箱、门、楼梯）、`cleared`。
3. `player.state`：所有玩家位置/HP/状态/外观。
4. `encounter.state`（若在战斗中）：怪物 HP、参战者、阶段、冷却。
5. 最近 20 条 `battle.event`：用于战斗层恢复动画上下文。

客户端：

- 清空本地房间态，按快照重建地图/怪物/队友。
- 不重放掉落动画；已领取的 `grantId` 只显示一次。
- 本地玩家位置以服务端为准；不因重连重置技能冷却/HP/仇恨。
- 若快照版本低于本地缓存，仍以服务端为准。

### 4.3 超时踢出与房主迁移

- 队长离线 30 秒：自动转交给最早加入的在线成员；广播 `room.leader`。
- 队长主动退出：立即迁移；若没有其他在线成员，房间保留 10 分钟。
- 成员 120 秒未回：`player.kick`；从成员列表/战斗参与者移除。
- 全员离线：房间保留 10 分钟；期间任何人用 `resumeToken` 可恢复；超时保存快照并关闭。
- 服务器重启：启动时扫描 `storage/rooms/*.json`，恢复未过期房间；客户端重连；若快照超过 10 分钟或版本不兼容，关闭房间并让玩家回大厅。

### 4.4 退出后角色如何处理

| 场景 | 地图角色 | 战斗 | 掉落 | 进度 |
|---|---|---|---|---|
| 主动退出房间 | 立即消失 | 从 encounter 移除；若 solo 则 5 秒后怪物回血 | 未领取的按已结算邮件；未结算无 | 已获得的保留 |
| 断线 0–120s | 留在原地，离线图标 | AI 普攻，不能技能 | 结算时进邮件 | 保留 |
| 断线 >120s | 消失 | 移出 encounter；怪物 HP 保留 | 邮件 | 保留 |
| 队长退出/超时 | 迁移队长 | 同上 | 同上 | 保留 |
| 死亡后退出 | 消失 | 已 death，不再参与 | 胜利时按贡献邮件 | 保留 |

---

## 5. 存档与进度

### 5.1 个人档案

- 每个 `playerId` 一个 JSON 文件：`storage/profiles/<playerId>.json`。
- 服务端唯一真源；客户端只缓存摘要。
- 首次 `hello` 若无档案：创建新档案；可选接收 `legacySave`（现有 localStorage v2/v3）做一次性迁移。
- `legacySave` 仅限 ≤32KB 的小存档；更大的存档必须走下面的分片迁移，避免超过 64KB 消息上限。
- **大存档迁移必须分片**：现有背包可能接近 999 件，单条 64KB 上限可能不够。迁移走 `migrate.begin {migrationId,totalBytes,sha256}` → `migrate.chunk {index,data}`（每片 ≤32KB）→ `migrate.end`；服务端重组、校验哈希、一次性写入档案后标记 `migrated`。重复 `migrationId` 返回原结果，不重复导入。
- 迁移校验：层数 ≤100、天赋 ≤10、强化 ≤10、装备模板 ID 存在、货币/物品数量在合理范围；异常项截断并记录日志，不直接拒绝整份存档。
- 匿名账号风险：`playerId/playerSecret` 存在浏览器本地，清站点数据会丢账号；首版接受，UI 明确提示“清除浏览器数据会丢失进度”。后续可加账号绑定/找回码。
- 字段：

```json
{
  "schemaVersion": 3,
  "playerId": "p_xxx",
  "name": "旅人-7F3A",
  "revision": 12,
  "charId": "sheng",
  "unlockedChars": ["sheng"],
  "charLoadouts": {
    "sheng": {"weapon": "itm_001", "armor": null, "helmet": null, "shoe": null, "necklace": null, "ring": null}
  },
  "talents": {"atk": 2, "def": 1, "hp": 3},
  "progress": {"floor": 10, "maxFloor": 10},
  "currencies": {"gold": 1200, "diamond": 12},
  "inventory": [
    {"uid": "itm_001", "kind": "equip", "tplId": 10, "enh": 2, "stats": {}, "count": 1}
  ],
  "questItems": {"keys": {"1": 2}, "tablets": [1, 2], "relics": [0]},
  "mail": [],
  "processedGrants": ["grant_xxx"],
  "pendingFloor": null,
  "migrated": true,
  "updatedAt": "2026-12-17T10:00:00Z"
}
```

- 写入：临时文件 + `rename` 原子替换；保留一份 `.bak`。
- 使用异步文件写入 + 每玩家写队列；禁止在 10Hz tick 主路径里同步写盘，避免卡顿。
- 每个玩家一个写队列，串行写入，避免并发覆盖。
- 版本迁移：启动时按 `schemaVersion` 升级；迁移前备份。
- `progress.floor` 是单机续关层；组队只更新 `progress.maxFloor`，不把 `floor` 降到房间层。`pendingFloor` 用于断线期间换层，重连后应用一次。

### 5.2 房间状态

- 内存 `Room` 对象；快照文件 `storage/rooms/<roomId>.json`。
- 快照时机：每 30 秒、换层、战斗结束、玩家加入/离开、服务端关闭。
- 快照内容：房间码、层、种子、成员、玩家位置、实体 HP/状态、宝箱/门/楼梯、encounter 摘要、`lastTick`。
- 恢复：服务器重启后加载快照；超过 10 分钟或 `contentVersion` 不一致则关闭。
- 房间快照**不包含**个人完整背包；只含结算所需的掉落引用，个人档案独立持久化。

### 5.3 多人掉落持久化

- 顺序：服务端 roll → 写个人档案（`inventory/mail/currencies`）→ 追加 `ledger.jsonl` → 发 `loot.grant`。
- 如果写档案失败：不发送 `loot.grant`；记录错误；客户端可重试 `loot.claim`。
- 如果发送失败：档案已写，重连后通过 `profile.sync`/邮件看到。
- `grantId` 幂等；重复 claim 返回 `LOOT_DUPLICATE` 或原结果。
- 满包：进邮件，7 天有效；邮件领取也走 `grantId`。
- 账本字段：`grantId, roomId, entityId, playerId, kind, tplId, uid, gold, diamond, ts`。

### 5.4 文件存储与备份

- 目录权限：仅运行用户可读写；不放在静态站点目录。
- 备份：每日复制 `profiles/` 与 `ledger.jsonl` 到备份目录；保留 7 天。
- 磁盘监控：低于 10% 告警；日志单独滚动。
- 不使用 Redis/数据库；单进程下文件写入足够。
- 已知限制：不能多实例、不能跨机；若未来要扩容，另立方案。

---

## 6. 协议消息表

### 6.1 信封与序列

所有消息为 JSON 文本：

```json
{
  "v": 1,
  "type": "move.to",
  "seq": 42,
  "ack": 40,
  "msgId": "uuid-optional",
  "ts": 1766000000000,
  "data": {}
}
```

- `seq`：每个方向单调递增；服务端只接受窗口 `[lastSeq-2, lastSeq+64]`。
- `ack`：已收到的最大序号；用于 RTT 与调试，不用于重传（WebSocket 有序可靠）。
- `msgId`：所有改变状态且可能重试的消息必须带；服务端缓存 256 条/玩家，10 分钟。
- 最大消息 64KB；超过直接断开。
- 未知 `type` 返回 `error {code:'UNKNOWN_TYPE'}`，不断开。
- 版本不匹配返回 `VERSION_MISMATCH` 并关闭。

### 6.2 客户端 → 服务端

> 本节所有消息方向均为 C→S。

| type | data | 频率 | 幂等 | 校验 |
|---|---|---|---|---|
| `hello` | playerId, playerSecret, name, clientVer, contentVer, legacySave? | 连接一次 | 按 playerId | 密钥哈希、版本、档案 |
| `migrate.begin` | migrationId, totalBytes, sha256 | 一次 | migrationId | 无档案/未迁移、大小上限 2MB |
| `migrate.chunk` | migrationId, index, data(≤32KB) | 分片 | migrationId+index | 顺序、总大小、哈希 |
| `migrate.end` | migrationId | 一次 | migrationId | 分片齐全、校验通过 |
| `room.create` | floor, stairsPolicy | 一次 | msgId | 层数 ≤ maxFloor；无现存房间 |
| `room.join` | code | 一次 | msgId | 房间存在/LOBBY/未满/层数 |
| `room.leave` | — | 一次 | — | 成员身份 |
| `room.ready` | ready | 状态变化 | msgId | LOBBY |
| `room.start` | — | 一次 | msgId | 队长、全员准备 |
| `room.policy` | stairsPolicy | 变化 | msgId | 队长 |
| `room.kick` | playerId | 一次 | msgId | 队长、非自己 |
| `move.to` | tx, ty | 点击，≤10/s | 否 | 目标可走、路径 ≤200 格 |
| `move.step` | dx, dy | 按键，≤10/s | 否 | 单格、可走 |
| `move.stop` | — | 停止 | 否 | 成员身份 |
| `interact` | entityId, action | 一次/点击 | msgId | 距离 ≤1.5 格、实体存在 |
| `encounter.join` | encounterId | 一次 | msgId | 同层、未满、窗口内 |
| `battle.input` | encounterId, action, targetId?, skillId? | ≤8/s | 否 | 参战、冷却、背包、目标 |
| `battle.revive` | encounterId, targetId | 一次 | msgId | 目标倒地、未复活过 |
| `stairs.request` | requestId | 一次 | requestId | 队长/全票、清层、无战斗 |
| `stairs.vote` | requestId, yes | 一次 | msgId | 在线成员 |
| `loot.claim` | grantId | 一次 | grantId | 属于自己、未领取 |
| `respawn` | — | 一次 | msgId | 已死亡/团灭 |
| `ping` | t | 5s | 是 | — |

### 6.3 服务端 → 客户端

> 本节所有消息方向均为 S→C。

| type | data | 频率 | 说明 |
|---|---|---|---|
| `hello.ok` | playerId, sessionId, resumeToken, profileSummary, serverTime | 连接一次 | 登录成功 |
| `migrate.result` | migrationId, ok, warnings[] | 一次 | 迁移结果 |
| `error` | code, msg, retryable, refMsgId | 事件 | 错误 |
| `room.state` | roomId, code, floor, seed, policy, leaderId, members[], state | 变化/重连 | 房间快照 |
| `room.member` | action, member | 变化 | 加入/离开/离线/上线 |
| `room.leader` | leaderId | 变化 | 队长迁移 |
| `room.started` | floor, seed, layoutHash, members | 一次 | 开始 |
| `floor.state` | floor, seed, layoutHash, spawn, stairs, entities, cleared | 进层/重连 | 楼层快照 |
| `floor.layout` | tiles, entities | 仅校验失败 | 全量布局兜底 |
| `entity.update` | entityId, hp, hpMax, state, damage?, killerId? | 5Hz/变化 | 怪物/宝箱/门 |
| `entity.remove` | entityId, reason | 事件 | 怪物死亡/宝箱消失 |
| `player.state` | players[] | 10Hz | 位置/HP/状态/外观 |
| `player.move` | playerId, pathId, path, x, y, dir, speed, t0 | 路径开始 | 移动开始 |
| `player.stop` | playerId, x, y | 停止 | 停止 |
| `player.move.correct` | playerId, x, y, pathId | 纠偏 | 服务端纠正 |
| `encounter.start` | encounterId, monsterId, participants, joinDeadline | 事件 | 开战 |
| `encounter.join` | encounterId, playerId | 事件 | 加入 |
| `encounter.state` | encounterId, monsterHp, participants[], phase, cooldowns | 10Hz | 战斗快照 |
| `battle.event` | encounterId, eventId, type, sourceId, targetId, value, crit, luck | 事件 | 战斗演出 |
| `battle.result` | encounterId, win, monsterId, duration, stats | 一次 | 结算 |
| `loot.grant` | grantId, items[], gold, diamond, source | 一次 | 掉落 |
| `stairs.state` | requestId, status, votes, countdown | 变化 | 楼梯 |
| `floor.change` | floor, seed, layoutHash, spawn | 一次 | 换层 |
| `player.kick` | playerId, reason | 事件 | 踢出 |
| `room.closed` | reason | 一次 | 房间关闭 |
| `profile.sync` | revision, progress, currencies, mail | 变化/重连 | 档案同步 |
| `notice` | level, text | 事件 | 提示 |
| `pong` | t, serverTime | 5s | 心跳 |

**S2C 幂等**

- 所有带 `eventId` 的战斗事件、带 `grantId` 的掉落，客户端必须按 ID 去重；重连补发只补最近 20 条事件。
- 快照消息按 `seq` 覆盖，旧快照直接丢弃；不要求逐条 ack。
- `room.state`/`floor.state` 是全量快照，重复收到可安全重建。

### 6.4 状态机

**连接**

```text
CONNECTING → HELLO_SENT → AUTHENTICATED → IN_LOBBY
   → IN_ROOM → IN_FLOOR → IN_ENCOUNTER → IN_FLOOR → ...
   → CLOSED
```

**房间**

```text
LOBBY → STARTING → FLOOR → SETTLEMENT → FLOOR → ... → CLOSED
  ↑                                                      │
  └──────────────── 全员离开/队长解散 ──────────────────┘
```

**玩家**

```text
IDLE ⇄ WALKING
  │        │
  └→ BATTLE → DOWN → DEAD
        │        │
        └→ IDLE  └→ RESPAWN → IDLE
  OFFLINE（断线）→ IDLE（重连） / REMOVED（超时）
```

**Encounter**

```text
CREATED → JOINING（5s）→ ACTIVE → RESOLVING → ENDED
                │             │
                └→ ACTIVE ────┘
```

### 6.5 错误码

| code | 含义 | 客户端处理 |
|---|---|---|
| `AUTH_FAILED` | 身份校验失败 | 清 token，重新登录 |
| `VERSION_MISMATCH` | 客户端/内容版本不匹配 | 提示刷新 |
| `ROOM_NOT_FOUND` | 房间码无效/已关闭 | 回大厅 |
| `ROOM_FULL` | 4 人满 | 提示 |
| `ROOM_IN_PROGRESS` | 已开始，不能中途加入 | 提示等待/重连 |
| `NOT_LEADER` | 非队长 | 提示 |
| `NOT_READY` | 有人未准备 | 提示 |
| `FLOOR_LOCKED` | 个人层数不足 | 提示 |
| `INVALID_MOVE` | 目标不可走/路径过长 | 吸附回服务端位置 |
| `RATE_LIMITED` | 消息过快 | 丢弃并提示 |
| `NOT_IN_ENCOUNTER` | 不在该战斗 | 忽略 |
| `INVALID_ACTION` | 技能/药水/目标非法 | 提示 |
| `COOLDOWN` | 冷却未好 | UI 修正 |
| `LOOT_DUPLICATE` | 重复领取 | 忽略，显示已领取 |
| `STAIRS_BLOCKED` | 条件不满足 | 显示原因列表 |
| `SERVER_BUSY` | 房间码耗尽/过载 | 重试 |
| `INTERNAL` | 服务端错误 | 提示重试，上报 |

---

## 7. 实现拆分

### 7.1 前端新增/修改

**新增**

```text
js/net/
  protocol.js        # 消息常量、信封编解码、版本
  ws-client.js       # 连接、重连、心跳、seq/ack、消息分发
  session.js         # playerId/secret、hello、resumeToken、档案摘要
  room-client.js     # 创建/加入/准备/成员/队长
  floor-client.js    # 种子布局、实体状态、宝箱/门/楼梯
  player-sync.js     # 本地预测、远程插值、纠偏
  battle-client.js   # encounter、战斗快照、事件播放
  loot-client.js     # 掉落/邮件/去重
  ui-room.js         # 房间码、成员列表、准备、楼梯投票
```

**修改**

| 文件 | 改动 |
|---|---|
| `index.html` | 引入 `js/net/*.js`（按现有全局脚本方式） |
| `js/main.js` | 启动时初始化网络；在线/离线模式切换 |
| `js/screens.js` | 标题页“联机入塔”、大厅/房间 UI、错误提示 |
| `js/map.js` | 共享实体、远程玩家、移动意图、交互、楼梯策略、房间清层 |
| `js/battle.js` | 多英雄战斗层、服务端事件驱动、移除本地伤害结算 |
| `js/state.js` | 个人档案 vs 房间状态分离；装备 `uid`；schema v3 |
| `js/art.js` | 角色外观参数、远程玩家绘制、名字/血条 |
| `js/data.js` | 共享常量/公式的加载方式（见 7.3） |

### 7.2 后端新增

```text
server/
  index.js                 # HTTP + WS 启动、优雅关闭、健康检查
  config.js                # 环境变量、路径、版本
  logger.js                # JSON Lines 日志
  ws/gateway.js            # Upgrade、鉴权、限流、路由
  protocol/envelope.js     # 信封、seq/ack、msgId 去重
  protocol/validate.js     # 消息 schema 校验
  rooms/room-manager.js    # 房间码、创建/查找/关闭、TTL
  rooms/room.js            # 房间状态机、成员、准备、开始、楼梯
  floor/floor-generator.js # 种子 + 手工模板 + 变体
  floor/floor-state.js     # 实体 HP/宝箱/门/楼梯/清层
  players/session.js       # 连接会话、resumeToken、宽限
  players/profile-service.js # 档案加载/写入/迁移
  combat/encounter.js      # 开战、加入、阶段、结算
  combat/resolver.js       # 伤害、暴击、仇恨、技能、复活
  loot/loot-service.js     # 个人/队伍 roll、grantId、邮件
  storage/profile-store.js # 原子写、备份、写队列
  storage/room-store.js    # 房间快照、恢复
  storage/ledger.js        # grant 账本
  http/health.js           # 127.0.0.1 健康检查
  test/                    # 测试客户端与脚本
```

### 7.3 共享模块与公式一致性

服务端必须与客户端使用同一套属性/伤害/怪物数值公式，否则会出现“客户端显示能赢、服务端判定失败”。

建议：

```text
shared/
  constants.js    # TILE=120, MOVE_SPEED=680, tick=100ms, 房间上限
  hash.js         # fnv1a32, mulberry32
  pathfinding.js  # A*（从 map.js 抽出）
  stats.js        # PLAYER_BASE, BALANCE, 属性重算
  combat.js       # rollHit、攻速、暴击、幸运
  floor.js        # 种子布局、实体 ID
  schema.js       # 数据版本
```

- 前端现有脚本是全局 `<script>`，后端是 Node。两种落地方式：
  1. 用 esbuild 打一个 `shared.js` 给前端，后端直接 `require`；改动小，推荐。
  2. 暂不引入构建：后端复制公式到 `server/shared/`，但必须加“双端一致性”单元测试，禁止长期分叉。
- 服务端不加载 Canvas/图片；`artKey` 只作为外观字段透传。

### 7.4 依赖顺序

1. `shared/` 常量、哈希、A*、属性、伤害 + 单元测试。
2. 服务端启动、WS 网关、`hello`、档案存储。
3. 房间管理、创建/加入/准备/开始。
4. 楼层生成、`floor.state`、实体状态。
5. 前端网络层、会话、大厅/房间 UI。
6. 移动同步、远程玩家插值、本地预测。
7. 共享怪物、encounter、战斗事件、战斗层多人 UI。
8. 宝箱/门/钥匙/石板、掉落、楼梯。
9. 断线重连、快照、超时、队长迁移、房间恢复。
10. 4 人容量、队伍 roll、性能与测试。

### 7.5 Phase 划分与验收

#### Phase 1：双人同层跑通

范围：

- 房间码创建/加入/准备/开始（2 人）。
- 同层种子布局、`layoutHash` 一致。
- 位置/朝向/HP/状态同步，远程插值。
- 共享普通怪 HP、基础战斗、击杀归属。
- 宝箱一次性、钥匙/石板个人各一份、门共享。
- 楼梯队长策略、换层、个人层数更新。
- 个人档案读写（本地 JSON），无 Redis。

验收：

- 两个浏览器（Chrome + Firefox）同机联机，创建/加入成功。
- 两端 `layoutHash` 一致；同一怪物 HP 在两端一致。
- A 打怪，B 能看到伤害/血条；击杀后怪物在两端同时消失。
- 宝箱只能开一次；两端都收到各自的钥匙/石板；门打开后两人都能过。
- 队长发起楼梯，两人都在楼梯旁时换层；有人不在时被拒绝。
- 刷新页面后不要求恢复（Phase 3 才做），但不能影响另一端。
- 服务端 tick p95 <30ms；无重复掉落。

#### Phase 2：四人同层

范围：

- 房间上限 4；成员列表/队长迁移基础。
- 普通怪 5 秒加入窗口；BOSS 自动加入。
- 4 人战斗层 UI、参战者血条、倒地/复活。
- 宝箱队伍 roll；个人掉落；满包邮件。
- 4 人楼梯；全票策略。
- 人数缩放（怪物 HP/攻击/机制按 3.2 的口径）。

验收：

- 4 个浏览器同层，能看到彼此移动/外观/战斗状态。
- 4 人打同一只怪，HP 一致；击杀归属正确；每人都有个人掉落。
- 宝箱 roll 只有一人拿到装备，其他人收到金币/提示；重复点击不重复发。
- 4 人战斗层 60fps；tick p95 <50ms；无丢失参战者。
- 4 人楼梯（队长/全票）都能正确换层。
- 断线暂不恢复，但不能卡死其他人。

#### Phase 3：断线重连与容错

范围：

- 120 秒宽限、离线角色、战斗 AI。
- `room.rejoin` 全量快照恢复。
- 超时踢出、队长迁移、空房间 TTL。
- 服务器重启后的房间快照恢复。
- 重复领取、`grantId`、账本。
- 基础作弊边界校验。

验收：

- 关闭标签页/断网 30s/60s 后重连，位置/HP/战斗状态恢复；不重复发掉落。
- 断网 120s 后踢出；队长迁移 <5s；其他玩家不受影响。
- 服务器 `kill -9` 后重启，10 分钟内房间可恢复；超过 TTL 正常关闭。
- 同一 `grantId` 领取 100 次，只发 1 次；账本有记录。
- 客户端改 HP/攻击/坐标/发送假结算，服务端档案与战斗结果不变。
- Nginx `/ws` 升级、断线重连、心跳正常。

#### Phase 4：加固与上线

- 50 房间 × 4 人压测；内存/文件句柄/日志。
- Nginx 限流、TLS、超时；systemd 重启策略。
- 备份/恢复演练；监控告警；回滚演练。
- 兼容性：Chrome/Edge/Firefox/Safari、iOS/Android 浏览器。

---

## 8. 测试方案

### 8.1 双浏览器真实联机

准备：

- 服务端本机 `127.0.0.1:18082`，Nginx 反代 `/ws`。
- 两个浏览器（Chrome + Firefox）或两个设备；各自清空站点数据，使用不同 `playerId`。
- 打开同一静态站点，A 创建房间，B 输入房间码加入。

用例：

| 编号 | 步骤 | 预期 |
|---|---|---|
| T01 | A 创建房间，B 加入 | 两端成员列表一致，A 为队长 |
| T02 | 两人准备，A 开始 | 两端同层、同 `layoutHash`、同出生点 |
| T03 | A/B 分别移动 | 对方看到平滑移动；无穿墙；朝向正确 |
| T04 | A 点击怪物，B 看到 | 怪物 HP 两端一致；B 可选择加入 |
| T05 | 两人击杀同一怪 | 怪物同时消失；击杀者/参与者奖励正确 |
| T06 | A 开宝箱，B 同时点 | 只开一次；装备 roll 只有一人得；钥匙/石板各一份 |
| T07 | A 用钥匙开门，B 通过 | 门对两人打开；A 消耗 1 把 |
| T08 | 队长发起楼梯，两人在楼梯旁 | 3 秒后换层；个人层数 +1 |
| T09 | B 不在楼梯旁，A 发起 | 拒绝，提示 B 未到 |
| T10 | 全票策略，B 反对 | 取消换层 |

### 8.2 延迟与丢包

- 浏览器 DevTools：Network → 自定义 100/200/300ms，1%/5% 丢包；或测试环境 `tc qdisc` 对 loopback 注入（需要权限，仅测试机）。
- 观察：
  - 本地移动是否预测顺滑；服务端纠偏是否只在小范围。
  - 远程玩家插值是否抖动；断帧 >500ms 是否吸附。
  - 战斗事件是否重复/丢失；HP 是否两端一致。
  - 丢包 5% 下，攻击/技能是否需要重试；WebSocket 本身可靠，应用层不应重复扣血。
- 验收：200ms/5% 丢包下可完成探索、击杀、开箱、换层；无重复伤害/掉落；纠偏不超过 1 格。

### 8.3 重连

| 编号 | 场景 | 预期 |
|---|---|---|
| R01 | 关闭标签页 30s 后重开 | 恢复房间/位置/HP；战斗冷却不重置 |
| R02 | 断网 60s | 同上；队友看到离线图标 |
| R03 | 断网 120s | 被踢出；角色消失；队友可继续 |
| R04 | 队长断线 30s | 队长迁移；房间继续 |
| R05 | 服务器重启 | 房间快照恢复；客户端重连成功 |
| R06 | 重连时战斗已结束 | 奖励邮件/结算不重复；回到地图 |
| R07 | 重连时楼层已换 | 进入当前层，不卡在旧层 |
| R08 | `resumeToken` 过期/伪造 | 拒绝；回大厅 |

### 8.4 重复领取

| 编号 | 场景 | 预期 |
|---|---|---|
| D01 | 双击宝箱 | 只开一次 |
| D02 | 两个客户端同时点同一宝箱 | 服务端串行，只有一次开启 |
| D03 | 重发同一 `msgId` 的 `interact` | 返回缓存结果，不重复 |
| D04 | 同一 `grantId` 领取 100 次 | 只发 1 次；其余 `LOOT_DUPLICATE` |
| D05 | 掉线后重连再领 | 已发的不再发；未发的邮件补发 |
| D06 | 服务器重启后重放账本 | 不重复发 |

### 8.5 作弊边界

| 编号 | 作弊方式 | 预期 |
|---|---|---|
| C01 | 改客户端 HP/攻击/防御 | 服务端重算，战斗结果不变 |
| C02 | 发送“怪物已死/战斗胜利” | 服务端忽略，返回 `INVALID_ACTION` |
| C03 | 瞬移到楼梯/宝箱 | 路径/距离校验失败，纠偏 |
| C04 | 加速移动/连发技能 | 频率/冷却校验，丢弃 |
| C05 | 伪造 `grantId` 领别人的掉落 | 归属校验，拒绝 |
| C06 | 重放 `loot.claim` | `LOOT_DUPLICATE` |
| C07 | 改本地档案后登录 | 服务端以档案文件为准；迁移需校验 |
| C08 | 伪造 `resumeToken` | 签名校验失败 |
| C09 | 刷房间码/暴力加入 | 限流，`RATE_LIMITED` |
| C10 | 修改客户端怪物 HP 显示 | 只影响本地显示，下次快照纠正 |

### 8.6 负载、持久化与 Nginx

- 负载：单进程模拟 50 房间 × 4 人（Node 测试客户端），观察 tick p95、内存、GC、文件句柄；目标 tick p95 <50ms。
- 持久化：随机杀进程，重启；校验档案/账本/房间快照；无重复 grant。
- Nginx：`/ws` 升级、`wss`、心跳 60s 不断、64KB 限制、断线重连。
- 磁盘：写入 10 万条账本后启动/查询性能；日志滚动。
- 回滚：停止 Node、移除 `/ws` location，静态站仍可单机；确认不影响现有服务。

### 8.7 验收矩阵（汇总）

| 能力 | Phase 1 | Phase 2 | Phase 3 |
|---|---|---|---|
| 房间创建/加入/准备 | ✅ | ✅ | ✅ |
| 2 人同层探索 | ✅ | ✅ | ✅ |
| 4 人同层 | — | ✅ | ✅ |
| 共享怪物 HP | ✅ | ✅ | ✅ |
| 共享战斗 | 基础 | 4 人 | 4 人+重连 |
| 宝箱/门/钥匙/石板 | 基础 | 队伍 roll | 幂等/邮件 |
| 楼梯 | 队长 | 队长/全票 | 离线/迁移 |
| 断线重连 | — | — | ✅ |
| 服务器重启恢复 | — | — | ✅ |
| 防作弊边界 | 基础 | 基础 | 完整用例 |
| 压测 | — | 4 人 | 50 房间 |

---

## 9. 风险与不做

### 9.1 主要风险

| 风险 | 影响 | 规避 |
|---|---|---|
| 单进程内存状态 | 进程崩溃丢房间 | 30s 快照 + 10 分钟恢复；个人档案独立 |
| 无 Redis/数据库 | 不能水平扩容 | 首版限制并发；扩容另立项目 |
| 服务端权威战斗改造大 | 前端战斗层需多人化 | Phase 1 先共享普通怪；BOSS/4 人后置 |
| 移动端弱网/后台 | 频繁断线 | 120s 宽限 + 重连 + AI |
| 队伍 roll 纠纷 | 玩家体验 | 服务端 roll + 30s 自动贪婪 + 日志 |
| 文件写入损坏 | 丢档 | 原子写 + `.bak` + 每日备份 + 账本 |
| 房间码被猜 | 陌生人加入 | 4 位随机 + 仅 LOBBY 加入 + 限流 |
| Nginx 配置误改 | 影响现有站点 | 只加 `/ws` location；先在测试 server 验证 |

### 9.2 明确不做

- 不做 Redis/数据库/多进程/多机房间。
- 不做全地图实时物理/自由走位；沿用网格寻路。
- 不做 PvP、交易、公会、拍卖行。
- 不做全程序化 100 层地图；v1 用手工模板 + 种子变体。
- 不做语音/聊天（可后续单独加）。
- 不做客户端反作弊内核；安全边界在服务端。

---

## 10. 附录

### 10.1 关键常量

| 常量 | 值 | 说明 |
|---|---:|---|
| `TILE` | 120 | 现有格子像素 |
| `MOVE_SPEED` | 680 px/s | 现有移动速度 |
| `TICK_MS` | 100 | 服务端逻辑 tick |
| `SNAPSHOT_HZ` | 10 | 玩家/战斗快照 |
| `MAX_PLAYERS` | 4 | 房间上限 |
| `JOIN_WINDOW_MS` | 5000 | 普通怪加入窗口 |
| `INTERACT_RANGE` | 1.5 tile | 交互距离 |
| `JOIN_RADIUS` | 8 tile | 加入提示半径 |
| `GRACE_MS` | 120000 | 断线宽限 |
| `LEADER_MIGRATE_MS` | 30000 | 队长迁移 |
| `EMPTY_ROOM_TTL_MS` | 600000 | 空房保留 10 分钟 |
| `ROOM_CODE_TTL_MS` | 1800000 | 房间码 TTL 30 分钟 |
| `MAX_MSG_BYTES` | 65536 | 单条消息上限 |
| `RATE_MSG_PER_SEC` | 20 | 每玩家消息上限 |
| `RATE_MOVE_PER_SEC` | 10 | 移动输入上限 |
| `RATE_BATTLE_PER_SEC` | 8 | 战斗输入上限 |

### 10.2 房间码生成伪代码

```text
alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
for attempt in 1..10:
  code = 4 random chars from alphabet
  if roomManager.getByCode(code) == null:
    return code
return SERVER_BUSY
```

### 10.3 伤害/属性一致性检查

- 服务端与客户端对同一档案、同一怪物、同一种子，计算结果必须一致。
- 每次发布前跑 `shared` 单元测试 + 双端快照对比：
  - 10 个基准角色/装备组合 × 10 个怪物 = 100 组伤害期望。
  - 差异 >0 即失败。
- 服务端不接受客户端上传的 `damage`、`crit`、`loot`、`hp`。

### 10.4 部署检查清单

- [ ] Node 进程只监听 `127.0.0.1:18082`。
- [ ] Nginx 只新增 `/ws` location，其他站点未变。
- [ ] `wss` 证书有效；`proxy_read_timeout` ≥ 3600s。
- [ ] 未连接 Redis/数据库；未使用现有服务端口。
- [ ] `storage/` 目录权限正确、磁盘充足、日志滚动。
- [ ] 单进程运行；systemd `Restart=always`。
- [ ] 健康检查仅本机可访问。
- [ ] 回滚方案：停服务、移除 `/ws` location，静态单机可用。
- [ ] 备份 `profiles/`、`rooms/`、`ledger.jsonl`。

### 10.5 一句话总结

**同层联机的核心不是“把坐标广播出去”，而是“服务端持有唯一的世界状态，客户端只表达意图”。** 先把 2 人同层的移动、共享怪、宝箱、楼梯跑通，再扩 4 人和重连；这样每一步都能验收，也不会把现有单机玩法拆坏。
