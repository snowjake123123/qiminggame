/* 玩法底座：Hooks 事件 / Mods 修正器 / S.sys 存档命名空间 / 塔中委托 / 层契 */
const Hooks = {
  _h:{},
  on(name,fn){ (this._h[name]=this._h[name]||[]).push(fn); },
  emit(name,payload){
    const list=this._h[name]||[];
    for(const fn of list){ try{ fn(payload||{}); }catch(e){ console.warn('hook '+name,e); } }
  }
};

/* 统一乘区/加区：extras 按顺序先乘，随后叠加已注册来源（如层契）。
   值为数字＝乘区，值为 {mul,add} 时先加后乘。未注册任何来源时完全等价于原公式。 */
const Mods = {
  _sources:new Map(),
  clear(id){ this._sources.delete(id); },
  set(id,def){ if(def) this._sources.set(id,def); else this._sources.delete(id); },
  get(id){ return this._sources.get(id); },
  entries(domain,key){
    const out=[];
    for(const [id,src] of this._sources){
      const d=src[domain]; if(!d) continue;
      const v=d[key]; if(v==null) continue;
      out.push({id,value:v});
    }
    return out;
  },
  apply(domain,key,base,extras,skipSources){
    let v=base;
    (extras||[]).forEach(e=>{
      if(!e) return;
      if(e.key&&e.key!==key) return;
      if(e.add) v+=e.add;
      if(e.mul!=null) v*=e.mul;
    });
    if(skipSources) return v;
    for(const {value} of this.entries(domain,key)){
      if(typeof value==='number') v*=value;
      else { if(value.add) v+=value.add; if(value.mul!=null) v*=value.mul; }
    }
    return v;
  },
  multiplier(domain,key){
    let v=1;
    for(const {value} of this.entries(domain,key)) v*=typeof value==='number'?value:(value.mul!=null?value.mul:1);
    return v;
  },
  flag(key,base){
    let v=base==null?1:base;
    for(const src of this._sources.values()){
      const f=src.flags; if(!f||f[key]==null) continue;
      const m=f[key];
      if(typeof m==='number') v*=m;
      else { if(m.add) v+=m.add; if(m.mul!=null) v*=m.mul; }
    }
    return v;
  },
  /* 给 UI/测试用的乘区清单：可逐项复算 */
  describe(domain,key,extras){
    const list=(extras||[]).filter(e=>e&&(e.mul!=null||e.add)).map(e=>({id:e.id||'base',mul:e.mul==null?1:e.mul,add:e.add||0}));
    for(const {id,value} of this.entries(domain,key)){
      if(typeof value==='number') list.push({id,mul:value,add:0});
      else list.push({id,mul:value.mul==null?1:value.mul,add:value.add||0});
    }
    return list;
  }
};

/* ---------- S.sys：存档命名空间 / 装备 uid ---------- */
/* 存档结构版本：1=初版，2=装备 uid/词条，3=终局线（gate/karma/choiceLog/farm/pity/finalChoice） */
const SYS_VER = 3;
/* p24：念值从单一数字升级为「善 / 恶」双轨。
   旧档数字按符号迁移（正数记善念、负数记恶念），缺失/非法值归零，保证老档直接可读。 */
function migrateKarma(k){
  if(k&&typeof k==='object'){
    return {good:Math.max(0,Math.round(Number(k.good)||0)),evil:Math.max(0,Math.round(Number(k.evil)||0))};
  }
  const n=Number(k)||0;
  return {good:Math.max(0,Math.round(n)),evil:Math.max(0,Math.round(-n))};
}
function defaultSys(){
  return {
    ver:SYS_VER, uid:0,
    commissions:{cycle:0,list:[]},
    contract:null, party:1,
    /* ver3 迁移骨架：后续终局玩法直接在这些字段上扩展 */
    gate:{unlocked:{},progress:{}},
    karma:{good:0,evil:0},
    choiceLog:[],
    farm:{plots:[],lastTick:0,seeds:{}},
    pity:{equip:0,rare:0,key:0},
    /* p24 裁决系统：done=已裁决（每 uid 一次）、pending=暂不裁决待补、regionMul=区域攻击修正 */
    verdict:{done:{},pending:{},regionMul:{}},
    /* p25 战技：levels=已学等级、slots=3 个装配槽 */
    skills:{levels:{},slots:[null,null,null]},
    /* p28 锻造：精铁/魂屑、保底计数、未完成重铸预览（刷新不丢） */
    forge:{iron:0,soul:0,pity:0,abandon:0,preview:null}
  };
}

const Sys = {
  _hooked:false,
  ensure(regenerate){
    if(!S.sys||typeof S.sys!=='object') S.sys=defaultSys();
    const sy=S.sys;
    sy.ver=sy.ver||SYS_VER;
    if(!Number.isFinite(sy.uid)||sy.uid<0) sy.uid=0;
    // p24：念值双轨 + 裁决状态（旧档数字在这里就地迁移）
    sy.karma=migrateKarma(sy.karma);
    if(!sy.verdict||typeof sy.verdict!=='object') sy.verdict={done:{},pending:{},regionMul:{}};
    for(const k of ['done','pending','regionMul']) if(!sy.verdict[k]||typeof sy.verdict[k]!=='object') sy.verdict[k]={};
    if(!sy.skills||typeof sy.skills!=='object') sy.skills={levels:{},slots:[null,null,null]};
    if(!sy.skills.levels||typeof sy.skills.levels!=='object') sy.skills.levels={};
    if(!Array.isArray(sy.skills.slots)) sy.skills.slots=[null,null,null];
    while(sy.skills.slots.length<3) sy.skills.slots.push(null);
    // p28 锻造：材料、保底与预览落盘（旧档补默认，不覆盖已有材料）
    if(!sy.forge||typeof sy.forge!=='object') sy.forge={iron:0,soul:0,pity:0,abandon:0,preview:null};
    for(const k of ['iron','soul','pity','abandon']){
      if(!Number.isFinite(sy.forge[k])||sy.forge[k]<0) sy.forge[k]=0;
    }
    if(sy.forge.preview===undefined) sy.forge.preview=null;
    // 多人试炼档位：1=单人，2=双人（本地模拟，联机后端接入后直接复用此字段）
    if(sy.party!==2) sy.party=1;
    if(!sy.commissions||!Array.isArray(sy.commissions.list)) sy.commissions={cycle:sy.commissions&&sy.commissions.cycle||0,list:[]};
    sy.commissions.list=sy.commissions.list.filter(c=>c&&c.id&&c.type&&c.target>0).slice(0,3);
    if(regenerate||!sy.commissions.list.length) this.rollCommissions(true);
    if(sy.contract&&(!sy.contract.id||sy.contract.floor!==S.floor||S.inDungeon)) sy.contract=null;
    // 旧存档补契约名与实际收益，避免 HUD 出现「契 undefined」
    if(sy.contract&&sy.contract.id){
      const d=this.contractDef(sy.contract.id);
      if(d){
        if(!sy.contract.name) sy.contract.name=d.name;
        if(!sy.contract.payoff) sy.contract.payoff=this.contractPayoff(d,sy.contract.floor);
      }
    }
    this.refreshMods();
    this.hook();
  },
  nextUid(){ S.sys=S.sys||defaultSys(); S.sys.uid=(S.sys.uid||0)+1; return S.sys.uid; },
  party(){
    if(!S.sys) S.sys=defaultSys();
    return S.sys.party===2?2:1;
  },
  setParty(n){
    if(!S.sys) S.sys=defaultSys();
    S.sys.party=n===2?2:1;
    return S.sys.party;
  },
  migrate(d){
    const sys=(d&&d.sys&&typeof d.sys==='object')?d.sys:defaultSys();
    const base=defaultSys();
    if(!sys.ver) sys.ver=1;
    if(!Number.isFinite(sys.uid)||sys.uid<0) sys.uid=0;
    if(sys.party!==2) sys.party=1;
    if(!sys.commissions||!Array.isArray(sys.commissions.list)) sys.commissions={cycle:0,list:[]};
    if(!('contract' in sys)) sys.contract=null;
    // ver3 迁移：旧档缺字段一律补默认值，保证后续终局系统可平滑接入
    if(!sys.gate||typeof sys.gate!=='object') sys.gate=base.gate;
    if(!sys.gate.unlocked||typeof sys.gate.unlocked!=='object') sys.gate.unlocked={};
    if(!sys.gate.progress||typeof sys.gate.progress!=='object') sys.gate.progress={};
    sys.karma=migrateKarma(sys.karma);
    if(!Array.isArray(sys.choiceLog)) sys.choiceLog=[];
    if(sys.choiceLog.length>200) sys.choiceLog=sys.choiceLog.slice(-200);
    if(!sys.farm||typeof sys.farm!=='object') sys.farm=base.farm;
    if(!Array.isArray(sys.farm.plots)) sys.farm.plots=[];
    if(!Number.isFinite(sys.farm.lastTick)) sys.farm.lastTick=0;
    if(sys.pity==null||typeof sys.pity!=='object') sys.pity=base.pity;
    for(const k of ['equip','rare','key']) if(!Number.isFinite(sys.pity[k])) sys.pity[k]=0;
    // p24 裁决系统：老档补状态命名空间，保持每 uid 只触发一次
    if(!sys.verdict||typeof sys.verdict!=='object') sys.verdict={done:{},pending:{},regionMul:{}};
    for(const k of ['done','pending','regionMul']) if(!sys.verdict[k]||typeof sys.verdict[k]!=='object') sys.verdict[k]={};
    // p25 战技：老档补 levels / 3 个装配槽
    if(!sys.skills||typeof sys.skills!=='object') sys.skills={levels:{},slots:[null,null,null]};
    if(!sys.skills.levels||typeof sys.skills.levels!=='object') sys.skills.levels={};
    if(!Array.isArray(sys.skills.slots)) sys.skills.slots=[null,null,null];
    while(sys.skills.slots.length<3) sys.skills.slots.push(null);
    // p28 锻造：老档补材料/保底/预览字段
    if(!sys.forge||typeof sys.forge!=='object') sys.forge={iron:0,soul:0,pity:0,abandon:0,preview:null};
    for(const k of ['iron','soul','pity','abandon']){
      if(!Number.isFinite(sys.forge[k])||sys.forge[k]<0) sys.forge[k]=0;
    }
    if(sys.forge.preview===undefined) sys.forge.preview=null;
    sys.ver=SYS_VER;
    return sys;
  },
  /* 旧档迁移：补齐 uid/词条，拆开旧的装备堆叠，保留 enh */
  normalizeEquips(){
    const fix=(it)=>{
      if(!it||it.kind!=='equip') return it;
      if(!it.uid){ it.uid=this.nextUid(); }
      if(!Array.isArray(it.affixes)) it.affixes=[];
      if(typeof BuffEngine!=='undefined'){
        // p28：旧档 Rich 词条统一转紧凑存储 {id,v}；p16 小数概率已在 affixNorm 前折算
        it.affixes=it.affixes.map(a=>{
          if(a&&a.procBonus>0&&a.procBonus<1) a.procBonus=Math.round(a.procBonus*100);
          return BuffEngine.affixNorm(a);
        }).filter(Boolean);
        // 旧档装备没有词条：按品质补一套，让老玩家也能吃到 Buff 词条
        if(!it.affixes.length && it.tplId!=null){
          it.affixes=BuffEngine.rollAffixes(eqTpl(it.tplId).rarity||0);
        }
      }
      if(!Number.isFinite(it.enh)) it.enh=0;
      return it;
    };
    for(const slot of SLOTS){ if(S.equipped[slot]) fix(S.equipped[slot]); }
    const bag=[];
    for(const b of S.bag){
      if(b&&b.kind==='equip'&&(b.count||1)>1){
        const n=Math.max(1,b.count|0);
        for(let i=0;i<n;i++){
          const one=Object.assign({},b,{count:1,stats:b.stats?Object.assign({},b.stats):undefined,affixes:Array.isArray(b.affixes)?b.affixes.slice():[]});
          one.uid=0;
          bag.push(fix(one));
        }
      }else bag.push(fix(b));
    }
    S.bag=bag;
  },
  hook(){
    if(this._hooked) return;
    this._hooked=true;
    Hooks.on('monster:killed',p=>{
      if(p.dungeon) return;                 // 副本击杀不计入委托，防刷
      this.bump('kill',1);
      if((p.tier||0)>=1) this.bump('elite',1);
      this.contractEvent('kill',p);
      if((p.tier||0)>=1) this.contractEvent('elite',p);
    });
    Hooks.on('floor:cleared',p=>{
      if(p.dungeon) return;
      this.bump('clear',1);
      this.contractEvent('clear',p);
    });
    Hooks.on('item:got',p=>{
      if(p.kind==='chest-open') this.bump('chest',1);
    });
  },

  /* ---------- 塔中委托 ---------- */
  commissionTemplates(){
    return (DB.commissions&&Array.isArray(DB.commissions.templates))?DB.commissions.templates:[];
  },
  rollCommissions(force){
    if(!S.sys) S.sys=defaultSys();
    const sy=S.sys;
    if(!force && sy.commissions.list.length && sy.commissions.list.some(c=>!c.claimed)) return;
    const tpls=this.commissionTemplates();
    if(!tpls.length) return;
    const types=[...new Set(tpls.map(t=>t.type))];
    for(let i=types.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [types[i],types[j]]=[types[j],types[i]]; }
    const picked=types.slice(0,Math.min(3,types.length));
    sy.commissions.cycle=(sy.commissions.cycle||0)+1;
    sy.commissions.list=picked.map(type=>{
      const tpl=tpls.find(t=>t.type===type);
      const target=pick(tpl.targets||[1]);
      return {id:tpl.id,type:tpl.type,name:tpl.name,target,progress:0,claimed:false,cycle:sy.commissions.cycle};
    });
    save();
  },
  bump(type,n){
    if(!S.sys||!S.sys.commissions) return;
    let changed=false;
    S.sys.commissions.list.forEach(c=>{
      if(c.type===type&&!c.claimed&&c.progress<c.target){ c.progress=Math.min(c.target,c.progress+(n||1)); changed=true; }
    });
    if(changed) save();
  },
  claimableCount(){
    if(!S.sys||!S.sys.commissions) return 0;
    return S.sys.commissions.list.filter(c=>!c.claimed&&c.progress>=c.target).length;
  },
  claimCommission(i){
    const c=S.sys&&S.sys.commissions&&S.sys.commissions.list[i];
    if(!c||c.claimed||c.progress<c.target) return {ok:false};
    const tpl=this.commissionTemplates().find(t=>t.id===c.id);
    if(!tpl) return {ok:false};
    const gold=Math.round((tpl.reward.goldBase||0)+(S.maxFloor||1)*(tpl.reward.goldPerFloor||0));
    const diamond=tpl.reward.diamond||0;
    c.claimed=true;
    addGold(gold); if(diamond) addDiamond(diamond);
    const all=S.sys.commissions.list.every(x=>x.claimed);
    if(all) this.rollCommissions(true);
    save();
    return {ok:true,gold,diamond,refreshed:all};
  },
  showCommissions(fromHome){
    const wrap=sheet('塔 中 委 托','持 续 悬 赏 · 全 部 领 取 后 刷 新','<div id="comList" style="display:flex;flex-direction:column;gap:14px"></div>'+
      '<div style="margin-top:18px;font-size:21px;line-height:1.7;color:#8a7356;text-align:center">进度实时累计 · 领取幂等 · 副本击杀不计入 · 无每日限时</div>',
      {parent:fromHome?'home':''});
    const list=wrap.querySelector('#comList');
    const render=()=>{
      list.innerHTML='';
      const cs=(S.sys&&S.sys.commissions&&S.sys.commissions.list)||[];
      cs.forEach((c,i)=>{
        const tpl=this.commissionTemplates().find(t=>t.id===c.id)||{};
        const done=c.progress>=c.target;
        const gold=Math.round((tpl.reward&&tpl.reward.goldBase||0)+(S.maxFloor||1)*(tpl.reward&&tpl.reward.goldPerFloor||0));
        const dia=(tpl.reward&&tpl.reward.diamond)||0;
        const card=document.createElement('div');
        card.className='panel';
        card.style.cssText='padding:20px 22px';
        card.innerHTML=
          '<div style="display:flex;justify-content:space-between;align-items:baseline">'+
            '<div style="font-size:30px;color:#f0cd8a;letter-spacing:.1em">'+c.name+'</div>'+
            '<div style="font-size:23px;color:'+(done?'#8ed178':'#b69c78')+'">'+Math.min(c.progress,c.target)+' / '+c.target+'</div>'+
          '</div>'+
          '<div style="font-size:21px;color:#b69c78;margin-top:6px">'+String(tpl.desc||'').replace('{n}',c.target)+'</div>'+
          '<div class="progress-bar" style="margin:12px 0 10px"><i style="width:'+clamp(c.target?c.progress/c.target*100:0,0,100)+'%"></i></div>'+
          '<div style="display:flex;gap:14px;align-items:center">'+
            '<div style="flex:1;font-size:21px;color:#c8a86a">奖励：'+fmt(gold)+' 金'+(dia?' · '+dia+' 钻':'')+'</div>'+
            '<button class="btn '+(done?'gold':'ghost')+' sm" data-claim="'+i+'" style="min-height:88px;min-width:220px" '+(done&&!c.claimed?'':'disabled')+'>'+
              (c.claimed?'已领取':done?'领 取':'进行中')+
            '</button>'+
          '</div>';
        list.appendChild(card);
      });
      list.querySelectorAll('[data-claim]').forEach(btn=>{
        btn.onclick=()=>{
          const r=this.claimCommission(parseInt(btn.dataset.claim,10));
          if(!r.ok){ toast('尚未完成或已领取'); return; }
          Audio2.beep(880,0.14,'triangle',0.06);
          toast('委托奖励：'+fmt(r.gold)+' 金'+(r.diamond?' · '+r.diamond+' 钻':'')+(r.refreshed?' · 委托已刷新':''),'#f0c478');
          render();
        };
      });
    };
    render();
    return wrap;
  },

  /* ---------- 层契 ---------- */
  contractList(){ return (DB.contracts&&Array.isArray(DB.contracts.contracts))?DB.contracts.contracts:[]; },
  contractDef(id){ return this.contractList().find(c=>c.id===id)||null; },
  conflict(a,b){
    if(!a||!b) return false;
    if((a.excludes||[]).includes(b.id)||(b.excludes||[]).includes(a.id)) return true;
    return (a.tags||[]).some(t=>(b.tags||[]).includes(t));
  },
  floorMonsterInfo(floor){
    const fd=DB.floors.floors[String(clamp(floor,1,100))];
    if(!fd) return {total:0,elite:0};
    const ms=fd.entities.filter(e=>e.kind==='monster');
    return {total:ms.length,elite:ms.filter(e=>(e.tier||0)>=1).length};
  },
  rollContracts(floor){
    const all=this.contractList().slice();
    const info=this.floorMonsterInfo(floor);
    const usable=all.filter(c=>{
      const g=c.goal||{};
      if(g.type==='elite') return info.elite>0;
      if(g.type==='clear') return info.total>0;
      return info.total>0;
    });
    for(let i=usable.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [usable[i],usable[j]]=[usable[j],usable[i]]; }
    const out=[];
    for(const c of usable){
      if(out.length>=3) break;
      if(out.some(o=>this.conflict(o,c))) continue;
      out.push(c);
    }
    for(const c of usable){ if(out.length>=3) break; if(!out.includes(c)) out.push(c); }
    return out;
  },
  contractBudget(floor,def){
    const c=S.sys&&S.sys.contract;
    const d=def||(c&&this.contractDef(c.id))||null;
    const mul=(d&&((d.mods&&d.mods.flags&&d.mods.flags.rewardBudget)||(d.flags&&d.flags.rewardBudget)))||1;
    const f=clamp(floor||1,1,100);
    return {
      gold:Math.round((30+f*15)*mul),
      diamond:f>=15?1:0,
      chest:1,
      mul
    };
  },
  /* 契约实际收益：卡面展示与发放共用同一份计算，避免「显示 160 实发 72」 */
  contractPayoff(def,floor){
    const f=clamp(floor||1,1,100);
    const mul=(def&&((def.mods&&def.mods.flags&&def.mods.flags.rewardBudget)||(def.flags&&def.flags.rewardBudget)))||1;
    const capGold=Math.round((30+f*15)*mul);
    const rawGold=Math.round(((def&&def.reward&&def.reward.gold)||0)*mul);
    const diamondCap=f>=15?1:0;
    const wantDiamond=(def&&def.reward&&def.reward.diamond)||0;
    return {
      gold:Math.min(rawGold,capGold),
      diamond:Math.min(wantDiamond,diamondCap),
      chest:(def&&def.reward&&def.reward.chest)?1:0,
      capGold,diamondCap,
      capped:rawGold>capGold,
      diamondCapped:wantDiamond>diamondCap
    };
  },
  refreshMods(){
    Mods.clear('contract');
    const c=S.sys&&S.sys.contract;
    if(!c) return;
    if(c.floor!==S.floor||S.inDungeon) return;
    const def=this.contractDef(c.id);
    if(def&&def.mods) Mods.set('contract',def.mods);
  },
  onFloorEnter(){
    if(!S.sys) S.sys=defaultSys();
    const c=S.sys.contract;
    if(c&&(S.inDungeon||c.floor!==S.floor)) S.sys.contract=null;
    this.refreshMods();
  },
  contractEvent(type,p){
    const c=S.sys&&S.sys.contract;
    if(!c||c.rewarded||p.dungeon||c.floor!==S.floor) return;
    const g=c.goal||{};
    if(g.type!==type) return;
    c.progress=(c.progress||0)+1;
    if(c.progress>=g.target) this.grantContract(c);
  },
  grantContract(c){
    const def=this.contractDef(c.id);
    if(!def||c.rewarded) return;
    // 以签约时记录的收益为准，卡面展示与实发完全一致
    const pay=c.payoff||this.contractPayoff(def,c.floor);
    c.rewarded=true;
    c.granted={gold:pay.gold,diamond:pay.diamond,chest:pay.chest};
    if(pay.gold) addGold(pay.gold);
    if(pay.diamond) addDiamond(pay.diamond);
    if(pay.chest) addChest(c.floor,1);
    toast('层契达成「'+(c.name||def.name)+'」：+'+fmt(pay.gold)+' 金'+(pay.diamond?' · +'+pay.diamond+' 钻':'')+(pay.chest?' · 宝箱 ×1':''),'#ffd06a');
    save();
    if(window.HUDRefresh) window.HUDRefresh();
  },
  modsText(def){
    const names={hp:'生命',atk:'攻击',def:'防御',spd:'攻速',gold:'金币',equipChance:'装备掉率',diamondChance:'钻石掉率'};
    const parts=[];
    const m=def&&def.mods||{};
    ['monster','drop'].forEach(domain=>{
      const d=m[domain]; if(!d) return;
      Object.keys(d).forEach(k=>{
        if(typeof d[k]!=='number') return;
        parts.push((names[k]||k)+' ×'+d[k]);
      });
    });
    return parts.join(' · ');
  },
  showContractDialog(){
    if(!MapScreen.running||!MapScreen.fd||MapScreen.fd.isDungeon) return;
    if(MapScreen.auto||Screens.modalOpen||MapScreen.dialogOpen) return;
    if(S.sys&&S.sys.contract&&S.sys.contract.floor===S.floor) return;
    if(liveMonsters().length===0) return;
    const choices=this.rollContracts(S.floor);
    if(!choices.length) return;
    const info=this.floorMonsterInfo(S.floor);
    const ui=document.getElementById('ui');
    const mask=document.createElement('div');
    mask.className='modal-mask contract-mask';
    mask.innerHTML=
      '<div class="panel modal" style="width:920px;max-height:1640px">'+
        '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
        '<h3>层 契</h3>'+
        '<div class="msub">第 '+S.floor+' 层 · 选 1 条风险与收益，或空手而行</div>'+
        '<div class="mbody" style="display:flex;flex-direction:column;gap:14px;overflow:auto">'+
          choices.map(c=>{
            const g=c.goal||{};
            const target=g.type==='kill'?Math.min(g.target,info.total):g.type==='elite'?Math.min(g.target,info.elite):g.target;
            const goalText=String(g.text||'').replace(/\d+/,String(Math.max(1,target)));
            const pay=this.contractPayoff(c,S.floor);
            const rewardText=fmt(pay.gold)+' 金'+(pay.diamond?' · '+pay.diamond+' 钻':'')+(pay.chest?' · 宝箱 ×1':'');
            const capNote=(pay.capped||pay.diamondCapped)?'（已按本层收益上限结算：金 '+fmt(pay.capGold)+(pay.diamondCap?' / 钻 1':' / 无钻')+'）':'';
            return '<button class="contract-card" data-ct="'+c.id+'" style="min-height:150px;width:100%;text-align:left">'+
              '<div style="display:flex;justify-content:space-between;align-items:baseline">'+
                '<span style="font-size:34px;color:#f0cd8a;letter-spacing:.08em">'+c.name+'</span>'+
                '<span style="font-size:21px;color:#e08a6a">'+(c.risk||'')+'</span>'+
              '</div>'+
              '<div style="font-size:22px;color:#8ed178;margin-top:6px">'+(c.gain||'')+'</div>'+
              '<div style="font-size:21px;color:#b69c78;margin-top:8px">目标：'+goalText+' · 额外奖励：'+rewardText+(capNote?' <span style="color:#c08a4a">'+capNote+'</span>':'')+'</div>'+
              '<div style="font-size:19px;color:#8a7356;margin-top:4px">乘区：'+this.modsText(c)+'</div>'+
            '</button>';
          }).join('')+
        '</div>'+
        '<div class="mfoot"><button class="btn ghost" id="ctSkip" style="min-height:88px">不 签 契 约</button></div>'+
      '</div>';
    ui.appendChild(mask);
    lockUI();
    let onKey=null;
    const close=()=>{ if(onKey) document.removeEventListener('keydown',onKey); hideLayer(mask); unlockUI(); };
    const skip=()=>{
      S.sys.contract=null; this.refreshMods(); save(); close();
      Audio2.click(); toast('本层不签契约');
    };
    onKey=e=>{ if(e.key==='Escape'){ e.preventDefault(); skip(); } };
    document.addEventListener('keydown',onKey);
    mask.querySelectorAll('[data-ct]').forEach(btn=>{
      btn.onclick=()=>{
        const def=this.contractDef(btn.dataset.ct);
        if(!def) return;
        const g=def.goal||{};
        const info2=this.floorMonsterInfo(S.floor);
        let target=g.target||1;
        if(g.type==='kill') target=Math.max(1,Math.min(target,info2.total));
        if(g.type==='elite') target=Math.max(1,Math.min(target,info2.elite));
        S.sys.contract={floor:S.floor,id:def.id,name:def.name,payoff:this.contractPayoff(def,S.floor),
          progress:0,rewarded:false,goal:{type:g.type,target,text:g.text||''}};
        this.refreshMods(); save(); close();
        Audio2.magic();
        toast('已签「'+def.name+'」：'+def.risk+' · '+def.gain,'#f0c478');
        MapScreen.open({silent:true,keepEnter:true});
      };
    });
    mask.querySelector('#ctSkip').onclick=skip;
  },
  contractHud(){
    const c=S.sys&&S.sys.contract;
    if(!c||c.floor!==S.floor||!MapScreen.fd||MapScreen.fd.isDungeon) return '';
    const g=c.goal||{};
    const def=this.contractDef(c.id);
    const nm=c.name||(def&&def.name)||'层契';
    return '<div class="chip"><span style="color:#ff9b6a">契</span><b>'+nm+' '+Math.min(c.progress||0,g.target||0)+'/'+(g.target||0)+'</b></div>';
  }
};
