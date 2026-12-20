/* 联机 B2：玩家资料卡 / 交易面板 / 聊天面板
   - 资料卡：公开信息 + 队友可见的详细词条
   - 交易：双栏报价、金币、确认；成交由服务端原子交换后下发
   - 聊天：世界 / 队伍 / 私聊，纯文本渲染（textContent，杜绝 XSS） */
const Social = {
  cardPid: '', card: null, cardNode: null,
  trade: null, tradeNode: null, pick: null, goldInput: 0, tradeWanted: false,
  blocked: new Set(),
  friends: { list: [], reqs: [], loaded: false },
  friendNode: null,
  chat: {
    open: false, node: null, tab: 'world', cur: '', unread: { world: 0, team: 0, dm: {} },
    msgs: { world: [], team: [], dm: {} }, contacts: {}, seen: {}
  },
  fab: null
};

/* ---------- 通用小工具 ---------- */
/* innerHTML 场景统一走这里做 HTML 转义；纯文本渲染请直接用 textContent */
Social.esc = function (v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
};
Social.rarityColor = function (r) {
  const R = (typeof RARITY !== 'undefined' && RARITY[r]) || null;
  return R ? R.color : '#e8d8bd';
};
Social.statLines = function (st) {
  if (!st) return [];
  const out = [];
  const p = function (label, v) { if (v) out.push(label + ' +' + v); };
  p('生命', st.hp);
  if (st.atkMin || st.atkMax) out.push('攻击 +' + (st.atkMin || 0) + '~' + (st.atkMax || 0));
  if (st.defMin || st.defMax) out.push('防御 +' + (st.defMin || 0) + '~' + (st.defMax || 0));
  p('速度', st.spd); p('暴击', st.crit); p('幸运', st.luk);
  return out;
};
Social.closeMask = function (node) {
  if (!node) return;
  node.remove();
  try { Screens.popOverlay(); } catch (e) {}
};

/* ---------- 聊天入口按钮 ---------- */
Social.attach = function () {
  const ui = document.getElementById('ui');
  if (!ui) return;
  if (Social.fab && ui.contains(Social.fab)) { Social.updateBadge(); return; }
  const btn = el('button', 'sc-fab');
  btn.innerHTML = '<span class="sc-fab-ic">聊</span><i class="sc-fab-badge" id="scBadge" style="display:none">0</i>';
  btn.onclick = function (e) { e.stopPropagation(); Audio2.click(); Social.openChat(); };
  ui.appendChild(btn);
  Social.fab = btn;
  Social.updateBadge();
};
Social.totalUnread = function () {
  const u = Social.chat.unread;
  let n = (u.world || 0) + (u.team || 0);
  for (const k in u.dm) n += u.dm[k] || 0;
  return n;
};
Social.updateBadge = function () {
  const n = Social.totalUnread();
  const b = document.getElementById('scBadge');
  if (b) {
    b.style.display = n > 0 ? 'block' : 'none';
    b.textContent = n > 99 ? '99+' : String(n);
  }
  // p46：大厅聊天入口移到顶部功能带，未读角标同步到功能卡
  const c = document.getElementById('mpChatBadge');
  if (c) {
    c.style.display = n > 0 ? 'flex' : 'none';
    c.textContent = n > 99 ? '99+' : String(n);
  }
};

/* ---------- 资料卡 ---------- */
Social.openCard = function (pid) {
  /* p93：他人统一用 publicId 寻址（自己保留内部 pid） */
  const key = (typeof MP !== 'undefined' && MP.peerKey) ? MP.peerKey(pid) : String(pid || '');
  if (!key) return;
  Social.cardPid = key;
  Net.send({ t: 'profileGet', pid: Social.cardPid });
};
Social.onProfileCard = function (m) {
  const got = m && ((typeof MP !== 'undefined' && MP.peerKey) ? MP.peerKey(m.pid) : String(m.pid || ''));
  if (!m || got !== Social.cardPid) return;
  if (!m.card) { toast(m.reason || '该玩家已离开', '#c8b89a'); return; }
  Social.card = m.card;
  Social.renderCard();
};
Social.renderCard = function () {
  const c = Social.card;
  if (!c) return;
  if (Social.cardNode) Social.cardNode.remove();
  const hd = heroDef(c.hero);
  const st = c.base || {};
  const isMate = !!c.mate;
  const gear = c.gear || [];
  const slotOrder = (typeof SLOTS !== 'undefined' ? SLOTS : ['weapon', 'armor', 'helmet', 'shoe', 'necklace', 'ring']);
  const gearMap = {};
  gear.forEach(function (g) { gearMap[g.slot] = g; });
  const gearHTML = slotOrder.map(function (slot) {
    const g = gearMap[slot];
    const nm = (typeof SLOT_NAME !== 'undefined' && SLOT_NAME[slot]) || slot;
    if (!g) return '<div class="sc-gear empty"><i>' + nm + '</i><span>—</span></div>';
    return '<div class="sc-gear"><i>' + nm + '</i><span style="color:' + Social.rarityColor(g.rarity) + '">' +
      (g.name || '装备') + (g.enh ? ' +' + g.enh : '') + '</span></div>';
  }).join('');
  let mateHTML = '';
  if (isMate) {
    const hp = Math.max(0, Math.round(c.hp || 0)), hpMax = Math.max(1, Math.round(c.hpMax || 1));
    const ratio = clamp(hp / hpMax, 0, 1);
    const tal = c.talents || {};
    const detail = (c.detail || []).map(function (d) {
      const lines = Social.statLines(d.stats);
      if (!lines.length) return '';
      return '<div class="sc-affix"><b>' + (d.name || '装备') + (d.enh ? ' +' + d.enh : '') + '</b><span>' + lines.join(' · ') + '</span></div>';
    }).filter(Boolean).join('') || '<div class="sc-dim">暂无词条加成</div>';
    mateHTML =
      '<div class="sc-mate">' +
        '<div class="sc-hpbar"><i style="width:' + (ratio * 100) + '%"></i><span>' + fmt(hp) + ' / ' + fmt(hpMax) + '</span></div>' +
        '<div class="sc-talents">' +
          '<span>刀意 ' + (tal.atk || 0) + '</span><span>守心 ' + (tal.def || 0) + '</span><span>生机 ' + (tal.hp || 0) + '</span>' +
        '</div>' +
        '<div class="sc-affix-list">' + detail + '</div>' +
      '</div>';
  }
  const blocked = Social.blocked.has(String(Social.cardPid));
  const mask = el('div', 'modal-mask sc-mask');
  mask.innerHTML =
    '<div class="panel modal sc-card">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="sc-card-head">' +
        '<i class="sc-hero-dot" style="background:' + hd.tone + '"></i>' +
        '<div class="sc-card-id"><div class="sc-name">' + Social.esc(c.name) + '</div>' +
        '<div class="sc-sub">' + hd.name + ' · ' + hd.tag + ' · 第 ' + (c.floor || '?') + ' 层</div></div>' +
        '<div class="sc-state">' + (c.status === 'battle' ? '战斗中' : c.status === 'down' ? '倒地' : '探索中') + '</div>' +
      '</div>' +
      '<div class="sc-power"><span>战力</span><b>' + fmt(c.power || 0) + '</b><span>等级</span><b>' + (c.level || 1) + '</b>' +
        '<span>在线</span><b style="color:' + (c.online ? '#7fe0b0' : '#8a7356') + '">' + (c.online ? '在线' : '离线') + '</b></div>' +
      '<div class="sc-lvbar"><span>经验</span><i><em style="width:' + Math.max(0, Math.min(100, (c.exp || 0) / Math.max(1, c.expNeed || 100) * 100)) + '%"></em></i><b>' + (c.exp || 0) + ' / ' + (c.expNeed || 100) + '</b></div>' +
      '<div class="sc-sec-t">基础属性</div>' +
      '<div class="sc-stats">' +
        '<div><i>生命上限</i><b>' + fmt(st.hpMax || 0) + '</b></div>' +
        '<div><i>攻击</i><b>' + fmt(st.atkMin || 0) + '~' + fmt(st.atkMax || 0) + '</b></div>' +
        '<div><i>防御</i><b>' + fmt(st.defMin || 0) + '~' + fmt(st.defMax || 0) + '</b></div>' +
        '<div><i>速度</i><b>' + fmt(st.spd || 0) + '</b></div>' +
        '<div><i>暴击</i><b>' + fmt(st.crit || 0) + '%</b></div>' +
        '<div><i>幸运</i><b>' + fmt(st.luk || 0) + '</b></div>' +
      '</div>' +
      '<div class="sc-sec-t">装备概览</div>' +
      '<div class="sc-gears">' + gearHTML + '</div>' +
      (isMate ? '<div class="sc-sec-t">队友可见 · 详细</div>' + mateHTML : '<div class="sc-dim sc-mate-hint">详细词条、天赋与当前血量仅队友可见</div>') +
      '<div class="sc-card-btns">' +
        '<button class="btn sm gold" id="scArena">发起挑战</button>' +
        '<button class="btn sm ghost" id="scDm">私聊</button>' +
        '<button class="btn sm ghost" id="scFriend">' + (c.friend ? '删除好友' : (c.friendReq ? '接受好友' : (c.friendIn ? '已申请' : '加好友'))) + '</button>' +
        '<button class="btn sm ghost" id="scTeam">邀请组队</button>' +
        '<button class="btn sm gold" id="scTrade">交易</button>' +
        '<button class="btn sm ghost" id="scBlock">' + (blocked ? '取消屏蔽' : '屏蔽') + '</button>' +
        '<button class="btn sm red" id="scReport">举报</button>' +
        '<button class="btn sm ghost" id="scCardClose">关闭</button>' +
      '</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  Social.cardNode = mask;
  mask.querySelector('#scCardClose').onclick = function () { Audio2.click(); Social.closeCard(); };
  mask.onclick = function (e) { if (e.target === mask) Social.closeCard(); };
  mask.querySelector('#scArena').onclick = function () {
    Audio2.click();
    if (typeof MP === 'undefined') return;
    if (MP.combatMode !== 'turn' && !MP.arenaMap) { toast('请在竞技场地图内发起挑战', '#ffb08a'); return; }
    Net.send({ t: 'arenaChallenge', pid: Social.cardPid });
    Social.closeCard();
  };
  mask.querySelector('#scDm').onclick = function () {
    Audio2.click();
    const pid = Social.cardPid;
    Social.closeCard();
    Social.openChat('dm', pid, c.name);
  };
  mask.querySelector('#scFriend').onclick = function () {
    Audio2.click();
    const pid = Social.cardPid;
    const name = c.name || '玩家';
    if (c.friend) {
      Screens.confirm({
        title: '删除好友',
        sub: name,
        body: '<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">删除后双方好友关系同时解除，<br>历史私聊记录仍会保留。</div>',
        ok: '删除好友', cancel: '再想想',
        onOk: function () { Net.send({ t: 'friendDel', pid: pid }); }
      });
      return;
    }
    if (c.friendReq) { Net.send({ t: 'friendAccept', fromPid: pid }); Social.closeCard(); return; }
    if (c.friendIn) { toast('好友申请已发送，等待对方通过', '#e0aa3c'); return; }
    Net.send({ t: 'friendAdd', pid: pid });
    Social.closeCard();
  };
  mask.querySelector('#scTeam').onclick = function () {
    Audio2.click();
    if (Social.blocked.has(String(Social.cardPid))) { toast('已屏蔽该玩家，取消屏蔽后才能组队', '#ffb08a'); return; }
    if (MP.team && (MP.team.members || []).some(function (x) { return x.pid === Social.cardPid; })) {
      toast('对方已在你的队伍中', '#7fe0b0'); return;
    }
    Net.send({ t: 'teamInvite', pid: Social.cardPid });
    Social.closeCard();
  };
  mask.querySelector('#scTrade').onclick = function () {
    Audio2.click();
    if (Social.card && Social.card.bot) { toast('对方拒绝了交易', '#ffb08a'); return; }
    if (Social.blocked.has(String(Social.cardPid))) { toast('已屏蔽该玩家，取消屏蔽后才能交易', '#ffb08a'); return; }
    Social.tradeWanted = true;
    Net.send({ t: 'tradeAsk', pid: Social.cardPid, card: MP.cardInfo() });
    Social.closeCard();
  };
  mask.querySelector('#scBlock').onclick = function () {
    Audio2.click();
    const on = !Social.blocked.has(String(Social.cardPid));
    Net.send({ t: 'blockSet', pid: Social.cardPid, on: on });
  };
  mask.querySelector('#scReport').onclick = function () { Audio2.click(); Social.openReport(Social.cardPid, c.name); };
};
Social.closeCard = function () {
  if (Social.cardNode) { Social.cardNode.remove(); Social.cardNode = null; }
  // 清空目标：避免关闭后迟到的资料卡回包把面板又弹回来
  Social.cardPid = '';
  Social.card = null;
};
/* 举报：选择原因后落盘 */
Social.openReport = function (pid, name) {
  const reasons = ['言语辱骂', '广告刷屏', '恶意挂机', '作弊/利用漏洞'];
  const mask = el('div', 'modal-mask sc-mask');
  mask.innerHTML = '<div class="panel modal" style="width:760px">' +
    '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
    '<h3>举 报</h3><div class="msub">对象：' + Social.esc(name || '玩家') + '</div>' +
    '<div class="sc-report-list" id="scRList">' +
      reasons.map(function (r, i) { return '<button class="btn ghost sc-report-btn" data-r="' + i + '">' + r + '</button>'; }).join('') +
    '</div>' +
    '<div class="mfoot"><button class="btn ghost" id="scRCancel">取消</button></div>' +
  '</div>';
  document.getElementById('ui').appendChild(mask);
  mask.querySelector('#scRCancel').onclick = function () { mask.remove(); };
  mask.querySelectorAll('.sc-report-btn').forEach(function (b) {
    b.onclick = function () {
      const r = reasons[parseInt(b.dataset.r, 10)];
      Net.send({ t: 'reportSend', pid: pid, reason: r });
      mask.remove();
      toast('举报已提交', '#7fe0b0');
    };
  });
};

/* ---------- 交易 ---------- */
Social.onTradeAsk = function (m) {
  if (!m || !m.fromPid) return;
  // B2-02：屏蔽后交易一并拦截，直接拒绝且不打扰被屏蔽方
  if (Social.blocked.has(String(m.fromPid))) {
    Net.send({ t: 'tradeAnswer', fromPid: m.fromPid, ok: false });
    return;
  }
  Screens.confirm({
    title: '交 易 请 求',
    sub: '来自 ' + (m.fromName || '同层玩家'),
    body: '<div style="text-align:center;font-size:27px;line-height:1.9;color:#e8d8bd">' +
      '<span style="color:' + heroDef(m.fromHero).tone + '">' + Social.esc(m.fromName || '玩家') + '</span> 想与你交易。<br>' +
      '双方放入装备与金币，都确认后由服务端一次性交换。</div>',
    ok: '接 受', cancel: '拒 绝',
    onOk: function () { Social.tradeWanted = true; Net.send({ t: 'tradeAnswer', fromPid: m.fromPid, ok: true, card: MP.cardInfo() }); },
    onCancel: function () { Net.send({ t: 'tradeAnswer', fromPid: m.fromPid, ok: false }); }
  });
};
Social.onTradeResult = function (m) {
  if (!m || m.ok !== false) return;
  toast(Social.esc(m.name || '对方') + ' 拒绝了交易请求', '#ffb08a');
};
Social.onTradeErr = function (m) {
  if (!m || !m.msg) return;
  toast(m.msg, '#ffb08a');
};
Social.onTradeState = function (m) {
  if (!m || !m.a || !m.b) return;
  // 已取消/已关闭后迟到的状态不再把面板弹回来
  if (!Social.trade && !Social.tradeWanted) return;
  if (m.state === 'done') {
    Social.applyTrade(m);
    Social.trade = m;
    Social.renderTrade('交易完成', true);
    setTimeout(function () { if (Social.trade && Social.trade.state === 'done') Social.closeTrade(); }, 2600);
    return;
  }
  if (m.state === 'cancelled') {
    const why = m.reason === 'timeout' ? '交易超时，已自动取消'
      : m.reason === 'offline' ? '对方掉线，交易已取消'
      : m.reason === 'leave' ? '对方离开本层，交易已取消' : '交易已取消';
    Social.closeTrade();
    toast(why, '#ffb08a');
    return;
  }
  const prev = Social.trade;
  const changed = !prev || prev.id !== m.id;
  if (changed) Social.tradeWanted = true;
  if (!changed) {
    // B2-03：对方改价会由服务端清空我的确认态，必须明确提示并要求重新确认
    const me = m.a.pid === MP.pid ? 'a' : 'b';
    const pMine = me === 'a' ? prev.a : prev.b;
    const pOther = me === 'a' ? prev.b : prev.a;
    const nOther = me === 'a' ? m.b : m.a;
    const nMine = me === 'a' ? m.a : m.b;
    const otherChanged = JSON.stringify([(pOther.items || []).map(function (x) { return x.uid; }), pOther.gold || 0]) !==
      JSON.stringify([(nOther.items || []).map(function (x) { return x.uid; }), nOther.gold || 0]);
    if (otherChanged && pMine.ready && !nMine.ready) {
      toast('对方修改了报价，请重新确认', '#ffd28a');
    }
  }
  Social.trade = m;
  if (changed) { Social.pick = null; Social.goldInput = null; Social.lastSig = ''; }
  Social.renderTrade();
};
Social.tradeMe = function () {
  const t = Social.trade;
  if (!t) return { mine: null, other: null, me: 'a' };
  const me = t.a.pid === MP.pid ? 'a' : 'b';
  return { mine: me === 'a' ? t.a : t.b, other: me === 'a' ? t.b : t.a, me: me };
};
Social.myOffer = function () {
  const t = Social.trade;
  const info = Social.tradeMe();
  const mine = info.mine;
  if (!mine) return { items: [], gold: 0 };
  if (!Social.pick) Social.pick = new Set((mine.items || []).map(function (i) { return String(i.uid); }));
  if (Social.goldInput == null) Social.goldInput = mine.gold || 0;
  return { items: Array.from(Social.pick), gold: Social.goldInput || 0 };
};
Social.closeTrade = function () {
  if (Social.tradeNode) { Social.tradeNode.remove(); Social.tradeNode = null; }
  Social.trade = null; Social.pick = null; Social.goldInput = null; Social.tradeWanted = false;
};
Social.applyTrade = function (m) {
  const gave = m.gave || { uids: [], gold: 0 };
  const got = m.got || { items: [], gold: 0 };
  let removed = 0, added = 0;
  (gave.uids || []).forEach(function (uid) { if (Social.removeItemByUid(uid)) removed++; });
  // p49 G2：金币由服务端交易结算并推送 walletState，客户端不再本地加减
  (got.items || []).forEach(function (it) {
    if (!it || it.tplId == null) return;
    const tpl = eqTpl(it.tplId);
    addStack({
      kind: 'equip', tplId: it.tplId,
      stats: it.stats || equipStats(tpl),
      enh: it.enh || 0,
      uid: Number(it.uid) || it.uid,
      affixes: Array.isArray(it.affixes) ? it.affixes : [],
      count: 1
    });
    added++;
  });
  touch(); save();
  // 背包与金币变了：把最新快照同步给服务端，保持交易/资料卡一致
  if (typeof MP !== 'undefined' && MP.active && MP.sendStats) MP.sendStats(true);
  if (typeof MP !== 'undefined' && MP.syncInventory) MP.syncInventory();
  if (typeof MapScreen !== 'undefined' && MapScreen.updateHud) { try { MapScreen.updateHud(); } catch (e) {} }
  const parts = [];
  if (added) parts.push('获得 ' + added + ' 件装备');
  if (got.gold) parts.push('获得 ' + fmt(got.gold) + ' 金币');
  if (gave.gold) parts.push('支付 ' + fmt(gave.gold) + ' 金币');
  toast('交易完成' + (parts.length ? ' · ' + parts.join(' · ') : ''), '#7fe0b0');
};
Social.removeItemByUid = function (uid) {
  const key = String(uid);
  let ok = false;
  if (typeof SLOTS !== 'undefined') {
    SLOTS.forEach(function (slot) {
      const it = S.equipped[slot];
      if (it && String(it.uid) === key) { S.equipped[slot] = null; ok = true; }
    });
  }
  for (let i = S.bag.length - 1; i >= 0; i--) {
    const b = S.bag[i];
    if (b && b.kind === 'equip' && String(b.uid) === key) {
      if ((b.count || 1) > 1) b.count -= 1;
      else S.bag.splice(i, 1);
      ok = true;
    }
  }
  return ok;
};
Social.bagEquips = function () {
  const out = [];
  (S.bag || []).forEach(function (b) {
    if (!b || b.kind !== 'equip' || b.tplId == null) return;
    if (!b.uid) return;
    const tpl = eqTpl(b.tplId);
    out.push({ uid: String(b.uid), name: tpl.name, rarity: tpl.rarity, enh: b.enh || 0, tplId: b.tplId });
  });
  return out;
};
Social.renderTrade = function (title, done) {
  const t = Social.trade;
  if (!t) return;
  const info = Social.tradeMe();
  const mine = info.mine || { items: [], gold: 0, ready: false, name: '你' };
  const other = info.other || { items: [], gold: 0, ready: false, name: '对方' };
  const bag = Social.bagEquips();
  const bagMap = {};
  bag.forEach(function (b) { bagMap[b.uid] = b; });
  // 本地选择即当前报价：点击背包立即生效并同步服务端，面板即时反馈
  if (!Social.pick) {
    Social.pick = new Set((mine.items || []).map(function (i) { return String(i.uid); }));
  }
  const picked = Social.pick;
  const serverMap = {};
  (mine.items || []).forEach(function (i) { serverMap[String(i.uid)] = i; });
  const mineItems = Array.from(picked).map(function (uid) {
    const it = serverMap[uid] || bagMap[uid];
    if (!it) return '';
    return '<span class="sc-chip" style="border-color:' + Social.rarityColor(it.rarity) + '">' +
      Social.esc(it.name || '装备') + (it.enh ? ' +' + it.enh : '') +
      (done ? '' : '<button class="sc-chip-x" data-rm="' + uid + '" title="移出报价">×</button>') +
      '</span>';
  }).filter(Boolean).join('') || '<span class="sc-dim">未放装备</span>';
  const otherItems = (other.items || []).map(function (i) { return Social.chipHTML(i); }).join('') || '<span class="sc-dim">未放装备</span>';
  const bagHTML = bag.length ? bag.map(function (b) {
    const on = picked.has(b.uid);
    return '<button class="sc-bag-item' + (on ? ' on' : '') + '" data-uid="' + b.uid + '">' +
      '<span style="color:' + Social.rarityColor(b.rarity) + '">' + Social.esc(b.name) + (b.enh ? ' +' + b.enh : '') + '</span>' +
      '<i>' + (on ? '已放入' : '放入') + '</i></button>';
  }).join('') : '<div class="sc-dim">背包里没有可交易的装备</div>';
  const gold = Social.goldInput == null ? (mine.gold || 0) : Social.goldInput;
  const body =
    '<div class="sc-trade-grid">' +
      '<div class="sc-col">' +
        '<div class="sc-col-h"><span>你的报价</span><i>' + (mine.ready ? '已确认' : '待确认') + '</i></div>' +
        '<div class="sc-offer" id="scMineItems">' + mineItems + '</div>' +
        '<div class="sc-gold"><span>金币</span><input id="scGold" type="number" min="0" step="1" value="' + gold + '"' + (done ? ' disabled' : '') + '><i>持有 ' + fmt(S.gold || 0) + '</i></div>' +
        '<div class="sc-col-h" style="margin-top:8px"><span>背包装备</span><i>最多 6 件</i></div>' +
        '<div class="sc-bag" id="scBag">' + bagHTML + '</div>' +
      '</div>' +
      '<div class="sc-col">' +
        '<div class="sc-col-h"><span>' + Social.esc(other.name || '对方') + ' 的报价</span><i>' + (other.ready ? '已确认' : '待确认') + '</i></div>' +
        '<div class="sc-offer">' + otherItems + '</div>' +
        '<div class="sc-gold"><span>金币</span><b>' + fmt(other.gold || 0) + '</b></div>' +
        '<div class="sc-trade-tip">双方都确认后由服务端原子交换：<br>先复核 uid 归属与金币，再一次性改归属，<br>中途拒绝 / 掉线 / 超时都会解锁。</div>' +
      '</div>' +
    '</div>' +
    '<div class="mfoot">' +
      '<button class="btn ghost" id="scTradeCancel">取消交易</button>' +
      '<button class="btn gold" id="scTradeOk"' + (done ? ' disabled' : '') + '>' + (mine.ready ? '等待对方确认' : '确认报价') + '</button>' +
    '</div>';
  if (!Social.tradeNode) {
    const mask = el('div', 'modal-mask sc-mask');
    mask.innerHTML = '<div class="panel modal sc-trade" id="scTradePanel"></div>';
    document.getElementById('ui').appendChild(mask);
    Social.tradeNode = mask;
    mask.onclick = function (e) { if (e.target === mask) Social.requestCancel(); };
  }
  const panel = Social.tradeNode.querySelector('#scTradePanel');
  panel.innerHTML = '<h3>' + (title || '交 易') + '</h3>' +
    '<div class="msub">双方确认后自动成交 · 单方最多 6 件装备</div>' + body;
  const goldInput = panel.querySelector('#scGold');
  if (goldInput) {
    goldInput.oninput = function (e) {
      const v = Math.max(0, Math.min(S.gold || 0, Math.round(Number(e.target.value) || 0)));
      Social.goldInput = v;
    };
    goldInput.onblur = function (e) {
      const v = Math.max(0, Math.min(S.gold || 0, Math.round(Number(e.target.value) || 0)));
      e.target.value = v;
    };
  }
  const bagNode = panel.querySelector('#scBag');
  if (bagNode) bagNode.onclick = function (e) {
    const b = e.target.closest('.sc-bag-item');
    if (!b) return;
    if (!Social.pick) Social.pick = new Set();
    const uid = b.dataset.uid;
    if (Social.pick.has(uid)) Social.pick.delete(uid);
    else {
      if (Social.pick.size >= 6) { toast('一次最多放 6 件装备', '#ffb08a'); return; }
      Social.pick.add(uid);
    }
    Audio2.click();
    Social.renderTrade(title, done);
    Social.sendOffer();
  };
  // 报价栏的 × ：把装备移出报价并立即同步给对方
  const mineBox = panel.querySelector('#scMineItems');
  if (mineBox) mineBox.onclick = function (e) {
    const x = e.target.closest('[data-rm]');
    if (!x || !Social.pick) return;
    Social.pick.delete(x.dataset.rm);
    Audio2.click();
    Social.renderTrade(title, done);
    Social.sendOffer();
  };
  const cancelBtn = panel.querySelector('#scTradeCancel');
  if (cancelBtn) cancelBtn.onclick = function () { Audio2.click(); Social.requestCancel(); };
  const okBtn = panel.querySelector('#scTradeOk');
  if (okBtn) okBtn.onclick = function () {
    Audio2.click();
    if (done) return;
    const off = Social.myOffer();
    const sig = JSON.stringify(off);
    if (sig !== Social.lastSig) {
      Net.send({ t: 'tradeOffer', items: off.items, gold: off.gold, card: MP.cardInfo() });
      Social.lastSig = sig;
    }
    Net.send({ t: 'tradeReady', ready: true, card: MP.cardInfo() });
  };
};
/* 把当前选择作为报价发给服务端：对方的下一次 tradeState 就能看到 */
Social.sendOffer = function () {
  if (!Social.trade) return;
  const off = Social.myOffer();
  Social.lastSig = JSON.stringify(off);
  Net.send({ t: 'tradeOffer', items: off.items, gold: off.gold, card: MP.cardInfo() });
};
Social.chipHTML = function (i) {
  return '<span class="sc-chip" style="border-color:' + Social.rarityColor(i.rarity) + '">' +
    Social.esc(i.name || '装备') + (i.enh ? ' +' + i.enh : '') + '</span>';
};
Social.requestCancel = function () {
  Net.send({ t: 'tradeCancel' });
  Social.closeTrade();
};

/* ---------- p26：大厅聊天窗口（固定尺寸，挂 body，不随舞台缩放） ---------- */
Social.lobbyChat = null;
Social.mountLobbyChat = function () {
  if (Social.lobbyChat && document.body.contains(Social.lobbyChat)) {
    Social.renderLobbyChat();
    return;
  }
  const dock = el('div', 'mp-chat-dock folded');
  dock.innerHTML =
    '<div class="mpc-panel">' +
      '<div class="mpc-head"><b>大 厅 聊 天</b><span>世界频道</span>' +
        '<button class="mpc-min" id="mpcMin" title="展开 / 收起">聊</button></div>' +
      '<div class="mpc-body" id="mpcBody"></div>' +
      '<div class="mpc-foot">' +
        '<input id="mpcInput" maxlength="120" placeholder="对全服说点什么…" autocomplete="off">' +
        '<button class="btn sm gold" id="mpcSend">发送</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(dock);
  Social.lobbyChat = dock;
  // p43：默认折叠成右上角小胶囊；展开为居中浮层，不再压住竞技场/排行榜/聊天/返回主页入口
  const fold = function (on) {
    const folded = on == null ? !dock.classList.contains('folded') : !!on;
    dock.classList.toggle('folded', folded);
    const btn = dock.querySelector('#mpcMin');
    if (btn) btn.textContent = folded ? '聊' : '—';
  };
  Social.foldLobbyChat = fold;
  const send = function () { Social.sendLobbyChat(); };
  dock.querySelector('#mpcSend').onclick = function (e) { e.stopPropagation(); Audio2.click(); send(); };
  dock.querySelector('#mpcInput').onkeydown = function (e) {
    e.stopPropagation();
    if (e.key === 'Enter') send();
  };
  dock.querySelector('#mpcMin').onclick = function (e) {
    e.stopPropagation();
    fold();
  };
  dock.querySelector('.mpc-head').onclick = function (e) {
    e.stopPropagation();
    if (dock.classList.contains('folded')) fold(false);
  };
  dock.onclick = function (e) {
    // 点击浮层外的暗色遮罩收起聊天
    if (e.target === dock) fold(true);
  };
  Net.send({ t: 'chatHistory', ch: 'world' });
  Social.renderLobbyChat();
};
Social.renderLobbyChat = function () {
  const dock = Social.lobbyChat;
  if (!dock) return;
  const body = dock.querySelector('#mpcBody');
  if (!body) return;
  const list = (Social.chat.msgs.world || []).slice(-40);
  body.innerHTML = list.length ? list.map(function (m) {
    const mine = !!(m.from && MP.isSelf(m.from.pid));
    return '<div class="mpc-msg' + (mine ? ' mine' : '') + '">' +
      '<b>' + Social.esc((m.from && m.from.name) || '玩家') + '</b>' +
      '<span>' + Social.esc(m.text || '') + '</span></div>';
  }).join('') : '<div class="mpc-empty">还没有人说话，先打个招呼吧。</div>';
  body.scrollTop = body.scrollHeight;
};
Social.appendLobbyChat = function (m) {
  const dock = Social.lobbyChat;
  if (!dock) return;
  const body = dock.querySelector('#mpcBody');
  if (!body) return;
  const empty = body.querySelector('.mpc-empty');
  if (empty) empty.remove();
  const div = document.createElement('div');
  const mine = !!(m.from && MP.isSelf(m.from.pid));
  div.className = 'mpc-msg' + (mine ? ' mine' : '');
  div.innerHTML = '<b>' + Social.esc((m.from && m.from.name) || '玩家') + '</b>' +
    '<span>' + Social.esc(m.text || '') + '</span>';
  body.appendChild(div);
  while (body.children.length > 60) body.removeChild(body.firstChild);
  body.scrollTop = body.scrollHeight;
};
Social.sendLobbyChat = function () {
  const dock = Social.lobbyChat;
  if (!dock) return;
  const inp = dock.querySelector('#mpcInput');
  const text = (inp.value || '').trim();
  if (!text) return;
  Net.send({ t: 'chatSend', ch: 'world', text: text });
  inp.value = '';
};
Social.unmountLobbyChat = function () {
  if (Social.lobbyChat) { Social.lobbyChat.remove(); Social.lobbyChat = null; }
};

/* ---------- 好友 ---------- */
Social.heroTone = function (hero) {
  try { return heroDef(hero).tone; } catch (e) { return '#e8d8bd'; }
};
/* 在线状态与所在层：大厅候场显示「大厅」，楼层内显示层数，离线只显示离线 */
Social.friendWhere = function (f) {
  if (!f || !f.online) return '离线';
  if (f.bot) return 'AI · ' + (f.floor ? '第 ' + f.floor + ' 层' : '大厅');
  return f.floor ? '在线 · 第 ' + f.floor + ' 层' : '在线 · 大厅';
};
Social.updateFriendBadge = function () {
  const n = (Social.friends.reqs || []).length;
  const b = document.getElementById('mpFriendBadge');
  if (b) {
    b.style.display = n > 0 ? 'flex' : 'none';
    b.textContent = n > 99 ? '99+' : String(n);
  }
};
Social.onFriendList = function (m) {
  if (!m) return;
  Social.friends.list = Array.isArray(m.friends) ? m.friends : [];
  Social.friends.reqs = Array.isArray(m.requests) ? m.requests : [];
  Social.friends.loaded = true;
  Social.updateFriendBadge();
  // 面板已打开时热更新，好友上下线 / 进层无需手动刷新
  if (Social.friendNode && Social.friendNode.isConnected) Social.renderFriends();
};
Social.openFriends = function () {
  if (typeof Net === 'undefined' || !Net.connected) { toast('未连接服务器，暂时无法使用好友', '#ffb08a'); return; }
  Net.send({ t: 'friendList' });
  Social.renderFriends();
};
Social.closeFriends = function () {
  if (Social.friendNode) { Social.friendNode.remove(); Social.friendNode = null; }
  if (Social._friendEsc) { Screens.removeEsc(Social._friendEsc); Social._friendEsc = null; }
};
Social.renderFriends = function () {
  if (!document.getElementById('ui')) return;
  if (Social.friendNode) Social.friendNode.remove();
  const list = Social.friends.list || [];
  const reqs = Social.friends.reqs || [];
  const online = list.filter(function (f) { return f.online; }).length;
  const rowHTML = function (f) {
    const nm = Social.esc(f.name || '玩家');
    return '<div class="sc-fr-row">' +
      '<i class="sc-fr-dot' + (f.online ? ' on' : '') + '"></i>' +
      '<div class="sc-fr-id"><b style="color:' + Social.heroTone(f.hero) + '">' + nm +
        (f.bot ? '<em class="sc-fr-ai">AI</em>' : '') + '</b>' +
        '<span>' + Social.esc(Social.friendWhere(f)) + '</span></div>' +
      ((f.unread || 0) > 0 ? '<i class="sc-fr-unread">' + f.unread + '</i>' : '') +
      '<button class="btn sm ghost sc-fr-act" data-dm="' + Social.esc(f.pid) + '" data-name="' + nm + '">私聊</button>' +
      '<button class="btn sm red sc-fr-act" data-del="' + Social.esc(f.pid) + '" data-name="' + nm + '">删除</button>' +
    '</div>';
  };
  const reqHTML = function (f) {
    const nm = Social.esc(f.name || '玩家');
    return '<div class="sc-fr-row req">' +
      '<i class="sc-fr-dot on"></i>' +
      '<div class="sc-fr-id"><b style="color:' + Social.heroTone(f.hero) + '">' + nm + '</b>' +
        '<span>请求添加你为好友 · ' + Social.esc(Social.friendWhere(f)) + '</span></div>' +
      '<button class="btn sm gold sc-fr-act" data-acc="' + Social.esc(f.pid) + '">接受</button>' +
      '<button class="btn sm ghost sc-fr-act" data-rej="' + Social.esc(f.pid) + '">拒绝</button>' +
    '</div>';
  };
  const body =
    (reqs.length
      ? '<div class="sc-fr-sec">好友申请 <b>' + reqs.length + '</b></div><div class="sc-fr-list">' + reqs.map(reqHTML).join('') + '</div>'
      : '') +
    '<div class="sc-fr-sec">我的好友 <b>' + list.length + '</b><span>在线 ' + online + '</span></div>' +
    (list.length
      ? '<div class="sc-fr-list">' + list.map(rowHTML).join('') + '</div>'
      : '<div class="sc-fr-empty">还没有好友。<br>在同层点击玩家打开资料卡，或在大厅邀请后点「加好友」。</div>') +
    '<div class="mp-tm-tip">好友关系与在线状态由服务端保存；删除好友对双方同时生效。</div>';
  const layer = document.createElement('div');
  layer.id = 'scFriendDlg';
  layer.className = 'mp-tm-layer';
  layer.innerHTML =
    '<div class="mp-tm-panel mp-friend-panel">' +
      '<div class="mp-tm-head"><b>好 友</b><span>在线 ' + online + ' / 共 ' + list.length + ' 人' +
        (reqs.length ? ' · 待处理 ' + reqs.length : '') + '</span>' +
        '<button class="mp-tm-x" id="scFrX" title="关闭">×</button></div>' +
      '<div class="mp-tm-body sc-fr-body">' + body + '</div>' +
      '<div class="mp-tm-foot"><button class="btn ghost" id="scFrClose">关 闭</button></div>' +
    '</div>';
  document.getElementById('ui').appendChild(layer);
  Social.friendNode = layer;
  // 与其它弹窗一致：× / ESC / 点遮罩 都能关闭
  Social._friendEsc = Screens.pushEsc(function () { Social.closeFriends(); return true; });
  layer.onclick = function (e) {
    if (e.target === layer) { Social.closeFriends(); return; }
    const dm = e.target.closest('[data-dm]');
    if (dm) {
      Audio2.click();
      const pid = dm.dataset.dm, name = dm.dataset.name || '';
      Social.closeFriends();
      Social.openChat('dm', pid, name);
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      Audio2.click();
      const pid = del.dataset.del, name = del.dataset.name || '好友';
      Screens.confirm({
        title: '删除好友',
        sub: name,
        body: '<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">删除后双方好友关系同时解除，<br>历史私聊记录仍会保留。</div>',
        ok: '删除好友', cancel: '再想想',
        onOk: function () { Net.send({ t: 'friendDel', pid: pid }); }
      });
      return;
    }
    const acc = e.target.closest('[data-acc]');
    if (acc) { Audio2.click(); Net.send({ t: 'friendAccept', fromPid: acc.dataset.acc }); return; }
    const rej = e.target.closest('[data-rej]');
    if (rej) { Audio2.click(); Net.send({ t: 'friendReject', fromPid: rej.dataset.rej }); return; }
  };
  layer.querySelector('#scFrX').onclick = function () { Audio2.click(); Social.closeFriends(); };
  layer.querySelector('#scFrClose').onclick = function () { Audio2.click(); Social.closeFriends(); };
};

/* ---------- 聊天 ---------- */
Social.openChat = function (tab, to, name) {
  if (to) {
    to = (typeof MP !== 'undefined' && MP.peerKey) ? MP.peerKey(to) : String(to);
    Social.chat.cur = String(to);
    if (name) Social.chat.contacts[String(to)] = name;
    if (Social.chat.unread.dm[String(to)]) { Social.chat.unread.dm[String(to)] = 0; Social.updateBadge(); }
    tab = 'dm';
  }
  if (tab) Social.chat.tab = tab;
  Social.chat.open = true;
  Social.renderChat();
  Social.loadTab();
};
Social.loadTab = function () {
  const c = Social.chat;
  if (c.tab === 'dm') {
    if (c.cur) Net.send({ t: 'chatHistory', ch: 'dm', to: c.cur });
    else Net.send({ t: 'chatRead', ch: 'dm' });
    return;
  }
  Net.send({ t: 'chatHistory', ch: c.tab });
};
Social.closeChat = function () {
  Social.chat.open = false;
  // 面板节点存在 Social.chatNode，之前误删 Social.chat.node，导致聊天关不掉
  if (Social.chatNode) { Social.chatNode.remove(); Social.chatNode = null; }
  Social.chat.node = null;
};
Social.pushMsg = function (m) {
  if (!m || !m.id) return;
  const c = Social.chat;
  if (c.seen[m.id]) return;
  c.seen[m.id] = 1;
  if (m.ch === 'dm') {
    const other = MP.isSelf(m.from.pid) ? MP.peerKey(m.to) : MP.peerKey(m.from.pid);
    if (!other) return;
    let arr = c.msgs.dm[other];
    if (!arr) { arr = []; c.msgs.dm[other] = arr; }
    arr.push(m);
    if (arr.length > 120) c.msgs.dm[other] = arr.slice(-120);
    if (!MP.isSelf(m.from.pid)) c.contacts[other] = m.from.name;
  } else {
    let arr = c.msgs[m.ch];
    if (!arr) { arr = []; c.msgs[m.ch] = arr; }
    arr.push(m);
    if (arr.length > 200) c.msgs[m.ch] = arr.slice(-200);
  }
  // 已存在的面板就地追加，避免整块重建导致输入框失焦
  if (c.open && Social.chatNode) {
    const show = (c.tab === m.ch) || (m.ch === 'dm' && c.tab === 'dm' && c.cur && (m.from.pid === c.cur || m.to === c.cur));
    if (show) Social.appendMsg(m);
  }
  if (m.ch === 'world' && Social.lobbyChat) Social.appendLobbyChat(m);
};
Social.onChat = function (m) {
  if (!m || !m.text) return;
  if (typeof MP !== 'undefined' && MP.active && m.from && m.from.pid) {
    MP.pushBubble(m.from.pid, m.from.name, m.text, m.ch);
  }
  Social.pushMsg(m);
  const c = Social.chat;
  if (!c.open) {
    // 面板关闭时本地先给出提示色，服务端随后会下发权威未读数
    const u = c.unread;
    if (m.ch === 'world') u.world = (u.world || 0) + 1;
    else if (m.ch === 'team') u.team = (u.team || 0) + 1;
    else if (m.ch === 'dm' && !MP.isSelf(m.from.pid)) {
      const other = MP.peerKey(m.from.pid);
      u.dm[other] = (u.dm[other] || 0) + 1;
    }
    Social.updateBadge();
  }
  if (m.ch === 'dm' && !MP.isSelf(m.from.pid) && (!c.open || c.tab !== 'dm' || c.cur !== MP.peerKey(m.from.pid))) {
    toast(Social.esc(m.from.name) + ' 私聊你：' + Social.esc(m.text.length > 16 ? m.text.slice(0, 16) + '…' : m.text), '#8cc0ff');
  }
};
Social.onChatUnread = function (m) {
  if (!m) return;
  const u = Social.chat.unread;
  u.world = m.world || 0;
  u.team = m.team || 0;
  u.dm = m.dm || {};
  // 正在看的私聊会话不显示未读
  const c = Social.chat;
  if (c.open && c.tab === 'dm' && c.cur && u.dm[c.cur]) u.dm[c.cur] = 0;
  Social.updateBadge();
  if (c.open && Social.chatNode) { Social.renderTabs(); Social.renderChatBody(); }
};
Social.onChatHistory = function (m) {
  if (!m || !m.ch) return;
  const list = m.messages || [];
  const c = Social.chat;
  if (m.ch === 'dm' && m.to) {
    let arr = c.msgs.dm[m.to] || [];
    arr = Social.mergeMsgs(arr, list);
    c.msgs.dm[m.to] = arr;
    // B2-04：重连补发的私聊要能重建联系人列表与未读状态
    list.forEach(function (x) {
      if (!x || !x.from || !x.from.pid) return;
      const other = MP.isSelf(x.from.pid) ? MP.peerKey(x.to) : MP.peerKey(x.from.pid);
      if (!other || MP.isSelf(other)) return;
      if (!MP.isSelf(x.from.pid) && x.from.name) c.contacts[other] = x.from.name;
      else if (!c.contacts[other]) c.contacts[other] = '玩家';
    });
    if (!c.contacts[m.to]) c.contacts[m.to] = (list.length && list[0].from && list[0].from.name) || '玩家';
    if (c.unread.dm[m.to]) { c.unread.dm[m.to] = 0; Social.updateBadge(); }
  } else if (m.ch === 'world' || m.ch === 'team') {
    c.msgs[m.ch] = Social.mergeMsgs(c.msgs[m.ch] || [], list);
  }
  if (m.ch === 'world' && Social.lobbyChat) Social.renderLobbyChat();
  if (c.open && Social.chatNode) { Social.renderChat(); Social.renderTabs(); }
};
Social.mergeMsgs = function (arr, list) {
  const seen = {};
  arr.forEach(function (m) { seen[m.id] = 1; });
  list.forEach(function (m) { if (!seen[m.id]) { arr.push(m); seen[m.id] = 1; } });
  arr.sort(function (a, b) { return a.ts - b.ts; });
  return arr.slice(-200);
};
Social.onChatErr = function (m) {
  if (!m || !m.msg) return;
  toast(m.msg, '#ffb08a');
};
Social.onBlockState = function (m) {
  if (!m) return;
  const pid = String(m.pid || '');
  if (m.blocked) Social.blocked.add(pid); else Social.blocked.delete(pid);
  if (Social.card && pid === String(Social.cardPid)) Social.renderCard();
};
Social.onBlockList = function (m) {
  Social.blocked = new Set((m.list || []).map(String));
};
Social.renderTabs = function () {
  const c = Social.chat;
  const node = Social.chatNode;
  if (!node) return;
  const tabs = [['world', '世界'], ['team', '队伍'], ['dm', '私聊']];
  const total = c.unread;
  node.querySelectorAll('.sc-tab').forEach(function (b) {
    const k = b.dataset.tab;
    b.classList.toggle('on', k === c.tab);
    const n = k === 'dm'
      ? Object.keys(total.dm || {}).reduce(function (a, x) { return a + (total.dm[x] || 0); }, 0)
      : total[k] || 0;
    const badge = b.querySelector('i');
    if (badge) { badge.textContent = n > 99 ? '99+' : String(n); badge.style.display = n > 0 ? 'inline-block' : 'none'; }
  });
};
Social.renderChat = function () {
  const c = Social.chat;
  if (!c.open) return;
  if (Social.chatNode) { Social.chatNode.remove(); Social.chatNode = null; }
  /* p59：聊天浮层挂进 1080×1920 舞台，跟随舞台缩放；手机上不再撑到满屏 */
  const mask = el('div', 'modal-mask sc-mask sc-chat-mask sc-chat-stage');
  mask.innerHTML =
    '<div class="panel modal sc-chat">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="sc-chat-head">' +
        '<b>聊 天</b>' +
        '<div class="sc-chat-tabs">' +
          '<button class="sc-tab" data-tab="world">世界<i></i></button>' +
          '<button class="sc-tab" data-tab="team">队伍<i></i></button>' +
          '<button class="sc-tab" data-tab="dm">私聊<i></i></button>' +
        '</div>' +
        '<button class="sc-chat-close" id="scChatClose">×</button>' +
      '</div>' +
      '<div class="sc-chat-body" id="scChatBody"></div>' +
      '<div class="sc-chat-foot" id="scChatFoot">' +
        '<input id="scChatInput" maxlength="120" placeholder="输入内容…">' +
        '<button class="btn sm gold" id="scChatSend">发送</button>' +
      '</div>' +
      '<div class="sc-chat-hint">世界 1 条/2 秒 · 队伍 / 私聊 1 条/1 秒 · 同文 10 秒去重 · 战斗内世界频道只读</div>' +
    '</div>';
  (document.getElementById('stage') || document.body).appendChild(mask);
  Social.chatNode = mask;
  mask.querySelector('#scChatClose').onclick = function () { Audio2.click(); Social.closeChat(); };
  mask.onclick = function (e) { if (e.target === mask) Social.closeChat(); };
  mask.querySelectorAll('.sc-tab').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      c.tab = b.dataset.tab;
      if (c.tab !== 'dm') c.cur = '';
      Social.renderChat();
      Social.loadTab();
    };
  });
  const send = function () { Social.sendChat(); };
  mask.querySelector('#scChatSend').onclick = send;
  mask.querySelector('#scChatInput').onkeydown = function (e) { if (e.key === 'Enter') send(); };
  Social.renderChatBody();
  Social.renderTabs();
  Social.renderFoot();
  setTimeout(function () {
    const inp = document.getElementById('scChatInput');
    if (inp && !inp.disabled) { try { inp.focus(); } catch (e) {} }
  }, 60);
};
Social.renderFoot = function () {
  const c = Social.chat;
  const node = Social.chatNode;
  if (!node) return;
  const inp = node.querySelector('#scChatInput');
  const btn = node.querySelector('#scChatSend');
  if (!inp || !btn) return;
  let disabled = false, ph = '输入内容…';
  // B2-06 / P17-01：只有真正处于战斗（单机实时或队伍回合制）时世界频道才只读
  const inBattle = (typeof BattleScreen !== 'undefined' && BattleScreen.active) ||
    (typeof TBB !== 'undefined' && TBB.active);
  if (c.tab === 'world' && inBattle) { disabled = true; ph = '战斗中世界频道只读，可用队伍或私聊'; }
  if (c.tab === 'team' && !(MP.mode === 'hall' && MP.team)) { disabled = true; ph = '还没有队伍，无法发送队伍消息'; }
  if (c.tab === 'dm' && !c.cur) { disabled = true; ph = '选择一位联系人后再发私聊'; }
  inp.disabled = disabled;
  btn.disabled = disabled;
  inp.placeholder = ph;
};
Social.renderChatBody = function () {
  const c = Social.chat;
  const node = Social.chatNode;
  if (!node) return;
  const body = node.querySelector('#scChatBody');
  if (!body) return;
  if (c.tab === 'dm' && !c.cur) {
    const ids = Object.keys(c.contacts);
    const rows = ids.map(function (pid) {
      const n = (c.unread.dm && c.unread.dm[pid]) || 0;
      const arr = c.msgs.dm[pid] || [];
      const last = arr.length ? arr[arr.length - 1] : null;
      return '<button class="sc-dm-row" data-pid="' + pid + '">' +
        '<span class="sc-dm-name">' + Social.esc(c.contacts[pid] || '玩家') + '</span>' +
        '<span class="sc-dm-last">' + (last ? Social.esc(last.text.slice(0, 18)) : '开始私聊') + '</span>' +
        (n ? '<i class="sc-dm-unread">' + n + '</i>' : '') +
        '</button>';
    }).join('') || '<div class="sc-dim">暂无联系人：在同层玩家资料卡上点「私聊」，或收到私聊后这里会出现对方。</div>';
    body.innerHTML = '<div class="sc-dm-list">' + rows + '</div>';
    body.querySelectorAll('.sc-dm-row').forEach(function (b) {
      b.onclick = function () {
        Audio2.click();
        c.cur = b.dataset.pid;
        if (c.unread.dm[c.cur]) { c.unread.dm[c.cur] = 0; Social.updateBadge(); }
        Social.renderChat();
        Net.send({ t: 'chatHistory', ch: 'dm', to: c.cur });
      };
    });
    return;
  }
  const list = c.tab === 'dm' ? (c.msgs.dm[c.cur] || []) : (c.msgs[c.tab] || []);
  const head = c.tab === 'dm'
    ? '<div class="sc-thread-head"><button class="sc-back" id="scDmBack">‹ 返回</button><b>' + Social.esc(c.contacts[c.cur] || '私聊') + '</b></div>'
    : '';
  body.innerHTML = head + '<div class="sc-msgs" id="scMsgs"></div>';
  const box = body.querySelector('#scMsgs');
  if (c.tab === 'world' && !list.length) box.innerHTML = '<div class="sc-dim">世界频道还没有人说话。</div>';
  if (c.tab === 'team' && !list.length) box.innerHTML = '<div class="sc-dim">队伍频道安静。组队后这里可以商量战术。</div>';
  if (c.tab === 'dm' && !list.length) box.innerHTML = '<div class="sc-dim">还没有私聊记录。</div>';
  list.forEach(function (m) { Social.appendMsg(m, box); });
  if (c.tab === 'dm') {
    const back = body.querySelector('#scDmBack');
    if (back) back.onclick = function () {
      Audio2.click();
      c.cur = '';
      Social.renderChat();
      Net.send({ t: 'chatRead', ch: 'dm' });
    };
  }
  body.scrollTop = body.scrollHeight;
};
Social.appendMsg = function (m, listBox) {
  if (!m || !m.text) return;
  const c = Social.chat;
  const node = Social.chatNode;
  if (!node) return;
  const host = listBox || node.querySelector('#scMsgs');
  if (!host) return;
  const body = node.querySelector('#scChatBody');
  const mine = MP.isSelf(m.from.pid);
  const hd = heroDef(m.from.hero);
  const row = document.createElement('div');
  row.className = 'sc-msg' + (mine ? ' mine' : '');
  /* p71：消息来源标记，供右键 / 长按举报与屏蔽使用 */
  row.dataset.pid = String((m.from && m.from.pid) || '');
  row.dataset.name = String((m.from && m.from.name) || '玩家');
  row.dataset.mid = String(m.id || '');
  const head = document.createElement('div');
  head.className = 'sc-msg-h';
  const nm = document.createElement('span');
  nm.style.color = mine ? '#ffe0a0' : hd.tone;
  nm.textContent = m.from.name || '玩家';
  head.appendChild(nm);
  if (m.ch !== 'dm') {
    const chTag = document.createElement('i');
    chTag.textContent = m.ch === 'world' ? '世界' : '队伍';
    head.appendChild(chTag);
  }
  const tm = document.createElement('em');
  const d = new Date(m.ts || Date.now());
  tm.textContent = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  head.appendChild(tm);
  row.appendChild(head);
  const tx = document.createElement('div');
  tx.className = 'sc-msg-t';
  tx.textContent = String(m.text); // 纯文本渲染，天然防 XSS
  row.appendChild(tx);
  host.appendChild(row);
  if (host.childNodes.length > 300) host.removeChild(host.firstChild);
  if (body) body.scrollTop = body.scrollHeight;
};
Social.sendChat = function () {
  const c = Social.chat;
  const inp = Social.chatNode && Social.chatNode.querySelector('#scChatInput');
  if (!inp || inp.disabled) return;
  const text = String(inp.value || '').trim();
  if (!text) return;
  if (text.length > 120) { toast('单条消息最多 120 字', '#ffb08a'); return; }
  if (c.tab === 'dm') {
    if (!c.cur) { toast('请选择私聊对象', '#ffb08a'); return; }
    Net.send({ t: 'chatSend', ch: 'dm', to: c.cur, text: text });
  } else {
    Net.send({ t: 'chatSend', ch: c.tab, text: text });
  }
  inp.value = '';
};

/* ESC 兜底：聊天 / 资料卡 / 交易按后进先出关闭
   与右上 ×、点击遮罩共用同一套关闭函数，避免出现“打开了关不掉” */
if (typeof Screens !== 'undefined' && Screens.pushEsc) {
  Screens.pushEsc(function () {
    if (Social.chat.open) { Social.closeChat(); return true; }
    if (Social.cardNode) { Social.closeCard(); return true; }
    if (Social.tradeNode) { Social.requestCancel(); return true; }
    return false;
  });
}
