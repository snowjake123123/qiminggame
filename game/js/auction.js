/* p66：拍卖行客户端（960 宽大弹窗）
   - 浏览 / 筛选 / 详情 / 一口价购买 / 上架 / 我的寄卖 / 下架
   - 所有金币与物品归属以服务端为准，本地只做展示与即时回执
   - 收到 auctionBuyAck / 邮件领取时保留装备快照（enh / stats / affixes） */
const Auction = {
  s: {
    open: false, tab: 'all', slot: '', rarity: [], sort: 'time', order: 'desc',
    page: 1, pages: 1, total: 0, rows: [], me: null, loading: false, error: '',
    req: 0, pending: false,
    sell: { open: false, selected: '', price: 0 }
  }
};

Auction.esc = function (v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
};
Auction.nextReq = function () {
  Auction.s.req += 1;
  return 'au' + Date.now().toString(36) + '-' + Auction.s.req;
};
Auction.color = function (r) {
  const x = (typeof RARITY !== 'undefined' && RARITY[r]) || null;
  return x ? x.color : '#d9d9df';
};
Auction.rarityName = function (r) {
  try { return rarityName(r); } catch (e) { return '装备'; }
};
Auction.slotName = function (slot) {
  return (typeof SLOT_NAME !== 'undefined' && SLOT_NAME[slot]) || '装备';
};
Auction.affixName = function (id) {
  try {
    const def = (BuffEngine.affixDefs || []).find(function (a) { return a.id === id; });
    return def ? def.name : id;
  } catch (e) { return id; }
};
Auction.canUse = function () {
  const me = Auction.s.me;
  return !!(me && me.wallet && me.wallet.imported);
};
Auction.remain = function (ms) {
  const n = Math.max(0, Math.round(ms / 1000));
  if (n <= 0) return '已结束';
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  if (h > 0) return h + ' 时 ' + m + ' 分';
  return Math.max(1, m) + ' 分';
};
Auction.icon = function (item, size) {
  let tpl = null;
  try { tpl = eqTpl(item.tplId); } catch (e) {}
  const meta = tpl ? equipIconMeta(tpl)
    : { type: item.slot, rarity: item.rarity || 0, wkind: 0, tplId: item.tplId };
  return iconEl('equip', meta, size || 108);
};

/* ---------- 面板生命周期 ---------- */
Auction.open = function () {
  if (!Net.connected) { toast('请先连接联机服务', '#ffb08a'); return false; }
  const need = (Auction.s.me && Auction.s.me.minLevel) || 1;
  if ((MP.level || 1) < need) { toast(need + ' 级开放交易所', '#ffb08a'); return false; }
  Auction.s.open = true;
  Auction.s.loading = true;
  Auction.s.error = '';
  Auction.s.tab = 'all';
  Auction.s.page = 1;
  Auction.render();
  Net.send({ t: 'walletGet' });
  Auction.sendList();
  return true;
};
Auction.close = function () {
  Auction.s.open = false;
  Auction.closeSell();
  const mask = document.querySelector('.auction-mask');
  if (mask) mask.remove();
  if (Auction._esc) { Screens.removeEsc(Auction._esc); Auction._esc = null; }
  Auction.s.pending = false;
};
Auction.sendList = function () {
  if (!Net.connected) return;
  Auction.s.loading = true;
  Auction.s.req += 1;
  Net.send({
    t: 'auctionList', reqId: Auction.nextReq(), tab: Auction.s.tab,
    slot: Auction.s.slot, rarity: Auction.s.rarity,
    sort: Auction.s.sort, order: Auction.s.order, page: Auction.s.page
  });
};
Auction.refresh = function () {
  if (Auction.s.open) Auction.sendList();
};

/* ---------- 主面板 ---------- */
Auction.render = function () {
  const old = document.querySelector('.auction-mask');
  if (old) old.remove();
  if (!Auction.s.open) return;
  const s = Auction.s;
  const me = s.me || { active: 0, max: 5, dayCount: 0, dayMax: 10, cancelCount: 0, cancelMax: 10, wallet: {} };
  const gold = (MP.wallet && MP.wallet.ready) ? MP.wallet.gold : (me.wallet ? me.wallet.gold : 0);
  const imported = !!(me.wallet && me.wallet.imported);
  const tabs = [
    { id: 'all', label: '全 部' }, { id: 'mine', label: '我 的 寄 卖' }
  ].map(function (t) {
    return '<button class="auction-tab' + (s.tab === t.id ? ' on' : '') + '" data-tab="' + t.id + '">' + t.label + '</button>';
  }).join('');
  const slots = [
    ['', '全部部位'], ['weapon', '武器'], ['defense', '防具'], ['jewel', '饰品']
  ].map(function (x) {
    return '<button class="auction-chip' + (s.slot === x[0] ? ' on' : '') + '" data-slot="' + x[0] + '">' + x[1] + '</button>';
  }).join('');
  const rarities = [0, 1, 2, 3, 4, 5].map(function (r) {
    return '<button class="auction-chip rar' + (s.rarity.indexOf(r) >= 0 ? ' on' : '') + '" data-rarity="' + r + '" style="--c:' +
      Auction.color(r) + '">' + Auction.rarityName(r) + '</button>';
  }).join('');
  const sorts = [
    ['time', '时间'], ['price', '价格'], ['power', '战力']
  ].map(function (x) {
    return '<button class="auction-chip' + (s.sort === x[0] ? ' on' : '') + '" data-sort="' + x[0] + '">' + x[1] + '</button>';
  }).join('');
  const mask = el('div', 'modal-mask auction-mask');
  mask.innerHTML =
    '<div class="panel auction-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="auction-head">' +
        '<div class="auction-title"><b>交 易 所</b><span>装备寄卖 · 一口价 · 成交税 5%</span></div>' +
        '<div class="auction-chips">' +
          '<span class="auction-wallet">金币 <b>' + fmt(gold) + '</b></span>' +
          '<span class="auction-active">在售 <b>' + (me.active || 0) + '</b> / ' + (me.max || 5) + '</span>' +
        '</div>' +
        '<button class="mail-close" id="auctionClose">×</button>' +
      '</div>' +
      '<div class="auction-tabs">' + tabs +
        '<span class="auction-tabnote">今日上架 ' + (me.dayCount || 0) + '/' + (me.dayMax || 10) +
        ' · 今日下架 ' + (me.cancelCount || 0) + '/' + (me.cancelMax || 10) + '</span>' +
      '</div>' +
      (imported ? '' : '<div class="auction-warn">资产迁移中：可浏览，暂不能上架或购买</div>') +
      (s.error ? '<div class="auction-warn err">' + Auction.esc(s.error) + '</div>' : '') +
      '<div class="auction-filters">' +
        '<div class="auction-frow">' + slots + '</div>' +
        '<div class="auction-frow">' + rarities + '</div>' +
        '<div class="auction-frow">' + sorts +
          '<button class="auction-chip order" data-order="1">' + (s.order === 'asc' ? '↑ 升序' : '↓ 降序') + '</button>' +
          '<button class="auction-sellbtn" id="auctionSellBtn" ' + (imported ? '' : 'disabled') + '>＋ 上 架 寄 卖</button>' +
        '</div>' +
      '</div>' +
      '<div class="auction-body" id="auctionBody"></div>' +
      '<div class="auction-foot">' +
        '<button class="btn ghost sm" id="auctionPrev">‹ 上一页</button>' +
        '<span class="auction-page" id="auctionPage">第 ' + (s.page || 1) + ' / ' + (s.pages || 1) + ' 页 · 共 ' +
          (s.total || 0) + ' 件</span>' +
        '<button class="btn ghost sm" id="auctionNext">下一页 ›</button>' +
        '<span class="auction-rule">上架费 1%（10~2000）· 成交税 5% · 24 小时到期邮件退回</span>' +
      '</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) Auction.close(); };
  mask.querySelector('#auctionClose').onclick = function () { Audio2.click(); Auction.close(); };
  if (Auction._esc) Screens.removeEsc(Auction._esc);
  Auction._esc = Screens.pushEsc(function () { Auction.close(); return true; });

  mask.querySelectorAll('[data-tab]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Auction.s.tab = b.dataset.tab;
      Auction.s.page = 1;
      Auction.render();
      Auction.sendList();
    };
  });
  mask.querySelectorAll('[data-slot]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Auction.s.slot = b.dataset.slot;
      Auction.s.page = 1;
      Auction.render();
      Auction.sendList();
    };
  });
  mask.querySelectorAll('[data-rarity]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      const r = Number(b.dataset.rarity);
      const i = Auction.s.rarity.indexOf(r);
      if (i >= 0) Auction.s.rarity.splice(i, 1); else Auction.s.rarity.push(r);
      Auction.s.page = 1;
      Auction.render();
      Auction.sendList();
    };
  });
  mask.querySelectorAll('[data-sort]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Auction.s.sort = b.dataset.sort;
      Auction.s.page = 1;
      Auction.render();
      Auction.sendList();
    };
  });
  mask.querySelector('[data-order]').onclick = function () {
    Audio2.click();
    Auction.s.order = Auction.s.order === 'asc' ? 'desc' : 'asc';
    Auction.s.page = 1;
    Auction.render();
    Auction.sendList();
  };
  const sellBtn = mask.querySelector('#auctionSellBtn');
  if (sellBtn) sellBtn.onclick = function () { Audio2.click(); Auction.openSell(); };
  mask.querySelector('#auctionPrev').onclick = function () {
    if (Auction.s.page <= 1) return;
    Audio2.click();
    Auction.s.page -= 1;
    Auction.sendList();
  };
  mask.querySelector('#auctionNext').onclick = function () {
    if (Auction.s.page >= (Auction.s.pages || 1)) return;
    Audio2.click();
    Auction.s.page += 1;
    Auction.sendList();
  };
  Auction.renderBody();
};
Auction.renderBody = function () {
  const box = document.querySelector('#auctionBody');
  if (!box) return;
  if (Auction.s.loading) { box.innerHTML = Auction.skeleton(); return; }
  const rows = Auction.s.rows || [];
  if (!rows.length) {
    box.innerHTML = '<div class="auction-empty">' +
      (Auction.s.tab === 'mine' ? '你还没有寄卖记录' : '交易所暂时没有装备 · 去寄卖第一件') + '</div>';
    return;
  }
  if (Auction.s.tab === 'mine') {
    box.innerHTML = '<div class="auction-mine">' + rows.map(Auction.rowHtml).join('') + '</div>';
    Auction.mountIcons(box);
    box.querySelectorAll('[data-cancel]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Audio2.click();
        Auction.cancel(b.dataset.cancel);
      };
    });
  } else {
    box.innerHTML = '<div class="auction-grid">' + rows.map(Auction.cardHtml).join('') + '</div>';
    Auction.mountIcons(box);
    box.querySelectorAll('[data-lid]').forEach(function (node) {
      node.onclick = function (e) {
        if (e.target.closest('[data-buy]')) return;
        Audio2.click();
        Auction.openDetail(node.dataset.lid);
      };
    });
    box.querySelectorAll('[data-buy]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Audio2.click();
        Auction.buy(b.dataset.buy);
      };
    });
  }
};
Auction.mountIcons = function (root) {
  root.querySelectorAll('[data-ic]').forEach(function (node) {
    const lid = node.dataset.ic;
    const row = (Auction.s.rows || []).find(function (r) { return r.id === lid; });
    if (!row || !row.item) return;
    node.innerHTML = '';
    node.appendChild(Auction.icon(row.item, Number(node.dataset.size) || 108));
  });
};
Auction.skeleton = function () {
  let out = '<div class="auction-grid">';
  for (let i = 0; i < 15; i++) out += '<div class="auction-card sk"></div>';
  return out + '</div>';
};
Auction.cardHtml = function (r) {
  const it = r.item || {};
  const col = Auction.color(it.rarity);
  const stats = (typeof statsLine === 'function' ? statsLine(it.stats || {}, true) : '');
  const can = r.canBuy && Auction.canUse();
  return '<div class="auction-card" data-lid="' + Auction.esc(r.id) + '">' +
    '<div class="ac-icon" data-ic="' + Auction.esc(r.id) + '" data-size="108"></div>' +
    '<div class="ac-name" style="color:' + col + '">' + Auction.esc(it.name || '装备') +
      (it.enh ? ' <i>+' + it.enh + '</i>' : '') + '</div>' +
    '<div class="ac-sub">' + Auction.rarityName(it.rarity) + ' · ' + Auction.slotName(it.slot) + '</div>' +
    '<div class="ac-stats">' + Auction.esc(stats || '—') + '</div>' +
    '<div class="ac-power">战力 ' + fmt(it.power || 0) + '</div>' +
    '<div class="ac-price"><b>' + fmt(r.price) + '</b> 金币</div>' +
    '<div class="ac-remain">剩余 ' + Auction.remain(r.remainMs) + '</div>' +
    '<div class="ac-seller">卖家 ' + Auction.esc(r.sellerName || '玩家') + '</div>' +
    '<button class="ac-buy" data-buy="' + Auction.esc(r.id) + '" ' + (can ? '' : 'disabled') + '>' +
      (can ? '购 买' : Auction.esc(r.reason || '不可购买')) + '</button>' +
  '</div>';
};
Auction.rowHtml = function (r) {
  const it = r.item || {};
  const st = { active: '在售', sold: '已售', cancelled: '已下架', expired: '已过期', returned: '退回中' }[r.status] || r.status;
  const cls = r.status === 'active' ? 'on' : r.status === 'sold' ? 'sold' : 'off';
  const cancel = r.status === 'active'
    ? '<button class="btn red sm" data-cancel="' + Auction.esc(r.id) + '">下 架</button>'
    : '<span class="ar-ro">只读</span>';
  return '<div class="auction-row">' +
    '<div class="ar-ic" data-ic="' + Auction.esc(r.id) + '" data-size="92"></div>' +
    '<div class="ar-main"><b style="color:' + Auction.color(it.rarity) + '">' + Auction.esc(it.name || '装备') +
      (it.enh ? ' <i>+' + it.enh + '</i>' : '') + '</b>' +
      '<span>' + Auction.rarityName(it.rarity) + ' · ' + Auction.slotName(it.slot) + ' · 战力 ' + fmt(it.power || 0) + '</span></div>' +
    '<div class="ar-money"><b>' + fmt(r.price) + '</b><span>税 ' + fmt(r.tax) + ' · 到手 ' + fmt(r.net) + '</span></div>' +
    '<div class="ar-status ' + cls + '">' + st + '</div>' +
    '<div class="ar-remain">' + (r.status === 'active' ? '剩余 ' + Auction.remain(r.remainMs) : '—') + '</div>' +
    '<div class="ar-act">' + cancel + '</div>' +
  '</div>';
};

/* ---------- 详情 / 购买 / 下架 ---------- */
Auction.find = function (id) {
  return (Auction.s.rows || []).find(function (r) { return String(r.id) === String(id); }) || null;
};
Auction.openDetail = function (id) {
  const r = Auction.find(id);
  if (!r) return;
  const it = r.item || {};
  const lines = (typeof statsLine === 'function' ? statsLine(it.stats || {}, false) : '');
  const affixes = (it.affixes || []).map(function (a) {
    const def = (typeof BuffEngine !== 'undefined' ? (BuffEngine.affixDefs || []).find(function (x) { return x.id === a.id; }) : null);
    return '<span class="ad-affix">' + Auction.esc(def ? def.name : a.id) + ' +' + a.v + '</span>';
  }).join('');
  const body =
    '<div class="auction-detail">' +
      '<div class="ad-top"><span style="color:' + Auction.color(it.rarity) + '">' + Auction.esc(it.name || '装备') +
        (it.enh ? ' +' + it.enh : '') + '</span><i>' + Auction.rarityName(it.rarity) + ' · ' + Auction.slotName(it.slot) + '</i></div>' +
      '<div class="ad-stats">' + Auction.esc(lines || '暂无属性') + '</div>' +
      (affixes ? '<div class="ad-affixes">' + affixes + '</div>' : '') +
      '<div class="ad-meta">战力 ' + fmt(it.power || 0) + ' · 卖家 ' + Auction.esc(r.sellerName || '玩家') +
        ' · 剩余 ' + Auction.remain(r.remainMs) + '</div>' +
      '<div class="ad-price">一口价 <b>' + fmt(r.price) + '</b> 金币</div>' +
      '<div class="ad-note">成交税 5%（服务端扣除）· 成交后物品直接进背包，背包满则进邮箱</div>' +
    '</div>';
  const buttons = [];
  if (r.canBuy && Auction.canUse()) {
    buttons.push({ label: '购 买', cls: 'gold', fn: function () { Auction.buy(r.id); } });
  } else {
    buttons.push({ label: Auction.esc(r.reason || '不可购买'), cls: 'ghost' });
  }
  buttons.push({ label: '关 闭', cls: 'ghost' });
  Screens.modal({ title: '寄 卖 详 情', sub: '', body: body, buttons: buttons });
};
Auction.buy = function (id) {
  if (Auction.s.pending) return;
  if (!Auction.canUse()) { toast('请先完成资产迁移', '#ffb08a'); return; }
  const r = Auction.find(id);
  if (!r || !r.canBuy) { toast((r && r.reason) || '该商品已不可购买', '#ffb08a'); return; }
  const name = r.item ? r.item.name : '装备';
  Screens.confirm({
    title: '确 认 购 买',
    body: '以 <b>' + fmt(r.price) + '</b> 金币购买「' + Auction.esc(name) + '」？<br>' +
      '成交税 5% 由卖家承担，物品将直接进入背包（背包满则进邮箱）。',
    ok: '确认购买',
    onOk: function () {
      Auction.s.pending = true;
      Net.send({ t: 'auctionBuy', reqId: Auction.nextReq(), listingId: String(id) });
      toast('购买中…', '#ffe0a0');
    }
  });
};
Auction.cancel = function (id) {
  if (Auction.s.pending) return;
  const r = Auction.find(id);
  const name = r && r.item ? r.item.name : '该装备';
  Screens.confirm({
    title: '下 架 寄 卖',
    body: '确定下架「' + Auction.esc(name) + '」？<br>上架费不退，装备将通过邮件退回。',
    ok: '确认下架',
    onOk: function () {
      Net.send({ t: 'auctionCancel', reqId: Auction.nextReq(), listingId: String(id) });
      Auction.s.pending = true;
    }
  });
};

/* ---------- 上架面板 ---------- */
Auction.bagEquips = function () {
  const out = [];
  (S.bag || []).forEach(function (it) {
    if (!it || it.kind !== 'equip' || it.tplId == null || it.uid == null) return;
    out.push(it);
  });
  return out;
};
Auction.openSell = function () {
  if (!Auction.canUse()) { toast('请先完成资产迁移', '#ffb08a'); return; }
  Auction.s.sell = { open: true, selected: '', price: 0 };
  Auction.renderSell();
};
Auction.removeSellNode = function () {
  const n = document.querySelector('.auction-sell-mask');
  if (n) n.remove();
  if (Auction._sellEsc) { Screens.removeEsc(Auction._sellEsc); Auction._sellEsc = null; }
};
Auction.closeSell = function () {
  Auction.s.sell.open = false;
  Auction.removeSellNode();
};
Auction.feeOf = function (price) {
  price = Math.max(0, Math.round(Number(price) || 0));
  return Math.max(10, Math.min(2000, Math.round(price * 0.01)));
};
Auction.taxOf = function (price) { return Math.max(0, Math.round((Number(price) || 0) * 0.05)); };
Auction.priceCap = function (it) {
  const caps = [500, 2000, 8000, 20000, 60000, 200000];
  let tpl = null;
  try { tpl = eqTpl(it.tplId); } catch (e) {}
  const r = clamp((tpl && tpl.rarity) || 0, 0, 5);
  const enh = clamp(Number(it.enh) || 0, 0, 10);
  return Math.min(5000000, Math.round(caps[r] * (1 + 0.15 * enh)));
};
Auction.renderSell = function () {
  if (!Auction.s.sell.open) return;
  Auction.removeSellNode();
  const list = Auction.bagEquips();
  const sel = list.find(function (it) { return String(it.uid) === String(Auction.s.sell.selected); }) || null;
  const cells = list.length ? list.map(function (it) {
    const tpl = (function () { try { return eqTpl(it.tplId); } catch (e) { return null; } })();
    const col = (tpl && RARITY[tpl.rarity] && RARITY[tpl.rarity].color) || '#d9d9df';
    return '<button class="auction-bagcell' + (sel && sel.uid === it.uid ? ' on' : '') + '" data-bag="' + it.uid + '">' +
      '<span class="abc-ic" data-bagic="' + it.uid + '"></span>' +
      '<b style="color:' + col + '">' + Auction.esc(tpl ? tpl.name : '装备') + (it.enh ? ' +' + it.enh : '') + '</b>' +
      '<i>' + Auction.esc(tpl ? rarityName(tpl.rarity) : '') + '</i></button>';
  }).join('') : '<div class="auction-empty sm">背包里没有可寄卖的装备</div>';
  let preview = '<div class="auction-sell-empty">从左侧选择一件背包装备</div>';
  if (sel) {
    const tpl = (function () { try { return eqTpl(sel.tplId); } catch (e) { return null; } })();
    const st = (typeof itemStats === 'function' ? itemStats(sel) : sel.stats) || {};
    const lines = (typeof statsLine === 'function' ? statsLine(st, false) : '');
    const affixes = (sel.affixes || []).map(function (a) {
      return '<span class="ad-affix">' + Auction.esc(Auction.affixName(a.id)) + ' +' + a.v + '</span>';
    }).join('');
    preview =
      '<div class="auction-sell-prev">' +
        '<div class="asp-ic" id="aspIc"></div>' +
        '<div class="asp-name" style="color:' + ((tpl && RARITY[tpl.rarity]) ? RARITY[tpl.rarity].color : '#d9d9df') + '">' +
          Auction.esc(tpl ? tpl.name : '装备') + (sel.enh ? ' +' + sel.enh : '') + '</div>' +
        '<div class="asp-sub">' + Auction.esc(tpl ? rarityName(tpl.rarity) + ' · ' + SLOT_NAME[tpl.type] : '') + '</div>' +
        '<div class="asp-stats">' + Auction.esc(lines || '暂无属性') + '</div>' +
        (affixes ? '<div class="ad-affixes">' + affixes + '</div>' : '') +
      '</div>';
  }
  const price = Math.max(0, Math.round(Number(Auction.s.sell.price) || 0));
  const fee = Auction.feeOf(price);
  const tax = Auction.taxOf(price);
  const cap = sel ? Auction.priceCap(sel) : 0;
  const bad = !sel || price < 100 || price > (cap || 0);
  const mask = el('div', 'modal-mask auction-sell-mask');
  mask.innerHTML =
    '<div class="panel auction-panel auction-sell-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="auction-head"><div class="auction-title"><b>上 架 寄 卖</b><span>托管后从背包移出 · 24 小时到期邮件退回</span></div>' +
        '<button class="mail-close" id="sellClose">×</button></div>' +
      '<div class="auction-sell-body">' +
        '<div class="auction-sell-left"><div class="asl-title">背包装备 · 仅未装备</div>' +
          '<div class="auction-bagrid" id="sellBag">' + cells + '</div></div>' +
        '<div class="auction-sell-right" id="sellRight">' + preview +
          '<div class="auction-pricebox">' +
            '<label>寄卖价格</label>' +
            '<div class="ap-in"><input id="sellPrice" type="number" min="100" step="10" value="' + (price || '') + '" placeholder="100 ~ ' + (cap || '上限') + '"><span>金币</span></div>' +
            '<div class="ap-sum" id="sellSum">上架费 ' + fee + ' · 成交税 ' + tax + ' · 到手 <b>' + Math.max(0, price - tax) + '</b></div>' +
            '<div class="ap-cap">价格区间 100 ~ ' + (cap || 0) + ' · 上架费不退</div>' +
          '</div>' +
          '<div class="auction-sell-foot">' +
            '<button class="btn ghost" id="sellCancel">取 消</button>' +
            '<button class="btn gold" id="sellOk" ' + (bad ? 'disabled' : '') + '>确 认 上 架</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) Auction.closeSell(); };
  mask.querySelector('#sellClose').onclick = function () { Audio2.click(); Auction.closeSell(); };
  mask.querySelector('#sellCancel').onclick = function () { Audio2.click(); Auction.closeSell(); };
  Auction._sellEsc = Screens.pushEsc(function () { Auction.closeSell(); return true; });
  /* 图标 */
  mask.querySelectorAll('[data-bagic]').forEach(function (node) {
    const it = list.find(function (x) { return String(x.uid) === node.dataset.bagic; });
    if (!it) return;
    let tpl = null;
    try { tpl = eqTpl(it.tplId); } catch (e) {}
    if (tpl) node.appendChild(iconEl('equip', equipIconMeta(tpl), 76));
  });
  if (sel) {
    const tpl = (function () { try { return eqTpl(sel.tplId); } catch (e) { return null; } })();
    if (tpl) mask.querySelector('#aspIc').appendChild(iconEl('equip', equipIconMeta(tpl), 132));
  }
  mask.querySelectorAll('[data-bag]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Auction.s.sell.selected = b.dataset.bag;
      Auction.renderSell();
    };
  });
  const input = mask.querySelector('#sellPrice');
  input.oninput = function () {
    Auction.s.sell.price = Math.round(Number(input.value) || 0);
    const p = Auction.s.sell.price;
    const f = Auction.feeOf(p), t = Auction.taxOf(p);
    const sum = mask.querySelector('#sellSum');
    const ok = mask.querySelector('#sellOk');
    if (sum) sum.innerHTML = '上架费 ' + f + ' · 成交税 ' + t + ' · 到手 <b>' + Math.max(0, p - t) + '</b>';
    if (ok) ok.disabled = badNow();
    if (sum) sum.classList.toggle('bad', badNow());
  };
  function badNow() {
    const p = Auction.s.sell.price;
    return !Auction.s.sell.selected || p < 100 || p > cap;
  }
  const ok = mask.querySelector('#sellOk');
  if (ok) ok.onclick = function () {
    if (Auction.s.pending || badNow()) return;
    Audio2.click();
    Auction.s.pending = true;
    Auction.s.sell.price = Math.round(Number(input.value) || 0);
    /* 先把本地强化/词条/穿戴状态同步到账本，再上架，保证服务端快照最新 */
    try { MP.syncInventory(); } catch (e) {}
    Net.send({ t: 'auctionSell', reqId: Auction.nextReq(), uid: Auction.s.sell.selected, price: Auction.s.sell.price, hours: 24 });
    ok.disabled = true;
    ok.textContent = '上 架 中…';
  };
};

/* ---------- 服务端消息 ---------- */
Net.on('auctionState', function (m) {
  if (!m) return;
  if (m.summary) {
    Auction.s.me = m.me || Auction.s.me;
    if (Auction.s.open && !Auction.s.loading) Auction.render();
    return;
  }
  Auction.s.loading = false;
  Auction.s.rows = Array.isArray(m.rows) ? m.rows : [];
  Auction.s.me = m.me || Auction.s.me;
  Auction.s.page = Math.max(1, Number(m.page) || 1);
  Auction.s.pages = Math.max(1, Number(m.pages) || 1);
  Auction.s.total = Math.max(0, Number(m.total) || 0);
  if (m.tab === 'mine' || m.tab === 'all') Auction.s.tab = m.tab;
  Auction.s.error = '';
  if (Auction.s.open) Auction.render();
});
Net.on('auctionErr', function (m) {
  if (!m) return;
  Auction.s.pending = false;
  Auction.s.loading = false;
  Auction.s.error = m.msg || '操作失败';
  if (m.code === 'E_REQ_DUP') Auction.s.error = '已处理，请勿重复提交';
  toast(Auction.s.error, '#ffb08a');
  if (Auction.s.open) Auction.render();
  const ok = document.querySelector('#sellOk');
  if (ok) { ok.disabled = false; ok.textContent = '确 认 上 架'; }
});
Net.on('auctionSellAck', function (m) {
  Auction.s.pending = false;
  if (!m || !m.ok) return;
  const uid = String(Auction.s.sell.selected);
  if (uid) {
    for (let i = (S.bag || []).length - 1; i >= 0; i--) {
      const b = S.bag[i];
      if (b && b.kind === 'equip' && String(b.uid) === uid) { S.bag.splice(i, 1); break; }
    }
  }
  try { save(); } catch (e) {}
  if (typeof updateHUD === 'function') updateHUD();
  if (MP.active && MP.sendStats) MP.sendStats(true);
  try { MP.syncInventory(); } catch (e) {}
  Auction.closeSell();
  Auction.s.tab = 'mine';
  Auction.s.page = 1;
  if (m.walletState || m.wallet) { /* 钱包由 walletState 单独推送 */ }
  toast('已托管上架 · 成交后金币自动到账', '#ffe0a0');
  Auction.render();
  Auction.sendList();
});
Net.on('auctionBuyAck', function (m) {
  Auction.s.pending = false;
  if (!m || !m.ok) return;
  if (m.channel === 'bag' && m.item) {
    const it = m.item;
    const tpl = (function () { try { return eqTpl(it.tplId); } catch (e) { return null; } })();
    addStack({
      kind: 'equip', tplId: it.tplId,
      stats: it.stats || (tpl ? equipStats(tpl) : null),
      count: 1, uid: it.uid, enh: it.enh || 0,
      affixes: Array.isArray(it.affixes) ? it.affixes : []
    });
    try { save(); } catch (e) {}
    if (typeof updateHUD === 'function') updateHUD();
    if (MP.active && MP.sendStats) MP.sendStats(true);
    try { MP.syncInventory(); } catch (e) {}
    toast('购买成功 · 「' + (it.name || '装备') + '」已放入背包', '#8ed178');
  } else {
    toast('购买成功 · 背包已满，物品已发送到邮箱', '#8ed178');
  }
  Auction.render();
  Auction.sendList();
});
Net.on('auctionCancelAck', function (m) {
  Auction.s.pending = false;
  if (!m || !m.ok) return;
  toast(m.msg || '已下架，物品已通过邮件退回', m.pending ? '#ffb08a' : '#ffe0a0');
  Auction.sendList();
});
Net.on('auctionSold', function (m) {
  if (!m) return;
  toast('你的寄卖已成交 · 实收 ' + fmt(m.net || 0) + ' 金币', '#ffe0a0');
  Auction.refresh();
});
Net.on('auctionExpired', function (m) {
  if (!m) return;
  toast('有寄卖到期，装备已通过邮件退回', '#ffb08a');
  Auction.refresh();
});

Auction.attach = function () { /* 入口在联机大厅顶部功能带（mp.js） */ };
MP.auction = Auction;
