/* 联机 Phase C：回合制组队战斗界面
   服务端结算与广播，客户端只负责展示状态、收集操作。
   战斗中地图移动由服务端与本层全屏遮罩双重暂停。 */
const TBB = {
  active: false, battle: null, root: null, myPid: '', lastFx: 0,
  turnKey: '', deadlineAt: 0, timer: 0, raf: 0, t: 0, sentTurn: '', result: null
};

TBB.heroName = function (id) {
  try { return heroDef(id).name; } catch (e) { return '侠客'; }
};
TBB.heroTone = function (id) {
  try { return heroDef(id).tone; } catch (e) { return '#e8d8bd'; }
};
TBB.monTheme = function () {
  try {
    const n = (MapScreen && MapScreen.floorNum) || (MP.layout && MP.layout.floor) || S.floor || 1;
    return themeOf(n);
  } catch (e) { return 0; }
};
TBB.esc = function (v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};

/* ---------- 生命周期 ---------- */
TBB.onState = function (m) {
  if (!m || !m.battle) return;
  const b = m.battle;
  TBB.myPid = m.you || (typeof MP !== 'undefined' ? MP.pid : '');
  TBB.battle = b;
  if (!TBB.active) TBB.open(b);
  TBB.render(b);
};

TBB.open = function (b) {
  TBB.close(true);
  if (typeof MP !== 'undefined') {
    MP.stopAttack();
    MP.tbRequested = null;
    MP.reachTarget = null;
    if (typeof clearFlush === 'function') clearFlush();
  }
  const root = document.createElement('div');
  root.id = 'tbLayer';
  root.className = 'tb-layer show' + (b.pvp ? ' pvp' : '');
  root.innerHTML =
    '<div class="tb-wrap">' +
      '<div class="tb-head">' +
        '<div class="tb-title">' + (b.pvp ? '竞 技 场 · 1v1 回 合 战' : '回 合 制 组 队 战 斗') + '</div>' +
        '<div class="tb-meta"><span id="tbRound">第 1 回合</span><span id="tbFloor">' + (b.pvp ? '竞技场' : ('第 ' + (b.floor || 1) + ' 层')) + '</span></div>' +
        '<div class="tb-lock">' + (b.pvp ? '双方移动已暂停' : '队伍移动已暂停') + '</div>' +
      '</div>' +
      '<div class="tb-order" id="tbOrder"></div>' +
      '<div class="tb-main">' +
        '<div class="tb-mon">' +
          '<canvas id="tbMonCv" width="560" height="420"></canvas>' +
          '<img id="tbPvpFace" alt="" style="display:none;max-width:80%;height:360px;object-fit:contain;filter:drop-shadow(0 10px 18px #000)">' +
          '<div class="tb-mon-h"><span id="tbMonName"></span><i id="tbMonLv"></i></div>' +
          '<div class="tb-mon-bar"><i id="tbMonFill"></i><span id="tbMonNum"></span></div>' +
          '<div class="tb-buffs" id="tbMonBuffs"></div>' +
        '</div>' +
        '<div class="tb-side" id="tbSide"></div>' +
      '</div>' +
      '<div class="tb-log" id="tbLog"></div>' +
      '<div class="tb-turnhint" id="tbHint"></div>' +
      '<div class="tb-act" id="tbAct">' +
        '<button class="tb-btn" data-act="attack"><b>攻 击</b><i>基础伤害</i></button>' +
        '<button class="tb-btn" data-act="skill"><b>技 能</b><i id="tbSkillCd">五雷轰顶</i></button>' +
        '<button class="tb-btn" data-act="potion"><b>药 水</b><i id="tbPot">剩余 1</i></button>' +
        '<button class="tb-btn" data-act="defend"><b>防 御</b><i>本回合减伤</i></button>' +
        '<button class="tb-btn flee" data-act="flee"><b>' + (b.pvp ? '认 输' : '逃 跑') + '</b><i>' + (b.pvp ? '判负离场' : '全队撤离') + '</i></button>' +
      '</div>' +
      '<div class="tb-tip">' + (b.pvp
        ? '每场最多 20 回合 · 每人 1 瓶药水 · 15 秒不操作自动普攻 · 认输判负'
        : '每人 15 秒操作时间 · 超时自动普攻 · 掉线由 AI 托管') + '</div>' +
    '</div>' +
    '<div class="tb-result" id="tbResult" style="display:none"></div>';
  document.getElementById('ui').appendChild(root);
  TBB.root = root;
  TBB.battle = b;
  TBB.active = true;
  TBB.sentTurn = '';
  // p35：竞技场开战时收起大厅弹层与聊天窗，避免遮住战斗
  if (b.pvp) {
    if (typeof MP !== 'undefined' && MP.closeArena) MP.closeArena();
    const dock = document.querySelector('.mp-chat-dock');
    if (dock) dock.classList.add('folded');
    if (typeof Social !== 'undefined' && Social.chat && Social.chat.open && Social.closeChat) {
      try { Social.closeChat(); } catch (e) {}
    }
  }
  // P17-01：队伍战斗一开始就把世界频道输入框置灰，不等服务器拒绝
  if (typeof Social !== 'undefined' && Social.renderFoot) { try { Social.renderFoot(); } catch (e) {} }
  root.querySelectorAll('.tb-btn').forEach(function (btn) {
    btn.onclick = function (e) {
      e.stopPropagation();
      TBB.act(btn.dataset.act);
    };
  });
  // 立绘呼吸/怪物待机动画
  if (TBB.raf) cancelAnimationFrame(TBB.raf);
  const loop = function (ts) {
    if (!TBB.active || !TBB.root) return;
    TBB.t = ts / 1000;
    TBB.drawMonster();
    TBB.raf = requestAnimationFrame(loop);
  };
  TBB.raf = requestAnimationFrame(loop);
  if (TBB.timer) clearInterval(TBB.timer);
  TBB.timer = setInterval(function () { TBB.tickClock(); }, 100);
};

TBB.close = function (silent) {
  if (TBB.raf) { cancelAnimationFrame(TBB.raf); TBB.raf = 0; }
  if (TBB.timer) { clearInterval(TBB.timer); TBB.timer = 0; }
  if (TBB.root && TBB.root.parentNode) TBB.root.parentNode.removeChild(TBB.root);
  TBB.root = null;
  TBB.active = false;
  TBB.battle = null;
  TBB.result = null;
  // P17-01：战斗结束恢复世界频道输入
  if (typeof Social !== 'undefined' && Social.renderFoot) { try { Social.renderFoot(); } catch (e) {} }
  if (!silent) toast('战斗结束 · 已恢复地图行动', '#c8b89a');
};

/* ---------- 渲染 ---------- */
TBB.render = function (b) {
  if (!TBB.root || !TBB.root.isConnected) { TBB.open(b); }
  const root = TBB.root;
  if (!root) return;
  const me = (b.members || []).find(function (x) { return x.pid === TBB.myPid; }) || null;
  if (me) {
    S.hp = me.down ? 0 : Math.max(1, Math.round(me.hp));
    if (typeof updateHUD === 'function') updateHUD();
  }
  const myTurn = !!(b.turn && b.turn.kind === 'p' && b.turn.pid === TBB.myPid);
  const turnKey = b.round + ':' + (b.turn ? b.turn.index : -1) + ':' + (b.turn ? b.turn.pid : '');
  if (turnKey !== TBB.turnKey) {
    TBB.turnKey = turnKey;
    TBB.sentTurn = '';
    TBB.deadlineAt = Date.now() + (b.remain || b.turnMs || 15000);
  }
  root.querySelector('#tbRound').textContent = b.pvp
    ? ('第 ' + b.round + ' / ' + (b.maxRounds || 20) + ' 回合')
    : ('第 ' + b.round + ' 回合');
  root.querySelector('#tbFloor').textContent = b.pvp ? '竞技场 · 1v1' : ('第 ' + (b.floor || 1) + ' 层');

  // 行动顺序
  const orderNode = root.querySelector('#tbOrder');
  if (orderNode) {
    orderNode.innerHTML = (b.order || []).map(function (a, i) {
      const cur = b.turn && b.turn.index === i;
      const isMe = a.kind === 'p' && a.pid === TBB.myPid;
      const name = a.kind === 'm' ? (a.name || '魔物') : (a.name || '队友');
      const color = a.kind === 'p' ? TBB.heroTone(a.hero) : '#ff8a6a';
      return '<span class="tb-chip' + (cur ? ' on' : '') + (isMe ? ' me' : '') + (a.kind === 'm' ? ' mon' : '') + '">' +
        (a.kind === 'm' ? '☠ ' : '') + TBB.esc(name) + '</span>';
    }).join('<em>→</em>');
  }

  // 成员：前排在上、后排在下
  const side = root.querySelector('#tbSide');
  if (side) {
    const rows = [
      { key: 'front', label: '前 排' },
      { key: 'back', label: '后 排' }
    ];
    side.innerHTML = rows.map(function (r) {
      const list = (b.members || []).filter(function (mm) { return mm.row === r.key; });
      return '<div class="tb-rowbox"><div class="tb-rowlabel">' + r.label + '</div>' +
        (list.length ? list.map(function (mm) {
          const ratio = Math.max(0, Math.min(1, (mm.hp || 0) / Math.max(1, mm.hpMax || 1)));
          const cur = b.turn && b.turn.kind === 'p' && b.turn.pid === mm.pid;
          const tags = [];
          if (mm.down) tags.push('<i class="tb-tag down">倒地</i>');
          if (mm.ai || mm.offline) tags.push('<i class="tb-tag ai">AI 托管</i>');
          if (mm.guard) tags.push('<i class="tb-tag def">防御</i>');
          if (mm.skillCd > 0) tags.push('<i class="tb-tag cd">技能 ' + mm.skillCd + '</i>');
          return '<div class="tb-mem' + (cur ? ' on' : '') + (mm.down ? ' down' : '') + (mm.pid === TBB.myPid ? ' me' : '') + '">' +
            '<img class="tb-face" src="art/hero_' + mm.hero + '_down.jpg?v=' + (typeof ART_VER!=='undefined'?ART_VER:'p20') + '" alt="" onerror="this.style.display=\'none\'">' +
            '<div class="tb-mem-body">' +
              '<div class="tb-mem-id"><b style="color:' + (mm.pid === TBB.myPid ? '#ffe0a0' : TBB.heroTone(mm.hero)) + '">' +
                TBB.esc(b.pvp ? (mm.name || TBB.heroName(mm.hero)) : TBB.heroName(mm.hero)) + (mm.pid === TBB.myPid ? '（你）' : '') + '</b>' +
                '<i>战力 ' + mm.power + ' · 速度 ' + mm.spd + '</i></div>' +
              '<div class="tb-mem-hp"><i style="width:' + (ratio * 100) + '%' + (mm.down ? ';background:#7a2a22' : '') + '"></i>' +
                '<span>' + Math.round(mm.hp || 0) + ' / ' + Math.round(mm.hpMax || 0) + '</span></div>' +
              TBB.buffHtml(mm.buffs) +
              '<div class="tb-mem-tags">' + tags.join('') + '</div>' +
            '</div>' +
          '</div>';
        }).join('') : '<div class="tb-rowempty">无</div>') + '</div>';
    }).join('');
  }

  // 怪物 / 竞技场对手
  const mon = b.monster || {};
  const face = root.querySelector('#tbPvpFace');
  const cv = root.querySelector('#tbMonCv');
  if (b.pvp) {
    if (cv) cv.style.display = 'none';
    if (face) {
      face.style.display = 'block';
      if (face.dataset.hero !== mon.hero) {
        face.dataset.hero = mon.hero || '';
        face.src = 'art/hero_' + (mon.hero || 'sheng') + '_down.jpg?v=' + (typeof ART_VER !== 'undefined' ? ART_VER : 'p20');
      }
    }
  } else {
    if (cv) cv.style.display = '';
    if (face) face.style.display = 'none';
  }
  root.querySelector('#tbMonName').textContent = b.pvp
    ? (mon.name || '对手')
    : ((mon.bossLabel ? mon.bossLabel + ' · ' : '') + (mon.name || '魔物'));
  root.querySelector('#tbMonLv').textContent = b.pvp ? ('战力 ' + fmt(mon.power || 0)) : ('Lv.' + (mon.level || 1));
  const mr = Math.max(0, Math.min(1, (mon.hp || 0) / Math.max(1, mon.maxHp || 1)));
  root.querySelector('#tbMonFill').style.width = (mr * 100) + '%';
  root.querySelector('#tbMonNum').textContent = Math.round(mon.hp || 0) + ' / ' + Math.round(mon.maxHp || 0);
  const monBuffs = root.querySelector('#tbMonBuffs');
  if (monBuffs) monBuffs.innerHTML = TBB.buffHtml(mon.buffs);

  // 战斗日志
  const logNode = root.querySelector('#tbLog');
  if (logNode) {
    const lines = (b.log || []).slice(-6);
    logNode.innerHTML = lines.map(function (l, i) {
      return '<div class="tb-logline' + (i === lines.length - 1 ? ' new' : '') + '">' + TBB.esc(l.text) + '</div>';
    }).join('');
  }

  // 操作按钮
  const canAct = myTurn && me && !me.down;
  root.querySelectorAll('.tb-btn').forEach(function (btn) {
    const act = btn.dataset.act;
    let off = !canAct;
    if (act === 'skill' && me && me.skillCd > 0) off = true;
    if (act === 'potion' && me && (me.potions <= 0 || me.hp >= me.hpMax)) off = true;
    btn.disabled = !!off;
  });
  const skillCd = root.querySelector('#tbSkillCd');
  if (skillCd) skillCd.textContent = me && me.skillCd > 0 ? ('冷却 ' + me.skillCd + ' 回合') : ((me && me.skillName) || '五雷轰顶');
  const pot = root.querySelector('#tbPot');
  if (pot) pot.textContent = '剩余 ' + (me ? me.potions : 0);

  // 当前行动提示
  const hint = root.querySelector('#tbHint');
  if (hint) {
    if (me && me.down) hint.innerHTML = '<b style="color:#ff8a6a">你已倒地</b> · 8 秒后自动复起';
    else if (myTurn) hint.innerHTML = '<b style="color:#ffe0a0">轮到你行动</b> · <span id="tbClock">15</span> 秒后自动普攻';
    else if (b.turn && b.turn.kind === 'm') hint.innerHTML = '<b style="color:#ff8a6a">' + TBB.esc(mon.name || '魔物') + '</b> 正在行动…';
    else if (b.turn && b.turn.kind === 'p') {
      const who = (b.members || []).find(function (x) { return x.pid === b.turn.pid; });
      hint.innerHTML = (b.pvp ? '等待对手 <b>' : '等待 <b>') + TBB.esc(who ? TBB.heroName(who.hero) : (b.pvp ? '对手' : '队友')) + '</b> 行动…';
    } else hint.textContent = '回合推进中…';
  }
  TBB.tickClock(true);
  if (b.fx && b.fx.seq && b.fx.seq !== TBB.lastFx) {
    TBB.lastFx = b.fx.seq;
    TBB.playFx(b.fx);
  }
};

TBB.tickClock = function (silent) {
  if (!TBB.active || !TBB.battle) return;
  const clock = TBB.root && TBB.root.querySelector('#tbClock');
  if (!clock) return;
  const left = Math.max(0, Math.ceil((TBB.deadlineAt - Date.now()) / 1000));
  clock.textContent = left > 0 ? String(left) : '0';
  if (left <= 0 && !silent) clock.textContent = '自动';
};

/* Buff 小条：图标 + 层数 + 剩余时间；最多 8 个，超出折叠 */
TBB.buffHtml = function (list) {
  if (!Array.isArray(list) || !list.length) return '';
  const MAX = 8, KEEP = 7;
  const shown = list.length > MAX ? list.slice(0, KEEP) : list;
  const extra = list.length > MAX ? list.length - KEEP : 0;
  return '<div class="tb-mem-buffs">' + shown.map(function (b) {
    return '<span class="tb-buff" style="--bc:' + (b.color || '#e8d8bd') + '" title="' + TBB.esc(b.name) + '：' + b.remain + 's">' +
      (b.icon || '◆') + (b.stacks > 1 ? '<b>' + b.stacks + '</b>' : '') +
      '<i><em style="width:' + Math.round((b.ratio || 0) * 100) + '%"></em></i></span>';
  }).join('') + (extra ? '<span class="tb-buff more" title="其余 ' + extra + ' 个状态已折叠">+' + extra + '</span>' : '') + '</div>';
};

/* 伤害飘字 / 受击闪烁：直接用 DOM，避免与战斗画布耦合 */
TBB.playFx = function (fx) {
  const root = TBB.root;
  if (!root) return;
  let target = null;
  if (fx.kind === 'hit' || fx.kind === 'skill' || fx.kind === 'poison') target = root.querySelector('.tb-mon');
  else if (fx.pid) target = root.querySelectorAll('.tb-mem')[0] || null;
  // 找到对应成员卡：按成员顺序与 pid 对应不可靠，改用服务端广播的 hp 变化做提示
  if (fx.pid) {
    const idx = (TBB.battle.members || []).findIndex(function (x) { return x.pid === fx.pid; });
    const cards = root.querySelectorAll('.tb-mem');
    if (idx >= 0 && cards[idx]) target = cards[idx];
  }
  if (!target) return;
  const node = document.createElement('div');
  node.className = 'tb-float ' + (fx.kind === 'heal' || fx.kind === 'revive' ? 'heal' : fx.kind === 'buff' ? 'buff' : fx.kind === 'dodge' ? 'dodge' : (fx.kind === 'poison' || fx.kind === 'dot') ? 'poison' : 'hurt');
  if (fx.kind === 'heal' || fx.kind === 'revive') node.textContent = '+ ' + (fx.dmg || '');
  else if (fx.kind === 'down') node.textContent = '倒地';
  else if (fx.kind === 'buff') node.textContent = '『' + (fx.name || '词条') + '』' + (fx.stacks > 1 ? ' ×' + fx.stacks : '');
  else if (fx.kind === 'stun') node.textContent = '麻痹 · 无法行动';
  else if (fx.kind === 'dodge') node.textContent = '闪避';
  else if (fx.kind === 'poison' || fx.kind === 'dot') node.textContent = (fx.name || '持续伤害') + ' -' + (fx.dmg || 0);
  else node.textContent = '-' + (fx.dmg || 0) + (fx.crit ? ' 暴击' : '');
  target.appendChild(node);
  setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 1100);
  target.classList.add('shake');
  setTimeout(function () { target.classList.remove('shake'); }, 320);
  if (fx.kind === 'hit' || fx.kind === 'skill') {
    try { Audio2.beep(fx.crit ? 180 : 240, 0.06, 'square', 0.05); } catch (e) {}
  }
};

TBB.drawMonster = function () {
  const cv = TBB.root && TBB.root.querySelector('#tbMonCv');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const b = TBB.battle;
  if (!b || !b.monster) return;
  ctx.clearRect(0, 0, cv.width, cv.height);
  const info = {
    name: b.monster.name, sprite: b.monster.sprite, tier: b.monster.tier || 0,
    theme: TBB.monTheme()
  };
  try {
    Art.drawMonster(ctx, cv.width / 2, cv.height * 0.66, cv.height * 0.92, info, TBB.t);
  } catch (e) {}
};

/* ---------- 操作 ---------- */
TBB.act = function (action) {
  if (!TBB.active || !TBB.battle) return;
  const b = TBB.battle;
  if (!b.turn || b.turn.kind !== 'p' || b.turn.pid !== TBB.myPid) return;
  if (TBB.sentTurn === TBB.turnKey) return;
  TBB.sentTurn = TBB.turnKey;
  try { Audio2.click(); } catch (e) {}
  Net.send({ t: 'tbAct', action: action });
  const root = TBB.root;
  if (root) root.querySelectorAll('.tb-btn').forEach(function (btn) { btn.disabled = true; });
  const hint = root && root.querySelector('#tbHint');
  if (hint) {
    const labels = { attack: '攻击', skill: '五雷轰顶', potion: '药水', defend: '防御', flee: '逃跑' };
    hint.innerHTML = '已选择 <b>' + labels[action] + '</b> · 等待服务端结算…';
  }
};

/* ---------- 结算 ---------- */
TBB.onEnd = function (m) {
  if (!m) return;
  const mine = (m.members || []).find(function (x) { return x.pid === TBB.myPid; }) || null;
  if (mine) S.hp = mine.down ? 0 : Math.max(1, Math.round(mine.hp));
  const r = m.rewards || {};
  if (typeof MP !== 'undefined' && (r.gold || r.exp || r.diamond)) {
    const items = [];
    if (r.gold) items.push({ kind: 'gold', count: r.gold });
    if (r.diamond) items.push({ kind: 'diamond', count: r.diamond });
    if (r.exp) items.push({ kind: 'exp', count: r.exp });
    MP.applyLoot(items, 'teambattle');
  }
  try { save(); } catch (e) {}
  if (typeof updateHUD === 'function') updateHUD();
  TBB.showResult(m);
};

TBB.itemLabel = function (it) {
  if (!it) return '';
  if (it.kind === 'equip') { try { return '装备「' + eqTpl(it.tplId).name + '」'; } catch (e) { return '装备'; } }
  if (it.kind === 'potion') { try { return potionDef(it.id || 0).name; } catch (e) { return '药水'; } }
  if (it.kind === 'chest') return '宝箱 Lv' + (it.level || 1);
  if (it.kind === 'diamond') return '钻石 ×' + (it.count || 1);
  if (it.kind === 'gold') return '金币 ×' + (it.count || 0);
  return '战利品';
};

TBB.showResult = function (m) {
  const root = TBB.root;
  if (!root) return;
  const result = m.result;
  const isPvp = !!(TBB.battle && TBB.battle.pvp) || !!m.arena;
  if (isPvp) {
    const title = result === 'win' ? '竞 技 场 胜 利' : result === 'lose' ? '竞 技 场 失 败' : '平 局';
    const sub = result === 'win'
      ? (m.reason === 'rounds' ? '20 回合上限 · 生命更高者获胜' : '对手已被击倒，胜场与奖励已记账')
      : result === 'lose'
        ? (m.reason === 'rounds' ? '20 回合上限 · 生命较低判负 · 不掉装备不掉金币' : '本场告负 · 不掉装备、不掉金币')
        : (m.reasonText || '20 回合上限，双方生命相近，判为平局');
    const rw = m.rewards || {};
    const box2 = root.querySelector('#tbResult');
    if (!box2) return;
    box2.style.display = 'flex';
    box2.innerHTML =
      '<div class="tb-res-panel">' +
        '<div class="tb-res-title ' + (result === 'win' ? 'win' : result === 'lose' ? 'lose' : 'flee') + '">' + title + '</div>' +
        '<div class="tb-res-sub">' + sub + (m.reasonText ? ' · ' + TBB.esc(m.reasonText) : '') + '</div>' +
        '<div class="tb-res-rewards">' +
          '<div class="tb-res-line"><span>金币</span><b>+' + (rw.gold || 0) + '</b></div>' +
          '<div class="tb-res-line"><span>钻石</span><b>+' + (rw.diamond || 0) + '</b></div>' +
          '<div class="tb-res-line"><span>今日场次</span><b>' + (rw.daily || 0) + ' / 3 全额</b></div>' +
          (rw.decayed ? '<div class="tb-res-drop"><span>每日奖励</span><b>今日前 3 场已用完，本场金币与钻石 ×0.2</b></div>' : '') +
          '<div class="tb-res-drop"><span>装备掉落</span><b>竞技场不产生任何装备掉落</b></div>' +
        '</div>' +
        '<div class="tb-res-mems">' + (m.members || []).map(function (mm) {
          return '<div class="tb-res-mem"><span style="color:' + TBB.heroTone(mm.hero) + '">' + TBB.esc(mm.name || TBB.heroName(mm.hero)) + '</span>' +
            '<b>' + Math.round(mm.hp || 0) + ' / ' + Math.round(mm.hpMax || 0) + '</b></div>';
        }).join('') + '</div>' +
        '<button class="btn gold" id="tbResBack">返 回 大 厅</button>' +
      '</div>';
    const btn2 = box2.querySelector('#tbResBack');
    if (btn2) btn2.onclick = function () {
      Audio2.click();
      TBB.close();
      if (typeof MP !== 'undefined' && MP.inLobby === false) MP.openLobby();
    };
    box2.onclick = function (e) { if (e.target === box2) TBB.close(); };
    return;
  }
  const title = result === 'win' ? '战 斗 胜 利' : result === 'lose' ? '全 队 倒 地' : '撤 退';
  const sub = result === 'win' ? '魔物已被击倒，战利品落入队伍掉落袋'
    : result === 'lose' ? '队伍回到入口，恢复半数生命' : '队伍脱离了这场战斗';
  const r = m.rewards || {};
  const dropItems = (r.items || []).map(TBB.itemLabel).filter(Boolean);
  const members = (m.members || []).map(function (mm) {
    return '<div class="tb-res-mem"><span style="color:' + TBB.heroTone(mm.hero) + '">' + TBB.heroName(mm.hero) + '</span>' +
      '<b>' + Math.round(mm.hp || 0) + ' / ' + Math.round(mm.hpMax || 0) + '</b></div>';
  }).join('');
  const box = root.querySelector('#tbResult');
  if (!box) return;
  box.style.display = 'flex';
  box.innerHTML =
    '<div class="tb-res-panel">' +
      '<div class="tb-res-title ' + (result === 'win' ? 'win' : result === 'lose' ? 'lose' : 'flee') + '">' + title + '</div>' +
      '<div class="tb-res-sub">' + sub + '</div>' +
      '<div class="tb-res-rewards">' +
        '<div class="tb-res-line"><span>金币</span><b>+' + (r.gold || 0) + '</b></div>' +
        '<div class="tb-res-line"><span>经验</span><b>+' + (r.exp || 0) + '</b></div>' +
        (dropItems.length
          ? '<div class="tb-res-drop"><span>队伍掉落袋</span><b>' + TBB.esc(dropItems.join(' · ')) + '</b></div>'
          : '<div class="tb-res-drop"><span>队伍掉落袋</span><b>本场无额外掉落</b></div>') +
      '</div>' +
      '<div class="tb-res-mems">' + members + '</div>' +
      '<button class="btn gold" id="tbResBack">返 回 地 图</button>' +
    '</div>';
  const btn = box.querySelector('#tbResBack');
  if (btn) btn.onclick = function () { Audio2.click(); TBB.close(); };
  box.onclick = function (e) { if (e.target === box) TBB.close(); };
};

/* 注册服务端消息 */
Net.on('tbState', function (m) { TBB.onState(m); });
Net.on('tbEnd', function (m) { TBB.onEnd(m); });
