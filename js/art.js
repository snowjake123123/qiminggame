/* 程序化美术：地块 / 角色 / 怪物 / 物品图标 / 立绘 */
const Art = {
  imgs:{}, tiles:new Map(), ready:false, sheet:null
};
function mkCanvas(w,h){ const c=document.createElement('canvas'); c.width=w; c.height=h; return c; }
Art.loadImages = async function(){
  const list=['title','battle_bg','home_bg','boss','hero_battle','mon_slime','mon_wraith','mon_spider','mon_flame','mon_golem','mon_serpent'];
  const loadOne=(n,tries,cb)=>{
    let left=tries;
    const tryOnce=()=>{
      const im=new Image();
      im.onload=()=>{ Art.imgs[n]=im; Art.buildCutout(n); if(cb) cb(); };
      im.onerror=()=>{ left--; if(left>0) setTimeout(tryOnce,400*(6-left)); else if(cb) cb(); };
      im.src='art/'+n+'.jpg';
    };
    tryOnce();
  };
  // 并发 4 条 + 失败重试：慢网下也能尽快把高清素材补齐，缺失时自动退回矢量绘制
  let idx=0;
  await Promise.all([0,1,2,3].map(()=>new Promise(res=>{
    const next=()=>{
      if(idx>=list.length){ res(); return; }
      const n=list[idx++];
      loadOne(n,5,next);
    };
    next();
  })));
};
/* 黑底抠图：把纯黑背景转成透明，让角色融进场景 */
Art.buildCutout = function(k){
  const keys=['hero_battle','mon_slime','mon_wraith','mon_spider','mon_flame','mon_golem','mon_serpent'];
  if(keys.indexOf(k)<0) return;
  const img=Art.imgs[k];
  if(!img) return;
  Art.cutouts=Art.cutouts||{};
  try{
    const maxH=k==='hero_battle'?720:560;
    const sc=Math.min(1,maxH/img.height);
    const w=Math.round(img.width*sc), h=Math.round(img.height*sc);
    const c=mkCanvas(w,h), x=c.getContext('2d');
    x.drawImage(img,0,0,w,h);
    const id=x.getImageData(0,0,w,h), d=id.data;
    const boost=k==='hero_battle'?8:8.5;
    for(let i=0;i<d.length;i+=4){
      const mx=Math.max(d[i],d[i+1],d[i+2]);
      let a=(mx-30)*boost;          // 30 以下视为黑底噪点，彻底透明
      a=a<0?0:a>255?255:a;
      d[i+3]=a;
      if(a<250){ const f=a/255; d[i]=d[i]*f; d[i+1]=d[i+1]*f; d[i+2]=d[i+2]*f; }
    }
    x.putImageData(id,0,0);
    Art.cutouts[k]=c;
  }catch(e){}
};
Art.buildCutouts = function(){
  ['hero_battle','mon_slime','mon_wraith','mon_spider','mon_flame','mon_golem','mon_serpent'].forEach(k=>Art.buildCutout(k));
};
Art.monImageKey=function(mon){
  const idx=hashStr((mon&&(mon.sprite||mon.name))||'mon')%6;
  return ['mon_slime','mon_wraith','mon_spider','mon_flame','mon_golem','mon_serpent'][idx];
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
function rrect(ctx,x,y,w,h,r){
  r=Math.min(r,w/2,h/2);
  ctx.beginPath();
  ctx.moveTo(x+r,y); ctx.lineTo(x+w-r,y); ctx.quadraticCurveTo(x+w,y,x+w,y+r);
  ctx.lineTo(x+w,y+h-r); ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
  ctx.lineTo(x+r,y+h); ctx.quadraticCurveTo(x,y+h,x,y+h-r);
  ctx.lineTo(x,y+r); ctx.quadraticCurveTo(x,y,x+r,y); ctx.closePath();
}
function glow(ctx,x,y,r,color,alpha){
  const g=ctx.createRadialGradient(x,y,0,x,y,r);
  g.addColorStop(0,color.replace('ALPHA', alpha||0.4));
  g.addColorStop(0.45,color.replace('ALPHA', (alpha||0.4)*0.55));
  g.addColorStop(1,color.replace('ALPHA','0'));
  ctx.save(); ctx.globalCompositeOperation='lighter'; ctx.fillStyle=g;
  ctx.fillRect(x-r,y-r,r*2,r*2); ctx.restore();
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
    for(let v=0;v<3;v++) Art.tiles.set('w:'+mat+':'+v, makeWall(mat,v,T));
  }
  for(let gi=0;gi<GROUND_COLORS.length;gi++){
    for(let v=0;v<4;v++) Art.tiles.set('f:'+gi+':'+v, makeFloor(gi,v,T));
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
  return c;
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
    if(hashXY(i+v,j*2+v,gi+4)>0.62){
      x.strokeStyle='rgba(0,0,0,.28)';
      x.beginPath();
      const sx=px+8, sy=py+8;
      x.moveTo(sx,sy); x.lineTo(sx+T*0.14,sy+T*0.1); x.lineTo(sx+T*0.18,sy+T*0.2); x.stroke();
    }
  }
  // 苔痕
  if(hashXY(v,v*2,gi+11)>0.45){
    const rg=x.createRadialGradient(T*0.7,T*0.7,2,T*0.7,T*0.7,T*0.42);
    rg.addColorStop(0,'rgba(90,120,60,.16)'); rg.addColorStop(1,'rgba(90,120,60,0)');
    x.fillStyle=rg; x.fillRect(0,0,T,T);
  }
  const sh=x.createLinearGradient(0,0,0,T);
  sh.addColorStop(0,'rgba(0,0,0,.22)'); sh.addColorStop(0.25,'rgba(0,0,0,0)');
  x.fillStyle=sh; x.fillRect(0,0,T,T);
  return c;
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
    const img=Art.tiles.get('w:'+mat+':'+(v%3))||Art.tiles.get('w:stone:0');
    if(img) ctx.drawImage(img,px,py,T,T);
    return;
  }
  if(kind==='water'){
    const img=Art.tiles.get('water');
    if(img) ctx.drawImage(img,px,py,T,T);
    return;
  }
  const gi=opt.gi||3, v=opt.v||0;
  const img=Art.tiles.get('f:'+gi+':'+(v%4));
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
  const shape=seed%6;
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
Art.drawItem = function(ctx,kind,meta,size){
  const s=size/64;
  ctx.save();
  ctx.translate(32*s,32*s);
  ctx.scale(s,s);
  const rar = meta && meta.rarity!=null ? meta.rarity : 0;
  const col = RARITY[rar].color;
  if(kind==='equip'){
    const type=meta.type||'weapon';
    // 品质光晕
    if(rar>=2){ glow(ctx,0,0,30,hexA(col,0.22),0.6); }
    if(type==='weapon'){
      const g=ctx.createLinearGradient(-6,-26,6,26);
      g.addColorStop(0,'#fffdf5'); g.addColorStop(.4,'#cfdcec'); g.addColorStop(1,'#6f8098');
      ctx.fillStyle=g;
      ctx.beginPath(); ctx.moveTo(0,-26); ctx.lineTo(5,-16); ctx.lineTo(4,10); ctx.lineTo(-4,10); ctx.lineTo(-5,-16); ctx.closePath(); ctx.fill();
      ctx.strokeStyle=hexA(col,0.9); ctx.lineWidth=1.6; ctx.stroke();
      ctx.fillStyle='#9a6a2c'; ctx.fillRect(-11,10,22,4);
      ctx.fillStyle='#3a2a1c'; ctx.fillRect(-2.4,14,4.8,12);
      ctx.fillStyle='#e8c27a'; ctx.beginPath(); ctx.arc(0,29,3.2,0,7); ctx.fill();
    }else if(type==='armor'){
      const g=ctx.createLinearGradient(-20,-20,20,24);
      g.addColorStop(0,'#7a6a58'); g.addColorStop(.5,'#4a3d30'); g.addColorStop(1,'#241c16');
      ctx.fillStyle=g;
      ctx.beginPath(); ctx.moveTo(-18,-18); ctx.lineTo(-8,-24); ctx.lineTo(8,-24); ctx.lineTo(18,-18); ctx.lineTo(14,20); ctx.lineTo(-14,20); ctx.closePath(); ctx.fill();
      ctx.strokeStyle=hexA(col,0.85); ctx.lineWidth=1.8; ctx.stroke();
      ctx.strokeStyle='rgba(255,220,160,.55)'; ctx.beginPath(); ctx.moveTo(0,-20); ctx.lineTo(0,16); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-12,-6); ctx.quadraticCurveTo(0,2,12,-6); ctx.stroke();
    }else if(type==='helmet'){
      const g=ctx.createLinearGradient(0,-24,0,22);
      g.addColorStop(0,'#8c7c66'); g.addColorStop(.6,'#4a3d30'); g.addColorStop(1,'#211a14');
      ctx.fillStyle=g;
      ctx.beginPath(); ctx.arc(0,-2,19,Math.PI,0); ctx.lineTo(19,8); ctx.lineTo(12,14); ctx.lineTo(-12,14); ctx.lineTo(-19,8); ctx.closePath(); ctx.fill();
      ctx.strokeStyle=hexA(col,0.85); ctx.lineWidth=1.8; ctx.stroke();
      ctx.fillStyle='#120d0a'; ctx.fillRect(-12,0,24,6);
      ctx.fillStyle=hexA(col,0.9); ctx.fillRect(-13,-9,3,20); ctx.fillRect(10,-9,3,20);
    }else if(type==='shoe'){
      ctx.fillStyle='#3a2c20';
      ctx.beginPath(); ctx.moveTo(-16,10); ctx.lineTo(-10,-16); ctx.lineTo(0,-18); ctx.lineTo(6,2); ctx.lineTo(20,8); ctx.lineTo(20,16); ctx.lineTo(-16,16); ctx.closePath(); ctx.fill();
      ctx.strokeStyle=hexA(col,0.85); ctx.lineWidth=1.7; ctx.stroke();
      ctx.strokeStyle='rgba(255,220,160,.45)'; ctx.beginPath(); ctx.moveTo(-10,-8); ctx.lineTo(4,-4); ctx.stroke();
    }else if(type==='necklace'){
      ctx.strokeStyle='#d8b06a'; ctx.lineWidth=2.4;
      ctx.beginPath(); ctx.arc(0,-4,16,Math.PI*0.15,Math.PI*0.85,true); ctx.stroke();
      const g=ctx.createRadialGradient(-3,6,1,0,10,12);
      g.addColorStop(0,'#fff6d8'); g.addColorStop(.4,col); g.addColorStop(1,'#1a120c');
      ctx.fillStyle=g; ctx.beginPath(); ctx.moveTo(0,2); ctx.lineTo(8,12); ctx.lineTo(0,22); ctx.lineTo(-8,12); ctx.closePath(); ctx.fill();
      ctx.strokeStyle='rgba(255,240,200,.7)'; ctx.lineWidth=1; ctx.stroke();
    }else{
      ctx.strokeStyle='#d8b06a'; ctx.lineWidth=4;
      ctx.beginPath(); ctx.arc(0,4,13,0,7); ctx.stroke();
      ctx.strokeStyle=hexA(col,0.95); ctx.lineWidth=2;
      ctx.beginPath(); ctx.arc(0,4,13,0,7); ctx.stroke();
      const g=ctx.createRadialGradient(-2,-1,1,0,4,8);
      g.addColorStop(0,'#fff8e0'); g.addColorStop(.5,col); g.addColorStop(1,'#1a120c');
      ctx.fillStyle=g; ctx.beginPath(); ctx.arc(0,4,6,0,7); ctx.fill();
    }
  }else if(kind==='potion'){
    const c=(meta&&meta.color)||['#e8ecf2','#5fe07a','#4aa8ff','#b46cff','#ff9b45','#ff6ad5'][meta&&meta.id||0];
    const g=ctx.createLinearGradient(0,-22,0,24);
    g.addColorStop(0,'rgba(255,255,255,.35)'); g.addColorStop(.25,c); g.addColorStop(1,'rgba(0,0,0,.75)');
    ctx.fillStyle='rgba(30,20,14,.8)';
    ctx.beginPath(); ctx.moveTo(-8,-14); ctx.lineTo(-6,-24); ctx.lineTo(6,-24); ctx.lineTo(8,-14);
    ctx.quadraticCurveTo(16,0,10,16); ctx.quadraticCurveTo(0,28,-10,16); ctx.quadraticCurveTo(-16,0,-8,-14); ctx.fill();
    ctx.fillStyle=g;
    ctx.beginPath(); ctx.moveTo(-7,-10); ctx.lineTo(7,-10);
    ctx.quadraticCurveTo(13,2,8,15); ctx.quadraticCurveTo(0,24,-8,15); ctx.quadraticCurveTo(-13,2,-7,-10); ctx.fill();
    ctx.strokeStyle='rgba(255,255,255,.55)'; ctx.lineWidth=1.4;
    ctx.beginPath(); ctx.moveTo(-4,-6); ctx.quadraticCurveTo(-7,6,-3,14); ctx.stroke();
    glow(ctx,0,4,18,c,0.35);
    ctx.fillStyle='#e8d8b8'; ctx.fillRect(-7,-27,14,5);
  }else if(kind==='key'){
    const c=(meta&&meta.color)||keyColor(meta&&meta.id);
    glow(ctx,0,-2,26,c,0.35);
    ctx.save(); ctx.rotate(-0.24);
    // 钥匙柄（环）
    ctx.fillStyle='rgba(8,6,4,.55)';
    ctx.beginPath(); ctx.arc(0,-14,13.5,0,7); ctx.fill();
    ctx.fillStyle=c;
    ctx.beginPath(); ctx.arc(0,-14,11,0,7); ctx.fill();
    ctx.fillStyle='rgba(10,8,6,.92)';
    ctx.beginPath(); ctx.arc(0,-14,5.6,0,7); ctx.fill();
    ctx.strokeStyle=hexA('#ffffff',0.65); ctx.lineWidth=1.6;
    ctx.beginPath(); ctx.arc(0,-14,8.6,Math.PI*0.92,Math.PI*1.65); ctx.stroke();
    // 钥匙杆
    ctx.fillStyle='rgba(8,6,4,.6)'; ctx.fillRect(-4.4,-4,8.8,31);
    const g=ctx.createLinearGradient(-3,0,3,0);
    g.addColorStop(0,hexA('#ffffff',0.9)); g.addColorStop(.45,c); g.addColorStop(1,hexA('#000000',0.3));
    ctx.fillStyle=g; ctx.fillRect(-3,-5,6,30);
    // 齿
    ctx.fillStyle='rgba(8,6,4,.6)';
    ctx.fillRect(2,10,15,8.5); ctx.fillRect(2,19,12,7.5);
    ctx.fillStyle=c;
    ctx.fillRect(3.5,11.5,12,5); ctx.fillRect(3.5,20,9.5,4.2);
    ctx.restore();
  }else if(kind==='chest'){
    const g=ctx.createLinearGradient(0,-16,0,22);
    g.addColorStop(0,'#7a4c22'); g.addColorStop(.5,'#5a3416'); g.addColorStop(1,'#2a180c');
    ctx.fillStyle=g;
    rrect(ctx,-22,-6,44,28,4); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-22,-6); ctx.quadraticCurveTo(0,-30,22,-6); ctx.closePath(); ctx.fill();
    ctx.strokeStyle='#d8a952'; ctx.lineWidth=2.4; ctx.stroke();
    ctx.fillStyle='#d8a952'; ctx.fillRect(-7,-6,14,12);
    ctx.fillStyle='#38230f'; ctx.fillRect(-3,-2,6,6);
    glow(ctx,0,0,26,'rgba(255,190,90,ALPHA)',0.22);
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
    const g=ctx.createLinearGradient(0,-20,0,20);
    g.addColorStop(0,'#e8d8b4'); g.addColorStop(.5,'#b08c56'); g.addColorStop(1,'#4a3418');
    ctx.fillStyle=g;
    ctx.save(); ctx.rotate(-0.3);
    rrect(ctx,-18,-12,36,24,3); ctx.fill();
    ctx.strokeStyle='rgba(255,240,200,.6)'; ctx.lineWidth=1.4; ctx.stroke();
    ctx.strokeStyle='rgba(90,60,30,.7)'; ctx.beginPath(); ctx.moveTo(-10,-4); ctx.lineTo(10,-4); ctx.moveTo(-10,2); ctx.lineTo(6,2); ctx.stroke();
    ctx.restore();
    glow(ctx,0,0,24,'rgba(255,220,150,ALPHA)',0.22);
  }else if(kind==='tablet'){
    const g=ctx.createLinearGradient(0,-22,0,22);
    g.addColorStop(0,'#8a8a90'); g.addColorStop(.5,'#55555c'); g.addColorStop(1,'#26262b');
    ctx.fillStyle=g;
    rrect(ctx,-16,-21,32,42,4); ctx.fill();
    ctx.strokeStyle='rgba(230,200,140,.65)'; ctx.lineWidth=1.6; ctx.stroke();
    ctx.strokeStyle='rgba(255,225,160,.75)'; ctx.lineWidth=1.2;
    for(let i=0;i<4;i++){ ctx.beginPath(); ctx.moveTo(-9,-12+i*8); ctx.lineTo(9,-12+i*8); ctx.stroke(); }
    glow(ctx,0,0,24,'rgba(255,220,150,ALPHA)',0.24);
  }else if(kind==='scroll'){
    const g=ctx.createLinearGradient(0,-20,0,20);
    g.addColorStop(0,'#e8d8ae'); g.addColorStop(1,'#8a6a3a');
    ctx.fillStyle=g;
    rrect(ctx,-18,-10,36,22,3); ctx.fill();
    ctx.fillStyle='#5a3c1c';
    ctx.beginPath(); ctx.ellipse(-18,-10,4,6,0,0,7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(-18,12,4,6,0,0,7); ctx.fill();
    ctx.strokeStyle='rgba(90,60,30,.6)'; ctx.lineWidth=1;
    ctx.beginPath(); ctx.moveTo(-10,-2); ctx.lineTo(10,-2); ctx.moveTo(-10,4); ctx.lineTo(6,4); ctx.stroke();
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
