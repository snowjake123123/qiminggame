/* 战斗：实时 Canvas 演出（挥砍 / 受击 / 雷电大招 / 粒子 / 飘字） */
const BattleScreen = {
  active:false, root:null, raf:0, last:0, t:0,
  serial:0, uid:null,
  hero:null, heroMax:1, mon:null, monMax:1, monInfo:null,
  accH:0, accM:0, rage:0, elapsed:0, ready:false, ended:false,
  heroX:0, heroY:0, monX:0, monY:0, heroDir:1,
  heroLunge:0, monLunge:0, heroHurt:0, monHurt:0, heroAttack:0, monAttack:0,
  floats:[], particles:[], bolts:[], caption:'', capT:0,
  ctx:null, opt:null, autoRun:false, baseY:0, stopBtn:null,
  hitFlash:0, screenShake:0, ultCount:0,
  fxT:99, fxDur:0, fxCrit:false, killT:99, killDur:0, dying:false,
  low:false, attackRate:4.4,
  /* p58：视觉层状态（弹道 / 闪白 / 蓄力 / 死亡溶解），全部只影响画面 */
  projs:[], hitWhite:0, heroWhite:0, hitCrit:false,
  ultCharge:0, monDeadT:-1, monDeadDur:0.95
};
const RAGE_MAX=100, RAGE_REGEN=11, RAGE_ON_ATTACK=1.6, RAGE_ON_HURT=3.4;
const ULT={name:'五雷轰顶',bolts:6,mult:3.2};
/* p58：攻击演出风格 —— 笙/砺近战突进+刀光，烬/芜远程弹道+拖尾 */
const P58_ATK_STYLE={
  sheng:{s:'melee',rgb:'150,215,255'},
  jin:{s:'ranged',rgb:'255,150,70'},
  wu:{s:'ranged',rgb:'190,140,255'},
  li:{s:'melee',rgb:'255,200,120'}
};
function p58AtkStyle(){ return P58_ATK_STYLE[S.hero]||P58_ATK_STYLE.sheng; }

BattleScreen.open=function(opt){
  BattleScreen.opt=opt;
  BattleScreen.active=true;
  // 每场战斗一个自增序号：所有延时器都绑定到本场，跨场/换层后自动失效
  BattleScreen.serial=(BattleScreen.serial||0)+1;
  const mySerial=BattleScreen.serial;
  BattleScreen.uid=opt.uid!=null?opt.uid:null;
  BattleScreen.ended=false;
  BattleScreen.ready=false;
  BattleScreen.elapsed=0;
  BattleScreen.accH=0; BattleScreen.accM=0;
  BattleScreen.rage=0; BattleScreen.floats=[]; BattleScreen.particles=[]; BattleScreen.bolts=[];
  BattleScreen.hitFlash=0; BattleScreen.screenShake=0; BattleScreen.ultCount=0;
  BattleScreen.fxT=99; BattleScreen.fxDur=0; BattleScreen.fxCrit=false;
  BattleScreen.killT=99; BattleScreen.killDur=0; BattleScreen.dying=false;
  BattleScreen.projs=[]; BattleScreen.hitWhite=0; BattleScreen.heroWhite=0; BattleScreen.hitCrit=false;
  BattleScreen.ultCharge=0; BattleScreen.monDeadT=-1;
  // 各角色攻击动作节奏：笙快、烬中、芜中、砺重
  BattleScreen.attackRate={sheng:6.0,jin:4.6,wu:4.8,li:3.4}[S.hero]||4.4;
  BattleScreen.low=(window.innerWidth||1080)<900;
  /* p62：战斗表现层按本场重置，低画质跟随设置 / 窄屏 */
  if(typeof P62!=='undefined'){
    P62.reset();
    P62.setLow(BattleScreen.low||S.quality==='low');
  }
  BattleScreen.introActive=false;
  // 关键：上一场战斗的「击杀动画中」标记必须复位，否则第二场战斗双方都打不出伤害
  BattleScreen.killing=false;
  BattleScreen.guardUsed=false;
  BattleScreen.pendingFinish=false; BattleScreen.pendingWin=false;
  BattleScreen.heroLunge=0; BattleScreen.monLunge=0; BattleScreen.heroHurt=0; BattleScreen.monHurt=0;
  const st=playerStats();
  BattleScreen.hero={hp:Math.max(1,hpNow()),atkMin:st.atkMin,atkMax:st.atkMax,defMin:st.defMin,defMax:st.defMax,spd:st.spd,crit:st.crit,luk:st.luk,dotResist:st.dotResist||0,tenacity:st.tenacity||0};
  BattleScreen.heroMax=Math.max(1,st.hpMax);
  // Buff：每场战斗重新开局，绝不携带上一场残留
  BattleScreen.hbuff=BuffEngine.newState();
  BattleScreen.mbuff=BuffEngine.newState();
  BattleScreen.buffT=0; BattleScreen.dotAcc=0;
  BattleScreen.procBonus=st.procBonus||0;
  BattleScreen.procBonusByBuff=st.procBonusByBuff||{};
  BattleScreen.affixBuffs=BuffEngine.affixBuffs();
  BattleScreen._buffSigH=''; BattleScreen._buffSigM='';
  const m=opt.monster.stats;
  BattleScreen.mon={hp:m.hp,atkMin:m.atkMin,atkMax:m.atkMax,defMin:m.defMin,defMax:m.defMax,spd:m.spd,crit:m.crit,luk:m.luk,
    dotResist:m.dotResist||0,tenacity:m.tenacity||0};
  BattleScreen.monMax=Math.max(1,m.hp);
  // p33：终局 BOSS 标记（100 层塔顶），用于伤害下限，避免低攻玩家完全打不动
  BattleScreen.finalBoss=!!opt.isBoss||(opt.monster.tier||0)>=3;
  BattleScreen.monInfo=opt.monster;
  BattleScreen.ultSet=ultimateSet();
  BattleScreen.autoAfter=!!MapScreen.auto;
  BattleScreen.est=battleEstimate(BattleScreen.hero,BattleScreen.mon,BattleScreen.heroMax);
  buildBattleDOM();
  Audio2.setMood(opt.monster.tier>=2?'boss':'battle');
  BattleScreen.t=0; BattleScreen.last=performance.now();
  BattleScreen.caption=(opt.monster.bossLabel?'遭遇 '+opt.monster.bossLabel+'！':(opt.monster.tier>0?'遭遇 '+tierLabel(opt.monster.tier)+'！':'遭遇 Lv.'+opt.monster.level+' '+opt.monster.name+'！'));
  BattleScreen.capT=1.6;
  const intro=(opt.monster.tier>=2)?playBossIntro(mySerial):false;
  setTimeout(()=>{ if(BattleScreen.active&&BattleScreen.serial===mySerial&&!intro) BattleScreen.ready=true; },900);
  if(!BattleScreen.raf) BattleScreen.raf=requestAnimationFrame(battleLoop);
};
/* 胜负预估：按双方 DPS 推演，给玩家一个直观的强弱参照 */
function battleEstimate(h,m,heroMax){
  const hRate=Math.max(0.1,h.spd/6.2), mRate=Math.max(0.1,m.spd/6.2);
  const hAtk=(h.atkMin+h.atkMax)/2, mAtk=(m.atkMin+m.atkMax)/2;
  const mDef=(m.defMin+m.defMax)/2, hDef=(h.defMin+h.defMax)/2;
  // 伤害要先扣对方防御；满套装的大招「五雷轰顶」会显著加快击杀
  let dps=Math.max(1,hAtk-mDef)*(1+(h.crit||0)/100)*(1+(h.luk||0)/150)*hRate;
  if(ultimateSet()) dps*=1.5;
  const mdps=Math.max(0,mAtk-hDef)*(1+(m.crit||0)/100)*mRate;
  const ttk=m.hp/Math.max(0.01,dps)*0.62;
  const take=mdps*ttk;
  const remain=clamp(1-take/Math.max(1,heroMax),0,1);
  return {
    win:remain>0.02,
    remain,
    ttk,
    cls:remain>0.6?'good':remain>0.25?'mid':'bad',
    label:remain>0.6?'预 计 胜':remain>0.25?'苦 战':'预 计 败'
  };
}
/* 区域 BOSS 专属入场演出 */
function playBossIntro(mySerial){
  const B=BattleScreen, mi=B.monInfo;
  if(!B.root) return false;
  const ts=themeStyle(MapScreen.floorNum);
  const region=themeName(MapScreen.floorNum);
  const div=document.createElement('div');
  div.className='boss-intro';
  div.style.setProperty('--bi-glow',ts.glow);
  div.innerHTML=
    '<div class="bi-bar top"></div><div class="bi-bar bottom"></div>'+
    '<div class="bi-body">'+
      '<div class="bi-region">'+region+'</div>'+
      '<div class="bi-label">'+(mi.bossLabel||tierLabel(mi.tier))+'</div>'+
      '<canvas class="bi-cv" width="620" height="620"></canvas>'+
      '<div class="bi-name">'+mi.name+'</div>'+
      '<div class="bi-line"></div>'+
      '<div class="bi-sub">Lv.'+mi.level+' · 恶念凝结之形</div>'+
    '</div>'+
    '<div class="bi-flash"></div>';
  B.root.appendChild(div);
  B.root.classList.add('intro');
  const introRoot=B.root;
  setTimeout(()=>{ if(introRoot&&BattleScreen.root===introRoot) introRoot.classList.remove('intro'); },2050);
  const cv=div.querySelector('.bi-cv');
  try{
    // 先画到离屏画布，再整体压暗成剪影：比直接显示彩色小怪更有压迫感
    const off=document.createElement('canvas');
    off.width=620; off.height=620;
    const octx=off.getContext('2d');
    // 选一个更有压迫感的体型（龙形 / 石魔），避免 BOSS 抽到软泥体型
    const wantShape=mi.tier>=3?5:4;
    let fakeSprite=mi.sprite;
    for(let i=0;i<60;i++){ const s='bossshape'+i; if(hashStr(s)%6===wantShape){ fakeSprite=s; break; } }
    Art.drawMonster(octx,310,430,560,{name:mi.name,sprite:fakeSprite,tier:mi.tier,theme:themeOf(MapScreen.floorNum)},0,{});
    octx.globalCompositeOperation='source-atop';
    const dg=octx.createLinearGradient(0,60,0,620);
    dg.addColorStop(0,'rgba(46,16,12,.42)');
    dg.addColorStop(.55,'rgba(18,8,6,.78)');
    dg.addColorStop(1,'rgba(6,3,3,.94)');
    octx.fillStyle=dg; octx.fillRect(0,0,620,620);
    cv.getContext('2d').drawImage(off,0,0);
  }catch(e){}
  BattleScreen.introActive=true;
  BattleScreen.capT=0;
  Audio2.gate(); Audio2.thunder();
  B.screenShake=12;
  setTimeout(()=>{ div.classList.add('out'); setTimeout(()=>div.remove(),520); },1750);
  const wait=2100;
  setTimeout(()=>{ if(BattleScreen.active&&BattleScreen.serial===mySerial) BattleScreen.ready=true; },wait);
  setTimeout(()=>{
    if(!BattleScreen.active||BattleScreen.serial!==mySerial) return;
    BattleScreen.introActive=false;
    BattleScreen.capT=1.3;
  },wait+60);
  return true;
}
function buildBattleDOM(){
  if(BattleScreen.root) hideLayer(BattleScreen.root);
  const root=document.createElement('div');
  root.id='battleLayer';
  root.className='show';
  const tier=BattleScreen.monInfo.tier;
  const H=BattleScreen.hero, M=BattleScreen.mon, est=BattleScreen.est||{};
  const row=(k,v)=>'<div class="bs-row"><span>'+k+'</span><b>'+v+'</b></div>';
  const card=(cls,title,o)=>'<div class="bs-card '+cls+'"><div class="bs-title">'+title+'</div>'+
    row('攻击',fmt(o.atkMin)+'~'+fmt(o.atkMax))+
    row('防御',fmt(o.defMin)+'~'+fmt(o.defMax))+
    row('攻速',String(o.spd))+
    row('暴击',(o.crit||0)+'%')+'</div>';
  root.innerHTML=
    '<canvas id="battleCanvas" class="battle-canvas" width="1080" height="1920"></canvas>'+
    '<div class="b-hud">'+
      '<div class="b-names">'+
        '<div style="color:#ffe0a0">'+heroDef(S.hero).name+'</div>'+
        '<div style="color:'+(tier>=2?'#ff7a5c':'#e8d8b8')+'">'+((tier>0||BattleScreen.monInfo.bossLabel)?(BattleScreen.monInfo.bossLabel||tierLabel(tier))+' · ':'')+'Lv.'+BattleScreen.monInfo.level+' '+BattleScreen.monInfo.name+'</div>'+
      '</div>'+
      '<div class="b-bars">'+
        '<div class="b-bar hero"><div class="track"><div class="fill" id="bHeroFill"></div><div class="num" id="bHeroNum"></div></div><div class="b-buffs" id="bHeroBuffs"></div></div>'+
        '<div class="b-bar mon"><div class="track"><div class="fill" id="bMonFill"></div><div class="num" id="bMonNum"></div></div><div class="b-buffs" id="bMonBuffs"></div></div>'+
      '</div>'+
      '<div class="b-stats">'+
        card('hero',heroDef(S.hero).name+'（你）',H)+
        '<div class="bs-mid">'+
          '<div class="bs-verdict '+est.cls+'">'+(est.label||'—')+'</div>'+
          '<div class="bs-sub">余血 '+Math.round((est.remain||0)*100)+'%</div>'+
          '<div class="bs-sub">用时 ≈ '+(est.ttk?est.ttk.toFixed(1):'0')+'s</div>'+
        '</div>'+
        card('mon',BattleScreen.monInfo.name,M)+
      '</div>'+
      (BattleScreen.ultSet?'<div class="b-rage"><i id="bRage"></i><span>怒气 · 五雷轰顶</span></div>':'')+
    '</div>'+
    '<div class="b-caption" id="bCap"></div>'+
    '<div class="b-poison" id="bPoison"></div>'+
    '<div class="b-tip" id="bTip">实时对战 · 攻速越高出手越快</div>'+
    '<div class="skill-bar" id="bSkillBar"></div>'+
    '<div class="b-actions">'+
      '<button class="btn sm ghost" id="bPotion">用药</button>'+
      '<button class="btn sm ghost" id="bAuto">继续挂机</button>'+
      '<button class="btn sm red" id="bStop">停止战斗</button>'+
    '</div>';
  document.getElementById('ui').appendChild(root);
  BattleScreen.root=root;
  root.querySelector('#bStop').onclick=()=>{ Audio2.click(); stopBattle(true); };
  root.querySelector('#bPotion').onclick=()=>{
    Audio2.click();
    const r=useOnePotion();
    if(r){ toast('使用「'+r.name+'」，恢复 '+fmt(r.healed)+' 生命'); Audio2.heal(); healFx(); }
    else toast('没有可用药水');
    refreshBattleBars();
  };
  root.querySelector('#bAuto').onclick=()=>{
    BattleScreen.autoAfter=!BattleScreen.autoAfter;
    MapScreen.auto=BattleScreen.autoAfter;
    toast(BattleScreen.autoAfter?'战斗后继续自动探索':'战斗后停止自动探索');
    updateHUD();
  };
  BattleScreen.ctx=document.getElementById('battleCanvas').getContext('2d');
  // p25 战技条：新战斗重置冷却，按当前是否自动探索决定默认施放方式
  if(typeof Skills!=='undefined'){
    try{ Skills.onBattleStart(); Skills.renderBar(); }catch(e){ console.warn('战技条初始化失败',e); }
  }
  refreshBattleBars();
}
function useOnePotion(){
  const need=BattleScreen.heroMax-BattleScreen.hero.hp;
  if(need<=0) return null;
  let best=-1,bestScore=Infinity;
  for(let i=0;i<S.bag.length;i++){
    const b=S.bag[i];
    if(b.kind!=='potion') continue;
    const p=potionDef(b.id||0);
    const score=Math.abs(p.heal-need)<need*0.25?-1e9:Math.abs(p.heal-need);
    if(score<bestScore){ bestScore=score; best=i; }
  }
  if(best<0) return null;
  const r=usePotionAt(best);
  if(!r) return null;
  BattleScreen.hero.hp=Math.min(BattleScreen.heroMax,BattleScreen.hero.hp+r.healed);
  S.hp=Math.ceil(BattleScreen.hero.hp);
  return r;
}
function healFx(){
  for(let i=0;i<16;i++){
    BattleScreen.particles.push({x:BattleScreen.heroX+Math.random()*80-40,y:BattleScreen.heroY+420,vy:-70-Math.random()*60,vx:(Math.random()-0.5)*40,life:0.8,max:0.8,size:3,color:'rgba(140,230,130,.85)'});
  }
}
function refreshBattleBars(){
  const r=BattleScreen.root; if(!r) return;
  const hf=r.querySelector('#bHeroFill'), mf=r.querySelector('#bMonFill');
  if(hf) hf.style.width=clamp(BattleScreen.hero.hp/BattleScreen.heroMax*100,0,100)+'%';
  if(mf) mf.style.width=clamp(BattleScreen.mon.hp/BattleScreen.monMax*100,0,100)+'%';
  const hn=r.querySelector('#bHeroNum'), mn=r.querySelector('#bMonNum');
  if(hn) hn.textContent=fmt(Math.max(0,Math.ceil(BattleScreen.hero.hp)))+' / '+fmt(BattleScreen.heroMax);
  if(mn) mn.textContent=fmt(Math.max(0,Math.ceil(BattleScreen.mon.hp)))+' / '+fmt(BattleScreen.monMax);
  const rg=r.querySelector('#bRage');
  if(rg) rg.style.width=clamp(BattleScreen.rage/RAGE_MAX*100,0,100)+'%';
  // Buff 图标 / 层数 / 剩余时间条
  const B=BattleScreen;
  if(B.hbuff){
    // p62：表现层负面（怪物挂的流血 / 中毒）并入同一排图标，剩余时间由 updateBuffStrip 统一渲染
    const hlist=BuffEngine.snapshot(B.hbuff,B.buffT);
    const mlist=BuffEngine.snapshot(B.mbuff,B.buffT);
    const extraH=(typeof P62!=='undefined')?P62.vfxList('hero'):[];
    const extraM=(typeof P62!=='undefined')?P62.vfxList('mon'):[];
    updateBuffStrip(r.querySelector('#bHeroBuffs'),hlist.concat(extraH),'H');
    updateBuffStrip(r.querySelector('#bMonBuffs'),mlist.concat(extraM),'M');
    const dotOn=BuffEngine.dotParts(B.mbuff).length>0||extraM.some(b=>P62.statusKind&&P62.statusKind(b)==='poison');
    const pv=r.querySelector('#bPoison');
    if(pv) pv.classList.toggle('on',dotOn);
  }
}
/* 只在「种类 / 层数」变化时重建 DOM，时间条每帧只改宽度，移动端不产生多余回流
   战斗内最多展示 8 个 Buff 图标，超出折叠为「+N」 */
function updateBuffStrip(node,list,key){
  if(!node) return;
  const B=BattleScreen;
  const MAX=8, KEEP=7;
  const shown=list.length>MAX?list.slice(0,KEEP):list;
  const extra=list.length>MAX?list.length-KEEP:0;
  const sig=shown.map(b=>b.id+':'+b.stacks).join(',')+'|'+extra;
  if(B['_buffSig'+key]!==sig){
    B['_buffSig'+key]=sig;
    node.innerHTML=shown.map(b=>
      '<div class="b-buff" style="--bc:'+b.color+'" title="'+b.name+'：'+Math.round(b.remain*10)/10+'s">'+
        '<i>'+b.icon+'</i>'+(b.stacks>1?'<b>'+b.stacks+'</b>':'')+
        '<u>'+Math.max(0,Math.ceil(b.remain||0))+'s</u>'+
        '<span><em style="width:'+(b.ratio*100)+'%"></em></span>'+
      '</div>').join('')+
      (extra?'<div class="b-buff more" title="其余 '+extra+' 个状态已折叠">+'+extra+'</div>':'');
  }
  const bars=node.querySelectorAll('.b-buff em');
  for(let i=0;i<bars.length&&i<shown.length;i++){
    bars[i].style.width=(shown[i].ratio*100)+'%';
  }
  /* p62：剩余秒数每帧局部改写，不重建 DOM */
  const secs=node.querySelectorAll('.b-buff u');
  for(let i=0;i<secs.length&&i<shown.length;i++){
    const txt=Math.max(0,Math.ceil(shown[i].remain||0))+'s';
    if(secs[i].textContent!==txt) secs[i].textContent=txt;
  }
}
function battleLoop(ts){
  if(!BattleScreen.active){ BattleScreen.raf=0; return; }
  const dt=Math.min(0.05,(ts-BattleScreen.last)/1000||0.016);
  BattleScreen.last=ts;
  BattleScreen.t+=dt;
  updateBattle(dt);
  renderBattle(dt);
  BattleScreen.raf=requestAnimationFrame(battleLoop);
}
function updateBattle(dt){
  const B=BattleScreen;
  /* p62：表现层推进（帧率采样 / DoT 脉冲 / 消散队列），与数值无关 */
  if(typeof P62!=='undefined') P62.step(dt);
  B.heroLunge=Math.max(0,B.heroLunge-dt*B.attackRate*1.6);
  B.monLunge=Math.max(0,B.monLunge-dt*7);
  B.heroHurt=Math.max(0,B.heroHurt-dt*3.6);
  B.monHurt=Math.max(0,B.monHurt-dt*3.6);
  B.heroAttack=Math.max(0,B.heroAttack-dt*B.attackRate);
  B.monAttack=Math.max(0,B.monAttack-dt*4.4);
  B.hitFlash=Math.max(0,B.hitFlash-dt*4);
  B.screenShake=Math.max(0,B.screenShake-dt*26);
  B.fxT+=dt; B.killT+=dt;
  /* p58：视觉层推进（闪白 / 死亡溶解 / 弹道），与战斗数值完全解耦 */
  if(B.hitWhite>0) B.hitWhite=Math.max(0,B.hitWhite-dt*4.4);
  if(B.heroWhite>0) B.heroWhite=Math.max(0,B.heroWhite-dt*4.4);
  if(B.ultCharge>0) B.ultCharge=Math.max(0,B.ultCharge-dt);
  if(B.monDeadT>=0) B.monDeadT+=dt;
  for(let i=B.projs.length-1;i>=0;i--){
    const pr=B.projs[i];
    if(typeof P58!=='undefined'&&P58.stepProj(pr,dt)){
      if(typeof P58!=='undefined') P58.spark(B.particles,pr.x1,pr.y1,9,pr.rgb,190);
      B.hitWhite=1; B.hitCrit=!!pr.crit;
      B.projs.splice(i,1);
    }
  }
  if(B.capT>0) B.capT-=dt;
  if(typeof P58!=='undefined'&&B.particles.length>P58.MAXP) B.particles.splice(0,B.particles.length-P58.MAXP);
  for(let i=B.particles.length-1;i>=0;i--){
    const p=B.particles[i];
    p.x+=p.vx*dt; p.y+=p.vy*dt; p.vy+=(p.grav==null?260:p.grav)*dt; p.life-=dt;
    if(p.life<=0) B.particles.splice(i,1);
  }
  for(let i=B.floats.length-1;i>=0;i--){
    const f=B.floats[i];
    f.y+=f.vy*dt; f.vy+=110*dt; f.life-=dt;
    if(f.life<=0) B.floats.splice(i,1);
  }
  // 雷电
  for(let i=B.bolts.length-1;i>=0;i--){
    const b=B.bolts[i];
    if(b.delay>0){ b.delay-=dt; continue; }
    b.t+=dt;
    if(b.t>b.dur){ B.bolts.splice(i,1); }
  }
  if(B.ended||!B.ready) { if(B.pendingFinish) finishBattle(B.pendingWin); return; }
  if(B.dying) return;
  // Buff：计时 / 过期清理 / 持续伤害与持续恢复（层数越高越快）
  B.buffT+=dt;
  BuffEngine.tick(B.hbuff,B.buffT);
  BuffEngine.tick(B.mbuff,B.buffT);
  if(!B.killing&&!B.ended){
    const dots=BuffEngine.dotParts(B.mbuff);
    const hot=BuffEngine.hotPerSec(B.hbuff,B.heroMax);
    if(dots.length||hot>0){
      B.dotAcc+=dt;
      let ticks=0;
      while(B.dotAcc>=1&&!B.killing&&ticks++<5){
        B.dotAcc-=1;
        for(const p of dots){
          const d=Math.max(1,Math.round(p.dps*(1-(B.mon.dotResist||0))));
          B.mon.hp-=d;
          addFloat(B.monX+(Math.random()-0.5)*60,(B.monY||1200)-24,'-'+fmt(d),p.color||'#8ee06a',30);
          if(typeof P62!=='undefined') P62.dotPulse(B.monX,B.monY+180,p.id||p.name);
          if(B.mon.hp<=0){ B.mon.hp=0; break; }
        }
        if(hot>0&&B.hero.hp>0){
          const before=B.hero.hp;
          B.hero.hp=Math.min(B.heroMax,B.hero.hp+Math.max(1,Math.round(hot)));
          if(B.hero.hp>before){
            addFloat(B.heroX+(Math.random()-0.5)*40,B.heroY-70,'+'+fmt(Math.round(B.hero.hp-before)),'#8ed178',28);
            if(typeof P62!=='undefined') P62.healPulse(B.heroX,B.heroY+420);
          }
        }
        if(B.mon.hp<=0) break;
      }
      refreshBattleBars();
      if(B.mon.hp<=0){ checkEnd(); return; }
    }else B.dotAcc=0;
  }
  // p25 战技：冷却计时 + 自动施放（不弹窗、不打断挂机）
  if(typeof Skills!=='undefined') Skills.tick(dt);
  B.elapsed+=dt;
  if(B.ultSet) B.rage=Math.min(RAGE_MAX,B.rage+RAGE_REGEN*dt);
  /* p58：血条 / Buff 条最多 10fps 刷新一次，避免每帧大量 DOM 读写拖慢战斗帧 */
  B.barT=(B.barT||0)+dt;
  if(B.barT>=0.1){ B.barT=0; refreshBattleBars(); }
  if(B.hero.spd>0){
    const gap=6.2/Math.max(1,B.hero.spd);
    B.accH+=dt;
    let guard=0;
    while(B.accH>=gap&&!B.ended&&guard++<10){ B.accH-=gap; strike(true); }
  }
  // 麻痹：怪物被控期间不积累出手，控制结束后重新计时
  if(!B.ended&&BuffEngine.stunned(B.mbuff,B.buffT)){ B.accM=0; }
  else if(!B.ended&&B.mon.spd>0&&B.mon.hp>0){
    const gap=6.2/Math.max(1,B.mon.spd);
    B.accM+=dt;
    let guard=0;
    while(B.accM>=gap&&!B.ended&&guard++<10){ B.accM-=gap; strike(false); }
  }
  if(!B.ended&&B.ultSet&&B.rage>=RAGE_MAX) castUltimate();
}
/* 普攻与战技共用同一套命中结算：减益/增益乘区 → rollHit（暴击 / 幸运）→ 角色被动 */
function heroHit(att,def,mult){
  const B=BattleScreen;
  const atkMul=BuffEngine.atkMul(B.hbuff);
  const defMul=BuffEngine.defMul(B.mbuff);
  const attEff=Object.assign({},att,{atkMin:att.atkMin*atkMul,atkMax:att.atkMax*atkMul});
  const defEff=Object.assign({},def,{defMin:def.defMin*defMul,defMax:def.defMax*defMul});
  const res=rollHit(attEff,defEff,mult||1,'hero');
  // p33：终局 BOSS 保底伤害（8% 攻击），低攻玩家也能推进但依然很慢
  if(B.finalBoss&&res.heal<=0){
    const floorDmg=Math.max(1,Math.round(Math.max(attEff.atkMin,attEff.atkMax)*0.08));
    if(res.dmg<floorDmg) res.dmg=floorDmg;
  }
  // 笙「刀意不熄」：残血攻击 +25%
  if(heroDef(S.hero).passive.id==='blade'&&B.hero.hp/B.heroMax<0.4) res.dmg=Math.round(res.dmg*1.25);
  return res;
}
/* 怪物出手：同一套 rollHit，再叠加砺的减伤与战技「铁壁」的防御增益 */
function monHit(att,def,mult){
  const B=BattleScreen;
  const atkMul=BuffEngine.atkMul(B.mbuff);
  const defMul=BuffEngine.defMul(B.hbuff);
  const attEff=Object.assign({},att,{atkMin:att.atkMin*atkMul,atkMax:att.atkMax*atkMul});
  const defEff=Object.assign({},def,{defMin:def.defMin*defMul,defMax:def.defMax*defMul});
  const res=rollHit(attEff,defEff,mult||1,'mon');
  if(res.dmg>0){
    let d=res.dmg;
    // 砺「守拙」：减伤 12%，每场首次受伤再减 40%
    if(heroDef(S.hero).passive.id==='guard'){
      d*=0.88;
      if(!B.guardUsed){ d*=0.6; B.guardUsed=true; }
    }
    // 战技增益「铁壁」：受到伤害降低
    const up=(BuffEngine.defUp?BuffEngine.defUp(B.hbuff):0);
    if(up>0) d*=Math.max(0,1-up);
    res.dmg=Math.round(d);
  }
  return res;
}
function strike(isHero){
  const B=BattleScreen;
  if(B.ended||B.killing||B.dying) return;
  // 麻痹：怪物无法出手（单机实时战斗与服务端回合制同一套控制规则）
  if(!isHero&&BuffEngine.stunned(B.mbuff,B.buffT)) return;
  // 隐身：持有者出手时立即解除（先解除，避免本次刚触发的隐身被立刻抹掉）
  if(isHero) BuffEngine.onAttack(B.hbuff);
  const att=isHero?B.hero:B.mon, def=isHero?B.mon:B.hero;
  // 隐身 40% 闪避：怪物这次攻击完全落空
  if(!isHero){
    const dodge=BuffEngine.dodge(B.hbuff);
    if(dodge>0&&Rng.next()<dodge){
      B.monAttack=1; B.monLunge=1;
      addFloat(B.heroX+(Math.random()-0.5)*60,B.heroY-40,'闪 避','#9fb8ff',40);
      return;
    }
  }
  // 减益 / 增益乘区与角色被动全部走同一套命中结算：普攻与战技共用
  const res=isHero?heroHit(att,def,1):monHit(att,def,1);
  if(isHero){
    B.heroAttack=1; B.heroLunge=1;
    if(B.ultSet) B.rage=Math.min(RAGE_MAX,B.rage+RAGE_ON_ATTACK);
    if(res.heal>0){
      def.hp=Math.min(B.monMax,def.hp+res.heal);
      addFloat(B.monX,B.monY-30,'+'+fmt(res.heal),'rgba(130,230,120,.95)',40);
    }else{
      def.hp-=res.dmg;
      B.monHurt=1;
      if(res.dmg>0){
        // 记录本角色的攻击特效（暴击加长加亮）
        B.fxT=0; B.fxCrit=!!res.crit;
        B.fxDur=Art.heroFxDur(S.hero)*(res.crit?1.25:1);
        addFloat(B.monX+(Math.random()-0.5)*70,B.monY-40,res.crit?fmt(res.dmg)+'!':fmt(res.dmg),res.crit?'#ffd850':(res.luck==='up'?'#ffa040':'#ff6a4a'),res.crit?54:42);
        slashFx(B.monX,B.monY,res.crit,Art.heroFxColor(S.hero));
        /* p58：命中闪白 + 火花 + 远程弹道；只做表现，不影响伤害结算 */
        B.hitWhite=1; B.hitCrit=!!res.crit;
        if(typeof P62!=='undefined') P62.wound('mon');
        if(typeof P58!=='undefined'){
          const st=p58AtkStyle();
          P58.spark(B.particles,B.monX,B.monY+60,res.crit?12:7,st.rgb,210);
          if(st.s==='ranged'&&typeof P62==='undefined'){
            B.projs.push(P58.proj({
              x0:B.heroX+110,y0:B.heroY+250,x1:B.monX-20,y1:B.monY+150,
              dur:0.15,arc:24,rgb:st.rgb,kind:S.hero==='wu'?'soul':'fire',crit:res.crit
            }));
          }
        }
        if(res.crit){ Audio2.crit(); B.screenShake=Math.max(B.screenShake,12); } else Audio2.hit();
        // 命中后按词条触发中毒 / 隐身 / 护盾
        rollBuffProcs();
      }else{
        addFloat(B.monX,B.monY-30,'0','#b8b8b8',34);
        Audio2.hit();
      }
    }
  }else{
    B.monAttack=1; B.monLunge=1;
    if(res.heal>0){
      def.hp=Math.min(B.heroMax,def.hp+res.heal);
      addFloat(B.heroX,B.heroY-30,'+'+fmt(res.heal),'rgba(130,230,120,.95)',40);
    }else{
      // 护盾优先吸收：吸满或破盾后再扣生命
      let dmg=res.dmg, absorbed=0;
      if(dmg>0){
        const ab=BuffEngine.absorb(B.hbuff,dmg);
        absorbed=ab.absorbed; dmg=ab.dmg;
        if(absorbed>0) addFloat(B.heroX,B.heroY-84,'护盾 -'+fmt(absorbed),'#ffd36a',32);
      }
      def.hp-=dmg;
      if(dmg>0){ B.heroHurt=1; B.hitFlash=1; B.heroWhite=1; }
      /* p62：怪物给玩家挂负面 —— 纯表现状态（图标 / 跳字 / 身上动画），不改结算 */
      if(dmg>0&&typeof P62!=='undefined'){
        P62.wound('hero');
        const bad=P62.monsterDebuff('hero',B.monInfo.tier||0);
        if(bad) addFloat(B.heroX+(Math.random()-0.5)*50,B.heroY+30,bad.icon+' '+bad.name,bad.color,32);
      }
      if(typeof P58!=='undefined'&&dmg>0) P58.spark(B.particles,B.heroX,B.heroY+300,6,'255,140,90',170);
      if(B.ultSet&&dmg>0) B.rage=Math.min(RAGE_MAX,B.rage+RAGE_ON_HURT);
      if(dmg>0){
        addFloat(B.heroX+(Math.random()-0.5)*70,B.heroY-40,fmt(dmg),res.crit?'#ffd850':'#ff8a70',res.crit?50:40);
        slashFx(B.heroX,B.heroY,false);
        Audio2.hurt();
      }else if(!absorbed){
        addFloat(B.heroX,B.heroY-30,'0','#b8b8b8',32);
      }
    }
  }
  refreshBattleBars();
  S.hp=Math.max(0,Math.ceil(B.hero.hp));
  checkEnd();
  if(B.ultSet) refreshBattleBars();
}
/* 命中后结算装备词条：每个 Buff 独立判定，受幸运对抗 / procBonus / ICD / 叠加上限约束 */
function rollBuffProcs(){
  const B=BattleScreen;
  if(!B.affixBuffs) return;
  const ids=Object.keys(B.affixBuffs);
  if(!ids.length) return;
  const t=B.buffT;
  const ctx={power:(B.hero.atkMin+B.hero.atkMax)/2,hpMax:B.heroMax,boss:(B.monInfo.tier||0)>=2};
  for(const id of ids){
    const d=BuffEngine.def(id); if(!d) continue;
    const st=d.target==='enemy'?B.mbuff:B.hbuff;
    if(d.target==='enemy') ctx.tenacity=B.mon.tenacity||0;
    else ctx.tenacity=B.hero.tenacity||0;
    const pb=(B.procBonusByBuff&&B.procBonusByBuff[id])||0;
    if(!BuffEngine.tryProc(st,id,B.hero,B.mon,pb,t,ctx)) continue;
    if(d.target==='enemy'){
      const b=st.list[id]||{};
      const tip=d.control?('麻痹 '+(b.dur||0)+'s'):(d.name+' '+(BuffEngine.stacks(st,id)>1?'×'+BuffEngine.stacks(st,id):''));
      addFloat(B.monX+(Math.random()-0.5)*50,B.monY-78,tip,d.color,32);
    }else{
      addFloat(B.heroX,B.heroY-40,d.name+(BuffEngine.stacks(st,id)>1?' ×'+BuffEngine.stacks(st,id):''),d.color,34);
    }
  }
}
function slashFx(x,y,crit,color){
  const base=color||'rgba(255,150,110,';
  const n=crit?16:8;
  for(let i=0;i<n;i++){
    const a=Math.random()*Math.PI*2, sp=90+Math.random()*(crit?240:130);
    BattleScreen.particles.push({x,y:y-10,vx:Math.cos(a)*sp,vy:Math.sin(a)*sp-50,life:0.35+Math.random()*0.3,max:0.6,size:2+Math.random()*3,color:base+(crit?0.92:0.8)+')'});
  }
}
function addFloat(x,y,text,color,size){
  BattleScreen.floats.push({x:x+(Math.random()-0.5)*30,y,text,color:color||'#fff',size:size||36,life:0.95,vy:-86});
}
function checkEnd(){
  const B=BattleScreen;
  if(B.ended||B.killing||B.dying) return;
  if(B.mon.hp<=0){
    B.mon.hp=0; refreshBattleBars();
    B.killing=true;
    B.caption='恶念散 了'; B.capT=1.2;
    // 击杀强化反馈：本角色特效放大一档
    B.killT=0; B.killDur=1.0;
    /* p58：死亡溶解 —— 保留怪物身形 0.95s 渐隐并升起余烬 */
    B.monDeadT=0;
    for(let i=0;i<24;i++){
      const a=Math.random()*Math.PI*2, sp=40+Math.random()*180;
      B.particles.push({x:B.monX,y:B.monY,vx:Math.cos(a)*sp,vy:Math.sin(a)*sp-40,life:0.7+Math.random()*0.6,max:1.2,size:2+Math.random()*4,color:'rgba(255,200,140,.9)'});
    }
    if(typeof P58!=='undefined'){
      // 上升余烬：扩散慢、上浮快，读起来像「烧尽」
      for(let i=0;i<18;i++){
        P58.push(B.particles,{
          x:B.monX+(Math.random()-0.5)*180,y:B.monY+120+Math.random()*180,
          vx:(Math.random()-0.5)*40,vy:-40-Math.random()*80,
          life:0.7+Math.random()*0.6,max:1.3,size:2+Math.random()*3,
          color:'rgba(255,214,150,.85)',grav:-30
        });
      }
    }
    // 结算延时绑定本场战斗：换层/新战斗后旧定时器自动作废
    const my=B.serial;
    setTimeout(()=>{ if(BattleScreen.active&&BattleScreen.serial===my) finishBattle(true); },760);
  }else if(B.hero.hp<=0){
    B.hero.hp=0; refreshBattleBars();
    // 先演一段倒地，再结算，避免画面瞬间切走
    B.dying=true;
    B.caption='你 倒 下 了'; B.capT=1.4;
    const my=B.serial;
    setTimeout(()=>{ if(BattleScreen.active&&BattleScreen.serial===my) finishBattle(false); },700);
  }
}
function castUltimate(){
  const B=BattleScreen;
  B.rage=0; B.ultCount++; refreshBattleBars();
  B.caption=ULT.name.split('').join(' ')+' ！'; B.capT=1.7;
  Audio2.thunder();
  B.screenShake=12;
  /* p58：技能蓄力光效 —— 光点向角色收束（纯表现，不延时结算） */
  B.ultCharge=0.42;
  if(typeof P58!=='undefined'){
    for(let i=0;i<14;i++){
      const a=(i/14)*Math.PI*2, r=180+(i%3)*40;
      P58.push(B.particles,{
        x:B.heroX+Math.cos(a)*r,y:B.heroY+300+Math.sin(a)*r*0.6,
        vx:-Math.cos(a)*r*2.4,vy:-Math.sin(a)*r*1.6-60,
        life:0.34,max:0.42,size:2.4,color:'rgba(180,225,255,.9)',grav:0
      });
    }
  }
  const dmgResults=[];
  for(let i=0;i<ULT.bolts;i++){
    const res=rollHit(B.hero,B.mon,ULT.mult,'hero');
    dmgResults.push(res);
    if(res.heal>0){ B.mon.hp=Math.min(B.monMax,B.mon.hp+res.heal); }
    else B.mon.hp-=res.dmg;
    if(B.mon.hp<=0) break;
  }
  // 落雷
  for(let i=0;i<ULT.bolts;i++){
    const off=(i-(ULT.bolts-1)/2)*54;
    B.bolts.push({x:B.monX+off,y:B.monY,delay:i*0.06,t:0,dur:0.42,seed:Math.random()*1000});
  }
  B.monHurt=1;
  const ultSerial=B.serial;
  setTimeout(()=>{
    if(!BattleScreen.active||BattleScreen.serial!==ultSerial) return;
    dmgResults.forEach((res,i)=>{
      const off=(i-(ULT.bolts-1)/2)*54;
      if(res.heal>0) addFloat(BattleScreen.monX+off,BattleScreen.monY-40,'+'+fmt(res.heal),'#8ee67e',40);
      else addFloat(BattleScreen.monX+off,BattleScreen.monY-40,'雷 '+fmt(res.dmg),'#9cdcff',res.crit?50:40);
    });
    refreshBattleBars();
    S.hp=Math.max(0,Math.ceil(BattleScreen.hero.hp));
    checkEnd();
  },260);
}
function renderBattle(dt){
  const B=BattleScreen, ctx=B.ctx;
  if(!ctx) return;
  const W=1080,H=1920;
  ctx.save();
  ctx.clearRect(0,0,W,H);
  const shake=B.screenShake>0?(Math.random()-0.5)*B.screenShake:0;
  ctx.translate(shake,(Math.random()-0.5)*B.screenShake*0.6);
  // p58：主题分层背景（远景 / 中景 / 地面 / 前景剪影 + 视差 + 雾气 + 环境粒子）
  // 优先画到战斗层里的独立背景画布（低频重绘），主画布只保留角色与特效
  if(typeof P58!=='undefined'&&P58.bgDom&&P58.bgDom(B.root,{floor:MapScreen.floorNum,t:B.t,arena:false,low:B.low})){
    if(B.monInfo.tier>=3){ ctx.fillStyle='rgba(12,4,4,.24)'; ctx.fillRect(0,0,W,H); }
  }else if(typeof P58!=='undefined'){
    P58.bg(ctx,W,H,{floor:MapScreen.floorNum,t:B.t,arena:false,low:B.low});
    if(B.monInfo.tier>=3){ ctx.fillStyle='rgba(12,4,4,.24)'; ctx.fillRect(0,0,W,H); }
  }else{
    const g0=ctx.createLinearGradient(0,0,0,H);
    g0.addColorStop(0,'#1a0f0a'); g0.addColorStop(.5,'#2a1a12'); g0.addColorStop(1,'#0a0605');
    ctx.fillStyle=g0; ctx.fillRect(0,0,W,H);
  }
  // 顶部 & 底部渐隐：保证 HUD 可读（p58：渐变对象缓存，避免每帧重建）
  if(!B.gradTop||B.gradH!==H){
    B.gradH=H;
    B.gradTop=ctx.createLinearGradient(0,0,0,460);
    B.gradTop.addColorStop(0,'rgba(4,3,2,.92)'); B.gradTop.addColorStop(1,'rgba(4,3,2,0)');
    B.gradBot=ctx.createLinearGradient(0,H-560,0,H);
    B.gradBot.addColorStop(0,'rgba(4,3,2,0)'); B.gradBot.addColorStop(1,'rgba(4,3,2,.95)');
  }
  ctx.fillStyle=B.gradTop; ctx.fillRect(0,0,W,460);
  ctx.fillStyle=B.gradBot; ctx.fillRect(0,H-560,W,560);
  // 台面光
  const stageY=1260;
  const rg=ctx.createRadialGradient(W/2,stageY,20,W/2,stageY,700);
  rg.addColorStop(0,'rgba(255,170,90,.18)'); rg.addColorStop(1,'rgba(255,170,90,0)');
  ctx.fillStyle=rg; ctx.fillRect(0,stageY-600,W,900);
  // 站位
  B.heroX=W/2-240; B.monX=W/2+238;
  const tier=B.monInfo.tier||0;
  const monH=tier>=3?690:tier>=2?590:tier>=1?530:455;
  const heroH=620;
  B.monY=stageY+34-monH;
  B.heroY=stageY+46-heroH;
  // 脚底：柔和阴影 + 主题光环灵纹（p58 不再使用硬边圆圈）
  const runeRgb=(typeof P58!=='undefined'?P58.cfg(MapScreen.floorNum,false).rune:'255,180,110');
  const heroRgb=(typeof ART_HERO_FX!=='undefined'&&ART_HERO_FX[S.hero])?ART_HERO_FX[S.hero].color:'255,200,140';
  if(typeof P58!=='undefined'){
    P58.shadow(ctx,B.heroX,stageY+46,168,34,0.85);
    P58.shadow(ctx,B.monX,stageY+34,220,38,0.9);
    P58.aura(ctx,B.heroX,stageY+44,124,32,heroRgb,B.t,{low:B.low});
    P58.aura(ctx,B.monX,stageY+32,170,40,tier>=2?'255,110,80':runeRgb,B.t,{low:B.low});
  }else{
    const sh1=ctx.createRadialGradient(B.heroX,stageY+44,8,B.heroX,stageY+44,170);
    sh1.addColorStop(0,'rgba(0,0,0,.6)'); sh1.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle=sh1; ctx.beginPath(); ctx.ellipse(B.heroX,stageY+44,160,30,0,0,7); ctx.fill();
  }
  // 怪物
  const monShake=B.monHurt>0?(Math.random()-0.5)*12:0;
  const deathK=B.monDeadT>=0?clamp(B.monDeadT/B.monDeadDur,0,1):0;
  if(B.mon.hp>0||B.bolts.length||B.monDeadT>=0){
    const mk=Art.monImageKey(B.monInfo);
    if(deathK>0) ctx.globalAlpha=1-deathK*0.92;
    glow(ctx,B.monX,B.monY+monH*0.45,monH*0.46,tier>=2?'rgba(255,70,50,ALPHA)':'rgba(255,110,70,ALPHA)',tier>=2?0.34:0.2);
    const drew=Art.drawCutout(ctx,mk,B.monX-B.monLunge*42+monShake,stageY+34,monH,B.t,{flip:true,seed:7});
    if(!drew) Art.drawMonster(ctx,B.monX-B.monLunge*38+monShake,B.monY+monH*0.5,monH*0.9,BattleScreen.monInfo,B.t,{});
    ctx.globalAlpha=1;
    // p58：死亡溶解 + 余烬
    if(deathK>0&&typeof P58!=='undefined'){
      P58.embers(ctx,B.monX,B.monY+monH*0.55,monH*0.55,monH*0.75,deathK,runeRgb);
    }
  }
  // 角色攻击特效：仅保留击杀时的大特效（常规命中由 p58 刀光 / 弹道 / 闪白承担）
  const fxId=S.hero;
  const fxY=stageY+34-monH*0.42;
  if(B.killT<B.killDur){
    Art.heroFx(ctx,fxId,B.monX,fxY,monH*0.62,B.killT/B.killDur,{kill:true,low:B.low});
  }
  // 英雄
  const heroShake=B.heroHurt>0?(Math.random()-0.5)*10:0;
  const auraCol=Art.heroFxColor(S.hero);
  glow(ctx,B.heroX,B.heroY+heroH*0.5,300,auraCol+'ALPHA)',0.15);
  const hstate=B.dying?'down':(B.heroAttack>0.15?'attack':'idle');
  /* p62：装备搭配待机光效（品质 / 强化 / 套装 / 武器），绘制在人物下方并裁在舞台区 */
  const p62Prof=(typeof P62!=='undefined')?P62.profile({heroId:S.hero}):null;
  if(typeof P62!=='undefined'&&!B.dying){
    P62.idle(ctx,{x:B.heroX,y:stageY+48,s:heroH,t:B.t,p:p62Prof,low:B.low});
  }
  const hdrew=Art.drawHeroFigure(ctx,Art.heroCutoutKey(S.hero),B.heroX+heroShake,stageY+48,heroH,B.t,
    {dir:'right',state:hstate,attackK:B.heroAttack,hurt:B.heroHurt,seed:2,low:B.low,fxColor:auraCol,noSlash:true});
  if(!hdrew) Art.drawHero(ctx,B.heroX-B.heroLunge*36+heroShake,B.heroY+heroH*0.55,320,B.t,'right',{attack:B.heroAttack>0.2});
  // p62：增益持续光效 / 释放法阵 / 负面状态动画（怪物命中的负面也画在怪物身上）
  if(typeof P62!=='undefined'){
    const hSnap=BuffEngine.snapshot(B.hbuff,B.buffT);
    const mSnap=BuffEngine.snapshot(B.mbuff,B.buffT);
    P62.buffs(ctx,{key:'hero',x:B.heroX,y:stageY+48,s:heroH,t:B.t,list:hSnap,low:B.low});
    P62.statuses(ctx,{x:B.heroX,y:stageY+48,w:heroH*0.45,h:heroH,t:B.t,list:P62.mergeStatus(hSnap,'hero'),low:B.low});
    if(B.mon.hp>0||B.monDeadT>=0){
      P62.statuses(ctx,{x:B.monX,y:stageY+34,w:monH*0.48,h:monH,t:B.t,list:P62.mergeStatus(mSnap,'mon'),low:B.low});
    }
    P62.weaponGlow(ctx,{x:B.heroX,y:stageY+48,s:heroH,t:B.t,p:p62Prof,low:B.low});
  }
  // p58：近战突进刀光弧 / 远程弹道拖尾 / 技能蓄力 / 命中闪白
  const atkStyle=p58AtkStyle();
  if(typeof P62!=='undefined'){
    /* p62：攻击轨迹按武器类型（剑 / 枪 / 弓 / 法杖）区分，品质越高越亮 */
    if(B.heroAttack>0.04&&!B.dying){
      P62.attack(ctx,{
        from:{x:B.heroX+90,y:B.heroY+320},to:{x:B.monX-26,y:fxY+monH*0.10},
        k:1-B.heroAttack,crit:B.fxCrit,p:p62Prof,dir:1,scale:monH,t:B.t
      });
    }
    for(const pr of B.projs) P58.drawProj(ctx,pr);
    if(B.hitWhite>0&&B.monDeadT<0) P58.hitBurst(ctx,B.monX,fxY+monH*0.10,monH*0.36,1-B.hitWhite,atkStyle.rgb,B.hitCrit);
    if(B.heroWhite>0) P58.hitBurst(ctx,B.heroX,B.heroY+heroH*0.46,150,1-B.heroWhite,'255,130,90',false);
    if(B.ultCharge>0) P58.charge(ctx,B.heroX,B.heroY+heroH*0.40,200,1-B.ultCharge/0.42,'170,220,255');
    P62.drawPulses(ctx);
  }else if(typeof P58!=='undefined'){
    if(atkStyle.s==='melee'&&B.heroAttack>0.05&&!B.dying){
      P58.slashArc(ctx,B.monX-20,fxY,monH*0.33,1-B.heroAttack,atkStyle.rgb,B.fxCrit,1);
    }
    for(const pr of B.projs) P58.drawProj(ctx,pr);
    if(B.hitWhite>0&&B.monDeadT<0) P58.hitBurst(ctx,B.monX,fxY+monH*0.10,monH*0.36,1-B.hitWhite,atkStyle.rgb,B.hitCrit);
    if(B.heroWhite>0) P58.hitBurst(ctx,B.heroX,B.heroY+heroH*0.46,150,1-B.heroWhite,'255,130,90',false);
    if(B.ultCharge>0) P58.charge(ctx,B.heroX,B.heroY+heroH*0.40,200,1-B.ultCharge/0.42,'170,220,255');
  }
  // 雷电
  for(const b of B.bolts){
    if(b.delay>0) continue;
    const k=1-b.t/b.dur;
    ctx.save();
    ctx.globalCompositeOperation='lighter';
    ctx.strokeStyle='rgba(180,225,255,'+(0.8*k)+')';
    ctx.lineWidth=4+8*k;
    ctx.beginPath();
    let x=b.x, y=b.y-1400;
    ctx.moveTo(x,y);
    let rnd=b.seed;
    while(y<b.y-60){
      rnd=(rnd*9301+49297)%233280;
      const jitter=(rnd/233280-0.5)*90;
      y+=90; x=jitter;
      ctx.lineTo(b.x+x,y);
    }
    ctx.stroke();
    ctx.strokeStyle='rgba(255,255,255,'+(0.95*k)+')';
    ctx.lineWidth=2;
    ctx.stroke();
    ctx.restore();
    if(k>0.55){
      const g2=ctx.createRadialGradient(b.x,b.y,4,b.x,b.y,180*Math.min(1,k*1.2));
      g2.addColorStop(0,'rgba(220,245,255,.8)'); g2.addColorStop(1,'rgba(120,190,255,0)');
      ctx.fillStyle=g2; ctx.beginPath(); ctx.arc(b.x,b.y,180*Math.min(1,k*1.2),0,7); ctx.fill();
    }
  }
  // 粒子
  for(const p of B.particles){
    ctx.globalAlpha=clamp(p.life/p.max,0,1);
    ctx.fillStyle=p.color;
    ctx.beginPath(); ctx.arc(p.x,p.y,p.size,0,7); ctx.fill();
  }
  ctx.globalAlpha=1;
  // 受击闪红
  if(B.hitFlash>0){
    ctx.fillStyle='rgba(200,40,20,'+(B.hitFlash*0.22)+')';
    ctx.fillRect(0,0,W,H);
  }
  // 飘字
  for(const f of B.floats){
    const a=clamp(f.life/0.95,0,1);
    ctx.globalAlpha=a;
    ctx.font='bold '+f.size+'px "Noto Serif CJK SC",serif';
    ctx.textAlign='center';
    ctx.lineWidth=6; ctx.strokeStyle='rgba(0,0,0,.75)';
    ctx.strokeText(f.text,f.x,f.y);
    ctx.fillStyle=f.color; ctx.fillText(f.text,f.x,f.y);
  }
  ctx.globalAlpha=1;
  // 大招字幕
  if(B.capT>0&&!B.introActive){
    const k=clamp(B.capT/1.6,0,1);
    ctx.globalAlpha=Math.min(1,k*2.2);
    ctx.font='bold 62px "Noto Serif CJK SC",serif';
    ctx.textAlign='center';
    ctx.lineWidth=8; ctx.strokeStyle='rgba(10,20,50,.85)';
    ctx.strokeText(B.caption,W/2,880);
    const gg=ctx.createLinearGradient(0,830,0,890);
    gg.addColorStop(0,'#eaf6ff'); gg.addColorStop(1,'#8fc4ff');
    ctx.fillStyle=gg; ctx.fillText(B.caption,W/2,880);
    ctx.globalAlpha=1;
  }
  ctx.restore();
}
function durText(){
  const t=Math.floor(BattleScreen.elapsed);
  const m=Math.floor(t/60), s=t%60;
  return m>0?m+'分'+s+'秒':s+'秒';
}
function stopBattle(manual){
  const B=BattleScreen;
  if(B.ended) return;
  B.ended=true;
  B.active=false;
  if(B.hbuff) BuffEngine.clear(B.hbuff);
  if(B.mbuff) BuffEngine.clear(B.mbuff);
  if(B.raf) cancelAnimationFrame(B.raf);
  B.raf=0;
  if(B.root) hideLayer(B.root);
  B.root=null;
  B.ctx=null;
  S.hp=Math.max(1,Math.ceil(B.hero.hp));
  save();
  if(manual){
    // 手动停止＝立即结束战斗并停掉自动探索，避免战斗结束后又自动开下一场
    MapScreen.auto=false;
    B.autoAfter=false;
    toast('已停止战斗与自动探索，回到地图');
    updateHUD();
  }
}
function finishBattle(win){
  const B=BattleScreen;
  if(B.ended) return;
  B.ended=true; B.active=false;
  B.serial++;              // 作废本场所有延时器
  B.uid=null;
  B.killing=false;
  B.pendingFinish=false;
  if(B.hbuff) BuffEngine.clear(B.hbuff);
  if(B.mbuff) BuffEngine.clear(B.mbuff);
  if(B.raf) cancelAnimationFrame(B.raf);
  B.raf=0;
  if(B.root) hideLayer(B.root);
  B.root=null; B.ctx=null;
  const opt=B.opt;
  const dungeon=!!opt.dungeonDoor;
  if(typeof Hooks!=='undefined'){
    Hooks.emit('battle:end',{win,monster:opt.monster,dungeon,floor:S.floor});
    if(win) Hooks.emit('monster:killed',{monster:opt.monster,tier:opt.monster.tier||0,dungeon,floor:S.floor,mapKey:opt.mapKey});
  }
  if(win){
    Audio2.win();
    S.hp=Math.max(1,Math.ceil(B.hero.hp));
    // 芜「拾念」：击杀回复 6% 最大生命
    if(heroDef(S.hero).passive.id==='soul'){
      S.hp=Math.min(playerStats().hpMax,S.hp+Math.round(playerStats().hpMax*0.06));
    }
    const loot=rollMonsterLoot(opt.monster,opt.rewardFloor,{dungeon});
    if(opt.monster.warden){
      // 层主额外赏赐：钻石 +（多人档再补一件装备）
      const bd=opt.monster.bonusDiamond||0;
      if(bd>0){ addDiamond(bd); loot.diamond=(loot.diamond||0)+bd; }
      if((opt.monster.party||1)>1){
        const tpl=randomEquipForFloor(opt.rewardFloor||S.floor,3);
        if(addEquip(tpl)) loot.equips.push(tpl);
      }
    }
    const isFinal = opt.monster.tier===3 && S.floor===100 && !opt.dungeonDoor && !!S.lock100Open;
    save();
    const lines=['战斗用时：'+durText()];
    if(opt.monster.warden) lines.unshift('层主的执念散了。塔壁上的刻痕，又深了一道。');
    const items=[];
    if(loot.gold>0){ items.push({kind:'gold',count:loot.gold}); }
    if(loot.diamond>0){ items.push({kind:'diamond',count:loot.diamond}); }
    loot.equips.forEach(id=>items.push({kind:'equip',tplId:id,count:1}));
    loot.potions.forEach(p=>items.push({kind:'potion',itemId:p.id,count:p.count}));
    loot.chests.forEach(l=>items.push({kind:'chest',itemId:l,count:1}));
    if(typeof noteBattleWin==='function') noteBattleWin();
    if(isFinal){
      S.clearedGame=true;
      // P3：胜利时锁定最终抉择
      if(S.finalChoice){ S.finalChoice.locked=true; }
      lines.unshift('恶念散了。不是被杀死的动静，而是像雾一样，一层层淡了下去。塔，第一次这么安静。');
    }
    if(opt.onDone) opt.onDone(true);
    const autoClose=!isFinal&&(B.autoAfter||MapScreen.auto);
    const onClose=()=>{
      if(isFinal){ Screens.ending(); }
      else{
        if(B.autoAfter||MapScreen.auto){ MapScreen.auto=true; MapScreen.autoTimer=0.5; }
        updateHUD();
      }
    };
    if(autoClose){
      // 自动探索：不弹结算面板，直接恢复自动探索
      // p24 裁决：自动探索遇到裁决面板不弹，按「暂不裁决」静默记一条待补
      if(typeof Verdict!=='undefined'){
        const vSkip={uid:opt.uid,mapKey:opt.mapKey,floor:opt.rewardFloor||S.floor,monster:opt.monster};
        if(Verdict.shouldTrigger(vSkip)) Verdict.skipSilent(vSkip);
      }
      onClose();
    }else{
      const reward=()=>Screens.reward({
        title:isFinal?'最 终 胜 利':'战斗胜利',
        sub:opt.monster.name+(opt.monster.bossLabel?' · '+opt.monster.bossLabel:(opt.monster.tier>0?' · '+tierLabel(opt.monster.tier):'')),
        items,lines,
        confirmText:isFinal?'查看结局':'继续探索',
        autoClose:false,
        tapThrough:!isFinal&&!opt.dungeonDoor,   // 点面板压着的怪，关闭后直接开战
        onClose:onClose
      });
      // p24 裁决：10~90 层区域 BOSS 三选一，先裁决再弹结算；每个 BOSS uid 只触发一次
      const vOpt={uid:opt.uid,mapKey:opt.mapKey,floor:opt.rewardFloor||S.floor,monster:opt.monster};
      if(typeof Verdict!=='undefined'&&Verdict.shouldTrigger(vOpt)){
        Verdict.open(Object.assign({},vOpt,{onDone:reward}));
      }else reward();
    }
  }else{
    Audio2.lose();
    MapScreen.auto=false;
    const lost=chanceLoseOnDeath();
    const inDungeon=!!opt.dungeonDoor&&!!S.inDungeon;
    const mercy=(typeof noteBattleLoss==='function')?noteBattleLoss():false;
    if(inDungeon&&S.inDungeon){
      // 洞内死亡：回到 29 层入口附近，门保留可重进
      if(S.inDungeon.mainX>=0){ S.px=S.inDungeon.mainX; }
      if(S.inDungeon.mainY>=0){ S.py=S.inDungeon.mainY; }
    }
    S.inDungeon=null;
    save();
    const items=lost.slice();
    const lines=['神秘力量将你救回，生命恢复为 1 点。','战斗用时：'+durText()];
    if(inDungeon) lines.push('你被送出洞窟，石门仍在——可直接重进，不再消耗钥匙。');
    if(mercy) lines.push('塔在怜悯你：本层怪物攻击 −5%。');
    lines.push('自动探索已停止。');
    if(opt.onDone) opt.onDone(false);
    Screens.reward({
      title:'战 斗 失 败',
      sub:opt.monster.name,
      items,lines,
      confirmText:'返回地图',
      tapThrough:false,   // 战败只关闭面板，不穿透：避免 1 点血立刻再战
      onClose:()=>{
        if(inDungeon){ MapScreen.open({silent:true}); }
        updateHUD();
      }
    });
  }
}
