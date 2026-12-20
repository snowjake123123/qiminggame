/* p51 G3：邮件与离线消息
   - 系统邮件（战报 / 补偿）、奖励附件（金币/钻石/物品/宝箱凭据）
   - 离线私聊、离线好友申请补发；已读状态；容量上限
   - 附件领取走服务端钱包与掉落包，领取幂等，防重复领取 */
const store = require('./store');
const authIds = require('./auth');
/* p91：药水/卷轴/锻造材料附件领取时进入服务端账本（摆摊退回已即时入账的标 granted，不重复） */
const stacks = require('./stacks');

const CAP = Math.max(20, parseInt(process.env.QM_MAIL_CAP || '', 10) || 50);
const TEXT_MAX = 300;
const TITLE_MAX = 24;

function clean(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

class Mail {
  constructor(hall) {
    this.hall = hall;
    this.cap = CAP;
    this.notifier = null;
    this.seq = 0;
  }
  attachNotifier(fn) { this.notifier = fn || null; }
  notify(pid, payload) {
    if (!this.notifier) return;
    try { this.notifier(pid, payload); } catch (e) { console.error('[mail] notify failed', e.message); }
  }
  state(pid) {
    const list = store.mailList(pid);
    let unread = 0;
    for (const m of list) if (!m.read) unread++;
    return { unread: unread, total: list.length, cap: this.cap };
  }
  pushState(pid) {
    const st = this.state(pid);
    this.notify(pid, Object.assign({ t: 'mailState' }, st));
    return st;
  }
  /* 容量控制：达到上限后由 add() 明确拒绝（MAIL_FULL），不做静默淘汰 */
  /* p52：容量上限按规格执行 —— 满 50 封直接拒绝新邮件，绝不静默丢弃旧邮件 */
  add(pid, entry) {
    if (!pid) return { ok: false, code: 'NO_PID' };
    const box = store.mailbox(pid);
    if (box.list.length >= this.cap) {
      const title = clean(entry.title, TITLE_MAX) || '系统邮件';
      /* p54：满箱不再静默 —— 在线玩家收到明确 MAIL_FULL 提示，服务端留日志；admin 入口返回 409 */
      this.notify(pid, {
        t: 'mailFull', code: 'MAIL_FULL', cap: this.cap, title: title,
        msg: '邮箱已满（' + this.cap + ' 封），「' + title + '」未送达，请先领取或删除邮件'
      });
      console.warn('[mail] MAIL_FULL pid=' + pid + ' title=' + title + ' total=' + box.list.length);
      return { ok: false, code: 'MAIL_FULL', cap: this.cap };
    }
    const e = store.mailAdd(pid, {
      kind: entry.kind || 'system',
      from: entry.from || null,
      title: clean(entry.title, TITLE_MAX) || '系统邮件',
      body: clean(entry.body, TEXT_MAX),
      attach: entry.attach || null,
      claimed: false,
      claimedAt: 0,
      refId: entry.refId ? String(entry.refId).slice(0, 64) : '',
      action: entry.action || null
    });
    this.notify(pid, { t: 'mailNew', mail: e });
    this.pushState(pid);
    return { ok: true, mail: e };
  }
  list(pid) {
    const list = store.mailList(pid);
    return list.slice().sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
  }
  read(pid, id) {
    const m = store.mailOf(pid, String(id || ''));
    if (!m) return { ok: false, code: 'NOT_FOUND' };
    if (!m.read) store.mailUpdate(pid, m.id, { read: true });
    this.pushState(pid);
    return { ok: true, mail: store.mailOf(pid, m.id) };
  }
  /* 领取附件：幂等；金币/钻石入钱包，物品进入掉落包，宝箱进凭据 */
  claim(pid, id) {
    const m = store.mailOf(pid, String(id || ''));
    if (!m) return { ok: false, code: 'NOT_FOUND' };
    if (!m.attach) return { ok: false, code: 'NO_ATTACH' };
    if (m.claimed) return { ok: false, code: 'ALREADY', mail: m };
    const a = m.attach;
    /* p66：装备附件领取前先检查装备账本容量，避免领了却写不进去导致强化/词条丢失 */
    const equips = (Array.isArray(a.items) ? a.items : []).filter(function (it) { return it && it.kind === 'equip'; });
    if (equips.length) {
      try {
        if (!require('./inventory').hasRoom(pid)) return { ok: false, code: 'BAG_FULL', mail: m };
      } catch (e) {}
    }
    const gold = Math.max(0, Math.round(Number(a.gold) || 0));
    const diamond = Math.max(0, Math.round(Number(a.diamond) || 0));
    // 先标记已领，再入账；钱包异常时回滚标记，保证下次还能领
    const marked = store.mailUpdate(pid, m.id, { claimed: true, claimedAt: Date.now(), read: true });
    if (!marked) return { ok: false, code: 'NOT_FOUND' };
    /* p95：赛季限定称号附件（幂等写入档案，重复领取不会重复发） */
    if (a.title && a.title.id && a.title.name) {
      try { require('./season').grantTitle(pid, a.title, Date.now()); }
      catch (e) { console.error('[mail] grant title failed', e && e.message); }
    }
    const r = this.hall.wallet.credit(pid, { gold: gold, diamond: diamond }, 'mail', m.id);
    if (!r.ok) {
      // 钱包异常时回滚领取标记，保证下次还能领
      store.mailUpdate(pid, m.id, { claimed: false, claimedAt: 0 });
      return { ok: false, code: r.code || 'WALLET' };
    }
    const items = Array.isArray(a.items) ? a.items.slice(0, 20) : [];
    const lootItems = [];
    /* p52：钥匙附件不进掉落包，直接进服务端钥匙账本
       p66：装备附件保留拍卖快照，领取时由服务端发新 uid 并写入装备账本 */
    for (const it of items) {
      if (!it) continue;
      if (it.kind === 'key') { this.hall.keys.add(pid, it.id, it.count || 1); continue; }
      if ((it.kind === 'potion' || it.kind === 'scroll' || it.kind === 'forge') && !it.granted) {
        try { stacks.grant(pid, it.kind, it.id, it.count || 1); } catch (e) {}
      }
      if (it.kind === 'equip' && this.hall.items && this.hall.items.materializeFromAttachment) {
        const got = this.hall.items.materializeFromAttachment(pid, it);
        if (got) {
          lootItems.push({
            kind: 'equip', tplId: got.tplId, uid: got.uid,
            stats: got.stats, enh: got.enh || 0, affixes: got.affixes || []
          });
          continue;
        }
      }
      lootItems.push(it);
    }
    if (Array.isArray(a.chests)) {
      for (const c of a.chests.slice(0, 10)) {
        this.hall.wallet.addChestEnt(pid, c && c.level, c && c.count);
        lootItems.push({ kind: 'chest', level: Math.max(1, Math.round(Number(c && c.level) || 1)), count: Math.max(1, Math.round(Number(c && c.count) || 1)) });
      }
    }
    const p = this.hall.players.get(pid);
    if (p && lootItems.length) p.send({ t: 'loot', from: 'mail', items: lootItems });
    this.pushState(pid);
    return { ok: true, gold: gold, diamond: diamond, items: lootItems, mail: store.mailOf(pid, m.id) };
  }
  remove(pid, ids) {
    const n = store.mailDelete(pid, ids);
    this.pushState(pid);
    return { ok: true, removed: n };
  }
  /* ---------- 业务入口 ---------- */
  system(pid, opts) {
    return this.add(pid, {
      kind: 'system', title: opts.title || '系统邮件', body: opts.body || '',
      attach: opts.attach || null, refId: opts.refId || ''
    });
  }
  pm(pid, from, text) {
    return this.add(pid, {
      kind: 'pm', from: { pid: from.pid, name: clean(from.name, 12) },
      title: '私聊消息 · ' + clean(from.name, 12),
      body: clean(text, TEXT_MAX),
      /* p93：refId 会原样下发，不能内嵌内部 pid，改用对外 publicId */
      refId: 'pm:' + (authIds.publicIdOf(from.pid) || '')
    });
  }
  /* 离线好友申请：同一个人只保留一条待处理 */
  friendRequest(pid, from) {
    const list = store.mailList(pid);
    const dup = list.find(function (m) {
      return m.kind === 'friend' && m.action && m.action.state === 'pending' && m.action.pid === from.pid;
    });
    if (dup) return { ok: true, mail: dup, dup: true };
    return this.add(pid, {
      kind: 'friend',
      from: { pid: from.pid, name: clean(from.name, 12) },
      title: '好友申请',
      body: clean(from.name, 12) + ' 请求添加你为好友',
      action: { type: 'friend', pid: from.pid, name: clean(from.name, 12), state: 'pending' },
      refId: 'friend:' + (authIds.publicIdOf(from.pid) || '')
    });
  }
  resolveFriend(pid, fromPid, state) {
    const list = store.mailList(pid);
    for (const m of list) {
      if (m.kind === 'friend' && m.action && m.action.pid === fromPid && m.action.state === 'pending') {
        store.mailUpdate(pid, m.id, { read: true, action: Object.assign({}, m.action, { state: state }) });
      }
    }
    this.pushState(pid);
  }
}

module.exports = { Mail, CAP };
