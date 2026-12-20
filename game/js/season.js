/* p95：竞技场段位与赛季（客户端展示层）
   - 大厅竞技场入口：当前段位 / 排位分 / 赛季剩余天数
   - 竞技场面板新增「赛 季」页签：规则、奖励表、我的排名、好友/队伍排名
   - 资料卡段位徽章；战斗结算面板本局排位加减分
   - 只做展示与服务端请求，所有数值与发奖以服务端为准；不改 mp.js / tbattle.js 原有逻辑 */
var SeasonUI = {
  info: null,
  rank: null,
  scope: 'all',
  tab: 'list',
  sub: 'rules',
  open: false,
  pending: false,
  lastSend: 0,
  lastError: ''
};

SeasonUI.esc = function (v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
};
SeasonUI.tierChip = function (tier, extra) {
  if (!tier) return '';
  const color = tier.color || '#c8b89a';
  return '<i class="p95-tier' + (extra ? ' ' + extra : '') + '" style="--p95tc:' + SeasonUI.esc(color) + '">' +
    SeasonUI.esc(tier.name || '') + '</i>';
};
SeasonUI.rewardText = function (r) {
  r = r || {};
  const parts = [];
  if (r.gold) parts.push('金币 ' + r.gold);
  if (r.diamond) parts.push('钻石 ' + r.diamond);
  const title = r.title && typeof r.title === 'object' ? r.title.name : r.title;
  if (title) parts.push('称号「' + SeasonUI.esc(title) + '」');
  return parts.join(' · ') || '无奖励';
};

/* ---------- 请求 ---------- */
SeasonUI.refresh = function (force) {
  if (typeof Net === 'undefined' || !Net.connected) return;
  const now = Date.now();
  if (!force && now - SeasonUI.lastSend < 1200) return;
  SeasonUI.lastSend = now;
  Net.send({ t: 'seasonInfo' });
};
SeasonUI.loadRank = function (scope, force) {
  if (typeof Net === 'undefined' || !Net.connected) return;
  if (scope) SeasonUI.scope = scope;
  if (!force && SeasonUI.rank && SeasonUI.rank.scope === SeasonUI.scope) return;
  Net.send({ t: 'seasonRank', scope: SeasonUI.scope, page: 1 });
};
SeasonUI.claim = function (seasonId) {
  if (SeasonUI.pending) return;
  if (typeof Net === 'undefined' || !Net.connected) { toast('请先进入联机大厅', '#ffb08a'); return; }
  SeasonUI.pending = true;
  Net.send({ t: 'seasonClaim', seasonId: seasonId || '' });
};

/* ---------- 大厅入口 ---------- */
SeasonUI.syncLobby = function () {
  const me = SeasonUI.info && SeasonUI.info.me;
  const se = SeasonUI.info && SeasonUI.info.season;
  const btn = document.getElementById('mpArenaBtn');
  if (!btn) return;
  if (!me || !se) {
    SeasonUI.refresh();
    if (typeof Net !== 'undefined' && !Net.connected) {
      setTimeout(function () { if (!SeasonUI.info) SeasonUI.refresh(true); }, 900);
    }
    return;
  }
  if (Date.now() - (SeasonUI.lastInfoAt || 0) > 30000) SeasonUI.refresh();
  const em = btn.querySelector('.fnt em');
  if (em) em.textContent = me.tier.name + ' · 剩 ' + se.daysLeft + ' 天';
  let tag = btn.querySelector('.p95-lobby-badge');
  if (!tag) {
    tag = el('i', 'p95-lobby-badge');
    btn.appendChild(tag);
  }
  if (tag) tag.textContent = '排位 ' + me.rating;
};

/* ---------- 竞技场页签 ---------- */
SeasonUI.ensureTabs = function (panel) {
  if (!panel || panel.querySelector('.p95-arena-tabs')) return;
  const tabs = el('div', 'p95-arena-tabs');
  tabs.innerHTML =
    '<button data-p95tab="list" class="on">对 手</button>' +
    '<button data-p95tab="season">赛 季</button>' +
    '<span class="p95-tabs-tip" id="p95TabsTip"></span>';
  const list = panel.querySelector('.arena-list');
  if (list && list.parentNode) list.parentNode.insertBefore(tabs, list);
  else panel.appendChild(tabs);
  const view = el('div', 'p95-season-view');
  view.style.display = 'none';
  const foot = panel.querySelector('.arena-foot');
  if (foot && foot.parentNode) foot.parentNode.insertBefore(view, foot);
  else panel.appendChild(view);
  tabs.querySelectorAll('[data-p95tab]').forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      try { Audio2.click(); } catch (err) {}
      SeasonUI.setTab(panel, b.dataset.p95tab);
    };
  });
};

SeasonUI.setTab = function (panel, tab) {
  if (!panel) return;
  SeasonUI.tab = tab === 'season' ? 'season' : 'list';
  panel.querySelectorAll('.p95-arena-tabs [data-p95tab]').forEach(function (b) {
    b.classList.toggle('on', b.dataset.p95tab === SeasonUI.tab);
  });
  const seasonMode = SeasonUI.tab === 'season';
  ['.arena-list', '.arena-note', '.arena-note-ai', '.p72b-bracket', '.arena-foot'].forEach(function (sel) {
    panel.querySelectorAll(sel).forEach(function (n) {
      n.classList.toggle('p95-hidden', seasonMode);
    });
  });
  const view = panel.querySelector('.p95-season-view');
  if (view) view.style.display = seasonMode ? '' : 'none';
  if (seasonMode) {
    SeasonUI.refresh(true);
    SeasonUI.loadRank(SeasonUI.scope, true);
    SeasonUI.renderSeason(panel);
  }
};

SeasonUI.decorateArena = function () {
  const panel = document.querySelector('.arena-panel');
  if (!panel) return;
  SeasonUI.open = true;
  SeasonUI.ensureTabs(panel);
  SeasonUI.renderStrip(panel);
  if (SeasonUI.tab === 'season') {
    SeasonUI.setTab(panel, 'season');
  } else {
    SeasonUI.refresh();
  }
};

/* 面板顶部常驻：段位徽章 + 排位分 + 赛季剩余 */
SeasonUI.renderStrip = function (panel) {
  const me = SeasonUI.info && SeasonUI.info.me;
  const se = SeasonUI.info && SeasonUI.info.season;
  if (!panel || !me || !se) return;
  let strip = panel.querySelector('.p95-arena-strip');
  if (!strip) {
    strip = el('div', 'p95-arena-strip');
    const note = panel.querySelector('.arena-note');
    if (note && note.parentNode) note.parentNode.insertBefore(strip, note);
    else panel.insertBefore(strip, panel.firstChild);
  }
  strip.innerHTML =
    '<span class="p95-strip-tier">' + SeasonUI.tierChip(me.tier) + '<b>' + me.rating + '</b><em>分</em></span>' +
    '<span class="p95-strip-bar"><i><em style="width:' + Math.round(Math.max(0, Math.min(1, me.progress)) * 100) + '%"></em></i>' +
      '<u>' + (me.nextTier ? ('距 ' + SeasonUI.esc(me.nextTier.name) + ' 还差 ' + me.toNext + ' 分') : '已达最高段位') + '</u></span>' +
    '<span class="p95-strip-season">' + SeasonUI.esc(se.name) + ' · 剩余 <b>' + se.daysLeft + '</b> 天</span>' +
    '<span class="p95-strip-shield">护盾 <b>' + me.shield + '</b></span>';
};

/* ---------- 赛季内容 ---------- */
SeasonUI.renderSeason = function (panel) {
  panel = panel || document.querySelector('.arena-panel');
  if (!panel) return;
  const view = panel.querySelector('.p95-season-view');
  if (!view) return;
  const d = SeasonUI.info;
  if (!d) {
    view.innerHTML = '<div class="p95-loading">正在同步赛季数据…</div>';
    SeasonUI.refresh(true);
    return;
  }
  const me = d.me;
  const se = d.season;
  const rankText = me.rank ? ('全服第 ' + me.rank + ' / ' + me.total + ' 名') : '本赛季暂无有效排位';
  view.innerHTML =
    '<div class="p95-season-hero">' +
      '<div class="p95-hero-badge">' + SeasonUI.tierChip(me.tier, 'big') +
        '<span>排位分 <b>' + me.rating + '</b></span>' +
        '<span>' + SeasonUI.esc(rankText) + '</span></div>' +
      '<div class="p95-hero-meta">' +
        '<b>' + SeasonUI.esc(se.name) + '</b>' +
        '<span>每 ' + se.durationDays + ' 天一个赛季 · 剩余 <em>' + se.daysLeft + '</em> 天</span>' +
        '<span>胜 ' + me.wins + ' · 负 ' + me.losses + ' · 胜率 ' + me.winRate + '% · 最高 ' + me.peak + ' 分</span>' +
        (me.title ? '<span class="p95-hero-title">称号「' + SeasonUI.esc(me.title.name) + '」</span>' : '') +
      '</div>' +
      '<div class="p95-hero-shield">段位护盾 <b>' + me.shield + '</b><span>掉段时先消耗护盾，停在段位下限</span></div>' +
    '</div>' +
    '<div class="p95-bar"><i><em style="width:' + Math.round(Math.max(0, Math.min(1, me.progress)) * 100) + '%"></em></i>' +
      '<span>' + (me.nextTier ? ('距「' + SeasonUI.esc(me.nextTier.name) + '」还差 ' + me.toNext + ' 分') : '已达「王者」') + '</span></div>' +
    '<div class="p95-daycap">今日增分 <b>' + me.day.gain + ' / ' + me.day.gainCap + '</b> · 今日减分 <b>' + me.day.loss + ' / ' + me.day.lossCap + '</b>' +
      ' · AI 练习 <b>' + me.day.aiGain + ' / ' + me.day.aiCap + '</b></div>' +
    '<div class="p95-subtabs">' +
      '<button data-p95sub="rules" class="' + (SeasonUI.sub === 'rules' ? 'on' : '') + '">规 则</button>' +
      '<button data-p95sub="rewards" class="' + (SeasonUI.sub === 'rewards' ? 'on' : '') + '">奖 励</button>' +
      '<button data-p95sub="rank" class="' + (SeasonUI.sub === 'rank' ? 'on' : '') + '">排 名</button>' +
    '</div>' +
    '<div class="p95-subbody" id="p95SubBody">' + SeasonUI.subHTML() + '</div>';
  view.querySelectorAll('[data-p95sub]').forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      try { Audio2.click(); } catch (err) {}
      SeasonUI.sub = b.dataset.p95sub;
      if (SeasonUI.sub === 'rank') SeasonUI.loadRank(SeasonUI.scope);
      SeasonUI.renderSeason(panel);
    };
  });
  SeasonUI.bindSub(view);
};

SeasonUI.subHTML = function () {
  if (SeasonUI.sub === 'rewards') return SeasonUI.rewardsHTML();
  if (SeasonUI.sub === 'rank') return SeasonUI.rankHTML();
  return SeasonUI.rulesHTML();
};
SeasonUI.rulesHTML = function () {
  const d = SeasonUI.info;
  const r = d.rules;
  const tiers = d.tiers || [];
  const rows = tiers.map(function (t) {
    return '<div class="p95-range"><b>' + SeasonUI.tierChip(t) + '</b><span>' + t.min + ' 分以上</span></div>';
  }).join('');
  return '<div class="p95-rules">' +
    '<div class="p95-rule"><b>排位范围</b><span>竞技场 1v1、KOF 单场、同屏团队战均计入排位；团队战按队伍胜负与个人表现（MVP）结算。</span></div>' +
    '<div class="p95-rule"><b>胜负分</b><span>胜利 +' + r.win.min + '~+' + r.win.max + '，失败 -' + r.lose.min + '~-' + r.lose.max + '；按双方分差浮动，越级挑战赢得更多、输得更少。</span></div>' +
    '<div class="p95-rule"><b>连胜 / 连败</b><span>' + r.streak.from + ' 连胜后每场小幅多加分，' + r.streak.from + ' 连败后小幅多扣分，最多修正 ' + r.streak.max + ' 分。</span></div>' +
    '<div class="p95-rule"><b>每日上限</b><span>单日最多 +' + r.daily.gain + ' / -' + r.daily.loss + ' 分，超出部分不计，防止刷分。</span></div>' +
    '<div class="p95-rule"><b>AI 对局</b><span>与 AI / 陪练对战按练习赛计算：胜 +' + r.ai.win + '、负 ' + r.ai.loss + '，每日最多 +' + r.ai.gainCap + '，不计连胜、不消耗段位护盾。</span></div>' +
    '<div class="p95-rule"><b>段位保护</b><span>升段获得 ' + r.shield.promote + ' 层护盾（上限 ' + r.shield.max + '）；掉段时消耗 1 层并停在段位下限，护盾耗尽才会掉段。</span></div>' +
    '<div class="p95-rule"><b>赛季轮换</b><span>默认 ' + d.season.durationDays + ' 天；结束后按段位邮件发奖，新赛季分数软重置为 ' + r.softReset.base + ' + (上季分 - ' + r.softReset.base + ') × ' + Math.round(r.softReset.keep * 100) + '%。</span></div>' +
    '<div class="p95-rule"><b>段位区间</b><span class="p95-ranges">' + rows + '</span></div>' +
    '</div>';
};
SeasonUI.rewardsHTML = function () {
  const d = SeasonUI.info;
  const tiers = d.tiers || [];
  const mine = d.me && d.me.tier ? d.me.tier.id : '';
  const arch = d.archive || [];
  let archHTML = '';
  if (arch.length) {
    archHTML = '<div class="p95-arch"><div class="p95-subtitle">上季结算</div>' + arch.map(function (a) {
      const can = !a.claimed;
      return '<div class="p95-arch-row">' +
        '<b>' + SeasonUI.esc(a.name) + '</b>' +
        '<span>' + SeasonUI.tierChip(a.tier) + ' ' + a.rating + ' 分</span>' +
        '<span>' + SeasonUI.rewardText(a.reward) + '</span>' +
        (a.claimed
          ? '<em class="p95-claimed">已领取</em>'
          : '<button class="btn sm gold p95-claim" data-season="' + SeasonUI.esc(a.id) + '">' + (can ? '领 取' : '待发放') + '</button>') +
        '</div>';
    }).join('') + '</div>';
  }
  const table = tiers.map(function (t) {
    const isMine = t.id === mine;
    return '<div class="p95-reward-row' + (isMine ? ' me' : '') + '">' +
      '<b>' + SeasonUI.tierChip(t) + '</b>' +
      '<span class="p95-reward-min">' + t.min + '+</span>' +
      '<span class="p95-reward-items">' + SeasonUI.rewardText(t.reward) + '</span>' +
      (isMine ? '<em class="p95-mine">当前</em>' : '') +
      '</div>';
  }).join('');
  return archHTML +
    '<div class="p95-subtitle">本赛季段位奖励 · 赛季结束后邮件发放</div>' +
    '<div class="p95-rewards">' + table + '</div>' +
    '<div class="p95-reward-tip">赛季内至少完成 1 场有效排位（不含 AI 练习赛）才可领取；邮件可离线领取，重复领取不会重复发奖。</div>';
};
SeasonUI.rankHTML = function () {
  const r = SeasonUI.rank;
  const scope = SeasonUI.scope;
  const tabs = '<div class="p95-rank-tabs">' +
    '<button data-p95scope="all" class="' + (scope === 'all' ? 'on' : '') + '">全 服</button>' +
    '<button data-p95scope="friend" class="' + (scope === 'friend' ? 'on' : '') + '">好 友</button>' +
    '<button data-p95scope="team" class="' + (scope === 'team' ? 'on' : '') + '">队 伍</button>' +
    '</div>';
  if (!r || r.scope !== scope) return tabs + '<div class="p95-loading">正在读取排名…</div>';
  const me = r.me;
  const rows = (r.rows || []).map(function (x) {
    return '<div class="p95-rank-row' + (x.me ? ' me' : '') + '">' +
      '<b class="no">' + (x.rank || '-') + '</b>' +
      '<span class="nm">' + SeasonUI.esc(x.name) + (x.me ? ' · 我' : '') + '</span>' +
      '<span class="tr">' + SeasonUI.tierChip(x.tier) + '</span>' +
      '<span class="rt">' + x.rating + ' 分</span>' +
      '<span class="wl">' + x.wins + ' 胜 ' + x.losses + ' 负</span>' +
      '</div>';
  }).join('');
  return tabs +
    (me ? '<div class="p95-rank-me">我的排名 <b>#' + me.rank + '</b> · ' + me.rating + ' 分 · ' + SeasonUI.esc(me.tier.name) + '</div>' : '') +
    '<div class="p95-rank-list">' + (rows || '<div class="p95-loading">暂无排名数据</div>') + '</div>' +
    '<div class="p95-rank-tip">全服榜只统计本赛季有有效排位的玩家；好友榜与队伍榜展示当前关系内的全部成员。</div>';
};
SeasonUI.bindSub = function (view) {
  view.querySelectorAll('[data-p95scope]').forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      try { Audio2.click(); } catch (err) {}
      SeasonUI.scope = b.dataset.p95scope;
      SeasonUI.rank = null;
      SeasonUI.loadRank(SeasonUI.scope, true);
      SeasonUI.renderSeason();
    };
  });
  view.querySelectorAll('.p95-claim').forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      try { Audio2.click(); } catch (err) {}
      SeasonUI.claim(b.dataset.season);
    };
  });
};

/* ---------- 资料卡段位徽章 ---------- */
SeasonUI.decorateCard = function () {
  if (typeof Social === 'undefined' || !Social.card || !Social.cardNode) return;
  const c = Social.card;
  if (!c.season) return;
  const node = Social.cardNode;
  if (node.querySelector('.p95-card-se')) return;
  /* 挂在资料卡头部下方，占满整行；旧版结构回落到副标题后 */
  const head = node.querySelector('.sc-card-head');
  const sub = node.querySelector('.sc-sub');
  const anchor = head || sub;
  if (!anchor || !anchor.parentNode) return;
  const s = c.season;
  const box = el('div', 'p95-card-se',
    '<span class="p95-card-tier">' + SeasonUI.tierChip(s.tier) + '<b>' + (s.rating || 0) + '</b><em>分</em></span>' +
    '<span class="p95-card-rec">' + (s.played ? ('排位 ' + s.wins + ' 胜 ' + s.losses + ' 负') : '本赛季暂无有效排位') + '</span>' +
    (s.title ? '<span class="p95-card-title">称号「' + SeasonUI.esc(s.title.name) + '」</span>' : '') +
    '<span class="p95-card-season">' + SeasonUI.esc(s.seasonId || '') + ' 赛季</span>' +
    '<span class="p95-card-bar"><i><em style="width:' + Math.round(Math.max(0, Math.min(1, Number(s.progress) || 0)) * 100) + '%"></em></i>' +
      '<u>' + (s.nextTier ? ('距 ' + SeasonUI.esc(s.nextTier.name) + ' ' + (s.toNext || 0) + ' 分') : '最高段位') + '</u></span>');
  anchor.parentNode.insertBefore(box, anchor.nextSibling);
};

/* ---------- 战斗结算：本局排位加减分 ---------- */
SeasonUI.decorateResult = function (m) {
  if (!m || !m.season) return;
  const box = document.querySelector('#tbxResult .tbx-rrew');
  if (!box) return;
  const key = String(m.battleId || '');
  if (key && box.dataset.p95Season === key) return;
  if (key) box.dataset.p95Season = key;
  const s = m.season;
  const tier = s.tier || {};
  const up = Number(s.delta) > 0;
  const down = Number(s.delta) < 0;
  const row = el('div', 'row p95-rating-row',
    '<span>排位分</span><b class="' + (up ? 'up' : down ? 'down' : '') + '">' +
      (up ? '+' : '') + (s.delta || 0) + ' <em>' + (s.after || 0) + ' 分 · ' + SeasonUI.esc(tier.name || '') + '</em></b>');
  box.insertBefore(row, box.firstChild);
  const notes = [];
  if (s.practice) notes.push('练习赛 · 不计连胜与段位保护');
  if (s.capped) notes.push('今日排位增减分已达上限');
  if (s.protected) notes.push('段位保护触发 · 已停在段位下限');
  if (s.promoted) notes.push('升段！获得 2 层段位护盾');
  if (!s.practice && s.streak >= 3) notes.push('连胜 ' + s.streak + ' 场');
  if (!s.practice && s.loseStreak >= 3) notes.push('连败 ' + s.loseStreak + ' 场');
  if (notes.length) {
    box.insertBefore(el('div', 'p95-rating-note', notes.join(' · ')), row.nextSibling);
  }
};

/* ---------- 网络回包 ---------- */
if (typeof Net !== 'undefined') {
  Net.on('seasonInfo', function (m) {
    if (!m || !m.season) return;
    SeasonUI.info = m;
    SeasonUI.lastInfoAt = Date.now();
    SeasonUI.syncLobby();
    const panel = document.querySelector('.arena-panel');
    if (panel) {
      SeasonUI.renderStrip(panel);
      if (SeasonUI.tab === 'season') SeasonUI.renderSeason(panel);
      else {
        const tip = panel.querySelector('#p95TabsTip');
        if (tip) tip.textContent = m.me ? (m.me.tier.name + ' ' + m.me.rating + ' 分') : '';
      }
    }
  });
  Net.on('seasonRank', function (m) {
    if (!m || !m.rows) return;
    SeasonUI.rank = m;
    SeasonUI.scope = m.scope || SeasonUI.scope;
    if (SeasonUI.tab === 'season' && SeasonUI.sub === 'rank') SeasonUI.renderSeason();
  });
  Net.on('seasonClaimAck', function (m) {
    SeasonUI.pending = false;
    if (!m) return;
    if (m.ok) {
      if (m.already) toast('赛季奖励已领取（不会重复发奖）', '#c8b89a');
      else {
        let txt = '赛季奖励已领取 · 金币 +' + (m.gold || 0) + ' · 钻石 +' + (m.diamond || 0);
        if (m.title) txt += ' · 称号「' + m.title.name + '」';
        toast(txt, '#ffd06a');
      }
      SeasonUI.refresh(true);
      if (SeasonUI.rank) SeasonUI.loadRank(SeasonUI.scope, true);
    } else {
      toast(m.msg || '领取失败', '#f0463a');
    }
  });
  /* 竞技场 / 团队战结束后刷新段位与大厅入口 */
  Net.on('tbEnd', function (m) {
    if (!m || (!m.arena && !m.teamBattle && !m.season)) return;
    setTimeout(function () { SeasonUI.refresh(true); }, 700);
  });
}

/* ---------- 挂接既有渲染（只包装，不改原逻辑） ---------- */
if (typeof MP !== 'undefined') {
  if (MP.renderHall) {
    const p95RenderHall = MP.renderHall;
    MP.renderHall = function () {
      const r = p95RenderHall.apply(this, arguments);
      setTimeout(function () { SeasonUI.syncLobby(); SeasonUI.refresh(); }, 30);
      return r;
    };
  }
  if (MP.renderArena) {
    const p95RenderArena = MP.renderArena;
    MP.renderArena = function () {
      const r = p95RenderArena.apply(this, arguments);
      try { SeasonUI.decorateArena(); } catch (e) {}
      return r;
    };
  }
  if (MP.closeArena) {
    const p95CloseArena = MP.closeArena;
    MP.closeArena = function () {
      SeasonUI.open = false;
      SeasonUI.tab = 'list';
      return p95CloseArena.apply(this, arguments);
    };
  }
}
if (typeof Social !== 'undefined' && Social.renderCard) {
  const p95RenderCard = Social.renderCard;
  Social.renderCard = function () {
    const r = p95RenderCard.apply(this, arguments);
    try { SeasonUI.decorateCard(); } catch (e) {}
    return r;
  };
}
if (typeof TBB !== 'undefined' && TBB.showResult) {
  const p95ShowResult = TBB.showResult;
  TBB.showResult = function (m) {
    const r = p95ShowResult.apply(this, arguments);
    try { SeasonUI.decorateResult(m); } catch (e) {}
    return r;
  };
}
if (typeof window !== 'undefined') window.SeasonUI = SeasonUI;
