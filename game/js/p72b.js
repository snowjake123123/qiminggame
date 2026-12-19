/* p72b：竞技场分段展示 / 回春诀学习入口 / 还魂丹商店与战斗提示
   - 只做客户端展示与入口，数值与结算全部走服务端
   - 不修改既有 style.css / map.js / tbattle.js：通过包装 Screens / MP 渲染与 DOM 观察接入 */
var P72B = { version: '20261219p72b' };

P72B.esc = function (v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
};
P72B.walletOnline = function () {
  return typeof MP !== 'undefined' && MP.walletActive && MP.walletActive();
};
P72B.spring = function () {
  try { return (typeof Skills !== 'undefined' && Skills.byId('springmend')) || null; } catch (e) { return null; }
};
P72B.springLevel = function () {
  try { return (typeof Skills !== 'undefined' && Skills.level('springmend')) || 0; } catch (e) { return 0; }
};
P72B.battleNeedsLearn = function () {
  return !!(typeof TBB !== 'undefined' && TBB.active && TBB.battle && TBB.battle.me && !TBB.battle.me.learnSpring);
};

/* ---------- 竞技场：段位 / 战力区间 / 降档提示 ---------- */
P72B.lastMatchKey = '';
P72B.decorateArena = function () {
  const panel = document.querySelector('.arena-panel');
  if (!panel) return;
  const m = (typeof MP !== 'undefined' && MP.arena && MP.arena.match) || null;
  let box = panel.querySelector('.p72b-bracket');
  if (!m) return;
  const rng = m.powerMin + '–' + m.powerMax;
  const html =
    '<b>段位 · ' + P72B.esc(m.tier) + '</b>' +
    '<span>Lv.' + m.minLevel + '–' + m.maxLevel + ' · 对手战力 ' + rng + '</span>' +
    '<em>你的段位 ' + P72B.esc(m.myTier || m.tier) + ' · Lv.' + m.myLevel + ' · 战力 ' + m.myPower + '</em>' +
    (m.rookie ? '<i class="warn">' + P72B.esc(m.hint || '本段位暂无真实对手，已安排陪练') + '</i>'
      : (m.fallback ? '<i class="warn">同段暂无合适对手，已降一档匹配「' + P72B.esc(m.tier) + '」</i>'
        : (m.empty ? '<i class="warn">' + P72B.esc(m.hint || '当前段位暂无合适对手') + '</i>' : '')));
  if (!box) {
    box = el('div', 'p72b-bracket');
    const note = panel.querySelector('.arena-note');
    if (note && note.parentNode) note.parentNode.insertBefore(box, note.nextSibling);
    else panel.insertBefore(box, panel.firstChild);
  }
  box.innerHTML = html;
  const empty = panel.querySelector('.rank-empty');
  if (empty && m.empty) empty.textContent = m.hint || '当前段位暂无合适对手';
  /* 行内段位标记 */
  const rows = (MP.arena.rows || []);
  panel.querySelectorAll('.arena-row').forEach(function (node, i) {
    const r = rows[i];
    if (!r || r.self || node.querySelector('.p72b-tier')) return;
    const sub = node.querySelector('.arena-sub');
    if (sub) {
      const tag = document.createElement('i');
      tag.className = 'p72b-tier' + (r.inBracket ? '' : ' low') + (r.rookie ? ' rookie' : '');
      tag.textContent = r.rookie ? '陪练' : (r.tier || '');
      sub.appendChild(tag);
    }
  });
  const key = m.tier + '|' + !!m.fallback + '|' + m.powerMin + '|' + m.powerMax;
  if (m.fallback && key !== P72B.lastMatchKey) toast(m.hint || '同段暂无对手，已降一档匹配', '#ffb08a');
  P72B.lastMatchKey = key;
};
if (typeof MP !== 'undefined' && MP.renderArena) {
  const p72bRenderArena = MP.renderArena;
  MP.renderArena = function (d) {
    if (d && d.match) MP.arena.match = d.match;
    p72bRenderArena.apply(this, arguments);
    P72B.decorateArena();
  };
}
/* 竞技场地图内的「分段匹配」入口：p67 后大厅入口直达地图，这里补一个只在地图出现的按钮 */
P72B.ensureArenaEntry = function () {
  const stage = document.getElementById('stage');
  let btn = document.getElementById('p72bMatchFab');
  const need = !!(typeof MP !== 'undefined' && MP.arenaMap && stage && !document.querySelector('.arena-mask'));
  if (!need) { if (btn) btn.remove(); return; }
  if (btn) return;
  btn = document.createElement('button');
  btn.id = 'p72bMatchFab';
  btn.className = 'p72b-match-fab';
  btn.innerHTML = '<b>分段匹配</b><span>查看同段对手 · 战力区间</span>';
  btn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    MP.openArena();
  };
  stage.appendChild(btn);
};

/* ---------- 回春诀学习入口 ---------- */
P72B.springCost = function () {
  const sk = P72B.spring();
  try { return sk ? (Skills.nextCost(sk) || 0) : 0; } catch (e) { return 0; }
};
P72B.learnSpring = function (cb) {
  const done = cb || function () {};
  if (P72B.springLevel() > 0) { done({ ok: false, msg: '已学会「回春诀」' }); return; }
  if (!P72B.walletOnline()) { done({ ok: false, msg: '回春诀需在联机模式经服务端学习' }); return; }
  const fire = function () {
    MP.skillBuy('learn', 'springmend', 0, function (res) {
      if (!res || !res.ok) { done({ ok: false, msg: (res && res.msg) || '学习失败' }); return; }
      let r = { ok: true };
      try { r = Skills.applyLearned('springmend'); } catch (e) {}
      try { if (MP.sendStats) MP.sendStats(false); } catch (e) {}
      done({ ok: true, slot: r && r.slot });
    });
  };
  if (MP.refreshWallet) MP.refreshWallet(fire); else fire();
};
P72B.enhanceSkillPanel = function () {
  const listBox = document.querySelector('.sk-list');
  if (!listBox || !P72B.spring()) return;
  const lv = P72B.springLevel();
  /* 已学会后交还原生卡片（可继续升级/装配），避免重复；未学会时用救援卡替换原锁定卡 */
  const origBtn = listBox.querySelector('[data-learn="springmend"], [data-up="springmend"]');
  const origCard = origBtn ? origBtn.closest('.sk-card') : null;
  const mine = listBox.querySelector('#p72bSpringCard');
  if (lv > 0) {
    if (mine) mine.remove();
    if (origCard) origCard.style.display = '';
    return;
  }
  if (mine) return;
  if (origCard) origCard.style.display = 'none';
  const cost = P72B.springCost();
  const card = document.createElement('div');
  card.className = 'sk-card p72b-spring-card';
  card.id = 'p72bSpringCard';
  card.innerHTML =
    '<div class="sk-h"><b>✚ 回春诀</b><span class="sk-tag p72b-tag">救援</span>' +
      '<i class="sk-lv">未习得 · 团队救援必备</i></div>' +
    '<div class="sk-d">队友倒地后可用「回春诀」将其救起；未习得时救援按钮会提示去学习。</div>' +
    '<div class="sk-foot"><span class="sk-state">金币学习 · 服务端校验扣费</span>' +
      '<span class="sk-btns"><button class="btn sm gold" id="p72bSpringLearn">学习 · ' + fmt(cost) + ' 金币</button></span></div>';
  listBox.insertBefore(card, listBox.firstChild);
  const btn = card.querySelector('#p72bSpringLearn');
  if (btn) btn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    P72B.learnSpring(function (r) {
      if (r.ok) {
        Audio2.magic();
        toast('已学会「回春诀」' + (r.slot >= 0 ? ' · 已装配到槽 ' + (r.slot + 1) : ''), '#ffd06a');
        /* 触发战技面板自身重绘，原生卡片才会从「未解锁」切到「可升级/装配」 */
        const slotEl = document.querySelector('.sk-slot');
        if (slotEl) slotEl.click(); else P72B.enhanceSkillPanel();
      } else toast(r.msg || '学习失败', '#f0463a');
    });
  };
};
if (typeof Screens !== 'undefined' && Screens.skills) {
  const p72bSkills = Screens.skills;
  Screens.skills = function () {
    const r = p72bSkills.apply(this, arguments);
    P72B.enhanceSkillPanel();
    return r;
  };
}

/* 战技面板每次 render 会重建列表，用观察器补回回春诀卡片 */
P72B.skillObserver = null;
P72B.watchSkills = function () {
  if (P72B.skillObserver || typeof MutationObserver === 'undefined') return;
  P72B.skillObserver = new MutationObserver(function () {
    const panel = document.querySelector('.sk-list');
    if (panel && !panel.querySelector('#p72bSpringCard')) P72B.enhanceSkillPanel();
  });
  P72B.skillObserver.observe(document.body, { childList: true, subtree: true });
};

/* ---------- 战斗中「未习得 · 去学习」 ---------- */
P72B.patchRescueButtons = function () {
  if (!P72B.battleNeedsLearn()) return;
  document.querySelectorAll('.rescue [data-rescue="skill"]').forEach(function (btn) {
    if (btn.dataset.p72bLearn) return;
    btn.dataset.p72bLearn = '1';
    btn.disabled = false;
    btn.classList.add('p72b-learn-spring');
    btn.textContent = '未习得 · 去学习';
  });
};
P72B.openLearnDialog = function () {
  if (document.querySelector('.p72b-learn-mask')) return;
  const cost = P72B.springCost();
  const mask = el('div', 'modal-mask p72b-learn-mask');
  mask.innerHTML =
    '<div class="panel modal p72b-learn">' +
      '<div class="p72b-learn-head"><b>学 习 回 春 诀</b><button class="rk-close" id="p72bLearnX">×</button></div>' +
      '<div class="p72b-learn-body">' +
        '<p>学会后可在战斗中救起倒地的队友（每场限次）。</p>' +
        '<p class="cost">学费 <b>' + fmt(cost) + '</b> 金币 · 由服务端钱包扣费校验</p>' +
        '<p class="tip">战斗中所学将在下一场战斗生效；当前场次的救援次数不会追溯。</p>' +
      '</div>' +
      '<div class="mfoot"><button class="btn ghost" id="p72bLearnCancel">取 消</button>' +
        '<button class="btn gold" id="p72bLearnGo">学 习</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  const close = function () {
    mask.remove();
    if (P72B.escLearn) { Screens.removeEsc(P72B.escLearn); P72B.escLearn = null; }
  };
  mask.onclick = function (e) { if (e.target === mask) close(); };
  mask.querySelector('#p72bLearnX').onclick = function () { Audio2.click(); close(); };
  mask.querySelector('#p72bLearnCancel').onclick = function () { Audio2.click(); close(); };
  mask.querySelector('#p72bLearnGo').onclick = function () {
    const btn = mask.querySelector('#p72bLearnGo');
    if (btn.disabled) return;
    btn.disabled = true; btn.textContent = '学 习 中…';
    P72B.learnSpring(function (r) {
      if (r.ok) {
        Audio2.magic();
        toast('已学会「回春诀」 · 下一场战斗可救援', '#ffd06a');
        close();
        return;
      }
      toast(r.msg || '学习失败', '#f0463a');
      btn.disabled = false; btn.textContent = '学 习';
    });
  };
  P72B.escLearn = Screens.pushEsc(function () { close(); return true; });
};
P72B.onRescueClick = function (e) {
  const btn = e.target && e.target.closest ? e.target.closest('[data-rescue="skill"]') : null;
  if (!btn || !P72B.battleNeedsLearn()) return false;
  e.preventDefault();
  e.stopPropagation();
  if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  Audio2.click();
  P72B.openLearnDialog();
  return true;
};
document.addEventListener('click', P72B.onRescueClick, true);

/* ---------- 还魂丹：商店卡片 + 库存展示 ---------- */
P72B.pill = { owned: 0, price: 1200, name: '还魂丹', max: 99, pending: false };
P72B.pillCardHtml = function () {
  const p = P72B.pill;
  return '<div class="p72b-pill-ico">丹</div>' +
    '<div class="p72b-pill-tx"><b>' + P72B.esc(p.name) + '</b>' +
      '<span>战斗中本人使用，救起自己或队友 · 每人每场限 1 颗</span>' +
      '<i>持有 <b id="p72bPillOwned">' + (p.owned || 0) + '</b> / ' + p.max + ' 颗</i></div>' +
    '<div class="p72b-pill-price">金币 <b>' + fmt(p.price) + '</b></div>' +
    '<button class="btn sm gold" id="p72bPillBuy"' + (p.pending ? ' disabled' : '') + '>' +
      (p.pending ? '购 买 中…' : '购 买') + '</button>';
};
P72B.attachPillCard = function () {
  if (!P72B.walletOnline()) return;
  const shop = document.querySelector('.p55-shop');
  if (!shop) return;
  let card = shop.querySelector('#p72bPillCard');
  if (!card) {
    card = document.createElement('div');
    card.id = 'p72bPillCard';
    card.className = 'p72b-pill-card';
    const cur = shop.querySelector('.p55-cur');
    if (cur && cur.parentNode) cur.parentNode.insertBefore(card, cur.nextSibling);
    else shop.insertBefore(card, shop.firstChild);
  }
  card.innerHTML = P72B.pillCardHtml();
  const btn = card.querySelector('#p72bPillBuy');
  if (btn) btn.onclick = function (e) {
    e.stopPropagation();
    if (P72B.pill.pending) return;
    Audio2.click();
    P72B.pill.pending = true;
    P72B.attachPillCard();
    MP.buy('revive', 1, 1, function (res) {
      P72B.pill.pending = false;
      if (res && res.ok) {
        Audio2.coin();
        toast('已购得还魂丹 · 持有 ' + ((res.owned != null ? res.owned : P72B.pill.owned)) + ' 颗', '#ffd06a');
      } else toast((res && res.msg) || '购买失败', '#f0463a');
      P72B.attachPillCard();
    });
  };
  if (typeof Net !== 'undefined') Net.send({ t: 'reviveState' });
};
if (typeof Screens !== 'undefined' && Screens.shop) {
  const p72bShop = Screens.shop;
  Screens.shop = function () {
    const r = p72bShop.apply(this, arguments);
    setTimeout(P72B.attachPillCard, 30);
    return r;
  };
}
if (typeof Net !== 'undefined') {
  Net.on('reviveState', function (m) {
    if (!m) return;
    P72B.pill.owned = Math.max(0, Math.round(Number(m.owned) || 0));
    if (m.price && m.price.gold != null) P72B.pill.price = Math.round(Number(m.price.gold) || 0);
    if (m.max) P72B.pill.max = Math.round(Number(m.max) || 99);
    const n = document.getElementById('p72bPillOwned');
    if (n) n.textContent = P72B.pill.owned;
  });
  Net.on('shopAck', function (m) {
    if (!m || m.kind !== 'revive') return;
    if (m.ok && m.owned != null) P72B.pill.owned = Math.max(0, Math.round(Number(m.owned) || 0));
    P72B.pill.pending = false;
    P72B.attachPillCard();
  });
}

/* 观察战斗区 / 商店，中文案与卡片在既有渲染后补上 */
P72B.domObserver = null;
P72B._obsQueued = false;
P72B.watchDom = function () {
  if (P72B.domObserver || typeof MutationObserver === 'undefined') return;
  P72B.domObserver = new MutationObserver(function () {
    if (P72B._obsQueued) return;
    P72B._obsQueued = true;
    const run = function () {
      P72B._obsQueued = false;
      if (P72B.battleNeedsLearn()) P72B.patchRescueButtons();
      P72B.enhanceSkillPanel();
      P72B.ensureArenaEntry();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 60);
  });
  P72B.domObserver.observe(document.body, { childList: true, subtree: true });
};
P72B.watchDom();
P72B.watchSkills();
if (typeof window !== 'undefined') window.P72B = P72B;
