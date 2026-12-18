/* 音频：全程序合成，无外部资源 */
(function(){
  const A = {ctx:null, master:null, musicGain:null, sfxGain:null, muted:false, started:false, timer:null, mode:''};
  function ac(){
    if(!A.ctx){
      const C = window.AudioContext || window.webkitAudioContext;
      if(!C) return null;
      A.ctx = new C();
      /* p56：初始化时就套用当前静音/音乐/音效开关，避免首次播放把设置覆盖成默认值 */
      A.master = A.ctx.createGain(); A.master.gain.value = A.muted ? 0 : 0.9; A.master.connect(A.ctx.destination);
      A.musicGain = A.ctx.createGain(); A.musicGain.gain.value = A.musicOff ? 0 : 0.20; A.musicGain.connect(A.master);
      A.sfxGain = A.ctx.createGain(); A.sfxGain.gain.value = A.sfxOff ? 0 : 0.5; A.sfxGain.connect(A.master);
    }
    if(A.ctx.state === 'suspended') A.ctx.resume();
    return A.ctx;
  }
  function tone(freq, dur, type, vol, when, slideTo){
    const ctx = ac(); if(!ctx) return;
    const t0 = ctx.currentTime + (when||0);
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type||'sine'; o.frequency.setValueAtTime(freq, t0);
    if(slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20,slideTo), t0+dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001,vol||0.12), t0+0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0+dur);
    o.connect(g); g.connect(A.sfxGain); o.start(t0); o.stop(t0+dur+0.03);
  }
  function noise(dur, vol, when, hp){
    const ctx = ac(); if(!ctx) return;
    const n = ctx.sampleRate*dur|0, buf = ctx.createBuffer(1,n,ctx.sampleRate), d = buf.getChannelData(0);
    for(let i=0;i<n;i++) d[i] = (Math.random()*2-1)*(1-i/n);
    const s = ctx.createBufferSource(); s.buffer = buf;
    const f = ctx.createBiquadFilter(); f.type = hp?'highpass':'lowpass'; f.frequency.value = hp?1800:900;
    const g = ctx.createGain(); g.gain.value = vol||0.2;
    s.connect(f); f.connect(g); g.connect(A.sfxGain);
    s.start(ctx.currentTime+(when||0));
  }
  A.start = function(){ const ctx = ac(); if(!ctx || A.started) return; A.started = true; A.setMood('tower'); };
  A.setMuted = function(m){ A.muted = !!m; if(A.master) A.master.gain.value = A.muted?0:0.9; };
  A.toggleMute = function(){ A.setMuted(!A.muted); return A.muted; };
  /* p56：音乐 / 音效独立开关（设置页使用），互不影响，也不改写总音量 */
  A.setMusicOff = function(off){ A.musicOff = !!off; if(A.musicGain) A.musicGain.gain.value = A.musicOff?0:0.20; };
  A.setSfxOff = function(off){ A.sfxOff = !!off; if(A.sfxGain) A.sfxGain.gain.value = A.sfxOff?0:0.5; };
  A.toggleMusic = function(){ A.setMusicOff(!A.musicOff); return A.musicOff; };
  A.toggleSfx = function(){ A.setSfxOff(!A.sfxOff); return A.sfxOff; };
  /* 十个区域各一套 BGM：音阶 / 速度 / 音色都不同 */
  const REGION_MUSIC = [
    {sc:[98,116.54,130.81,146.83,196,233.08], beat:1.15, wave:'triangle', cutoff:600},   // 破碎砖塔
    {sc:[87.31,103.83,116.54,130.81,174.61,207.65], beat:1.32, wave:'sine', cutoff:520}, // 朽木之塔
    {sc:[110,130.81,146.83,164.81,220,261.63], beat:1.05, wave:'triangle', cutoff:660}, // 黄土高塔
    {sc:[73.42,87.31,98,110,146.83,174.61], beat:1.4, wave:'sine', cutoff:440},         // 幽冥尖塔
    {sc:[92.5,110,123.47,138.59,185,220], beat:1.0, wave:'sawtooth', cutoff:560},       // 铁锈回廊
    {sc:[82.41,98,110,123.47,164.81,196], beat:1.5, wave:'sine', cutoff:400},           // 白骨墓室
    {sc:[65.41,77.78,87.31,98,130.81,155.56], beat:0.78, wave:'sawtooth', cutoff:780},  // 熔岩深井
    {sc:[103.83,123.47,138.59,155.56,207.65,246.94], beat:1.12, wave:'triangle', cutoff:700}, // 苍苔古阶
    {sc:[116.54,138.59,155.56,174.61,233.08,277.18], beat:1.22, wave:'sine', cutoff:820},// 星霜高阁
    {sc:[61.74,73.42,82.41,92.5,123.47,146.83], beat:0.86, wave:'square', cutoff:480}   // 恶念之巅
  ];
  A.setMood = function(mode){
    if(A.mode === mode) return; A.mode = mode;
    if(!A.ctx || !A.musicGain) return;
    clearInterval(A.timer); A.timer = null;
    const scales = {
      title:[110,146.83,164.81,220,246.94,329.63],
      tower:[98,116.54,130.81,146.83,196,233.08],
      battle:[82.41,98,110,123.47,146.83,164.81],
      boss:[61.74,73.42,82.41,92.5,110,123.47]
    };
    const ri = mode.indexOf('region')===0 ? clamp(parseInt(mode.slice(6),10)||0,0,9) : -1;
    const reg = ri>=0 ? REGION_MUSIC[ri] : null;
    const sc = reg ? reg.sc : (scales[mode]||scales.tower);
    const wave = reg ? reg.wave : 'triangle';
    const cutoff = reg ? reg.cutoff : 600;
    let step = 0;
    const beat = mode==='battle'?0.34:mode==='boss'?0.3:(reg?reg.beat:1.15);
    const play = ()=>{
      const ctx = A.ctx;
      const base = sc[step%sc.length];
      const t = ctx.currentTime;
      // pad
      [1,1.5,2.005].forEach((mul,i)=>{
        const o = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter();
        o.type = i===2?'sine':wave; o.frequency.value = base*mul*(i===2?1:1);
        f.type='lowpass'; f.frequency.value = mode==='battle'?900:cutoff;
        g.gain.setValueAtTime(0.0001,t); g.gain.exponentialRampToValueAtTime(0.05/(i+1),t+beat*0.4);
        g.gain.exponentialRampToValueAtTime(0.0001,t+beat*1.6);
        o.connect(f); f.connect(g); g.connect(A.musicGain); o.start(t); o.stop(t+beat*1.8);
      });
      if(mode==='battle'||mode==='boss'){
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type='square'; o.frequency.value = base*2;
        g.gain.setValueAtTime(0.0001,t); g.gain.exponentialRampToValueAtTime(0.025,t+0.01);
        g.gain.exponentialRampToValueAtTime(0.0001,t+0.16);
        o.connect(g); g.connect(A.musicGain); o.start(t); o.stop(t+0.2);
      }else if(reg){
        // 区域特色：每四拍一记钟声，熔岩/恶念区更密
        if(step%4===0){
          const o=ctx.createOscillator(), g=ctx.createGain();
          o.type=ri>=6?'square':'sine'; o.frequency.value=base*(ri>=6?3:2);
          g.gain.setValueAtTime(0.0001,t);
          g.gain.exponentialRampToValueAtTime(ri>=6?0.032:0.02,t+0.02);
          g.gain.exponentialRampToValueAtTime(0.0001,t+beat*0.8);
          o.connect(g); g.connect(A.musicGain); o.start(t); o.stop(t+beat*0.9);
        }
      }
      step++;
    };
    play();
    A.timer = setInterval(play, beat*1000);
  };
  A.setRegion = function(idx){ A.setMood('region'+clamp(idx||0,0,9)); };
  A.click = function(){ tone(660,0.05,'triangle',0.08); };
  A.hit = function(){ noise(0.09,0.16); tone(180,0.07,'square',0.05); };
  A.crit = function(){ noise(0.16,0.26); tone(320,0.14,'sawtooth',0.09,0,90); };
  A.hurt = function(){ tone(120,0.14,'sawtooth',0.09,0,60); };
  A.coin = function(){ tone(1180,0.06,'triangle',0.09); tone(1560,0.09,'triangle',0.07,0.05); };
  A.beep = function(f,d,type,v){ tone(f||720,d||0.1,type||'sine',v||0.08); };
  A.magic = function(){ [0,0.05,0.1,0.15].forEach((w,i)=>tone(520+i*140,0.22,'sine',0.06,w,900+i*200)); };
  A.thunder = function(){ noise(0.5,0.34); tone(70,0.4,'sawtooth',0.14,0,40); };
  A.win = function(){ [523,659,784,1046].forEach((f,i)=>tone(f,0.28,'triangle',0.1,i*0.11)); };
  A.lose = function(){ [392,330,262,196].forEach((f,i)=>tone(f,0.34,'sine',0.1,i*0.13)); };
  A.gate = function(){ tone(160,0.9,'sawtooth',0.1,0,80); noise(0.7,0.2); };
  A.heal = function(){ [660,880,1170].forEach((f,i)=>tone(f,0.2,'sine',0.07,i*0.05)); };
  A.step = function(){ noise(0.035,0.03); };
  window.Audio2 = A;
})();
