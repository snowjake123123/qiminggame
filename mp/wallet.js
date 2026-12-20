/* p49 G2：服务端钱包与经济账本（金币 / 钻石权威）
   - 首次本地资产迁移：一次性、按上限裁剪、walletImportedAt 防重复
   - 所有变动先写 walletTx 流水再改余额；失败不改状态
   - 交易 / 商店 / 掉落 / 竞技 / 洞窟 / 宝箱 / 补偿统一走这里
   - 宝箱领取凭据（chestEnt）由服务端掉落发放，客户端开箱时必须消耗凭据 */
const store = require('./store');

const CAP_GOLD = 1000000;      // 迁移上限：100 万金币
const CAP_DIAMOND = 10000;     // 迁移上限：1 万钻石
const RECENT_KEEP = 100;       // 每个玩家保留的最近流水（展示用）
const TX_KINDS = ['import', 'kill', 'chest', 'arena', 'trade', 'shop', 'talent', 'cave', 'admin', 'compensate', 'mail', 'signin', 'daily',
  /* p66：拍卖行 */
  'auction_fee', 'auction_buy', 'auction_sale', 'auction_tax', 'auction_refund',
  /* p83：摆摊 */
  'stall_buy', 'stall_sale', 'stall_tax', 'stall_refund'];

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function int(v) { return Math.round(Number(v) || 0); }

class Wallet {
  constructor() {
    this.notifier = null;
    this.seq = 0;
  }
  attachNotifier(fn) { this.notifier = fn || null; }
  notify(pid, payload) {
    if (!this.notifier) return;
    try { this.notifier(pid, payload); } catch (e) { console.error('[wallet] notify failed', e.message); }
  }
  state(pid) {
    const p = store.profile(pid);
    return {
      gold: Math.max(0, int(p.gold)),
      diamond: Math.max(0, int(p.diamond)),
      version: Math.max(0, int(p.walletVersion)),
      imported: !!p.walletImportedAt,
      importedAt: p.walletImportedAt || 0
    };
  }
  /* 推送钱包快照；extra.tx 存在时客户端会按流水类型飘字 */
  push(pid, extra) {
    const payload = Object.assign({ t: 'walletState' }, this.state(pid), extra || {});
    this.notify(pid, payload);
    return payload;
  }
  /* 首次迁移：重复调用直接返回现状，不再导入 */
  importOnce(pid, clientGold, clientDiamond) {
    const p = store.profile(pid);
    if (p.walletImportedAt) {
      return { imported: false, state: this.state(pid) };
    }
    const rawGold = Math.max(0, int(clientGold));
    const rawDiamond = Math.max(0, int(clientDiamond));
    const gold = clamp(rawGold, 0, CAP_GOLD);
    const diamond = clamp(rawDiamond, 0, CAP_DIAMOND);
    const now = Date.now();
    p.gold = gold;
    p.diamond = diamond;
    p.walletVersion = 1;
    p.walletImportedAt = now;
    store.updateProfile(pid, { gold: gold, diamond: diamond, walletVersion: 1, walletImportedAt: now });
    const capped = { gold: rawGold > gold, diamond: rawDiamond > diamond };
    this.writeTx(pid, 'import', gold, diamond, 'local-save');
    console.log('[wallet] migrate pid=' + pid + ' gold=' + gold + ' diamond=' + diamond +
      (capped.gold || capped.diamond ? '（已按上限裁剪）' : ''));
    return { imported: true, capped: capped, state: this.state(pid) };
  }
  writeTx(pid, type, gold, diamond, refId, balance) {
    const st = this.state(pid);
    const tx = {
      id: 'w' + Date.now().toString(36) + '-' + (++this.seq),
      pid: pid, type: TX_KINDS.indexOf(type) >= 0 ? type : 'admin',
      gold: int(gold), diamond: int(diamond),
      balanceGold: balance ? balance.gold : st.gold,
      balanceDiamond: balance ? balance.diamond : st.diamond,
      refId: refId == null ? '' : String(refId).slice(0, 64),
      at: Date.now()
    };
    store.addWalletTx(tx);
    return tx;
  }
  /* 原子调整余额：先校验不为负 → 写流水 → 改余额 */
  apply(pid, dGold, dDiamond, type, refId) {
    const p = store.profile(pid);
    const cur = { gold: Math.max(0, int(p.gold)), diamond: Math.max(0, int(p.diamond)) };
    const gold = cur.gold + int(dGold);
    const diamond = cur.diamond + int(dDiamond);
    if (gold < 0) return { ok: false, code: 'NO_GOLD', state: this.state(pid) };
    if (diamond < 0) return { ok: false, code: 'NO_DIAMOND', state: this.state(pid) };
    const tx = this.writeTx(pid, type, int(dGold), int(dDiamond), refId, { gold: gold, diamond: diamond });
    store.updateProfile(pid, { gold: gold, diamond: diamond });
    const state = this.state(pid);
    this.push(pid, { tx: tx });
    return { ok: true, state: state, tx: tx };
  }
  credit(pid, amount, type, refId) {
    const gold = Math.max(0, int(amount && amount.gold));
    const diamond = Math.max(0, int(amount && amount.diamond));
    if (!gold && !diamond) return { ok: true, state: this.state(pid), tx: null };
    return this.apply(pid, gold, diamond, type, refId);
  }
  debit(pid, amount, type, refId) {
    const gold = Math.max(0, int(amount && amount.gold));
    const diamond = Math.max(0, int(amount && amount.diamond));
    if (!gold && !diamond) return { ok: true, state: this.state(pid), tx: null };
    return this.apply(pid, -gold, -diamond, type, refId);
  }
  /* 交易金币互换：双方余额校验通过后一次性结算，写两条 trade 流水 */
  trade(a, b, goldA, goldB, refId) {
    const ga = Math.max(0, int(goldA)), gb = Math.max(0, int(goldB));
    const sa = this.state(a), sb = this.state(b);
    if (sa.gold < ga) return { ok: false, code: 'NO_GOLD', side: 'a' };
    if (sb.gold < gb) return { ok: false, code: 'NO_GOLD', side: 'b' };
    if (!ga && !gb) return { ok: true };
    if (ga || gb) {
      this.apply(a, gb - ga, 0, 'trade', refId);
      this.apply(b, ga - gb, 0, 'trade', refId);
    }
    return { ok: true };
  }
  /* 管理 / 补偿入口：允许负向扣减，但不允许扣成负数 */
  adjust(pid, dGold, dDiamond, reason, type) {
    return this.apply(pid, int(dGold), int(dDiamond), type || 'admin', reason || 'manual');
  }
  recent(pid, limit) {
    return store.walletTxOf(pid, Math.min(RECENT_KEEP, Math.max(1, int(limit) || 50)));
  }

  /* ---------- 宝箱领取凭据 ---------- */
  addChestEnt(pid, level, count) {
    const p = store.profile(pid);
    const lv = clamp(int(level) || 1, 1, 99);
    const n = Math.max(0, int(count));
    if (!n) return;
    p.chestEnt = p.chestEnt || {};
    p.chestEnt[lv] = Math.max(0, int(p.chestEnt[lv])) + n;
    store.updateProfile(pid, { chestEnt: p.chestEnt });
  }
  chestEntOf(pid) {
    const p = store.profile(pid);
    return p.chestEnt || {};
  }
  takeChestEnt(pid, level, count) {
    const p = store.profile(pid);
    const lv = String(clamp(int(level) || 1, 1, 99));
    const have = Math.max(0, int((p.chestEnt || {})[lv]));
    const take = Math.min(have, Math.max(0, int(count)));
    if (take <= 0) return 0;
    p.chestEnt = p.chestEnt || {};
    p.chestEnt[lv] = have - take;
    if (p.chestEnt[lv] <= 0) delete p.chestEnt[lv];
    store.updateProfile(pid, { chestEnt: p.chestEnt });
    return take;
  }
}

module.exports = { Wallet, CAP_GOLD, CAP_DIAMOND, TX_KINDS };
