# 千层魔塔 p22 · 战技 / 裁决 / 锻造 实现规格

> 版本锚点：线上静态资源 `?v=20261218p22`（`http://114.55.154.26:18081`）。
> 本文只做设计，不含业务代码实现；所有数值、公式、字段名按可直接编码的粒度给出。

---

## 0. 现状核对与边界

### 0.1 已具备的能力（不要重复实现）

| 能力 | 位置 | 可复用点 |
|---|---|---|
| 随机门面（固定种子、可复现、不读时钟） | `js/rng.js` `Rng.chance/int/newStream` | 技能/裁决/锻造全部走 `Rng` |
| 事件总线 | `js/mods.js` `Hooks.on/emit` | `battle:end`、`monster:killed` 已在 `finishBattle` 抛出 |
| 乘区管线 | `js/mods.js` `Mods.set/apply/multiplier/flag` | 裁决的区域修正直接注册来源 |
| 存档命名空间 | `js/mods.js` `SYS_VER=3`、`defaultSys()`、`Sys.migrate()` | 三个系统全部挂 `S.sys`，升 `SYS_VER=4` |
| Buff 引擎（8 种） | `js/buff.js` `BuffEngine` | 技能施加 Buff 直接复用 `apply/tick/snapshot` |
| 装备词条（12 条）与 uid | `BuffEngine.rollAffixes/sumAffixes`、`stackKey` 用 uid | 锻造重铸只改 `it.affixes` |
| 实时战斗（单机） | `js/battle.js` `updateBattle/strike/refreshBattleBars` | 技能条与 CD 挂在这里 |
| 回合制组队（服务端权威） | `js/tbattle.js` + `Net` 消息 `tbState/tbEnd`，客户端只发 `tbAct` | 技能走同一动作通道 |
| 三种结局 + choiceLog + finalChoice | `state.js` `endingResolve/setFinalChoice`、`Screens.finalChoice/ending` | 裁决只加旁白，不改判定 |
| 29 层试炼 / 收益递减 / 怜悯 | `js/map.js` `trialCleared/farmYieldNow/noteBattleLoss` | 裁决与锻造沿用同样的“防刷”原则 |
| 回收价修正（p21 已修） | `state.js` `SELL_PRICE/sellUnit` | 熔炼的产出不得优于回收价体系 |

### 0.2 本次三系统的边界（明确不做什么）

- **战技**：不新增 Buff、不新增怒气/能量资源、不改 6 件套「五雷轰顶」、不做控制类技能。
- **裁决**：不参与 `endingResolve()` 的票型计算，不产出石板，不改 100 层锁，不在副本/联机触发。
- **锻造**：不新增可交易货币、不改基础属性 `stats`、不改 `itemStats()` 的强化口径，不做装备升级（只做词条）。

### 0.3 单机 / 联机边界（重要）

| 场景 | 权威方 | 三系统的行为 |
|---|---|---|
| 单机推层 | 客户端（本地存档） | 战技、裁决、锻造全部可用 |
| 回合制组队（`TBB`） | **服务端** | 仅战技可用；裁决/锻造禁用 |
| 联机大厅 / 交易中 | 服务端协调 | 禁止熔炼/重铸；已锻造装备可正常交易 |
| 离线/断线 | 客户端 | 不结算任何服务端战斗；战技 CD 随战斗销毁 |

服务端源码不在本仓库（`server-src/` 不在交付物内），本规格给出**服务端必须实现的镜像模块契约**（见 2.5），客户端只做展示与预校验。

---

## 1. 共性约定

### 1.1 存档版本与命名空间

```
SYS_VER: 3 → 4
SAVE  data.ver: 5 → 6
新增：
  S.sys.skills  = { learned:{}, equipped:[null,null,null], auto:{}, bossKills:0 }
  S.sys.verdict = { floors:{}, regions:{}, last:null }
  S.sys.forge   = { iron:0, shard:0, pending:null, pity:0 }
  S.sys.karma   = { good:0, evil:0 }        // 由 number 迁移
```

迁移规则（写进 `Sys.migrate()`，旧档必须零报错）：

1. `skills` 缺失 → 默认对象；`equipped` 长度固定 3，非法 id 置 null。
2. `verdict` 缺失 → 默认对象；`floors/regions` 必须是对象。
3. `forge` 缺失 → `{iron:0,shard:0,pending:null,pity:0}`；负数归零。
4. `karma` 为 number → `{good: max(0, k), evil: max(0, -k)}`；为对象则逐字段取整非负。
5. 兜底：`S.sys.ver=4`；任何字段解析失败都回默认值，不抛异常。

### 1.2 随机与可复算

- 所有概率/掉落/词条只允许 `Rng.*`。
- 战斗开始时调用 `Rng.newStream('battle|'+S.floor+'|'+serial)`，保证同一场可复现。
- 禁止 `Date.now()` 参与任何数值结算；`choiceLog.at` 这类仅展示字段除外。

### 1.3 取整

```
百分比：保留 1 位小数，四舍五入
伤害/治疗/金币：四舍五入取整
概率判定：Rng.next()*100 < p（严格小于）
```

### 1.4 发布检查

新增 JS/JSON 必须同时登记：

- `index.html` 的 `files` 数组（顺序见各系统章节）；
- `js/data.js` 的 `loadData()` `files` 数组与 `DB` 键；
- 版本号 `?v=` 统一 bump（当前 `20261218p22` → `20261218p23`）；
- `window.__G` 暴露新模块，供自动化测试。

---

## 2. 战技系统

### 2.1 数据表 `data/skills.json`

```json
{
  "comment": "战技：CD 驱动、可装配 3 个；单机秒计，联机回合计；不消耗怒气，不改变大招。",
  "items": [
    {
      "id": "s_break",
      "name": "破念斩",
      "icon": "⚔",
      "tone": "#ff8a5c",
      "type": "damage",
      "target": "enemy",
      "mult": 2.2,
      "hits": 1,
      "applyBuff": null,
      "buffStacks": 0,
      "healPct": 0,
      "cd": 12,
      "cdTurns": 4,
      "unlock": { "type": "boss", "tier": 2, "count": 1 },
      "up": { "max": 10, "effectPerLv": 0.03, "cdPerLv": 0.005, "goldBase": 400, "goldGrowth": 1.45 },
      "desc": "一记斩在恶念的缝上：造成 220% 攻击伤害。"
    }
  ]
}
```

字段定义：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 唯一，`s_` 前缀 |
| `name` | string | 显示名（≤6 字） |
| `type` | enum | `damage` / `heal` / `buff` / `debuff` |
| `target` | enum | `enemy` / `self` |
| `mult` | number | 伤害倍率（基于 `atkMin~atkMax`），仅 damage/debuff |
| `hits` | int | 段数 1~2，`mult` 为总倍率，按均分结算 |
| `applyBuff` | string\|null | 必中施加的 Buff id（必须存在于 `buffs.items`） |
| `buffStacks` | int | 施加层数，默认 1，不超过该 Buff `maxStacks` |
| `healPct` | number | 治疗量 = `hpMax × healPct` |
| `cd` | number | 单机冷却（秒） |
| `cdTurns` | int | 联机冷却（回合），由 `Math.ceil(cd/2.6)` 校准后手工定值 |
| `unlock` | object | `{type:'floor',floor}` / `{type:'boss',tier,count}` / `{type:'tablet',count}` |
| `up` | object | 升级曲线 |

### 2.2 技能表（首发 8 条）

| id | 名称 | 类型 | 效果 | CD 秒 | 回合 | 解锁 | 设计意图 |
|---|---|---|---|---|---|---|---|
| `s_break` | 破念斩 | damage | 220% 单段 | 12 | 4 | 击杀区域 BOSS ×1 | 通用爆发 |
| `s_whirl` | 回风斩 | damage | 两段 85%+115% | 14 | 5 | 到达第 35 层 | 稳定输出，吃暴击 |
| `s_pierce` | 贯心 | damage | 180% + 破甲 2 层 | 16 | 6 | 到达第 50 层 | 破防，配合物理队 |
| `s_venom` | 淬毒刃 | damage | 110% + 中毒 2 层 | 18 | 6 | 击杀区域 BOSS ×2 | 长线 DoT |
| `s_mend` | 引气 | heal | 回复 18% 上限 + 再生 2 层 | 20 | 8 | 到达第 25 层 | 续航，替代部分药水 |
| `s_bulwark` | 守心 | buff | 护盾 18% 上限 | 18 | 7 | 到达第 40 层 | 抗 BOSS 爆发 |
| `s_shadow` | 隐息 | buff | 隐身 6 秒（40% 闪避，出手解除） | 24 | 9 | 到达第 65 层 | 容错 |
| `s_burst` | 焚心爆 | damage | 260% + 灼烧 2 层 | 22 | 8 | 到达第 80 层 | 终局爆发 |

> `applyBuff` 直接复用 `data/buffs.json`，不新增 Buff 定义。技能施加为**必中**，但层数、持续、上限、BOSS 抗性沿用 `BuffEngine.apply`。

### 2.3 解锁 / 升级 / 装配

**解锁**

- `floor`：`S.maxFloor >= floor`。
- `boss`：`S.sys.skills.bossKills` 统计**非副本** `tier>=2` 击杀数（`Hooks.on('monster:killed')` 里累加）。
- `tablet`：`countTablets() >= count`。

**槽位**

| 槽位 | 解锁条件 | 说明 |
|---|---|---|
| 1 | 学会任意 1 个技能 | 默认空 |
| 2 | `S.maxFloor >= 35` | 未解锁时显示「35 层开启」 |
| 3 | `S.maxFloor >= 70` | 未解锁时显示「70 层开启」 |

**升级**

```
Lv: 0..10
效果系数 = 1 + 0.03 × Lv          // 伤害倍率 / 治疗百分比
冷却系数 = 1 - 0.005 × Lv         // 最多 -5%
升级费用 = round(400 × 1.45^Lv)   // Lv=0 时 400，Lv=9 时约 11,400
单技能满级累计 ≈ 35,600 金（8 技能 ≈ 28.5 万，与天赋满 26.4 万同量级）
```

**装配约束**

- `equipped` 长度为 3，元素为技能 id 或 `null`；不允许重复。
- 卸下不返还金币，等级保留。
- 装配/卸下只能在非战斗、非联机状态进行。

### 2.4 单机实时战斗结算

新增运行时字段（`BattleScreen`）：

```
B.skillCd   = { s_break: 0, ... }   // 剩余秒
B.skillGcd  = 0                     // 全局施放间隔
B.skillAuto = { id: true/false }    // 来自 S.sys.skills.auto，默认 true
B.skillCast = null                  // 最近一次施放，供动画
```

**冷却推进**（在 `updateBattle(dt)` 内，早于出手累计）：

```
B.skillGcd = max(0, B.skillGcd - dt)
for id of equipped: B.skillCd[id] = max(0, B.skillCd[id] - dt)
```

**施放前置条件**（任一不满足即失败）：

1. `B.ready && !B.ended && !B.killing && !B.dying`；
2. 技能已装配且 `B.skillCd[id] <= 0`；
3. `B.skillGcd <= 0`；
4. 施放者未被麻痹（`BuffEngine.stunned(B.hbuff, B.buffT)` 为假）；
5. `type==='heal'` 时 `hp < hpMax`，否则不施放（避免空放）。

**施放结算**（顺序固定）：

```
0. 先把 strike() 里的「单次英雄命中」抽成 heroHit(mult, opts)：
   rollHit → 角色被动（笙的残血 +25% 只在这里乘一次）→ 返回 {dmg,crit,luck}
   普通攻击与技能都调用它，禁止在技能路径里重复乘被动
1. B.skillGcd = 0.6
2. B.skillCd[id] = cd × (1 - 0.005×Lv)
3. 消耗一次普攻窗口：B.accH = max(B.accH, 6.2 / max(1, B.hero.spd))
4. damage：对每段调用 heroHit(mult/hits, {noProc:true})
   - 暴击/幸运沿用现有 rollHit（技能不额外改暴击率）
   - 伤害飘字用技能色，暴击加 "!"
5. heal：heal = hpMax × healPct × (1+0.03×Lv)，并受 25% 上限钳制
6. applyBuff：BuffEngine.apply(目标状态, id, B.buffT,
     {power:(atkMin+atkMax)/2, hpMax:B.heroMax, boss:tier>=2, tenacity:目标韧性})
   注：不走 tryProc，不占 ICD，不受词条概率影响；控制类技能本期不做
7. noProc=true 时跳过 rollBuffProcs（避免与装备词条双触发）
8. checkEnd() → refreshBattleBars()
```

**自动施放策略**（仅单机，`S.sys.skills.auto[id] !== false`）：

每 0.25 秒评估一次，按优先级取第一个可施放的：

```
1. heal：hp/hpMax < 0.65
2. buff(shield)：目标无护盾
3. buff(stealth)：hp/hpMax < 0.35
4. damage：始终可（按 mult 从高到低）
5. debuff：目标对应 Buff 层数 < maxStacks-1
```

召唤物/多人场景不适用（联机由服务端决定 NPC 行为）。

**手动施放**：技能条按钮点击立即施放，遵循同一前置与 GCD；不暂停战斗。

### 2.5 联机回合制（服务端权威）

**共享数据**：服务端加载同一份 `data/skills.json`，实现 `server-src/skills.js`，导出与客户端同名的纯函数：

```
skills.effect(id, lv)   -> {mult, healPct, cd, cdTurns, applyBuff, buffStacks}
skills.uplift(equipped, spd) -> number (0..0.35)
skills.validate(player, id)  -> {ok, err}
```

**客户端 → 服务端**

```json
{ "t": "tbAct", "action": "skill", "skill": "s_break" }
```

兼容：不带 `skill` 字段时视为旧行为（怒气大招「五雷轰顶」）。

**服务端校验（全部不通过则回 `tbActErr`，不消耗回合）**

| 校验 | 错误码 |
|---|---|
| 是否轮到该玩家 | `not_your_turn` |
| 技能 id 在白名单 | `skill_unknown` |
| 已装配且等级合法（`0..10`，且 ≤ 解锁上限） | `skill_locked` |
| 该技能 CD 为 0 | `skill_cd` |
| 玩家未倒地/未被麻痹 | `skill_disabled` |
| 回合内未重复提交 | `dup_action` |

**服务端结算**：在行动槽内按 2.4 的 4~8 步执行（无 dt，按回合递减 CD），伤害/治疗/ Buff 用服务端 `Rng` 与 `BuffEngine`；结果写入 `tbState` 的日志与 `fx`。

**服务端 → 客户端广播字段**（增量，保持旧字段）

```json
{
  "members": [{
    "pid": "...", "hp": 0, "hpMax": 0,
    "skillCd": 0,
    "skills": [{ "id": "s_break", "cd": 0, "ready": true }]
  }],
  "monster": { "buffs": [] },
  "log": [{ "text": "笙 施放「破念斩」" }],
  "fx": { "seq": 12, "kind": "skill", "name": "破念斩", "dmg": 812, "crit": true }
}
```

**防作弊**：服务端不使用客户端上报的伤害/战力；`hello` 上报的 `skills` 只作为**声明**，服务端按存档快照（`statsAck`）与解锁条件重算并裁剪等级。

### 2.6 与怒气大招 / Buff / 词条 / 套装 / 层契

| 系统 | 关系 | 规则 |
|---|---|---|
| 怒气「五雷轰顶」 | 完全独立 | 仍是 6 件套专属、自动触发、`RAGE_MAX=100`；技能不消耗怒气，大招不占技能 CD |
| Buff | 技能是施加源之一 | 必中、不占 ICD、不触发词条；层数与抗性走 `BuffEngine.apply` |
| 装备词条 | 不互相触发 | 技能伤害不调用 `rollBuffProcs`；词条只作用于普攻 |
| 套装 | 不改 | 6 件套的 `hp/atk/def` 乘区照旧，技能倍率基于最终攻击 |
| 层契 | 兼容 | 契约的 `monster` 乘区在 `monsterStatsFromEntity` 已生效，技能按最终防御结算 |
| 天赋 | 兼容 | 天赋进入 `statsFromBuild`，技能读取 `playerStats()` |
| 角色被动 | 兼容 | 笙的残血 +25% 只作用于普攻与技能伤害（复用 `strike` 的计算路径，不重复乘） |

> 明确：角色被动「刀意不熄」在技能伤害上**只乘一次**。实现时把技能伤害计算收敛到 `strike` 抽出的 `heroHit()`，避免两处各乘一次。

### 2.7 数值上限与平衡约束

```
单技能伤害倍率上限：3.0（含升级）
治疗上限：单次 ≤ hpMax × 25%
护盾上限：单次 ≤ hpMax × 20%，且不与旧护盾叠加（取最大池）
冷却下限：cd × 0.95（升级最多 -5%）

战力加成（用于 power() 与服务端匹配，统一用固定基准 1.6 次/秒，
不随 spd 浮动，避免同一套技能在不同攻速下战力来回跳）：
uplift = min(0.35, Σ max(0, mult-1) / cd / 1.6)
```

`power()` 扩展：

```
power = 旧公式 × (1 + SkillSys.uplift(S.sys.skills.equipped))
```

> 说明：战技定位是「补充手段」，不替代普攻。实际战斗中高攻速会稀释技能占比，这是预期行为；
> `uplift` 只用于战力展示与匹配，不参与伤害结算。

服务端匹配用的 `mm.power` 也按同一公式重算，禁止直接信任客户端数值。

### 2.8 UI 规格

**单机战斗技能条**（`.b-skills`，位于 `.b-actions` 上方）

```
位置：left 40 / right 40 / bottom calc(152px + var(--sab,0px))
布局：3 等分，gap 14，单个高度 96
内容：图标 34 + 名称 22 + 冷却环（conic-gradient，--p 0..1）
状态：就绪（金边）/ 冷却（灰度 40% + 剩余秒）/ 未装配（虚线空槽）
交互：点击施放；长按 600ms 切换自动/手动，右上角显示「自动」角标
```

同时调整：

- `.b-tip` 从 `bottom:150px` 移到 `bottom: calc(268px + var(--sab))`；
- 有 6 件套时，怒气条位于技能条上方（`bottom: calc(232px + var(--sab))`），不与技能条重叠；
- 画布内角色与怪物的站位不变。

**战技页**（`Screens.skills()`，大厅入口「战技」）

```
顶部：3 个装配槽（空槽显示解锁条件）
列表：已学 / 全部 两个筛选项
每行：图标 · 名称 Lv · CD · 倍率/治疗 · 升级按钮（显示费用，金币不足置灰）
未解锁：整行 45% 透明度 + 条件文案（如「击杀区域 BOSS ×1（1/1）」）
```

**联机技能面板**（`TBB`）

- 「技能」按钮点击 → 底部弹出 3 个技能卡（含回合 CD、效果、是否可施放）；
- 选择后发送 `tbAct`，本地立即禁用按钮并显示「等待服务端结算」；
- 无装配技能时保持旧行为（直接放大招）。

### 2.9 新增 / 修改文件与函数

| 文件 | 类型 | 内容 |
|---|---|---|
| `data/skills.json` | 新增 | 8 条技能定义 |
| `js/skills.js` | 新增 | `SkillSys`：`def/id list/effect/uplift/validate/cast/tick/autoPick/equip/learn/upgrade` |
| `js/buff.js` | 修改 | 增加 `affixDef(id)`、`rehydrateAffix(a)`（供锻造与 UI 复用） |
| `js/data.js` | 修改 | `DB.skills`、`DB.skillById`、`loadData` files 增加 `skills`、`verdict`、`forge` |
| `js/mods.js` | 修改 | `SYS_VER=4`、`defaultSys()` 增加三个命名空间、`Sys.migrate()` 迁移、`monster:killed` 累加 `bossKills` |
| `js/state.js` | 修改 | `power()` 乘技能 uplift；`save()` 的 `ver=6`；`load()` 兼容 |
| `js/battle.js` | 修改 | `open()` 初始化技能 CD；`updateBattle()` tick + 自动施放；`buildBattleDOM()` 技能条；新增 `castSkill(id, manual)`；`finishBattle()` 清空 |
| `js/tbattle.js` | 修改 | 技能面板、`tbAct` 带 `skill`、`tbState` 渲染 `members[].skills` |
| `js/mp.js` | 修改 | `hello` 上报 `skills` 声明；转发 `tbActErr` 为 toast |
| `js/screens.js` | 修改 | 大厅「战技」入口；`Screens.skills()` |
| `index.html` | 修改 | `files` 增加 `js/skills.js`（放在 `js/buff.js` 之后） |
| `css/style.css` | 修改 | `.b-skills`、`.b-skill`、`.sk-*` |
| `js/main.js` | 修改 | `__G.Skills = SkillSys` |

### 2.10 验收断言

| # | 断言 | 期望值 |
|---|---|---|
| S1 | 未装配技能时，固定种子战斗结果与 p22 一致 | 伤害序列、剩余血量完全相同；战斗中不得额外调用 `Rng` |
| S2 | CD 精度 | `t=0` 施放后，`t=cd-0.05` 不可施放，`t=cd` 可施放 |
| S3 | 施放消耗普攻窗口 | 12 秒内「普攻次数 + 技能次数」与纯普攻次数相差 ≤1 |
| S4 | 技能施加 Buff 必中 | 100 次施放全部生效（未达层数上限时） |
| S5 | BOSS 抗性 | 对 `tier>=2` 施加灼烧/中毒，层数仍按 `maxStacks` 生效，无控制 |
| S6 | uplift 上限 | 5 个伤害技能全满级时 `uplift ≈ 0.32`（±0.005），`power()` 与 `battleEstimate()` 同源 |
| S7 | 服务端拒绝非法技能 | 未装配/冷却中/非本人回合 → 无 HP 变化 + `tbActErr` |
| S8 | 联机兼容 | 未装配技能时点「技能」仍释放「五雷轰顶」 |
| S9 | 升级费用 | Lv0→1 = 400 金；Lv9→10 = 11,334 金（±1） |
| S10 | 老档 | 无 `S.sys.skills` 的存档载入后，三个槽为空、无报错 |

### 2.11 风险

| 风险 | 影响 | 规避 |
|---|---|---|
| 实时战斗被迫加输入，破坏「挂机」体验 | 中 | 自动施放默认开启；手动只是可选加速 |
| uplift 与实际 DPS 脱节 | 中 | 统一 `computeHit()` 与 `uplift()` 两处口径，加断言 S6 |
| 服务端未同步技能表导致战斗飘字对不上 | 高 | 服务端启动时校验 `skills.json` 的 hash，不一致直接拒战 |
| 技能 + 词条双触发导致数值爆炸 | 中 | 技能不调用 `rollBuffProcs`，技能 Buff 不占 ICD |
| 回合制 CD 与实时 CD 体感不一致 | 低 | `cdTurns` 由 2.6 秒/回合折算后手工微调，UI 显示「回合」 |

---

## 3. 裁决系统

### 3.1 数据表 `data/verdict.json`

```json
{
  "comment": "区域 BOSS 战后二选一；只影响怪物强度与旁白，不改变结局判定。",
  "trigger": { "tiers": [2], "excludeFloors": [100], "oncePerUid": true },
  "options": {
    "seal": {
      "name": "封印",
      "line": "把恶念按回石缝里，让它继续睡着。",
      "cost": { "goldPct": 0.35, "goldCap": 200, "goldCapPerFloor": 80 },
      "karma": { "good": 1 },
      "reward": { "diamond": 1, "iron": 12 },
      "region": { "monster": { "atk": 0.96 } }
    },
    "slay": {
      "name": "斩杀",
      "line": "刀落下去，恶念散了，塔壁上的刻痕又深一道。",
      "karma": { "evil": 1 },
      "reward": { "goldBase": 90, "goldPerFloor": 22, "equipBoost": 1 },
      "region": { "monster": { "atk": 1.04 } }
    }
  },
  "caps": {
    "regionAtk": [0.90, 1.10],
    "globalAtkPerPoint": 0.008,
    "globalAtk": [0.91, 1.09],
    "karmaPerFloor": 1
  }
}
```

### 3.2 状态结构

```
S.sys.karma   = { good:0, evil:0 }                  // 双轨，整数
S.sys.verdict = {
  floors:  { "40": { uid: 12, key: "seal", at: 0 } },
  regions: { "4": { seal: 1, slay: 0 } },           // 区域 = floor((floor-1)/10)
  last:    { floor: 40, key: "seal" }
}
```

`S.sys.karma` 与 `S.finalChoice` **完全解耦**：`endingResolve()` 不读取 karma。

### 3.3 触发条件与防刷

必须同时满足：

1. `win === true` 且 `!opt.dungeonDoor`；
2. `opt.monster.tier === 2`；
3. `S.floor !== 100`；
4. `S.sys.verdict.floors[S.floor]` 不存在，或记录中的 `uid` 与本次不同；
5. `!MP.active && !TBB.active`（联机不弹）。

防刷规则：

- 每个 BOSS `uid` 只触发一次，记录落盘；
- 同一层重复刷新/重进，若 `uid` 已记录则不再弹；
- 副本、29 层试炼洞窟、联机战斗一律不触发；
- 单层 karma 增量上限 1（`caps.karmaPerFloor`）；
- 裁决面板不可点遮罩关闭、不可 Esc 跳过；必须二选一（避免误触空白导致状态不明）。

### 3.4 结算

**封印**

```
cost = min( floor(S.gold × 0.35), 200 + 80 × floor )
若 S.gold < 300：cost = 0，karma.good += 1（怜悯，仍可封印）
否则：扣 cost，karma.good += 1
奖励：diamond +1；若锻造已上线，iron +12（否则折算 gold +80）
区域：regions[r].seal += 1
```

**斩杀**

```
奖励金币 = round(90 + 22 × floor)        // 10 层 310，90 层 2,070
额外装备：randomEquipForFloor(floor, 1)  // equipBoost=1，走现有掉落函数
karma.evil += 1
区域：regions[r].slay += 1
```

**区域与全局修正**（在 `Sys.refreshMods()` 中注册 `Mods.set('karma', …)`）

```
regionAtk = clamp(1 - 0.04×seal + 0.04×slay, 0.90, 1.10)      // 单区域最多 1 次裁决
globalAtk = clamp(1 - 0.008×good + 0.008×evil, 0.91, 1.09)
总乘区  = clamp(regionAtk × globalAtk, 0.88, 1.12)
生效范围：主塔 `!S.inDungeon`，且 `mods.domain='monster'` 的 `atk`
```

不修改 `hp/def/spd`，避免影响 TTK 与掉落节奏。

**对结局的影响**（硬约束）

- `endingResolve()` 一行不改；`verdict` 仍由 `choiceLog + finalChoice` 决定。
- 仅在 `Screens.ending()` 正文后追加一段旁白：

```
good - evil >= 3 ：追加「封印者」旁白（塔记住了你按下去的手）
evil - good >= 3 ：追加「斩断者」旁白（塔记住了你落刀的次数）
其余             ：追加中性旁白（塔不评判，只记录）
```

- 图鉴「心证」页显示念值，但文案明确写「念值只影响塔中恶念的强度与旁白，不改变结局判定」。

### 3.5 战后面板与图鉴

**战后面板**（`.verdict-panel`，在 `Screens.reward` 之前弹出）

```
标题：恶念未散
副标题：第 N 层 · 区域 BOSS 的残念还在
两张卡（左右）：
  封印：消耗 X 金 · 本区域怪物攻击 −4% · 钻石 +1（+精铁）
  斩杀：金币 +Y · 额外装备 ×1 · 本区域怪物攻击 +4%
底部：确认（需先选一张，未选置灰）
不可点遮罩关闭；确认后进入原有战斗结算面板
```

**图鉴**：`Screens.codex()` 新增 tab「裁决」

```
顶部：善 / 恶 两条刻度 + 当前区域修正
列表：第 N 层 · 封印/斩杀 · 结果摘要（金币/钻石/装备/区域修正）
底部说明：不影响最终结局判定
```

**HUD**：地图 HUD 增加 chip「念 善X/恶Y」，点击打开图鉴裁决页。

### 3.6 老档兼容

| 情况 | 行为 |
|---|---|
| `karma` 是 number | 迁移为 `{good,evil}`，取绝对值分轨 |
| 无 `verdict` | 默认空对象；已击杀的 BOSS 不回补裁决（不追溯） |
| 已在 100 层且 `clearedGame` | 不触发；结局逻辑不变 |
| `finalChoice.locked` | 裁决仍可触发（发生在 100 层之前），但结局不变 |

### 3.7 新增 / 修改文件与函数

| 文件 | 类型 | 内容 |
|---|---|---|
| `data/verdict.json` | 新增 | 选项、预算、上限 |
| `js/verdict.js` | 新增 | `Verdict.shouldAsk/ask/resolve/regionMul/globalMul/epilogue/record/panel` |
| `js/data.js` | 修改 | `DB.verdict` + `loadData` files |
| `js/mods.js` | 修改 | `defaultSys().verdict`、`karma` 迁移、`refreshMods()` 注册 `karma` 来源 |
| `js/battle.js` | 修改 | `finishBattle` 胜利分支拆出 `showReward(items, lines)`；现有掉落已先入账，插入 `Verdict.ask(opt, extra=>{ items.push(...extra.items); showReward(); })`，裁决奖励合并进同一张结算面板 |
| `js/screens.js` | 修改 | 图鉴裁决 tab、结局旁白、HUD chip（或放 `map.js`） |
| `js/map.js` | 修改 | `updateHUD` 念值 chip；`changeFloor` 时刷新 `karma` 乘区 |
| `js/main.js` | 修改 | `__G.Verdict` |
| `css/style.css` | 修改 | `.verdict-panel`、`.vd-card`、`.karma-bar` |

### 3.8 验收断言

| # | 断言 | 期望值 |
|---|---|---|
| V1 | 只对 tier2、非副本、非 100 层触发 | 10/20/…/90 触发；100 与副本不触发 |
| V2 | 同一 BOSS 只弹一次 | 重进、刷新、读档后不再弹 |
| V3 | 封印扣费 | `gold=10,000`、floor=40 → cost = min(3500, 3400) = 3400 |
| V4 | 悯恻 | `gold=100` 时 cost=0，`good+1` |
| V5 | 区域乘区 | 某区域 seal=1、全局 0 → 该区域怪物 atk ×0.96（±1） |
| V6 | 乘区封顶 | 连续 9 次斩杀 → `globalAtk ≤ 1.09`，总乘区 ≤1.12 |
| V7 | 结局不变 | 任意 karma 组合下 `endingResolve().verdict` 与无裁决时相同 |
| V8 | 联机不触发 | `MP.active` 时击杀 tier2 BOSS 无面板 |
| V9 | 老档 | `karma: -3` → `{good:0, evil:3}`，无异常 |

### 3.9 风险

| 风险 | 影响 | 规避 |
|---|---|---|
| 裁决与层契乘区叠加导致 BOSS 过强 | 中 | 总乘区硬钳制 1.12，且副本不享受 |
| 玩家把念值误解为结局票 | 高 | UI 文案明确「不影响结局」；结局页只追加旁白 |
| 封印扣费过高导致商店买不起 | 中 | 上限 `200+80×floor`，且 <300 金免费 |
| 战后面板打断自动探索 | 中 | 自动探索模式下自动选择「封印」或「斩杀」？**不做**：自动模式改为不弹、按「不裁决」记录，避免挂机被卡住 |

> 自动探索策略补充：`MapScreen.auto` 为真时，`Verdict.shouldAsk` 返回假，BOSS 不产生裁决记录，也不加 karma。玩家手动打 BOSS 才有抉择。

---

## 4. 锻造系统

### 4.1 数据表 `data/forge.json`

```json
{
  "comment": "熔炼产出材料，重铸改词条；材料只进不出，不参与交易。",
  "materials": {
    "iron":  { "name": "精铁", "tone": "#c8b89a" },
    "shard": { "name": "魂屑", "tone": "#c07dff" }
  },
  "melt": {
    "iron":  [1, 2, 4, 7, 11, 16],
    "shard": [0, 0, 1, 2, 4, 7],
    "enhIronDiv": 3
  },
  "reforge": {
    "minRarity": 2,
    "ironBase": 20, "ironPerRarity": 16, "ironPerLock": 12,
    "shardBase": 1, "shardPerRarity": 1, "shardPerLock": 1,
    "lockMax": [0, 0, 1, 1, 2, 2],
    "refundPct": 0.5,
    "pity": 10
  }
}
```

### 4.2 材料与存档

```
S.sys.forge = { iron:0, shard:0, pending:null, pity:0 }
```

- 材料是**计数器**，不占背包格子，不可交易、不可出售、不参与掉落袋。
- `pending` 保存已付费但未确认的重铸结果，防止关掉页面丢材料：

```json
{ "uid": 37, "affixes": [...], "cost": { "iron": 116, "shard": 7 }, "at": 0 }
```

- 上限：`iron/shard` 各 99,999（超出部分折算金币，100 铁 = 1 金，避免溢出）。

### 4.3 熔炼

**前置**：`kind==='equip'`、未装备、未在 `pending` 中、非交易锁定。

**产出**

```
iron  = ironTable[rarity] + floor(enh / 3)
shard = shardTable[rarity]
```

| 品质 | 铁 | 魂屑 |
|---|---|---|
| 白 | 1 | 0 |
| 绿 | 2 | 0 |
| 蓝 | 4 | 1 |
| 紫 | 7 | 2 |
| 橙 | 11 | 4 |
| 彩 | 16 | 7 |

**与出售的取舍**：熔炼不给金币，只给材料；材料只用于重铸。这样不会制造金币通胀，也不会与 `SELL_PRICE`（白 12 / 绿 300 / 蓝 1080 / 紫 2550 / 橙 6 钻 / 彩 9 钻）冲突。

**交互**：背包详情「熔炼」按钮 + 批量熔炼（按品质勾选，最多 10 件），二次确认展示产出合计。

### 4.4 重铸与锁定

**前置**

```
kind==='equip' && rarity >= 2 && 非 pending && 非交易中
```

**费用**

```
locks = 已锁定词条数
iron  = 20 + 16 × rarity + 12 × locks
shard = 1  +  1 × rarity +  1 × locks
```

| 品质 | 无锁 | 1 锁 | 2 锁 |
|---|---|---|---|
| 蓝 | 52 铁 / 3 屑 | 64 / 4 | — |
| 紫 | 68 / 4 | 80 / 5 | 92 / 6 |
| 橙 | 84 / 5 | 96 / 6 | 108 / 7 |
| 彩 | 100 / 6 | 112 / 7 | 124 / 8 |

**锁定上限**：`lockMax = [0,0,1,1,2,2]`（白/绿不可锁）。

**重铸流程**（预览 → 确认，不直接覆盖）

```
1. 扣费，生成候选：
   count = BuffEngine.affixCount(rarity)           // 0/1/2/2/3/3
   pool  = affixDefs.filter(minRarity <= rarity)
   已锁定的词条原样保留（不参与 roll）
   剩余槽位从 pool 中不重复抽取
   procBonus = def.procBonus + (rarity>=4?2:rarity>=2?1:0)   // 与现有 rollAffixes 一致
2. 写入 S.sys.forge.pending（已付费）
3. 弹对比面板：左「当前」右「重铸后」，逐条高亮变化
4. 采用：item.affixes = pending.affixes；清 pending；pity=0
5. 放弃：返还 floor(cost × 0.5)；清 pending；pity+1
```

**保底**：`pity >= 10` 时，下一次重铸保证至少 1 条词条的 `buff` 与当前装备第一条词条的 `buff` 相同；若当前无词条，则保证一条 `stat` 词条取该品质池的最高值。触发后 `pity=0`。

**品质限制**：白/绿不开放重铸入口（按钮置灰，提示「精良及以上可重铸」）。

### 4.5 与现有系统的接入

| 接入点 | 现状 | 改动 |
|---|---|---|
| `stackKey(it)` | `'e:u'+uid+':'+tplId+':'+enh` | 不改；uid 已保证单件唯一 |
| `addEquip()` | 自动 roll 词条 | 不改；锻造只改已有装备 |
| `itemStats()` | 汇总 `sumAffixes(it.affixes)`，同类取最高 | 不改；重铸必须保证同件不出现重复 id，否则会出现「洗了等于没洗」 |
| `BuffEngine.sumAffixes()` | 按 `buff`/`stat` 取最大值 | 不改；重铸生成时去重 |
| `sellStack()` | 直接按品质回收 | 不改；熔炼是另一条路径 |
| 背包 UI | 装备详情已有词条区 | 增加「熔炼 / 重铸 / 锁定」按钮与材料计数 |
| 交易 | 装备对象整体交换 | 已锻造装备可交易；`pending` 中的装备禁止交易与熔炼 |
| 存档 | `save()` 直接序列化 `S.bag` | 词条行去掉冗余 `name` 字段（见 4.6） |

### 4.6 存档体积控制

- 单条词条当前形如 `{"id":"envenom","buff":"poison","name":"淬毒","procBonus":3}`；`name` 可由 `affixDef(id)` 还原，迁移时删除。
- 目标结构：`{"id":"envenom","buff":"poison","procBonus":3}`（stat 词条保留 `stat/value`）。
- 估算：999 件 × 3 条 × ~55B ≈ 165KB；加上原有背包仍应 < 3MB。
- 硬预算：`JSON.stringify(data).length < 3_000_000`；超过时 `save()` 输出告警并提示玩家清理背包（不静默截断）。
- 迁移：`Sys.migrate()` 内调用 `BuffEngine.compactAffixes(S.bag, S.equipped)`，只删 `name`，不改数值。

### 4.7 UI 规格

**背包装备详情**（现有面板扩展）

```
词条区：每条一行，图标 · 名称 · 数值 · 锁形按钮
底部按钮：强化（现有） / 熔炼 / 重铸（rarity<2 置灰）
材料条：精铁 N · 魂屑 M
```

**锻造台**（`Screens.forge()`，大厅入口「锻造」）

```
tab1 熔炼：按品质分组的可熔炼装备列表 + 多选 + 产出预览 + 确认
tab2 重铸：左侧装备列表（可筛选品质），右侧当前词条 / 锁定 / 费用 / 重铸按钮
底部：材料计数 + 保底进度（pity/10）
```

**对比面板**（重铸后）

```
左：当前词条（灰）
右：重铸后词条（金色，变化项加「↑/↓」）
底部：采用 / 放弃并退还 50%（明确写出退还数量）
```

### 4.8 新增 / 修改文件与函数

| 文件 | 类型 | 内容 |
|---|---|---|
| `data/forge.json` | 新增 | 材料、熔炼表、重铸费用、锁上限、保底 |
| `js/forge.js` | 新增 | `Forge.melt/meltMany/cost/roll/preview/commit/discard/refund/pityNext/lock/setLock/materials` |
| `js/buff.js` | 修改 | `affixDef(id)`、`compactAffixes()`、`rollAffixes` 增加 `exclude` 参数（锁定项不参与） |
| `js/data.js` | 修改 | `DB.forge` + `loadData` files |
| `js/mods.js` | 修改 | `defaultSys().forge`、迁移与体积清理 |
| `js/screens.js` | 修改 | 大厅「锻造」入口；`Screens.forge()`；背包详情按钮 |
| `js/state.js` | 修改 | 无逻辑改动；`save()` 增加体积告警 |
| `js/main.js` | 修改 | `__G.Forge` |
| `css/style.css` | 修改 | `.fg-*`、`.affix-row`、`.cmp-*` |

### 4.9 验收断言

| # | 断言 | 期望值 |
|---|---|---|
| F1 | 熔炼产出 | 紫装 +6 强化 → 铁 9 / 屑 2 |
| F2 | 重铸费用 | 橙装锁 2 条 → 108 铁 / 7 屑 |
| F3 | 词条数量 | 重铸后条数 == `BuffEngine.affixCount(rarity)` |
| F4 | 无重复 | 同一件装备不出现两条同 id 词条 |
| F5 | 锁定保持 | 锁定 1 条后连续重铸 100 次，该条 id 与数值不变 |
| F6 | 放弃退款 | 退还 `floor(cost×0.5)`，四舍五入不得为负 |
| F7 | 保底 | 连续放弃 10 次后，第 11 次必含指定类型词条 |
| F8 | 迁移无损 | 旧档载入后 `itemStats()` 每项与迁移前完全一致 |
| F9 | 体积 | 999 件满词条装备时存档 < 3MB |
| F10 | 禁止误操作 | 已装备、`pending` 中、交易中的装备不可熔炼 |

### 4.10 风险

| 风险 | 影响 | 规避 |
|---|---|---|
| 存档膨胀导致 localStorage 写入失败 | 高 | 去 `name`、3MB 告警、背包上限 999 已有 |
| 玩家用「放弃」反复刷词条 | 中 | 退款 50%，净消耗 50%；保底只保类型不保值 |
| 重铸产出与现有 `sumAffixes` 最大值语义冲突 | 中 | 同件强制去重；UI 明示「同类取最高」 |
| 交易复制（pending + 交易） | 高 | `pending` 装备锁定交易与熔炼；交易只允许背包中非 pending 装备 |
| 熔炼误删高价装备 | 中 | 品质勾选 + 二次确认 + 熔炼不可逆文案 |

---

## 5. 分阶段落地顺序

| 阶段 | 内容 | 依赖 | 退出条件 |
|---|---|---|---|
| P0 | 存档 v6 / `SYS_VER=4` / 三张空表 / `__G` 扩展 / 版本号 | 无 | 旧档可读；无新 UI；线上无行为变化 |
| P1 | 裁决（客户端） | P0 | V1~V9 通过；结局判定零变化；自动探索不被卡 |
| P2 | 战技（单机） | P0 | S1~S6、S9、S10 通过；技能条不遮挡按钮 |
| P3 | 战技（联机） | P2 + 服务端模块 | S7、S8 通过；两端同种子结果一致 |
| P4 | 锻造 | P1（材料来源）+ P0 | F1~F10 通过；存档体积达标 |
| P5 | 平衡收口 | P1~P4 | 全量回归 + 曲线上限校验 |

顺序理由：

- **裁决先做**：只新增一个战后面板与一个乘区，风险最低，且立刻补上“BOSS 之后无事发生”的体验断点。
- **战技次之**：价值最高，但需要同时改单机战斗循环与服务端协议，必须单独占一个阶段。
- **锻造最后**：动的是物品身份、背包、交易与存档体积，任何一个出问题都会伤到存档，放最后并单独发版。

---

## 6. 测试用例总表（可直接写进自动化脚本）

| # | 用例 | 操作 | 期望 |
|---|---|---|---|
| T1 | 技能 CD | `__G.goto(60)` → 打怪 → 施放 `s_break` → 推进 11.9s / 12.1s | 不允许 / 允许 |
| T2 | 普攻窗口 | 记录 12 秒内普攻次数（有/无技能） | 差值 ≤1 |
| T3 | 必中 Buff | 施放 `s_venom` 100 次 | 中毒层数每次 +2（上限内） |
| T4 | uplift | 装配 5 个满级伤害技能 | `power()` 比值 = 1.32（±0.005） |
| T5 | 非法技能（联机） | 发送未装配 id | `tbActErr`，怪物 HP 不变 |
| T6 | 裁决触发 | 第 40 层 BOSS 胜利 | 面板出现，且只出现一次 |
| T7 | 裁决扣费 | 设置 gold=10000 后封印 | 金币 6600 |
| T8 | 结局隔离 | 全斩杀 9 次 + `finalChoice=A` | 结局仍为 A |
| T9 | 区域乘区 | 某区域 seal=1 | 该区域怪物 atk ×0.96 |
| T10 | 熔炼 | 紫装 +6 熔炼 | 铁 +9 / 屑 +2 |
| T11 | 重铸锁 | 锁 1 条后重铸 100 次 | 锁定项不变 |
| T12 | 放弃退款 | 橙色锁 2 重铸后放弃 | 返还 54 铁 / 3 屑 |
| T13 | 保底 | 连续放弃 10 次后重铸 | 出现同类型词条 |
| T14 | 体积 | 999 件满词条 | `save` JSON < 3MB |
| T15 | 老档 | p22 存档直接载入 | 数值不变、三个系统默认空、无报错 |

自动化入口（已存在）：`window.__G.goto / fight / forceWin / lockState / playerStats`。新增：`__G.Skills / Verdict / Forge`。

---

## 7. 风险登记（跨系统）

| 风险 | 等级 | 说明 | 处置 |
|---|---|---|---|
| 服务端与客户端技能表漂移 | 高 | 服务端权威，客户端只表现 | 启动校验 JSON hash；不一致拒战并提示更新 |
| 三套新系统同时改 `S.sys` | 中 | 存档冲突 | 统一在 `defaultSys()` 声明，单点迁移 |
| 念值 + 层契 + 技能同时作用 | 中 | 数值叠加 | 所有乘区走 `Mods`，钳制写在 `verdict`/`contract` 各自 caps |
| 移动端技能条遮挡 | 中 | 1080×1920 固定舞台 | 技能条 bottom 152，`b-tip` 268；小屏 `BattleScreen.low` 下按钮高度 84 |
| 挂机体验被裁决打断 | 中 | 自动探索卡在面板 | 自动模式下不弹裁决 |
| 锻造误删 | 高 | 不可逆 | 二次确认 + 多选预览 + `pending` 锁 |

---

## 8. 需要产品确认的三点

1. **裁决是否允许“不裁决”**：本规格为强制二选一；若希望保留“绕开”，需要新增第三种记录且不给 karma。
2. **战技是否允许手动操作影响自动探索**：本规格手动只在战斗中可用，自动探索仍按自动策略施放。
3. **锻造材料是否进入交易/掉落袋**：本规格为纯计数器，不可交易；若要做成物品，需要新增 `kind:'material'` 并改背包、掉落、交易三处。

---

*文档路径：`docs/p22-skills-verdict-forge-spec.md` · 仅设计，未修改任何业务代码与数据表。*
