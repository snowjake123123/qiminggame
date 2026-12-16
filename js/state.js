/* 玩家状态 / 背包 / 战斗数学 / 存档 */
const SAVE_KEY = 'qianceng_mota_save_v1';
const S = {
  gold:200, diamond:10, hp:PLAYER_BASE.hp,
  floor:1, maxFloor:1, px:-1, py:-1,
  equipped:{weapon:null,armor:null,helmet:null,shoe:null,necklace:null,ring:null},
  bag:[], cleared:{}, storyDone:{}, votes:[],
  relicExchanged:false, lock100Open:false,
  inDungeon:null, muted:false, started:false, clearedGame:false,
  talents:{atk:0,def:0,hp:0}, guideStep:0, autoMode:'steady',
  statsCache:null
};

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
  return {
    hp:Math.round(s.hp*k),
    atkMin:Math.round(s.atkMin*k),atkMax:Math.round(s.atkMax*k),
    defMin:Math.round(s.defMin*k),defMax:Math.round(s.defMax*k),
    spd:Math.round((s.spd||0)*k),crit:Math.round((s.crit||0)*k),luk:s.luk||0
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
function playerStats(){
  const b=PLAYER_BASE;
  let hp=b.hp,atkMin=b.atkMin,atkMax=b.atkMax,defMin=b.defMin,defMax=b.defMax,spd=b.spd,crit=b.crit,luk=b.luk;
  for(const slot of SLOTS){
    const it=S.equipped[slot];
    if(it&&it.stats){
      const g=itemStats(it);
      hp+=g.hp; atkMin+=g.atkMin; atkMax+=g.atkMax;
      defMin+=g.defMin; defMax+=g.defMax;
      spd+=g.spd; crit+=g.crit; luk+=g.luk;
    }
  }
  // 天赋：刀意 / 守心 / 生机
  const tl=S.talents||{};
  const kAtk=1+0.03*(tl.atk||0), kDef=1+0.03*(tl.def||0), kHp=1+0.04*(tl.hp||0);
  hp*=kHp; atkMin*=kAtk; atkMax*=kAtk; defMin*=kDef; defMax*=kDef;
  const m=setMultipliers();
  return {
    hpMax:Math.round(hp*m.hp),
    atkMin:clamp(Math.round(atkMin*m.atk),0,999999),
    atkMax:clamp(Math.round(atkMax*m.atk),0,999999),
    defMin:clamp(Math.round(defMin*m.def),0,999999),
    defMax:clamp(Math.round(defMax*m.def),0,999999),
    spd:clamp(spd,0,40),
    crit:clamp(crit,0,75),
    luk:clamp(luk,0,20)
  };
}
function power(){
  const st=playerStats();
  const atk=(st.atkMin+st.atkMax)/2, def=(st.defMin+st.defMax)/2;
  return Math.round(st.hpMax*(1+def/50)*0.5 + atk*(1+0.03*st.spd)*(1+st.crit/100)*(1+st.luk/150)*2);
}
function hpNow(){ return clamp(S.hp,0,playerStats().hpMax); }
function heal(n){ S.hp=clamp(S.hp+n,0,playerStats().hpMax); touch(); }
function addGold(n){ S.gold=Math.max(0,Math.round(S.gold+n)); touch(); }
function addDiamond(n){ S.diamond=Math.max(0,Math.round(S.diamond+n)); touch(); }
function spend(gold,diamond){
  gold=gold||0; diamond=diamond||0;
  if(S.gold<gold||S.diamond<diamond) return false;
  S.gold-=gold; S.diamond-=diamond; touch(); return true;
}

/* ---------- 背包 ---------- */
function stackKey(it){
  if(it.kind==='equip') return 'e:'+it.tplId+':'+(it.enh||0)+':'+JSON.stringify(it.stats);
  if(it.kind==='chest') return 'c:'+(it.id||1);
  return it.kind+':'+(it.id||0);
}
function addStack(it){
  const k=stackKey(it);
  for(const b of S.bag){
    if(stackKey(b)===k){ b.count+=it.count; touch(); return true; }
  }
  if(S.bag.length>=999) return false;
  S.bag.push(it); touch(); return true;
}
function addEquip(tplId, stats){
  return addStack({kind:'equip',tplId,stats:stats||equipStats(eqTpl(tplId)),count:1});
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
  const out=Object.assign({},b,{count:1,stats:b.stats?Object.assign({},b.stats):undefined});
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
  heal(def.heal);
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
  S.equipped[tpl.type]={kind:'equip',tplId:took.tplId,stats:took.stats,enh:took.enh||0,count:1};
  if(old) addStack({kind:'equip',tplId:old.tplId,stats:old.stats,enh:old.enh||0,count:1});
  S.hp=Math.min(S.hp,playerStats().hpMax);
  touch(); return true;
}
function unequip(slot){
  const it=S.equipped[slot];
  if(!it) return false;
  if(S.bag.length>=999) return false;
  S.equipped[slot]=null;
  addStack({kind:'equip',tplId:it.tplId,stats:it.stats,enh:it.enh||0,count:1});
  S.hp=Math.min(S.hp,playerStats().hpMax);
  touch(); return true;
}
function sellPrice(tplId){
  const t=eqTpl(tplId);
  const table=[8,50,220,800,3200,9000];
  return table[t.rarity]||8;
}
function sellStack(i){
  const b=S.bag[i]; if(!b) return null;
  let gold=0,diamond=0;
  if(b.kind==='equip'){
    const t=eqTpl(b.tplId), p=sellPrice(b.tplId)*b.count;
    if(t.useDiamond) diamond+=p; else gold+=p;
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
  const set=new Set(rarities);
  let count=0,gold=0,diamond=0;
  for(let i=S.bag.length-1;i>=0;i--){
    const b=S.bag[i];
    if(b.kind!=='equip') continue;
    const t=eqTpl(b.tplId);
    if(!set.has(t.rarity)) continue;
    const p=sellPrice(b.tplId)*b.count;
    if(t.useDiamond) diamond+=p; else gold+=p;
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
    if(w.special==='orange40') return s>40&&Math.random()<0.25?6:0;
    let v=w.base+s*(w.slope||0);
    if(w.min!==undefined) v=Math.max(w.min,v);
    return Math.max(0,v);
  });
  const total=vals.reduce((a,b)=>a+b,0);
  let x=Math.random()*total;
  for(let i=0;i<vals.length;i++){ x-=vals[i]; if(x<=0) return i; }
  return 0;
}
function openChestRaw(level){
  const cfg=DB.chests;
  const g=Math.round(level*(cfg.goldPerLevel[0]+Math.random()*(cfg.goldPerLevel[1]-cfg.goldPerLevel[0])));
  const out={gold:g,diamond:0,potions:[],keys:[],equips:[],chests:[]};
  S.gold+=g;
  let r=Math.random(), acc=0, hit=null;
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
  return out;
}
function openAllChests(){
  let n=0,gold=0,diamond=0; const lines=[]; const items=[];
  while(true){
    const i=S.bag.findIndex(b=>b.kind==='chest');
    if(i<0) break;
    const lv=S.bag[i].id||1;
    S.bag.splice(i,1); n++;
    const r=openChestRaw(lv);
    gold+=r.gold; diamond+=r.diamond;
    r.potions.forEach(p=>{ lines.push(potionDef(p.id).name+' ×'+p.count); items.push({kind:'potion',itemId:p.id,count:p.count}); });
    r.keys.forEach(k=>{ lines.push(keyLabel(k.id)+' ×'+k.count); items.push({kind:'key',itemId:k.id,count:k.count}); });
    r.equips.forEach(id=>{ const t=eqTpl(id); lines.push('装备「'+t.name+'」'); items.push({kind:'equip',tplId:id,count:1}); });
    if(r.diamond>0){ lines.push('钻石 ×'+r.diamond); items.push({kind:'diamond',count:r.diamond}); }
  }
  if(n) touch();
  return {count:n,gold,diamond,lines,items};
}

/* ---------- 掉落 ---------- */
function getDrop(key){
  return (key&&DB.drops.items[key])||DB.drops.items['drop:t0'];
}
function rollMonsterLoot(ent, rewardFloor){
  const drop=getDrop(ent.drop);
  const out={gold:0,diamond:0,equips:[],potions:[],chests:[]};
  out.gold=Math.round((ent.gold||0)*(drop.goldJitter[0]+Math.random()*(drop.goldJitter[1]-drop.goldJitter[0])));
  addGold(out.gold);
  if(Math.random()*100<drop.diamondChance){
    const d=rndInt(drop.diamond[0],drop.diamond[1]);
    addDiamond(d); out.diamond=d;
  }
  if(Math.random()*100<drop.equipChance){
    const tpl = drop.equipRarity!==undefined ? randomEquipOfRarity(drop.equipRarity) : randomEquipForFloor(rewardFloor||S.floor, drop.equipBoost||0);
    if(addEquip(tpl)) out.equips.push(tpl);
  }
  if(drop.potionChance && Math.random()*100<drop.potionChance){
    const id=clamp(rndInt(drop.potionTier?drop.potionTier[0]:1, drop.potionTier?drop.potionTier[1]:1),0,5);
    addPotion(id,1); out.potions.push({id,count:1});
  }
  if(drop.chestChance && Math.random()*100<drop.chestChance){
    const lv=clamp(rewardFloor||S.floor,1,100);
    addChest(lv,1); out.chests.push(lv);
  }
  touch();
  return out;
}

/* ---------- 战斗数学 ---------- */
function rand(a,b){ a=Math.round(a); b=Math.round(b); if(b<=a) return a; return a+Math.floor(Math.random()*(b-a+1)); }
function rollHit(att,def,mult){
  mult=mult||1;
  let dmg=rand(att.atkMin*mult,att.atkMax*mult)-rand(def.defMin,def.defMax);
  if(dmg<0) dmg=0;
  let crit=false;
  if(Math.random()*100<att.crit){ crit=true; dmg*=2; }
  let luck='none', heal=0;
  const diff=Math.round(att.luk-def.luk);
  if(diff>0 && Math.random()*100<diff){ luck='up'; dmg*=2; }
  else if(diff<0 && Math.random()*100< -diff){ luck='heal'; heal=dmg; dmg=0; }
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
  const loss=Math.max(1,Math.floor(S.gold*(0.05+Math.random()*0.1)));
  if(S.gold>0){ S.gold-=loss; out.push({kind:'gold',count:-loss}); }
  if(Math.random()<0.1){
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

/* ---------- 存档 ---------- */
let dirty=false, saveTimer=null;
function markDirty(){ dirty=true; if(!saveTimer) saveTimer=setTimeout(()=>{saveTimer=null;save();},400); }
function touch(){ S.statsCache=null; markDirty(); if(window.HUDRefresh) window.HUDRefresh(); }
function save(){
  if(!S.started) return;
  try{
    const data={
      gold:S.gold,diamond:S.diamond,hp:S.hp,floor:S.floor,maxFloor:S.maxFloor,
      px:S.px,py:S.py,equipped:S.equipped,bag:S.bag,cleared:S.cleared,
      storyDone:S.storyDone,votes:S.votes,relicExchanged:S.relicExchanged,
      lock100Open:S.lock100Open,inDungeon:S.inDungeon,muted:S.muted,
      started:S.started,clearedGame:S.clearedGame,
      talents:S.talents,guideStep:S.guideStep,autoMode:S.autoMode,ver:2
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
    if(d.equipped) for(const s of SLOTS){ const it=d.equipped[s]; S.equipped[s]=it&&it.tplId!=null?{kind:'equip',tplId:it.tplId,stats:it.stats,enh:it.enh||0,count:1}:null; }
    S.bag=Array.isArray(d.bag)?d.bag.filter(b=>b&&b.kind&&b.count>0):[];
    S.cleared=d.cleared&&typeof d.cleared==='object'?d.cleared:{};
    S.storyDone=d.storyDone||{};
    S.votes=Array.isArray(d.votes)?d.votes:[];
    S.relicExchanged=!!d.relicExchanged;
    S.lock100Open=!!d.lock100Open;
    S.inDungeon=d.inDungeon||null;
    S.muted=!!d.muted;
    S.clearedGame=!!d.clearedGame;
    S.talents=Object.assign({atk:0,def:0,hp:0},d.talents||{});
    S.guideStep=d.guideStep||0;
    S.autoMode=d.autoMode||'steady';
    S.started=true;
    if(Audio2) Audio2.setMuted(S.muted);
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
  S.started=true; S.clearedGame=false;
  save(); touch();
}
