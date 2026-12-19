/* 战技（单机）：8 个技能分伤害 / 增益 / 回复 / 净化四类，无控制技
   - 解锁：击败对应层的区域 BOSS；金币学习、金币升级（最高 5 级）
   - 装配 3 个槽位；战斗中手动点技能或自动施放
   - 施放占一次普攻窗口（清空 accH），不新增资源、不加怒气、不影响大招
   - 伤害类与普攻共用 heroHit（同一套命中 / 暴击 / 幸运结算）
   - 技能施加的 Buff 必中：直接 BuffEngine.apply，不占 ICD、不触发装备词条 */
const SKILL_CAT = {
  dmg:{ name:'伤害', color:'#ff8a5c' },
  buff:{ name:'增益', color:'#ffcf6a' },
  heal:{ name:'回复', color:'#8ed178' },
  clean:{ name:'净化', color:'#9fc0ff' }
};

const Skills = {
  _defs:null,
  battle:null,

  /* ---------- 数据 ---------- */
  init(){
    let src=null;
    try{ src=(typeof DB!=='undefined'&&DB.skills)?DB.skills:null; }catch(e){ src=null; }
    this._defs=src||{ maxLevel:5, slots:3, buffs:[], skills:[] };
    // 注册战技专用 Buff：与 BuffEngine 共用计时 / 层数 / 快照，但只由技能直接施加
    if(typeof BuffEngine!=='undefined'&&Array.isArray(this._defs.buffs)){
      for(const b of this._defs.buffs){
        if(!b||!b.id) continue;
        const d=Object.assign({
          baseChance:2, luckCoef:0.4, capChance:18, icd:5, duration:6, maxStacks:1,
          stackMode:'refresh', kind:'buff', target:'self', name:b.id, icon:'◆', color:'#e8d8bd', desc:''
        },b);
        BuffEngine.defs[d.id]=d;
        if(!BuffEngine.defList.some(x=>x.id===d.id)) BuffEngine.defList.push(d);
      }
    }
    return this;
  },
  defs(){ if(!this._defs) this.init(); return this._defs; },
  list(){ return (this.defs().skills||[]).slice(); },
  byId(id){ return this.list().find(s=>s&&s.id===id)||null; },
  maxLevel(){ return Number(this.defs().maxLevel)||5; },
  slotCount(){ return Number(this.defs().slots)||3; },

  /* ---------- 存档 ---------- */
  st(){
    if(!S.sys) S.sys=(typeof defaultSys==='function')?defaultSys():{ver:3,uid:0};
    if(!S.sys.skills||typeof S.sys.skills!=='object') S.sys.skills={levels:{},slots:[]};
    const k=S.sys.skills;
    if(!k.levels||typeof k.levels!=='object') k.levels={};
    if(!Array.isArray(k.slots)) k.slots=[];
    while(k.slots.length<this.slotCount()) k.slots.push(null);
    if(k.slots.length>this.slotCount()) k.slots.length=this.slotCount();
    return k;
  },
  level(id){ const lv=this.st().levels[id]; return Number.isFinite(lv)?lv:0; },
  learned(id){ return this.level(id)>0; },
  slots(){ return this.st().slots.slice(); },
  slotOf(id){ const i=this.st().slots.indexOf(id); return i; },
  equipped(){ return this.st().slots.filter(Boolean); },

  /* 解锁：击败该层区域 BOSS（读永久击杀记录，老档同样适用） */
  bossOfFloor(f){
    try{
      const fd=floorData(f);
      return ((fd&&fd.entities)||[]).find(x=>x.kind==='monster'&&(x.tier||0)===2)||null;
    }catch(e){ return null; }
  },
  isUnlocked(sk){
    if(!sk) return false;
    const f=Number(sk.unlockFloor)||0;
    if(!f) return false;
    const boss=this.bossOfFloor(f);
    if(!boss) return false;
    const rec=S.cleared&&S.cleared[String(f)];
    return !!(rec&&Array.isArray(rec.monsters)&&rec.monsters.indexOf(boss.eid)>=0);
  },

  /* ---------- 数值 ---------- */
  cd(sk,lv){
    if(!sk) return 0;
    const n=clamp(lv||this.level(sk.id)||1,1,this.maxLevel());
    const v=(Number(sk.cd)||0)+(Number(sk.cdPer)||0)*(n-1);
    return Math.max(2,Math.round(v*10)/10);
  },
  vals(sk,lv){
    if(!sk) return {};
    const n=clamp(lv||this.level(sk.id)||1,1,this.maxLevel());
    const g=(base,per)=>Math.round(((Number(base)||0)+(Number(per)||0)*(n-1))*1000)/1000;
    if(sk.cat==='dmg') return { dmgPct:g(sk.dmgPct,sk.dmgPctPer) };
    if(sk.cat==='buff') return { buffPct:g(sk.buffPct,sk.buffPctPer) };
    if(sk.cat==='heal') return sk.buffId?{ buffPct:g(sk.buffPct,sk.buffPctPer) }:{ healPct:g(sk.healPct,sk.healPctPer) };
    return { buffPct:sk.buffId?g(sk.buffPct,sk.buffPctPer):0, healPct:sk.healPct?g(sk.healPct,sk.healPctPer):0 };
  },
  nextCost(sk){
    const lv=this.level(sk.id);
    if(lv<=0) return Number(sk.learnCost)||0;
    if(lv>=this.maxLevel()) return 0;
    const arr=Array.isArray(sk.upCost)?sk.upCost:[];
    return Number(arr[lv-1]!=null?arr[lv-1]:arr[arr.length-1]||0)||0;
  },
  powerBonus(){
    let sum=0;
    for(const sk of this.list()){
      const lv=this.level(sk.id);
      if(lv>0) sum+=(Number(sk.power)||0)+(lv-1)*(Number(sk.powerPer)||0);
    }
    return Math.round(sum);
  },
  /* 面板文案：把当前等级的数值说清楚 */
  effectText(sk,lv){
    if(!sk) return '';
    const v=this.vals(sk,lv);
    const pct=(x)=>Math.round(x*1000)/10+'%';
    if(sk.cat==='dmg'){
      return '造成 '+pct(v.dmgPct)+' 攻击伤害'+(sk.applyBuff?'，并必定附加灼烧（'+((BuffEngine.def(sk.applyBuff)||{}).duration||6)+'s）':'');
    }
    if(sk.cat==='buff'){
      const b=BuffEngine.def(sk.buffId)||{};
      const label=sk.buffId==='skAtk'?'攻击 +':'受到伤害 −';
      return label+pct(v.buffPct)+'，持续 '+(b.duration||0)+'s';
    }
    if(sk.cat==='heal'){
      if(sk.buffId){
        const b=BuffEngine.def(sk.buffId)||{};
        return '每秒回复 '+pct(v.buffPct)+' 最大生命，持续 '+(b.duration||0)+'s';
      }
      return '立即回复 '+pct(v.healPct)+' 最大生命';
    }
    const bits=['清除自身全部减益与持续伤害'];
    if(v.healPct) bits.push('回复 '+pct(v.healPct)+' 生命');
    if(sk.buffId){
      const b=BuffEngine.def(sk.buffId)||{};
      bits.push('获得 '+pct(v.buffPct)+' 生命护盾（'+(b.duration||0)+'s）');
    }
    return bits.join('，');
  },

  /* ---------- 学习 / 升级 / 装配 ---------- */
  learn(id){
    const sk=this.byId(id);
    if(!sk) return {ok:false,msg:'战技不存在'};
    if(this.learned(id)) return {ok:false,msg:'已学会'};
    if(!this.isUnlocked(sk)) return {ok:false,msg:'尚未解锁：需击败第 '+sk.unlockFloor+' 层区域 BOSS'};
    const cost=this.nextCost(sk);
    if(!spend(cost,0)) return {ok:false,msg:'金币不足（需 '+cost+'）'};
    this.st().levels[id]=1;
    // 有空格自动装配，减少一次点击
    const slots=this.st().slots;
    const empty=slots.indexOf(null);
    if(empty>=0) slots[empty]=id;
    touch(); save();
    return {ok:true,lv:1,cost,slot:empty};
  },
  upgrade(id){
    const sk=this.byId(id);
    if(!sk) return {ok:false,msg:'战技不存在'};
    const lv=this.level(id);
    if(lv<=0) return {ok:false,msg:'尚未学习'};
    if(lv>=this.maxLevel()) return {ok:false,msg:'已满级'};
    const cost=this.nextCost(sk);
    if(!spend(cost,0)) return {ok:false,msg:'金币不足（需 '+cost+'）'};
    this.st().levels[id]=lv+1;
    touch(); save();
    return {ok:true,lv:lv+1,cost};
  },
  /* p63：服务端已扣费后，客户端只落等级与装配，不再二次扣本地金币 */
  applyLearned(id){
    const sk=this.byId(id);
    if(!sk) return {ok:false,msg:'战技不存在'};
    if(this.learned(id)) return {ok:false,msg:'已学会'};
    this.st().levels[id]=1;
    const slots=this.st().slots;
    let slot=-1;
    const empty=slots.indexOf(null);
    if(empty>=0){ slots[empty]=id; slot=empty; }
    else if(slots.length<3){ slots.push(id); slot=slots.length-1; }
    touch(); save();
    return {ok:true,lv:1,slot:slot};
  },
  applyUpgrade(id){
    const lv=this.level(id);
    if(lv<=0) return {ok:false,msg:'尚未学习'};
    if(lv>=this.maxLevel()) return {ok:false,msg:'已满级'};
    this.st().levels[id]=lv+1;
    touch(); save();
    return {ok:true,lv:lv+1};
  },
  /* 统一购买入口：联机走服务端钱包（先刷新余额），单机走本地扣费 */
  purchase(op,id,cb){
    const done=cb||function(){};
    const sk=this.byId(id);
    if(!sk){ done({ok:false,msg:'战技不存在'}); return; }
    if(op==='learn'&&this.learned(id)){ done({ok:false,msg:'已学会'}); return; }
    if(op==='up'&&!this.learned(id)){ done({ok:false,msg:'尚未学习'}); return; }
    if(op==='learn'&&!this.isUnlocked(sk)){ done({ok:false,msg:'尚未解锁：需击败第 '+sk.unlockFloor+' 层区域 BOSS'}); return; }
    if(op==='up'&&this.level(id)>=this.maxLevel()){ done({ok:false,msg:'已满级'}); return; }
    const lv=this.level(id);
    if(typeof MP!=='undefined'&&MP.walletActive&&MP.walletActive()&&MP.skillBuy){
      const finish=function(res){
        if(!res||!res.ok){ done({ok:false,msg:(res&&res.msg)||'金币不足'}); return; }
        const r=op==='learn'?Skills.applyLearned(id):Skills.applyUpgrade(id);
        try{ if(MP.sendStats) MP.sendStats(false); }catch(e){}
        done(r);
      };
      /* 学习前先取服务端最新余额，避免用过期金币判定 */
      if(MP.refreshWallet) MP.refreshWallet(function(){ MP.skillBuy(op,id,lv,finish); });
      else MP.skillBuy(op,id,lv,finish);
      return;
    }
    done(op==='learn'?this.learn(id):this.upgrade(id));
  },
  equip(id,slot){
    const sk=this.byId(id);
    if(!sk||!this.learned(id)) return {ok:false,msg:'尚未学习'};
    const st=this.st();
    const n=clamp(slot==null?0:slot,0,this.slotCount()-1);
    const old=st.slots.indexOf(id);
    if(old>=0) st.slots[old]=null;
    st.slots[n]=id;
    touch(); save();
    return {ok:true,slot:n};
  },
  unequip(slot){
    const st=this.st();
    const i=clamp(slot,0,this.slotCount()-1);
    const id=st.slots[i];
    st.slots[i]=null;
    touch(); save();
    return {ok:true,id};
  },
  resetSlots(){
    const st=this.st();
    st.slots=st.slots.map(()=>null);
    touch(); save();
    return true;
  },

  /* ---------- 战斗 ---------- */
  onBattleStart(){
    this.battle={ cd:{}, t:0, auto:!!(typeof MapScreen!=='undefined'&&MapScreen.auto), autoGap:0.4, casted:0, lastCast:-1 };
    return this.battle;
  },
  remain(id){
    const bs=this.battle;
    if(!bs) return 0;
    return Math.max(0,(bs.cd[id]||0)-bs.t);
  },
  ready(id){ return !!this.byId(id)&&this.learned(id)&&this.slotOf(id)>=0&&this.remain(id)<=0; },

  tick(dt){
    const B=(typeof BattleScreen!=='undefined')?BattleScreen:null;
    const bs=this.battle;
    if(!B||!bs) return;
    if(B.ended||B.killing||B.dying||!B.active) return;
    bs.t+=dt;
    bs.autoGap=Math.max(0,bs.autoGap-dt);
    if(bs.auto&&bs.autoGap<=0){
      const id=this.pickAuto();
      if(id&&this.cast(id)) bs.autoGap=0.5;
    }
    this.syncBar();
  },
  /* 自动策略：稳健先净化/回复再增益后输出；速通则优先输出 */
  pickAuto(){
    const B=BattleScreen;
    const hp=B.hero.hp/Math.max(1,B.heroMax);
    const st=B.hbuff;
    const rush=(typeof S!=='undefined'&&S.autoMode==='rush');
    const byCat={};
    for(const id of this.equipped()){
      if(this.remain(id)>0) continue;
      const sk=this.byId(id);
      if(!sk||!sk.cat) continue;
      if(!byCat[sk.cat]) byCat[sk.cat]=id;
    }
    const buffReady=(id)=>{
      const sk=this.byId(id);
      return !!(sk&&sk.buffId&&!BuffEngine.has(st,sk.buffId));
    };
    if(!rush){
      if(byCat.clean&&this.debuffCount(st)>0) return byCat.clean;
      if(byCat.heal&&hp<0.6) return byCat.heal;
      if(byCat.buff&&buffReady(byCat.buff)) return byCat.buff;
      if(byCat.dmg) return byCat.dmg;
    }else{
      if(byCat.dmg) return byCat.dmg;
      if(byCat.heal&&hp<0.4) return byCat.heal;
      if(byCat.buff&&buffReady(byCat.buff)) return byCat.buff;
      if(byCat.clean&&this.debuffCount(st)>0) return byCat.clean;
    }
    return null;
  },
  debuffCount(st){
    let n=0;
    for(const id of Object.keys((st&&st.list)||{})){
      const d=BuffEngine.def(id);
      if(d&&(d.kind==='debuff'||d.kind==='dot'||d.kind==='control')) n++;
    }
    return n;
  },
  cleanse(st){
    if(!st||!st.list) return 0;
    let n=0;
    for(const id of Object.keys(st.list)){
      const d=BuffEngine.def(id);
      if(d&&(d.kind==='debuff'||d.kind==='dot'||d.kind==='control')){ delete st.list[id]; n++; }
    }
    return n;
  },

  cast(id){
    const B=(typeof BattleScreen!=='undefined')?BattleScreen:null;
    const bs=this.battle;
    if(!B||!bs||B.ended||B.killing||B.dying||!B.active) return false;
    const sk=this.byId(id);
    if(!sk||!this.learned(id)||this.slotOf(id)<0) return false;
    if(this.remain(id)>0) return false;
    const lv=this.level(id);
    const v=this.vals(sk,lv);
    // 占一次普攻窗口：重置普攻累计，下一次普攻重新按攻速计时
    B.accH=0;
    B.heroAttack=1; B.heroLunge=1;
    bs.cd[id]=bs.t+this.cd(sk,lv);
    bs.lastCast=bs.t; bs.casted++;
    B.lastSkill=sk.id;
    this.apply(sk,v);
    this.syncBar();
    return true;
  },
  apply(sk,v){
    const B=BattleScreen;
    const name=sk.name;
    if(sk.cat==='dmg'){
      // 与普攻共用 heroHit：同一套命中 / 暴击 / 幸运结算
      const res=(typeof heroHit==='function')?heroHit(B.hero,B.mon,v.dmgPct):rollHit(B.hero,B.mon,v.dmgPct,'hero');
      if(res.heal>0){
        B.mon.hp=Math.min(B.monMax,B.mon.hp+res.heal);
        addFloat(B.monX,B.monY-40,'+'+fmt(res.heal),'rgba(130,230,120,.95)',40);
      }else{
        B.mon.hp-=res.dmg;
        B.monHurt=1;
        B.fxT=0; B.fxCrit=!!res.crit;
        B.fxDur=(typeof Art!=='undefined'?Art.heroFxDur(S.hero):0.4)*(res.crit?1.25:1);
        addFloat(B.monX+(Math.random()-0.5)*60,B.monY-56,name+' '+fmt(res.dmg),res.crit?'#ffd850':'#ffa860',res.crit?52:44);
        slashFx(B.monX,B.monY,res.crit,'rgba(255,190,120,');
        if(res.crit){ Audio2.crit(); B.screenShake=Math.max(B.screenShake,9); } else Audio2.hit();
        // 技能附带的负面 Buff 必中：直接 apply，不占 ICD、不触发装备词条
        if(sk.applyBuff){
          BuffEngine.apply(B.mbuff,sk.applyBuff,B.buffT,{power:0});
          addFloat(B.monX,B.monY-96,(BuffEngine.def(sk.applyBuff)||{}).name||'灼烧','#ff9b45',30);
        }
      }
      B.caption=name+' !'; B.capT=0.9;
    }else if(sk.cat==='heal'){
      if(sk.buffId){
        BuffEngine.apply(B.hbuff,sk.buffId,B.buffT,{hpMax:B.heroMax,pct:v.buffPct});
        addFloat(B.heroX,B.heroY-70,name,'#8ed178',34);
      }else{
        const heal=Math.max(1,Math.round(B.heroMax*(v.healPct||0)));
        B.hero.hp=Math.min(B.heroMax,B.hero.hp+heal);
        addFloat(B.heroX,B.heroY-70,'+'+fmt(heal),'#8ed178',40);
      }
      if(typeof healFx==='function') healFx();
      Audio2.heal();
      B.caption=name+' !'; B.capT=0.9;
    }else if(sk.cat==='buff'){
      BuffEngine.apply(B.hbuff,sk.buffId,B.buffT,{pct:v.buffPct,hpMax:B.heroMax});
      addFloat(B.heroX,B.heroY-70,name+' · '+(BuffEngine.def(sk.buffId)||{}).name,'#ffcf6a',34);
      Audio2.magic();
      B.caption=name+' !'; B.capT=0.9;
    }else{
      const n=this.cleanse(B.hbuff);
      if(sk.buffId) BuffEngine.apply(B.hbuff,sk.buffId,B.buffT,{hpMax:B.heroMax,pct:v.buffPct});
      if(v.healPct){
        const heal=Math.max(1,Math.round(B.heroMax*v.healPct));
        B.hero.hp=Math.min(B.heroMax,B.hero.hp+heal);
        addFloat(B.heroX,B.heroY-70,'+'+fmt(heal),'#8ed178',36);
      }
      addFloat(B.heroX,B.heroY-104,(n?'净化 '+n+' 项':'净化'),'#9fc0ff',34);
      Audio2.magic();
      B.caption=name+' !'; B.capT=0.9;
    }
    /* p62：战技释放瞬间补一层光环 / 地面法阵（刷新已有 Buff 时也能看到） */
    if(typeof P62!=='undefined') P62.onSkill(sk,B);
    if(typeof refreshBattleBars==='function') refreshBattleBars();
    S.hp=Math.max(0,Math.ceil(B.hero.hp));
    if(typeof checkEnd==='function') checkEnd();
  },

  /* ---------- 战斗底部技能条 ---------- */
  renderBar(){
    const B=(typeof BattleScreen!=='undefined')?BattleScreen:null;
    const root=B&&B.root;
    if(!root) return;
    const bar=root.querySelector('#bSkillBar');
    if(!bar) return;
    bar.innerHTML='';
    const st=this.st();
    for(let i=0;i<this.slotCount();i++){
      const id=st.slots[i];
      const btn=document.createElement('button');
      btn.className='skill-btn'+(id?'':' empty');
      btn.dataset.slot=String(i);
      if(!id){
        btn.innerHTML='<span class="sb-ic">◇</span><span class="sb-nm">空 槽</span><span class="sb-sub">战技页装配</span>';
        btn.disabled=true;
      }else{
        const sk=this.byId(id)||{name:id,icon:'◆',cat:'dmg'};
        const lv=this.level(id);
        btn.innerHTML='<span class="sb-ic">'+(sk.icon||'◆')+'</span><span class="sb-nm">'+sk.name+'</span>'+
          '<span class="sb-sub">'+(SKILL_CAT[sk.cat]?SKILL_CAT[sk.cat].name:'')+' · CD '+this.cd(sk,lv)+'s</span>'+
          '<span class="sb-cd"></span><span class="sb-cd-t"></span>';
        btn.onclick=()=>{
          Audio2.click();
          if(this.cast(id)) return;
          const rem=this.remain(id);
          toast(rem>0?('「'+sk.name+'」冷却中 '+rem.toFixed(1)+'s'):'暂时无法施放','#e0aa3c');
        };
      }
      bar.appendChild(btn);
    }
    const auto=document.createElement('button');
    const on=!!(this.battle&&this.battle.auto);
    auto.className='skill-auto'+(on?' on':'');
    auto.innerHTML='<span>'+(on?'自动':'手动')+'</span><i>'+(on?'技能自动施放':'点技能施放')+'</i>';
    auto.onclick=()=>{
      Audio2.click();
      if(!this.battle) this.battle={cd:{},t:0,auto:false,autoGap:0};
      this.battle.auto=!this.battle.auto;
      auto.className='skill-auto'+(this.battle.auto?' on':'');
      auto.innerHTML='<span>'+(this.battle.auto?'自动':'手动')+'</span><i>'+(this.battle.auto?'技能自动施放':'点技能施放')+'</i>';
      toast(this.battle.auto?'战技：自动施放':'战技：手动施放');
    };
    bar.appendChild(auto);
    this.syncBar();
  },
  syncBar(){
    const B=(typeof BattleScreen!=='undefined')?BattleScreen:null;
    const root=B&&B.root;
    if(!root) return;
    const bar=root.querySelector('#bSkillBar');
    if(!bar) return;
    const bs=this.battle;
    const st=this.st();
    bar.querySelectorAll('.skill-btn[data-slot]').forEach(btn=>{
      const id=st.slots[Number(btn.dataset.slot)];
      if(!id) return;
      const sk=this.byId(id);
      if(!sk) return;
      const total=this.cd(sk,this.level(id));
      const rem=bs?Math.max(0,(bs.cd[id]||0)-bs.t):0;
      const ratio=total>0?clamp(rem/total,0,1):0;
      const cdEl=btn.querySelector('.sb-cd');
      const tEl=btn.querySelector('.sb-cd-t');
      if(cdEl) cdEl.style.setProperty('--cd',(ratio*360).toFixed(1)+'deg');
      if(tEl) tEl.textContent=rem>0?rem.toFixed(1):'';
      btn.classList.toggle('cool',rem>0);
      btn.classList.toggle('ready',rem<=0);
      if(rem>0) btn.disabled=true; else btn.disabled=false;
    });
  }
};

/* ---------- 战技页面：学习 / 升级 / 装配 / 重置 ---------- */
Screens.skills=function(fromHome){
  Skills.init();
  const wrap=sheet('战 技','伤害 / 增益 / 回复 / 净化 · 击败区域 BOSS 解锁',
    '<div id="skHead"></div><div id="skSlots"></div><div id="skList"></div>'+
    '<div style="text-align:center;margin-top:16px"><button class="btn ghost" id="skReset">重置装配</button></div>',
    {parent:fromHome?'home':''});
  const head=wrap.querySelector('#skHead');
  const slotBox=wrap.querySelector('#skSlots');
  const listBox=wrap.querySelector('#skList');
  let selSlot=0;

  function render(){
    const st=Skills.st();
    const bonus=Skills.powerBonus();
    const base=Math.max(0,power()-bonus);
    head.innerHTML='<div class="sk-power">战力 <b>'+fmt(power())+'</b>'+
      '<span>装备 / 天赋 '+fmt(base)+' · <em>战技 +'+fmt(bonus)+'</em></span></div>'+
      '<div class="sk-note">3 个装配槽 · 战斗中手动点技能或自动施放；施放占一次普攻窗口，不加怒气、不影响大招。</div>';
    slotBox.innerHTML='<div class="sk-slots">'+st.slots.map((id,i)=>{
      const sk=id?Skills.byId(id):null;
      const tag=sk?(SKILL_CAT[sk.cat]||{}).name:'空';
      return '<div class="sk-slot'+(i===selSlot?' on':'')+'" data-slot="'+i+'">'+
        '<span class="ss-k">槽 '+(i+1)+'</span>'+
        '<b>'+(sk?sk.name:'空 槽')+'</b>'+
        '<i>'+(sk?tag+' · CD '+Skills.cd(sk,Skills.level(id))+'s':'点此选中后装配')+'</i>'+
        (sk?'<button class="ss-x" data-uneq="'+i+'">卸下</button>':'')+
      '</div>';
    }).join('')+'</div>';
    listBox.innerHTML='<div class="sk-list">'+Skills.list().map(sk=>{
      const lv=Skills.level(sk.id);
      const unlocked=Skills.isUnlocked(sk);
      const cat=SKILL_CAT[sk.cat]||{name:'',color:'#b69c78'};
      const cost=Skills.nextCost(sk);
      const maxed=lv>=Skills.maxLevel();
      const equipped=st.slots.indexOf(sk.id);
      let acts='';
      if(!lv){
        acts='<button class="btn sm '+(unlocked?'gold':'ghost')+'" data-learn="'+sk.id+'" '+(unlocked?'':'disabled')+'>'+
          (unlocked?('学习 '+cost):('需击败第 '+sk.unlockFloor+' 层 BOSS'))+'</button>';
      }else{
        acts='<button class="btn sm '+(maxed?'ghost':'gold')+'" data-up="'+sk.id+'" '+(maxed?'disabled':'')+'>'+
          (maxed?'已满级':('升级 '+cost))+'</button>';
        acts+=equipped>=0
          ? '<button class="btn sm ghost" data-uneq="'+equipped+'">卸下</button>'
          : '<button class="btn sm" data-eq="'+sk.id+'">装配到槽 '+(selSlot+1)+'</button>';
      }
      return '<div class="sk-card'+(lv?' learned':'')+(unlocked?'':' locked')+'">'+
        '<div class="sk-h"><b>'+sk.icon+' '+sk.name+'</b>'+
          '<span class="sk-tag" style="color:'+cat.color+';border-color:'+cat.color+'55">'+cat.name+'</span>'+
          '<i class="sk-lv">'+(lv?('Lv.'+lv+' / '+Skills.maxLevel()):'未学习')+' · CD '+Skills.cd(sk,lv||1)+'s</i></div>'+
        '<div class="sk-d">'+Skills.effectText(sk,lv||1)+'</div>'+
        '<div class="sk-foot"><span class="sk-state">'+(unlocked?'已解锁':'未解锁 · 第 '+sk.unlockFloor+' 层区域 BOSS')+'</span>'+
          '<span class="sk-btns">'+acts+'</span></div>'+
      '</div>';
    }).join('')+'</div>';
  }

  wrap.addEventListener('click',e=>{
    const slotEl=e.target.closest('.sk-slot');
    if(slotEl&&!e.target.closest('[data-uneq]')){ selSlot=Number(slotEl.dataset.slot)||0; Audio2.click(); render(); return; }
    const uneq=e.target.closest('[data-uneq]');
    if(uneq){
      const r=Skills.unequip(Number(uneq.dataset.uneq));
      if(r.ok){ Audio2.click(); toast('已卸下战技'); }
      render(); return;
    }
    const learn=e.target.closest('[data-learn]');
    if(learn){
      const id=learn.dataset.learn;
      Audio2.click();
      /* p63：联机时由服务端钱包扣费并返回结果，再刷新面板 */
      Skills.purchase('learn',id,function(r){
        if(r.ok){ Audio2.magic(); toast('学会「'+(Skills.byId(id)||{}).name+'」'+(r.slot>=0?' · 已装配到槽 '+(r.slot+1):''),'#ffd06a'); }
        else toast(r.msg||'无法学习','#f0463a');
        render();
      });
      return;
    }
    const up=e.target.closest('[data-up]');
    if(up){
      const id=up.dataset.up;
      Audio2.click();
      Skills.purchase('up',id,function(r){
        if(r.ok){ Audio2.magic(); toast('战技提升 · Lv.'+r.lv,'#ffd06a'); }
        else toast(r.msg||'无法升级','#f0463a');
        render();
      });
      return;
    }
    const eq=e.target.closest('[data-eq]');
    if(eq){
      const r=Skills.equip(eq.dataset.eq,selSlot);
      if(r.ok){ Audio2.click(); toast('已装配到槽 '+(r.slot+1)); }
      else toast(r.msg||'无法装配','#f0463a');
      render(); return;
    }
    if(e.target.closest('#skReset')){
      Skills.resetSlots(); Audio2.click(); toast('已清空全部装配槽');
      render(); return;
    }
  });
  render();
};
