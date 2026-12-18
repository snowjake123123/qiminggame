/* p41：联机回合制战斗界面（1080×1920 竖屏）
   Canvas 负责战场/立绘/特效，DOM 负责行动条、血条、队伍、日志、技能栏、等待与结算。
   服务端权威：客户端只发送 tbAct/tbStart/tbWaitCancel，所有伤害与锁由服务端结算。 */
const TBB = {
  active: false, battle: null, root: null, myPid: '', lastFx: 0,
  turnKey: '', sentTurn: 0, deadlineAt: 0, offset: 0,
  rootTimer: 0, raf: 0, t: 0, result: null, wait: null,
  target: true, floats: [], shake: 0, anim: null, theme: 0
};

TBB.esc = function (v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};
TBB.hero = function (id) { try { return heroDef(id); } catch (e) { return { name: '侠客', tone: '#e8d8bd' }; } };
TBB.heroName = function (id) { return TBB.hero(id).name || '侠客'; };
TBB.heroTone = function (id) { return TBB.hero(id).tone || '#e8d8bd'; };
TBB.themeOf = function (b) {
  try { return themeOf((b && b.floor) || S.floor || 1); } catch (e) { return 0; }
};
TBB.now = function () { return Date.now() + TBB.offset; };
TBB.itemLabel = function (it) {
  if (!it) return '';
  if (it.kind === 'equip') { try { return '装备「' + eqTpl(it.tplId).name + '」'; } catch (e) { return '装备'; } }
  if (it.kind === 'potion') { try { return potionDef(it.id || 0).name + '×' + (it.count || 1); } catch (e) { return '药水'; } }
  if (it.kind === 'chest') return '宝箱 Lv' + (it.level || 1);
  if (it.kind === 'diamond') return '钻石 ×' + (it.count || 1);
  if (it.kind === 'gold') return '金币 ×' + (it.count || 0);
  return '战利品';
};

/* ---------- 生命周期 ---------- */
TBB.onState = function (m) {
  if (!m || !m.battle) return;
  const b = m.battle;
  TBB.myPid = m.you || (typeof MP !== 'undefined' ? MP.pid : '');
  TBB.offset = (Number(m.serverNow) || Date.now()) - Date.now();
  TBB.battle = b;
  TBB.theme = TBB.themeOf(b);
  TBB.result = null;
  if (TBB.wait) TBB.hideWait(true);
  if (!TBB.active || !TBB.root) TBB.open(b);
  else TBB.render(b);
  const seq = b.turnSeq || (b.turn && b.turn.seq) || 0;
  if (seq !== TBB.sentTurn) TBB.sentTurn = 0;
  TBB.deadlineAt = b.deadlineAt ? (b.deadlineAt - TBB.offset) : (Date.now() + (b.remain || 0));
  const me = (b.members || []).find(function (x) { return x.pid === TBB.myPid; });
  if (me) { S.hp = me.down ? 0 : Math.max(1, Math.round(me.hp)); if (typeof updateHUD === 'function') updateHUD(); }
};

TBB.open = function (b) {
  TBB.close(true);
  if (typeof MP !== 'undefined') {
    try { MP.stopAttack(); } catch (e) {}
    MP.tbRequested = null;
    MP.reachTarget = null;
    if (typeof clearFlush === 'function') clearFlush();
  }
  const root = document.createElement('div');
  root.id = 'tbxLayer';
  root.className = 'tbx-layer show' + (b.pvp || b.arena ? ' pvp' : '');
  root.innerHTML =
    '<canvas id="tbxCv" width="1080" height="1920"></canvas>' +
    '<div class="tbx-vignette"></div>' +
    '<div class="tbx-top">' +
      '<div class="tbx-head"><b id="tbxTitle"></b><i id="tbxSub"></i></div>' +
      '<div class="tbx-round" id="tbxRound"></div>' +
      '<div class="tbx-timer" id="tbxTimer"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="50" class="tbx-ring-bg"/><circle cx="60" cy="60" r="50" class="tbx-ring" id="tbxRing"/></svg><span id="tbxClock">15</span></div>' +
    '</div>' +
    '<div class="tbx-order" id="tbxOrder"></div>' +
    '<div class="tbx-moninfo" id="tbxMonInfo">' +
      '<div class="tbx-monname"><b id="tbxMonName"></b><i id="tbxMonLv"></i><em id="tbxTargetChip">目标</em></div>' +
      '<div class="tbx-monbar"><i id="tbxMonFill"></i><span id="tbxMonNum"></span></div>' +
      '<div class="tbx-buffs" id="tbxMonBuffs"></div>' +
    '</div>' +
    '<div class="tbx-log"><div class="tbx-logtitle">战 斗 记 录</div><div id="tbxLog"></div></div>' +
    '<div class="tbx-team" id="tbxTeam"></div>' +
    '<div class="tbx-hint" id="tbxHint"></div>' +
    '<div class="tbx-actions">' +
      '<button class="tbx-act attack" data-a="attack"><b>攻 击</b><i>普攻</i></button>' +
      '<button class="tbx-act skill" data-a="skill" data-i="0"><b class="sk">技 能</b><i class="cd">—</i></button>' +
      '<button class="tbx-act skill" data-a="skill" data-i="1"><b class="sk">技 能</b><i class="cd">—</i></button>' +
      '<button class="tbx-act skill" data-a="skill" data-i="2"><b class="sk">技 能</b><i class="cd">—</i></button>' +
      '<button class="tbx-act guard" data-a="defend"><b>防 御</b><i>减伤 50%</i></button>' +
      '<button class="tbx-act potion" data-a="potion"><b>药 水</b><i class="pot">—</i></button>' +
      '<button class="tbx-act flee" data-a="flee"><b>逃 跑</b><i>全队撤离</i></button>' +
    '</div>' +
    '<div class="tbx-tip" id="tbxTip"></div>' +
    '<div class="tbx-wait" id="tbxWait" style="display:none"></div>' +
    '<div class="tbx-result" id="tbxResult" style="display:none"></div>';
  document.getElementById('ui').appendChild(root);
  TBB.root = root;
  TBB.active = true;
  TBB.battle = b;
  TBB.sentTurn = 0;
  TBB.target = true;
  TBB.floats = [];
  TBB.anim = null;
  TBB.shake = 0;
  if (b.pvp || b.arena) {
    try { if (MP.closeArena) MP.closeArena(); } catch (e) {}
    const dock = document.querySelector('.mp-chat-dock');
    if (dock) dock.classList.add('folded');
  }
  if (typeof Social !== 'undefined' && Social.renderFoot) { try { Social.renderFoot(); } catch (e) {} }
  root.querySelectorAll('.tbx-act').forEach(function (btn) {
    btn.onclick = function (e) {
      e.stopPropagation();
      const a = btn.dataset.a;
      TBB.act(a, a === 'skill' ? Number(btn.dataset.i) : 0);
    };
  });
  const cv = root.querySelector('#tbxCv');
  cv.onclick = function (e) {
    TBB.target = true;
    TBB.render(b);
    TBB.pulseTarget();
  };
  if (TBB.raf) cancelAnimationFrame(TBB.raf);
  const loop = function (ts) {
    if (!TBB.active || !TBB.root) return;
    TBB.t = ts / 1000;
    TBB.draw();
    TBB.raf = requestAnimationFrame(loop);
  };
  TBB.raf = requestAnimationFrame(loop);
  if (TBB.rootTimer) clearInterval(TBB.rootTimer);
  TBB.rootTimer = setInterval(function () { TBB.tickClock(); }, 100);
  TBB.render(b);
  TBB.pulseTarget();
};

TBB.close = function (silent) {
  if (TBB.raf) { cancelAnimationFrame(TBB.raf); TBB.raf = 0; }
  if (TBB.rootTimer) { clearInterval(TBB.rootTimer); TBB.rootTimer = 0; }
  TBB.hideWait(true);
  if (TBB.root && TBB.root.parentNode) TBB.root.parentNode.removeChild(TBB.root);
  TBB.root = null;
  TBB.active = false;
  TBB.battle = null;
  TBB.result = null;
  TBB.deathAt = 0;
  TBB.wait = null;
  TBB.sentTurn = 0;
  if (typeof Social !== 'undefined' && Social.renderFoot) { try { Social.renderFoot(); } catch (e) {} }
  if (!silent) toast('战斗结束 · 已恢复地图行动', '#c8b89a');
};

/* ---------- 渲染 ---------- */
TBB.render = function (b) {
  if (!TBB.root || !TBB.root.isConnected) return;
  const root = TBB.root;
  const me = (b.members || []).find(function (x) { return x.pid === TBB.myPid; }) || null;
  const mon = b.monster || {};
  const pvp = !!(b.pvp || b.arena);
  const myTurn = !!(b.turn && b.turn.kind === 'p' && b.turn.pid === TBB.myPid);
  const seq = b.turnSeq || (b.turn && b.turn.seq) || 0;
  const key = (b.round || 0) + ':' + seq + ':' + (b.turn ? b.turn.pid : '');
  if (key !== TBB.turnKey) {
    TBB.turnKey = key;
    TBB.sentTurn = 0;
    if (b.deadlineAt) TBB.deadlineAt = b.deadlineAt - TBB.offset;
    else TBB.deadlineAt = Date.now() + (b.remain || 0);
  }
  root.querySelector('#tbxTitle').textContent = pvp ? '竞 技 场 · 回 合 决 斗' : '回 合 制 · 组 队 战 斗';
  root.querySelector('#tbxSub').textContent = pvp ? '1v1 公平竞技' : ('第 ' + (b.floor || 1) + ' 层 · 队伍移动已锁定');
  root.querySelector('#tbxRound').innerHTML = '<b>第 ' + (b.round || 1) + '</b><i>/ ' + (b.maxRounds || (pvp ? 20 : 30)) + ' 回合</i>';
  root.querySelector('#tbxMonName').textContent = pvp ? (mon.name || '对手') : ((mon.bossLabel ? mon.bossLabel + ' · ' : '') + (mon.name || '魔物'));
  root.querySelector('#tbxMonLv').textContent = pvp ? ('战力 ' + fmt(mon.power || 0)) : ('Lv.' + (mon.level || 1));
  const mr = Math.max(0, Math.min(1, (mon.hp || 0) / Math.max(1, mon.maxHp || 1)));
  root.querySelector('#tbxMonFill').style.width = (mr * 100) + '%';
  root.querySelector('#tbxMonFill').className = mr <= 0.25 ? 'low' : '';
  root.querySelector('#tbxMonNum').textContent = Math.round(mon.hp || 0) + ' / ' + Math.round(mon.maxHp || 0);
  root.querySelector('#tbxMonBuffs').innerHTML = TBB.buffHtml(mon.buffs);
  root.querySelector('#tbxMonInfo').classList.toggle('targeted', !!TBB.target);
  root.querySelector('#tbxTargetChip').style.opacity = TBB.target ? 1 : 0.25;

  const orderNode = root.querySelector('#tbxOrder');
  orderNode.innerHTML = (b.order || []).map(function (a, i) {
    const cur = b.turn && b.turn.index === i;
    const dead = a.alive === false;
    const isMe = a.kind === 'p' && a.pid === TBB.myPid;
    return '<span class="tbx-chip' + (cur ? ' on' : '') + (isMe ? ' me' : '') + (a.kind === 'm' ? ' mon' : '') + (dead ? ' dead' : '') + '">' +
      '<i>' + (a.kind === 'm' ? '兽' : '侠') + '</i>' + TBB.esc(a.name || '') + '</span>' +
      (i < (b.order || []).length - 1 ? '<em>›</em>' : '');
  }).join('');

  root.querySelector('#tbxTeam').innerHTML = (b.members || []).map(function (mm) {
    const ratio = Math.max(0, Math.min(1, (mm.hp || 0) / Math.max(1, mm.hpMax || 1)));
    const cur = b.turn && b.turn.kind === 'p' && b.turn.pid === mm.pid;
    const tags = [];
    if (mm.down) tags.push('<i class="tag down">倒地</i>');
    if (mm.ai || mm.offline) tags.push('<i class="tag ai">AI 托管</i>');
    if (mm.guard) tags.push('<i class="tag def">防御</i>');
    if (mm.potions > 0) tags.push('<i class="tag pot">药 ' + mm.potions + '</i>');
    return '<div class="tbx-mem' + (cur ? ' on' : '') + (mm.down ? ' down' : '') + (mm.pid === TBB.myPid ? ' me' : '') + '">' +
      '<div class="face"><img src="art/hero_' + mm.hero + '_down.jpg?v=' + (typeof ART_VER !== 'undefined' ? ART_VER : 'p20') + '" alt="" onerror="this.style.display=\'none\'"><span>' + (mm.row === 'front' ? '前' : '后') + '</span></div>' +
      '<div class="body"><div class="nm"><b style="color:' + (mm.pid === TBB.myPid ? '#ffe0a0' : TBB.heroTone(mm.hero)) + '">' + TBB.esc(mm.name || TBB.heroName(mm.hero)) + '</b><i>战力 ' + mm.power + '</i></div>' +
        '<div class="hp"><i style="width:' + (ratio * 100) + '%"></i><span>' + Math.round(mm.hp || 0) + ' / ' + Math.round(mm.hpMax || 0) + '</span></div>' +
        TBB.buffHtml(mm.buffs) +
        '<div class="tags">' + tags.join('') + '</div></div></div>';
  }).join('');

  const logNode = root.querySelector('#tbxLog');
  const lines = (b.log || []).slice(-7);
  logNode.innerHTML = lines.map(function (l, i) {
    return '<div class="tbx-logline' + (i === lines.length - 1 ? ' new' : '') + '">' + TBB.esc(l.text) + '</div>';
  }).join('');

  const canAct = !!(b.me && b.me.canAct) && myTurn && TBB.target;
  const meSkills = (me && me.skills) || [];
  root.querySelectorAll('.tbx-act').forEach(function (btn) {
    const act = btn.dataset.a;
    let off = !canAct;
    if (act === 'skill') {
      const i = Number(btn.dataset.i);
      const sk = meSkills[i];
      btn.style.display = sk ? '' : 'none';
      if (sk) {
        btn.querySelector('.sk').textContent = sk.name;
        btn.querySelector('.cd').textContent = sk.ready ? '可释放' : ('冷却 ' + sk.cd + ' 回合');
        if (!sk.ready) off = true;
      }
    }
    if (act === 'potion' && me) {
      btn.querySelector('.pot').textContent = '剩余 ' + (me.potions || 0);
      if (!me.potions || me.hp >= me.hpMax) off = true;
    }
    if (act === 'flee') {
      btn.querySelector('b').textContent = pvp ? '认 输' : '逃 跑';
      btn.querySelector('i').textContent = pvp ? '判负离场' : '全队撤离';
    }
    btn.disabled = !!off;
    btn.classList.toggle('armed', !off);
  });
  if (me && me.skills && !me.skills.length) {
    const first = root.querySelector('.tbx-act.skill');
    if (first) first.style.display = '';
    if (first) { first.querySelector('.sk').textContent = '五雷轰顶'; first.querySelector('.cd').textContent = me.skillReady ? '可释放' : ('冷却 ' + (me.skillCd || 0) + ' 回合'); }
  }
  const hint = root.querySelector('#tbxHint');
  if (me && me.down) hint.innerHTML = '<b class="warn">你已倒地</b> · 8 秒后自动复起';
  else if (myTurn && TBB.target) hint.innerHTML = '<b class="gold">轮到你行动</b> · <span id="tbxClock2">15</span> 秒后自动普攻';
  else if (myTurn && !TBB.target) hint.innerHTML = '请先选择目标';
  else if (b.turn && b.turn.kind === 'm') hint.innerHTML = '<b class="warn">' + TBB.esc(mon.name || '魔物') + '</b> 正在行动…';
  else if (b.turn && b.turn.kind === 'p') {
    const who = (b.members || []).find(function (x) { return x.pid === b.turn.pid; });
    hint.innerHTML = '等待 <b>' + TBB.esc(who ? (pvp ? (who.name || TBB.heroName(who.hero)) : TBB.heroName(who.hero)) : '队友') + '</b> 行动…';
  } else hint.textContent = '回合推进中…';
  root.querySelector('#tbxTip').textContent = pvp
    ? '最多 20 回合 · 每人 1 瓶药水 · 15 秒不操作自动普攻 · 认输判负'
    : '每人 15 秒操作时间 · 超时自动普攻 · 掉线 AI 托管 · 胜利写入怪物刷新时间';
  TBB.tickClock(true);
  if (b.fx && b.fx.seq && b.fx.seq !== TBB.lastFx) {
    TBB.lastFx = b.fx.seq;
    TBB.playFx(b.fx);
  }
};

TBB.buffHtml = function (list) {
  if (!Array.isArray(list) || !list.length) return '';
  const MAX = 8, KEEP = 7;
  const shown = list.length > MAX ? list.slice(0, KEEP) : list;
  const extra = list.length > MAX ? list.length - KEEP : 0;
  return '<div class="tbx-buffs-row">' + shown.map(function (b) {
    return '<span class="tbx-buff" style="--bc:' + (b.color || '#e8d8bd') + '" title="' + TBB.esc(b.name) + '：' + b.remain + 's">' +
      (b.icon || '◆') + (b.stacks > 1 ? '<b>' + b.stacks + '</b>' : '') + '<i><em style="width:' + Math.round((b.ratio || 0) * 100) + '%"></em></i></span>';
  }).join('') + (extra ? '<span class="tbx-buff more">+' + extra + '</span>' : '') + '</div>';
};

TBB.tickClock = function (silent) {
  if (!TBB.active) return;
  const clock = TBB.root && (TBB.root.querySelector('#tbxClock') || TBB.root.querySelector('#tbxClock2'));
  const ring = TBB.root && TBB.root.querySelector('#tbxRing');
  if (!clock) return;
  const b = TBB.battle;
  const myTurn = b && b.turn && b.turn.kind === 'p' && b.turn.pid === TBB.myPid;
  if (!myTurn || !b.me || !b.me.canAct) {
    clock.textContent = b && b.turn && b.turn.kind === 'm' ? '蓄' : '待';
    if (ring) ring.style.strokeDashoffset = '0';
    return;
  }
  const left = Math.max(0, Math.ceil((TBB.deadlineAt - Date.now()) / 1000));
  clock.textContent = left > 0 ? String(left) : '0';
  if (ring) {
    const ratio = Math.max(0, Math.min(1, (TBB.deadlineAt - Date.now()) / Math.max(1, (b.turnMs || 15000))));
    ring.style.strokeDashoffset = String(314 * (1 - ratio));
    ring.style.stroke = left <= 5 ? '#ff5b4a' : '#ffd27a';
  }
  if (left <= 0 && !silent) clock.textContent = '自动';
};

/* ---------- 操作 ---------- */
TBB.act = function (action, skillIdx) {
  if (!TBB.active || !TBB.battle || TBB.result) return;
  const b = TBB.battle;
  if (!b.turn || b.turn.kind !== 'p' || b.turn.pid !== TBB.myPid || !b.me || !b.me.canAct) return;
  if (!TBB.target) { toast('请先选择目标', '#ff8a6a'); return; }
  const seq = b.turnSeq || (b.turn && b.turn.seq) || 0;
  if (TBB.sentTurn === seq) return;
  let skillId = null;
  if (action === 'skill') {
    const sk = (b.me.skills || [])[skillIdx || 0];
    if (!sk || !sk.ready) { toast('技能冷却中', '#ff8a6a'); return; }
    skillId = sk.id;
  }
  TBB.sentTurn = seq;
  try { Audio2.click(); } catch (e) {}
  Net.send({ t: 'tbAct', action: action, turnSeq: seq, skillId: skillId, target: { kind: 'monster' } });
  const root = TBB.root;
  if (root) root.querySelectorAll('.tbx-act').forEach(function (btn) { btn.disabled = true; });
  const hint = root && root.querySelector('#tbxHint');
  if (hint) {
    const labels = { attack: '攻击', skill: '技能', potion: '药水', defend: '防御', flee: (b.pvp ? '认输' : '逃跑') };
    hint.innerHTML = '已选择 <b class="gold">' + labels[action] + '</b> · 等待服务端结算…';
  }
};
TBB.onDenied = function (m) {
  if (!m) return;
  const map = {
    TURN_STALE: '回合已变化，正在同步最新状态',
    NOT_YOUR_TURN: '还没轮到你行动',
    SKILL_COOLDOWN: '技能冷却中',
    HP_FULL: '生命已满',
    NO_POTION: '本场药水已用完',
    MONSTER_BUSY: '怪物正在被其他队伍攻击',
    MONSTER_DEAD: '怪物已经倒下',
    BATTLE_ENDED: '战斗已结束',
    BATTLE_ACTIVE: '战斗中无法进行该操作',
    TEAMMATE_BUSY: '队友正在另一场战斗中',
    TOO_FAR: '距离太远，先靠近魔物',
    QUEUE_FULL: '排队队伍已满，请稍后再试',
    MODE_MISMATCH: '请先切换到回合制模式',
    ALREADY_IN_BATTLE: '你已在战斗中'
  };
  toast(map[m.code] || m.msg || '操作未生效', '#ff8a6a');
  TBB.sentTurn = 0;
  if (typeof MP !== 'undefined') MP.tbRequested = null;
  if (m.code === 'TURN_STALE' || m.code === 'BATTLE_ENDED') Net.send({ t: 'tbState' });
  if (TBB.battle) TBB.render(TBB.battle);
};

/* ---------- 等待队列 ---------- */
TBB.showWait = function (m) {
  if (!m || !m.ticket) return;
  TBB.wait = m;
  TBB.offset = (Number(m.serverNow) || Date.now()) - Date.now();
  if (TBB.waitTimer) clearInterval(TBB.waitTimer);
  TBB.waitTimer = setInterval(function () { if (TBB.wait) TBB.renderWait(); }, 250);
  let layer = document.getElementById('tbxWaitLayer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'tbxWaitLayer';
    layer.className = 'tbx-waitlayer';
    layer.innerHTML =
      '<div class="tbx-waitpanel">' +
        '<div class="tbx-wwarn">怪 物 争 夺 中</div>' +
        '<div class="tbx-wtitle" id="tbxWaitTitle"></div>' +
        '<div class="tbx-wo"><span>当前队伍</span><b id="tbxWaitOwner"></b></div>' +
        '<div class="tbx-wq"><div class="tbx-wqh"><span>你的排位</span><b id="tbxWaitPos"></b></div><div class="tbx-wbar"><i id="tbxWaitFill"></i></div></div>' +
        '<div class="tbx-weta" id="tbxWaitEta"></div>' +
        '<div class="tbx-wtip">对方结束或失败后，怪物满血重置，才轮到你开打</div>' +
        '<button class="btn ghost" id="tbxWaitCancel">取 消 排 队</button>' +
      '</div>';
    document.getElementById('ui').appendChild(layer);
    const btn = layer.querySelector('#tbxWaitCancel');
    btn.onclick = function () {
      const w = TBB.wait;
      if (!w) return;
      Net.send({ t: 'tbWaitCancel', target: w.target });
      btn.disabled = true;
      btn.textContent = '正在取消…';
    };
  }
  TBB.renderWait();
};

TBB.renderWait = function () {
  const m = TBB.wait;
  const layer = document.getElementById('tbxWaitLayer');
  if (!m || !layer) return;
  const t = m.ticket || {};
  const o = m.occupant || {};
  layer.querySelector('#tbxWaitTitle').textContent = (m.monster && m.monster.name) || '魔物';
  layer.querySelector('#tbxWaitOwner').textContent = (o.leaderName || '其他队伍') + ' 正在战斗';
  layer.querySelector('#tbxWaitPos').textContent = '第 ' + (t.pos || 1) + ' 位 / 共 ' + (t.total || 1) + ' 队';
  layer.querySelector('#tbxWaitFill').style.width = Math.max(8, Math.min(100, (1 - ((t.pos || 1) - 1) / Math.max(1, t.total || 1)) * 100)) + '%';
  const left = Math.max(0, Math.ceil(((t.expiresAt || 0) - TBB.now()) / 1000));
  const ownerLeft = Math.max(0, Math.ceil(((o.startedAt || 0) + (o.etaMs || 45000) - TBB.now()) / 1000));
  layer.querySelector('#tbxWaitEta').innerHTML = '预计等待 <b>' + Math.max(1, Math.min(ownerLeft, left)) + '</b> 秒 · 排队有效期 ' + left + ' 秒';
};

TBB.updateWait = function (m) {
  if (!TBB.wait || !m || !m.ticket) return;
  TBB.wait.ticket = Object.assign({}, TBB.wait.ticket, m.ticket);
  if (m.serverNow) TBB.offset = Number(m.serverNow) - Date.now();
  TBB.renderWait();
};
TBB.hideWait = function (silent) {
  TBB.wait = null;
  if (TBB.waitTimer) { clearInterval(TBB.waitTimer); TBB.waitTimer = 0; }
  const layer = document.getElementById('tbxWaitLayer');
  if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
  if (!silent && TBB.battle) TBB.render(TBB.battle);
};
TBB.onWaitClosed = function (m) {
  TBB.hideWait(true);
  const reason = m && m.reason;
  const text = reason === 'dead' ? '魔物已被击败，等待结束'
    : reason === 'cancel' ? '已取消排队'
      : reason === 'timeout' ? '排队超时，请重新点击魔物'
        : reason === 'invalid' ? '排队失效，请重新点击魔物'
          : '排队结束';
  toast(text, reason === 'dead' ? '#c8b89a' : '#ffb45a');
  if (m && m.target && typeof MP !== 'undefined') {
    MP.tbRequested = null;
    try { MP.stopAttack(); } catch (e) {}
  }
};

/* ---------- 结算 ---------- */
TBB.onEnd = function (m) {
  if (!m) return;
  if (TBB.wait) TBB.hideWait(true);
  if (!TBB.root || !TBB.active) {
    const fake = {
      pvp: !!(m.pvp || m.arena), arena: !!(m.pvp || m.arena), floor: 0, round: 0, members: m.members || [],
      monster: m.monster || {}, order: [], turn: null, log: m.log || [], fx: null
    };
    TBB.myPid = TBB.myPid || (typeof MP !== 'undefined' ? MP.pid : '');
    TBB.open(fake);
  }
  const mine = (m.members || []).find(function (x) { return x.pid === TBB.myPid; }) || null;
  if (mine) { S.hp = mine.down ? 0 : Math.max(1, Math.round(mine.hp)); }
  const r = m.rewards || {};
  if (typeof MP !== 'undefined' && (r.gold || r.exp)) {
    const items = [];
    if (r.gold) items.push({ kind: 'gold', count: r.gold });
    if (r.exp) items.push({ kind: 'exp', count: r.exp });
    try { MP.applyLoot(items, 'teambattle'); } catch (e) {}
  }
  try { save(); } catch (e) {}
  if (typeof updateHUD === 'function') updateHUD();
  TBB.result = m;
  TBB.deathAt = m.result === 'win' ? performance.now() : 0;
  TBB.showResult(m);
};

TBB.showResult = function (m) {
  const root = TBB.root;
  if (!root) return;
  const box = root.querySelector('#tbxResult');
  if (!box) return;
  const result = m.result;
  const pvp = !!(TBB.battle && (TBB.battle.pvp || TBB.battle.arena)) || !!m.pvp;
  const title = pvp
    ? (result === 'win' ? '竞 技 场 胜 利' : result === 'lose' ? '竞 技 场 失 败' : '平 局')
    : (result === 'win' ? '战 斗 胜 利' : result === 'lose' ? '全 队 倒 地' : '撤 退');
  let sub;
  if (pvp) {
    sub = result === 'win' ? (m.reason === 'rounds' ? '20 回合上限 · 生命更高者获胜' : '对手已被击倒')
      : result === 'lose' ? (m.reason === 'rounds' ? '20 回合上限 · 生命较低判负' : '本场告负 · 不产生装备掉落')
        : '双方生命相近，判为平局';
  } else if (result === 'win') {
    sub = m.monster && m.monster.respawnAt ? '魔物已被击倒 · 刷新时间已写入服务端' : '魔物已被击倒';
  } else if (result === 'lose') {
    sub = m.reason === 'offline' ? '队伍掉线 · AI 托管超时，已退出战斗' : m.reason === 'stall' ? '战斗长时间无进展，已自动撤退' : '队伍被击倒 · 怪物已恢复满血';
  } else {
    sub = m.reason === 'rounds' ? '达到 30 回合上限 · 自动撤退'
      : m.reason === 'flee' ? '全队撤离成功 · 怪物已恢复满血'
        : m.reason === 'offline' || m.reason === 'stall' ? '超时结束 · 怪物已恢复满血'
          : m.reason === 'quit' ? '你已离开战斗 · 怪物已恢复满血' : '队伍脱离了战斗 · 怪物已恢复满血';
  }
  const r = m.rewards || {};
  const items = (r.items || []).map(TBB.itemLabel).filter(Boolean);
  const gold = r.gold || 0;
  const exp = r.exp || 0;
  const memberHtml = (m.members || []).map(function (mm) {
    const ratio = Math.max(0, Math.min(1, (mm.hp || 0) / Math.max(1, mm.hpMax || 1)));
    return '<div class="tbx-rmem' + (mm.down ? ' down' : '') + '"><span style="color:' + TBB.heroTone(mm.hero) + '">' + TBB.esc(mm.name || TBB.heroName(mm.hero)) + '</span>' +
      '<i class="b"><em style="width:' + (ratio * 100) + '%"></em></i><b>' + Math.round(mm.hp || 0) + ' / ' + Math.round(mm.hpMax || 0) + '</b></div>';
  }).join('');
  box.style.display = 'flex';
  box.innerHTML =
    '<div class="tbx-respanel ' + (result === 'win' ? 'win' : result === 'lose' ? 'lose' : 'flee') + '">' +
      '<div class="tbx-rburst"></div>' +
      '<div class="tbx-rtitle">' + title + '</div>' +
      '<div class="tbx-rsub">' + TBB.esc(sub) + '</div>' +
      '<div class="tbx-rrew">' +
        '<div class="row"><span>金币</span><b>+' + gold + '</b></div>' +
        '<div class="row"><span>经验</span><b>+' + exp + '</b></div>' +
        (pvp ? '<div class="row"><span>钻石</span><b>+' + (r.diamond || 0) + '</b></div>' +
          '<div class="row"><span>今日场次</span><b>' + (r.daily || 0) + ' / 3 全额</b></div>' +
          (r.decayed ? '<div class="drop warn"><span>每日奖励</span><b>今日前 3 场已用完，本场金币与钻石 ×0.2</b></div>' : '') : '') +
        (pvp ? '<div class="drop">竞技场不产生装备掉落</div>'
          : '<div class="drop"><span>队伍掉落袋</span><b>' + (items.length ? TBB.esc(items.join(' · ')) : '本场无额外掉落') + '</b></div>' +
            (r.respawned ? '<div class="drop warn"><span>重复击杀</span><b>金币 ×0.6 · 不再产生首杀掉落</b></div>' : '')) +
      '</div>' +
      '<div class="tbx-rmems">' + memberHtml + '</div>' +
      '<button class="btn gold tbx-rback" id="tbxResBack">' + (pvp ? '返 回 大 厅' : '返 回 地 图') + '</button>' +
    '</div>';
  const btn = box.querySelector('#tbxResBack');
  if (btn) btn.onclick = function () {
    try { Audio2.click(); } catch (e) {}
    TBB.close(true);
    if (pvp && typeof MP !== 'undefined' && MP.inLobby === false) MP.openLobby();
  };
};

/* ---------- 特效 ---------- */
TBB.playFx = function (fx) {
  try { if (fx.kind === 'hit' || fx.kind === 'skill') Audio2.beep(fx.crit ? 180 : 240, 0.06, 'square', 0.05); } catch (e) {}
  if (fx.kind === 'hit' || fx.kind === 'skill' || fx.kind === 'dot' || fx.kind === 'poison') {
    TBB.anim = { kind: fx.kind, at: performance.now(), dmg: fx.dmg, crit: fx.crit, by: fx.by };
    TBB.shake = fx.crit ? 16 : 8;
  }
  if (fx.kind === 'down') TBB.shake = 20;
  const text = fx.kind === 'heal' || fx.kind === 'revive' ? '+ ' + (fx.dmg || '')
    : fx.kind === 'down' ? '倒地'
      : fx.kind === 'buff' ? '『' + (fx.name || '词条') + '』'
        : fx.kind === 'dodge' ? '闪避'
          : fx.kind === 'stun' ? '麻痹'
            : fx.kind === 'dot' ? (fx.name || '持续伤害') + ' -' + (fx.dmg || 0)
              : '-' + (fx.dmg || 0) + (fx.crit ? ' 暴击' : '');
  const color = fx.kind === 'heal' || fx.kind === 'revive' ? '#7dffb0'
    : fx.kind === 'buff' ? '#ffd27a' : fx.kind === 'dodge' ? '#9fd8ff' : fx.kind === 'dot' ? '#b58cff' : '#ff6a5a';
  TBB.floats.push({ text: text, x: fx.kind === 'hit' || fx.kind === 'skill' || fx.kind === 'dot' ? 790 : 250, y: 560, at: performance.now(), color: color, big: !!fx.crit });
  const node = document.createElement('div');
  node.className = 'tbx-float ' + (fx.kind === 'heal' || fx.kind === 'revive' ? 'heal' : fx.kind === 'buff' ? 'buff' : 'hurt');
  node.textContent = text;
  if (TBB.root) {
    TBB.root.appendChild(node);
    const x = fx.kind === 'hit' || fx.kind === 'skill' || fx.kind === 'dot' ? 74 : 24;
    node.style.left = x + '%'; node.style.top = '46%';
    setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 1200);
  }
};
TBB.pulseTarget = function () {
  if (!TBB.root) return;
  const el = TBB.root.querySelector('#tbxMonInfo');
  if (!el) return;
  el.classList.remove('pulse');
  void el.offsetWidth;
  el.classList.add('pulse');
};

/* ---------- Canvas 绘制 ---------- */
TBB.palette = function () {
  const P = [
    ['#120d16', '#241526', '#4a2630', '#8a5246'],
    ['#0b1420', '#13283a', '#21405a', '#3b6f86'],
    ['#140f0b', '#2a1a12', '#4b2a18', '#8a5a2c'],
    ['#0e1512', '#14291f', '#204434', '#3e6e52'],
    ['#15101b', '#2a1830', '#4a2550', '#7a4a7a']
  ];
  return P[TBB.theme % P.length];
};
TBB.draw = function () {
  const cv = TBB.root && TBB.root.querySelector('#tbxCv');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const b = TBB.battle;
  if (!b) return;
  const pvp = !!(b.pvp || b.arena);
  const W = 1080, H = 1920, t = TBB.t;
  const P = TBB.palette();
  ctx.save();
  if (TBB.shake > 0.2) {
    ctx.translate((Math.random() - 0.5) * TBB.shake, (Math.random() - 0.5) * TBB.shake);
    TBB.shake *= 0.86;
  }
  // 天空 / 背景
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, P[0]); sky.addColorStop(0.45, P[1]); sky.addColorStop(1, '#08070b');
  ctx.fillStyle = sky; ctx.fillRect(-40, -40, W + 80, H + 80);
  // 月亮
  const mg = ctx.createRadialGradient(790, 300, 20, 790, 300, 260);
  mg.addColorStop(0, 'rgba(255,224,174,.55)'); mg.addColorStop(0.25, 'rgba(255,190,120,.16)'); mg.addColorStop(1, 'rgba(255,190,120,0)');
  ctx.fillStyle = mg; ctx.beginPath(); ctx.arc(790, 300, 260, 0, 7); ctx.fill();
  ctx.fillStyle = 'rgba(255,232,192,.72)'; ctx.beginPath(); ctx.arc(790, 300, 92, 0, 7); ctx.fill();
  // 远山
  ctx.fillStyle = 'rgba(8,8,14,.62)';
  ctx.beginPath(); ctx.moveTo(-40, 720);
  for (let x = -40; x <= 1120; x += 90) ctx.lineTo(x, 620 - Math.sin(x * 0.011 + 1.2) * 130 - Math.sin(x * 0.031) * 40);
  ctx.lineTo(1120, 1100); ctx.lineTo(-40, 1100); ctx.closePath(); ctx.fill();
  // 鸟居 / 灯柱剪影
  ctx.fillStyle = 'rgba(5,5,9,.8)';
  for (const [x, s] of [[120, 1], [900, 0.8]]) {
    ctx.save(); ctx.translate(x, 860); ctx.scale(s, s);
    ctx.fillRect(-100, -360, 200, 24); ctx.fillRect(-70, -420, 140, 20);
    ctx.fillRect(-78, -360, 22, 330); ctx.fillRect(56, -360, 22, 330);
    ctx.fillRect(-120, -352, 240, 16);
    ctx.restore();
  }
  // 地面
  const ground = ctx.createLinearGradient(0, 980, 0, H);
  ground.addColorStop(0, P[2]); ground.addColorStop(0.5, '#141018'); ground.addColorStop(1, '#08070a');
  ctx.fillStyle = ground; ctx.fillRect(0, 980, W, H - 980);
  // 地面纹理
  ctx.strokeStyle = 'rgba(255,205,140,.06)'; ctx.lineWidth = 2;
  for (let i = 0; i < 14; i++) {
    const y = 1030 + i * 56;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
  for (let i = 0; i < 12; i++) {
    const x = 60 + i * 92;
    ctx.beginPath(); ctx.moveTo(x, 980); ctx.lineTo(x - 100, H); ctx.stroke();
  }
  // 雾
  for (let i = 0; i < 4; i++) {
    const y = 900 + i * 120 + Math.sin(t * 0.35 + i) * 14;
    const gr = ctx.createLinearGradient(0, y, 0, y + 180);
    gr.addColorStop(0, 'rgba(210,220,255,0)'); gr.addColorStop(0.5, 'rgba(210,220,255,.045)'); gr.addColorStop(1, 'rgba(210,220,255,0)');
    ctx.fillStyle = gr; ctx.fillRect(0, y, W, 180);
  }
  // 队伍立绘
  const members = (b.members || []).filter(x => !x.left);
  const frontCount = members.filter(x => x.row === 'front').length;
  let fi = 0, bi = 0;
  for (const mm of members) {
    const front = mm.row === 'front';
    const idx = front ? fi++ : bi++;
    const x = front ? 240 + idx * 190 : 300 + idx * 190;
    const y = front ? 1035 : 940;
    const size = front ? 380 : 330;
    ctx.save();
    if (mm.down) { ctx.globalAlpha = 0.35; ctx.translate(x, y); ctx.rotate(-0.28); ctx.translate(-x, -y); }
    const attacking = TBB.anim && TBB.anim.by === mm.pid && performance.now() - TBB.anim.at < 260;
    const ox = attacking ? 52 : 0;
    const hkey = (typeof Art !== 'undefined' && Art.heroCutoutKey) ? Art.heroCutoutKey(mm.hero) : mm.hero;
    try {
      // p42：四角色各自立绘，统一面向右侧怪物；攻击时向怪物方向突进
      Art.drawHeroFigure(ctx, hkey, x + ox, y, size, t, {
        hero: mm.hero, dir: 'right', state: attacking ? 'attack' : 'idle',
        attackK: attacking ? 0.85 : 0, seed: (mm.pid || '').length
      });
    } catch (e) {}
    ctx.restore();
    if (!mm.down) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.fillStyle = mm.pid === TBB.myPid ? '#ffd27a' : 'rgba(220,225,240,.35)';
      ctx.beginPath(); ctx.ellipse(x + ox, y + 4, 62, 16, 0, 0, 7); ctx.fill();
      ctx.restore();
    }
  }
  // 怪物 / 对手
  const mon = b.monster || {};
  const mx = 800, my = 1040;
  const msize = pvp ? 480 : 560;
  const lunge = TBB.anim && TBB.anim.kind === 'hit' && performance.now() - TBB.anim.at < 180 ? -28 : 0;
  const dying = !!(TBB.result && TBB.result.result === 'win' && TBB.deathAt);
  const deathK = dying ? Math.min(1, (performance.now() - TBB.deathAt) / 900) : 0;
  // 地面阴影
  ctx.save();
  const msh = ctx.createRadialGradient(mx, my + 24, 10, mx, my + 24, pvp ? 210 : 250);
  msh.addColorStop(0, 'rgba(0,0,0,.62)'); msh.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = msh;
  ctx.beginPath(); ctx.ellipse(mx, my + 24, pvp ? 200 : 245, pvp ? 42 : 50, 0, 0, 7); ctx.fill();
  ctx.restore();
  ctx.save();
  if (dying) { ctx.globalAlpha = 1 - deathK; ctx.translate(mx, my); ctx.scale(1 + deathK * 0.06, 1 - deathK * 0.12); ctx.translate(-mx, -my); }
  if (pvp) {
    try { Art.drawHeroFigure(ctx, Art.heroCutoutKey(mon.hero || 'sheng'), mx + lunge, my, msize, t, { hero: mon.hero, dir: 'right', state: 'idle' }); } catch (e) {}
  } else {
    let drew = false;
    try {
      const mkey = typeof Art.monImageKey === 'function' ? Art.monImageKey(mon) : '';
      drew = !!mkey && Art.drawCutout(ctx, mkey, mx + lunge, my + 46, msize, t, { flip: true, seed: 7 });
    } catch (e) { drew = false; }
    if (!drew) {
      try { Art.drawMonster(ctx, mx + lunge, my - msize * 0.28, msize * 0.9, { name: mon.name, sprite: mon.sprite, tier: mon.tier || 0, theme: TBB.theme }, t); } catch (e) {}
    }
  }
  ctx.restore();
  // 怪物头顶铭牌：名字 + 等级 + 血条，保证战场内也能直接读到
  if (!pvp) {
    const label = (mon.bossLabel ? mon.bossLabel + ' · ' : '') + (mon.name || '魔物');
    const ly = my + 170;
    ctx.save();
    ctx.font = 'bold 28px "Noto Serif CJK SC",serif';
    ctx.textAlign = 'center';
    const lw = Math.max(240, ctx.measureText(label).width + 56);
    ctx.fillStyle = 'rgba(8,5,4,.74)';
    if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(mx - lw / 2, ly - 34, lw, 58, 12); ctx.fill(); }
    else ctx.fillRect(mx - lw / 2, ly - 34, lw, 58);
    ctx.fillStyle = 'rgba(255,236,204,.95)';
    ctx.fillText(label, mx, ly);
    const br = Math.max(0, Math.min(1, (mon.hp || 0) / Math.max(1, mon.maxHp || 1)));
    ctx.fillStyle = 'rgba(0,0,0,.7)'; ctx.fillRect(mx - 130, ly + 8, 260, 12);
    ctx.fillStyle = br > 0.5 ? '#67d27e' : br > 0.25 ? '#e8b03c' : '#e04a30';
    ctx.fillRect(mx - 128, ly + 10, 256 * br, 8);
    ctx.font = '600 20px "Noto Serif CJK SC",serif';
    ctx.fillStyle = '#e8d8bd';
    ctx.fillText('Lv.' + (mon.level || 1) + '  ' + Math.round(mon.hp || 0) + ' / ' + Math.round(mon.maxHp || 0), mx, ly + 48);
    ctx.restore();
  }
  // 死亡余烬
  if (dying && deathK < 1) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 18; i++) {
      const a = (i * 2.399 + deathK * 3) % 6.283;
      const rr = 40 + deathK * (120 + (i % 5) * 26);
      const px = mx + Math.cos(a) * rr, py = my - 180 + Math.sin(a) * rr * 0.55 - deathK * 80;
      ctx.globalAlpha = (1 - deathK) * 0.75;
      ctx.fillStyle = i % 3 ? 'rgba(255,150,70,.9)' : 'rgba(255,230,170,.95)';
      ctx.beginPath(); ctx.arc(px, py, 3 + (i % 4), 0, 7); ctx.fill();
    }
    ctx.restore();
  }
  // 目标环
  if (TBB.target) {
    ctx.save();
    const pulse = 1 + Math.sin(t * 4) * 0.04;
    ctx.strokeStyle = 'rgba(255,205,120,.75)'; ctx.lineWidth = 4;
    ctx.setLineDash([18, 14]); ctx.lineDashOffset = -t * 40;
    ctx.beginPath(); ctx.ellipse(mx, my + 28, 250 * pulse, 58 * pulse, 0, 0, 7); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,205,120,.08)'; ctx.beginPath(); ctx.ellipse(mx, my + 28, 250, 58, 0, 0, 7); ctx.fill();
    ctx.restore();
  }
  // 受击 / 技能特效
  const now = performance.now();
  if (TBB.anim && now - TBB.anim.at < 620) {
    const a = TBB.anim, k = (now - a.at) / 620;
    ctx.save();
    ctx.globalAlpha = 1 - k;
    if (a.kind === 'skill') {
      for (let i = 0; i < 3; i++) {
        ctx.strokeStyle = i === 0 ? 'rgba(255,230,160,.95)' : 'rgba(170,210,255,.8)';
        ctx.lineWidth = 10 - i * 3;
        ctx.beginPath();
        const yy = 610 + i * 70;
        ctx.moveTo(360, yy + 90); ctx.quadraticCurveTo(620, yy - 160, 910, yy + 20);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(255,255,220,.85)'; ctx.lineWidth = 6;
      ctx.beginPath(); ctx.arc(mx, my - 120, 90 + k * 220, 0, 7); ctx.stroke();
    } else {
      for (let i = 0; i < 4; i++) {
        ctx.strokeStyle = i % 2 ? 'rgba(255,120,80,.95)' : 'rgba(255,220,170,.9)';
        ctx.lineWidth = 8 - i;
        ctx.beginPath();
        ctx.moveTo(mx - 170 + i * 30, my - 300 + i * 40);
        ctx.lineTo(mx + 120 - i * 20, my - 80 - i * 30);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  // 暗角
  const vg = ctx.createRadialGradient(W / 2, H * 0.46, 300, W / 2, H * 0.5, 980);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.72)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
  ctx.restore();
};

/* 注册服务端消息 */
Net.on('tbState', function (m) { TBB.onState(m); });
Net.on('tbEnd', function (m) { TBB.onEnd(m); });
Net.on('tbWait', function (m) { TBB.showWait(m); });
Net.on('tbWaitUpdate', function (m) { TBB.updateWait(m); });
Net.on('tbWaitClosed', function (m) { TBB.onWaitClosed(m); });
Net.on('tbDenied', function (m) { TBB.onDenied(m); });
