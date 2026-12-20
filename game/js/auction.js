/* p81：拍卖行 P1 客户端（960 宽大弹窗）
   - 竞价 / 求购 / 关注 三页签（另保留「我的」）
   - 竞价：起拍价 / 加价幅度 / 一口价 / 1·6·12·24 小时 / 出价记录 / 倒计时
   - 求购：按模板 + 数量 + 单价发布，资金服务端预托管；卖家勾选背包装备直接供货
   - 所有金币与物品归属以服务端为准，本地只做展示、倒计时与即时回执 */
const Auction = {
  s: {
    open: false, tab: 'bid', type: 'all', slot: '', rarity: [], sort: 'time', order: 'desc',
    keyword: '', page: 1, pages: 1, total: 0, rows: [], wantedRows: [], me: null,
    loading: false, error: '', req: 0, pending: false, watch: { listings: 0, tpls: 0 },
    historyRows: [], histPage: 1, histPages: 1, histTotal: 0, focusId: '',
    supply: { wantedId: '', rows: [], order: null, total: 0 },
    sell: { open: false, selected: '', mode: 'fixed', price: 0, startPrice: 0, step: 10, buyout: 0, hours: 24 },
    wanted: { open: false, tplId: 0, qty: 1, unitPrice: 0, hours: 24 }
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
Auction.clock = function (ms) {
  const n = Math.max(0, Math.round(ms / 1000));
  if (n <= 0) return '已结束';
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const sec = n % 60;
  return (h > 0 ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(sec).padStart(2, '0');
};
Auction.icon = function (item, size) {
  let tpl = null;
  try { tpl = eqTpl(item.tplId); } catch (e) {}
  const meta = tpl ? equipIconMeta(tpl)
    : { type: item.slot, rarity: item.rarity || 0, wkind: 0, tplId: item.tplId };
  return iconEl('equip', meta, size || 108);
};
Auction.money = function (n) {
  try { return fmt(n || 0); } catch (e) { return String(n || 0); }
};
Auction.repText = function (rep) {
  if (!rep) return '信誉 —';
  return '信誉 ' + rep.score + ' · ' + rep.label;
};

/* ---------- 面板生命周期 ---------- */
Auction.open = function () {
  if (!Net.connected) { toast('请先连接联机服务', '#ffb08a'); return false; }
  const need = (Auction.s.me && Auction.s.me.minLevel) || 1;
  if ((MP.level || 1) < need) { toast(need + ' 级开放交易所', '#ffb08a'); return false; }
  Auction.s.open = true;
  Auction.s.loading = true;
  Auction.s.error = '';
  Auction.s.tab = 'bid';
  Auction.s.page = 1;
  Auction.s.histPage = 1;
  Auction.render();
  Net.send({ t: 'walletGet' });
  Auction.sendList();
  Auction.startTimer();
  return true;
};
Auction.close = function () {
  Auction.s.open = false;
  Auction.closeSell();
  Auction.closeWanted();
  Auction.stopTimer();
  const mask = document.querySelector('.auction-mask');
  if (mask) mask.remove();
  if (Auction._esc) { Screens.removeEsc(Auction._esc); Auction._esc = null; }
  Auction.s.pending = false;
};
Auction.startTimer = function () {
  Auction.stopTimer();
  Auction._timer = setInterval(function () {
    if (!Auction.s.open) return;
    Auction.tickCountdowns();
  }, 1000);
};
Auction.stopTimer = function () {
  if (Auction._timer) { clearInterval(Auction._timer); Auction._timer = null; }
};
Auction.tickCountdowns = function () {
  document.querySelectorAll('[data-cd]').forEach(function (node) {
    const end = Number(node.dataset.cd) || 0;
    const text = Auction.clock(end - Date.now());
    if (node.textContent !== text) node.textContent = text;
  });
};
Auction.sendList = function () {
  if (!Net.connected) return;
  Auction.s.loading = true;
  Auction.s.req += 1;
  /* p94：我的寄卖历史走独立接口（事件流 + 50 条上限） */
  if (Auction.s.tab === 'history') {
    Net.send({ t: 'auctionHistory', reqId: Auction.nextReq(), page: Auction.s.histPage || 1 });
    return;
  }
  Net.send({
    t: 'auctionList', reqId: Auction.nextReq(), tab: Auction.s.tab, type: Auction.s.type,
    slot: Auction.s.slot, rarity: Auction.s.rarity, keyword: Auction.s.keyword,
    sort: Auction.s.sort, order: Auction.s.order, page: Auction.s.page
  });
};
Auction.refresh = function () {
  if (Auction.s.open) Auction.sendList();
};
Auction.tabs = function () {
  return [
    { id: 'bid', label: '竞 价' }, { id: 'wanted', label: '求 购' },
    { id: 'watch', label: '关 注' }, { id: 'mine', label: '我 的' },
    { id: 'history', label: '寄卖历史' }
  ];
};

/* ---------- 主面板 ---------- */
Auction.render = function () {
  const old = document.querySelector('.auction-mask');
  if (old) old.remove();
  if (!Auction.s.open) return;
  const s = Auction.s;
  const me = s.me || {
    active: 0, max: 5, dayCount: 0, dayMax: 10, cancelCount: 0, cancelMax: 10,
    wantedActive: 0, wantedMax: 3, wantedDay: 0, wantedDayMax: 5, wallet: {}, rep: { score: 100, label: '信誉良好' }
  };
  const gold = (MP.wallet && MP.wallet.ready) ? MP.wallet.gold : (me.wallet ? me.wallet.gold : 0);
  const imported = !!(me.wallet && me.wallet.imported);
  const tabs = Auction.tabs().map(function (t) {
    return '<button class="auction-tab' + (s.tab === t.id ? ' on' : '') + '" data-tab="' + t.id + '">' + t.label +
      (t.id === 'watch' && (s.watch.listings + s.watch.tpls) ? '<i>' + (s.watch.listings + s.watch.tpls) + '</i>' : '') +
      '</button>';
  }).join('');
  const slots = [
    ['', '全部部位'], ['weapon', '武器'], ['defense', '防具'], ['jewel', '饰品']
  ].map(function (x) {
    return '<button class="auction-chip' + (s.slot === x[0] ? ' on' : '') + '" data-slot="' + x[0] + '">' + x[1] + '</button>';
  }).join('');
  const types = [
    ['all', '全部'], ['fixed', '一口价'], ['bid', '竞价'], ['buyout', '可一口价']
  ].map(function (x) {
    return '<button class="auction-chip' + (s.type === x[0] ? ' on' : '') + '" data-type="' + x[0] + '">' + x[1] + '</button>';
  }).join('');
  const rarities = [0, 1, 2, 3, 4, 5].map(function (r) {
    return '<button class="auction-chip rar' + (s.rarity.indexOf(r) >= 0 ? ' on' : '') + '" data-rarity="' + r + '" style="--c:' +
      Auction.color(r) + '">' + Auction.rarityName(r) + '</button>';
  }).join('');
  const sorts = [
    ['time', '时间'], ['price', '价格'], ['remain', '剩余'], ['rarity', '品质'], ['power', '战力']
  ].map(function (x) {
    return '<button class="auction-chip' + (s.sort === x[0] ? ' on' : '') + '" data-sort="' + x[0] + '">' + x[1] + '</button>';
  }).join('');
  const isHistory = s.tab === 'history';
  const mainAction = isHistory ? '' : (s.tab === 'wanted'
    ? '<button class="auction-sellbtn" id="auctionWantedBtn" ' + (imported ? '' : 'disabled') + '>＋ 发 布 求 购</button>'
    : '<button class="auction-sellbtn" id="auctionSellBtn" ' + (imported ? '' : 'disabled') + '>＋ 上 架 寄 卖</button>');
  const mask = el('div', 'modal-mask auction-mask');
  mask.innerHTML =
    '<div class="panel auction-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="auction-head">' +
        '<div class="auction-title"><b>交 易 所</b><span>竞价 · 一口价 · 求购 · 成交税 5%</span></div>' +
        '<div class="auction-chips">' +
          '<span class="auction-wallet">金币 <b>' + Auction.money(gold) + '</b></span>' +
          '<span class="auction-active">在售 <b>' + (me.active || 0) + '</b> / ' + (me.max || 5) + '</span>' +
          '<span class="auction-rep">' + Auction.esc(Auction.repText(me.rep)) + '</span>' +
        '</div>' +
        '<button class="mail-close" id="auctionClose">×</button>' +
      '</div>' +
      '<div class="auction-tabs">' + tabs +
        '<span class="auction-tabnote">今日上架 ' + (me.dayCount || 0) + '/' + (me.dayMax || 10) +
        ' · 今日求购 ' + (me.wantedDay || 0) + '/' + (me.wantedDayMax || 5) +
        ' · 求购在挂 ' + (me.wantedActive || 0) + '/' + (me.wantedMax || 3) + '</span>' +
      '</div>' +
      (imported ? '' : '<div class="auction-warn">资产迁移中：可浏览，暂不能上架或购买</div>') +
      (s.error ? '<div class="auction-warn err">' + Auction.esc(s.error) + '</div>' : '') +
      '<div class="auction-filters">' +
        (isHistory
          ? '<div class="auction-frow"><span class="auction-histnote">最近 50 条寄卖记录 · 上架 / 成交 / 到期退回 / 取消</span></div>'
          : (s.tab === 'wanted' ? '' :
            '<div class="auction-frow">' + types + '<span class="auction-sep"></span>' + slots + '</div>') +
            '<div class="auction-frow">' + rarities + '</div>' +
            '<div class="auction-frow">' + sorts +
              '<button class="auction-chip order" data-order="1">' + (s.order === 'asc' ? '↑ 升序' : '↓ 降序') + '</button>' +
              '<span class="auction-search"><input id="auctionKeyword" placeholder="搜索装备 / 卖家" value="' + Auction.esc(s.keyword) + '"><button data-search="1">搜 索</button></span>' +
              mainAction +
            '</div>') +
      '</div>' +
      '<div class="auction-body" id="auctionBody"></div>' +
      '<div class="auction-foot">' +
        '<button class="btn ghost sm" id="auctionPrev">‹ 上一页</button>' +
        '<span class="auction-page" id="auctionPage">' +
          (isHistory
            ? '第 ' + (s.histPage || 1) + ' / ' + (s.histPages || 1) + ' 页 · 共 ' + (s.histTotal || 0) + ' 条'
            : '第 ' + (s.page || 1) + ' / ' + (s.pages || 1) + ' 页 · 共 ' + (s.total || 0) + ' 条') +
        '</span>' +
        '<button class="btn ghost sm" id="auctionNext">下一页 ›</button>' +
        '<span class="auction-rule">上架费 1%（10~2000）· 成交税 5% · 竞价到期最高价成交 · 无人出价邮件退回</span>' +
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
      Auction.s.histPage = 1;
      Auction.render();
      Auction.sendList();
    };
  });
  mask.querySelectorAll('[data-type]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Auction.s.type = b.dataset.type;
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
  const orderBtn = mask.querySelector('[data-order]');
  if (orderBtn) orderBtn.onclick = function () {
    Audio2.click();
    Auction.s.order = Auction.s.order === 'asc' ? 'desc' : 'asc';
    Auction.s.page = 1;
    Auction.render();
    Auction.sendList();
  };
  const search = mask.querySelector('[data-search]');
  if (search) search.onclick = function () {
    Audio2.click();
    const input = mask.querySelector('#auctionKeyword');
    Auction.s.keyword = String(input ? input.value : '').trim().slice(0, 24);
    Auction.s.page = 1;
    Auction.render();
    Auction.sendList();
  };
  const kw = mask.querySelector('#auctionKeyword');
  if (kw) kw.onkeydown = function (e) { if (e.key === 'Enter' && search) search.click(); };
  const sellBtn = mask.querySelector('#auctionSellBtn');
  if (sellBtn) sellBtn.onclick = function () { Audio2.click(); Auction.openSell(); };
  const wantedBtn = mask.querySelector('#auctionWantedBtn');
  if (wantedBtn) wantedBtn.onclick = function () { Audio2.click(); Auction.openWanted(); };
  mask.querySelector('#auctionPrev').onclick = function () {
    if (Auction.s.tab === 'history') {
      if (Auction.s.histPage <= 1) return;
      Audio2.click();
      Auction.s.histPage -= 1;
      Auction.sendList();
      return;
    }
    if (Auction.s.page <= 1) return;
    Audio2.click();
    Auction.s.page -= 1;
    Auction.sendList();
  };
  mask.querySelector('#auctionNext').onclick = function () {
    if (Auction.s.tab === 'history') {
      if (Auction.s.histPage >= (Auction.s.histPages || 1)) return;
      Audio2.click();
      Auction.s.histPage += 1;
      Auction.sendList();
      return;
    }
    if (Auction.s.page >= (Auction.s.pages || 1)) return;
    Audio2.click();
    Auction.s.page += 1;
    Auction.sendList();
  };
  Auction.renderBody();
  Auction.tickCountdowns();
};

/* ---------- 列表区 ---------- */
Auction.renderBody = function () {
  const box = document.querySelector('#auctionBody');
  if (!box) return;
  if (Auction.s.loading) { box.innerHTML = Auction.skeleton(); return; }
  if (Auction.s.tab === 'history') {
    const rows = Auction.s.historyRows || [];
    if (!rows.length) {
      box.innerHTML = '<div class="auction-empty">还没有寄卖记录 · 上架后这里会记录成交 / 到期退回 / 取消</div>';
      return;
    }
    box.innerHTML = '<div class="auction-mine auction-hist">' + rows.map(Auction.historyRowHtml).join('') + '</div>';
    return;
  }
  if (Auction.s.tab === 'wanted') {
    const rows = Auction.s.wantedRows || [];
    if (!rows.length) {
      box.innerHTML = '<div class="auction-empty">暂时没有求购单 · 发布一条求购，让卖家来找你</div>';
      return;
    }
    box.innerHTML = '<div class="auction-wanted-list">' + rows.map(Auction.wantedRowHtml).join('') + '</div>';
    Auction.mountIcons(box);
    box.querySelectorAll('[data-supply]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Audio2.click();
        Auction.openSupply(b.dataset.supply);
      };
    });
    box.querySelectorAll('[data-wcancel]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Audio2.click();
        Auction.cancelWanted(b.dataset.wcancel);
      };
    });
    return;
  }
  const rows = Auction.s.rows || [];
  const mineWanted = (Auction.s.tab === 'mine' && Auction.s.wantedRows) ? Auction.s.wantedRows : [];
  if (!rows.length && !mineWanted.length) {
    box.innerHTML = '<div class="auction-empty">' +
      (Auction.s.tab === 'mine' ? '你还没有寄卖或求购记录' :
        Auction.s.tab === 'watch' ? '还没有关注任何拍卖 · 点卡片右上角 ★ 关注' : '交易所暂时没有装备 · 去寄卖第一件') + '</div>';
    return;
  }
  let html = '';
  if (rows.length) {
    html += Auction.s.tab === 'mine'
      ? '<div class="auction-mine">' + rows.map(Auction.rowHtml).join('') + '</div>'
      : '<div class="auction-grid">' + rows.map(Auction.cardHtml).join('') + '</div>';
  } else if (mineWanted.length) {
    html += '<div class="auction-empty sm">没有装备寄卖，下面是你的求购</div>';
  }
  if (mineWanted.length) {
    html += '<div class="auction-subtitle">我 的 求 购</div><div class="auction-wanted-list">' +
      mineWanted.map(Auction.wantedRowHtml).join('') + '</div>';
  }
  box.innerHTML = html;
  Auction.mountIcons(box);
  box.querySelectorAll('[data-watch]').forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      Audio2.click();
      Auction.toggleWatch(b.dataset.watch, b.classList.contains('on'));
    };
  });
  if (Auction.s.tab === 'mine') {
    box.querySelectorAll('[data-cancel]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Audio2.click();
        Auction.cancel(b.dataset.cancel);
      };
    });
    box.querySelectorAll('[data-wcancel]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Audio2.click();
        Auction.cancelWanted(b.dataset.wcancel);
      };
    });
  } else {
    box.querySelectorAll('[data-lid]').forEach(function (node) {
      node.onclick = function (e) {
        if (e.target.closest('[data-buy]') || e.target.closest('[data-bid]') || e.target.closest('[data-watch]')) return;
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
    box.querySelectorAll('[data-bid]').forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        Audio2.click();
        Auction.openDetail(b.dataset.bid, true);
      };
    });
  }
};
Auction.mountIcons = function (root) {
  root.querySelectorAll('[data-ic]').forEach(function (node) {
    const lid = node.dataset.ic;
    const row = (Auction.s.rows || []).find(function (r) { return r.id === lid; }) ||
      (Auction.s.wantedRows || []).find(function (r) { return r.id === lid; });
    if (!row) return;
    const item = row.kind === 'wanted'
      ? { tplId: row.tplId, slot: row.slot, rarity: row.rarity }
      : row.item;
    if (!item) return;
    node.innerHTML = '';
    node.appendChild(Auction.icon(item, Number(node.dataset.size) || 108));
  });
};
Auction.skeleton = function () {
  let out = '<div class="auction-grid">';
  for (let i = 0; i < 15; i++) out += '<div class="auction-card sk"></div>';
  return out + '</div>';
};
Auction.modeName = function (r) {
  return r.mode === 'bid' ? '竞 价' : '一口价';
};
Auction.cardHtml = function (r) {
  const it = r.item || {};
  const col = Auction.color(it.rarity);
  const stats = (typeof statsLine === 'function' ? statsLine(it.stats || {}, true) : '');
  const can = r.canBuy && Auction.canUse();
  const canBid = r.canBid && Auction.canUse();
  const bid = r.mode === 'bid';
  const priceLine = bid
    ? '<div class="ac-price"><span>当前</span> <b>' + Auction.money(r.currentPrice) + '</b></div>' +
      '<div class="ac-sub2">起拍 ' + Auction.money(r.startPrice) + ' · 加价 ' + Auction.money(r.step) +
      (r.buyoutPrice ? ' · 一口 ' + Auction.money(r.buyoutPrice) : '') + '</div>'
    : '<div class="ac-price"><b>' + Auction.money(r.price) + '</b> 金币</div>';
  const actions = bid
    ? '<div class="ac-actions"><button class="ac-buy bid" data-bid="' + Auction.esc(r.id) + '" ' + (canBid ? '' : 'disabled') + '>' +
        (canBid ? '出 价' : Auction.esc(r.reason || '不可出价')) + '</button>' +
      (r.buyoutPrice ? '<button class="ac-buy tiny" data-buy="' + Auction.esc(r.id) + '" ' + (can ? '' : 'disabled') + '>一口价</button>' : '') +
      '</div>'
    : '<button class="ac-buy" data-buy="' + Auction.esc(r.id) + '" ' + (can ? '' : 'disabled') + '>' +
        (can ? '购 买' : Auction.esc(r.reason || '不可购买')) + '</button>';
  return '<div class="auction-card ' + (bid ? 'is-bid' : 'is-fixed') + '" data-lid="' + Auction.esc(r.id) + '">' +
    '<button class="ac-watch' + (r.watched ? ' on' : '') + '" data-watch="' + Auction.esc(r.id) + '" title="关注">★</button>' +
    '<div class="ac-mode">' + Auction.modeName(r) + (r.bidCount ? ' · ' + r.bidCount + ' 次' : '') + '</div>' +
    '<div class="ac-icon" data-ic="' + Auction.esc(r.id) + '" data-size="108"></div>' +
    '<div class="ac-name" style="color:' + col + '">' + Auction.esc(it.name || '装备') +
      (it.enh ? ' <i>+' + it.enh + '</i>' : '') + '</div>' +
    '<div class="ac-sub">' + Auction.rarityName(it.rarity) + ' · ' + Auction.slotName(it.slot) + '</div>' +
    '<div class="ac-stats">' + Auction.esc(stats || '—') + '</div>' +
    '<div class="ac-power">战力 ' + Auction.money(it.power || 0) + ' · ' + Auction.esc(r.sellerRep ? r.sellerRep.score : '—') + ' 信誉</div>' +
    priceLine +
    '<div class="ac-remain">剩余 <span data-cd="' + (Date.now() + r.remainMs) + '">' + Auction.remain(r.remainMs) + '</span></div>' +
    '<div class="ac-seller">卖家 ' + Auction.esc(r.sellerName || '玩家') + '</div>' +
    actions +
  '</div>';
};
Auction.rowHtml = function (r) {
  const it = r.item || {};
  const st = { active: '在售', sold: '已售', cancelled: '已下架', expired: '已过期', returned: '退回中' }[r.status] || r.status;
  const cls = r.status === 'active' ? 'on' : r.status === 'sold' ? 'sold' : 'off';
  const bid = r.mode === 'bid';
  const money = bid
    ? '<b>' + Auction.money(r.currentPrice) + '</b><span>' + (r.topBid ? '最高 ' + Auction.esc(r.topBid.name) : '暂无出价') +
      '</span>'
    : '<b>' + Auction.money(r.price) + '</b><span>税 ' + Auction.money(r.tax) + ' · 到手 ' + Auction.money(r.net) + '</span>';
  const cancel = r.status === 'active'
    ? '<button class="btn red sm" data-cancel="' + Auction.esc(r.id) + '">' + (bid && r.bidCount ? '撤销并退款' : '下 架') + '</button>'
    : '<span class="ar-ro">只读</span>';
  return '<div class="auction-row">' +
    '<div class="ar-ic" data-ic="' + Auction.esc(r.id) + '" data-size="92"></div>' +
    '<div class="ar-main"><b style="color:' + Auction.color(it.rarity) + '">' + Auction.esc(it.name || '装备') +
      (it.enh ? ' <i>+' + it.enh + '</i>' : '') + ' <em class="ar-mode">' + Auction.modeName(r) + '</em></b>' +
      '<span>' + Auction.rarityName(it.rarity) + ' · ' + Auction.slotName(it.slot) + ' · 战力 ' + Auction.money(it.power || 0) +
      (bid ? ' · 起拍 ' + Auction.money(r.startPrice) + ' · 加价 ' + Auction.money(r.step) : '') + '</span></div>' +
    '<div class="ar-money">' + money + '</div>' +
    '<div class="ar-status ' + cls + '">' + st + '</div>' +
    '<div class="ar-remain">' + (r.status === 'active'
      ? '剩余 <span data-cd="' + (Date.now() + r.remainMs) + '">' + Auction.remain(r.remainMs) + '</span>' : '—') + '</div>' +
    '<div class="ar-act">' + cancel + '</div>' +
  '</div>';
};
Auction.stamp = function (at) {
  const t = Number(at) || 0;
  if (!t) return '—';
  const d = new Date(t);
  return String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' +
    String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
};
/* p94：寄卖历史行（上架 / 成交 / 到期退回 / 取消，买家只展示昵称） */
Auction.historyRowHtml = function (r) {
  const meta = {
    listed: ['上架', 'on'], sold: ['成交', 'sold'], expired: ['已退回', 'off'], cancelled: ['取消', 'off']
  }[r.type] || [r.type, ''];
  const it = r.item || {};
  const buyer = r.buyerName ? Auction.esc(r.buyerName) : '—';
  const money = r.type === 'sold'
    ? '<b>' + Auction.money(r.price) + '</b><span>税 ' + Auction.money(r.tax) + ' · 到手 ' + Auction.money(r.net) + '</span>'
    : '<b>' + Auction.money(r.price) + '</b><span>上架费 ' + Auction.money(r.fee) + '</span>';
  return '<div class="auction-row auction-hist-row">' +
    '<div class="ah-time">' + Auction.stamp(r.at) + '</div>' +
    '<div class="ar-main"><b style="color:' + Auction.color(it.rarity) + '">' + Auction.esc(it.name || '装备') +
      (it.enh ? ' <i>+' + it.enh + '</i>' : '') + '</b>' +
      '<span>' + Auction.rarityName(it.rarity) + ' · ' + Auction.slotName(it.slot) +
      ' · 战力 ' + Auction.money(it.power || 0) + ' · ' + Auction.esc(r.detail || '') + '</span></div>' +
    '<div class="ar-money">' + money + '</div>' +
    '<div class="ar-status ' + meta[1] + '">' + meta[0] + '</div>' +
    '<div class="ah-buyer">买家 ' + buyer + '</div>' +
  '</div>';
};
Auction.wantedRowHtml = function (o) {
  const mine = o.mine;
  const live = o.status === 'active';
  const col = Auction.color(o.rarity);
  const btn = mine
    ? (live
      ? '<button class="btn red sm" data-wcancel="' + Auction.esc(o.id) + '">撤 销</button>'
      : '<span class="ar-ro">只读</span>')
    : '<button class="ac-buy" data-supply="' + Auction.esc(o.id) + '" ' + (o.canSupply && Auction.canUse() ? '' : 'disabled') + '>' +
        (o.canSupply && Auction.canUse() ? '供 货' : Auction.esc(o.reason || '不可供货')) + '</button>';
  /* p94：结束的求购只在状态位展示一次，不再叠加倒计时 */
  const statusBox = live
    ? '进行中<i>剩余 <span data-cd="' + (Date.now() + o.remainMs) + '">' + Auction.remain(o.remainMs) + '</span></i>'
    : '<span class="aw-done">' + Auction.esc(o.reason || '已结束') + '</span>';
  return '<div class="auction-wanted-row">' +
    '<div class="aw-ic" data-ic="' + Auction.esc(o.id) + '" data-size="86"></div>' +
    '<div class="aw-main"><b style="color:' + col + '">' + Auction.esc(o.name || '装备') + '</b>' +
      '<span>' + Auction.rarityName(o.rarity) + ' · ' + Auction.slotName(o.slot) +
      ' · 还需 ' + o.remainQty + ' / ' + o.qty + ' 件</span>' +
      '<em>买家 ' + Auction.esc(o.buyerName || '玩家') + ' · ' + Auction.esc(Auction.repText(o.buyerRep)) + '</em></div>' +
    '<div class="aw-money"><b>' + Auction.money(o.unitPrice) + '</b><span>单价 · 总价 ' + Auction.money(o.total) + '</span></div>' +
    '<div class="aw-status">' + statusBox + '</div>' +
    '<div class="aw-act">' + btn + '</div>' +
  '</div>';
};

/* ---------- 详情 / 出价 / 购买 / 下架 ---------- */
Auction.find = function (id) {
  return (Auction.s.rows || []).find(function (r) { return String(r.id) === String(id); }) || null;
};
Auction.findWanted = function (id) {
  return (Auction.s.wantedRows || []).find(function (r) { return String(r.id) === String(id); }) || null;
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
  const bid = r.mode === 'bid';
  const floor = bid ? (r.topBid ? r.topBid.amount + r.step : r.startPrice) : 0;
  const history = bid
    ? '<div class="ad-bids"><div class="adb-title">出价记录 · ' + (r.bidCount || 0) + ' 次</div>' +
      ((r.bids || []).length ? r.bids.slice().reverse().map(function (b, i) {
        return '<div class="adb-row' + (i === 0 ? ' top' : '') + '"><span>' + Auction.esc(b.name) +
          '</span><b>' + Auction.money(b.amount) + '</b><i>' + new Date(b.at).toLocaleTimeString('zh-CN', { hour12: false }) + '</i></div>';
      }).join('') : '<div class="adb-empty">还没有人出价</div>') + '</div>'
    : '';
  const bidBox = bid
    ? '<div class="ad-bidbox">' +
        '<div class="ad-floor">最低出价 <b>' + Auction.money(floor) + '</b>（当前 ' + Auction.money(r.currentPrice) +
          ' + 幅度 ' + Auction.money(r.step) + '）</div>' +
        '<div class="ad-bidline"><input id="adBidAmount" type="number" min="' + floor + '" step="' + r.step + '" value="' + floor + '">' +
          '<button class="btn ghost sm" data-quick="0">+幅度</button>' +
          '<button class="btn ghost sm" data-quick="1">+2 幅度</button></div>' +
        (r.buyoutPrice ? '<div class="ad-buyout">一口价 <b>' + Auction.money(r.buyoutPrice) + '</b> 金币，可直接成交并结束竞价</div>' : '') +
      '</div>'
    : '';
  const body =
    '<div class="auction-detail">' +
      '<div class="ad-top"><span style="color:' + Auction.color(it.rarity) + '">' + Auction.esc(it.name || '装备') +
        (it.enh ? ' +' + it.enh : '') + '</span><i>' + Auction.rarityName(it.rarity) + ' · ' + Auction.slotName(it.slot) + '</i></div>' +
      '<div class="ad-stats">' + Auction.esc(lines || '暂无属性') + '</div>' +
      (affixes ? '<div class="ad-affixes">' + affixes + '</div>' : '') +
      '<div class="ad-meta">战力 ' + Auction.money(it.power || 0) + ' · 卖家 ' + Auction.esc(r.sellerName || '玩家') +
        ' · ' + Auction.esc(Auction.repText(r.sellerRep)) +
        ' · 剩余 <span data-cd="' + (Date.now() + r.remainMs) + '">' + Auction.remain(r.remainMs) + '</span></div>' +
      (bid
        ? '<div class="ad-price">当前价 <b>' + Auction.money(r.currentPrice) + '</b> 金币 · 起拍 ' + Auction.money(r.startPrice) + '</div>'
        : '<div class="ad-price">一口价 <b>' + Auction.money(r.price) + '</b> 金币</div>') +
      (r.myBid ? '<div class="ad-mybid">你曾出价 ' + Auction.money(r.myBid) + '（被超越已退回）</div>' : '') +
      history + bidBox +
      '<div class="ad-note">成交税 5%（服务端扣除）· 成交后物品直接进背包，背包满则进邮箱。出价资金立即托管，被超越时全额退回。</div>' +
    '</div>';
  const buttons = [];
  if (bid) {
    if (r.canBid && Auction.canUse()) {
      buttons.push({
        label: '出 价', cls: 'gold', fn: function () {
          const input = document.querySelector('#adBidAmount');
          const amount = Math.round(Number(input && input.value) || 0);
          if (amount < floor) { toast('最低出价 ' + Auction.money(floor), '#ffb08a'); return false; }
          Auction.sendBid(r.id, amount);
        }
      });
    }
    if (r.buyoutPrice && r.canBuy && Auction.canUse()) {
      buttons.push({ label: '一口价 ' + Auction.money(r.buyoutPrice), cls: 'gold', fn: function () { Auction.buy(r.id, true); } });
    }
  } else if (r.canBuy && Auction.canUse()) {
    buttons.push({ label: '购 买', cls: 'gold', fn: function () { Auction.buy(r.id); } });
  } else {
    buttons.push({ label: Auction.esc(r.reason || '不可购买'), cls: 'ghost' });
  }
  buttons.push({
    label: r.watched ? '取消关注' : '关注拍卖', cls: 'ghost', fn: function () {
      Auction.toggleWatch(r.id, r.watched);
    }
  });
  buttons.push({
    label: '关注模板', cls: 'ghost', fn: function () {
      Net.send({ t: 'auctionWatch', reqId: Auction.nextReq(), target: 'tpl', id: it.tplId, on: true });
      toast('已关注该装备模板，相关拍卖到期前会提醒', '#ffe0a0');
    }
  });
  const mask = Screens.modal({ title: '寄 卖 详 情', sub: bid ? '竞 价' : '一 口 价', body: body, buttons: buttons, width: 960 });
  const input = mask.querySelector('#adBidAmount');
  mask.querySelectorAll('[data-quick]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      if (!input) return;
      const add = Number(b.dataset.quick) + 1;
      input.value = floor + (add - 1) * r.step;
    };
  });
};
Auction.sendBid = function (id, amount) {
  if (Auction.s.pending) return;
  if (!Auction.canUse()) { toast('请先完成资产迁移', '#ffb08a'); return; }
  Auction.s.pending = true;
  Net.send({ t: 'auctionBid', reqId: Auction.nextReq(), listingId: String(id), amount: Math.round(amount) });
  toast('出价提交中…', '#ffe0a0');
};
Auction.buy = function (id, isBuyout) {
  if (Auction.s.pending) return;
  if (!Auction.canUse()) { toast('请先完成资产迁移', '#ffb08a'); return; }
  const r = Auction.find(id);
  if (!r || !r.canBuy) { toast((r && r.reason) || '该商品已不可购买', '#ffb08a'); return; }
  const price = r.mode === 'bid' ? r.buyoutPrice : r.price;
  const name = r.item ? r.item.name : '装备';
  Screens.confirm({
    title: r.mode === 'bid' ? '确 认 一 口 价' : '确 认 购 买',
    body: '以 <b>' + Auction.money(price) + '</b> 金币' + (r.mode === 'bid' ? '一口价成交' : '购买') +
      '「' + Auction.esc(name) + '」？<br>' +
      (r.mode === 'bid' ? '当前最高出价者会被全额退款并收到通知，竞价立即结束。<br>' : '') +
      '成交税 5% 由卖家承担，物品将直接进入背包（背包满则进邮箱）。',
    ok: r.mode === 'bid' ? '确认成交' : '确认购买',
    onOk: function () {
      Auction.s.pending = true;
      Net.send({ t: 'auctionBuy', reqId: Auction.nextReq(), listingId: String(id), buyout: !!isBuyout });
      toast('购买中…', '#ffe0a0');
    }
  });
};
Auction.cancel = function (id) {
  if (Auction.s.pending) return;
  const r = Auction.find(id);
  const name = r && r.item ? r.item.name : '该装备';
  const hasBid = !!(r && r.mode === 'bid' && r.bidCount);
  Screens.confirm({
    title: hasBid ? '撤 销 拍 卖' : '下 架 寄 卖',
    body: '确定' + (hasBid ? '撤销' : '下架') + '「' + Auction.esc(name) + '」？<br>' +
      (hasBid ? '当前最高出价将被全额退回，撤销会降低你的信誉。<br>' : '') +
      '上架费不退，装备将通过邮件退回。',
    ok: hasBid ? '确认撤销' : '确认下架',
    onOk: function () {
      Net.send({ t: 'auctionCancel', reqId: Auction.nextReq(), listingId: String(id) });
      Auction.s.pending = true;
    }
  });
};
Auction.toggleWatch = function (id, wasOn) {
  Net.send({ t: 'auctionWatch', reqId: Auction.nextReq(), target: 'listing', id: String(id), on: !wasOn });
  const r = Auction.find(id);
  if (r) r.watched = !wasOn;
  toast(wasOn ? '已取消关注' : '已关注该拍卖，结束前会提醒', '#ffe0a0');
  Auction.render();
};
/* p94：站内邮件里的「前往交易所」链接 */
Auction.gotoMail = function (a) {
  try { if (MP && MP.closeMail) MP.closeMail(); } catch (e) {}
  if (!Auction.open()) return;
  const tab = a && a.tab === 'wanted' ? 'wanted' : (a && a.tab === 'history' ? 'history' : 'bid');
  Auction.s.tab = tab;
  Auction.s.page = 1;
  Auction.s.histPage = 1;
  Auction.s.focusId = (tab !== 'history' && a && a.id) ? String(a.id) : '';
  Auction.render();
  Auction.sendList();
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
  Auction.s.sell = { open: true, selected: '', mode: 'fixed', price: 0, startPrice: 0, step: 10, buyout: 0, hours: 24 };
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
  const s = Auction.s.sell;
  const price = Math.max(0, Math.round(Number(s.mode === 'bid' ? s.startPrice : s.price) || 0));
  const fee = Auction.feeOf(price);
  const cap = sel ? Auction.priceCap(sel) : 0;
  const bad = !sel || price < 100 || price > (cap || 0) ||
    (s.mode === 'bid' && (!(s.step >= 1) || (s.buyout > 0 && s.buyout < price + s.step) || s.buyout > cap));
  const modeTabs = [['fixed', '一 口 价'], ['bid', '竞 价 拍 卖']].map(function (x) {
    return '<button class="auction-modebtn' + (s.mode === x[0] ? ' on' : '') + '" data-mode="' + x[0] + '">' + x[1] + '</button>';
  }).join('');
  const hours = [1, 6, 12, 24].map(function (h) {
    return '<button class="auction-chip' + (s.hours === h ? ' on' : '') + '" data-hours="' + h + '">' + h + ' 小时</button>';
  }).join('');
  /* p94：未选装备时价格区间显示「—」，并禁用提交 */
  const capText = cap > 0 ? String(cap) : '—';
  const priceBox = s.mode === 'fixed'
    ? '<div class="auction-pricebox">' +
        '<label>一口价</label>' +
        '<div class="ap-in"><input id="sellPrice" type="number" min="100" step="10" value="' + (s.price || '') + '" placeholder="100 ~ ' + capText + '"><span>金币</span></div>' +
        '<div class="ap-sum" id="sellSum">上架费 ' + fee + ' · 成交税 ' + Auction.taxOf(price) + ' · 到手 <b>' + Math.max(0, price - Auction.taxOf(price)) + '</b></div>' +
        '<div class="ap-cap">价格区间 100 ~ ' + capText + ' · 上架费不退 · 24 小时到期邮件退回</div>' +
      '</div>'
    : '<div class="auction-pricebox">' +
        '<label>起拍价</label>' +
        '<div class="ap-in"><input id="sellStart" type="number" min="100" step="10" value="' + (s.startPrice || '') + '" placeholder="100 ~ ' + capText + '"><span>金币</span></div>' +
        '<label>加价幅度</label>' +
        '<div class="ap-in"><input id="sellStep" type="number" min="1" step="1" value="' + (s.step || 10) + '"><span>金币</span></div>' +
        '<label>一口价（可留空）</label>' +
        '<div class="ap-in"><input id="sellBuyout" type="number" min="0" step="10" value="' + (s.buyout || '') + '" placeholder="留空则纯竞价"><span>金币</span></div>' +
        '<div class="auction-hours"><span>时长</span>' + hours + '</div>' +
        '<div class="ap-sum" id="sellSum">上架费 ' + fee + ' · 起拍 ' + Auction.money(price) +
          ' · 成交税 5% 从成交价扣除</div>' +
        '<div class="ap-cap">出价资金立即托管，被超越全额退回；到期最高价成交，无人出价邮件退回。</div>' +
      '</div>';
  const mask = el('div', 'modal-mask auction-sell-mask');
  mask.innerHTML =
    '<div class="panel auction-panel auction-sell-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="auction-head"><div class="auction-title"><b>上 架 寄 卖</b><span>托管后从背包移出 · 竞价 / 一口价</span></div>' +
        '<button class="mail-close" id="sellClose">×</button></div>' +
      '<div class="auction-sell-body">' +
        '<div class="auction-sell-left"><div class="asl-title">背包装备 · 仅未装备</div>' +
          '<div class="auction-bagrid" id="sellBag">' + cells + '</div></div>' +
        '<div class="auction-sell-right" id="sellRight">' + preview +
          '<div class="auction-modes">' + modeTabs + '</div>' +
          priceBox +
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
  mask.querySelectorAll('[data-mode]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Auction.s.sell.mode = b.dataset.mode;
      Auction.renderSell();
    };
  });
  mask.querySelectorAll('[data-hours]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Auction.s.sell.hours = Number(b.dataset.hours);
      Auction.renderSell();
    };
  });
  function badNow() {
    const ss = Auction.s.sell;
    const p = Math.round(Number(ss.mode === 'bid' ? ss.startPrice : ss.price) || 0);
    if (!ss.selected || p < 100 || p > cap) return true;
    if (ss.mode === 'bid') {
      if (!(ss.step >= 1)) return true;
      if (ss.buyout > 0 && ss.buyout < p + ss.step) return true;
      if (ss.buyout > cap) return true;
    }
    return false;
  }
  function refreshSum() {
    const ss = Auction.s.sell;
    const p = Math.round(Number(ss.mode === 'bid' ? ss.startPrice : ss.price) || 0);
    const sum = mask.querySelector('#sellSum');
    const ok = mask.querySelector('#sellOk');
    if (sum) {
      sum.innerHTML = ss.mode === 'fixed'
        ? '上架费 ' + Auction.feeOf(p) + ' · 成交税 ' + Auction.taxOf(p) + ' · 到手 <b>' + Math.max(0, p - Auction.taxOf(p)) + '</b>'
        : '上架费 ' + Auction.feeOf(p) + ' · 起拍 ' + Auction.money(p) + ' · 一口价 ' +
          (ss.buyout > 0 ? Auction.money(ss.buyout) : '未设置');
      sum.classList.toggle('bad', badNow());
    }
    if (ok) ok.disabled = badNow();
  }
  const bind = function (id, key) {
    const node = mask.querySelector('#' + id);
    if (!node) return;
    node.oninput = function () {
      Auction.s.sell[key] = Math.round(Number(node.value) || 0);
      refreshSum();
    };
  };
  bind('sellPrice', 'price');
  bind('sellStart', 'startPrice');
  bind('sellStep', 'step');
  bind('sellBuyout', 'buyout');
  const ok = mask.querySelector('#sellOk');
  if (ok) ok.onclick = function () {
    if (Auction.s.pending || badNow()) return;
    Audio2.click();
    Auction.s.pending = true;
    try { MP.syncInventory(); } catch (e) {}
    const ss = Auction.s.sell;
    const payload = {
      t: 'auctionSell', reqId: Auction.nextReq(), uid: ss.selected,
      mode: ss.mode, hours: ss.hours
    };
    if (ss.mode === 'fixed') payload.price = ss.price;
    else {
      payload.startPrice = ss.startPrice;
      payload.step = ss.step;
      payload.buyout = ss.buyout || 0;
    }
    Net.send(payload);
    ok.disabled = true;
    ok.textContent = '上 架 中…';
  };
};

/* ---------- 求购发布 / 供货 ---------- */
Auction.tplList = function () {
  const arr = (typeof DB !== 'undefined' && DB.equips && DB.equips.items) ? DB.equips.items.slice() : [];
  return arr.filter(function (t) { return t && t.id != null; })
    .sort(function (a, b) { return (a.rarity - b.rarity) || (a.id - b.id); });
};
Auction.openWanted = function () {
  if (!Auction.canUse()) { toast('请先完成资产迁移', '#ffb08a'); return; }
  const list = Auction.tplList();
  const first = list[0] || null;
  Auction.s.wanted = {
    open: true, tplId: first ? first.id : 0, qty: 1,
    unitPrice: first ? Math.max(100, Math.round((first.price || 100))) : 100, hours: 24
  };
  Auction.renderWanted();
};
Auction.removeWantedNode = function () {
  const n = document.querySelector('.auction-wanted-mask');
  if (n) n.remove();
  if (Auction._wantedEsc) { Screens.removeEsc(Auction._wantedEsc); Auction._wantedEsc = null; }
};
Auction.closeWanted = function () {
  Auction.s.wanted.open = false;
  Auction.removeWantedNode();
};
Auction.renderWanted = function () {
  if (!Auction.s.wanted.open) return;
  Auction.removeWantedNode();
  const w = Auction.s.wanted;
  const tpl = (function () { try { return eqTpl(w.tplId); } catch (e) { return null; } })();
  const list = Auction.tplList();
  const options = list.map(function (t) {
    return '<option value="' + t.id + '"' + (Number(t.id) === Number(w.tplId) ? ' selected' : '') + '>' +
      '[' + Auction.rarityName(t.rarity) + '] ' + Auction.esc(t.name) + ' #' + t.id + '</option>';
  }).join('');
  const total = Math.max(0, Math.round(w.qty) * Math.round(w.unitPrice));
  const hours = [1, 6, 12, 24].map(function (h) {
    return '<button class="auction-chip' + (w.hours === h ? ' on' : '') + '" data-whours="' + h + '">' + h + ' 小时</button>';
  }).join('');
  const mask = el('div', 'modal-mask auction-wanted-mask');
  mask.innerHTML =
    '<div class="panel auction-panel auction-wanted-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="auction-head"><div class="auction-title"><b>发 布 求 购</b><span>资金预托管 · 卖家供货即成交 · 成交税 5%</span></div>' +
        '<button class="mail-close" id="wantedClose">×</button></div>' +
      '<div class="auction-wanted-body">' +
        '<div class="aw-prev"><div class="aw-prev-ic" id="wantedIc"></div>' +
          '<div class="aw-prev-name" style="color:' + Auction.color(tpl ? tpl.rarity : 0) + '">' +
            Auction.esc(tpl ? tpl.name : '选择模板') + '</div>' +
          '<div class="aw-prev-sub">' + Auction.esc(tpl ? Auction.rarityName(tpl.rarity) + ' · ' + Auction.slotName(tpl.type) : '') + '</div></div>' +
        '<div class="aw-form">' +
          '<label>物品模板</label>' +
          '<select id="wantedTpl">' + options + '</select>' +
          '<div class="aw-grid">' +
            '<div><label>数量（1~20）</label><input id="wantedQty" type="number" min="1" max="20" step="1" value="' + w.qty + '"></div>' +
            '<div><label>单价（金币）</label><input id="wantedPrice" type="number" min="100" step="10" value="' + w.unitPrice + '"></div>' +
          '</div>' +
          '<label>时长</label><div class="auction-hours">' + hours + '</div>' +
          '<div class="aw-total">预托管合计 <b id="wantedTotal">' + Auction.money(total) + '</b> 金币</div>' +
          '<div class="aw-note">发布即从钱包扣除全款；卖家供货后按件结算，剩余未成交部分撤销 / 到期自动退回。</div>' +
          '<div class="auction-sell-foot">' +
            '<button class="btn ghost" id="wantedCancel">取 消</button>' +
            '<button class="btn gold" id="wantedOk" ' + (total < 100 ? 'disabled' : '') + '>确 认 发 布</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) Auction.closeWanted(); };
  mask.querySelector('#wantedClose').onclick = function () { Audio2.click(); Auction.closeWanted(); };
  mask.querySelector('#wantedCancel').onclick = function () { Audio2.click(); Auction.closeWanted(); };
  Auction._wantedEsc = Screens.pushEsc(function () { Auction.closeWanted(); return true; });
  if (tpl) mask.querySelector('#wantedIc').appendChild(iconEl('equip', equipIconMeta(tpl), 118));
  mask.querySelector('#wantedTpl').onchange = function (e) {
    Auction.s.wanted.tplId = Number(e.target.value) || 0;
    Auction.renderWanted();
  };
  mask.querySelectorAll('[data-whours]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      Auction.s.wanted.hours = Number(b.dataset.whours);
      Auction.renderWanted();
    };
  });
  const qty = mask.querySelector('#wantedQty');
  const price = mask.querySelector('#wantedPrice');
  function refresh() {
    const ww = Auction.s.wanted;
    ww.qty = Math.max(1, Math.min(20, Math.round(Number(qty.value) || 1)));
    ww.unitPrice = Math.max(0, Math.round(Number(price.value) || 0));
    const t = ww.qty * ww.unitPrice;
    const node = mask.querySelector('#wantedTotal');
    if (node) node.textContent = Auction.money(t);
    const ok = mask.querySelector('#wantedOk');
    if (ok) ok.disabled = t < 100 || ww.unitPrice < 100;
  }
  qty.oninput = refresh;
  price.oninput = refresh;
  const ok = mask.querySelector('#wantedOk');
  if (ok) ok.onclick = function () {
    const ww = Auction.s.wanted;
    const t = ww.qty * ww.unitPrice;
    if (Auction.s.pending || t < 100 || ww.unitPrice < 100) return;
    Audio2.click();
    Auction.s.pending = true;
    Net.send({
      t: 'auctionWantedCreate', reqId: Auction.nextReq(), tplId: ww.tplId,
      qty: ww.qty, unitPrice: ww.unitPrice, hours: ww.hours
    });
    ok.disabled = true;
    ok.textContent = '发 布 中…';
  };
};
/* p94：供货候选由服务端按「严格优先 / 同品质放宽」计算，客户端只展示匹配度与差价 */
Auction.openSupply = function (id) {
  const o = Auction.findWanted(id);
  if (!o || !o.canSupply) { toast((o && o.reason) || '该求购不可供货', '#ffb08a'); return; }
  Auction.s.supply = { wantedId: String(id), rows: [], order: o, total: 0 };
  Net.send({ t: 'auctionSupplyCandidates', reqId: Auction.nextReq(), wantedId: String(id) });
  toast('正在匹配可供货装备…', '#ffe0a0');
};
Auction.renderSupply = function (m) {
  const o = m.order || Auction.s.supply.order;
  const list = Array.isArray(m.rows) ? m.rows : [];
  Auction.s.supply = { wantedId: o.id, rows: list, order: o, total: Number(m.total) || list.length };
  if (!list.length) {
    toast('背包里没有与「' + (o.name || '该求购') + '」同品质可匹配的装备', '#ffb08a');
    return;
  }
  const rows = list.map(function (r) {
    const it = r.item || {};
    const diff = Math.round(Number(r.priceDiff) || 0);
    const diffText = diff === 0 ? '与参考价持平'
      : (diff > 0 ? '高于参考价 +' + Auction.money(diff) : '低于参考价 -' + Auction.money(-diff));
    return '<label class="supply-cell"><input type="checkbox" value="' + Auction.esc(r.uid) + '">' +
      '<span class="supply-ic" data-sic="' + Auction.esc(r.uid) + '"></span>' +
      '<b style="color:' + Auction.color(it.rarity) + '">' + Auction.esc(it.name || '装备') +
        (it.enh ? ' +' + it.enh : '') + '</b>' +
      '<i>战力 ' + Auction.money(it.power || 0) + '</i>' +
      '<span class="supply-tag' + (r.exact ? ' exact' : '') + '">' + Auction.esc(r.match) +
        ' ' + (Number(r.matchPct) || 0) + '%</span>' +
      '<em class="supply-diff' + (diff >= 0 ? ' up' : ' down') + '">' + Auction.esc(diffText) + '</em></label>';
  }).join('');
  const spec = Auction.rarityName(o.rarity) + ' · ' + Auction.slotName(o.slot) + ' · 模板 #' + o.tplId;
  const body = '<div class="supply-box"><div class="supply-tip">求购「' + Auction.esc(o.name || '装备') + '」' + spec +
    ' · 还需 ' + o.remainQty + ' 件 · 单价 ' + Auction.money(o.unitPrice) + ' · 成交税 5% 由你承担' +
    '<br><span class="supply-note">同品质下严格匹配优先，同部位 / 同类武器也可供货；品质不同不会混配。</span></div>' +
    '<div class="supply-grid" id="supplyGrid">' + rows + '</div>' +
    '<div class="supply-sum" id="supplySum">已选 0 件 · 实收 0 金币</div></div>';
  const mask = Screens.modal({
    title: '供 货 给 求 购', sub: '匹配度 · 差价 · 按件结算', body: body, width: 960,
    buttons: [
      { label: '取 消', cls: 'ghost' },
      {
        label: '确认供货', cls: 'gold', fn: function () {
          if (Auction.s.pending) return false;
          const checked = Array.from(mask.querySelectorAll('#supplyGrid input:checked')).map(function (x) { return x.value; });
          if (!checked.length) { toast('请勾选要供货的装备', '#ffb08a'); return false; }
          Auction.s.pending = true;
          Net.send({ t: 'auctionWantedSupply', reqId: Auction.nextReq(), wantedId: o.id, uids: checked });
          toast('供货提交中…', '#ffe0a0');
          return true;
        }
      }
    ]
  });
  mask.querySelectorAll('[data-sic]').forEach(function (node) {
    const r = list.find(function (x) { return String(x.uid) === node.dataset.sic; });
    if (!r) return;
    let tpl = null;
    try { tpl = eqTpl((r.item || {}).tplId); } catch (e) {}
    if (tpl) node.appendChild(iconEl('equip', equipIconMeta(tpl), 64));
  });
  const grid = mask.querySelector('#supplyGrid');
  const sum = mask.querySelector('#supplySum');
  grid.onchange = function () {
    const picked = Array.from(grid.querySelectorAll('input:checked')).map(function (x) {
      return list.find(function (r) { return String(r.uid) === String(x.value); });
    }).filter(Boolean);
    const n = picked.length;
    const gross = n * Number(o.unitPrice || 0);
    const tax = Auction.taxOf(gross);
    const exact = picked.filter(function (r) { return r.exact; }).length;
    sum.textContent = '已选 ' + n + ' 件（严格 ' + exact + ' / 放宽 ' + (n - exact) + '）· 成交额 ' +
      Auction.money(gross) + ' · 税 ' + Auction.money(tax) + ' · 实收 ' + Auction.money(Math.max(0, gross - tax));
  };
};
Auction.cancelWanted = function (id) {
  if (Auction.s.pending) return;
  const o = Auction.findWanted(id) || { name: '该求购', escrowGold: 0 };
  Screens.confirm({
    title: '撤 销 求 购',
    body: '确定撤销「' + Auction.esc(o.name) + '」？<br>剩余托管 <b>' + Auction.money(o.escrowGold) + '</b> 金币将全额退回钱包。',
    ok: '确认撤销',
    onOk: function () {
      Auction.s.pending = true;
      Net.send({ t: 'auctionWantedCancel', reqId: Auction.nextReq(), wantedId: String(id) });
    }
  });
};

/* ---------- 服务端消息 ---------- */
Net.on('auctionState', function (m) {
  if (!m) return;
  if (m.summary) {
    Auction.s.me = m.me || Auction.s.me;
    if (m.me) Auction.s.watch = m.me.watch || Auction.s.watch;
    if (Auction.s.open && !Auction.s.loading) Auction.render();
    return;
  }
  Auction.s.loading = false;
  Auction.s.rows = Array.isArray(m.rows) ? m.rows : [];
  Auction.s.wantedRows = Array.isArray(m.wantedRows) ? m.wantedRows : [];
  Auction.s.me = m.me || Auction.s.me;
  Auction.s.watch = m.watch || (m.me && m.me.watch) || Auction.s.watch;
  Auction.s.page = Math.max(1, Number(m.page) || 1);
  Auction.s.pages = Math.max(1, Number(m.pages) || 1);
  Auction.s.total = Math.max(0, Number(m.total) || 0);
  if (['all', 'mine', 'watch', 'wanted'].indexOf(m.tab) >= 0) {
    Auction.s.tab = m.tab === 'all' ? 'bid' : m.tab;
  }
  Auction.s.error = '';
  if (Auction.s.open) Auction.render();
  /* p94：从邮件链接跳转过来时，定位到对应挂单详情 */
  if (Auction.s.focusId) {
    const target = Auction.find(Auction.s.focusId);
    Auction.s.focusId = '';
    if (target) Auction.openDetail(target.id);
  }
});
/* p94：寄卖历史分页 */
Net.on('auctionHistoryState', function (m) {
  if (!m) return;
  Auction.s.loading = false;
  Auction.s.historyRows = Array.isArray(m.rows) ? m.rows : [];
  Auction.s.histPage = Math.max(1, Number(m.page) || 1);
  Auction.s.histPages = Math.max(1, Number(m.pages) || 1);
  Auction.s.histTotal = Math.max(0, Number(m.total) || 0);
  Auction.s.me = m.me || Auction.s.me;
  Auction.s.error = '';
  if (Auction.s.open) Auction.render();
});
/* p94：求购放宽匹配候选 */
Net.on('auctionSupplyView', function (m) {
  if (!m) return;
  Auction.s.pending = false;
  Auction.renderSupply(m);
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
  const wok = document.querySelector('#wantedOk');
  if (wok) { wok.disabled = false; wok.textContent = '确 认 发 布'; }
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
    toast('成交成功 · 「' + (it.name || '装备') + '」已放入背包', '#8ed178');
  } else {
    toast('成交成功 · 背包已满，物品已发送到邮箱', '#8ed178');
  }
  if (m.wallet) MP.wallet = Object.assign({ ready: true }, m.wallet);
  Auction.render();
  Auction.sendList();
});
Net.on('auctionBidAck', function (m) {
  Auction.s.pending = false;
  if (!m || !m.ok) return;
  if (m.wallet) MP.wallet = Object.assign({ ready: true }, m.wallet);
  toast('出价成功 · 当前价 ' + Auction.money(m.amount) + (m.refunded ? '，已退回前一位 ' + Auction.money(m.refunded) : ''), '#8ed178');
  Auction.render();
  Auction.sendList();
});
Net.on('auctionCancelAck', function (m) {
  Auction.s.pending = false;
  if (!m || !m.ok) return;
  toast(m.msg || '已下架，物品已通过邮件退回', m.pending ? '#ffb08a' : '#ffe0a0');
  Auction.sendList();
});
Net.on('auctionWantedAck', function (m) {
  Auction.s.pending = false;
  if (!m || !m.ok) return;
  if (m.wallet) MP.wallet = Object.assign({ ready: true }, m.wallet);
  Auction.closeWanted();
  Auction.s.tab = 'wanted';
  Auction.s.page = 1;
  toast('求购已发布 · 资金已托管', '#ffe0a0');
  Auction.render();
  Auction.sendList();
});
Net.on('auctionSupplyAck', function (m) {
  Auction.s.pending = false;
  if (!m || !m.ok) return;
  const uidSet = new Set((m.itemIds || []).map(String));
  for (let i = (S.bag || []).length - 1; i >= 0; i--) {
    const b = S.bag[i];
    if (b && b.kind === 'equip' && uidSet.has(String(b.uid))) S.bag.splice(i, 1);
  }
  try { save(); } catch (e) {}
  if (typeof updateHUD === 'function') updateHUD();
  try { MP.syncInventory(); } catch (e) {}
  if (m.wallet) MP.wallet = Object.assign({ ready: true }, m.wallet);
  const relaxed = (m.matches || []).filter(function (x) { return !x.exact; }).length;
  toast('供货成功 · ' + m.qty + ' 件' + (relaxed ? '（同品质放宽 ' + relaxed + ' 件）' : '') +
    '，实收 ' + Auction.money(m.net) + ' 金币（税 ' + Auction.money(m.tax) + '）', '#8ed178');
  Auction.sendList();
});
Net.on('auctionWantedCancelAck', function (m) {
  Auction.s.pending = false;
  if (!m || !m.ok) return;
  if (m.wallet) MP.wallet = Object.assign({ ready: true }, m.wallet);
  toast('求购已撤销 · 退回 ' + Auction.money(m.refund) + ' 金币', '#ffe0a0');
  Auction.sendList();
});
Net.on('auctionOutbid', function (m) {
  if (!m) return;
  toast('你的出价被超越 · ' + Auction.money(m.amount) + ' 金币已退回钱包', '#ffb08a');
  if (Auction.s.open) Auction.sendList();
});
Net.on('auctionWon', function (m) {
  if (!m) return;
  if (m.item) {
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
    try { MP.syncInventory(); } catch (e) {}
  }
  toast('竞拍成功 · 以 ' + Auction.money(m.price) + ' 金币拍得装备', '#8ed178');
  if (Auction.s.open) Auction.sendList();
});
Net.on('auctionWantedFilled', function (m) {
  if (!m) return;
  (m.items || []).forEach(function (x) {
    if (x.channel !== 'bag' || !x.uid || x.tplId == null) return;
    const tpl = (function () { try { return eqTpl(x.tplId); } catch (e) { return null; } })();
    addStack({
      kind: 'equip', tplId: x.tplId,
      stats: x.stats || (tpl ? equipStats(tpl) : null),
      count: 1, uid: x.uid, enh: x.enh || 0,
      affixes: Array.isArray(x.affixes) ? x.affixes : []
    });
  });
  try { save(); } catch (e) {}
  if (typeof updateHUD === 'function') updateHUD();
  try { MP.syncInventory(); } catch (e) {}
  toast('求购到货 · ' + (m.qty || 0) + ' 件，进度 ' + (m.filled || 0) + '/' + (m.qty || 0), '#8ed178');
  if (Auction.s.open) Auction.sendList();
});
Net.on('auctionWantedExpired', function (m) {
  if (!m) return;
  toast('求购已到期 · 托管 ' + Auction.money(m.refund) + ' 金币已退回', '#ffb08a');
  if (Auction.s.open) Auction.sendList();
});
Net.on('auctionWatchAck', function (m) {
  if (!m || !m.ok) return;
  Auction.s.watch = m.watch || Auction.s.watch;
  if (Auction.s.open) Auction.render();
});
Net.on('auctionWatchEnding', function (m) {
  if (!m) return;
  toast('关注的「' + (m.itemName || '拍卖') + '」即将结束 · 剩余 ' + Auction.remain(m.remainMs), '#ffd88a');
  if (Auction.s.open) Auction.sendList();
});
Net.on('auctionWatchNew', function (m) {
  if (!m) return;
  toast('关注的模板有新寄卖 · 「' + (m.itemName || '装备') + '」', '#ffe0a0');
});
Net.on('auctionBidNew', function (m) {
  if (!m || !Auction.s.open) return;
  if (Auction.s.tab === 'mine') Auction.sendList();
});
Net.on('auctionSold', function (m) {
  if (!m) return;
  toast('你的寄卖已成交 · 实收 ' + Auction.money(m.net) + ' 金币', '#ffe0a0');
  Auction.refresh();
});
Net.on('auctionExpired', function (m) {
  if (!m) return;
  toast('有寄卖到期，装备已通过邮件退回', '#ffb08a');
  Auction.refresh();
});

Auction.attach = function () { /* 入口在联机大厅顶部功能带（mp.js） */ };
MP.auction = Auction;
