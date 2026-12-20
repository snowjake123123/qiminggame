/* 地图：渲染 / 寻路 / 交互 / 洞窟 / 自动探索 */
const TILE = 120;
const CELL = {FLOOR:0,WALL:1,DOOR:2,STAIR_UP:3,STAIR_DOWN:4,WATER:5,LOCK:7};
const MapScreen = {
  root:null, mapKey:null, fd:null, entities:[], doors:{}, floorNum:1,
  px:0, py:0, hx:0, hy:0, dir:'down', walking:false, queue:[], onArrive:null,
  walkPhase:0, attackT:0, attackDur:0.34, attackDir:'down', soloFx:null, mobile:false, pendingFight:false,
  cam:{x:0,y:0}, t:0, particles:[], floats:[], shake:0, last:0, raf:0,
  auto:false, autoTimer:0, dialogOpen:false, torches:[], decor:[], intro:false,
  dungeon:null, running:false, threatWarned:false, lastTablet:null
};

function mapView(){
  const f=MapScreen.fd;
  const mapW=f.cols*TILE, mapH=f.rows*TILE;
  // 地图可用区域：上方留给楼层标题，下方留给 HUD。
  // p57：固定瓦片缩放 1.15×，角色尺寸不随地图大小变化；视口跟随主角并在边界内 clamp
  const topM=150, botM=1596, availH=botM-topM;
  const z=1.15;
  const sw=mapW*z, sh=mapH*z;
  const hx=(Number.isFinite(MapScreen.hx)&&MapScreen.hx>0)?MapScreen.hx:mapW/2;
  const hy=(Number.isFinite(MapScreen.hy)&&MapScreen.hy>0)?MapScreen.hy:mapH/2;
  const ox=(sw<=1080)?(1080-sw)/2:clamp(540-hx*z,1080-sw,0);
  const oy=(sh<=availH)?topM+(availH-sh)/2:clamp(topM+availH/2-hy*z,botM-sh,topM);
  return {ox,oy,mapW,mapH,sw,sh,z,vx:0,vy:topM,vw:1080,vh:availH};
}
function cellAt(x,y){ return MapScreen.fd.cells[y*MapScreen.fd.cols+x]; }
/* p63：联机时钥匙以服务端账本为准，避免面板提示「没有某色钥匙」 */
function keyCountNow(id){ return (typeof MP!=='undefined'&&MP.keyCount)?MP.keyCount(id):countKey(id); }
function inBounds(x,y){ return x>=0&&y>=0&&x<MapScreen.fd.cols&&y<MapScreen.fd.rows; }
function walkable(x,y){
  if(!inBounds(x,y)) return false;
  const c=cellAt(x,y);
  if(c===CELL.WALL||c===CELL.WATER) return false;
  if(c===CELL.LOCK && !S.lock100Open) return false;
  if(MapScreen.fd.blocked && MapScreen.fd.blocked[y*MapScreen.fd.cols+x]) return false;
  return true;
}
function liveEntityAt(x,y){
  for(const e of MapScreen.entities){
    if(e.x===x&&e.y===y && !isGone(e)) return e;
  }
  return null;
}
function isGone(e){
  if(typeof MP!=='undefined'&&MP.active) return MP.gone(e);
  if(e.kind==='spawn') return true;
  if(e.kind==='instDoor'||e.kind==='door') return false;
  if(e.kind==='stair_up'||e.kind==='stair_down') return false;
  if(e.kind==='monster') return isMonsterDead(MapScreen.mapKey,e.uid);
  if(e.kind==='warden') return isMonsterDead(MapScreen.mapKey,e.uid);
  if(e.kind==='storyNpc'){
    // 兑换类 NPC（如阮婆婆）不因对话完成而消失，满足条件应始终可交互
    const def=DB.story.npcs.find(n=>n.id===e.storyId);
    if(def&&def.exchange) return false;
    return !!S.storyDone[e.storyId];
  }
  if(e.kind==='npc') return isPicked(MapScreen.mapKey,e.uid);
  return isPicked(MapScreen.mapKey,e.uid);
}
function liveMonsters(){
  if(typeof MP!=='undefined'&&MP.active) return MapScreen.entities.filter(e=>e.kind==='monster'&&!MP.dead.has(e.id));
  return MapScreen.entities.filter(e=>e.kind==='monster'&&!isMonsterDead(MapScreen.mapKey,e.uid));
}

/* ---------- P4：29 层强制试炼洞窟 ---------- */
const TRIAL_FLOOR=29;
function trialProgress(){
  if(!S.sys||typeof S.sys!=='object') S.sys=defaultSys();
  if(!S.sys.gate||typeof S.sys.gate!=='object') S.sys.gate={unlocked:{},progress:{}};
  if(!S.sys.gate.unlocked||typeof S.sys.gate.unlocked!=='object') S.sys.gate.unlocked={};
  if(!S.sys.gate.progress||typeof S.sys.gate.progress!=='object') S.sys.gate.progress={};
  const p=S.sys.gate.progress.trial29||{gift:false,entered:false,cleared:false,rewarded:false,attempts:0};
  S.sys.gate.progress.trial29=p;
  return p;
}
function trialCleared(){
  const p=trialProgress();
  return !!(p.cleared||S.sys.gate.unlocked.trial29);
}
/* 首次进入 29 层赠 1 把绿钥匙 */
function trialGiftIfNeeded(){
  if(S.inDungeon||S.floor!==TRIAL_FLOOR) return;
  const p=trialProgress();
  if(p.gift) return;
  p.gift=true;
  addKey(2,1);
  save(); updateHUD();
  setTimeout(()=>toast('首次抵达第 29 层 · 获赠绿色洞窟钥匙 ×1','#8ed178'),650);
}
/* 同一入口连续进入收益：0.85^(n-1)，下限 0.4 */
function farmYieldNow(){
  if(!S.inDungeon||!S.sys||!S.sys.farm) return 1;
  const f=S.sys.farm;
  const n=(f.lastKey&&f.lastKey===S.inDungeon.caveKey)?(f.n||1):1;
  return Math.max(0.4,Math.pow(0.85,Math.max(0,n-1)));
}
function bumpFarmEntry(key){
  if(!S.sys) S.sys=defaultSys();
  if(!S.sys.farm||typeof S.sys.farm!=='object') S.sys.farm={plots:[],lastTick:0,seeds:{}};
  const f=S.sys.farm;
  if(f.lastKey===key) f.n=(f.n||0)+1;
  else { f.lastKey=key; f.n=1; }
  f.entries=f.entries||{};
  f.entries[key]=f.n;
}
/* P5：连续战败 2 次，该层怪物攻击 −5%，直到在本层获胜 */
function isMercyFloor(n){
  return !!(S.sys&&S.sys.pity&&S.sys.pity.mercyFloor===n);
}
/* 对单个怪物施加怜悯：先记下原始攻击，获胜时才能精确还原 */
function mercyMon(ent){
  if(!ent||!ent.mon||!ent.mon.stats||ent._mercy) return;
  ent._baseAtkMin=ent.mon.stats.atkMin;
  ent._baseAtkMax=ent.mon.stats.atkMax;
  ent._mercy=true;
  ent.mon.stats.atkMin=Math.max(1,Math.round(ent._baseAtkMin*0.95));
  ent.mon.stats.atkMax=Math.max(1,Math.round(ent._baseAtkMax*0.95));
}
function applyMercyToFloor(){
  if(!MapScreen.entities) return;
  for(const e of MapScreen.entities){
    if(e.kind!=='monster') continue;
    mercyMon(e);
  }
}
/* P19-04：本层获胜后立即还原该层存活怪物的攻击，不必等刷新或重建 */
function clearMercyOnFloor(){
  if(!MapScreen.entities) return;
  for(const e of MapScreen.entities){
    if(e.kind!=='monster'||!e._mercy) continue;
    if(e._baseAtkMin!=null) e.mon.stats.atkMin=e._baseAtkMin;
    if(e._baseAtkMax!=null) e.mon.stats.atkMax=e._baseAtkMax;
    e._mercy=false;
  }
}
function noteBattleLoss(){
  if(!S.sys) S.sys=defaultSys();
  if(!S.sys.pity) S.sys.pity={equip:0,rare:0,key:0};
  const p=S.sys.pity;
  const f=S.floor;
  if(p.lossFloor===f) p.lossCount=(p.lossCount||0)+1;
  else { p.lossFloor=f; p.lossCount=1; }
  let mercy=false;
  if(p.lossCount>=2){
    p.mercyFloor=f;
    applyMercyToFloor();
    mercy=true;
  }
  save();
  return mercy;
}
function noteBattleWin(){
  const p=S.sys&&S.sys.pity;
  if(!p) return;
  if(p.lossFloor===S.floor){ p.lossCount=0; }
  if(p.mercyFloor===S.floor){
    clearMercyOnFloor();
    p.mercyFloor=0;
  }
  save();
}



/* ---------- 建图 ---------- */
function buildFloorRuntime(n){
  const fd=DB.floors.floors[String(n)];
  if(!fd) return null;
  const cols=fd.w||fd.cols, rows=fd.h||fd.rows;
  const cells=new Uint8Array(cols*rows);
  const entities=[];
  const doors={};
  let stairUp=null, stairDown=null;
  const floorChar=[];
  for(let y=0;y<rows;y++){
    const row=(fd.tiles[y]||'').padEnd(cols,'#');
    for(let x=0;x<cols;x++){
      const ch=row[x];
      let c=CELL.WALL, fv=0;
      if(ch==='.'||ch==='g'||ch===' '||ch==='_'){ c=CELL.FLOOR; fv=ch==='g'?1:0; }
      else if(ch==='~'){ c=CELL.WATER; }
      else if(ch==='L'){ c=CELL.LOCK; }
      else if(ch==='^'){ c=CELL.FLOOR; stairUp={x,y}; }
      else if(ch==='v'){ c=CELL.FLOOR; stairDown={x,y}; }
      else if(ch>='1'&&ch<='9'){ c=CELL.DOOR; }
      cells[y*cols+x]=c;
      floorChar.push(ch);
    }
  }
  let doorUid=0;
  (fd.entities||[]).forEach(e=>{
    if(e.kind==='stair_up'){ stairUp={x:e.x,y:e.y}; cells[e.y*cols+e.x]=CELL.STAIR_UP; return; }
    if(e.kind==='stair_down'){ stairDown={x:e.x,y:e.y}; cells[e.y*cols+e.x]=CELL.STAIR_DOWN; return; }
    if(e.kind==='door'){
      const lv=e.doorLevel||1;
      cells[e.y*cols+e.x]=CELL.DOOR;
      doors[doorUid]={uid:doorUid,level:lv,x:e.x,y:e.y};
      entities.push({uid:doorUid,kind:'door',x:e.x,y:e.y,doorLevel:lv,dungeonDoor:true});
      doorUid++; return;
    }
    if(e.kind==='spawn'){ entities.push({uid:e.eid,kind:'spawn',x:e.x,y:e.y}); return; }
    if(e.kind==='monster'){
      const mon={
        name:bestiaryName(e), sprite:e.sprite, tier:e.tier||0, level:e.level||1,
        stats:monsterStatsFromEntity(e), gold:e.gold||0,
        drop:e.drop, diamondChance:e.diamondChance||0, diamondMin:e.diamondMin||1, diamondMax:e.diamondMax||1,
        equipChance:e.equipChance||0, theme:themeOf(n)
      };
      // p32 单机难度开关：血量 ×1.08、攻击 ×1.05；100 层最终 BOSS 血量保持 16 万
      if(typeof P32_SOLO_DIFF==='undefined'||P32_SOLO_DIFF){
        const isFinal = n===100 && (mon.tier>=3);
        if(!isFinal) mon.stats.hp=Math.max(1,Math.round(mon.stats.hp*1.08));
        mon.stats.atkMin=Math.max(1,Math.round(mon.stats.atkMin*1.05));
        mon.stats.atkMax=Math.max(2,Math.round(mon.stats.atkMax*1.05));
      }
      const ent={uid:e.eid,kind:'monster',x:e.x,y:e.y,mon,rewardFloor:n};
      // p24 裁决：该区域已被封印/斩杀时，本区怪物攻击按区域修正（硬钳制 0.88~1.12）
      if(typeof Verdict!=='undefined') Verdict.attach(ent,n);
      // P5：连续战败怜悯，本层怪物攻击 −5%（记录原始值，获胜后立即还原）
      if(isMercyFloor(n)) mercyMon(ent);
      entities.push(ent);
      return;
    }
    entities.push(Object.assign({},e,{uid:e.eid}));
  });
  // tiles 中的数字门统一登记
  for(let i=0;i<cells.length;i++){
    if(cells[i]===CELL.DOOR && !Object.values(doors).some(d=>d.x===i%cols&&d.y===Math.floor(i/cols))){
      const lv=parseInt(floorChar[i],10)||1;
      doors[doorUid]={uid:doorUid,level:lv,x:i%cols,y:Math.floor(i/cols)};
      entities.push({uid:doorUid,kind:'door',x:i%cols,y:Math.floor(i/cols),doorLevel:lv,dungeonDoor:true});
      doorUid++;
    }
  }
  // P4：29 层强制试炼洞窟的门禁。未通关时在 y=11 立一道石墙，
  // 只留中间一格试炼门；通关后整道墙与门永久消失，格子恢复可走。
  if(n===TRIAL_FLOOR&&!trialCleared()){
    const gy=11;
    for(let x=1;x<cols-1;x++) cells[gy*cols+x]=CELL.WALL;
    doors.trial={uid:99001,level:TRIAL_FLOOR,x:4,y:gy};
    entities.push({uid:99001,kind:'trialGate',x:4,y:gy,name:'试炼洞窟'});
  }
  if(!stairUp && stairDown) stairUp=null;
  const locks=[];
  for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
    if(cells[y*cols+x]===CELL.LOCK) locks.push({x,y});
  }
  const out={key:String(n), floor:n, cols, rows, cells, entities, doors, stairUp, stairDown, locks,
    name:fd.name, wallMat:fd.wallMat||'stone', groundMat:fd.groundMat!=null?fd.groundMat:3, groundVar:fd.groundVar||1,
    theme:themeOf(n), isDungeon:false};
  // 层主：可选挑战，独立实体类型，不计入清层怪物计数（第 100 层由最终 BOSS 镇守，不再另设）
  const wd=makeWarden(n,out);
  if(wd) entities.push(wd);
  return out;
}

/* ---------- 层主（可选挑战） ---------- */
const WARDEN_NAMES=[
  ['断墙守誓者','砖缝拾荒人','残阶司更人','灰浆缝影匠','断梁负碑者','塔基刻字人','门槛老兵','瓦砾低语者','塌顶守望者','石缝拾骨人'],
  ['腐木守林人','藤腔饲虫者','朽梁吊尸者','菌衣守夜人','根须缠骨者','虫巢育母','木纹噬心者','枯枝司晨人','落叶拾念人','湿腐司灯者'],
  ['黄沙司秤人','土偶守墓者','崖阶背碑人','干裂拾金者','陶面守窑人','沙喉吟诵者','泥俑列阵人','尘骨收殓者','旱塬牧尸人','土墙刻誓者'],
  ['幽灯引路人','影池捞魂者','蓝焰守誓人','冥河摆渡人','骨灯司夜者','低语缝口人','雾阶守灵人','冷焰敛尸者','忘川拾名人','幽阶掌灯人'],
  ['锈甲守门将','齿轮绞肉者','铁链牵魂人','高炉看火工','铆钉缝尸匠','锈喉号令者','断刃拾荒人','铁锈司钟人','熔渣背负者','铁面守账人'],
  ['白骨司礼者','骨髓拾取者','骨墙砌匠','颅灯引魂人','骨笛吹夜者','骸骨守誓将','骨针缝影人','脊椎负重者','白骨算账人','残骸守灯者'],
  ['熔岩守炉者','岩浆摆渡人','焦岩拾骨者','火口司钟人','熔渣缝合者','灰烬守誓人','熔铁负枷者','灼喉吟唱者','火纹刻碑人','熔心守夜者'],
  ['苔阶守夜人','湿苔拾灯者','菌伞收尸人','苔墙刻誓者','藤桥守望者','苔骨司更人','绿雾引路人','苔井汲魂者','石苔负碑人','苔衣守炉者'],
  ['霜阶守钟人','冰棱缝影者','星霜司秤人','寒铁守誓将','霜骨拾名者','雪檐守望人','霜纹刻碑者','冷焰守灯人','星屑收殓者','霜喉吟诵者'],
  ['恶念司账人','顶层守誓者','黑雾引魂人','恶念铸形者','塔冠守望人','念潮摆渡者','最后司灯人','万念收殓者','塔心刻字人','顶端守夜者']
];
/* 层主立绘：每个区域 10 层各用不同族，避免同区域十连撞脸 */
const WARDEN_ART=[
  ['golem','brute','magma','ooze','skeleton','insect','crustacean','wraith','plant','beast'],
  ['plant','insect','ooze','spider','beast','avian','serpent','crustacean','golem','wraith'],
  ['brute','golem','crustacean','magma','ooze','insect','beast','plant','serpent','skeleton'],
  ['wraith','skeleton','flame','serpent','aquatic','golem','insect','brute','ooze','beast'],
  ['golem','brute','crustacean','insect','skeleton','magma','ooze','serpent','wraith','avian'],
  ['skeleton','wraith','insect','serpent','ooze','crustacean','golem','brute','flame','beast'],
  ['flame','magma','brute','golem','crustacean','serpent','ooze','insect','wraith','avian'],
  ['plant','ooze','aquatic','insect','spider','crustacean','serpent','beast','avian','golem'],
  ['avian','wraith','serpent','golem','aquatic','flame','plant','brute','skeleton','insect'],
  ['wraith','brute','flame','skeleton','magma','crustacean','ooze','aquatic','serpent','avian']
];
function partySize(){
  return (typeof Sys!=='undefined'&&Sys.party)?Sys.party():1;
}
function wardenSprite(fam){
  const sk=DB.monsters.skins;
  for(const t of ['big','mini','normal']){
    const row=(sk[t]||[]).find(it=>it.artKey===fam);
    if(row) return row.sprite;
  }
  return 'mon_n001';
}
function makeWarden(n,fd){
  if(n<1||n>99) return null;
  const ti=themeOf(n);
  const party=partySize();
  // 以本层「普通怪均值」为基准，层主=更厚的血 + 更钝的爪牙，保证单人档能靠药水与走位打赢
  const normals=fd.entities.filter(e=>e.kind==='monster'&&(e.mon.tier||0)===0).map(e=>e.mon);
  const pool=normals.length?normals:fd.entities.filter(e=>e.kind==='monster').map(e=>e.mon);
  let sum={hp:0,atkMin:0,atkMax:0,defMin:0,defMax:0,spd:0,gold:0};
  for(const m of pool){
    sum.hp+=m.stats.hp; sum.atkMin+=m.stats.atkMin; sum.atkMax+=m.stats.atkMax;
    sum.defMin+=m.stats.defMin; sum.defMax+=m.stats.defMax; sum.spd+=m.stats.spd; sum.gold+=m.gold||0;
  }
  const cnt=Math.max(1,pool.length);
  const avg={hp:sum.hp/cnt,atkMin:sum.atkMin/cnt,atkMax:sum.atkMax/cnt,
    defMin:sum.defMin/cnt,defMax:sum.defMax/cnt,spd:sum.spd/cnt,gold:sum.gold/cnt};
  let stats={
    hp:Math.round(avg.hp*2.0),
    atkMin:Math.round(avg.atkMin*0.64),atkMax:Math.round(avg.atkMax*0.64),
    defMin:Math.round(avg.defMin*1.25),defMax:Math.round(avg.defMax*1.25),
    spd:clamp(Math.round(avg.spd),5,18),crit:6,luk:Math.max(2,pool[0]?pool[0].stats.luk||0:0)
  };
  // 多人档：数值更强；单人档可打但奖励较低
  if(party>1){
    stats.hp=Math.round(stats.hp*1.9);
    stats.atkMin=Math.round(stats.atkMin*1.32); stats.atkMax=Math.round(stats.atkMax*1.32);
    stats.defMin=Math.round(stats.defMin*1.18); stats.defMax=Math.round(stats.defMax*1.18);
    stats.crit+=2;
  }
  const fam=(WARDEN_ART[ti]&&WARDEN_ART[ti][(n-1)%10])||'golem';
  const name=WARDEN_NAMES[ti][clamp((n-1)%10,0,9)];
  const mon={
    name, sprite:wardenSprite(fam), artKey:fam, tier:2, level:(pool[0]&&pool[0].level)||(n*2),
    stats, gold:Math.round(avg.gold*6*(party>1?2:1)),
    drop:'drop:warden', warden:true, bossLabel:'层主', party, bonusDiamond:party>1?3:1,
    theme:ti
  };
  const pos=wardenCell(fd);
  return {uid:900000+n,kind:'warden',x:pos.x,y:pos.y,mon,rewardFloor:n};
}
/* 从下行楼梯（或楼层中部）做 BFS，挑一个离入口较远、且不被其它实体占用的可达格 */
function wardenCell(fd){
  const cols=fd.cols, rows=fd.rows, cells=fd.cells;
  const start=fd.stairDown||fd.stairUp||{x:cols>>1,y:rows-2};
  const pass=(x,y)=>{
    if(x<0||y<0||x>=cols||y>=rows) return false;
    const c=cells[y*cols+x];
    return c!==CELL.WALL && c!==CELL.WATER && c!==CELL.DOOR && c!==CELL.LOCK;
  };
  const seen=new Uint8Array(cols*rows), q=[{x:start.x,y:start.y,d:0}], order=[];
  seen[start.y*cols+start.x]=1;
  for(let i=0;i<q.length;i++){
    const cur=q[i]; order.push(cur);
    [[1,0],[-1,0],[0,1],[0,-1]].forEach(([dx,dy])=>{
      const nx=cur.x+dx, ny=cur.y+dy;
      if(!pass(nx,ny)) return;
      if(seen[ny*cols+nx]) return;
      seen[ny*cols+nx]=1;
      q.push({x:nx,y:ny,d:cur.d+1});
    });
  }
  const occupied=new Set();
  for(const e of fd.entities){
    if(e.x!=null&&e.y!=null) occupied.add(e.x+','+e.y);
  }
  if(fd.stairUp) occupied.add(fd.stairUp.x+','+fd.stairUp.y);
  const cands=order.filter(c=>!occupied.has(c.x+','+c.y)&&c.d>2);
  if(!cands.length) return {x:start.x,y:start.y};
  const from=Math.floor(cands.length*0.55), to=Math.max(from+1,Math.floor(cands.length*0.9));
  const pick=from+Math.floor(hashXY(start.x,start.y,fd.floor)*Math.max(1,to-from));
  return cands[clamp(pick,0,cands.length-1)];
}

/* 洞窟 / 副本
   trial=true 时为 29 层强制试炼洞窟：6~10 只小怪 + 1 BOSS，必须全清才算通关。 */
function makeCave(level, srcFloor, seed, instIdx, wave, trial){
  const layout=DB.floors.instances[instIdx!=null?instIdx:((seed>>>3)%10)];
  const cols=9, rows=16;
  const cells=new Uint8Array(cols*rows);
  const tiles=layout&&layout.tiles?layout.tiles:[];
  for(let y=0;y<rows;y++){
    const row=(tiles[y]||'#########').padEnd(cols,'#');
    for(let x=0;x<cols;x++){
      const ch=row[x];
      cells[y*cols+x]=(ch==='.')?CELL.FLOOR:(ch==='g'?CELL.FLOOR:(ch==='~'?CELL.WATER:CELL.WALL));
    }
  }
  const key=trial?'trial29':((instIdx!=null?('inst:'+instIdx):('cave:'+level))+':'+(wave||0));
  const rand=(a,b)=>a+Math.floor(Math.random()*(b-a+1));
  const entities=[];
  let uid=1;
  const spawn={x:4,y:13};
  const portal={x:4,y:14};
  cells[portal.y*cols+portal.x]=CELL.FLOOR;
  const freeCells=[];
  for(let y=1;y<rows-1;y++)for(let x=1;x<cols-1;x++){
    if(cells[y*cols+x]!==CELL.FLOOR) continue;
    if(x===spawn.x&&y===spawn.y) continue;
    if(x===portal.x&&y===portal.y) continue;
    freeCells.push({x,y});
  }
  for(let i=freeCells.length-1;i>0;i--){ const j=rand(0,i); [freeCells[i],freeCells[j]]=[freeCells[j],freeCells[i]]; }
  let idx=0;
  const nextCell=()=>freeCells[idx++]||{x:spawn.x,y:spawn.y-1};

  const instDrops=['drop:inst_equip0','drop:inst_gold','drop:inst_potion','drop:inst_equip1','drop:inst_chest','drop:inst_equip2','drop:inst_gold','drop:inst_equip3','drop:inst_diamond','drop:inst_color'];
  const isInst=instIdx!=null;
  const theme=themeOf(srcFloor);
  // 只用本区域主题的 20 只怪名，避免洞窟里出现别的区域怪物
  const themePool=DB.monsters.skins.normal.slice(theme*20,theme*20+20);
  const floorDef=DB.floors.floors[String(clamp(srcFloor,1,100))]||{entities:[]};
  const floorMon=floorDef.entities.filter(e=>e.kind==='monster'&&(e.tier||0)===0);
  // 数值基准取「同层普通怪」，洞窟只小幅上调，保证对应楼层玩家打得动
  const refStats=floorMon.length?monsterStatsFromEntity(floorMon[0],{ignoreContract:true}):null;
  const base=refStats||{hp:400,atkMin:20,atkMax:26,defMin:4,defMax:7,spd:6,crit:0,luk:0};
  const factor=isInst?1.25:1.12;
  // P4：试炼洞窟固定 9 只小怪（落在 6~10 区间），保证期望收益稳定
  const monCount=trial?9:(isInst?6:clamp(3+Math.round(level*0.6),4,9));
  for(let i=0;i<monCount;i++){
    const skin=pick(themePool.length?themePool:DB.monsters.skins.normal);
    const m=0.9+Math.random()*0.25;
    const stats={
      hp:Math.round(base.hp*m*factor),
      atkMin:Math.round(base.atkMin*m*factor),
      atkMax:Math.round(base.atkMax*m*factor),
      defMin:Math.round(base.defMin*m),defMax:Math.round(base.defMax*m),
      spd:base.spd,crit:base.crit,luk:base.luk
    };
    const c=nextCell();
    const ent={uid:uid++,kind:'monster',x:c.x,y:c.y,rewardFloor:srcFloor,mon:{
      name:skin.name,sprite:skin.sprite,tier:0,level:Math.max(1,Math.round(srcFloor*0.9)),
      stats,gold:Math.round((10+srcFloor*3.4)*(isInst?1.2:1)),drop:isInst?instDrops[instIdx]:'drop:dungeon',
      diamondChance:isInst?0:8,diamondMin:1,diamondMax:1,equipChance:isInst?0:30,theme:theme
    }};
    if(isMercyFloor(srcFloor)) mercyMon(ent);
    entities.push(ent);
  }
  // BOSS：优先复用本层区域 BOSS 的数值基准
  const bossEnt=floorDef.entities.find(e=>e.kind==='monster'&&(e.tier||0)>=2);
  const bossBase=bossEnt?monsterStatsFromEntity(bossEnt,{ignoreContract:true}):{
    hp:Math.round(base.hp*3.2),atkMin:Math.round(base.atkMin*1.35),atkMax:Math.round(base.atkMax*1.35),
    defMin:Math.round(base.defMin*1.3),defMax:Math.round(base.defMax*1.3),spd:base.spd,crit:base.crit,luk:base.luk
  };
  const big=pick(DB.monsters.skins.big);
  const bossStats={
    hp:Math.round(bossBase.hp*(isInst?1.5:1.25)),
    atkMin:Math.round(bossBase.atkMin*(isInst?1.12:1.05)),
    atkMax:Math.round(bossBase.atkMax*(isInst?1.12:1.05)),
    defMin:Math.round(bossBase.defMin*(isInst?1.1:1.05)),defMax:Math.round(bossBase.defMax*(isInst?1.1:1.05)),
    spd:bossBase.spd,crit:bossBase.crit,luk:bossBase.luk
  };
  const bc=nextCell();
  const bossEntObj={uid:uid++,kind:'monster',x:bc.x,y:bc.y,rewardFloor:srcFloor,mon:{
    name:big.name,sprite:big.sprite,tier:2,bossLabel:isInst?'副本 BOSS':'洞窟 BOSS',
    level:Math.round(srcFloor*1.2),stats:bossStats,gold:Math.round((10+srcFloor*3.4)*3.2),
    drop:isInst?instDrops[instIdx]:'drop:cave_boss',diamondChance:100,diamondMin:2,diamondMax:6,equipChance:100,theme:theme
  },boss:true};
  if(isMercyFloor(srcFloor)) mercyMon(bossEntObj);
  entities.push(bossEntObj);
  // 物资：普通洞窟/试炼洞窟的物资堆由 2~4 调整为 1~3
  const piles=isInst?rand(3,5):rand(1,3);
  for(let i=0;i<piles;i++){
    const c=nextCell();
    if(isInst){
      if(instIdx===1||instIdx===6){
        // P19-01 / p26：金币型副本按「净收益 ≤ 卷轴价 ×1.3」配置物资堆；
        // 18 层（贪念囚笼，卷轴 800）单堆区间由 [150,355] 下调至 [135,315]
        const lo=instIdx===1?[135,315]:[2900,4560];
        entities.push({uid:uid++,kind:'gold',x:c.x,y:c.y,count:5*Math.round(rand(lo[0],lo[1])/5)});
      }else if(instIdx===2){
        entities.push({uid:uid++,kind:'potion',x:c.x,y:c.y,itemId:rand(1,2),count:1});
      }else if(instIdx===4){
        entities.push({uid:uid++,kind:'chest',x:c.x,y:c.y,itemId:clamp(srcFloor,1,100),count:1});
      }else if(instIdx===8){
        entities.push({uid:uid++,kind:'diamond',x:c.x,y:c.y,count:rand(1,2)});
      }else{
        const rar=[0,0,1,1,2,2,3,3,4,5][instIdx];
        entities.push({uid:uid++,kind:'equip',x:c.x,y:c.y,tplId:randomEquipOfRarity(rar)});
      }
    }else{
      const r=Math.random();
      if(r<0.34) entities.push({uid:uid++,kind:'equip',x:c.x,y:c.y,tplId:randomEquipForFloor(srcFloor,1)});
      else if(r<0.62) entities.push({uid:uid++,kind:'gold',x:c.x,y:c.y,count:Math.round(12+srcFloor*3)});
      else if(r<0.82) entities.push({uid:uid++,kind:'potion',x:c.x,y:c.y,itemId:clamp(rndInt(0,2),0,5),count:1});
      else entities.push({uid:uid++,kind:'chest',x:c.x,y:c.y,itemId:clamp(srcFloor,1,100),count:1});
    }
  }
  return {
    key,floor:srcFloor,cols,rows,cells,entities,doors:{},stairUp:null,stairDown:null,
    name:trial?'试炼洞窟':(isInst?INST_DUNGEONS[instIdx].name:('洞窟 Lv.'+level)),
    wallMat:layout&&layout.wallMat?layout.wallMat:'graystone',
    groundMat:layout&&layout.groundMat!=null?layout.groundMat:2,
    groundVar:layout&&layout.groundVar?layout.groundVar:1,
    theme:themeOf(srcFloor),isDungeon:true,portal,spawn,trial:!!trial,
    instIdx:instIdx!=null?instIdx:null,caveLevel:level
  };
}

/* 进入地图 */
MapScreen.open = function(opts){
  opts=opts||{};
  // 切层 / 回地图：清空战斗 Buff，避免跨层或跨场残留
  if(typeof BuffEngine!=='undefined'&&typeof BattleScreen!=='undefined'&&!BattleScreen.active){
    if(BattleScreen.hbuff) BuffEngine.clear(BattleScreen.hbuff);
    if(BattleScreen.mbuff) BuffEngine.clear(BattleScreen.mbuff);
  }
  // 层契：按层记录，换层/进副本即失效；重建地图前先同步修正器
  if(typeof Sys!=='undefined') Sys.onFloorEnter();
  const rebuild=()=>{
    if(typeof MP!=='undefined'&&MP.active&&MP.layout){
      // 联机层：布局完全由服务端下发，客户端不再本地建图
      const f=MP.buildFD(MP.layout);
      MapScreen.fd=f;
      MapScreen.dungeon=null;
      MapScreen.mapKey='mp';
      MapScreen.floorNum=f.floor;
      const me=MP.selfPos||{x:1,y:1};
      MapScreen.px=me.x; MapScreen.py=me.y;
      MapScreen.hx=(me.x+0.5)*TILE; MapScreen.hy=(me.y+0.5)*TILE;
    }else if(S.inDungeon){
      const d=S.inDungeon;
      const f=makeCave(d.level,d.srcFloor,d.seed,d.instIdx,d.wave||0,!!d.trial);
      MapScreen.dungeon=d;
      MapScreen.fd=f;
      MapScreen.mapKey=f.key;
      MapScreen.floorNum=d.srcFloor;
      S.px=f.spawn.x; S.py=f.spawn.y;
    }else{
      const f=buildFloorRuntime(S.floor);
      MapScreen.fd=f;
      MapScreen.dungeon=null;
      MapScreen.mapKey=String(S.floor);
      MapScreen.floorNum=S.floor;
    }
    MapScreen.entities=MapScreen.fd.entities.slice();
    MapScreen.doors=MapScreen.fd.doors||{};
    const mpMode=typeof MP!=='undefined'&&MP.active&&MapScreen.fd.mp;
    if(!mpMode&&(S.px<0||S.py<0||!walkable(S.px,S.py))){
      const sp=MapScreen.entities.find(e=>e.kind==='spawn'&&walkable(e.x,e.y));
      const su=MapScreen.fd.stairUp, sd=MapScreen.fd.stairDown;
      let p=null;
      if(opts.entry==='up'&&sd) p={x:sd.x,y:sd.y};
      else if(opts.entry==='down'&&su) p={x:su.x,y:su.y};
      else if(sp&&!MapScreen.fd.isDungeon) p={x:sp.x,y:sp.y};
      else if(su) p={x:su.x,y:su.y};
      else if(sd) p={x:sd.x,y:sd.y};
      else p=anyFloorCell();
      S.px=p.x; S.py=p.y;
    }
    if(!mpMode){
      MapScreen.px=S.px; MapScreen.py=S.py;
      MapScreen.hx=(S.px+0.5)*TILE; MapScreen.hy=(S.py+0.5)*TILE;
    }
    MapScreen.torches=findTorches();
    MapScreen.decor=findDecor();
    MapScreen.mobile=(window.innerWidth||1080)<900;
    MapScreen.particles=[];
    MapScreen.floats=[];
    MapScreen.queue=[]; MapScreen.walking=false; MapScreen.onArrive=null;
    MapScreen.threatWarned=false;
    MapScreen.attackT=0; MapScreen.walkPhase=0; MapScreen.soloFx=null; MapScreen.pendingFight=false;
    MapScreen.autoMode=S.autoMode||'steady';
  };
  rebuild();
  if(!MapScreen.running){
    MapScreen.running=true;
    MapScreen.last=performance.now();
    requestAnimationFrame(mapLoop);
  }
  buildMapDOM();
  Audio2.start();
  const mpOn=typeof MP!=='undefined'&&MP.active;
  Audio2.setMood(mpOn?'tower':MapScreen.dungeon?'tower':(S.floor>=100?'boss':'region'+themeOf(S.floor)));
  if(!mpOn) save();
  if(!opts.silent&&!mpOn){
    showFloorIntro();
  }
  guideRender();
  updateHUD();
  if(!mpOn&&!MapScreen.fd.isDungeon) trialGiftIfNeeded();
  if(typeof Hooks!=='undefined'&&!opts.keepEnter) Hooks.emit('floor:enter',{floor:mpOn?MapScreen.floorNum:S.floor,dungeon:!!MapScreen.fd.isDungeon});
  // 手动进层才弹层契；自动探索静默使用当前契约，不打断；联机层不弹
  if(!mpOn&&!opts.silent&&!MapScreen.fd.isDungeon&&!MapScreen.auto&&!(S.floor===1&&S.guideStep<3)){
    const fNow=S.floor;
    setTimeout(()=>{
      if(MapScreen.running&&!S.inDungeon&&S.floor===fNow&&!MapScreen.auto&&typeof Sys!=='undefined') Sys.showContractDialog();
    },620);
  }
};
/* ---------- 新手引导（第 1 层三步气泡） ---------- */
const GUIDE_TEXT=[
  '点一下地面，你会自己寻路走过去',
  '点击冒红光的魔物，进入实时战斗',
  '清光本层魔物，石阶显现，踩上去继续向上'
];
function guideRender(){
  if(typeof MP!=='undefined'&&MP.active) return;
  if(!MapScreen.root||!MapScreen.fd) return;
  let box=MapScreen.root.querySelector('#guideBox');
  const step=S.guideStep||0;
  const show=!MapScreen.fd.isDungeon && S.floor===1 && step<3;
  if(!show){ if(box) box.remove(); return; }
  if(!box){
    box=document.createElement('div');
    box.id='guideBox';
    box.className='guide-box';
    box.innerHTML='<div class="guide-step" id="guideStep"></div>'+
      '<div class="guide-txt" id="guideTxt"></div>'+
      '<div class="guide-arrow">▼</div>'+
      '<button class="guide-skip" id="guideSkip">跳过引导</button>';
    MapScreen.root.appendChild(box);
    box.querySelector('#guideSkip').onclick=(e)=>{
      e.stopPropagation(); Audio2.click();
      S.guideStep=3; save(); guideRender();
    };
  }
  box.querySelector('#guideStep').textContent='引 导 · '+(step+1)+' / 3';
  box.querySelector('#guideTxt').textContent=GUIDE_TEXT[step]||'';
}
function guideAdvance(step){
  if((S.guideStep||0)>step) return;
  S.guideStep=step+1; save();
  guideRender();
  if(S.guideStep>=3) setTimeout(()=>toast('引导结束 · 塔在等你','#e8c890'),260);
}
MapScreen.close=function(){
  MapScreen.running=false;
  if(MapScreen.raf) cancelAnimationFrame(MapScreen.raf);
  MapScreen.raf=0;
  if(MapScreen.root) hideLayer(MapScreen.root);
  MapScreen.root=null;
  const c=document.getElementById('world');
  c.getContext('2d').clearRect(0,0,1080,1920);
};
function adjacentFree(x,y){
  for(const [dx,dy] of [[0,1],[1,0],[-1,0],[0,-1]]){
    const nx=x+dx,ny=y+dy;
    if(walkable(nx,ny)&&!liveEntityAt(nx,ny)) return {x:nx,y:ny};
  }
  return null;
}
function anyFloorCell(){
  for(let y=0;y<MapScreen.fd.rows;y++)for(let x=0;x<MapScreen.fd.cols;x++){
    if(walkable(x,y)&&!liveEntityAt(x,y)) return {x,y};
  }
  return {x:1,y:1};
}
function findTorches(){
  const f=MapScreen.fd,out=[];
  for(let y=0;y<f.rows;y++)for(let x=0;x<f.cols;x++){
    if(f.cells[y*f.cols+x]!==CELL.WALL) continue;
    if(y+1<f.rows && f.cells[(y+1)*f.cols+x]===CELL.FLOOR && hashXY(x,y,17)>0.8){
      out.push({x,y});
    }
  }
  return out.slice(0,26);
}
function findDecor(){
  const f=MapScreen.fd,out=[];
  const theme=f.theme!=null?f.theme:themeOf(MapScreen.floorNum||S.floor);
  // 每个区域挑一组更贴合主题的装饰（0碎石 1骨头 2蘑菇 3苔藓 4烛台 5符文石 6晶簇 7锁链 8余烬 9骨堆）
  const pools=[
    [0,0,3,4,5],[3,2,3,7],[0,0,2,5,3],[5,4,6,6,7],[0,4,7,7,8],
    [1,1,9,4,9],[0,7,8,8,6],[3,2,3,7,7],[6,6,0,4,8],[5,5,6,1,7]
  ];
  const pool=pools[theme]||pools[0];
  for(let y=0;y<f.rows;y++)for(let x=0;x<f.cols;x++){
    if(f.cells[y*f.cols+x]!==CELL.FLOOR) continue;
    const h=hashXY(x,y,91);
    if(h>0.87) out.push({x,y,type:pool[Math.floor(hashXY(x,y,53)*pool.length)]});
  }
  return out;
}

/* ---------- HUD ---------- */
function buildMapDOM(){
  if(MapScreen.root) hideLayer(MapScreen.root);
  const root=document.createElement('div');
  root.className='screen map-screen show';
  const isDungeon=!!MapScreen.fd.isDungeon;
  const title=isDungeon?(isDungeon&&MapScreen.fd.instIdx!=null?INST_DUNGEONS[MapScreen.fd.instIdx].name:'洞窟 Lv.'+MapScreen.fd.caveLevel):(MapScreen.fd.name||('第 '+S.floor+' 层'));
  const theme=themeName(MapScreen.floorNum)+' · '+THEME_EN[themeOf(MapScreen.floorNum)];
  root.innerHTML =
    '<div class="map-top">'+
      '<div class="floor-tag"><div class="fn">'+title+'</div><div class="ft">'+theme+'</div></div>'+
      '<div class="map-tools">'+
        '<div class="iconbtn" data-act="bag">包</div>'+
        '<div class="iconbtn" data-act="shop">商</div>'+
        '<div class="iconbtn" data-act="set">设</div>'+
      '</div>'+
    '</div>'+
    '<div class="map-bottom"><div class="hud-panel">'+
      '<div class="hud-toprow"><div class="hp-wrap">'+
        '<div class="hp-label"><span>生命</span><span id="hpTxt"></span></div>'+
        '<div class="hp-bar"><i id="hpFill"></i></div>'+
      '</div></div>'+
      '<div class="hud-stats" id="hudStats"></div>'+
      '<div class="hud-actions">'+
        '<button class="btn sm" data-act="auto" id="autoBtn">自动探索</button>'+
        (isDungeon?'<button class="btn sm red" data-act="leave">离开洞窟</button>':'<button class="btn sm" data-act="floors">楼层传送</button>')+
      '</div>'+
    '</div></div>';
  document.getElementById('ui').appendChild(root);
  MapScreen.root=root;
  MapScreen.hudCache=null;
  root.addEventListener('click',e=>{
    const b=e.target.closest('[data-act]');
    if(!b) return;
    Audio2.click();
    const a=b.dataset.act;
    if(a==='bag') Screens.bag();
    else if(a==='shop') Screens.shop();
    else if(a==='set') Screens.settings();
    else if(a==='floors'){ if(typeof MP!=='undefined'&&MP.active&&MP.mode==='hall') MP.openFloorSwitch(); else Screens.floorSelect(); }
    else if(a==='leave'){ if(typeof MP!=='undefined'&&MP.active){ MP.askExitCave(); } else leaveDungeon(); }
    else if(a==='auto'){ if(typeof MP!=='undefined'&&MP.active){ toast('联机共享楼层不可自动探索','#e0aa3c'); return; } autoDialog(); }
  });
  // 点击地图：整屏兜底绑定（#world 被 #ui 覆盖，直接绑 canvas 收不到事件）
  root.addEventListener('pointerdown',e=>{
    if(e.target.closest('[data-act],.hud-panel,.map-top,.map-bottom,#guideBox,.mp-hud')) return;
    onWorldTap(e);
  });
  window.HUDRefresh=updateHUD;
  updateHUD();
}
function updateHUD(){
  if(!MapScreen.root) return;
  const st=playerStats();
  const hp=hpNow();
  const cache=MapScreen.hudCache||(MapScreen.hudCache={});
  const fill=MapScreen.root.querySelector('#hpFill');
  const txt=MapScreen.root.querySelector('#hpTxt');
  const w=clamp(hp/st.hpMax*100,0,100)+'%';
  if(fill && fill.style.width!==w){ fill.style.width=w; }
  const hpText=fmt(hp)+' / '+fmt(st.hpMax);
  if(txt && txt.textContent!==hpText){ txt.textContent=hpText; }
  const stats=MapScreen.root.querySelector('#hudStats');
  if(stats){
    /* p92：10Hz 快照不再无条件重建 HUD；只有展示值真正变化时才写 DOM */
    const html=
      chip('金',fmt(S.gold),'#f0c070')+
      chip('钻',String(S.diamond),'#7fe8ff')+
      chip('攻',fmt(st.atkMin)+'~'+fmt(st.atkMax),'#ffb08a')+
      chip('防',fmt(st.defMin)+'~'+fmt(st.defMax),'#a8c8ff')+
      chip('钥',String(S.bag.filter(b=>b.kind==='key').reduce((a,b)=>a+b.count,0)),'#e8e0c8')+
      chip('石',countTablets()+'/10',countTablets()>=10?'#ffd06a':'#c8b89a')+
      (typeof Sys!=='undefined'?Sys.contractHud():'');
    if(cache.statsHtml!==html){ stats.innerHTML=html; cache.statsHtml=html; }
  }
  const ab=MapScreen.root.querySelector('#autoBtn');
  if(ab){
    const on=!!MapScreen.auto;
    if(ab.classList.contains('auto-on')!==on) ab.classList.toggle('auto-on',on);
    const md=AUTO_MODES[MapScreen.autoMode||S.autoMode||'steady'];
    const label=on?('自动中 · '+md.name.replace(/\s/g,'')):('自动探索 · '+md.name.replace(/\s/g,''));
    if(ab.textContent!==label) ab.textContent=label;
  }
}
function chip(k,v,color){
  return '<div class="chip"><span style="color:'+color+'">'+k+'</span><b>'+v+'</b></div>';
}
function showFloorIntro(){
  if(!MapScreen.root) return;
  const isD=!!MapScreen.fd.isDungeon;
  const div=document.createElement('div');
  div.className='map-intro';
  div.style.cssText='position:absolute;left:0;right:0;top:44%;text-align:center;pointer-events:none;z-index:9;transition:opacity .6s,transform .6s;opacity:0;transform:scale(1.3)';
  div.innerHTML='<div style="font-size:88px;letter-spacing:.18em" class="gold-text">'+(isD?MapScreen.fd.name:(MapScreen.fd.name||('第 '+S.floor+' 层')))+'</div>'+
    '<div style="font-size:26px;color:#b69c78;letter-spacing:.3em;margin-top:16px">'+(isD?(MapScreen.fd.instIdx!=null?'囚笼 · 恶念':'精英洞窟 · 危机四伏'):(themeName(MapScreen.floorNum)+' · 第 '+MapScreen.floorNum+' 层'))+'</div>';
  MapScreen.root.appendChild(div);
  requestAnimationFrame(()=>{ div.style.opacity='1'; div.style.transform='scale(1)'; });
  setTimeout(()=>{ div.style.opacity='0'; div.style.transform='translateY(-30px)'; setTimeout(()=>div.remove(),700); },1500);
}

/* ---------- 渲染 ---------- */
function mapLoop(ts){
  if(!MapScreen.running) return;
  const dt=Math.min(0.05,(ts-MapScreen.last)/1000||0.016);
  MapScreen.last=ts;
  MapScreen.t+=dt;
  // p46：单人排行榜「用时」= 单人模式累计在线时长，联机楼层不计入
  if(!(typeof MP!=='undefined'&&MP.active)&&S.started){
    S.playSeconds=(S.playSeconds||0)+dt;
    MapScreen.ptAcc=(MapScreen.ptAcc||0)+dt;
    if(MapScreen.ptAcc>=15){ MapScreen.ptAcc=0; save(); }
  }
  if(MapScreen.attackT>0) MapScreen.attackT=Math.max(0,MapScreen.attackT-dt);
  if(MapScreen.soloFx){
    MapScreen.soloFx.t+=dt;
    if(MapScreen.soloFx.t>=MapScreen.soloFx.dur) MapScreen.soloFx=null;
  }
  updateWalk(dt);
  if(typeof MP!=='undefined'&&MP.active) MP.update(dt);
  updateAuto(dt);
  updateParticles(dt);
  renderMap(dt);
  MapScreen.raf=requestAnimationFrame(mapLoop);
}
function updateWalk(dt){
  if(!MapScreen.walking||!MapScreen.queue.length) return;
  const step=MapScreen.queue[0];
  // 联机：每一步都先向服务端发送单步意图，由服务端校验后广播
  if(typeof MP!=='undefined'&&MP.active&&step._mp!==true){
    step._mp=true;
    Net.send({t:'step',x:step.x,y:step.y});
  }
  const tx=(step.x+0.5)*TILE, ty=(step.y+0.5)*TILE;
  const dx=tx-MapScreen.hx, dy=ty-MapScreen.hy;
  const dist=Math.hypot(dx,dy);
  // p48：联机移动与 AI 同速，单机保持原来的跟手速度
  // p56：联机玩家 0.9 秒/格；p57：再提速一倍到 0.45 秒/格（AI 0.42 秒/格）
  const speed=(typeof MP!=='undefined'&&MP.active)?(TILE/0.45):680;
  if(dist<=speed*dt+1){
    MapScreen.hx=tx; MapScreen.hy=ty;
    MapScreen.px=step.x; MapScreen.py=step.y; S.px=step.x; S.py=step.y;
    MapScreen.queue.shift();
    if(!MapScreen.queue.length){
      MapScreen.walking=false;
      const cb=MapScreen.onArrive; MapScreen.onArrive=null;
      if(cb) cb();
    }
  }else{
    MapScreen.hx+=dx/dist*speed*dt;
    MapScreen.hy+=dy/dist*speed*dt;
    if(Math.abs(dx)>Math.abs(dy)) MapScreen.dir=dx>0?'right':'left';
    else MapScreen.dir=dy>0?'down':'up';
    // 步伐相位由实际位移驱动：停止即停步，不出现原地滑步
    const prev=MapScreen.walkPhase;
    MapScreen.walkPhase=(MapScreen.walkPhase+dt*2.35)%1;
    if(MapScreen.walkPhase<prev){
      addParticle(MapScreen.hx+(Math.random()-0.5)*12,MapScreen.hy+36,
        {vx:(Math.random()-0.5)*10,vy:-8,life:0.34,size:2.2,color:'rgba(205,180,145,.42)'});
    }
    if(Math.random()<0.18) addParticle(MapScreen.hx+(Math.random()-0.5)*30,MapScreen.hy+40,{vx:0,vy:-8,life:0.4,size:2.5,color:'rgba(210,180,140,.5)'});
  }
}
/* 地图攻击表现：主角侧的一个短促前摇/挥击，联机与单机共用；时长按角色节奏 */
function mapPlayAttack(dir){
  MapScreen.attackDur=Math.max(0.28,Art.heroFxDur(S.hero)*0.9);
  MapScreen.attackT=MapScreen.attackDur;
  MapScreen.attackDir=dir||MapScreen.dir;
  MapScreen.dir=MapScreen.attackDir;
}
function mapSoloFx(ent){
  const dur=Art.heroFxDur(S.hero);
  MapScreen.soloFx={hero:S.hero,x:ent.x*TILE+60,y:ent.y*TILE+54,size:118,crit:false,t:0,dur:dur};
}
/* p56：地形预烘焙。地块/墙脚阴影/环境光遮蔽都是静态的，
   按「本层地图 + 当前缩放」烘焙到离屏画布，每帧只 drawImage 一次。
   headless 主题层从 23.6fps 提升的关键：避免每帧数百次 drawImage + 渐变创建。 */
let terrainCache=null;
function terrainLayer(f,view,ts){
  if(terrainCache&&terrainCache.f===f&&Math.abs(terrainCache.z-view.z)<0.001) return terrainCache.canvas;
  const c=document.createElement('canvas');
  c.width=Math.max(1,Math.ceil(view.mapW*view.z));
  c.height=Math.max(1,Math.ceil(view.mapH*view.z));
  const x=c.getContext('2d');
  x.save();
  x.scale(view.z,view.z);
  const aoSide=[], aoTop=[];
  for(let y=0;y<f.rows;y++)for(let xx=0;xx<f.cols;xx++){
    const cell=f.cells[y*f.cols+xx];
    const px=xx*TILE, py=y*TILE;
    if(cell===CELL.WALL){
      Art.drawTile(x,'wall',px,py,TILE,{mat:f.isDungeon?f.wallMat:ts.wall,v:Math.floor(hashXY(xx,y,3)*4)});
    }else if(cell===CELL.WATER){
      Art.drawTile(x,'water',px,py,TILE,{});
    }else{
      Art.drawTile(x,'floor',px,py,TILE,{gi:f.isDungeon?f.groundMat:ts.ground,v:Math.floor(hashXY(xx,y,5)*6)});
      if(cell===CELL.DOOR){
        x.fillStyle='rgba(0,0,0,.55)'; x.fillRect(px+12,py+4,TILE-24,TILE-8);
      }
      if(cell===CELL.LOCK){
        x.fillStyle='rgba(0,0,0,.55)'; x.fillRect(px,py,TILE,TILE);
      }
    }
    if(cell===CELL.WALL && y+1<f.rows && f.cells[(y+1)*f.cols+xx]!==CELL.WALL){
      const g=x.createLinearGradient(0,py+TILE,0,py+TILE+26);
      g.addColorStop(0,'rgba(0,0,0,.42)'); g.addColorStop(1,'rgba(0,0,0,0)');
      x.fillStyle=g; x.fillRect(px,py+TILE,TILE,26);
    }
    if(cell===CELL.WALL && y>0 && f.cells[(y-1)*f.cols+xx]!==CELL.WALL){
      x.fillStyle='rgba(255,220,170,.07)'; x.fillRect(px,py,TILE,4);
    }
    if(cell!==CELL.WALL){
      if(xx>0 && f.cells[y*f.cols+xx-1]===CELL.WALL) aoSide.push([px,py,6,TILE]);
      if(xx+1<f.cols && f.cells[y*f.cols+xx+1]===CELL.WALL) aoSide.push([px+TILE-6,py,6,TILE]);
      if(y>0 && f.cells[(y-1)*f.cols+xx]===CELL.WALL) aoTop.push([px,py,TILE,5]);
    }
  }
  if(aoSide.length){
    x.fillStyle='rgba(0,0,0,.15)';
    x.beginPath();
    for(const r of aoSide) x.rect(r[0],r[1],r[2],r[3]);
    x.fill();
  }
  if(aoTop.length){
    x.fillStyle='rgba(0,0,0,.12)';
    x.beginPath();
    for(const r of aoTop) x.rect(r[0],r[1],r[2],r[3]);
    x.fill();
  }
  /* p56：区域色温叠加也属于静态层，直接烘进地形，省掉每帧一次全屏渐变 */
  x.save();
  x.globalCompositeOperation='lighter';
  const grade=x.createLinearGradient(0,0,0,view.mapH);
  grade.addColorStop(0,'rgba('+ts.glow+',0.055)');
  grade.addColorStop(.55,'rgba('+ts.glow+',0.03)');
  grade.addColorStop(1,'rgba('+ts.glow+',0.05)');
  x.fillStyle=grade; x.fillRect(0,0,view.mapW,view.mapH);
  x.restore();
  x.restore();
  terrainCache={f:f,z:view.z,canvas:c};
  return c;
}
/* p56：背景与地图外环境光按主题烘焙，每帧只 blit 一次 */
let backdropCache=null;
function backdropLayer(ts){
  const key=ts.glow+'|'+ts.glowA;
  if(backdropCache&&backdropCache.key===key) return backdropCache.c;
  const c=document.createElement('canvas');
  c.width=1080; c.height=1920;
  const x=c.getContext('2d');
  const bg=x.createLinearGradient(0,0,0,1920);
  bg.addColorStop(0,'#070504'); bg.addColorStop(.5,'#0d0907'); bg.addColorStop(1,'#050303');
  x.fillStyle=bg; x.fillRect(0,0,1080,1920);
  const amb=x.createRadialGradient(540,780,60,540,780,760);
  amb.addColorStop(0,'rgba('+ts.glow+','+ts.glowA+')'); amb.addColorStop(1,'rgba('+ts.glow+',0)');
  x.fillStyle=amb; x.fillRect(0,0,1080,1920);
  backdropCache={key:key,c:c};
  return c;
}
function renderMap(dt){
  const c=document.getElementById('world');
  if(!c) return;
  const ctx=c.getContext('2d');
  const f=MapScreen.fd;
  const view=mapView();
  const wob=MapScreen.shake>0?MapScreen.shake:0;
  ctx.save();
  ctx.clearRect(0,0,1080,1920);
  // 背景 + 地图外环境光（p56：按主题预烘焙，每帧一次 drawImage）
  const ts=themeStyle(MapScreen.floorNum);
  ctx.drawImage(backdropLayer(ts),0,0);
  /* p68：竞技场整体氛围光（暖色沙场 + 四周压暗） */
  if(f.arena){
    const bg=ctx.createLinearGradient(0,0,0,1920);
    bg.addColorStop(0,'rgba(58,30,14,.55)');
    bg.addColorStop(.45,'rgba(120,74,30,.22)');
    bg.addColorStop(1,'rgba(28,14,8,.65)');
    ctx.fillStyle=bg; ctx.fillRect(0,0,1080,1920);
    const rg=ctx.createRadialGradient(540,760,120,540,900,980);
    rg.addColorStop(0,'rgba(255,196,110,.20)');
    rg.addColorStop(.55,'rgba(255,150,60,.08)');
    rg.addColorStop(1,'rgba(0,0,0,0)');
    ctx.fillStyle=rg; ctx.fillRect(0,0,1080,1920);
  }
  ctx.translate(view.ox+(Math.random()-0.5)*wob, view.oy+(Math.random()-0.5)*wob);
  /* p56：地形整层一次 drawImage（预烘焙在设备像素），之后再用地图坐标绘制动态层 */
  ctx.drawImage(terrainLayer(f,view,ts),0,0);
  ctx.scale(view.z,view.z);
  /* p76：迷雾焦点跟随主角屏幕坐标，避免固定中心与出生点错位 */
  if (typeof MP!=='undefined' && MP.home) {
    const fog=document.querySelector('.hs-fow');
    if (fog) {
      const key=(MapScreen.hx/48|0)+','+(MapScreen.hy/48|0);
      if (fog.dataset.fx!==key) {
        fog.dataset.fx=key;
        const sx=view.ox+MapScreen.hx*view.z;
        const sy=view.oy+MapScreen.hy*view.z;
        fog.style.setProperty('--fx',sx.toFixed(0)+'px');
        fog.style.setProperty('--fy',sy.toFixed(0)+'px');
      }
    }
  }
  if(MapScreen.shake>0) MapScreen.shake=Math.max(0,MapScreen.shake-dt*22);

  /* p68：竞技场场景层（看台/火把/旗帜/沙地/入场门）画在地形之上、实体之下 */
  if(f.arena) drawArenaScene(ctx,f);
  const left=-view.ox/view.z, top=-view.oy/view.z;
  const x0=Math.max(0,Math.floor(left/TILE)-1), x1=Math.min(f.cols,Math.ceil((left+1080/view.z)/TILE)+1);
  const y0=Math.max(0,Math.floor(top/TILE)-1), y1=Math.min(f.rows,Math.ceil((top+1920/view.z)/TILE)+1);
  // 角色随身火光：中间亮、四周暗，形成塔内火把照明的光池（移动端/低画质省略，改由火把光池承担）
  if(!MapScreen.mobile && S.quality!=='low') drawHeroLight(ctx,view);
  // 装饰
  for(const d of MapScreen.decor){
    if(d.x<x0-1||d.x>x1+1||d.y<y0-1||d.y>y1+1) continue;
    drawDecor(ctx,d.x*TILE,d.y*TILE,d);
  }
  // 火把光
  for(const tr of MapScreen.torches){
    if(tr.x<x0-2||tr.x>x1+2||tr.y<y0-2||tr.y>y1+2) continue;
    drawTorch(ctx,tr.x*TILE+TILE*0.5,tr.y*TILE+TILE*0.78);
  }
  // 楼梯（清层后才显现）
  if(f.stairUp) drawStair(ctx,f.stairUp.x*TILE,f.stairUp.y*TILE,true,f.isDungeon||liveMonsters().length===0);
  if(f.stairDown) drawStair(ctx,f.stairDown.x*TILE,f.stairDown.y*TILE,false,true);
  if(f.isDungeon&&f.portal) drawPortal(ctx,f.portal.x*TILE,f.portal.y*TILE);
  // 锁（100层）
  if(!f.isDungeon && S.floor===100){
    for(let y=0;y<f.rows;y++)for(let x=0;x<f.cols;x++){
      if(f.cells[y*f.cols+x]===CELL.LOCK) drawLock(ctx,x*TILE,y*TILE);
    }
  }
  // 门
  for(const k in MapScreen.doors){
    const d=MapScreen.doors[k];
    if(d.x<x0-1||d.x>x1+1||d.y<y0-1||d.y>y1+1) continue;
    drawCaveDoor(ctx,d.x*TILE,d.y*TILE,d.level);
  }
  // 实体 + 角色按 y 排序
  const list=[];
  for(const e of MapScreen.entities){
    if(isGone(e)) continue;
    if(e.x<x0-1||e.x>x1+1||e.y<y0-1||e.y>y1+1) continue;
    list.push(e);
  }
  list.sort((a,b)=>a.y-b.y);
  let heroDrawn=false;
  for(const e of list){
    if(!heroDrawn && e.y>=MapScreen.py){ drawHero(); heroDrawn=true; }
    drawEntity(ctx,e);
  }
  if(!heroDrawn) drawHero();
  if(typeof MP!=='undefined'&&MP.active){ MP.drawPeers(ctx); MP.drawBubbles(ctx); MP.drawFx(ctx); }
  // 单机首击：地图上的角色攻击特效（随后进入战斗画面）
  if(MapScreen.soloFx){
    const f=MapScreen.soloFx;
    Art.heroFx(ctx,f.hero,f.x,f.y,f.size,clamp(f.t/f.dur,0,1),{low:MapScreen.mobile});
  }
  // 路径点
  if(MapScreen.walking&&MapScreen.queue.length){
    for(const q of MapScreen.queue){
      ctx.fillStyle='rgba(255,220,140,.45)';
      ctx.beginPath(); ctx.arc(q.x*TILE+TILE/2,q.y*TILE+TILE/2,5,0,7); ctx.fill();
    }
  }
  // 粒子
  for(const p of MapScreen.particles){
    ctx.globalAlpha=clamp(p.life/p.max,0,1);
    ctx.fillStyle=p.color;
    ctx.beginPath(); ctx.arc(p.x,p.y,p.size,0,7); ctx.fill();
  }
  ctx.globalAlpha=1;
  // 雾
  drawFog(ctx,view);
  // 飘字
  for(const fl of MapScreen.floats){
    ctx.globalAlpha=clamp(fl.life,0,1);
    ctx.font='bold '+fl.size+'px "Noto Serif CJK SC",serif';
    ctx.textAlign='center';
    ctx.lineWidth=5; ctx.strokeStyle='rgba(0,0,0,.75)';
    ctx.strokeText(fl.text,fl.x,fl.y);
    ctx.fillStyle=fl.color;
    ctx.fillText(fl.text,fl.x,fl.y);
  }
  ctx.globalAlpha=1;
  ctx.restore();
  /* p63：名牌改到屏幕空间绘制（相机偏移已应用），跟随头顶且不越出可视区 */
  if(typeof MP!=='undefined'&&MP.active&&MP.drawPeerTags) MP.drawPeerTags(ctx,view);
  // 地图边框
  drawMapFrame(ctx,view);

  function drawHero(){
    const key=Art.heroCutoutKey(S.hero);
    const hd=heroDef(S.hero);
    /* p63：自己倒地时改画倒地姿态 + 尘土光点，名字名牌同步变灰 */
    if(MapScreen.mpDown){
      const revK=MapScreen.reviveAt?Math.min(1,(Date.now()-MapScreen.reviveAt)/700):1;
      ctx.save();
      ctx.globalAlpha=0.5*revK;
      const ok=Art.drawHeroFigure(ctx,key,MapScreen.hx,MapScreen.hy+40,168,MapScreen.t,
        {dir:MapScreen.dir,state:'down',low:MapScreen.mobile});
      if(!ok) Art.drawHero(ctx,MapScreen.hx,MapScreen.hy,132,MapScreen.t,MapScreen.dir,{walk:false});
      ctx.restore();
      if(typeof P63!=='undefined'&&P63.downFx) P63.downFx(ctx,MapScreen.hx,MapScreen.hy+18,168,3.1,MapScreen.t);
      ctx.fillStyle='rgba(190,182,168,.92)';
      ctx.font='bold 19px "Noto Serif CJK SC",serif';
      ctx.textAlign='center';
      ctx.fillText('倒地',MapScreen.hx,MapScreen.hy-52);
      return;
    }
    const revK=MapScreen.reviveAt?Math.min(1,(Date.now()-MapScreen.reviveAt)/700):1;
    const attacking=MapScreen.attackT>0;
    const state=attacking?'attack':(MapScreen.walking?'walk':'idle');
    const attackK=attacking?1-MapScreen.attackT/Math.max(0.1,MapScreen.attackDur):0;
    const dir=attacking?MapScreen.attackDir:MapScreen.dir;
    // p58：脚底柔和阴影 + 角色色灵纹（替换原先的硬边圆圈）
    if(typeof P58!=='undefined'){
      const rgb=(typeof ART_HERO_FX!=='undefined'&&ART_HERO_FX[S.hero])?ART_HERO_FX[S.hero].color:'255,200,140';
      P58.shadow(ctx,MapScreen.hx,MapScreen.hy+38,42,13,0.8);
      P58.aura(ctx,MapScreen.hx,MapScreen.hy+36,32,10,rgb,MapScreen.t,{low:MapScreen.mobile});
    }else{
      ctx.save();
      ctx.globalAlpha=0.5;
      ctx.strokeStyle=hexA(hd.tone,0.62);
      ctx.lineWidth=2.5;
      ctx.beginPath(); ctx.ellipse(MapScreen.hx,MapScreen.hy+38,30,11,0,0,7); ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    ctx.globalAlpha=revK;
    const drew=Art.drawHeroFigure(ctx,key,MapScreen.hx,MapScreen.hy+40,168,MapScreen.t,
      {dir:dir,state:state,phase:MapScreen.walkPhase,attackK:attackK,seed:1,low:MapScreen.mobile,fxColor:Art.heroFxColor(S.hero)});
    if(!drew){
      // 冷启动立绘未就绪：退回矢量小人，避免角色消失
      Art.drawHero(ctx,MapScreen.hx,MapScreen.hy,132,MapScreen.t,MapScreen.dir,
        {walk:MapScreen.walking,attack:attacking});
    }
    ctx.restore();
    /* p63：复活后 700ms 渐入 + 地面光环扩散 */
    if(revK<1&&typeof P63!=='undefined'&&P63.reviveFx) P63.reviveFx(ctx,MapScreen.hx,MapScreen.hy+30,168,revK);
  }
}
/* 角色照明：以主角为中心的光池，边缘渐暗，增强塔内火把氛围 */
/* p56：光池改用预烘焙精灵 + 四周纯色填充，去掉每帧一次全屏径向渐变 */
let heroLightSpr=null;
function heroLightSprite(){
  if(heroLightSpr) return heroLightSpr;
  const c=document.createElement('canvas'); c.width=c.height=330;
  const x=c.getContext('2d');
  const g=x.createRadialGradient(165,165,32,165,165,165);
  g.addColorStop(0,'rgba(0,0,0,0)');
  g.addColorStop(0.55,'rgba(0,0,0,0.10)');
  g.addColorStop(1,'rgba(0,0,0,0.38)');
  x.fillStyle=g; x.fillRect(0,0,330,330);
  heroLightSpr=c; return c;
}
function drawHeroLight(ctx,view){
  const lx=MapScreen.hx, ly=MapScreen.hy+10, R=660;
  const yA=Math.max(0,ly-R), yB=Math.min(view.mapH,ly+R);
  ctx.fillStyle='rgba(0,0,0,0.38)';
  if(yA>0) ctx.fillRect(0,0,view.mapW,yA);
  if(yB<view.mapH) ctx.fillRect(0,yB,view.mapW,view.mapH-yB);
  if(yB>yA){
    const xA=Math.max(0,lx-R), xB=Math.min(view.mapW,lx+R);
    if(xA>0) ctx.fillRect(0,yA,xA,yB-yA);
    if(xB<view.mapW) ctx.fillRect(xB,yA,view.mapW-xB,yB-yA);
    ctx.drawImage(heroLightSprite(), lx-R, ly-R, R*2, R*2);
  }
}
/* p56：密集层标签防压盖——按格宽裁字，超出用省略号，避免相邻怪物名字/血条互相叠住 */
/* 裁字结果做缓存：measureText 在软件渲染下开销不小，密集层每帧会重复调用很多次 */
const _clipCache = new Map();
function clipLabel(ctx,text,maxW){
  text=String(text==null?'':text);
  const key=maxW+'|'+text;
  const hit=_clipCache.get(key);
  if(hit!==undefined) return hit;
  let out=text;
  if(ctx.measureText(text).width>maxW){
    let s=text;
    while(s.length>1&&ctx.measureText(s+'…').width>maxW) s=s.slice(0,-1);
    out=s+'…';
  }
  if(_clipCache.size<400) _clipCache.set(key,out);
  return out;
}
function drawEntity(ctx,e){
  const px=e.x*TILE, py=e.y*TILE;
  const t=MapScreen.t;
  if(e.kind==='monster'){
    const m=e.mon;
    const size=m.tier>=2?188:m.tier>=1?160:132;
    const dead=isMonsterDead(MapScreen.mapKey,e.uid);
    if(dead){
      // p32：联机重生倒计时，按服务器绝对时间计算，不做本地自减
      if(typeof MP!=='undefined'&&MP.active){
        const ms=MP.monHP[e.id];
        if(ms&&ms.respawnAt){
          const remain=Math.max(0,ms.respawnAt-(Date.now()+(MP.serverOffset||0)));
          const txt=remain>=60000?Math.ceil(remain/60000)+'分':Math.ceil(remain/1000)+'秒';
          ctx.save();
          ctx.font='bold 18px "Noto Serif CJK SC",serif';
          ctx.textAlign='center';
          ctx.fillStyle='rgba(8,5,4,.7)'; rrect(ctx,px+8,py+18,TILE-16,34,8); ctx.fill();
          ctx.fillStyle='#e8b03c';
          ctx.fillText('重生 '+txt,px+60,py+42);
          ctx.restore();
        }
      }
      return;
    }
    const bob=Math.sin(t*2.2+e.uid)*3;
    // 面光
    glow(ctx,px+60,py+34,size*0.6,'rgba(255,90,60,ALPHA)',m.tier>0?0.26:0.12);
    const imgKey=Art.monImageKey(m);
    const hh=m.tier>=2?size*1.16:m.tier>=1?size*1.1:size*1.02;
    const drew=Art.drawCutout(ctx,imgKey,px+60,py+104+bob,hh,t,{seed:e.uid});
    if(!drew) Art.drawMonster(ctx,px+60,py+58+bob,size,m,t,{});
    // 血条
    const st=playerStats();
    const threat=threatOf(st,m,hpNow());
    const gridDist=Math.abs(MapScreen.px-e.x)+Math.abs(MapScreen.py-e.y);
    const nearHero=gridDist<=5;
    if(m.tier>0){
      ctx.fillStyle='rgba(0,0,0,.55)'; ctx.fillRect(px+16,py+6,TILE-32,8);
      ctx.fillStyle='#d24a34'; ctx.fillRect(px+17,py+7,(TILE-34),6);
    }
    // 联机：共享血量实时显示（p56：血条与数字收进本格顶部，字号缩小防压盖）
    if(typeof MP!=='undefined'&&MP.active){
      const ms=MP.monHP[e.id];
      if(ms&&!ms.dead){
        const ratio=clamp(ms.hp/Math.max(1,ms.maxHp),0,1);
        const bw=TILE-24;
        ctx.fillStyle='rgba(6,4,3,.72)'; ctx.fillRect(px+12,py+2,bw,11);
        ctx.fillStyle=ratio>0.5?'#5fd07a':ratio>0.25?'#e8b03c':'#e04a30';
        ctx.fillRect(px+13,py+3,(bw-2)*ratio,9);
        ctx.font='bold 12px "Noto Serif CJK SC",serif';
        ctx.textAlign='center';
        ctx.fillStyle='rgba(255,240,220,.92)';
        ctx.fillText(fmt(ms.hp)+' / '+fmt(ms.maxHp),px+60,py+26);
        if(ms.lock&&ms.lockUntil>Date.now()&&ms.lock!==MP.teamKey()&&nearHero){
          ctx.font='bold 12px "Noto Serif CJK SC",serif';
          ctx.fillStyle='#ff8a6a';
          ctx.fillText(clipLabel(ctx,'⚔ 队伍锁定',TILE-6),px+60,py+42);
        }
        // p41：Claim 硬锁状态（战斗中/恢复中/排队）
        const cl=ms.claim||null;
        if(cl&&(cl.state==='in_battle'||cl.state==='claimed'||cl.state==='restoring')){
          const mine=cl.teamKey===MP.teamKey();
          if(mine||nearHero){
            ctx.font='bold 12px "Noto Serif CJK SC",serif';
            ctx.fillStyle=mine?'#ffd27a':'#ff8a6a';
            const who=mine?'你的队伍':((cl.leaderName||'其他队伍'));
            const tail=cl.state==='restoring'?' · 恢复':(' · 战'+(cl.waitCount?' · 排'+cl.waitCount:''));
            ctx.fillText(clipLabel(ctx,'⚔ '+who+tail,TILE-8),px+60,py+42);
          }
        }
      }
    }
    // 名字：p56 只显示近处与精英，字号 16 并按格宽裁字，密集层不再互相压盖
    if(nearHero||m.tier>=2){
      ctx.font='bold 16px "Noto Serif CJK SC",serif';
      ctx.textAlign='center';
      const pre=m.bossLabel||(m.tier>0?tierLabel(m.tier):'');
      const full=(pre?pre+' · ':'')+m.name;
      /* p59：区域 BOSS / 精英允许跨格并降到 14px，避免长名字被截断 */
      const wide=m.tier>=2||!!m.bossLabel;
      const cap=wide?Math.round(TILE*(m.tier>=2?1.55:1.35)):(TILE-4);
      let label=clipLabel(ctx,full,cap);
      if(wide&&label!==full){
        ctx.font='bold 14px "Noto Serif CJK SC",serif';
        label=clipLabel(ctx,full,cap);
      }
      const lw=ctx.measureText(label).width;
      const lx=clamp(px+60,lw/2+8,MapScreen.fd.cols*TILE-lw/2-8);
      ctx.fillStyle='rgba(8,5,4,.72)';
      rrect(ctx,lx-lw/2-7,py-27,lw+14,21,6); ctx.fill();
      ctx.fillStyle=threat.color; ctx.fillText(label,lx,py-12);
    }
    if(m.tier>0){
      ctx.font='13px "Noto Serif CJK SC",serif';
      ctx.fillStyle='rgba(8,5,4,.6)';
      const lv='Lv.'+m.level;
      const lw2=ctx.measureText(lv).width;
      rrect(ctx,px+60-lw2/2-6,py+98,lw2+12,17,5); ctx.fill();
      ctx.fillStyle='#e8d8b8'; ctx.fillText(lv,px+60,py+112);
    }
    return;
  }
  if(e.kind==='warden'){
    const m=e.mon;
    if(isMonsterDead(MapScreen.mapKey,e.uid)) return;
    const bob=Math.sin(t*1.7+e.uid*0.7)*2.4;
    // 地面金环：和普通魔物的红光一眼区分
    ctx.save();
    ctx.translate(px+60,py+100); ctx.scale(1,0.42);
    ctx.strokeStyle='rgba(240,196,120,.5)'; ctx.lineWidth=4;
    ctx.beginPath(); ctx.arc(0,0,36+Math.sin(t*1.6)*3,0,7); ctx.stroke();
    ctx.strokeStyle='rgba(240,196,120,.18)'; ctx.lineWidth=2;
    ctx.beginPath(); ctx.arc(0,0,48+Math.cos(t*1.2)*4,0,7); ctx.stroke();
    ctx.restore();
    glow(ctx,px+60,py+62,128,'rgba(250,200,110,ALPHA)',0.26+0.1*Math.sin(t*2));
    const drew=Art.drawCutout(ctx,Art.monImageKey(m),px+60,py+102+bob,178,t,{seed:e.uid});
    if(!drew) Art.drawMonster(ctx,px+60,py+58+bob,152,m,t,{});
    // 头顶金色菱冠
    ctx.save();
    ctx.translate(px+60,py-2+bob*0.5);
    ctx.fillStyle='rgba(255,224,160,.95)';
    ctx.beginPath(); ctx.moveTo(0,-11); ctx.lineTo(8,0); ctx.lineTo(0,11); ctx.lineTo(-8,0); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='rgba(120,72,20,.8)'; ctx.lineWidth=1.4; ctx.stroke();
    ctx.restore();
    // 名牌（p56：字号缩小 + 按格宽裁字，避免压住邻格）
    /* p59：层主名允许跨 1.6 格宽，避免「第 60 层 BOSS 名称」被格子截断；lx 已做边界 clamp */
    ctx.font='bold 17px "Noto Serif CJK SC",serif';
    ctx.textAlign='center';
    const label=clipLabel(ctx,'层主 · '+m.name,Math.round(TILE*1.6));
    const lw=ctx.measureText(label).width;
    const lx=clamp(px+60,lw/2+8,MapScreen.fd.cols*TILE-lw/2-8);
    const lg=ctx.createLinearGradient(0,py-32,0,py-6);
    lg.addColorStop(0,'rgba(54,34,14,.94)'); lg.addColorStop(1,'rgba(26,15,6,.94)');
    ctx.fillStyle=lg; rrect(ctx,lx-lw/2-9,py-32,lw+18,25,7); ctx.fill();
    ctx.strokeStyle='rgba(240,196,120,.55)'; ctx.lineWidth=1.2; ctx.stroke();
    ctx.fillStyle='#ffe1a8'; ctx.fillText(label,lx,py-14);
    ctx.font='13px "Noto Serif CJK SC",serif';
    ctx.fillStyle='rgba(220,180,120,.8)';
    ctx.fillText('可选挑战 · '+(m.party>1?'双人':'单人'),px+60,py+114);
    return;
  }
  if(e.kind==='storyNpc'||e.kind==='npc'){
    const npc=e.kind==='storyNpc'?(DB.story.npcs.find(n=>n.id===e.storyId)||{}):npcDef(e.npcType||0);
    const done=e.kind==='storyNpc'?!!S.storyDone[e.storyId]:isPicked(MapScreen.mapKey,e.uid);
    if(done&&e.kind==='npc') return;
    const col=npc.color||'#a8783c';
    drawFigure(ctx,px+60,py+72,col,e.kind==='storyNpc');
    glow(ctx,px+60,py+50,64,hexA(col,0.22),0.5);
    ctx.font='bold 20px "Noto Serif CJK SC",serif'; ctx.textAlign='center';
    ctx.lineWidth=4; ctx.strokeStyle='rgba(0,0,0,.8)';
    const nm=(npc.name||'NPC')+(e.kind==='storyNpc'&&!done?' ❗':'');
    ctx.strokeText(nm,px+60,py-8);
    ctx.fillStyle=done?'#9c8a6e':'#ffe0a0'; ctx.fillText(nm,px+60,py-8);
    return;
  }
  if(e.kind==='instDoor'){
    const def=INST_DUNGEONS[e.instIdx||0];
    const bob=Math.sin(t*2)*2;
    drawPortal(ctx,px,py,true,def?def.floor:0);
    ctx.font='bold 19px "Noto Serif CJK SC",serif'; ctx.textAlign='center';
    ctx.lineWidth=4; ctx.strokeStyle='rgba(0,0,0,.8)';
    ctx.strokeText(def?def.name:'囚笼',px+60,py+2+bob);
    ctx.fillStyle='#c58cff'; ctx.fillText(def?def.name:'囚笼',px+60,py+2+bob);
    return;
  }
  if(e.kind==='caveGate'){
    // p63：联机洞窟入口与单机洞窟门统一为石拱 + 符文 + 光柱主题
    if(typeof P63!=='undefined'&&P63.drawCaveGate){
      P63.drawCaveGate(ctx,px,py,{
        t:MapScreen.t, color:'#9fd6ff', rgb:'150,210,255',
        label:'洞窟入口', sub:'队伍同行 · 队长开门'
      });
      return;
    }
    const cx=px+60, cy=py+64;
    const pulse=0.5+Math.sin(t*2.2)*0.16;
    glow(ctx,cx,cy,72,'rgba(120,200,255,'+pulse.toFixed(2)+')',0.5);
    ctx.save();
    ctx.fillStyle='#0c0f16';
    ctx.beginPath();
    ctx.moveTo(cx-38,cy+30);
    ctx.quadraticCurveTo(cx-40,cy-44,cx,cy-44);
    ctx.quadraticCurveTo(cx+40,cy-44,cx+38,cy+30);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle='rgba(160,215,255,.75)'; ctx.lineWidth=3;
    ctx.stroke();
    const g=ctx.createRadialGradient(cx,cy-4,3,cx,cy-4,30);
    g.addColorStop(0,'rgba(210,240,255,.9)'); g.addColorStop(.45,'rgba(90,170,240,.5)'); g.addColorStop(1,'rgba(20,40,80,0)');
    ctx.fillStyle=g;
    ctx.beginPath(); ctx.ellipse(cx,cy-4,24,28,0,0,7); ctx.fill();
    ctx.restore();
    ctx.font='bold 18px "Noto Serif CJK SC",serif'; ctx.textAlign='center';
    ctx.lineWidth=4; ctx.strokeStyle='rgba(0,0,0,.8)';
    ctx.strokeText('洞窟入口',cx,py+118);
    ctx.fillStyle='#b9e4ff'; ctx.fillText('洞窟入口',cx,py+118);
    return;
  }
  if(e.kind==='door'||e.kind==='trialGate') return;
  if(e.kind==='spawn'||e.kind==='stair_up'||e.kind==='stair_down') return;
  // p70：家园机关 / 通关宝箱
  if(e.kind==='homeTrap'){
    const cx=px+60, cy=py+68;
    const pulse=0.35+Math.sin(t*2.4+e.uid)*0.12;
    glow(ctx,cx,cy,50,'rgba(220,90,60,'+pulse.toFixed(2)+')',0.5);
    ctx.save();
    ctx.strokeStyle='rgba(255,150,110,.85)'; ctx.lineWidth=3;
    ctx.beginPath(); ctx.ellipse(cx,cy,30,18,0,0,7); ctx.stroke();
    for(let i=0;i<6;i++){
      const a=i/6*Math.PI*2;
      ctx.beginPath();
      ctx.moveTo(cx+Math.cos(a)*20,cy+Math.sin(a)*11);
      ctx.lineTo(cx+Math.cos(a)*30,cy+Math.sin(a)*18-12);
      ctx.strokeStyle='rgba(255,120,90,.8)';
      ctx.stroke();
    }
    ctx.restore();
    ctx.font='bold 17px "Noto Serif CJK SC",serif'; ctx.textAlign='center';
    ctx.lineWidth=4; ctx.strokeStyle='rgba(0,0,0,.8)';
    ctx.strokeText('机关',cx,py+112); ctx.fillStyle='#ff9b6a'; ctx.fillText('机关',cx,py+112);
    return;
  }
  if(e.kind==='homeReward'){
    const cx=px+60, cy=py+62+Math.sin(t*2.2+e.uid)*3;
    const isDia=e.rewardKind==='diamond';
    const color=isDia?'#7fe8ff':'#ffd88a';
    const locked=!!(MP.monHP&&Object.values(MP.monHP).some(m=>!m.dead));
    glow(ctx,cx,cy,60,hexA(color,locked?0.16:0.42),0.55);
    ctx.save();
    if(locked) ctx.globalAlpha=.45;
    const ic=Art.iconCanvas('chest',{level:1},84);
    ctx.drawImage(ic,cx-42,cy-42,84,84);
    if(locked){
      ctx.globalAlpha=1;
      ctx.fillStyle='rgba(0,0,0,.55)';
      ctx.beginPath(); ctx.arc(cx,cy,20,0,7); ctx.fill();
      ctx.font='bold 20px serif'; ctx.fillStyle='#e8dcc0'; ctx.textAlign='center';
      ctx.fillText('锁',cx,cy+8);
    }
    ctx.restore();
    ctx.font='bold 18px "Noto Serif CJK SC",serif'; ctx.textAlign='center';
    ctx.lineWidth=4; ctx.strokeStyle='rgba(0,0,0,.8)';
    const label=(isDia?'钻石 ':'金币 ')+(isDia?e.amount:fmt(e.amount||0));
    ctx.strokeText(label,cx,py+108);
    ctx.fillStyle=locked?'#b9a888':color; ctx.fillText(label,cx,py+108);
    if(locked){
      ctx.font='bold 15px "Noto Serif CJK SC",serif';
      ctx.strokeText('清怪后可领取',cx,py+130);
      ctx.fillStyle='#b9a888'; ctx.fillText('清怪后可领取',cx,py+130);
    }
    return;
  }
  // p83：摆摊招牌（竞技场共享地图）
  if(e.kind==='stall'){
    if(typeof P83!=='undefined'&&P83.drawStall) P83.drawStall(ctx,px,py,e,t);
    return;
  }
  // 共享掉落袋：队伍保护期内其他队伍不可拾取
  if(e.kind==='mpdrop'){
    const cx=px+60, cy=py+58+Math.sin(t*2.4+e.uid)*3;
    const mine=MP.dropMine(e);
    const left=Math.max(0,Math.ceil(((e.protectUntil||0)-Date.now())/1000));
    const color=mine?'#ffd88a':'#ff8a6a';
    glow(ctx,cx,cy,56,hexA(color,0.42),0.55);
    ctx.save(); ctx.globalAlpha=.9;
    const ic=Art.iconCanvas('bag',{},76);
    ctx.drawImage(ic,cx-38,cy-38,76,76);
    ctx.restore();
    ctx.font='bold 18px "Noto Serif CJK SC",serif';
    ctx.textAlign='center';
    ctx.lineWidth=4; ctx.strokeStyle='rgba(0,0,0,.8)';
    const label='战利品'+(e.items&&e.items.length?' ×'+e.items.length:'');
    ctx.strokeText(label,cx,py+108);
    ctx.fillStyle=color; ctx.fillText(label,cx,py+108);
    if(left>0){
      ctx.font='bold 15px "Noto Serif CJK SC",serif';
      // 本队掉落标注归属；其他队伍显示保护倒计时
      const sub=mine?('队伍掉落 · 保护 '+left+'s'):('队伍保护 '+left+'s');
      ctx.strokeText(sub,cx,py+130);
      ctx.fillStyle=mine?'#ffe0a0':'#ff9b6a';
      ctx.fillText(sub,cx,py+130);
    }
    return;
  }
  // 物品
  const bob=Math.sin(t*2.6+e.uid)*4;
  const cx=px+60, cy=py+62+bob;
  let kind='bag',meta={},label='',sub='',color='#ffd88a';
  if(e.kind==='equip'){
    const tpl=eqTpl(e.tplId);
    kind='equip'; meta=equipIconMeta(tpl); label=tpl.name; color=RARITY[tpl.rarity].color;
    glow(ctx,cx,cy,52,hexA(color,0.3),0.55);
  }else if(e.kind==='potion'){
    const p=potionDef(e.itemId||0);
    kind='potion'; meta={id:e.itemId||0,color:['#e8ecf2','#5fe07a','#4aa8ff','#b46cff','#ff9b45','#ff6ad5'][e.itemId||0]};
    label=p.name; color=meta.color;
    glow(ctx,cx,cy,46,hexA(color,0.32),0.5);
  }else if(e.kind==='key'){
    kind='key'; meta={id:e.itemId||1}; label=keyLabel(e.itemId||1); color=keyColor(e.itemId||1);
    glow(ctx,cx,cy,42,hexA(color,0.3),0.45);
  }else if(e.kind==='gold'){
    kind='gold'; label='+'+fmt(e.count||0); color='#f0c070';
    glow(ctx,cx,cy,44,'rgba(255,190,90,ALPHA)',0.42);
  }else if(e.kind==='diamond'){
    kind='diamond'; label='◆'+(e.count||1); color='#7fe8ff';
    glow(ctx,cx,cy,46,'rgba(120,230,255,ALPHA)',0.5);
  }else if(e.kind==='chest'){
    kind='chest'; meta={level:e.itemId||e.level||1}; label='宝箱 Lv'+(e.itemId||e.level||1); color='#ffc060';
    glow(ctx,cx,cy,50,'rgba(255,190,90,ALPHA)',0.5);
  }else if(e.kind==='scroll'){
    kind='scroll'; label='囚笼卷轴'; color='#c58cff';
    glow(ctx,cx,cy,44,'rgba(190,130,255,ALPHA)',0.45);
  }else if(e.kind==='relic'){
    kind='relic'; meta={idx:e.relicIdx||0}; label='遗物'; color='#ffd590';
    glow(ctx,cx,cy,54,'rgba(255,220,150,ALPHA)',0.5);
  }else if(e.kind==='tablet'){
    kind='tablet'; meta={idx:e.tabletIdx||0}; label='石板'; color='#e8dcc0';
    glow(ctx,cx,cy,54,'rgba(255,220,150,ALPHA)',0.55);
  }
  // 地面光晕
  ctx.save();
  const rg=ctx.createRadialGradient(cx,py+80,2,cx,py+80,46);
  rg.addColorStop(0,hexA(color,0.26)); rg.addColorStop(1,hexA(color,0));
  ctx.fillStyle=rg; ctx.beginPath(); ctx.ellipse(cx,py+84,44,18,0,0,7); ctx.fill();
  ctx.restore();
  const ic=Art.iconCanvas(kind,meta,72);
  ctx.drawImage(ic,cx-36,cy-36,72,72);
  ctx.font='bold 18px "Noto Serif CJK SC",serif';
  ctx.textAlign='center';
  ctx.lineWidth=4; ctx.strokeStyle='rgba(0,0,0,.8)';
  ctx.strokeText(label,cx,py+112);
  ctx.fillStyle=color; ctx.fillText(label,cx,py+112);
}
function drawFigure(ctx,x,y,color,isStory){
  ctx.save();
  ctx.translate(x,y);
  const sh=ctx.createRadialGradient(0,44,3,0,44,28);
  sh.addColorStop(0,'rgba(0,0,0,.55)'); sh.addColorStop(1,'rgba(0,0,0,0)');
  ctx.fillStyle=sh; ctx.beginPath(); ctx.ellipse(0,44,26,9,0,0,7); ctx.fill();
  const g=ctx.createLinearGradient(0,-40,0,40);
  g.addColorStop(0,hexA(color,0.95)); g.addColorStop(1,'#120b08');
  ctx.fillStyle=g;
  ctx.beginPath();
  ctx.moveTo(-20,42); ctx.quadraticCurveTo(-22,-14,-9,-34);
  ctx.lineTo(9,-34); ctx.quadraticCurveTo(22,-14,20,42); ctx.closePath(); ctx.fill();
  ctx.strokeStyle='rgba(255,220,170,.35)'; ctx.lineWidth=1.4; ctx.stroke();
  ctx.fillStyle='#d8b48c';
  ctx.beginPath(); ctx.arc(0,-40,11,0,7); ctx.fill();
  ctx.fillStyle=hexA(color,0.9);
  ctx.beginPath(); ctx.arc(0,-45,12,Math.PI,0); ctx.fill();
  if(isStory){
    ctx.fillStyle='rgba(255,216,120,.9)';
    ctx.font='bold 26px serif'; ctx.textAlign='center';
    ctx.fillText('!',0,-66+Math.sin(MapScreen.t*4)*3);
  }
  ctx.restore();
}
function drawDecor(ctx,px,py,d){
  const t=MapScreen.t;
  ctx.save();
  if(d.type===0){ // 碎石
    ctx.fillStyle='rgba(0,0,0,.3)';
    ctx.beginPath(); ctx.ellipse(px+60,py+84,22,7,0,0,7); ctx.fill();
    ctx.fillStyle='rgba(120,108,92,.55)';
    ctx.beginPath(); ctx.ellipse(px+52,py+76,9,6,0.4,0,7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(px+68,py+80,7,5,0.8,0,7); ctx.fill();
  }else if(d.type===1){ // 骨头
    ctx.strokeStyle='rgba(210,196,170,.45)'; ctx.lineWidth=3;
    ctx.beginPath(); ctx.moveTo(px+40,py+82); ctx.lineTo(px+80,py+72); ctx.stroke();
    ctx.beginPath(); ctx.arc(px+38,py+83,4,0,7); ctx.fillStyle='rgba(210,196,170,.45)'; ctx.fill();
    ctx.beginPath(); ctx.arc(px+82,py+71,4,0,7); ctx.fill();
  }else if(d.type===2){ // 蘑菇
    ctx.fillStyle='rgba(160,90,60,.55)';
    ctx.beginPath(); ctx.ellipse(px+60,py+74,13,7,0,Math.PI,0); ctx.fill();
    ctx.fillStyle='rgba(220,200,180,.5)'; ctx.fillRect(px+57,py+74,6,12);
  }else if(d.type===3){ // 苔藓
    const g=ctx.createRadialGradient(px+60,py+60,2,px+60,py+60,34);
    g.addColorStop(0,'rgba(80,110,60,.22)'); g.addColorStop(1,'rgba(80,110,60,0)');
    ctx.fillStyle=g; ctx.fillRect(px+20,py+20,80,80);
  }else if(d.type===4){ // 烛台
    ctx.fillStyle='rgba(20,14,10,.8)'; ctx.fillRect(px+57,py+64,6,22);
    ctx.fillStyle='rgba(232,210,160,.8)'; ctx.fillRect(px+58,py+54,4,10);
    glow(ctx,px+60,py+50,22,'rgba(255,170,70,ALPHA)',0.5);
    ctx.fillStyle='rgba(255,220,150,'+(0.7+Math.sin(t*9+d.x)*0.2)+')';
    ctx.beginPath(); ctx.ellipse(px+60,py+48,3,6,0,0,7); ctx.fill();
  }else if(d.type===5){ // 符文石
    const ts=themeStyle(MapScreen.floorNum);
    ctx.fillStyle='rgba(26,22,18,.85)';
    ctx.beginPath(); ctx.moveTo(px+50,py+80); ctx.lineTo(px+54,py+62); ctx.lineTo(px+68,py+60); ctx.lineTo(px+72,py+80); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='rgba('+ts.glow+','+(0.35+Math.sin(t*2+d.x)*0.12)+')'; ctx.lineWidth=1.6;
    ctx.beginPath(); ctx.moveTo(px+61,py+64); ctx.lineTo(px+61,py+76);
    ctx.moveTo(px+56,py+70); ctx.lineTo(px+66,py+70); ctx.stroke();
    glow(ctx,px+61,py+70,20,'rgba('+ts.glow+',ALPHA)',0.35);
  }else if(d.type===6){ // 晶簇
    const ts=themeStyle(MapScreen.floorNum);
    for(let i=0;i<3;i++){
      const bx=px+52+i*7, by=py+78, hh=7+i*4;
      ctx.fillStyle='rgba('+ts.glow+',.28)';
      ctx.beginPath(); ctx.moveTo(bx,by); ctx.lineTo(bx+4,by-hh); ctx.lineTo(bx+8,by); ctx.closePath(); ctx.fill();
      ctx.strokeStyle='rgba('+ts.glow+',.5)'; ctx.lineWidth=1; ctx.stroke();
    }
    glow(ctx,px+58,py+68,22,'rgba('+ts.glow+',ALPHA)',0.3);
  }else if(d.type===7){ // 锁链残段
    ctx.strokeStyle='rgba(110,104,96,.55)'; ctx.lineWidth=3;
    ctx.beginPath(); ctx.moveTo(px+44,py+78); ctx.quadraticCurveTo(px+58,py+66,px+74,py+74); ctx.stroke();
    ctx.strokeStyle='rgba(150,144,134,.4)'; ctx.lineWidth=1;
    for(let i=0;i<4;i++){ ctx.beginPath(); ctx.arc(px+48+i*7,py+74-Math.sin(i)*3,2.4,0,7); ctx.stroke(); }
  }else if(d.type===8){ // 余烬堆
    const fl=0.6+Math.sin(t*5+d.x)*0.3;
    ctx.fillStyle='rgba(30,18,14,.7)';
    ctx.beginPath(); ctx.ellipse(px+60,py+78,12,5,0,0,7); ctx.fill();
    glow(ctx,px+60,py+74,18,'rgba(255,110,40,ALPHA)',0.45*fl);
    ctx.fillStyle='rgba(255,150,70,'+(0.5+fl*0.3)+')';
    for(let i=0;i<3;i++){ ctx.beginPath(); ctx.arc(px+56+i*4,py+76-(i%2)*2,1.6,0,7); ctx.fill(); }
  }else{ // 骨堆
    ctx.fillStyle='rgba(206,198,180,.5)';
    ctx.beginPath(); ctx.ellipse(px+56,py+76,6,4,0.5,0,7); ctx.fill();
    ctx.strokeStyle='rgba(206,198,180,.5)'; ctx.lineWidth=2.5;
    ctx.beginPath(); ctx.moveTo(px+60,py+80); ctx.lineTo(px+72,py+72); ctx.stroke();
    ctx.beginPath(); ctx.arc(px+73,py+71,3,0,7); ctx.fillStyle='rgba(206,198,180,.5)'; ctx.fill();
  }
  ctx.restore();
}
/* p68：竞技场场景——沙地、看台、旗帜、火盆、入场门与氛围粒子 */
function drawArenaScene(ctx,f){
  const t=MapScreen.t;
  const sand=Art.cached('arenaSand',TILE,TILE,function(g,w,h){
    const gr=g.createLinearGradient(0,0,0,h);
    gr.addColorStop(0,'#c9a563'); gr.addColorStop(.5,'#b98f4d'); gr.addColorStop(1,'#a87a3c');
    g.fillStyle=gr; g.fillRect(0,0,w,h);
    let s=12345;
    const rr=function(){ s=(s*1103515245+12345)&0x7fffffff; return s/0x7fffffff; };
    for(let i=0;i<24;i++){
      g.fillStyle='rgba(90,60,24,'+(0.05+rr()*0.08)+')';
      g.fillRect(rr()*w,rr()*h,2+rr()*5,1.5+rr()*2);
    }
    g.strokeStyle='rgba(70,45,18,.10)'; g.lineWidth=1.5;
    g.beginPath(); g.moveTo(0,h-1); g.lineTo(w,h-1); g.stroke();
  });
  ctx.save();
  for(let y=1;y<f.rows-1;y++)for(let x=1;x<f.cols-1;x++){
    if(!f.cells||f.cells[y*f.cols+x]===CELL.WALL) continue;
    ctx.drawImage(sand,x*TILE,y*TILE);
  }
  // 中央擂台徽记
  const cx=7.5*TILE, cy=6.5*TILE;
  ctx.strokeStyle='rgba(255,214,150,.16)'; ctx.lineWidth=6;
  ctx.beginPath(); ctx.arc(cx,cy,TILE*2.05,0,7); ctx.stroke();
  ctx.lineWidth=2.5; ctx.beginPath(); ctx.arc(cx,cy,TILE*1.72,0,7); ctx.stroke();
  ctx.strokeStyle='rgba(255,224,170,.12)'; ctx.lineWidth=7;
  ctx.beginPath(); ctx.moveTo(cx-TILE,cy+TILE); ctx.lineTo(cx+TILE,cy-TILE); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(cx+TILE,cy+TILE); ctx.lineTo(cx-TILE,cy-TILE); ctx.stroke();
  // 四周看台
  for(let x=0;x<f.cols;x++){
    drawArenaStand(ctx,x*TILE,0,1,x);
    if(x!==6&&x!==7&&x!==8) drawArenaStand(ctx,x*TILE,(f.rows-1)*TILE,1,x+9);
  }
  for(let y=1;y<f.rows-1;y++){
    drawArenaStand(ctx,0,y*TILE,0,y);
    drawArenaStand(ctx,(f.cols-1)*TILE,y*TILE,0,y+9);
  }
  // 顶部旗帜（压到看台前沿，避免被顶部 HUD 挡住）
  for(let x=1;x<f.cols-1;x+=2) drawArenaFlag(ctx,x*TILE+TILE*0.5,TILE*0.42,t,x);
  // 柱子上的火盆：火焰抬到柱顶，从看台后也能看到
  for(let y=1;y<f.rows-1;y++)for(let x=1;x<f.cols-1;x++){
    if(!f.cells||f.cells[y*f.cols+x]!==CELL.WALL) continue;
    drawTorch(ctx,x*TILE+TILE*0.5,y*TILE+TILE*0.30);
  }
  // 入场红毯与门侧火盆（保证镜头内也能看到“入场”感）
  ctx.fillStyle='rgba(150,42,30,.30)';
  ctx.fillRect(7*TILE+TILE*0.22,9*TILE,TILE*0.56,(f.rows-9)*TILE);
  ctx.strokeStyle='rgba(255,200,120,.18)'; ctx.lineWidth=3;
  ctx.strokeRect(7*TILE+TILE*0.22,9*TILE,TILE*0.56,(f.rows-9)*TILE);
  drawTorch(ctx,6.1*TILE,(f.rows-1.6)*TILE);
  drawTorch(ctx,8.9*TILE,(f.rows-1.6)*TILE);
  // 入场门（底部中央三格）
  drawArenaGate(ctx,6*TILE,(f.rows-1)*TILE,3*TILE,TILE,t);
  // 浮尘氛围
  const W=f.cols*TILE,H=f.rows*TILE;
  for(let i=0;i<22;i++){
    const sp=6+(i%5)*3;
    const px=(i*97+t*sp)%W;
    const py=(i*61+Math.sin(t*0.7+i)*24+t*3)%H;
    ctx.globalAlpha=0.10+(i%4)*0.02;
    ctx.fillStyle='#ffe0a0';
    ctx.beginPath(); ctx.arc(px,py,1.6+(i%3),0,7); ctx.fill();
  }
  ctx.globalAlpha=1;
  ctx.restore();
}
function drawArenaStand(ctx,x,y,horizontal,seed){
  const w=TILE, h=TILE;
  // 石质看台基座 + 向内延伸的台阶
  ctx.fillStyle='rgba(26,19,14,.95)'; ctx.fillRect(x,y,w,h+10);
  ctx.fillStyle='rgba(46,33,22,.95)'; ctx.fillRect(x,y,w,h*0.72);
  ctx.strokeStyle='rgba(126,100,66,.35)'; ctx.lineWidth=2;
  ctx.strokeRect(x+2,y+2,w-4,h-4);
  ctx.strokeStyle='rgba(0,0,0,.35)';
  ctx.beginPath(); ctx.moveTo(x,y+h*0.36); ctx.lineTo(x+w,y+h*0.36); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x,y+h*0.64); ctx.lineTo(x+w,y+h*0.64); ctx.stroke();
  // 木凳
  ctx.fillStyle='rgba(104,70,40,.95)';
  ctx.fillRect(x+3,y+h*0.12,w-6,h*0.13);
  ctx.fillRect(x+3,y+h*0.44,w-6,h*0.12);
  ctx.fillRect(x+3,y+h*0.74,w-6,h*0.10);
  // 观众（带衣色，确定性随机），让看台更热闹
  const cloth=['#b8483a','#3f6fa8','#7c5ba8','#c08a3a','#4e8a5a','#a83b6a'];
  for(let i=0;i<3;i++){
    const k=(seed*7+i*13)%10;
    if(k<5) continue;
    const px=x+w*(0.18+i*0.29)+((seed+i)%3)*3;
    const py=y+h*(0.06+(i%2)*0.30);
    ctx.fillStyle='rgba(16,12,9,.9)';
    ctx.beginPath(); ctx.arc(px,py,5,0,7); ctx.fill();
    ctx.fillStyle=cloth[(seed+i*3)%cloth.length];
    ctx.fillRect(px-5,py+4,10,8);
    // 小旗/手幅
    if((seed+i)%4===0){ ctx.fillStyle='rgba(255,210,140,.8)'; ctx.fillRect(px+4,py+2,5,3); }
  }
  // 侧沿暖光
  const g=ctx.createLinearGradient(x,y,x+w,y+h);
  g.addColorStop(0,'rgba(255,180,90,.10)'); g.addColorStop(1,'rgba(255,180,90,0)');
  ctx.fillStyle=g; ctx.fillRect(x,y,w,h);
}
function drawArenaFlag(ctx,x,y,t,seed){
  const sway=Math.sin(t*2.2+seed*0.7)*6;
  ctx.save();
  ctx.strokeStyle='rgba(40,30,20,.9)'; ctx.lineWidth=3;
  ctx.beginPath(); ctx.moveTo(x,y+34); ctx.lineTo(x,y-2); ctx.stroke();
  const g=ctx.createLinearGradient(x,y,x+34,y);
  g.addColorStop(0,'#c8432f'); g.addColorStop(1,'#7f1f18');
  ctx.fillStyle=g;
  ctx.beginPath();
  ctx.moveTo(x,y);
  ctx.quadraticCurveTo(x+18,y+3+sway*0.4,x+34,y+2+sway);
  ctx.lineTo(x+30,y+18+sway*0.5);
  ctx.quadraticCurveTo(x+15,y+16,x,y+20);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle='rgba(255,220,150,.35)'; ctx.lineWidth=1.5; ctx.stroke();
  ctx.restore();
}
function drawArenaGate(ctx,x,y,w,h,t){
  ctx.save();
  // 门洞暖光
  const g=ctx.createRadialGradient(x+w/2,y+h*0.5,8,x+w/2,y+h*0.5,w*0.75);
  g.addColorStop(0,'rgba(255,196,110,.35)'); g.addColorStop(1,'rgba(255,160,70,0)');
  ctx.fillStyle=g; ctx.fillRect(x-w*0.2,y-h*1.6,w*1.4,h*3.2);
  // 石拱
  ctx.fillStyle='#4a3623';
  ctx.beginPath();
  ctx.moveTo(x+6,y+h);
  ctx.lineTo(x+6,y+h*0.62);
  ctx.arc(x+w/2,y+h*0.62,w/2-6,Math.PI,0);
  ctx.lineTo(x+w-6,y+h);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle='rgba(214,176,110,.5)'; ctx.lineWidth=3; ctx.stroke();
  // 木门
  ctx.fillStyle='#2c1d12';
  ctx.fillRect(x+w*0.19,y+h*0.66,w*0.62,h*0.34);
  ctx.strokeStyle='rgba(160,120,70,.5)'; ctx.lineWidth=2;
  for(let i=1;i<4;i++){ ctx.beginPath(); ctx.moveTo(x+w*0.19+w*0.62*i/4,y+h*0.66); ctx.lineTo(x+w*0.19+w*0.62*i/4,y+h); ctx.stroke(); }
  // 门楣徽记
  ctx.fillStyle='rgba(255,214,140,.8)';
  ctx.beginPath(); ctx.arc(x+w/2,y+h*0.55,6,0,7); ctx.fill();
  // 两侧火把
  drawTorch(ctx,x-w*0.06,y+h*0.4);
  drawTorch(ctx,x+w+w*0.06,y+h*0.4);
  // 入口飘带
  ctx.globalAlpha=0.5+Math.sin(t*2)*0.15;
  ctx.fillStyle='rgba(220,80,50,.6)';
  ctx.fillRect(x+w*0.12,y+h*0.66,w*0.06,h*0.3);
  ctx.fillRect(x+w*0.82,y+h*0.66,w*0.06,h*0.3);
  ctx.globalAlpha=1;
  ctx.restore();
}
function drawTorch(ctx,x,y){
  const t=MapScreen.t;
  const fl=Math.sin(t*9+x*0.1)*0.18+Math.sin(t*13.7+y)*0.1;
  // 地面光池：火把的暖光落在地砖上（复用缓存精灵，避免每帧建渐变）
  const poolSpr=Art.cached('torchPool',256,128,function(g,w,h){
    const rg=g.createRadialGradient(w/2,h/2,4,w/2,h/2,w/2);
    rg.addColorStop(0,'rgba(255,150,70,.13)'); rg.addColorStop(1,'rgba(255,150,70,0)');
    g.fillStyle=rg; g.fillRect(0,0,w,h);
  });
  ctx.save();
  ctx.globalCompositeOperation='lighter';
  ctx.drawImage(poolSpr,x-132,y-54,264,116);
  ctx.restore();
  glow(ctx,x,y-60,120,'rgba(255,150,60,ALPHA)',0.35+fl*0.3);
  ctx.fillStyle='rgba(24,18,14,.9)';
  ctx.fillRect(x-3,y-30,6,34);
  ctx.fillStyle='rgba(70,50,32,.9)';
  ctx.beginPath(); ctx.ellipse(x,y-34,11,5,0,0,7); ctx.fill();
  const g=ctx.createRadialGradient(x,y-48,1,x,y-52,20);
  g.addColorStop(0,'rgba(255,250,210,.95)'); g.addColorStop(.35,'rgba(255,190,90,.85)'); g.addColorStop(1,'rgba(255,90,20,0)');
  ctx.fillStyle=g;
  ctx.beginPath(); ctx.ellipse(x,y-50,10+fl*3,18+fl*4,0,0,7); ctx.fill();
}
function drawStair(ctx,px,py,up,open){
  const t=MapScreen.t;
  ctx.save();
  if(up&&open===false){
    // 未清层：石阶隐在石里，只留一圈封纹
    ctx.strokeStyle='rgba(190,160,110,.28)'; ctx.lineWidth=2.5;
    ctx.beginPath(); ctx.arc(px+60,py+60,32,0,7); ctx.stroke();
    ctx.setLineDash([7,9]);
    ctx.beginPath(); ctx.arc(px+60,py+60,22,0,7); ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha=0.55+Math.sin(t*2)*0.12;
    ctx.font='bold 17px "Noto Serif CJK SC",serif'; ctx.textAlign='center';
    ctx.fillStyle='rgba(200,178,140,.75)';
    ctx.fillText('石阶未现',px+60,py+112);
    ctx.globalAlpha=1;
    ctx.restore();
    return;
  }
  ctx.fillStyle='rgba(0,0,0,.5)'; ctx.fillRect(px+10,py+10,TILE-20,TILE-20);
  for(let i=0;i<4;i++){
    const w=TILE-30-i*16, h=17;
    const x=px+15+i*8, y=py+ (up? (TILE-40-i*20) : (16+i*20));
    const g=ctx.createLinearGradient(0,y,0,y+h);
    g.addColorStop(0,'#8a7a64'); g.addColorStop(1,'#3a3128');
    ctx.fillStyle=g; ctx.fillRect(x,y,w,h-2);
  }
  glow(ctx,px+60,py+60,58,up?'rgba(255,210,120,ALPHA)':'rgba(160,200,255,ALPHA)',0.32+Math.sin(t*3)*0.08);
  ctx.font='bold 18px "Noto Serif CJK SC",serif'; ctx.textAlign='center';
  ctx.lineWidth=4; ctx.strokeStyle='rgba(0,0,0,.8)';
  ctx.strokeText(up?'上楼':'下楼',px+60,py+ (up?-4:116));
  ctx.fillStyle=up?'#ffe0a0':'#cfe0ff'; ctx.fillText(up?'上楼':'下楼',px+60,py+(up?-4:116));
  ctx.restore();
}
function drawPortal(ctx,px,py,big,floorTag){
  const t=MapScreen.t;
  const cx=px+60, cy=py+60;
  ctx.save();
  glow(ctx,cx,cy,74,'rgba(190,120,255,ALPHA)',0.45+Math.sin(t*2.4)*0.12);
  const g=ctx.createRadialGradient(cx,cy,4,cx,cy,44);
  g.addColorStop(0,'#f0dcff'); g.addColorStop(.35,'#a45cff'); g.addColorStop(1,'rgba(40,10,60,0)');
  ctx.fillStyle=g;
  ctx.beginPath(); ctx.ellipse(cx,cy,36,46,0,0,7); ctx.fill();
  ctx.strokeStyle='rgba(230,200,255,.75)'; ctx.lineWidth=2.5;
  ctx.beginPath(); ctx.ellipse(cx,cy,38,48,0,0,7); ctx.stroke();
  for(let i=0;i<3;i++){
    const a=t*0.8+i*2.1;
    ctx.strokeStyle='rgba(200,150,255,'+(0.5-i*0.12)+')'; ctx.lineWidth=1.4;
    ctx.beginPath(); ctx.ellipse(cx,cy,44+i*8,54+i*9,a,0,7); ctx.stroke();
  }
  if(floorTag){
    ctx.fillStyle='rgba(0,0,0,.55)'; ctx.font='bold 18px serif'; ctx.textAlign='center';
    ctx.fillText('副本 '+floorTag, cx, cy+72);
  }
  ctx.restore();
}
function drawLock(ctx,px,py){
  const t=MapScreen.t;
  const cx=px+60, cy=py+60;
  ctx.save();
  ctx.fillStyle='rgba(18,12,9,.9)';
  ctx.beginPath(); ctx.arc(cx,cy,52,0,7); ctx.fill();
  ctx.strokeStyle='rgba(220,170,100,.7)'; ctx.lineWidth=4;
  ctx.beginPath(); ctx.arc(cx,cy,48,0,7); ctx.stroke();
  const n=Math.min(10,countTablets());
  for(let i=0;i<10;i++){
    const a=-Math.PI/2+i*(Math.PI*2/10);
    ctx.fillStyle=i<n?'#ffd06a':'rgba(90,74,54,.8)';
    ctx.beginPath(); ctx.arc(cx+Math.cos(a)*38,cy+Math.sin(a)*38,4.5,0,7); ctx.fill();
    if(i<n){ glow(ctx,cx+Math.cos(a)*38,cy+Math.sin(a)*38,10,'rgba(255,200,90,ALPHA)',0.5); }
  }
  ctx.fillStyle='rgba(240,210,160,.85)';
  ctx.beginPath(); ctx.arc(cx,cy,10+Math.sin(t*2)*1.5,0,7); ctx.fill();
  ctx.font='bold 17px "Noto Serif CJK SC",serif'; ctx.textAlign='center';
  ctx.fillStyle='#ffe0a0'; ctx.fillText('塔顶之锁 '+n+'/10',cx,py+120);
  ctx.restore();
}
function drawCaveDoor(ctx,px,py,level){
  /* p63：洞窟门与联机洞窟入口统一为石拱 + 旋转符文 + 光柱主题 */
  if(typeof P63!=='undefined'&&P63.drawCaveGate){
    const k=clamp(Math.ceil(level/20),1,6);
    const c=keyColor(k);
    P63.drawCaveGate(ctx,px,py,{
      t:MapScreen.t, level:level, color:c, rgb:rgbOfColor(c),
      label:'洞窟 Lv.'+level, sub:keyLabel(k)+' ×1'
    });
    return;
  }
  const t=MapScreen.t;
  const c=keyColor(clamp(Math.ceil(level/20),1,6));
  ctx.save();
  const cx=px+60, cy=py+64;
  glow(ctx,cx,cy,66,hexA(c,0.25),0.4+Math.sin(t*2)*0.1);
  ctx.fillStyle='rgba(6,4,3,.85)';
  ctx.beginPath();
  ctx.moveTo(cx-34,py+TILE-6); ctx.lineTo(cx-34,cy-8);
  ctx.quadraticCurveTo(cx,cy-58,cx+34,cy-8); ctx.lineTo(cx+34,py+TILE-6); ctx.closePath(); ctx.fill();
  ctx.strokeStyle=hexA(c,0.8); ctx.lineWidth=2.5; ctx.stroke();
  const g=ctx.createRadialGradient(cx,cy+8,2,cx,cy+8,26);
  g.addColorStop(0,hexA(c,0.55)); g.addColorStop(1,hexA(c,0));
  ctx.fillStyle=g; ctx.beginPath(); ctx.ellipse(cx,cy+10,24,22,0,0,7); ctx.fill();
  ctx.font='bold 17px "Noto Serif CJK SC",serif'; ctx.textAlign='center';
  ctx.fillStyle=c; ctx.fillText('洞窟 Lv.'+level,cx,py+TILE+14);
  ctx.restore();
}
/* 十六进制颜色转 "r,g,b"，给洞窟光效拼接 rgba 用 */
function rgbOfColor(hex){
  const s=String(hex||'').replace('#','');
  if(s.length===3) return [0,1,2].map(i=>parseInt(s[i]+s[i],16)).join(',');
  if(s.length<6) return '140,205,255';
  return [0,2,4].map(i=>parseInt(s.slice(i,i+2),16)).join(',');
}
function drawFog(ctx,view){
  const t=MapScreen.t;
  const left=-view.ox/view.z, top=-view.oy/view.z;
  const w=1080/view.z, h=1920/view.z;
  const ts=themeStyle(MapScreen.floorNum);
  const mobile=MapScreen.mobile;
  ctx.save();
  const bands=mobile?2:3;
  for(let i=0;i<bands;i++){
    const y=top+((t*(9+i*4)+i*500)%(h+300))-150;
    const g=ctx.createLinearGradient(0,y,0,y+300);
    g.addColorStop(0,'rgba('+ts.glow+',0)');
    g.addColorStop(.5,'rgba('+ts.glow+','+(0.028+i*0.008)+')');
    g.addColorStop(1,'rgba('+ts.glow+',0)');
    ctx.fillStyle=g; ctx.fillRect(left-200,y,w+400,300);
  }
  // 漂移雾团：桌面端补两层大尺度雾气，移动端省略以保证帧率
  if(!mobile){
    for(let i=0;i<2;i++){
      const yy=top+((t*(4+i*3)+i*680)%(h+500))-250;
      const xx=left-200+Math.sin(t*0.12+i*2)*180;
      const g=ctx.createRadialGradient(xx+w*0.5,yy,10,xx+w*0.5,yy,360);
      g.addColorStop(0,'rgba('+ts.glow+',0.035)');
      g.addColorStop(1,'rgba('+ts.glow+',0)');
      ctx.fillStyle=g; ctx.fillRect(xx-100,yy-300,w+400,700);
    }
  }
  // 尘埃/火星
  if(Math.random()<(mobile?0.28:0.5)){
    addParticle(left+Math.random()*w,top+h,{vx:(Math.random()-0.5)*14,vy:-18-Math.random()*22,life:4+Math.random()*3,size:1.4+Math.random()*1.8,color:Math.random()<0.5?'rgba(255,160,80,.55)':'rgba(255,220,160,.4)'});
  }
  ctx.restore();
}
function drawMapFrame(ctx,view){
  const x=view.ox, y=view.oy, w=view.sw, h=view.sh;
  ctx.save();
  // 外圈石框
  const rim=14;
  ctx.fillStyle='rgba(12,8,6,.85)';
  ctx.fillRect(x-rim,y-rim,w+rim*2,rim);
  ctx.fillRect(x-rim,y+h,w+rim*2,rim);
  ctx.fillRect(x-rim,y,rim,h);
  ctx.fillRect(x+w,y,rim,h);
  ctx.strokeStyle='rgba(214,164,96,.35)'; ctx.lineWidth=1.5;
  ctx.strokeRect(x-rim+1.5,y-rim+1.5,w+rim*2-3,h+rim*2-3);
  // 四角金饰
  const c=34;
  ctx.strokeStyle='rgba(240,200,130,.8)'; ctx.lineWidth=2.5;
  const corners=[[x-rim,y-rim,1,1],[x+w+rim,y-rim,-1,1],[x-rim,y+h+rim,1,-1],[x+w+rim,y+h+rim,-1,-1]];
  for(const [cx,cy,dx,dy] of corners){
    ctx.beginPath();
    ctx.moveTo(cx,cy+dy*c); ctx.lineTo(cx,cy); ctx.lineTo(cx+dx*c,cy);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx+dx*7,cy+dy*18); ctx.lineTo(cx+dx*18,cy+dy*7);
    ctx.strokeStyle='rgba(240,200,130,.45)'; ctx.stroke();
    ctx.strokeStyle='rgba(240,200,130,.8)';
  }
  ctx.restore();
}
function addParticle(x,y,o){
  MapScreen.particles.push({x,y,vx:o.vx||0,vy:o.vy||0,life:o.life||1,max:o.life||1,size:o.size||2,color:o.color||'#fff'});
  const cap=MapScreen.mobile?90:220;
  if(MapScreen.particles.length>cap) MapScreen.particles.shift();
}
function updateParticles(dt){
  for(let i=MapScreen.particles.length-1;i>=0;i--){
    const p=MapScreen.particles[i];
    p.x+=p.vx*dt; p.y+=p.vy*dt; p.life-=dt;
    if(p.life<=0) MapScreen.particles.splice(i,1);
  }
  for(let i=MapScreen.floats.length-1;i>=0;i--){
    const f=MapScreen.floats[i];
    f.y+=f.vy*dt; f.life-=dt*0.9;
    if(f.life<=0) MapScreen.floats.splice(i,1);
  }
}
function floatText(x,y,text,color,size){
  MapScreen.floats.push({x,y,text,color:color||'#ffe0a0',size:size||30,life:1,vy:-52});
}
function burst(x,y,color,n){
  for(let i=0;i<(n||10);i++){
    const a=Math.random()*Math.PI*2, sp=40+Math.random()*130;
    addParticle(x,y,{vx:Math.cos(a)*sp,vy:Math.sin(a)*sp-40,life:0.5+Math.random()*0.4,size:2+Math.random()*2.5,color});
  }
}

/* ---------- 寻路 ---------- */
function findPath(sx,sy,tx,ty){
  const f=MapScreen.fd, cols=f.cols, rows=f.rows;
  if(sx===tx&&sy===ty) return [];
  const W=cols*rows;
  const gScore=new Float64Array(W).fill(Infinity);
  const fScore=new Float64Array(W).fill(Infinity);
  const came=new Int32Array(W).fill(-1);
  const closed=new Uint8Array(W);
  const open=[];
  const start=sy*cols+sx, goal=ty*cols+tx;
  gScore[start]=0; fScore[start]=Math.abs(tx-sx)+Math.abs(ty-sy);
  open.push(start);
  while(open.length){
    let bi=0;
    for(let i=1;i<open.length;i++) if(fScore[open[i]]<fScore[open[bi]]) bi=i;
    const cur=open.splice(bi,1)[0];
    if(cur===goal) break;
    if(closed[cur]) continue;
    closed[cur]=1;
    const cx=cur%cols, cy=Math.floor(cur/cols);
    for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){
      const nx=cx+dx, ny=cy+dy;
      if(!inBounds(nx,ny)) continue;
      const ni=ny*cols+nx;
      if(closed[ni]) continue;
      const c=f.cells[ni];
      if(c===CELL.WALL||c===CELL.WATER) continue;
      if(c===CELL.LOCK&&!S.lock100Open) continue;
      if(f.blocked&&f.blocked[ni]) continue;
      let cost=1;
      const ent=liveEntityAt(nx,ny);
      // p38：玩家之间不再互相挡路，只有墙和魔物占格
      if(typeof MP!=='undefined'&&MP.active){
        if(ent&&(ent.kind==='monster'||ent.kind==='warden')) continue;
      }
      if(ent&&ent.kind==='monster') cost+=8;
      const ng=gScore[cur]+cost;
      if(ng<gScore[ni]-1e-9){
        gScore[ni]=ng;
        fScore[ni]=ng+Math.abs(tx-nx)+Math.abs(ty-ny);
        came[ni]=cur;
        open.push(ni);
      }
    }
  }
  if(came[goal]===-1&&goal!==start) return null;
  const path=[]; let c=goal; let guard=0;
  while(c!==start&&c!==-1&&guard++<4000){
    path.push({x:c%cols,y:Math.floor(c/cols)});
    c=came[c];
  }
  if(c!==start) return null;
  path.reverse();
  return path;
}

/* ---------- 点击 ---------- */
/* 兜底自检：异常路径可能留下「遮罩已消失但 UI 仍被锁定」的脏状态，
   表现就是整张地图点不动。每次点击/开战前自检并恢复。 */
function clearStaleUI(){
  const masks=document.querySelectorAll('.modal-mask,.dlg-mask,.comic-mask');
  const overlayLost=Screens.overlay&&!document.body.contains(Screens.overlay);
  if(overlayLost){ Screens.overlay=null; }
  if(Screens.blockers>0 && !masks.length && !Screens.overlay){ Screens.blockers=0; }
  if(MapScreen.dialogOpen && !document.querySelector('.dlg-mask')) MapScreen.dialogOpen=false;
  if(BattleScreen.active && (!BattleScreen.root||BattleScreen.ended)){ BattleScreen.active=false; BattleScreen.ended=true; }
}
function onWorldTap(e){
  clearStaleUI();
  if(MapScreen.dialogOpen||Screens.modalOpen) return;
  const cvs=document.getElementById('world');
  const r=cvs.getBoundingClientRect();
  const scale=r.width/1080;
  const cx=(e.clientX-r.left)/scale, cy=(e.clientY-r.top)/scale;
  const view=mapView();
  // 大厅模式：点同层玩家直接发起组队邀请（优先于地图寻路）
  if(typeof MP!=='undefined'&&MP.active&&MP.hitPeer){
    const hit=MP.hitPeer(cx,cy,view);
    if(hit){ MP.clickPeer(hit.pid); return; }
  }
  const tx=Math.floor(((cx-view.ox)/view.z)/TILE), ty=Math.floor(((cy-view.oy)/view.z)/TILE);
  if(!inBounds(tx,ty)) return;
  const cell=cellAt(tx,ty);
  // P4：试炼门嵌在墙里，先于墙体判定，保证可点击交互
  const gateEnt=liveEntityAt(tx,ty);
  if(gateEnt&&gateEnt.kind==='trialGate'){
    if(typeof MP!=='undefined'&&MP.active) return;
    enterTrialDialog(gateEnt); return;
  }
  if(cell===CELL.LOCK&&!S.lock100Open){ openLockDialog(); return; }
  if(cell===CELL.WALL||cell===CELL.WATER){ flashCell(tx,ty,'#e04a30'); return; }
  const ent=liveEntityAt(tx,ty);
  if(ent){
    if(typeof MP!=='undefined'&&MP.active){
      if(ent.kind==='caveGate'){ MP.walkToCaveGate(ent); return; }
      if(ent.kind==='instDoor'){ MP.walkToInstDoor(ent); return; }
      if(ent.kind==='monster'||ent.kind==='warden'){ MP.walkAndEngage(ent); return; }
      if(ent.kind==='mpdrop'){ MP.walkToDrop(ent); return; }
      if(ent.kind==='stall'){ if(typeof P83!=='undefined') P83.walkToStall(ent); return; }
      if(ent.kind==='homeReward'){ walkTo(tx,ty,()=>arriveAt(tx,ty)); return; }
      if(['gold','diamond','potion','key','equip','chest','tablet','scroll'].includes(ent.kind)){ walkTo(tx,ty,()=>arriveAt(tx,ty)); return; }
      if(ent.kind==='door'||ent.kind==='instDoor'||ent.kind==='npc'||ent.kind==='storyNpc') return;
    }
    if(ent.kind==='trialGate'){ enterTrialDialog(ent); return; }
    if(ent.kind==='door'){ enterCaveDialog(ent); return; }
    if(ent.kind==='instDoor'){ approachInstDoor(ent); return; }
    if(ent.kind==='monster'){
      const st=playerStats();
      const threat=threatOf(st,ent.mon,hpNow());
      // 点击即开战，不再弹二次确认（确认框会让玩家误以为「点了没反应」）；致命只提示
      if(threat.key==='red') toast('致命威胁 · 开战后可随时撤退','#f0463a');
      walkToAndFight(tx,ty);
      return;
    }
    if(ent.kind==='warden'){ walkToAndFight(tx,ty); return; }
  }
  if(cell===CELL.STAIR_UP||cell===CELL.STAIR_DOWN){
    walkTo(tx,ty,()=>arriveAt(tx,ty));
    return;
  }
  walkTo(tx,ty,()=>arriveAt(tx,ty));
}
function flashCell(x,y,color){
  burst(x*TILE+60,y*TILE+60,color,8);
  Audio2.beep(180,0.06,'square',0.05);
}
function walkTo(tx,ty,cb){
  const path=findPath(MapScreen.px,MapScreen.py,tx,ty);
  if(!path){ toast('无法到达'); flashCell(tx,ty,'#e04a30'); return; }
  startWalk(path,cb);
}
function walkToAndFight(tx,ty){
  const path=findPath(MapScreen.px,MapScreen.py,tx,ty);
  if(!path){ toast('无法到达'); return; }
  const trimmed=path.slice(0,Math.max(0,path.length-1));
  startWalk(trimmed,()=>{
    const ent=liveEntityAt(tx,ty);
    if(ent&&ent.kind==='monster') goBattle(ent);
    else if(ent&&ent.kind==='warden') wardenDialog(ent);
    else arriveAt(tx,ty);
  });
}
function startWalk(path,cb){
  clearFlush();
  if(typeof MP!=='undefined'){ MP.reachTarget=null; if(MP.active) MP.stopAttack(); }
  if(!path||!path.length){ if(cb) cb(); return; }
  MapScreen.walking=true;
  MapScreen.queue=path.slice();
  MapScreen.onArrive=cb;
  guideAdvance(0);
  Audio2.step();
}
function clearFlush(){ MapScreen.queue=[]; MapScreen.walking=false; MapScreen.onArrive=null; }
function arriveAt(x,y){
  if(typeof MP!=='undefined'&&MP.active){ MP.arrive(liveEntityAt(x,y),x,y,cellAt(x,y)); return; }
  const ent=liveEntityAt(x,y);
  if(ent){
    if(ent.kind==='monster'){ goBattle(ent); return; }
    if(ent.kind==='warden'){ wardenDialog(ent); return; }
    if(ent.kind==='npc'){ openNpc(ent); return; }
    if(ent.kind==='storyNpc'){ talkStoryNpc(ent); return; }
    if(ent.kind==='instDoor'){ approachInstDoor(ent); return; }
    if(ent.kind==='door') return;
    if(ent.kind==='spawn') return;
    pickup(ent); return;
  }
  const cell=cellAt(x,y);
  if(cell===CELL.STAIR_UP){
    const left=liveMonsters().length;
    if(left>0){ toast('本层还有 '+left+' 只魔物未清，石阶尚未显现'); flashCell(x,y,'#e0aa3c'); Audio2.beep(220,0.07,'square',0.05); return; }
    if(lockedStoryNpc()){ toast('先与「'+lockedStoryNpc().name+'」谈谈再上楼吧'); flashCell(x,y,'#e0aa3c'); return; }
    changeFloor(1);
  }else if(cell===CELL.STAIR_DOWN){
    changeFloor(-1);
  }
}
function lockedStoryNpc(){
  if(MapScreen.fd.isDungeon) return null;
  return DB.story.npcs.find(n=>n.floor===MapScreen.floorNum&&!S.storyDone[n.id]&&!n.exchange) || null;
}
function changeFloor(delta){
  if(typeof MP!=='undefined'&&MP.active){ MP.onStairsButton(); return; }
  let nf=S.floor+delta;
  if(nf<1){ toast('已经是塔底了'); return; }
  if(nf>100){ toast('塔顶在更高处'); return; }
  // P4：29 层未清试炼洞窟时，石阶被门禁封住
  if(delta>0&&S.floor===TRIAL_FLOOR&&!MapScreen.fd.isDungeon&&!trialCleared()){
    toast('试炼洞窟尚未通关，石阶被石门封住','#e0aa3c');
    return;
  }
  if(delta>0&&!MapScreen.fd.isDungeon&&liveMonsters().length>0){ toast('本层还有 '+liveMonsters().length+' 只魔物未清，石阶尚未显现'); return; }
  if(!MapScreen.fd.isDungeon&&lockedStoryNpc()){ toast('先与「'+lockedStoryNpc().name+'」谈谈再上楼吧'); return; }
  if(delta>0&&S.floor===1) guideAdvance(2);
  const fade=document.getElementById('fade');
  fade.classList.add('on');
  Audio2.gate();
  setTimeout(()=>{
    const firstClear=nf>S.maxFloor;
    S.floor=nf;
    S.maxFloor=Math.max(S.maxFloor,nf);
    S.px=-1; S.py=-1;
    // P5：首登新楼层奖励，保证全 100 层金币足以点满天赋并保留余量
    if(firstClear) addGold(220);
    save();
    MapScreen.open({silent:false,entry:delta>0?'up':'down'});
    if(firstClear) setTimeout(()=>toast('首登第 '+nf+' 层 · 金币 +220','#f0c070'),700);
    fade.classList.remove('on');
  },380);
}

/* ---------- 交互 ---------- */
/* 宝箱等级：优先 level 字段，兼容旧数据的 itemId（1~99） */
function chestLevel(ent){
  const v=(ent&&(ent.level!=null?ent.level:ent.itemId));
  return clamp(Math.round(Number(v)||1),1,99);
}
/* 踩到/点开宝箱：立即结算并弹窗，避免「拾取后无声无息」 */
function openChestNow(level){
  const r=openChestRaw(level);
  const lines=[];
  if(r.gold) lines.push('金币 +'+fmt(r.gold));
  if(r.diamond) lines.push('钻石 +'+r.diamond);
  r.potions.forEach(p=>lines.push(potionDef(p.id).name+' ×'+p.count));
  r.keys.forEach(k=>lines.push(keyLabel(k.id)+' ×'+k.count));
  r.equips.forEach(id=>lines.push('装备「'+eqTpl(id).name+'」'));
  /* p65：真实踩箱路径与行囊开箱统一走 P63 开箱演出 */
  if(typeof P63!=='undefined'&&P63.chestReveal){
    P63.chestReveal({
      level:level, title:'宝 箱 开 启',
      sub:'Lv.'+level+' · '+P63.chestTheme(level).name+'宝箱',
      cards:P63.rewardCards(r,level),
      onClose:updateHUD
    });
    updateHUD();
    return;
  }
  toast('开启宝箱 Lv'+level);
  Screens.modal({
    title:'宝箱开启',sub:'Lv'+level,
    body:'<div style="font-size:27px;line-height:1.9;text-align:center;color:#e8d8bd">'+(lines.join('<br>')||'只有灰尘…')+'</div>',
    buttons:[{label:'收下'}]
  });
  updateHUD();
}
/* 自动探索中的宝箱：静默结算，不弹模态，避免挂机被卡住 */
function openChestSilent(level){
  const r=openChestRaw(level);
  const parts=[];
  if(r.gold) parts.push('+'+fmt(r.gold)+' 金');
  if(r.diamond) parts.push('+'+r.diamond+' 钻');
  r.potions.forEach(p=>parts.push(potionDef(p.id).name+' ×'+p.count));
  r.keys.forEach(k=>parts.push(keyLabel(k.id)+' ×'+k.count));
  r.equips.forEach(id=>parts.push('装备「'+eqTpl(id).name+'」'));
  toast('宝箱 Lv'+level+'：'+(parts.join(' · ')||'只有灰尘…'),'#ffc060');
  updateHUD();
}
function pickup(ent){
  const key=MapScreen.mapKey;
  const cx=ent.x*TILE+60, cy=ent.y*TILE+50;
  if(ent.kind==='equip'){
    const tpl=eqTpl(ent.tplId);
    const rolled=equipStats(tpl);
    const cur=S.equipped[tpl.type];
    let equippedNow=false;
    if(!cur || equipPower(rolled)>equipPower(cur.stats)*1.12){
      if(cur) addStack(cur);
      S.equipped[tpl.type]={kind:'equip',tplId:ent.tplId,stats:rolled,count:1};
      S.hp=Math.min(playerStats().hpMax,Math.max(S.hp,playerStats().hpMax*0.85));
      equippedNow=true;
    }else if(!addStack({kind:'equip',tplId:ent.tplId,stats:rolled,count:1})){
      toast('背包已满'); return;
    }
    toast((equippedNow?'已自动装备 ':'获得 ')+tpl.name,RARITY[tpl.rarity].color);
    floatText(cx,cy,'+ '+tpl.name,RARITY[tpl.rarity].color,26);
    burst(cx,cy+30,RARITY[tpl.rarity].color,14);
    Audio2.coin(); Audio2.magic();
  }else if(ent.kind==='potion'){
    const p=potionDef(ent.itemId||0);
    addPotion(ent.itemId||0,ent.count||1);
    toast('获得 '+p.name); floatText(cx,cy,'+ '+p.name,'#8ed178',24); burst(cx,cy+30,'#8ed178',10); Audio2.heal();
  }else if(ent.kind==='key'){
    addKey(ent.itemId||1,ent.count||1);
    toast('获得 '+keyLabel(ent.itemId||1)); floatText(cx,cy,'+ 钥匙',keyColor(ent.itemId||1),24); burst(cx,cy+30,keyColor(ent.itemId||1),10); Audio2.coin();
  }else if(ent.kind==='scroll'){
    addScroll(ent.scrollId||1,ent.count||1);
    toast('获得 '+scrollName(ent.scrollId||1)); burst(cx,cy+30,'#c58cff',10); Audio2.coin();
  }else if(ent.kind==='chest'){
    const lv=chestLevel(ent);
    floatText(cx,cy,'宝箱 Lv'+lv,'#ffc060',26);
    burst(cx,cy+30,'#ffc060',16);
    Audio2.coin();
    if(MapScreen.auto) openChestSilent(lv);
    else openChestNow(lv);
  }else if(ent.kind==='gold'){
    const mult=(MapScreen.fd&&MapScreen.fd.isDungeon&&typeof farmYieldNow==='function')?farmYieldNow():1;
    const gain=Math.max(1,Math.round((ent.count||0)*mult));
    addGold(gain); toast('金币 +'+fmt(gain)+(mult<1?'（连续进入 '+Math.round(mult*100)+'%）':''));
    floatText(cx,cy,'+'+fmt(gain)+' 金','#f0c070',30); burst(cx,cy+30,'#f0c070',12); Audio2.coin();
  }else if(ent.kind==='diamond'){
    addDiamond(ent.count||1); toast('钻石 +'+(ent.count||1));
    floatText(cx,cy,'+'+fmt(ent.count||1)+' 钻','#7fe8ff',30); burst(cx,cy+30,'#7fe8ff',14); Audio2.magic();
  }else if(ent.kind==='relic'){
    const r=DB.story.relics.find(r=>r.idx===ent.relicIdx);
    addRelic(ent.relicIdx||0);
    toast('获得遗物【'+(r?r.name:'遗物')+'】');
    burst(cx,cy+30,'#ffd590',16);
    if(!MapScreen.auto) Story.plaque({name:r?r.name:'遗物',kind:'relic',idx:ent.relicIdx||0,lines:r?[r.story]:['……']});
    Audio2.magic();
  }else if(ent.kind==='tablet'){
    const tb=DB.story.tablets.find(t=>t.idx===ent.tabletIdx);
    addTablet(ent.tabletIdx||0);
    toast('获得【'+(tb?tb.name:'石板')+'】');
    MapScreen.lastTablet={name:tb?tb.name:'石板',at:performance.now()};
    burst(cx,cy+30,'#ffe0a0',18);
    if(!MapScreen.auto) Story.plaque({name:tb?tb.name:'石板',kind:'tablet',idx:ent.tabletIdx||0,lines:tb?tb.lines:['……']});
    Audio2.magic();
  }
  markPicked(key,ent.uid);
  save();
  updateHUD();
}
function talkStoryNpc(ent){
  const npc=DB.story.npcs.find(n=>n.id===ent.storyId);
  if(!npc) return;
  if(S.storyDone[npc.id]){
    if(npc.exchange&&!S.relicExchanged) return talkExchange();
    toast('「'+npc.name+'」已无话可说');
    return;
  }
  if(npc.clearGate&&liveMonsters().length>0){
    MapScreen.dialogOpen=true;
    Story.dialog({
      name:npc.name,color:npc.color,npcId:npc.id,
      lines:[{n:npc.name,t:'吼……吼……吼……'},{n:'',t:'那已经不是人声了。恶念的雾一层层缠在他身上，他红着眼，认不出你。'},{n:'',t:'（把这一层的怪物清干净，他才能缓过来。）'}],
      onDone:()=>{ MapScreen.dialogOpen=false; }
    });
    return;
  }
  MapScreen.dialogOpen=true;
  Story.dialog({
    name:npc.name,color:npc.color,npcId:npc.id,
    lines:npc.lines,opts:npc.opts,post:npc.post,
    onChoice:(k,dwell)=>{
      S.votes.push({k,dwell:Math.round(dwell)});
      // P3：同一 NPC 只记一次；50/60/90 层重节点权重 2
      if(typeof logChoice==='function') logChoice(npc,k,dwell);
      else save();
    },
    onDone:()=>{
      MapScreen.dialogOpen=false;
      S.storyDone[npc.id]=true;
      save();
      afterStory(npc);
    }
  });
}
function afterStory(npc){
  if(npc.clearGate){
    toast('雾散了——「'+npc.name+'」缓过来了');
    Audio2.beep(880,0.14,'triangle',0.08);
  }
  if(npc.exchange){
    if(countRelics()>=DB.story.relics.length&&!S.relicExchanged){
      setTimeout(()=>talkExchange(true),400);
    }
  }
  updateHUD();
}
function talkExchange(force){
  const ex=DB.story.exchange;
  if(countRelics()<DB.story.relics.length&&!force){
    MapScreen.dialogOpen=true;
    Story.dialog({name:ex.name,color:ex.color,npcId:'yuannp',lines:[
      {n:ex.name,t:'前六队的八件遗物，你身上带着 '+countRelics()+' 件。'},
      {n:ex.name,t:'凑齐遗物再来找我，我把六队攒下的那套甲换给你。'}
    ],onDone:()=>{MapScreen.dialogOpen=false;}});
    return;
  }
  MapScreen.dialogOpen=true;
  Story.dialog({name:ex.name,color:ex.color,npcId:'yuannp',lines:ex.lines,onDone:()=>{
    MapScreen.dialogOpen=false;
    let removed=0;
    for(let i=S.bag.length-1;i>=0;i--){ if(S.bag[i].kind==='relic'){ removed+=S.bag[i].count; S.bag.splice(i,1);} }
    grantRainbowSet();
    S.relicExchanged=true; save(); updateHUD();
  }});
}
function grantRainbowSet(){
  const bySet=new Map();
  DB.equips.items.forEach(i=>{
    if(i.rarity===5&&i.setName){ if(!bySet.has(i.setName)) bySet.set(i.setName,[]); bySet.get(i.setName).push(i.id); }
  });
  const all=[...bySet.values()];
  if(!all.length){ toast('装备库中没有彩装'); return; }
  const set=pick(all);
  const name=eqTpl(set[0]).setName;
  const names=[];
  set.forEach(id=>{ if(addEquip(id)) names.push(eqTpl(id).name); });
  toast('获得彩色套装【'+name+'】'+(names.length===6?'（6件）':'（背包已满，部分未放入）'),'#ff7ad9');
  Audio2.win();
  burst(540,900,'#ff7ad9',30);
}
function openNpc(ent){
  const def=npcDef(ent.npcType||0);
  Screens.modal({
    title:def.name,
    sub:'塔中偶遇',
    body:'<div style="font-size:28px;line-height:1.8;color:#e8d8bd;text-align:center;padding:10px 0 6px">'+def.dialog+'</div>'+
      '<div style="font-size:23px;color:#e0aa54;text-align:center;margin-top:8px">赠予：'+(def.gift==='randomEquip'?'随机装备 ×1':'宝箱 ×1')+'</div>',
    buttons:[{label:'离开',cls:'ghost'},{label:'领取',cls:'gold',fn:()=>{
      if(def.gift==='randomEquip'){ const id=randomEquipForFloor(MapScreen.floorNum,2); addEquip(id); toast('获得 '+eqTpl(id).name); }
      else{ const lv=clamp(MapScreen.floorNum,1,99); addChest(lv,1); toast('获得 宝箱 Lv'+lv); }
      markPicked(MapScreen.mapKey,ent.uid); save(); updateHUD(); Audio2.coin();
    }}]
  });
}

/* 洞窟进入 */
/* P4：试炼洞窟入口。首次进入消耗 1 把绿钥匙；死亡/离开后门保留，可直接重进。 */
function enterTrialDialog(ent,auto){
  // P19-02：自动探索会在进洞淡出期间再次触发同一入口，这里直接挡住重复进入
  if(S.inDungeon) return;
  const p=trialProgress();
  if(trialCleared()){ toast('试炼洞窟已通关'); return; }
  const needKey=!p.entered;
  if(needKey&&keyCountNow(2)<=0){ toast('缺少绿色洞窟钥匙','#e0aa3c'); return; }
  const go=()=>{
    if(S.inDungeon) return;              // 同帧重复调用同样只进一次
    if(needKey){
      if(!consumeKey(2)){ toast('缺少绿色洞窟钥匙','#e0aa3c'); return; }
    }
    p.entered=true; p.attempts=(p.attempts||0)+1;
    save();
    enterDungeon({level:TRIAL_FLOOR,instIdx:null,caveKey:'trial29',trial:true});
  };
  if(auto){ go(); return; }
  /* p63：试炼洞窟面板与洞窟入口统一主题 */
  if(typeof P63!=='undefined'&&P63.cavePanel){
    P63.cavePanel({
      title:'试 炼 洞 窟',
      sub:(needKey?'绿色洞窟钥匙 ×1':'石门已开 · 可直接重进')+' · 第 29 层强制试炼',
      color:'#8ee67e',
      body:'洞内 9 只精英魔物与 1 只 BOSS 守着石阶，必须全部清完门才会永久消失。<br>'+
        (needKey?'首次进入消耗 1 把绿钥匙；之后可直接重进。':'洞内倒下会回到 29 层，可直接重进，不再消耗钥匙。'),
      cost:needKey?{kind:'key',id:2,color:'#5fe07a',label:'绿色洞窟钥匙 ×1'}:null,
      hint:'进入后生命继承当前状态',
      ok:'进 入 试 炼',cancel:'再准备一下',
      onOk:go
    });
    return;
  }
  Screens.confirm({
    title:'试炼洞窟',
    sub:(needKey?'绿色洞窟钥匙 ×1':'石门已开 · 可直接重进')+' · 第 29 层强制试炼',
    body:'<div style="font-size:25px;line-height:1.75;color:#cfbfa2;text-align:center">'+
      '洞内 9 只精英魔物与 1 只 BOSS 守着石阶。<br>必须全部清完，门才会永久消失。<br>'+
      (needKey?'首次进入消耗 1 把绿钥匙；之后可直接重进，不再消耗钥匙。':'洞内倒下会回到 29 层，可直接重进，不再消耗钥匙。')+'</div>',
    ok:'进入试炼',cancel:'再准备一下',
    onOk:go
  });
}
function enterCaveDialog(ent){
  const lv=ent.doorLevel||ent.level||1;
  const keyLv=clamp(Math.ceil(lv/20),1,6);
  if(keyCountNow(keyLv)<=0){ toast(keyLabel(keyLv)+'不足，无法进入洞窟'); return; }
  const go=()=>{
    if(!consumeKey(keyLv)){ toast(keyLabel(keyLv)+'不足'); return; }
    enterDungeon({level:lv,instIdx:null,caveKey:'cave'+ent.x+'_'+ent.y});
  };
  /* p63：洞窟进入面板统一主题，消耗钥匙以固定凭证条展示 */
  if(typeof P63!=='undefined'&&P63.cavePanel){
    P63.cavePanel({
      title:'洞 窟 · Lv.'+lv,
      sub:'精英魔物盘踞 · 掉落更丰厚',
      color:keyColor(keyLv),
      body:'钥匙不返还。洞内全是精英魔物，装备、宝箱与生命药水更丰厚；<br>离开后洞窟内的一切都会重置。',
      cost:{kind:'key',id:keyLv,color:keyColor(keyLv),label:keyLabel(keyLv)+' ×1 · 持有 '+keyCountNow(keyLv)},
      hint:'进入消耗 1 把'+keyLabel(keyLv),
      ok:'开 门 进 入',cancel:'再准备一下',
      onOk:go
    });
    return;
  }
  Screens.confirm({
    title:'进入洞窟',
    sub:keyLabel(keyLv)+' ×1 · 洞窟 Lv.'+lv,
    body:'<div style="font-size:25px;line-height:1.75;color:#cfbfa2;text-align:center">钥匙不返还；洞窟里全是精英魔物，<br>装备、宝箱与生命药水更丰厚。<br>离开后洞窟内的一切都会重置。</div>',
    ok:'进入',cancel:'取消',
    onOk:()=>{
      if(!consumeKey(keyLv)){ toast(keyLabel(keyLv)+'不足'); return; }
      enterDungeon({level:lv,instIdx:null,caveKey:'cave'+ent.x+'_'+ent.y});
    }
  });
}
/* p65：囚笼石门交互距离。贴身直接开面板；有距离时先走到最近的相邻格，
   到不了相邻格再尝试走到石门格；彻底不可达给出明确提示，避免“点了没反应”。 */
function approachInstDoor(ent){
  if(!ent) return;
  const me={x:MapScreen.px,y:MapScreen.py};
  if(me.x<0||me.y<0){ enterInstDialog(ent); return; }
  if(Math.max(Math.abs(me.x-ent.x),Math.abs(me.y-ent.y))<=1){ enterInstDialog(ent); return; }
  let best=null,bestLen=1e9;
  [[1,0],[-1,0],[0,1],[0,-1]].forEach(function(d){
    const x=ent.x+d[0], y=ent.y+d[1];
    if(!walkable(x,y)) return;
    const path=findPath(me.x,me.y,x,y);
    if(path&&path.length<bestLen){ bestLen=path.length; best={x:x,y:y}; }
  });
  if(best){ walkTo(best.x,best.y,function(){ enterInstDialog(liveEntityAt(ent.x,ent.y)||ent); }); return; }
  const path=findPath(me.x,me.y,ent.x,ent.y);
  if(path){ walkTo(ent.x,ent.y,function(){ enterInstDialog(liveEntityAt(ent.x,ent.y)||ent); }); return; }
  toast('无法到达囚笼石门');
  flashCell(ent.x,ent.y,'#e04a30');
}
function enterInstDialog(ent){
  const idx=ent.instIdx||0, def=INST_DUNGEONS[idx];
  if(!def) return;
  const scrollId=idx+1;
  if(countScroll(scrollId)<=0){ toast('缺少「'+scrollName(scrollId)+'」，无法进入'+def.name); return; }
  const go=()=>{
    if(!consumeScroll(scrollId)){ toast('缺少「'+scrollName(scrollId)+'」'); return; }
    enterDungeon({level:MapScreen.floorNum,instIdx:idx,caveKey:'inst'+idx});
  };
  /* p63：副本入口沿用洞窟面板主题，紫色囚笼色调 */
  if(typeof P63!=='undefined'&&P63.cavePanel){
    P63.cavePanel({
      title:def.name,
      sub:'副本 · 第 '+def.floor+' 层',
      color:'#c58cff',
      body:def.desc+'。<br>杀光所有怪物后整场刷新，可反复刷资源。',
      cost:{kind:'scroll',id:scrollId,color:'#c58cff',label:scrollName(scrollId)+' ×1 · 持有 '+countScroll(scrollId)},
      hint:'进入消耗 1 张卷轴',
      ok:'进 入 副 本',cancel:'再准备一下',
      onOk:go
    });
    return;
  }
  Screens.confirm({
    title:def.name,
    sub:scrollName(scrollId)+' ×1 · 第 '+def.floor+' 层副本',
    body:'<div style="font-size:25px;line-height:1.75;color:#cfbfa2;text-align:center">'+def.desc+'。<br>杀光所有怪物后整场刷新，可反复刷资源。</div>',
    ok:'进入',cancel:'取消',
    onOk:()=>{
      if(!consumeScroll(scrollId)){ toast('缺少「'+scrollName(scrollId)+'」'); return; }
      enterDungeon({level:MapScreen.floorNum,instIdx:idx,caveKey:'inst'+idx});
    }
  });
}
function enterDungeon(cfg){
  S.inDungeon={level:cfg.level,instIdx:cfg.instIdx,caveKey:cfg.caveKey,srcFloor:S.floor,seed:(Math.random()*2147483647)|0,wave:0,mainX:S.px,mainY:S.py,trial:!!cfg.trial};
  bumpFarmEntry(cfg.caveKey||('cave'+cfg.level));
  S.px=-1; S.py=-1;
  save();
  const fade=document.getElementById('fade');
  fade.classList.add('on');
  Audio2.gate();
  setTimeout(()=>{ MapScreen.open({silent:false}); fade.classList.remove('on'); },380);
}
/* P4：试炼洞窟全清 → 门永久消失 + 一次性奖励 */
function completeTrialCave(){
  const p=trialProgress();
  if(p.cleared) return;
  p.cleared=true; p.rewarded=true;
  S.sys.gate.unlocked.trial29=true;
  addGold(1800);
  addKey(2,1);
  addChest(TRIAL_FLOOR,1);
  save(); updateHUD();
  setTimeout(()=>{
    Screens.modal({
      title:'试炼洞窟 · 通关',
      sub:'第 29 层石门已永久消失',
      body:'<div style="font-size:26px;line-height:1.85;color:#e8d8bd;text-align:center">'+
        '最后一只魔物倒下，石门从中间裂开，<br>像一句终于说完的话。<br><br>'+
        '<b style="color:#ffd06a">一次性奖励</b><br>金币 +1,800 · 绿色洞窟钥匙 ×1 · 宝箱 Lv29 ×1</div>',
      ok:'收下'
    });
  },700);
}
/* P5：洞窟通关钥匙掉落 + 连续 3 次未掉必掉 */
function grantDungeonClearLoot(){
  const d=S.inDungeon;
  if(!d||d.trial) return;
  if(!S.sys) S.sys=defaultSys();
  if(!S.sys.pity) S.sys.pity={equip:0,rare:0,key:0};
  const keyLv=clamp(Math.ceil((d.srcFloor||S.floor||1)/20),1,6);
  S.sys.pity.key=(S.sys.pity.key||0)+1;
  const forced=S.sys.pity.key>=3;
  if(forced||Rng.chance(30)){
    addKey(keyLv,1);
    S.sys.pity.key=0;
    toast('洞窟通关 · 掉落 '+keyLabel(keyLv)+' ×1','#ffd06a');
  }else{
    toast('洞窟通关 · 未掉落钥匙（再 '+(3-S.sys.pity.key)+' 次必掉）','#c8b89a');
  }
  save(); updateHUD();
}
function leaveDungeon(){  if(!S.inDungeon) return;
  const d=S.inDungeon;
  S.inDungeon=null;
  S.px=d.mainX>=0?d.mainX:-1; S.py=d.mainY>=0?d.mainY:-1;
  save();
  const fade=document.getElementById('fade');
  fade.classList.add('on');
  setTimeout(()=>{ MapScreen.open({silent:true}); fade.classList.remove('on'); toast('离开了洞窟'); },360);
}

/* ---------- 100 层之锁 ---------- */
/* 开锁演出：石板路线与彩虹钥匙路线共用 */
function showLockOpened(viaKey){
  Audio2.gate(); Audio2.beep(990,0.14,'square',0.1);
  Story.plaque({
    name:'塔顶之锁',kind:'lock',idx:0,
    lines: viaKey ? [
      '你把彩虹钥匙插进锁孔。它没有齿，却在锁芯里化成一缕七色的光。',
      '锁面上十个空槽依次亮起，像是被那道光临时借了形状：「石板没凑齐也无妨——钥匙替你说了话。」',
      '「恶可封，不可杀；善可封，不可忘。账目两清，上去吧。」',
      '咔。塔顶的风灌进来，上面那东西的气息扑面而至。'
    ] : [
      '十块石板挨个贴上锁面，从上到下，一笔一笔亮了起来。',
      '锁芯深处传来一声很轻的叹息：「原来这些年被封住的，不止恶念。善念也在里头，陪它们熬了一百年。」',
      '「恶可封，不可杀；善可封，不可忘。十板俱全，账目两清——你带来了证明。」',
      '咔。塔顶的风灌进来，上面那东西的气息扑面而至。'
    ],
    onDone:()=>{
      toast('塔顶之锁开了');
      // P3：开锁后强制进入最终抉择；完成后再回到地图
      if(typeof Screens.finalChoice==='function'&&!(S.finalChoice&&S.finalChoice.locked)){
        Screens.finalChoice({onDone:()=>MapScreen.open({silent:true})});
      }else MapScreen.open({silent:true});
    }
  });
}
function openLockDialog(){
  const n=countTablets();
  const rainbow=countKey(6);
  if(n<10){
    // 彩虹钥匙作为备用开门手段：不必集齐石板，但会消耗一把
    if(rainbow>0){
      Screens.confirm({
        title:'塔顶之锁',sub:'石板 '+n+' / 10 · 彩虹钥匙 ×'+rainbow,
        body:'<div style="text-align:center;font-size:27px;line-height:1.8;color:#e8d8bd">石门中央的十个凹槽只亮了 '+n+' 个。<br>你的彩虹钥匙在袋里发着七色的光——<br>它能替石板说一次话，但只能用掉。</div>',
        ok:'使用彩虹钥匙',cancel:'再等等',
        onOk:()=>{
          if(!consumeKey(6)){ toast('彩虹钥匙不见了','#e0aa3c'); return; }
          S.lock100Open=true; save();
          showLockOpened(true);
        }
      });
      return;
    }
    Story.plaque({
      name:'塔顶之锁',kind:'lock',idx:0,
      lines:[
        '石门中央嵌着十个凹槽，现在只有 '+n+' 块石板亮着。',
        '守门人的声音从锁孔里漏出来，很轻：「十块石板，一块都不能少。凑齐了再来——让它们替你作证，你的刀，是为恶念出的，还是为善念守的。」',
        '（石板 '+n+' / 10 · 还差 '+(10-n)+' 块 · 门纹丝不动）',
        '（若有一把彩虹钥匙，也能替你开门——钥匙店有售）'
      ],
      onDone:()=>{ toast('石板不足：'+n+' / 10','#e0aa3c'); }
    });
    return;
  }
  Screens.confirm({
    title:'塔顶之锁',sub:'石板 10 / 10',
    body:'<div style="text-align:center;font-size:27px;line-height:1.8;color:#e8d8bd">十块石板都在发光。<br>把它们依次贴上锁面，石门就会开。</div>',
    ok:'贴上石板',cancel:'再等等',
    onOk:()=>{
      S.lock100Open=true; save();
      showLockOpened(false);
    }
  });
}
function scrollName(id){
  const d=INST_DUNGEONS[id-1];
  return d?d.name+'卷轴':'囚笼卷轴';
}

/* ---------- 层主挑战 ---------- */
function wardenDialog(ent){
  const m=ent.mon;
  const st=playerStats();
  const threat=threatOf(st,m,hpNow());
  const party=m.party||1;
  MapScreen.dialogOpen=true;
  const mask=Screens.modal({
    title:'层 主 · '+m.name,
    sub:MapScreen.floorNum+' 层 · '+(party>1?'双人试炼':'单人试炼')+' · 可选挑战',
    body:'<div class="wd-body">'+
        '<canvas id="wdCv" width="300" height="300"></canvas>'+
        '<div class="wd-info">'+
          '<div class="wd-lv">Lv.'+m.level+' · 区域「'+themeName(MapScreen.floorNum)+'」</div>'+
          '<div class="wd-stats">'+
            '<span>生命 <b>'+fmt(m.stats.hp)+'</b></span>'+
            '<span>攻击 <b>'+fmt(m.stats.atkMin)+'~'+fmt(m.stats.atkMax)+'</b></span>'+
            '<span>防御 <b>'+fmt(m.stats.defMin)+'~'+fmt(m.stats.defMax)+'</b></span>'+
            '<span>攻速 <b>'+m.stats.spd+'</b></span>'+
          '</div>'+
          '<div class="wd-threat" style="color:'+threat.color+'">'+threat.label+'</div>'+
        '</div>'+
      '</div>'+
      '<div class="wd-reward">击败可得：金币 '+fmt(m.gold)+' · 钻石 '+(1+m.bonusDiamond)+'~'+(3+m.bonusDiamond)+' · 精良以上装备 1 件'+(party>1?'（双人额外 1 件）':'')+'</div>'+
      '<div class="wd-hint">层主不计入本层清怪进度，也不挡上楼。单人档奖励较低，双人档数值更强、赏赐更厚。</div>',
    buttons:[
      {label:'暂 避',cls:'ghost'},
      {label:'挑 战',cls:'gold',fn:()=>{
        MapScreen.dialogOpen=false;
        setTimeout(()=>goBattle(ent),90);
      }}
    ],
    onClose:()=>{ MapScreen.dialogOpen=false; }
  });
  if(!mask) return;
  const cv=mask.querySelector('#wdCv');
  const wkey=Art.monImageKey(m);
  Art.ensure(wkey);          // 层主立绘优先拉取，不等全量队列
  const paint=(ts)=>{
    if(!cv||!cv.isConnected) return;
    const ctx=cv.getContext('2d');
    ctx.clearRect(0,0,300,300);
    const g=ctx.createRadialGradient(150,180,10,150,180,170);
    g.addColorStop(0,'rgba(120,80,36,.55)'); g.addColorStop(1,'rgba(8,5,4,0)');
    ctx.fillStyle=g; ctx.fillRect(0,0,300,300);
    if(!Art.drawCutout(ctx,wkey,150,296,286,0,{})){
      // 未就绪：骨架 + 同族矢量剪影，绝不出现空白框
      Art.drawSkeleton(ctx,10,42,280,236,(ts||performance.now())/1000,'立绘载入中…');
      Art.drawMonster(ctx,150,150,196,m,0,{});
    }
  };
  paint();
  document.addEventListener('art:one',e=>{ if(e.detail&&e.detail.key===wkey) paint(); });
  document.addEventListener('art:ready',()=>paint());
}

/* ---------- 战斗 ---------- */
function goBattle(ent){
  clearStaleUI();
  if(MapScreen.dialogOpen||BattleScreen.active||MapScreen.pendingFight) return;
  // 塔锁：未开锁不能打最终 BOSS
  if(ent.mon&&ent.mon.tier===3&&!MapScreen.fd.isDungeon&&!S.lock100Open){
    toast('塔顶之门被锁住了：集齐 10 块石板才能挑战最终 BOSS（当前 '+countTablets()+'/10）','#e0aa3c');
    return;
  }
  // P3：开锁后必须先做最终抉择；老档首次点 BOSS 也在这里补弹
  if(ent.mon&&ent.mon.tier===3&&!MapScreen.fd.isDungeon&&S.lock100Open&&!(S.finalChoice&&S.finalChoice.key)){
    toast('塔顶的答案还没定下——先做出你的最终抉择','#e0aa3c');
    MapScreen.dialogOpen=true;
    Screens.finalChoice({allowLater:true,onDone:()=>{ MapScreen.dialogOpen=false; }});
    return;
  }
  clearFlush();
  save();
  // 先在地图上打出一记角色攻击（朝向 + 各自特效），再进入战斗画面
  const ddx=ent.x-MapScreen.px, ddy=ent.y-MapScreen.py;
  mapPlayAttack(Math.abs(ddx)>=Math.abs(ddy)?(ddx>=0?'right':'left'):(ddy>=0?'down':'up'));
  mapSoloFx(ent);
  MapScreen.pendingFight=true;
  const openIt=()=>{
    MapScreen.pendingFight=false;
    if(!MapScreen.running) return;
    // 兜底：战斗初始化若抛错，必须把 active 复位，否则整局点击都会被判定为「战斗中」
    try{
      BattleScreen.open({
        monster:ent.mon, uid:ent.uid, mapKey:MapScreen.mapKey,
        rewardFloor:ent.rewardFloor||MapScreen.floorNum,
        isBoss:!!ent.boss, dungeonDoor:MapScreen.fd.isDungeon,
        onDone:(win)=>{
          if(win){
            markMonsterDead(MapScreen.mapKey,ent.uid);
            save();
            if(S.floor===1&&!MapScreen.fd.isDungeon) guideAdvance(1);
            if(MapScreen.fd.isDungeon){
              const left=liveMonsters().length;
              if(left===0){
                if(S.inDungeon&&S.inDungeon.trial) completeTrialCave();
                else{
                  S.inDungeon.wave=(S.inDungeon.wave||0)+1;
                  grantDungeonClearLoot();
                }
                save();
              }
            }else if(liveMonsters().length===0&&typeof Hooks!=='undefined'){
              Hooks.emit('floor:cleared',{floor:S.floor,dungeon:false});
            }
            burst(ent.x*TILE+60,ent.y*TILE+60,'#ffd590',18);
          }
          updateHUD();
        }
      });
    }catch(err){
      BattleScreen.active=false;
      BattleScreen.ended=true;
      console.error('战斗初始化失败',err);
      toast('战斗初始化失败，请再点一次','#f0463a');
    }
  };
  setTimeout(openIt,330);
}

/* ---------- 自动探索（三策略：稳健 / 速通 / 贪拾） ---------- */
const AUTO_MODES={
  steady:{name:'稳 健',desc:'避开致命敌人，自动喝药，清怪与拾取兼顾'},
  rush:{name:'速 通',desc:'只求最快上楼，不绕路捡东西，血量见底才喝药'},
  loot:{name:'贪 拾',desc:'先把本层宝物捡干净，再回头清怪上楼'}
};
function autoDialog(){
  if(MapScreen.auto){ toggleAuto(); return; }
  Screens.modal({
    title:'自 动 探 索',sub:'选择一种探索策略',
    body:'<div style="display:flex;flex-direction:column;gap:16px">'+
      Object.keys(AUTO_MODES).map(k=>{
        const m=AUTO_MODES[k];
        const on=(S.autoMode||'steady')===k;
        return '<div class="auto-opt'+(on?' on':'')+'" data-mode="'+k+'">'+
          '<div class="ao-name">'+m.name+(on?' · 当前':'')+'</div>'+
          '<div class="ao-desc">'+m.desc+'</div></div>';
      }).join('')+
      '</div>',
    buttons:[{label:'取消',cls:'ghost'}]
  });
  const mask=document.querySelector('.modal-mask');
  if(!mask) return;
  mask.querySelectorAll('[data-mode]').forEach(elx=>{
    elx.onclick=()=>{
      const k=elx.dataset.mode;
      MapScreen.autoMode=k; S.autoMode=k; save();
      hideLayer(mask); unlockUI();
      MapScreen.auto=true; MapScreen.autoTimer=0.2;
      Audio2.click();
      toast('自动探索 · '+AUTO_MODES[k].name.replace(/\s/g,''));
      updateHUD();
    };
  });
}
function toggleAuto(){
  MapScreen.auto=!MapScreen.auto;
  toast(MapScreen.auto?('自动探索 · '+AUTO_MODES[MapScreen.autoMode||'steady'].name.replace(/\s/g,'')):'自动探索：关闭');
  updateHUD();
  if(MapScreen.auto){ MapScreen.autoTimer=0.4; MapScreen.lastTablet=null; }
}
/* 统一停机出口：任何自动停止都必须给出原因，避免无提示停住 */
function stopAuto(reason){
  MapScreen.auto=false;
  if(typeof BattleScreen!=='undefined') BattleScreen.autoAfter=false;
  if(reason){
    let msg='自动探索已停止：'+reason;
    const lt=MapScreen.lastTablet;
    if(reason==='剩余敌人过于危险'&&lt&&performance.now()-lt.at<20000){
      msg='石板「'+lt.name+'」已收下；'+reason+'，自动探索已停止';
    }
    toast(msg,'#e0aa3c');
  }
  updateHUD();
}
function updateAuto(dt){
  if(!MapScreen.auto) return;
  clearStaleUI();
  // 开战有 330ms 的准备窗口：这段时间不能判定「没有安全目标」而停掉挂机
  if(Screens.modalOpen||MapScreen.dialogOpen||BattleScreen.active||MapScreen.pendingFight) return;
  MapScreen.autoTimer-=dt;
  if(MapScreen.autoTimer>0) return;
  MapScreen.autoTimer=0.55;
  if(MapScreen.walking) return;
  const mode=MapScreen.autoMode||S.autoMode||'steady';
  const st=playerStats();
  const healAt=mode==='loot'?0.55:mode==='rush'?0.3:0.45;
  if(hpNow()<st.hpMax*healAt){
    // 自动喝药：优先刚好补满的低阶药
    const need=st.hpMax-hpNow();
    let best=-1,bestScore=Infinity;
    for(let i=0;i<S.bag.length;i++){
      const b=S.bag[i];
      if(b.kind!=='potion') continue;
      const p=potionDef(b.id||0);
      const score=Math.abs(p.heal-need)<need*0.3?-1e9:Math.abs(p.heal-need);
      if(score<bestScore){ bestScore=score; best=i; }
    }
    if(best>=0){ const r=usePotionAt(best); if(r){ toast('自动服药 +'+fmt(r.healed)); Audio2.heal(); updateHUD(); } }
  }
  if(hpNow()<st.hpMax*0.18){ stopAuto('生命过低且无药'); return; }
  const ms=liveMonsters();
  const hasPotion=countOf('potion')>0;
  const safe=ms.filter(m=>{
    const th=threatOf(st,m.mon,hpNow());
    if(mode==='rush') return th.key!=='red'&&(th.key!=='orange'||hpNow()>st.hpMax*0.6);
    return th.key!=='red'&&(th.key!=='orange'||hasPotion);
  });
  const distOf=e=>Math.abs(e.x-MapScreen.px)+Math.abs(e.y-MapScreen.py);
  const items=MapScreen.entities.filter(e=>!isGone(e)&&!['monster','warden','npc','storyNpc','door','instDoor','spawn','stair_up','stair_down'].includes(e.kind));
  items.sort((a,b)=>distOf(a)-distOf(b));
  const goItem=()=>{
    for(const it of items.slice(0,6)){
      const path=findPath(MapScreen.px,MapScreen.py,it.x,it.y);
      if(path){ startWalk(path,()=>arriveAt(it.x,it.y)); return true; }
    }
    return false;
  };
  const goMonster=()=>{
    if(!safe.length) return false;
    safe.sort((a,b)=>distOf(a)-distOf(b));
    const m=safe[0];
    const path=findPath(MapScreen.px,MapScreen.py,m.x,m.y);
    if(path){ walkToAndFight(m.x,m.y); return true; }
    return false;
  };
  if(mode==='loot'){ if(goItem()) return; if(goMonster()) return; }
  else if(mode==='steady'){ if(goMonster()) return; if(goItem()) return; }
  else { if(goMonster()) return; } // 速通：只清怪（清完才能上楼），不捡东西
  // P4：29 层门禁未满足时，自动探索直接寻路进试炼洞窟，不在楼梯口空转
  if(!MapScreen.fd.isDungeon&&S.floor===TRIAL_FLOOR&&!trialCleared()){
    // P19-02：进洞淡出（380ms）期间 S.inDungeon 已写入但地图还没切换，
    // 这里必须停下，否则同一轮自动探索会再次触发入口，attempts 被加两次
    if(S.inDungeon) return;
    const gate=MapScreen.entities.find(e=>e.kind==='trialGate'&&!isGone(e));
    if(gate){
      const pProg=trialProgress();
      if(!pProg.entered&&countKey(2)<=0){ stopAuto('缺少绿色洞窟钥匙'); return; }
      const nbs=[[gate.x,gate.y-1],[gate.x-1,gate.y],[gate.x+1,gate.y],[gate.x,gate.y+1]]
        .filter(([x,y])=>walkable(x,y))
        .sort((a,b)=>(Math.abs(a[0]-MapScreen.px)+Math.abs(a[1]-MapScreen.py))-(Math.abs(b[0]-MapScreen.px)+Math.abs(b[1]-MapScreen.py)));
      for(const [x,y] of nbs){
        const p=findPath(MapScreen.px,MapScreen.py,x,y);
        if(p){ startWalk(p,()=>enterTrialDialog(gate,true)); return; }
      }
      stopAuto('试炼洞窟入口被挡住'); return;
    }
  }
  if(ms.length){ stopAuto('剩余敌人过于危险'); return; }
  if(lockedStoryNpc()){ stopAuto('前方有故人'); return; }
  if(MapScreen.fd.isDungeon){
    if(MapScreen.fd.portal){ startWalk(findPath(MapScreen.px,MapScreen.py,MapScreen.fd.portal.x,MapScreen.fd.portal.y)||[],()=>leaveDungeon()); }
    else leaveDungeon();
    return;
  }
  if(MapScreen.fd.stairUp){
    const p=findPath(MapScreen.px,MapScreen.py,MapScreen.fd.stairUp.x,MapScreen.fd.stairUp.y);
    if(p){ startWalk(p,()=>changeFloor(1)); return; }
  }
  stopAuto('本层已探索完毕');
}
