/* p71：每日任务 / 活跃度面板 + 举报与屏蔽入口（客户端只发意图，结算以服务端为准）
   - 大厅入口由 mp.js 注册一行按钮；本文件负责 960 弹窗、进度、领取与提示
   - × / ESC / 点遮罩三条关闭路径共用同一个 close
   - 举报入口：资料卡「举报」按钮（覆盖 Social.openReport）+ 聊天消息右键 / 长按
   - 字号沿用 p60 规范：正文 30，标题 40–48 */
var P71 = {};

P71.daily = { open: false, state: null, pending: {} };
P71.report = { open: false, pending: false, pid: '', name: '', quote: '' };
P71.mute = { muted: false, minutes: 0, notified: false };
P71.cats = [
  { id: 'abuse', name: '辱 骂', tip: '人身攻击 / 脏话' },
  { id: 'ads', name: '广 告', tip: '刷屏 / 拉人 / 买卖' },
  { id: 'cheat', name: '作 弊', tip: '外挂 / 漏洞 / 脚本' },
  { id: 'other', name: '其 他', tip: '挂机 / 骚扰等' }
];
P71._escDaily = null;
P71._escReport = null;
P71._escActions = null;

P71.esc = function (v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
};
P71.rewardText = function (r) {
  r = r || {};
  const parts = [];
  if (r.gold) parts.push('金币 ' + r.gold);
  if (r.diamond) parts.push('钻石 ' + r.diamond);
  return parts.join(' · ') || '无奖励';
};

/* ---------- 每日任务面板 ---------- */
P71.openDaily = function () {
  if (typeof MP === 'undefined' || !MP.pid) { toast('请先进入联机大厅', '#ffb08a'); return; }
  P71.daily.open = true;
  Net.send({ t: 'dailyState' });
  P71.renderDaily();
};
P71.closeDaily = function () {
  P71.daily.open = false;
  const n = document.querySelector('.p71-daily-mask');
  if (n) n.remove();
  if (P71._escDaily) { Screens.removeEsc(P71._escDaily); P71._escDaily = null; }
};
P71.updateBadge = function () {
  const el = document.getElementById('mpDailyBadge');
  if (!el) return;
  const st = P71.daily.state;
  const n = st ? (st.claimable || 0) : 0;
  el.style.display = n > 0 ? 'inline-block' : 'none';
  el.textContent = n > 99 ? '99+' : String(n);
};
P71.taskRow = function (t) {
  const pct = Math.max(0, Math.min(100, (t.progress || 0) / Math.max(1, t.goal) * 100));
  const key = 'task:' + t.id;
  const busy = !!P71.daily.pending[key];
  const can = t.done && !t.claimed && !busy;
  const btn = t.claimed ? '<span class="p71-done">已 领 取</span>'
    : '<button class="btn sm gold p71-claim" data-task="' + P71.esc(t.id) + '"' + (can ? '' : ' disabled') + '>' +
      (busy ? '领取中…' : (t.done ? '领 取' : '未达成')) + '</button>';
  return '<div class="p71-task' + (t.claimed ? ' claimed' : (t.done ? ' done' : '')) + '">' +
    '<div class="p71-task-id"><b>' + P71.esc(t.name) + '</b><span>' + P71.esc(t.desc) + '</span></div>' +
    '<div class="p71-bar"><i style="width:' + pct.toFixed(1) + '%"></i><em>' + (t.progress || 0) + ' / ' + t.goal + '</em></div>' +
    '<div class="p71-reward"><span>+' + (t.points || 0) + ' 活跃</span><em>' + P71.esc(P71.rewardText(t.reward)) + '</em></div>' +
    btn +
  '</div>';
};
P71.tierCard = function (t) {
  const busy = !!P71.daily.pending['tier:' + t.id];
  const btn = t.claimed ? '<span class="p71-done">已 领 取</span>'
    : '<button class="btn sm ' + (t.canClaim ? 'gold' : 'ghost') + ' p71-claim" data-tier="' + t.id + '"' +
      (t.canClaim && !busy ? '' : ' disabled') + '>' +
      (busy ? '领取中…' : (t.canClaim ? '领 取' : (t.reached ? '已领取' : t.need + ' 活跃'))) + '</button>';
  return '<div class="p71-tier' + (t.claimed ? ' claimed' : (t.reached ? ' reached' : '')) + '">' +
    '<div class="p71-chest">匣</div>' +
    '<b>' + t.need + ' 活跃</b>' +
    '<span>' + P71.esc(P71.rewardText(t.reward)) + '</span>' +
    btn +
  '</div>';
};
P71.renderDaily = function () {
  if (!P71.daily.open) return;
  const old = document.querySelector('.p71-daily-mask');
  if (old) old.remove();
  const st = P71.daily.state;
  let body = '<div class="p71-loading">正在同步任务进度…</div>';
  if (st) {
    const doneCount = (st.tasks || []).filter(function (t) { return t.done; }).length;
    const act = st.activity || { points: 0, max: 0, tiers: [] };
    const pct = Math.max(0, Math.min(100, (act.points || 0) / Math.max(1, act.max || 1) * 100));
    body =
      '<div class="p71-sec"><span>今 日 任 务</span><em>已完成 ' + doneCount + ' / ' + (st.tasks || []).length + '</em></div>' +
      '<div class="p71-tasks">' + (st.tasks || []).map(P71.taskRow).join('') + '</div>' +
      '<div class="p71-sec"><span>活 跃 度 宝 箱</span><em>今日活跃度 ' + (act.points || 0) + ' / ' + (act.max || 0) + '</em></div>' +
      '<div class="p71-abar"><i style="width:' + pct.toFixed(1) + '%"></i></div>' +
      '<div class="p71-tiers">' + (act.tiers || []).map(P71.tierCard).join('') + '</div>';
  }
  const mask = el('div', 'modal-mask p71-daily-mask');
  mask.innerHTML =
    '<div class="panel modal p71-daily">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<button class="modal-x" id="p71DailyX">×</button>' +
      '<div class="p71-head"><b>每 日 任 务</b>' +
        '<span class="p71-sub">服务器时区每日 00:00 重置 · 奖励由服务端结算 · 每项每日限领一次</span></div>' +
      '<div class="p71-body">' + body + '</div>' +
      '<div class="p71-foot"><span>击杀、通关、竞技、组队自动累计，断线重连不清零</span>' +
        '<button class="btn sm ghost" id="p71DailyClose">关 闭</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) P71.closeDaily(); };
  mask.querySelector('#p71DailyX').onclick = function () { Audio2.click(); P71.closeDaily(); };
  mask.querySelector('#p71DailyClose').onclick = function () { Audio2.click(); P71.closeDaily(); };
  mask.querySelectorAll('.p71-claim').forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      Audio2.click();
      if (b.dataset.task) P71.claimTask(b.dataset.task);
      else if (b.dataset.tier) P71.claimTier(parseInt(b.dataset.tier, 10));
    };
  });
  if (P71._escDaily) Screens.removeEsc(P71._escDaily);
  P71._escDaily = Screens.pushEsc(function () { P71.closeDaily(); return true; });
  P71.updateBadge();
};
P71.claimTask = function (id) {
  const key = 'task:' + id;
  if (P71.daily.pending[key]) return;
  P71.daily.pending[key] = 1;
  P71.renderDaily();
  Net.send({ t: 'dailyClaimTask', id: id });
};
P71.claimTier = function (tier) {
  const key = 'tier:' + tier;
  if (P71.daily.pending[key]) return;
  P71.daily.pending[key] = 1;
  P71.renderDaily();
  Net.send({ t: 'dailyClaimTier', tier: tier });
};
P71.onDailyState = function (m) {
  if (!m || !m.tasks) return;
  P71.daily.state = m;
  P71.updateBadge();
  if (P71.daily.open) P71.renderDaily();
};
P71.onDailyAck = function (m) {
  if (!m) return;
  if (m.op === 'task') delete P71.daily.pending['task:' + m.taskId];
  if (m.op === 'tier') delete P71.daily.pending['tier:' + m.tier];
  if (m.state) P71.daily.state = m.state;
  if (m.ok) {
    const got = [];
    if (m.gold) got.push('金币 +' + m.gold);
    if (m.diamond) got.push('钻石 +' + m.diamond);
    toast('领取成功' + (got.length ? ' · ' + got.join(' · ') : ''), '#7fe0b0');
  } else {
    const map = {
      ALREADY: '该奖励今日已领取',
      RATE: '操作太快，请稍后再试',
      NOT_DONE: '任务尚未完成',
      LOCKED: '活跃度不足，无法领取该档',
      BAD_TASK: '任务不存在',
      BAD_TIER: '活跃度档位不存在'
    };
    toast(map[m.code] || '领取失败，请稍后再试', '#ffb08a');
  }
  P71.updateBadge();
  if (P71.daily.open) P71.renderDaily();
};

/* ---------- 举报 ---------- */
P71.openReport = function (pid, name, quote) {
  if (!pid) return;
  P71.report.open = true;
  P71.report.pending = false;
  P71.report.pid = String(pid);
  P71.report.name = name || '玩家';
  P71.report.quote = quote || '';
  P71.report.cat = P71.report.cat || 'abuse';
  P71.renderReport();
};
P71.closeReport = function () {
  P71.report.open = false;
  const n = document.querySelector('.p71-report-mask');
  if (n) n.remove();
  if (P71._escReport) { Screens.removeEsc(P71._escReport); P71._escReport = null; }
};
P71.renderReport = function () {
  if (!P71.report.open) return;
  const old = document.querySelector('.p71-report-mask');
  if (old) old.remove();
  const cats = P71.cats.map(function (c) {
    return '<button class="p71-cat' + (P71.report.cat === c.id ? ' on' : '') + '" data-cat="' + c.id + '">' +
      '<b>' + c.name + '</b><span>' + c.tip + '</span></button>';
  }).join('');
  const quote = P71.report.quote
    ? '<div class="p71-quote"><i>被举报消息</i><span>' + P71.esc(P71.report.quote) + '</span></div>'
    : '';
  const mask = el('div', 'modal-mask p71-report-mask');
  mask.innerHTML =
    '<div class="panel modal p71-report">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<button class="modal-x" id="p71ReportX">×</button>' +
      '<div class="p71-head"><b>举 报</b><span class="p71-sub">对象：' + P71.esc(P71.report.name) + ' · 请选择举报分类</span></div>' +
      '<div class="p71-cats">' + cats + '</div>' +
      quote +
      '<textarea class="p71-note" id="p71Note" maxlength="120" placeholder="补充说明（可选，最多 120 字）">' + P71.esc(P71.report.note || '') + '</textarea>' +
      '<div class="p71-evnote">提交后服务端会自动附带最近 20 条相关聊天作为证据，仅管理员可见。</div>' +
      '<div class="mfoot"><button class="btn ghost" id="p71ReportCancel">取 消</button>' +
        '<button class="btn gold" id="p71ReportSend">提 交 举 报</button></div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) P71.closeReport(); };
  mask.querySelector('#p71ReportX').onclick = function () { Audio2.click(); P71.closeReport(); };
  mask.querySelector('#p71ReportCancel').onclick = function () { Audio2.click(); P71.closeReport(); };
  mask.querySelectorAll('.p71-cat').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      const noteEl = document.getElementById('p71Note');
      if (noteEl) P71.report.note = String(noteEl.value || '').slice(0, 120);
      P71.report.cat = b.dataset.cat;
      P71.renderReport();
      const note = document.getElementById('p71Note');
      if (note) { note.value = P71.report.note || ''; try { note.focus(); } catch (e) {} }
    };
  });
  mask.querySelector('#p71ReportSend').onclick = function () {
    if (P71.report.pending) return;
    Audio2.click();
    const noteEl = mask.querySelector('#p71Note');
    P71.report.note = noteEl ? String(noteEl.value || '').slice(0, 120) : '';
    P71.report.pending = true;
    const btn = mask.querySelector('#p71ReportSend');
    if (btn) { btn.disabled = true; btn.textContent = '提 交 中…'; }
    Net.send({ t: 'reportSend', pid: P71.report.pid, cat: P71.report.cat, note: P71.report.note, quote: P71.report.quote });
  };
  if (P71._escReport) Screens.removeEsc(P71._escReport);
  P71._escReport = Screens.pushEsc(function () { P71.closeReport(); return true; });
};
P71.onReportAck = function (m) {
  if (!m) return;
  P71.report.pending = false;
  if (m.ok) {
    P71.closeReport();
    toast('已收到举报，感谢你的反馈', '#7fe0b0');
    return;
  }
  const map = {
    RATE: '举报太频繁，请稍后再试',
    DUP: '已收到你对这位玩家的举报，请等待处理',
    LIMIT: '今日举报次数已达上限',
    BAD_TARGET: '举报对象无效',
    NO_LOGIN: '请先登录'
  };
  toast(map[m.code] || '举报提交失败，请稍后再试', '#ffb08a');
  const btn = document.querySelector('.p71-report-mask #p71ReportSend');
  if (btn) { btn.disabled = false; btn.textContent = '提 交 举 报'; }
};

/* ---------- 聊天消息操作（右键 / 长按） ---------- */
P71.msgRow = function (node) {
  let n = node;
  while (n && n !== document) {
    if (n.classList && n.classList.contains('sc-msg')) return n;
    n = n.parentNode;
  }
  return null;
};
P71.openMsgActions = function (row) {
  if (!row || !row.dataset || !row.dataset.pid) return;
  const pid = String(row.dataset.pid);
  if (typeof MP !== 'undefined' && pid === String(MP.pid)) return;
  const name = row.dataset.name || '玩家';
  const textEl = row.querySelector('.sc-msg-t');
  const quote = textEl ? String(textEl.textContent || '') : '';
  const blocked = (typeof Social !== 'undefined' && Social.blocked && Social.blocked.has(pid));
  const mask = el('div', 'modal-mask p71-actions-mask');
  mask.innerHTML =
    '<div class="panel modal p71-actions">' +
      '<div class="p71-head"><b>' + P71.esc(name) + '</b><span class="p71-sub">选择要对该玩家执行的操作</span></div>' +
      '<div class="p71-qmini">' + P71.esc(quote.slice(0, 40)) + (quote.length > 40 ? '…' : '') + '</div>' +
      '<div class="p71-action-list">' +
        '<button class="btn ghost" id="p71ActReport">举 报 该 玩 家</button>' +
        '<button class="btn ghost" id="p71ActBlock">' + (blocked ? '取 消 屏 蔽' : '屏 蔽 该 玩 家') + '</button>' +
        '<button class="btn gold" id="p71ActCancel">取 消</button>' +
      '</div>' +
    '</div>';
  (document.getElementById('ui') || document.body).appendChild(mask);
  const close = function () {
    mask.remove();
    if (P71._escActions) { Screens.removeEsc(P71._escActions); P71._escActions = null; }
  };
  mask.onclick = function (e) { if (e.target === mask) close(); };
  mask.querySelector('#p71ActCancel').onclick = function () { Audio2.click(); close(); };
  mask.querySelector('#p71ActReport').onclick = function () {
    Audio2.click();
    close();
    P71.openReport(pid, name, quote);
  };
  mask.querySelector('#p71ActBlock').onclick = function () {
    Audio2.click();
    Net.send({ t: 'blockSet', pid: pid, on: !blocked });
    close();
  };
  if (P71._escActions) Screens.removeEsc(P71._escActions);
  P71._escActions = Screens.pushEsc(function () { close(); return true; });
};
P71.bindChatMenu = function () {
  document.addEventListener('contextmenu', function (e) {
    const row = P71.msgRow(e.target);
    if (!row) return;
    if (typeof Social === 'undefined' || !Social.chatNode || !Social.chatNode.contains(row)) return;
    e.preventDefault();
    P71.openMsgActions(row);
  });
  let timer = 0;
  let startRow = null;
  let startX = 0, startY = 0;
  document.addEventListener('touchstart', function (e) {
    const row = P71.msgRow(e.target);
    if (!row) return;
    if (typeof Social === 'undefined' || !Social.chatNode || !Social.chatNode.contains(row)) return;
    const t = e.touches && e.touches[0];
    if (!t) return;
    startRow = row; startX = t.clientX; startY = t.clientY;
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      timer = 0;
      if (startRow) P71.openMsgActions(startRow);
      startRow = null;
    }, 520);
  }, { passive: true });
  const cancel = function (e) {
    if (!timer) return;
    const t = e && e.touches && e.touches[0];
    if (t && (Math.abs(t.clientX - startX) > 12 || Math.abs(t.clientY - startY) > 12)) {
      clearTimeout(timer); timer = 0; startRow = null;
    }
  };
  document.addEventListener('touchmove', cancel, { passive: true });
  document.addEventListener('touchend', function () {
    if (timer) { clearTimeout(timer); timer = 0; }
    startRow = null;
  }, { passive: true });
};

/* ---------- 服务端推送 ---------- */
Net.on('dailyState', function (m) { P71.onDailyState(m); });
Net.on('dailyAck', function (m) { P71.onDailyAck(m); });
Net.on('reportAck', function (m) { P71.onReportAck(m); });
Net.on('moderationState', function (m) {
  if (!m) return;
  P71.mute.muted = !!m.muted;
  P71.mute.minutes = m.minutes || 0;
  if (m.muted && !P71.mute.notified) {
    P71.mute.notified = true;
    toast('因举报被临时限制世界频道与交易，剩余 ' + (m.minutes || 1) + ' 分钟', '#ffb08a');
  }
  if (!m.muted) P71.mute.notified = false;
});
/* 与屏蔽一致的双向拦截由服务端负责；被限制时的 chatErr / tradeErr 由既有处理器统一提示 */
/* 资料卡举报按钮改走 p71 面板（分类 + 补充说明 + 证据） */
if (typeof Social !== 'undefined') {
  Social.openReport = function (pid, name) { P71.openReport(pid, name, ''); };
}
P71.bindChatMenu();

if (typeof window !== 'undefined') window.P71 = P71;
