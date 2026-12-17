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
  hitFlash:0, screenShake:0, ultCount:0
};
const RAGE_MAX=100, RAGE_REGEN=11, RAGE_ON_ATTACK=1.6, RAGE_ON_HURT=3.4;
const ULT={name:'五雷轰顶',bolts:6,mult:3.2};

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
  BattleScreen.introActive=false;
  // 关键：上一场战斗的「击杀动画中」标记必须复位，否则第二场战斗双方都打不出伤害
  BattleScreen.killing=false;
  BattleScreen.pendingFinish=false; BattleScreen.pendingWin=false;
  BattleScreen.heroLunge=0; BattleScreen.monLunge=0; BattleScreen.heroHurt=0; BattleScreen.monHurt=0;
  const st=playerStats();
  BattleScreen.hero={hp:Math.max(1,hpNow()),atkMin:st.atkMin,atkMax:st.atkMax,defMin:st.defMin,defMax:st.defMax,spd:st.spd,crit:st.crit,luk:st.luk};
  BattleScreen.heroMax=Math.max(1,st.hpMax);
  const m=opt.monster.stats;
  BattleScreen.mon={hp:m.hp,atkMin:m.atkMin,atkMax:m.atkMax,defMin:m.defMin,defMax:m.defMax,spd:m.spd,crit:m.crit,luk:m.luk};
  BattleScreen.monMax=Math.max(1,m.hp);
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
  if(BattleScreen.root) BattleScreen.root.remove();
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
        '<div style="color:#ffe0a0">笙</div>'+
        '<div style="color:'+(tier>=2?'#ff7a5c':'#e8d8b8')+'">'+((tier>0||BattleScreen.monInfo.bossLabel)?(BattleScreen.monInfo.bossLabel||tierLabel(tier))+' · ':'')+'Lv.'+BattleScreen.monInfo.level+' '+BattleScreen.monInfo.name+'</div>'+
      '</div>'+
      '<div class="b-bars">'+
        '<div class="b-bar hero"><div class="track"><div class="fill" id="bHeroFill"></div><div class="num" id="bHeroNum"></div></div></div>'+
        '<div class="b-bar mon"><div class="track"><div class="fill" id="bMonFill"></div><div class="num" id="bMonNum"></div></div></div>'+
      '</div>'+
      '<div class="b-stats">'+
        card('hero','笙（你）',H)+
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
    '<div class="b-tip" id="bTip">实时对战 · 攻速越高出手越快</div>'+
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
  B.heroLunge=Math.max(0,B.heroLunge-dt*7);
  B.monLunge=Math.max(0,B.monLunge-dt*7);
  B.heroHurt=Math.max(0,B.heroHurt-dt*3.6);
  B.monHurt=Math.max(0,B.monHurt-dt*3.6);
  B.heroAttack=Math.max(0,B.heroAttack-dt*4.4);
  B.monAttack=Math.max(0,B.monAttack-dt*4.4);
  B.hitFlash=Math.max(0,B.hitFlash-dt*4);
  B.screenShake=Math.max(0,B.screenShake-dt*26);
  if(B.capT>0) B.capT-=dt;
  for(let i=B.particles.length-1;i>=0;i--){
    const p=B.particles[i];
    p.x+=p.vx*dt; p.y+=p.vy*dt; p.vy+=260*dt; p.life-=dt;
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
  B.elapsed+=dt;
  if(B.ultSet) B.rage=Math.min(RAGE_MAX,B.rage+RAGE_REGEN*dt);
  refreshBattleBars();
  if(B.hero.spd>0){
    const gap=6.2/Math.max(1,B.hero.spd);
    B.accH+=dt;
    let guard=0;
    while(B.accH>=gap&&!B.ended&&guard++<10){ B.accH-=gap; strike(true); }
  }
  if(!B.ended&&B.mon.spd>0&&B.mon.hp>0){
    const gap=6.2/Math.max(1,B.mon.spd);
    B.accM+=dt;
    let guard=0;
    while(B.accM>=gap&&!B.ended&&guard++<10){ B.accM-=gap; strike(false); }
  }
  if(!B.ended&&B.ultSet&&B.rage>=RAGE_MAX) castUltimate();
}
function strike(isHero){
  const B=BattleScreen;
  if(B.ended||B.killing) return;
  const att=isHero?B.hero:B.mon, def=isHero?B.mon:B.hero;
  const res=rollHit(att,def,1);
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
        addFloat(B.monX+(Math.random()-0.5)*70,B.monY-40,res.crit?fmt(res.dmg)+'!':fmt(res.dmg),res.crit?'#ffd850':(res.luck==='up'?'#ffa040':'#ff6a4a'),res.crit?54:42);
        slashFx(B.monX,B.monY,res.crit);
        if(res.crit){ Audio2.crit(); B.screenShake=6; } else Audio2.hit();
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
      def.hp-=res.dmg;
      B.heroHurt=1; B.hitFlash=1;
      if(B.ultSet&&res.dmg>0) B.rage=Math.min(RAGE_MAX,B.rage+RAGE_ON_HURT);
      if(res.dmg>0){
        addFloat(B.heroX+(Math.random()-0.5)*70,B.heroY-40,fmt(res.dmg),res.crit?'#ffd850':'#ff8a70',res.crit?50:40);
        slashFx(B.heroX,B.heroY,false);
        Audio2.hurt();
      }else{
        addFloat(B.heroX,B.heroY-30,'0','#b8b8b8',32);
      }
    }
  }
  refreshBattleBars();
  S.hp=Math.max(0,Math.ceil(B.hero.hp));
  checkEnd();
  if(B.ultSet) refreshBattleBars();
}
function slashFx(x,y,crit){
  for(let i=0;i<(crit?22:12);i++){
    const a=Math.random()*Math.PI*2, sp=90+Math.random()*(crit?240:130);
    BattleScreen.particles.push({x,y:y-10,vx:Math.cos(a)*sp,vy:Math.sin(a)*sp-50,life:0.35+Math.random()*0.3,max:0.6,size:2+Math.random()*3,color:crit?'rgba(255,230,140,.95)':'rgba(255,150,110,.85)'});
  }
}
function addFloat(x,y,text,color,size){
  BattleScreen.floats.push({x:x+(Math.random()-0.5)*30,y,text,color:color||'#fff',size:size||36,life:0.95,vy:-86});
}
function checkEnd(){
  const B=BattleScreen;
  if(B.ended||B.killing) return;
  if(B.mon.hp<=0){
    B.mon.hp=0; refreshBattleBars();
    B.killing=true;
    B.caption='恶念散 了'; B.capT=1.2;
    for(let i=0;i<24;i++){
      const a=Math.random()*Math.PI*2, sp=40+Math.random()*180;
      B.particles.push({x:B.monX,y:B.monY,vx:Math.cos(a)*sp,vy:Math.sin(a)*sp-40,life:0.7+Math.random()*0.6,max:1.2,size:2+Math.random()*4,color:'rgba(255,200,140,.9)'});
    }
    // 结算延时绑定本场战斗：换层/新战斗后旧定时器自动作废
    const my=B.serial;
    setTimeout(()=>{ if(BattleScreen.active&&BattleScreen.serial===my) finishBattle(true); },760);
  }else if(B.hero.hp<=0){
    B.hero.hp=0; refreshBattleBars(); finishBattle(false);
  }
}
function castUltimate(){
  const B=BattleScreen;
  B.rage=0; B.ultCount++; refreshBattleBars();
  B.caption=ULT.name.split('').join(' ')+' ！'; B.capT=1.7;
  Audio2.thunder();
  B.screenShake=12;
  const dmgResults=[];
  for(let i=0;i<ULT.bolts;i++){
    const res=rollHit(B.hero,B.mon,ULT.mult);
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
  // 背景
  const bg=Art.imgs[(B.monInfo.tier>=3?'boss':'battle_bg')];
  if(bg){
    const scale=Math.max(W/bg.width, H/bg.height)*1.06;
    const dw=bg.width*scale, dh=bg.height*scale;
    const t=B.t;
    ctx.globalAlpha=0.95;
    ctx.drawImage(bg,(W-dw)/2+Math.sin(t*0.13)*12,(H-dh)/2+Math.cos(t*0.1)*10,dw,dh);
    ctx.globalAlpha=1;
    if(B.monInfo.tier>=3){
      ctx.fillStyle='rgba(10,4,4,.42)'; ctx.fillRect(0,0,W,H);
    }
  }else{
    const g=ctx.createLinearGradient(0,0,0,H);
    g.addColorStop(0,'#1a0f0a'); g.addColorStop(.5,'#2a1a12'); g.addColorStop(1,'#0a0605');
    ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
  }
  // 顶部 & 底部渐隐
  let g=ctx.createLinearGradient(0,0,0,460);
  g.addColorStop(0,'rgba(4,3,2,.92)'); g.addColorStop(1,'rgba(4,3,2,0)');
  ctx.fillStyle=g; ctx.fillRect(0,0,W,460);
  g=ctx.createLinearGradient(0,H-560,0,H);
  g.addColorStop(0,'rgba(4,3,2,0)'); g.addColorStop(1,'rgba(4,3,2,.95)');
  ctx.fillStyle=g; ctx.fillRect(0,H-560,W,560);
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
  // 地面阴影
  const sh1=ctx.createRadialGradient(B.heroX,stageY+44,8,B.heroX,stageY+44,170);
  sh1.addColorStop(0,'rgba(0,0,0,.6)'); sh1.addColorStop(1,'rgba(0,0,0,0)');
  ctx.fillStyle=sh1; ctx.beginPath(); ctx.ellipse(B.heroX,stageY+44,160,30,0,0,7); ctx.fill();
  const sh2=ctx.createRadialGradient(B.monX,stageY+32,10,B.monX,stageY+32,220);
  sh2.addColorStop(0,'rgba(0,0,0,.62)'); sh2.addColorStop(1,'rgba(0,0,0,0)');
  ctx.fillStyle=sh2; ctx.beginPath(); ctx.ellipse(B.monX,stageY+32,210,36,0,0,7); ctx.fill();
  // 怪物
  const monShake=B.monHurt>0?(Math.random()-0.5)*12:0;
  if(B.mon.hp>0||B.bolts.length){
    const mk=Art.monImageKey(B.monInfo);
    glow(ctx,B.monX,B.monY+monH*0.45,monH*0.46,tier>=2?'rgba(255,70,50,ALPHA)':'rgba(255,110,70,ALPHA)',tier>=2?0.34:0.2);
    const drew=Art.drawCutout(ctx,mk,B.monX-B.monLunge*42+monShake,stageY+34,monH,B.t,{flip:true,seed:7});
    if(!drew) Art.drawMonster(ctx,B.monX-B.monLunge*38+monShake,B.monY+monH*0.5,monH*0.9,BattleScreen.monInfo,B.t,{});
  }
  // 英雄
  const heroShake=B.heroHurt>0?(Math.random()-0.5)*10:0;
  glow(ctx,B.heroX,B.heroY+heroH*0.5,300,'rgba(120,170,255,ALPHA)',0.16);
  const hdrew=Art.drawCutout(ctx,'hero_battle',B.heroX+B.heroLunge*44+heroShake,stageY+48,heroH,B.t,{seed:2});
  if(!hdrew) Art.drawHero(ctx,B.heroX-B.heroLunge*36+heroShake,B.heroY+heroH*0.55,320,B.t,'right',{attack:B.heroAttack>0.2});
  // 挥砍弧光
  if(B.heroAttack>0.35){
    const cx=B.heroX+150, cy=B.heroY+330;
    ctx.save();
    ctx.globalCompositeOperation='lighter';
    ctx.strokeStyle='rgba(200,235,255,'+(B.heroAttack*0.8)+')';
    ctx.lineWidth=16*B.heroAttack;
    ctx.beginPath();
    const a0=-0.9+B.heroAttack*0.9, a1=0.9;
    ctx.arc(cx,cy,150,a0,a1);
    ctx.stroke();
    ctx.strokeStyle='rgba(255,255,255,'+(B.heroAttack*0.5)+')';
    ctx.lineWidth=5*B.heroAttack;
    ctx.beginPath(); ctx.arc(cx,cy,150,a0,a1); ctx.stroke();
    ctx.restore();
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
  if(B.raf) cancelAnimationFrame(B.raf);
  B.raf=0;
  if(B.root) B.root.remove();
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
  if(B.raf) cancelAnimationFrame(B.raf);
  B.raf=0;
  if(B.root) B.root.remove();
  B.root=null; B.ctx=null;
  const opt=B.opt;
  if(win){
    Audio2.win();
    S.hp=Math.max(1,Math.ceil(B.hero.hp));
    const loot=rollMonsterLoot(opt.monster,opt.rewardFloor);
    const isFinal = opt.monster.tier===3 && S.floor===100 && !opt.dungeonDoor && !!S.lock100Open;
    save();
    const lines=['战斗用时：'+durText()];
    const items=[];
    if(loot.gold>0){ items.push({kind:'gold',count:loot.gold}); }
    if(loot.diamond>0){ items.push({kind:'diamond',count:loot.diamond}); }
    loot.equips.forEach(id=>items.push({kind:'equip',tplId:id,count:1}));
    loot.potions.forEach(p=>items.push({kind:'potion',itemId:p.id,count:p.count}));
    loot.chests.forEach(l=>items.push({kind:'chest',itemId:l,count:1}));
    if(isFinal){
      S.clearedGame=true;
      lines.unshift('恶念散了。不是被杀死的动静，而是像雾一样，一层层淡了下去。塔，第一次这么安静。');
    }
    if(opt.onDone) opt.onDone(true);
    Screens.reward({
      title:isFinal?'最 终 胜 利':'战斗胜利',
      sub:opt.monster.name+(opt.monster.bossLabel?' · '+opt.monster.bossLabel:(opt.monster.tier>0?' · '+tierLabel(opt.monster.tier):'')),
      items,lines,
      confirmText:isFinal?'查看结局':'继续探索',
      autoClose:!isFinal&&(B.autoAfter||MapScreen.auto),
      onClose:()=>{
        if(isFinal){ Screens.ending(); }
        else{
          if(B.autoAfter||MapScreen.auto){ MapScreen.auto=true; MapScreen.autoTimer=0.5; }
          updateHUD();
        }
      }
    });
  }else{
    Audio2.lose();
    MapScreen.auto=false;
    const lost=chanceLoseOnDeath();
    const inDungeon=!!opt.dungeonDoor&&!!S.inDungeon;
    S.inDungeon=null;
    save();
    const items=lost.slice();
    const lines=['神秘力量将你救回，生命恢复为 1 点。','战斗用时：'+durText()];
    if(inDungeon) lines.push('你被送出洞窟，入口仍在——带上钥匙可再来。');
    lines.push('自动探索已停止。');
    if(opt.onDone) opt.onDone(false);
    Screens.reward({
      title:'战 斗 失 败',
      sub:opt.monster.name,
      items,lines,
      confirmText:'返回地图',
      onClose:()=>{
        if(inDungeon){ MapScreen.open({silent:true}); }
        updateHUD();
      }
    });
  }
}
