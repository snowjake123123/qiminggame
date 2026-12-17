/* 界面：标题 / 主页 / 行囊 / 商店 / 设置 / 楼层 / 图鉴 / 结算 / 结局 */
const Screens = { blockers:0, current:null, overlay:null, titleRaf:0 };

function el(tag,cls,html){ const e=document.createElement(tag); if(cls) e.className=cls; if(html!=null) e.innerHTML=html; return e; }
function iconEl(kind,meta,size){
  const c=document.createElement('canvas'); c.width=size||64; c.height=size||64;
  Art.drawItem(c.getContext('2d'),kind,meta,size||64);
  return c;
}
function toast(msg,color){
  const box=document.getElementById('toasts');
  const t=el('div','toast',msg);
  if(color){ t.style.color=color; t.style.borderColor=hexA(color,0.55); }
  box.appendChild(t);
  setTimeout(()=>{ t.classList.add('out'); setTimeout(()=>t.remove(),380); },2200);
}
function lockUI(){ Screens.blockers++; }
function unlockUI(){ Screens.blockers=Math.max(0,Screens.blockers-1); }
Object.defineProperty(Screens,'modalOpen',{ get(){ return Screens.blockers>0; } });

Screens.clearUI=function(){
  if(Screens.titleRaf){ cancelAnimationFrame(Screens.titleRaf); Screens.titleRaf=0; }
  const ui=document.getElementById('ui');
  ui.innerHTML='';
  Screens.overlay=null;
  Screens.blockers=0;
  MapScreen.close();
};
Screens.show=function(node,opts){
  opts=opts||{};
  if(!opts.keepMap) Screens.clearUI();
  const ui=document.getElementById('ui');
  ui.appendChild(node);
  Screens.current=node;
};
Screens.pushOverlay=function(node){
  const ui=document.getElementById('ui');
  ui.appendChild(node);
  Screens.overlay=node;
  lockUI();
};
Screens.popOverlay=function(){
  if(Screens.overlay){ Screens.overlay.remove(); Screens.overlay=null; unlockUI(); }
};

function startNewGame(){
  resetGame(); S.started=true; save();
  Screens.home();
  setTimeout(()=>{
    Story.comic({
      pages:[
        {title:'壹 · 塔 与 灰 烬',text:'塔里没有风。只有一百层石头，和从石缝里一点点渗出来的恶念。'},
        {title:'贰 · 七 支 队 伍',text:'一百年前，七支队伍举着火把进塔，要把恶念封在塔顶。没有一支回来。'},
        {title:'叁 · 最 后 一 个 执 刀 人',text:'你是第七队最后一个执刀的人。你只记得一句话——恶可封，不可杀；善可封，不可忘。'},
        {title:'肆 · 塔 底 的 灯',text:'塔底的灯还亮着。有人在上头等你。'}
      ],
      onDone:()=>{ Screens.map(); }
    });
  },420);
}

/* ---------- 标题 ---------- */
Screens.title=function(){
  Screens.clearUI();
  const wrap=el('div','screen show');
  wrap.innerHTML=
    '<div class="title-wrap">'+
      '<div class="bgimg" style="background-image:url(art/title.jpg)"></div>'+
      '<div class="bgdimmer"></div>'+
      '<canvas id="titleFx" width="1080" height="1920" style="position:absolute;inset:0;pointer-events:none"></canvas>'+
      '<div class="title-badge">重 制 版 · 一 百 层</div>'+
      '<div class="logo-box">'+
        '<div class="logo-kicker">MOTA · TOWER OF A HUNDRED FLOORS</div>'+
        '<div class="logo-main gold-text">千层魔塔</div>'+
        '<div class="logo-main gold-text" style="font-size:74px;letter-spacing:.34em;margin-top:10px">恶念之塔</div>'+
        '<div class="logo-line"></div>'+
        '<div class="logo-sub">恶 可 封 · 不 可 杀</div>'+
      '</div>'+
      '<div class="title-menu">'+
        '<button class="btn gold" data-act="new"><span>新 的 征 程</span><span class="sub">从塔底第一层开始</span></button>'+
        '<button class="btn" data-act="continue"><span>继 续 旅 程</span><span class="sub" id="contSub">尚无存档</span></button>'+
        '<button class="btn ghost" data-act="codex">传 承 图 鉴</button>'+
        '<button class="btn ghost" data-act="settings">设 置</button>'+
      '</div>'+
      '<div class="title-foot">一场关于恶念与善念的选择 · 十块石板 · 一百层高塔</div>'+
    '</div>';
  Screens.show(wrap);
  const has=!!localStorage.getItem(SAVE_KEY);
  wrap.querySelector('#contSub').textContent=has?('续上次 · 第 '+(JSON.parse(localStorage.getItem(SAVE_KEY)).floor||1)+' 层'):'尚无存档';
  wrap.querySelector('[data-act=continue]').disabled=!has;
  wrap.addEventListener('click',e=>{
    const b=e.target.closest('[data-act]'); if(!b) return;
    Audio2.start(); Audio2.click();
    const a=b.dataset.act;
    if(a==='new'){
      if(has){
        Screens.confirm({title:'重新开始',sub:'旧存档将被覆盖',body:'<div style="text-align:center;font-size:27px;line-height:1.7;color:#e8d8bd">确定从第一层重新开始吗？</div>',ok:'重新开始',cancel:'取消',onOk:startNewGame});
      }else startNewGame();
    }else if(a==='continue'){
      if(load()){ Audio2.setMuted(S.muted); Screens.home(); } else toast('存档读取失败');
    }else if(a==='codex'){
      Screens.codex('title');
    }else if(a==='settings'){ Screens.settings('title'); }
  });
  titleFx();
};
function titleFx(){
  const c=document.getElementById('titleFx'); if(!c) return;
  const ctx=c.getContext('2d');
  const ps=[];
  for(let i=0;i<46;i++) ps.push({x:Math.random()*1080,y:Math.random()*1920,v:18+Math.random()*40,s:1+Math.random()*2.4,a:Math.random()});
  let t=0;
  function loop(){
    if(!document.getElementById('titleFx')){ Screens.titleRaf=0; return; }
    t+=0.016;
    ctx.clearRect(0,0,1080,1920);
    for(const p of ps){
      p.y-=p.v*0.016; p.x+=Math.sin(t+p.a*9)*0.4;
      if(p.y<-20){ p.y=1940; p.x=Math.random()*1080; }
      const g=ctx.createRadialGradient(p.x,p.y,0,p.x,p.y,p.s*4);
      g.addColorStop(0,'rgba(255,210,140,'+(0.55+Math.sin(t*3+p.a*8)*0.25)+')');
      g.addColorStop(1,'rgba(255,120,40,0)');
      ctx.fillStyle=g;
      ctx.beginPath(); ctx.arc(p.x,p.y,p.s*4,0,7); ctx.fill();
    }
    Screens.titleRaf=requestAnimationFrame(loop);
  }
  Screens.titleRaf=requestAnimationFrame(loop);
}

/* ---------- 主页 ---------- */
Screens.home=function(){
  Screens.clearUI();
  const st=playerStats();
  const wrap=el('div','screen show');
  const set=equipSetCounts().sort((a,b)=>b.count-a.count)[0];
  wrap.innerHTML=
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);background-position:center 30%"></div>'+
    '<div class="bgdimmer"></div>'+
    '<div class="home-head"><h2 class="gold-text">千 层 魔 塔</h2><div class="sub">第 '+S.floor+' 层 · '+themeName(S.floor)+'</div></div>'+
    '<div class="panel hero-card">'+
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
      '<div class="hero-row">'+
        '<div class="hero-orb"><canvas id="heroMini" width="300" height="300"></canvas></div>'+
        '<div class="hero-meta">'+
          '<div class="hero-name">笙 <span style="font-size:22px;color:#b69c78;letter-spacing:.2em">· 第七队最后的执刀人</span></div>'+
          '<div class="hero-power">战力 '+fmt(power())+(set&&set.count>=2?' · 套装「'+set.name+'」'+set.count+'件':'')+'</div>'+
          '<div style="font-size:21px;color:#8a7356;margin-top:6px;letter-spacing:.1em">"能封住的东西，只有你愿意放下的东西。"</div>'+
        '</div>'+
      '</div>'+
      '<div class="stat-grid">'+
        statCell('生命',fmt(st.hpMax))+statCell('攻击',fmt(st.atkMin)+'~'+fmt(st.atkMax))+
        statCell('防御',fmt(st.defMin)+'~'+fmt(st.defMax))+statCell('攻速',st.spd+' / 暴击 '+st.crit+'%')+
        statCell('金币',fmt(S.gold))+statCell('钻石',String(S.diamond))+
      '</div>'+
    '</div>'+
    '<div class="progress-line"><span>登塔进度</span><span class="progress-bar"><i style="width:'+clamp(S.maxFloor,0,100)+'%"></i></span><span style="color:#f0c478">'+S.maxFloor+' / 100</span></div>'+
    '<div style="position:absolute;left:60px;right:60px;top:874px;display:flex;justify-content:space-between;font-size:21px;color:#b69c78;letter-spacing:.06em;background:rgba(8,5,4,.72);border:1px solid rgba(206,154,80,.22);border-radius:11px;padding:10px 18px">'+
      '<span>石板 '+countTablets()+' / 10</span><span>遗物 '+countRelics()+' / 8</span><span>抉择 '+(S.votes||[]).length+'</span><span>'+(S.clearedGame?'已登顶':'未登顶')+'</span>'+
    '</div>'+
    '<div class="home-menu">'+
      '<button class="btn gold wide" data-act="map"><span>进 入 高 塔</span><span class="sub">'+(S.floor>=100?'塔顶 · 决战之地':floorName(S.floor))+'</span></button>'+
      '<button class="btn" data-act="bag">行 囊</button>'+
      '<button class="btn" data-act="shop">商 店</button>'+
      '<button class="btn" data-act="floors">楼层传送</button>'+
      '<button class="btn" data-act="talents">天 赋</button>'+
      '<button class="btn" data-act="codex">传承图鉴</button>'+
      '<button class="btn ghost" data-act="settings">设 置</button>'+
      '<button class="btn ghost" data-act="title">返回标题</button>'+
    '</div>';
  Screens.show(wrap);
  const mini=wrap.querySelector('#heroMini').getContext('2d');
  Art.drawHero(mini,150,196,240,0,'down',{});
  wrap.addEventListener('click',e=>{
    const b=e.target.closest('[data-act]'); if(!b) return;
    Audio2.click();
    const a=b.dataset.act;
    if(a==='map') Screens.map();
    else if(a==='bag') Screens.bag(true);
    else if(a==='shop') Screens.shop(true);
    else if(a==='floors') Screens.floorSelect(true);
    else if(a==='talents') Screens.talents(true);
    else if(a==='codex') Screens.codex(true);
    else if(a==='settings') Screens.settings(true);
    else if(a==='title'){ save(); Screens.title(); }
  });
};
function statCell(k,v){ return '<div class="stat-cell"><span class="k">'+k+'</span><span class="v">'+v+'</span></div>'; }
Screens.map=function(){
  Screens.clearUI();
  MapScreen.open({silent:false});
};

/* ---------- 通用覆盖层 ---------- */
function sheet(title,sub,bodyHTML,opts){
  opts=opts||{};
  const wrap=el('div','screen show');
  wrap.style.background='rgba(6,4,3,.92)';
  wrap.innerHTML=
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);opacity:.16"></div>'+
    '<div class="bgdimmer" style="background:linear-gradient(180deg,rgba(5,3,2,.92),rgba(5,3,2,.8))"></div>'+
    '<div style="position:absolute;inset:0;display:flex;flex-direction:column;padding:70px 44px 44px">'+
      '<div style="display:flex;align-items:flex-end;justify-content:space-between;margin-bottom:26px">'+
        '<div><div style="font-size:56px;letter-spacing:.2em" class="gold-text">'+title+'</div><div style="font-size:21px;color:#8a7356;letter-spacing:.24em;margin-top:8px">'+(sub||'')+'</div></div>'+
        '<button class="iconbtn" data-close>✕</button>'+
      '</div>'+
      (opts.top||'')+
      '<div class="'+((opts.top)?'':'')+'" id="sheetBody" style="flex:1;min-height:0;display:flex;flex-direction:column;margin-top:8px">'+bodyHTML+'</div>'+
      (opts.foot||'')+
    '</div>';
  Screens.pushOverlay(wrap);
  wrap.querySelector('[data-close]').onclick=()=>{ Audio2.click(); close(); };
  function close(){
    Screens.popOverlay();
    if(opts.parent==='home') Screens.home();
    else if(opts.parent==='title') Screens.title();
    else if(MapScreen.running) updateHUD();
  }
  wrap._close=close;
  return wrap;
}

/* ---------- 行囊 ---------- */
Screens.bag=function(fromHome){
  const tabs=[['equip','装备'],['potion','药水'],['key','钥匙'],['chest','宝箱'],['relic','遗物'],['tablet','石板']];
  let tab='equip';
  let bagSort='power';
  const st=playerStats();
  const wrap=sheet('行 囊','背 包 与 装 备 · 战 力 '+fmt(power())+'',
    '<div class="panel" style="padding:22px;margin-bottom:18px">'+
      '<div class="equip-slots" id="slots"></div>'+
      '<div style="display:flex;justify-content:space-between;font-size:21px;color:#8a7356;margin-top:14px">'+
        '<span>套装：'+(equipSetCounts().map(s=>s.name+' '+s.count+'件').join(' · ')||'无')+'</span>'+
        '<span>'+countTablets()+'/10 石板 · '+countRelics()+'/8 遗物</span>'+
      '</div>'+
    '</div>'+
    '<div class="tabbar" id="bagTabs"></div>'+
    '<div class="shop-frow" id="bagSort" style="margin:14px 0 0"></div>'+
    '<div style="display:flex;justify-content:space-between;align-items:center;margin:16px 0 12px">'+
      '<div style="font-size:21px;color:#8a7356" id="bagCount"></div>'+
      '<div style="display:flex;gap:10px">'+
        '<button class="btn sm ghost" id="equipBest">一键装备</button>'+
        '<button class="btn sm ghost" id="drinkAll">一键喝药</button>'+
        '<button class="btn sm ghost" id="openAll">一键开箱</button>'+
        '<button class="btn sm ghost" id="sellLow">卖白绿</button>'+
      '</div>'+
    '</div>'+
    '<div class="list" id="bagList" style="flex:1"></div>',
    {parent:fromHome?'home':''});
  const slotBox=wrap.querySelector('#slots');
  const list=wrap.querySelector('#bagList');
  const tabBar=wrap.querySelector('#bagTabs');
  const bagSub=wrap.querySelector('.gold-text')?wrap.querySelector('.gold-text').nextElementSibling:null;
  function refreshPower(){ if(bagSub) bagSub.textContent='背 包 与 装 备 · 战 力 '+fmt(power()); }
  tabBar.innerHTML=tabs.map(t=>'<div class="tab'+(t[0]===tab?' on':'')+'" data-tab="'+t[0]+'">'+t[1]+'</div>').join('');
  tabBar.onclick=e=>{
    const t=e.target.closest('[data-tab]'); if(!t) return;
    tab=t.dataset.tab; Audio2.click();
    tabBar.querySelectorAll('.tab').forEach(x=>x.classList.toggle('on',x.dataset.tab===tab));
    renderList();
  };
  function renderSlots(){
    slotBox.innerHTML='';
    SLOTS.forEach(slot=>{
      const it=S.equipped[slot];
      const d=el('div','slot'+(it?'':' empty'));
      d.innerHTML='<div class="sl">'+SLOT_NAME[slot]+'</div>';
      if(it){
        const tpl=eqTpl(it.tplId);
        d.appendChild(iconEl('equip',{type:tpl.type,rarity:tpl.rarity},64));
        const nm=el('div','sn',tpl.name);
        nm.style.color=RARITY[tpl.rarity].color;
        d.appendChild(nm);
        d.onclick=()=>openEquip(it,'eq');
      }else{
        d.innerHTML='<div class="sl">'+SLOT_NAME[slot]+'</div><div style="font-size:34px;color:rgba(200,160,100,.25);margin-top:2px">＋</div>';
        d.appendChild(el('div','sn','未装备'));
        d.onclick=()=>toast('该部位尚未装备');
      }
      slotBox.appendChild(d);
    });
    refreshPower();
  }
  function renderBagSort(){
    const box=wrap.querySelector('#bagSort');
    box.innerHTML='';
    if(tab!=='equip') return;
    const label=el('span','shop-flabel','排序');
    box.appendChild(label);
    [['power','战力'],['rarity','品质'],['type','部位'],['name','名称']].forEach(([v,t])=>{
      const b=el('div','tab'+(bagSort===v?' on':''),t);
      b.onclick=()=>{ bagSort=v; Audio2.click(); renderBagSort(); renderList(); };
      box.appendChild(b);
    });
  }
  function renderList(){
    renderBagSort();
    const items=[];
    S.bag.forEach((b,i)=>{ if(b.kind===tab) items.push({b,i}); });
    if(tab==='key'){
      list.innerHTML='';
      DB.keys.items.forEach(k=>{
        const n=countKey(k.id);
        list.appendChild(rowFor({kind:'key',id:k.id,count:n},-1,k));
      });
      wrap.querySelector('#bagCount').textContent='钥匙用于进入对应颜色的洞窟';
      return;
    }
    if(tab==='relic'||tab==='tablet'){
      list.innerHTML='';
      const defs = tab==='relic'?DB.story.relics:DB.story.tablets;
      defs.forEach((def,i)=>{
        const owned=S.bag.find(b=>b.kind===tab&&b.id===(def.idx!=null?def.idx:i));
        const d=el('div','item-card');
        const ic=owned?iconEl(tab,{},64):iconEl('bag',{},64);
        ic.style.filter=owned?'':'grayscale(1) brightness(.5)';
        d.appendChild(ic);
        const tx=el('div','item-tx');
        tx.innerHTML='<div class="item-nm '+(owned?'r4':'')+'" style="'+(owned?'':'color:#6a5a46')+'">'+(owned?def.name:'？？？')+'</div>'+
          '<div class="item-sub">'+(owned?(def.story||'').slice(0,28)+'…':'尚未寻得')+'</div>';
        d.appendChild(tx);
        if(owned) d.onclick=()=>{ Story.plaque({name:def.name,kind:tab,idx:def.idx,lines:tab==='relic'?[def.story]:def.lines}); };
        list.appendChild(d);
      });
      wrap.querySelector('#bagCount').textContent=tab==='relic'?'遗物：'+countRelics()+' / 8':'石板：'+countTablets()+' / 10';
      return;
    }
    list.innerHTML='';
    items.sort((a,b)=>{
      if(tab==='equip'){
        const ta=eqTpl(a.b.tplId),tb=eqTpl(b.b.tplId);
        if(bagSort==='power') return itemPower(b.b)-itemPower(a.b);
        if(bagSort==='type') return ta.type.localeCompare(tb.type)||tb.rarity-ta.rarity;
        if(bagSort==='name') return ta.name.localeCompare(tb.name,'zh');
        return tb.rarity-ta.rarity || ta.type.localeCompare(tb.type);
      }
      return (a.b.id||0)-(b.b.id||0);
    });
    if(!items.length){
      list.innerHTML='<div style="text-align:center;color:#6a5a46;font-size:24px;padding:60px 0">空空如也</div>';
    }
    items.forEach(({b,i})=>list.appendChild(rowFor(b,i)));
    const cnt=items.reduce((a,b)=>a+b.b.count,0);
    wrap.querySelector('#bagCount').textContent='共 '+cnt+' 件 · 背包 '+S.bag.length+' 格';
  }
  function rowFor(b,i,keyDef){
    const d=el('div','item-card');
    let ic,title,sub,pill;
    if(b.kind==='equip'){
      const tpl=eqTpl(b.tplId);
      ic=iconEl('equip',{type:tpl.type,rarity:tpl.rarity},64);
      const enh=b.enh?(' <span style="color:#8ee67e">+'+b.enh+'</span>'):'';
      title='<span class="'+RARITY[tpl.rarity].cls+'">'+tpl.name+'</span>'+enh;
      // 与已装备的对比（战力差）
      const cur=S.equipped[tpl.type];
      const diff=itemPower(b)-(cur?itemPower(cur):0);
      const cmpTxt=cur?(diff>0?'<span style="color:#8ed178"> ▲'+fmt(diff)+'</span>':diff<0?'<span style="color:#ef5f42"> ▼'+fmt(-diff)+'</span>':'<span style="color:#8a7356"> ±0</span>'):'<span style="color:#8ed178"> 可装备</span>';
      sub=(SLOT_NAME[tpl.type]||'')+' · '+statsLine(itemStats(b),true)+cmpTxt;
      pill=b.count>1?'×'+b.count:'';
      d.onclick=()=>openEquip(b,'bag',i);
    }else if(b.kind==='potion'){
      const p=potionDef(b.id||0);
      ic=iconEl('potion',{id:b.id||0,color:['#e8ecf2','#5fe07a','#4aa8ff','#b46cff','#ff9b45','#ff6ad5'][b.id||0]},64);
      title=p.name; sub='恢复 '+fmt(p.heal)+' 生命'; pill='×'+b.count;
      d.onclick=()=>{ const r=usePotionAt(i); if(r){ toast('恢复 '+fmt(r.healed)+' 生命'); Audio2.heal(); } renderList(); renderSlots(); };
    }else if(b.kind==='key'){
      ic=iconEl('key',{id:b.id,color:b.color},64);
      title=keyLabel(b.id); sub='洞窟钥匙'; pill='×'+b.count;
      d.onclick=()=>toast('走到洞窟门口即可使用');
    }else if(b.kind==='chest'){
      ic=iconEl('chest',{},64);
      title='宝箱 Lv'+b.id; sub='双击/点击开启'; pill='×'+b.count;
      d.onclick=()=>{
        const lv=clamp(b.id||1,1,99);
        removeOneAt(i);
        const r=openChestRaw(lv);
        const lines=[];
        if(r.gold) lines.push('金币 +'+fmt(r.gold));
        if(r.diamond) lines.push('钻石 +'+r.diamond);
        r.potions.forEach(p=>lines.push(potionDef(p.id).name+' ×'+p.count));
        r.keys.forEach(k=>lines.push(keyLabel(k.id)+' ×'+k.count));
        r.equips.forEach(id=>lines.push('装备「'+eqTpl(id).name+'」'));
        toast('开启宝箱 Lv'+b.id);
        Audio2.coin();
        Screens.modal({title:'宝箱开启',sub:'Lv'+b.id,body:'<div style="font-size:26px;line-height:1.9;text-align:center;color:#e8d8bd">'+(lines.join('<br>')||'只有灰尘…')+'</div>',buttons:[{label:'收下'}]});
        renderList(); renderSlots();
      };
    }else if(b.kind==='scroll'){
      ic=iconEl('scroll',{},64);
      title=scrollName(b.id); sub='副本凭证'; pill='×'+b.count;
      d.onclick=()=>toast('去第 '+INST_DUNGEONS[(b.id||1)-1].floor+' 层使用');
    }else{
      ic=iconEl('bag',{},64); title='物品'; sub='';
    }
    d.appendChild(ic);
    const tx=el('div','item-tx','<div class="item-nm">'+title+'</div><div class="item-sub">'+sub+'</div>');
    d.appendChild(tx);
    if(pill) d.appendChild(el('div','item-cnt',pill));
    return d;
  }
  function openEquip(it,from,i){
    const tpl=eqTpl(it.tplId);
    const cur=from==='bag'?S.equipped[tpl.type]:null;
    const sIt=itemStats(it);
    const sCur=cur?itemStats(cur):null;
    const enh=it.enh||0;
    const cmp=(a,b)=>{
      const d=(a||0)-(b||0);
      return d===0?'<span style="color:#8a7356">±0</span>':d>0?'<span style="color:#8ed178">+'+fmt(d)+'</span>':'<span style="color:#ef5f42">'+fmt(d)+'</span>';
    };
    const rows=[
      ['生命',sIt.hp,sCur?sCur.hp:0],
      ['攻击',((sIt.atkMin+sIt.atkMax)/2),sCur?((sCur.atkMin+sCur.atkMax)/2):0],
      ['防御',((sIt.defMin+sIt.defMax)/2),sCur?((sCur.defMin+sCur.defMax)/2):0],
      ['攻速',sIt.spd,sCur?sCur.spd:0],
      ['暴击',sIt.crit,sCur?sCur.crit:0],
      ['幸运',sIt.luk,sCur?sCur.luk:0]
    ];
    const body='<div style="text-align:center;margin-bottom:16px"><span class="'+RARITY[tpl.rarity].cls+'" style="font-size:34px">'+tpl.name+'</span>'+(enh?'<span style="color:#8ee67e;font-size:32px"> +'+enh+'</span>':'')+
      '<div style="color:#8a7356;font-size:22px;margin-top:6px">'+SLOT_NAME[tpl.type]+' · '+rarityName(tpl.rarity)+' · '+tpl.setName+'套装</div>'+
      (cur?'<div style="color:#8a7356;font-size:21px;margin-top:4px">对比已装备「'+eqTpl(cur.tplId).name+'」'+(cur.enh?' +'+cur.enh:'')+'</div>':'')+
      '</div>'+
      '<div style="background:rgba(0,0,0,.3);border:1px solid rgba(200,150,80,.2);border-radius:12px;padding:16px 20px;font-size:24px;line-height:1.9">'+
        rows.map(r=>'<div style="display:flex;justify-content:space-between"><span style="color:#b69c78">'+r[0]+'</span><span>'+fmt(r[1])+' '+cmp(r[1],r[2])+'</span></div>').join('')+
        '<div style="margin-top:10px;font-size:21px;color:#c8a86a">'+setBonusText(tpl.setName?equipSetCounts().find(s=>s.name===tpl.setName)?.count||0:0,tpl.skill)+'</div>'+
        '<div style="margin-top:6px;font-size:21px;color:#8a7356">套装：'+tpl.setName+' · 大招「'+(tpl.skill||'—')+'」</div>'+
        '<div style="margin-top:6px;font-size:21px;color:#8ee67e">强化 +'+enh+' / +10 · 每级该件属性 +4%</div>'+
      '</div>';
    const buttons=[];
    if(from==='bag'){
      buttons.push({label:'装 备',cls:'gold',fn:()=>{ const idx=S.bag.indexOf(it); if(idx>=0){ equipFromBag(idx); toast('已装备 '+tpl.name); Audio2.coin(); renderList(); renderSlots(); renderBagSort(); } }});
      buttons.push({label:'出 售 '+fmt(sellPrice(it.tplId))+(tpl.useDiamond?'钻':'金'),cls:'ghost',fn:()=>{ const idx=S.bag.indexOf(it); if(idx>=0){ const r=sellStack(idx); if(r){ toast('售出，获得 '+fmt(r.gold||0)+' 金 '+(r.diamond?fmt(r.diamond)+' 钻':'')); Audio2.coin(); renderList(); } } }});
    }else{
      buttons.push({label:'卸 下',cls:'ghost',fn:()=>{ unequip(tpl.type); renderSlots(); renderList(); toast('已卸下'); }});
    }
    if(enh<10){
      const cost=enhCost(it), dia=tpl.useDiamond?Math.max(1,Math.round(cost/260)):0;
      buttons.push({label:'强 化 +'+(enh+1)+' · '+(dia?dia+' 钻':fmt(cost)+' 金'),cls:'ghost',fn:()=>{
        const r=enhanceItem(it);
        if(!r.ok){ toast(r.msg); return false; }
        toast('强化成功 · +'+r.lv); Audio2.magic();
        setTimeout(()=>{ openEquip(it,from); },80);
      }});
    }else{
      buttons.push({label:'已 +10',cls:'ghost',fn:()=>{ toast('已达强化上限'); return false; }});
    }
    Screens.modal({title:'装备详情',sub:'',body,icon:{kind:'equip',meta:{type:tpl.type,rarity:tpl.rarity}},buttons});
    renderSlots();
  }
  wrap.querySelector('#equipBest').onclick=()=>{
    let changed=0;
    for(let pass=0;pass<3;pass++){
      for(const slot of SLOTS){
        let bestIdx=-1,bestPow=-1;
        S.bag.forEach((b,i)=>{
          if(b.kind!=='equip'||!b.stats) return;
          const tpl=eqTpl(b.tplId);
          if(tpl.type!==slot) return;
          const p=equipPower(b.stats);
          if(p>bestPow){ bestPow=p; bestIdx=i; }
        });
        if(bestIdx<0) continue;
        const cur=S.equipped[slot];
        const curPow=cur?equipPower(cur.stats):-1;
        if(bestPow>curPow){ equipFromBag(bestIdx); changed++; }
      }
    }
    toast(changed?('已更换 '+changed+' 件装备'):'当前已是最强配置');
    Audio2.coin();
    renderSlots(); renderList();
  };
  wrap.querySelector('#drinkAll').onclick=()=>{
    const r=useAllPotions();
    toast(r?('恢复 '+fmt(r.total)+' 生命'):'不需要喝药');
    if(r) Audio2.heal();
    renderList(); renderSlots();
  };
  wrap.querySelector('#openAll').onclick=()=>{
    const r=openAllChests();
    if(!r.count){ toast('没有宝箱'); return; }
    Audio2.coin();
    Screens.modal({title:'开启 '+r.count+' 个宝箱',sub:'',body:'<div style="font-size:25px;line-height:1.9;color:#e8d8bd;text-align:center">'+
      '金币 +'+fmt(r.gold)+(r.diamond?'<br>钻石 +'+fmt(r.diamond):'')+(r.lines.length?'<br>'+r.lines.join('<br>'):'')+'</div>',buttons:[{label:'收下'}]});
    renderList(); renderSlots();
  };
  wrap.querySelector('#sellLow').onclick=()=>{
    Screens.confirm({title:'批量出售',sub:'白色 / 绿色装备',body:'<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">出售背包中所有普通与优秀品质的装备。</div>',ok:'出售',cancel:'取消',onOk:()=>{
      const r=sellEquipsByRarity([0,1]);
      toast(r.count?('售出 '+r.count+' 件，获得 '+fmt(r.gold)+' 金'):'没有可出售的装备');
      Audio2.coin(); renderList(); renderSlots();
    }});
  };
  renderSlots(); renderList();
};

/* ---------- 商店 ---------- */
Screens.shop=function(fromHome){
  let tab='equip';
  let rarityFilter=-1;
  let typeFilter='all';
  let keyword='';
  let sortMode='rarity';
  let page=0;
  const PAGE=18;
  const wrap=sheet('商 店','塔 中 商 人 · 只 认 金 币 与 钻 石',
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex:0 0 auto">'+
      '<div class="tabbar" style="flex:1" id="shopTabs">'+
        '<div class="tab on" data-tab="equip">装备</div><div class="tab" data-tab="potion">药水</div>'+
        '<div class="tab" data-tab="key">钥匙</div><div class="tab" data-tab="scroll">卷轴</div>'+
      '</div>'+
    '</div>'+
    '<div class="shop-filter-wrap" id="shopFilters"></div>'+
    '<div class="list" id="shopList" style="flex:1;min-height:0"></div>'+
    '<div class="shop-pager" id="shopPager"></div>'+
    '<div class="shop-wallet">'+
      '<span>金币 <b style="color:#f0c070" id="shopGold">'+fmt(S.gold)+'</b></span>'+
      '<span>钻石 <b style="color:#7fe8ff" id="shopDiamond">'+S.diamond+'</b></span>'+
      '<span style="color:#6a5a46">价格随品质递增 · 彩装需钻石</span>'+
    '</div>',
    {parent:fromHome?'home':''});
  const tabsEl=wrap.querySelector('#shopTabs');
  const filters=wrap.querySelector('#shopFilters');
  const list=wrap.querySelector('#shopList');
  const pager=wrap.querySelector('#shopPager');
  tabsEl.onclick=e=>{
    const t=e.target.closest('[data-tab]'); if(!t) return;
    tab=t.dataset.tab; Audio2.click(); page=0;
    tabsEl.querySelectorAll('.tab').forEach(x=>x.classList.toggle('on',x.dataset.tab===tab));
    renderFilters(); render();
  };
  function chipRow(label,items,cur,onPick,colorOf){
    const row=el('div','shop-frow');
    if(label) row.appendChild(el('span','shop-flabel',label));
    items.forEach(([val,txt])=>{
      const b=el('div','tab'+(cur===val?' on':''),txt);
      if(colorOf) b.style.color=colorOf(val,txt);
      b.onclick=()=>{ onPick(val); Audio2.click(); renderFilters(); render(); };
      row.appendChild(b);
    });
    filters.appendChild(row);
  }
  function renderFilters(){
    filters.innerHTML='';
    if(tab!=='equip') return;
    const search=el('div','shop-search');
    search.innerHTML='<span style="color:#8a7356;font-size:22px">搜</span>';
    const inp=document.createElement('input');
    inp.id='shopSearch';
    inp.placeholder='模糊搜索：名称 / 套装 / 部位';
    inp.value=keyword;
    inp.oninput=()=>{ keyword=inp.value.trim(); page=0; render(); };
    search.appendChild(inp);
    filters.appendChild(search);
    chipRow('部位',[['all','全部'],['weapon','武器'],['armor','衣服'],['helmet','帽子'],['shoe','鞋子'],['necklace','项链'],['ring','戒指']],typeFilter,v=>{typeFilter=v;page=0;});
    const rarities=[['-1','全部']].concat(RARITY.map((r,i)=>[String(i),r.name]));
    chipRow('品质',rarities.map(([v,t])=>[v,t]),String(rarityFilter),(v)=>{rarityFilter=parseInt(v,10);page=0;},(v)=>{
      const r=parseInt(v,10);
      return r<0?'#b69c78':RARITY[r].color;
    });
    chipRow('排序',[['rarity','品质'],['priceAsc','价格↑'],['priceDesc','价格↓'],['type','部位'],['name','名称']],sortMode,(v)=>{sortMode=v;page=0;});
  }
  function priceVal(tpl){ return tpl.useDiamond? tpl.price*10000 : tpl.price; }
  function sortEquips(arr){
    const typeOrder={weapon:0,armor:1,helmet:2,shoe:3,necklace:4,ring:5};
    const cmp={
      rarity:(a,b)=>b.rarity-a.rarity||(typeOrder[a.type]-typeOrder[b.type])||a.name.localeCompare(b.name),
      priceAsc:(a,b)=>priceVal(a)-priceVal(b)||b.rarity-a.rarity,
      priceDesc:(a,b)=>priceVal(b)-priceVal(a)||b.rarity-a.rarity,
      type:(a,b)=>(typeOrder[a.type]-typeOrder[b.type])||b.rarity-a.rarity||a.name.localeCompare(b.name),
      name:(a,b)=>a.name.localeCompare(b.name,'zh')
    };
    return arr.sort(cmp[sortMode]||cmp.rarity);
  }
  function priceTag(tpl){
    return tpl.useDiamond?('◆ '+tpl.price):('● '+fmt(tpl.price));
  }
  function matchEquip(tpl){
    if(typeFilter!=='all'&&tpl.type!==typeFilter) return false;
    if(rarityFilter>=0&&tpl.rarity!==rarityFilter) return false;
    if(keyword){
      const k=keyword.toLowerCase();
      const hay=(tpl.name+' '+tpl.setName+' '+SLOT_NAME[tpl.type]+' '+RARITY[tpl.rarity].name).toLowerCase();
      if(!hay.includes(k)) return false;
    }
    return true;
  }
  function rowsOf(){
    if(tab==='equip') return DB.equips.items.filter(matchEquip);
    if(tab==='potion') return DB.potions.items.slice();
    if(tab==='key') return DB.keys.items.slice();
    return INST_DUNGEONS.slice();
  }
  function renderPager(total){
    pager.innerHTML='';
    if(total<=PAGE){ return; }
    const pages=Math.ceil(total/PAGE);
    const prev=el('button','btn sm ghost','上一页');
    prev.disabled=page<=0;
    prev.onclick=()=>{ if(page>0){ page--; Audio2.click(); render(); } };
    const info=el('span','shop-pinfo','第 '+(page+1)+' / '+pages+' 页 · 共 '+total+' 件');
    const next=el('button','btn sm ghost','下一页');
    next.disabled=page>=pages-1;
    next.onclick=()=>{ if(page<pages-1){ page++; Audio2.click(); render(); } };
    pager.appendChild(prev); pager.appendChild(info); pager.appendChild(next);
  }
  function render(){
    list.innerHTML='';
    const all=rowsOf();
    const total=all.length;
    if(tab==='equip') sortEquips(all);
    const pages=Math.max(1,Math.ceil(total/PAGE));
    if(page>=pages) page=pages-1;
    if(page<0) page=0;
    const slice=all.slice(page*PAGE,page*PAGE+PAGE);
    if(!total){
      list.innerHTML='<div style="text-align:center;color:#6a5a46;font-size:24px;padding:70px 0">没有符合条件的商品</div>';
    }
    if(tab==='equip'){
      slice.forEach(tpl=>{
        const d=el('div','shoprow');
        d.appendChild(iconEl('equip',{type:tpl.type,rarity:tpl.rarity},64));
        const tx=el('div','item-tx');
        tx.innerHTML='<div class="item-nm"><span class="'+RARITY[tpl.rarity].cls+'">'+tpl.name+'</span></div>'+
          '<div class="item-sub">'+statsLine({hp:tpl.hp.max,atkMin:tpl.atk.min,atkMax:tpl.atk.max,defMin:tpl.def.min,defMax:tpl.def.max,spd:tpl.spd.max,crit:tpl.crit.max,luk:tpl.luk.max},true)+' · '+tpl.setName+'套</div>';
        d.appendChild(tx);
        const buy=el('div','buy','<div class="price">'+priceTag(tpl)+'</div>');
        buy.onclick=()=>{
          if(tpl.useDiamond){
            if(!spend(0,tpl.price)){ toast('钻石不足'); return; }
          }else if(!spend(tpl.price,0)){ toast('金币不足'); return; }
          addEquip(tpl.id); toast('购得 '+tpl.name); Audio2.coin(); renderWallet();
        };
        d.appendChild(buy);
        list.appendChild(d);
      });
    }else if(tab==='potion'){
      DB.potions.items.forEach(p=>{
        const d=el('div','shoprow');
        d.appendChild(iconEl('potion',{id:p.id,color:['#e8ecf2','#5fe07a','#4aa8ff','#b46cff','#ff9b45','#ff6ad5'][p.id]},64));
        const tx=el('div','item-tx','<div class="item-nm">'+p.name+'</div><div class="item-sub">恢复 '+fmt(p.heal)+' 生命 · 持有 '+countOf('potion',p.id)+'</div>');
        d.appendChild(tx);
        const buy=el('div','buy','<div class="price">● '+fmt(p.price)+'</div>');
        buy.onclick=()=>{ if(!spend(p.price,0)){ toast('金币不足'); return;} addPotion(p.id,1); toast('购得 '+p.name); Audio2.coin(); renderWallet(); render(); };
        d.appendChild(buy);
        list.appendChild(d);
      });
    }else if(tab==='key'){
      DB.keys.items.forEach(k=>{
        const id=k.id;
        const d=el('div','shoprow');
        d.appendChild(iconEl('key',{id,color:k.color},64));
        const tx=el('div','item-tx','<div class="item-nm" style="color:'+k.color+'">'+keyLabel(id)+'</div><div class="item-sub">开启 '+k.name+'之门 · 持有 '+countKey(id)+'</div>');
        d.appendChild(tx);
        const diamond=!!KEY_DIAMOND[id], price=KEY_PRICES[id];
        const buy=el('div','buy','<div class="price">'+(diamond?'◆ ':'● ')+fmt(price)+'</div>');
        buy.onclick=()=>{
          if(diamond){ if(!spend(0,price)){ toast('钻石不足'); return; } }
          else if(!spend(price,0)){ toast('金币不足'); return; }
          addKey(id,1); toast('购得 '+keyLabel(id)); Audio2.coin(); render(); renderWallet();
        };
        d.appendChild(buy);
        list.appendChild(d);
      });
    }else{
      INST_DUNGEONS.forEach((d0,i)=>{
        const d=el('div','shoprow');
        d.appendChild(iconEl('scroll',{},64));
        const tx=el('div','item-tx','<div class="item-nm">'+d0.name+'卷轴</div><div class="item-sub">第 '+d0.floor+' 层使用 · '+d0.desc+'</div>');
        d.appendChild(tx);
        const buy=el('div','buy','<div class="price">'+(d0.diamond?'◆ ':'● ')+fmt(d0.price)+'</div>');
        buy.onclick=()=>{
          if(d0.diamond){ if(!spend(0,d0.price)){ toast('钻石不足'); return; } }
          else if(!spend(d0.price,0)){ toast('金币不足'); return; }
          addScroll(i+1,1); toast('购得 '+d0.name+'卷轴'); Audio2.coin(); render(); renderWallet();
        };
        d.appendChild(buy);
        list.appendChild(d);
      });
    }
    renderPager(total);
  }
  function renderWallet(){
    const g=wrap.querySelector('#shopGold'), d=wrap.querySelector('#shopDiamond');
    if(g) g.textContent=fmt(S.gold);
    if(d) d.textContent=S.diamond;
  }
  renderFilters(); render();
};

/* ---------- 天赋（轻量成长线） ---------- */
Screens.talents=function(fromHome){
  const wrap=sheet('天 赋','金 币 换 来 的 那 一 点 长 进', '<div id="talBox" style="flex:1"></div>',{parent:fromHome?'home':''});
  const box=wrap.querySelector('#talBox');
  function render(){
    const st=playerStats();
    box.innerHTML=
      '<div class="panel" style="padding:20px 24px;margin-bottom:18px;font-size:23px;color:#b69c78;display:flex;justify-content:space-between">'+
        '<span>当前战力 <b style="color:#f0c478">'+fmt(power())+'</b></span>'+
        '<span>金币 <b style="color:#f0c478" id="talGold">'+fmt(S.gold)+'</b></span>'+
      '</div>'+
      '<div style="display:flex;flex-direction:column;gap:16px">'+
      Object.keys(TALENT_DEF).map(k=>{
        const d=TALENT_DEF[k];
        const lv=S.talents[k]||0;
        const cost=talentCost(k);
        const dots=Array.from({length:d.max},(_,i)=>'<i class="'+(i<lv?'on':'')+'"></i>').join('');
        const val=k==='hp'?fmt(st.hpMax):(k==='atk'?fmt(st.atkMin)+'~'+fmt(st.atkMax):fmt(st.defMin)+'~'+fmt(st.defMax));
        return '<div class="panel tal-row" style="padding:20px 24px">'+
          '<div style="display:flex;justify-content:space-between;align-items:baseline">'+
            '<div style="font-size:30px;color:'+d.color+';letter-spacing:.14em">'+d.name+' <span style="font-size:22px;color:#8a7356">Lv.'+lv+'</span></div>'+
            '<div style="font-size:22px;color:#b69c78">'+d.desc+'</div>'+
          '</div>'+
          '<div class="tal-dots">'+dots+'</div>'+
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px">'+
            '<div style="font-size:22px;color:#8a7356">当前 '+val+'</div>'+
            (cost==null?'<button class="btn sm ghost" disabled>已满级</button>':
              '<button class="btn sm gold" data-tal="'+k+'">提升 · '+fmt(cost)+' 金</button>')+
          '</div></div>';
      }).join('')+
      '</div>'+
      '<div style="margin-top:20px;font-size:21px;line-height:1.8;color:#6a5a46;text-align:center">天赋永久生效 · 装备强化在「行囊 · 装备详情」里进行（每级 +4%）</div>';
    box.querySelectorAll('[data-tal]').forEach(b=>{
      b.onclick=()=>{
        const r=buyTalent(b.dataset.tal);
        if(!r.ok){ toast(r.msg); return; }
        Audio2.magic();
        toast('天赋提升 · Lv.'+r.lv);
        render();
        updateHUD();
      };
    });
  }
  render();
};

/* ---------- 楼层传送 ---------- */
Screens.floorSelect=function(fromHome){
  const max=S.maxFloor;
  let body='<div style="font-size:22px;color:#8a7356;margin-bottom:14px">已抵达第 '+max+' 层 · 点击可传送（剧情锁仍然生效）</div><div class="grid4" id="flGrid">';
  for(let i=1;i<=100;i++){
    body+='<button class="flbtn '+(i===S.floor?'cur':'')+(i<=max?' done':'')+'" data-fl="'+i+'" '+(i>max?'disabled':'')+'>'+i+'</button>';
  }
  body+='</div>';
  const wrap=sheet('楼层传送','高 塔 内 部 的 捷 径',body,{parent:fromHome?'home':''});
  wrap.querySelector('#flGrid').onclick=e=>{
    const b=e.target.closest('[data-fl]'); if(!b||b.disabled) return;
    const n=parseInt(b.dataset.fl,10);
    Audio2.gate();
    S.floor=n; S.px=-1; S.py=-1; S.inDungeon=null; S.maxFloor=Math.max(S.maxFloor,n);
    save();
    Screens.popOverlay();
    Screens.clearUI();
    MapScreen.open({silent:false});
  };
};

/* ---------- 设置 ---------- */
Screens.settings=function(fromHome){
  const wrap=sheet('设 置','','<div style="display:flex;flex-direction:column;gap:18px">'+
    '<button class="btn" id="setSound">音效：'+(S.muted?'关闭':'开启')+'</button>'+
    '<button class="btn ghost" id="setFull">全屏模式</button>'+
    (MapScreen.running?'<button class="btn" id="setHome">回到大厅</button>':'')+
    '<button class="btn ghost" id="setHelp">操作说明</button>'+
    '<button class="btn ghost" id="setRest">篝火休整（恢复 60% 生命）</button>'+
    '<button class="btn ghost" id="setSave">立即存档</button>'+
    '<button class="btn red" id="setReset">重置游戏</button>'+
    '<button class="btn ghost" id="setTitle">返回标题</button>'+
    '</div>'+
    '<div style="margin-top:24px;font-size:21px;line-height:1.8;color:#6a5a46;text-align:center">'+'千层魔塔 · 重制版<br>关卡结构与剧情取自原作，画面、角色与特效全部重绘</div>',
    {parent:fromHome==='title'?'title':(fromHome?'home':'')});
  wrap.querySelector('#setSound').onclick=()=>{
    S.muted=Audio2.toggleMute(); save();
    wrap.querySelector('#setSound').textContent='音效：'+(S.muted?'关闭':'开启');
    Audio2.click();
  };
  wrap.querySelector('#setFull').onclick=()=>{
    Audio2.click();
    try{
      if(document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen();
    }catch(e){ toast('当前环境不支持全屏'); }
  };
  const homeBtn=wrap.querySelector('#setHome');
  if(homeBtn) homeBtn.onclick=()=>{ Audio2.click(); save(); Screens.home(); };
  wrap.querySelector('#setHelp').onclick=()=>{
    Screens.modal({title:'操作说明',sub:'',body:'<div style="font-size:25px;line-height:2;color:#e8d8bd">'+
      '· 点击地面：自动寻路前往<br>'+
      '· 点击怪物：前往并开战（红/橙色威胁会二次确认）<br>'+
      '· 点击物品：走过去拾取<br>'+
      '· 楼梯：上楼 / 下楼（有故人未对话时会拦住你）<br>'+
      '· 洞窟门：消耗对应颜色钥匙进入<br>'+
      '· 战斗为实时制，攻速越高出手越快；怒气满自动放大招<br>'+
      '· 战斗中可用药，也可停止战斗（保留当前生命）<br>'+
      '· 自动探索：自动打怪、拾取、上楼；危险或剧情处会停下</div>',buttons:[{label:'知道了'}]});
  };
  wrap.querySelector('#setRest').onclick=()=>{
    ScreenRest();
  };
  wrap.querySelector('#setSave').onclick=()=>{ save(); toast('已存档'); };
  function ScreenRest(){
    const cost=Math.floor(S.gold*0.2);
    Screens.confirm({title:'篝火休整',sub:'代价：'+fmt(cost)+' 金币',body:'<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">在塔中残存的火堆旁坐一会儿，<br>恢复 60% 生命。'+(S.hp>=playerStats().hpMax*0.95?'<br><span style="color:#8a7356">你现在的状态很好。</span>':'')+'</div>',ok:'休整',cancel:'取消',onOk:()=>{
      if(S.gold>=cost) S.gold-=cost;
      const healAmt=Math.round(playerStats().hpMax*0.6);
      S.hp=clamp(S.hp+healAmt,0,playerStats().hpMax);
      touch(); save(); toast('恢复了 '+fmt(healAmt)+' 生命'); Audio2.heal();
      if(MapScreen.running) updateHUD();
    }});
  }
  wrap.querySelector('#setReset').onclick=()=>{
    Screens.confirm({title:'重置游戏',sub:'所有进度将被清除',body:'<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">确定要抹去这趟旅程吗？<br>没有回头路。</div>',ok:'重置',cancel:'取消',onOk:()=>{
      localStorage.removeItem(SAVE_KEY);
      resetGame(); S.started=false; saveTimer=null;
      Screens.title();
    }});
  };
  wrap.querySelector('#setTitle').onclick=()=>{ save(); Screens.title(); };
};

/* ---------- 图鉴 ---------- */
Screens.codex=function(fromHome){
  load();
  const relics=DB.story.relics, tablets=DB.story.tablets;
  const body='<div style="display:flex;gap:16px;margin-bottom:16px;font-size:23px;color:#b69c78">'+
      '<span>遗物 '+countRelics()+'/8</span><span>石板 '+countTablets()+'/10</span>'+
      '<span>抉择 '+(S.votes||[]).length+'</span><span>最远 '+S.maxFloor+' 层</span>'+
    '</div>'+
    '<div class="codex-grid">'+
      relics.map(r=>{
        const owned=S.bag.some(b=>b.kind==='relic'&&b.id===r.idx);
        return '<div class="codex-card" data-relic="'+r.idx+'"><div class="t" style="'+(owned?'':'color:#6a5a46')+'">'+(owned?r.name:'？？？')+'</div><div class="s">'+(owned?(r.story||'').slice(0,34)+'…':'尚未寻得')+'</div></div>';
      }).join('')+
      tablets.map(t=>{
        const owned=S.bag.some(b=>b.kind==='tablet'&&b.id===t.idx);
        return '<div class="codex-card" data-tablet="'+t.idx+'"><div class="t" style="'+(owned?'':'color:#6a5a46')+'">'+(owned?t.name:'石板 '+(t.idx+1))+'</div><div class="s">'+(owned?(t.lines[0]||'').slice(0,34)+'…':'尚未寻得')+'</div></div>';
      }).join('')+
    '</div>';
  const wrap=sheet('传 承 图 鉴','前 人 留 下 的 痕 迹',body,{parent:fromHome==='title'?'title':(fromHome?'home':'')});
  wrap.querySelector('.mbody, #sheetBody').addEventListener('click',e=>{
    const c=e.target.closest('[data-relic],[data-tablet]'); if(!c) return;
    const ri=c.dataset.relic, ti=c.dataset.tablet;
    if(ri!=null){
      const r=relics.find(x=>x.idx===parseInt(ri,10));
      const owned=S.bag.some(b=>b.kind==='relic'&&b.id===r.idx);
      if(!owned){ toast('尚未寻得此遗物'); return; }
      Story.plaque({name:r.name,kind:'relic',idx:r.idx,lines:[r.story]});
    }else{
      const t=tablets.find(x=>x.idx===parseInt(ti,10));
      const owned=S.bag.some(b=>b.kind==='tablet'&&b.id===t.idx);
      if(!owned){ toast('尚未寻得此石板'); return; }
      Story.plaque({name:t.name,kind:'tablet',idx:t.idx,lines:t.lines});
    }
  });
};

/* ---------- 结算 ---------- */
Screens.reward=function(opt){
  const mask=el('div','modal-mask');
  const items=opt.items||[];
  mask.innerHTML='<div class="panel modal" style="width:840px">'+
    '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
    '<div class="victory-title gold-text" style="font-size:'+(opt.title.length>5?'52px':'64px')+'">'+opt.title+'</div>'+
    '<div class="victory-sub">'+(opt.sub||'')+'</div>'+
    '<div class="mbody">'+
      '<div class="reward-list" id="rwList"></div>'+
      '<div style="margin-top:22px;font-size:23px;line-height:1.8;color:#b69c78;text-align:center" id="rwLines"></div>'+
    '</div>'+
    '<div class="mfoot"><button class="btn gold" id="rwOk">'+(opt.confirmText||'继续')+'</button></div>'+
  '</div>';
  document.getElementById('ui').appendChild(mask);
  lockUI();
  const list=mask.querySelector('#rwList');
  items.forEach(it=>{
    const d=el('div','reward-line');
    let ic,label='',qty='';
    if(it.kind==='gold'){ ic=iconEl('gold',{},44); label='金币'; qty=(it.count<0?fmt(it.count):'+'+fmt(it.count)); }
    else if(it.kind==='diamond'){ ic=iconEl('diamond',{},44); label='钻石'; qty='+'+fmt(it.count); }
    else if(it.kind==='equip'){ const t=eqTpl(it.tplId); ic=iconEl('equip',{type:t.type,rarity:t.rarity},44); label='<span class="'+RARITY[t.rarity].cls+'">'+t.name+'</span>'; qty='×1'; }
    else if(it.kind==='potion'){ const p=potionDef(it.itemId); ic=iconEl('potion',{id:it.itemId,color:['#e8ecf2','#5fe07a','#4aa8ff','#b46cff','#ff9b45','#ff6ad5'][it.itemId]},44); label=p.name; qty='×'+it.count; }
    else if(it.kind==='chest'){ ic=iconEl('chest',{},44); label='宝箱 Lv'+it.itemId; qty='×'+it.count; }
    else{ ic=iconEl('bag',{},44); label='物品'; qty=''; }
    d.appendChild(ic); d.insertAdjacentHTML('beforeend','<span>'+label+'</span><span class="qty">'+qty+'</span>');
    list.appendChild(d);
  });
  if(!items.length) list.innerHTML='<div style="text-align:center;color:#8a7356;font-size:24px;padding:18px">没有掉落</div>';
  mask.querySelector('#rwLines').innerHTML=(opt.lines||[]).map(l=>'<div>'+l+'</div>').join('');
  mask.querySelector('#rwOk').onclick=()=>{
    Audio2.click();
    mask.remove(); unlockUI();
    if(opt.onClose) opt.onClose();
  };
  if(opt.autoClose){
    setTimeout(()=>{ if(document.body.contains(mask)) mask.querySelector('#rwOk').click(); },1200);
  }
};

/* ---------- 确认 / 通用弹窗 ---------- */
Screens.confirm=function(opt){
  const mask=el('div','modal-mask');
  mask.innerHTML='<div class="panel modal" style="width:780px">'+
    '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
    '<h3>'+opt.title+'</h3><div class="msub">'+(opt.sub||'')+'</div>'+
    '<div class="mbody" style="font-size:26px;line-height:1.8;color:#e8d8bd">'+(opt.body||'')+'</div>'+
    '<div class="mfoot"><button class="btn ghost" id="cfNo">'+(opt.cancel||'取消')+'</button><button class="btn gold" id="cfYes">'+(opt.ok||'确定')+'</button></div>'+
  '</div>';
  document.getElementById('ui').appendChild(mask);
  lockUI();
  const close=()=>{ mask.remove(); unlockUI(); };
  mask.querySelector('#cfNo').onclick=()=>{ Audio2.click(); close(); };
  mask.querySelector('#cfYes').onclick=()=>{ Audio2.click(); close(); if(opt.onOk) opt.onOk(); };
};
Screens.modal=function(opt){
  const mask=el('div','modal-mask');
  const iconHTML=opt.icon?'<div style="display:flex;justify-content:center;margin-bottom:14px" id="mdIc"></div>':'';
  mask.innerHTML='<div class="panel modal" style="width:820px">'+
    '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
    '<h3>'+opt.title+'</h3><div class="msub">'+(opt.sub||'')+'</div>'+
    iconHTML+
    '<div class="mbody">'+(opt.body||'')+'</div>'+
    '<div class="mfoot" id="mdFoot"></div>'+
  '</div>';
  document.getElementById('ui').appendChild(mask);
  lockUI();
  if(opt.icon){
    const ic=iconEl(opt.icon.kind,opt.icon.meta,110);
    mask.querySelector('#mdIc').appendChild(ic);
  }
  const foot=mask.querySelector('#mdFoot');
  const close=()=>{ mask.remove(); unlockUI(); };
  (opt.buttons||[{label:'关闭'}]).forEach(b=>{
    const btn=el('button','btn '+(b.cls||'ghost'),b.label);
    btn.onclick=()=>{
      Audio2.click();
      if(b.fn){ const r=b.fn(); if(r===false) return; }
      close();
    };
    foot.appendChild(btn);
  });
  return mask;
};

/* ---------- 结局 ---------- */
Screens.ending=function(){
  const v=storyVerdict();
  const texts={
    A:{t:'封 存',p:[
      '你把刀收进鞘里，十块石板一块块贴回锁上。锁纹合拢的瞬间，塔身轻轻一颤。',
      '恶念散了，善念也重新睡去。它们本是一体，是你替这座塔守住了两不相杀的那道界线。',
      '你走下楼时，陈三的灯还亮着。他说：「我没看错人。」',
      '一百层之外，天快亮了。'
    ]},
    B:{t:'放 走',p:[
      '你没有落刀。恶念化作的黑雾顺着塔顶的缺口涌出去，像一群终于被允许离开的鸟。',
      '善念最后看了你一眼，也散了。它说：「谢谢你，没有替我做决定。」',
      '塔还是那座塔，只是从此没有人再需要它封住什么。',
      '你站在塔底，第一次觉得，这座塔其实很轻。'
    ]},
    C:{t:'替 它 留 下',p:[
      '你把刀插进塔顶的石缝，坐了下来。',
      '恶念与善念都还在，都被你压在身下，像压住一扇不肯关严的门。',
      '「恶可封，不可杀；善可封，不可忘。」你终于懂了陈三那句话的后半截——',
      '总得有人，替这座塔记住。'
    ]}
  };
  const vt=texts[v]||texts.A;
  const wrap=el('div','screen show');
  wrap.innerHTML=
    '<div class="bgimg" style="background-image:url(art/boss.jpg);filter:brightness(.5) saturate(.85)"></div>'+
    '<div class="bgdimmer" style="background:radial-gradient(ellipse at 50% 30%,rgba(60,30,20,.25),rgba(3,2,2,.94) 72%)"></div>'+
    '<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:0 84px;text-align:center">'+
      '<div style="font-size:22px;letter-spacing:.5em;color:rgba(220,180,130,.6);margin-bottom:18px">THE END · 塔 顶 的 答 案</div>'+
      '<h2 class="gold-text" style="font-size:78px;letter-spacing:.2em;margin:0 0 26px">'+vt.t+'</h2>'+
      '<div id="endP" style="font-size:28px;line-height:2;color:#e8d8bd;max-height:900px;overflow:hidden"></div>'+
      '<div style="margin-top:34px;font-size:21px;letter-spacing:.22em;color:#8a7356" id="endStat"></div>'+
      '<button class="btn gold" id="endBack" style="margin-top:46px;width:520px;opacity:0;pointer-events:none;transition:opacity .8s">回 到 塔 底</button>'+
    '</div>';
  Screens.show(wrap);
  Audio2.setMood('title'); Audio2.win();
  const pBox=wrap.querySelector('#endP');
  let i=0;
  const timer=setInterval(()=>{
    if(!document.body.contains(pBox)){ clearInterval(timer); return; }
    if(i>=vt.p.length){ clearInterval(timer); showBtn(); return; }
    const p=el('p','',vt.p[i]);
    p.style.cssText='margin:0 0 18px;opacity:0;transform:translateY(10px);transition:opacity 1s,transform 1s';
    pBox.appendChild(p);
    requestAnimationFrame(()=>{ p.style.opacity='1'; p.style.transform='none'; });
    Audio2.beep(520+i*40,0.12,'sine',0.04);
    i++;
  },1400);
  function showBtn(){
    wrap.querySelector('#endStat').innerHTML='抵达第 '+S.maxFloor+' 层 · 石板 '+countTablets()+'/10 · 遗物 '+countRelics()+'/8 · 战力 '+fmt(power());
    const b=wrap.querySelector('#endBack');
    b.style.opacity='1'; b.style.pointerEvents='auto';
    b.onclick=()=>{ Audio2.click(); save(); Screens.home(); };
  }
};
