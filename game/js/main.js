/* 启动 / 适配 / 全局输入 */
/* p72：窄屏字号下限
   舞台固定 1080×1920 后整体缩放，手机上 CSS 30px 只有约 10.8px。
   这里按“视觉 ≥12px”反推所需 CSS 字号，统一抬升所有仍偏小的文本节点，
   避免逐个类打补丁时漏掉新界面。桌面缩放接近 1 时直接跳过。
   p84：只抬字号会把原本按 22/30 设计的盒子挤爆，所以抬字后必须联动
   容器与换行——文本仍超出盒子时打 p84-wrap 允许折行，按钮则打 p84-grow
   按最长文案撑开最小宽度；热区与列宽由 style.css 的 p84 窄屏包统一处理。
   p86：抬字必须可逆。聊天输入框弹出手机键盘时视口变矮、舞台缩放变小，
   字号会被抬到 54px 一档；键盘收起后缩放回到 0.361，旧的内联字号
   因为“已 ≥ 下限”不会再被处理，于是大厅文字一直停在 54px 并把卡片撑爆。
   现在每次适配前先把内联字号整批还原成原始值（含元素自带的内联字号），
   再按当前缩放重新抬升，缩放回升时字号自动回落。 */
const P72 = { minVisual: 12.2, raf: 0, obs: null, fixing: false };
window.P72 = P72;
P72.hasOwnText = function (e) {
  for (const n of e.childNodes) if (n.nodeType === 3 && n.nodeValue.trim()) return true;
  return false;
};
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
  P72.revert(stage);
};
P72.apply = function () {
  const stage = document.getElementById('stage');
  if (!stage) return;
  /* 每次重算前先还原，保证判断依据始终是设计字号而不是上一次抬升后的值 */
  P72.revert(stage);
  /* 只对手机窄屏生效：桌面矮窗口缩放虽小，但布局仍是桌面版，不能整体放大字号 */
  if (window.innerWidth > 560) return;
  const m = new DOMMatrixReadOnly(getComputedStyle(stage).transform);
  const s = m.a || 1;
  if (s > 0.9) return;
  const min = Math.ceil(P72.minVisual / s);
  for (const e of stage.querySelectorAll('*')) {
    if (!P72.hasOwnText(e)) continue;
    const cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const fs = parseFloat(cs.fontSize) || 0;
    if (fs > 0 && fs < min - 0.5) {
      /* 记住元素原本的内联字号，回落时原样还回去，不吞掉页面自己写的样式 */
      e.setAttribute('data-p84-fs', e.style.getPropertyValue('font-size'));
      e.setAttribute('data-p84-fsp', e.style.getPropertyPriority('font-size'));
      e.style.setProperty('font-size', min + 'px', 'important');
      e.setAttribute('data-p84-lift', '');
    }
  }
  P72.adapt();
};
/* p84：字号抬升后的二次适配。只处理真正溢出的文本节点，避免整站布局被无差别改写。 */
P72.adapt = function () {
  if (P72.fixing) return;
  P72.fixing = true;
  try {
    const stage = document.getElementById('stage');
    if (!stage) return;
    for (const e of stage.querySelectorAll('[data-p84-lift]')) {
      if (!e.isConnected) { e.removeAttribute('data-p84-lift'); continue; }
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (cs.display === 'inline' || cs.display === 'contents') continue;
      e.classList.remove('p84-wrap', 'p84-grow');
      if (e.clientWidth <= 0) continue;
      if (e.scrollWidth <= e.clientWidth + 2) continue;
      if (e.closest('button,.btn,[data-act],[role=button]') === e) {
        /* 按钮本身的文案优先保持单行：按最长一行撑开最小宽度，行容器换行交给 CSS */
        e.classList.add('p84-grow');
      } else {
        /* 普通文本：允许换行，按盒子宽度折行，不再溢出裁切 */
        e.classList.add('p84-wrap');
      }
    }
  } finally {
    P72.fixing = false;
  }
};
P72.schedule = function () {
  if (P72.raf) return;
  P72.raf = requestAnimationFrame(function () { P72.raf = 0; P72.apply(); });
};
P72.watch = function () {
  if (P72.obs) return;
  const stage = document.getElementById('stage');
  if (!stage) return;
  P72.obs = new MutationObserver(P72.schedule);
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
