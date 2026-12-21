/* 界面：标题 / 主页 / 行囊 / 商店 / 设置 / 楼层 / 图鉴 / 结算 / 结局 */
const Screens = { blockers:0, current:null, overlay:null, titleRaf:0 };

function el(tag,cls,html){ const e=document.createElement(tag); if(cls) e.className=cls; if(html!=null) e.innerHTML=html; return e; }
function iconEl(kind,meta,size){
  const c=document.createElement('canvas'); c.width=size||64; c.height=size||64;
  Art.drawItem(c.getContext('2d'),kind,meta,size||64);
  return c;
}
function toast(msg,color){
  const box=document.getElementById('toasts');
  const t=el('div','toast',msg);
  if(color){ t.style.color=color; t.style.borderColor=hexA(color,0.55); }
  box.appendChild(t);
  setTimeout(()=>{ t.classList.add('out'); setTimeout(()=>t.remove(),380); },2200);
}
function lockUI(){ Screens.blockers++; }
function unlockUI(){ Screens.blockers=Math.max(0,Screens.blockers-1); }

/* ---------- p69：昵称规则（2–12 字，过滤非法字符与敏感词） ----------
   昵称是单机存档的固定身份，联机大厅 / 名牌 / 排行榜 / 聊天 / 组队统一沿用。 */
const NICK_RESERVED = ['admin','gm','root','system','管理员','系统','官方','客服','gm01'];
const NICK_SLURS = ['傻逼','煞笔','沙比','操你','草泥马','他妈','狗日','强奸','色情','赌博','外挂','作弊','fuck','shit','bitch','asshole'];
function sanitizeNickname(raw){
  let s=String(raw==null?'':raw);
  s=s.replace(/[\u0000-\u001f\u007f-\u009f]/g,'');
  /* 去掉标签/引号/路径/符号等非法字符，只保留中英文、数字、下划线与间隔号 */
  s=s.replace(/[<>&"'`\\\/|{}[\]()*#@$%^+=~!?;:,.\s]/g,'');
  s=s.replace(/[^\u4e00-\u9fa5A-Za-z0-9_·]/g,'');
  if(Array.from(s).length>12) s=Array.from(s).slice(0,12).join('');
  const low=s.toLowerCase();
  const bad=NICK_SLURS.some(w=>low.indexOf(w)>=0)||NICK_RESERVED.indexOf(low)>=0;
  const n=Array.from(s).length;
  if(n<2) return {ok:false,name:s,msg:'昵称需要 2–12 个字'};
  if(bad) return {ok:false,name:s,msg:'昵称包含敏感词，换一个吧'};
  if(/^\d+$/.test(s)) return {ok:false,name:s,msg:'昵称不能全是数字'};
  return {ok:true,name:s,msg:''};
}
/* 昵称输入界面：新档开局、老档补昵称共用 */
Screens.pickName=function(onDone,opt){
  opt=opt||{};
  Screens.clearUI();
  const wrap=el('div','screen show pick-name');
  wrap.innerHTML=
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);opacity:.45"></div>'+
    '<div class="bgdimmer"></div>'+
    '<div class="pn-box">'+
      '<div class="pn-kicker">NAME YOURSELF</div>'+
      '<div class="pn-title gold-text">'+(opt.title||(opt.old?'补 一 个 称 呼':'留 下 你 的 名 字'))+'</div>'+
      '<div class="pn-sub">'+(opt.old?'这是旧存档，第一次进入需要补一个昵称，之后固定不再询问':'这个名字会写进存档 · 单人 / 联机共用，之后固定')+'</div>'+
      '<input id="pnInput" class="pn-input" maxlength="12" autocomplete="off" spellcheck="false" placeholder="2–12 个字">'+
      '<div class="pn-row"><span id="pnCount" class="pn-count">0 / 12</span><span id="pnErr" class="pn-err"></span></div>'+
      '<div class="pn-btns"><button class="btn gold" id="pnOk">确 定</button><button class="btn ghost" id="pnBack">返 回</button></div>'+
    '</div>';
  Screens.show(wrap);
  const input=wrap.querySelector('#pnInput');
  const count=wrap.querySelector('#pnCount');
  const err=wrap.querySelector('#pnErr');
  const okBtn=wrap.querySelector('#pnOk');
  input.value=String(opt.value||'');
  function paint(){
    const n=Array.from(input.value||'').length;
    count.textContent=n+' / 12';
    count.classList.toggle('bad',n<2||n>12);
  }
  function fail(msg){ err.textContent=msg; input.classList.add('bad'); setTimeout(()=>input.classList.remove('bad'),600); }
  function commit(){
    const r=sanitizeNickname(input.value);
    if(!r.ok){ fail(r.msg); return; }
    err.textContent='';
    Audio2.gate();
    onDone&&onDone(r.name);
  }
  input.addEventListener('input',()=>{ err.textContent=''; paint(); });
  input.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); commit(); } });
  okBtn.onclick=commit;
  wrap.querySelector('#pnBack').onclick=function(){
    Audio2.click();
    if(opt.onCancel) opt.onCancel(); else Screens.title();
  };
  paint();
  setTimeout(()=>{ try{ input.focus(); }catch(e){} },60);
};

/* 关闭全屏层：必须同时下掉 display 与 pointer-events，避免透明残层继续拦截地图点击 */
function hideLayer(node){
  if(!node) return;
  try{
    node.style.display='none';
    node.style.pointerEvents='none';
    node.style.opacity='0';
    node.classList.remove('show');
    node.classList.add('closed');
  }catch(e){}
  if(node.parentNode) node.parentNode.removeChild(node);
}
Object.defineProperty(Screens,'modalOpen',{ get(){ return Screens.blockers>0; } });

Screens.clearUI=function(){
  if(Screens.titleRaf){ cancelAnimationFrame(Screens.titleRaf); Screens.titleRaf=0; }
  /* p72：整屏重建时清掉战斗/开箱的临时状态类，避免 HUD 被永久隐藏 */
  document.body.classList.remove('tb-open','p63-chest-open');
  /* p103：整屏重建时一并清理行囊标记，避免悬浮入口被永久隐藏 */
  document.body.classList.remove('bag-open');
  // p26：聊天面板挂在 body（固定尺寸），切界面时一并关闭，避免残层拦截点击
  if(typeof Social!=='undefined'&&Social.chat&&Social.chat.open) Social.closeChat();
  const ui=document.getElementById('ui');
  ui.innerHTML='';
  Screens.overlay=null;
  Screens.overlayStack=[];
  Screens.blockers=0;
  // 整屏重建时清空 ESC 栈，避免已销毁面板的关闭函数残留
  if(Screens.escStack) Screens.escStack.length=0;
  MapScreen.close();
};
Screens.show=function(node,opts){
  opts=opts||{};
  if(!opts.keepMap) Screens.clearUI();
  const ui=document.getElementById('ui');
  ui.appendChild(node);
  Screens.current=node;
};
/* p57：覆盖层改为栈式管理。行囊 → 锻造这类嵌套面板必须逐层关闭，
   否则 popOverlay 只能清掉最后一层，关闭后底层丢失变成黑屏 */
Screens.overlayStack=[];
Screens.pushOverlay=function(node){
  const ui=document.getElementById('ui');
  ui.appendChild(node);
  Screens.overlayStack.push(node);
  Screens.overlay=node;
  lockUI();
};
Screens.popOverlay=function(){
  const node=Screens.overlayStack.pop()||Screens.overlay;
  if(node) hideLayer(node);
  unlockUI();
  Screens.overlay=Screens.overlayStack[Screens.overlayStack.length-1]||null;
};
/* p67：按节点关闭覆盖层。开箱等二级演出关闭时若只 unlock 不出栈，
   后续行囊 ×/ESC 会 pop 到已销毁的演出层，表现为关不掉、遮罩残留。 */
Screens.removeOverlay=function(node){
  const i=Screens.overlayStack.indexOf(node);
  if(i<0) return false;
  Screens.overlayStack.splice(i,1);
  Screens.overlay=Screens.overlayStack[Screens.overlayStack.length-1]||null;
  unlockUI();
  return true;
};
/* ESC 关闭栈：弹窗/面板打开时入栈，ESC 按后进先出逐个关闭
   —— 解决“打开了关不掉”：× 按钮、点遮罩、ESC 三条路都走同一个 close */
Screens.escStack=[];
Screens.pushEsc=function(fn){
  if(typeof fn!=='function') return null;
  Screens.escStack.push(fn);
  return fn;
};
Screens.removeEsc=function(fn){
  const i=Screens.escStack.indexOf(fn);
  if(i>=0) Screens.escStack.splice(i,1);
};
Screens.escClose=function(){
  while(Screens.escStack.length){
    const fn=Screens.escStack.pop();
    let r=false;
    try{ r=fn(); }catch(e){}
    if(r!==false) return true;
  }
  return false;
};

function beginStory(){
  setTimeout(()=>{
    Story.comic({
      pages:[
        {title:'壹 · 塔 与 灰 烬',text:'塔里没有风。只有一百层石头，和从石缝里一点点渗出来的恶念。'},
        {title:'贰 · 七 支 队 伍',text:'一百年前，七支队伍举着火把进塔，要把恶念封在塔顶。没有一支回来。'},
        {title:'叁 · 最 后 一 个 执 刀 人',text:'你是第七队最后一个执刀的人。你只记得一句话——恶可封，不可杀；善可封，不可忘。'},
        {title:'肆 · 塔 底 的 灯',text:'塔底的灯还亮着。有人在上头等你。'}
      ],
      onDone:()=>{ Screens.map(); }
    });
  },420);
}
function startNewGame(heroId){
  resetGame(); S.started=true; save();
  // 新档先选角色；测试/重开可直传 heroId 跳过选角
  if(heroId&&HERO_DEF[heroId]){ Screens.beginJourney(heroId); return; }
  Screens.pickHero();
}
Screens.beginJourney=function(heroId,name){
  S.hero=HERO_DEF[heroId]?heroId:'sheng';
  /* p69：昵称写进存档后固定，联机直接沿用；未带昵称的旧调用保持原值 */
  if(name) S.name=name;
  S.hp=playerStats().hpMax;
  S.started=true; touch(); save();
  Screens.home();
  beginStory();
};
/* 选角：四张立绘卡，点选后确认。装备/天赋/套装/委托全角色通用，只有基础乘区与被动不同 */
Screens.pickHero=function(){
  Screens.clearUI();
  const wrap=el('div','screen show pick-hero');
  let sel=S.hero||'sheng';
  const cards=HERO_ORDER.map(id=>{
    const h=HERO_DEF[id];
    const pc=v=>Math.round(clamp((v-0.75)/0.55,0.08,1)*100);
    return '<div class="pk-card" data-hero="'+id+'">'+
      '<div class="pk-frame"><canvas class="pk-cv" width="236" height="330"></canvas></div>'+
      '<div class="pk-name" style="color:'+h.tone+'">'+h.name+'</div>'+
      '<div class="pk-sub">'+h.title+'</div>'+
      '<div class="pk-tag">'+h.tag+'</div>'+
      '<div class="pk-bars">'+
        '<div class="pk-bar"><span>生命</span><i style="width:'+pc(h.mul.hp)+'%"></i><b>'+Math.round(h.mul.hp*100)+'%</b></div>'+
        '<div class="pk-bar"><span>攻击</span><i style="width:'+pc(h.mul.atk)+'%"></i><b>'+Math.round(h.mul.atk*100)+'%</b></div>'+
        '<div class="pk-bar"><span>防御</span><i style="width:'+pc(h.mul.def)+'%"></i><b>'+Math.round(h.mul.def*100)+'%</b></div>'+
      '</div>'+
      '<div class="pk-passive"><b>'+h.passive.name+'</b><span>'+h.passive.desc+'</span></div>'+
      '<div class="pk-mark">选 定</div>'+
    '</div>';
  }).join('');
  wrap.innerHTML=
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);opacity:.5"></div>'+
    '<div class="bgdimmer"></div>'+
    '<div class="pk-head">'+
      '<div class="pk-kicker">FOUR SHADOWS · ONE TOWER</div>'+
      '<div class="pk-title gold-text">选 择 你 的 身 影</div>'+
      '<div class="pk-lead">同一座塔，四条来路。装备、天赋、套装、委托四身通用。</div>'+
    '</div>'+
    '<div class="pick-cards">'+cards+'</div>'+
    '<div class="pick-foot">'+
      '<div class="pk-quote" id="pkQuote"></div>'+
      '<button class="btn gold wide" id="pkGo"><span>踏 入 塔 中</span><span class="sub" id="pkGoSub"></span></button>'+
    '</div>';
  Screens.show(wrap);
  const cvs=Array.from(wrap.querySelectorAll('.pk-cv'));
  Art.ensure(HERO_ORDER.map(id=>Art.heroCutoutKey(id)));
  let raf=0, rafT0=0;
  function paintOne(cv,ts){
    const id=cv.closest('[data-hero]').dataset.hero;
    const key=Art.heroCutoutKey(id);
    const ctx=cv.getContext('2d');
    ctx.clearRect(0,0,cv.width,cv.height);
    const g=ctx.createRadialGradient(cv.width/2,cv.height*0.62,10,cv.width/2,cv.height*0.62,cv.width*0.62);
    g.addColorStop(0,'rgba(90,56,32,.55)'); g.addColorStop(1,'rgba(8,5,4,0)');
    ctx.fillStyle=g; ctx.fillRect(0,0,cv.width,cv.height);
    const t=(ts||performance.now())/1000;
    if(!Art.drawCutout(ctx,key,cv.width/2,cv.height-6,cv.height*0.95,0,{})){
      // 未就绪：骨架 + 同角色矢量剪影 + 角色字，别让玩家看到空白
      Art.drawSkeleton(ctx,8,cv.height*0.1,cv.width-16,cv.height*0.78,t,'立绘载入中…');
      const hd=heroDef(id);
      ctx.save();
      ctx.globalAlpha=0.16;
      ctx.fillStyle=hd.tone;
      ctx.font='bold 150px "Noto Serif CJK SC",serif';
      ctx.textAlign='center';
      ctx.fillText(hd.name,cv.width/2,cv.height*0.52);
      ctx.restore();
      Art.drawHero(ctx,cv.width/2,cv.height-34,cv.height*0.42,0,'down',{});
    }
  }
  function paint(ts){ cvs.forEach(cv=>paintOne(cv,ts)); }
  function tick(ts){
    if(!rafT0) rafT0=ts;
    paint(ts);
    const missing=cvs.some(cv=>{
      const card=cv.closest('[data-hero]');
      if(!card) return false;
      return !(Art.cutouts||{})[Art.heroCutoutKey(card.dataset.hero)];
    });
    if(missing&&wrap.isConnected&&ts-rafT0<30000) raf=requestAnimationFrame(tick);
  }
  function mark(){
    wrap.querySelectorAll('.pk-card').forEach(c=>c.classList.toggle('on',c.dataset.hero===sel));
    const h=HERO_DEF[sel];
    wrap.querySelector('#pkQuote').textContent='“'+h.quote+'”';
    wrap.querySelector('#pkGoSub').textContent=h.name+' · '+h.passive.name;
  }
  paint(); mark();
  raf=requestAnimationFrame(tick);
  document.addEventListener('art:one',()=>{ if(wrap.isConnected) paint(); });
  document.addEventListener('art:ready',()=>{ if(wrap.isConnected) paint(); });
  wrap.addEventListener('click',e=>{
    const card=e.target.closest('[data-hero]');
    if(card){ sel=card.dataset.hero; Audio2.click(); mark(); return; }
    if(e.target.closest('#pkGo')){
      Audio2.gate();
      /* p69：选完身影后先留下昵称，再进入塔中 */
      Screens.pickName(function(n){ Screens.beginJourney(sel,n); },{
        title:'留 下 你 的 名 字', value:S.name||'',
        onCancel:function(){ Screens.pickHero(); }
      });
    }
  });
};

/* ---------- p46：单人排行榜 ----------
   数据由服务端记录与校验（层数 1–100、只增不减、3 秒限频），
   客户端只上报本地单机进度：最高层数 / 累计用时 / 战力 / 昵称。 */
const SoloRank = { open: false, page: 1, data: null, ack: null, retry: 0 };
SoloRank.fmtTime = function (sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h + ':' + (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
};
SoloRank.local = function () {
  if (typeof MP !== 'undefined') MP.loadIdentity();
  const hd = heroDef(S.hero);
  return {
    name: (typeof MP !== 'undefined' && MP.name) || '游侠',
    hero: S.hero || 'sheng',
    floor: clamp(Math.round(S.maxFloor || 1), 1, 100),
    time: Math.round(S.playSeconds || 0),
    power: Math.round(power()),
    heroName: hd.name + ' · ' + hd.title
  };
};
SoloRank.send = function () {
  // 还没开始单人游戏时只查榜，不上报，避免空账号占榜
  if (S.started) {
    const info = SoloRank.local();
    Net.send({ t: 'soloRankReport', name: info.name, hero: info.hero, floor: info.floor, time: info.time, power: info.power });
  }
  Net.send({ t: 'soloRankGet', page: SoloRank.page });
};
/* 单人进度自动上报：回到标题页时同步一次，减少必须打开榜单才记录的依赖 */
SoloRank.report = function () {
  if (!S.started || typeof Net === 'undefined') return;
  const info = SoloRank.local();
  const send = function () {
    Net.send({ t: 'soloRankReport', name: info.name, hero: info.hero, floor: info.floor, time: info.time, power: info.power });
  };
  if (Net.connected && (typeof MP === 'undefined' || MP.helloDone)) send();
  else if (typeof MP !== 'undefined') MP.queueAction(send);
};
SoloRank.fetch = function (page) {
  SoloRank.bind();
  SoloRank.page = Math.max(1, Math.round(page) || 1);
  SoloRank.open = true;
  SoloRank.render();
  if (typeof Net === 'undefined') return;
  if (typeof MP !== 'undefined') MP.loadIdentity();
  if (Net.connected && (!MP || MP.helloDone)) SoloRank.send();
  else if (typeof MP !== 'undefined') MP.queueAction(function () { SoloRank.send(); });
  clearTimeout(SoloRank.retry);
  SoloRank.retry = setTimeout(function () {
    if (SoloRank.open && !SoloRank.data && Net.connected) Net.send({ t: 'soloRankGet', page: SoloRank.page });
  }, 4000);
};
SoloRank.close = function () {
  SoloRank.open = false;
  const n = document.querySelector('.solo-rank-mask');
  if (n) n.remove();
};
SoloRank.row = function (r, me, total) {
  const hd = heroDef(r.hero || 'sheng');
  const rk = Math.min(Number(r.rank) || Number(total) || 0, Number(total) || Number(r.rank) || 0) || null;
  const no = me ? '<span class="no">' + (rk || '-') + (r.unranked ? '<em class="rk-unranked">未上榜</em>' : '') + '<span class="mebadge">你</span></span>'
    : '<span class="no' + (rk && rk <= 3 ? ' medal' : '') + '">' + (rk || '-') + '</span>';
  return '<div class="rrow' + (me ? ' me' : '') + '">' + no +
    '<span class="pn"><b>' + MP.escName(r.name || '无名旅人') + '</b><span>' + hd.name + ' · ' + hd.title + '</span></span>' +
    '<span class="rfl">' + (r.maxFloor || 1) + '<em>层</em></span>' +
    '<span class="ceil">' + SoloRank.fmtTime(r.time) + '</span>' +
    '<span class="ceil pow">' + fmt(r.power || 0) + '</span></div>';
};
SoloRank.render = function () {
  const old = document.querySelector('.solo-rank-mask');
  if (old) old.remove();
  if (!SoloRank.open) return;
  const d = SoloRank.data;
  const rows = d && Array.isArray(d.rows) ? d.rows : [];
  const me = d && d.me ? d.me : null;
  const local = SoloRank.local();
  const shown = rows.filter(function (r) { return !(me && r.rank === me.rank); });
  const total = d ? d.total : 0;
  const pages = d ? d.pages : 1;
  const page = d ? d.page : SoloRank.page;
  const mask = el('div', 'modal-mask solo-rank-mask');
  mask.innerHTML =
    '<div class="panel modal rank-panel solo-rank-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="phead"><span class="hicon">榜</span>' +
        '<div class="hp"><h3>单 人 排 行 榜</h3>' +
        '<div class="psub">按最高到达层数排名 · 同层按用时先后排序 · 仅统计单人模式</div></div>' +
        '<button class="pclose" id="srClose">×</button></div>' +
      '<div class="solo-bar"><span class="season">重制版 · 当前赛季</span>' +
        '<div class="mine"><span>我的最好</span><b>' + (me ? me.maxFloor : local.floor) + ' 层</b><i></i>' +
        '<span>用时</span><b>' + SoloRank.fmtTime(me ? me.time : local.time) + '</b><i></i>' +
        '<span>战力</span><b>' + fmt(me ? me.power : local.power) + '</b></div>' +
        '<span class="sp"></span><span class="sr-total">共 ' + total + ' 人上榜</span></div>' +
      '<div class="rhead"><span>名次</span><span>玩家</span><span>最高层数</span><span>用时</span><span>战力</span></div>' +
      (me ? '<div class="sr-mefix">' + SoloRank.row(me, true, total) + '</div>' : '') +
      '<div class="rlist">' + (shown.length ? shown.map(function (r) { return SoloRank.row(r, false, total); }).join('')
        : '<div class="rank-empty">' + (d ? (me ? '目前只有你上榜，继续向上攀登吧' : '暂无上榜玩家，先通关一层吧') : '正在读取榜单…') + '</div>') + '</div>' +
      '<div class="pfoot"><span>服务端只保留每位玩家的最高成绩 · 同层按用时排序</span>' +
        '<div class="pger"><button class="pg" id="srPrev"' + (page <= 1 ? ' disabled' : '') + '>上 一 页</button>' +
        '<b>' + page + ' / ' + pages + '</b>' +
        '<button class="pg on" id="srNext"' + (page >= pages ? ' disabled' : '') + '>下 一 页</button></div></div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) SoloRank.close(); };
  mask.querySelector('#srClose').onclick = function () { Audio2.click(); SoloRank.close(); };
  mask.querySelector('#srPrev').onclick = function () {
    if (page <= 1) return;
    Audio2.click();
    SoloRank.page = page - 1;
    SoloRank.data = null;
    SoloRank.render();
    Net.send({ t: 'soloRankGet', page: SoloRank.page });
  };
  mask.querySelector('#srNext').onclick = function () {
    if (page >= pages) return;
    Audio2.click();
    SoloRank.page = page + 1;
    SoloRank.data = null;
    SoloRank.render();
    Net.send({ t: 'soloRankGet', page: SoloRank.page });
  };
};
/* screens.js 先于 net.js 加载，消息监听延迟到标题页可用时再绑定 */
SoloRank.bind = function () {
  if (SoloRank.bound || typeof Net === 'undefined') return;
  SoloRank.bound = true;
  Net.on('soloRankData', function (m) {
    if (!SoloRank.open || !m) return;
    SoloRank.data = m;
    SoloRank.page = m.page || 1;
    SoloRank.render();
  });
  Net.on('soloRankAck', function (m) { SoloRank.ack = m || null; });
};

/* ---------- 标题 ---------- */
Screens.title=function(){
  Screens.clearUI();
  const wrap=el('div','screen show');
  wrap.innerHTML=
    '<div class="title-wrap">'+
      '<div class="bgimg" style="background-image:url(art/title.jpg)"></div>'+
      '<div class="bgdimmer"></div>'+
      '<canvas id="titleFx" width="1080" height="1920" style="position:absolute;inset:0;pointer-events:none"></canvas>'+
      '<div class="title-badge">重 制 版 · 一 百 层</div>'+
      '<div class="logo-box">'+
        '<div class="logo-kicker">MOTA · TOWER OF A HUNDRED FLOORS</div>'+
        '<div class="logo-main gold-text">千层魔塔</div>'+
        '<div class="logo-main gold-text" style="font-size:74px;letter-spacing:.34em;margin-top:10px">恶念之塔</div>'+
        '<div class="logo-line"></div>'+
        '<div class="logo-sub">恶 可 封 · 不 可 杀</div>'+
      '</div>'+
      '<div class="title-menu title-menu-p46">'+
        '<div class="tm-ghead"><i></i><span>单 人 征 程</span><em>SOLO</em><b>本地存档 · 离线可玩</b></div>'+
        '<button class="btn gold title-btn main" data-act="new"><span class="tb-ico">启</span>'+
          '<span class="tb-tx"><span class="tb-tt">新 的 征 程</span><span class="tb-ts">从塔底第一层开始 · 一百层高塔</span></span><span class="tb-arw">›</span></button>'+
        '<button class="btn title-btn" data-act="continue"><span class="tb-ico">续</span>'+
          '<span class="tb-tx"><span class="tb-tt">继 续 征 程</span><span class="tb-ts" id="contSub">尚无存档</span></span><span class="tb-arw">›</span></button>'+
        '<button class="btn title-btn sub" data-act="soloRank"><span class="tb-ico sm">榜</span>'+
          '<span class="tb-tx"><span class="tb-tt">单 人 排 行 榜</span><span class="tb-ts">按最高到达层数排名 · 查看我的最好成绩</span></span>'+
          '<i class="newtag">NEW</i><span class="tb-arw">›</span></button>'+
        '<div class="tm-div"><i></i><span>联 机 模 式 · ONLINE</span><i></i></div>'+
        '<button class="btn title-btn mp" data-act="mp"><span class="tb-ico">联</span>'+
          '<span class="tb-tx"><span class="tb-tt">进 入 联 机 大 厅</span><span class="tb-ts">全服共享楼层 · 竞技场 1v1 · 全服排行榜</span></span>'+
          '<span class="mp-online"><b id="titleOnline">--</b><small>在线</small></span><span class="tb-arw">›</span></button>'+
        '<div class="tm-hint"><i></i>千层大厅 · 最多 30 人同层 · 队伍共斗不拆线</div>'+
        '<div class="tm-links"><button data-act="codex">传 承 图 鉴</button><i></i><button data-act="settings">设 置</button></div>'+
      '</div>'+
      '<div class="title-foot">一场关于恶念与善念的选择 · 十块石板 · 一百层高塔</div>'+
    '</div>';
  Screens.show(wrap);
  /* p107：启动期读档必须走安全读取 —— 微信内置浏览器禁用 localStorage 时会抛
     SecurityError，裸读会冒泡到 main.js 启动 catch，整页变成「载入失败」 */
  const saveRaw=SafeStore.get(SAVE_KEY);
  const has=!!saveRaw;
  const saveInfo=has?SafeStore.json(SAVE_KEY,null):null;
  wrap.querySelector('#contSub').textContent=has?('续上次 · 第 '+((saveInfo&&saveInfo.floor)||1)+' 层'):'尚无存档';
  wrap.querySelector('[data-act=continue]').disabled=!has;
  // p46：标题页显示联机在线人数（只握手，不进入大厅）
  SoloRank.bind();
  if(typeof MP!=='undefined') MP.watchTitleOnline();
  if(S.started) setTimeout(function(){ if(S.started && typeof SoloRank!=='undefined') SoloRank.report(); }, 1200);
  wrap.addEventListener('click',e=>{
    const b=e.target.closest('[data-act]'); if(!b) return;
    Audio2.start(); Audio2.click();
    const a=b.dataset.act;
    if(a==='new'){
      if(has){
        Screens.confirm({title:'重新开始',sub:'旧存档将被覆盖',body:'<div style="text-align:center;font-size:27px;line-height:1.7;color:#e8d8bd">确定从第一层重新开始吗？</div>',ok:'重新开始',cancel:'取消',onOk:startNewGame});
      }else startNewGame();
    }else if(a==='continue'){
      if(load()){
        Audio2.setMuted(S.muted);
        /* p69：旧档没有昵称，进入时补一次并写回存档 */
        if(!S.name){
          Screens.pickName(function(n){ S.name=n; save(); Screens.home(); },{old:true});
        }else Screens.home();
      } else toast('存档读取失败');
    }else if(a==='soloRank'){
      SoloRank.fetch(1);
    }else if(a==='mp'){
      if(typeof MP!=='undefined') MP.openLobby();
    }else if(a==='codex'){
      Screens.codex('title');
    }else if(a==='settings'){ Screens.settings('title'); }
  });
  titleFx();
};
function titleFx(){
  const c=document.getElementById('titleFx'); if(!c) return;
  const ctx=c.getContext('2d');
  const ps=[];
  for(let i=0;i<46;i++) ps.push({x:Math.random()*1080,y:Math.random()*1920,v:18+Math.random()*40,s:1+Math.random()*2.4,a:Math.random()});
  let t=0;
  function loop(){
    if(!document.getElementById('titleFx')){ Screens.titleRaf=0; return; }
    t+=0.016;
    ctx.clearRect(0,0,1080,1920);
    for(const p of ps){
      p.y-=p.v*0.016; p.x+=Math.sin(t+p.a*9)*0.4;
      if(p.y<-20){ p.y=1940; p.x=Math.random()*1080; }
      const g=ctx.createRadialGradient(p.x,p.y,0,p.x,p.y,p.s*4);
      g.addColorStop(0,'rgba(255,210,140,'+(0.55+Math.sin(t*3+p.a*8)*0.25)+')');
      g.addColorStop(1,'rgba(255,120,40,0)');
      ctx.fillStyle=g;
      ctx.beginPath(); ctx.arc(p.x,p.y,p.s*4,0,7); ctx.fill();
    }
    Screens.titleRaf=requestAnimationFrame(loop);
  }
  Screens.titleRaf=requestAnimationFrame(loop);
}

/* ---------- 主页 ---------- */
Screens.home=function(){
  Screens.clearUI();
  const st=playerStats();
  const hd=heroDef(S.hero);
  const wrap=el('div','screen show');
  const set=equipSetCounts().sort((a,b)=>b.count-a.count)[0];
  wrap.innerHTML=
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);background-position:center 30%"></div>'+
    '<div class="bgdimmer"></div>'+
    '<div class="home-head"><h2 class="gold-text">千 层 魔 塔</h2><div class="sub">第 '+S.floor+' 层 · '+themeName(S.floor)+'</div></div>'+
    '<div class="panel hero-card">'+
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
      '<div class="hero-row">'+
        '<div class="hero-orb"><canvas id="heroMini" width="300" height="300"></canvas></div>'+
        '<div class="hero-meta">'+
          '<div class="hero-name">'+hd.name+' <span class="hero-title-sub">· '+hd.title+'</span></div>'+
          '<div class="hero-power">战力 '+fmt(power())+(typeof Skills!=='undefined'&&Skills.powerBonus()>0?'（含战技 +'+fmt(Skills.powerBonus())+'）':'')+(set&&set.count>=2?' · 套装「'+set.name+'」'+set.count+'件':'')+'</div>'+
          '<div class="hero-quote">"'+hd.quote+'"</div>'+
          '<div class="hero-passive" style="border-color:'+hexA(hd.tone,0.32)+'">被动 · '+hd.passive.name+' · '+hd.passive.desc+'</div>'+
        '</div>'+
      '</div>'+
      '<div class="stat-grid">'+
        statCell('生命',fmt(st.hpMax))+statCell('攻击',fmt(st.atkMin)+'~'+fmt(st.atkMax))+
        statCell('防御',fmt(st.defMin)+'~'+fmt(st.defMax))+statCell('攻速',st.spd+' / 暴击 '+st.crit+'%')+
        statCell('金币',fmt(S.gold))+statCell('钻石',String(S.diamond))+
      '</div>'+
    '</div>'+
    '<div class="progress-line"><span>登塔进度</span><span class="progress-bar"><i style="width:'+clamp(S.maxFloor,0,100)+'%"></i></span><span style="color:#f0c478">'+S.maxFloor+' / 100</span></div>'+
    '<div class="home-info">'+
      '<span>石板 '+countTablets()+' / 10</span><span>遗物 '+countRelics()+' / 8</span><span>抉择 '+(S.votes||[]).length+'</span><span>'+(S.clearedGame?'已登顶':'未登顶')+'</span>'+
    '</div>'+
      '<div class="home-menu">'+
      '<button class="btn gold wide" data-act="map"><span>进 入 高 塔</span><span class="sub">'+(S.floor>=100?'塔顶 · 决战之地':floorName(S.floor))+'</span></button>'+
      '<button class="btn" data-act="mp"><span>联 机 · 千 层 大 厅</span><span class="sub">同层共享 · 组队共斗</span></button>'+
      '<button class="btn" data-act="bag">行 囊</button>'+
      '<button class="btn" data-act="shop">商 店</button>'+
      '<button class="btn" data-act="floors">楼层传送</button>'+
      '<button class="btn" data-act="commissions">塔中委托'+(typeof Sys!=='undefined'&&Sys.claimableCount()?'<i class="dot-badge"></i>':'')+'</button>'+
      '<button class="btn" data-act="talents">天 赋</button>'+
      '<button class="btn" data-act="skills">战 技</button>'+
      '<button class="btn" data-act="forge">锻 造</button>'+
      '<button class="btn" data-act="codex">传承图鉴</button>'+
      '<button class="btn ghost" data-act="settings">设 置</button>'+
      '<button class="btn ghost" data-act="title">返回主页</button>'+
    '</div>';
  Screens.show(wrap);
  /* p72：英雄卡高度随字号变化，进度与信息条按实际卡底排版，避免被卡片和菜单遮住 */
  const heroCard=wrap.querySelector('.hero-card');
  const pline=wrap.querySelector('.progress-line');
  const hinfo=wrap.querySelector('.home-info');
  const placeInfo=function(){
    if(!heroCard||!pline||!hinfo||!heroCard.isConnected) return;
    const top=heroCard.offsetTop+heroCard.offsetHeight+20;
    pline.style.top=top+'px';
    hinfo.style.top=(top+pline.offsetHeight+14)+'px';
  };
  placeInfo();
  setTimeout(placeInfo,80);
  setTimeout(placeInfo,360);
  window.addEventListener('resize',placeInfo);
  const mini=wrap.querySelector('#heroMini').getContext('2d');
  Art.drawHeroPortrait(mini,Art.heroCutoutKey(S.hero),150,150,288,{ring:hexA(hd.tone,0.72),zoom:hd.id==='sheng'?1.2:1});
  document.addEventListener('art:ready',()=>{
    if(!mini.canvas.isConnected) return;
    Art.drawHeroPortrait(mini,Art.heroCutoutKey(S.hero),150,150,288,{ring:hexA(hd.tone,0.72),zoom:hd.id==='sheng'?1.2:1});
  },{once:true});
  wrap.addEventListener('click',e=>{
    const b=e.target.closest('[data-act]'); if(!b) return;
    Audio2.click();
    const a=b.dataset.act;
    if(a==='map') Screens.map();
    else if(a==='mp'){ if(typeof MP!=='undefined') MP.openLobby(); }
    else if(a==='bag') Screens.bag(true);
    else if(a==='shop') Screens.shop(true);
    else if(a==='floors') Screens.floorSelect(true);
    else if(a==='commissions'){ if(typeof Sys!=='undefined') Sys.showCommissions(true); }
    else if(a==='talents') Screens.talents(true);
    else if(a==='skills'){ if(typeof Screens.skills==='function') Screens.skills(true); }
    else if(a==='forge'){ if(typeof Forge!=='undefined') Forge.open(true); }
    else if(a==='codex') Screens.codex(true);
    else if(a==='settings') Screens.settings(true);
    else if(a==='title'){ save(); Screens.title(); }
  });
};
function statCell(k,v){ return '<div class="stat-cell"><span class="k">'+k+'</span><span class="v">'+v+'</span></div>'; }
Screens.map=function(){
  Screens.clearUI();
  MapScreen.open({silent:false});
};

/* ---------- 通用覆盖层 ---------- */
function sheet(title,sub,bodyHTML,opts){
  opts=opts||{};
  const wrap=el('div','screen show');
  wrap.style.background='rgba(6,4,3,.92)';
  wrap.innerHTML=
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);opacity:.16"></div>'+
    '<div class="bgdimmer" style="background:linear-gradient(180deg,rgba(5,3,2,.92),rgba(5,3,2,.8))"></div>'+
    '<div class="sheet-inner" style="position:absolute;inset:0;display:flex;flex-direction:column;padding:70px 44px 44px">'+
      '<div style="display:flex;align-items:flex-end;justify-content:space-between;margin-bottom:26px">'+
        '<div><div style="font-size:56px;letter-spacing:.2em" class="gold-text">'+title+'</div><div class="sheet-sub">'+(sub||'')+'</div></div>'+
        '<button class="iconbtn" data-close>✕</button>'+
      '</div>'+
      (opts.top||'')+
      '<div class="'+((opts.top)?'':'')+'" id="sheetBody" style="flex:1;min-height:0;display:flex;flex-direction:column;margin-top:8px">'+bodyHTML+'</div>'+
      (opts.foot||'')+
    '</div>';
  Screens.pushOverlay(wrap);
  wrap.querySelector('[data-close]').onclick=()=>{ Audio2.click(); close(); };
  function close(){
    if(wrap._closed) return;
    wrap._closed=true;
    /* p103：关闭回调先于默认返回逻辑执行（如恢复被行囊隐藏的地图悬浮入口） */
    if(opts.onClosed){ try{ opts.onClosed(); }catch(e){} }
    Screens.removeEsc(wrap._escFn);
    Screens.popOverlay();
    /* p61.1：行囊等面板关闭后恢复聊天悬浮球 */
    if(wrap._hideFab&&typeof Social!=='undefined'&&Social.fab) Social.fab.style.display='';
    if(opts.onClose){ try{ opts.onClose(); }catch(e){} return; }
    if(opts.parent==='home') Screens.home();
    else if(opts.parent==='title') Screens.title();
    else if(MapScreen.running) updateHUD();
  }
  wrap._escFn=Screens.pushEsc(()=>{ close(); return true; });
  wrap._close=close;
  return wrap;
}

/* ---------- 行囊 ---------- */
Screens.bag=function(fromHome){
  const tabs=[['equip','装备'],['potion','药水'],['key','钥匙'],['scroll','卷轴'],['chest','宝箱'],['relic','遗物'],['tablet','石板']];
  let tab='equip';
  let bagSort='power';
  const st=playerStats();
  const hd=heroDef(S.hero);
  const wrap=sheet('行 囊','背 包 与 装 备 · 战 力 '+fmt(power()),
    '<div class="bag-wrap">'+
      '<div class="bag-stage">'+
        '<div class="bag-slots left" id="slotsL"></div>'+
        '<div class="bag-hero">'+
          '<div class="bag-hero-halo"></div>'+
          '<img id="bagHeroImg" class="bag-hero-img" src="art/hero_full_'+S.hero+'.png?v='+ART_VER+'" alt="'+hd.name+'">'+
          '<canvas id="bagHeroFallback" class="bag-hero-img" width="420" height="660" style="display:none"></canvas>'+
          '<div class="bag-hero-name" style="color:'+hd.tone+'">'+hd.name+'</div>'+
          '<div class="bag-hero-sub">'+hd.title+' · Lv.'+(S.level||1)+'</div>'+
        '</div>'+
        '<div class="bag-slots right" id="slotsR"></div>'+
      '</div>'+
      '<div class="bag-setline">'+
        '<span>套装：'+(equipSetCounts().map(s=>s.name+' '+s.count+'件').join(' · ')||'无')+'</span>'+
        '<span>'+countTablets()+'/10 石板 · '+countRelics()+'/8 遗物</span>'+
      '</div>'+
      '<div class="tabbar" id="bagTabs"></div>'+
      '<div class="shop-frow" id="bagSort" style="margin:12px 0 0"></div>'+
      '<div class="bag-tools">'+
        '<div class="bag-count" id="bagCount"></div>'+
        '<div class="bag-actions">'+
          '<button class="btn sm ghost" id="equipBest">一键装备</button>'+
          '<button class="btn sm ghost" id="drinkAll">一键喝药</button>'+
          '<button class="btn sm ghost" id="openAll">一键开箱</button>'+
          '<button class="btn sm ghost" id="sellLow">卖白绿</button>'+
          '<button class="btn sm gold" id="openForge">锻 造</button>'+
        '</div>'+
      '</div>'+
      '<div class="list bag-grid" id="bagList"></div>'+
    '</div>',
    {parent:fromHome?'home':'',top:'<div class="bag-top"><span class="bag-cur"><i class="bc-gold"></i>'+fmt(S.gold)+'</span><span class="bag-cur"><i class="bc-dia"></i>'+fmt(S.diamond)+'</span><span class="bag-cur dim">战力 '+fmt(power())+'</span></div>',
      onClosed:()=>{ document.body.classList.remove('bag-open'); }});
  /* p103：窄屏行囊占满全宽，打开时隐藏竞技场地图的「摆摊 / 观战」悬浮入口，关闭后恢复 */
  document.body.classList.add('bag-open');
  /* p61.1：行囊打开时隐藏聊天悬浮球，避免压住左列装备卡 */
  if(typeof Social!=='undefined'&&Social.fab){ Social.fab.style.display='none'; wrap._hideFab=true; }
  const slotL=wrap.querySelector('#slotsL');
  const slotR=wrap.querySelector('#slotsR');
  const list=wrap.querySelector('#bagList');
  const tabBar=wrap.querySelector('#bagTabs');
  const bagSub=wrap.querySelector('.gold-text')?wrap.querySelector('.gold-text').nextElementSibling:null;
  function refreshPower(){ if(bagSub) bagSub.textContent='背 包 与 装 备 · 战 力 '+fmt(power()); }
  tabBar.innerHTML=tabs.map(t=>'<div class="tab'+(t[0]===tab?' on':'')+'" data-tab="'+t[0]+'">'+t[1]+'</div>').join('');
  tabBar.onclick=e=>{
    const t=e.target.closest('[data-tab]'); if(!t) return;
    tab=t.dataset.tab; Audio2.click();
    tabBar.querySelectorAll('.tab').forEach(x=>x.classList.toggle('on',x.dataset.tab===tab));
    renderList();
  };
  function slotCard(slot){
    const it=S.equipped[slot];
    const d=el('div','bag-slot'+(it?'':' empty'));
    d.innerHTML='<div class="bs-label">'+SLOT_NAME[slot]+'</div>';
    if(it){
      const tpl=eqTpl(it.tplId);
      const icWrap=el('div','bs-ic');
      icWrap.appendChild(iconEl('equip',equipIconMeta(tpl),60));
      d.appendChild(icWrap);
      const nm=el('div','bs-name',tpl.name);
      nm.style.color=RARITY[tpl.rarity].color;
      d.appendChild(nm);
      if(it.enh) d.appendChild(el('div','bs-enh','+'+it.enh));
      d.onclick=()=>openEquip(it,'eq');
    }else{
      d.appendChild(el('div','bs-plus','＋'));
      d.appendChild(el('div','bs-name','未装备'));
      d.onclick=()=>toast('该部位尚未装备');
    }
    return d;
  }
  function renderSlots(){
    slotL.innerHTML=''; slotR.innerHTML='';
    ['weapon','armor','shoe'].forEach(x=>slotL.appendChild(slotCard(x)));
    ['helmet','necklace','ring'].forEach(x=>slotR.appendChild(slotCard(x)));
    refreshPower();
  }
  const heroImg=wrap.querySelector('#bagHeroImg');
  const heroFb=wrap.querySelector('#bagHeroFallback');
  heroImg.onload=()=>{ heroImg.style.display=''; heroFb.style.display='none'; };
  heroImg.onerror=()=>{
    heroImg.style.display='none';
    heroFb.style.display='';
    const c=heroFb.getContext('2d');
    c.clearRect(0,0,heroFb.width,heroFb.height);
    Art.drawHeroFigure(c,Art.heroCutoutKey(S.hero),heroFb.width/2,heroFb.height-18,heroFb.height*0.92,0,{hero:S.hero,dir:'down',state:'idle'});
  };
  function renderBagSort(){
    const box=wrap.querySelector('#bagSort');
    box.innerHTML='';
    if(tab!=='equip') return;
    const label=el('span','shop-flabel','排序');
    box.appendChild(label);
    [['power','战力'],['rarity','品质'],['type','部位'],['name','名称']].forEach(([v,t])=>{
      const b=el('div','tab'+(bagSort===v?' on':''),t);
      b.onclick=()=>{ bagSort=v; Audio2.click(); renderBagSort(); renderList(); };
      box.appendChild(b);
    });
  }
  function renderList(){
    renderBagSort();
    const items=[];
    S.bag.forEach((b,i)=>{ if(b.kind===tab) items.push({b,i}); });
    if(tab==='key'){
      list.innerHTML='';
      DB.keys.items.forEach(k=>{
        const n=countKey(k.id);
        list.appendChild(rowFor({kind:'key',id:k.id,count:n},-1,k));
      });
      wrap.querySelector('#bagCount').textContent='钥匙用于进入对应颜色的洞窟';
      return;
    }
    if(tab==='relic'||tab==='tablet'){
      list.innerHTML='';
      const defs = tab==='relic'?DB.story.relics:DB.story.tablets;
      defs.forEach((def,i)=>{
        const owned=S.bag.find(b=>b.kind===tab&&b.id===(def.idx!=null?def.idx:i));
        const d=el('div','item-card bag-cell');
        const ic=owned?iconEl(tab,{idx:def.idx!=null?def.idx:i},64):iconEl('bag',{},64);
        ic.style.filter=owned?'':'grayscale(1) brightness(.5)';
        d.appendChild(ic);
        const tx=el('div','item-tx');
        tx.innerHTML='<div class="item-nm '+(owned?'r4':'')+'" style="'+(owned?'':'color:#6a5a46')+'">'+(owned?def.name:'？？？')+'</div>'+
          '<div class="item-sub">'+(owned?(def.story||'').slice(0,28)+'…':'尚未寻得')+'</div>';
        d.appendChild(tx);
        if(owned) d.onclick=()=>{ Story.plaque({name:def.name,kind:tab,idx:def.idx,lines:tab==='relic'?[def.story]:def.lines}); };
        list.appendChild(d);
      });
      wrap.querySelector('#bagCount').textContent=tab==='relic'?'遗物：'+countRelics()+' / 8':'石板：'+countTablets()+' / 10';
      return;
    }
    list.innerHTML='';
    items.sort((a,b)=>{
      if(tab==='equip'){
        const ta=eqTpl(a.b.tplId),tb=eqTpl(b.b.tplId);
        if(bagSort==='power') return itemPower(b.b)-itemPower(a.b);
        if(bagSort==='type') return ta.type.localeCompare(tb.type)||tb.rarity-ta.rarity;
        if(bagSort==='name') return ta.name.localeCompare(tb.name,'zh');
        return tb.rarity-ta.rarity || ta.type.localeCompare(tb.type);
      }
      return (a.b.id||0)-(b.b.id||0);
    });
    if(!items.length){
      list.innerHTML='<div class="empty-tip" style="padding:60px 0">空空如也</div>';
    }
    items.forEach(({b,i})=>list.appendChild(rowFor(b,i)));
    const cnt=items.reduce((a,b)=>a+b.b.count,0);
    wrap.querySelector('#bagCount').textContent=tab==='scroll'
      ? ('卷轴 '+cnt+' 张 · 到达对应层数后点击囚笼石门使用')
      : ('共 '+cnt+' 件 · 背包 '+S.bag.length+' 格');
  }
  function rowFor(b,i,keyDef){
    const d=el('div','item-card bag-cell');
    let ic,title,sub,pill;
    if(b.kind==='equip'){
      const tpl=eqTpl(b.tplId);
      ic=iconEl('equip',equipIconMeta(tpl),64);
      const enh=b.enh?(' <span style="color:#8ee67e">+'+b.enh+'</span>'):'';
      title='<span class="'+RARITY[tpl.rarity].cls+'">'+tpl.name+'</span>'+enh;
      // 与已装备的对比（战力差）
      const cur=S.equipped[tpl.type];
      const diff=itemPower(b)-(cur?itemPower(cur):0);
      const cmpTxt=cur?(diff>0?'<span style="color:#8ed178"> ▲'+fmt(diff)+'</span>':diff<0?'<span style="color:#ef5f42"> ▼'+fmt(-diff)+'</span>':'<span style="color:#8a7356"> ±0</span>'):'<span style="color:#8ed178"> 可装备</span>';
      sub=(SLOT_NAME[tpl.type]||'')+' · '+statsLine(itemStats(b),true)+cmpTxt;
      pill=b.count>1?'×'+b.count:'';
      d.onclick=()=>openEquip(b,'bag',i);
    }else if(b.kind==='potion'){
      const p=potionDef(b.id||0);
      ic=iconEl('potion',{id:b.id||0,color:['#e8ecf2','#5fe07a','#4aa8ff','#b46cff','#ff9b45','#ff6ad5'][b.id||0]},64);
      title=p.name; sub='恢复 '+fmt(p.heal)+' 生命'; pill='×'+b.count;
      d.onclick=()=>{ const r=usePotionAt(i); if(r){ toast('恢复 '+fmt(r.healed)+' 生命'); Audio2.heal(); } renderList(); renderSlots(); };
    }else if(b.kind==='key'){
      ic=iconEl('key',{id:b.id,color:b.color},64);
      title=keyLabel(b.id); sub='洞窟通行凭证'; pill='×'+b.count;
      d.onclick=()=>toast('走到洞窟门口即可使用');
    }else if(b.kind==='chest'){
      ic=iconEl('chest',{level:b.id},64);
      title='宝箱 Lv'+b.id; sub='双击/点击开启'; pill='×'+b.count;
      d.onclick=()=>{
        const lv=clamp(b.id||1,1,99);
        // p49 G2：联机时宝箱开启走服务端凭据与结算
        if(typeof walletOnline==='function'&&walletOnline()&&typeof MP!=='undefined'&&MP.chestOpen){
          MP.chestOpen([{level:lv,count:1}],function(){ renderList(); renderSlots(); });
          return;
        }
        removeOneAt(i);
        const r=openChestRaw(lv);
        Audio2.coin();
        /* p63：主题化开箱动画（光柱 + 卡片翻出），替换原来的纯文字弹窗 */
        if(typeof P63!=='undefined'&&P63.chestReveal){
          P63.chestReveal({
            level:lv, title:'宝 箱 开 启',
            sub:'Lv.'+lv+' · '+P63.chestTheme(lv).name+'宝箱',
            cards:P63.rewardCards(r,lv),
            onClose:()=>{ renderList(); renderSlots(); }
          });
        }else{
          const lines=[];
          if(r.gold) lines.push('金币 +'+fmt(r.gold));
          if(r.diamond) lines.push('钻石 +'+r.diamond);
          r.potions.forEach(p=>lines.push(potionDef(p.id).name+' ×'+p.count));
          r.keys.forEach(k=>lines.push(keyLabel(k.id)+' ×'+k.count));
          r.equips.forEach(id=>lines.push('装备「'+eqTpl(id).name+'」'));
          Screens.modal({title:'宝箱开启',sub:'Lv'+b.id,body:'<div style="font-size:26px;line-height:1.9;text-align:center;color:#e8d8bd">'+(lines.join('<br>')||'只有灰尘…')+'</div>',buttons:[{label:'收下'}]});
        }
        renderList(); renderSlots();
      };
    }else if(b.kind==='scroll'){
      /* p63：卷轴单独归类，卡片直接给出用途与层数，点击弹出使用说明 */
      const def=INST_DUNGEONS[(b.id||1)-1]||{};
      ic=iconEl('scroll',{id:b.id},64);
      title=scrollName(b.id);
      sub=def.floor?('第 '+def.floor+' 层副本 · 开启囚笼石门'):'副本凭证';
      pill='×'+b.count;
      d.onclick=()=>Screens.scrollInfo(b);
    }else{
      ic=iconEl('bag',{},64); title='物品'; sub='';
    }
    d.appendChild(ic);
    const tx=el('div','item-tx','<div class="item-nm">'+title+'</div><div class="item-sub">'+sub+'</div>');
    d.appendChild(tx);
    if(pill) d.appendChild(el('div','item-cnt',pill));
    return d;
  }
  function openEquip(it,from,i){
    const tpl=eqTpl(it.tplId);
    const cur=from==='bag'?S.equipped[tpl.type]:null;
    const sIt=itemStats(it);
    const sCur=cur?itemStats(cur):null;
    const enh=it.enh||0;
    const cmp=(a,b)=>{
      const d=(a||0)-(b||0);
      return d===0?'<span style="color:#8a7356">±0</span>':d>0?'<span style="color:#8ed178">+'+fmt(d)+'</span>':'<span style="color:#ef5f42">'+fmt(d)+'</span>';
    };
    const rows=[
      ['生命',sIt.hp,sCur?sCur.hp:0],
      ['攻击',((sIt.atkMin+sIt.atkMax)/2),sCur?((sCur.atkMin+sCur.atkMax)/2):0],
      ['防御',((sIt.defMin+sIt.defMax)/2),sCur?((sCur.defMin+sCur.defMax)/2):0],
      ['攻速',sIt.spd,sCur?sCur.spd:0],
      ['暴击',sIt.crit,sCur?sCur.crit:0],
      ['幸运',sIt.luk,sCur?sCur.luk:0]
    ];
    const body='<div style="text-align:center;margin-bottom:16px"><span class="'+RARITY[tpl.rarity].cls+'" style="font-size:34px">'+tpl.name+'</span>'+(enh?'<span style="color:#8ee67e;font-size:32px"> +'+enh+'</span>':'')+
      '<div style="color:#8a7356;font-size:22px;margin-top:6px">'+SLOT_NAME[tpl.type]+' · '+rarityName(tpl.rarity)+' · '+tpl.setName+'套装</div>'+
      (cur?'<div style="color:#8a7356;font-size:21px;margin-top:4px">对比已装备「'+eqTpl(cur.tplId).name+'」'+(cur.enh?' +'+cur.enh:'')+'</div>':'')+
      '</div>'+
      '<div style="background:rgba(0,0,0,.3);border:1px solid rgba(200,150,80,.2);border-radius:12px;padding:16px 20px;font-size:24px;line-height:1.9">'+
        rows.map(r=>'<div style="display:flex;justify-content:space-between"><span style="color:#b69c78">'+r[0]+'</span><span>'+fmt(r[1])+' '+cmp(r[1],r[2])+'</span></div>').join('')+
        '<div style="margin-top:10px;font-size:21px;color:#c8a86a">'+setBonusText(tpl.setName?equipSetCounts().find(s=>s.name===tpl.setName)?.count||0:0,tpl.skill)+'</div>'+
        '<div style="margin-top:6px;font-size:21px;color:#8a7356">套装：'+tpl.setName+' · 大招「'+(tpl.skill||'—')+'」</div>'+
        '<div style="margin-top:6px;font-size:21px;color:#8ee67e">强化 +'+enh+' / +10 · 每级该件属性 +4%</div>'+
        (Array.isArray(it.affixes)&&it.affixes.length
          ? '<div style="margin-top:6px;font-size:21px;color:#c58cff">词条：'+it.affixes.map(a=>BuffEngine.affixText(a)).filter(Boolean).join(' · ')+'（同类只取最高）</div>'
          : '')+
      '</div>';
    const buttons=[];
    if(from==='bag'){
      const su=sellUnit(it.tplId,enh||0);
      buttons.push({label:'装 备',cls:'gold',fn:()=>{ const idx=S.bag.indexOf(it); if(idx>=0){ equipFromBag(idx); toast('已装备 '+tpl.name); Audio2.coin(); renderList(); renderSlots(); renderBagSort(); } }});
      buttons.push({label:'出 售 '+fmt(su.amount)+(su.cur==='diamond'?'钻':'金'),cls:'ghost',fn:()=>{ const idx=S.bag.indexOf(it); if(idx>=0){ const r=sellStack(idx); if(r){ toast('售出，获得 '+fmt(r.gold||0)+' 金 '+(r.diamond?fmt(r.diamond)+' 钻':'')); Audio2.coin(); renderList(); } } }});
    }else{
      buttons.push({label:'卸 下',cls:'ghost',fn:()=>{ unequip(tpl.type); renderSlots(); renderList(); toast('已卸下'); }});
    }
    if(enh<10){
      const cost=enhCost(it), dia=tpl.useDiamond?Math.max(1,Math.round(cost/260)):0;
      buttons.push({label:'强 化 +'+(enh+1)+' · '+(dia?dia+' 钻':fmt(cost)+' 金'),cls:'ghost',fn:()=>{
        const r=enhanceItem(it);
        if(!r.ok){ toast(r.msg); return false; }
        toast('强化成功 · +'+r.lv); Audio2.magic();
        setTimeout(()=>{ openEquip(it,from); },80);
      }});
    }else{
      buttons.push({label:'已 +10',cls:'ghost',fn:()=>{ toast('已达强化上限'); return false; }});
    }
    // 明确的关闭入口：与右上 × / 点遮罩 / ESC 等价
    buttons.push({label:'关 闭',cls:'ghost'});
    Screens.modal({title:'装备详情',sub:'',body,icon:{kind:'equip',meta:equipIconMeta(tpl)},buttons});
    renderSlots();
  }
  wrap.querySelector('#equipBest').onclick=()=>{
    let changed=0;
    for(let pass=0;pass<3;pass++){
      for(const slot of SLOTS){
        let bestIdx=-1,bestPow=-1;
        S.bag.forEach((b,i)=>{
          if(b.kind!=='equip'||!b.stats) return;
          const tpl=eqTpl(b.tplId);
          if(tpl.type!==slot) return;
          const p=equipPower(b.stats);
          if(p>bestPow){ bestPow=p; bestIdx=i; }
        });
        if(bestIdx<0) continue;
        const cur=S.equipped[slot];
        const curPow=cur?equipPower(cur.stats):-1;
        if(bestPow>curPow){ equipFromBag(bestIdx); changed++; }
      }
    }
    toast(changed?('已更换 '+changed+' 件装备'):'当前已是最强配置');
    Audio2.coin();
    renderSlots(); renderList();
  };
  wrap.querySelector('#drinkAll').onclick=()=>{
    const r=useAllPotions();
    toast(r?('恢复 '+fmt(r.total)+' 生命'):'不需要喝药');
    if(r) Audio2.heal();
    renderList(); renderSlots();
  };
  wrap.querySelector('#openAll').onclick=()=>{
    const r=openAllChests();
    if(r&&r.pending){ renderList(); renderSlots(); return; }
    if(!r.count){ toast('没有宝箱'); return; }
    Audio2.coin();
    /* p63：批量开箱同样走主题化开箱演出，卡片按实际掉落逐张翻出 */
    if(typeof P63!=='undefined'&&P63.chestReveal){
      const lv=(S.bag.find(x=>x&&x.kind==='chest')||{}).id||1;
      P63.chestReveal({
        level:lv, title:'开 启 ' + r.count + ' 个 宝 箱',
        sub:'批量开启 · 掉落已入行囊',
        cards:P63.rewardCards(r,lv),
        emptyText:'只有灰尘…',
        onClose:()=>{ renderList(); renderSlots(); }
      });
      renderList(); renderSlots();
      return;
    }
    Screens.modal({title:'开启 '+r.count+' 个宝箱',sub:'',body:'<div style="font-size:25px;line-height:1.9;color:#e8d8bd;text-align:center">'+
      '金币 +'+fmt(r.gold)+(r.diamond?'<br>钻石 +'+fmt(r.diamond):'')+(r.lines.length?'<br>'+r.lines.join('<br>'):'')+'</div>',buttons:[{label:'收下'}]});
    renderList(); renderSlots();
  };
  wrap.querySelector('#sellLow').onclick=()=>{
    Screens.confirm({title:'批量出售',sub:'白色 / 绿色装备',body:'<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">出售背包中所有普通与优秀品质的装备。</div>',ok:'出售',cancel:'取消',onOk:()=>{
      const r=sellEquipsByRarity([0,1]);
      toast(r.count?('售出 '+r.count+' 件，获得 '+fmt(r.gold)+' 金'):'没有可出售的装备');
      Audio2.coin(); renderList(); renderSlots();
    }});
  };
  wrap.querySelector('#openForge').onclick=()=>{
    Audio2.click();
    if(typeof Forge!=='undefined') Forge.open(fromHome, true);
  };
  renderSlots(); renderList();
  /* p63：行囊中央立绘待机呼吸 + 武器/光效随装备变化 */
  if(typeof P63!=='undefined'&&P63.bagHero) P63.bagHero(wrap);
};

/* p63：卷轴说明与使用入口（到达对应层数后点囚笼石门消耗 1 张） */
Screens.scrollInfo=function(b){
  const id=(b&&b.id)||1;
  const def=INST_DUNGEONS[id-1]||{};
  const have=countScroll(id);
  Screens.modal({
    title:scrollName(id),
    sub:def.floor?('第 '+def.floor+' 层 · 副本凭证'):'副本凭证',
    body:'<div style="font-size:26px;line-height:1.9;color:#e8d8bd;text-align:left">'+
      '<div style="color:#c58cff;font-weight:700;margin-bottom:8px">'+(def.name||'囚笼')+'</div>'+
      (def.desc?'<div style="color:#b69c78;font-size:23px;margin-bottom:10px">'+def.desc+'</div>':'')+
      '<div>持有：<b style="color:#ffe0a0">'+have+'</b> 张</div>'+
      '<div style="margin-top:12px">用法：到达第 <b style="color:#ffd06a">'+(def.floor||'?')+'</b> 层后，走到地图上的囚笼石门（副本入口）点击，消耗 1 张卷轴进入。</div>'+
      '<div style="margin-top:8px;color:#8a7356;font-size:22px">卷轴可在商店「卷轴」页购买，离开副本后一切重置。</div>'+
      '</div>',
    buttons:[{label:'知道了'}]
  });
};

/* ---------- 商店 ---------- */
Screens.shop=function(fromHome){
  let tab='equip';
  let rarityFilter=-1;
  let typeFilter='all';
  let keyword='';
  let sortMode='rarity';
  let page=0;
  const PAGE=18;
  const wrap=sheet('商 店','塔 中 商 人 · 只 认 金 币 与 钻 石',
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex:0 0 auto">'+
      '<div class="tabbar" style="flex:1" id="shopTabs">'+
        '<div class="tab on" data-tab="equip">装备</div><div class="tab" data-tab="potion">药水</div>'+
        '<div class="tab" data-tab="key">钥匙</div><div class="tab" data-tab="scroll">卷轴</div>'+
      '</div>'+
    '</div>'+
    '<div class="shop-filter-wrap" id="shopFilters"></div>'+
    '<div class="list" id="shopList" style="flex:1;min-height:0"></div>'+
    '<div class="shop-pager" id="shopPager"></div>'+
    '<div class="shop-wallet">'+
      '<span>金币 <b style="color:#f0c070" id="shopGold">'+fmt(S.gold)+'</b></span>'+
      '<span>钻石 <b style="color:#7fe8ff" id="shopDiamond">'+S.diamond+'</b></span>'+
      '<span style="color:#6a5a46">价格随品质递增 · 彩装需钻石</span>'+
      '<button class="btn sm ghost" id="shopLedger" style="margin-left:auto">账 单</button>'+
    '</div>',
    {parent:fromHome?'home':''});
  const tabsEl=wrap.querySelector('#shopTabs');
  const ledgerBtn=wrap.querySelector('#shopLedger');
  if(ledgerBtn) ledgerBtn.onclick=()=>{ Audio2.click(); if(typeof MP!=='undefined'&&MP.openLedger) MP.openLedger(); };
  const filters=wrap.querySelector('#shopFilters');
  const list=wrap.querySelector('#shopList');
  const pager=wrap.querySelector('#shopPager');
  tabsEl.onclick=e=>{
    const t=e.target.closest('[data-tab]'); if(!t) return;
    tab=t.dataset.tab; Audio2.click(); page=0;
    tabsEl.querySelectorAll('.tab').forEach(x=>x.classList.toggle('on',x.dataset.tab===tab));
    renderFilters(); render();
  };
  function chipRow(label,items,cur,onPick,colorOf){
    const row=el('div','shop-frow');
    if(label) row.appendChild(el('span','shop-flabel',label));
    items.forEach(([val,txt])=>{
      const b=el('div','tab'+(cur===val?' on':''),txt);
      if(colorOf) b.style.color=colorOf(val,txt);
      b.onclick=()=>{ onPick(val); Audio2.click(); renderFilters(); render(); };
      row.appendChild(b);
    });
    filters.appendChild(row);
  }
  function renderFilters(){
    filters.innerHTML='';
    if(tab!=='equip') return;
    const search=el('div','shop-search');
    search.innerHTML='<span style="color:#8a7356;font-size:22px">搜</span>';
    const inp=document.createElement('input');
    inp.id='shopSearch';
    inp.placeholder='模糊搜索：名称 / 套装 / 部位';
    inp.value=keyword;
    inp.oninput=()=>{ keyword=inp.value.trim(); page=0; render(); };
    search.appendChild(inp);
    filters.appendChild(search);
    chipRow('部位',[['all','全部'],['weapon','武器'],['armor','衣服'],['helmet','帽子'],['shoe','鞋子'],['necklace','项链'],['ring','戒指']],typeFilter,v=>{typeFilter=v;page=0;});
    const rarities=[['-1','全部']].concat(RARITY.map((r,i)=>[String(i),r.name]));
    chipRow('品质',rarities.map(([v,t])=>[v,t]),String(rarityFilter),(v)=>{rarityFilter=parseInt(v,10);page=0;},(v)=>{
      const r=parseInt(v,10);
      return r<0?'#b69c78':RARITY[r].color;
    });
    chipRow('排序',[['rarity','品质'],['priceAsc','价格↑'],['priceDesc','价格↓'],['type','部位'],['name','名称']],sortMode,(v)=>{sortMode=v;page=0;});
  }
  function priceVal(tpl){ return tpl.useDiamond? tpl.price*10000 : tpl.price; }
  function sortEquips(arr){
    const typeOrder={weapon:0,armor:1,helmet:2,shoe:3,necklace:4,ring:5};
    const cmp={
      rarity:(a,b)=>b.rarity-a.rarity||(typeOrder[a.type]-typeOrder[b.type])||a.name.localeCompare(b.name),
      priceAsc:(a,b)=>priceVal(a)-priceVal(b)||b.rarity-a.rarity,
      priceDesc:(a,b)=>priceVal(b)-priceVal(a)||b.rarity-a.rarity,
      type:(a,b)=>(typeOrder[a.type]-typeOrder[b.type])||b.rarity-a.rarity||a.name.localeCompare(b.name),
      name:(a,b)=>a.name.localeCompare(b.name,'zh')
    };
    return arr.sort(cmp[sortMode]||cmp.rarity);
  }
  function priceTag(tpl){
    return tpl.useDiamond?('◆ '+tpl.price):('● '+fmt(tpl.price));
  }
  function matchEquip(tpl){
    if(typeFilter!=='all'&&tpl.type!==typeFilter) return false;
    if(rarityFilter>=0&&tpl.rarity!==rarityFilter) return false;
    if(keyword){
      const k=keyword.toLowerCase();
      const hay=(tpl.name+' '+tpl.setName+' '+SLOT_NAME[tpl.type]+' '+RARITY[tpl.rarity].name).toLowerCase();
      if(!hay.includes(k)) return false;
    }
    return true;
  }
  function rowsOf(){
    if(tab==='equip') return DB.equips.items.filter(matchEquip);
    if(tab==='potion') return DB.potions.items.slice();
    if(tab==='key') return DB.keys.items.slice();
    return INST_DUNGEONS.slice();
  }
  function renderPager(total){
    pager.innerHTML='';
    if(total<=PAGE){ return; }
    const pages=Math.ceil(total/PAGE);
    const prev=el('button','btn sm ghost','上一页');
    prev.disabled=page<=0;
    prev.onclick=()=>{ if(page>0){ page--; Audio2.click(); render(); } };
    const info=el('span','shop-pinfo','第 '+(page+1)+' / '+pages+' 页 · 共 '+total+' 件');
    const next=el('button','btn sm ghost','下一页');
    next.disabled=page>=pages-1;
    next.onclick=()=>{ if(page<pages-1){ page++; Audio2.click(); render(); } };
    pager.appendChild(prev); pager.appendChild(info); pager.appendChild(next);
  }
  function afford(diamond,price){ return diamond ? S.diamond>=price : S.gold>=price; }
  /* p49 G2：联机时购买走服务端意图，客户端只发“买什么” */
  function walletShop(){ return typeof walletOnline==='function' && walletOnline(); }
  function buyEquip(tpl){
    if(walletShop()){
      MP.buy('equip',tpl.id,1,function(res){ if(!res||!res.ok) return; Audio2.coin(); renderWallet(); render(); });
      return true;
    }
    if(tpl.useDiamond){ if(!spend(0,tpl.price)){ toast('钻石不足'); return false; } }
    else if(!spend(tpl.price,0)){ toast('金币不足'); return false; }
    addEquip(tpl.id); toast('购得 '+tpl.name); Audio2.coin(); renderWallet(); render(); return true;
  }
  function buyPotion(p){
    if(walletShop()){
      MP.buy('potion',p.id,1,function(res){ if(!res||!res.ok) return; Audio2.coin(); renderWallet(); render(); });
      return true;
    }
    if(!spend(p.price,0)){ toast('金币不足'); return false; }
    addPotion(p.id,1); toast('购得 '+p.name); Audio2.coin(); renderWallet(); render(); return true;
  }
  function buyKey(k){
    const diamond=!!KEY_DIAMOND[k.id], price=KEY_PRICES[k.id];
    if(walletShop()){
      MP.buy('key',k.id,1,function(res){ if(!res||!res.ok) return; Audio2.coin(); renderWallet(); render(); });
      return true;
    }
    if(diamond){ if(!spend(0,price)){ toast('钻石不足'); return false; } }
    else if(!spend(price,0)){ toast('金币不足'); return false; }
    addKey(k.id,1); toast('购得 '+keyLabel(k.id)); Audio2.coin(); render(); renderWallet(); return true;
  }
  function buyScroll(i,d0){
    if(walletShop()){
      MP.buy('scroll',i+1,1,function(res){ if(!res||!res.ok) return; Audio2.coin(); renderWallet(); render(); });
      return true;
    }
    if(d0.diamond){ if(!spend(0,d0.price)){ toast('钻石不足'); return false; } }
    else if(!spend(d0.price,0)){ toast('金币不足'); return false; }
    addScroll(i+1,1); toast('购得 '+d0.name+'卷轴'); Audio2.coin(); render(); renderWallet(); return true;
  }
  function cmpTag(a,b){
    const d=(a||0)-(b||0);
    return d===0?'<span style="color:#8a7356">±0</span>':d>0?'<span style="color:#8ed178">+'+fmt(d)+'</span>':'<span style="color:#ef5f42">'+fmt(d)+'</span>';
  }
  function shopEquipDetail(tpl){
    const cur=S.equipped[tpl.type];
    const sCur=cur?itemStats(cur):null;
    const val=(a,b)=>((a||0)+(b||0))/2;
    const rows=[
      ['生命',tpl.hp.max,sCur?sCur.hp:0],
      ['攻击',val(tpl.atk.min,tpl.atk.max),sCur?val(sCur.atkMin,sCur.atkMax):0],
      ['防御',val(tpl.def.min,tpl.def.max),sCur?val(sCur.defMin,sCur.defMax):0],
      ['攻速',tpl.spd.max,sCur?sCur.spd:0],
      ['暴击',tpl.crit.max,sCur?sCur.crit:0],
      ['幸运',tpl.luk.max,sCur?sCur.luk:0]
    ];
    const body='<div class="shop-detail-head">'+
        '<div class="sdh-ic" id="sdhIc"></div>'+
        '<div class="sdh-tx"><div class="'+RARITY[tpl.rarity].cls+'" style="font-size:34px">'+tpl.name+'</div>'+
        '<div class="sdh-sub">'+rarityName(tpl.rarity)+' · '+SLOT_NAME[tpl.type]+(tpl.type==='weapon'?(' · '+WEAPON_KIND_NAME[weaponKindOf(tpl)]):'')+' · '+tpl.setName+'套</div>'+
        (cur?'<div class="sdh-sub">对比已装备「'+eqTpl(cur.tplId).name+'」</div>':'<div class="sdh-sub">当前部位未装备</div>')+
        '</div></div>'+
      '<div class="shop-detail-stats">'+rows.map(r=>'<div class="sds-row"><span>'+r[0]+'</span><b>'+fmt(r[1])+' '+cmpTag(r[1],r[2])+'</b></div>').join('')+
      '<div class="sds-set">'+setBonusText(tpl.setName?((equipSetCounts().find(s=>s.name===tpl.setName)||{}).count||0):0,tpl.skill)+'</div>'+
      '<div class="sds-note">套装：'+tpl.setName+' · 大招「'+(tpl.skill||'—')+'」</div></div>';
    const btn={label:'购 买 · '+priceTag(tpl),cls:'gold',fn:()=>buyEquip(tpl)};
    const m=Screens.modal({title:'商 品 详 情',sub:SLOT_NAME[tpl.type]+' · '+rarityName(tpl.rarity),body,buttons:[btn,{label:'关 闭',cls:'ghost'}]});
    const box=m.querySelector('#sdhIc'); if(box) box.appendChild(iconEl('equip',equipIconMeta(tpl),118));
  }
  function shopSimpleDetail(kind,item){
    let title,sub,lines,btn,iconMeta;
    if(kind==='potion'){
      title=item.name; sub='药水 · 恢复 '+fmt(item.heal)+' 生命';
      lines=['持有 '+countOf('potion',item.id)+' 瓶','价格 '+priceTag({price:item.price,useDiamond:false})];
      iconMeta={kind:'potion',meta:{id:item.id}};
      btn={label:'购 买 · '+priceTag({price:item.price,useDiamond:false}),cls:'gold',fn:()=>buyPotion(item)};
    }else if(kind==='key'){
      title=keyLabel(item.id); sub='洞窟通行凭证 · '+item.name;
      lines=['持有 '+countKey(item.id)+' 把',item.id===6?'塔顶之锁的备用钥匙':'开启 '+item.name+'之门', '价格 '+(KEY_DIAMOND[item.id]?'◆ ':'● ')+fmt(KEY_PRICES[item.id])];
      iconMeta={kind:'key',meta:{id:item.id,color:item.color}};
      btn={label:'购 买 · '+(KEY_DIAMOND[item.id]?'◆ ':'● ')+fmt(KEY_PRICES[item.id]),cls:'gold',fn:()=>buyKey(item)};
    }else{
      title=item.name+'卷轴'; sub='副本凭证 · 第 '+item.floor+' 层';
      lines=['第 '+item.floor+' 层使用',item.desc,'价格 '+(item.diamond?'◆ ':'● ')+fmt(item.price)];
      iconMeta={kind:'scroll',meta:{id:item.idx}};
      btn={label:'购 买 · '+(item.diamond?'◆ ':'● ')+fmt(item.price),cls:'gold',fn:()=>buyScroll(item.idx-1,item)};
    }
    const body='<div class="shop-detail-head"><div class="sdh-ic" id="sdhIc"></div><div class="sdh-tx">'+
      '<div style="font-size:34px;color:#f4e6ca">'+title+'</div><div class="sdh-sub">'+sub+'</div></div></div>'+
      '<div class="shop-detail-stats">'+lines.map(x=>'<div class="sds-line">'+x+'</div>').join('')+'</div>';
    const m=Screens.modal({title:'商 品 详 情',sub,body,buttons:[btn,{label:'关 闭',cls:'ghost'}]});
    const box=m.querySelector('#sdhIc'); if(box) box.appendChild(iconEl(iconMeta.kind,iconMeta.meta,118));
  }
  function render(){
    list.innerHTML='';
    const all=rowsOf();
    const total=all.length;
    if(tab==='equip') sortEquips(all);
    const pages=Math.max(1,Math.ceil(total/PAGE));
    if(page>=pages) page=pages-1;
    if(page<0) page=0;
    const slice=all.slice(page*PAGE,page*PAGE+PAGE);
    if(!total){
      list.innerHTML='<div class="empty-tip" style="padding:70px 0">没有符合条件的商品</div>';
    }
    if(tab==='equip'){
      slice.forEach(tpl=>{
        const d=el('div','shop-card');
        const icw=el('div','shop-ic'); icw.appendChild(iconEl('equip',equipIconMeta(tpl),82)); d.appendChild(icw);
        const tx=el('div','shop-tx');
        tx.innerHTML='<div class="shop-name '+RARITY[tpl.rarity].cls+'">'+tpl.name+'</div>'+
          '<div class="shop-sub">'+rarityName(tpl.rarity)+' · '+SLOT_NAME[tpl.type]+(tpl.type==='weapon'?(' · '+WEAPON_KIND_NAME[weaponKindOf(tpl)]):'')+' · '+tpl.setName+'套</div>'+
          '<div class="shop-sub dim">'+statsLine({hp:tpl.hp.max,atkMin:tpl.atk.min,atkMax:tpl.atk.max,defMin:tpl.def.min,defMax:tpl.def.max,spd:tpl.spd.max,crit:tpl.crit.max,luk:tpl.luk.max},true)+'</div>';
        d.appendChild(tx);
        d.appendChild(el('div','shop-price',priceTag(tpl)));
        d.onclick=()=>shopEquipDetail(tpl);
        list.appendChild(d);
      });
    }else if(tab==='potion'){
      slice.forEach(p=>{
        const d=el('div','shop-card');
        const icw=el('div','shop-ic'); icw.appendChild(iconEl('potion',{id:p.id,color:['#e8ecf2','#5fe07a','#4aa8ff','#b46cff','#ff9b45','#ff6ad5'][p.id]},82)); d.appendChild(icw);
        d.appendChild(el('div','shop-tx','<div class="shop-name">'+p.name+'</div><div class="shop-sub">恢复 '+fmt(p.heal)+' 生命 · 持有 '+countOf('potion',p.id)+'</div>'));
        d.appendChild(el('div','shop-price','● '+fmt(p.price)));
        d.onclick=()=>shopSimpleDetail('potion',p);
        list.appendChild(d);
      });
    }else if(tab==='key'){
      slice.forEach(k=>{
        const d=el('div','shop-card');
        const icw=el('div','shop-ic'); icw.appendChild(iconEl('key',{id:k.id,color:k.color},82)); d.appendChild(icw);
        d.appendChild(el('div','shop-tx','<div class="shop-name" style="color:'+k.color+'">'+keyLabel(k.id)+'</div><div class="shop-sub">持有 '+countKey(k.id)+' · '+(k.id===6?'塔顶备用钥匙':'开启 '+k.name+'之门')+'</div>'));
        d.appendChild(el('div','shop-price',(KEY_DIAMOND[k.id]?'◆ ':'● ')+fmt(KEY_PRICES[k.id])));
        d.onclick=()=>shopSimpleDetail('key',k);
        list.appendChild(d);
      });
    }else{
      slice.forEach((d0,i)=>{
        const idx=page*PAGE+i;
        const d=el('div','shop-card');
        const icw=el('div','shop-ic'); icw.appendChild(iconEl('scroll',{id:idx+1},82)); d.appendChild(icw);
        d.appendChild(el('div','shop-tx','<div class="shop-name">'+d0.name+'卷轴</div><div class="shop-sub">第 '+d0.floor+' 层 · '+d0.desc+'</div>'));
        d.appendChild(el('div','shop-price',(d0.diamond?'◆ ':'● ')+fmt(d0.price)));
        d.onclick=()=>shopSimpleDetail('scroll',Object.assign({idx:idx+1},d0));
        list.appendChild(d);
      });
    }
    renderPager(total);
  }
  function renderWallet(){
    const g=wrap.querySelector('#shopGold'), d=wrap.querySelector('#shopDiamond');
    if(g) g.textContent=fmt(S.gold);
    if(d) d.textContent=S.diamond;
  }
  renderFilters(); render();
};

/* ---------- 天赋（轻量成长线） ---------- */
Screens.talents=function(fromHome){
  const wrap=sheet('天 赋','金 币 换 来 的 那 一 点 长 进', '<div id="talBox" style="flex:1"></div>',{parent:fromHome?'home':''});
  const box=wrap.querySelector('#talBox');
  function render(){
    const st=playerStats();
    box.innerHTML=
      '<div class="panel" style="padding:20px 24px;margin-bottom:18px;font-size:23px;color:#b69c78;display:flex;justify-content:space-between">'+
        '<span>当前战力 <b style="color:#f0c478">'+fmt(power())+'</b></span>'+
        '<span>金币 <b style="color:#f0c478" id="talGold">'+fmt(S.gold)+'</b></span>'+
      '</div>'+
      '<div style="display:flex;flex-direction:column;gap:16px">'+
      Object.keys(TALENT_DEF).map(k=>{
        const d=TALENT_DEF[k];
        const lv=S.talents[k]||0;
        const cost=talentCost(k);
        const dots=Array.from({length:d.max},(_,i)=>'<i class="'+(i<lv?'on':'')+'"></i>').join('');
        const val=k==='hp'?fmt(st.hpMax):(k==='atk'?fmt(st.atkMin)+'~'+fmt(st.atkMax):fmt(st.defMin)+'~'+fmt(st.defMax));
        return '<div class="panel tal-row" style="padding:20px 24px">'+
          '<div style="display:flex;justify-content:space-between;align-items:baseline">'+
            '<div style="font-size:30px;color:'+d.color+';letter-spacing:.14em">'+d.name+' <span style="font-size:22px;color:#8a7356">Lv.'+lv+'</span></div>'+
            '<div style="font-size:22px;color:#b69c78">'+d.desc+'</div>'+
          '</div>'+
          '<div class="tal-dots">'+dots+'</div>'+
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px">'+
            '<div style="font-size:22px;color:#8a7356">当前 '+val+'</div>'+
            (cost==null?'<button class="btn sm ghost" disabled>已满级</button>':
              '<button class="btn sm gold" data-tal="'+k+'">提升 · '+fmt(cost)+' 金</button>')+
          '</div></div>';
      }).join('')+
      '</div>'+
      '<div style="margin-top:20px;font-size:21px;line-height:1.8;color:#6a5a46;text-align:center">天赋永久生效 · 装备强化在「行囊 · 装备详情」里进行（每级 +4%）</div>';
    box.querySelectorAll('[data-tal]').forEach(b=>{
      b.onclick=()=>{
        // p49 G2：联机时天赋提升由服务端扣款并回包
        if(typeof walletOnline==='function'&&walletOnline()){
          MP.talentBuy(b.dataset.tal,function(res){
            if(res&&res.ok){ Audio2.magic(); render(); updateHUD(); }
          });
          return;
        }
        const r=buyTalent(b.dataset.tal);
        if(!r.ok){ toast(r.msg); return; }
        Audio2.magic();
        toast('天赋提升 · Lv.'+r.lv);
        render();
        updateHUD();
      };
    });
  }
  render();
};

/* ---------- 楼层传送 ---------- */
Screens.floorSelect=function(fromHome){
  const max=S.maxFloor;
  let body='<div style="font-size:22px;color:#8a7356;margin-bottom:14px">已抵达第 '+max+' 层 · 点击可传送（剧情锁仍然生效）</div><div class="grid4" id="flGrid">';
  for(let i=1;i<=100;i++){
    body+='<button class="flbtn '+(i===S.floor?'cur':'')+(i<=max?' done':'')+'" data-fl="'+i+'" '+(i>max?'disabled':'')+'>'+i+'</button>';
  }
  body+='</div>';
  const wrap=sheet('楼层传送','高 塔 内 部 的 捷 径',body,{parent:fromHome?'home':''});
  wrap.querySelector('#flGrid').onclick=e=>{
    const b=e.target.closest('[data-fl]'); if(!b||b.disabled) return;
    const n=parseInt(b.dataset.fl,10);
    Audio2.gate();
    S.floor=n; S.px=-1; S.py=-1; S.inDungeon=null; S.maxFloor=Math.max(S.maxFloor,n);
    save();
    Screens.popOverlay();
    Screens.clearUI();
    MapScreen.open({silent:false});
  };
};

/* ---------- 设置 ---------- */
/* p56：只保留真正生效的五项（音效 / 音乐 / 画质 / 返回主页 / 退出），
   去掉全屏、操作说明、篝火、层主试炼、立即存档、重置等冗余或无效按钮 */
Screens.settings=function(fromHome){
  const soundOn=!S.muted, musicOn=!S.musicOff, highQ=S.quality!=='low';
  const wrap=sheet('设 置','','<div style="display:flex;flex-direction:column;gap:18px">'+
    '<button class="btn" id="setSound">音效：'+(soundOn?'开启':'关闭')+'</button>'+
    '<button class="btn" id="setMusic">音乐：'+(musicOn?'开启':'关闭')+'</button>'+
    '<button class="btn ghost" id="setQuality">画质：'+(highQ?'高（完整特效）':'低（省电流畅）')+'</button>'+
    '<button class="btn ghost" id="setAiInvite">AI 队伍邀请：'+(S.aiInviteOff?'关闭':'开启')+'</button>'+
    '<button class="btn ghost" id="setTitle">返回主页</button>'+
    '<button class="btn red" id="setExit">退出游戏</button>'+
    '</div>'+
    '<div style="margin-top:24px;font-size:24px;line-height:1.8;color:#6a5a46;text-align:center">'+'千层魔塔 · 重制版<br>关卡结构与剧情取自原作，画面、角色与特效全部重绘</div>',
    {parent:fromHome==='title'?'title':(fromHome?'home':'')});
  wrap.querySelector('#setSound').onclick=()=>{
    S.muted=Audio2.toggleMute(); save();
    wrap.querySelector('#setSound').textContent='音效：'+(S.muted?'关闭':'开启');
    Audio2.click();
  };
  wrap.querySelector('#setMusic').onclick=()=>{
    S.musicOff=Audio2.toggleMusic(); save();
    wrap.querySelector('#setMusic').textContent='音乐：'+(S.musicOff?'关闭':'开启');
    Audio2.click();
  };
  wrap.querySelector('#setQuality').onclick=()=>{
    S.quality=S.quality==='low'?'high':'low'; save(); Audio2.click();
    wrap.querySelector('#setQuality').textContent='画质：'+(S.quality==='low'?'低（省电流畅）':'高（完整特效）');
    toast(S.quality==='low'?'已切换低画质 · 雾与粒子减半':'已切换高画质 · 完整雾效与粒子','#f0c478');
  };
  /* p90：AI 队伍 PK 邀请开关。关闭后 AI / 陪练邀请直接拒绝，真人邀请不受影响 */
  wrap.querySelector('#setAiInvite').onclick=()=>{
    S.aiInviteOff=!S.aiInviteOff; save(); Audio2.click();
    wrap.querySelector('#setAiInvite').textContent='AI 队伍邀请：'+(S.aiInviteOff?'关闭':'开启');
    if(typeof MP!=='undefined'&&MP.setAiInviteOff) MP.setAiInviteOff(S.aiInviteOff);
    toast(S.aiInviteOff?'已关闭 AI 队伍邀请 · 真人邀请不受影响':'已开启 AI 队伍邀请','#f0c478');
  };
  /* p57：联机楼层内返回主页必须先退出联机并停掉地图，
     否则 0.4 秒内会被快照/重连拉回原楼层 */
  wrap.querySelector('#setTitle').onclick=()=>{
    Audio2.click();
    save();
    if(typeof MP!=='undefined'&&(MP.active||MP.inLobby)){
      MP.leave(true);
      return;
    }
    Screens.title();
  };
  wrap.querySelector('#setExit').onclick=()=>{
    Audio2.click(); save();
    Screens.confirm({
      title:'退 出 游 戏',sub:'进度已保存',ok:'退 出',cancel:'再 玩 一 会',
      body:'<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">浏览器可能不允许脚本直接关闭页面，<br>若无法关闭将返回主页。</div>',
      onOk:function(){
        try{ window.close(); }catch(e){}
        setTimeout(function(){ if(!document.hidden) Screens.title(); },260);
      }
    });
  };
};

/* ---------- 图鉴 ---------- */
Screens.codex=function(fromHome){
  load();
  const relics=DB.story.relics, tablets=DB.story.tablets;
  let tab='relic';
  const wrap=sheet('传 承 图 鉴','前 人 留 下 的 痕 迹 · 状 态 与 心 证',
    '<div class="codex-tabs" id="codexTabs"></div>'+
    '<div id="codexBody" style="flex:1;min-height:0;overflow:auto;padding-right:4px"></div>',
    {parent:fromHome==='title'?'title':(fromHome?'home':'')});
  const tabs=[['relic','遗 物 · 石 板'],['status','状 态'],['heart','心 证'],['verdict','裁 决 记 录']];
  const tabsEl=wrap.querySelector('#codexTabs');
  const body=wrap.querySelector('#codexBody');

  function renderRelic(){
    body.innerHTML='<div style="display:flex;gap:16px;margin-bottom:16px;font-size:23px;color:#b69c78">'+
        '<span>遗物 '+countRelics()+'/8</span><span>石板 '+countTablets()+'/10</span>'+
        '<span>抉择 '+(S.votes||[]).length+'</span><span>最远 '+S.maxFloor+' 层</span>'+
      '</div>'+
      '<div class="codex-grid">'+
      relics.map(r=>{
        const owned=S.bag.some(b=>b.kind==='relic'&&b.id===r.idx);
        return '<div class="codex-card" data-relic="'+r.idx+'"><div class="t" style="'+(owned?'':'color:#6a5a46')+'">'+(owned?r.name:'？？？')+'</div><div class="s">'+(owned?(r.story||'').slice(0,34)+'…':'尚未寻得')+'</div></div>';
      }).join('')+
      tablets.map(t=>{
        const owned=S.bag.some(b=>b.kind==='tablet'&&b.id===t.idx);
        return '<div class="codex-card" data-tablet="'+t.idx+'"><div class="t" style="'+(owned?'':'color:#6a5a46')+'">'+(owned?t.name:'石板 '+(t.idx+1))+'</div><div class="s">'+(owned?(t.lines[0]||'').slice(0,34)+'…':'尚未寻得')+'</div></div>';
      }).join('')+
      '</div>';
    body.onclick=e=>{
      const c=e.target.closest('[data-relic],[data-tablet]'); if(!c) return;
      const ri=c.dataset.relic, ti=c.dataset.tablet;
      if(ri!=null){
        const r=relics.find(x=>x.idx===parseInt(ri,10));
        if(!S.bag.some(b=>b.kind==='relic'&&b.id===r.idx)){ toast('尚未寻得此遗物'); return; }
        Story.plaque({name:r.name,kind:'relic',idx:r.idx,lines:[r.story]});
      }else{
        const t=tablets.find(x=>x.idx===parseInt(ti,10));
        if(!S.bag.some(b=>b.kind==='tablet'&&b.id===t.idx)){ toast('尚未寻得此石板'); return; }
        Story.plaque({name:t.name,kind:'tablet',idx:t.idx,lines:t.lines});
      }
    };
  }

  function renderStatus(){
    const defs=(typeof BuffEngine!=='undefined'&&BuffEngine.defList)?BuffEngine.defList:[];
    const affixes=(typeof BuffEngine!=='undefined'&&BuffEngine.affixDefs)?BuffEngine.affixDefs:[];
    const kindLabel={dot:'持续伤害',hot:'持续恢复',debuff:'减益',control:'控制',shield:'护盾',buff:'增益'};
    const statLabel={crit:'暴击 +',atkPct:'攻击 +',dotResist:'持续伤害减免 +',tenacity:'控制时长 −'};
    body.innerHTML=
      '<div class="codex-note">状态按设计公式结算：触发率 p = min(2 + 0.4×L + 加成, 18)%，L = 攻方幸运 − 0.5×受方幸运。控制递减 1.2s→0.6s→免疫 8s；BOSS 时长减半、免疫 12s。</div>'+
      '<div class="codex-buffs">'+
      defs.map(d=>{
        const extra=[];
        extra.push('持续 '+(d.duration||0)+'s');
        if(d.icd) extra.push('ICD '+(d.icd||0)+'s');
        if(d.maxStacks>1) extra.push('最多 '+(d.maxStacks||1)+' 层');
        if(d.dotPct) extra.push('每秒 '+(Math.round(d.dotPct*100))+'% 攻击力/层');
        if(d.healPct) extra.push('每秒 '+(Math.round(d.healPct*100))+'% 生命/层');
        if(d.dodge) extra.push('闪避 '+Math.round(d.dodge*100)+'%');
        if(d.absorbPct) extra.push('吸收 '+Math.round(d.absorbPct*100)+'% 生命/层');
        if(d.atkDown) extra.push('攻击 −'+Math.round(d.atkDown*100)+'%/层');
        if(d.defDown) extra.push('防御 −'+Math.round(d.defDown*100)+'%/层');
        if(d.onAttackRemove) extra.push('出手解除');
        return '<div class="codex-buff" style="--bc:'+(d.color||'#e8d8bd')+'">'+
          '<div class="cb-ic">'+(d.icon||'◆')+'</div>'+
          '<div class="cb-tx"><div class="t">'+(d.name||d.id)+'<i>'+(kindLabel[d.kind]||'状态')+'</i></div>'+
            '<div class="s">'+(d.desc||'')+'</div><div class="m">'+extra.join(' · ')+'</div></div>'+
        '</div>';
      }).join('')+
      '</div>'+
      '<div class="codex-note" style="margin-top:22px">装备词条：品质决定条数（绿 1 / 蓝紫 2 / 橙彩 3），同类只取最高值，不叠加。</div>'+
      '<div class="codex-affixes">'+
      affixes.map(a=>{
        const eff=a.buff
          ? '触发「'+((BuffEngine.def(a.buff)||{}).name||a.buff)+'」· 触发率 +'+(a.procBonus||0)+' 点'
          : (statLabel[a.stat]||a.stat||'')+(a.stat==='atkPct'?Math.round((a.value||0)*100)+'%':(a.value||0));
        return '<div class="codex-affix"><b>'+(a.name||a.id)+'</b><span>'+eff+'</span><i>'+(a.minRarity>=3?'橙彩':a.minRarity>=2?'蓝紫':'绿装')+'起</i></div>';
      }).join('')+
      '</div>';
  }

  function renderHeart(){
    const r=(typeof endingResolve==='function')?endingResolve():null;
    const log=(r&&r.log)||[];
    const w=(r&&r.weighted)||{A:0,B:0,C:0};
    // P30-01：来源文案对玩家说人话，不再暴露内部枚举名
    const srcLabel=r?(r.source==='choiceLog'?'最终抉择':r.source==='finalChoice'?'最终选择':'旧版结算'):'旧版结算';
    const oldSave=!!(r&&r.source==='storyVerdict');
    const nameMap={};
    try{ DB.story.npcs.forEach(n=>{ nameMap[n.id]=n.name; }); }catch(e){}
    const rows=log.length?log.map(e=>{
      const nm=e.npc==='final'?'最终抉择':(e.name||nameMap[e.npc]||e.npc);
      const badge=e.weight>=5?'<i class="w5">权重 5</i>':e.weight>=2?'<i class="w2">重节点 ×2</i>':'<i>×1</i>';
      return '<div class="heart-row"><div class="hr-h"><b>'+nm+'</b><span>第 '+e.floor+' 层</span>'+badge+'</div>'+
        '<div class="hr-k"><em>'+e.key+'</em>'+String(e.text||choiceText(e.npc,e.key)||'').slice(0,60)+'</div></div>';
    }).join(''):'<div class="codex-note">还没有留下抉择记录。与塔中故人对话时，你的回答会被记在这里。</div>';
    const fc=r&&r.finalChoice;
    body.innerHTML=
      '<div class="codex-note">心证：同一 NPC 只计一次；第 50 / 60 / 90 层重节点权重 2，最终抉择权重 5。'+
        (oldSave?'<br><span style="color:#c08a4a">当前为老档：暂无抉择记录，结局暂按旧版结算。</span>':'')+'</div>'+
      '<div class="heart-sum">'+
        '<div><span>封存 A</span><b>'+w.A+'</b><i>'+((r&&r.counts&&r.counts.A)||0)+' 次</i></div>'+
        '<div><span>放走 B</span><b>'+w.B+'</b><i>'+((r&&r.counts&&r.counts.B)||0)+' 次</i></div>'+
        '<div><span>留下 C</span><b>'+w.C+'</b><i>'+((r&&r.counts&&r.counts.C)||0)+' 次</i></div>'+
        '<div class="verdict"><span>当前结局</span><b>'+(r?({A:'封存',B:'放走',C:'替它留下'})[r.verdict]:'封存')+'</b><i>'+srcLabel+'</i></div>'+
      '</div>'+
      (fc?'<div class="heart-final"><div class="hf-h">最终抉择 '+(fc.locked?'<i class="locked">已锁定</i>':'<i>未锁定</i>')+'</div><div class="hf-t">'+fc.key+' · '+String(fc.text||'').slice(0,80)+'</div></div>':'')+
      '<div class="heart-list">'+rows+'</div>'+
      (S.lock100Open&&(!S.finalChoice||!S.finalChoice.locked)
        ?'<div style="text-align:center;margin-top:18px"><button class="btn gold" id="codexFinal">更改最终抉择</button></div>':'');
    const btn=body.querySelector('#codexFinal');
    if(btn) btn.onclick=()=>{ Audio2.click(); Screens.finalChoice({allowLater:true,onDone:()=>renderHeart()}); };
  }

  /* p24 裁决记录：九个区域的裁决状态 + 暂缓待补入口 */
  function renderVerdict(){
    const V=(typeof Verdict!=='undefined')?Verdict:null;
    const k=V?V.karma():{good:0,evil:0};
    const regions=V?V.def().regions:[];
    const done=V?V.doneList():[];
    const pend=V?V.pendingList():[];
    const clampDef=V?V.def().clamp:{min:0.88,max:1.12};
    const bossOf=(f)=>{
      try{
        const fd=floorData(f);
        const e=((fd&&fd.entities)||[]).find(x=>x.kind==='monster'&&(x.tier||0)===2);
        return e||null;
      }catch(e){ return null; }
    };
    const rows=regions.map(r=>{
      const rec=V?V.recordOfRegion(r.id):{state:'none',entry:null};
      const mul=V?V.regionMul(r.bossFloor):1;
      const boss=bossOf(r.bossFloor);
      let tag='未触发', tone='#8a7356', detail='<i>战后可选择封印 / 斩杀</i>';
      if(rec.state==='done'){
        const e=rec.entry;
        tag=e.choice==='seal'?'已封印':'已斩杀';
        tone=e.choice==='seal'?'#8cc0ff':'#ff7a5c';
        const bits=[];
        if(e.choice==='seal') bits.push('消耗金币 '+(e.goldCost||0));
        if(e.choice==='kill'){
          bits.push('金币 +'+(e.goldGain||0));
          if(e.equip&&e.equip.tplId!=null){
            try{ bits.push(eqTpl(e.equip.tplId).name+'（品质 '+e.equip.baseRarity+' → '+e.equip.rarity+'）'); }catch(err){}
          }
        }
        bits.push((e.karma==='good'?'善念':'恶念')+' +'+(e.karmaGain||2));
        bits.push('区域修正 ×'+(Number(e.regionMul)||mul).toFixed(2));
        detail='<i>'+bits.join(' · ')+'</i>';
      }else if(rec.state==='pending'){
        tag='暂缓 · 待补';
        tone='#f0c478';
        detail='<i>选择了「暂不裁决」，不计念值，可随时补下</i>';
      }
      return '<div class="heart-row">'+
        '<div class="hr-h"><b>第 '+r.bossFloor+' 层 · '+r.name+'</b><span>'+(boss?boss.name:'区域 BOSS')+'</span>'+
          '<i style="color:'+tone+'">'+tag+'</i></div>'+
        '<div class="hr-k"><em>×'+Number(mul).toFixed(2)+'</em>'+detail+'</div>'+
        (rec.state==='pending'
          ? '<div style="margin-top:10px"><button class="btn sm gold" data-vd-pend="'+rec.entry.key+'">补 下 裁 决</button></div>'
          : '')+
      '</div>';
    }).join('');
    body.innerHTML=
      '<div class="codex-note">裁决：10~90 层区域 BOSS 战后三选一，每个 BOSS 只触发一次。'+
        '封印消耗本层金币 50%、善念 +2、该区域怪物攻击 ×0.9；斩杀获得 层数×400 金币与品质 +2 档装备、恶念 +2、该区域怪物攻击 ×1.1；'+
        '暂不裁决不计念值、不改修正，可回来补下。区域攻击修正硬钳制 ×'+clampDef.min.toFixed(2)+'~×'+clampDef.max.toFixed(2)+'。</div>'+
      '<div class="heart-sum">'+
        '<div><span>善念</span><b>'+k.good+'</b><i>封印 +2 / 次</i></div>'+
        '<div><span>恶念</span><b>'+k.evil+'</b><i>斩杀 +2 / 次</i></div>'+
        '<div><span>已裁决</span><b>'+done.length+'</b><i>共 '+regions.length+' 个区域</i></div>'+
        '<div class="verdict"><span>待补</span><b>'+pend.length+'</b><i>暂不裁决</i></div>'+
      '</div>'+
      '<div class="heart-list">'+rows+'</div>';
    if(V){
      body.querySelectorAll('[data-vd-pend]').forEach(btn=>{
        btn.onclick=(ev)=>{
          ev.stopPropagation();
          const key=btn.dataset.vdPend;
          const e=V.pendingList().find(x=>x.key===key);
          if(!e){ toast('该记录已处理'); renderVerdict(); return; }
          Audio2.click();
          V.open({uid:e.uid,mapKey:e.mapKey,floor:e.floor,monster:{name:e.name||'区域 BOSS',tier:2},onDone:()=>render()});
        };
      });
    }
  }

  function render(){
    tabsEl.innerHTML=tabs.map(t=>'<button class="codex-tab'+(tab===t[0]?' on':'')+'" data-tab="'+t[0]+'">'+t[1]+'</button>').join('');
    tabsEl.querySelectorAll('[data-tab]').forEach(b=>{
      b.onclick=()=>{ Audio2.click(); tab=b.dataset.tab; render(); };
    });
    if(tab==='relic') renderRelic();
    else if(tab==='status') renderStatus();
    else if(tab==='verdict') renderVerdict();
    else renderHeart();
  }
  render();
};

/* ---------- 结算 ---------- */
Screens.reward=function(opt){
  const mask=el('div','modal-mask');
  const items=opt.items||[];
  mask.innerHTML='<div class="panel modal" style="width:840px">'+
    '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
    '<div class="victory-title gold-text" style="font-size:'+(opt.title.length>5?'52px':'64px')+'">'+opt.title+'</div>'+
    '<div class="victory-sub">'+(opt.sub||'')+'</div>'+
    '<div class="mbody">'+
      '<div class="reward-list" id="rwList"></div>'+
      '<div style="margin-top:22px;font-size:23px;line-height:1.8;color:#b69c78;text-align:center" id="rwLines"></div>'+
    '</div>'+
    '<div style="margin-top:24px;text-align:center;font-size:20px;letter-spacing:.18em;color:#8a7356">点击任意处继续</div>'+
    '<div class="mfoot"><button class="btn gold" id="rwOk">'+(opt.confirmText||'继续')+'</button></div>'+
  '</div>';
  document.getElementById('ui').appendChild(mask);
  lockUI();
  const list=mask.querySelector('#rwList');
  items.forEach(it=>{
    const d=el('div','reward-line');
    let ic,label='',qty='';
    if(it.kind==='gold'){ ic=iconEl('gold',{},44); label='金币'; qty=(it.count<0?fmt(it.count):'+'+fmt(it.count)); }
    else if(it.kind==='diamond'){ ic=iconEl('diamond',{},44); label='钻石'; qty='+'+fmt(it.count); }
    else if(it.kind==='equip'){ const t=eqTpl(it.tplId); ic=iconEl('equip',equipIconMeta(t),44); label='<span class="'+RARITY[t.rarity].cls+'">'+t.name+'</span>'; qty='×1'; }
    else if(it.kind==='potion'){ const p=potionDef(it.itemId); ic=iconEl('potion',{id:it.itemId,color:['#e8ecf2','#5fe07a','#4aa8ff','#b46cff','#ff9b45','#ff6ad5'][it.itemId]},44); label=p.name; qty='×'+it.count; }
    else if(it.kind==='chest'){ ic=iconEl('chest',{},44); label='宝箱 Lv'+it.itemId; qty='×'+it.count; }
    else{ ic=iconEl('bag',{},44); label='物品'; qty=''; }
    d.appendChild(ic); d.insertAdjacentHTML('beforeend','<span>'+label+'</span><span class="qty">'+qty+'</span>');
    list.appendChild(d);
  });
  if(!items.length) list.innerHTML='<div class="empty-tip" style="padding:18px">没有掉落</div>';
  mask.querySelector('#rwLines').innerHTML=(opt.lines||[]).map(l=>'<div>'+l+'</div>').join('');
  // 点击任意处继续；若这次点击的位置正好压着地图上的怪物，关闭后直接寻路开战
  let closed=false;
  const close=(e)=>{
    if(closed) return;
    closed=true;
    Audio2.click();
    const x=e&&Number.isFinite(e.clientX)?e.clientX:null;
    const y=e&&Number.isFinite(e.clientY)?e.clientY:null;
    hideLayer(mask); unlockUI();
    if(opt.onClose) opt.onClose();
    if(opt.tapThrough&&x!==null&&y!==null) setTimeout(()=>tapThroughOnce(x,y),0);
  };
  mask.addEventListener('click',close);
  mask.querySelector('#rwOk').onclick=e=>{ e.stopPropagation(); close(e); };
  if(opt.autoClose){
    setTimeout(()=>{ if(document.body.contains(mask)) mask.querySelector('#rwOk').click(); },1200);
  }
};
/* 结算面板点击穿透：坐标落在存活怪物格上时，直接按地图点击逻辑寻路并开战 */
function tapThroughOnce(clientX,clientY){
  if(!MapScreen.running||!MapScreen.fd) return;
  if(Screens.modalOpen||MapScreen.dialogOpen||BattleScreen.active) return;
  const cvs=document.getElementById('world');
  if(!cvs) return;
  const r=cvs.getBoundingClientRect();
  const scale=r.width/1080;
  if(!(scale>0)) return;
  const cx=(clientX-r.left)/scale, cy=(clientY-r.top)/scale;
  const view=mapView();
  const tx=Math.floor(((cx-view.ox)/view.z)/TILE), ty=Math.floor(((cy-view.oy)/view.z)/TILE);
  if(!inBounds(tx,ty)) return;
  const ent=liveEntityAt(tx,ty);
  if(!ent||ent.kind!=='monster') return;
  const st=playerStats();
  if(threatOf(st,ent.mon,hpNow()).key==='red') toast('致命威胁 · 开战后可随时撤退','#f0463a');
  walkToAndFight(tx,ty);
}

/* ---------- 确认 / 通用弹窗 ---------- */
Screens.confirm=function(opt){
  /* p96：确认框必须浮在摆摊 / 议价 / 结算等弹层之上，并独占指针命中 */
  const mask=el('div','modal-mask confirm-mask');
  mask.style.zIndex='70';
  mask.style.pointerEvents='auto';
  mask.innerHTML='<div class="panel modal" style="width:780px">'+
    '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
    '<h3>'+opt.title+'</h3><div class="msub">'+(opt.sub||'')+'</div>'+
    '<div class="mbody" style="font-size:26px;line-height:1.8;color:#e8d8bd">'+(opt.body||'')+'</div>'+
    '<div class="mfoot"><button class="btn ghost" id="cfNo">'+(opt.cancel||'取消')+'</button><button class="btn gold" id="cfYes">'+(opt.ok||'确定')+'</button></div>'+
  '</div>';
  document.getElementById('ui').appendChild(mask);
  lockUI();
  const close=()=>{ hideLayer(mask); unlockUI(); Screens.removeEsc(escFn); };
  /* p61：确认框补 ESC（只关确认框，不关闭底下的锻造/行囊） */
  const escFn=Screens.pushEsc(()=>{ close(); return true; });
  mask.querySelector('#cfNo').onclick=()=>{ Audio2.click(); close(); if(opt.onCancel) opt.onCancel(); };
  mask.querySelector('#cfYes').onclick=()=>{ Audio2.click(); close(); if(opt.onOk) opt.onOk(); };
};
Screens.modal=function(opt){
  const mask=el('div','modal-mask');
  const iconHTML=opt.icon?'<div style="display:flex;justify-content:center;margin-bottom:14px" id="mdIc"></div>':'';
  mask.innerHTML='<div class="panel modal" style="width:'+(opt.width||820)+'px">'+
    '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
    '<button class="modal-x" id="mdX" aria-label="关闭">×</button>'+
    '<h3>'+opt.title+'</h3><div class="msub">'+(opt.sub||'')+'</div>'+
    iconHTML+
    '<div class="mbody">'+(opt.body||'')+'</div>'+
    '<div class="mfoot" id="mdFoot"></div>'+
  '</div>';
  document.getElementById('ui').appendChild(mask);
  lockUI();
  if(opt.icon){
    const ic=iconEl(opt.icon.kind,opt.icon.meta,110);
    mask.querySelector('#mdIc').appendChild(ic);
  }
  let closed=false;
  const close=()=>{
    if(closed) return;
    closed=true;
    Screens.removeEsc(escFn);
    if(opt.onClose) try{ opt.onClose(); }catch(e){}
    hideLayer(mask); unlockUI();
  };
  // 三条关闭路径：右上 × / 点击遮罩空白 / ESC
  const escFn=Screens.pushEsc(()=>{ close(); return true; });
  mask.querySelector('#mdX').onclick=()=>{ Audio2.click(); close(); };
  mask.onclick=(e)=>{ if(e.target===mask) close(); };
  const foot=mask.querySelector('#mdFoot');
  (opt.buttons||[{label:'关闭'}]).forEach(b=>{
    const btn=el('button','btn '+(b.cls||'ghost'),b.label);
    btn.onclick=()=>{
      Audio2.click();
      if(b.fn){ const r=b.fn(); if(r===false) return; }
      close();
    };
    foot.appendChild(btn);
  });
  return mask;
};

/* ---------- 最终抉择 ---------- */
/* 100 层开锁后强制弹出；选择前可改，胜利时锁定。老档首次点 BOSS 也会补弹。 */
Screens.finalChoice=function(opt){
  opt=opt||{};
  const locked=!!(S.finalChoice&&S.finalChoice.locked);
  let sel=(S.finalChoice&&FINAL_CHOICES[S.finalChoice.key])?S.finalChoice.key:'';
  const ui=document.getElementById('ui');
  const mask=el('div','modal-mask fc-mask');
  const cards=['A','B','C'].map(k=>{
    const d=FINAL_CHOICES[k];
    return '<button class="fc-card'+(sel===k?' on':'')+'" data-fc="'+k+'" '+(locked?'disabled':'')+'>'+
      '<span class="fc-k">'+k+'</span><span class="fc-n">'+d.name+'</span>'+
      '<span class="fc-t">'+d.text+'</span></button>';
  }).join('');
  mask.innerHTML=
    '<div class="panel modal fc-panel">'+
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
      '<h3>最 终 抉 择</h3>'+
      '<div class="msub">塔顶就在头顶 · '+(locked?'已随胜利锁定':'选择前可更改')+'</div>'+
      '<div class="mbody">'+
        '<div class="fc-lead">'+(locked
          ? '你已经走上塔顶，答案不会再改。<br>这一路的选择，都算数。'
          : '恶念与善念都在塔顶等你。<br>刀落不落、门封不封，由你决定——这一路的选择会一并计入。')+'</div>'+
        '<div class="fc-cards">'+cards+'</div>'+
      '</div>'+
      '<div class="mfoot">'+
        (opt.allowLater&&!locked?'<button class="btn ghost" id="fcLater">稍后再定</button>':'')+
        '<button class="btn gold" id="fcOk" '+(locked||!sel?'disabled':'')+'>'+(locked?'接受这个答案':'确 认 抉 择')+'</button>'+
      '</div>'+
    '</div>';
  ui.appendChild(mask);
  lockUI();
  const close=()=>{ hideLayer(mask); unlockUI(); };
  mask.querySelectorAll('[data-fc]').forEach(b=>{
    b.onclick=()=>{
      if(locked) return;
      Audio2.beep(720,0.08,'triangle',0.06);
      sel=b.dataset.fc;
      mask.querySelectorAll('[data-fc]').forEach(x=>x.classList.toggle('on',x.dataset.fc===sel));
      const ok=mask.querySelector('#fcOk');
      if(ok) ok.disabled=false;
    };
  });
  const later=mask.querySelector('#fcLater');
  if(later) later.onclick=()=>{ Audio2.click(); close(); if(opt.onDone) opt.onDone(); };
  const ok=mask.querySelector('#fcOk');
  ok.onclick=()=>{
    Audio2.click();
    if(!locked){
      if(!sel){ toast('先选一个答案'); return; }
      setFinalChoice(sel);
      toast('最终抉择已记下：「'+FINAL_CHOICES[sel].name+'」','#ffd06a');
      Audio2.magic();
    }
    close();
    if(opt.onDone) opt.onDone();
  };
};

/* ---------- 结局 ---------- */
Screens.ending=function(){
  const res=endingResolve();
  const v=res.verdict;
  const texts={
    A:{t:'封 存',p:[
      '你把刀收进鞘里，十块石板一块块贴回锁上。锁纹合拢的瞬间，塔身轻轻一颤。',
      '恶念散了，善念也重新睡去。它们本是一体，是你替这座塔守住了两不相杀的那道界线。',
      '你走下楼时，陈三的灯还亮着。他说：「我没看错人。」',
      '一百层之外，天快亮了。'
    ]},
    B:{t:'放 走',p:[
      '你没有落刀。恶念化作的黑雾顺着塔顶的缺口涌出去，像一群终于被允许离开的鸟。',
      '善念最后看了你一眼，也散了。它说：「谢谢你，没有替我做决定。」',
      '塔还是那座塔，只是从此没有人再需要它封住什么。',
      '你站在塔底，第一次觉得，这座塔其实很轻。'
    ]},
    C:{t:'替 它 留 下',p:[
      '你把刀插进塔顶的石缝，坐了下来。',
      '恶念与善念都还在，都被你压在身下，像压住一扇不肯关严的门。',
      '「恶可封，不可杀；善可封，不可忘。」你终于懂了陈三那句话的后半截——',
      '总得有人，替这座塔记住。'
    ]}
  };
  const cause={
    A:'因你一路选择「守住界线、把事情杀到查清楚」，塔顶的答案落在封存：恶念被封，善念也得以安睡。',
    B:'因你一路选择「不替别人做决定、让该走的走」，塔顶的答案落在放走：锁了一百年的东西，终于被允许离开。',
    C:'因你一路选择「留下、看清楚、守到它散为止」，塔顶的答案落在留下：你把自己变成了那道门闩。'
  };
  const vt=texts[v]||texts.A;
  const decisive=res.decisive;
  const decisiveLine=decisive
    ? '决定性选择 · '+(decisive.npc==='final'?'最终抉择':'第 '+decisive.floor+' 层 '+(decisive.name||decisive.npc))+
      ' · 「'+String(decisive.text||choiceText(decisive.npc,decisive.key)||'').slice(0,44)+'」'+
      (decisive.weight>=2?'（权重 '+(decisive.weight>=5?5:decisive.weight)+'）':'')
    : '决定性选择 · 旧档无记录（按旧版结算兼容）';
  const srcLabel=res.source==='choiceLog'?'最终抉择':res.source==='finalChoice'?'最终选择':'旧版结算';
  const replay=(res.log||[]).length
    ? (res.log||[]).map(e=>{
        const nm=e.npc==='final'?'最终抉择':(e.name||e.npc);
        return '<div class="end-replay-row"><span>第 '+e.floor+' 层 · '+nm+'</span><b>'+e.key+'</b><i>'+String(e.text||'').slice(0,40)+'</i></div>';
      }).join('')
    : (res.source==='storyVerdict'
        ? '<div class="end-replay-row"><span>暂无抉择回放</span><i>老档将按旧版结局逻辑结算。</i></div>'
        : '<div class="end-replay-row"><span>暂无抉择回放</span><i>本局只留下最终抉择。</i></div>');
  const wrap=el('div','screen show');
  wrap.innerHTML=
    '<div class="bgimg" style="background-image:url(art/boss.jpg);filter:brightness(.5) saturate(.85)"></div>'+
    '<div class="bgdimmer" style="background:radial-gradient(ellipse at 50% 30%,rgba(60,30,20,.25),rgba(3,2,2,.94) 72%)"></div>'+
    '<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:0 84px;text-align:center;overflow:auto">'+
      '<div style="font-size:22px;letter-spacing:.5em;color:rgba(220,180,130,.6);margin-bottom:14px">THE END · 塔 顶 的 答 案</div>'+
      '<h2 class="gold-text" style="font-size:78px;letter-spacing:.2em;margin:0 0 18px">'+vt.t+'</h2>'+
      '<div class="end-decisive">'+decisiveLine+'</div>'+
      '<div id="endP" style="font-size:28px;line-height:2;color:#e8d8bd;max-height:640px;overflow:hidden"></div>'+
      '<div class="end-cause" id="endCause" style="opacity:0;transition:opacity 1s">'+cause[v]+'</div>'+
      '<details class="end-replay" id="endReplay"><summary>回放这一路的抉择（'+(res.log||[]).length+' 条）</summary>'+replay+'</details>'+
      '<div style="margin-top:24px;font-size:21px;letter-spacing:.22em;color:#8a7356" id="endStat"></div>'+
      '<button class="btn gold" id="endBack" style="margin-top:28px;width:520px;opacity:0;pointer-events:none;transition:opacity .8s">回 到 塔 底</button>'+
    '</div>';
  Screens.show(wrap);
  Audio2.setMood('title'); Audio2.win();
  const pBox=wrap.querySelector('#endP');
  let i=0;
  const timer=setInterval(()=>{
    if(!document.body.contains(pBox)){ clearInterval(timer); return; }
    if(i>=vt.p.length){ clearInterval(timer); showBtn(); return; }
    const p=el('p','',vt.p[i]);
    p.style.cssText='margin:0 0 18px;opacity:0;transform:translateY(10px);transition:opacity 1s,transform 1s';
    pBox.appendChild(p);
    requestAnimationFrame(()=>{ p.style.opacity='1'; p.style.transform='none'; });
    Audio2.beep(520+i*40,0.12,'sine',0.04);
    i++;
  },1400);
  function showBtn(){
    const causeEl=wrap.querySelector('#endCause');
    if(causeEl) causeEl.style.opacity='1';
    // p24：念值只在结局页追加旁白，不参与 endingResolve / finalChoice 判定
    if(causeEl&&typeof Verdict!=='undefined'){
      const nar=Verdict.karmaNarration();
      if(nar) causeEl.insertAdjacentHTML('afterend','<div class="end-cause" style="opacity:.92">'+nar+'</div>');
    }
    wrap.querySelector('#endStat').innerHTML='抵达第 '+S.maxFloor+' 层 · 石板 '+countTablets()+'/10 · 遗物 '+countRelics()+'/8 · 战力 '+fmt(power())+
      ' · 结局依据 '+srcLabel;
    const b=wrap.querySelector('#endBack');
    b.style.opacity='1'; b.style.pointerEvents='auto';
    b.onclick=()=>{ Audio2.click(); save(); Screens.home(); };
  }
};
