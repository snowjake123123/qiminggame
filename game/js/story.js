/* 剧情对话 / 石板 / 遗物 */
const Story = { keyHandler:null };
Story.dialog = function(opt){
  const ui=document.getElementById('ui');
  const mask=document.createElement('div');
  mask.className='dlg-mask';
  const npc={id:opt.npcId||opt.name,color:opt.color||'#a8783c',name:opt.name};
  mask.innerHTML=
    '<div class="dlg-box">'+
      '<div class="dlg-head">'+
        '<div class="portrait"><canvas width="240" height="240"></canvas></div>'+
        '<div><div class="dlg-name"></div><div class="dlg-role">'+(opt.role||'塔中故人')+'</div></div>'+
        '<div style="margin-left:auto;font-size:19px;color:rgba(210,180,140,.4);letter-spacing:.2em">点击继续</div>'+
      '</div>'+
      '<div class="dlg-text" id="dlgText"></div>'+
      '<div class="dlg-opts" id="dlgOpts"></div>'+
      '<div class="dlg-hint" id="dlgHint">▼</div>'+
    '</div>';
  ui.appendChild(mask);
  lockUI();
  const nameEl=mask.querySelector('.dlg-name');
  nameEl.textContent=opt.name;
  nameEl.style.color=opt.color||'#f0cd8a';
  Art.drawPortrait(mask.querySelector('.portrait canvas').getContext('2d'),npc,240);
  const textEl=mask.querySelector('#dlgText');
  const optsEl=mask.querySelector('#dlgOpts');
  const hint=mask.querySelector('#dlgHint');

  const intro=(opt.lines||[]).slice();
  let lines=intro;
  let idx=-1, stage='intro', chosen=false;
  let full='', timer=null;
  let optsAt=0;

  function showLine(){
    const ln=lines[idx]||{n:'',t:''};
    // 剧情里的「笙」是玩家视角的代号，显示时替换为当前所选角色
    const nm=(ln.n==='笙'&&typeof heroDef==='function')?heroDef(S.hero).name:ln.n;
    const speaker=nm?('<span class="n">'+nm+'：</span>'):'';
    full=speaker+ln.t;
    let shown=0;
    textEl.innerHTML='';
    hint.style.visibility='hidden';
    clearInterval(timer);
    timer=setInterval(()=>{
      shown+=2;
      if(shown>=full.length){
        clearInterval(timer); timer=null;
        textEl.innerHTML=full;
        hint.style.visibility='visible';
      }else textEl.innerHTML=full.slice(0,shown);
    },20);
  }
  function complete(){
    if(timer){ clearInterval(timer); timer=null; }
    textEl.innerHTML=full;
    hint.style.visibility='visible';
  }
  function step(){
    if(stage==='intro'||stage==='reply'||stage==='post'){
      if(idx+1<lines.length){ idx++; showLine(); return; }
      if(stage==='intro'&&!chosen&&opt.opts&&opt.opts.length){ showOpts(); return; }
      if(stage==='intro'){ stage='post'; lines=(opt.post||[]).map(p=>({n:p.n,t:p.t})); idx=-1; if(lines.length){ idx=0; showLine(); } else done(); return; }
      if(stage==='reply'){ stage='post'; lines=(opt.post||[]).map(p=>({n:p.n,t:p.t})); idx=-1; if(lines.length){ idx=0; showLine(); } else done(); return; }
      done();
    }
  }
  function showOpts(){
    optsAt=performance.now();
    hint.style.visibility='hidden';
    textEl.innerHTML='<span style="color:#b69c78;font-size:25px">（选择你的回答）</span>';
    optsEl.innerHTML='';
    opt.opts.forEach(o=>{
      const b=document.createElement('button');
      b.className='opt-btn';
      b.innerHTML='<span class="k">'+o.key+'</span>'+o.text;
      b.onclick=(ev)=>{
        ev.stopPropagation();
        if(chosen) return;
        chosen=true;
        Audio2.beep(760,0.08,'triangle',0.07);
        if(opt.onChoice) opt.onChoice(o.key,(performance.now()-optsAt)/1000);
        optsEl.innerHTML='';
        const reply=(o.reply||[]).map(r=>({n:r.n,t:r.t}));
        if(reply.length){
          stage='reply'; lines=reply; idx=-1;
          idx=0; showLine();
        }else{
          stage='post'; lines=(opt.post||[]).map(p=>({n:p.n,t:p.t})); idx=-1;
          if(lines.length){ idx=0; showLine(); } else done();
        }
      };
      optsEl.appendChild(b);
    });
  }
  function advance(){
    if(stage==='opts'){ return; }
    if(timer){ complete(); return; }
    step();
  }
  function done(){
    clearInterval(timer);
    hideLayer(mask);
    unlockUI();
    if(Story.keyHandler){ document.removeEventListener('keydown',Story.keyHandler); Story.keyHandler=null; }
    if(opt.onDone) opt.onDone();
  }
  mask.onclick=e=>{
    if(e.target.closest('.opt-btn')) return;
    advance();
  };
  Story.keyHandler=e=>{
    if(e.key===' '||e.key==='Enter'){ e.preventDefault(); advance(); }
  };
  document.addEventListener('keydown',Story.keyHandler);
  step();
};

/* 序章漫画：4 页分镜 + 翻页 */
Story.comic = function(opt){
  const ui=document.getElementById('ui');
  const pages=opt.pages||[];
  const mask=document.createElement('div');
  mask.className='comic-mask';
  mask.innerHTML=
    '<div class="comic-book">'+
      '<div class="comic-page">'+
        '<canvas id="comicCv" width="1000" height="1240"></canvas>'+
        '<div class="comic-cap">'+
          '<div class="comic-idx" id="comicIdx"></div>'+
          '<div class="comic-title gold-text" id="comicTitle"></div>'+
          '<div class="comic-text" id="comicText"></div>'+
        '</div>'+
      '</div>'+
      '<div class="comic-foot">'+
        '<div class="comic-dots" id="comicDots"></div>'+
        '<div style="display:flex;gap:16px;align-items:center">'+
          '<button class="btn sm ghost" id="comicSkip">跳过</button>'+
          '<button class="btn gold" id="comicNext">下 一 页</button>'+
        '</div>'+
      '</div>'+
    '</div>';
  ui.appendChild(mask);
  lockUI();
  let idx=0;
  const cv=mask.querySelector('#comicCv'), ctx=cv.getContext('2d');
  const idEl=mask.querySelector('#comicIdx'), tEl=mask.querySelector('#comicTitle'), xEl=mask.querySelector('#comicText');
  const dots=mask.querySelector('#comicDots'), nextBtn=mask.querySelector('#comicNext');
  function render(){
    const p=pages[idx]||{};
    Art.drawComicPage(ctx,idx,cv.width,cv.height);
    idEl.textContent='序 · 第 '+(idx+1)+' / '+pages.length+' 页';
    tEl.textContent=p.title||'';
    xEl.textContent=p.text||'';
    dots.innerHTML=pages.map((_,i)=>'<i class="'+(i===idx?'on':'')+'"></i>').join('');
    nextBtn.textContent=idx>=pages.length-1?'开 始 登 塔':'下 一 页';
    Audio2.beep(520+idx*60,0.12,'triangle',0.05);
    xEl.style.animation='none';
    requestAnimationFrame(()=>{ xEl.style.animation='comicIn .5s both'; });
  }
  function advance(){
    if(idx>=pages.length-1){ done(); return; }
    idx++; Audio2.click(); render();
  }
  function done(){
    document.removeEventListener('keydown',keyHandler);
    hideLayer(mask);
    unlockUI();
    if(opt.onDone) opt.onDone();
  }
  const keyHandler=e=>{ if(e.key===' '||e.key==='Enter'){ e.preventDefault(); advance(); } };
  document.addEventListener('keydown',keyHandler);
  nextBtn.onclick=e=>{ e.stopPropagation(); advance(); };
  mask.querySelector('#comicSkip').onclick=e=>{ e.stopPropagation(); Audio2.click(); done(); };
  cv.onclick=()=>advance();
  render();
};

Story.plaque = function(opt){
  const ui=document.getElementById('ui');
  const mask=document.createElement('div');
  mask.className='modal-mask';
  const lines=opt.lines||['……'];
  mask.innerHTML=
    '<div class="panel modal" style="width:860px;max-height:1400px">'+
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>'+
      '<h3>'+opt.name+'</h3>'+
      '<div class="msub">'+(opt.kind==='tablet'?'入 塔 记 · 石 板 遗 文':opt.kind==='relic'?'遗 物 · 前 人 所 留':'塔 顶 之 锁')+'</div>'+
      '<div class="mbody" style="text-align:center">'+
        '<div style="display:flex;justify-content:center;margin-bottom:26px"><canvas width="150" height="150" id="plqIc"></canvas></div>'+
        '<div style="font-size:29px;line-height:1.95;color:#efe0c4;text-align:left;padding:0 6px">'+
          lines.map(l=>'<p style="margin:0 0 16px">'+l+'</p>').join('')+
        '</div>'+
      '</div>'+
      '<div class="mfoot"><button class="btn gold" id="plqOk">收 起</button></div>'+
    '</div>';
  ui.appendChild(mask);
  lockUI();
  Art.drawItem(mask.querySelector('#plqIc').getContext('2d'),opt.kind==='relic'?'relic':'tablet',{},150);
  Audio2.magic();
  mask.querySelector('#plqOk').onclick=()=>{
    Audio2.click();
    hideLayer(mask); unlockUI();
    if(opt.onDone) opt.onDone();
  };
};
