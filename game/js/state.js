/* 玩家状态 / 背包 / 战斗数学 / 存档 */
const SAVE_KEY = 'qianceng_mota_save_v1';
const S = {
  gold:200, diamond:10, hp:PLAYER_BASE.hp,
  floor:1, maxFloor:1, px:-1, py:-1,
  equipped:{weapon:null,armor:null,helmet:null,shoe:null,necklace:null,ring:null},
  bag:[], cleared:{}, storyDone:{}, votes:[],
  relicExchanged:false, lock100Open:false,
  inDungeon:null, muted:false, musicOff:false, sfxOff:false, quality:'high', aiInviteOff:false, started:false, clearedGame:false,
  talents:{atk:0,def:0,hp:0}, guideStep:0, autoMode:'steady',
  hero:'sheng', name:'', finalChoice:null, level:1, exp:0,
  statsCache:null,
  sys:{ver:1,uid:0,commissions:{cycle:0,list:[]},contract:null,party:1}
};

/* ---------- p107：启动期存储读取兜底 ----------
   微信内置浏览器会禁用 localStorage（读写抛 SecurityError）或写满配额。启动链路
   （标题页读存档提示）以前直接裸读 localStorage，异常会冒泡到 main.js 的启动 catch，
   整页被替换成「载入失败 SecurityError」，玩家连标题页都进不去。
   这里按 localStorage → sessionStorage → cookie → 内存逐级降级，只做安全读取，
   不改存档写入策略（save() 仍只写 localStorage）。 */
const SafeStore = (function () {
  const mem = {};
  function ck(k) { return 'qm_safe_' + String(k).replace(/[^A-Za-z0-9_]/g, '_'); }
  function cookieGet(k) {
    let all = '';
    try { all = String(document.cookie || ''); } catch (e) { return null; }
    const name = ck(k), parts = all.split(';');
    for (let i = 0; i < parts.length; i++) {
      const s = parts[i].replace(/^\s+/, '');
      const eq = s.indexOf('=');
      if (eq <= 0 || s.slice(0, eq) !== name) continue;
      const raw = s.slice(eq + 1);
      try { return decodeURIComponent(raw); } catch (e) { return raw; }
    }
    return null;
  }
  function cookieSet(k, v) {
    try {
      document.cookie = ck(k) + '=' + encodeURIComponent(String(v)) + '; path=/; max-age=15552000; SameSite=Lax';
      return cookieGet(k) === String(v);
    } catch (e) { return false; }
  }
  return {
    key: ck,
    get: function (k) {
      try { const v = localStorage.getItem(k); if (v != null) return v; } catch (e) {}
      try { const v = sessionStorage.getItem(k); if (v != null) return v; } catch (e) {}
      try { const v = cookieGet(k); if (v != null) return v; } catch (e) {}
      return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
    },
    set: function (k, v) {
      const s = String(v == null ? '' : v);
      mem[k] = s;
      try { localStorage.setItem(k, s); return true; } catch (e) {}
      try { sessionStorage.setItem(k, s); return true; } catch (e) {}
      try { if (cookieSet(k, s)) return true; } catch (e) {}
      return false;
    },
    remove: function (k) {
      delete mem[k];
      try { localStorage.removeItem(k); } catch (e) {}
      try { sessionStorage.removeItem(k); } catch (e) {}
      try { document.cookie = ck(k) + '=; path=/; max-age=0; SameSite=Lax'; } catch (e) {}
    },
    /* 安全 JSON：存储不可用或内容损坏都返回 fallback，绝不抛错 */
    json: function (k, fallback) {
      const raw = this.get(k);
      if (raw == null || raw === '') return fallback;
      try { const v = JSON.parse(raw); return v == null ? fallback : v; } catch (e) { return fallback; }
    }
  };
})();
if (typeof window !== 'undefined') window.SafeStore = SafeStore;

/* ---------- 天赋 / 强化（轻量成长线） ---------- */
const TALENT_DEF = {
  atk:{name:'刀意',desc:'攻击 +3% / 级',max:10,color:'#ff9b6a'},
  def:{name:'守心',desc:'防御 +3% / 级',max:10,color:'#8cc0ff'},
  hp:{name:'生机',desc:'生命 +4% / 级',max:10,color:'#8ed178'}
};
function talentCost(key){
  const d=TALENT_DEF[key]; if(!d) return null;
  const lv=S.talents[key]||0;
  if(lv>=d.max) return null;
  return 300+lv*lv*260+lv*240;
}
function buyTalent(key){
  const d=TALENT_DEF[key]; if(!d) return {ok:false,msg:'天赋不存在'};
  const lv=S.talents[key]||0;
  if(lv>=d.max) return {ok:false,msg:'已满级'};
  const cost=talentCost(key);
  if(!spend(cost,0)) return {ok:false,msg:'金币不足'};
  S.talents[key]=lv+1; touch();
  return {ok:true,lv:S.talents[key],cost};
}
/* 装备强化：每 +1 提升该件属性 4%，上限 +10 */
function enhCost(it){
  if(!it) return 0;
  const tpl=eqTpl(it.tplId);
  return Math.round(140*(1+(it.enh||0)*0.9)*(1+(tpl.rarity||0)*0.75));
}
function itemStats(it){
  if(!it||!it.stats) return null;
  const k=1+0.04*(it.enh||0);
  const s=it.stats;
  const ap=(key,v)=>Mods.apply('item',key,v,[{id:'enh.'+key,key,mul:k}]);
  // 词条：同类取最高值（不叠加）；procBonus 以百分点计，直接进入设计公式的 B
  const af=(typeof BuffEngine!=='undefined'&&BuffEngine.sumAffixes)?BuffEngine.sumAffixes(it.affixes):null;
  const agg=af||{procBonus:0,procBonusByBuff:{},critBonus:0,atkPct:0,dotResist:0,tenacity:0};
  return {
    hp:Math.round(ap('hp',s.hp)),
    atkMin:Math.round(ap('atk',s.atkMin)),atkMax:Math.round(ap('atk',s.atkMax)),
    defMin:Math.round(ap('def',s.defMin)),defMax:Math.round(ap('def',s.defMax)),
    spd:Math.round(ap('spd',s.spd||0)),crit:Math.round(ap('crit',s.crit||0)),luk:s.luk||0,
    procBonus:agg.procBonus,procBonusByBuff:agg.procBonusByBuff,
    critBonus:agg.critBonus,atkPct:agg.atkPct,dotResist:agg.dotResist,tenacity:agg.tenacity
  };
}
function itemPower(it){ return equipPower(itemStats(it)); }
function enhanceItem(it){
  if(!it||it.kind!=='equip'||it.tplId==null) return {ok:false,msg:'不可强化'};
  const lv=it.enh||0;
  if(lv>=10) return {ok:false,msg:'已达 +10'};
  const cost=enhCost(it);
  const tpl=eqTpl(it.tplId);
  const dia=tpl.useDiamond?Math.max(1,Math.round(cost/260)):0;
  if(!spend(dia?0:cost,dia)) return {ok:false,msg:dia?'钻石不足':'金币不足'};
  it.enh=lv+1; touch();
  return {ok:true,lv:it.enh,cost,dia};
}

/* ---------- 装备与属性 ---------- */
function equipSetCounts(){
  const m=new Map();
  for(const slot of SLOTS){
    const it=S.equipped[slot];
    if(it && it.tplId!=null){
      const tpl=eqTpl(it.tplId);
      if(tpl&&tpl.setName) m.set(tpl.setName,(m.get(tpl.setName)||0)+1);
    }
  }
  return [...m.entries()].map(([name,count])=>({name,count}));
}
function setMultipliers(){
  let hp=1,atk=1,def=1;
  for(const {count} of equipSetCounts()){
    if(count>=2) hp*=1.5;
    if(count>=4) def*=1.5;
    if(count>=6){ hp*=4/3; atk*=2; def*=4/3; }
  }
  return {hp,atk,def};
}
function ultimateSet(){
  for(const {name,count} of equipSetCounts()){
    if(count>=6) return {name,skill:'五雷轰顶'};
  }
  return null;
}
/* 装备汇总（不含天赋/套装/角色乘区），用于与服务端对齐同一份属性来源 */
function gearTotals(){
  const t={hp:0,atkMin:0,atkMax:0,defMin:0,defMax:0,spd:0,crit:0,luk:0,procBonus:0,
    procBonusByBuff:{},critBonus:0,atkPct:0,dotResist:0,tenacity:0};
  for(const slot of SLOTS){
    const it=S.equipped[slot];
    if(it&&it.stats){
      const g=itemStats(it);
      t.hp+=g.hp; t.atkMin+=g.atkMin; t.atkMax+=g.atkMax;
      t.defMin+=g.defMin; t.defMax+=g.defMax;
      t.spd+=g.spd; t.crit+=g.crit; t.luk+=g.luk;
      // 新词条：同类只取最高值，不同类分别生效
      const by=g.procBonusByBuff||{};
      for(const id of Object.keys(by)) t.procBonusByBuff[id]=Math.max(t.procBonusByBuff[id]||0,by[id]);
      t.procBonus=Math.max(t.procBonus,g.procBonus||0);
      t.critBonus=Math.max(t.critBonus,g.critBonus||0);
      t.atkPct=Math.max(t.atkPct,g.atkPct||0);
      t.dotResist=Math.max(t.dotResist,g.dotResist||0);
      t.tenacity=Math.max(t.tenacity,g.tenacity||0);
    }
  }
  t.procBonus=Math.round(t.procBonus*1000)/1000;
  return t;
}
function playerBuild(heroId){
  // p26：联机继承单人战技配置；服务端按等级与装配槽复算技能倍率/战力
  const sk=(S.sys&&S.sys.skills&&typeof S.sys.skills==='object')?S.sys.skills:{};
  return {
    hero:heroDef(heroId||S.hero).id,
    gear:gearTotals(),
    talents:{atk:S.talents.atk||0,def:S.talents.def||0,hp:S.talents.hp||0},
    setMul:setMultipliers(),
    skills:{
      levels:Object.assign({},sk.levels||{}),
      slots:Array.isArray(sk.slots)?sk.slots.slice(0,3):[],
      power:(typeof Skills!=='undefined'&&Skills.powerBonus)?Skills.powerBonus():0
    }
  };
}
/* 唯一属性公式：单机显示、联机显示、服务端结算都从 build 推导 */
/* p49 G1：等级温和成长（每级 +1% 生命/攻击/防御），与服务端 computeStats 同一公式 */
function levelMulNow(){
  const lv=Math.max(1,Math.min(60,Math.round(Number(S.level)||1)));
  return 1+0.01*(lv-1);
}
function statsFromBuild(build){
  build=build||playerBuild();
  const b=PLAYER_BASE, g=build.gear||{}, tl=build.talents||{}, m=build.setMul||{hp:1,atk:1,def:1};
  const hd=heroDef(build.hero);
  let hp=b.hp+(g.hp||0);
  let atkMin=b.atkMin+(g.atkMin||0), atkMax=b.atkMax+(g.atkMax||0);
  let defMin=b.defMin+(g.defMin||0), defMax=b.defMax+(g.defMax||0);
  let spd=b.spd+(g.spd||0), crit=b.crit+(g.crit||0)+(g.critBonus||0), luk=b.luk+(g.luk||0);
  // 天赋：刀意 / 守心 / 生机（走统一乘区管线）
  const kAtk=1+0.03*(tl.atk||0), kDef=1+0.03*(tl.def||0), kHp=1+0.04*(tl.hp||0);
  // 角色基础乘区：装备汇总之后再乘，天赋/套装继续叠在后面
  spd+=hd.add.spd; crit+=hd.add.crit; luk+=hd.add.luk;
  const lvMul=levelMulNow();
  const atkX=[{id:'hero.atk',key:'atk',mul:hd.mul.atk},{id:'talent.atk',key:'atk',mul:kAtk},{id:'set.atk',key:'atk',mul:m.atk},{id:'affix.atk',key:'atk',mul:1+(g.atkPct||0)},{id:'level.atk',key:'atk',mul:lvMul}];
  const defX=[{id:'hero.def',key:'def',mul:hd.mul.def},{id:'talent.def',key:'def',mul:kDef},{id:'set.def',key:'def',mul:m.def},{id:'level.def',key:'def',mul:lvMul}];
  hp=Mods.apply('player','hp',hp,[{id:'hero.hp',key:'hp',mul:hd.mul.hp},{id:'talent.hp',key:'hp',mul:kHp},{id:'set.hp',key:'hp',mul:m.hp},{id:'level.hp',key:'hp',mul:lvMul}]);
  atkMin=Mods.apply('player','atk',atkMin,atkX);
  atkMax=Mods.apply('player','atk',atkMax,atkX);
  defMin=Mods.apply('player','def',defMin,defX);
  defMax=Mods.apply('player','def',defMax,defX);
  return {
    hpMax:Math.round(hp),
    atkMin:clamp(Math.round(atkMin),0,999999),
    atkMax:clamp(Math.round(atkMax),0,999999),
    defMin:clamp(Math.round(defMin),0,999999),
    defMax:clamp(Math.round(defMax),0,999999),
    spd:clamp(spd,0,40),
    crit:clamp(crit,0,75),
    luk:clamp(luk,0,20),
    dotResist:clamp(g.dotResist||0,0,0.6),
    tenacity:clamp(g.tenacity||0,0,0.6),
    procBonus:Math.round((g.procBonus||0)*1000)/1000,
    procBonusByBuff:g.procBonusByBuff||{}
  };
}
function playerStats(heroId){ return statsFromBuild(playerBuild(heroId)); }
function power(){
  const st=playerStats();
  const atk=(st.atkMin+st.atkMax)/2, def=(st.defMin+st.defMax)/2;
  const base=Math.round(st.hpMax*(1+def/50)*0.5 + atk*(1+0.03*st.spd)*(1+st.crit/100)*(1+st.luk/150)*2);
  // p25：战力口径计入战技加成（战技页单独标明「战技 +N」）
  const sk=(typeof Skills!=='undefined'&&Skills.powerBonus)?Skills.powerBonus():0;
  return base+sk;
}
function hpNow(){ return clamp(S.hp,0,playerStats().hpMax); }
function heal(n){ S.hp=clamp(S.hp+n,0,playerStats().hpMax); touch(); }
/* p49 G2：联机钱包在线时，本地不再直接改金币/钻石，统一由服务端 walletState 覆盖 */
function walletOnline(){
  return typeof MP!=='undefined' && MP && typeof MP.walletActive==='function' && MP.walletActive();
}
function addGold(n){
  if(walletOnline()) return; // 服务端已记账并推送，客户端只做展示
  S.gold=Math.max(0,Math.round(S.gold+n)); touch();
}
function addDiamond(n){
  if(walletOnline()) return;
  S.diamond=Math.max(0,Math.round(S.diamond+n)); touch();
}
function spend(gold,diamond){
  gold=gold||0; diamond=diamond||0;
  if(walletOnline()){ if(typeof toast==='function') toast('联机模式的金币与钻石由服务端结算'); return false; }
  if(S.gold<gold||S.diamond<diamond) return false;
  S.gold-=gold; S.diamond-=diamond; touch(); return true;
}

/* ---------- 背包 ---------- */
function stackKey(it){
  // 装备以 uid 唯一化：为后续锻造保留单件身份，也避免强化/词条相同的装备被合并
  if(it.kind==='equip') return 'e:u'+(it.uid||0)+':'+it.tplId+':'+(it.enh||0);
  if(it.kind==='chest') return 'c:'+(it.id||1);
  return it.kind+':'+(it.id||0);
}
function addStack(it){
  if(it.kind==='equip'){
    if(!it.uid) it.uid=(typeof Sys!=='undefined')?Sys.nextUid():(Date.now()%1e9);
    if(!Array.isArray(it.affixes)) it.affixes=[];
  }
  const k=stackKey(it);
  for(const b of S.bag){
    if(stackKey(b)===k){ b.count+=it.count; touch(); if(typeof Hooks!=='undefined') Hooks.emit('item:got',{kind:it.kind,id:it.id,tplId:it.tplId,count:it.count||1,item:it}); return true; }
  }
  if(S.bag.length>=999) return false;
  S.bag.push(it); touch();
  if(typeof Hooks!=='undefined') Hooks.emit('item:got',{kind:it.kind,id:it.id,tplId:it.tplId,count:it.count||1,item:it});
  return true;
}
function addEquip(tplId, stats, extra){
  const it={kind:'equip',tplId,stats:stats||equipStats(eqTpl(tplId)),count:1,uid:(typeof Sys!=='undefined')?Sys.nextUid():0,enh:0,affixes:[]};
  if(extra) Object.assign(it,extra);
  if(!Array.isArray(it.affixes)) it.affixes=[];
  // 新掉落按品质生成 1~3 条词条（白装无词条）；交易/迁移带入的词条保持原样
  if(!it.affixes.length&&typeof BuffEngine!=='undefined'){
    it.affixes=BuffEngine.rollAffixes(eqTpl(tplId).rarity||0);
  }
  return addStack(it);
}
function addPotion(id,count){ return addStack({kind:'potion',id:id||0,count:count||1}); }
function addKey(id,count){ return addStack({kind:'key',id:id||1,count:count||1}); }
function addScroll(id,count){ return addStack({kind:'scroll',id:id||1,count:count||1}); }
function addChest(level,count){
  // 宝箱等级 1~99；非法值不再静默丢弃，统一收敛到合法区间
  let lv=Math.round(Number(level));
  if(!isFinite(lv)) lv=1;
  lv=clamp(lv,1,99);
  return addStack({kind:'chest',id:lv,count:count||1});
}
function addRelic(idx){ return addStack({kind:'relic',id:idx||0,count:1}); }
function addTablet(idx){ return addStack({kind:'tablet',id:idx||0,count:1}); }
function countOf(kind,id){
  let n=0;
  for(const b of S.bag){ if(b.kind===kind && (id===undefined||b.id===id)) n+=b.count; }
  return n;
}
function countKey(id){ return countOf('key',id); }
function countScroll(id){ return countOf('scroll',id); }
function countRelics(){ return countOf('relic'); }
function countTablets(){ return countOf('tablet'); }
function removeOneAt(i){
  const b=S.bag[i]; if(!b) return null;
  b.count--;
  const out=Object.assign({},b,{count:1,
    stats:b.stats?Object.assign({},b.stats):undefined,
    affixes:Array.isArray(b.affixes)?b.affixes.map(a=>Object.assign({},a)):[]});
  if(b.count<=0) S.bag.splice(i,1);
  touch(); return out;
}
function consumeKey(id){
  for(let i=0;i<S.bag.length;i++){
    const b=S.bag[i];
    if(b.kind==='key'&&b.id===id){ removeOneAt(i); return true; }
  }
  return false;
}
function consumeScroll(id){
  for(let i=0;i<S.bag.length;i++){
    const b=S.bag[i];
    if(b.kind==='scroll'&&b.id===id){ removeOneAt(i); return true; }
  }
  return false;
}
function usePotionAt(i){
  const b=S.bag[i];
  if(!b||b.kind!=='potion') return null;
  const def=potionDef(b.id||0);
  const before=S.hp;
  // 芜「拾念」：药水效果 +30%
  heal(Math.round(def.heal*(heroDef(S.hero).passive.id==='soul'?1.3:1)));
  const got=Math.round(S.hp-before);
  b.count--; if(b.count<=0) S.bag.splice(i,1);
  touch();
  return {healed:got,name:def.name};
}
function useAllPotions(){
  let used=0,total=0;
  while(S.hp<playerStats().hpMax){
    let best=-1,lowest=999;
    for(let i=0;i<S.bag.length;i++){
      const b=S.bag[i];
      if(b.kind==='potion' && (b.id||0)<lowest){ best=i; lowest=b.id||0; }
    }
    if(best<0) break;
    const r=usePotionAt(best);
    if(!r) break;
    used++; total+=r.healed;
  }
  return used?{used,total}:null;
}
function equipFromBag(i){
  const b=S.bag[i];
  if(!b||b.kind!=='equip'||b.tplId==null||!b.stats) return false;
  const tpl=eqTpl(b.tplId);
  const took=removeOneAt(i); if(!took) return false;
  const old=S.equipped[tpl.type];
  S.equipped[tpl.type]={kind:'equip',tplId:took.tplId,stats:took.stats,enh:took.enh||0,uid:took.uid,affixes:took.affixes||[],count:1};
  if(old) addStack({kind:'equip',tplId:old.tplId,stats:old.stats,enh:old.enh||0,uid:old.uid,affixes:old.affixes||[],count:1});
  S.hp=Math.min(S.hp,playerStats().hpMax);
  touch(); return true;
}
function unequip(slot){
  const it=S.equipped[slot];
  if(!it) return false;
  if(S.bag.length>=999) return false;
  S.equipped[slot]=null;
  addStack({kind:'equip',tplId:it.tplId,stats:it.stats,enh:it.enh||0,uid:it.uid,affixes:it.affixes||[],count:1});
  S.hp=Math.min(S.hp,playerStats().hpMax);
  touch(); return true;
}
/* 回收价（新）：白 12 金 / 绿 300 / 蓝 1080 / 紫 2550 / 橙 6 钻 / 彩 9 钻。
   钻石装备只回收钻石，永不折算金币；强化装备按 1+0.15×enh 加成。 */
const SELL_PRICE=[
  {amount:12,cur:'gold'},
  {amount:300,cur:'gold'},
  {amount:1080,cur:'gold'},
  {amount:2550,cur:'gold'},
  {amount:6,cur:'diamond'},
  {amount:9,cur:'diamond'}
];
function sellUnit(tplId,enh){
  const t=eqTpl(tplId);
  const row=SELL_PRICE[clamp(t.rarity||0,0,5)]||SELL_PRICE[0];
  const amount=Math.max(1,Math.round(row.amount*(1+0.15*(enh||0))));
  return {cur:row.cur,gold:row.cur==='gold'?amount:0,diamond:row.cur==='diamond'?amount:0,amount};
}
/* 展示用单件价格（不带强化时）；带强化由 sellUnit 计算 */
function sellPrice(tplId){ return sellUnit(tplId,0).amount; }
function sellCurrency(tplId){ return sellUnit(tplId,0).cur; }
function sellStack(i){
  if(walletOnline()){ if(typeof toast==='function') toast('联机模式暂不支持出售装备，请回单机处理'); return null; }
  const b=S.bag[i]; if(!b) return null;
  let gold=0,diamond=0;
  if(b.kind==='equip'){
    const u=sellUnit(b.tplId,b.enh);
    gold+=u.gold*b.count; diamond+=u.diamond*b.count;
  }else if(b.kind==='chest'){
    return null;
  }else if(b.kind==='relic'||b.kind==='tablet'){
    return null;
  }else if(b.kind==='other'){
    gold+=100000*b.count;
  }else{
    return null;
  }
  S.gold+=gold; S.diamond+=diamond; S.bag.splice(i,1); touch();
  return {gold,diamond,count:b.count};
}
function sellEquipsByRarity(rarities){
  if(walletOnline()){ if(typeof toast==='function') toast('联机模式暂不支持出售装备，请回单机处理'); return {count:0,gold:0,diamond:0}; }
  const set=new Set(rarities);
  let count=0,gold=0,diamond=0;
  for(let i=S.bag.length-1;i>=0;i--){
    const b=S.bag[i];
    if(b.kind!=='equip') continue;
    const t=eqTpl(b.tplId);
    if(!set.has(t.rarity)) continue;
    const u=sellUnit(b.tplId,b.enh);
    gold+=u.gold*b.count; diamond+=u.diamond*b.count;
    count+=b.count;
    S.bag.splice(i,1);
  }
  if(count){ S.gold+=gold; S.diamond+=diamond; touch(); }
  return {count,gold,diamond};
}

/* ---------- 宝箱 ---------- */
function chestRarity(level, cfg){
  const cap=cfg&&cfg.cap?cfg.cap:70;
  const weights=(cfg&&cfg.weights)?cfg.weights:[
    {base:40,slope:-0.5,min:4},{base:20,slope:0.2},{base:8,slope:0.25},{base:2,slope:0.2},{base:0,special:'orange40'}
  ];
  const s=Math.min(level,cap);
  const vals=weights.map(w=>{
    if(w.special==='orange40') return s>40&&Rng.next()<0.25?6:0;
    let v=w.base+s*(w.slope||0);
    if(w.min!==undefined) v=Math.max(w.min,v);
    return Math.max(0,v);
  });
  const total=vals.reduce((a,b)=>a+b,0);
  let x=Rng.next()*total;
  for(let i=0;i<vals.length;i++){ x-=vals[i]; if(x<=0) return i; }
  return 0;
}
function openChestRaw(level){
  const cfg=DB.chests;
  const g=Math.round(level*(cfg.goldPerLevel[0]+Rng.next()*(cfg.goldPerLevel[1]-cfg.goldPerLevel[0])));
  const out={gold:g,diamond:0,potions:[],keys:[],equips:[],chests:[]};
  S.gold+=g;
  let r=Rng.next(), acc=0, hit=null;
  for(const roll of cfg.rolls){
    if(r<acc+roll.chance){ hit=roll; break; }
    acc+=roll.chance;
  }
  if(hit){
    if(hit.kind==='potion'){
      const id=rndInt(0,DB.potions.items.length-1);
      const cnt=rndInt(hit.count[0],hit.count[1]);
      addPotion(id,cnt); out.potions.push({id,count:cnt});
    }else if(hit.kind==='equip'){
      const rar=chestRarity(level,hit.rarity);
      const tpl=randomEquipOfRarity(rar);
      addEquip(tpl); out.equips.push(tpl);
    }else if(hit.kind==='key'){
      const lv=clamp(1+Math.floor(level/(hit.levelDiv||22)),1,hit.levelCap||5);
      addKey(lv,1); out.keys.push({id:lv,count:1});
    }else if(hit.kind==='diamond'){
      const cnt=rndInt(hit.count[0],hit.count[1]);
      S.diamond+=cnt; out.diamond=cnt;
    }
  }
  touch();
  if(typeof Hooks!=='undefined') Hooks.emit('item:got',{kind:'chest-open',id:level,count:1});
  return out;
}
function openAllChests(){
  // p49 G2：联机模式开箱走服务端凭据与结算，客户端不本地发钱
  if(walletOnline() && typeof MP!=='undefined' && MP.chestOpen){
    const stacks=S.bag.filter(b=>b&&b.kind==='chest'&&(b.count||0)>0).map(b=>({level:clamp(b.id||1,1,99),count:b.count|0}));
    MP.chestOpen(stacks);
    return {count:0,gold:0,diamond:0,lines:[],items:[],pending:true};
  }
  let n=0,gold=0,diamond=0; const lines=[]; const items=[];
  // 先快照宝箱堆叠，再按每叠的实际数量逐个结算；不能整条 splice 只开一次
  const stacks=S.bag.filter(b=>b&&b.kind==='chest'&&(b.count||0)>0).map(b=>({id:b.id||1,count:b.count|0}));
  for(const st of stacks){
    for(let k=0;k<st.count;k++){
      const r=openChestRaw(st.id);
      n++; gold+=r.gold; diamond+=r.diamond;
      r.potions.forEach(p=>{ lines.push(potionDef(p.id).name+' ×'+p.count); items.push({kind:'potion',itemId:p.id,count:p.count}); });
      r.keys.forEach(kk=>{ lines.push(keyLabel(kk.id)+' ×'+kk.count); items.push({kind:'key',itemId:kk.id,count:kk.count}); });
      r.equips.forEach(id=>{ const t=eqTpl(id); lines.push('装备「'+t.name+'」'); items.push({kind:'equip',tplId:id,count:1}); });
      if(r.diamond>0){ lines.push('钻石 ×'+r.diamond); items.push({kind:'diamond',count:r.diamond}); }
    }
  }
  // 按实际开启数量扣减堆叠（开箱过程中可能新增物品，不能整段清空）
  let remain=n;
  for(let i=S.bag.length-1;i>=0&&remain>0;i--){
    const b=S.bag[i];
    if(!b||b.kind!=='chest') continue;
    const take=Math.min(b.count||0,remain);
    b.count-=take; remain-=take;
    if(b.count<=0) S.bag.splice(i,1);
  }
  if(n) touch();
  return {count:n,gold,diamond,lines,items};
}

/* ---------- 掉落 ---------- */
function getDrop(key){
  return (key&&DB.drops.items[key])||DB.drops.items['drop:t0'];
}
function rollMonsterLoot(ent, rewardFloor, opts){
  opts=opts||{};
  const drop=getDrop(ent.drop);
  const out={gold:0,diamond:0,equips:[],potions:[],chests:[]};
  // 层契等修正器统一在这里生效；副本内不继承本层契约
  const mGold=opts.dungeon?1:Mods.multiplier('drop','gold');
  const mDia=opts.dungeon?1:Mods.multiplier('drop','diamondChance');
  const mEquip=opts.dungeon?1:Mods.multiplier('drop','equipChance');
  // P5：同一入口连续进入收益 0.85^(n-1)，下限 0.4（只作用于洞窟/副本）
  const farmMul=(opts.dungeon&&typeof farmYieldNow==='function')?farmYieldNow():1;
  out.gold=Math.round((ent.gold||0)*mGold*farmMul*(drop.goldJitter[0]+Rng.next()*(drop.goldJitter[1]-drop.goldJitter[0])));
  addGold(out.gold);
  if(Rng.chance(clamp(drop.diamondChance*mDia,0,100))){
    const d=rndInt(drop.diamond[0],drop.diamond[1]);
    addDiamond(d); out.diamond=d;
  }
  if(Rng.chance(clamp(drop.equipChance*mEquip*farmMul,0,100))){
    const tpl = drop.equipRarity!==undefined ? randomEquipOfRarity(drop.equipRarity) : randomEquipForFloor(rewardFloor||S.floor, drop.equipBoost||0);
    if(addEquip(tpl)) out.equips.push(tpl);
  }
  if(drop.potionChance && Rng.chance(drop.potionChance)){
    const id=clamp(rndInt(drop.potionTier?drop.potionTier[0]:1, drop.potionTier?drop.potionTier[1]:1),0,5);
    addPotion(id,1); out.potions.push({id,count:1});
  }
  if(drop.chestChance && Rng.chance(drop.chestChance)){
    const lv=clamp(rewardFloor||S.floor,1,100);
    addChest(lv,1); out.chests.push(lv);
  }
  touch();
  return out;
}

/* ---------- 战斗数学 ---------- */
/* 结算随机统一走 Rng（不读 Date.now），保证可复现、同帧多次结算不撞值 */
function rand(a,b){ return Rng.int(a,b); }
function rollHit(att,def,mult,side){
  mult=mult||1;
  let dmg=rand(att.atkMin*mult,att.atkMax*mult)-rand(def.defMin,def.defMax);
  if(dmg<0) dmg=0;
  let crit=false;
  if(Rng.chance(att.crit)){
    crit=true;
    dmg*=(side==='hero'&&heroDef(S.hero).passive.id==='ember')?2.8:2;   // 烬「焚心」：暴击伤害 280%
  }
  let luck='none', heal=0;
  const diff=Math.round(att.luk-def.luk);
  if(diff>0 && Rng.chance(diff)){ luck='up'; dmg*=2; }
  else if(diff<0 && Rng.chance(-diff)){ luck='heal'; heal=dmg; dmg=0; }
  return {dmg:Math.round(dmg),heal:Math.round(heal),crit,luck};
}

/* ---------- 进度 ---------- */
function flagsFor(floor){
  const k=String(floor);
  if(!S.cleared[k]) S.cleared[k]={items:[],monsters:[],doors:[]};
  return S.cleared[k];
}
function markPicked(floor,uid){ const f=flagsFor(floor); if(!f.items.includes(uid)) f.items.push(uid); }
function markMonsterDead(floor,uid){ const f=flagsFor(floor); if(!f.monsters.includes(uid)) f.monsters.push(uid); markDirty(); }
function isPicked(floor,uid){ return flagsFor(floor).items.includes(uid); }
function isMonsterDead(floor,uid){ return flagsFor(floor).monsters.includes(uid); }
function chanceLoseOnDeath(){
  const out=[];
  const loss=Math.max(1,Math.floor(S.gold*(0.05+Rng.next()*0.1)));
  if(S.gold>0){ S.gold-=loss; out.push({kind:'gold',count:-loss}); }
  if(Rng.next()<0.1){
    const slots=SLOTS.filter(s=>S.equipped[s]&&S.equipped[s].tplId!=null);
    if(slots.length){
      const slot=pick(slots), it=S.equipped[slot];
      out.push({kind:'equip',tplId:it.tplId,count:-1});
      S.equipped[slot]=null;
    }
  }
  S.hp=1; touch();
  return out;
}
function storyVerdict(){
  const cnt={A:0,B:0,C:0}, dwell={A:0,B:0,C:0};
  S.votes.forEach(v=>{ if(cnt[v.k]!==undefined){ cnt[v.k]++; dwell[v.k]+=v.dwell||0; } });
  let best='A';
  for(const k of ['A','B','C']){
    if(cnt[k]>cnt[best] || (cnt[k]===cnt[best] && dwell[k]>dwell[best])) best=k;
  }
  return best;
}

/* ---------- P3：抉择记录 / 最终抉择 / 结局结算 ---------- */
const FINAL_CHOICES={
  A:{key:'A',name:'封存',text:'把恶念重新封回塔顶，让善念也一并睡去。'},
  B:{key:'B',name:'放走',text:'不落刀，让恶念与善念一同散去，塔不再锁住什么。'},
  C:{key:'C',name:'替它留下',text:'把刀插进石缝坐下去，替这座塔守住那道门。'}
};
function choiceText(npcId,key){
  if(npcId==='final') return (FINAL_CHOICES[key]||{}).text||'';
  try{
    const n=DB.story.npcs.find(x=>x.id===npcId);
    const o=n&&(n.opts||[]).find(x=>x.key===key);
    return o?o.text:'';
  }catch(e){ return ''; }
}
/* 记录剧情选择：同一 NPC 只计一次；50/60/90 层重节点权重 2，最终抉择权重 5 */
function logChoice(npc,key,dwell,extra){
  if(!npc||!key) return null;
  if(!S.sys) S.sys=defaultSys();
  if(!Array.isArray(S.sys.choiceLog)) S.sys.choiceLog=[];
  const id=extra&&extra.id?extra.id:npc.id;
  if(!id||S.sys.choiceLog.some(e=>e&&e.npc===id)) return null;
  const floor=extra&&extra.floor?extra.floor:(Number(npc.floor)||S.floor||1);
  const heavy=[50,60,90].includes(floor);
  const weight=extra&&extra.weight?extra.weight:(heavy?2:1);
  const row={npc:id,name:npc.name||'',floor,key,weight,
    dwell:Math.round(dwell||0),text:choiceText(id,key),at:Date.now()};
  S.sys.choiceLog.push(row);
  if(S.sys.choiceLog.length>200) S.sys.choiceLog=S.sys.choiceLog.slice(-200);
  save();
  return row;
}
/* 最终抉择：选择前可改（重选覆盖），胜利后由 finishBattle 锁定 */
function setFinalChoice(key){
  const def=FINAL_CHOICES[key];
  if(!def) return null;
  if(!S.sys) S.sys=defaultSys();
  if(!Array.isArray(S.sys.choiceLog)) S.sys.choiceLog=[];
  S.sys.choiceLog=S.sys.choiceLog.filter(e=>e&&e.npc!=='final');
  const row={npc:'final',name:'最终抉择',floor:100,key,weight:5,dwell:0,text:def.text,at:Date.now()};
  S.sys.choiceLog.push(row);
  S.finalChoice={key,weight:5,text:def.text,at:row.at,locked:false};
  save();
  return S.finalChoice;
}
/* 结局结算：优先用 choiceLog（含最终抉择权重 5），老档无记录时回退 storyVerdict */
function endingResolve(){
  const log=(S.sys&&Array.isArray(S.sys.choiceLog))?S.sys.choiceLog.filter(e=>e&&e.key):[];
  const cnt={A:0,B:0,C:0}, wsum={A:0,B:0,C:0};
  let used=false;
  for(const e of log){
    if(cnt[e.key]===undefined) continue;
    cnt[e.key]++; wsum[e.key]+=Number(e.weight)||1; used=true;
  }
  const fc=S.finalChoice&&FINAL_CHOICES[S.finalChoice.key]
    ? {npc:'final',name:'最终抉择',key:S.finalChoice.key,text:S.finalChoice.text||FINAL_CHOICES[S.finalChoice.key].text,weight:S.finalChoice.weight||5,at:S.finalChoice.at||0,locked:!!S.finalChoice.locked}
    : null;
  let verdict='A', source='storyVerdict';
  if(used){
    source='choiceLog';
    for(const k of ['A','B','C']){
      if(wsum[k]>wsum[verdict] || (wsum[k]===wsum[verdict] && cnt[k]>cnt[verdict])) verdict=k;
    }
  }else if(fc){
    // P18-01：有最终抉择但无 NPC 记录时，直接按最终抉择判定，不再回退剧情票型
    verdict=fc.key;
    source='finalChoice';
  }else{
    verdict=storyVerdict();
  }
  const decisive=fc||(log.length?log[log.length-1]:null);
  return {
    verdict,source,used,
    count:log.length,counts:cnt,weighted:wsum,
    decisive,log,finalChoice:fc
  };
}

/* ---------- 存档 ---------- */
let dirty=false, saveTimer=null;
function markDirty(){ dirty=true; if(!saveTimer) saveTimer=setTimeout(()=>{saveTimer=null;save();},400); }
function touch(){ S.statsCache=null; markDirty(); if(window.HUDRefresh) window.HUDRefresh();
  /* p61.1：装备/背包变化节流同步到服务端账本（仅联机且握手完成后生效） */
  if(typeof MP!=='undefined'&&MP.scheduleInvSync) MP.scheduleInvSync();
}
function save(){
  if(!S.started) return;
  // 联机中也要落盘：交易/拾取会改金币与背包，掉线重连不能回滚出“复制”。
  // 但角色坐标、当前层、血量仍以进入联机前的单机进度为准（MP.soloPos）。
  const solo=(typeof MP!=='undefined'&&MP.active&&MP.soloPos)?MP.soloPos:null;
  try{
    const data={
      gold:S.gold,diamond:S.diamond,hp:solo?solo.hp:S.hp,floor:solo?solo.floor:S.floor,maxFloor:S.maxFloor,
      px:solo?solo.px:S.px,py:solo?solo.py:S.py,equipped:S.equipped,bag:S.bag,cleared:S.cleared,
      storyDone:S.storyDone,votes:S.votes,relicExchanged:S.relicExchanged,
      lock100Open:S.lock100Open,inDungeon:solo?solo.inDungeon:S.inDungeon,muted:S.muted,
      musicOff:!!S.musicOff,sfxOff:!!S.sfxOff,quality:S.quality==='low'?'low':'high',aiInviteOff:!!S.aiInviteOff,
      started:S.started,clearedGame:S.clearedGame,
      talents:S.talents,guideStep:S.guideStep,autoMode:S.autoMode,sys:S.sys,hero:S.hero,
      name:S.name||'', level:S.level||1,exp:S.exp||0,ver:6,
      playSeconds:Math.round(S.playSeconds||0),
      finalChoice:S.finalChoice||null
    };
    localStorage.setItem(SAVE_KEY,JSON.stringify(data));
    dirty=false;
  }catch(e){ console.warn('存档失败',e); }
}
function load(){
  try{
    const raw=localStorage.getItem(SAVE_KEY);
    if(!raw) return false;
    const d=JSON.parse(raw);
    if(!d||!d.started) return false;
    S.gold=d.gold??200; S.diamond=d.diamond??10; S.hp=d.hp??PLAYER_BASE.hp;
    S.floor=clamp(d.floor||1,1,100); S.maxFloor=clamp(Math.max(d.maxFloor||1,S.floor),1,100);
    S.px=d.px??-1; S.py=d.py??-1;
    S.equipped={weapon:null,armor:null,helmet:null,shoe:null,necklace:null,ring:null};
    if(d.equipped) for(const s of SLOTS){ const it=d.equipped[s]; S.equipped[s]=it&&it.tplId!=null?{kind:'equip',tplId:it.tplId,stats:it.stats,enh:it.enh||0,uid:it.uid,affixes:Array.isArray(it.affixes)?it.affixes:[],count:1}:null; }
    S.bag=Array.isArray(d.bag)?d.bag.filter(b=>b&&b.kind&&b.count>0):[];
    S.cleared=d.cleared&&typeof d.cleared==='object'?d.cleared:{};
    S.storyDone=d.storyDone||{};
    S.votes=Array.isArray(d.votes)?d.votes:[];
    S.relicExchanged=!!d.relicExchanged;
    S.lock100Open=!!d.lock100Open;
    S.inDungeon=d.inDungeon||null;
    S.muted=!!d.muted;
    S.musicOff=!!d.musicOff; S.sfxOff=!!d.sfxOff; S.quality=d.quality==='low'?'low':'high'; S.aiInviteOff=!!d.aiInviteOff;
    S.clearedGame=!!d.clearedGame;
    S.talents=Object.assign({atk:0,def:0,hp:0},d.talents||{});
    S.guideStep=d.guideStep||0;
    S.autoMode=d.autoMode||'steady';
    S.playSeconds=Math.max(0,Math.round(Number(d.playSeconds)||0));
    // 旧档没有角色字段：默认第一个角色「笙」
    S.hero=HERO_DEF[d.hero]?d.hero:'sheng';
    /* p69：昵称随存档固定；旧档没有昵称（或昵称不合法）时留空，由标题页引导补一次 */
    if(typeof sanitizeNickname==='function'){ const nr=sanitizeNickname(d.name); S.name=nr.ok?nr.name:''; }
    else S.name=String(d.name||'').slice(0,12);
    S.level=clamp(Math.round(Number(d.level)||1),1,100); S.exp=Math.max(0,Math.round(Number(d.exp)||0));
    // 终局选择：旧档没有该字段时视为尚未选择
    S.finalChoice=d.finalChoice&&typeof d.finalChoice==='object'?d.finalChoice:null;
    // 存档升级：S.sys 命名空间 + 装备 uid/词条补齐（旧档直接可读）
    if(typeof Sys!=='undefined'){
      S.sys=Sys.migrate(d);
      Sys.normalizeEquips();
    }else S.sys=d.sys||defaultSys();
    S.started=true;
    if(typeof Sys!=='undefined') Sys.ensure();
    if(Audio2) Audio2.setMuted(S.muted);
    if(Audio2 && Audio2.setMusicOff) Audio2.setMusicOff(S.musicOff);
    if(Audio2 && Audio2.setSfxOff) Audio2.setSfxOff(S.sfxOff);
    return true;
  }catch(e){ console.warn('读档失败',e); return false; }
}
function resetGame(){
  S.gold=200; S.diamond=10; S.hp=PLAYER_BASE.hp;
  S.floor=1; S.maxFloor=1; S.px=-1; S.py=-1;
  S.equipped={weapon:null,armor:null,helmet:null,shoe:null,necklace:null,ring:null};
  S.bag=[]; S.cleared={}; S.storyDone={}; S.votes=[];
  S.relicExchanged=false; S.lock100Open=false; S.inDungeon=null;
  S.talents={atk:0,def:0,hp:0}; S.guideStep=0; S.autoMode='steady';
  S.playSeconds=0;
  S.hero='sheng'; S.name=''; S.level=1; S.exp=0;
  S.sys=defaultSys();
  S.finalChoice=null;
  S.started=true; S.clearedGame=false;
  if(typeof Sys!=='undefined') Sys.ensure(true);
  save(); touch();
}
