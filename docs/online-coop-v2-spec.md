# 千层魔塔 · 大厅制同层联机与回合制组队规格（v2.0）

- 日期：2026-12-17
- 状态：实现规格，可直接拆分给前端/全栈
- 基线：`docs/online-coop-spec.md` 的 Phase 1（2 人房间制、同层共享、10Hz 移动、服务端权威）
- 变更：取消房间号，改为全局大厅 + 楼层实例；同层共享世界；组队与交易；回合制组队战斗；角色立绘替换盔甲小人。
- 边界：本文只做设计，不改代码、不改数据、不部署；JSON/配置均为规格示例。
- 硬约束：保留单机模式完整可用；联机继续使用单 Node WebSocket、`127.0.0.1:18082`、Nginx 反代 `/ws`、不使用 Redis/数据库。

---

## 0. 结论摘要

1. **大厅制**：所有玩家进入同一个大厅，按楼层选择进入；每层一个共享实例，满员排队、不拆线。同层玩家互相可见；房间号、准备、房主开始全部取消。
2. **共享世界**：同一楼层内怪物、宝箱、掉落、门、楼梯状态全部共享；掉落被捡走对所有人消失；怪物被队伍锁定后其他玩家不能抢。
3. **防刷与防抢**：怪物锁定 + 重置；每玩家每层周期首次击杀才有完整掉落；每日装备上限；宝箱只在楼层重置时刷新；掉落有 30 秒队伍保护期。
4. **组队与交易**：同层点击玩家即可邀请组队、交易、给予；交易用服务端物品唯一 `uid` + 锁定 + 双方确认 + 账本事务，避免复制。
5. **回合制**：一人点怪，全队进入；按战力分前后排；按速度排序逐个玩家行动；怪物阶段轮流攻击每个队员；15 秒超时自动普攻；支持倒地/复活/逃跑/掉线托管。
6. **角色表现**：地图和战斗都不再用盔甲小人，改用所选角色的立绘切图/帧动画；地图增加材质、光影、装饰层；先做 Phase A 视觉升级，可独立发布。
7. **单机保留**：不登录也能玩；单机存档、单机实时战斗、全部原有功能不变；联机是增量模式；视觉升级单机同步生效。
8. **迁移**：保留 `hello`/档案/物品 `uid`/楼层种子/移动同步/重连/存储；废弃 `room.*` 房间消息；`Room` 拆成 `Lobby + FloorInstance + Party`；即时战斗消息改为回合制消息。
9. **社交同期**：世界/队伍/私聊、未读、屏蔽/举报/轻量禁言、敏感词；点击玩家弹资料卡，提供私聊/组队/交易入口；公开字段白名单，聊天纯文本渲染，防 XSS 与存档泄露。

### Phase 1 → v2 变化总表

| 能力 | Phase 1 | v2 | 处理 |
|---|---|---|---|
| 进入方式 | 4 位房间码 | 全局大厅选楼层 | 重写 |
| 房间 | 2 人房间 | 楼层实例（30 人）+ 队伍（4 人） | 替换 |
| 同层可见 | 房间内 2–4 人 | 同层最多 30 人 | 扩展 |
| 怪物 | 共享 HP | 共享 HP + 锁定 + 刷新 | 扩展 |
| 掉落 | 个人/队伍 roll | 地面共享物品 + 保护期 | 重写 |
| 宝箱/门/楼梯 | 房间共享 | 楼层共享 | 沿用并扩展 |
| 战斗 | 即时制 | 回合制组队 | 重写 |
| 组队 | 房间即队伍 | 独立队伍，可跨层跟随 | 重写 |
| 交易 | 无 | 交易/给予 | 新增 |
| 社交 | 无 | 世界/队伍/私聊 + 资料卡 | 新增 |
| 角色表现 | 盔甲小人 | 角色立绘帧动画 | 替换 |
| 单机 | 完整 | 完整，视觉升级 | 保留 |

---

## 1. 大厅与楼层实例

### 1.1 在线状态

玩家连接后进入全局大厅；联机状态枚举：

| 状态 | 含义 | 可见性 |
|---|---|---|
| `lobby` | 在大厅，未进层 | 大厅玩家列表可见 |
| `queued` | 排队等楼层空位 | 大厅可见“排队中” |
| `floor` | 在某个楼层实例 | 同层可见；大厅显示楼层 |
| `battle` | 在回合制战斗中 | 同层显示“战斗中” |
| `trade` | 交易面板中 | 同层显示“交易中” |
| `offline` | 断线宽限期 | 同层保留角色 120 秒 |

- 大厅广播 `lobby.state`：在线总数、各层人数、排队人数；1Hz 或变化时。
- 大厅玩家列表：`playerId/name/charId/status/floor/partyId`；只读。
- 同层玩家列表由 `floor.state` 下发，包含位置、HP、战斗/交易状态、外观摘要。
- 在线状态只由服务端维护；客户端不能自报 `battle/trade`。

### 1.2 楼层实例

楼层不再是一个房间，而是**每层一个共享实例**：

```text
Lobby
  ├─ Floor 10   18/30
  ├─ Floor 11   7/30
  ├─ Floor 12   30/30（满，排队 3）
  └─ ...
```

| 参数 | 值 | 说明 |
|---|---:|---|
| 单层人数上限 | 30 | 含离线宽限角色；首版不拆线 |
| 队伍上限 | 4 | 队伍必须同层 |
| 大厅在线上限 | 200 | 超过返回 `SERVER_FULL` |
| 楼层空闲回收 | 5 分钟 | 该层无在线玩家 |
| 楼层最长寿命 | 4 小时 | 到期前 60 秒广播，随后重置 |
| 玩家空闲回大厅 | 10 分钟 | 无移动/交互/战斗操作 |
| 断线宽限 | 120 秒 | 沿用 Phase 1 |

**楼层实例**

- 玩家 `floor.enter {floor}`：校验 `profile.maxFloor >= floor`；该层未满则直接进入，满则排队。
- 队伍进入：整队原子进入；空位不足以容纳整队时整队排队，不拆队。
- **同层所有玩家互相可见**，不拆线/不分流；人数满时只排队，不生成第二实例。
- 首版每层一个 `instanceId`（由 `floor` 派生，如 `floor:10`）；楼层实例创建时生成 `floorSeed`，所有玩家共享同一世界。
- 如果未来单层人数需求超过 30，再评估分线；本版不做，避免“同层却看不到彼此”。

**楼层实例数据结构**

```json
{
  "instanceId": "floor:10",
  "floor": 10,
  "seed": 1837465921,
  "layoutHash": 99887766,
  "contentVersion": "2026.12.1",
  "cycleId": 3,
  "state": "active",
  "createdAt": 1766000000000,
  "emptySince": null,
  "players": ["p1", "p2"],
  "entities": {},
  "worldItems": {},
  "cleared": false,
  "stairsUnlocked": false,
  "maxPlayers": 30
}
```

### 1.3 进入、退出、跨层

| 操作 | 规则 |
|---|---|
| 大厅选层 | `floor.enter`；任意 `floor <= maxFloor`；未满直接进入，满则排队 |
| 返回大厅 | `floor.leave`；非战斗/交易；角色从楼层实例移除 |
| 上楼 | 本层 `stairsUnlocked` 后，队伍在楼梯旁由队长使用；队伍整体进入下一层 |
| 下层 | 首版不做“下楼”；回大厅重新选层 |
| 队伍跨层 | 队长选层/上楼，队员跟随；有人正在战斗/交易则阻塞并提示 |
| 掉线跨层 | 宽限内保留在原层；超过 120 秒移除；重连优先回原层，满则回大厅 |

- 上楼时队伍必须全员在楼梯 2 格内；队长发起，3 秒倒计时，队员可取消。
- 楼梯解锁是**楼层级**：本层所有必打怪死亡后解锁，所有玩家可用；不是队伍投票。
- 楼层进度不写回个人单机 `floor`；只更新 `maxFloor`。
- 单机模式不经过大厅；本地存档直接进层。

### 1.4 人数上限、排队、空闲回收

**排队**

- 目标层满：玩家进入 `queued`，返回 `queue.state {floor, position}`。
- 有玩家离开/掉线超时/楼层回收时，按队列顺序补位。
- 队伍排队按整队位置；队伍前有人但空位不够整队时，等待能容纳整队的空位。
- 排队超过 10 分钟自动取消并回大厅（可手动取消）。

**空闲回收**

- 玩家 8 分钟无移动/交互/战斗 → 60 秒警告 → 10 分钟强制回大厅（不算掉线）。
- 楼层无在线玩家 5 分钟 → `state:'recycling'` → 保存必要统计后销毁；下次进入生成新种子/新世界。
- 楼层 4 小时 → 60 秒警告 → 重置：清空怪物/宝箱/掉落/门，重生成种子，玩家留在新世界；避免内存与状态无限增长。
- 重置时若有战斗/交易，延迟到结束后 60 秒再执行；警告期间不再接受新玩家进入。
- 楼层重置会递增 `cycleId`，用于掉落锁与防刷。

### 1.5 单机模式边界

- 单机不连接 WebSocket，不登录，不显示大厅。
- 单机继续使用 `localStorage` 存档与现有实时战斗。
- 视觉升级（角色立绘、地图材质、光影）单机同步生效。
- 联机与单机共用角色选择、装备/天赋数据公式；联机档案由服务端存，单机档案本地存。
- 服务端不可用/断网时，单机入口始终可用；联机入口提示“联机不可用”。

---

## 2. 同层共享世界

### 2.1 共享实体

同一楼层实例内，以下实体是**唯一共享实例**，服务端权威：

| 实体 | 共享字段 | 说明 |
|---|---|---|
| 怪物 | 位置、HP、状态、锁定队伍、刷新时间 | 所有人看到同一只 |
| 宝箱 | 位置、开启状态、已产出的掉落 | 只能开一次/周期 |
| 掉落物 | 位置、物品、保护期、过期时间 | 被捡走对所有人消失 |
| 门 | 位置、开启状态、钥匙档位 | 打开后永久共享 |
| 楼梯 | 位置、解锁状态 | 清层后共享解锁 |
| 装饰/机关 | 状态 | 首版只做装饰，不做机关 |

个人数据（装备、背包、天赋、货币、任务）不在共享世界内，仍按玩家档案存。

### 2.2 怪物锁定与防抢

- 怪物状态：`idle` / `engaged` / `dead` / `respawning`。
- 玩家/队伍点击 `idle` 怪物：
  - 创建 encounter，怪物 `engaged`，写入 `lockedByPartyId`、`encounterId`、`lockedAt`。
  - 队伍全员收到进入邀请/自动进入（见第 5 章）。
- 其他玩家点击 `engaged` 怪物：
  - 返回 `MONSTER_LOCKED`；UI 显示“战斗中”，不显示对方名字，避免骚扰。
  - 不能造成伤害、不能拾取该怪掉落（保护期内）。
- 锁定释放：
  - 胜利：怪物 `dead`，按刷新时间进入 `respawning`。
  - 失败/逃跑：10 秒后 `idle`，HP 回满，伤害贡献清空，不掉落。
  - 队伍全员掉线 120 秒：同失败处理。
  - 战斗超过 30 分钟：强制结束，按失败处理，防卡死。
- 防“拉怪害人”：锁定期间其他玩家不受该怪仇恨/攻击；怪物只打参战队伍。

### 2.3 掉落、拾取与保护期

**掉落物模型**

```json
{
  "dropId": "d_10_0001",
  "instanceId": "floor:10",
  "sourceType": "monster",
  "sourceId": "10:3",
  "itemUid": "itm_123",
  "tplId": 10,
  "kind": "equip",
  "x": 360,
  "y": 600,
  "ownerPartyId": "party_1",
  "eligiblePlayerIds": ["p1", "p2"],
  "protectedUntil": 1766000030000,
  "expiresAt": 1766000300000,
  "pickupScope": "personal"
}
```

**规则**

- 怪物/宝箱产出的装备、金币、材料、钥匙先落到地面，所有同层玩家可见。
- **保护期 30 秒**：只有 `eligiblePlayerIds`（击杀参与者/开箱队伍）能拾取；过期后公开。
- **过期 5 分钟**：掉落消失，不自动进包；防止地面物品无限堆积。
- 拾取：`world.pickup {dropId}`；服务端校验距离 ≤1.5 格、保护期、背包容量、物品仍存在；成功后广播 `world.item.remove`，对所有人消失。
- 首个成功请求生效；并发拾取由服务端串行处理，失败方收到 `ITEM_TAKEN`。
- 背包满：拒绝拾取并提示；不掉到地上重复复制。
- 金币不落地：服务端按参战队伍/开箱队伍自动均分并广播，减少实体数量。

**拾取范围**

| 物品 | 拾取后归属 | 说明 |
|---|---|---|
| 装备/材料 | 拾取者个人 | 被捡走对所有人消失 |
| 金币 | 队伍均分 | 自动结算，不落地 |
| 钥匙 | 拾取者个人 | 门是共享的，一把钥匙可开整层的门 |
| 石板/遗物 | **本层所有玩家个人各一份** | 拾取者触发，服务端给本层每个在线玩家发个人副本；防止卡进度 |
| 任务道具 | 按 `pickupScope` | `personal` / `party` / `floor` |

> 石板/遗物采用“楼层广播式个人副本”：物品从世界消失，但每个在线玩家都得到一份。这样既满足“捡走对所有人消失”，又不会让先拿的人卡住其他人。

**来源与归属**

| 来源 | 金币 | 装备/材料 | 钥匙 | 石板/遗物 | 说明 |
|---|---|---|---|---|---|
| 普通怪 | 全队均分 70%，30% 按贡献 | 落地，保护期归参与者，先到先得 | 落地 1 把，保护期归参与者 | 不产 | 首次击杀才有完整掉落 |
| 精英/区域之主/层主 | 全队均分 + 贡献 | 落地 + 20 秒队伍 roll | 落地 1 把 | 首通参与者各 1（本层广播） | 层主可选，奖励较低 |
| 宝箱 | 全队均分，开启者 +10% | 1 件队伍 roll；其余材料落地 | 落地 | 按宝箱配置，本层广播 | 只能开一次/周期 |
| 石板/遗物台 | — | — | — | 本层所有玩家个人各一份 | 台座共享消耗 |
| 门 | — | — | 开启者消耗 1 把，门对整层永久打开 | — | 其他人无钥匙也可通过 |

**装备分配**

- 普通怪：装备/材料落地，保护期归参战队伍，先到先得；不做“每人独立 roll”，避免凭空复制。
- 精英/区域之主/层主：装备走 20 秒队伍 roll；赢家直接入包；全员放弃/超时则落地，保护期后公开。
- 宝箱：1 件装备队伍 roll；材料/钥匙落地。
- 队长不能单独分配；不做队长分配，避免纠纷。
- 掉落先写个人档案，再发 `loot.grant`；断线/满包进邮件。

### 2.4 宝箱、门、楼梯

**宝箱**

- 楼层共享，`opened=true` 后所有人看到已开。
- 开启条件：距离 ≤1.5 格、未开启、非战斗/交易。
- 产出：金币自动均分；1 件装备走队伍 roll；其余材料/钥匙落在地面，保护期归开箱者队伍（无队伍则归开箱者）。
- 刷新：只在楼层重置时刷新；不做定时刷新，防止刷装备。

**门**

- 楼层共享，`open=true` 后永久打开。
- 开启者消耗 1 把对应档位钥匙；其他玩家无需钥匙即可通过。
- 钥匙不足返回 `KEY_REQUIRED`；门状态广播给同层。

**楼梯**

- 楼层共享；本层所有 `optional:false` 怪物死亡后 `stairsUnlocked=true`。
- 队伍在楼梯 2 格内，队长发起，3 秒倒计时，队伍整体进入下一层；单人可直接使用。
- 其他玩家不受影响；楼层继续存在。
- 区域之主/层主：层主可选，不阻塞楼梯；区域之主计入清层。

### 2.5 刷新、重置与防刷

| 对象 | 刷新/重置 | 说明 |
|---|---|---|
| 普通怪 | 死亡后 5 分钟 | HP 回满；`cycleId` 不变 |
| 精英 | 15 分钟 | 同上 |
| 区域之主/层主 | 30 分钟 | 层主可选；区域之主影响楼梯解锁 |
| 宝箱 | 仅楼层重置 | 不按时间刷新 |
| 掉落物 | 5 分钟过期 | 不自动进包 |
| 门 | 仅楼层重置 | 打开后持续 |
| 楼梯 | 清层解锁，楼层重置后重新锁定 | 清层后保持解锁 |
| 楼层 | 空 5 分钟 / 4 小时 | 新种子、新 `cycleId` |

**防刷装备**

1. **每玩家每层周期首次击杀**：`lootLocks[cycleId:entityId]`；首次给完整掉落，重复击杀只给金币/材料，不再掉装备/钥匙/石板。
2. **每日装备上限**：每玩家每层每天最多 5 件装备掉落；超过后装备自动转金币，UI 提示。
3. **BOSS 保底令牌**：每玩家每 BOSS 每天 1 次；重复击杀不再给令牌。
4. **宝箱只随楼层重置刷新**：楼层空 5 分钟才重置，避免“反复进出刷箱”。
5. **掉落保护期**：防止小号/路人抢装备；保护期后公开是共享世界的取舍。
6. **楼层周期**：`cycleId` 变化后所有玩家掉落锁重置；但每日上限仍生效，防止无限换层刷。

### 2.6 世界同步

- `floor.state`：进入楼层全量（玩家、实体、掉落、门、楼梯、清层）。
- `entity.update`：怪物 HP/状态/锁定、宝箱开启、门打开；变化时 + 2Hz 校准。
- `world.item.spawn` / `world.item.remove`：掉落出现/被捡走/过期。
- `player.state`：10Hz 位置/HP/状态/外观。
- `stairs.state`：解锁/使用倒计时。
- 客户端不做本地怪物死亡/掉落判定；一切以服务端为准。

---

## 3. 组队

### 3.1 创建与邀请

- 队伍上限 4；队长为创建者。
- 创建：`party.create`；玩家必须在大厅或楼层内，且未在队伍中。
- 邀请：点击同层玩家 → “邀请组队”；或大厅玩家列表邀请。
- 被邀请者收到 `party.invited`，30 秒内 `party.accept`；过期失效。
- 入队条件：同层或同在大厅、未在队伍、未在战斗/交易、队伍未满；大厅邀请后队员跟随队长进入同一层。
- 队伍创建后，队员头顶显示队伍标记/颜色；同队不互相阻挡、不互相抢掉落保护。

### 3.2 队伍状态与队长迁移

| 事件 | 处理 |
|---|---|
| 队长主动退队 | 迁移给最早加入的在线队员；无队员则解散 |
| 队长掉线 30 秒 | 自动迁移；队长回来后为普通队员 |
| 队员掉线 | 保留队伍位置 120 秒；超时移除 |
| 队员退队 | 立即移除；战斗/交易中禁止退队 |
| 队长踢人 | 仅非战斗/交易；被踢者回大厅 |
| 全队离线 | 队伍保留 10 分钟；超时解散 |
| 跨层 | 队长选层/上楼，队员跟随；有人不在则阻塞 |

### 3.3 组队与共享世界

- 队伍不是独立副本；队伍只是社交/战斗/掉落保护单位。
- 同队成员在同一楼层才可一起战斗；跨层不能开战。
- 队伍战斗时，怪物锁定给队伍；非队员不能加入/抢怪。
- 队伍掉落保护期归全队；装备 roll 只对参战队员。
- 队伍解散后，已获得的个人掉落保留；未领取的地面掉落保护失效，按公开规则。

### 3.4 队伍数据结构

```json
{
  "partyId": "party_1",
  "leaderId": "p1",
  "instanceId": "floor:10",
  "members": [
    {"playerId": "p1", "name": "旅人-7F3A", "charId": "sheng", "online": true, "hp": 520, "hpMax": 780},
    {"playerId": "p2", "name": "旅人-2B1C", "charId": "wu", "online": true, "hp": 430, "hpMax": 478}
  ],
  "invites": [{"playerId": "p3", "expiresAt": 1766000030000}],
  "status": "idle",
  "createdAt": 1766000000000
}
```

---

## 4. 交易与给予

### 4.1 入口

点击同层玩家 → 操作面板：

- 邀请组队
- 交易
- 给予装备
- 查看角色（外观/角色/战力）

限制：双方同层、距离 ≤4 格、均不在战斗/交易、目标在线。

### 4.2 交易请求与状态

```text
IDLE
  → REQUESTED（A 发起，30s 超时）
  → OPEN（B 接受）
  → LOCKED（双方添加物品/金币）
  → BOTH_CONFIRMED（双方确认）
  → COMMITTING（服务端事务）
  → DONE / CANCELLED
```

- `trade.request {targetId}`；目标收到 `trade.requested`。
- 接受后创建 `tradeId`；双方进入 `trade` 状态。
- 任何一方移动超过 4 格、进入战斗、掉线、取消、超时 60 秒 → `CANCELLED`，所有物品解锁。
- 交易中不能进战斗、不能使用楼梯、不能拾取地面掉落（避免并发）。

### 4.3 报价、锁定与确认

- 双方各最多 8 件物品 + 金币；物品必须未装备、未绑定、未在邮件/其他交易中。
- 添加物品时立即在服务端锁定：`item.lockedBy = tradeId`；锁定后不能装备/出售/交易/给予。
- 任何一方修改报价 → 双方确认状态重置，重新确认。
- 双方点击确认 → `BOTH_CONFIRMED`；服务端进入 `COMMITTING`。
- 交易面板显示双方物品、金币、确认状态；不显示对方背包。
- 金币不能为负；服务端校验双方余额。
- 绑定物品、任务物品默认不可交易（`bound:true`）。

### 4.4 并发、复制与崩溃恢复

**物品唯一真源**

- `ItemRegistry`：`uid → {ownerId, location, lockedBy, bound}`；每个 `uid` 全服唯一。
- 个人档案里的 `inventory` 是投影；服务端以 registry 校验，不信任客户端传物品对象。
- 位置枚举：`bag:<playerId>`、`equipped:<playerId>:<slot>`、`trade:<tradeId>`、`mail:<playerId>`、`world:<instanceId>:<dropId>`。

**事务**

1. 校验 `tradeId`、双方在线、距离、物品仍归各自、锁定属于本交易、背包容量、金币。
2. 按 `playerId` 字典序锁定两个玩家写队列（避免死锁）。
3. 追加 `trade_journal.jsonl`：`tradeId, before, after, status:'pending'`，`fsync`。
4. 应用 registry 与双方档案；写入 `trade_journal` `status:'committed'`。
5. 广播 `trade.result`；解锁。

**崩溃恢复**

- 启动时扫描 journal：
  - `pending`：检查双方档案是否已应用；未应用则重放；已应用则标记 committed。
  - 不完整/冲突：回滚到 `before`，记录错误，物品解锁。
- `tradeId` 幂等：重复请求返回原结果，不重复交换。
- 单进程事件循环串行处理交易，不存在两个交易同时锁同一 `uid`。
- `ItemRegistry` 是唯一真源；启动时从个人档案 + 楼层快照重建。同一 `uid` 出现在多处时，以档案归属为准，删除对应世界掉落并记录告警，防止复制。
- 地面掉落使用独立 `uid`；拾取时先写个人档案（含 `pickupId`），再从世界移除并广播。崩溃后按“档案已有该 uid → 删除世界掉落”恢复，不产生第二份。
- 任何一步失败：回滚 registry/档案，解锁物品，返回 `TRADE_FAILED`。

**并发场景**

| 场景 | 结果 |
|---|---|
| A 同时把同一物品交易给 B 和 C | 先锁者成功；后者 `ITEM_LOCKED` |
| 交易中装备该物品 | 拒绝：`ITEM_LOCKED` |
| 双方确认后一方掉线 | 未提交则取消；已提交则完成，结果邮件/通知 |
| 交易中物品被系统回收/过期 | 取消交易并提示 |
| 重复 `trade.confirm` | 幂等，不重复交换 |
| 交易双方背包满 | 提交前校验，失败取消 |

### 4.5 给予装备

- `give.request {targetId, items[]}`；物品立即锁定；目标接受后单向转移。
- 目标 30 秒内接受；拒绝/超时解锁。
- 给予不弹双方确认，但目标必须明确接受；适合送装备。
- 金币不走给予，走交易，避免误操作。
- 绑定/任务物品不可给予。

### 4.6 交易数据结构

```json
{
  "tradeId": "trade_1",
  "instanceId": "floor:10",
  "a": "p1",
  "b": "p2",
  "state": "open",
  "offers": {
    "p1": {"items": ["itm_001"], "gold": 100},
    "p2": {"items": ["itm_009"], "gold": 0}
  },
  "confirmed": {"p1": false, "p2": false},
  "createdAt": 1766000000000,
  "expiresAt": 1766000060000
}
```

---

## 5. 回合制组队战斗

### 5.1 触发与参战

- 队伍中任意成员点击 `idle` 怪物 → 服务端创建 encounter，锁定怪物。
- “全队进入”：所有在线、同层、非战斗/交易、未倒地的队员自动加入；不在线/忙的队员标记“未参战”，不阻塞。
- 3 秒准备倒计时；期间可取消；倒计时结束开战。
- 单人队伍（1 人）直接进入。
- 非队员不能加入；怪物锁定期间不能抢。
- 参战玩家进入战斗界面；未参战队员留在地图，显示“队友战斗中”。

### 5.2 站位：按战力分前后排

```text
power = atkAvg × 2 + defAvg × 1.5 + hpMax × 0.15 + spd × 3 + crit × 2
```

- 参战玩家按 `power` 降序排序。
- 前排人数 = `ceil(n/2)`；其余后排。
  - 1 人：1 前；
  - 2 人：1 前 1 后；
  - 3 人：2 前 1 后；
  - 4 人：2 前 2 后。
- 前后排效果：
  - 前排受到单体伤害 100%，后排 70%；
  - 前排攻击 +5%（保护后排的补偿）；
  - 群体攻击对前后排都是 100%；
  - 前后排不是永久锁死，战斗开始锁定，战斗中不变。

### 5.3 回合与行动顺序

```text
BATTLE_START
  → ROUND_START（round += 1）
  → PLAYER_TURN（按 spd 降序，逐个玩家）
  → MONSTER_TURN（怪物轮流攻击每个存活队员）
  → ROUND_END（结算持续伤害/冷却）
  → 下一回合，直到胜利/失败/逃跑
```

- 玩家顺序：`spd` 降序；相同 `spd` 按 `power` 降序；再相同按入队时间。
- 每个玩家回合 15 秒；超时自动普攻。
- 连续 2 次超时 → 本场战斗进入 `auto`：之后自动普攻，不再等待。
- 玩家只能在自己回合行动；非当前玩家只能看/发快捷表情（可选）。
- 服务端广播 `battle.turn {encounterId, round, actorId, deadline}`。

### 5.4 玩家操作

| 操作 | 说明 | 限制 |
|---|---|---|
| `attack` | 普攻怪物，1.0× 攻击 | 无 |
| `skill` | 角色主动战技 | 冷却按回合；服务端校验 |
| `item` | 使用药水 | 消耗背包；每回合最多 1 次 |
| `defend` | 防御，受到伤害 -50% 直到下回合 | 无 |
| `revive` | 复活倒地队友（治疗角色） | 每场 1 次；目标倒地 |
| `flee` | 逃跑 | 队长/代理队长；70% 基础成功率 |

- 伤害沿用共享 `rollHit`：攻击随机 − 防御随机，暴击 ×2，幸运判定。
- 技能/药水/复活由服务端结算；客户端只播事件。
- 防御在怪物阶段生效，回合结束清除。
- 逃跑成功：结束战斗，无掉落，怪物 10 秒后重置；失败：怪物立刻获得一次额外攻击。

### 5.5 怪物行动

- 怪物阶段：按“前排 → 后排、队内顺序”轮流攻击每个存活队员一次。
- 4 人队 = 每回合 4 次单体攻击；为避免秒杀，单次伤害使用 `atk / sqrt(n)` 的缩放（见 5.9）。
- 目标顺序固定轮转，不随机；倒地/死亡跳过。
- BOSS 每 3 回合释放一次群体攻击（伤害为单体的 60%），其余回合轮流单体。
- 怪物技能：`重击`（1.8× 单体，读条一回合）、`横扫`（群体，每 3 回合）、`召唤`（可选，首版不做）。
- 怪物 HP 归零 → 胜利；玩家全倒地 → 失败。

### 5.6 倒地、复活、逃跑

- 玩家 HP=0 → `down`：不能行动，仍在站位；每回合结束检查。
- 复活方式：
  - 治疗角色 `revive`：立即复活 35% HP；每场 1 次。
  - 自动复起：倒地满 3 个完整回合后，以 25% HP 自动复活；每场 1 次。
  - 复活道具（如果数据表有）优先于自动复起。
- 胜利后：所有倒地玩家以 20% HP 复起；HP 保留到下一次战斗。
- 全员倒地 → 失败：回本层入口，HP=1；怪物回满并 10 秒后解锁；无掉落；不爆装备。
- 逃跑：
  - 队长/代理队长在自己回合选择；70% + 队伍平均速度修正（上限 90%）。
  - 成功：全员回地图，怪物重置，无掉落。
  - 失败：怪物额外攻击一次；本回合继续。
  - 逃跑每场限 1 次；失败后不能再逃。

### 5.7 胜利、失败与掉落

- 胜利：
  - 怪物 `dead`，进入刷新计时；楼层清层标记重算。
  - 金币自动按参战队员均分。
  - 普通怪：装备/材料/钥匙落地，保护期 30 秒归参战队伍；队员可拾取，先到先得。
  - 精英/区域之主/层主/宝箱：装备 20 秒队伍 roll；赢家直接入包，其他人不可拾取；全员放弃/超时 → 落地，保护期后公开。
  - 石板/遗物：落地；拾取时给本层所有在线玩家个人副本。
  - 每人每层周期首次击杀才有完整掉落；重复击杀只金币/材料。
- 失败：
  - 无掉落；怪物重置；参战队员回入口 HP=1；不爆装备；可立即重新挑战（怪物 10 秒后解锁）。
- 逃跑：
  - 无掉落；怪物重置；队员保留当前 HP。

### 5.8 掉线托管

- 玩家掉线 → 角色进入 `auto`：
  - 自己的回合 3 秒后自动普攻；
  - HP <30% 且背包有药，自动使用 1 次；
  - 不使用技能、不逃跑、不复活；
  - 不阻塞队伍，回合超时自动。
- 120 秒内重连：恢复手动控制；当前回合若已过，等下一回合。
- 战斗结束仍在离线：奖励进邮件；装备 roll 自动贪婪/放弃（按配置，默认贪婪）。
- 全员掉线 120 秒：战斗终止，怪物重置，无掉落。

### 5.9 战斗数值与结构

**人数缩放（相对单人）**

| 人数 | 怪物 HP | 单次攻击 | 机制 |
|---:|---:|---:|---|
| 1 | 1.00 | 1.00 | 无 |
| 2 | 1.70 | 1.00 / √2 ≈ 0.71 | 每回合 2 次单体 |
| 3 | 2.30 | 1.00 / √3 ≈ 0.58 | 每回合 3 次单体 |
| 4 | 2.90 | 1.00 / √4 = 0.50 | 每回合 4 次单体 |

- 总每回合伤害约为 `√n` 倍，玩家总血池约为 `n` 倍，4 人更稳但更考验治疗。
- BOSS 群体攻击：单体伤害 ×0.6，作用于所有存活玩家。
- 玩家总输出随人数线性增长；怪物 HP 次线性增长，鼓励组队。
- 数值以模拟器校准；目标是 4 人标配 4–8 回合。

**Encounter 结构**

```json
{
  "encounterId": "enc_10_001",
  "instanceId": "floor:10",
  "floor": 10,
  "monsterId": "10:3",
  "partyId": "party_1",
  "state": "player_turn",
  "round": 2,
  "order": ["p1", "p2", "p3"],
  "turnIndex": 1,
  "turnDeadline": 1766000030000,
  "participants": [
    {"playerId": "p1", "row": "front", "hp": 420, "hpMax": 520, "down": false, "auto": false, "revived": false},
    {"playerId": "p2", "row": "back", "hp": 300, "hpMax": 478, "down": false, "auto": false, "revived": false}
  ],
  "monster": {"hp": 1200, "hpMax": 2158, "atk": 60, "def": 10, "spd": 10, "targetIndex": 0},
  "log": [],
  "seed": 99112233
}
```

---

## 6. 角色表现与地图视觉

### 6.1 替换盔甲小人

- 删除地图/战斗对 `Art.drawHero` 盔甲小人的依赖。
- 地图：使用所选角色的 **3/4 俯视切图**，保留当前网格移动与朝向。
- 战斗：使用同一角色的 **大幅立绘/战斗切图**，不再是盔甲小人放大。
- 队友/其他玩家：按 `appearance` 使用对应角色切图；装备只做武器/披风/配色叠加，不整件重绘。
- 单机与联机共用同一套角色资源与选择界面。

### 6.2 帧动画规格

**地图（4 方向）**

| 状态 | 帧数 | 帧率 | 循环 | 说明 |
|---|---:|---:|---|---|
| idle | 4 | 8 fps | 是 | 呼吸/衣摆 |
| walk | 6 | 12 fps | 是 | 四方向各一套 |
| attack | 4 | 14 fps | 否 | 点击怪物时朝目标播放 |
| hurt | 2 | 12 fps | 否 | 受击 |
| down | 2 | 6 fps | 否 | 倒地保持 |

- 4 角色 × 4 方向 × (idle 4 + walk 6) = 160 帧；attack 4/方向、hurt 2/方向、down 2/方向，约 72 帧/角色。
- 单帧逻辑尺寸 128×128（2x 资源 256×256），脚底锚点 `(64,112)`。
- 图集：2048×2048 每张最多 64 帧（256×256），每角色 2 张；四角色共 8 张，约 8–14MB，按需加载。

**战斗（侧/3/4 视角）**

| 状态 | 帧数 | 帧率 | 循环 | 事件帧 |
|---|---:|---:|---|---|
| idle | 6 | 8 fps | 是 | — |
| attack | 8 | 14 fps | 否 | 第 4 帧命中 |
| skill | 10 | 14 fps | 否 | 第 6 帧生效 |
| hurt | 2 | 12 fps | 否 | — |
| down | 2 | 6 fps | 否 | — |
| victory | 4 | 10 fps | 是 | — |

- 单帧逻辑尺寸 512×512（资源 512×512，UI 可放大 1.5×）；每角色约 32 帧。
- 图集：2048×2048 每张 16 帧，每角色 2 张；四角色共 8 张，约 8–12MB。
- 战斗立绘与地图小人必须同角色、同配色、同武器；不能出现“地图是笙、战斗是盔甲人”。

**资源清单**

```text
art/characters/
  sheng/
    map_down.webp / map_up.webp / map_left.webp / map_right.webp
    battle.webp
    portrait.webp
  jin/ wu/ li/
  manifest.json
```

`manifest.json` 字段：`key, file, frameWidth, frameHeight, cols, rows, animations{name:{frames,duration,loop,events}}, anchor, scale`。

### 6.3 资源规格与性能

- 透明 WebP（质量 82–88），2x 资源；图集 2048×2048；避免 4096 大图在低端机解码。
- 角色资源按需加载：先加载当前角色 + 队伍成员；其他玩家进入视野再加载。
- 内存预算：角色图集 ≤40MB，怪物/地图 ≤40MB，总 ≤80MB。
- 帧动画用 `requestAnimationFrame` + 时间轴；不要每帧 `drawImage` 解码；图集离屏裁剪。
- 低端机降级：30fps、关闭部分粒子/光源、使用 1x 图集。
- 首屏：标题/主页只加载当前角色立绘；进层再加载地图帧。

### 6.4 地图材质、光影、装饰升级

**材质**

- 每个区域一套材质：石砖/锈铁/朽木/苔藓/冰/熔岩/血肉/书页等；每种 8–12 个瓦片变体。
- 瓦片逻辑 120×120，2x 资源 240×240；图集 2048×2048。
- 增加：边缘高光、裂缝、污渍、墙角 AO、地面接缝；用烘焙贴图代替实时法线（Canvas2D 无法线贴图）。

**光影**

- 预烘焙：每层静态环境光/阴影贴图，进层生成一次。
- 动态：火把/烛台/熔岩用径向渐变 + `globalCompositeOperation='screen'`；黑暗用 `multiply` 遮罩。
- 角色/怪物阴影：椭圆软阴影，按 y 深度排序。
- 氛围：暗角、雾层、尘埃/余烬粒子；低端机可关。
- 性能：灯光层半分辨率（540×960）绘制后放大；30fps 更新；静态层缓存。

**装饰**

- 道具：火把、旗帜、骸骨、碎石、锁链、书堆、蘑菇、血迹；2–4 帧动画。
- 装饰不参与碰撞；可标注 `decorOnly`。
- 每层随机 8–20 个装饰点，使用楼层种子保证同层一致。
- 重要交互物（宝箱/门/楼梯）保持高对比轮廓，避免被装饰淹没。

### 6.5 单机与联机一致性

- 单机也用新角色/新地图；不因联机而删减。
- 单机战斗仍是现有即时制，但角色表现换成新立绘；联机是回合制。
- 单机存档新增 `charId`；旧存档默认笙；不要求登录。
- 联机档案与单机档案独立；首次联机可选择导入单机存档（沿用 Phase 1 迁移）。

---

## 7. 协议与数据

### 7.1 沿用 Phase 1

以下不重新设计，继续沿用 `docs/online-coop-spec.md`：

- WebSocket 信封 `{v,type,seq,ack,msgId,ts,data}`、`hello`、`playerId/playerSecret`、`resumeToken`。
- 单 Node 进程、`127.0.0.1:18082`、Nginx `/ws`、无 Redis/数据库、本地 JSON 存储。
- 楼层种子/`layoutHash`、移动意图/服务端算路、10Hz `player.state`、100ms 插值、120 秒重连。
- 个人档案、`item uid`、`grantId` 幂等、`ledger.jsonl`、每日备份。
- `ping/pong`、`error`、`profile.sync`、`notice`。

### 7.2 客户端 → 服务端（新增/变更）

| type | data | 频率 | 幂等 | 说明 |
|---|---|---|---|---|
| `lobby.enter` | — | 连接后一次 | 是 | 进入大厅 |
| `floor.enter` | floor | 操作 | msgId | 选层；未满进入，满则排队 |
| `floor.leave` | — | 操作 | 是 | 回大厅 |
| `floor.list` | — | 手动刷新 | 是 | 请求楼层人数 |
| `queue.cancel` | — | 一次 | 是 | 取消排队 |
| `party.create` | — | 一次 | msgId | 创建队伍 |
| `party.invite` | targetId | 一次 | msgId | 邀请 |
| `party.accept` | partyId | 一次 | msgId | 接受 |
| `party.leave` | — | 一次 | 是 | 退队 |
| `party.kick` | targetId | 一次 | msgId | 队长踢人 |
| `party.disband` | — | 一次 | msgId | 队长解散 |
| `chat.subscribe` | channelType, channelId? | 一次 | msgId | 订阅世界/队伍/私聊 |
| `chat.unsubscribe` | channelType, channelId? | 一次 | 是 | 取消订阅 |
| `chat.send` | channelType, channelId?, text, clientMsgId | 限频 | clientMsgId | 发送消息 |
| `chat.history` | channelType, channelId?, beforeSeq?, limit? | 按需 | 是 | 拉历史 |
| `chat.read` | channelType, channelId?, upToSeq | 变化 | 是 | 清除未读 |
| `chat.block` / `chat.unblock` | targetId | 一次 | msgId | 屏蔽/解除 |
| `chat.report` | messageId?, targetId?, reasonCode, note? | 限频 | msgId | 举报消息/玩家 |
| `profile.get` | targetId | 限频 | 是 | 打开资料卡 |
| `profile.close` | targetId | 一次 | 是 | 关闭资料卡 |
| `move.to` | tx,ty | ≤10/s | 否 | 沿用 |
| `move.step` | dx,dy | ≤10/s | 否 | 沿用 |
| `move.stop` | — | 停止 | 否 | 沿用 |
| `interact` | entityId, action | 一次 | msgId | 开箱/点怪/开门/楼梯 |
| `world.pickup` | dropId | 一次 | pickupId | 拾取地面物品 |
| `trade.request` | targetId | 一次 | msgId | 发起交易 |
| `trade.accept` | tradeId | 一次 | msgId | 接受 |
| `trade.add` | tradeId, itemUid | 变化 | offerVersion | 添加物品 |
| `trade.remove` | tradeId, itemUid | 变化 | offerVersion | 移除物品 |
| `trade.gold` | tradeId, amount | 变化 | offerVersion | 设置金币 |
| `trade.confirm` | tradeId | 一次 | msgId | 确认；改价重置 |
| `trade.cancel` | tradeId | 一次 | 是 | 取消 |
| `give.request` | targetId, itemUids | 一次 | msgId | 给予 |
| `give.accept` | giveId | 一次 | msgId | 接受给予 |
| `battle.action` | encounterId, action, targetId?, skillId?, itemId? | 每回合一次 | actionId | 回合操作 |
| `battle.flee` | encounterId | 一次 | msgId | 逃跑 |
| `loot.roll` | rollId, choice | 一次 | msgId | 需求/贪婪/放弃 |
| `stairs.use` | — | 一次 | msgId | 队长带队上楼 |
| `ping` | t | 5s | 是 | 沿用 |

### 7.3 服务端 → 客户端（新增/变更）

| type | data | 频率 | 说明 |
|---|---|---|---|
| `lobby.state` | online, floors[], queues, players[] | 1Hz/变化 | 大厅快照 |
| `floor.list` | floors[{floor,online,cap,queue}] | 1Hz | 楼层人数/排队 |
| `queue.state` | floor, position | 变化 | 排队 |
| `floor.state` | instanceId, floor, seed, layoutHash, players[], entities, items, doors, stairs, cleared | 进层/重连 | 楼层全量 |
| `floor.player` | action, player | 变化 | 进出/离线/上线 |
| `entity.update` | entityId, hp,hpMax,state,lockedBy?,opened? | 2Hz/变化 | 怪物/宝箱/门 |
| `entity.spawn` / `entity.remove` | entity | 事件 | 刷新/死亡/消失 |
| `world.item.spawn` | drop | 事件 | 掉落出现 |
| `world.item.remove` | dropId, reason | 事件 | 被捡/过期 |
| `party.state` | party | 变化/重连 | 队伍快照 |
| `party.invited` | partyId, inviter | 事件 | 邀请 |
| `chat.subscribed` | channelType, channelId, epoch, lastSeq, unread | 一次 | 订阅成功 |
| `chat.message` | message | 事件 | 新消息（按订阅/未读路由） |
| `chat.history` | channel, messages[], lastSeq, hasMore | 一次 | 历史消息 |
| `chat.unread` | world, party, private{peerId:count}, total | 变化 | 未读数 |
| `chat.blocked` | blockedPlayerIds[] | 变化 | 屏蔽列表 |
| `chat.report.received` | reportId, status | 一次 | 举报受理 |
| `chat.muted` | muteUntil, reason | 事件 | 被禁言 |
| `profile.card` | card | 一次 | 资料卡快照 |
| `profile.card.updated` | targetId, card, version | 变化 | 资料卡刷新 |
| `profile.error` | code, message | 事件 | 资料卡错误 |
| `trade.requested` | tradeId, from | 事件 | 交易请求 |
| `trade.state` | tradeId, state, offers, confirms, deadline | 变化 | 交易面板 |
| `trade.result` | tradeId, ok, reason | 一次 | 交易结果 |
| `give.requested` / `give.result` | giveId, from/items, ok | 事件 | 给予 |
| `battle.start` | encounterId, monster, participants, rows, order, round | 一次 | 开战 |
| `battle.turn` | encounterId, round, actorId, deadline | 每回合 | 当前行动者 |
| `battle.action` | encounterId, actorId, action, targets, values | 事件 | 行动结果 |
| `battle.monster` | encounterId, targetId, value, row, hp | 事件 | 怪物攻击 |
| `battle.state` | encounterId, participants, monsterHp, round, order, log | 变化/重连 | 战斗快照 |
| `battle.end` | encounterId, result, loot, stats | 一次 | 胜利/失败/逃跑 |
| `loot.roll.start` | rollId, item, participants, deadline | 事件 | 装备 roll |
| `loot.roll.result` | rollId, winnerId, item | 一次 | roll 结果 |
| `stairs.state` | unlocked, countdown, partyId | 变化 | 楼梯 |
| `floor.reset` | instanceId, inSeconds | 事件 | 楼层重置 |
| `system.notice` | level, text | 事件 | 提示 |
| `profile.sync` | revision, progress, currencies, mail | 变化/重连 | 档案 |
| `error` | code,msg,retryable | 事件 | 沿用 |

**S2C 幂等**

- 战斗事件带 `eventId`；掉落带 `dropId`/`grantId`；交易带 `tradeId`；聊天带 `msgId/seq`；资料卡带 `version`；客户端按 ID 去重。
- `floor.state`/`party.state`/`battle.state`/`chat.history`/`profile.card` 是全量/可重建快照，重复收到可安全重建。

### 7.4 状态机

**连接/大厅/楼层**

```text
CONNECTING → AUTH → LOBBY
  LOBBY → QUEUED → FLOOR
  LOBBY → FLOOR
  FLOOR → LOBBY
  FLOOR → BATTLE → FLOOR
  FLOOR → TRADE → FLOOR
  OFFLINE（断线）→ 重连回原状态 / 超时移除
```

**楼层**

```text
CREATED → ACTIVE → CLEARED（楼梯解锁）
ACTIVE/CLEARED → RECYCLING（空 5min/4h）→ CLOSED
```

**队伍**

```text
NONE → INVITED → PARTY
PARTY → IN_BATTLE → PARTY
PARTY → IN_TRADE → PARTY
PARTY → DISBANDED
```

**战斗**

```text
STARTING → ROUND_START → PLAYER_TURN → MONSTER_TURN → ROUND_END
  → PLAYER_TURN ... → VICTORY / DEFEAT / FLED
  → SETTLEMENT（掉落/经验/复活）→ FLOOR
```

**交易**

```text
IDLE → REQUESTED → OPEN → LOCKED → BOTH_CONFIRMED → COMMITTING → DONE
  └────────────── CANCELLED / TIMEOUT ─────────────────────────────┘
```

**聊天**

```text
CLOSED → SUBSCRIBING → SUBSCRIBED → READ_ONLY/MUTED
  SUBSCRIBED → SENDING → SENT
  SUBSCRIBED → SENDING → REJECTED（限频/重复/敏感词/屏蔽）
  SUBSCRIBED → CLOSED（退队/关闭私聊/断线）
```

**资料卡**

```text
CLOSED → LOADING → OPEN
OPEN → ACTION_PENDING（私聊/邀请/交易/屏蔽/举报）
ACTION_PENDING → OPEN（成功/失败/目标状态变化）
OPEN → CLOSED
```

### 7.5 服务端数据结构

```text
Lobby
  players: Map<playerId, PlayerSession>
  floorCounts: Map<floor, {online, cap, queued}>
  queues: Map<floor, playerId[]>

FloorInstance
  instanceId, floor, seed, layoutHash, cycleId, state
  players: Set<playerId>
  entities: Map<entityId, Entity>
  worldItems: Map<dropId, WorldItem>
  cleared, stairsUnlocked, emptySince, createdAt

Party
  partyId, leaderId, instanceId, members[], invites[], status

Trade
  tradeId, a, b, offers, confirmed, state, expiresAt

Encounter
  encounterId, instanceId, monsterId, partyId, participants[], order[], round, turnIndex,
  state, turnDeadline, monster{}, log[], seed

ItemRegistry
  uid → {ownerId, location, lockedBy, bound}

ChatChannel
  type: world|party|private, id, epoch, seq
  messages: ring[200–300], subscribers: Set<playerId>

ChatState
  playerId, lastRead{worldSeq, partySeq, private{peerId:seq}},
  blockedPlayerIds[], muteUntil, reportCountToday

PrivateConversation
  pairId（minPid:maxPid）, seq, messages[200], updatedAt

ChatReport
  reportId, messageId, reporterId, targetId, reasonCode, snapshot, status, createdAt

ProfileCard
  targetId, version, public{}, partyOnly{}, updatedAt

PlayerSession
  playerId, ws, status, instanceId, partyId, x,y,dir, appearance,
  encounterId, tradeId, lastInputAt, resumeToken, chatSubs[]
```

### 7.6 从 Phase 1 房间制迁移

**迁移原则**

- 保留可复用的网络/档案/移动/楼层种子/重连；替换房间与战斗层。
- 先加新协议，再切前端入口，最后删旧代码；不做一次性大爆炸。
- 旧房间不迁移世界状态：房间是临时的，直接排空关闭；个人档案/掉落已持久化。

**步骤**

1. **协议版本升到 v2**：新增 `lobby.*`/`floor.*`/`party.*`/`trade.*`/`battle.*`/`chat.*`/`profile.*`；旧客户端返回 `VERSION_MISMATCH` 并提示刷新。
2. **服务端拆分**：
   - `RoomManager` → `LobbyManager` + `FloorManager` + `PartyManager` + `ChatManager` + `ProfileCardService`。
   - `Room` → `FloorInstance`：保留 floor/seed/entities/players；删除 code/ready/start。
   - `Encounter` 从即时制改为回合制状态机；保留怪物数值/楼层数据。
   - `ProfileStore`、`RoomStore`（改 `FloorStore`）、`ledger` 保留。
3. **停止新建房间**：
   - 上线窗口内 `room.create` 返回 `DEPRECATED`；已有房间允许打完/自然结束。
   - 房间空后关闭；房间快照不再恢复。
4. **前端切换**：
   - 删除房间码/准备/房间列表 UI；新增大厅楼层列表/楼层人数/队伍/交易/回合战斗/聊天/资料卡 UI。
   - `room-client.js` 替换为 `lobby-client.js` + `party-client.js` + `chat-client.js` + `profile-card.js`。
   - `map.js` 从 `room state` 改读 `floor.state`；共享实体与掉落。
   - `battle.js` 增加回合制模式；单机保留原即时制。
5. **数据迁移**：
   - 个人档案不变；新增 `dailyEquipDrops`、`lootLocks`（按 `cycleId`）、`charId` 已有则沿用。
   - 物品 `uid`/registry 若 Phase 1 已有则复用；没有则先补唯一化。
   - 新增 `server/storage/chat/private/`、`chat-state/`、`reports.jsonl`；Phase 1 无聊天，不做历史迁移，初始化空目录即可。
   - 资料卡不落盘，按档案/会话实时组装；新增 `ProfileCardService` 白名单 DTO。
6. **回滚**：
   - Phase B 灰度期保留 `LEGACY_ROOMS=1` 开关，可短期回滚到房间制。
   - Phase C 后旧房间代码删除；回滚只回滚静态资源/镜像，不回滚协议。

**保留/废弃清单**

| 保留 | 废弃 |
|---|---|
| `hello`、`playerId/secret`、`resumeToken` | `room.create`、`room.join`、房间码 |
| 个人档案、`item uid`、`grantId`、账本 | `room.ready`、`room.start`、`room.policy` |
| 楼层种子、`layoutHash`、实体 ID | `room.state`、`room.member`、`room.leader` |
| 移动意图、服务端算路、10Hz 玩家状态 | 房间快照恢复（改楼层快照） |
| 断线重连、120 秒宽限 | 即时制 `battle.input` 连续输入 |
| 本地 JSON 存储、Nginx `/ws`、无 Redis | 个人掉落/个人怪物 HP |
| 单机存档/单机战斗 | 房间内“全员同意楼梯” |

> 社交为 v2 新增，无旧消息需要废弃；`chat.*`/`profile.*` 从 v2 起生效。单机不连接聊天服务，不产生聊天/资料卡数据。

---

## 8. 社交：聊天与资料卡

与大厅/共享楼层同一期（Phase B）交付。社交只依赖大厅、楼层、队伍、交易，不依赖回合制战斗。

### 8.1 频道模型与订阅

| 频道 | channelId | 可见/可发 | 订阅方式 | 说明 |
|---|---|---|---|---|
| 世界 | `world` | 所有在线玩家 | 进入大厅自动订阅 | 全服一个频道；战斗内只读 |
| 队伍 | `partyId` | 当前队伍成员 | 入队自动订阅，退队自动取消 | 队伍解散即消失 |
| 私聊 | `pairId`（两玩家 ID 排序拼接） | 仅双方 | 打开私聊面板时订阅 | 支持离线消息 |

- 每个连接最多 1 个世界、1 个队伍、8 个私聊订阅；超过返回 `CHAT_SUB_LIMIT`。
- 世界频道在 `lobby.enter` 自动订阅；队伍频道在 `party.state` 入队时自动订阅；私聊需 `chat.subscribe`。
- 进入战斗后世界频道**只读**（仍收消息、不能发）；队伍/私聊可正常收发。
- 交易中可私聊，但不能发世界；避免交易面板被刷屏。
- 换层/回大厅不取消世界订阅；退队取消队伍订阅；断线清空所有订阅，重连后重新订阅。
- 同一玩家重复登录：新连接替换旧连接（沿用 Phase 1），旧连接的订阅全部失效，避免双份消息。
- 客户端同一时间只打开一个聊天面板；未打开时仍累计未读。

### 8.2 消息模型

```json
{
  "msgId": "msg_01J8Z3K4",
  "channelType": "party",
  "channelId": "party_1",
  "epoch": 3,
  "seq": 42,
  "fromId": "p1",
  "fromName": "旅人-7F3A",
  "fromCharId": "sheng",
  "kind": "text",
  "text": "上楼前等我 10 秒",
  "ts": 1766000000000,
  "clientMsgId": "c_8f2a",
  "replyTo": null
}
```

- `msgId`、`seq`、`ts`、`fromId` 全部由服务端生成；客户端自报一律忽略。
- `clientMsgId` 用于重试幂等：同一玩家同一频道 30 秒内重复 `clientMsgId` 返回原消息，不重复广播。
- `seq` 在频道内单调递增；`epoch` 在频道重建（世界重启、队伍重建、私聊清理）时递增，客户端按 `epoch` 重置本地历史。
- `text` 为纯文本：服务端过滤控制字符、敏感词、长度；客户端只用 `textContent` 渲染。
- `kind`：`text` / `system`；系统消息（入队/退队/禁言提示）只走内存，不写私聊 JSON。
- 不支持图片、语音、文件、链接预览、Markdown；URL 不自动转可点击链接。

### 8.3 历史保留与未读

**保留策略**

| 频道 | 内存 | 磁盘 | 保留 | 重启后 |
|---|---|---|---|---|
| 世界 | 200 条环形 | 不落盘 | 24 小时或 200 条 | 清空，`worldEpoch++` |
| 队伍 | 300 条/队 | 不落盘 | 队伍生命周期 | 队伍不恢复，历史消失 |
| 私聊 | 200 条/会话 | `server/storage/chat/private/<pairId>.json` | 7 天 | 加载，保留最后 200 条 |
| 离线私聊 | 50 条/对方 | 同上，标记 `pending` | 7 天 | 上线后推送 |
| 举报 | 内存 + JSONL | `server/storage/chat/reports.jsonl` | 90 天 | 保留 |
| 禁言/屏蔽 | 内存 | `server/storage/chat-state/<playerId>.json` | 持久 | 保留 |

- 私聊 JSON 每次追加后 5 秒防抖落盘；写入用临时文件 + rename，避免半文件。
- 每日 05:00（Asia/Shanghai）清理超过 7 天的私聊/离线消息与 90 天举报。
- 世界/队伍历史只在内存；服务端重启后世界 `epoch` 变化，客户端清空本地世界历史并重新拉取；`lastReadWorldSeq` 按 0 处理。
- 玩家删除私聊会话：只删本地显示；服务端保留至过期（举报取证需要）。不做“撤回”。

**未读数**

- 服务端按玩家维护 `lastReadSeq`：世界 1 个、队伍 1 个、私聊每个 peer 1 个。
- 新消息到达时：
  - 若玩家已订阅且面板在前台 → 自动 `chat.read`，未读不增加；
  - 若未订阅/面板在后台/战斗中 → 未读 +1。
- `chat.unread {world, party, private{peerId:count}, total}` 在变化时推送；客户端角标显示，超过 99 显示 `99+`。
- `chat.read {channelType, channelId?, upToSeq}` 只允许读到当前 `seq`；服务端取 `max(lastReadSeq, upToSeq)`，不回退。
- 重连：`chat.subscribed` 带 `lastSeq/unread`；私聊补发未读；世界只发当前环形缓冲。
- 屏蔽玩家的消息在进入未读统计前就被过滤，不增加未读。

### 8.4 限频、重复、敏感词、屏蔽、举报、禁言

**限频（每玩家）**

| 频道 | 稳态 | 突发 | 额外限制 |
|---|---|---|---|
| 世界 | 1 条/2 秒 | 3 条/10 秒 | 战斗内只读 |
| 队伍 | 1 条/1 秒 | 5 条/10 秒 | 无 |
| 私聊 | 1 条/1 秒 | 5 条/10 秒 | 20 条/分钟/对方 |
| 全局 | — | 5 条/5 秒 | 所有频道合计 |

- 超限返回 `CHAT_RATE_LIMITED`，带 `retryAfterMs`；客户端倒计时，不自动重发。
- 消息长度 1–200 个 Unicode 码点；空消息/全空白 `CHAT_EMPTY`；超长 `CHAT_TOO_LONG`；整个 JSON 帧 ≤4KB。
- 重复拦截：同一玩家同一频道，规范化后文本（去首尾空白、合并连续空白、转小写）在 10 秒内相同 → `CHAT_DUPLICATE`。
- 30 秒内重复 3 次 → 自动禁言 30 秒；解除后再次重复 → 5 分钟；自动禁言只影响聊天，不影响游戏。
- 发送失败不进入历史、不计未读。

**敏感词（轻量）**

- 词表 `server/data/chat-filter.json`：`words[]`、`patterns[]`、`severeWords[]`。
- 规范化：NFKC、转小写、去零宽字符、合并空白；命中普通词替换为等长 `*`；命中 `severeWords` 直接拒绝 `CHAT_CONTENT_BLOCKED`。
- 服务端过滤后才存储/广播；不记录原文；举报快照也是过滤后文本。
- 词表支持热加载（文件变更后 30 秒内生效或 `admin.reloadFilter`）；不做机器学习/语义审核。
- 误伤处理：玩家可申诉（举报/客服），管理员调整词表；首版不自动封号。

**屏蔽**

- `chat.block {targetId}` 加入个人屏蔽列表，最多 50 人；`chat.unblock` 移除。
- 屏蔽后：
  - 世界/队伍/私聊中对方消息不再下发给你；你的消息也不再下发给对方（双向隐藏）。
  - 对方不能私聊你、不能从资料卡邀请你组队/交易/给予；返回 `PLAYER_BLOCKED`。
  - 已在同一队伍：不自动踢人，但双方聊天互相隐藏；队伍系统消息仍可见。
- 屏蔽列表持久化到 `server/storage/chat-state/<playerId>.json`；重连/换层保持。
- 被屏蔽方不会收到“你被屏蔽”的明确提示，只看到通用失败/按钮不可用，减少冲突。

**举报**

- `chat.report {messageId?, targetId?, reasonCode, note?}`；`reasonCode`：`spam/abuse/cheat/ad/other`；`note` ≤200 字；`messageId` 与 `targetId` 至少一个。
- 服务端按 `messageId` 从世界环形/队伍环形/私聊 JSON 查找；过期返回 `MESSAGE_NOT_FOUND`；只有 `targetId` 时举报玩家资料/行为，目标不存在返回 `TARGET_NOT_FOUND`。
- 生成 `ChatReport` 写 `reports.jsonl`：举报人、被举报人、消息快照、原因、时间、状态 `open`。
- 每人每天最多 5 次举报；同一消息重复举报返回 `REPORT_DUPLICATE`；超限 `REPORT_RATE_LIMITED`。
- 首版不自动处罚；管理员线下审核。恶意举报可被记录，暂不做自动反制。

**管理员禁言（轻量）**

- 管理员通过服务端本地 CLI 或环境变量 `ADMIN_PLAYER_IDS` 指定；不提供客户端管理员 UI。
- 命令示例：`node admin.js mute <playerId> <minutes> <reason>`；写 `muteUntil` 到档案/`server/storage/chat-state`，记录审计日志。
- 被禁言玩家发送任意频道返回 `CHAT_MUTED`，带 `muteUntil`；仍可读、可游戏、可交易。
- 解除：`node admin.js unmute <playerId>`；禁言到期自动解除。
- 管理员操作日志保留 90 天；不做角色权限系统、不做游戏内举报工单。

### 8.5 玩家资料卡

**打开方式**

- 点击地图上的玩家、玩家列表、队伍成员、聊天头像/名字 → `profile.get {targetId}`。
- 目标必须在线；离线返回 `TARGET_OFFLINE`。自己点击自己打开个人面板（self），不复用公开资料卡 DTO；公开资料卡只用于其他玩家。
- 资料卡打开期间订阅 `profile.card.updated`；关闭 `profile.close`。

**字段与可见性**

| 字段 | 公开 | 仅队友 | 仅自己 | 说明 |
|---|---|---|---|---|
| 显示名/角色/等级 | 是 | — | — | 等级取现有成长等级；无独立等级时用 `maxFloor` 展示，不新增养成线 |
| 当前层 | 是 | — | — | 只显示层数，不显示坐标/种子 |
| 在线状态 | 是 | — | — | `lobby/floor/battle/trade/offline` |
| 战力 | 是 | — | — | 服务端计算 |
| 基础属性 | 是 | — | — | HP/ATK/DEF/SPD/CRIT，取最终面板整数 |
| 装备概览 | 是 | — | — | 6 槽位：图标、名称、品质、强化等级；不含 uid/词条数值 |
| 装备详细词条 | 否 | 是 | 是 | 队友可见完整属性 |
| 天赋/技能配置 | 否 | 是 | 是 | 队友可见摘要，不显示未解锁 |
| 当前 HP/HP 上限 | 否 | 是 | 是 | 公开只显示“战斗中/健康”状态 |
| 背包/金币/材料 | 否 | 否 | 是 | 永不公开 |
| 任务/进度/每日上限 | 否 | 否 | 是 | 永不公开 |
| 邮件/交易记录/举报记录 | 否 | 否 | 否 | 服务端内部 |
| `playerSecret`/`resumeToken`/IP/会话 | 否 | 否 | 否 | 绝不返回 |

- 公开资料卡示例：

```json
{
  "targetId": "p2",
  "version": 17,
  "public": {
    "name": "旅人-2B1C",
    "charId": "wu",
    "level": 24,
    "floor": 10,
    "activity": "floor",
    "power": 3180,
    "stats": {"hpMax": 478, "atk": 96, "def": 42, "spd": 18, "crit": 0.12},
    "equipment": [
      {"slot": "weapon", "tplId": 12, "name": "裂骨短刃", "rarity": "rare", "enhance": 3, "icon": "equip_12"},
      {"slot": "armor", "tplId": 31, "name": "朽木皮甲", "rarity": "fine", "enhance": 2, "icon": "equip_31"}
    ],
    "inParty": true
  },
  "partyOnly": null
}
```

- 资料卡只返回白名单 DTO，不返回档案原对象；服务端组装，客户端不能指定字段。
- 装备概览不返回 `itemUid`、随机词条、耐久、附魔、锁定时长；避免通过资料卡反推存档。
- 队友查看时 `partyOnly` 才有值；非队友为 `null`。退出队伍后立即失效。
- 资料卡 `version` 在装备/等级/状态变化时递增；打开中的客户端收到 `profile.card.updated`，按版本替换；推送最多 1 次/秒，避免刷屏。
- 资料卡数据 10 秒 TTL；服务端不可用时显示“资料不可用”，不缓存到本地存档。

**入口按钮**

| 按钮 | 可用条件 | 失败提示 |
|---|---|---|
| 私聊 | 对方在线、未被屏蔽 | `PLAYER_BLOCKED` |
| 邀请组队 | 双方同层或同在大厅；对方未在队伍/战斗/交易；未被屏蔽 | `TARGET_BUSY`/`ALREADY_IN_PARTY`/`PLAYER_BLOCKED` |
| 交易 | 同层、距离 ≤4 格、双方不在战斗/交易、未被屏蔽 | `TRADE_TOO_FAR`/`TARGET_BUSY` |
| 屏蔽/解除 | 任何在线玩家 | 无 |
| 举报 | 有可追溯消息或资料卡 | `MESSAGE_NOT_FOUND` |

- 按钮不可用时置灰并显示原因，不静默失败。
- 资料卡不提供“查看装备详情”给非队友，避免配装被完整抄走。

### 8.6 协议字段、频率与错误码

**C2S**

| type | 字段 | 频率 | 错误码 |
|---|---|---|---|
| `chat.subscribe` | channelType, channelId? | 10/分钟 | `CHAT_CHANNEL_DENIED`、`CHAT_SUB_LIMIT` |
| `chat.unsubscribe` | channelType, channelId? | 10/分钟 | `CHAT_NOT_SUBSCRIBED` |
| `chat.send` | channelType, channelId?, text, clientMsgId | 见 8.4 | `CHAT_RATE_LIMITED`、`CHAT_DUPLICATE`、`CHAT_EMPTY`、`CHAT_TOO_LONG`、`CHAT_MUTED`、`CHAT_CONTENT_BLOCKED`、`CHAT_READONLY`、`CHAT_CHANNEL_DENIED` |
| `chat.history` | channelType, channelId?, beforeSeq?, limit? | 20/分钟 | `CHAT_CHANNEL_DENIED` |
| `chat.read` | channelType, channelId?, upToSeq | 30/分钟 | `CHAT_CHANNEL_DENIED` |
| `chat.block` / `chat.unblock` | targetId | 10/分钟 | `TARGET_NOT_FOUND`、`BLOCK_LIST_FULL` |
| `chat.report` | messageId?, targetId?, reasonCode, note? | 5/天 | `MESSAGE_NOT_FOUND`、`TARGET_NOT_FOUND`、`REPORT_DUPLICATE`、`REPORT_RATE_LIMITED` |
| `profile.get` | targetId | 10/分钟 | `TARGET_OFFLINE`、`TARGET_NOT_FOUND`、`PLAYER_BLOCKED`、`PROFILE_RATE_LIMITED` |
| `profile.close` | targetId | 30/分钟 | — |

**S2C**

| type | 字段 | 频率 |
|---|---|---|
| `chat.subscribed` | channelType, channelId, epoch, lastSeq, unread | 订阅时 |
| `chat.message` | message | 新消息 |
| `chat.history` | channel, messages[], lastSeq, hasMore | 请求时 |
| `chat.unread` | world, party, private{}, total | 变化时 |
| `chat.blocked` | blockedPlayerIds[] | 变化时 |
| `chat.report.received` | reportId, status | 举报时 |
| `chat.muted` | muteUntil, reason | 禁言时 |
| `profile.card` | card | 请求时 |
| `profile.card.updated` | targetId, card, version | 变化时 |
| `profile.error` | code, message | 失败时 |

**错误码**

| code | 含义 | 客户端处理 |
|---|---|---|
| `CHAT_RATE_LIMITED` | 发送过快 | 显示 `retryAfterMs` 倒计时 |
| `CHAT_DUPLICATE` | 重复发言 | 不重发，提示稍后 |
| `CHAT_EMPTY` / `CHAT_TOO_LONG` | 空/超长 | 保留输入，提示长度 |
| `CHAT_MUTED` | 被禁言 | 显示 `muteUntil` |
| `CHAT_CONTENT_BLOCKED` | 敏感词/严重违规 | 提示内容不可发送 |
| `CHAT_READONLY` | 战斗内世界频道只读 | 提示切到队伍/私聊 |
| `CHAT_CHANNEL_DENIED` | 非成员/无权限 | 关闭面板或回大厅 |
| `CHAT_SUB_LIMIT` | 私聊订阅过多 | 关闭旧会话 |
| `CHAT_NOT_SUBSCRIBED` | 未订阅发送 | 自动重订阅一次 |
| `TARGET_OFFLINE` | 资料卡目标离线 | 关闭资料卡 |
| `PLAYER_BLOCKED` | 被对方屏蔽 | 按钮置灰，不解释 |
| `PROFILE_RATE_LIMITED` | 资料卡查询过快 | 1 秒后重试 |
| `MESSAGE_NOT_FOUND` | 举报消息已过期 | 提示无法举报 |
| `TARGET_NOT_FOUND` | 目标不存在 | 刷新列表 |
| `TARGET_BUSY` | 对方在战斗/交易/队伍 | 按钮置灰 |
| `ALREADY_IN_PARTY` | 已在队伍 | 提示先退队 |
| `PARTY_FULL` | 队伍已满 | 提示 4 人上限 |
| `TRADE_TOO_FAR` | 交易距离过远 | 靠近到 4 格内 |
| `BLOCK_LIST_FULL` | 屏蔽列表已满 | 提示先解除 |
| `REPORT_RATE_LIMITED` / `REPORT_DUPLICATE` | 举报超限/重复 | 提示已受理 |

### 8.7 与交易/组队/私聊的衔接

**从资料卡发起**

```text
CARD_OPEN
  ├─ 私聊 → PRIVATE_CHAT_OPEN（订阅 + 拉历史 + 清未读）
  ├─ 邀请组队 → INVITE_PENDING
  │     ├─ 目标接受 → PARTY_JOINED → CARD_OPEN
  │     ├─ 拒绝/30s 超时 → CARD_OPEN
  │     └─ 目标忙/被屏蔽 → CARD_OPEN（按钮置灰）
  └─ 交易 → TRADE_PENDING
        ├─ 目标接受 → TRADE_OPEN → 双方确认 → DONE → CARD_OPEN
        ├─ 拒绝/30s 超时 → CARD_OPEN
        └─ 距离/状态不满足 → CARD_OPEN（按钮置灰）
```

- **邀请组队**：
  - 自己无队伍时，服务端先创建队伍；目标收到 `party.invited`。
  - 双方同层：接受后直接入队；双方同在大厅：接受后入队，队长再选层。
  - 目标已在队伍/战斗/交易 → `TARGET_BUSY`；已满 → `PARTY_FULL`。
  - 被屏蔽 → `PLAYER_BLOCKED`；不暴露屏蔽关系，只显示“无法邀请”。
- **交易**：
  - 复用第 4 章流程；资料卡只是入口，不改变交易状态机。
  - 打开交易面板后资料卡保持但按钮置灰；交易结束回到资料卡。
  - 距离 >4 格、换层、进入战斗 → 交易取消，资料卡恢复。
- **私聊**：
  - 打开私聊即订阅 `private:pairId`；拉最近 50 条；`chat.read` 清未读。
  - 私聊与组队/交易互不阻塞；交易中可私聊，但世界只读。
- **屏蔽**：
  - 资料卡点屏蔽 → 立即隐藏对方聊天、禁用邀请/交易/私聊；若正在交易且未进入 `COMMITTING`，交易取消并解锁物品；已提交则交易完成，不回滚。
  - 解除屏蔽后恢复入口，但不恢复未读和历史显示（历史仍可拉取）。
- **举报**：
  - 从消息右键/长按或资料卡举报；跳转举报原因选择；提交后不阻塞对方，除非管理员后续禁言。

### 8.8 隐私与安全

- **XSS**：
  - 客户端所有聊天/名字/资料卡文本用 `textContent` 或 DOM 文本节点，禁止 `innerHTML`、`insertAdjacentHTML`、模板字符串拼 HTML。
  - 服务端把 `<`/`>` 替换为全角 `＜`/`＞`，去除控制字符与零宽字符；即使客户端误用 HTML 也不会形成标签。
  - 不自动识别 URL、不渲染 Markdown、不执行表情代码；链接只显示为纯文本。
  - 显示名在创建时同样过滤；资料卡字段全部纯文本。
- **长度与载荷**：
  - 聊天 1–200 码点；举报备注 ≤200；资料卡查询只有 targetId；单帧 ≤4KB。
  - 服务端拒绝额外字段/未知字段，防止夹带 HTML 或超大对象。
- **数据最小化**：
  - 资料卡白名单 DTO；不返回背包、金币、材料、任务、天赋点、每日上限、掉落锁、邮件、交易记录、举报记录、`itemUid`、IP、secret/token。
  - 装备概览只给图标/名称/品质/强化，不给词条数值；队友才给详细词条。
  - 聊天历史按频道鉴权：世界公开、队伍仅成员、私聊仅双方；举报快照仅管理员可读。
- **日志**：
  - 聊天原文不写普通日志；举报快照写 `reports.jsonl`，保留 90 天；管理员操作单独审计。
  - 错误日志不打印 `playerSecret`/`resumeToken`/完整聊天内容。
- **管理员**：
  - 仅本地 CLI/环境变量白名单；无客户端管理员入口；禁言/解禁/词表重载都写审计日志。
  - 首版不做角色权限、工单、自动封号。

### 8.9 验收标准

| 用例 | 预期 |
|---|---|
| 世界/队伍/私聊互通 | 世界消息只进世界；队伍消息只进队伍；私聊只进双方，不串频 |
| 未读 | 关闭面板后新消息未读 +1；打开并 `chat.read` 后归零；重连后未读正确 |
| 屏蔽 | 对方消息不显示、不增加未读；私聊/邀请/交易返回 `PLAYER_BLOCKED` |
| 限频 | 超过稳态/突发返回 `CHAT_RATE_LIMITED` 且带 `retryAfterMs`；不重复广播 |
| 重复 | 10 秒内同文返回 `CHAT_DUPLICATE`；连续重复触发短禁言 |
| 敏感词 | 普通词替换 `*`；严重词拒绝；客户端显示过滤后文本 |
| 管理员禁言 | 禁言期间任意频道发送返回 `CHAT_MUTED`；到期恢复 |
| 举报 | 生成 `reports.jsonl`；重复/超限有对应错误码 |
| 资料卡 | 字段与服务端一致；无背包/金币/uid/词条；队友才见详细词条 |
| 资料卡状态 | 目标进战斗/交易/换层/离线时按钮置灰或关闭；版本更新 |
| 从资料卡组队 | 邀请→接受→入队；拒绝/超时/忙碌/屏蔽均有明确状态 |
| 从资料卡交易 | 请求→接受→报价→双方确认→完成；距离/换层/战斗取消 |
| XSS | `<img onerror>`、`<script>`、`&lt;script&gt;` 均只显示文本，不执行、不弹窗 |
| 历史保留 | 世界 200 条/24h；队伍 300 条；私聊 JSON 7 天、重启恢复 |
| 单机回归 | 不登录、不连接聊天服务，单机全流程正常 |

---

## 9. 分阶段落地

### Phase A：视觉升级（可先发）

**范围**

- 4 角色立绘/切图：地图 4 方向 idle/walk/attack/hurt/down；战斗 idle/attack/skill/hurt/down/victory。
- 替换盔甲小人；角色选择界面扩展到单机与联机。
- 地图材质、烘焙光影、动态火光、装饰、暗角/粒子。
- 单机/联机共用资源；旧存档默认笙。

**验收**

- 4 角色在主页/地图/战斗/队伍/交易中形象一致；无盔甲小人。
- 地图 4 方向行走/待机流畅；战斗攻击/受击/倒地/胜利帧正确。
- 中端机 60fps；总内存 ≤80MB；低端机可降级 30fps。
- 旧存档 100% 迁移；单机全流程可通关；不依赖服务器。
- 地图材质/光影在同一楼层内视觉一致；不同楼层风格区分明显；无明显接缝/闪烁。

**风险**

- 美术量大：先做 4 角色最小帧集，后续补技能/表情。
- 图集内存：按需加载、2048 图集、低端降级。
- 风格不统一：先定角色三视图/色板，再批量生产。

### Phase B：大厅 / 共享楼层 / 交易 / 社交

**范围**

- 取消房间号；大厅、楼层列表、楼层进入、排队、空闲回收。
- 同层共享怪物/宝箱/掉落/门/楼梯；怪物锁定；掉落保护期；防刷规则。
- 组队、交易、给予；物品 registry/账本/并发处理。
- 社交：世界/队伍/私聊、未读、屏蔽/举报、敏感词、轻量禁言；玩家资料卡（私聊/组队/交易入口）。
- 战斗暂时沿用现有即时制：点怪者 1v1 进入，怪物锁定；队友不参战；Phase C 替换为回合制。
- 单机保持不变。

**验收**

- 无房间码；大厅选层进入；同层玩家互相可见；楼层满排队，不拆线。
- 两人同层打同一怪：HP 一致；一人锁定后另一人不能抢。
- 掉落被捡走对所有人消失；保护期内非队伍不能捡；过期消失。
- 宝箱/门/楼梯共享；清层后楼梯解锁；队伍整体上楼。
- 交易双方确认后物品/金币正确交换；并发/重复/掉线不复制。
- 世界/队伍/私聊不串频；未读数正确；屏蔽后消息/私聊/邀请/交易均被拦截。
- 聊天限频、重复发言、敏感词、管理员禁言生效；XSS 注入只显示文本。
- 资料卡字段与服务端一致，无背包/金币/uid/词条泄露；从资料卡可完成私聊/邀请/交易。
- 楼层空 5 分钟回收；4 小时重置；玩家空闲回大厅。
- 单机入口、存档、战斗完全可用。

**风险**

- 共享世界抢怪/抢掉落：锁定 + 保护期 + 每日上限。
- 交易复制：registry + 锁 + journal；必须做崩溃恢复测试。
- 聊天刷屏/骚扰：限频 + 重复拦截 + 屏蔽 + 举报 + 轻量禁言。
- 资料卡泄露：白名单 DTO；绝不返回档案原对象。
- XSS/钓鱼：纯文本渲染、不自动链接、服务端替换尖括号。
- 楼层内存：30 人/层 × 多楼层；快照/实体裁剪；4 小时重置。
- 中途战斗仍是即时制：体验割裂，Phase C 尽快替换。

### Phase C：回合制组队战斗

**范围**

- 一人点怪全队进入；按战力前后排；速度排序逐个行动；怪物轮流攻击每个队员。
- 15 秒超时自动普攻；连续 2 次自动托管；技能/药水/防御/复活/逃跑。
- 倒地/自动复起/胜利复起；失败回入口；掉落/roll。
- 掉线 AI 托管；重连恢复。
- 单机继续用即时制，不受影响。

**验收**

- 4 人队点怪，全员进入；前后排按战力正确；行动顺序按速度。
- 怪物每回合轮流攻击每个存活队员；前后排伤害 100%/70%。
- 超时自动普攻；连续超时进入 auto；不卡回合。
- 倒地/复活/逃跑/失败/胜利全流程正确；无软锁。
- 掉线 120 秒内重连恢复；战斗结束离线奖励进邮件。
- 掉落保护/roll/每日上限正确；无复制。
- 4 人战斗客户端 60fps；回合广播延迟 p95 <250ms。

**风险**

- 回合节奏慢：15 秒超时 + auto；动画可跳过。
- 数值平衡：4 人怪物多段攻击；用模拟器校准。
- 战斗 UI 复杂：先做最小可用（血条/行动按钮/目标/日志），再补特效。
- 掉线托管：AI 只普攻，避免复杂决策。

---

## 10. 测试与验收矩阵

### 10.1 Phase A

| 用例 | 预期 |
|---|---|
| 4 角色选择/切换 | 地图/战斗/队伍/交易形象一致 |
| 4 方向行走 | 无滑步、无朝向错误 |
| 战斗攻击/受击/倒地 | 帧事件与伤害同步 |
| 旧存档加载 | 默认笙，不丢装备 |
| 中端机 60fps | 无明显掉帧/内存超限 |

### 10.2 Phase B

| 用例 | 预期 |
|---|---|
| 大厅 50 人/多楼层 | 人数/楼层正确，不串层 |
| 楼层满 | 排队；队伍原子进入 |
| 同怪两人攻击 | 一人锁定；另一人 `MONSTER_LOCKED` |
| 掉落并发拾取 | 只有一人成功；对所有人消失 |
| 保护期 | 非队伍不能捡；过期公开 |
| 宝箱并发 | 只开一次；掉落不复制 |
| 交易并发 | 同一物品不能同时交易；失败回滚 |
| 交易掉线 | 未提交取消；已提交完成；无复制 |
| 聊天隔离 | 世界/队伍/私聊不串频；非成员收不到队伍消息 |
| 未读 | 关闭面板 +1；打开并已读归零；重连后正确 |
| 屏蔽 | 消息/未读/私聊/邀请/交易均被拦截 |
| 限频/重复 | 超限 `CHAT_RATE_LIMITED`；同文 `CHAT_DUPLICATE` |
| 敏感词/禁言 | 普通词替换；严重词拒绝；禁言 `CHAT_MUTED` |
| 资料卡隐私 | 无背包/金币/uid/词条；队友才见详细词条 |
| 资料卡操作 | 私聊/邀请/交易从卡片完成；状态变化正确置灰 |
| XSS | `<img onerror>`/`<script>` 只显示文本、不执行 |
| 私聊持久化 | 重启后 7 天内历史恢复；离线消息上线补发 |
| 楼层回收/重置 | 世界重置；玩家回大厅/新楼层 |
| 单机回归 | 全流程可玩 |

### 10.3 Phase C

| 用例 | 预期 |
|---|---|
| 4 人开战 | 全员进入；前后排正确 |
| 行动顺序 | 按速度；当前玩家唯一 |
| 超时 | 自动普攻；连续超时 auto |
| 怪物阶段 | 轮流攻击每个存活队员 |
| 倒地/复活 | 治疗复活/自动复起正确 |
| 逃跑 | 成功/失败/限一次 |
| 掉线托管 | AI 普攻；重连恢复 |
| 胜利掉落 | 保护期/roll/每日上限 |
| 失败 | 回入口 HP=1；怪物重置 |
| 并发 | 同一怪不能双开；掉落不复制 |

### 10.4 通用

- 延迟/丢包：100/200/300ms，1%/5%；移动插值、回合不卡死。
- 30 人/层 × 10 层 + 200 大厅压测；tick/内存/文件句柄。
- 服务器 kill -9 重启；档案/交易 journal/楼层快照恢复。
- 作弊：改 HP/坐标/伤害/物品/交易请求；服务端拒绝。
- 单机回归：断网、无服务端、旧存档、全流程。

---

## 11. 风险与不做

| 风险 | 影响 | 规避 |
|---|---|---|
| 共享世界抢怪/抢掉落 | 玩家冲突 | 锁定 + 保护期 + 每日上限 |
| 交易复制 | 经济崩坏 | registry + 锁 + journal + 幂等 |
| 回合制节奏慢 | 体验差 | 15s 超时 + auto + 动画跳过 |
| 楼层内存/实体过多 | 服务端卡顿 | 30 人上限、4h 重置、实体裁剪 |
| 单进程无 Redis | 不能扩容 | 首版限制在线；扩容另立项目 |
| 美术成本 | 延期 | Phase A 最小帧集；后续补 |
| 单机被联机改动破坏 | 口碑 | 单机独立入口/存档/战斗；每阶段回归 |
| 旧房间迁移 | 玩家流失 | 排空旧房 + 版本提示 + 灰度回滚 |
| 交易 RMT/诈骗 | 合规/口碑 | 日志、限制、无现金交易；后续风控 |
| 聊天刷屏/骚扰 | 体验/口碑 | 限频 + 重复拦截 + 屏蔽 + 举报 + 轻量禁言 |
| 资料卡泄露存档 | 公平/安全 | 白名单 DTO + 队友分级 + 不返回 uid/背包 |
| 聊天 XSS/钓鱼 | 安全 | textContent、尖括号替换、不自动链接 |
| 聊天存储膨胀 | 磁盘/内存 | 世界/队伍环形；私聊 7 天；每日清理 |

**明确不做**

- 不做房间号/密码/准备/房主开始。
- 不做跨层可见、跨层组队战斗。
- 不做 PvP、公会、拍卖行、摆摊。
- 不做全程序化 100 层地图；仍用模板 + 楼层种子。
- 不做自由走位实时战斗；联机是回合制。
- 不做客户端反作弊内核；安全边界在服务端。
- 不引入 Redis/数据库/多进程。
- 不做语音、图片、文件、表情商店、好友系统、邮件社交、动态/朋友圈。
- 不做完整管理员后台/工单系统；首版只有 CLI 禁言与举报落盘。

---

## 12. 一句话总结

**把“房间”拆成“大厅 + 楼层实例 + 队伍”，把“个人掉落”改成“共享世界 + 保护期”，把“即时战斗”改成“回合制队伍战斗”，把“盔甲小人”换成“角色立绘”，并补齐世界/队伍/私聊与资料卡。** 单机保持原样，联机按 Phase A 视觉、Phase B 大厅/共享/交易/社交、Phase C 回合制逐步替换，每一步都能独立验收。
