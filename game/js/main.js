/* 启动 / 适配 / 全局输入 */
/* p92：P72 从“每次 DOM 变动全树重扫”改为“按新增子树批量增量处理”：
   - MutationObserver 只收集 addedNodes，rAF 合并、去重后分批处理，避免 10Hz 快照把整棵舞台反复扫一遍
   - 先用 getClientRects 判断不可见节点（折叠 HUD / display:none），不再为它们取 getComputedStyle
   - 已抬升且字号档位未变的节点直接跳过
   - 缩放变化（resize / 手机键盘）仍走原来的全量 revert + 重新抬升，p84/p86 的回落行为不变 */
const P72 = {
  minVisual: 12.2, raf: 0, obs: null, fixing: false, min: 0,
  queue: [], queued: null, chunkRaf: 0,
  stats: { full: 0, incremental: 0, nodes: 0, gcs: 0, skipped: 0, lifted: 0 }
};
window.P72 = P72;
P72.hasOwnText = function (e) {
  for (const n of e.childNodes) if (n.nodeType === 3 && n.nodeValue.trim()) return true;
  return false;
};
P72.cs = function (e) { P72.stats.gcs++; return getComputedStyle(e); };
/* p84/p86：撤掉抬升，恢复元素原本的内联 font-size（可能本来就是空的） */
P72.revert = function (stage) {
  for (const e of stage.querySelectorAll('[data-p84-lift]')) {
    const base = e.getAttribute('data-p84-fs');
    const prio = e.getAttribute('data-p84-fsp') || '';
    if (base) e.style.setProperty('font-size', base, prio);
    else e.style.removeProperty('font-size');
    e.classList.remove('p84-wrap', 'p84-grow');
    e.removeAttribute('data-p84-lift');
    e.removeAttribute('data-p84-fs');
    e.removeAttribute('data-p84-fsp');
  }
};
P72.reset = function () {
  const stage = document.getElementById('stage');
  if (!stage) return;
  P72.min = 0;
  P72.queue = [];
  if (P72.queued) P72.queued = new WeakSet();
  P72.revert(stage);
};
/* 不可见节点先用布局矩形过滤：display:none / 折叠面板 / 未挂载 */
P72.visible = function (e) {
  if (!e || !e.isConnected || e.hidden) return false;
  if (typeof e.getClientRects !== 'function') return true;
  return e.getClientRects().length > 0;
};
P72.measureLift = function (e, min) {
  const cs = P72.cs(e);
  if (cs.display === 'none' || cs.visibility === 'hidden') { P72.stats.skipped++; return null; }
  const fs = parseFloat(cs.fontSize) || 0;
  if (fs > 0 && fs < min - 0.5) {
    return {
      base: e.style.getPropertyValue('font-size'),
      prio: e.style.getPropertyPriority('font-size')
    };
  }
  return null;
};
/* 写入阶段单独执行，避免“读布局 → 写样式 → 再读布局”逐节点强制回流 */
P72.applyLift = function (e, min, d) {
  e.setAttribute('data-p84-fs', d.base);
  e.setAttribute('data-p84-fsp', d.prio);
  e.style.setProperty('font-size', min + 'px', 'important');
  e.setAttribute('data-p84-lift', '');
  P72.stats.lifted++;
};
P72.mobileMin = function () {
  /* 只对手机窄屏生效：桌面矮窗口缩放虽小，但布局仍是桌面版，不能整体放大字号 */
  if (window.innerWidth > 560) return 0;
  const stage = document.getElementById('stage');
  if (!stage) return 0;
  const m = new DOMMatrixReadOnly(P72.cs(stage).transform);
  const s = m.a || 1;
  if (s > 0.9) return 0;
  return Math.ceil(P72.minVisual / s);
};
/* 全量：resize / 缩放档位变化时使用，保持 p84/p86 原行为 */
P72.apply = function () {
  const stage = document.getElementById('stage');
  if (!stage) return;
  P72.stats.full++;
  P72.revert(stage);
  const min = P72.mobileMin();
  P72.min = min;
  if (!min) return;
  const pending = [];
  for (const e of stage.querySelectorAll('*')) {
    if (!P72.hasOwnText(e)) continue;
    if (!P72.visible(e)) continue;
    P72.stats.nodes++;
    const d = P72.measureLift(e, min);
    if (d) pending.push({ e: e, d: d });
  }
  for (const it of pending) P72.applyLift(it.e, min, it.d);
  P72.adaptList(pending.map(function (it) { return it.e; }));
};
/* p84：字号抬升后的二次适配。只处理本次真正抬升的节点，避免整站布局被无差别改写。 */
P72.adaptList = function (list) {
  if (P72.fixing || !list || !list.length) return;
  P72.fixing = true;
  try {
    const read = [];
    for (const e of list) {
      if (!e || !e.isConnected) continue;
      if (!e.hasAttribute('data-p84-lift')) continue;
      read.push(e);
    }
    /* 先批量清掉旧适配类（只写不读），再连续读布局，最后统一写回，减少强制回流 */
    for (const e of read) e.classList.remove('p84-wrap', 'p84-grow');
    const decisions = [];
    for (const e of read) {
      if (!P72.visible(e)) continue;
      const cs = P72.cs(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (cs.display === 'inline' || cs.display === 'contents') continue;
      if (e.clientWidth <= 0) continue;
      if (e.scrollWidth <= e.clientWidth + 2) continue;
      if (e.closest('button,.btn,[data-act],[role=button]') === e) {
        /* 按钮本身的文案优先保持单行：按最长一行撑开最小宽度，行容器换行交给 CSS */
        decisions.push({ e: e, cls: 'p84-grow' });
      } else {
        /* 普通文本：允许换行，按盒子宽度折行，不再溢出裁切 */
        decisions.push({ e: e, cls: 'p84-wrap' });
      }
    }
    for (const d of decisions) d.e.classList.add(d.cls);
  } finally {
    P72.fixing = false;
  }
};
P72.adapt = function () {
  const stage = document.getElementById('stage');
  if (!stage) return;
  P72.adaptList(Array.from(stage.querySelectorAll('[data-p84-lift]')));
};
P72.enqueue = function (el) {
  if (!el || el.nodeType !== 1) return;
  if (!P72.queued) P72.queued = new WeakSet();
  if (P72.queued.has(el)) return;
  P72.queued.add(el);
  P72.queue.push(el);
};
/* 增量批处理：每帧最多 220 个候选，避免大面板首次渲染产生长任务 */
P72.pump = function () {
  if (P72.chunkRaf || !P72.min) return;
  const step = function () {
    P72.chunkRaf = 0;
    const min = P72.min;
    if (!min) return;
    P72.stats.incremental++;
    const pending = [];
    const startedAt = performance.now();
    let n = 0;
    /* 每帧最多 8ms 或 220 个候选：大面板分批抬升，避免单帧长任务 */
    while (P72.queue.length && n < 220 && performance.now() - startedAt < 8) {
      const e = P72.queue.shift();
      n++;
      if (P72.queued) P72.queued.delete(e);
      if (!e.isConnected || !P72.hasOwnText(e)) continue;
      if (e.hasAttribute('data-p84-lift')) continue;
      if (!P72.visible(e)) { P72.stats.skipped++; continue; }
      P72.stats.nodes++;
      const d = P72.measureLift(e, min);
      if (d) pending.push({ e: e, d: d });
    }
    for (const it of pending) P72.applyLift(it.e, min, it.d);
    if (pending.length) P72.adaptList(pending.map(function (it) { return it.e; }));
    if (P72.queue.length) P72.chunkRaf = requestAnimationFrame(step);
  };
  P72.chunkRaf = requestAnimationFrame(step);
};
P72.schedule = function () {
  if (P72.raf) return;
  P72.raf = requestAnimationFrame(function () { P72.raf = 0; P72.apply(); });
};
P72.onMutations = function (records) {
  if (document.hidden) return;
  let added = 0;
  for (const rec of records) {
    if (rec.type !== 'childList') continue;
    for (const node of rec.addedNodes) {
      let el = null;
      if (node.nodeType === 1) el = node;
      else if (node.nodeType === 3) el = node.parentElement;
      if (!el) continue;
      P72.enqueue(el);
      added++;
    }
  }
  if (!added) return;
  /* 桌面档（min=0）不需要逐次重算；缩放变化由 fitStage / resize 走全量 P72.schedule */
  if (!P72.min) return;
  P72.pump();
};
P72.watch = function () {
  if (P72.obs) return;
  const stage = document.getElementById('stage');
  if (!stage) return;
  P72.obs = new MutationObserver(P72.onMutations);
  P72.obs.observe(stage, { childList: true, subtree: true });
  P72.schedule();
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', P72.watch);
else P72.watch();

function fitStage(){
  const vw=window.innerWidth, vh=window.innerHeight;
  const s=Math.min(vw/1080, vh/1920);
  const stage=document.getElementById('stage');
  /* p72：窄屏按宽度缩放时，把舞台高度补到视口高度，消除上下黑边；
     宽度受限的机型两侧装饰由 #backdrop 填充 */
  const designH=Math.max(1920, Math.round(vh/s));
  stage.style.height=designH+'px';
  stage.style.transform='scale('+s+')';
  stage.style.left=((vw-1080*s)/2)+'px';
  stage.style.top=((vh-designH*s)/2)+'px';
  // 竖屏安全区：把 env() 的物理像素换算回 1080×1920 设计空间
  const probe=document.getElementById('safeProbe');
  if(probe){
    const cs=getComputedStyle(probe);
    const sat=(parseFloat(cs.paddingTop)||0)/s;
    const sab=(parseFloat(cs.paddingBottom)||0)/s;
    stage.style.setProperty('--sat',sat.toFixed(1)+'px');
    stage.style.setProperty('--sab',sab.toFixed(1)+'px');
  }
  // 桌面横屏：两侧留白宽度交给装饰面板
  const barW=(vw-1080*s)/2;
  document.documentElement.style.setProperty('--bar-w',barW.toFixed(0)+'px');
  document.body.classList.toggle('wide',barW>120);
  P72.schedule();
}
window.addEventListener('resize',fitStage);
window.addEventListener('orientationchange',()=>setTimeout(fitStage,200));

function loadingScreen(){
  const ui=document.getElementById('ui');
  ui.innerHTML='<div class="screen show" style="align-items:center;justify-content:center;background:#070504">'+
    '<div style="text-align:center">'+
      '<div class="gold-text" style="font-size:96px;letter-spacing:.16em">千层魔塔</div>'+
      '<div style="font-size:22px;letter-spacing:.4em;color:#8a7356;margin-top:14px">TOWER OF A HUNDRED FLOORS</div>'+
      '<div style="width:520px;height:8px;background:rgba(255,255,255,.08);border-radius:9px;margin:60px auto 0;overflow:hidden">'+
        '<i id="loadBar" style="display:block;height:100%;width:4%;background:linear-gradient(90deg,#8a5a24,#f0c274);transition:width .3s"></i>'+
      '</div>'+
      '<div id="loadTxt" style="font-size:21px;color:#6a5a46;letter-spacing:.24em;margin-top:16px">正在点亮塔中的灯…</div>'+
    '</div>'+
  '</div>';
}
function setLoading(p,txt){
  const b=document.getElementById('loadBar'), t=document.getElementById('loadTxt');
  if(b) b.style.width=p+'%';
  if(t&&txt) t.textContent=txt;
}

async function boot(){
  fitStage();
  loadingScreen();
  try{
    setLoading(12,'读取塔中档案…');
    await loadData();
    // Buff 表与 Rng 门面必须在读档前就绪：旧档装备补词条会用到
    if(typeof BuffEngine!=='undefined') BuffEngine.init();
    // 战技专用 Buff 需在 BuffEngine.init 之后注册，读档前完成
    if(typeof Skills!=='undefined') Skills.init();
    if(typeof Rng!=='undefined') Rng.seed(0x5eed1234);
    setLoading(46,'绘制石墙与火光…');
    Art.buildTiles();
    Art.buildCutouts();
    Art.loadImages(); // 高清立绘后台继续加载，不阻塞进入游戏；未到位时使用矢量绘制
    setLoading(82,'唤醒塔中的人…');
    await new Promise(r=>setTimeout(r,180));
    if(load()){ Audio2.setMuted(S.muted); if(Audio2.setMusicOff) Audio2.setMusicOff(S.musicOff); if(Audio2.setSfxOff) Audio2.setSfxOff(S.sfxOff); }
    if(typeof Sys!=='undefined') Sys.ensure();
    if(typeof Forge!=='undefined') Forge.ensure();
    setLoading(100,'完成');
    await new Promise(r=>setTimeout(r,220));
    if(!MapScreen.running&&document.getElementById('loadBar')) Screens.title();
    // 刷新后自动尝试回到上次的联机房间（sessionStorage 仅当前标签页有效）
    if(typeof MP!=='undefined') setTimeout(function(){ MP.resume(); }, 600);
  }catch(e){
    console.error(e);
    document.getElementById('ui').innerHTML='<div class="screen show" style="align-items:center;justify-content:center;text-align:center;padding:60px">'+
      '<div style="font-size:40px;color:#ef5f42">载入失败</div><div style="font-size:24px;color:#b69c78;margin-top:20px">'+String(e.message||e)+'</div></div>';
  }
}
document.addEventListener('pointerdown',()=>{ try{ Audio2.start(); }catch(e){} },{once:true});
document.addEventListener('contextmenu',e=>e.preventDefault());
document.addEventListener('keydown',e=>{
  // Esc：战斗中先停战斗与挂机；地图上停自动探索；覆盖层则关闭
  if(e.key==='Escape'){
    // 最上层弹窗/面板优先关闭（聊天、装备详情、交易、资料卡…）
    if(Screens.escClose&&Screens.escClose()){ e.preventDefault(); return; }
    if(BattleScreen.active){ e.preventDefault(); stopBattle(true); return; }
    if(MapScreen.auto){ e.preventDefault(); MapScreen.auto=false; BattleScreen.autoAfter=false; updateHUD(); toast('自动探索：关闭'); return; }
    if(Screens.overlay){ e.preventDefault(); Screens.popOverlay(); return; }
  }
  // 输入框内打字不触发地图移动 / 快捷键（ESC 已在上面优先处理）
  const tag=(e.target&&e.target.tagName)||'';
  if(tag==='INPUT'||tag==='TEXTAREA'||(e.target&&e.target.isContentEditable)) return;
  if(!MapScreen.running||Screens.modalOpen||MapScreen.dialogOpen||BattleScreen.active) return;
  // Phase C：回合制组队战斗中暂停地图移动
  if(typeof TBB!=='undefined'&&TBB.active) return;
  const map={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0],w:[0,-1],s:[0,1],a:[-1,0],d:[1,0],W:[0,-1],S:[0,1],A:[-1,0],D:[1,0]};
  const d=map[e.key];
  if(!d) return;
  e.preventDefault();
  if(MapScreen.walking) return;
  const nx=MapScreen.px+d[0], ny=MapScreen.py+d[1];
  if(!inBounds(nx,ny)||!walkable(nx,ny)) return;
  MapScreen.hx=MapScreen.px*TILE+TILE/2; MapScreen.hy=MapScreen.py*TILE+TILE/2;
  startWalk([{x:nx,y:ny}],()=>arriveAt(nx,ny));
});
window.addEventListener('beforeunload',()=>{ if(S.started) save(); });

/* 调试 / 自动化测试接口 */
window.__G = {
  get S(){ return S; },
  get DB(){ return DB; },
  get CELL(){ return CELL; },
  MapScreen, BattleScreen, Screens, Story, Sys, Mods, Hooks, Art, MP, Net, Verdict, migrateKarma, Skills, Forge, heroHit, monHit,
  playerStats, equipStats, addEquip, addKey, addScroll, addPotion, addChest, addTablet, addRelic,
  addStack, equipFromBag, unequip, rollMonsterLoot, monsterStatsFromEntity,
  eqTpl, floorData:function(n){ return floorData(n); }, findPath, openLockDialog, usePotionAt,
  goto(n){ S.floor=clamp(n,1,100); S.maxFloor=Math.max(S.maxFloor,S.floor); S.inDungeon=null; S.px=-1; S.py=-1; save(); Screens.clearUI(); MapScreen.open({silent:true}); },
  walk(x,y){ const p=findPath(MapScreen.px,MapScreen.py,x,y); if(p) startWalk(p,()=>arriveAt(x,y)); return !!p; },
  fight(x,y){ const e=liveEntityAt(x,y); if(e&&e.kind==='monster'){ goBattle(e); return true; } return false; },
  forceWin(){ if(BattleScreen.active) finishBattle(true); },
  forceLose(){ if(BattleScreen.active) finishBattle(false); },
  skipDialog(){ const m=document.querySelector('.dlg-mask'); if(m){ const t=m.querySelector('#dlgText'); if(t) t.click(); } },
  lockState(){ return {floor:S.floor,hp:S.hp,max:playerStats().hpMax,monsters:liveMonsters().length,items:MapScreen.entities.filter(e=>!isGone(e)).length,px:MapScreen.px,py:MapScreen.py,battle:BattleScreen.active}; },
  lockInfo(){
    const fd=MapScreen.fd;
    const locks=fd?(fd.locks||[]):[];
    return {
      floor:S.floor,locks:locks.length,lockCells:locks,
      open:!!S.lock100Open,tablets:countTablets(),
      canPass:locks.length?locks.every(l=>walkable(l.x,l.y)):true,
      bossReachable:!!(fd&&fd.entities.some(e=>e.kind==='monster'&&e.mon&&e.mon.tier===3&&findPath(MapScreen.px,MapScreen.py,e.x,e.y)))
    };
  },
  ready(){ return !!(DB.ready&&Art.ready); },
  artReady(){ return !!Art.ready; },
  imagesReady(){ return !!Art.imagesReady; },
  artStats(){ return {imgs:Object.keys(Art.imgs).length,cutouts:Object.keys(Art.cutouts||{}).length}; }
};

boot();
