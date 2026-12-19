# 拍卖行（Auction House）设计

> 基线：`origin/p42-turnbattle-fixes`。复用 `mp/wallet.js`、`mp/mail.js`、`mp/social.js`、`mp/store.js`；新增 `mp/items.js`、`mp/auction.js`；客户端新增 `game/js/auction.js`。
> 规格关键词：服务端物品托管、寄卖、一口价、手续费、上架时限、过期退还、结算、防复制、防刷、wallet 账本、装备 uid、960 宽 UI。

---

## 1. 目标与范围

### 1.1 目标

- 提供**异步、安全、可对账**的装备交易：卖家上架后可离线，买家随时一口价购买。
- 物品在成交前由**服务端托管**，客户端背包中不可见、不可交易、不可装备、不可强化。
- 金币走 p42 服务端钱包；成交后卖家净收入立即到账，买家物品直接进背包（背包满则邮件）。
- 到期/主动下架走邮件退回；上架费不退，成交税 5%（服务端定价）。
- 全链路可审计：上架、成交、下架、过期、税费、物品快照、双方余额变化都能按 `listingId` 串起来。

### 1.2 范围

| 纳入 P0 | 说明 |
|---|---|
| 装备单件寄卖 | 仅 `kind:'equip'`，不含药水/钥匙/材料/宝箱 |
| 金币一口价 | 仅金币计价；钻石计价 P1 |
| 固定 24 小时 | 到期自动下架并邮件退回 |
| 同时最多 5 件在售 | 超出拒绝 |
| 上架费 + 5% 成交税 | 均为金币回收口 |
| 浏览/筛选/购买/我的寄卖 | 960×1500 大弹窗 |
| 成交/到期/下架邮件 | 复用 `mail.js` |
| 防复制/防刷基础规则 | 托管、锁、幂等、价格上下限、频率限制 |

| 不纳入 P0 | 计划 |
|---|---|
| 竞价拍卖 | 不做，保持一口价 |
| 钻石计价、捆绑包、跨服 | P1/P2 |
| 拍卖行历史行情图 | P1 |
| 服务端掉落凭据 | P1（解决装备来源合法性） |
| 摆摊/离线摊位 | 另立系统 |

### 1.3 角色与入口

- 入口：联机大厅“交易所”按钮 / 主界面 NPC“寄卖人”。
- 解锁：`profile.level >= 15`（p42 `mp/leveling.js` 已提供等级）。
- 前置：`profile.walletImportedAt > 0`；否则只读浏览，上架/购买提示“资产迁移中”。

---

## 2. 关键决策（ADR）

| ADR | 决策 | 理由 | 代价 |
|---|---|---|---|
| A1 | **只做一口价，不做竞价** | 无并发出价、无延时结算、无“最后一秒偷塔”，实现与客服都简单 | 少了价格发现；用“价格建议”补 |
| A2 | **服务端托管 + 服务端 `itemId`** | 客户端 uid 只在单存档内唯一且可伪造；托管后“一物一卖”可证明 | 需要新持久化表与交割发号 |
| A3 | **成交即时结算，卖家净收入直接进钱包** | 卖家可离线；避免“待领取收益”长期挂起 | 退款/撤销复杂，故成交不可逆 |
| A4 | **上架费 + 5% 成交税** | 上架费抑制垃圾挂单，成交税回收金币 | 高价装备税感明显；税率可配置 |
| A5 | **到期/下架走邮件，不直接塞背包** | 卖家可能离线；背包可能满 | 需要邮件快照完整 |
| A6 | **960×1500 大弹窗** | 与 p42 签到/邮箱/竞技场/排行榜统一；1080 画布留 60px 边 | 手机端需保证触控目标 ≥ 96px |

---

## 3. 数据模型

### 3.1 持久化文件

| 文件 | 内容 | 说明 |
|---|---|---|
| `QM_DATA_DIR/auction-listings.json` | `{ seq, listings: {id: Listing} }` | 全量挂单；只保留最近 5000 条（已结算可归档） |
| `QM_DATA_DIR/auction-escrow.json` | `{ seq, items: {itemId: EscrowItem} }` | 托管物品；`sold/returned` 保留 30 天审计 |
| `QM_DATA_DIR/auction-journal.json` | `{ entries: [] }` | 上架/成交/下架/过期/异常；保留 10000 条 |
| `profiles.json` | 增加 `auctionDay/auctionDayCount/auctionSellAt...` | 频率与每日上限 |
| `wallet-tx.json` | 新增拍卖流水 | 复用 p42 |
| `mail.json` | 拍卖退回/成交通知 | 复用 p42 |

### 3.2 Listing

```ts
interface Listing {
  id: string;                 // "au_000001"，全局唯一，永不复用
  sellerPid: string;
  sellerName: string;         // 冗余，便于客服与客户端展示
  itemId: string;             // "ai_000001"，托管物品 id
  originUid: string;          // 上架时客户端 uid，仅审计
  snapshot: ItemSnapshot;     // 上架时冻结，之后不可改
  price: number;              // 金币，整数
  fee: number;                // 上架费，已扣
  taxRate: number;            // 0.05
  tax: number;                // 成交税，成交时计算
  net: number;                // 卖家实收 = price - tax
  status: 'active' | 'sold' | 'cancelled' | 'expired' | 'returned';
  createdAt: number;
  expireAt: number;           // createdAt + 24h
  soldAt?: number;
  buyerPid?: string;
  buyerName?: string;
  buyReqId?: string;          // 成交幂等键
  delivery?: {
    channel: 'bag' | 'mail';
    clientUid?: string;       // 进背包时的新 uid
    mailId?: string;          // 走邮件时的邮件 id
  };
  settlement?: {
    buyerPaid: number;
    sellerNet: number;
    tax: number;
    txBuyer: string;          // walletTx id
    txSeller: string;
    at: number;
  };
  flags?: { suspect?: boolean; reason?: string };
  version: 1;
}
```

### 3.3 ItemSnapshot（冻结快照）

```ts
interface ItemSnapshot {
  tplId: number;
  name: string;
  slot: 'weapon'|'armor'|'helmet'|'shoe'|'necklace'|'ring';
  rarity: number;             // 0..5
  enh: number;                // 0..10
  stats: {
    hp: number; atkMin: number; atkMax: number;
    defMin: number; defMax: number;
    spd: number; crit: number; luk: number;
  };
  affixes: Array<{ id: string; v: number }>;  // 最多 3 条，白名单 + 区间
  power: number;              // 服务端计算，仅展示/排序
}
```

**服务端校验（P0）**

1. `tplId` 必须存在于 `game/data/equips.json`。
2. `slot` 必须等于模板 `type`。
3. `rarity` 必须等于模板 `rarity`（不允许改品质）。
4. `enh` 在 `0..10`。
5. 每项 `stats` 必须在 `[模板 min, 模板 max] × (1 + 0.04 × enh)` 区间内，允许 0（客户端可能未填）。
6. `affixes` 最多 3 条，`id` 必须来自 `BuffEngine.affixDefs` 白名单，`v` 在定义区间内；同 id 不重复。
7. 不允许 `tplId` 与快照 `name` 明显不符（名称以模板名为准，服务端覆写）。
8. 不通过则拒绝上架，返回 `E_ITEM_INVALID`。

> 说明：p42 装备属性是客户端 `equipStats(tpl)` 随机 roll 的，服务端无法还原原始 roll，只能做区间校验。这是 P0 的诚实边界；P1 用服务端掉落凭据彻底解决。

### 3.4 EscrowItem

```ts
interface EscrowItem {
  itemId: string;
  listingId: string;
  sellerPid: string;
  originUid: string;
  snapshot: ItemSnapshot;
  status: 'escrow' | 'sold' | 'returned' | 'void';
  createdAt: number;
  updatedAt: number;
}
```

### 3.5 档案增量

```ts
profile.auctionDay: string;        // YYYYMMDD
profile.auctionDayCount: number;   // 当日上架次数
profile.auctionBuyDay: string;
profile.auctionBuyCount: number;   // 当日购买次数
profile.auctionLastAt: number;     // 上架限频
profile.auctionSuspect: number;    // 可疑成交计数（P1）
```

### 3.6 与 wallet 账本、装备 uid 的关系

```
客户端背包 (S.bag, uid=Sys.nextUid)
   │ 上架：C2S auctionSell { uid, price }
   ▼
社交内存表 social.inv (pid|uid) ──校验归属/未装备/未锁──► 服务端托管 items.js
   │                                                        itemId=ai_x, snapshot 冻结
   │ 客户端收到 ack 后 removeItemByUid(uid)                  listing=active
   ▼
成交：wallet.debit(buyer, price) ──► wallet.credit(seller, net)
      items.deliver(itemId) ──► 新 clientUid=itemflow.alloc() ──► 买家背包/邮件
```

**三条不变量**

1. 同一 `originUid` 在同一时刻只能对应一个 `escrow` 物品；上架后 `social.inv` 不再把它当背包物品。
2. 同一 `itemId` 只能有一条 `active` listing；`sold/returned` 后不可再次上架，必须由持有人重新上架生成新 `itemId`。
3. 买家支付的 `price` = 卖家 `net` + `tax`，且 `tax >= 0`；任何一分钱都能在 `walletTx`/`auction-journal` 找到去向。

**与现有交易的关系**

- 交易锁 `social.locks` 与拍卖锁互斥：上架前检查 `locks` 无该 `pid|uid`；上架成功后写入 `social.locks` 的“拍卖锁”值 `auction:<listingId>`，下架/成交后释放。
- 交易成交时 `social.uidSeq` 重分配；拍卖交割统一走 `itemflow.allocClientUid()`（建议把 `UID_BASE` 从 `social.js` 迁到 `itemflow.js`，交易/拍卖/邮件共用一个发号器）。

---

## 4. 协议字段

### 4.1 客户端 → 服务端

| 消息 | 字段 | 说明 |
|---|---|---|
| `auctionList` | `{ reqId, tab:'all'\|'mine', slot?, rarity?, sort:'price'\|'time'\|'power', order:'asc'\|'desc', page, kw? }` | 浏览/我的寄卖 |
| `auctionSell` | `{ reqId, uid, price, hours:24 }` | 上架；`uid` 为客户端当前背包 uid |
| `auctionBuy` | `{ reqId, listingId }` | 一口价购买 |
| `auctionCancel` | `{ reqId, listingId }` | 主动下架 |
| `auctionDetail` | `{ reqId, listingId }` | 详情（可选，P1） |
| `walletGet` | `{}` | 复用 p42，拉余额 |
| `mailList/mailClaim` | 复用 p42 | 领取退回装备 |

### 4.2 服务端 → 客户端

| 消息 | 字段 | 触发 |
|---|---|---|
| `auctionState` | `{ t, reqId, tab, rows:[ListingView], total, page, pages, me:{active,max,dayCount,wallet}, serverTs }` | 列表响应 |
| `auctionSellAck` | `{ t, reqId, ok, listingId, itemId, fee, wallet, listing }` | 上架成功 |
| `auctionBuyAck` | `{ t, reqId, ok, listingId, item:{uid, snapshot}, channel:'bag'\|'mail', wallet }` | 购买成功 |
| `auctionCancelAck` | `{ t, reqId, ok, listingId, mailId }` | 下架成功 |
| `auctionExpired` | `{ t, listingId, sellerPid, mailId }` | 到期退回（在线推送） |
| `auctionErr` | `{ t, reqId, code, msg }` | 失败 |
| `walletState` | 复用 p42 | 余额变化 |
| `mailNew/mailState` | 复用 p42 | 退回邮件 |

`ListingView`：

```js
{
  id, sellerName, price, fee, tax, net,
  status, createdAt, expireAt, remainMs,
  item: { tplId, name, slot, rarity, enh, stats, affixes, power },
  mine: false, canBuy: true, reason: ''
}
```

### 4.3 错误码

| code | 场景 | 客户端提示 |
|---|---|---|
| `E_NO_WALLET` | 未迁移钱包 | 请先完成资产迁移 |
| `E_LEVEL` | 等级不足 | 15 级开放交易所 |
| `E_ITEM_NOT_FOUND` | uid 不在背包 | 装备已变化，请刷新 |
| `E_ITEM_EQUIPPED` | 已装备 | 请先卸下装备 |
| `E_ITEM_LOCKED` | 交易/拍卖锁 | 装备正在其他交易中 |
| `E_ITEM_INVALID` | 快照校验失败 | 装备数据异常，无法上架 |
| `E_LISTING_LIMIT` | 在售 ≥5 | 最多同时寄卖 5 件 |
| `E_PRICE_RANGE` | 价格越界 | 价格需在 100 ~ 上限之间 |
| `E_FEE` | 金币不足付上架费 | 金币不足，无法支付上架费 |
| `E_SELF_BUY` | 买自己的 | 不能购买自己的寄卖 |
| `E_SOLD` | 已售/已下架/已过期 | 该商品已不可购买 |
| `E_BALANCE` | 买家余额不足 | 金币不足 |
| `E_BAG_FULL` | 背包+邮箱都满 | 背包与邮箱已满 |
| `E_RATE` | 频率限制 | 操作太频繁 |
| `E_REQ_DUP` | 重复 reqId | 已处理，请勿重复提交 |

---

## 5. 状态机

### 5.1 挂单状态

```mermaid
stateDiagram-v2
  [*] --> Active: auctionSell 托管成功 + 扣上架费
  Active --> Sold: auctionBuy 成交（原子）
  Active --> Cancelled: auctionCancel
  Active --> Expired: 到期 tick
  Sold --> [*]
  Cancelled --> Returned: 邮件退回
  Expired --> Returned: 邮件退回
  Returned --> [*]
```

- `Locked` 是**内存瞬态**，不落盘：`buy` 进入临界区时把 listing 标记 `locked(buyerPid, at)`，同一事件循环内完成扣款/交割/状态变更。落盘只写 `sold`，避免重启后出现“已锁未售”。
- 到期扫描：`Auction.tick(now)` 每 5 秒一次；`now >= expireAt && status==='active'` → `expired` + 生成退回邮件。
- 服务重启：加载时把 `status==='active' && expireAt<=now` 的直接过期；`locked` 不会出现（不持久化）。

### 5.2 购买事务（单进程原子）

```mermaid
sequenceDiagram
  participant C as 买家客户端
  participant S as auction.js
  participant W as wallet.js
  participant I as items.js
  participant M as mail.js
  C->>S: auctionBuy {reqId, listingId}
  S->>S: 幂等检查 pid+reqId
  S->>S: listing.status==='active' && now<expireAt
  S->>S: buyer != seller
  S->>W: state(buyer) 余额 >= price
  S->>S: listing.status='locked'
  S->>W: debit(buyer, price, 'auction_buy', listingId)
  S->>W: credit(seller, net, 'auction_sale', listingId)
  S->>I: markSold(itemId)
  alt 买家背包可放
    S->>C: auctionBuyAck {item:{uid,snapshot}, channel:'bag'}
  else 背包满
    S->>M: system(buyer, 附件=itemSnapshot)
    S->>C: auctionBuyAck {channel:'mail', mailId}
  end
  S->>M: system(seller, 成交通知，无附件)
  S->>S: listing.status='sold', settlement 落盘, store.flush()
```

**失败回滚**

- 买家余额不足：不改任何状态，返回 `E_BALANCE`。
- 卖家到账失败（理论上不会，`credit` 只可能溢出不失败）：回滚买家扣款（`credit` 反向，type `auction_refund`），listing 回到 `active`，告警。
- 交割失败（背包/邮箱都满）：在扣款前预检；若仍失败，回滚双边钱包并回 `active`。
- 进程崩溃：见 §7.4。

### 5.3 客户端 UI 状态

```
idle → loading(auctionList) → browsing
browsing → detail → buying(locked button) → success/fail → refresh
browsing → sellPanel → validating → selling → success/fail
browsing → mine → cancelling → success/fail
```

---

## 6. 边界与异常

| # | 场景 | 行为 |
|---|---|---|
| 1 | 同一 `listingId` 并发买两次 | Node 单线程顺序处理；第一个改 `sold`，第二个返回 `E_SOLD`，不重复扣款 |
| 2 | 买家点购买后断线 | 服务端仍完成交易；重连 `auctionList` 可见“已售”，物品在背包/邮件；客户端幂等 `reqId` 不重复 |
| 3 | 卖家在成交瞬间点下架 | 事件顺序决定；先下架则买家 `E_SOLD`，先成交则下架 `E_SOLD`；不会双花 |
| 4 | 到期瞬间购买 | `buy` 先检查 `now < expireAt`；若已过期返回 `E_SOLD`，由 tick 退回 |
| 5 | 卖家把已上架装备又装备/交易 | 上架时已从 `social.inv` 移除并加拍卖锁；客户端 card 上报会被 `syncInv` 忽略该 `originUid` |
| 6 | 客户端伪造 uid 上架 | `social.inv` 中不存在 → `E_ITEM_NOT_FOUND`；存在但已锁 → `E_ITEM_LOCKED` |
| 7 | 客户端伪造属性/词条 | 快照区间/白名单校验失败 → `E_ITEM_INVALID` |
| 8 | 买家背包满 | 走邮件；若邮箱也满（p42 上限 50）→ 购买前预检拒绝 `E_BAG_FULL` |
| 9 | 卖家邮箱满，退回失败 | `mail.add` 返回 `MAIL_FULL`；listing 保持 `expired`，物品留在 `items.js` 的 `returnPending`，登录/清邮箱后重试；不吞物品 |
| 10 | 卖家被封禁 | 成交仍可完成，净收入入钱包；退回邮件保留；客服可查 |
| 11 | 服务重启时有 `active` 挂单 | 从 `auction-listings.json` 恢复；`social.inv` 重建后需把 `originUid` 标为托管，避免客户端重复显示 |
| 12 | 服务重启时刚扣款未落盘 | 关键操作 `store.flush()`；启动时用 `auction-journal` + `walletTx` 对账，发现 `auction_buy` 无对应 `sold` 则告警并人工/自动补偿 |
| 13 | 价格 0 / 负数 / 小数 / 超上限 | `Math.round` + clamp；越界 `E_PRICE_RANGE` |
| 14 | 同一账号用两个客户端登录 | 后登录会话顶掉前一个（p42 现有行为）；拍卖操作按 pid 串行，无并发双花 |
| 15 | 买家是卖家小号 | P0 仅能按 `clientId`（新增）审计；P1 加入同设备/同 IP 拦截 |
| 16 | 买家/卖家昵称含控制字符 | 复用 `cleanName`，长度 12 |
| 17 | 邮件附件装备被领两次 | `mail.claim` 的 `claimed` 标记 + `mailId` 幂等；P0 保证只领一次 |
| 18 | 拍卖行列表分页越界 | `page` clamp 到 `1..pages`；空列表返回 `rows:[]` |
| 19 | 税率/价格上限配置错误 | 启动时校验常量；非法则拒绝启动经济模块（fail fast） |
| 20 | 客户端版本旧，不认识 `auctionState` | 服务端只推给已发 `auctionList` 的会话；旧客户端无入口，不影响 |

---

## 7. 防复制与防刷

### 7.1 防复制（物品）

1. **托管即移出背包**：上架成功后 `social.inv.uids` 删除该 uid，写入 `social.locks` 与 `items.js`；客户端 ack 后删除本地。
2. **快照冻结**：`snapshot` 在上架时生成，成交/退回都用同一份；任何客户端后续上报都不能改。
3. **一物一卖**：`items.js` 以 `itemId` 唯一；`listing` 以 `itemId` 唯一 active 约束。
4. **交割发新号**：成交/退回都分配新的 `clientUid`（`>= 900000000`），旧 uid 永不回流。
5. **快照复活防护**：`social.syncInv` 增加 `escrowedOriginUids(pid)` 集合；客户端 card 带这些 uid 时直接丢弃。
6. **交易互斥**：拍卖锁与交易锁共用 `social.locks` 命名空间（值不同），同一 uid 不能同时进两笔交易。
7. **服务端校验**：模板/品质/强化/词条区间；拒绝 `tplId` 不存在、`slot` 不符、`rarity` 被改。
8. **审计**：每次上架/成交/退回写 `auction-journal`，含 `itemId/originUid/snapshotHash`；客服可按 hash 追踪。

### 7.2 防刷（经济）

| 风险 | 规则 |
|---|---|
| 垃圾挂单 | 上架费 `max(10, min(2000, round(price*0.01)))`；上架费不退 |
| 高频上架/下架 | 每账号 60 秒最多 3 次上架；每日上架 10 次；每日下架 10 次 |
| 同时在售 | 5 件 |
| 天价洗钱 | 价格上限按品质/强化：`cap = [500, 2000, 8000, 20000, 60000, 200000][rarity] * (1 + 0.15*enh)`，且不超过 5,000,000 |
| 低价转移 | 价格下限 100 金币；低于模板价 20% 标记 `suspect` |
| 自买自卖 | `buyerPid === sellerPid` 拒绝；P1 同 `clientId` 标记/拦截 |
| 对刷 | 同一对账号 24 小时内互相成交 >3 次，后续成交标记 `suspect` 并进入人工审核队列（P1 自动限流） |
| 拍卖税套利 | 成交税 5% 且上架费不退，双向对刷必亏；税额写入 journal |
| 脚本扫货 | 每账号每分钟最多 30 次 `auctionBuy`；超过返回 `E_RATE` |
| 邮件轰炸 | 退回/成交通知每账号每分钟最多 20 封；超出合并为一条摘要（P1） |

### 7.3 经济闭环

```
产出：塔层掉落 / 竞技奖励 / 家园访客奖励 / 签到
消耗：上架费（100% 回收）+ 成交税 5%（100% 回收）+ 商店/锻造
```

- 拍卖本身**不新增金币**；只是把买家金币转移给卖家，并回收税费。
- 每日对账：`sum(walletTx.auction_*)` 与 `auction-journal` 的 `fee/tax/net` 必须相等；不等则告警。

### 7.4 崩溃一致性

- 拍卖关键路径（上架扣费、成交双边、退回邮件）在 ack 前 `store.flush()`。
- 启动恢复：
  1. 读 `auction-listings.json`，`active && expired` → 过期。
  2. 读 `auction-journal.json`，找 `state:'committing'` 的成交记录；用 `settlement.txBuyer/txSeller` 在 `wallet-tx.json` 中核对：
     - 两条都在 → 补写 `sold` + 交割；
     - 只扣买家未给卖家 → 补卖家到账或回滚买家；
     - 都没有 → 丢弃该次成交，listing 回 `active`。
  3. 输出 `[auction] recover ...` 日志，管理端可见。

---

## 8. 960 宽 UI 规格

### 8.1 容器

沿用 p42 大弹窗规范（参考 `game/css/style.css` 的 `.signin-mask .signin-panel{width:960px;...}`）：

```css
.auction-mask .auction-panel{
  width:960px; max-width:none;
  height:min(1500px, calc(100% - 120px)); max-height:1500px;
  padding:0; display:flex; flex-direction:column; overflow:hidden;
  border-radius:18px; border:1px solid rgba(255,205,130,.3);
  background:linear-gradient(180deg,rgba(34,25,24,.98),rgba(12,10,12,.99));
}
```

- 设计分辨率 1080×1920，左右各 60px 留白。
- 触控目标最小 96×96 设计像素。
- 关闭方式：右上 `×`、点遮罩、ESC（复用 `Screens.pushEsc`）。

### 8.2 布局

```
┌──────────────────────────── 960 ────────────────────────────┐
│ 头 132px：交易所 · 金币/钻石 chips · 我的在售 3/5 · ×        │
├──────────────────────────────────────────────────────────────┤
│ 筛选 112px：全部｜武器｜防具｜饰品｜我的  品质 0-5  排序 搜索 │
├──────────────────────────────────────────────────────────────┤
│ 列表 1080px（滚动）：5 列 × 3 行 = 15 张卡片/页              │
│ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐                │
│ │ 图标 │ │ 图标 │ │ 图标 │ │ 图标 │ │ 图标 │  卡片 176×300  │
│ │ 名称 │ │      │ │      │ │      │ │      │                │
│ │ 品质 │ │      │ │      │ │      │ │      │                │
│ │ 价格 │ │      │ │      │ │      │ │      │                │
│ │ 剩余 │ │      │ │      │ │      │ │      │                │
│ │ 购买 │ │      │ │      │ │      │ │      │                │
│ └──────┘ └──────┘ └──────┘ └──────┘ └──────┘                │
├──────────────────────────────────────────────────────────────┤
│ 底 110px：上一页 · 第 1/8 页 · 下一页   规则：上架费 1% · 税 5% │
└──────────────────────────────────────────────────────────────┘
```

### 8.3 卡片

- 尺寸 `176×300`，间距 8，左右内边距 24：`5×176 + 4×8 + 48 = 960`。
- 内容：装备图标（复用 `Art` 独立图标）、名称（14 字截断）、品质色条、`+enh`、主属性 2 行、价格（金币图标 + `fmt`）、剩余时间、卖家名、购买按钮。
- 状态：
  - `canBuy=false`：按钮置灰，显示原因（自己的/已售/余额不足/等级不足）。
  - `buying`：按钮“购买中…”，全屏防重复点击。
  - `sold`：卡片半透明 + “已售”水印。
- 稀有度颜色复用 `RARITY`；品质筛选 0–5 可多选。

### 8.4 我的寄卖

- 行式列表（960×120/行），列：装备、价格、税费/净收、状态、剩余、操作。
- 状态：在售/已售/已下架/已过期/退回中。
- 操作：下架（确认弹窗，提示“上架费不退，物品邮件退回”）；已售只读。
- 顶部显示“在售 3/5 · 今日上架 4/10 · 今日下架 1/10”。

### 8.5 上架面板（960×1500 覆盖层）

```
┌ 上架寄卖 ────────────────────────────────────────────── × ┐
│ 左 520：背包装备网格（4 列 × 5 行，仅未装备/未锁）          │
│ 右 360：选中装备预览（图标、名称、品质、+enh、词条、战力）  │
│        价格输入 [ 1000 ]  建议价 980~1200                  │
│        上架费 10 · 成交税 5% · 到手 950                    │
│        时限 24 小时                                        │
│         [取消] [确认上架]                                  │
└────────────────────────────────────────────────────────────┘
```

- 价格输入实时算 `fee/tax/net`；低于下限/高于上限即时红字。
- 确认后按钮锁定，等 `auctionSellAck`；失败按错误码提示。
- 上架成功后关闭面板、刷新“我的寄卖”、toast “已托管，成交后金币自动到账”。

### 8.6 空/错/加载态

- 加载：15 个骨架卡片，避免布局跳动。
- 空： “交易所暂时没有装备 · 去寄卖第一件”。
- 错：顶部条 `auctionErr`，可重试；不阻塞浏览。
- 断线：面板保留，按钮置灰，顶部“联机已断开，正在重连…”。

---

## 9. 分阶段实施

### 9.1 P0（可上线最小闭环）

| 步骤 | 内容 | 依赖 |
|---|---|---|
| P0-1 | 扩展 `wallet.js` 流水类型与 `flush`；新增 `transfer`（P1 家园也用） | p42 wallet |
| P0-2 | 新增 `items.js`：托管表、快照校验、发号器、持久化 | `store.js` |
| P0-3 | 扩展 `store.js`：`auctions/escrow/journal` 文件与 CRUD、`stats()` | — |
| P0-4 | 新增 `auction.js`：上架/购买/下架/过期/结算/审计/tick | wallet/items/mail |
| P0-5 | 扩展 `mail.js`：装备快照附件；`mail.claim` 保留 `stats/enh/affixes/uid` | p42 mail |
| P0-6 | 扩展 `social.js`：托管 uid 忽略、拍卖锁、`clientId` 记录 | p42 social |
| P0-7 | `server.js` 路由 `auctionList/Sell/Buy/Cancel`；hello 下发 `auctionState` 摘要 | — |
| P0-8 | 客户端 `game/js/auction.js` + 960 UI；`MP.applyLoot` 保留装备快照 | `game/js/mp.js` |
| P0-9 | 审计：`auction-journal`、每日对账脚本/接口 | — |

**P0 不做**：搜索、钻石、价格建议、成交历史、同设备拦截、服务端掉落凭据。

### 9.2 P1

- 搜索关键字、部位/品质/价格排序、分页缓存。
- 钻石计价与钻石税（独立税率）。
- 价格建议（近 7 天同 tplId/rarity/enh 成交中位数）。
- 成交历史与“我的成交”页。
- 可疑成交自动限流：同 `clientId`、同 IP、互买次数、价格异常。
- 服务端掉落凭据：塔层掉落/邮件/拍卖交割都带 `dropEnt`，拍卖上架时校验来源。
- 拍卖行手续费优惠（周卡/活动）——仍走服务端配置。

---

## 10. 验收标准

### 10.1 功能

- [ ] 上架后装备从背包消失，`auctionList tab=mine` 立即可见，状态 `active`。
- [ ] 上架费按 `max(10, min(2000, 1% price))` 扣除，流水 type=`auction_fee`。
- [ ] 买家一口价购买：买家扣 `price`，卖家到账 `price - 5%`，税入回收账；三方流水可对上。
- [ ] 买家背包有空间 → 物品直接进背包，带原 `enh/stats/affixes`，新 `uid >= 900000000`。
- [ ] 买家背包满 → 物品进邮件，邮件附件显示完整名称/品质/强化，领取后属性不丢。
- [ ] 到期 24 小时自动下架，卖家收到邮件，物品可领回；上架费不退。
- [ ] 主动下架同样邮件退回；在售数减 1。
- [ ] 不能购买自己的寄卖；余额不足、背包+邮箱满、已售均有明确提示。
- [ ] 我的寄卖显示在售/已售/已下架/已过期/退回中，剩余时间正确。
- [ ] 960×1500 面板在 1080×1920 画布内不溢出，5 列卡片对齐，手机缩放下按钮可点。

### 10.2 防复制/防刷

- [ ] 同一 uid 不能同时上架两件；第二次返回 `E_ITEM_LOCKED`。
- [ ] 上架后客户端刷新并重新上报 card，服务端不会把该装备复活到背包。
- [ ] 伪造 `tplId` / 改 `rarity` / 超出强化区间 / 非法词条均被 `E_ITEM_INVALID` 拒绝。
- [ ] 同一 `reqId` 重复购买只成交一次；重复上架只生成一条 listing。
- [ ] 同一 listing 并发购买只有一人成功，另一人 `E_SOLD`，无重复扣款。
- [ ] 在售 5 件后第 6 件被拒；每日上架/下架超限被拒。
- [ ] 价格低于 100 或高于品质上限被拒。
- [ ] 拍卖成交不新增金币：`Δ买家 + Δ卖家 + 税 = 0`。

### 10.3 异常/恢复

- [ ] 服务重启后 active 挂单仍可购买；已过期挂单自动退回。
- [ ] 成交中断后重启，按 journal 对账能恢复到“已售+已到账”或“回滚未售”，不出现半成交。
- [ ] 卖家邮箱满时，退回物品不丢失，清邮箱后可重试。
- [ ] 断线重连后 `auctionList` 与钱包状态一致。

---

## 11. 对现有模块的改动点

| 文件 | 改动 | 具体位置/接口 |
|---|---|---|
| `mp/wallet.js` | 增加 `auction_fee/auction_buy/auction_sale/auction_tax` 到 `TX_KINDS`；新增 `transfer`；关键操作 flush | `TX_KINDS`、`apply` 调用方 |
| `mp/store.js` | 新增 `FILES.auctions/escrow/auctionJournal`；`load/flush/stats`；CRUD：`auctionsAll/auctionOf/auctionSave/escrowAdd/escrowOf/escrowUpdate/auctionJournalAdd` | 文件头 `FILES`、`load()`、`flush()`、`stats()` |
| `mp/items.js`（新） | `registerEscrow(pid, meta, snapshot, ref)`、`deliver(itemId, toPid, channel)`、`validateSnapshot(meta)`、`allocClientUid()`、`escrowedOriginUids(pid)` | — |
| `mp/auction.js`（新） | `list/sell/buy/cancel/tick/recover`；`feeOf/priceCap/taxOf`；`journal` | — |
| `mp/mail.js` | `claim` 的装备分支保留快照；`BAG_FULL` 校验；`system` 附件支持 `items[].uid` | `claim()` 第 252-268 行附近 |
| `mp/social.js` | `syncInv` 跳过托管 uid；`locks` 增加拍卖锁；`onPlayerGone` 不清理托管；`UID_BASE` 迁到 `itemflow.js` | `syncInv()`、`lockKey()`、`commit()` 的 `uidSeq` |
| `mp/server.js` | 路由 `auctionList/auctionSell/auctionBuy/auctionCancel`；`hello` 下发 `auctionState` 摘要与 `clientId` 记录；`/health` 增加 `auction` 计数 | `handleMessage()` hall 分支、`hello` |
| `mp/hall.js` | 初始化 `this.auction = new Auction(this)`；`award` 不改（拍卖只收发装备） | `constructor()` |
| `game/js/mp.js` | 新增 `MP.auction` 状态、入口按钮；`MP.applyLoot` 的 `equip` 分支改为 `addEquip(tplId, stats, {uid,enh,affixes})` | `MP.applyLoot()` 第 1888 行附近 |
| `game/js/auction.js`（新） | 列表/上架/我的/购买/下架 UI 与 `Net.on` 处理 | — |
| `index.html` | 脚本数组增加 `js/auction.js` | `files=[...]` |
| `game/css/style.css` | 新增 `.auction-mask/.auction-panel/.auction-*`；960 宽规范 | 文件末尾 |

### 11.1 兼容性

- 旧客户端无 `auction*` 消息：不入口、不推送，不影响现有玩法。
- 旧存档无 `profile.auction*`：默认 0/空，按需补齐。
- 旧 `mail` 附件无 `stats/enh/affixes`：领取时回退 `equipStats(tpl)`，不报错。
- `social.inv` 重建：登录时先加载 `items.escrowedOriginUids(pid)`，再 `syncInv`，顺序不能反。

---

## 12. 观测与运维

- `/health` 增加：`auction.active`、`auction.sold24h`、`auction.escrow`、`auction.tax24h`。
- 每日 04:00 对账：`fee+tax` 与钱包流水、journal 三方比对；差异 >0 告警。
- 管理接口（`QM_ADMIN_TOKEN`）：按 `listingId` 查全链路；强制下架（邮件退回）；冻结可疑账号拍卖权限。
- 关键日志：`[auction] sell/buy/cancel/expire/recover`，含 `pid/listingId/itemId/price/fee/tax`，不打印 token/完整存档。
