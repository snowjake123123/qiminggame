/* 裁决系统：区域 BOSS 战后的善念 / 恶念抉择
   - 触发：10~90 层区域 BOSS（tier2），非洞窟副本、非联机战斗、非层主，每个 BOSS uid 只触发一次
   - 封印：消耗本层金币 50%，善念 +2，该区域怪物攻击 ×0.9
   - 斩杀：金币 层数×400 + 装备品质 +2 档，恶念 +2，该区域怪物攻击 ×1.1
   - 暂不裁决：不计念值、不改修正，可从图鉴「裁决记录」补下
   - 区域攻击修正硬钳制 0.88~1.12
   注：只影响主塔楼层（buildFloorRuntime 生成的怪物），洞窟副本不受影响。 */
const VERDICT_FALLBACK = {
  trigger:{ tier:2, floorMin:10, floorMax:90, floorStep:10, excludeDungeon:true, excludeWarden:true, excludeMultiplayer:true },
  clamp:{ min:0.88, max:1.12 },
  options:{
    seal:{ key:'seal', name:'封 印', short:'封印', karma:'good', karmaGain:2, goldPct:0.5, attackMul:0.9, lead:'把恶念重新压回石缝，塔身会记你一分善念。', desc:'消耗本层金币 50% · 善念 +2 · 本区域怪物攻击 ×0.9' },
    kill:{ key:'kill', name:'斩 杀', short:'斩杀', karma:'evil', karmaGain:2, goldPerFloor:400, rarityUp:2, attackMul:1.1, lead:'刀落下去，塔会记你一分恶念，也把它的收藏让给你。', desc:'金币 层数×400 · 装备品质 +2 档 · 恶念 +2 · 本区域怪物攻击 ×1.1' },
    later:{ key:'later', name:'暂 不 裁 决', short:'暂缓', lead:'把这一念留在原处，等你想清楚再回来。', desc:'不做裁决，可下次再选（不重复计）' }
  },
  regions:[]
};

const Verdict = {
  _cfg:null,
  /* 配置：优先 data/verdict.json，缺失时用内置兜底，保证老环境不白屏 */
  def(){
    if(this._cfg) return this._cfg;
    let raw=null;
    try{ raw=(typeof DB!=='undefined'&&DB.verdict)?DB.verdict:null; }catch(e){ raw=null; }
    const cfg=Object.assign({},VERDICT_FALLBACK,raw||{});
    cfg.trigger=Object.assign({},VERDICT_FALLBACK.trigger,cfg.trigger||{});
    cfg.clamp=Object.assign({},VERDICT_FALLBACK.clamp,cfg.clamp||{});
    cfg.options=Object.assign({},VERDICT_FALLBACK.options,cfg.options||{});
    if(!Array.isArray(cfg.regions)||!cfg.regions.length){
      cfg.regions=[];
      for(let i=0;i<9;i++) cfg.regions.push({id:i,name:(typeof THEMES!=='undefined'?THEMES[i]:('区域 '+(i+1))),bossFloor:(i+1)*10});
    }
    this._cfg=cfg;
    return cfg;
  },
  reload(){ this._cfg=null; return this.def(); },
  opt(key){ return this.def().options[key]||VERDICT_FALLBACK.options[key]||{}; },

  /* ---------- 存档状态 ---------- */
  st(){
    if(!S.sys) S.sys=(typeof defaultSys==='function')?defaultSys():{ver:3,uid:0,choiceLog:[]};
    if(!S.sys.verdict||typeof S.sys.verdict!=='object') S.sys.verdict={done:{},pending:{},regionMul:{}};
    const v=S.sys.verdict;
    if(!v.done||typeof v.done!=='object') v.done={};
    if(!v.pending||typeof v.pending!=='object') v.pending={};
    if(!v.regionMul||typeof v.regionMul!=='object') v.regionMul={};
    return v;
  },
  /* 念值双轨：旧档里的数字在这里补齐为 {good,evil} */
  karma(){
    if(!S.sys) S.sys=(typeof defaultSys==='function')?defaultSys():{ver:3,uid:0,choiceLog:[]};
    let k=S.sys.karma;
    if(!k||typeof k!=='object'){
      k=(typeof migrateKarma==='function')?migrateKarma(k):{good:0,evil:0};
      S.sys.karma=k;
    }
    k.good=Math.max(0,Math.round(Number(k.good)||0));
    k.evil=Math.max(0,Math.round(Number(k.evil)||0));
    return k;
  },
  addKarma(track,n){
    const k=this.karma();
    const key=track==='evil'?'evil':'good';
    k[key]=Math.max(0,(k[key]||0)+Math.round(n||0));
    return k;
  },
  karmaNarration(){
    const k=this.karma();
    if(!k.good&&!k.evil) return '';
    const base='念值 · 善 '+k.good+' / 恶 '+k.evil;
    if(k.good>k.evil) return base+'：你封下的比斩落的多，塔身的裂纹里透出一点暖光。';
    if(k.evil>k.good) return base+'：你斩落的比封下的多，刀锋还热，塔顶的风先停了。';
    return base+'：善念与恶念一样重，你把它们一起带上了塔顶。';
  },

  /* ---------- 区域与触发判定 ---------- */
  regionOf(floor){ return (typeof themeOf==='function')?themeOf(floor):Math.floor((clamp(floor,1,100)-1)/10); },
  regionDef(region){
    const list=this.def().regions||[];
    return list.find(r=>Number(r.id)===Number(region))||{id:region,name:'区域 '+(region+1),bossFloor:(region+1)*10};
  },
  regionMul(floor){
    const v=this.st();
    const m=v.regionMul[String(this.regionOf(floor))];
    return Number.isFinite(m)?m:1;
  },
  clampMul(m){
    const c=this.def().clamp||{min:0.88,max:1.12};
    return clamp(Math.round((Number(m)||1)*1000)/1000,c.min,c.max);
  },
  keyOf(opt){
    const f=Number((opt&&(opt.floor||opt.rewardFloor))||S.floor);
    const mk=(opt&&opt.mapKey!=null)?opt.mapKey:String(f);
    return String(mk)+':'+String((opt&&opt.uid!=null)?opt.uid:'?');
  },
  isDone(key){ return !!this.st().done[key]; },
  /* 触发条件：区域 BOSS 层 + tier2 + 非洞窟 + 非联机 + 非层主 + 该 uid 未裁决 */
  shouldTrigger(opt){
    if(!opt||!opt.monster) return false;
    const m=opt.monster;
    const t=this.def().trigger||{};
    if(Number(m.tier||0)!==Number(t.tier||2)) return false;
    if(m.warden) return false;
    if(t.excludeDungeon!==false&&opt.dungeonDoor) return false;
    if(t.excludeMultiplayer!==false&&typeof MP!=='undefined'&&MP.active) return false;
    const f=Number(opt.floor||opt.rewardFloor||S.floor);
    const lo=Number(t.floorMin||10), hi=Number(t.floorMax||90), step=Number(t.floorStep||10);
    if(!(f>=lo&&f<=hi)) return false;
    if(step>0&&f%step!==0) return false;
    return !this.isDone(this.keyOf(opt));
  },

  /* 自动探索：不弹面板，按「暂不裁决」静默记一条待补 */
  skipSilent(opt){
    return this.recordPending(opt);
  },
  recordPending(opt){
    const key=this.keyOf(opt);
    const v=this.st();
    if(v.done[key]) return false;
    const f=Number((opt&&(opt.floor||opt.rewardFloor))||S.floor);
    const region=this.regionOf(f);
    v.pending[key]={key,uid:(opt&&opt.uid!=null)?opt.uid:null,
      mapKey:(opt&&opt.mapKey!=null)?opt.mapKey:String(f),floor:f,region,
      regionName:this.regionDef(region).name,
      name:(opt&&opt.monster&&opt.monster.name)||'',at:Date.now()};
    if(typeof save==='function') save();
    return true;
  },
  pendingList(){
    const v=this.st();
    return Object.keys(v.pending).map(k=>v.pending[k]).filter(e=>e&&!v.done[e.key]).sort((a,b)=>a.floor-b.floor);
  },
  doneList(){
    const v=this.st();
    return Object.keys(v.done).map(k=>v.done[k]).filter(Boolean).sort((a,b)=>a.floor-b.floor);
  },
  /* 某区域的裁决记录（含待补），图鉴用 */
  recordOfRegion(region){
    const v=this.st();
    const done=Object.keys(v.done).map(k=>v.done[k]).find(e=>e&&Number(e.region)===Number(region));
    if(done) return {state:'done',entry:done};
    const pend=Object.keys(v.pending).map(k=>v.pending[k]).find(e=>e&&Number(e.region)===Number(region));
    if(pend) return {state:'pending',entry:pend};
    return {state:'none',entry:null};
  },

  /* ---------- 怪物攻击修正 ---------- */
  /* 建图时调用：记下平衡后的原始攻击，再套区域修正 */
  attach(ent,floor){
    const mon=ent&&ent.mon;
    if(!mon||!mon.stats) return;
    mon._vBase={atkMin:mon.stats.atkMin,atkMax:mon.stats.atkMax};
    this.applyToMon(ent,floor);
  },
  applyToMon(ent,floor){
    const mon=ent&&ent.mon;
    if(!mon||!mon.stats||!mon._vBase) return;
    const f=Number(floor||ent.rewardFloor||S.floor);
    const mul=this.clampMul(this.regionMul(f));
    const b=mon._vBase;
    const mercy=ent._mercy?0.95:1;
    const baseMin=b.atkMin*mul, baseMax=b.atkMax*mul;
    mon.stats.atkMin=Math.max(1,Math.round(baseMin*mercy));
    mon.stats.atkMax=Math.max(2,Math.round(baseMax*mercy));
    ent._vMul=mul;
    // 怜悯标记在生效中：还原基准要跟着区域修正走，避免清怜悯时把修正一起抹掉
    if(ent._mercy){
      ent._baseAtkMin=Math.max(1,Math.round(baseMin));
      ent._baseAtkMax=Math.max(1,Math.round(baseMax));
    }
  },
  /* 裁决落地后把修正立即套到当前层存活怪物，不必等重建地图 */
  applyToFloor(){
    if(typeof MapScreen==='undefined'||!MapScreen.entities) return;
    for(const e of MapScreen.entities){
      if(e.kind!=='monster'&&e.kind!=='warden') continue;
      this.applyToMon(e,e.rewardFloor||S.floor);
    }
  },

  /* ---------- 裁决结算 ---------- */
  /* 品质提升：以该层随机掉落为基准，再抬 2 档（上限彩装），保证数值可复算 */
  rollBoostEquip(floor,up){
    const baseId=(typeof randomEquipForFloor==='function')?randomEquipForFloor(floor,0):0;
    const baseRar=(typeof eqTpl==='function')?(eqTpl(baseId).rarity||0):0;
    const target=clamp(baseRar+(up||2),0,5);
    const id=(typeof randomEquipOfRarity==='function')?randomEquipOfRarity(target):baseId;
    const tplId=id||baseId;
    if(typeof addEquip==='function') addEquip(tplId);
    return {tplId,rarity:(typeof eqTpl==='function')?(eqTpl(tplId).rarity||0):target,baseTplId:baseId,baseRarity:baseRar};
  },
  choose(opt,key){
    const f=Number((opt&&(opt.floor||opt.rewardFloor))||S.floor);
    const region=this.regionOf(f);
    const v=this.st();
    const k=this.keyOf(opt);
    if(v.done[k]) return {ok:false,msg:'该 BOSS 已裁决',key:k};
    if(key==='later'){
      this.recordPending(opt);
      return {ok:true,choice:'later',key:k,floor:f,region,regionMul:this.regionMul(f),karma:this.karma()};
    }
    if(key!=='seal'&&key!=='kill') return {ok:false,msg:'未知裁决',key:k};
    const o=this.opt(key);
    const out={ok:true,choice:key,key:k,floor:f,region,goldBefore:S.gold,karmaBefore:Object.assign({},this.karma())};
    if(key==='seal'){
      const cost=Math.floor(Math.max(0,S.gold)*(Number(o.goldPct)||0.5));
      S.gold=Math.max(0,S.gold-cost);
      out.goldCost=cost;
      if(typeof touch==='function') touch();
    }else{
      const gain=Math.round(f*(Number(o.goldPerFloor)||400));
      if(typeof addGold==='function') addGold(gain); else S.gold=Math.max(0,S.gold+gain);
      out.goldGain=gain;
      const eq=this.rollBoostEquip(f,Number(o.rarityUp)||2);
      out.equip=eq;
      if(typeof toast==='function'&&eq.tplId!=null){
        toast('斩杀所得：'+eqTpl(eq.tplId).name+'（品质 '+eq.baseRarity+' → '+eq.rarity+'）','#ffd06a');
      }
    }
    out.karmaDetail=this.addKarma(o.karma||(key==='seal'?'good':'evil'),Number(o.karmaGain)||2);
    const mul=this.clampMul(this.regionMul(f)*(Number(o.attackMul)||1));
    v.regionMul[String(region)]=mul;
    out.regionMul=mul;
    out.goldAfter=S.gold;
    v.done[k]={key:k,uid:(opt&&opt.uid!=null)?opt.uid:null,
      mapKey:(opt&&opt.mapKey!=null)?opt.mapKey:String(f),floor:f,region,
      regionName:this.regionDef(region).name,choice:key,
      goldCost:out.goldCost||0,goldGain:out.goldGain||0,
      equip:out.equip||null,karma:o.karma||(key==='seal'?'good':'evil'),karmaGain:Number(o.karmaGain)||2,
      regionMul:mul,at:Date.now()};
    delete v.pending[k];
    this.applyToFloor();
    if(typeof save==='function') save();
    return out;
  },

  /* ---------- 战后面板 ---------- */
  open(opt){
    opt=opt||{};
    const f=Number((opt.floor||opt.rewardFloor)||S.floor);
    const region=this.regionOf(f);
    const rd=this.regionDef(region);
    const cur=this.regionMul(f);
    const seal=this.opt('seal'), kill=this.opt('kill'), later=this.opt('later');
    const sealCost=Math.floor(Math.max(0,S.gold)*(Number(seal.goldPct)||0.5));
    const killGain=Math.round(f*(Number(kill.goldPerFloor)||400));
    const mSeal=this.clampMul(cur*(Number(seal.attackMul)||0.9));
    const mKill=this.clampMul(cur*(Number(kill.attackMul)||1.1));
    const bossName=(opt.monster&&opt.monster.name)||opt.name||'区域 BOSS';
    const ui=document.getElementById('ui');
    if(!ui) return false;
    const mask=el('div','modal-mask vd-mask');
    const card=(k,mark,name,text,id)=>'<button class="fc-card" data-vd="'+k+'">'+
      '<span class="fc-k">'+mark+'</span><span class="fc-n">'+name+'</span>'+
      '<span class="fc-t">'+text+'</span></button>';
    mask.innerHTML=
      '<div class="panel modal fc-panel">'+
        '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
        '<h3>区 域 裁 决</h3>'+
        '<div class="msub">第 '+f+' 层 · '+rd.name+' · '+bossName+'</div>'+
        '<div class="mbody">'+
          '<div class="fc-lead">恶念散了，留下一念。<br>封印还是斩杀，塔都在等你的答案。</div>'+
          '<div class="fc-cards">'+
            card('seal','封',seal.name,
              String(seal.desc||'')+'<br><i>消耗 '+sealCost+' 金币 · 区域修正 ×'+cur.toFixed(2)+' → ×'+mSeal.toFixed(2)+'</i>')+
            card('kill','斩',kill.name,
              String(kill.desc||'')+'<br><i>获得 '+killGain+' 金币 · 区域修正 ×'+cur.toFixed(2)+' → ×'+mKill.toFixed(2)+'</i>')+
            card('later','缓',later.name,String(later.desc||''))+
          '</div>'+
          '<div class="codex-note" style="margin-top:14px">念值 善 '+this.karma().good+' / 恶 '+this.karma().evil+
            ' · 区域攻击修正硬钳制 ×'+this.def().clamp.min.toFixed(2)+'~×'+this.def().clamp.max.toFixed(2)+'</div>'+
        '</div>'+
        '<div class="mfoot">'+
          '<button class="btn ghost" id="vdLater">暂 不 裁 决</button>'+
          '<button class="btn gold" id="vdOk" disabled>确 认 裁 决</button>'+
        '</div>'+
      '</div>';
    ui.appendChild(mask);
    lockUI();
    let sel='';
    let closed=false;
    const close=()=>{
      if(closed) return;
      closed=true;
      if(escFn) Screens.removeEsc(escFn);
      hideLayer(mask); unlockUI();
      if(opt.onDone) opt.onDone();
    };
    const pick=(k)=>{
      sel=k;
      mask.querySelectorAll('[data-vd]').forEach(x=>x.classList.toggle('on',x.dataset.vd===sel));
      const ok=mask.querySelector('#vdOk');
      if(ok) ok.disabled=!sel;
      Audio2.click();
    };
    mask.querySelectorAll('[data-vd]').forEach(b=>{ b.onclick=()=>pick(b.dataset.vd); });
    const escFn=Screens.pushEsc?Screens.pushEsc(()=>{ if(document.body.contains(mask)){ pick('later'); apply('later'); return true; } return false; }):null;
    const apply=(k)=>{
      const r=this.choose({uid:opt.uid,mapKey:opt.mapKey,floor:f,monster:opt.monster},k);
      if(!r.ok){ toast(r.msg||'裁决失败'); return; }
      if(k==='seal'){
        Audio2.magic();
        toast('封印 · 善念 +2 · 区域攻击 ×'+r.regionMul.toFixed(2),'#8cc0ff');
      }else if(k==='kill'){
        Audio2.gate();
        toast('斩杀 · 恶念 +2 · 区域攻击 ×'+r.regionMul.toFixed(2),'#ff7a5c');
      }else{
        Audio2.click();
        toast('已记下「暂不裁决」，可在图鉴 · 裁决记录补下');
      }
      close();
    };
    mask.querySelector('#vdOk').onclick=(e)=>{ e.stopPropagation(); if(!sel){ toast('先选一个裁决'); return; } apply(sel); };
    mask.querySelector('#vdLater').onclick=(e)=>{ e.stopPropagation(); apply('later'); };
    return true;
  }
};
