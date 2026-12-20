const Art = {
  imgs:{}, tiles:new Map(), cutouts:{}, ready:false, imagesReady:false, sheet:null
};
/* 程序化美术：地块 / 角色 / 怪物 / 物品图标 / 立绘 */
/* 立绘族 → 素材键。16 族一一对应一张插图，不再用 hash 取模抽图 */
const MON_ART = {
  ooze:'mon_ooze', aquatic:'mon_aquatic', plant:'mon_plant', crustacean:'mon_crustacean',
  magma:'mon_slime',
  slime:'mon_slime',
  insect:'mon_insect', spider:'mon_spider', wraith:'mon_wraith',
  skeleton:'mon_skeleton', golem:'mon_golem', serpent:'mon_serpent', reptile:'mon_reptile',
  beast:'mon_beast', avian:'mon_avian', brute:'mon_brute', flame:'mon_flame'
};
const MON_FAMILY_NAME = {
  ooze:'泥形族', aquatic:'水生族', plant:'植形族', crustacean:'甲壳族', magma:'熔岩族',
  slime:'泥形族', insect:'虫形族', spider:'蛛形族', wraith:'亡魂族', skeleton:'骸骨族',
  golem:'石像族', serpent:'蛇形族', reptile:'蜥形族', beast:'兽形族', avian:'羽翼族',
  brute:'巨躯族', flame:'焰灵族'
};
const HERO_ART = { sheng:'hero_sheng', jin:'hero_jin', wu:'hero_wu', li:'hero_li' };
/* 四向形象：每名角色正面 / 背面 / 左侧 / 右侧各一张（按朝向切帧绘制） */
const HERO_DIR_ART = {};
['sheng','jin','wu','li'].forEach(function(h){
  HERO_DIR_ART[h] = { down:'hero_'+h+'_down', up:'hero_'+h+'_up', left:'hero_'+h+'_left', right:'hero_'+h+'_right' };
});
/* p102：美术资源版本跟随构建版本，发版换 v/b 后图片也会重新请求 */
const ART_VER=(typeof window!=='undefined'&&window.QM_BUILD)?String(window.QM_BUILD):'20261218p26';
const ART_ICON_KEYS = []
  .concat(Array.from({length:6},(_,i)=>'icon_weapon_'+i))
  .concat(Array.from({length:6},(_,i)=>'icon_potion_'+i))
  .concat(Array.from({length:6},(_,i)=>'icon_key_'+(i+1)))
  .concat(Array.from({length:8},(_,i)=>'icon_relic_'+i))
  .concat(['icon_chest_0','icon_chest_1','icon_chest_2','icon_tablet','icon_scroll','icon_material','icon_ore','icon_hide','icon_crystal']);
const ART_HERO_DIRS = ['sheng','jin','wu','li'].reduce(function(a,h){
  return a.concat(['down','up','left','right'].map(function(d){ return HERO_DIR_ART[h][d]; }));
},[]);
const ART_CUT_KEYS = ['hero_sheng','hero_jin','hero_wu','hero_li']
  .concat(ART_HERO_DIRS)
  .concat(['mon_ooze','mon_aquatic','mon_plant','mon_crustacean','mon_slime','mon_wraith','mon_spider',
    'mon_flame','mon_golem','mon_serpent','mon_insect','mon_skeleton','mon_reptile','mon_beast',
    'mon_avian','mon_brute']);
/* 插图缺失时的矢量兜底：按族挑最接近的轮廓，保证不会退化成随机图形 */
const MON_VEC_SHAPE = {
  ooze:0, aquatic:5, plant:0, crustacean:2, magma:4, slime:0,
  beast:0, skeleton:1, wraith:1, spider:2, insect:2, avian:2,
  flame:3, golem:4, brute:4, serpent:5, reptile:5
};
/* 关键立绘优先：选角页 4 张角色图最先拉取，其余怪物图随后并发补齐 */
const ART_CRITICAL = ['hero_sheng','hero_jin','hero_wu','hero_li'];
const ART_OTHERS = ['mon_ooze','mon_aquatic','mon_plant','mon_crustacean','mon_slime','mon_wraith','mon_spider',
  'mon_flame','mon_golem','mon_serpent','mon_insect','mon_skeleton','mon_reptile','mon_beast',
  'mon_avian','mon_brute','title','home_bg','battle_bg','boss'].concat(ART_ICON_KEYS);
/* 单图加载：同一张图只请求一次，到达即通知界面重绘（art:one） */
Art._loadWait={};
Art.loadImage=function(key){
  if(!key) return Promise.resolve(false);
  if(Art.imgs[key]) return Promise.resolve(true);
  if(Art._loadWait[key]) return Art._loadWait[key];
  Art._loadWait[key]=new Promise(resolve=>{
    let tries=4;
    const tryOnce=()=>{
      const im=new Image();
      im.onload=()=>{
        Art.imgs[key]=im;
        Art.buildCutout(key);
        if(key.indexOf('icon_')===0 && Art.redrawIcons) Art.redrawIcons();
        try{ document.dispatchEvent(new CustomEvent('art:one',{detail:{key}})); }catch(e){}
        resolve(true);
      };
      im.onerror=()=>{
        tries--;
        if(tries>0) setTimeout(tryOnce,260*(5-tries));
        else { resolve(false); }
      };
      im.src=(key.indexOf('icon_')===0?'art/icons/':'art/')+key+(key.indexOf('icon_')===0?'.png':'.jpg')+'?v='+ART_VER;
    };
    tryOnce();
  });
  return Art._loadWait[key];
};
/* 指定关键图立即开拉（层主面板、选角卡片按需调用） */
Art.ensure=function(keys){
  (Array.isArray(keys)?keys:[keys]).forEach(k=>{ if(k) Art.loadImage(k); });
};
Art.loadImages = async function(){
  // 先并发拉 4 张角色立绘，让选角页尽快有图；再优先拉当前角色的四向形象
  await Promise.all(ART_CRITICAL.map(k=>Art.loadImage(k)));
  const cur = (typeof S !== 'undefined' && HERO_DIR_ART[S.hero]) ? S.hero : 'sheng';
  const first = ['down','up','left','right'].map(d=>HERO_DIR_ART[cur][d]);
  await Promise.all(first.map(k=>Art.loadImage(k)));
  const rest = ART_HERO_DIRS.filter(k=>first.indexOf(k)<0).concat(ART_OTHERS);
  let idx=0;
  await Promise.all([0,1,2,3,4,5].map(()=>new Promise(res=>{
    const next=()=>{
      if(idx>=rest.length){ res(); return; }
      const k=rest[idx++];
      Art.loadImage(k).then(next);
    };
    next();
  })));
  Art.buildCutouts();
  Art.imagesReady=true;
  Art.ready=true;
  document.dispatchEvent(new Event('art:ready'));
};
function mkCanvas(w,h){ const c=document.createElement('canvas'); c.width=w; c.height=h; return c; }
/* 黑底抠图：把纯黑背景转成透明，让角色融进场景 */
Art.buildCutout = function(k){
  const keys=ART_CUT_KEYS;
  if(keys.indexOf(k)<0) return;
  const img=Art.imgs[k];
  if(!img) return;
  Art.cutouts=Art.cutouts||{};
  try{
    const isHero=k.indexOf('hero_')===0;
    const maxH=isHero?720:560;
    const sc=Math.min(1,maxH/img.height);
    const w=Math.round(img.width*sc), h=Math.round(img.height*sc);
    const c=mkCanvas(w,h), x=c.getContext('2d');
    x.drawImage(img,0,0,w,h);
    const id=x.getImageData(0,0,w,h), d=id.data;
    const boost=isHero?10:8.5;
    const thr=isHero?4:30;
    for(let i=0;i<d.length;i+=4){
      const mx=Math.max(d[i],d[i+1],d[i+2]);
      let a=(mx-thr)*boost;         // 角色图保留暗部衣料，仅剔除纯黑底
      a=a<0?0:a>255?255:a;
      d[i+3]=a;
      if(a<250){ const f=a/255; d[i]=d[i]*f; d[i+1]=d[i+1]*f; d[i+2]=d[i+2]*f; }
    }
    x.putImageData(id,0,0);
    Art.cutouts[k]=c;
  }catch(e){}
};
Art.buildCutouts = function(){
  ART_CUT_KEYS.forEach(k=>Art.buildCutout(k));
};
/* 怪物所属立绘族：条目自带 artKey 优先；旧数据按 sprite 回查表；最后退到亡魂族 */
Art.monFamily=function(mon){
  if(!mon) return 'wraith';
  if(mon.artKey && MON_ART[mon.artKey]) return mon.artKey;
  if(typeof DB!=='undefined'&&DB.monBySprite&&mon.sprite){
    const row=DB.monBySprite.get(mon.sprite);
    if(row&&row.artKey&&MON_ART[row.artKey]) return row.artKey;
  }
  return 'wraith';
};
Art.monImageKey=function(mon){
  return MON_ART[Art.monFamily(mon)]||'mon_wraith';
};
Art.familyOf=function(mon){ return Art.monFamily(mon); };
Art.heroCutoutKey=function(id){
  return HERO_ART[id]||HERO_ART.sheng||'hero_sheng';
};
/* 四向形象键：优先取该朝向的专属图，未到达时返回 null 走矢量兜底 */
Art.heroDirKey=function(id,dir){
  const hid=HERO_ART[id]?id:'sheng';
  const table=HERO_DIR_ART[hid];
  if(!table) return null;
  const key=table[dir||'down'];
  return (Art.cutouts&&Art.cutouts[key])?key:null;
};
Art.drawCutout=function(ctx,key,cx,bottomY,h,t,opt){
  opt=opt||{};
  const c=Art.cutouts&&Art.cutouts[key];
  if(!c) return false;
  const w=c.width/c.height*h;
  const bob=Math.sin(t*2.1+(opt.seed||0))*3;
  ctx.save();
  if(opt.flip){ ctx.translate(cx,0); ctx.scale(-1,1); cx=0; }
  ctx.drawImage(c,cx-w/2,bottomY-h+bob,w,h);
  ctx.restore();
  return true;
};
/* 冷启动占位骨架：立绘未到达时先画一层流光与文案，避免出现纯空白 */
Art.drawSkeleton=function(ctx,x,y,w,h,t,label){
  ctx.save();
  rrect(ctx,x,y,w,h,14);
  ctx.fillStyle='rgba(94,64,34,.20)'; ctx.fill();
  ctx.strokeStyle='rgba(214,170,108,.20)'; ctx.lineWidth=1.4; ctx.stroke();
  ctx.clip();
  const span=w+h;
  const k=((t*0.22)%1)*span;
  const g=ctx.createLinearGradient(x+k-span*0.3,y,x+k+span*0.3,y+h);
  g.addColorStop(0,'rgba(255,220,160,0)');
  g.addColorStop(0.5,'rgba(255,220,160,.14)');
  g.addColorStop(1,'rgba(255,220,160,0)');
  ctx.fillStyle=g; ctx.fillRect(x,y,w,h);
  ctx.restore();
  if(label){
    ctx.save();
    ctx.font='17px "Noto Serif CJK SC",serif';
    ctx.fillStyle='rgba(208,172,116,.82)';
    ctx.textAlign='center';
    ctx.fillText(label,x+w/2,y+h-10);
    ctx.restore();
  }
};
/* 圆形头像：主页 / 选角卡片共用，缺图时退回矢量小人 */
Art.drawHeroPortrait=function(ctx,key,cx,cy,size,opt){
  opt=opt||{};
  const r=size*0.48;
  ctx.save();
  ctx.beginPath(); ctx.arc(cx,cy,r,0,7); ctx.clip();
  const g=ctx.createRadialGradient(cx,cy-r*0.3,r*0.1,cx,cy,r);
  g.addColorStop(0,'rgba(70,44,26,.9)'); g.addColorStop(1,'rgba(10,7,5,.96)');
  ctx.fillStyle=g; ctx.fillRect(cx-r,cy-r,r*2,r*2);
  const c=Art.cutouts&&Art.cutouts[key];
  let drew=false;
  if(c){
    const h=size*1.04*(opt.zoom||1), w=c.width/c.height*h;
    ctx.drawImage(c,cx-w/2,cy+r-h*0.86,w,h);
    drew=true;
  }
  if(!drew) Art.drawHero(ctx,cx,cy+r*0.52,size*0.8,0,'down',{});
  ctx.restore();
  ctx.save();
  ctx.strokeStyle=opt.ring||'rgba(230,185,110,.7)';
  ctx.lineWidth=Math.max(2,size*0.014);
  ctx.beginPath(); ctx.arc(cx,cy,r,0,7); ctx.stroke();
  ctx.strokeStyle='rgba(255,230,180,.22)'; ctx.lineWidth=1.4;
  ctx.beginPath(); ctx.arc(cx,cy,r+Math.max(3,size*0.02),0,7); ctx.stroke();
  ctx.restore();
};
function rrect(ctx,x,y,w,h,r){
  r=Math.min(r,w/2,h/2);
  ctx.beginPath();
  ctx.moveTo(x+r,y); ctx.lineTo(x+w-r,y); ctx.quadraticCurveTo(x+w,y,x+w,y+r);
  ctx.lineTo(x+w,y+h-r); ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
  ctx.lineTo(x+r,y+h); ctx.quadraticCurveTo(x,y+h,x,y+h-r);
  ctx.lineTo(x,y+r); ctx.quadraticCurveTo(x,y,x+r,y); ctx.closePath();
}
/* p56：光晕改为预烘焙精灵 + globalAlpha，避免每个怪物/火把每帧新建径向渐变 */
const _glowSpr = new Map();
function glowSprite(key, color) {
  let c = _glowSpr.get(key);
  if (c) return c;
  c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, color.replace('ALPHA', '1'));
  g.addColorStop(0.45, color.replace('ALPHA', '0.55'));
  g.addColorStop(1, color.replace('ALPHA', '0'));
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  _glowSpr.set(key, c);
  return c;
}
function glow(ctx,x,y,r,color,alpha){
  const a = alpha || 0.4;
  const key = color.replace('ALPHA', '');
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = Math.min(1, a);
  ctx.drawImage(glowSprite(key, color), x - r, y - r, r * 2, r * 2);
  ctx.restore();
}
function rgba(hex,a){
  const h=hex.replace('#','');
  const n=parseInt(h.length===3?h.split('').map(c=>c+c).join(''):h,16);
  return 'rgba('+((n>>16)&255)+','+((n>>8)&255)+','+(n&255)+','+a+')';
}

/* ---------- 地块贴图 ---------- */
Art.buildTiles = function(){
  const T=120;
  const mats=Object.keys(WALL_COLORS);
  for(const mat of mats){
    for(let v=0;v<4;v++) Art.tiles.set('w:'+mat+':'+v, makeWall(mat,v,T));
  }
  for(let gi=0;gi<GROUND_COLORS.length;gi++){
    for(let v=0;v<6;v++) Art.tiles.set('f:'+gi+':'+v, makeFloor(gi,v,T));
  }
  Art.tiles.set('water',makeWater(T));
  Art.ready=true;
};
function makeWall(mat,v,T){
  const c=mkCanvas(T,T), x=c.getContext('2d');
  const col=WALL_COLORS[mat]||WALL_COLORS.stone;
  x.fillStyle=col.mortar; x.fillRect(0,0,T,T);
  const rows=3, bh=T/rows;
  for(let r=0;r<rows;r++){
    const off=(r%2)*T*0.22 + (v*9);
    for(let b=-1;b<3;b++){
      const bx=b*T*0.5+off, by=r*bh;
      const w=T*0.5-3, h=bh-3;
      const g=x.createLinearGradient(bx,by,bx,by+h);
      const tone=(hashXY(b,r,v*7+mat.length)>0.5)?0:1;
      g.addColorStop(0,col.light); g.addColorStop(0.28,tone?col.base:col.light);
      g.addColorStop(1,col.dark);
      x.fillStyle=g; rrect(x,bx+1.5,by+1.5,w,h,3); x.fill();
      x.strokeStyle='rgba(0,0,0,.35)'; x.lineWidth=1.4; x.stroke();
      // 高光
      x.fillStyle='rgba(255,225,180,.07)';
      x.fillRect(bx+3,by+2,w-6,2);
      // 裂纹
      if(hashXY(b*3,r*5,v+9)>0.55){
        x.strokeStyle='rgba(0,0,0,.32)'; x.lineWidth=1;
        x.beginPath();
        let cx=bx+w*0.35, cy=by+4;
        x.moveTo(cx,cy);
        for(let s=0;s<3;s++){ cx+=8+v; cy+=h/3.4; x.lineTo(cx,cy); }
        x.stroke();
      }
    }
  }
  // 顶部亮边 / 底部阴影
  const gg=x.createLinearGradient(0,0,0,T);
  gg.addColorStop(0,'rgba(255,220,170,.13)');
  gg.addColorStop(0.18,'rgba(255,220,170,0)');
  gg.addColorStop(0.8,'rgba(0,0,0,0)');
  gg.addColorStop(1,'rgba(0,0,0,.42)');
  x.fillStyle=gg; x.fillRect(0,0,T,T);
  weatherWall(x,mat,v,T);
  return c;
}
/* 墙体风化：按区域给砖面加苔/锈/霜/熔岩裂等痕迹，让十个区域的墙一眼可分 */
function weatherWall(x,mat,v,T){
  const ti=mat.indexOf('theme')===0?parseInt(mat.slice(5),10):-1;
  if(ti<0) return;
  const rnd=(a,b)=>hashXY(a+v*13,b+v*7,ti*31+5);
  if(ti===1||ti===7){ // 苔藓与藤蔓
    x.fillStyle='rgba(86,128,64,.20)';
    for(let i=0;i<5;i++){
      const px=rnd(i,1)*T, py=T*0.35+rnd(i,2)*T*0.6;
      x.beginPath(); x.ellipse(px,py,10+rnd(i,3)*14,5+rnd(i,4)*7,rnd(i,5),0,7); x.fill();
    }
    x.strokeStyle='rgba(96,138,70,.35)'; x.lineWidth=2;
    for(let i=0;i<3;i++){
      const px=rnd(i,7)*T;
      x.beginPath(); x.moveTo(px,T);
      x.quadraticCurveTo(px+8,T*0.7,px-4,T*0.45);
      x.stroke();
    }
  }else if(ti===4){ // 铁锈流痕
    for(let i=0;i<5;i++){
      const px=rnd(i,11)*T, py=rnd(i,12)*T*0.5;
      const g=x.createLinearGradient(px,py,px,py+40);
      g.addColorStop(0,'rgba(190,96,42,.34)'); g.addColorStop(1,'rgba(120,54,24,0)');
      x.fillStyle=g; x.fillRect(px,py,2+rnd(i,13)*4,40);
    }
  }else if(ti===6){ // 熔岩裂纹
    x.strokeStyle='rgba(255,110,40,.55)'; x.lineWidth=1.6;
    for(let i=0;i<3;i++){
      let px=rnd(i,15)*T, py=0;
      x.beginPath(); x.moveTo(px,py);
      for(let s=0;s<4;s++){ px+=(rnd(i,s+16)-0.5)*22; py+=T/4; x.lineTo(px,py); }
      x.stroke();
    }
    x.globalCompositeOperation='lighter';
    x.fillStyle='rgba(255,90,30,.10)'; x.fillRect(0,T*0.55,T,T*0.45);
    x.globalCompositeOperation='source-over';
  }else if(ti===8){ // 霜棱
    x.strokeStyle='rgba(180,230,255,.32)'; x.lineWidth=1.3;
    for(let i=0;i<4;i++){
      const px=rnd(i,20)*T, py=rnd(i,21)*T;
      x.beginPath(); x.moveTo(px,py); x.lineTo(px+8,py+10); x.lineTo(px+6,py+20); x.stroke();
    }
    x.fillStyle='rgba(200,235,255,.08)'; x.fillRect(0,0,T,T*0.35);
  }else if(ti===5){ // 骨白粉痕
    x.fillStyle='rgba(220,214,196,.10)';
    for(let i=0;i<4;i++){ x.fillRect(rnd(i,23)*T,T*0.5+rnd(i,24)*T*0.4,6+rnd(i,25)*10,3); }
  }else if(ti===2){ // 风蚀层理
    for(let i=0;i<3;i++){
      const py=T*0.3+i*T*0.2;
      x.fillStyle='rgba(0,0,0,.14)'; x.fillRect(0,py,T,2);
      x.fillStyle='rgba(255,226,180,.05)'; x.fillRect(0,py+2,T,1.5);
    }
  }else if(ti===3||ti===9){ // 幽蓝 / 恶紫符文
    x.strokeStyle=ti===3?'rgba(140,190,255,.22)':'rgba(210,140,255,.24)';
    x.lineWidth=1.4;
    const px=T*0.3+rnd(1,30)*T*0.35, py=T*0.32+rnd(2,31)*T*0.3;
    x.beginPath(); x.arc(px,py,T*0.11,0,7); x.stroke();
    x.beginPath(); x.moveTo(px,py-T*0.15); x.lineTo(px,py+T*0.15); x.stroke();
    x.beginPath(); x.moveTo(px-T*0.12,py); x.lineTo(px+T*0.12,py); x.stroke();
  }else{ // 破碎砖塔：缺角与裂口
    x.fillStyle='rgba(10,7,5,.45)';
    x.fillRect(rnd(1,33)*T*0.8,T*0.66,10+rnd(2,34)*12,8);
    x.strokeStyle='rgba(0,0,0,.28)'; x.lineWidth=1.2;
    const px=rnd(3,35)*T, py=T*0.2;
    x.beginPath(); x.moveTo(px,py); x.lineTo(px-6,py+18); x.lineTo(px+2,py+32); x.stroke();
  }
}
function makeFloor(gi,v,T){
  const c=mkCanvas(T,T), x=c.getContext('2d');
  const pal=GROUND_COLORS[gi]||GROUND_COLORS[3];
  x.fillStyle=pal[2]; x.fillRect(0,0,T,T);
  const n=2+ (v%2);
  for(let i=0;i<n;i++)for(let j=0;j<n;j++){
    const px=i*T/n, py=j*T/n;
    const g=x.createLinearGradient(px,py,px+T/n,py+T/n);
    const h=hashXY(i+v*3,j+v*7,gi);
    g.addColorStop(0,h>0.5?pal[1]:pal[0]);
    g.addColorStop(1,pal[2]);
    x.fillStyle=g;
    x.fillRect(px+1.5,py+1.5,T/n-3,T/n-3);
    x.strokeStyle='rgba(0,0,0,.22)'; x.lineWidth=1; x.strokeRect(px+1.5,py+1.5,T/n-3,T/n-3);
    // 石面倒角：左上受光、右下压暗，格子边缘更清晰
    x.fillStyle='rgba(255,232,196,.055)'; x.fillRect(px+2.5,py+2.5,T/n-5,2);
    x.fillStyle='rgba(0,0,0,.16)'; x.fillRect(px+2.5,py+T/n-4.5,T/n-5,2);
    if(hashXY(i+v,j*2+v,gi+4)>0.62){
      x.strokeStyle='rgba(0,0,0,.28)';
      x.beginPath();
      const sx=px+8, sy=py+8;
      x.moveTo(sx,sy); x.lineTo(sx+T*0.14,sy+T*0.1); x.lineTo(sx+T*0.18,sy+T*0.2); x.stroke();
    }
  }
  // 细砂颗粒
  for(let k=0;k<16;k++){
    const hx=hashXY(k+v*7,gi*3+v,gi+21), hy2=hashXY(k*5+v,gi+v*3,gi+37);
    x.fillStyle=hy2>0.5?'rgba(255,230,190,.05)':'rgba(0,0,0,.10)';
    x.fillRect(hx*T,hy2*T,1.6,1.6);
  }
  // 苔痕
  if(hashXY(v,v*2,gi+11)>0.45){
    const rg=x.createRadialGradient(T*0.7,T*0.7,2,T*0.7,T*0.7,T*0.42);
    rg.addColorStop(0,'rgba(90,120,60,.16)'); rg.addColorStop(1,'rgba(90,120,60,0)');
    x.fillStyle=rg; x.fillRect(0,0,T,T);
  }
  if(gi>=4) floorMotif(x,gi-4,v,T);
  const sh=x.createLinearGradient(0,0,0,T);
  sh.addColorStop(0,'rgba(0,0,0,.22)'); sh.addColorStop(0.25,'rgba(0,0,0,0)');
  x.fillStyle=sh; x.fillRect(0,0,T,T);
  return c;
}
/* 地面纹样：按区域叠加碎石/苔根/沙纹/符文/锈渍/骨屑/熔岩/霜晶 */
function floorMotif(x,ti,v,T){
  const rnd=(a,b)=>hashXY(a+v*17,b+v*11,ti*53+9);
  if(ti===0){ // 破碎砖塔：碎石与裂纹
    x.fillStyle='rgba(0,0,0,.22)';
    for(let i=0;i<3;i++) x.fillRect(rnd(i,1)*T*0.8,rnd(i,2)*T*0.8,4+rnd(i,3)*7,3+rnd(i,4)*4);
    x.strokeStyle='rgba(0,0,0,.22)'; x.lineWidth=1;
    x.beginPath(); x.moveTo(rnd(5,5)*T,rnd(6,6)*T*0.3);
    x.lineTo(rnd(7,7)*T*0.6+rnd(8,8)*10,rnd(9,9)*T*0.7); x.stroke();
  }else if(ti===1||ti===7){ // 苔痕与根须
    const g=x.createRadialGradient(T*0.65,T*0.6,2,T*0.65,T*0.6,T*0.4);
    g.addColorStop(0,'rgba(96,138,70,.20)'); g.addColorStop(1,'rgba(96,138,70,0)');
    x.fillStyle=g; x.fillRect(0,0,T,T);
    x.strokeStyle='rgba(80,112,58,.28)'; x.lineWidth=1.6;
    for(let i=0;i<2;i++){
      const px=rnd(i,11)*T, py=rnd(i,12)*T;
      x.beginPath(); x.moveTo(px,py);
      x.quadraticCurveTo(px+10,py+8,px+4,py+18); x.stroke();
    }
  }else if(ti===2){ // 沙纹
    x.strokeStyle='rgba(255,230,180,.10)'; x.lineWidth=1.6;
    for(let i=0;i<3;i++){
      const py=T*(0.3+i*0.22);
      x.beginPath();
      for(let k=0;k<=T;k+=10) k===0?x.moveTo(k,py+Math.sin(k/18+i)*3):x.lineTo(k,py+Math.sin(k/18+i)*3);
      x.stroke();
    }
  }else if(ti===3||ti===9){ // 符文石板
    x.strokeStyle=ti===3?'rgba(130,180,240,.14)':'rgba(200,130,250,.14)';
    x.lineWidth=1.4;
    x.beginPath(); x.arc(T*0.5,T*0.5,T*0.22,0,7); x.stroke();
    x.beginPath(); x.moveTo(T*0.5,T*0.3); x.lineTo(T*0.5,T*0.7);
    x.moveTo(T*0.36,T*0.5); x.lineTo(T*0.64,T*0.5); x.stroke();
  }else if(ti===4){ // 锈渍
    for(let i=0;i<3;i++){
      const px=rnd(i,13)*T, py=rnd(i,14)*T;
      const g=x.createRadialGradient(px,py,1,px,py,9+rnd(i,15)*8);
      g.addColorStop(0,'rgba(170,84,36,.22)'); g.addColorStop(1,'rgba(170,84,36,0)');
      x.fillStyle=g; x.fillRect(px-12,py-12,24,24);
    }
  }else if(ti===5){ // 骨屑
    x.fillStyle='rgba(218,212,194,.16)';
    for(let i=0;i<4;i++){
      x.save(); x.translate(rnd(i,17)*T,rnd(i,18)*T); x.rotate(rnd(i,19)*3);
      x.fillRect(-5,-1.5,10,3); x.restore();
    }
  }else if(ti===6){ // 熔岩裂隙
    x.strokeStyle='rgba(255,110,40,.34)'; x.lineWidth=1.4;
    let px=rnd(1,21)*T*0.7, py=0;
    x.beginPath(); x.moveTo(px,py);
    for(let s=0;s<3;s++){ px+=(rnd(2,s+22)-0.5)*24; py+=T/3; x.lineTo(px,py); }
    x.stroke();
    x.globalCompositeOperation='lighter';
    x.fillStyle='rgba(255,90,30,.06)'; x.fillRect(0,0,T,T);
    x.globalCompositeOperation='source-over';
  }else if(ti===8){ // 霜晶
    x.strokeStyle='rgba(180,230,255,.18)'; x.lineWidth=1.2;
    for(let i=0;i<3;i++){
      const px=rnd(i,25)*T, py=rnd(i,26)*T;
      x.beginPath(); x.moveTo(px-6,py); x.lineTo(px+6,py);
      x.moveTo(px,py-6); x.lineTo(px,py+6); x.stroke();
    }
    x.fillStyle='rgba(210,240,255,.05)'; x.fillRect(0,0,T,T);
  }
}
function makeWater(T){
  const c=mkCanvas(T,T), x=c.getContext('2d');
  const g=x.createLinearGradient(0,0,0,T);
  g.addColorStop(0,'#0e2a30'); g.addColorStop(.5,'#123c42'); g.addColorStop(1,'#081d22');
  x.fillStyle=g; x.fillRect(0,0,T,T);
  for(let i=0;i<5;i++){
    x.strokeStyle='rgba(120,210,220,'+(0.05+i*0.02)+')'; x.lineWidth=2;
    x.beginPath();
    for(let k=0;k<=T;k+=8){
      const y=i*24+10+Math.sin((k/T)*6.28+i)*4;
      k===0?x.moveTo(k,y):x.lineTo(k,y);
    }
    x.stroke();
  }
  return c;
}
Art.drawTile = function(ctx,kind,px,py,T,opt){
  opt=opt||{};
  if(kind==='wall'){
    const mat=opt.mat||'stone', v=opt.v||0;
    const img=Art.tiles.get('w:'+mat+':'+(v%4))||Art.tiles.get('w:stone:0');
    if(img) ctx.drawImage(img,px,py,T,T);
    return;
  }
  if(kind==='water'){
    const img=Art.tiles.get('water');
    if(img) ctx.drawImage(img,px,py,T,T);
    return;
  }
  const gi=opt.gi||3, v=opt.v||0;
  const img=Art.tiles.get('f:'+gi+':'+(v%6));
  if(img) ctx.drawImage(img,px,py,T,T);
};

/* ---------- 角色 ---------- */
Art.drawHero = function(ctx,x,y,size,t,dir,opt){
  opt=opt||{};
  const s=size/120;
  const bob=Math.sin(t*3.2)*2.2*s;
  const walk=opt.walk? Math.sin(t*13)*3.2*s : 0;
  const cape=Math.sin(t*2.1)*(opt.walk?7:3)*s;
  ctx.save();
  ctx.translate(x,y+bob);
  ctx.scale(s,s);
  // 影子
  ctx.save();
  ctx.globalAlpha=0.5;
  const sh=ctx.createRadialGradient(0,54,4,0,54,34);
  sh.addColorStop(0,'rgba(0,0,0,.62)'); sh.addColorStop(1,'rgba(0,0,0,0)');
  ctx.fillStyle=sh; ctx.beginPath(); ctx.ellipse(0,54,34,12,0,0,7); ctx.fill();
  ctx.restore();
  ctx.globalCompositeOperation='source-over';
  // 披风
  const cg=ctx.createLinearGradient(0,-30,0,52);
  cg.addColorStop(0,'#3a0f16'); cg.addColorStop(.5,'#241016'); cg.addColorStop(1,'#12080b');
  ctx.fillStyle=cg;
  ctx.beginPath();
  ctx.moveTo(-16,-22);
  ctx.quadraticCurveTo(-34,10+cape,-28,46+cape*0.5);
  ctx.lineTo(-6,40);
  ctx.lineTo(4,44);
  ctx.lineTo(20,38+cape*0.4);
  ctx.quadraticCurveTo(30,6+cape,16,-22);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle='rgba(200,150,70,.32)'; ctx.lineWidth=1.6; ctx.stroke();
  // 腿
  ctx.fillStyle='#1b1512';
  ctx.fillRect(-12,20+walk,9,26);
  ctx.fillRect(3,20-walk,9,26);
  ctx.fillStyle='#2e241c';
  ctx.fillRect(-13,42+walk,11,7);
  ctx.fillRect(2,42-walk,11,7);
  // 躯干
  const bg=ctx.createLinearGradient(-16,-22,16,26);
  bg.addColorStop(0,'#6a5b4b'); bg.addColorStop(.35,'#8a7660'); bg.addColorStop(.7,'#3a312a'); bg.addColorStop(1,'#1b1714');
  ctx.fillStyle=bg;
  rrect(ctx,-17,-24,34,50,8); ctx.fill();
  ctx.strokeStyle='rgba(244,196,116,.8)'; ctx.lineWidth=1.8; ctx.stroke();
  // 胸甲纹
  ctx.strokeStyle='rgba(240,196,120,.5)'; ctx.lineWidth=1.4;
  ctx.beginPath(); ctx.moveTo(0,-18); ctx.lineTo(0,20); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-13,-6); ctx.quadraticCurveTo(0,2,13,-6); ctx.stroke();
  // 胸口的恶念之痕
  const pulse=0.5+0.5*Math.sin(t*2.6);
  glow(ctx,0,-2,17,'rgba(255,80,60,ALPHA)',0.35+pulse*0.3);
  ctx.fillStyle='rgba(255,110,80,'+(0.75+pulse*0.25)+')';
  ctx.beginPath(); ctx.moveTo(0,-10); ctx.lineTo(4,-2); ctx.lineTo(0,6); ctx.lineTo(-4,-2); ctx.closePath(); ctx.fill();
  // 肩甲
  ctx.fillStyle='#463a30';
  ctx.beginPath(); ctx.ellipse(-19,-17,9,7,-0.3,0,7); ctx.fill();
  ctx.beginPath(); ctx.ellipse(19,-17,9,7,0.3,0,7); ctx.fill();
  ctx.strokeStyle='rgba(232,182,104,.6)'; ctx.lineWidth=1.2;
  ctx.beginPath(); ctx.ellipse(-19,-17,9,7,-0.3,0,7); ctx.stroke();
  ctx.beginPath(); ctx.ellipse(19,-17,9,7,0.3,0,7); ctx.stroke();
  // 头盔/头
  const hg=ctx.createLinearGradient(0,-46,0,-22);
  hg.addColorStop(0,'#5d5147'); hg.addColorStop(1,'#2a231d');
  ctx.fillStyle=hg;
  ctx.beginPath(); ctx.arc(0,-32,12,0,7); ctx.fill();
  ctx.fillStyle='#151210';
  ctx.beginPath(); ctx.arc(0,-30,9.4,0,7); ctx.fill();
  // 眼
  glow(ctx,-4,-31,7,'rgba(140,200,255,ALPHA)',0.5);
  glow(ctx,4,-31,7,'rgba(140,200,255,ALPHA)',0.5);
  ctx.fillStyle='#cfeaff';
  ctx.fillRect(-6.2,-32.1,3.6,2.2); ctx.fillRect(2.6,-32.1,3.6,2.2);
  // 头盔羽饰
  ctx.strokeStyle='rgba(200,60,50,.8)'; ctx.lineWidth=2.2;
  ctx.beginPath(); ctx.moveTo(0,-43); ctx.quadraticCurveTo(6+cape*0.2,-52,14,-48); ctx.stroke();
  ctx.strokeStyle='rgba(240,190,110,.5)'; ctx.lineWidth=1.2;
  ctx.beginPath(); ctx.moveTo(0,-43); ctx.quadraticCurveTo(-5,-53,-12,-50); ctx.stroke();
  // 剑
  const side = opt.attack? 1 : (dir==='left'?-1:1);
  ctx.save();
  ctx.translate(side*22,4);
  ctx.rotate(side*0.22 + (opt.attack? -1.1:0));
  const bl=ctx.createLinearGradient(0,-46,0,20);
  bl.addColorStop(0,'#f8f4e8'); bl.addColorStop(.45,'#c9d8e8'); bl.addColorStop(1,'#7a8ca6');
  ctx.fillStyle=bl;
  ctx.beginPath(); ctx.moveTo(-3.2,18); ctx.lineTo(-2.2,-40); ctx.lineTo(0,-48); ctx.lineTo(2.2,-40); ctx.lineTo(3.2,18); ctx.closePath(); ctx.fill();
  ctx.strokeStyle='rgba(160,210,255,.75)'; ctx.lineWidth=1;
  ctx.beginPath(); ctx.moveTo(0,-46); ctx.lineTo(0,16); ctx.stroke();
  ctx.fillStyle='#8a5a24'; ctx.fillRect(-8,17,16,4.5);
  ctx.fillStyle='#31241a'; ctx.fillRect(-2.4,21,4.8,11);
  // 剑气微光
  ctx.globalCompositeOperation='lighter';
  glow(ctx,0,-14,34,'rgba(160,210,255,ALPHA)',0.26);
  ctx.restore();
  ctx.restore();
};

/* ---------- 四方向角色形象：正面 / 背面 / 右侧（左侧镜像） ----------
   每个角色一套配色与武器，按朝向绘制不同的头面、披风与持械姿态；
   行走用位移相位摆腿，待机呼吸，攻击前冲挥击，脚底锚定 baseY 不滑步。 */
const HERO_LOOK = {
  sheng:{ skin:'#e8c9a6', skinDk:'#c19a74', hair:'#ece6d6', hairDk:'#b9b2a0',
    cloth:'#2b2420', clothHi:'#463a30', armor:'#5a4834', armorHi:'#9b8057', trim:'#f4c474',
    cape:'#8d1f2c', capeDk:'#491019', glow:'rgba(150,205,255,', blade:'#e6f0fb', bladeDk:'#93aac9',
    hairLong:true, spiky:false, hood:false, helm:false, weapon:'sword' },
  jin:{ skin:'#e8b890', skinDk:'#bd8a62', hair:'#c2402a', hairDk:'#7c1f12',
    cloth:'#241a18', clothHi:'#3f2a24', armor:'#3a2622', armorHi:'#75402f', trim:'#ff8a5c',
    cape:'#5c140f', capeDk:'#2a0805', glow:'rgba(255,140,80,', blade:'#ffc07a', bladeDk:'#c2451c',
    hairLong:false, spiky:true, hood:false, helm:false, weapon:'flame' },
  wu:{ skin:'#dcc4ac', skinDk:'#b2967e', hair:'#3a6b52', hairDk:'#1e3b2c',
    cloth:'#1d2a24', clothHi:'#2f4438', armor:'#26362e', armorHi:'#46604e', trim:'#7fe0b0',
    cape:'#1f3a30', capeDk:'#0f1f19', glow:'rgba(120,255,190,', blade:'#cdeed8', bladeDk:'#5f9a7a',
    hairLong:true, spiky:false, hood:true, helm:false, weapon:'dual' },
  li:{ skin:'#c8ab86', skinDk:'#a3855f', hair:'#8f8a80', hairDk:'#5e594f',
    cloth:'#2c2c2a', clothHi:'#454541', armor:'#4e4e4a', armorHi:'#8b8b84', trim:'#e0b46a',
    cape:'#3a2a1e', capeDk:'#1d150e', glow:'rgba(255,210,140,', blade:'#cfd6dc', bladeDk:'#8b959d',
    hairLong:false, spiky:false, hood:false, helm:true, weapon:'shield' }
};
Art.heroIdOfKey = function (key) {
  for (const id in HERO_ART) { if (HERO_ART[id] === key) return id; }
  return 'sheng';
};
/* 腿：从髋部按角度摆出，末端一只靴子 */
function heroLeg(g, x, y, len, w, ang, col, boot) {
  g.save(); g.translate(x, y); g.rotate(ang);
  g.fillStyle = col; rrect(g, -w / 2, -3, w, len + 3, w * 0.42); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 1.2; g.stroke();
  g.fillStyle = boot; rrect(g, -w * 0.8, len - 7, w * 1.72, 8, 3); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 1; g.stroke();
  g.restore();
}
/* 手臂：肩到手一条渐细的袖子 + 手掌 */
function heroArmTo(g, sx, sy, hx, hy, w, col, skin) {
  const dx = hx - sx, dy = hy - sy, len = Math.max(1, Math.hypot(dx, dy));
  g.save(); g.translate(sx, sy); g.rotate(Math.atan2(dy, dx) - Math.PI / 2);
  g.fillStyle = col; rrect(g, -w / 2, -2, w, len, w / 2); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 1.1; g.stroke();
  g.fillStyle = 'rgba(255,228,180,.16)'; rrect(g, -w / 2 + 1, 0, w * 0.3, len - 4, w * 0.15); g.fill();
  g.fillStyle = skin; g.beginPath(); g.arc(0, len, w * 0.5, 0, 7); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.4)'; g.lineWidth = 1; g.stroke();
  g.restore();
}
/* 披风：背面整片 / 侧面后拖 / 正面两肩露出 */
function heroCape(g, look, mode, flap, sway) {
  if (mode === 'back') {
    const grd = g.createLinearGradient(0, -86, 0, -8);
    grd.addColorStop(0, look.cape);
    grd.addColorStop(0.55, look.capeDk);
    grd.addColorStop(1, 'rgba(8,5,4,.96)');
    g.fillStyle = grd;
    g.beginPath();
    g.moveTo(-19, -85);
    g.quadraticCurveTo(-27, -46, -21 - flap, -9);
    g.quadraticCurveTo(0, -1, 21 + flap, -9);
    g.quadraticCurveTo(27, -46, 19, -85);
    g.closePath(); g.fill();
    g.strokeStyle = 'rgba(0,0,0,.4)'; g.lineWidth = 1.2; g.stroke();
    g.strokeStyle = look.trim; g.globalAlpha = 0.32; g.lineWidth = 1.1;
    g.beginPath(); g.moveTo(0, -82); g.lineTo(0, -14); g.stroke();
    g.beginPath(); g.moveTo(-21 - flap, -9); g.quadraticCurveTo(0, -1, 21 + flap, -9); g.stroke();
    g.globalAlpha = 1;
    return;
  }
  if (mode === 'side') {
    const grd = g.createLinearGradient(-6, -80, -32, -14);
    grd.addColorStop(0, look.cape);
    grd.addColorStop(1, look.capeDk);
    g.fillStyle = grd;
    g.beginPath();
    g.moveTo(-2, -84);
    g.quadraticCurveTo(-24, -62 + sway, -31, -16);
    g.quadraticCurveTo(-16, -22, -3, -36);
    g.closePath(); g.fill();
    g.strokeStyle = 'rgba(0,0,0,.38)'; g.lineWidth = 1; g.stroke();
    return;
  }
  const grd = g.createLinearGradient(-28, -80, 28, -18);
  grd.addColorStop(0, look.capeDk);
  grd.addColorStop(0.5, look.cape);
  grd.addColorStop(1, look.capeDk);
  g.fillStyle = grd;
  g.beginPath();
  g.moveTo(-14, -84);
  g.quadraticCurveTo(-31, -44 + sway, -18, -12);
  g.quadraticCurveTo(-10, -24, -6, -40);
  g.closePath(); g.fill();
  g.beginPath();
  g.moveTo(14, -84);
  g.quadraticCurveTo(31, -44 + sway, 18, -12);
  g.quadraticCurveTo(10, -24, 6, -40);
  g.closePath(); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 1.3;
  g.beginPath(); g.moveTo(-14, -84); g.quadraticCurveTo(-31, -44 + sway, -18, -12); g.stroke();
  g.beginPath(); g.moveTo(14, -84); g.quadraticCurveTo(31, -44 + sway, 18, -12); g.stroke();
  g.strokeStyle = look.trim; g.globalAlpha = 0.28; g.lineWidth = 1;
  g.beginPath(); g.moveTo(-18, -12); g.quadraticCurveTo(-10, -24, -6, -40); g.stroke();
  g.beginPath(); g.moveTo(18, -12); g.quadraticCurveTo(10, -24, 6, -40); g.stroke();
  g.globalAlpha = 1;
}
/* 头：正面露脸、背面只见发/盔、侧面一只眼与鼻梁 */
function heroHead(g, look, mode, t, seed) {
  const hy = -99;
  const side = mode === 'side', back = mode === 'back';
  g.fillStyle = look.skinDk;
  g.fillRect(-4, -88, 8, 9);
  if (look.helm) {
    const grd = g.createLinearGradient(0, hy - 15, 0, hy + 14);
    grd.addColorStop(0, look.armorHi); grd.addColorStop(0.55, look.armor); grd.addColorStop(1, look.cloth);
    g.fillStyle = grd;
    if (side) {
      g.beginPath(); g.ellipse(1, hy, 12, 13.5, 0, 0, 7); g.fill();
      g.fillStyle = '#120e0a'; g.fillRect(4, hy - 2, 9, 3.6);
      g.fillStyle = look.armorHi;
      g.beginPath(); g.arc(-3, hy - 3, 11, Math.PI, Math.PI * 2); g.fill();
    } else {
      g.beginPath(); g.arc(0, hy, 13, 0, 7); g.fill();
      if (!back) {
        g.fillStyle = '#120e0a';
        g.fillRect(-10.5, hy - 2.4, 21, 4.4);
        g.fillRect(-2.4, hy - 11, 4.8, 22);
      } else {
        g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(0, hy - 12); g.lineTo(0, hy + 12); g.stroke();
      }
      g.fillStyle = look.trim; g.globalAlpha = 0.5;
      g.fillRect(-1, hy - 14, 2, 5);
      g.globalAlpha = 1;
    }
    g.strokeStyle = 'rgba(190,60,45,.85)'; g.lineWidth = 2.6;
    g.beginPath(); g.moveTo(0, hy - 13); g.quadraticCurveTo(-6, hy - 23, -14, hy - 19); g.stroke();
    return;
  }
  // 后层头发
  g.fillStyle = look.hairDk;
  g.beginPath(); g.arc(side ? -3 : 0, hy - 1, side ? 12.5 : 14.5, 0, 7); g.fill();
  if (back) {
    g.fillStyle = look.hair;
    g.beginPath(); g.arc(0, hy - 1, 14, 0, 7); g.fill();
  } else if (side) {
    g.fillStyle = look.skin;
    g.beginPath(); g.ellipse(3, hy + 1, 11, 12.5, 0, 0, 7); g.fill();
    g.fillStyle = look.hair;
    g.beginPath(); g.arc(-2, hy - 2, 12.5, 0, 7); g.fill();
    g.fillStyle = look.skin;
    g.beginPath(); g.arc(5, hy + 1, 10.4, 0, 7); g.fill();
    g.beginPath(); g.moveTo(14, hy - 1); g.lineTo(18, hy + 3); g.lineTo(13, hy + 4); g.closePath(); g.fill();
    g.fillStyle = look.glow + '0.95)';
    g.beginPath(); g.ellipse(8.5, hy, 2.6, 1.9, 0, 0, 7); g.fill();
    g.strokeStyle = 'rgba(90,55,45,.5)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(8, hy + 7); g.lineTo(12, hy + 6); g.stroke();
  } else {
    g.fillStyle = look.skin;
    g.beginPath(); g.ellipse(0, hy + 1, 11.5, 12.5, 0, 0, 7); g.fill();
    g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 1; g.stroke();
    g.fillStyle = look.hair;
    g.beginPath();
    g.moveTo(-13, hy - 1);
    g.quadraticCurveTo(-12, hy - 16, 0, hy - 16);
    g.quadraticCurveTo(12, hy - 16, 13, hy - 1);
    g.quadraticCurveTo(7, hy - 8, 0, hy - 7);
    g.quadraticCurveTo(-7, hy - 8, -13, hy - 1);
    g.closePath(); g.fill();
    if (look.spiky) {
      g.beginPath();
      g.moveTo(-11, hy - 5); g.lineTo(-14, hy - 15); g.lineTo(-6, hy - 11); g.lineTo(-3, hy - 19);
      g.lineTo(2, hy - 11); g.lineTo(8, hy - 18); g.lineTo(9, hy - 9); g.lineTo(15, hy - 12);
      g.lineTo(11, hy - 3);
      g.closePath(); g.fill();
    }
    g.fillStyle = look.glow + '0.95)';
    g.fillRect(-6.4, hy - 1, 4.2, 2.6);
    g.fillRect(2.2, hy - 1, 4.2, 2.6);
    g.strokeStyle = 'rgba(90,55,45,.55)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(-2, hy + 7.5); g.lineTo(2, hy + 7.5); g.stroke();
    if (look.hood) {
      g.strokeStyle = look.clothHi; g.lineWidth = 2.8;
      g.beginPath(); g.arc(0, hy - 1, 15.2, Math.PI * 1.04, Math.PI * 1.96); g.stroke();
    }
  }
  if (look.hairLong) {
    g.fillStyle = look.hairDk;
    if (back) {
      g.beginPath(); g.moveTo(-12, hy + 4); g.quadraticCurveTo(-14, hy + 30, -6, hy + 38);
      g.quadraticCurveTo(0, hy + 24, 0, hy + 6); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(12, hy + 4); g.quadraticCurveTo(14, hy + 30, 6, hy + 38);
      g.quadraticCurveTo(0, hy + 24, 0, hy + 6); g.closePath(); g.fill();
    } else if (side) {
      g.beginPath(); g.moveTo(-6, hy + 2); g.quadraticCurveTo(-16, hy + 22, -12, hy + 34);
      g.quadraticCurveTo(-4, hy + 20, -1, hy + 4); g.closePath(); g.fill();
    } else {
      g.beginPath(); g.moveTo(-12, hy + 2); g.quadraticCurveTo(-17, hy + 22, -12, hy + 32);
      g.quadraticCurveTo(-6, hy + 18, -5, hy + 4); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(12, hy + 2); g.quadraticCurveTo(17, hy + 22, 12, hy + 32);
      g.quadraticCurveTo(6, hy + 18, 5, hy + 4); g.closePath(); g.fill();
    }
  }
}
/* 武器：笙长剑 / 烬火焰巨剑 / 芜双刀 / 砺战锤与圆盾 */
function heroWeapon(g, look, hands, mode, atk, t) {
  const front = hands.front, back = hands.back;
  const wAng = (mode === 'side' ? 0.95 : 0.3) + atk * (mode === 'side' ? 1.35 : 0.85);
  if (look.weapon === 'dual') {
    g.save(); g.translate(front[0], front[1]); g.rotate(wAng - 0.3);
    g.fillStyle = '#2b2018'; rrect(g, -2, -1, 4, 10, 2); g.fill();
    heroBlade(g, 24, 2.3, look, 0.8);
    g.restore();
    g.save(); g.translate(back[0], back[1]); g.rotate(-wAng * 0.75);
    g.fillStyle = '#2b2018'; rrect(g, -2, -1, 4, 9, 2); g.fill();
    heroBlade(g, 20, 2, look, 0.6);
    g.restore();
    return;
  }
  if (look.weapon === 'shield') {
    g.save(); g.translate(front[0], front[1]); g.rotate(wAng * 0.5);
    g.fillStyle = '#3a2a1a'; rrect(g, -1.8, -20, 3.6, 28, 1.8); g.fill();
    const hg = g.createLinearGradient(-8, -28, 8, -14);
    hg.addColorStop(0, look.armorHi); hg.addColorStop(1, look.armor);
    g.fillStyle = hg; rrect(g, -8, -28, 16, 12, 2.6); g.fill();
    g.strokeStyle = look.trim; g.lineWidth = 1.3; g.stroke();
    g.restore();
    g.save(); g.translate(back[0], back[1] + 8);
    const sg = g.createRadialGradient(-4, -6, 2, 0, 0, 22);
    sg.addColorStop(0, look.armorHi); sg.addColorStop(0.7, look.armor); sg.addColorStop(1, look.cloth);
    g.fillStyle = sg;
    g.beginPath(); g.ellipse(0, 0, 5.6, 15, 0, 0, 7); g.fill();
    g.strokeStyle = look.trim; g.lineWidth = 1.6; g.stroke();
    g.fillStyle = look.armorHi;
    g.beginPath(); g.arc(0, 0, 2.4, 0, 7); g.fill();
    g.restore();
    return;
  }
  g.save(); g.translate(front[0], front[1]); g.rotate(wAng);
  g.fillStyle = '#2f2318'; rrect(g, -2.2, -2, 4.4, 12, 2); g.fill();
  g.fillStyle = look.trim; rrect(g, -7, -4, 14, 4, 2); g.fill();
  if (look.weapon === 'flame') {
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = 'rgba(255,120,50,.30)';
    g.beginPath(); g.ellipse(0, -22, 8, 23, 0, 0, 7); g.fill();
    g.globalCompositeOperation = 'source-over';
    const fg = g.createLinearGradient(0, 0, 0, -48);
    fg.addColorStop(0, '#7a1e0c'); fg.addColorStop(0.5, look.bladeDk); fg.addColorStop(1, '#fff0b8');
    g.fillStyle = fg;
    g.beginPath();
    g.moveTo(-4, 2);
    g.lineTo(-3, -24); g.lineTo(-5, -29); g.lineTo(-1.5, -33); g.lineTo(-2.6, -36);
    g.lineTo(0, -39); g.lineTo(2.6, -36); g.lineTo(1.5, -33); g.lineTo(5, -29);
    g.lineTo(3, -24); g.lineTo(4, 2); g.closePath(); g.fill();
  } else {
    heroBlade(g, 34, 2.4, look, 0.75);
    g.strokeStyle = look.glow + '0.5)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, -4); g.lineTo(0, -30); g.stroke();
  }
  g.restore();
}
function heroBlade(g, len, w, look, glowA) {
  const grd = g.createLinearGradient(0, 0, 0, -len);
  grd.addColorStop(0, look.bladeDk); grd.addColorStop(0.55, look.blade); grd.addColorStop(1, '#ffffff');
  g.fillStyle = grd;
  g.beginPath();
  g.moveTo(-w, 2); g.lineTo(-w * 0.72, -len + 8); g.lineTo(0, -len);
  g.lineTo(w * 0.72, -len + 8); g.lineTo(w, 2); g.closePath(); g.fill();
  g.strokeStyle = look.glow + glowA + ')'; g.lineWidth = 1; g.stroke();
}
/* 四向角色主体：cx 为脚底中心，baseY 为脚底，size 为身高像素 */
Art.drawHeroDir = function (ctx, heroId, cx, baseY, size, t, opt) {
  opt = opt || {};
  const look = HERO_LOOK[heroId] || HERO_LOOK.sheng;
  const dir = opt.dir || 'down';
  const state = opt.state || 'idle';
  const ph = opt.phase || 0;
  const mode = dir === 'up' ? 'back' : (dir === 'left' || dir === 'right') ? 'side' : 'front';
  const side = mode === 'side';
  const k = size / 120;
  const sw = Math.sin((ph % 1) * Math.PI * 2);
  const seed = opt.seed || 0;
  let bob = Math.sin(t * 1.9 + seed) * 0.9;
  let rot = 0, dx = 0, legA = 0, legB = 0, liftA = 0, liftB = 0, armSw = 0, atk = 0;
  if (state === 'walk') {
    bob = -Math.abs(sw) * 3.2;
    if (side) { legA = -sw * 0.55; legB = sw * 0.55; armSw = sw * 0.5; }
    else { liftA = Math.max(0, sw) * 6; liftB = Math.max(0, -sw) * 6; armSw = sw * 0.3; }
  } else if (state === 'attack') {
    atk = clamp(opt.attackK == null ? 1 : opt.attackK, 0, 1);
    const p = Math.sin(atk * Math.PI);
    dx = side ? p * 10 : 0;
    bob = -p * 3.2;
    rot = side ? -p * 0.12 : 0;
  } else if (state === 'down') {
    rot = 1.2; dx = side ? 8 : 0; bob = 0;
  }
  if (opt.hurt) { const hu = clamp(opt.hurt, 0, 1); rot += hu * 0.1; dx -= hu * 4; }

  const bodyW = side ? 24 : 34;
  const hipY = -46, shoulderY = -82;
  // 地面阴影
  ctx.save();
  ctx.globalAlpha = 0.42;
  const shw = 26 * k;
  const shg = ctx.createRadialGradient(cx, baseY + 2, 2, cx, baseY + 2, shw);
  shg.addColorStop(0, 'rgba(0,0,0,.62)'); shg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = shg;
  ctx.beginPath(); ctx.ellipse(cx, baseY + 2, shw, shw * 0.34, 0, 0, 7); ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.translate(cx + dx * k, baseY + bob * k);
  if (dir === 'left') ctx.scale(-1, 1);
  ctx.rotate(rot);
  ctx.scale(k, k);
  const g = ctx;
  const flap = Math.sin(t * 2.3 + seed) * 2 + (state === 'walk' ? Math.abs(sw) * 2.2 : 0);
  heroCape(g, look, mode, flap, Math.sin(t * 2.6 + seed) * 2.4);
  // 腿
  if (side) {
    heroLeg(g, -2, hipY, 44, 11, legB, look.cloth, look.clothHi);
    heroLeg(g, 2, hipY, 44, 11, legA, look.clothHi, look.clothHi);
  } else {
    heroLeg(g, -8, hipY - liftA, 44, 11, 0, look.cloth, look.clothHi);
    heroLeg(g, 8, hipY - liftB, 44, 11, 0, look.cloth, look.clothHi);
  }
  // 手的位置
  let frontX, frontY, backX, backY;
  if (side) {
    frontX = 11 + atk * 4; frontY = shoulderY + 24 - atk * 8 + armSw * 5;
    backX = -6; backY = shoulderY + 24 - armSw * 5;
  } else {
    frontX = bodyW / 2 + 4; frontY = shoulderY + 25 + armSw * 5;
    backX = -bodyW / 2 - 4; backY = shoulderY + 25 - armSw * 5;
  }
  const hands = { front: [frontX, frontY], back: [backX, backY] };
  if (mode === 'back') heroWeapon(g, look, hands, mode, atk, t);
  if (side) heroArmTo(g, -4, shoulderY + 2, backX, backY, 8, look.cloth, look.skinDk);
  // 躯干
  const tg = g.createLinearGradient(-bodyW / 2, -84, bodyW / 2, -46);
  tg.addColorStop(0, look.armorHi); tg.addColorStop(0.42, look.armor); tg.addColorStop(1, look.cloth);
  g.fillStyle = tg;
  rrect(g, -bodyW / 2, -84, bodyW, 38, 7); g.fill();
  g.strokeStyle = look.trim; g.globalAlpha = 0.5; g.lineWidth = 1.3; g.stroke(); g.globalAlpha = 1;
  g.strokeStyle = 'rgba(0,0,0,.42)'; g.lineWidth = 1.6;
  rrect(g, -bodyW / 2, -84, bodyW, 38, 7); g.stroke();
  g.fillStyle = 'rgba(255,232,190,.12)';
  rrect(g, -bodyW / 2 + 2, -82, bodyW * 0.26, 32, 5); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.22)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(bodyW * 0.18, -78); g.quadraticCurveTo(bodyW * 0.26, -66, bodyW * 0.2, -56); g.stroke();
  g.fillStyle = look.trim; g.fillRect(-bodyW / 2, -53, bodyW, 5);
  if (mode === 'back') {
    g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 1.1;
    g.beginPath(); g.moveTo(0, -82); g.lineTo(0, -54); g.stroke();
  } else {
    g.strokeStyle = look.trim; g.globalAlpha = 0.4; g.lineWidth = 1.2;
    g.beginPath(); g.moveTo(0, -80); g.lineTo(0, -56); g.stroke(); g.globalAlpha = 1;
    g.fillStyle = look.glow + '0.85)';
    g.beginPath(); g.moveTo(0, -75); g.lineTo(2.6, -70); g.lineTo(0, -65); g.lineTo(-2.6, -70); g.closePath(); g.fill();
    g.fillStyle = look.clothHi;
    g.beginPath(); g.moveTo(-5, -50); g.lineTo(5, -50); g.lineTo(3, -28); g.lineTo(-3, -28); g.closePath(); g.fill();
    g.strokeStyle = look.trim; g.globalAlpha = 0.35; g.lineWidth = 1; g.stroke(); g.globalAlpha = 1;
  }
  // 肩甲
  g.fillStyle = look.armorHi;
  g.beginPath(); g.ellipse(-bodyW / 2 + 1, -80, side ? 6.5 : 9, 7, -0.28, 0, 7); g.fill();
  if (!side) { g.beginPath(); g.ellipse(bodyW / 2 - 1, -80, 9, 7, 0.28, 0, 7); g.fill(); }
  g.strokeStyle = 'rgba(0,0,0,.32)'; g.lineWidth = 1;
  g.beginPath(); g.ellipse(-bodyW / 2 + 1, -80, side ? 6.5 : 9, 7, -0.28, 0, 7); g.stroke();
  // 头
  heroHead(g, look, mode, t, seed);
  // 近侧手臂 + 武器
  if (!side) heroArmTo(g, -bodyW / 2 - 2, shoulderY + 2, backX, backY, 8, look.cloth, look.skinDk);
  heroArmTo(g, side ? 3 : bodyW / 2 + 2, shoulderY + 2, frontX, frontY, 8.5, look.clothHi, look.skin);
  if (mode !== 'back') heroWeapon(g, look, hands, mode, atk, t);
  ctx.restore();
};
Art.drawHeroFigure = function (ctx, key, cx, baseY, h, t, opt) {
  opt = opt || {};
  const heroId = opt.hero || Art.heroIdOfKey(key);
  const dir = opt.dir || 'down';
  const state = opt.state || 'idle';
  const attackK = clamp(opt.attackK == null ? 1 : opt.attackK, 0, 1);
  const dirKey = Art.heroDirKey(heroId, dir);
  const c = dirKey && Art.cutouts && Art.cutouts[dirKey];
  // 四向立绘未就绪：退回矢量四向小人，保证角色不会消失
  if (!c) {
    Art.drawHeroDir(ctx, heroId, cx, baseY, h, t, opt);
    return true;
  }
  const flip = dir === 'left' ? -1 : (dir === 'right' ? 1 : 0);
  const side = flip !== 0;
  const w = c.width / c.height * h;
  const ph = opt.phase || 0;
  const seed = opt.seed || 0;
  const cyc = (ph % 1) * Math.PI * 2;
  let bob = 0, rot = 0, dx = 0, sx = 1, sy = 1, legRot = 0, alpha = 1, ghost = 0;
  if (state === 'walk') {
    const s = Math.sin(cyc), a = Math.abs(s);
    bob = -a * h * 0.030;
    // 侧面迈步幅度更大；正/背面只做轻微错步与起伏
    rot = s * (side ? 0.028 : 0.012);
    legRot = s * (side ? 0.16 : 0.07);
    sx = 1 + a * 0.014; sy = 1 - a * 0.010;
  } else if (state === 'attack') {
    const p = Math.sin(attackK * Math.PI);
    dx = flip * p * h * 0.14;
    rot = flip * p * 0.07;
    bob = -p * h * 0.030;
    sx = 1 + p * 0.018; sy = 1 - p * 0.014;
    ghost = p;
  } else if (state === 'down') {
    rot = 1.16; dx = (flip || 1) * h * 0.10;
    bob = h * 0.02; alpha = 0.9;
  } else {
    const br = Math.sin(t * 1.8 + seed);
    bob = br * h * 0.004;
    sy = 1 + br * 0.006; sx = 1 - br * 0.003;
  }
  if (opt.hurt) {
    const hu = clamp(opt.hurt, 0, 1);
    rot += (flip || 1) * hu * 0.08;
    dx -= (flip || 1) * hu * h * 0.03;
    sy *= 1 - hu * 0.02;
  }
  const hip = Math.round(c.height * 0.60);
  const hipH = hip / c.height * h;
  const legH = h - hipH;
  const overlap = h * 0.045;
  const drawBody = function (g) {
    g.save();
    g.translate(0, -legH);
    g.rotate(legRot);
    g.drawImage(c, 0, hip, c.width, c.height - hip, -w / 2, 0, w, legH + 1);
    g.restore();
    g.drawImage(c, 0, 0, c.width, Math.min(c.height, hip + 8), -w / 2, -h, w, hipH + overlap);
  };
  // 地面阴影
  const shadowSpr = Art.cached('figShadow', 128, 64, function (g, sw, sh) {
    const rg = g.createRadialGradient(sw / 2, sh / 2, 2, sw / 2, sh / 2, sw / 2);
    rg.addColorStop(0, 'rgba(0,0,0,.70)'); rg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = rg; g.fillRect(0, 0, sw, sh);
  });
  ctx.save();
  ctx.globalAlpha = 0.46 * alpha;
  const sw2 = Math.max(18, w * 0.40);
  ctx.drawImage(shadowSpr, cx - sw2, baseY + 1 - sw2 * 0.33, sw2 * 2, sw2 * 0.66);
  ctx.restore();
  // 攻击残影
  if (ghost > 0.12) {
    ctx.save();
    ctx.globalAlpha = 0.15 * ghost;
    ctx.translate(cx + dx - flip * h * 0.05, baseY + bob);
    ctx.rotate(rot);
    ctx.scale(sx, sy);
    drawBody(ctx);
    ctx.restore();
  }
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx + dx, baseY + bob);
  ctx.rotate(rot);
  ctx.scale(sx, sy);
  drawBody(ctx);
  ctx.restore();
  // 挥砍弧光：颜色跟随角色（p58：战斗层改由 P58 统一演出，可用 noSlash 关闭）
  if (state === 'attack' && attackK > 0.15 && !opt.noSlash) {
    const p = Math.sin(attackK * Math.PI);
    ctx.save();
    ctx.translate(cx + dx, baseY + bob);
    ctx.scale(flip || 1, 1);
    ctx.globalCompositeOperation = 'lighter';
    const r = h * 0.30, a0 = -1.25 + (1 - p) * 0.6;
    ctx.strokeStyle = (opt.fxColor || 'rgba(255,226,160,') + (0.8 * p) + ')';
    ctx.lineWidth = h * 0.028 * p + 2;
    ctx.beginPath(); ctx.arc(w * 0.16, -h * 0.55, r, a0, a0 + 1.2); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,' + (0.4 * p) + ')';
    ctx.lineWidth = h * 0.009 * p + 1;
    ctx.beginPath(); ctx.arc(w * 0.16, -h * 0.55, r, a0, a0 + 1.2); ctx.stroke();
    ctx.restore();
  }
  return true;
};

/* ---------- 角色攻击特效：四角色各一套，纯参数化绘制（不缓存粒子，移动端可降级） ---------- */
const ART_HERO_FX={
  sheng:{dur:0.34,color:'150,215,255',style:'blade'},
  jin:{dur:0.52,color:'255,150,70',style:'burn'},
  wu:{dur:0.56,color:'190,140,255',style:'soul'},
  li:{dur:0.66,color:'255,200,120',style:'quake'}
};
Art.heroFxDur=function(id){ return (ART_HERO_FX[id]||ART_HERO_FX.sheng).dur; };
/* 小尺寸离屏缓存：阴影/光池等每帧复用，避免重复创建渐变 */
Art._spr={};
Art.cached=function(key,w,h,build){
  if(Art._spr[key]) return Art._spr[key];
  const c=mkCanvas(w,h); build(c.getContext('2d'),w,h); Art._spr[key]=c; return c;
};
Art.heroFxColor=function(id){ return 'rgba('+((ART_HERO_FX[id]||ART_HERO_FX.sheng).color)+','; };
Art.heroFx=function(ctx,id,cx,cy,size,k,opt){
  opt=opt||{};
  k=clamp(k,0,1);
  if(k>=1) return;
  const cfg=ART_HERO_FX[id]||ART_HERO_FX.sheng;
  const col=cfg.color;
  const low=!!opt.low, crit=!!opt.crit, kill=!!opt.kill;
  const grow=kill?1.35:1;
  const a=k<0.12?k/0.12:1-(k-0.12)/0.88;
  const e=1-Math.pow(1-k,2);
  ctx.save();
  ctx.globalCompositeOperation='lighter';
  if(cfg.style==='blade'){
    // 三重冷色刀光，错峰掠过
    for(let i=0;i<3;i++){
      const kk=clamp((k-i*0.10)/0.62,0,1);
      if(kk<=0) continue;
      const aa=Math.sin(kk*Math.PI);
      const r=size*(0.34+i*0.055)*grow;
      const rot=-0.9+i*0.6+(1-kk)*0.5;
      ctx.strokeStyle='rgba('+col+','+(0.72*aa)+')';
      ctx.lineWidth=Math.max(2,size*0.024*aa);
      ctx.beginPath(); ctx.arc(cx,cy,r,rot,rot+1.45); ctx.stroke();
      ctx.strokeStyle='rgba(255,255,255,'+(0.55*aa)+')';
      ctx.lineWidth=Math.max(1,size*0.007*aa);
      ctx.beginPath(); ctx.arc(cx,cy,r,rot,rot+1.45); ctx.stroke();
    }
    // 剑气拖尾
    const n=low?7:14;
    for(let i=0;i<n;i++){
      const ang=(i/n)*6.283+0.4;
      const r0=size*(0.16+e*0.34), r1=r0+size*0.30*(1-k);
      ctx.strokeStyle='rgba('+col+','+(0.34*(1-k))+')';
      ctx.lineWidth=1.6;
      ctx.beginPath();
      ctx.moveTo(cx+Math.cos(ang)*r0,cy+Math.sin(ang)*r0*0.7);
      ctx.lineTo(cx+Math.cos(ang)*r1,cy+Math.sin(ang)*r1*0.7);
      ctx.stroke();
    }
    // 交错直斩：与弧光叠加，读起来更像快速连斩
    for(let i=0;i<3;i++){
      const kk=clamp((k-i*0.12)/0.5,0,1);
      if(kk<=0) continue;
      const aa=Math.sin(kk*Math.PI);
      const ang=-0.9+i*0.75;
      const len=size*0.62*grow;
      const mx=cx, my=cy;
      const dx=Math.cos(ang)*len*0.5, dy=Math.sin(ang)*len*0.5*0.72;
      ctx.strokeStyle='rgba(225,246,255,'+(0.85*aa)+')';
      ctx.lineWidth=Math.max(2,size*0.013*aa);
      ctx.beginPath(); ctx.moveTo(mx-dx,my-dy); ctx.lineTo(mx+dx,my+dy); ctx.stroke();
      ctx.strokeStyle='rgba('+col+','+(0.45*aa)+')';
      ctx.lineWidth=Math.max(4,size*0.030*aa);
      ctx.beginPath(); ctx.moveTo(mx-dx,my-dy); ctx.lineTo(mx+dx,my+dy); ctx.stroke();
    }
    if(crit){ // 暴击：白蓝刀环
      ctx.strokeStyle='rgba(210,240,255,'+(0.7*(1-k))+')';
      ctx.lineWidth=3;
      ctx.beginPath(); ctx.arc(cx,cy,size*0.62*e*grow,0,7); ctx.stroke();
    }
  }else if(cfg.style==='burn'){
    // 火焰爆发：中心亮斑 + 火环
    const flash=ctx.createRadialGradient(cx,cy,2,cx,cy,size*0.42);
    flash.addColorStop(0,'rgba(255,235,180,'+(0.55*(1-k))+')');
    flash.addColorStop(0.5,'rgba(255,120,50,'+(0.30*(1-k))+')');
    flash.addColorStop(1,'rgba(255,80,30,0)');
    ctx.fillStyle=flash;
    ctx.fillRect(cx-size*0.5,cy-size*0.5,size,size);
    const rr=size*(0.16+e*0.52)*grow;
    ctx.strokeStyle='rgba(255,140,60,'+(0.82*(1-k))+')';
    ctx.lineWidth=size*0.05*(1-k)+2;
    ctx.beginPath(); ctx.ellipse(cx,cy+size*0.16,rr,rr*0.46,0,0,7); ctx.stroke();
    const n=low?5:8;
    for(let i=0;i<n;i++){
      const off=(i/(n-1)-0.5)*size*0.58;
      const hgt=size*(0.34+0.20*Math.sin(i*2.1+k*8))*Math.sin(Math.PI*Math.min(1,k*1.15));
      const bx=cx+off, by=cy+size*0.12;
      const g=ctx.createLinearGradient(bx,by,bx,by-hgt);
      g.addColorStop(0,'rgba(255,90,40,0)');
      g.addColorStop(0.45,'rgba(255,120,50,'+(0.5*(1-k))+')');
      g.addColorStop(1,'rgba(255,230,150,0)');
      ctx.fillStyle=g;
      ctx.beginPath();
      ctx.moveTo(bx-size*0.06,by);
      ctx.quadraticCurveTo(bx-size*0.05,by-hgt*0.6,bx,by-hgt);
      ctx.quadraticCurveTo(bx+size*0.05,by-hgt*0.6,bx+size*0.06,by);
      ctx.fill();
    }
    const m=low?6:14;
    for(let i=0;i<m;i++){
      const ang=(i/m)*6.283+i*0.37;
      const rr2=size*(0.10+e*0.44*(0.6+(i%3)*0.2))*grow;
      const px=cx+Math.cos(ang)*rr2;
      const py=cy+Math.sin(ang)*rr2*0.55-e*size*0.20*(0.4+(i%4)*0.2);
      ctx.fillStyle='rgba(255,'+(150+(i%4)*20)+',70,'+(0.8*(1-k))+')';
      ctx.beginPath(); ctx.arc(px,py,1.6+(i%3),0,7); ctx.fill();
    }
    // 灼烧余烬：尾段贴地残留
    const ra=Math.pow(1-k,0.45)*0.55;
    for(let i=0;i<4;i++){
      const px=cx+(i-1.5)*size*0.16, py=cy+size*0.2+Math.sin(i*2.1+k*6)*2;
      ctx.fillStyle='rgba(255,120,50,'+ra+')';
      ctx.beginPath(); ctx.arc(px,py,2.2,0,7); ctx.fill();
    }
    if(crit){
      ctx.strokeStyle='rgba(255,220,150,'+(0.75*(1-k))+')';
      ctx.lineWidth=3;
      ctx.beginPath(); ctx.ellipse(cx,cy+size*0.16,rr*1.25,rr*0.55,0,0,7); ctx.stroke();
    }
  }else if(cfg.style==='soul'){
    // 魂念中心的幽光
    const flash=ctx.createRadialGradient(cx,cy,2,cx,cy,size*0.38);
    flash.addColorStop(0,'rgba(225,200,255,'+(0.40*(1-k))+')');
    flash.addColorStop(0.6,'rgba(150,110,240,'+(0.22*(1-k))+')');
    flash.addColorStop(1,'rgba(90,60,170,0)');
    ctx.fillStyle=flash;
    ctx.fillRect(cx-size*0.45,cy-size*0.45,size*0.9,size*0.9);
    // 紫青魂念螺旋
    for(let s=0;s<2;s++){
      const dir=s?1:-1;
      ctx.beginPath();
      for(let i=0;i<=18;i++){
        const q=i/18;
        const ang=q*6.0*dir+k*4+s*Math.PI;
        const rr=size*(0.44-0.26*q)*(1-e*0.3)*grow;
        const px=cx+Math.cos(ang)*rr;
        const py=cy+Math.sin(ang)*rr*0.6+size*0.04;
        i?ctx.lineTo(px,py):ctx.moveTo(px,py);
      }
      ctx.strokeStyle=s?'rgba(130,240,190,'+(0.5*(1-k))+')':'rgba(190,140,255,'+(0.55*(1-k))+')';
      ctx.lineWidth=size*0.020*(1-k)+1.5;
      ctx.stroke();
    }
    // 符环
    const rr2=size*(0.30+e*0.18)*grow;
    ctx.setLineDash([size*0.05,size*0.03]);
    ctx.strokeStyle='rgba(200,150,255,'+(0.6*(1-k))+')';
    ctx.lineWidth=2.4;
    ctx.beginPath(); ctx.ellipse(cx,cy+size*0.08,rr2,rr2*0.55,k*2,0,7); ctx.stroke();
    ctx.setLineDash([]);
    // 束缚魂丝
    for(let i=0;i<(low?2:3);i++){
      const ang=-2.2+i*1.5;
      const sx=cx+Math.cos(ang)*size*0.55, sy=cy+Math.sin(ang)*size*0.35;
      ctx.strokeStyle='rgba(120,230,170,'+(0.5*Math.sin(k*Math.PI))+')';
      ctx.lineWidth=2;
      ctx.beginPath();
      ctx.moveTo(sx,sy);
      ctx.quadraticCurveTo(cx+(sx-cx)*0.2,cy-20+(sy-cy)*0.2,cx,cy+size*0.06);
      ctx.stroke();
    }
    // 吸魂光点向中心汇聚
    for(let i=0;i<(low?4:7);i++){
      const ang=(i/7)*6.283+0.8;
      const rr3=size*(0.55*(1-e)+0.06)*grow;
      ctx.fillStyle='rgba(220,190,255,'+(0.75*(1-k))+')';
      ctx.beginPath(); ctx.arc(cx+Math.cos(ang)*rr3,cy+Math.sin(ang)*rr3*0.6,2.2,0,7); ctx.fill();
    }
    if(crit){
      ctx.strokeStyle='rgba(150,255,210,'+(0.7*(1-k))+')';
      ctx.lineWidth=2.5;
      ctx.beginPath(); ctx.ellipse(cx,cy+size*0.05,size*0.66*e*grow,size*0.38*e*grow,0,0,7); ctx.stroke();
    }
  }else{
    // 岩盾冲击：地面震波 + 碎石 + 尘环
    const gy=cy+size*0.40;
    const rr=size*(0.18+e*0.78)*grow;
    ctx.strokeStyle='rgba(255,205,120,'+(0.78*(1-k))+')';
    ctx.lineWidth=size*0.035*(1-k)+2;
    ctx.beginPath(); ctx.ellipse(cx,gy,rr,rr*0.34,0,0,7); ctx.stroke();
    if(crit){
      ctx.strokeStyle='rgba(255,235,180,'+(0.55*(1-k))+')';
      ctx.lineWidth=2;
      ctx.beginPath(); ctx.ellipse(cx,gy,rr*1.22,rr*0.42,0,0,7); ctx.stroke();
    }
    ctx.fillStyle='rgba(205,186,156,'+(0.12*(1-k))+')';
    ctx.beginPath(); ctx.ellipse(cx,gy,rr*0.92,rr*0.30,0,0,7); ctx.fill();
    const m=low?6:12;
    for(let i=0;i<m;i++){
      const ang=-Math.PI/2+(i/m-0.5)*2.3;
      const sp=size*(0.30+(i%4)*0.12);
      const px=cx+Math.cos(ang)*sp*e*grow;
      const py=gy+Math.sin(ang)*sp*0.8*e+size*0.55*e*e;
      const rot=i*0.9+e*4;
      const ss=12+(i%4)*4.5;
      ctx.save();
      ctx.translate(px,py); ctx.rotate(rot);
      ctx.fillStyle='rgba(225,208,178,'+(0.85*(1-k))+')';
      ctx.beginPath(); ctx.moveTo(-ss,0); ctx.lineTo(0,-ss*0.8); ctx.lineTo(ss*0.9,ss*0.3); ctx.closePath(); ctx.fill();
      ctx.strokeStyle='rgba(58,46,34,'+(0.65*(1-k))+')';
      ctx.lineWidth=1.6; ctx.stroke();
      ctx.restore();
    }
    // 中央钝击星芒
    ctx.strokeStyle='rgba(255,240,200,'+(0.8*(1-k))+')';
    ctx.lineWidth=2.4;
    for(let i=0;i<6;i++){
      const ang=i*1.047+0.3;
      const r0=size*0.06, r1=size*(0.10+e*0.30)*grow;
      ctx.beginPath();
      ctx.moveTo(cx+Math.cos(ang)*r0,cy+Math.sin(ang)*r0*0.7);
      ctx.lineTo(cx+Math.cos(ang)*r1,cy+Math.sin(ang)*r1*0.7);
      ctx.stroke();
    }
    // 地面尘土上扬，强调厚重
    ctx.fillStyle='rgba(190,168,138,'+(0.10*(1-k))+')';
    ctx.beginPath(); ctx.ellipse(cx,gy-size*0.1*e,rr*0.8,rr*0.26,0,0,7); ctx.fill();
  }
  if(crit||kill){
    // 暴击/击杀统一的白热冲击环（小范围，不遮屏）
    ctx.strokeStyle='rgba(255,248,225,'+((crit?0.55:0.42)*(1-k))+')';
    ctx.lineWidth=2.5;
    ctx.beginPath(); ctx.arc(cx,cy,size*(0.10+e*0.62)*grow,0,7); ctx.stroke();
  }
  ctx.restore();
};

/* ---------- 怪物 ---------- */
function monPalette(theme,seed){
  const pals=[
    ['#5a3228','#a86a48','#ff7a4a'], // 0 破碎砖塔 · 锈褐
    ['#33422f','#6d8c4e','#a8e05a'], // 1 朽木之塔 · 苔绿
    ['#4a3a24','#9c7a44','#ffcf6a'], // 2 黄土高塔 · 土黄
    ['#3d3050','#7a5fa8','#c07aff'], // 3 幽冥尖塔 · 紫
    ['#4a2f22','#9a5c34','#ff8a4a'], // 4 铁锈回廊 · 铁锈
    ['#3a3a3e','#8a8a8e','#e8e8f0'], // 5 白骨墓室 · 骨白
    ['#4a1a14','#a83424','#ff5a3a'], // 6 熔岩深井 · 熔红
    ['#243a2a','#4e8a5a','#7af0a0'], // 7 苍苔古阶 · 苍绿
    ['#2a3c4c','#5f8fa8','#a8e0ff'], // 8 星霜高阁 · 霜蓝
    ['#2a1c38','#6a3c96','#e07aff']  // 9 恶念之巅 · 恶紫
  ];
  const p=pals[theme%10].slice();
  if(seed%3===1){ p[0]=pals[(theme+1)%10][0]; }
  return {dark:p[0],mid:p[1],glow:p[2]||'#ff7a5a'};
}
Art.drawMonster = function(ctx,x,y,size,info,t,opt){
  opt=opt||{};
  const s=size/120;
  const theme=info.theme||0;
  const seed=hashStr(info.sprite||info.name||'m');
  const shape=MON_VEC_SHAPE[Art.monFamily(info)]||0;
  const pal=monPalette(theme,seed);
  const tier=info.tier||0;
  const bob=Math.sin(t*2.2+seed%7)*3*s;
  const breathe=1+Math.sin(t*3.1+seed%5)*(tier>=2?0.025:0.04);
  ctx.save();
  ctx.translate(x,y+bob);
  ctx.scale(s*breathe,s*breathe);
  // 影子
  const sh=ctx.createRadialGradient(0,48,4,0,48,38);
  sh.addColorStop(0,'rgba(0,0,0,.6)'); sh.addColorStop(1,'rgba(0,0,0,0)');
  ctx.fillStyle=sh; ctx.beginPath(); ctx.ellipse(0,48,36,13,0,0,7); ctx.fill();
  // 灵光
  if(tier>0){
    const aura=0.25+tier*0.12;
    glow(ctx,0,-4,64*tier*0.5+38,'rgba(255,90,70,ALPHA)',aura);
  }
  const bodyY=-6;
  if(shape===0){ // 泥怪
    const g=ctx.createRadialGradient(-10,-24,4,0,0,52);
    g.addColorStop(0,pal.mid); g.addColorStop(.6,pal.dark); g.addColorStop(1,'#120b09');
    ctx.fillStyle=g;
    ctx.beginPath();
    ctx.ellipse(0,10,34,30,0,Math.PI,0,true);
    ctx.quadraticCurveTo(34,42,0,42);
    ctx.quadraticCurveTo(-34,42,-34,10);
    ctx.fill();
    ctx.strokeStyle='rgba(255,180,120,.16)'; ctx.lineWidth=2; ctx.stroke();
    // 滴落
    ctx.fillStyle=pal.dark;
    for(let i=0;i<3;i++){ const dx=-18+i*17; ctx.beginPath(); ctx.ellipse(dx,38+Math.sin(t*2+i)*2,4,7,0,0,7); ctx.fill(); }
  }else if(shape===1){ // 骷髅/亡魂
    ctx.fillStyle=pal.dark;
    ctx.beginPath();
    ctx.moveTo(-26,40); ctx.quadraticCurveTo(-34,-6,-16,-20);
    ctx.quadraticCurveTo(0,-30,16,-20);
    ctx.quadraticCurveTo(34,-6,26,40);
    ctx.quadraticCurveTo(0,30,-26,40); ctx.fill();
    const g=ctx.createRadialGradient(-8,-28,3,0,-14,30);
    g.addColorStop(0,'#efe6d2'); g.addColorStop(.6,pal.mid); g.addColorStop(1,'#3a2f28');
    ctx.fillStyle=g;
    ctx.beginPath(); ctx.ellipse(0,-20,20,21,0,0,7); ctx.fill();
    ctx.fillStyle='#1a1210';
    ctx.beginPath(); ctx.ellipse(-8,-22,5.5,7,0,0,7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(8,-22,5.5,7,0,0,7); ctx.fill();
    ctx.beginPath(); ctx.moveTo(0,-14); ctx.lineTo(-4,-7); ctx.lineTo(4,-7); ctx.fill();
    ctx.strokeStyle='rgba(0,0,0,.4)'; ctx.lineWidth=1.2;
    for(let i=-2;i<=2;i++){ ctx.beginPath(); ctx.moveTo(i*6,-10); ctx.lineTo(i*6,-3); ctx.stroke(); }
  }else if(shape===2){ // 蜘蛛
    ctx.strokeStyle=pal.dark; ctx.lineWidth=4; ctx.lineCap='round';
    for(let i=0;i<4;i++){
      const sw=Math.sin(t*4+i)*6;
      for(const side of [-1,1]){
        ctx.beginPath();
        ctx.moveTo(side*8,4);
        ctx.quadraticCurveTo(side*30,-6+i*8+sw,side*40,26+i*4);
        ctx.stroke();
      }
    }
    const g=ctx.createRadialGradient(-6,-12,3,0,0,34);
    g.addColorStop(0,pal.mid); g.addColorStop(.7,pal.dark); g.addColorStop(1,'#100a08');
    ctx.fillStyle=g;
    ctx.beginPath(); ctx.ellipse(0,0,22,26,0,0,7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(0,-24,14,12,0,0,7); ctx.fill();
    for(let i=0;i<6;i++){
      const a=(i/5-0.5)*1.6;
      glow(ctx,Math.sin(a)*9,-26,4.5,'rgba(255,70,60,ALPHA)',0.75);
      ctx.fillStyle='#ffd0a0';
      ctx.beginPath(); ctx.arc(Math.sin(a)*9,-26,1.9,0,7); ctx.fill();
    }
  }else if(shape===3){ // 鬼火
    for(let i=0;i<4;i++){
      const fl=Math.sin(t*5+i*1.7)*6;
      const g=ctx.createRadialGradient(fl*0.6,-10+i*9,2,0,0,30);
      g.addColorStop(0,'rgba(255,230,150,.9)'); g.addColorStop(.4,pal.glow); g.addColorStop(1,'rgba(0,0,0,0)');
      ctx.fillStyle=g;
      ctx.beginPath(); ctx.arc(fl*0.6,-8+i*8,16+i*2,0,7); ctx.fill();
    }
    ctx.fillStyle='rgba(20,10,8,.85)';
    ctx.beginPath(); ctx.ellipse(0,4,14,16,0,0,7); ctx.fill();
    ctx.fillStyle='#ffe6a0'; ctx.beginPath(); ctx.ellipse(-4,0,2.4,3.4,0,0,7); ctx.fill(); ctx.beginPath(); ctx.ellipse(4,0,2.4,3.4,0,0,7); ctx.fill();
  }else if(shape===4){ // 石魔
    const g=ctx.createLinearGradient(-30,-40,30,40);
    g.addColorStop(0,pal.mid); g.addColorStop(.5,pal.dark); g.addColorStop(1,'#14100e');
    ctx.fillStyle=g;
    rrect(ctx,-28,-30,56,66,10); ctx.fill();
    ctx.strokeStyle='rgba(255,200,140,.16)'; ctx.lineWidth=2; ctx.stroke();
    // 符文
    ctx.strokeStyle=rgba(pal.glow,0.55); ctx.lineWidth=2;
    ctx.beginPath(); ctx.moveTo(-12,-14); ctx.lineTo(0,-4); ctx.lineTo(12,-14); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0,-4); ctx.lineTo(0,20); ctx.stroke();
    glow(ctx,0,4,26,'rgba(255,140,90,ALPHA)',0.28);
    // 手臂
    ctx.fillStyle=pal.dark;
    rrect(ctx,-42,-8,14,40,6); ctx.fill();
    rrect(ctx,28,-8,14,40,6); ctx.fill();
    // 眼
    ctx.fillStyle='#ff9b6a';
    ctx.fillRect(-14,-22,10,4); ctx.fillRect(4,-22,10,4);
  }else{ // 蛇/龙
    ctx.strokeStyle=pal.dark; ctx.lineWidth=15; ctx.lineCap='round';
    ctx.beginPath();
    ctx.moveTo(-26,36);
    ctx.bezierCurveTo(-42,4,20,6,8,-18);
    ctx.bezierCurveTo(0,-32,26,-34,20,-46);
    ctx.stroke();
    ctx.strokeStyle=pal.mid; ctx.lineWidth=8;
    ctx.beginPath();
    ctx.moveTo(-26,36);
    ctx.bezierCurveTo(-42,4,20,6,8,-18);
    ctx.bezierCurveTo(0,-32,26,-34,20,-46);
    ctx.stroke();
    const g=ctx.createRadialGradient(16,-46,2,20,-42,20);
    g.addColorStop(0,pal.mid); g.addColorStop(1,pal.dark);
    ctx.fillStyle=g;
    ctx.beginPath(); ctx.ellipse(19,-46,16,12,0.3,0,7); ctx.fill();
    glow(ctx,24,-48,6,'rgba(255,90,60,ALPHA)',0.9);
    ctx.fillStyle='#ffe0b0'; ctx.beginPath(); ctx.arc(24,-48,2.1,0,7); ctx.fill();
    ctx.strokeStyle='rgba(255,220,150,.7)'; ctx.lineWidth=1.5;
    ctx.beginPath(); ctx.moveTo(34,-46); ctx.lineTo(40,-42); ctx.moveTo(34,-48); ctx.lineTo(41,-48); ctx.stroke();
  }
  // 王冠
  if(tier>=1){
    ctx.fillStyle='#d9a441';
    ctx.beginPath();
    const cy=-56-(shape===3?2:0);
    ctx.moveTo(-16,cy+8); ctx.lineTo(-16,cy-2); ctx.lineTo(-8,cy+4);
    ctx.lineTo(0,cy-8); ctx.lineTo(8,cy+4); ctx.lineTo(16,cy-2); ctx.lineTo(16,cy+8);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle='rgba(255,235,180,.6)'; ctx.lineWidth=1; ctx.stroke();
    glow(ctx,0,cy,16,'rgba(255,200,90,ALPHA)',0.35);
  }
  // 眼睛高光
  ctx.restore();
};

/* ---------- 物品图标 ---------- */
/* 厚涂图标资源映射：与 art/icons 下的 PNG 一一对应 */
Art.iconKey=function(kind,meta){
  meta=meta||{};
  if(kind==='equip' && (meta.type||'weapon')==='weapon') return 'icon_weapon_'+clamp(meta.wkind||0,0,5);
  if(kind==='potion') return 'icon_potion_'+clamp(meta.id||0,0,5);
  if(kind==='key') return 'icon_key_'+clamp(meta.id||1,1,6);
  if(kind==='chest'){ const lv=meta.level||1; return 'icon_chest_'+(lv<30?0:lv<70?1:2); }
  if(kind==='relic') return 'icon_relic_'+clamp(meta.idx||0,0,7);
  if(kind==='tablet') return 'icon_tablet';
  if(kind==='scroll') return 'icon_scroll';
  if(kind==='material') return 'icon_material';
  if(kind==='ore') return 'icon_ore';
  if(kind==='hide') return 'icon_hide';
  if(kind==='crystal') return 'icon_crystal';
  return null;
};
Art.iconCanvases=[];
Art.redrawIcons=function(){
  for(const it of Art.iconCanvases){
    if(!it.c.isConnected && it.c.parentNode==null) continue;
    const x=it.c.getContext('2d');
    x.clearRect(0,0,it.c.width,it.c.height);
    Art.drawItem(x,it.kind,it.meta,it.size);
  }
};
/* ---------- p27：装备逐件独立图标（128px 源图，品质只换外框） ---------- */
Art.EQ_ICON_SIZE = 128;
Art._eqIcons = new Map();
Art._eqIconOrder = [];
function eqHsl(h, s, l, a) { return 'hsla(' + h.toFixed(1) + ',' + s + '%,' + l + '%,' + (a == null ? 1 : a) + ')'; }
function eqRng(seed) { let a = (seed >>> 0) || 1; return function () { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }
function eqGem(g, x, y, r, pal, shape) {
  shape = ((shape || 0) % 5 + 5) % 5;
  const gr = g.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.12, x, y, r * 1.15);
  gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.45, pal.hi); gr.addColorStop(1, pal.dk);
  g.fillStyle = gr;
  g.beginPath();
  if (shape === 1) { g.moveTo(x, y - r); g.lineTo(x + r * 0.8, y); g.lineTo(x, y + r); g.lineTo(x - r * 0.8, y); }
  else if (shape === 2) { g.moveTo(x, y - r); g.quadraticCurveTo(x + r, y - r * 0.1, x, y + r); g.quadraticCurveTo(x - r, y - r * 0.1, x, y - r); }
  else if (shape === 3) { g.rect(x - r * 0.78, y - r * 0.78, r * 1.56, r * 1.56); }
  else { g.arc(x, y, r, 0, 7); }
  g.closePath(); g.fill();
  g.strokeStyle = 'rgba(255,255,255,.72)'; g.lineWidth = 1; g.stroke();
}
/* 锻纹肌理：按装备 id 布点，保证每件源图像素唯一 */
function eqGrain(g, clip, id, pal) {
  g.save(); clip(); g.clip();
  const rng = eqRng(id * 97 + 31);
  for (let i = 0; i < 54; i++) {
    const x = -42 + rng() * 84, y = -44 + rng() * 86;
    g.globalAlpha = 0.05 + rng() * 0.08;
    g.fillStyle = (i % 3 === 0) ? '#ffffff' : pal.hi;
    g.beginPath(); g.arc(x, y, 0.7 + rng() * 1.2, 0, 7); g.fill();
  }
  g.restore();
}
function eqMotif(g, motif, pal, box, phase) {
  const x = box.x, y = box.y, w = box.w, h = box.h;
  g.save(); g.strokeStyle = pal.line; g.fillStyle = pal.line; g.lineWidth = 1.7; g.globalAlpha = 0.62;
  g.beginPath();
  if (motif === 0) {
    for (let i = 0; i < 4; i++) {
      const yy = y + h * (0.18 + i * 0.2);
      g.moveTo(x, yy);
      for (let j = 0; j <= 2; j++) {
        g.lineTo(x + w * (j * 0.5 + 0.25), yy - h * 0.08);
        g.lineTo(x + w * (j * 0.5 + 0.5), yy);
      }
    }
    g.stroke();
  } else if (motif === 1) {
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      g.moveTo(x + w * (c * 0.34 + 0.05), y + h * (r * 0.3 + 0.18));
      g.arc(x + w * (c * 0.34 + 0.22), y + h * (r * 0.3 + 0.18), w * 0.16, Math.PI, 0);
    }
    g.stroke();
  } else if (motif === 2) {
    for (let i = 0; i < 4; i++) {
      g.moveTo(x + w * 0.5, y + h * (0.1 + i * 0.22));
      g.lineTo(x + w * 0.88, y + h * (0.22 + i * 0.22));
      g.lineTo(x + w * 0.5, y + h * (0.34 + i * 0.22));
      g.lineTo(x + w * 0.12, y + h * (0.22 + i * 0.22));
      g.closePath();
    }
    g.stroke();
  } else if (motif === 3) {
    for (let i = 0; i < 4; i++) {
      const xx = x + w * (0.18 + i * 0.2), yy = y + h * 0.5;
      g.moveTo(xx, yy - h * 0.22); g.lineTo(xx + w * 0.06, yy); g.lineTo(xx - w * 0.05, yy + h * 0.22);
      if (i % 2) { g.moveTo(xx - w * 0.06, yy + h * 0.06); g.lineTo(xx + w * 0.08, yy + h * 0.06); }
    }
    g.stroke();
  } else if (motif === 4) {
    for (let i = 0; i < 5; i++) {
      const xx = x + w * (0.12 + i * 0.19);
      g.moveTo(xx, y + h * 0.14); g.lineTo(xx, y + h * 0.86);
    }
    g.stroke();
  } else if (motif === 5) {
    for (let i = 0; i < 3; i++) {
      const cx = x + w * (0.3 + i * 0.22), cy = y + h * (0.5 + (i % 2 ? 0.12 : -0.12)), rr = w * 0.13;
      for (let a = 0; a < 4.2; a += 0.5) {
        const px = cx + Math.cos(a + i + phase) * rr * (a / 4.2 + 0.3);
        const py = cy + Math.sin(a + i + phase) * rr * (a / 4.2 + 0.3);
        if (a === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
    }
    g.stroke();
  } else if (motif === 6) {
    for (let i = 0; i < 3; i++) {
      const xx = x + w * (0.2 + i * 0.3), yy = y + h * 0.5;
      g.moveTo(xx - w * 0.1, yy); g.lineTo(xx + w * 0.1, yy);
      g.moveTo(xx, yy - h * 0.2); g.lineTo(xx, yy + h * 0.2);
    }
    g.stroke();
  } else {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) {
      const px = x + w * (0.16 + i * 0.22), py = y + h * (0.28 + j * 0.22);
      g.moveTo(px + 1.1, py); g.arc(px, py, 1.1, 0, 7);
    }
    g.fill();
  }
  g.restore();
}
function eqShape(g, clip, pal) {
  g.save();
  g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 6; g.shadowOffsetY = 3;
  const gr = g.createLinearGradient(-30, -36, 26, 30);
  gr.addColorStop(0, pal.metal); gr.addColorStop(0.45, eqHsl(pal.hue, 34, 44)); gr.addColorStop(1, pal.deep);
  g.fillStyle = gr; clip(); g.fill(); g.restore();
  g.save(); g.strokeStyle = eqHsl(pal.hue, 60, 64, 0.95); g.lineWidth = 2; clip(); g.stroke(); g.restore();
  g.save(); g.strokeStyle = 'rgba(255,255,255,.30)'; g.lineWidth = 0.9; clip(); g.stroke(); g.restore();
}

function eqWeapon(g, tpl, id, setIdx, v, pal, rng, motif) {
  const fam = (typeof weaponKindOf === 'function') ? weaponKindOf(tpl) : 0;
  g.save(); g.rotate(-0.34 + (rng() - 0.5) * 0.1);
  if (fam <= 1) {
    const L = 52 + (setIdx % 6) * 2.4 + rng() * 3, W = 9 + (setIdx % 4) * 1.4;
    const curv = fam === 0 ? (4 + (setIdx % 5) * 2) : 0;
    // p27：每件武器在刀身/护手/柄/宝石/纹样上各取不同组合
    const bv = setIdx % 4;
    const clip = () => {
      g.beginPath();
      if (bv === 0) {
        g.moveTo(0, -L / 2);
        g.quadraticCurveTo(curv * 0.6, -L * 0.12, curv * 1.1, L * 0.2);
        g.lineTo(curv * 0.7, L * 0.3);
        g.quadraticCurveTo(-W * 0.35, -L * 0.02, -W * 0.55, -L / 2 + 4);
      } else if (bv === 1) {
        g.moveTo(0, -L / 2 - 6); g.lineTo(W * 0.34, -L / 2 + 8); g.lineTo(W * 0.44, L * 0.26);
        g.lineTo(0, L * 0.32); g.lineTo(-W * 0.44, L * 0.26); g.lineTo(-W * 0.34, -L / 2 + 8);
      } else if (bv === 2) {
        g.moveTo(-W * 0.62, -L / 2 + 6); g.lineTo(W * 0.8, -L / 2 + 12); g.lineTo(W * 0.68, L * 0.28);
        g.lineTo(-W * 0.55, L * 0.31);
      } else {
        g.moveTo(0, -L / 2 - 4); g.lineTo(W * 0.5, -L / 2 + 8); g.lineTo(W * 0.2, -L * 0.1);
        g.lineTo(W * 0.56, 0); g.lineTo(W * 0.22, L * 0.14); g.lineTo(W * 0.5, L * 0.26);
        g.lineTo(0, L * 0.32); g.lineTo(-W * 0.45, L * 0.2); g.lineTo(-W * 0.5, -L / 2 + 10);
      }
      g.closePath();
    };
    const gr = g.createLinearGradient(-W, -L / 2, W, L / 2);
    gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.42, pal.metal); gr.addColorStop(1, pal.metalDD);
    g.save(); g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 6; g.shadowOffsetY = 3; g.fillStyle = gr; clip(); g.fill(); g.restore();
    g.strokeStyle = pal.accent; g.lineWidth = 1.9; clip(); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 1.1;
    g.beginPath();
    g.moveTo(fam === 0 ? 1 : -W * 0.25, -L / 2 + 7);
    g.quadraticCurveTo(fam === 0 ? curv * 0.7 : -W * 0.2, -L * 0.05, fam === 0 ? curv * 0.6 : W * 0.22, L * 0.2);
    g.stroke();
    g.save(); clip(); g.clip(); eqMotif(g, motif, pal, { x: -W * 0.42, y: -L * 0.32, w: W * 0.84, h: L * 0.6 }, setIdx); g.restore();
    eqGrain(g, clip, id, pal);
    const gy = L * 0.3 + 1, gs = setIdx % 5;
    g.fillStyle = pal.gold;
    if (gs === 0) { rrect(g, -11, gy - 2.4, 22, 4.8, 2); g.fill(); }
    else if (gs === 1) { g.beginPath(); g.ellipse(0, gy, 10, 3.6, 0, 0, 7); g.fill(); }
    else if (gs === 2) { g.beginPath(); g.moveTo(-12, gy); g.quadraticCurveTo(-4, gy + 3, 0, gy + 1); g.quadraticCurveTo(4, gy + 3, 12, gy); g.quadraticCurveTo(4, gy - 3, 0, gy - 1); g.quadraticCurveTo(-4, gy - 3, -12, gy); g.fill(); }
    else if (gs === 3) { rrect(g, -8.5, gy - 3.5, 17, 7, 2.4); g.fill(); }
    if (gs !== 4) { g.strokeStyle = pal.goldD; g.lineWidth = 0.9; rrect(g, -11, gy - 2.4, 22, 4.8, 2); g.stroke(); }
    const hl = 12 + v * 1.5;
    g.fillStyle = pal.deep; rrect(g, -2.6, gy, 5.2, hl, 2.2); g.fill();
    g.strokeStyle = pal.gold; g.lineWidth = 1.3;
    for (let i = 0; i < 3 + v; i++) {
      g.beginPath(); g.moveTo(-2.6, gy + 2 + i * (hl - 3) / (3 + v)); g.lineTo(2.6, gy + 3.6 + i * (hl - 3) / (3 + v)); g.stroke();
    }
    eqGem(g, 0, gy + hl + 1.8, 3.2 + (v % 3) * 0.6, pal, (setIdx + 2) % 5);
  } else if (fam === 2) {
    g.rotate(0.16);
    const shaft = 64 + rng() * 6, hv = setIdx % 6;
    g.fillStyle = pal.deep; rrect(g, -2.8, -30, 5.6, shaft + 8, 2.4); g.fill();
    g.strokeStyle = pal.gold; g.lineWidth = 1; rrect(g, -2.8, -30, 5.6, shaft + 8, 2.4); g.stroke();
    const head = () => {
      g.beginPath();
      if (hv === 0) { g.moveTo(2, -26); g.quadraticCurveTo(-26, -22, -24, -2); g.quadraticCurveTo(-12, 6, 2, -6); }
      else if (hv === 1) { g.moveTo(-2, -26); g.quadraticCurveTo(-26, -20, -22, -2); g.quadraticCurveTo(-10, 2, -2, -8); g.moveTo(2, -26); g.quadraticCurveTo(26, -20, 22, -2); g.quadraticCurveTo(10, 2, 2, -8); }
      else if (hv === 2) { g.moveTo(2, -28); g.quadraticCurveTo(26, -24, 24, -4); g.quadraticCurveTo(14, 0, 2, -4); }
      else if (hv === 3) { g.moveTo(0, -28); g.lineTo(24, -18); g.lineTo(20, -2); g.lineTo(0, -6); }
      else if (hv === 4) { g.moveTo(-18, -18); g.quadraticCurveTo(0, -36, 18, -18); g.quadraticCurveTo(0, -6, -18, -18); }
      else { g.moveTo(0, -28); g.lineTo(8, -14); g.lineTo(2, -10); g.lineTo(10, 2); g.lineTo(0, -2); g.lineTo(-10, 2); g.lineTo(-2, -10); g.lineTo(-8, -14); }
      g.closePath();
    };
    const gr = g.createLinearGradient(-22, -28, 18, 2);
    gr.addColorStop(0, '#fff3d0'); gr.addColorStop(0.5, pal.metal); gr.addColorStop(1, pal.metalDD);
    g.save(); g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 5; g.shadowOffsetY = 2; g.fillStyle = gr; head(); g.fill(); g.restore();
    g.strokeStyle = pal.accent; g.lineWidth = 1.8; head(); g.stroke();
    g.save(); head(); g.clip(); eqMotif(g, motif, pal, { x: -18, y: -26, w: 36, h: 24 }, setIdx); g.restore();
    eqGrain(g, head, id, pal);
    g.fillStyle = pal.gold; rrect(g, -5.5, -11, 11, 6, 2); g.fill();
    eqGem(g, 0, -8, 3.4, pal, (setIdx + 1) % 5);
  } else if (fam === 3) {
    g.rotate(0.2 + (rng() - 0.5) * 0.08);
    const shaft = 62 + rng() * 5, hv = setIdx % 6, top = -34;
    g.fillStyle = pal.deep; rrect(g, -2.4, -4, 4.8, shaft + 8, 2.2); g.fill();
    g.strokeStyle = pal.gold; g.lineWidth = 1; rrect(g, -2.4, -4, 4.8, shaft + 8, 2.2); g.stroke();
    const head = () => {
      g.beginPath();
      if (hv === 0) { g.moveTo(0, top); g.quadraticCurveTo(8, -20, 0, -6); g.quadraticCurveTo(-8, -20, 0, top); }
      else if (hv === 1) { g.moveTo(0, top - 2); g.lineTo(4, -18); g.lineTo(0, -6); g.lineTo(-4, -18); }
      else if (hv === 2) { g.moveTo(-11, -30); g.quadraticCurveTo(-4, -22, -3, -8); g.moveTo(11, -30); g.quadraticCurveTo(4, -22, 3, -8); g.moveTo(0, -34); g.lineTo(3, -16); g.lineTo(0, -6); g.lineTo(-3, -16); }
      else if (hv === 3) { g.moveTo(0, -32); g.quadraticCurveTo(12, -24, 9, -12); g.quadraticCurveTo(5, -8, 0, -12); g.quadraticCurveTo(-4, -18, 0, -22); }
      else if (hv === 4) { g.moveTo(0, -34); g.lineTo(9, -20); g.lineTo(0, -6); g.lineTo(-9, -20); }
      else { g.moveTo(0, -34); g.lineTo(7, -26); g.lineTo(5, -14); g.lineTo(0, -8); g.lineTo(-5, -14); g.lineTo(-7, -26); }
      g.closePath();
    };
    const gr = g.createLinearGradient(0, top - 2, 0, -6);
    gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.5, pal.metal); gr.addColorStop(1, pal.metalDD);
    g.save(); g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 5; g.shadowOffsetY = 2; g.fillStyle = gr; head(); g.fill(); g.restore();
    g.strokeStyle = pal.accent; g.lineWidth = 1.7; head(); g.stroke();
    g.save(); head(); g.clip(); eqMotif(g, motif, pal, { x: -6, y: -32, w: 12, h: 24 }, setIdx); g.restore();
    eqGrain(g, head, id, pal);
    g.fillStyle = pal.gold; rrect(g, -5, -8, 10, 4, 1.6); g.fill();
    // 红缨 / 套装色缨
    g.strokeStyle = pal.accent; g.lineWidth = 2; g.globalAlpha = 0.9;
    for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(-1 + i, -4); g.quadraticCurveTo(-9 - i * 2, 6 + i * 2, -4 - i * 2, 14 + i); g.stroke(); }
    g.globalAlpha = 1;
  } else if (fam === 4) {
    g.rotate(0.08);
    const tip = 28 + (setIdx % 4) * 1.6, bulge = 11 + (setIdx % 5) * 1.8, hv = setIdx % 5;
    g.strokeStyle = pal.gold; g.lineWidth = 3.6;
    g.beginPath(); g.moveTo(0, -tip); g.quadraticCurveTo(bulge, -tip * 0.45, 0, 0); g.quadraticCurveTo(bulge, tip * 0.45, 0, tip); g.stroke();
    g.strokeStyle = pal.accent; g.lineWidth = 1.2;
    g.beginPath(); g.moveTo(0, -tip); g.quadraticCurveTo(bulge - 3, -tip * 0.45, 0, 0); g.quadraticCurveTo(bulge - 3, tip * 0.45, 0, tip); g.stroke();
    g.strokeStyle = 'rgba(255,246,224,.8)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, -tip + 2); g.lineTo(0, tip - 2); g.stroke();
    g.fillStyle = pal.deep; rrect(g, -3.4, -10, 6.8, 20, 2.4); g.fill();
    g.strokeStyle = pal.gold; g.lineWidth = 1;
    for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(-3.4, -6 + i * 5); g.lineTo(3.4, -5 + i * 5); g.stroke(); }
    // 箭
    g.strokeStyle = pal.metal; g.lineWidth = 2;
    g.beginPath(); g.moveTo(-19, 0); g.lineTo(18, 0); g.stroke();
    g.fillStyle = pal.metal; g.beginPath(); g.moveTo(22, 0); g.lineTo(14, -4.6); g.lineTo(14, 4.6); g.closePath(); g.fill();
    g.fillStyle = pal.accent;
    g.beginPath(); g.moveTo(-19, 0); g.lineTo(-13, -4.4); g.lineTo(-13, 0); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(-19, 0); g.lineTo(-13, 4.4); g.lineTo(-13, 0); g.closePath(); g.fill();
    eqGem(g, 0, 0, 3.4, pal, hv);
  } else {
    g.rotate(0.1);
    const shaft = 56 + rng() * 6, hv = setIdx % 6, hy = -20;
    g.fillStyle = pal.deep; rrect(g, -2.6, -10, 5.2, shaft + 14, 2.4); g.fill();
    g.strokeStyle = pal.gold; g.lineWidth = 1; rrect(g, -2.6, -10, 5.2, shaft + 14, 2.4); g.stroke();
    const head = () => {
      g.beginPath();
      if (hv === 0) { g.arc(0, hy, 10.5, 0, 7); }
      else if (hv === 1) { g.arc(0, hy, 11, Math.PI * 0.2, Math.PI * 1.8, true); g.arc(0, hy, 5, Math.PI * 1.8, Math.PI * 0.2, false); }
      else if (hv === 2) { g.moveTo(-9, -6); g.quadraticCurveTo(-13, -20, -4, -30); g.quadraticCurveTo(-2, -20, 0, -14); g.quadraticCurveTo(2, -20, 4, -30); g.quadraticCurveTo(13, -20, 9, -6); }
      else if (hv === 3) { g.moveTo(0, -32); g.lineTo(8, -22); g.lineTo(5, -12); g.lineTo(0, -16); g.lineTo(-5, -12); g.lineTo(-8, -22); }
      else if (hv === 4) { g.arc(0, hy, 9, 0, 7); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; g.moveTo(Math.cos(a) * 11, hy + Math.sin(a) * 11); g.lineTo(Math.cos(a) * 15, hy + Math.sin(a) * 15); } }
      else { g.arc(-5, hy, 6, 0, 7); g.moveTo(11, hy); g.arc(5, hy, 6, 0, 7); }
    };
    const gr = g.createRadialGradient(-3, hy - 4, 1, 0, hy, 14);
    gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.4, pal.hi); gr.addColorStop(1, pal.dk);
    g.save(); g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 5; g.shadowOffsetY = 2; g.fillStyle = gr; head(); g.fill(); g.restore();
    g.strokeStyle = pal.gold; g.lineWidth = 1.5; if (hv !== 4) head(); g.stroke();
    if (hv === 0 || hv === 3) eqGem(g, 0, hy, 4.6, pal, (setIdx + 3) % 5);
    if (hv === 2) { g.strokeStyle = pal.gold; g.lineWidth = 2; g.beginPath(); g.arc(0, -4, 8, Math.PI * 0.15, Math.PI * 0.85, true); g.stroke(); }
  }
  g.restore();
}

function eqArmor(g, id, setIdx, v, pal, rng, motif) {
  const clip = () => {
    g.beginPath();
    if (v === 0) { g.moveTo(-14, -26); g.lineTo(-26, -18); g.lineTo(-22, 18); g.lineTo(-12, 24); g.lineTo(12, 24); g.lineTo(22, 18); g.lineTo(26, -18); g.lineTo(14, -26); g.quadraticCurveTo(0, -18, -14, -26); }
    else if (v === 1) { g.moveTo(-12, -26); g.lineTo(-24, -16); g.lineTo(-26, 28); g.lineTo(26, 28); g.lineTo(24, -16); g.lineTo(12, -26); g.quadraticCurveTo(0, -32, -12, -26); }
    else if (v === 2) { g.moveTo(-18, -24); g.quadraticCurveTo(-26, -6, -22, 16); g.quadraticCurveTo(-20, 26, 0, 26); g.quadraticCurveTo(20, 26, 22, 16); g.quadraticCurveTo(26, -6, 18, -24); g.quadraticCurveTo(0, -30, -18, -24); }
    else if (v === 3) { g.moveTo(-15, -25); g.lineTo(-24, -14); g.lineTo(-20, 20); g.lineTo(-6, 26); g.lineTo(16, 24); g.lineTo(24, 10); g.lineTo(18, -20); g.lineTo(8, -26); }
    else if (v === 4) { g.moveTo(-16, -26); g.lineTo(-28, -20); g.lineTo(-24, 12); g.lineTo(-14, 22); g.lineTo(14, 22); g.lineTo(24, 12); g.lineTo(28, -20); g.lineTo(16, -26); g.lineTo(10, -20); g.lineTo(-10, -20); }
    else { g.moveTo(-10, -28); g.lineTo(-22, -24); g.lineTo(-26, 22); g.lineTo(-18, 30); g.lineTo(18, 30); g.lineTo(26, 22); g.lineTo(22, -24); g.lineTo(10, -28); }
    g.closePath();
  };
  eqShape(g, clip, pal);
  g.save(); clip(); g.clip(); eqMotif(g, motif, pal, { x: -16, y: -18, w: 32, h: 36 }, setIdx); g.restore();
  eqGrain(g, clip, id, pal);
  g.fillStyle = 'rgba(9,6,5,.82)'; g.beginPath();
  if (v === 1 || v === 5) { g.moveTo(-10, -28); g.lineTo(0, -11); g.lineTo(10, -28); g.lineTo(0, -23); }
  else { g.ellipse(0, -24, 9, 3.2, 0, 0, 7); }
  g.closePath(); g.fill();
  g.fillStyle = pal.accent; rrect(g, -17, 8, 34, 5, 2); g.fill();
  g.fillStyle = pal.gold; g.beginPath(); g.arc(0, 10.5, 3, 0, 7); g.fill();
  // 肩甲：让衣服一眼看出是护具
  if (v !== 1) {
    g.save();
    g.fillStyle = eqHsl(pal.hue, 42, 36); g.strokeStyle = pal.accent; g.lineWidth = 1.4;
    for (const sx of [-18, 18]) {
      g.beginPath(); g.ellipse(sx, v === 4 ? -17 : -19, 7.4, 5.4, sx < 0 ? -0.3 : 0.3, 0, 7);
      g.fill(); g.stroke();
    }
    g.restore();
  }
  g.fillStyle = eqHsl(pal.hue, 45, 70, 0.55);
  for (const sx of [-18, 18]) { g.beginPath(); g.arc(sx, v === 4 ? -14 : -18, 2.2, 0, 7); g.fill(); }
  if (v === 2) {
    g.strokeStyle = 'rgba(255,255,255,.28)'; g.lineWidth = 1;
    for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++) {
      g.beginPath(); g.arc(-12 + c * 6, -12 + r * 7, 3.2, Math.PI, 0); g.stroke();
    }
  }
  if (v === 3) {
    g.strokeStyle = pal.gold; g.lineWidth = 2.4;
    g.beginPath(); g.moveTo(-16, -18); g.lineTo(14, 18); g.stroke();
  }
}

function eqHelmet(g, id, setIdx, v, pal, rng, motif) {
  const clip = () => {
    g.beginPath();
    if (v === 0) { g.moveTo(-17, 10); g.lineTo(-17, -2); g.arc(0, -2, 17, Math.PI, 0); g.lineTo(17, 12); g.quadraticCurveTo(9, 18, 6, 8); g.lineTo(-6, 8); g.quadraticCurveTo(-9, 18, -17, 12); }
    else if (v === 1) { g.moveTo(0, -30); g.quadraticCurveTo(-24, -20, -22, 16); g.quadraticCurveTo(-18, 24, -8, 16); g.quadraticCurveTo(-4, 4, 0, 0); g.quadraticCurveTo(4, 4, 8, 16); g.quadraticCurveTo(18, 24, 22, 16); g.quadraticCurveTo(24, -20, 0, -30); }
    else if (v === 2) { g.moveTo(-20, 10); g.lineTo(-18, -8); g.lineTo(-12, -14); g.lineTo(-6, -8); g.lineTo(0, -18); g.lineTo(6, -8); g.lineTo(12, -14); g.lineTo(18, -8); g.lineTo(20, 10); g.quadraticCurveTo(0, 18, -20, 10); }
    else if (v === 3) { g.moveTo(-16, 12); g.arc(0, 0, 16, Math.PI * 0.95, Math.PI * 0.05); g.lineTo(16, 12); g.quadraticCurveTo(0, 18, -16, 12); }
    else if (v === 4) { g.moveTo(-15, 12); g.arc(0, 0, 15, Math.PI * 0.92, Math.PI * 0.08); g.lineTo(15, 12); g.quadraticCurveTo(0, 18, -15, 12); }
    else { g.moveTo(-20, 2); g.quadraticCurveTo(0, -26, 20, 2); g.lineTo(16, 8); g.quadraticCurveTo(0, -12, -16, 8); }
    g.closePath();
  };
  if (v === 3) {
    g.save(); g.fillStyle = pal.gold;
    g.beginPath(); g.moveTo(-13, -8); g.quadraticCurveTo(-30, -26, -22, -30); g.quadraticCurveTo(-10, -22, -8, -12); g.fill();
    g.beginPath(); g.moveTo(13, -8); g.quadraticCurveTo(30, -26, 22, -30); g.quadraticCurveTo(10, -22, 8, -12); g.fill();
    g.restore();
  }
  if (v === 4) {
    g.save(); g.fillStyle = pal.metal;
    g.beginPath(); g.moveTo(-13, -6); g.quadraticCurveTo(-32, -18, -33, 2); g.quadraticCurveTo(-22, -2, -13, 6); g.fill();
    g.beginPath(); g.moveTo(13, -6); g.quadraticCurveTo(32, -18, 33, 2); g.quadraticCurveTo(22, -2, 13, 6); g.fill();
    g.strokeStyle = pal.accent; g.lineWidth = 1.2; g.stroke();
    g.restore();
  }
  eqShape(g, clip, pal);
  g.save(); clip(); g.clip(); eqMotif(g, motif, pal, { x: -12, y: -12, w: 24, h: 20 }, setIdx); g.restore();
  eqGrain(g, clip, id, pal);
  if (v === 0) {
    g.fillStyle = 'rgba(8,6,4,.9)'; g.fillRect(-12, 0, 24, 5); g.fillRect(-2.6, 3, 5.2, 12);
    g.fillStyle = pal.gold; g.fillRect(-13, -8, 2.6, 18); g.fillRect(10.4, -8, 2.6, 18);
  } else if (v === 1) {
    g.fillStyle = 'rgba(8,6,4,.86)'; g.beginPath(); g.ellipse(0, 4, 9, 11, 0, 0, 7); g.fill();
    g.fillStyle = pal.gold; g.beginPath(); g.arc(0, -22, 3, 0, 7); g.fill();
  } else if (v === 2) {
    g.fillStyle = pal.gold;
    for (let i = -2; i <= 2; i++) { g.beginPath(); g.moveTo(i * 8 - 3, -10); g.lineTo(i * 8, -22 - Math.abs(i) * 4); g.lineTo(i * 8 + 3, -10); g.closePath(); g.fill(); }
  } else if (v === 5) {
    eqGem(g, 0, 4, 5.4, pal, (setIdx + 2) % 5);
    g.fillStyle = pal.gold; g.beginPath(); g.arc(-15, 2, 2.4, 0, 7); g.fill(); g.beginPath(); g.arc(15, 2, 2.4, 0, 7); g.fill();
  } else {
    g.strokeStyle = pal.gold; g.lineWidth = 2.2;
    g.beginPath(); g.moveTo(-4, -12); g.lineTo(0, -20); g.lineTo(4, -12); g.stroke();
  }
}

function eqShoe(g, id, setIdx, v, pal, rng, motif) {
  const clip = () => {
    g.beginPath();
    if (v === 0) { g.moveTo(-13, 18); g.lineTo(-14, -16); g.lineTo(-8, -24); g.lineTo(0, -22); g.lineTo(2, -6); g.lineTo(10, 2); g.lineTo(22, 12); g.lineTo(22, 18); }
    else if (v === 1) { g.moveTo(-13, 18); g.lineTo(-14, -22); g.lineTo(0, -24); g.lineTo(3, -4); g.lineTo(16, 8); g.lineTo(18, 18); }
    else if (v === 2) { g.moveTo(-16, 18); g.lineTo(-13, 0); g.lineTo(-2, -2); g.lineTo(6, 4); g.lineTo(20, 12); g.lineTo(19, 18); }
    else if (v === 3) { g.moveTo(-12, 18); g.lineTo(-13, -12); g.lineTo(-4, -16); g.lineTo(2, 0); g.lineTo(16, 8); g.lineTo(18, 18); }
    else if (v === 4) { g.moveTo(-13, 18); g.lineTo(-14, -18); g.lineTo(-4, -22); g.lineTo(3, -4); g.lineTo(20, 10); g.lineTo(21, 18); }
    else { g.moveTo(-15, 18); g.lineTo(-16, -20); g.lineTo(-4, -24); g.lineTo(3, -2); g.lineTo(19, 10); g.lineTo(20, 18); }
    g.closePath();
  };
  eqShape(g, clip, pal);
  g.save(); clip(); g.clip(); eqMotif(g, motif, pal, { x: -12, y: -16, w: 22, h: 26 }, setIdx); g.restore();
  eqGrain(g, clip, id, pal);
  g.fillStyle = pal.deep; rrect(g, -17, 15, 40, 5, 2.5); g.fill();
  rrect(g, -14, 10, 9, 6, 2); g.fill();
  g.strokeStyle = pal.accent; g.lineWidth = 1.4; rrect(g, -17, 15, 40, 5, 2.5); g.stroke();
  g.strokeStyle = pal.gold; g.lineWidth = 1.2;
  g.beginPath(); g.arc(14, 14, 6, Math.PI * 1.05, Math.PI * 1.75); g.stroke();
  if (v === 0) { g.fillStyle = pal.accent; rrect(g, -13, -20, 16, 5, 2); g.fill(); g.strokeStyle = pal.gold; g.lineWidth = 1.2; g.beginPath(); g.moveTo(-8, -10); g.lineTo(3, -4); g.stroke(); }
  if (v === 1) { g.strokeStyle = pal.gold; g.lineWidth = 1.2; for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(-10, -16 + i * 8); g.lineTo(2, -13 + i * 8); g.stroke(); } }
  if (v === 2) { g.strokeStyle = pal.gold; g.lineWidth = 1.8; g.beginPath(); g.moveTo(-12, -2); g.lineTo(6, 2); g.moveTo(-10, 6); g.lineTo(8, 8); g.stroke(); }
  if (v === 4) { g.strokeStyle = pal.metal; g.lineWidth = 2.4; for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(9 + i * 4, 10); g.quadraticCurveTo(16 + i * 3, 14, 19 + i * 2, 18); g.stroke(); } }
  if (v === 5) { g.strokeStyle = pal.gold; g.lineWidth = 1.2; for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(-13, -8 + i * 6); g.quadraticCurveTo(-4, -4 + i * 6, 4, -2 + i * 6); g.stroke(); } }
}

function eqNecklace(g, id, setIdx, v, pal, rng, motif) {
  const arc = 15 + (setIdx % 3);
  g.strokeStyle = pal.gold; g.lineWidth = 2.4;
  g.beginPath(); g.arc(0, -4, arc, Math.PI * 0.12, Math.PI * 0.88, true); g.stroke();
  g.strokeStyle = pal.accent; g.lineWidth = 1; g.beginPath(); g.arc(0, -4, arc, Math.PI * 0.12, Math.PI * 0.88, true); g.stroke();
  const pendant = () => {
    g.beginPath();
    if (v === 0) { g.moveTo(0, 6); g.lineTo(8, 16); g.lineTo(0, 26); g.lineTo(-8, 16); }
    else if (v === 1) { g.arc(0, 18, 7, 0, 7); }
    else if (v === 2) { g.arc(0, 16, 10, Math.PI * 0.15, Math.PI * 0.85, true); g.arc(0, 11, 10, Math.PI * 0.85, Math.PI * 0.15, false); }
    else if (v === 3) { g.moveTo(-9, 8); g.lineTo(-4, 22); g.lineTo(0, 12); g.lineTo(4, 22); g.lineTo(9, 8); }
    else if (v === 4) { rrect(g, -7, 8, 14, 18, 2.4); }
    else { g.moveTo(0, 8); g.lineTo(7, 15); g.lineTo(0, 26); g.lineTo(-7, 15); }
    g.closePath();
  };
  const gr = g.createRadialGradient(-2, 12, 1, 0, 18, 13);
  gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.45, pal.hi); gr.addColorStop(1, pal.dk);
  g.save(); g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 5; g.shadowOffsetY = 2; g.fillStyle = gr; pendant(); g.fill(); g.restore();
  g.strokeStyle = pal.gold; g.lineWidth = 1.4; pendant(); g.stroke();
  g.save(); pendant(); g.clip(); eqMotif(g, motif, pal, { x: -6, y: 9, w: 12, h: 14 }, setIdx); g.restore();
  eqGrain(g, pendant, id, pal);
  if (v === 1) { g.fillStyle = pal.gold; for (let i = 0; i < 7; i++) { const a = Math.PI * (0.18 + i * 0.107); g.beginPath(); g.arc(Math.cos(a) * -arc, -4 + Math.sin(a) * arc, 2, 0, 7); g.fill(); } }
  if (v === 3) eqGem(g, 0, 22, 2.6, pal, 1);
  if (v === 4) { g.strokeStyle = pal.line; g.lineWidth = 1.2; g.beginPath(); g.moveTo(-3, 12); g.lineTo(3, 12); g.moveTo(-3, 18); g.lineTo(3, 18); g.stroke(); }
}

function eqRing(g, id, setIdx, v, pal, rng, motif) {
  if (v === 4) {
    g.strokeStyle = pal.gold; g.lineWidth = 5;
    g.beginPath(); g.moveTo(-15, 14); g.bezierCurveTo(-4, -20, 8, 24, 17, -8); g.stroke();
    g.strokeStyle = pal.accent; g.lineWidth = 2.2;
    g.beginPath(); g.moveTo(-15, 14); g.bezierCurveTo(-4, -20, 8, 24, 17, -8); g.stroke();
    g.fillStyle = pal.metal; g.beginPath(); g.moveTo(17, -12); g.lineTo(25, -6); g.lineTo(17, 0); g.lineTo(12, -6); g.closePath(); g.fill();
    eqGem(g, 18, -6, 2.4, pal, 0);
  } else {
    g.strokeStyle = pal.gold; g.lineWidth = 5.4;
    g.beginPath(); g.arc(0, 6, 14, 0, 7); g.stroke();
    g.strokeStyle = pal.accent; g.lineWidth = 2;
    g.beginPath(); g.arc(0, 6, 14, 0, 7); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.22)'; g.lineWidth = 0.9;
    g.beginPath(); g.arc(0, 6, 11.6, 0, 7); g.stroke();
    if (v === 0) { g.fillStyle = eqHsl(pal.hue, 40, 60, 0.7); for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3; g.beginPath(); g.arc(Math.cos(a) * 14, 6 + Math.sin(a) * 14, 1.2, 0, 7); g.fill(); } }
    else if (v === 1) { eqGem(g, 0, -9, 5.4, pal, (setIdx + 1) % 5); }
    else if (v === 2) { eqGem(g, -5, -8, 3.7, pal, 1); eqGem(g, 5, -8, 3.7, pal, 2); }
    else if (v === 3) { g.fillStyle = pal.metal; g.beginPath(); g.moveTo(-8, -6); g.lineTo(0, -16); g.lineTo(8, -6); g.lineTo(0, -2); g.closePath(); g.fill(); g.strokeStyle = pal.gold; g.lineWidth = 1.2; g.stroke(); }
    else { g.fillStyle = pal.gold; for (let i = -1; i <= 1; i++) { g.beginPath(); g.moveTo(i * 7 - 2, -7); g.lineTo(i * 7, -17 - (i === 0 ? 3 : 0)); g.lineTo(i * 7 + 2, -7); g.closePath(); g.fill(); } eqGem(g, 0, -12, 2.4, pal, 3); }
  }
  g.save(); g.strokeStyle = pal.line; g.lineWidth = 1.1; g.globalAlpha = 0.5;
  for (let i = 0; i < 3; i++) { const a = Math.PI * (0.7 + i * 0.18); g.beginPath(); g.arc(0, 6, 14, a, a + 0.16); g.stroke(); }
  g.restore();
  eqGrain(g, () => { g.beginPath(); g.arc(0, 6, 17, 0, 7); }, id, pal);
}

function drawEquipMaster(g, id) {
  const tpl = (typeof eqTpl === 'function' ? eqTpl(id) : null) || (typeof DB !== 'undefined' && DB.equipById ? DB.equipById.get(id) : null);
  if (!tpl) return;
  const setIdx = Math.max(0, Math.floor(id / 6)), part = id % 6;
  const hue = (setIdx * 137.508 + 18) % 360;
  const pal = {
    hue: hue, accent: eqHsl(hue, 54, 54), hi: eqHsl(hue, 62, 74), dk: eqHsl(hue, 52, 26),
    line: eqHsl(hue, 40, 84, 1), deep: eqHsl(hue, 42, 15),
    metal: '#e2ebf5', metalDD: '#4a5768', gold: '#e8c67e', goldD: '#9c7236'
  };
  const rng = eqRng(id * 2654435761 + 17);
  const motif = setIdx % 8, v = setIdx % 6;
  g.save(); g.translate(64, 68); g.scale(1.62, 1.62); g.lineCap = 'round'; g.lineJoin = 'round';
  if (part === 0) eqWeapon(g, tpl, id, setIdx, v, pal, rng, motif);
  else if (part === 1) eqArmor(g, id, setIdx, v, pal, rng, motif);
  else if (part === 2) eqHelmet(g, id, setIdx, v, pal, rng, motif);
  else if (part === 3) eqShoe(g, id, setIdx, v, pal, rng, motif);
  else if (part === 4) eqNecklace(g, id, setIdx, v, pal, rng, motif);
  else eqRing(g, id, setIdx, v, pal, rng, motif);
  g.restore();
}
Art.equipIconCanvas = function (tplId) {
  const id = Number(tplId);
  if (!isFinite(id)) return null;
  const hit = Art._eqIcons.get(id);
  if (hit) return hit;
  const c = mkCanvas(Art.EQ_ICON_SIZE, Art.EQ_ICON_SIZE);
  try { drawEquipMaster(c.getContext('2d'), id); } catch (e) {}
  Art._eqIcons.set(id, c);
  Art._eqIconOrder.push(id);
  if (Art._eqIconOrder.length > 192) {
    const old = Art._eqIconOrder.shift();
    Art._eqIcons.delete(old);
  }
  return c;
};

Art.drawItem = function(ctx,kind,meta,size){
  const s=size/64;
  ctx.save();
  ctx.translate(32*s,32*s);
  ctx.scale(s,s);
  const rar = meta && meta.rarity!=null ? meta.rarity : 0;
  const col = RARITY[rar].color;
  const frame=()=>{
    rrect(ctx,-30,-30,60,60,12);
    const g=ctx.createLinearGradient(-30,-30,30,30);
    g.addColorStop(0,'rgba(52,36,24,.96)'); g.addColorStop(.55,'rgba(20,13,9,.98)'); g.addColorStop(1,'rgba(9,6,5,.99)');
    ctx.fillStyle=g; ctx.fill();
    ctx.strokeStyle=hexA(col,rar>=2?0.8:0.45); ctx.lineWidth=2; ctx.stroke();
    ctx.strokeStyle='rgba(255,235,200,.18)'; ctx.lineWidth=1;
    rrect(ctx,-25,-25,50,50,9); ctx.stroke();
    // 四角钉
    ctx.fillStyle=hexA(col,0.85);
    for(const [x,y] of [[-23,-23],[23,-23],[-23,23],[23,23]]){
      ctx.beginPath(); ctx.arc(x,y,1.8,0,7); ctx.fill();
    }
  };
  /* p27：装备走 128px 独立源图，品质只换外框与描边 */
  if(kind==='equip'){
    const tid=meta&&meta.tplId!=null?meta.tplId:null;
    if(rar>=2){ glow(ctx,0,0,30,hexA(col,0.24),0.6); }
    frame();
    if(rar>=3){
      ctx.strokeStyle=hexA(col,0.5); ctx.lineWidth=1;
      rrect(ctx,-21.5,-21.5,43,43,7); ctx.stroke();
      if(rar>=5){ ctx.strokeStyle='rgba(255,236,190,.35)'; rrect(ctx,-27.5,-27.5,55,55,11); ctx.stroke(); }
    }
    const master=tid!=null?Art.equipIconCanvas(tid):null;
    if(master){
      ctx.save();
      ctx.shadowColor=rar>=2?hexA(col,0.55):'rgba(0,0,0,.6)';
      ctx.shadowBlur=rar>=2?7:5; ctx.shadowOffsetY=2;
      ctx.drawImage(master,-27,-27,54,54);
      ctx.restore();
    }
    ctx.restore();
    return;
  }
  const ik=Art.iconKey(kind,meta);
  const img=ik&&Art.imgs&&Art.imgs[ik];
  if(img){
    if(kind==='equip'){ if(rar>=2) glow(ctx,0,0,30,hexA(col,0.24),0.6); frame(); }
    const box=kind==='equip'?54:60;
    const sc=Math.min(box/img.width,box/img.height);
    const dw=img.width*sc, dh=img.height*sc;
    ctx.save();
    ctx.shadowColor='rgba(0,0,0,.55)'; ctx.shadowBlur=5; ctx.shadowOffsetY=2;
    ctx.drawImage(img,-dw/2,-dh/2,dw,dh);
    ctx.restore();
    ctx.restore();
    return;
  }
  if(kind==='potion'){
    const id=meta&&meta.id!=null?clamp(meta.id,0,5):0;
    const c=(meta&&meta.color)||['#e8ecf2','#5fe07a','#4aa8ff','#b46cff','#ff9b45','#ff6ad5'][id];
    glow(ctx,0,4,20,c,0.32);
    const body=()=>{
      if(id===0){ ctx.beginPath(); ctx.arc(0,6,13,0,7); }
      else if(id===1){ ctx.beginPath(); ctx.moveTo(-6,-16); ctx.lineTo(6,-16); ctx.lineTo(11,10); ctx.quadraticCurveTo(0,26,-11,10); ctx.closePath(); }
      else if(id===2){ ctx.beginPath(); ctx.moveTo(0,-22); ctx.lineTo(15,18); ctx.lineTo(-15,18); ctx.closePath(); }
      else if(id===3){ rrect(ctx,-13,-15,26,34,5); }
      else if(id===4){ ctx.beginPath(); ctx.moveTo(-11,-13); ctx.lineTo(11,-13); ctx.lineTo(14,13); ctx.quadraticCurveTo(0,25,-14,13); ctx.closePath(); }
      else { ctx.beginPath(); for(let i=0;i<6;i++){ const a=-Math.PI/2+i*Math.PI/3; const x=Math.cos(a)*16,y=6+Math.sin(a)*18; i?ctx.lineTo(x,y):ctx.moveTo(x,y); } ctx.closePath(); }
    };
    ctx.save(); body(); ctx.clip();
    const g=ctx.createLinearGradient(0,-22,0,24);
    g.addColorStop(0,'rgba(255,255,255,.45)'); g.addColorStop(.3,c); g.addColorStop(1,'rgba(0,0,0,.8)');
    ctx.fillStyle=g; ctx.fillRect(-22,-26,44,54);
    ctx.fillStyle='rgba(255,255,255,.35)';
    ctx.beginPath(); ctx.arc(-4,0,3,0,7); ctx.arc(5,10,2,0,7); ctx.arc(-2,14,1.6,0,7); ctx.fill();
    ctx.restore();
    ctx.strokeStyle='rgba(255,235,200,.65)'; ctx.lineWidth=1.4; body(); ctx.stroke();
    ctx.fillStyle='#3a2412'; rrect(ctx,-7,-27,14,7,2); ctx.fill();
    if(id>=4){ ctx.strokeStyle=hexA(c,0.9); ctx.lineWidth=2; ctx.beginPath(); ctx.arc(-14,4,5,Math.PI*0.4,Math.PI*1.6); ctx.stroke(); }
  }else if(kind==='key'){
    const id=meta&&meta.id!=null?meta.id:1;
    const c=(meta&&meta.color)||keyColor(id);
    glow(ctx,0,-2,28,c,0.36);
    ctx.save(); ctx.rotate(-0.22);
    const ring=()=>{
      if(id===1){ ctx.beginPath(); ctx.arc(0,-14,12,0,7); }
      else if(id===2){ ctx.beginPath(); for(let i=0;i<3;i++){ const a=-Math.PI/2+i*2.09; ctx.arc(Math.cos(a)*5,-14+Math.sin(a)*5,5,0,7); } }
      else if(id===3){ rrect(ctx,-11,-25,22,22,4); }
      else if(id===4){ ctx.beginPath(); ctx.moveTo(0,-28); ctx.lineTo(12,-18); ctx.lineTo(8,-6); ctx.lineTo(-8,-6); ctx.lineTo(-12,-18); ctx.closePath(); }
      else if(id===5){ ctx.beginPath(); ctx.moveTo(0,-28); ctx.lineTo(5,-20); ctx.lineTo(14,-20); ctx.lineTo(7,-14); ctx.lineTo(10,-5); ctx.lineTo(0,-10); ctx.lineTo(-10,-5); ctx.lineTo(-7,-14); ctx.lineTo(-14,-20); ctx.lineTo(-5,-20); ctx.closePath(); }
      else { ctx.beginPath(); ctx.arc(0,-14,12,0,7); }
    };
    ctx.fillStyle='rgba(8,6,4,.6)'; ring(); ctx.fill();
    let g;
    if(id===6){ g=ctx.createLinearGradient(-12,-24,12,-4); ['#ff7ad9','#ffd670','#8ee7ff','#8ed178'].forEach((x,i)=>g.addColorStop(i/3,x)); }
    else { g=ctx.createLinearGradient(-10,-24,10,0); g.addColorStop(0,'#ffffff'); g.addColorStop(.45,c); g.addColorStop(1,hexA('#000000',0.35)); }
    ctx.fillStyle=g; ring(); ctx.fill();
    ctx.fillStyle='rgba(10,8,6,.94)'; ctx.beginPath(); ctx.arc(0,-14,id===3?7:5.5,0,7); ctx.fill();
    ctx.strokeStyle='rgba(255,255,255,.6)'; ctx.lineWidth=1.4; ring(); ctx.stroke();
    ctx.fillStyle='rgba(8,6,4,.55)'; rrect(ctx,-4,-5,8,33,2); ctx.fill();
    ctx.fillStyle=g; rrect(ctx,-3,-5,6,30,2); ctx.fill();
    ctx.fillStyle=c;
    if(id===1){ ctx.fillRect(2,10,15,8); ctx.fillRect(2,19,12,7); }
    else if(id===2){ ctx.fillRect(2,12,12,7); ctx.beginPath(); ctx.moveTo(14,12); ctx.lineTo(21,16); ctx.lineTo(14,19); ctx.fill(); }
    else if(id===3){ ctx.fillRect(2,14,11,6); ctx.fillRect(2,21,8,5); }
    else if(id===4){ ctx.fillRect(2,12,16,7); ctx.fillRect(2,20,10,6); }
    else { for(let i=0;i<3;i++) ctx.fillRect(2,10+i*6,12-i*2,4); }
    ctx.restore();
  }else if(kind==='chest'){
    const lv=meta&&meta.level!=null?meta.level:(meta&&meta.id!=null?meta.id:1);
    const tier=lv>66?2:lv>33?1:0;
    const main=['#6a4220','#4a4a52','#6a4a12'][tier], trim=['#c89a4a','#9aa4b4','#ffd36a'][tier];
    const g=ctx.createLinearGradient(0,-16,0,22);
    g.addColorStop(0,main); g.addColorStop(.5,main); g.addColorStop(1,'#241608');
    ctx.fillStyle=g;
    rrect(ctx,-22,-5,44,27,4); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-22,-5); ctx.quadraticCurveTo(0,-30,22,-5); ctx.closePath(); ctx.fill();
    ctx.strokeStyle=trim; ctx.lineWidth=2.6; ctx.stroke();
    ctx.strokeStyle=hexA(trim,0.55); ctx.lineWidth=1.4;
    ctx.beginPath(); ctx.moveTo(-22,5); ctx.lineTo(22,5); ctx.stroke();
    ctx.fillStyle=trim; rrect(ctx,-8,-5,16,13,3); ctx.fill();
    ctx.fillStyle='#2a180a'; rrect(ctx,-3,-1,6,7,2); ctx.fill();
    if(tier>=1){ ctx.strokeStyle=trim; ctx.lineWidth=1.4; for(let x=-16;x<=16;x+=8){ ctx.beginPath(); ctx.moveTo(x,-8); ctx.lineTo(x,18); ctx.stroke(); } }
    if(tier>=2){ ctx.fillStyle='rgba(255,240,180,.9)'; ctx.beginPath(); ctx.arc(0,-17,2.6,0,7); ctx.fill(); }
    glow(ctx,0,0,27,'rgba(255,190,90,ALPHA)',0.2);
  }else if(kind==='gold'){
    for(let i=0;i<3;i++){
      const yy=10-i*8;
      const g=ctx.createRadialGradient(-6+i*6,yy-4,1,0,yy,14);
      g.addColorStop(0,'#fff2b0'); g.addColorStop(.6,'#e2b34a'); g.addColorStop(1,'#6a4412');
      ctx.fillStyle=g;
      ctx.beginPath(); ctx.ellipse(i*4-4,yy,11-i*2,8-i*1.4,0.2,0,7); ctx.fill();
    }
    glow(ctx,0,2,24,'rgba(255,200,90,ALPHA)',0.3);
  }else if(kind==='diamond'){
    const g=ctx.createLinearGradient(-16,-18,16,20);
    g.addColorStop(0,'#eaffff'); g.addColorStop(.4,'#7fe8ff'); g.addColorStop(1,'#2a5cd8');
    ctx.fillStyle=g;
    ctx.beginPath(); ctx.moveTo(0,-22); ctx.lineTo(16,-4); ctx.lineTo(0,22); ctx.lineTo(-16,-4); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='rgba(240,255,255,.75)'; ctx.lineWidth=1.4; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-16,-4); ctx.lineTo(16,-4); ctx.moveTo(0,-22); ctx.lineTo(0,22); ctx.stroke();
    glow(ctx,0,0,28,'rgba(120,230,255,ALPHA)',0.42);
  }else if(kind==='relic'){
    const idx=meta&&meta.idx!=null?(meta.idx%8):0;
    glow(ctx,0,0,26,'rgba(255,220,150,ALPHA)',0.3);
    const gold=ctx.createLinearGradient(-18,-20,18,20);
    gold.addColorStop(0,'#fff0c8'); gold.addColorStop(.5,'#c8a25e'); gold.addColorStop(1,'#5a3c18');
    ctx.strokeStyle=gold; ctx.fillStyle=gold; ctx.lineWidth=2.4;
    if(idx===0){ // 护符
      ctx.beginPath(); ctx.arc(0,-4,13,0,7); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0,-17); ctx.lineTo(0,-26); ctx.moveTo(0,-26); ctx.lineTo(-8,-20); ctx.moveTo(0,-26); ctx.lineTo(8,-20); ctx.stroke();
      ctx.fillStyle='#7fe8ff'; ctx.beginPath(); ctx.arc(0,-4,6,0,7); ctx.fill();
    }else if(idx===1){ // 指环
      ctx.beginPath(); ctx.arc(0,4,14,0,7); ctx.lineWidth=4; ctx.stroke();
      ctx.fillStyle='#ff7ad9'; ctx.beginPath(); ctx.moveTo(0,-12); ctx.lineTo(7,-3); ctx.lineTo(0,6); ctx.lineTo(-7,-3); ctx.closePath(); ctx.fill();
    }else if(idx===2){ // 面具
      ctx.beginPath(); ctx.ellipse(0,0,15,20,0,0,7); ctx.fill();
      ctx.fillStyle='#201612'; ctx.beginPath(); ctx.ellipse(-6,-4,3.4,6,0.2,0,7); ctx.ellipse(6,-4,3.4,6,-0.2,0,7); ctx.fill();
      ctx.strokeStyle='#201612'; ctx.beginPath(); ctx.moveTo(-5,9); ctx.lineTo(5,9); ctx.stroke();
    }else if(idx===3){ // 羽
      ctx.beginPath(); ctx.moveTo(0,-26); ctx.quadraticCurveTo(22,-6,8,24); ctx.quadraticCurveTo(-4,4,0,-26); ctx.fill();
      ctx.strokeStyle='rgba(90,60,30,.7)'; ctx.lineWidth=1.2; ctx.beginPath(); ctx.moveTo(0,-20); ctx.lineTo(5,18); ctx.stroke();
    }else if(idx===4){ // 铃
      ctx.beginPath(); ctx.arc(0,2,16,Math.PI,0); ctx.lineTo(18,16); ctx.lineTo(-18,16); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.arc(0,20,4,0,7); ctx.fill();
      ctx.strokeStyle='rgba(90,60,30,.7)'; ctx.beginPath(); ctx.moveTo(-14,10); ctx.lineTo(14,10); ctx.stroke();
    }else if(idx===5){ // 镜
      ctx.beginPath(); ctx.ellipse(0,-4,13,17,0,0,7); ctx.fill();
      ctx.fillStyle='#7fe8ff'; ctx.beginPath(); ctx.ellipse(0,-4,9,13,0,0,7); ctx.fill();
      ctx.strokeStyle=gold; ctx.lineWidth=3; ctx.beginPath(); ctx.moveTo(0,13); ctx.lineTo(0,26); ctx.stroke();
    }else if(idx===6){ // 珠串
      for(let i=0;i<6;i++){ const a=i/6*Math.PI*2; ctx.beginPath(); ctx.arc(Math.cos(a)*11,Math.sin(a)*11,5,0,7); ctx.fill(); }
      ctx.fillStyle='#ff7ad9'; ctx.beginPath(); ctx.arc(0,0,6,0,7); ctx.fill();
    }else{ // 晶片
      const g2=ctx.createLinearGradient(-12,-20,12,20); g2.addColorStop(0,'#fff'); g2.addColorStop(.5,'#8ee7ff'); g2.addColorStop(1,'#3a5cff');
      ctx.fillStyle=g2;
      ctx.beginPath(); ctx.moveTo(0,-25); ctx.lineTo(13,-2); ctx.lineTo(6,22); ctx.lineTo(-8,16); ctx.lineTo(-14,-6); ctx.closePath(); ctx.fill();
      ctx.strokeStyle='rgba(255,255,255,.75)'; ctx.lineWidth=1.2; ctx.stroke();
    }
  }else if(kind==='tablet'){
    const idx=meta&&meta.idx!=null?(meta.idx%10):0;
    const g=ctx.createLinearGradient(0,-22,0,22);
    g.addColorStop(0,'#8a8a90'); g.addColorStop(.5,'#55555c'); g.addColorStop(1,'#26262b');
    ctx.fillStyle=g; rrect(ctx,-16,-22,32,44,4); ctx.fill();
    ctx.strokeStyle='rgba(230,200,140,.7)'; ctx.lineWidth=1.6; ctx.stroke();
    ctx.strokeStyle='rgba(255,225,160,.8)'; ctx.lineWidth=1.3;
    for(let i=0;i<4;i++){
      const y=-14+i*8;
      ctx.beginPath();
      if((idx+i)%3===0){ ctx.moveTo(-9,y); ctx.lineTo(9,y); }
      else if((idx+i)%3===1){ ctx.moveTo(-9,y); ctx.lineTo(0,y+5); ctx.lineTo(9,y); }
      else { ctx.moveTo(0,y-3); ctx.lineTo(0,y+5); ctx.moveTo(-7,y); ctx.lineTo(7,y); }
      ctx.stroke();
    }
    ctx.fillStyle='rgba(255,225,160,.9)'; ctx.beginPath(); ctx.arc(0,-18,2.4,0,7); ctx.fill();
    glow(ctx,0,0,24,'rgba(255,220,150,ALPHA)',0.24);
  }else if(kind==='scroll'){
    const id=meta&&meta.id!=null?meta.id:1;
    const ribbon=['#b83a2a','#3a78b8','#4a9a52','#8a5ac8','#c8892a','#b83a7a'][(id-1)%6];
    const g=ctx.createLinearGradient(0,-20,0,20);
    g.addColorStop(0,'#f0e2bc'); g.addColorStop(.55,'#d8c090'); g.addColorStop(1,'#8a6a3a');
    ctx.fillStyle=g; rrect(ctx,-17,-14,34,30,3); ctx.fill();
    ctx.fillStyle='#5a3c1c';
    ctx.beginPath(); ctx.ellipse(-17,-14,4,6,0,0,7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(-17,16,4,6,0,0,7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(17,-14,4,6,0,0,7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(17,16,4,6,0,0,7); ctx.fill();
    ctx.strokeStyle='rgba(90,60,30,.65)'; ctx.lineWidth=1.1;
    for(let i=0;i<3;i++){ ctx.beginPath(); ctx.moveTo(-11,-6+i*7); ctx.lineTo(9,-6+i*7); ctx.stroke(); }
    ctx.strokeStyle=ribbon; ctx.lineWidth=4; ctx.beginPath(); ctx.moveTo(6,-14); ctx.lineTo(6,16); ctx.stroke();
    ctx.fillStyle=ribbon; ctx.beginPath(); ctx.arc(6,1,5,0,7); ctx.fill();
    ctx.fillStyle='rgba(255,240,200,.9)'; ctx.beginPath(); ctx.arc(6,1,2,0,7); ctx.fill();
  }else if(kind==='material'){
    const g=ctx.createLinearGradient(0,-20,0,20);
    g.addColorStop(0,'#8a6a3a'); g.addColorStop(1,'#3a2412');
    ctx.fillStyle=g;
    ctx.beginPath(); ctx.moveTo(-15,-10); ctx.quadraticCurveTo(0,-26,15,-10); ctx.lineTo(12,16); ctx.quadraticCurveTo(0,24,-12,16); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='#c8a25e'; ctx.lineWidth=2; ctx.stroke();
    ctx.strokeStyle='#6a4a24'; ctx.lineWidth=3; ctx.beginPath(); ctx.moveTo(-13,-8); ctx.lineTo(13,-8); ctx.stroke();
    ctx.fillStyle='#c8a25e'; ctx.beginPath(); ctx.arc(0,-10,3,0,7); ctx.fill();
  }else if(kind==='bag'){
    ctx.fillStyle='#4a3320'; rrect(ctx,-18,-10,36,30,6); ctx.fill();
    ctx.strokeStyle='#d0a05a'; ctx.lineWidth=2; ctx.beginPath(); ctx.arc(0,-10,12,Math.PI,0); ctx.stroke();
  }
  ctx.restore();
};
function hexA(hex,a){
  const h=hex.replace('#','');
  const n=parseInt(h.length===3?h.split('').map(c=>c+c).join(''):h,16);
  return 'rgba('+((n>>16)&255)+','+((n>>8)&255)+','+(n&255)+','+a+')';
}

/* ---------- NPC 立绘（6 套：布巾老者 / 斗笠 / 双髻少女 / 铁盔老兵 / 长发女修 / 兜帽守门人） ---------- */
const PORTRAIT_SET={chen:0,deng:1,anian:2,laotie:3,meiniang:4,shoumen:5,anian2:2,zhouduei:3,laocui:0,yuannp:4,prologue:5};
function portraitStyle(npc){
  if(npc&&npc.artSet!=null) return clamp(npc.artSet,0,5);
  const id=npc&&npc.id;
  if(id!=null&&PORTRAIT_SET[id]!=null) return PORTRAIT_SET[id];
  return hashStr(String(id!=null?id:'npc'))%6;
}
Art.drawPortrait = function(ctx,npc,size){
  const w=size, h=size;
  ctx.clearRect(0,0,w,h);
  const base=(npc&&npc.color)||'#a8783c';
  const seed=hashStr((npc&&npc.id)||'npc');
  const style=portraitStyle(npc);
  const g=ctx.createRadialGradient(w*0.5,h*0.32,4,w*0.5,h*0.5,h*0.78);
  g.addColorStop(0,hexA(base,0.55)); g.addColorStop(0.5,hexA(base,0.16)); g.addColorStop(1,'rgba(8,5,4,1)');
  ctx.fillStyle=g; ctx.fillRect(0,0,w,h);
  // 背景纹
  ctx.strokeStyle='rgba(255,230,190,.08)'; ctx.lineWidth=2;
  for(let i=1;i<4;i++){ ctx.beginPath(); ctx.arc(w/2,h*0.46,w*0.12*i,0,7); ctx.stroke(); }
  ctx.save();
  ctx.translate(w/2,h*0.93);
  const s=w/118;
  ctx.scale(s,s);
  // 肩与衣
  ctx.fillStyle='rgba(18,12,9,.96)';
  ctx.beginPath();
  ctx.moveTo(-46,0); ctx.quadraticCurveTo(-40,-40,-16,-48);
  ctx.lineTo(16,-48); ctx.quadraticCurveTo(40,-40,46,0); ctx.closePath(); ctx.fill();
  ctx.strokeStyle=hexA(base,0.55); ctx.lineWidth=2;
  ctx.beginPath(); ctx.moveTo(-40,-6); ctx.quadraticCurveTo(0,-22,40,-6); ctx.stroke();
  // 领口（按套式变化）
  ctx.strokeStyle=hexA(base,0.75); ctx.lineWidth=2.4;
  if(style===3){ // 老兵：护颈甲
    ctx.beginPath(); ctx.moveTo(-26,-44); ctx.quadraticCurveTo(0,-24,26,-44); ctx.stroke();
    ctx.fillStyle='rgba(80,88,100,.9)';
    ctx.beginPath(); ctx.moveTo(-24,-42); ctx.quadraticCurveTo(0,-18,24,-42); ctx.quadraticCurveTo(0,-30,-24,-42); ctx.fill();
  }else if(style===4){ // 女修：交领
    ctx.beginPath(); ctx.moveTo(-16,-50); ctx.lineTo(2,-28); ctx.lineTo(16,-50); ctx.stroke();
  }else if(style===5){ // 守门人：高领
    ctx.beginPath(); ctx.moveTo(-22,-52); ctx.quadraticCurveTo(0,-34,22,-52); ctx.stroke();
  }
  // 脖子
  ctx.fillStyle='#b08a68'; ctx.fillRect(-9,-62,18,20);
  // 头
  const hg=ctx.createRadialGradient(-6,-88,3,0,-80,26);
  hg.addColorStop(0,'#c9a17c'); hg.addColorStop(1,'#6a4a34');
  ctx.fillStyle=hg;
  ctx.beginPath(); ctx.ellipse(0,-80,19,23,0,0,7); ctx.fill();
  // 各套头发 / 头饰
  ctx.fillStyle=hexA(base,0.9);
  if(style===0){ // 布巾老者
    ctx.fillStyle=hexA(base,0.95);
    ctx.beginPath(); ctx.moveTo(-24,-90); ctx.quadraticCurveTo(0,-116,24,-90); ctx.quadraticCurveTo(16,-96,0,-94); ctx.quadraticCurveTo(-16,-96,-24,-90); ctx.fill();
    ctx.strokeStyle='rgba(255,235,200,.35)'; ctx.lineWidth=1.4;
    ctx.beginPath(); ctx.moveTo(-22,-92); ctx.lineTo(22,-94); ctx.stroke();
  }else if(style===1){ // 斗笠
    ctx.fillStyle='#8a6a3c';
    ctx.beginPath(); ctx.ellipse(0,-104,42,9,0,0,7); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-26,-104); ctx.quadraticCurveTo(0,-132,26,-104); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='rgba(255,225,170,.4)'; ctx.lineWidth=1.6;
    ctx.beginPath(); ctx.ellipse(0,-104,42,9,0,0,7); ctx.stroke();
    // 灯
    glow(ctx,34,-46,20,'rgba(255,190,90,ALPHA)',0.55);
    ctx.fillStyle='rgba(255,210,130,.9)';
    ctx.beginPath(); ctx.ellipse(34,-46,7,10,0,0,7); ctx.fill();
  }else if(style===2){ // 双髻少女
    ctx.fillStyle=hexA(base,0.92);
    ctx.beginPath(); ctx.arc(-20,-98,10,0,7); ctx.fill();
    ctx.beginPath(); ctx.arc(20,-98,10,0,7); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-22,-86); ctx.quadraticCurveTo(-30,-58,-20,-40); ctx.quadraticCurveTo(-12,-58,-10,-88); ctx.fill();
    ctx.beginPath(); ctx.moveTo(22,-86); ctx.quadraticCurveTo(30,-58,20,-40); ctx.quadraticCurveTo(12,-58,10,-88); ctx.fill();
    // 发簪
    ctx.strokeStyle='rgba(255,220,150,.85)'; ctx.lineWidth=1.8;
    ctx.beginPath(); ctx.moveTo(-28,-104); ctx.lineTo(-10,-110); ctx.stroke();
  }else if(style===3){ // 铁盔老兵
    const hgl=ctx.createLinearGradient(0,-112,0,-70);
    hgl.addColorStop(0,'#8a96a8'); hgl.addColorStop(.6,'#4a5460'); hgl.addColorStop(1,'#20262c');
    ctx.fillStyle=hgl;
    ctx.beginPath(); ctx.arc(0,-84,23,Math.PI,0); ctx.lineTo(23,-66); ctx.lineTo(18,-60); ctx.lineTo(-18,-60); ctx.lineTo(-23,-66); ctx.closePath(); ctx.fill();
    ctx.fillStyle='rgba(20,16,14,.9)'; ctx.fillRect(-19,-76,38,7);
    ctx.fillStyle='#5a646e';
    ctx.beginPath(); ctx.moveTo(-4,-70); ctx.lineTo(4,-70); ctx.lineTo(0,-52); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='rgba(230,190,120,.6)'; ctx.lineWidth=1.6;
    ctx.beginPath(); ctx.moveTo(-21,-86); ctx.lineTo(21,-86); ctx.stroke();
    // 疤
    ctx.strokeStyle='rgba(190,110,90,.55)'; ctx.lineWidth=1.4;
    ctx.beginPath(); ctx.moveTo(10,-94); ctx.lineTo(14,-72); ctx.stroke();
  }else if(style===4){ // 长发女修
    ctx.fillStyle=hexA(base,0.92);
    ctx.beginPath();
    ctx.moveTo(-22,-94); ctx.quadraticCurveTo(-34,-56,-26,-26);
    ctx.quadraticCurveTo(-14,-40,-14,-88);
    ctx.quadraticCurveTo(0,-104,14,-88);
    ctx.quadraticCurveTo(14,-40,26,-26);
    ctx.quadraticCurveTo(34,-56,22,-94);
    ctx.quadraticCurveTo(0,-112,-22,-94); ctx.fill();
    ctx.strokeStyle='rgba(255,225,180,.7)'; ctx.lineWidth=1.8;
    ctx.beginPath(); ctx.moveTo(-30,-104); ctx.lineTo(-8,-116); ctx.stroke();
    ctx.fillStyle='rgba(140,220,180,.85)';
    ctx.beginPath(); ctx.arc(-8,-116,3,0,7); ctx.fill();
  }else{ // 兜帽守门人
    ctx.fillStyle='rgba(14,16,22,.96)';
    ctx.beginPath();
    ctx.moveTo(-30,-64); ctx.quadraticCurveTo(-34,-116,0,-120);
    ctx.quadraticCurveTo(34,-116,30,-64);
    ctx.quadraticCurveTo(16,-78,0,-78);
    ctx.quadraticCurveTo(-16,-78,-30,-64); ctx.fill();
    ctx.strokeStyle=hexA(base,0.7); ctx.lineWidth=1.8; ctx.stroke();
    // 面罩
    ctx.fillStyle='rgba(24,22,26,.94)';
    ctx.beginPath(); ctx.moveTo(-18,-78); ctx.quadraticCurveTo(0,-62,18,-78); ctx.quadraticCurveTo(10,-52,0,-50); ctx.quadraticCurveTo(-10,-52,-18,-78); ctx.fill();
    glow(ctx,-7,-77,7,'rgba(180,220,255,ALPHA)',0.6);
    glow(ctx,7,-77,7,'rgba(180,220,255,ALPHA)',0.6);
    ctx.fillStyle='#d6ecff';
    ctx.fillRect(-9.5,-78.5,4,2.4); ctx.fillRect(5.5,-78.5,4,2.4);
  }
  // 眼
  if(style!==5){
    ctx.fillStyle='#1a100c';
    ctx.beginPath(); ctx.ellipse(-7,-80,3.2,2.2,0.1,0,7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(7,-80,3.2,2.2,-0.1,0,7); ctx.fill();
    ctx.fillStyle='rgba(255,240,220,.8)';
    ctx.fillRect(-8,-81,1.2,1.2); ctx.fillRect(6,-81,1.2,1.2);
  }
  // 胡须（老者 / 老兵）
  if(style===0||style===3){
    ctx.strokeStyle='rgba(220,210,190,.65)'; ctx.lineWidth=1.6;
    ctx.beginPath(); ctx.moveTo(-6,-68); ctx.quadraticCurveTo(0,-52,6,-68); ctx.stroke();
    if(style===3){
      ctx.beginPath(); ctx.moveTo(-12,-70); ctx.quadraticCurveTo(-16,-62,-10,-58); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(12,-70); ctx.quadraticCurveTo(16,-62,10,-58); ctx.stroke();
    }
  }
  // 轮廓光
  ctx.strokeStyle='rgba(255,220,160,.28)'; ctx.lineWidth=2;
  ctx.beginPath(); ctx.ellipse(0,-80,19,23,0,Math.PI*1.05,Math.PI*1.95); ctx.stroke();
  ctx.restore();
};

/* 创建小型图标 canvas（带缓存，避免逐帧重建） */
Art.iconCache = {};
Art.iconCanvas = function(kind,meta,size){
  size=size||64;
  let key=kind+'|'+size;
  if(meta){ try{ key+='|'+JSON.stringify(meta); }catch(e){ key+='|'+String(meta); } }
  if(Art.iconCache[key]) return Art.iconCache[key];
  const c=mkCanvas(size,size);
  Art.drawItem(c.getContext('2d'),kind,meta,size);
  Art.iconCache[key]=c;
  Art.iconCanvases.push({c,kind,meta,size});
  return c;
};

/* ---------- 序章漫画：四页分镜（程序化绘制） ---------- */
Art.drawComicPage = function(ctx,page,W,H){
  const R=Math.random;
  ctx.clearRect(0,0,W,H);
  // 纸底
  const paper=ctx.createLinearGradient(0,0,0,H);
  paper.addColorStop(0,'#14100c'); paper.addColorStop(.55,'#0d0a08'); paper.addColorStop(1,'#070505');
  ctx.fillStyle=paper; ctx.fillRect(0,0,W,H);
  // 纸张纹理
  ctx.save();
  for(let i=0;i<160;i++){
    ctx.fillStyle='rgba(220,190,150,'+(0.008+R()*0.02)+')';
    ctx.fillRect(R()*W,R()*H,1+R()*3,1+R()*3);
  }
  ctx.restore();

  if(page===0){
    // 一 · 塔与灰烬
    let g=ctx.createLinearGradient(0,0,0,H*0.7);
    g.addColorStop(0,'#2a1c18'); g.addColorStop(.55,'#4a2c20'); g.addColorStop(1,'#1a100c');
    ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
    // 残月
    glow(ctx,W*0.74,H*0.2,220,'rgba(255,200,140,ALPHA)',0.32);
    ctx.fillStyle='rgba(255,236,205,.92)';
    ctx.beginPath(); ctx.arc(W*0.74,H*0.2,74,0,7); ctx.fill();
    ctx.fillStyle='rgba(40,24,18,.9)';
    ctx.beginPath(); ctx.arc(W*0.71,H*0.185,68,0,7); ctx.fill();
    // 塔身（梯形收分）
    const cx=W*0.42, baseY=H*0.94, topY=H*0.1;
    const wBottom=250, wTop=96;
    const towerPath=()=>{
      ctx.beginPath();
      ctx.moveTo(cx-wBottom/2,baseY);
      ctx.lineTo(cx-wTop/2,topY);
      ctx.lineTo(cx+wTop/2,topY);
      ctx.lineTo(cx+wBottom/2,baseY);
      ctx.closePath();
    };
    const tg=ctx.createLinearGradient(cx-wBottom/2,0,cx+wBottom/2,0);
    tg.addColorStop(0,'#0d0907'); tg.addColorStop(.42,'#241a14'); tg.addColorStop(.62,'#1a120d'); tg.addColorStop(1,'#080505');
    ctx.fillStyle=tg; towerPath(); ctx.fill();
    ctx.strokeStyle='rgba(210,160,100,.28)'; ctx.lineWidth=3; ctx.stroke();
    // 层线
    for(let i=1;i<26;i++){
      const k=i/26;
      const y=baseY-(baseY-topY)*k;
      const hw=wBottom/2-(wBottom/2-wTop/2)*k;
      ctx.strokeStyle='rgba(190,150,100,'+(0.05+k*0.08)+')'; ctx.lineWidth=2;
      ctx.beginPath(); ctx.moveTo(cx-hw,y); ctx.lineTo(cx+hw,y); ctx.stroke();
    }
    // 百窗灯火
    for(let i=0;i<110;i++){
      const k=0.02+R()*0.96;
      const y=baseY-(baseY-topY)*k;
      const hw=wBottom/2-(wBottom/2-wTop/2)*k;
      const x=cx+(R()-0.5)*hw*1.5;
      const a=0.18+R()*0.6;
      glow(ctx,x,y,16,'rgba(255,180,90,ALPHA)',a*0.5);
      ctx.fillStyle='rgba(255,205,130,'+a+')';
      ctx.fillRect(x-2,y-4,4,7);
    }
    // 灰烬飘落
    for(let i=0;i<90;i++){
      const x=R()*W, y=R()*H;
      ctx.fillStyle='rgba(230,210,180,'+(0.06+R()*0.22)+')';
      ctx.beginPath(); ctx.arc(x,y,1+R()*2.2,0,7); ctx.fill();
    }
    // 底部雾
    let fg=ctx.createLinearGradient(0,H*0.78,0,H);
    fg.addColorStop(0,'rgba(20,14,11,0)'); fg.addColorStop(1,'rgba(10,7,6,.95)');
    ctx.fillStyle=fg; ctx.fillRect(0,H*0.78,W,H*0.22);
  }else if(page===1){
    // 二 · 七支队伍进塔
    let g=ctx.createLinearGradient(0,0,0,H);
    g.addColorStop(0,'#1a1210'); g.addColorStop(.5,'#2e1c14'); g.addColorStop(1,'#0a0706');
    ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
    // 巨门
    const gx=W*0.5, gy=H*0.8, gw=W*0.7, gh=H*0.56;
    ctx.fillStyle='#0a0706';
    ctx.beginPath();
    ctx.moveTo(gx-gw/2,gy); ctx.lineTo(gx-gw/2,gy-gh*0.62);
    ctx.quadraticCurveTo(gx,gy-gh,gx+gw/2,gy-gh*0.62);
    ctx.lineTo(gx+gw/2,gy); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='rgba(220,170,100,.45)'; ctx.lineWidth=5; ctx.stroke();
    // 门内光
    const ig=ctx.createRadialGradient(gx,gy-gh*0.28,10,gx,gy-gh*0.28,gh*0.5);
    ig.addColorStop(0,'rgba(255,175,90,.42)'); ig.addColorStop(1,'rgba(255,120,40,0)');
    ctx.fillStyle=ig; ctx.fillRect(gx-gw/2,gy-gh,gw,gh);
    // 门纹
    ctx.strokeStyle='rgba(230,190,130,.22)'; ctx.lineWidth=2;
    for(let i=1;i<6;i++){
      ctx.beginPath();
      ctx.arc(gx,gy-gh*0.62,gh*0.1*i,Math.PI*1.12,Math.PI*1.88);
      ctx.stroke();
    }
    // 七队剪影（放大并加轮廓光，避免糊成一团）
    for(let t=0;t<7;t++){
      const bx=W*0.1+t*W*0.132;
      const by=H*0.8+16;
      const sc=1.35-R()*0.14;
      glow(ctx,bx,by-70,80,'rgba(255,150,70,ALPHA)',0.14);
      ctx.save(); ctx.translate(bx,by); ctx.scale(sc,sc);
      // 旗
      ctx.strokeStyle='rgba(220,180,130,.72)'; ctx.lineWidth=3.4;
      ctx.beginPath(); ctx.moveTo(0,0); ctx.lineTo(0,-124); ctx.stroke();
      ctx.fillStyle=['#8e3226','#2f5578','#566b32','#6b4520','#453468','#7a542f','#2f6b57'][t];
      ctx.beginPath(); ctx.moveTo(2,-122); ctx.lineTo(50,-106); ctx.lineTo(2,-90); ctx.closePath(); ctx.fill();
      ctx.strokeStyle='rgba(255,220,170,.35)'; ctx.lineWidth=1.6; ctx.stroke();
      // 人
      ctx.fillStyle='rgba(12,8,7,.97)';
      ctx.beginPath(); ctx.ellipse(0,-56,17,36,0,0,7); ctx.fill();
      ctx.beginPath(); ctx.arc(0,-98,13,0,7); ctx.fill();
      // 轮廓光
      ctx.strokeStyle='rgba(255,200,140,.4)'; ctx.lineWidth=2;
      ctx.beginPath(); ctx.ellipse(0,-56,17,36,0,Math.PI*1.08,Math.PI*1.92); ctx.stroke();
      ctx.beginPath(); ctx.arc(0,-98,13,Math.PI*1.08,Math.PI*1.92); ctx.stroke();
      ctx.restore();
    }
    // 前景石阶
    ctx.fillStyle='rgba(8,5,4,.85)';
    for(let i=0;i<6;i++){
      ctx.fillRect(W*0.12-i*10,H*0.78+i*14,W*0.76+i*20,12);
    }
    let fg=ctx.createLinearGradient(0,0,0,H*0.35);
    fg.addColorStop(0,'rgba(6,4,3,.95)'); fg.addColorStop(1,'rgba(6,4,3,0)');
    ctx.fillStyle=fg; ctx.fillRect(0,0,W,H*0.35);
  }else if(page===2){
    // 三 · 最后一个执刀的人
    let g=ctx.createLinearGradient(0,0,0,H);
    g.addColorStop(0,'#120c0a'); g.addColorStop(.5,'#231610'); g.addColorStop(1,'#080505');
    ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
    // 斜光
    ctx.save();
    ctx.globalCompositeOperation='lighter';
    const lg=ctx.createLinearGradient(W*0.2,0,W*0.9,H);
    lg.addColorStop(0,'rgba(255,190,120,.16)'); lg.addColorStop(1,'rgba(255,120,50,0)');
    ctx.fillStyle=lg;
    ctx.beginPath(); ctx.moveTo(W*0.25,0); ctx.lineTo(W*0.62,0); ctx.lineTo(W*0.95,H); ctx.lineTo(W*0.4,H); ctx.closePath(); ctx.fill();
    ctx.restore();
    // 人物背影（大）
    const px=W*0.5, py=H*0.84, sc=3.35;
    // 脚下光斑
    glow(ctx,px,py-20,300,'rgba(255,150,80,ALPHA)',0.16);
    ctx.save(); ctx.translate(px,py); ctx.scale(sc,sc);
    // 披风
    const cg=ctx.createLinearGradient(0,-60,0,90);
    cg.addColorStop(0,'#3a1016'); cg.addColorStop(.6,'#241016'); cg.addColorStop(1,'#0e0709');
    ctx.fillStyle=cg;
    ctx.beginPath();
    ctx.moveTo(-26,-46); ctx.quadraticCurveTo(-58,20,-44,88);
    ctx.lineTo(-10,74); ctx.lineTo(6,84); ctx.lineTo(42,70);
    ctx.quadraticCurveTo(52,10,26,-46); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='rgba(200,150,70,.3)'; ctx.lineWidth=2; ctx.stroke();
    // 披风轮廓光
    ctx.strokeStyle='rgba(255,190,120,.45)'; ctx.lineWidth=2.4;
    ctx.beginPath();
    ctx.moveTo(-26,-46); ctx.quadraticCurveTo(-58,20,-44,88);
    ctx.stroke();
    // 腿
    ctx.fillStyle='#1a1411'; ctx.fillRect(-18,44,14,44); ctx.fillRect(4,44,14,44);
    // 躯干
    const bg2=ctx.createLinearGradient(-24,-48,24,48);
    bg2.addColorStop(0,'#6a5b4b'); bg2.addColorStop(.4,'#8a7660'); bg2.addColorStop(1,'#241d18');
    ctx.fillStyle=bg2;
    rrect(ctx,-24,-50,48,80,10); ctx.fill();
    ctx.strokeStyle='rgba(244,196,116,.55)'; ctx.lineWidth=2; ctx.stroke();
    // 胸口恶念之痕（发光）
    const pulse=0.55+0.45*Math.sin(MapScreen.t*2.2);
    glow(ctx,0,-14,30,'rgba(255,80,60,ALPHA)',0.3+pulse*0.35);
    ctx.fillStyle='rgba(255,110,80,'+(0.7+pulse*0.3)+')';
    ctx.beginPath(); ctx.moveTo(0,-28); ctx.lineTo(7,-12); ctx.lineTo(0,2); ctx.lineTo(-7,-12); ctx.closePath(); ctx.fill();
    // 头（背面）
    const hg=ctx.createLinearGradient(0,-82,0,-44);
    hg.addColorStop(0,'#5d5147'); hg.addColorStop(1,'#2a231d');
    ctx.fillStyle=hg;
    ctx.beginPath(); ctx.arc(0,-58,19,0,7); ctx.fill();
    ctx.fillStyle='#151210'; ctx.beginPath(); ctx.arc(0,-54,15,0,7); ctx.fill();
    // 刀
    ctx.save();
    ctx.translate(32,10); ctx.rotate(0.16);
    const bl=ctx.createLinearGradient(0,-80,0,40);
    bl.addColorStop(0,'#f8f4e8'); bl.addColorStop(.45,'#c9d8e8'); bl.addColorStop(1,'#7a8ca6');
    ctx.fillStyle=bl;
    ctx.beginPath(); ctx.moveTo(-5,32); ctx.lineTo(-3.4,-68); ctx.lineTo(0,-82); ctx.lineTo(3.4,-68); ctx.lineTo(5,32); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='rgba(190,225,255,.7)'; ctx.lineWidth=1.6;
    ctx.beginPath(); ctx.moveTo(0,-78); ctx.lineTo(0,28); ctx.stroke();
    ctx.fillStyle='#8a5a24'; ctx.fillRect(-12,28,24,7);
    ctx.fillStyle='#31241a'; ctx.fillRect(-3.6,35,7.2,20);
    ctx.restore();
    ctx.restore();
    // 飘雨
    for(let i=0;i<70;i++){
      const x=R()*W, y=R()*H;
      ctx.strokeStyle='rgba(200,210,220,'+(0.04+R()*0.12)+')'; ctx.lineWidth=1.4;
      ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(x-8,y+26); ctx.stroke();
    }
    let fg=ctx.createLinearGradient(0,H*0.82,0,H);
    fg.addColorStop(0,'rgba(8,5,4,0)'); fg.addColorStop(1,'rgba(8,5,4,.95)');
    ctx.fillStyle=fg; ctx.fillRect(0,H*0.82,W,H*0.18);
  }else{
    // 四 · 塔底的灯
    let g=ctx.createRadialGradient(W*0.5,H*0.52,20,W*0.5,H*0.52,W*0.75);
    g.addColorStop(0,'rgba(120,70,34,.95)'); g.addColorStop(.45,'#231510'); g.addColorStop(1,'#060404');
    ctx.fillStyle=g; ctx.fillRect(0,0,W,H);
    // 灯
    const lx=W*0.5, ly=H*0.42;
    glow(ctx,lx,ly,H*0.42,'rgba(255,180,90,ALPHA)',0.62);
    ctx.strokeStyle='rgba(40,28,20,.95)'; ctx.lineWidth=6;
    ctx.beginPath(); ctx.moveTo(lx,ly+120); ctx.lineTo(lx,ly+40); ctx.stroke();
    ctx.fillStyle='rgba(255,230,170,.95)';
    ctx.beginPath(); ctx.ellipse(lx,ly,20,30,0,0,7); ctx.fill();
    ctx.strokeStyle='rgba(60,40,26,.9)'; ctx.lineWidth=3;
    ctx.beginPath(); ctx.moveTo(lx-24,ly+34); ctx.lineTo(lx-24,ly-34); ctx.moveTo(lx+24,ly+34); ctx.lineTo(lx+24,ly-34); ctx.stroke();
    // 坐着等人的人（侧影）
    ctx.save(); ctx.translate(W*0.68,H*0.78); ctx.scale(2.1,2.1);
    ctx.fillStyle='rgba(12,8,6,.96)';
    ctx.beginPath(); ctx.ellipse(0,-20,26,40,0,0,7); ctx.fill();
    ctx.beginPath(); ctx.arc(0,-58,14,0,7); ctx.fill();
    ctx.strokeStyle='rgba(200,160,110,.35)'; ctx.lineWidth=2;
    ctx.beginPath(); ctx.arc(0,-58,14,Math.PI*1.1,Math.PI*1.9); ctx.stroke();
    ctx.restore();
    // 地面光斑
    const gg=ctx.createRadialGradient(lx,H*0.86,10,lx,H*0.86,H*0.36);
    gg.addColorStop(0,'rgba(255,180,90,.3)'); gg.addColorStop(1,'rgba(255,150,60,0)');
    ctx.fillStyle=gg; ctx.fillRect(0,H*0.5,W,H*0.5);
    // 火星
    for(let i=0;i<50;i++){
      const x=R()*W, y=H*0.35+R()*H*0.5;
      glow(ctx,x,y,8,'rgba(255,190,110,ALPHA)',0.15+R()*0.35);
    }
    let fg=ctx.createLinearGradient(0,0,0,H*0.3);
    fg.addColorStop(0,'rgba(5,3,3,.95)'); fg.addColorStop(1,'rgba(5,3,3,0)');
    ctx.fillStyle=fg; ctx.fillRect(0,0,W,H*0.3);
  }
  // 分镜边框 + 暗角
  ctx.save();
  ctx.strokeStyle='rgba(214,164,96,.28)'; ctx.lineWidth=2;
  ctx.strokeRect(18,18,W-36,H-36);
  const vg=ctx.createRadialGradient(W/2,H/2,H*0.3,W/2,H/2,H*0.78);
  vg.addColorStop(0,'rgba(0,0,0,0)'); vg.addColorStop(1,'rgba(0,0,0,.55)');
  ctx.fillStyle=vg; ctx.fillRect(0,0,W,H);
  ctx.restore();
};
try{ window.Art=Art; }catch(e){}
