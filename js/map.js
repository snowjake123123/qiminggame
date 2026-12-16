/* 地图：渲染 / 寻路 / 交互 / 洞窟 / 自动探索 */
const TILE = 120;
const CELL = {FLOOR:0,WALL:1,DOOR:2,STAIR_UP:3,STAIR_DOWN:4,WATER:5,LOCK:7};
const MapScreen = {
  root:null, mapKey:null, fd:null, entities:[], doors:{}, floorNum:1,
  px:0, py:0, hx:0, hy:0, dir:'down', walking:false, queue:[], onArrive:null,
  cam:{x:0,y:0}, t:0, particles:[], floats:[], shake:0, last:0, raf:0,
  auto:false, autoTimer:0, dialogOpen:false, torches:[], decor:[], intro:false,
  dungeon:null, running:false, threatWarned:false
};

function mapView(){
  const f=MapScreen.fd;
  const mapW=f.cols*TILE, mapH=f.rows*TILE;
  // 地图可用区域：上方留给楼层标题，下方留给 HUD。
  // 缩放同时受宽高约束，保证整层都落在 HUD 上方——任何可见格子都能点到。
  const topM=110, botM=1600, availH=botM-topM;
  const z=clamp(Math.min(1080/mapW,availH/mapH),0.3,1.42);
  const sw=mapW*z, sh=mapH*z;
  const ox=(1080-sw)/2;
  const oy=topM+(availH-sh)/2;
  return {ox,oy,mapW,mapH,sw,sh,z};
}
function cellAt(x,y){ return MapScreen.fd.cells[y*MapScreen.fd.cols+x]; }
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
  if(e.kind==='spawn') return true;
  if(e.kind==='instDoor'||e.kind==='door') return false;
  if(e.kind==='stair_up'||e.kind==='stair_down') return false;
  if(e.kind==='monster') return isMonsterDead(MapScreen.mapKey,e.uid);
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
  return MapScreen.entities.filter(e=>e.kind==='monster'&&!isMonsterDead(MapScreen.mapKey,e.uid));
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
      entities.push({uid:e.eid,kind:'monster',x:e.x,y:e.y,mon,rewardFloor:n});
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
  if(!stairUp && stairDown) stairUp=null;
  const locks=[];
  for(let y=0;y<rows;y++)for(let x=0;x<cols;x++){
    if(cells[y*cols+x]===CELL.LOCK) locks.push({x,y});
  }
  return {
    key:String(n), floor:n, cols, rows, cells, entities, doors, stairUp, stairDown, locks,
    name:fd.name, wallMat:fd.wallMat||'stone', groundMat:fd.groundMat!=null?fd.groundMat:3, groundVar:fd.groundVar||1,
    theme:themeOf(n), isDungeon:false
  };
}

/* 洞窟 / 副本 */
function makeCave(level, srcFloor, seed, instIdx, wave){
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
  const key=(instIdx!=null?('inst:'+instIdx):('cave:'+level))+':'+(wave||0);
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
  const refStats=floorMon.length?monsterStatsFromEntity(floorMon[0]):null;
  const base=refStats||{hp:400,atkMin:20,atkMax:26,defMin:4,defMax:7,spd:6,crit:0,luk:0};
  const factor=isInst?1.25:1.12;
  const monCount=isInst?6:clamp(3+Math.round(level*0.6),4,9);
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
    entities.push({uid:uid++,kind:'monster',x:c.x,y:c.y,rewardFloor:srcFloor,mon:{
      name:skin.name,sprite:skin.sprite,tier:0,level:Math.max(1,Math.round(srcFloor*0.9)),
      stats,gold:Math.round((10+srcFloor*3.4)*(isInst?1.2:1)),drop:isInst?instDrops[instIdx]:'drop:dungeon',
      diamondChance:isInst?0:8,diamondMin:1,diamondMax:1,equipChance:isInst?0:30,theme:theme
    }});
  }
  // BOSS：优先复用本层区域 BOSS 的数值基准
  const bossEnt=floorDef.entities.find(e=>e.kind==='monster'&&(e.tier||0)>=2);
  const bossBase=bossEnt?monsterStatsFromEntity(bossEnt):{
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
  entities.push({uid:uid++,kind:'monster',x:bc.x,y:bc.y,rewardFloor:srcFloor,mon:{
    name:big.name,sprite:big.sprite,tier:2,bossLabel:isInst?'副本 BOSS':'洞窟 BOSS',
    level:Math.round(srcFloor*1.2),stats:bossStats,gold:Math.round((10+srcFloor*3.4)*3.2),
    drop:isInst?instDrops[instIdx]:'drop:t2',diamondChance:100,diamondMin:2,diamondMax:6,equipChance:100,theme:theme
  },boss:true});
  // 物资
  const piles=isInst?rand(3,5):rand(2,4);
  for(let i=0;i<piles;i++){
    const c=nextCell();
    if(isInst){
      if(instIdx===1||instIdx===6){
        const lo=instIdx===1?[150,350]:[800,1500];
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
    name:isInst?INST_DUNGEONS[instIdx].name:('洞窟 Lv.'+level),
    wallMat:layout&&layout.wallMat?layout.wallMat:'graystone',
    groundMat:layout&&layout.groundMat!=null?layout.groundMat:2,
    groundVar:layout&&layout.groundVar?layout.groundVar:1,
    theme:themeOf(srcFloor),isDungeon:true,portal,spawn,
    instIdx:instIdx!=null?instIdx:null,caveLevel:level
  };
}

/* 进入地图 */
MapScreen.open = function(opts){
  opts=opts||{};
  const rebuild=()=>{
    if(S.inDungeon){
      const d=S.inDungeon;
      const f=makeCave(d.level,d.srcFloor,d.seed,d.instIdx,d.wave||0);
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
    if(S.px<0||S.py<0||!walkable(S.px,S.py)){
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
    MapScreen.px=S.px; MapScreen.py=S.py;
    MapScreen.hx=(S.px+0.5)*TILE; MapScreen.hy=(S.py+0.5)*TILE;
    MapScreen.torches=findTorches();
    MapScreen.decor=findDecor();
    MapScreen.particles=[];
    MapScreen.floats=[];
    MapScreen.queue=[]; MapScreen.walking=false; MapScreen.onArrive=null;
    MapScreen.threatWarned=false;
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
  Audio2.setMood(MapScreen.dungeon?'tower':(S.floor>=100?'boss':'region'+themeOf(S.floor)));
  save();
  if(!opts.silent){
    showFloorIntro();
  }
  guideRender();
  updateHUD();
};
/* ---------- 新手引导（第 1 层三步气泡） ---------- */
const GUIDE_TEXT=[
  '点一下地面，笙会自己寻路走过去',
  '点击冒红光的魔物，进入实时战斗',
  '清光本层魔物，石阶显现，踩上去继续向上'
];
function guideRender(){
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
  if(MapScreen.root) MapScreen.root.remove();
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
  for(let y=0;y<f.rows;y++)for(let x=0;x<f.cols;x++){
    if(f.cells[y*f.cols+x]!==CELL.FLOOR) continue;
    const h=hashXY(x,y,91);
    if(h>0.87) out.push({x,y,type:Math.floor(hashXY(x,y,53)*5)});
  }
  return out;
}

/* ---------- HUD ---------- */
function buildMapDOM(){
  if(MapScreen.root) MapScreen.root.remove();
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
  root.addEventListener('click',e=>{
    const b=e.target.closest('[data-act]');
    if(!b) return;
    Audio2.click();
    const a=b.dataset.act;
    if(a==='bag') Screens.bag();
    else if(a==='shop') Screens.shop();
    else if(a==='set') Screens.settings();
    else if(a==='floors') Screens.floorSelect();
    else if(a==='leave') leaveDungeon();
    else if(a==='auto') autoDialog();
  });
  // 点击地图：整屏兜底绑定（#world 被 #ui 覆盖，直接绑 canvas 收不到事件）
  root.addEventListener('pointerdown',e=>{
    if(e.target.closest('[data-act],.hud-panel,.map-top,.map-bottom,#guideBox')) return;
    onWorldTap(e);
  });
  window.HUDRefresh=updateHUD;
  updateHUD();
}
function updateHUD(){
  if(!MapScreen.root) return;
  const st=playerStats();
  const hp=hpNow();
  const fill=MapScreen.root.querySelector('#hpFill');
  const txt=MapScreen.root.querySelector('#hpTxt');
  if(fill){ fill.style.width=clamp(hp/st.hpMax*100,0,100)+'%'; }
  if(txt){ txt.textContent=fmt(hp)+' / '+fmt(st.hpMax); }
  const stats=MapScreen.root.querySelector('#hudStats');
  if(stats){
    stats.innerHTML=
      chip('金',fmt(S.gold),'#f0c070')+
      chip('钻',String(S.diamond),'#7fe8ff')+
      chip('攻',fmt(st.atkMin)+'~'+fmt(st.atkMax),'#ffb08a')+
      chip('防',fmt(st.defMin)+'~'+fmt(st.defMax),'#a8c8ff')+
      chip('钥',String(S.bag.filter(b=>b.kind==='key').reduce((a,b)=>a+b.count,0)),'#e8e0c8')+
      chip('石',countTablets()+'/10',countTablets()>=10?'#ffd06a':'#c8b89a');
  }
  const ab=MapScreen.root.querySelector('#autoBtn');
  if(ab){
    ab.classList.toggle('auto-on',MapScreen.auto);
    const md=AUTO_MODES[MapScreen.autoMode||S.autoMode||'steady'];
    ab.textContent=MapScreen.auto?('自动中 · '+md.name.replace(/\s/g,'')):('自动探索 · '+md.name.replace(/\s/g,''));
  }
}
function chip(k,v,color){
  return '<div class="chip"><span style="color:'+color+'">'+k+'</span><b>'+v+'</b></div>';
}
function showFloorIntro(){
  if(!MapScreen.root) return;
  const isD=!!MapScreen.fd.isDungeon;
  const div=document.createElement('div');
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
  updateWalk(dt);
  updateAuto(dt);
  updateParticles(dt);
  renderMap(dt);
  MapScreen.raf=requestAnimationFrame(mapLoop);
}
function updateWalk(dt){
  if(!MapScreen.walking||!MapScreen.queue.length) return;
  const step=MapScreen.queue[0];
  const tx=(step.x+0.5)*TILE, ty=(step.y+0.5)*TILE;
  const dx=tx-MapScreen.hx, dy=ty-MapScreen.hy;
  const dist=Math.hypot(dx,dy);
  const speed=680;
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
    if(Math.random()<0.35) addParticle(MapScreen.hx+(Math.random()-0.5)*30,MapScreen.hy+40,{vx:0,vy:-8,life:0.4,size:2.5,color:'rgba(210,180,140,.5)'});
  }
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
  // 背景
  const bg=ctx.createLinearGradient(0,0,0,1920);
  bg.addColorStop(0,'#070504'); bg.addColorStop(.5,'#0d0907'); bg.addColorStop(1,'#050303');
  ctx.fillStyle=bg; ctx.fillRect(0,0,1080,1920);
  // 地图外环境光（随区域主题变化）
  const ts=themeStyle(MapScreen.floorNum);
  const amb=ctx.createRadialGradient(540,780,60,540,780,760);
  amb.addColorStop(0,'rgba('+ts.glow+','+ts.glowA+')'); amb.addColorStop(1,'rgba('+ts.glow+',0)');
  ctx.fillStyle=amb; ctx.fillRect(0,0,1080,1920);
  ctx.translate(view.ox+(Math.random()-0.5)*wob, view.oy+(Math.random()-0.5)*wob);
  ctx.scale(view.z,view.z);
  if(MapScreen.shake>0) MapScreen.shake=Math.max(0,MapScreen.shake-dt*22);

  const left=-view.ox/view.z, top=-view.oy/view.z;
  const x0=Math.max(0,Math.floor(left/TILE)-1), x1=Math.min(f.cols,Math.ceil((left+1080/view.z)/TILE)+1);
  const y0=Math.max(0,Math.floor(top/TILE)-1), y1=Math.min(f.rows,Math.ceil((top+1920/view.z)/TILE)+1);
  // 地块
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
    const cell=f.cells[y*f.cols+x];
    const px=x*TILE, py=y*TILE;
    if(cell===CELL.WALL){
      Art.drawTile(ctx,'wall',px,py,TILE,{mat:f.isDungeon?f.wallMat:ts.wall,v:Math.floor(hashXY(x,y,3)*3)});
    }else if(cell===CELL.WATER){
      Art.drawTile(ctx,'water',px,py,TILE,{});
    }else{
      Art.drawTile(ctx,'floor',px,py,TILE,{gi:f.isDungeon?f.groundMat:ts.ground,v:Math.floor(hashXY(x,y,5)*4)});
      if(cell===CELL.DOOR){
        // 门嵌在墙里：画一个壁龛
        ctx.fillStyle='rgba(0,0,0,.55)'; ctx.fillRect(px+12,py+4,TILE-24,TILE-8);
      }
      if(cell===CELL.LOCK){
        ctx.fillStyle='rgba(0,0,0,.55)'; ctx.fillRect(px,py,TILE,TILE);
      }
    }
    // 墙脚阴影
    if(cell===CELL.WALL && y+1<f.rows && f.cells[(y+1)*f.cols+x]!==CELL.WALL){
      const g=ctx.createLinearGradient(0,py+TILE,0,py+TILE+26);
      g.addColorStop(0,'rgba(0,0,0,.42)'); g.addColorStop(1,'rgba(0,0,0,0)');
      ctx.fillStyle=g; ctx.fillRect(px,py+TILE,TILE,26);
    }
  }
  // 区域色调叠加：让十个区域的色温明显不同
  ctx.save();
  ctx.globalCompositeOperation='lighter';
  const grade=ctx.createLinearGradient(0,0,0,view.mapH);
  grade.addColorStop(0,'rgba('+ts.glow+',0.055)');
  grade.addColorStop(.55,'rgba('+ts.glow+',0.03)');
  grade.addColorStop(1,'rgba('+ts.glow+',0.05)');
  ctx.fillStyle=grade; ctx.fillRect(0,0,view.mapW,view.mapH);
  ctx.restore();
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
  // 地图边框
  drawMapFrame(ctx,view);

  function drawHero(){
    Art.drawHero(ctx,(MapScreen.hx),(MapScreen.hy),132,MapScreen.t,MapScreen.dir,{walk:MapScreen.walking});
  }
}
function drawEntity(ctx,e){
  const px=e.x*TILE, py=e.y*TILE;
  const t=MapScreen.t;
  if(e.kind==='monster'){
    const m=e.mon;
    const size=m.tier>=2?188:m.tier>=1?160:132;
    const dead=isMonsterDead(MapScreen.mapKey,e.uid);
    if(dead) return;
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
    if(m.tier>0){
      ctx.fillStyle='rgba(0,0,0,.55)'; ctx.fillRect(px+16,py+6,TILE-32,8);
      ctx.fillStyle='#d24a34'; ctx.fillRect(px+17,py+7,(TILE-34),6);
    }
    // 名字
    ctx.font='bold 20px "Noto Serif CJK SC",serif';
    ctx.textAlign='center';
    const pre=m.bossLabel||(m.tier>0?tierLabel(m.tier):'');
    const label=(pre?pre+' · ':'')+m.name;
    const lw=ctx.measureText(label).width;
    const lx=clamp(px+60,lw/2+8,MapScreen.fd.cols*TILE-lw/2-8);
    ctx.fillStyle='rgba(8,5,4,.62)';
    rrect(ctx,lx-lw/2-8,py-34,lw+16,27,6); ctx.fill();
    ctx.fillStyle=threat.color; ctx.fillText(label,lx,py-13);
    if(m.tier>0){
      ctx.font='16px "Noto Serif CJK SC",serif';
      ctx.strokeText('Lv.'+m.level,px+60,py+128);
      ctx.fillStyle='#e8d8b8'; ctx.fillText('Lv.'+m.level,px+60,py+128);
    }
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
  if(e.kind==='door') return;
  if(e.kind==='spawn'||e.kind==='stair_up'||e.kind==='stair_down') return;
  // 物品
  const bob=Math.sin(t*2.6+e.uid)*4;
  const cx=px+60, cy=py+62+bob;
  let kind='bag',meta={},label='',sub='',color='#ffd88a';
  if(e.kind==='equip'){
    const tpl=eqTpl(e.tplId);
    kind='equip'; meta={type:tpl.type,rarity:tpl.rarity}; label=tpl.name; color=RARITY[tpl.rarity].color;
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
    kind='chest'; label='宝箱 Lv'+(e.itemId||1); color='#ffc060';
    glow(ctx,cx,cy,50,'rgba(255,190,90,ALPHA)',0.5);
  }else if(e.kind==='scroll'){
    kind='scroll'; label='囚笼卷轴'; color='#c58cff';
    glow(ctx,cx,cy,44,'rgba(190,130,255,ALPHA)',0.45);
  }else if(e.kind==='relic'){
    kind='relic'; label='遗物'; color='#ffd590';
    glow(ctx,cx,cy,54,'rgba(255,220,150,ALPHA)',0.5);
  }else if(e.kind==='tablet'){
    kind='tablet'; label='石板'; color='#e8dcc0';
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
  }else{ // 烛台
    ctx.fillStyle='rgba(20,14,10,.8)'; ctx.fillRect(px+57,py+64,6,22);
    ctx.fillStyle='rgba(232,210,160,.8)'; ctx.fillRect(px+58,py+54,4,10);
    glow(ctx,px+60,py+50,22,'rgba(255,170,70,ALPHA)',0.5);
    ctx.fillStyle='rgba(255,220,150,'+(0.7+Math.sin(t*9+d.x)*0.2)+')';
    ctx.beginPath(); ctx.ellipse(px+60,py+48,3,6,0,0,7); ctx.fill();
  }
  ctx.restore();
}
function drawTorch(ctx,x,y){
  const t=MapScreen.t;
  const fl=Math.sin(t*9+x*0.1)*0.18+Math.sin(t*13.7+y)*0.1;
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
function drawFog(ctx,view){
  const t=MapScreen.t;
  const left=-view.ox/view.z, top=-view.oy/view.z;
  const w=1080/view.z, h=1920/view.z;
  const ts=themeStyle(MapScreen.floorNum);
  ctx.save();
  for(let i=0;i<3;i++){
    const y=top+((t*(9+i*4)+i*500)%(h+300))-150;
    const g=ctx.createLinearGradient(0,y,0,y+300);
    g.addColorStop(0,'rgba('+ts.glow+',0)');
    g.addColorStop(.5,'rgba('+ts.glow+','+(0.028+i*0.008)+')');
    g.addColorStop(1,'rgba('+ts.glow+',0)');
    ctx.fillStyle=g; ctx.fillRect(left-200,y,w+400,300);
  }
  // 尘埃/火星
  if(Math.random()<0.5){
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
  if(MapScreen.particles.length>220) MapScreen.particles.shift();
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
  const tx=Math.floor(((cx-view.ox)/view.z)/TILE), ty=Math.floor(((cy-view.oy)/view.z)/TILE);
  if(!inBounds(tx,ty)) return;
  const cell=cellAt(tx,ty);
  if(cell===CELL.LOCK&&!S.lock100Open){ openLockDialog(); return; }
  if(cell===CELL.WALL||cell===CELL.WATER){ flashCell(tx,ty,'#e04a30'); return; }
  const ent=liveEntityAt(tx,ty);
  if(ent){
    if(ent.kind==='door'){ enterCaveDialog(ent); return; }
    if(ent.kind==='instDoor'){ enterInstDialog(ent); return; }
    if(ent.kind==='monster'){
      const st=playerStats();
      const threat=threatOf(st,ent.mon,hpNow());
      // 点击即开战，不再弹二次确认（确认框会让玩家误以为「点了没反应」）；致命只提示
      if(threat.key==='red') toast('致命威胁 · 开战后可随时撤退','#f0463a');
      walkToAndFight(tx,ty);
      return;
    }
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
    else arriveAt(tx,ty);
  });
}
function startWalk(path,cb){
  clearFlush();
  if(!path||!path.length){ if(cb) cb(); return; }
  MapScreen.walking=true;
  MapScreen.queue=path.slice();
  MapScreen.onArrive=cb;
  guideAdvance(0);
  Audio2.step();
}
function clearFlush(){ MapScreen.queue=[]; MapScreen.walking=false; MapScreen.onArrive=null; }
function arriveAt(x,y){
  const ent=liveEntityAt(x,y);
  if(ent){
    if(ent.kind==='monster'){ goBattle(ent); return; }
    if(ent.kind==='npc'){ openNpc(ent); return; }
    if(ent.kind==='storyNpc'){ talkStoryNpc(ent); return; }
    if(ent.kind==='instDoor'){ enterInstDialog(ent); return; }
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
  let nf=S.floor+delta;
  if(nf<1){ toast('已经是塔底了'); return; }
  if(nf>100){ toast('塔顶在更高处'); return; }
  if(delta>0&&!MapScreen.fd.isDungeon&&liveMonsters().length>0){ toast('本层还有 '+liveMonsters().length+' 只魔物未清，石阶尚未显现'); return; }
  if(!MapScreen.fd.isDungeon&&lockedStoryNpc()){ toast('先与「'+lockedStoryNpc().name+'」谈谈再上楼吧'); return; }
  if(delta>0&&S.floor===1) guideAdvance(2);
  const fade=document.getElementById('fade');
  fade.classList.add('on');
  Audio2.gate();
  setTimeout(()=>{
    S.floor=nf;
    S.maxFloor=Math.max(S.maxFloor,nf);
    S.px=-1; S.py=-1;
    save();
    MapScreen.open({silent:false,entry:delta>0?'up':'down'});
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
  toast('开启宝箱 Lv'+level);
  Screens.modal({
    title:'宝箱开启',sub:'Lv'+level,
    body:'<div style="font-size:27px;line-height:1.9;text-align:center;color:#e8d8bd">'+(lines.join('<br>')||'只有灰尘…')+'</div>',
    buttons:[{label:'收下'}]
  });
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
    openChestNow(lv);
  }else if(ent.kind==='gold'){
    addGold(ent.count||0); toast('金币 +'+fmt(ent.count||0));
    floatText(cx,cy,'+'+fmt(ent.count||0)+' 金','#f0c070',30); burst(cx,cy+30,'#f0c070',12); Audio2.coin();
  }else if(ent.kind==='diamond'){
    addDiamond(ent.count||1); toast('钻石 +'+(ent.count||1));
    floatText(cx,cy,'+'+fmt(ent.count||1)+' 钻','#7fe8ff',30); burst(cx,cy+30,'#7fe8ff',14); Audio2.magic();
  }else if(ent.kind==='relic'){
    const r=DB.story.relics.find(r=>r.idx===ent.relicIdx);
    addRelic(ent.relicIdx||0);
    toast('获得遗物【'+(r?r.name:'遗物')+'】');
    burst(cx,cy+30,'#ffd590',16);
    Story.plaque({name:r?r.name:'遗物',kind:'relic',idx:ent.relicIdx||0,lines:r?[r.story]:['……']});
    Audio2.magic();
  }else if(ent.kind==='tablet'){
    const tb=DB.story.tablets.find(t=>t.idx===ent.tabletIdx);
    addTablet(ent.tabletIdx||0);
    toast('获得【'+(tb?tb.name:'石板')+'】');
    burst(cx,cy+30,'#ffe0a0',18);
    Story.plaque({name:tb?tb.name:'石板',kind:'tablet',idx:ent.tabletIdx||0,lines:tb?tb.lines:['……']});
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
    onChoice:(k,dwell)=>{ S.votes.push({k,dwell:Math.round(dwell)}); },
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
function enterCaveDialog(ent){
  const lv=ent.doorLevel||ent.level||1;
  const keyLv=clamp(Math.ceil(lv/20),1,6);
  if(countKey(keyLv)<=0){ toast(keyLabel(keyLv)+'不足，无法进入洞窟'); return; }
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
function enterInstDialog(ent){
  const idx=ent.instIdx||0, def=INST_DUNGEONS[idx];
  if(!def) return;
  const scrollId=idx+1;
  if(countScroll(scrollId)<=0){ toast('缺少「'+scrollName(scrollId)+'」，无法进入'+def.name); return; }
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
  S.inDungeon={level:cfg.level,instIdx:cfg.instIdx,caveKey:cfg.caveKey,srcFloor:S.floor,seed:(Math.random()*2147483647)|0,wave:0,mainX:S.px,mainY:S.py};
  S.px=-1; S.py=-1;
  save();
  const fade=document.getElementById('fade');
  fade.classList.add('on');
  Audio2.gate();
  setTimeout(()=>{ MapScreen.open({silent:false}); fade.classList.remove('on'); },380);
}
function leaveDungeon(){
  if(!S.inDungeon) return;
  const d=S.inDungeon;
  S.inDungeon=null;
  S.px=d.mainX>=0?d.mainX:-1; S.py=d.mainY>=0?d.mainY:-1;
  save();
  const fade=document.getElementById('fade');
  fade.classList.add('on');
  setTimeout(()=>{ MapScreen.open({silent:true}); fade.classList.remove('on'); toast('离开了洞窟'); },360);
}

/* ---------- 100 层之锁 ---------- */
function openLockDialog(){
  const n=countTablets();
  if(n<10){
    Story.plaque({
      name:'塔顶之锁',kind:'lock',idx:0,
      lines:[
        '石门中央嵌着十个凹槽，现在只有 '+n+' 块石板亮着。',
        '守门人的声音从锁孔里漏出来，很轻：「十块石板，一块都不能少。凑齐了再来——让它们替你作证，你的刀，是为恶念出的，还是为善念守的。」',
        '（石板 '+n+' / 10 · 还差 '+(10-n)+' 块 · 门纹丝不动）'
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
      Audio2.gate(); Audio2.beep(990,0.14,'square',0.1);
      Story.plaque({
        name:'塔顶之锁',kind:'lock',idx:0,
        lines:[
          '十块石板挨个贴上锁面，从上到下，一笔一笔亮了起来。',
          '锁芯深处传来一声很轻的叹息：「原来这些年被封住的，不止恶念。善念也在里头，陪它们熬了一百年。」',
          '「恶可封，不可杀；善可封，不可忘。十板俱全，账目两清——你带来了证明。」',
          '咔。塔顶的风灌进来，上面那东西的气息扑面而至。'
        ],
        onDone:()=>{ toast('塔顶之锁开了'); MapScreen.open({silent:true}); }
      });
    }
  });
}
function scrollName(id){
  const d=INST_DUNGEONS[id-1];
  return d?d.name+'卷轴':'囚笼卷轴';
}

/* ---------- 战斗 ---------- */
function goBattle(ent){
  clearStaleUI();
  if(MapScreen.dialogOpen||BattleScreen.active) return;
  // 塔锁：未开锁不能打最终 BOSS
  if(ent.mon&&ent.mon.tier===3&&!MapScreen.fd.isDungeon&&!S.lock100Open){
    toast('塔顶之门被锁住了：集齐 10 块石板才能挑战最终 BOSS（当前 '+countTablets()+'/10）','#e0aa3c');
    return;
  }
  clearFlush();
  save();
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
            if(left===0){ S.inDungeon.wave=(S.inDungeon.wave||0)+1; save(); }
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
      mask.remove(); unlockUI();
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
  if(MapScreen.auto) MapScreen.autoTimer=0.4;
}
function updateAuto(dt){
  if(!MapScreen.auto) return;
  clearStaleUI();
  if(Screens.modalOpen||MapScreen.dialogOpen||BattleScreen.active) return;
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
  if(hpNow()<st.hpMax*0.18){ MapScreen.auto=false; toast('生命过低且无药，自动探索已停止'); updateHUD(); return; }
  const ms=liveMonsters();
  const hasPotion=countOf('potion')>0;
  const safe=ms.filter(m=>{
    const th=threatOf(st,m.mon,hpNow());
    if(mode==='rush') return th.key!=='red'&&(th.key!=='orange'||hpNow()>st.hpMax*0.6);
    return th.key!=='red'&&(th.key!=='orange'||hasPotion);
  });
  const distOf=e=>Math.abs(e.x-MapScreen.px)+Math.abs(e.y-MapScreen.py);
  const items=MapScreen.entities.filter(e=>!isGone(e)&&!['monster','npc','storyNpc','door','instDoor','spawn','stair_up','stair_down'].includes(e.kind));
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
  if(ms.length){ MapScreen.auto=false; toast('剩余敌人过于危险，自动探索已停止'); updateHUD(); return; }
  if(lockedStoryNpc()){ MapScreen.auto=false; toast('前方有故人，自动探索已停止'); updateHUD(); return; }
  if(MapScreen.fd.isDungeon){
    if(MapScreen.fd.portal){ startWalk(findPath(MapScreen.px,MapScreen.py,MapScreen.fd.portal.x,MapScreen.fd.portal.y)||[],()=>leaveDungeon()); }
    else leaveDungeon();
    return;
  }
  if(MapScreen.fd.stairUp){
    const p=findPath(MapScreen.px,MapScreen.py,MapScreen.fd.stairUp.x,MapScreen.fd.stairUp.y);
    if(p){ startWalk(p,()=>changeFloor(1)); return; }
  }
  MapScreen.auto=false; toast('本层已探索完毕'); updateHUD();
}
