/* p41：联机回合制战斗界面（1080×1920 竖屏）
   Canvas 负责战场/立绘/特效，DOM 负责行动条、血条、队伍、日志、技能栏、等待与结算。
   服务端权威：客户端只发送 tbAct/tbStart/tbWaitCancel，所有伤害与锁由服务端结算。 */
const TBB = {
  active: false, battle: null, root: null, myPid: '', lastFx: 0,
  turnKey: '', sentTurn: 0, deadlineAt: 0, offset: 0,
  rootTimer: 0, raf: 0, t: 0, result: null, wait: null,
  target: true, floats: [], shake: 0, anim: null, theme: 0,
  endBattleId: '', endClosed: false,
  /* p58：攻击演出队列。服务端状态照常推进，队列只决定「怎么演、演多久」，
     积压时自动丢弃最早的项目，绝不反压回合。 */
  fxq: [], fxCur: null, fxSeq: 0,
  /* p63：倒地 / 复活渐入时间戳（按 pid），只影响画面 */
  reviveAt: {},
  /* p56：认输结算状态（竞技场认输后立即进入结算，不再空等回合推进） */
  forfeitAt: 0, forfeitT1: 0, forfeitT2: 0,
  /* p63：排队取消重发兜底 */
  waitCancelTimer: 0, waitCancelTries: 0,
  /* p80：同屏团队战 —— 目标敌人、双方成员与阵营 */
  teamBattle: false, targetPid: '', foes: []
};

TBB.esc = function (v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};
TBB.hero = function (id) { try { return heroDef(id); } catch (e) { return { name: '侠客', tone: '#e8d8bd' }; } };
TBB.heroName = function (id) { return TBB.hero(id).name || '侠客'; };
TBB.heroTone = function (id) { return TBB.hero(id).tone || '#e8d8bd'; };
/* p48：PvP 与回合制战场统一从这里取角色 key。
   我方一律以本地当前选中角色为准，服务端旧档案/旧 build 不会把立绘回落成第一个角色；
   对手使用服务端下发的实际角色。 */
TBB.artHero = function (heroId, pid) {
  const valid = function (id) { return typeof HERO_DEF !== 'undefined' && !!HERO_DEF[id]; };
  if (pid && TBB.isMe(pid)) {
    if (typeof MP !== 'undefined' && valid(MP.hero)) return MP.hero;
    if (typeof S !== 'undefined' && valid(S.hero)) return S.hero;
  }
  if (valid(heroId)) return heroId;
  return heroId || 'sheng';
};
TBB.themeOf = function (b) {
  try { return themeOf((b && b.floor) || S.floor || 1); } catch (e) { return 0; }
};
TBB.now = function () { return Date.now() + TBB.offset; };
/* p45：站位距离（前排/后排差 *2 + 列差），与服务端一致 */
TBB.slotDistance = function (a, b) {
  if (!a || !b) return 9;
  const ra = a.row === 'front' ? 0 : 1, rb = b.row === 'front' ? 0 : 1;
  return Math.abs(ra - rb) * 2 + Math.abs((a.col || 0) - (b.col || 0));
};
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
/* p93：团队战内的自己仍用内部 pid（服务端按 viewer 保留），他人为 publicId。
   所有「是不是我」的判断统一走 isMe，避免与 publicId 混用。 */
TBB.isMe = function (id) {
  if (id == null || id === '') return false;
  const v = (typeof id === 'object') ? String(id.pid || '') : String(id);
  return !!v && v === String(TBB.myPid || '');
};
TBB.peerKey = function (v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  return String(v.pid || '');
};
TBB.onState = function (m) {
  if (!m || !m.battle) return;
  const b = m.battle;
  /* p51：已返回地图后，本场战斗的迟到 tbState 不再重新打开面板 */
  if (TBB.endClosed && TBB.endBattleId && b.id === TBB.endBattleId) return;
  /* p67：KOF 串行 1v1 —— 上一场结算面板还开着时，下一场状态到达要收起面板继续 */
  const prevBattleId = TBB.battle && TBB.battle.id;
  const hadResult = !!TBB.result;
  if (hadResult && prevBattleId && b.id !== prevBattleId) {
    const box = document.getElementById('tbxResult');
    if (box) { box.style.display = 'none'; box.classList.remove('show'); }
    TBB.endClosed = false;
  }
  TBB.lastStateAt = Date.now();
  TBB.stateAskedAt = 0;
  TBB.myPid = m.you || (typeof MP !== 'undefined' ? MP.pid : '');
  TBB.offset = (Number(m.serverNow) || Date.now()) - Date.now();
  TBB.battle = b;
  TBB.teamBattle = !!b.teamBattle;
  TBB.foes = TBB.teamBattle ? (b.foes || []) : [];
  if (TBB.teamBattle) {
    const alive = TBB.foes.filter(function (x) { return !x.left && !x.down && x.hp > 0; });
    const cur = TBB.foes.find(function (x) { return x.pid === TBB.targetPid; });
    if (!cur || cur.down || cur.left || cur.hp <= 0) TBB.targetPid = alive.length ? alive[0].pid : '';
  }
  TBB.theme = TBB.themeOf(b);
  TBB.result = null;
  if (TBB.wait) TBB.hideWait(true);
  if (!TBB.active || !TBB.root) TBB.open(b);
  else TBB.render(b);
  const seq = b.turnSeq || (b.turn && b.turn.seq) || 0;
  if (seq !== TBB.sentTurn) TBB.sentTurn = 0;
  /* p79：服务端明确下发“可以行动”时必须解冻按钮。
     覆盖 ack 丢失 / 重复 turnSeq：客户端本地记下的 sentTurn 不能压过服务端权威状态 */
  if (b.me && b.me.canAct) { TBB.sentTurn = 0; TBB.actAt = 0; }
  TBB.deadlineAt = b.deadlineAt ? (b.deadlineAt - TBB.offset) : (Date.now() + (b.remain || 0));
  const me = (b.members || []).find(function (x) { return TBB.isMe(x.pid); });
  if (me) { S.hp = me.down ? 0 : Math.max(1, Math.round(me.hp)); if (typeof updateHUD === 'function') updateHUD(); }
};

TBB.open = function (b) {
  TBB.close(true);
  /* p72：战斗期间隐藏地图/家园 HUD，避免被战斗面板叠压 */
  document.body.classList.add('tb-open');
  /* p51：新一场战斗开始时重置结算去重状态，旧场的迟到结束包不能再打开面板 */
  TBB.endBattleId = '';
  TBB.endClosed = false;
  TBB.stateAskedAt = 0;
  /* p52：看门狗基线必须随新战斗重置，不能沿用上一场的 turnSeq / 时间戳 */
  TBB.watchSeq = 0;
  TBB.watchSeqAt = 0;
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
      '<button class="tbx-auto" id="tbxAuto" title="自动战斗（最多 5 回合，可随时取消）">自动</button>' +
    '</div>' +
    '<div class="tbx-order" id="tbxOrder"></div>' +
    '<div class="tbx-moninfo" id="tbxMonInfo">' +
      '<div class="tbx-monname"><b id="tbxMonName"></b><i id="tbxMonLv"></i><em id="tbxTargetChip">目标</em></div>' +
      '<div class="tbx-monbar"><i id="tbxMonFill"></i><span id="tbxMonNum"></span></div>' +
      '<div class="tbx-buffs" id="tbxMonBuffs"></div>' +
    '</div>' +
    '<div class="tbx-foes" id="tbxFoes" style="display:none"></div>' +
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
      '<button class="tbx-act forfeit" data-a="forfeit" style="display:none"><b>认 输</b><i>判负离场</i></button>' +
    '</div>' +
    '<div class="tbx-tip" id="tbxTip"></div>' +
    '<div class="tbx-wait" id="tbxWait" style="display:none"></div>' +
    '<div class="tbx-result" id="tbxResult" style="display:none"></div>';
  document.getElementById('ui').appendChild(root);
  TBB.root = root;
  TBB.active = true;
  TBB.battle = b;
  TBB.sentTurn = 0;
  TBB.actAt = 0;
  /* p52：以本场首个 turnSeq 作为看门狗基线，避免沿用上一场遗留值 */
  TBB.watchSeq = b.turnSeq || (b.turn && b.turn.seq) || 0;
  TBB.watchSeqAt = Date.now();
  TBB.target = true;
  TBB.targetPid = '';
  TBB.teamBattle = !!(b && b.teamBattle);
  TBB.foes = TBB.teamBattle ? (b.foes || []) : [];
  TBB.floats = [];
  TBB.anim = null;
  TBB.shake = 0;
  /* p63：新一场清空倒地 / 复活渐入时间戳与绘制异常标记 */
  TBB.reviveAt = {};
  TBB._drawErrOnce = 0;
  TBB._fxErrOnce = 0;
  /* p58：新一场战斗清空演出队列与残留粒子 */
  TBB.fxq = [];
  TBB.fxCur = null;
  TBB.fxParticles = [];
  /* p62：表现层按本场重置；回合制站位更高，舞台裁剪随之上移 */
  if (typeof P62 !== 'undefined') {
    P62.reset();
    P62.setLow((typeof S !== 'undefined' && S.quality === 'low') || (window.innerWidth || 1080) < 900);
    P62.setClip(470, 1470);
  }
  // p43：战斗层不再保留大厅聊天坞（竞技场从大厅进入时尤其会压住回合计时）
  if (b.pvp || b.arena) {
    try { if (MP.closeArena) MP.closeArena(); } catch (e) {}
  }
  if (typeof Social !== 'undefined' && Social.unmountLobbyChat) {
    try { Social.unmountLobbyChat(); } catch (e) {}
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
    if (TBB.teamBattle) {
      const hit = TBB.hitFoe(e, cv);
      if (hit) { TBB.selectFoe(hit); return; }
    }
    TBB.target = true;
    TBB.render(b);
    TBB.pulseTarget();
  };
  /* p80：点击敌方卡片选目标 */
  const foesNode = root.querySelector('#tbxFoes');
  if (foesNode) foesNode.onclick = function (e) {
    const card = e.target.closest('[data-foe]');
    if (!card || card.classList.contains('down')) return;
    TBB.selectFoe(card.dataset.foe);
  };
  /* p45：倒地队友救援 / 存活队友保护（点卡片按钮） */
  const teamNode = root.querySelector('#tbxTeam');
  if (teamNode) teamNode.onclick = function (e) {
    const rb = e.target.closest('[data-rescue]');
    if (rb && !rb.disabled) { TBB.actRescue(rb.dataset.pid, rb.dataset.rescue); return; }
    const pb = e.target.closest('[data-protect]');
    if (pb && !pb.disabled) { TBB.actProtect(pb.dataset.protect); return; }
  };
  /* p68：倒地自救（只消耗本人还魂丹） */
  const hintNode0 = root.querySelector('#tbxHint');
  if (hintNode0) hintNode0.onclick = function (e) {
    const sp = e.target.closest('[data-selfpill]');
    if (sp && !sp.disabled) { TBB.actSelfRevive(); }
  };
  const autoBtn = root.querySelector('#tbxAuto');
  if (autoBtn) autoBtn.onclick = function (e) {
    e.stopPropagation();
    const on = !(TBB.battle && TBB.battle.me && TBB.battle.me.autoRounds > 0);
    Net.send({ t: 'tbAuto', enabled: on, rounds: 5 });
    autoBtn.textContent = on ? '自动 5' : '自动';
    autoBtn.classList.toggle('on', on);
  };
  if (TBB.raf) cancelAnimationFrame(TBB.raf);
  const loop = function (ts) {
    if (!TBB.active || !TBB.root) return;
    TBB.t = ts / 1000;
    /* p63：单帧绘制异常不能终止渲染循环，否则长时间战斗会停在半帧、立绘消失 */
    try { TBB.draw(); } catch (e) {
      if (!TBB._drawErrOnce) {
        TBB._drawErrOnce = 1;
        try { console.error('[tb] draw error', e); } catch (e2) {}
      }
    }
    TBB.raf = requestAnimationFrame(loop);
  };
  TBB.raf = requestAnimationFrame(loop);
  if (TBB.rootTimer) clearInterval(TBB.rootTimer);
  TBB.rootTimer = setInterval(function () { TBB.tickClock(); }, 100);
  TBB.render(b);
  TBB.pulseTarget();
  /* p54 G4：新手引导 · 战斗节点 */
  if (typeof Guide !== 'undefined') Guide.node('battle');
};

TBB.close = function (silent) {
  if (TBB.raf) { cancelAnimationFrame(TBB.raf); TBB.raf = 0; }
  if (TBB.rootTimer) { clearInterval(TBB.rootTimer); TBB.rootTimer = 0; }
  /* p63：关闭战斗时停掉排队取消重发 */
  if (TBB.waitCancelTimer) { clearInterval(TBB.waitCancelTimer); TBB.waitCancelTimer = 0; }
  TBB.waitCancelTries = 0;
  TBB.clearForfeit();
  TBB.hideWait(true);
  if (TBB.root && TBB.root.parentNode) TBB.root.parentNode.removeChild(TBB.root);
  TBB.root = null;
  TBB.active = false;
  document.body.classList.remove('tb-open');
  TBB.battle = null;
  TBB.teamBattle = false;
  TBB.targetPid = '';
  TBB.foes = [];
  TBB.result = null;
  TBB.deathAt = 0;
  TBB.wait = null;
  TBB.fxq = [];
  TBB.fxCur = null;
  TBB.fxParticles = [];
  TBB.reviveAt = {};
  TBB.sentTurn = 0;
  TBB.actAt = 0;
  /* p62：清掉本场的表现层队列（保留帧率 / 粒子峰值采样，便于本地验收） */
  if (typeof P62 !== 'undefined') {
    P62.casts = []; P62.fades = []; P62.pulses = []; P62.vfx = {}; P62._tr = {};
  }
  /* p51：关面板即视为本场结束，之后到达的 tbEnd（含 endCache 重放）一律忽略，不再重开 */
  TBB.endClosed = true;
  TBB.stateAskedAt = 0;
  /* p52：清理看门狗基线，下一场从零计时，避免旧时间戳触发 50s 强制退出 */
  TBB.watchSeq = 0;
  TBB.watchSeqAt = 0;
  if (typeof Social !== 'undefined' && Social.renderFoot) { try { Social.renderFoot(); } catch (e) {} }
  if (!silent) toast('战斗结束 · 已恢复地图行动', '#c8b89a');
  /* p73：结算面板关闭后再补弹战斗中暂存的 PK 邀请 */
  if (typeof MP !== 'undefined' && MP.onTbClosed) { try { MP.onTbClosed(); } catch (e) {} }
};

/* ---------- 渲染 ---------- */
TBB.render = function (b) {
  if (!TBB.root || !TBB.root.isConnected) return;
  const root = TBB.root;
  const tb = !!b.teamBattle;
  root.classList.toggle('team-battle', tb);
  const allies = tb ? (b.allies || []) : (b.members || []);
  const foes = tb ? (b.foes || []) : [];
  const me = allies.find(function (x) { return TBB.isMe(x.pid); }) || (b.members || []).find(function (x) { return TBB.isMe(x.pid); }) || null;
  const mon = b.monster || {};
  const pvp = !!(b.pvp || b.arena);
  const myTurn = !!(b.turn && b.turn.kind === 'p' && TBB.isMe(b.turn.pid));
  /* p80：团队战目标必须始终是存活敌方成员 */
  if (tb) {
    const alive = foes.filter(function (x) { return !x.left && !x.down && x.hp > 0; });
    const cur = foes.find(function (x) { return x.pid === TBB.targetPid; });
    if (!cur || cur.down || cur.left || cur.hp <= 0) TBB.targetPid = alive.length ? alive[0].pid : '';
  }
  const seq = b.turnSeq || (b.turn && b.turn.seq) || 0;
  const key = (b.round || 0) + ':' + seq + ':' + (b.turn ? b.turn.pid : '');
  if (key !== TBB.turnKey) {
    TBB.turnKey = key;
    TBB.sentTurn = 0;
    TBB.actAt = 0;
    if (b.deadlineAt) TBB.deadlineAt = b.deadlineAt - TBB.offset;
    else TBB.deadlineAt = Date.now() + (b.remain || 0);
  }
  /* p79：权威状态说能行动就不允许按钮保持 disabled */
  if (b.me && b.me.canAct) TBB.sentTurn = 0;
  root.querySelector('#tbxTitle').textContent = tb ? '竞 技 场 · 同 屏 团 队 战'
    : (pvp ? '竞 技 场 · 回 合 决 斗'
      : ((b.members || []).filter(function (x) { return !x.left; }).length > 1 ? '回 合 制 · 组 队 战 斗' : '回 合 制 · 单 人 战 斗'));
  root.querySelector('#tbxSub').textContent = tb
    ? ((b.teamSizes || [0, 0]).join(' v ') + ' · 全员同屏 · 敌方任一存活成员可选中')
    : (pvp ? '1v1 公平竞技' : ('第 ' + (b.floor || 1) + ' 层 · 队伍移动已锁定'));
  root.querySelector('#tbxRound').innerHTML = '<b>第 ' + (b.round || 1) + '</b><i>/ ' + (b.maxRounds || (pvp ? 20 : 30)) + ' 回合</i>' +
    (b.spectators > 0 ? '<em class="tbx-spec">观战 ' + b.spectators + '</em>' : '');
  const monInfo = root.querySelector('#tbxMonInfo');
  const foeNode = root.querySelector('#tbxFoes');
  if (tb) {
    if (monInfo) monInfo.style.display = 'none';
    if (foeNode) foeNode.style.display = 'flex';
  } else {
    if (monInfo) monInfo.style.display = '';
    if (foeNode) foeNode.style.display = 'none';
    root.querySelector('#tbxMonName').textContent = pvp ? (mon.name || '对手') : ((mon.bossLabel ? mon.bossLabel + ' · ' : '') + (mon.name || '魔物'));
    root.querySelector('#tbxMonLv').textContent = pvp ? ('战力 ' + fmt(mon.power || 0)) : ('Lv.' + (mon.level || 1));
    const mr = Math.max(0, Math.min(1, (mon.hp || 0) / Math.max(1, mon.maxHp || 1)));
    root.querySelector('#tbxMonFill').style.width = (mr * 100) + '%';
    root.querySelector('#tbxMonFill').className = mr <= 0.25 ? 'low' : '';
    root.querySelector('#tbxMonNum').textContent = Math.round(mon.hp || 0) + ' / ' + Math.round(mon.maxHp || 0);
    root.querySelector('#tbxMonBuffs').innerHTML = TBB.buffHtml(TBB.mergeBuffs(mon.buffs, 'mon'));
    root.querySelector('#tbxMonInfo').classList.toggle('targeted', !!TBB.target);
    root.querySelector('#tbxTargetChip').style.opacity = TBB.target ? 1 : 0.25;
  }
  if (tb && foeNode) {
    foeNode.innerHTML = foes.map(function (mm) {
      const ratio = Math.max(0, Math.min(1, (mm.hp || 0) / Math.max(1, mm.hpMax || 1)));
      const tags = [];
      if (mm.down) tags.push('倒地');
      if (mm.guard) tags.push('防御');
      if (mm.protectedBy) tags.push('被保护');
      if (mm.ai || mm.offline) tags.push('AI');
      return '<button class="tbx-foe' + (mm.pid === TBB.targetPid ? ' on' : '') + (mm.down ? ' down' : '') + '" data-foe="' + mm.pid + '"' + (mm.down ? ' disabled' : '') + '>' +
        '<span class="nm">' + TBB.esc(mm.name || TBB.heroName(mm.hero)) + '<i>' + (mm.leader ? '队长' : 'Lv.' + (mm.level || 1)) + '</i></span>' +
        '<span class="hp"><i style="width:' + (ratio * 100) + '%"></i><em>' + Math.round(mm.hp || 0) + ' / ' + Math.round(mm.hpMax || 0) + '</em></span>' +
        (tags.length ? '<span class="tags">' + tags.join(' · ') + '</span>' : '') +
        '</button>';
    }).join('');
  }

  const orderNode = root.querySelector('#tbxOrder');
  orderNode.innerHTML = (b.order || []).map(function (a, i) {
    const cur = b.turn && b.turn.index === i;
    const dead = a.alive === false;
    const isMe = a.kind === 'p' && TBB.isMe(a.pid);
    const foe = tb && b.me && a.side != null && a.side !== b.me.side;
    return '<span class="tbx-chip' + (cur ? ' on' : '') + (isMe && !cur ? ' me' : '') + (a.kind === 'm' ? ' mon' : '') + (foe ? ' foe' : '') + (dead ? ' dead' : '') + '">' +
      '<i>' + (a.kind === 'm' ? '兽' : (foe ? '敌' : '侠')) + '</i>' + TBB.esc(a.name || '') + '</span>' +
      (i < (b.order || []).length - 1 ? '<em>›</em>' : '');
  }).join('');

  const targetReady = tb ? !!TBB.targetPid : !!TBB.target;
  const canAct = !!(b.me && b.me.canAct) && myTurn && targetReady;
  const myDead = !!(b.me && b.me.down);
  const rescueRange = (b.me && b.me.rescueRange) || 2;
  root.querySelector('#tbxTeam').innerHTML = allies.map(function (mm) {
    const ratio = Math.max(0, Math.min(1, (mm.hp || 0) / Math.max(1, mm.hpMax || 1)));
    const cur = b.turn && b.turn.kind === 'p' && b.turn.pid === mm.pid;
    const slotLabel = mm.slot != null ? ((mm.row === 'front' ? '前' : '后') + ((mm.slot % 2) + 1)) : (mm.row === 'front' ? '前' : '后');
    const tags = [];
    if (mm.down) tags.push('<i class="tag down">倒地</i>');
    if (mm.afk) tags.push('<i class="tag afk">暂离</i>');
    if (mm.ai || mm.offline) tags.push('<i class="tag ai">AI 托管</i>');
    if (mm.guard) tags.push('<i class="tag def">防御</i>');
    if (mm.protectedBy) tags.push('<i class="tag prot">被保护</i>');
    if (mm.potions > 0) tags.push('<i class="tag pot">药 ' + mm.potions + '</i>');
    let extra = '';
    if (mm.down && !TBB.isMe(mm.pid) && !myDead && canAct) {
      const dist = TBB.slotDistance(me, mm);
      /* p68：回春诀需已学会且本场有剩余次数；还魂丹只能消耗使用者本人的库存 */
      const learned = !!b.me.learnSpring;
      const skillsLeft = b.me.reviveSkills || 0;
      const skillOk = learned && skillsLeft > 0 && (b.me.rescueCd || 0) <= 0 && dist <= rescueRange;
      const itemOwn = b.me.reviveItems || 0;
      const itemOk = itemOwn > 0 && dist <= ((b.me.itemRange || 4));
      const skillTxt = !learned ? '未学会' :
        (skillsLeft <= 0 ? '本场已用完' :
          ((b.me.rescueCd || 0) > 0 ? 'CD ' + b.me.rescueCd : (dist > rescueRange ? '距离 ' + dist : '')));
      extra = '<div class="rescue">' +
        '<button data-rescue="skill" data-pid="' + mm.pid + '"' + (skillOk ? '' : ' disabled') + '>回春诀 ' + (learned ? (skillsLeft + '/' + (b.me.reviveSkillMax || 2)) : '') +
          (skillTxt ? '（' + skillTxt + '）' : '') + '</button>' +
        '<button class="item" data-rescue="item" data-pid="' + mm.pid + '"' + (itemOk ? '' : ' disabled') + '>还魂丹 ' + itemOwn + '</button>' +
        (dist > rescueRange && !itemOk ? '<span class="far">距离过远</span>' : '') +
        '</div>';
    } else if (!mm.down && !TBB.isMe(mm.pid) && canAct) {
      const dist = TBB.slotDistance(me, mm);
      extra = '<button class="protect-chip" data-protect="' + mm.pid + '"' + (dist <= 2 ? '' : ' disabled') + '>' +
        (TBB.isMe(mm.protectedBy) ? '保护中' : (dist <= 2 ? '保护他' : '距离 ' + dist)) + '</button>';
    }
    const mh = TBB.artHero(mm.hero, mm.pid);
    return '<div class="tbx-mem' + (cur ? ' on' : '') + (mm.down ? ' down' : '') + (TBB.isMe(mm.pid) ? ' me' : '') + '">' +
      '<div class="face"><img src="art/hero_' + mh + '_down.jpg?v=' + (typeof ART_VER !== 'undefined' ? ART_VER : 'p20') + '" alt="" onerror="this.style.display=\'none\'"><span>' + slotLabel + '</span></div>' +
      '<div class="body"><div class="nm"><b style="color:' + (TBB.isMe(mm.pid) ? '#ffe0a0' : TBB.heroTone(mh)) + '">' + TBB.esc(mm.name || TBB.heroName(mh)) + '</b><i>战力 ' + mm.power + '</i></div>' +
        '<div class="hp"><i style="width:' + (ratio * 100) + '%"></i><span>' + Math.round(mm.hp || 0) + ' / ' + Math.round(mm.hpMax || 0) + '</span></div>' +
        TBB.buffHtml(TBB.mergeBuffs(mm.buffs, mm.pid)) +
        '<div class="tags">' + tags.join('') + '</div>' + extra + '</div></div>';
  }).join('');

  const logNode = root.querySelector('#tbxLog');
  const lines = (b.log || []).slice(-7);
  logNode.innerHTML = lines.map(function (l, i) {
    return '<div class="tbx-logline' + (i === lines.length - 1 ? ' new' : '') + '">' + TBB.esc(l.text) + '</div>';
  }).join('');

  let meSkills = (me && me.skills && me.skills.length) ? me.skills : ((b.me && b.me.skills) || []);
  /* p67：服务端/旧档异常导致三槽全空时，客户端兜底显示并允许释放「全力一击」 */
  if (!meSkills.some(Boolean)) {
    meSkills = [{ id: 'basic', name: '全力一击', cat: 'dmg', ready: true, cd: 0, cdMax: 2, mult: 1.8 }];
  }
  root.querySelectorAll('.tbx-act').forEach(function (btn) {
    const act = btn.dataset.a;
    /* p51：结算面板出现后底部技能键一律禁用，避免面板下方仍可点技能 */
    if (TBB.result || TBB.forfeitAt) {
      btn.disabled = true;
      btn.classList.remove('armed');
      return;
    }
    let off = !canAct;
    if (act === 'skill') {
      const i = Number(btn.dataset.i);
      const sk = meSkills[i];
      // p43：三个战技槽固定占位，未装配时置灰，避免按钮数量变化导致底栏重排
      btn.style.display = '';
      if (sk) {
        btn.querySelector('.sk').textContent = sk.name;
        btn.querySelector('.cd').textContent = sk.ready ? '可释放' : ('冷却 ' + sk.cd + ' 回合');
        if (!sk.ready) off = true;
      } else {
        btn.querySelector('.sk').textContent = '未装配';
        btn.querySelector('.cd').textContent = '战技槽 ' + (i + 1);
        off = true;
      }
    }
    if (act === 'potion' && me) {
      btn.querySelector('.pot').textContent = '剩余 ' + (me.potions || 0);
      if (!me.potions || me.hp >= me.hpMax) off = true;
    }
    if (act === 'flee') {
      btn.style.display = '';
      if (tb) {
        btn.querySelector('b').textContent = '逃 跑';
        const isLeader = !b.leaderPid || TBB.isMe(b.leaderPid);
        const lead = (b.members || []).find(function (x) { return x.pid === b.leaderPid; });
        const leadAble = !!(lead && !lead.down && !lead.offline);
        if (!isLeader && leadAble) {
          btn.querySelector('i').textContent = '仅队长可发起';
          off = true;
        } else {
          btn.querySelector('i').textContent = '全队撤离';
          off = false;
        }
      } else {
        btn.querySelector('b').textContent = pvp ? '认 输' : '逃 跑';
        const isLeader = !b.leaderPid || TBB.isMe(b.leaderPid);
        const lead = (b.members || []).find(function (x) { return x.pid === b.leaderPid; });
        const leadAble = !!(lead && !lead.down && !lead.offline);
        if (!pvp && !isLeader && leadAble) {
          btn.querySelector('i').textContent = '仅队长可发起';
          off = true;
        } else {
          btn.querySelector('i').textContent = pvp ? '判负离场' : '全队撤离';
          // p49 hotfix：不轮到自己也能发起撤离/认输，避免界面卡住时无法退出
          off = false;
        }
      }
    }
    if (act === 'forfeit') {
      btn.style.display = tb ? '' : 'none';
      if (tb) {
        btn.querySelector('b').textContent = '认 输';
        btn.querySelector('i').textContent = '团队判负离场';
        off = false;
      } else {
        off = true;
      }
    }
    btn.disabled = !!off;
    btn.classList.toggle('armed', !off);
  });
  const autoBtn = root.querySelector('#tbxAuto');
  if (autoBtn) {
    const ar = (b.me && b.me.autoRounds) || 0;
    autoBtn.textContent = ar > 0 ? ('自动 ' + ar) : '自动';
    autoBtn.classList.toggle('on', ar > 0);
  }
  const hint = root.querySelector('#tbxHint');
  const targetMm = tb ? foes.find(function (x) { return x.pid === TBB.targetPid; }) : null;
  if (me && me.down) {
    const helpers = (me.canBeRescuedBy || []).length;
    const pills = me.reviveItems || 0;
    hint.innerHTML = '<b class="warn">你已倒地</b> · ' +
      (!tb && pills > 0 ? '<button class="tbx-selfpill" data-selfpill="1">服下还魂丹（剩 ' + pills + '）</button>' : '') +
      (helpers ? '（' + helpers + ' 名队友可施展回春诀）' : '等待队友救援');
  } else if (myTurn && targetReady) {
    hint.innerHTML = '<b class="gold">轮到你行动</b>' + (targetMm ? ' · 目标 <b>' + TBB.esc(targetMm.name || TBB.heroName(targetMm.hero)) + '</b>' : '') + ' · <span id="tbxClock2">15</span> 秒后自动普攻';
  } else if (myTurn && !targetReady) hint.innerHTML = '请先选择敌方目标';
  else if (b.turn && b.turn.kind === 'm') hint.innerHTML = '<b class="warn">' + TBB.esc(mon.name || '魔物') + '</b> 正在行动…';
  else if (b.turn && b.turn.kind === 'p') {
    const who = (b.members || []).find(function (x) { return x.pid === b.turn.pid; });
    hint.innerHTML = '等待 <b>' + TBB.esc(who ? (pvp ? (who.name || TBB.heroName(who.hero)) : TBB.heroName(who.hero)) : '队友') + '</b> 行动…';
  } else hint.textContent = '回合推进中…';
  root.querySelector('#tbxTip').textContent = tb
    ? '2–4 人同屏组队 · 速度序行动 · 每回合选择敌方存活成员 · 倒地由队友回春诀/还魂丹救起 · 全队倒地判负'
    : (pvp
      ? '最多 20 回合 · 每人 1 瓶药水 · 15 秒不操作自动普攻 · 认输判负'
      : '倒地可用本人还魂丹自救，或由已学会「回春诀」的队友救起 · 全队倒地判负');
  TBB.tickClock(true);
  if (b.fx && b.fx.seq && b.fx.seq !== TBB.lastFx) {
    TBB.lastFx = b.fx.seq;
    TBB.playFx(b.fx);
  }
};

/* p62：服务端 Buff 与表现层负面（怪物挂的流血 / 中毒）合并成同一排图标 */
TBB.mergeBuffs = function (list, key) {
  const out = Array.isArray(list) ? list.slice() : [];
  if (typeof P62 === 'undefined' || !key) return out;
  for (const e of P62.vfxList(key)) {
    if (!out.some(function (b) { return b && b.id === e.id; })) out.push(e);
  }
  return out;
};
TBB.buffHtml = function (list) {
  if (!Array.isArray(list) || !list.length) return '';
  const MAX = 8, KEEP = 7;
  const shown = list.length > MAX ? list.slice(0, KEEP) : list;
  const extra = list.length > MAX ? list.length - KEEP : 0;
  return '<div class="tbx-buffs-row">' + shown.map(function (b) {
    return '<span class="tbx-buff" style="--bc:' + (b.color || '#e8d8bd') + '" title="' + TBB.esc(b.name) + '：' + b.remain + 's">' +
      (b.icon || '◆') + (b.stacks > 1 ? '<b>' + b.stacks + '</b>' : '') +
      '<u>' + Math.max(0, Math.ceil(b.remain || 0)) + 's</u>' +
      '<i><em style="width:' + Math.round((b.ratio || 0) * 100) + '%"></em></i></span>';
  }).join('') + (extra ? '<span class="tbx-buff more">+' + extra + '</span>' : '') + '</div>';
};

TBB.tickClock = function (silent) {
  if (!TBB.active) return;
  /* p51：结算面板已出现后彻底停止回合看门狗轮询，避免每 100ms 发 tbState 触发 tbEnd 风暴 */
  if (TBB.result) return;
  /* p49 hotfix：回合序号长时间不推进时主动补拉状态；仍无进展则退出战斗界面 */
  const bb = TBB.battle;
  if (bb) {
    const seqNow = bb.turnSeq || (bb.turn && bb.turn.seq) || 0;
    if (seqNow !== TBB.watchSeq) {
      TBB.watchSeq = seqNow;
      TBB.watchSeqAt = Date.now();
      TBB.stateAskedAt = 0;
    } else if (TBB.watchSeqAt) {
      const stuckMs = Date.now() - TBB.watchSeqAt;
      /* p79：已提交动作但 6 秒仍停在同一 turnSeq（ack 丢失 / 重复 turnSeq 被服务端忽略）
         —— 解冻按钮并补拉一次权威状态，避免“全部按钮 disabled、时钟显示待”卡死 */
      if (TBB.sentTurn && TBB.sentTurn === seqNow && TBB.actAt && Date.now() - TBB.actAt > 6000) {
        TBB.sentTurn = 0;
        TBB.actAt = 0;
        try { Net.send({ t: 'tbState' }); } catch (e) {}
        TBB.render(bb);
        toast('回合确认超时，已恢复操作，可重新选择', '#ffb08a');
      }
      /* 50 秒仍未推进：无条件退出战斗界面（服务端已无有效推进） */
      if (stuckMs > 50000) {
        TBB.close(true);
        toast('战斗状态长时间未推进，已退出战斗界面', '#ffb08a');
        return;
      }
      if (stuckMs > 20000 && (!TBB.stateAskedAt || Date.now() - TBB.stateAskedAt > 8000)) {
        TBB.stateAskedAt = Date.now();
        try { Net.send({ t: 'tbState' }); } catch (e) {}
      }
    }
  }
  const clock = TBB.root && (TBB.root.querySelector('#tbxClock') || TBB.root.querySelector('#tbxClock2'));
  const ring = TBB.root && TBB.root.querySelector('#tbxRing');
  if (!clock) return;
  const b = TBB.battle;
  const myTurn = b && b.turn && b.turn.kind === 'p' && TBB.isMe(b.turn.pid);
  if (!myTurn || !b.me || !b.me.canAct) {
    clock.textContent = b && b.turn && b.turn.kind === 'm' ? '蓄' : '待';
    if (ring) ring.style.strokeDashoffset = '0';
    return;
  }
  const left = Math.max(0, Math.ceil((TBB.deadlineAt - Date.now()) / 1000));
  clock.textContent = left > 0 ? String(left) : '0';
  const timer = TBB.root && TBB.root.querySelector('#tbxTimer');
  if (timer) timer.classList.toggle('urgent', left <= 5);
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
  /* p49 hotfix：逃跑/认输随时可发，不再依赖“轮到我行动” */
  if (action === 'flee' || action === 'forfeit') {
    try { Audio2.click(); } catch (e) {}
    Net.send({ t: 'tbAct', action: action, turnSeq: b.turnSeq || (b.turn && b.turn.seq) || 0 });
    const pvp = !!(b.pvp || b.arena);
    /* p56：竞技场认输立即切到结算态并关闭可操作战斗层；服务端已改为认输即结算。
       p80：团队战的「逃跑」是队长撤离尝试，只有「认输」才直接进入认输结算态 */
    if (pvp && (action === 'forfeit' || !b.teamBattle)) { TBB.forfeitAt = Date.now(); TBB.showForfeitPending(); TBB.armForfeitGuard(); }
    const hint = TBB.root && TBB.root.querySelector('#tbxHint');
    if (hint) hint.innerHTML = action === 'forfeit' ? '正在认输离场…' : '正在请求全队撤离…';
    return;
  }
  if (!b.turn || b.turn.kind !== 'p' || !TBB.isMe(b.turn.pid) || !b.me || !b.me.canAct) return;
  if (b.teamBattle) {
    if (!TBB.targetPid) { toast('请先选择敌方目标', '#ff8a6a'); return; }
  } else if (!TBB.target) { toast('请先选择目标', '#ff8a6a'); return; }
  const seq = b.turnSeq || (b.turn && b.turn.seq) || 0;
  if (TBB.sentTurn === seq) return;
  let skillId = null, skillCat = '';
  if (action === 'skill') {
    // p43：PvE 快照的 members[].skills 才是权威来源；b.me.skills 仅作兜底
    const me = (b.members || []).find(function (x) { return TBB.isMe(x.pid); }) || null;
    let list = (me && me.skills && me.skills.length) ? me.skills : ((b.me && b.me.skills) || []);
    if (!list.some(Boolean)) list = [{ id: 'basic', name: '全力一击', cat: 'dmg', ready: true, cd: 0 }];
    const sk = list[skillIdx || 0];
    if (sk && !sk.ready) { toast('战技冷却中 · 还需 ' + Math.max(1, sk.cd || 1) + ' 回合', '#ff8a6a'); return; }
    // id 缺失时交给服务端回退到第一个可释放战技，不再本地拦截
    skillId = (sk && sk.id) ? sk.id : null;
    skillCat = (sk && sk.cat) || 'dmg';
  }
  TBB.sentTurn = seq;
  TBB.actAt = Date.now();
  try { Audio2.click(); } catch (e) {}
  let target = { kind: 'monster' };
  if (b.teamBattle) {
    const selfTarget = action === 'skill' && (skillCat === 'heal' || skillCat === 'clean' || skillCat === 'buff');
    target = { kind: 'member', pid: selfTarget ? TBB.myPid : TBB.targetPid };
  }
  Net.send({ t: 'tbAct', action: action, turnSeq: seq, skillId: skillId, target: target });
  const root = TBB.root;
  if (root) root.querySelectorAll('.tbx-act').forEach(function (btn) { btn.disabled = true; });
  const hint = root && root.querySelector('#tbxHint');
  if (hint) {
    const labels = { attack: '攻击', skill: '技能', potion: '药水', defend: '防御', flee: (b.pvp ? '认输' : '逃跑') };
    hint.innerHTML = '已选择 <b class="gold">' + labels[action] + '</b> · 等待服务端结算…';
  }
};
/* p45：救援倒地的队友（回春诀 / 还魂丹），服务端校验距离、CD 与配额 */
TBB.actRescue = function (pid, method) {
  if (!TBB.active || !TBB.battle || TBB.result) return;
  const b = TBB.battle;
  if (!b.turn || b.turn.kind !== 'p' || !TBB.isMe(b.turn.pid) || !b.me || !b.me.canAct) {
    toast('还没轮到你行动', '#ff8a6a'); return;
  }
  const seq = b.turnSeq || (b.turn && b.turn.seq) || 0;
  if (TBB.sentTurn === seq) return;
  TBB.sentTurn = seq;
  TBB.actAt = Date.now();
  try { Audio2.click(); } catch (e) {}
  Net.send({
    t: 'tbAct', action: 'rescue', method: method === 'item' ? 'item' : 'skill',
    itemId: method === 'item' ? 'revive_pill' : null, turnSeq: seq,
    target: { kind: 'member', pid: pid }
  });
  const hint = TBB.root && TBB.root.querySelector('#tbxHint');
  if (hint) hint.innerHTML = '正在' + (method === 'item' ? '喂下还魂丹' : '施展回春诀') + ' · 等待服务端结算…';
};
/* p68：倒地后用自己的还魂丹自救（不占回合） */
TBB.actSelfRevive = function () {
  if (!TBB.active || !TBB.battle || TBB.result) return;
  const b = TBB.battle;
  if (!b.me || !b.me.down) return;
  if (!(b.me.reviveItems > 0)) { toast('还魂丹已用完', '#ff8a6a'); return; }
  try { Audio2.click(); } catch (e) {}
  Net.send({ t: 'tbAct', action: 'rescue', method: 'item', itemId: 'revive_pill', target: { kind: 'member', pid: TBB.myPid } });
  const hint = TBB.root && TBB.root.querySelector('#tbxHint');
  if (hint) hint.innerHTML = '正在服下还魂丹 · 等待服务端结算…';
};
/* p45：保护队友，转移 50% 单体伤害 */
TBB.actProtect = function (pid) {
  if (!TBB.active || !TBB.battle || TBB.result) return;
  const b = TBB.battle;
  if (!b.turn || b.turn.kind !== 'p' || !TBB.isMe(b.turn.pid) || !b.me || !b.me.canAct) {
    toast('还没轮到你行动', '#ff8a6a'); return;
  }
  const seq = b.turnSeq || (b.turn && b.turn.seq) || 0;
  if (TBB.sentTurn === seq) return;
  TBB.sentTurn = seq;
  TBB.actAt = Date.now();
  try { Audio2.click(); } catch (e) {}
  Net.send({ t: 'tbAct', action: 'protect', turnSeq: seq, target: { kind: 'member', pid: pid } });
  const hint = TBB.root && TBB.root.querySelector('#tbxHint');
  if (hint) hint.innerHTML = '已选择 <b class="gold">保护</b> · 等待服务端结算…';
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
    ALREADY_IN_BATTLE: '你已在战斗中',
    NOT_LEADER: '只有队长可以发起逃跑',
    FLEE_COOLDOWN: '队伍 10 秒内只能尝试一次逃跑',
    TARGET_NOT_DOWN: '目标未倒地，无需复活',
    TARGET_DEAD: '目标已倒地，请选择其他敌人',
    TARGET_ALIVE: '目标已倒地，无法保护',
    TARGET_INVALID: '目标无效，请重新选择',
    PLAYER_INVALID: '你现在无法行动',
    TARGET_NOT_MEMBER: '目标不在战斗中',
    RESCUE_OUT_OF_RANGE: '站位距离过远',
    NO_REVIVE_ITEM: '还魂丹已用完',
    NOT_LEARNED: '尚未学会「回春诀」，无法救援队友',
    NO_REVIVE_SKILL: '本场回春诀已用完',
    RESCUE_LOCKED: '目标刚被救起，稍后再试',
    RESCUER_DOWN: '你已倒地，无法行动',
    SOLO_LAST_STAND_USED: '护心本场已触发过'
  };
  toast(map[m.code] || m.msg || '操作未生效', '#ff8a6a');
  TBB.sentTurn = 0;
  if (typeof MP !== 'undefined') MP.tbRequested = null;
  if (m.code === 'TURN_STALE' || m.code === 'BATTLE_ENDED') Net.send({ t: 'tbState' });
  if (TBB.battle) TBB.render(TBB.battle);
};

/* ---------- p56：竞技场认输结算（关闭战斗操作，展示结算态） ---------- */
TBB.showForfeitPending = function () {
  const root = TBB.root;
  if (!root) return;
  root.querySelectorAll('.tbx-act').forEach(function (btn) { btn.disabled = true; btn.classList.remove('armed'); });
  const autoBtn = root.querySelector('#tbxAuto');
  if (autoBtn) { autoBtn.disabled = true; autoBtn.classList.remove('on'); }
  const box = root.querySelector('#tbxResult');
  if (!box) return;
  box.style.display = 'flex';
  box.innerHTML =
    '<div class="tbx-respanel flee">' +
      '<div class="tbx-rtitle">认 输 结 算</div>' +
      '<div class="tbx-rsub">已提交认输 · 战斗已停止推进，正在等待服务端结算…</div>' +
      '<div style="margin-top:20px;font-size:20px;color:#b69c78">若 7 秒内未收到结果，将自动返回大厅</div>' +
    '</div>';
};
TBB.armForfeitGuard = function () {
  if (TBB.forfeitT1) clearTimeout(TBB.forfeitT1);
  if (TBB.forfeitT2) clearTimeout(TBB.forfeitT2);
  TBB.forfeitT1 = setTimeout(function () {
    if (TBB.result || !TBB.active) return;
    try { Net.send({ t: 'tbState' }); } catch (e) {}
  }, 2200);
  TBB.forfeitT2 = setTimeout(function () {
    if (TBB.result || !TBB.active) return;
    const pvp = !!(TBB.battle && (TBB.battle.pvp || TBB.battle.arena));
    TBB.close(true);
    if (pvp && typeof MP !== 'undefined' && MP.inLobby === false) MP.openLobby();
    toast('认输已生效 · 已退出战斗', '#c8b89a');
  }, 7000);
};
TBB.clearForfeit = function () {
  if (TBB.forfeitT1) { clearTimeout(TBB.forfeitT1); TBB.forfeitT1 = 0; }
  if (TBB.forfeitT2) { clearTimeout(TBB.forfeitT2); TBB.forfeitT2 = 0; }
  TBB.forfeitAt = 0;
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
        '<div class="tbx-wtip">对方结束或失败后立即轮到下一队，怪物满血重置</div>' +
        '<button class="btn ghost" id="tbxWaitCancel">取 消 排 队</button>' +
      '</div>';
    document.getElementById('ui').appendChild(layer);
    const btn = layer.querySelector('#tbxWaitCancel');
    btn.onclick = function () {
      const w = TBB.wait;
      if (!w) return;
      const target = w.target;
      /* p63：取消排队立即关面板并释放票据；服务端无回执时自动重发，三次后兜底提示 */
      TBB.hideWait(true);
      toast('已取消排队', '#c8b89a');
      if (typeof MP !== 'undefined') {
        MP.tbRequested = null;
        try { MP.stopAttack(); } catch (e) {}
      }
      TBB.waitCancelTries = 0;
      if (TBB.waitCancelTimer) clearInterval(TBB.waitCancelTimer);
      TBB.waitCancelTimer = setInterval(function () {
        TBB.waitCancelTries++;
        if (TBB.waitCancelTries > 3) {
          clearInterval(TBB.waitCancelTimer);
          TBB.waitCancelTimer = 0;
          toast('取消已提交；若仍被拉入战斗可直接逃跑', '#ffb45a');
          return;
        }
        Net.send({ t: 'tbWaitCancel', target: target });
      }, 900);
      Net.send({ t: 'tbWaitCancel', target: target });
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
  /* p63：收到任何回执都停掉取消重发定时器 */
  if (TBB.waitCancelTimer) { clearInterval(TBB.waitCancelTimer); TBB.waitCancelTimer = 0; }
  TBB.waitCancelTries = 0;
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
  const bid = String(m.battleId || '');
  /* p51：结算只处理一次。返回地图/大厅后到达的结束包（含服务端 endCache 重放）一律忽略 */
  if (TBB.endClosed) return;
  if (TBB.result && bid && TBB.result.battleId === bid) return;
  TBB.lastStateAt = 0;
  /* p49 hotfix：服务端已无这场战斗（刷新/重连丢失结束包）时直接退出战斗界面 */
  if (m.noBattle || m.reason === 'gone') {
    const had = !!TBB.root;
    if (TBB.root) TBB.close(true);
    TBB.endClosed = true;
    TBB.stateAskedAt = 0;
    if (had) toast('战斗已结束 · 已同步当前楼层', '#c8b89a');
    return;
  }
  // 同一场战斗的重复结束包不再二次展示
  if (TBB.endBattleId && TBB.endBattleId === bid) return;
  TBB.endBattleId = bid;
  TBB.clearForfeit();
  if (TBB.wait) TBB.hideWait(true);
  if (!TBB.root || !TBB.active) {
    const fake = {
      pvp: !!(m.pvp || m.arena), arena: !!(m.pvp || m.arena), floor: 0, round: 0, members: m.members || [],
      teamBattle: !!m.teamBattle, allies: [], foes: [],
      monster: m.monster || {}, order: [], turn: null, log: m.log || [], fx: null
    };
    TBB.myPid = TBB.myPid || (typeof MP !== 'undefined' ? MP.pid : '');
    TBB.open(fake);
    /* open 会重置去重状态，这里补回本场结束标记，避免重复结束包再次展示 */
    TBB.endBattleId = bid;
    TBB.endClosed = false;
  }
  const mine = (m.members || []).find(function (x) { return TBB.isMe(x.pid); }) || null;
  /* p53：竞技结算按服务端回大厅血量（失败 50%）同步，避免面板关掉后只剩 1 血 */
  if (m.arena && Number(m.hpAfter) > 0) {
    S.hp = Math.max(1, Math.round(Number(m.hpAfter)));
    /* p57：同步刷新前残血缓存并立即落盘，刷新后仍按结算残血恢复 */
    if (typeof MP !== 'undefined' && MP.rememberHp) MP.rememberHp();
    if (typeof save === 'function') save();
    if (typeof updateHUD === 'function') updateHUD();
  } else if (mine) { S.hp = mine.down ? 0 : Math.max(1, Math.round(mine.hp)); }
  const r = m.rewards || {};
  // p49 G2：金币由服务端钱包结算并通过 walletState 推送，这里只展示结算面板
  try { save(); } catch (e) {}
  if (typeof updateHUD === 'function') updateHUD();
  TBB.result = m;
  TBB.deathAt = m.result === 'win' ? performance.now() : 0;
  TBB.showResult(m);
};

TBB.showResult = function (m) {
  const root = TBB.root;
  if (!root) return;
  /* p51：结算面板出现时立刻锁死底部技能键与自动战斗 */
  root.querySelectorAll('.tbx-act').forEach(function (btn) { btn.disabled = true; btn.classList.remove('armed'); });
  const autoBtn0 = root.querySelector('#tbxAuto');
  if (autoBtn0) { autoBtn0.disabled = true; autoBtn0.classList.remove('on'); }
  const box = root.querySelector('#tbxResult');
  if (!box) return;
  const result = m.result;
  const pvp = !!(TBB.battle && (TBB.battle.pvp || TBB.battle.arena)) || !!m.pvp;
  const inArenaMap = !!(typeof MP !== 'undefined' && MP.arenaMap);
  const tbResult = !!m.teamBattle;
  const title = tbResult
    ? ('同 屏 团 队 战 · ' + (result === 'win' ? '胜 利' : result === 'lose' ? '失 败' : '平 局'))
    : (pvp
      ? (m.kof ? ('队 伍 P K · ' + (result === 'win' ? '本 场 胜 利' : result === 'lose' ? '本 场 失 败' : '本 场 平 局'))
        : (result === 'win' ? '竞 技 场 胜 利' : result === 'lose' ? '竞 技 场 失 败' : '平 局'))
      : (result === 'win' ? '战 斗 胜 利' : result === 'lose' ? '全 队 倒 地' : '撤 退'));
  let sub;
  if (tbResult) {
    const sizes = m.teamSizes || [];
    const teams = m.teams || [];
    sub = (teams[0] ? teams[0].name : '我方') + ' ' + (sizes[0] || 0) + ' 人  vs  ' + (teams[1] ? teams[1].name : '对方') + ' ' + (sizes[1] || 0) + ' 人 · ' +
      (m.reasonText || (result === 'win' ? '对方全队倒地' : result === 'lose' ? '我方全队倒地' : '双方未分胜负')) +
      (m.mvp ? ' · MVP 已计入结算' : '');
  } else if (pvp) {
    if (m.kof) {
      /* p73：结束包里的 scores 是「本场开打前」的比分，这里按本场结果补齐，并按我方在前展示，
         避免「比分 0 : 0 · 我方本场告负」这种自相矛盾的结算文案 */
      const sc = (m.kof.scores || [0, 0]).slice();
      const myLeader = (typeof MP !== 'undefined' && MP.team && MP.team.leader) || (typeof MP !== 'undefined' ? MP.pid : '');
      let side = -1;
      (m.kof.teams || []).forEach(function (t, i) {
        if (side >= 0 || !t) return;
        if (t.leader === myLeader) side = i;
      });
      if (side >= 0 && (result === 'win' || result === 'lose')) {
        if (result === 'win') sc[side]++;
        else sc[1 - side]++;
      }
      const mine = side === 1 ? [sc[1], sc[0]] : sc;
      sub = 'KOF 第 ' + (m.kof.round || 1) + ' 场 · 比分 我方 ' + mine[0] + ' : ' + mine[1] + ' 对方 · ' +
        (result === 'win' ? '我方本场获胜' : result === 'lose' ? '我方本场告负' : '本场平局');
    } else {
      sub = result === 'win' ? (m.reason === 'rounds' ? '20 回合上限 · 生命更高者获胜' : '对手已被击倒')
        : result === 'lose' ? (m.reason === 'rounds' ? '20 回合上限 · 生命较低判负' : '本场告负 · 不产生装备掉落')
          : '双方生命相近，判为平局';
    }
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
  // p47：当前等级与经验进度（服务端权威，升级后回包）
  const meInfo = m.me || (mine ? { level: mine.level, exp: mine.exp, need: mine.expNeed, gain: exp, up: 0 } : null);
  const lvNow = meInfo ? (meInfo.level || 1) : (typeof MP !== 'undefined' ? MP.level || 1 : 1);
  const expNow = meInfo ? (meInfo.exp || 0) : (typeof MP !== 'undefined' ? MP.exp || 0 : 0);
  const expNeed = meInfo ? (meInfo.need || 100) : 100;
  const mySideMm = tbResult ? (m.members || []).find(function (x) { return TBB.isMe(x.pid); }) : null;
  const mySide = mySideMm && mySideMm.side != null ? mySideMm.side : 0;
  const memberHtml = (m.members || []).map(function (mm) {
    const ratio = Math.max(0, Math.min(1, (mm.hp || 0) / Math.max(1, mm.hpMax || 1)));
    const sideTag = tbResult ? ('<i class="side ' + (Number(mm.side) === mySide ? 'ally' : 'foe') + '">' + (Number(mm.side) === mySide ? '我方' : '对方') + '</i>') : '';
    return '<div class="tbx-rmem' + (mm.down ? ' down' : '') + '">' + sideTag + '<span style="color:' + TBB.heroTone(mm.hero) + '">' + TBB.esc(mm.name || TBB.heroName(mm.hero)) + (mm.downBeforeEnd ? ' · 已被扶起' : '') + '</span>' +
      '<i class="b"><em style="width:' + (ratio * 100) + '%"></em></i><b>' + Math.round(mm.hp || 0) + ' / ' + Math.round(mm.hpMax || 0) + '</b></div>';
  }).join('');
  /* p45：结算统计（伤害 / 治疗 / 救援 / 承伤 / MVP） */
  const st = m.stats || {};
  const myDamage = (st.damage || {})[TBB.myPid] || 0;
  const myHeal = (st.heal || {})[TBB.myPid] || 0;
  const myRescue = (st.rescue || {})[TBB.myPid] || 0;
  const myTaken = (st.damageTaken || {})[TBB.myPid] || 0;
  const mvpMember = (m.members || []).find(function (x) { return x.pid === st.mvp; });
  const statsHtml = st.damage
    ? '<div class="tbx-rstats">' +
      '<div class="row"><span>造成伤害</span><b>' + myDamage + '</b></div>' +
      '<div class="row"><span>治疗量</span><b>' + myHeal + '</b></div>' +
      '<div class="row"><span>救援次数</span><b>' + myRescue + ' 次</b></div>' +
      '<div class="row"><span>承受伤害</span><b>' + myTaken + '</b></div>' +
      (mvpMember ? '<div class="row mvp"><span>本场 MVP</span><b>' + TBB.esc(mvpMember.name || TBB.heroName(mvpMember.hero)) + '</b></div>' : '') +
      '</div>'
    : '';
  /* p80：团队战结算展示双方每名成员的伤害 / 治疗 / 救援与 MVP */
  let teamStatsHtml = '';
  if (tbResult && st.damage) {
    const rows = (m.members || []).map(function (mm) {
      const isAlly = Number(mm.side) === mySide;
      const isMvp = mm.pid === st.mvp;
      return '<div class="tbx-tstat' + (isAlly ? ' ally' : ' foe') + (isMvp ? ' mvp' : '') + '">' +
        '<span class="nm">' + (isAlly ? '我' : '敌') + ' ' + TBB.esc(mm.name || TBB.heroName(mm.hero)) + (isMvp ? ' · MVP' : '') + '</span>' +
        '<b>伤害 ' + ((st.damage || {})[mm.pid] || 0) + '</b>' +
        '<b>治疗 ' + ((st.heal || {})[mm.pid] || 0) + '</b>' +
        '<b>救援 ' + ((st.rescue || {})[mm.pid] || 0) + '</b>' +
        '<b>承伤 ' + ((st.damageTaken || {})[mm.pid] || 0) + '</b>' +
        '</div>';
    }).join('');
    const mvpName = mvpMember ? (mvpMember.name || TBB.heroName(mvpMember.hero)) : '无';
    teamStatsHtml = '<div class="tbx-rteamstats">' +
      '<div class="tbx-rstitle">双 方 战 报 · MVP ' + TBB.esc(mvpName) + '</div>' +
      '<div class="tbx-tstat head"><span class="nm">成员</span><b>伤害</b><b>治疗</b><b>救援</b><b>承伤</b></div>' +
      rows + '</div>';
  }
  box.style.display = 'flex';
  box.innerHTML =
    '<div class="tbx-respanel ' + (result === 'win' ? 'win' : result === 'lose' ? 'lose' : 'flee') + (tbResult ? ' team-battle' : '') + '">' +
      '<div class="tbx-rburst"></div>' +
      '<div class="tbx-rtitle">' + title + '</div>' +
      '<div class="tbx-rsub">' + TBB.esc(sub) + '</div>' +
      '<div class="tbx-rrew">' +
        (tbResult
          ? '<div class="row"><span>等级</span><b>Lv.' + lvNow + '</b></div>' +
            '<div class="drop"><span>团队战</span><b>同屏对决 · 不计每日竞技场次数 · 不产生装备掉落</b></div>'
          : '<div class="row"><span>金币</span><b>+' + gold + '</b></div>' +
            '<div class="row"><span>经验</span><b>+' + exp + ' <em>' + expNow + ' / ' + expNeed + '</em></b></div>' +
            '<div class="row"><span>等级</span><b>Lv.' + lvNow + (meInfo && meInfo.up > 0 ? ' · 升 级 ！' : '') + '</b></div>' +
            '<div class="tbx-lvhint">击杀怪物获得经验 · 经验满自动升级</div>' +
            (pvp ? '<div class="row"><span>钻石</span><b>+' + (r.diamond || 0) + '</b></div>' +
              '<div class="row"><span>今日第</span><b>' + (r.daily || 0) + ' 场 · 前 3 场全额</b></div>' +
              (r.decayed ? '<div class="drop warn"><span>每日奖励</span><b>今日前 3 场已用完，本场金币与钻石 ×0.2</b></div>' : '') : '') +
            (pvp ? '<div class="drop">竞技场不产生装备掉落</div>'
              : '<div class="drop"><span>队伍掉落袋</span><b>' + (items.length ? TBB.esc(items.join(' · ')) : '本场无额外掉落') + '</b></div>' +
                (r.respawned ? '<div class="drop warn"><span>重复击杀</span><b>金币 ×0.6 · 不再产生首杀掉落</b></div>' : ''))) +
      '</div>' +
      '<div class="tbx-rmems">' + memberHtml + '</div>' +
      (tbResult ? teamStatsHtml : statsHtml) +
      '<button class="btn gold tbx-rback" id="tbxResBack">' +
        (pvp ? (inArenaMap ? (m.kof ? '继 续 比 赛' : '返 回 竞 技 场') : '返 回 大 厅') : '返 回 地 图') + '</button>' +
    '</div>';
  const btn = box.querySelector('#tbxResBack');
  if (btn) btn.onclick = function () {
    try { Audio2.click(); } catch (e) {}
    TBB.close(true);
    /* p70：家园战斗结束后恢复家园进度 HUD（战斗面板会清掉地图层 UI） */
    if (typeof MP !== 'undefined' && MP.home && typeof Homestead !== 'undefined') Homestead.visitHud();
    /* p67：竞技场地图不再强制回大厅，结算后留在原地；下一场 KOF 会自行打开 */
    if (pvp && !inArenaMap && typeof MP !== 'undefined' && MP.inLobby === false) MP.openLobby();
  };
};

/* ---------- 特效：按队列播放（服务端回合照常推进，画面不反压状态） ---------- */
TBB.playFx = function (fx) {
  if (!fx) return;
  // 音效立即播放：攻击瞬间的听感不等待队列
  try { if (fx.kind === 'hit' || fx.kind === 'skill') Audio2.beep(fx.crit ? 180 : 240, 0.06, 'square', 0.05); } catch (e) {}
  const style = TBB.fxStyle(fx);
  const dur = fx.kind === 'skill' ? 620
    : fx.kind === 'down' ? 600
      : (fx.kind === 'dot' || fx.kind === 'poison') ? 340
        : (fx.kind === 'heal' || fx.kind === 'revive' || fx.kind === 'buff' || fx.kind === 'guard') ? 440
          : 380;
  TBB.fxq.push({ fx: fx, style: style, dur: dur });
  /* 积压上限：最多排 5 个，超出丢弃最早的，保证画面始终跟得上服务端 */
  if (TBB.fxq.length > 5) TBB.fxq.splice(0, TBB.fxq.length - 5);
};
/* 攻击演出风格：烬 / 芜 远程弹道，笙 / 砺 近战突进刀光 */
TBB.fxStyle = function (fx) {
  if (fx.kind === 'skill') return 'skill';
  if (fx.kind !== 'hit' && fx.kind !== 'hurt') return 'status';
  let m = null;
  try { m = ((TBB.battle && TBB.battle.members) || []).find(function (x) { return x.pid === fx.by; }) || null; } catch (e) {}
  const hero = m ? TBB.artHero(m.hero, m.pid) : 'sheng';
  return (hero === 'jin' || hero === 'wu') ? 'ranged' : 'melee';
};
/* p62：把服务端 fx 翻译成表现层效果 ——
   攻击留斩痕、DoT 每跳出脉冲、怪物命中玩家挂纯表现负面（图标 + 跳字 + 身上动画）、
   增益类补一层释放法阵。全部只画不结算，服务端回合照常推进。 */
TBB.p62Fx = function (fx, kind) {
  const mon = TBB.monPos(TBB.battle);
  let lay = {};
  try { lay = TBB.layout(TBB.battle); } catch (e) { lay = {}; }
  const lp = fx && fx.pid ? lay[fx.pid] : null;
  if (kind === 'hit' || kind === 'skill') {
    P62.wound((TBB.battle && TBB.battle.teamBattle && fx && fx.pid) ? fx.pid : 'mon');
  } else if (kind === 'dot' || kind === 'poison') {
    P62.dotPulse(mon.x, mon.y + 120, (fx && (fx.name || fx.id)) || 'poison');
  } else if (kind === 'heal' || kind === 'revive') {
    P62.healPulse(lp ? lp.x : mon.x, lp ? lp.y - 40 : mon.y);
  } else if (kind === 'stun') {
    P62.addPulse(mon.x, mon.y + 120, 'paralyze');
  } else if (kind === 'hurt') {
    const key = (fx && fx.pid) || 'hero';
    P62.wound(key);
    const bad = P62.monsterDebuff(key, ((TBB.battle && TBB.battle.monster) || {}).tier || 0);
    if (bad) {
      const left = lp ? (lp.x / 1080 * 100).toFixed(1) + '%' : '22%';
      const top = lp ? ((lp.y - 330) / 1920 * 100).toFixed(1) + '%' : '42%';
      /* p79：函数名是 tbbFloat（p62 联机回合制跳字），修正每场抛错的 tbFloat */
      if (typeof P62.tbbFloat === 'function') P62.tbbFloat(bad.icon + ' ' + bad.name, bad.color, left, top);
    }
  } else if (kind === 'buff' || kind === 'guard') {
    const bk = P62.buffKind({ id: (fx && fx.buff) || '', name: (fx && fx.name) || '', kind: '' }) || 'def';
    P62.castAt(lp ? ((fx && fx.pid) || 'hero') : 'mon', bk,
      lp ? lp.x : mon.x, lp ? lp.y + 4 : mon.y + 24, lp ? lp.size : mon.size, null, P62.now());
  }
};
TBB.stepFx = function (now) {
  if (TBB.fxCur && now - TBB.fxCur.start >= TBB.fxCur.dur) TBB.fxCur = null;
  if (!TBB.fxCur && TBB.fxq.length) {
    const n = TBB.fxq.shift();
    n.start = now;
    TBB.fxCur = n;
    TBB.fxVisual(n.fx);
    const k = n.fx.kind;
    if (k === 'hit' || k === 'skill') TBB.shake = n.fx.crit ? 16 : 8;
    else if (k === 'down') TBB.shake = 20;
    /* p63：记录倒地 / 复活时刻，用于尘土表现与复活渐入 */
    if (n.fx.pid) {
      if (k === 'down') TBB.reviveAt[n.fx.pid] = 0;
      else if (k === 'revive') TBB.reviveAt[n.fx.pid] = now;
    }
    if (typeof P58 !== 'undefined') {
      const tp = TBB.targetPos(n.fx);
      if (k === 'hit' || k === 'skill' || k === 'hurt') {
        P58.spark(TBB.fxParticles, tp.x, tp.y, n.fx.crit ? 12 : 7, '255,190,130', 220);
      }
    }
    /* p62：状态 / 增益的表现层挂载（只画光效与图标，不参与任何结算） */
    if (typeof P62 !== 'undefined') TBB.p62Fx(n.fx, k);
  }
  TBB.anim = TBB.fxCur
    ? { kind: TBB.fxCur.fx.kind, at: TBB.fxCur.start, dmg: TBB.fxCur.fx.dmg, crit: TBB.fxCur.fx.crit, by: TBB.fxCur.fx.by, pid: TBB.fxCur.fx.pid, style: TBB.fxCur.style }
    : null;
  if (typeof P58 !== 'undefined') {
    P58.stepParticles(TBB.fxParticles, 0.016, 260);
    if (TBB.fxParticles.length > 90) TBB.fxParticles.splice(0, TBB.fxParticles.length - 90);
  }
};
/* 站位表：与绘制使用同一套排布，特效据此定位 */
/* p80：团队战固定队形 —— 我方左半场朝右，对方右半场朝左；前后排按固定比例缩小 */
TBB.teamSlotPos = function (mm) {
  const front = mm.row === 'front';
  const side = Number(mm.side) || 0;
  const col = Math.max(0, Math.min(1, Number(mm.col) || 0));
  const size = front ? 318 : 276;
  const y = front ? 1085 : 895;
  const x = side === 0 ? (front ? 250 + col * 170 : 320 + col * 170)
    : (front ? 830 - col * 170 : 760 - col * 170);
  return { x: x, y: y, size: size, front: front, side: side };
};
TBB.layout = function (b) {
  const side = ((b && b.members) || []).filter(function (x) { return !x.left; });
  const pvp = !!(b && (b.pvp || b.arena));
  if (b && b.teamBattle) {
    const out = {};
    for (const mm of side) out[mm.pid] = TBB.teamSlotPos(mm);
    return out;
  }
  let members = side;
  if (pvp) {
    const mine = side.filter(function (x) { return TBB.isMe(x.pid); });
    if (mine.length) members = mine;
  }
  const out = {};
  let fi = 0, bi = 0;
  for (const mm of members) {
    const front = mm.row === 'front';
    const idx = front ? fi++ : bi++;
    out[mm.pid] = {
      x: front ? 250 + idx * 215 : 335 + idx * 215,
      y: front ? 1085 : 885,
      size: front ? 372 : 318,
      front: front
    };
  }
  return out;
};
/* p80：同屏团队战每个成员的独立名字 / 血条 / 状态 */
TBB.drawMemberLabel = function (ctx, mm, pos, t) {
  const w = Math.min(150, pos.size * 0.5);
  const x = pos.x;
  const y = pos.y - pos.size * 0.72;
  const ratio = Math.max(0, Math.min(1, (mm.hp || 0) / Math.max(1, mm.hpMax || 1)));
  const isFoe = Number(mm.side) === 1;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  const raw = String(mm.name || TBB.heroName(mm.hero));
  const name = raw.length > 6 ? raw.slice(0, 5) + '…' : raw;
  ctx.font = '700 22px "Noto Serif SC","Songti SC",serif';
  ctx.fillStyle = isFoe ? 'rgba(255,168,148,.96)' : (TBB.isMe(mm.pid) ? '#ffe0a0' : 'rgba(232,224,208,.95)');
  ctx.shadowColor = 'rgba(0,0,0,.9)';
  ctx.shadowBlur = 6;
  ctx.fillText((mm.leader ? '◆ ' : '') + name, x, y);
  ctx.shadowBlur = 0;
  const bx = x - w / 2, by = y + 6;
  ctx.fillStyle = 'rgba(0,0,0,.72)';
  ctx.fillRect(bx, by, w, 12);
  ctx.strokeStyle = 'rgba(255,255,255,.16)';
  ctx.lineWidth = 1;
  ctx.strokeRect(bx + 0.5, by + 0.5, w - 1, 11);
  const g = ctx.createLinearGradient(bx, 0, bx + w, 0);
  if (isFoe) { g.addColorStop(0, '#a83a2a'); g.addColorStop(1, '#ff9a6a'); }
  else { g.addColorStop(0, '#2e8a54'); g.addColorStop(1, '#8ee06a'); }
  ctx.fillStyle = g;
  ctx.fillRect(bx, by, w * ratio, 12);
  const tags = [];
  if (mm.down) tags.push('倒地');
  else {
    if (mm.guard) tags.push('防御');
    if (mm.protectedBy) tags.push('被保护');
    if (mm.afk) tags.push('暂离');
    if (mm.ai || mm.offline) tags.push('AI');
  }
  if (mm.down) {
    ctx.fillStyle = 'rgba(255,120,100,.96)';
    ctx.font = '700 20px "Noto Serif SC","Songti SC",serif';
    ctx.fillText('倒 地', x, by + 34);
  } else if (tags.length) {
    ctx.fillStyle = 'rgba(255,216,143,.9)';
    ctx.font = '600 19px "Noto Serif SC","Songti SC",serif';
    ctx.fillText(tags.join(' · '), x, by + 32);
  }
  ctx.restore();
};
TBB.monPos = function (b) {
  const pvp = !!(b && (b.pvp || b.arena));
  return { x: 800, y: pvp ? 860 : 810, size: pvp ? 480 : 560 };
};
TBB.targetPos = function (fx) {
  let lay = {};
  try { lay = TBB.layout(TBB.battle); } catch (e) {}
  if (fx && fx.pid && lay[fx.pid]) return { x: lay[fx.pid].x, y: lay[fx.pid].y - 170 };
  const mp = TBB.monPos(TBB.battle);
  return { x: mp.x, y: mp.y - 150 };
};
TBB.fxParticles = [];
TBB.fxVisual = function (fx) {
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
/* p80：选择敌方目标（卡片或点立绘） */
TBB.selectFoe = function (pid) {
  if (!TBB.teamBattle || !TBB.battle) return;
  const mm = (TBB.battle.foes || []).find(function (x) { return x.pid === pid; });
  if (!mm || mm.down || mm.left || mm.hp <= 0) return;
  TBB.targetPid = pid;
  TBB.target = true;
  TBB.render(TBB.battle);
  TBB.pulseTarget();
};
TBB.hitFoe = function (ev, cv) {
  if (!TBB.teamBattle || !TBB.battle) return '';
  const rect = cv.getBoundingClientRect();
  const sx = 1080 / Math.max(1, rect.width);
  const sy = 1920 / Math.max(1, rect.height);
  const x = (ev.clientX - rect.left) * sx;
  const y = (ev.clientY - rect.top) * sy;
  let best = '', bestD = 1e9;
  for (const mm of (TBB.battle.foes || [])) {
    if (mm.down || mm.left || mm.hp <= 0) continue;
    const p = TBB.teamSlotPos(mm);
    const d = Math.abs(x - p.x) + Math.abs(y - (p.y - p.size * 0.34));
    if (d < p.size * 0.52 && d < bestD) { best = mm.pid; bestD = d; }
  }
  return best;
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
/* p63：表现层单点兜底——某个特效抛错时跳过该特效，立绘与后续绘制继续 */
TBB.safeFx = function (fn) {
  try { fn(); } catch (e) {
    if (!TBB._fxErrOnce) {
      TBB._fxErrOnce = 1;
      try { console.error('[tb] fx error', e); } catch (e2) {}
    }
  }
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
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  if (TBB.shake > 0.2) {
    ctx.translate((Math.random() - 0.5) * TBB.shake, (Math.random() - 0.5) * TBB.shake);
    TBB.shake *= 0.86;
  }
  // p58：主题分层背景（远景 / 中景 / 地面 / 前景 + 视差 + 雾 + 环境粒子）；竞技场独立一套
  const bgOpt = { floor: (b && b.floor) || (typeof S !== 'undefined' ? S.floor : 1), t: t, arena: pvp, low: false };
  const themeCfg = (typeof P58 !== 'undefined') ? P58.cfg(bgOpt.floor, pvp) : null;
  if (typeof P58 !== 'undefined' && P58.bgDom && P58.bgDom(TBB.root, bgOpt)) {
    // 背景在独立画布，主画布保持透明
  } else if (typeof P58 !== 'undefined') {
    P58.bg(ctx, W, H, bgOpt);
  } else {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, P[0]); sky.addColorStop(0.45, P[1]); sky.addColorStop(1, '#08070b');
    ctx.fillStyle = sky; ctx.fillRect(-40, -40, W + 80, H + 80);
    const ground = ctx.createLinearGradient(0, 980, 0, H);
    ground.addColorStop(0, P[2]); ground.addColorStop(0.5, '#141018'); ground.addColorStop(1, '#08070a');
    ctx.fillStyle = ground; ctx.fillRect(0, 980, W, H - 980);
  }
  // 顶部 / 底部压暗：保证行动条与日志可读
  let dg = ctx.createLinearGradient(0, 0, 0, 520);
  dg.addColorStop(0, 'rgba(4,4,8,.82)'); dg.addColorStop(1, 'rgba(4,4,8,0)');
  ctx.fillStyle = dg; ctx.fillRect(0, 0, W, 520);
  dg = ctx.createLinearGradient(0, H - 300, 0, H);
  dg.addColorStop(0, 'rgba(4,4,8,0)'); dg.addColorStop(1, 'rgba(4,4,8,.7)');
  ctx.fillStyle = dg; ctx.fillRect(0, H - 300, W, 300);
  /* p58：先推进演出队列（只影响画面，不阻塞服务端回合） */
  const now = performance.now();
  TBB.stepFx(now);
  /* p62：表现层推进（帧率采样 / 脉冲过期），与回合推进无关 */
  if (typeof P62 !== 'undefined') TBB.safeFx(function () { P62.step(0.016); });
  const cur = TBB.fxCur;
  const curK = cur ? clamp((now - cur.start) / cur.dur, 0, 1) : 1;
  const lay = TBB.layout(b);
  const themeRune = themeCfg ? themeCfg.rune : '255,190,120';
  /* 攻击位移：近战向目标突进，远程原地蓄势，技能轻微前压 */
  const atkOx = function (pid) {
    if (!cur || cur.fx.by !== pid) return 0;
    if (cur.style === 'melee') return Math.sin(clamp(curK / 0.45, 0, 1) * Math.PI) * 66;
    if (cur.style === 'skill') return Math.sin(clamp(curK, 0, 1) * Math.PI) * 24;
    return 0;
  };
  // 队伍立绘（p58：脚底柔和阴影 + 角色色灵纹，不再画硬边椭圆）
  const tbDraw = !!b.teamBattle;
  const sideMembers = (b.members || []).filter(x => !x.left);
  let members = sideMembers;
  if (tbDraw) {
    /* p80：后排先画、前排后画；双方全员都上屏 */
    members = sideMembers.slice().sort(function (a, b2) {
      const fa = a.row === 'front' ? 1 : 0, fb = b2.row === 'front' ? 1 : 0;
      return fa - fb || (Number(a.side) || 0) - (Number(b2.side) || 0);
    });
  } else if (pvp) {
    const mine = sideMembers.filter(x => TBB.isMe(x.pid));
    if (mine.length) members = mine;
  }
  for (const mm of members) {
    const pos = lay[mm.pid] || TBB.teamSlotPos(mm);
    const x = pos.x, y = pos.y, size = pos.size;
    const faceLeft = tbDraw && Number(mm.side) === 1;
    const ox = (faceLeft ? -1 : 1) * atkOx(mm.pid);
    const attacking = !!(cur && cur.fx.by === mm.pid);
    const mh = TBB.artHero(mm.hero, mm.pid);
    const hkey = (typeof Art !== 'undefined' && Art.heroCutoutKey) ? Art.heroCutoutKey(mh) : mh;
    const hrgb = (typeof ART_HERO_FX !== 'undefined' && ART_HERO_FX[mh]) ? ART_HERO_FX[mh].color : '255,200,140';
    /* p63：复活渐入（700ms 由暗到亮） */
    const revStamp = TBB.reviveAt[mm.pid];
    const revK = (!mm.down && revStamp) ? Math.min(1, (performance.now() - revStamp) / 700) : 1;
    if (!mm.down && typeof P58 !== 'undefined') {
      TBB.safeFx(function () {
        P58.shadow(ctx, x + ox, y + 6, size * 0.31, size * 0.078, 0.85);
        P58.aura(ctx, x + ox, y + 4, size * 0.26, size * 0.062, hrgb, t, { low: size < 340 });
      });
    }
    /* p62：装备搭配待机光效（品质 / 强化 / 套装 / 武器），裁在舞台区，不压血条与操作栏 */
    if (!mm.down && typeof P62 !== 'undefined') {
      TBB.safeFx(function () {
        P62.idle(ctx, { x: x + ox, y: y + 4, s: size, t: t, p: P62.memberProfile(mm.pid, mh), low: size < 340 });
      });
    }
    ctx.save();
    if (mm.down) ctx.globalAlpha = 0.4;
    else ctx.globalAlpha = revK;
    try {
      // p42：四角色各自立绘；p80 团队战我方朝右、对方朝左
      Art.drawHeroFigure(ctx, hkey, x + ox, y, size, t, {
        hero: mh, dir: faceLeft ? 'left' : 'right', state: mm.down ? 'down' : (attacking ? 'attack' : 'idle'),
        attackK: attacking ? Math.min(1, Math.abs(ox) / 66) : 0, seed: (mm.pid || '').length,
        noSlash: true
      });
    } catch (e) {}
    ctx.restore();
    /* p80：每个成员独立名字 / 血条 / 状态 / 队长标记 */
    if (tbDraw) TBB.drawMemberLabel(ctx, mm, pos, t);
    /* p63：倒地尘土 / 光点；复活渐入光环 */
    if (typeof P63 !== 'undefined') {
      if (mm.down && P63.downFx) P63.downFx(ctx, x, y + size * 0.13, size, (mm.pid || '').length * 7.3, t);
      else if (revK < 1 && P63.reviveFx) P63.reviveFx(ctx, x, y + size * 0.1, size, revK);
    }
    /* p62：增益持续光效 / 释放法阵 / 负面状态动画（含怪物挂给玩家的流血、中毒） */
    if (typeof P62 !== 'undefined' && !mm.down) {
      const blist = Array.isArray(mm.buffs) ? mm.buffs : [];
      TBB.safeFx(function () {
        P62.buffs(ctx, { key: mm.pid, x: x + ox, y: y + 4, s: size, t: t, list: blist, low: size < 340 });
        P62.statuses(ctx, { x: x + ox, y: y + 4, w: size * 0.45, h: size, t: t, list: P62.mergeStatus(blist, mm.pid), low: size < 340 });
        P62.weaponGlow(ctx, { x: x + ox, y: y + 4, s: size, t: t, p: P62.memberProfile(mm.pid, mh), low: size < 340 });
      });
    }
  }
  // 怪物 / 对手
  const mon = b.monster || {};
  const mx = 800, my = 1040;
  const msize = pvp ? 480 : 560;
  if (!tbDraw) {
  // p58：怪物 / 对手位移 —— 受击后仰、出手前压
  let lunge = 0;
  if (cur) {
    const byMember0 = !!(cur.fx.by && lay[cur.fx.by]);
    if (cur.fx.kind === 'hurt' || (!byMember0 && (cur.fx.kind === 'hit' || cur.fx.kind === 'skill'))) {
      lunge = -Math.sin(clamp(curK / 0.45, 0, 1) * Math.PI) * 42;
    } else if (cur.fx.kind === 'hit' || cur.fx.kind === 'skill') {
      lunge = Math.sin(clamp((curK - 0.3) / 0.45, 0, 1) * Math.PI) * 26;
    }
  }
  const dying = !!(TBB.result && TBB.result.result === 'win' && TBB.deathAt);
  const deathK = dying ? Math.min(1, (performance.now() - TBB.deathAt) / 900) : 0;
  // 脚底：柔和阴影 + 主题光环（BOSS 用红纹）
  if (typeof P58 !== 'undefined') {
    TBB.safeFx(function () {
      P58.shadow(ctx, mx, my + 24, pvp ? 215 : 255, pvp ? 46 : 54, 0.92);
      P58.aura(ctx, mx, my + 24, pvp ? 200 : 238, pvp ? 42 : 52, (mon.tier || 0) >= 2 ? '255,110,80' : themeRune, t, {});
    });
  } else {
    ctx.save();
    const msh = ctx.createRadialGradient(mx, my + 24, 10, mx, my + 24, pvp ? 210 : 250);
    msh.addColorStop(0, 'rgba(0,0,0,.62)'); msh.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = msh;
    ctx.beginPath(); ctx.ellipse(mx, my + 24, pvp ? 200 : 245, pvp ? 42 : 50, 0, 0, 7); ctx.fill();
    ctx.restore();
  }
  ctx.save();
  if (dying) { ctx.globalAlpha = 1 - deathK; ctx.translate(mx, my); ctx.scale(1 + deathK * 0.06, 1 - deathK * 0.12); ctx.translate(-mx, -my); }
  if (pvp) {
    // p48：对手用服务端下发的实际角色，面向左（朝向我方）
    const opMm = (b.members || []).find(function (x) { return !TBB.isMe(x.pid); }) || {};
    const oh = TBB.artHero(mon.hero || opMm.hero, opMm.pid);
    try { Art.drawHeroFigure(ctx, Art.heroCutoutKey(oh), mx + lunge, my, msize, t, { hero: oh, dir: 'left', state: 'idle' }); } catch (e) {}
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
  /* p62：怪物身上的负面状态动画（斩痕 / 中毒 / 灼烧 / 麻痹 / 冰冻） */
  if (typeof P62 !== 'undefined') {
    const mlist = Array.isArray(mon.buffs) ? mon.buffs : [];
    TBB.safeFx(function () {
      P62.statuses(ctx, { x: mx + lunge, y: my + 24, w: msize * 0.44, h: msize, t: t, list: P62.mergeStatus(mlist, 'mon') });
    });
  }
  // 死亡溶解 + 余烬
  if (dying && deathK < 1) {
    if (typeof P58 !== 'undefined') {
      P58.embers(ctx, mx, my - 40, msize * 0.42, msize * 0.62, deathK, themeRune);
    }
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
  // 目标环：柔和灵纹 + 四角指示（p58 去掉硬边虚线圈）
  if (TBB.target) {
    if (typeof P58 !== 'undefined') {
      P58.aura(ctx, mx, my + 26, 240, 54, '255,205,120', t, {});
      const pulse = 1 + Math.sin(t * 4) * 0.035;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,205,120,.55)';
      ctx.lineWidth = 4;
      for (let i = 0; i < 4; i++) {
        const a = i * Math.PI / 2 + Math.PI / 4;
        const sx2 = mx + Math.cos(a) * 250 * pulse;
        const sy2 = my + 26 + Math.sin(a) * 58 * pulse;
        ctx.beginPath(); ctx.arc(sx2, sy2, 9, a - 0.5, a + 0.5); ctx.stroke();
      }
      ctx.restore();
    } else {
      ctx.save();
      const pulse = 1 + Math.sin(t * 4) * 0.04;
      ctx.strokeStyle = 'rgba(255,205,120,.75)'; ctx.lineWidth = 4;
      ctx.setLineDash([18, 14]); ctx.lineDashOffset = -t * 40;
      ctx.beginPath(); ctx.ellipse(mx, my + 28, 250 * pulse, 58 * pulse, 0, 0, 7); ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
  }
  }
  /* p80：团队战目标环画在选中的敌方成员脚下 */
  if (tbDraw && TBB.targetPid) {
    const tmm = (b.foes || []).find(function (x) { return x.pid === TBB.targetPid; });
    if (tmm) {
      const tp = TBB.teamSlotPos(tmm);
      const pulse = 1 + Math.sin(t * 4) * 0.04;
      if (typeof P58 !== 'undefined') {
        P58.aura(ctx, tp.x, tp.y + 18, tp.size * 0.42, tp.size * 0.1, '255,205,120', t, {});
      }
      ctx.save();
      ctx.strokeStyle = 'rgba(255,205,120,.72)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.ellipse(tp.x, tp.y + 20, tp.size * 0.36 * pulse, tp.size * 0.085 * pulse, 0, 0, 7);
      ctx.stroke();
      ctx.restore();
    }
  }
  /* p58：攻击演出（队列驱动）
     近战：突进 + 刀光弧；远程：弹道 + 拖尾；技能：蓄力 + 光束；
     命中：闪白 + 火花 + 冲击环。全部只读队列进度，不等待服务端。 */
  if (typeof P62 !== 'undefined' && cur && (cur.style === 'melee' || cur.style === 'ranged')) {
    /* p62：普攻轨迹按武器类型（剑 / 枪 / 弓 / 法杖）区分；怪物出手用爪击风格 */
    const fx = cur.fx;
    const byMember = !!(fx.by && lay[fx.by]);
    const bySide = byMember && tbDraw && (b.members || []).some(function (q) { return q.pid === fx.by && Number(q.side) === 1; }) ? -1 : 1;
    const atk = byMember
      ? { x: lay[fx.by].x + bySide * 130, y: lay[fx.by].y - 210 }
      : { x: mx - 140, y: my - 240 };
    const tgt = TBB.targetPos(fx);
    let prof;
    if (byMember) {
      const am = (b.members || []).find(function (q) { return q.pid === fx.by; });
      const ah = TBB.artHero(am && am.hero, fx.by);
      prof = TBB.isMe(fx.by) ? P62.profile({ heroId: ah }) : P62.memberProfile(fx.by, ah);
    } else {
      prof = {
        rarity: (mon.tier || 0) >= 2 ? 3 : 1, enh: 0, setMax: 0, count: 0,
        wcat: 'sword', wcatName: '爪', rgb: '255,120,90', color: '#ff7a5a', glow: 0.55, weaponName: ''
      };
    }
    P62.attack(ctx, {
      from: atk, to: tgt, k: curK, crit: !!fx.crit, p: prof,
      dir: byMember ? bySide : -1, scale: byMember ? 220 : 240, t: t
    });
  } else if (typeof P58 !== 'undefined' && cur) {
    const fx = cur.fx;
    const byMember = !!(fx.by && lay[fx.by]);
    const bySide = byMember && tbDraw && (b.members || []).some(function (q) { return q.pid === fx.by && Number(q.side) === 1; }) ? -1 : 1;
    const atk = byMember
      ? { x: lay[fx.by].x + bySide * 130, y: lay[fx.by].y - 210 }
      : { x: mx - 140, y: my - 240 };
    const tgt = TBB.targetPos(fx);
    let rgb = '255,130,90';
    if (byMember) {
      const am = (b.members || []).find(function (q) { return q.pid === fx.by; });
      const ah = TBB.artHero(am && am.hero, fx.by);
      rgb = (typeof ART_HERO_FX !== 'undefined' && ART_HERO_FX[ah]) ? ART_HERO_FX[ah].color : '255,200,140';
    }
    if (cur.style === 'melee') {
      const k = clamp((curK - 0.24) / 0.46, 0, 1);
      if (k > 0 && k < 1) P58.slashArc(ctx, tgt.x, tgt.y, 150, k, rgb, !!fx.crit, byMember ? bySide : -1);
      if (curK > 0.34) P58.hitBurst(ctx, tgt.x, tgt.y, 120, clamp((curK - 0.34) / 0.5, 0, 1), rgb, !!fx.crit);
    } else if (cur.style === 'ranged') {
      const k = clamp(curK / 0.78, 0, 1);
      if (k > 0.02) {
        const p = P58.proj({ x0: atk.x, y0: atk.y, x1: tgt.x, y1: tgt.y, dur: 1, arc: 60, rgb: rgb, kind: byMember ? 'fire' : 'fire' });
        p.x = p.x0 + (p.x1 - p.x0) * k;
        p.y = p.y0 + (p.y1 - p.y0) * k - Math.sin(k * Math.PI) * 60;
        for (let i = 1; i <= 7; i++) {
          const kk = Math.max(0, k - i * 0.045);
          p.trail.push({ x: p.x0 + (p.x1 - p.x0) * kk, y: p.y0 + (p.y1 - p.y0) * kk - Math.sin(kk * Math.PI) * 60 });
        }
        P58.drawProj(ctx, p);
      }
      if (curK > 0.7) P58.hitBurst(ctx, tgt.x, tgt.y, 110, clamp((curK - 0.7) / 0.3, 0, 1), rgb, !!fx.crit);
    } else if (cur.style === 'skill') {
      if (curK < 0.6) P58.charge(ctx, atk.x, atk.y, 130, curK / 0.6, rgb);
      else {
        const k = clamp((curK - 0.55) / 0.45, 0, 1);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(' + rgb + ',' + (0.8 * (1 - k * 0.4)) + ')';
        ctx.lineWidth = 26 * (1 - k * 0.6);
        ctx.beginPath();
        ctx.moveTo(atk.x, atk.y);
        ctx.quadraticCurveTo((atk.x + tgt.x) / 2, Math.min(atk.y, tgt.y) - 90, tgt.x, tgt.y);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255,255,255,' + (0.7 * (1 - k)) + ')';
        ctx.lineWidth = 8 * (1 - k);
        ctx.stroke();
        ctx.restore();
        P58.hitBurst(ctx, tgt.x, tgt.y, 150, k, rgb, !!fx.crit);
      }
    } else if (fx.kind === 'dot' || fx.kind === 'poison') {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = (1 - curK) * 0.7;
      ctx.fillStyle = 'rgba(181,140,255,.9)';
      for (let i = 0; i < 6; i++) {
        const a2 = i * 1.1 + curK * 3;
        ctx.beginPath(); ctx.arc(tgt.x + Math.cos(a2) * 60, tgt.y + Math.sin(a2) * 40, 5, 0, 7); ctx.fill();
      }
      ctx.restore();
    } else if (fx.kind === 'heal' || fx.kind === 'revive') {
      P58.charge(ctx, tgt.x, tgt.y, 80, 1 - curK, '130,255,180');
    } else if (fx.kind === 'dodge') {
      P58.charge(ctx, tgt.x, tgt.y, 90, 1 - curK, '160,215,255');
    } else if (fx.kind === 'buff' || fx.kind === 'guard') {
      P58.aura(ctx, tgt.x, tgt.y + 60, 90, 26, '255,210,120', t, { k: 1 - curK });
    }
  }
  if (typeof P62 !== 'undefined') P62.drawPulses(ctx);
  if (typeof P58 !== 'undefined') P58.drawParticles(ctx, TBB.fxParticles);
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
