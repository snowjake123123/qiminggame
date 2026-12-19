/* p59：体验打磨（P0/P1 + 回归修复），只改表现与交互，不动战斗/经济数值
   - 字号与触控基线：样式见 css/style.css 末尾 p59 段
   - 聊天浮层并入 1080×1920 舞台，随舞台缩放
   - ESC 栈拆成「常驻」与「面板」两层：clearUI 只清面板，聊天/资料卡不再被抹掉
   - 邮箱/竞技场/排行榜/地图面板/聊天统一走同一套关闭函数
   - Toast 避让标题与怪物血条；引导卡按场景换位并避让弹窗
   - 回合制行动区 3×2 栅格；大厅楼层滚动提示 */
const P59 = { version: '20261219p59', chatEsc: null, arenaEsc: null, rankEsc: null, switchEsc: null };

/* ---------- ESC：常驻处理器跨界面保留 ---------- */
Screens.escKeep = [];
Screens.pushEscKeep = function (fn) {
  if (typeof fn !== 'function') return null;
  fn.__keep = 1;
  Screens.escStack.push(fn);
  return fn;
};
const p59ClearUI = Screens.clearUI;
Screens.clearUI = function () {
  const keep = (Screens.escStack || []).filter(function (f) { return f && f.__keep; });
  p59ClearUI.apply(Screens, arguments);
  Screens.escStack = keep;
};

/* ---------- 聊天：挂进舞台 + 关闭时清干净遮罩 ---------- */
const p59CloseChat = Social.closeChat;
Social.closeChat = function () {
  /* 回归修复：聊天遮罩曾经 z-index 3000 残留，挡住整个顶栏；关闭一律从 DOM 里移除 */
  document.querySelectorAll('.sc-chat-mask').forEach(function (n) {
    n.style.pointerEvents = 'none';
    n.remove();
  });
  p59CloseChat.apply(Social, arguments);
  if (P59.chatEsc) { Screens.removeEsc(P59.chatEsc); P59.chatEsc = null; }
};
const p59OpenChat = Social.openChat;
Social.openChat = function () {
  p59OpenChat.apply(Social, arguments);
  /* 回归修复：每次打开重新注册，避免面板重建后 ESC 处理器已被清空 */
  if (P59.chatEsc) Screens.removeEsc(P59.chatEsc);
  P59.chatEsc = Screens.pushEsc(function () {
    if (!Social.chat.open) return false;
    Social.closeChat();
    return true;
  });
};
/* 兜底常驻：即使面板状态被外部清掉，ESC 也能把残留遮罩收走 */
Screens.pushEscKeep(function () {
  if (Social.chat.open || document.querySelector('.sc-chat-mask')) {
    Social.closeChat();
    return true;
  }
  return false;
});
/* p59 加固：聊天是最高层模态，ESC 一律先关它，避免其它层级的 ESC 处理器抢到按键 */
const p59EscClose = Screens.escClose;
Screens.escClose = function () {
  if (document.querySelector('.sc-chat-mask')) {
    try { Social.closeChat(); } catch (e) {}
    return true;
  }
  return p59EscClose.apply(Screens, arguments);
};

/* ---------- 竞技场 / 排行榜 / 地图面板：补 ESC ---------- */
const p59RenderArena = MP.renderArena;
MP.renderArena = function (d) {
  p59RenderArena.apply(MP, arguments);
  if (!MP.arena.open) return;
  if (P59.arenaEsc) Screens.removeEsc(P59.arenaEsc);
  P59.arenaEsc = Screens.pushEsc(function () { MP.closeArena(); return true; });
};
const p59CloseArena = MP.closeArena;
MP.closeArena = function () {
  if (P59.arenaEsc) { Screens.removeEsc(P59.arenaEsc); P59.arenaEsc = null; }
  p59CloseArena.apply(MP, arguments);
};
const p59RenderRank = MP.renderRank;
MP.renderRank = function () {
  p59RenderRank.apply(MP, arguments);
  if (!MP.rank.open) return;
  if (P59.rankEsc) Screens.removeEsc(P59.rankEsc);
  P59.rankEsc = Screens.pushEsc(function () { MP.closeRank(); return true; });
};
const p59CloseRank = MP.closeRank;
MP.closeRank = function () {
  if (P59.rankEsc) { Screens.removeEsc(P59.rankEsc); P59.rankEsc = null; }
  p59CloseRank.apply(MP, arguments);
};
const p59OpenSwitch = MP.openFloorSwitch;
MP.openFloorSwitch = function () {
  p59OpenSwitch.apply(MP, arguments);
  const node = document.querySelector('.mp-switch');
  if (!node) return;
  if (P59.switchEsc) Screens.removeEsc(P59.switchEsc);
  P59.switchEsc = Screens.pushEsc(function () {
    const n = document.querySelector('.mp-switch');
    if (!n) return false;
    hideLayer(n);
    return true;
  });
};

/* ---------- Toast：避开标题 Logo 与回合制怪物血条 ---------- */
const p59Toast = toast;
window.toast = function (msg, color) {
  const box = document.getElementById('toasts');
  if (box) {
    const battle = !!((typeof BattleScreen !== 'undefined' && BattleScreen.active) ||
      (typeof TBB !== 'undefined' && TBB.active));
    box.classList.toggle('in-battle', battle);
    /* 同屏最多两条，超出直接丢掉最早的一条，避免糊住战斗画面 */
    while (box.children.length > 1) box.removeChild(box.firstChild);
  }
  return p59Toast(msg, color);
};

/* ---------- 新手引导：按场景换位，弹窗打开时自动让位 ---------- */
const p59GuideShow = Guide.show;
Guide.show = function (k, st) {
  p59GuideShow.call(Guide, k, st);
  const box = Guide.box;
  if (!box) return;
  const inBattle = !!((typeof TBB !== 'undefined' && TBB.active) ||
    (typeof BattleScreen !== 'undefined' && BattleScreen.active));
  const inLobby = !!document.querySelector('.mp-lobby, .mp-hall');
  box.classList.add(inBattle ? 'p59-guide-battle' : inLobby ? 'p59-guide-lobby' : 'p59-guide-map');
  /* 联机楼层右侧有队伍抽屉：引导卡收窄靠左，避免压住 HUD；大厅给楼层列表预留底部空间 */
  if (!inBattle && !inLobby && typeof MP !== 'undefined' && MP.active) box.classList.add('p59-guide-narrow');
  if (inLobby) {
    const hall = document.querySelector('.mp-lobby');
    if (hall) hall.classList.add('p59-guide-open');
  }
  /* 卡片本体可点，周围一律不拦截下层操作 */
  box.style.pointerEvents = 'none';
  box.querySelectorAll('button').forEach(function (b) { b.style.pointerEvents = 'auto'; });
  clearInterval(P59.guideGuard);
  P59.guideGuard = setInterval(function () {
    if (!Guide.box) { clearInterval(P59.guideGuard); return; }
    /* 联机队伍 HUD 可能比引导卡晚挂上：每拍复核一次，有 HUD 就收窄靠左 */
    const hud = document.querySelector('.mp-hud');
    if (hud) Guide.box.classList.add('p59-guide-narrow');
    else Guide.box.classList.remove('p59-guide-narrow');
    if (document.querySelector('.modal-mask,.mp-tm-layer,.mp-switch,.sheet,.comic-mask,.dlg-mask,.sc-card')) {
      Guide.clear();
      clearInterval(P59.guideGuard);
    }
  }, 600);
};

/* ---------- 回合制行动区：3×2 栅格（未装配的战技槽合并成一格） ---------- */
const p59TbRender = TBB.render;
TBB.render = function (b) {
  p59TbRender.call(TBB, b);
  const root = TBB.root;
  if (!root || !root.isConnected) return;
  const acts = root.querySelector('.tbx-actions');
  if (!acts) return;
  const slots = [].slice.call(root.querySelectorAll('.tbx-act.skill'));
  const empty = slots.map(function (s) {
    const t = (s.querySelector('.sk') || {}).textContent || '';
    return t === '未装配';
  });
  /* 第三个战技槽默认收起；前两槽都空时合并成一枚「战技空位」占两列，保持 3×2 */
  if (empty[2] !== false) slots[2].style.display = 'none';
  if (empty[0] && empty[1]) {
    slots[1].style.display = 'none';
    slots[0].style.display = '';
    slots[0].style.gridColumn = 'span 2';
    slots[0].querySelector('.sk').textContent = '战 技 空 位';
    slots[0].querySelector('.cd').textContent = '去「战技」装配';
  } else {
    slots[0].style.gridColumn = '';
  }
  acts.classList.toggle('p59-grid3', true);
};

/* 引导卡收起时清掉大厅预留空间 */
const p59GuideClear = Guide.clear;
Guide.clear = function () {
  document.querySelectorAll('.mp-lobby.p59-guide-open').forEach(function (n) {
    n.classList.remove('p59-guide-open');
  });
  p59GuideClear.apply(Guide, arguments);
};

/* ---------- 大厅：楼层列表滚动提示 + 当前层滚到可见 ---------- */
const p59RenderHall = MP.renderHall;
MP.renderHall = function () {
  p59RenderHall.apply(MP, arguments);
  const floors = document.querySelector('#mpFloors');
  if (!floors) return;
  if (!floors.parentNode.querySelector('.mp-scroll-hint')) {
    const hint = el('div', 'mp-scroll-hint', '↕ 上下滚动查看全部 99 层');
    floors.parentNode.insertBefore(hint, floors.nextSibling);
  }
  const cur = floors.querySelector('.mp-floor.cur') || floors.querySelector('.mp-floor.rec');
  if (cur && cur.scrollIntoView) {
    try { cur.scrollIntoView({ block: 'center' }); } catch (e) { }
  }
};
Net.on('hallState', function () {
  /* 大厅数据刷新后补一次滚动位置（该消息也可能在其它界面触发，找不到容器就跳过） */
  const floors = document.querySelector('#mpFloors');
  if (!floors) return;
  const cur = floors.querySelector('.mp-floor.cur') || floors.querySelector('.mp-floor.rec');
  if (cur && cur.scrollIntoView) { try { cur.scrollIntoView({ block: 'center' }); } catch (e) { } }
});

/* ---------- 移动端：390×844 不再留黑边（背景延展，舞台仍按 9:16 居中） ---------- */
(function () {
  try {
    const vw = window.innerWidth, vh = window.innerHeight;
    if (Math.abs(vw / vh - 1080 / 1920) > 0.02) document.body.classList.add('p59-wide-bg');
  } catch (e) { }
})();
