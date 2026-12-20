/* 数据层：加载参考版本的全部关卡 / 剧情 / 道具 / 怪物数据 */
const DB = {
  floors:null, story:null, equips:null, monsters:null,
  potions:null, keys:null, npcs:null, chests:null, drops:null, buffs:null,
  equipById:new Map(), npcById:new Map(), monBySprite:new Map(),
  ready:false
};

/* 十个区域各一套视觉主题：每 10 层一个区域 */
const THEMES = ['破碎砖塔','朽木之塔','黄土高塔','幽冥尖塔','铁锈回廊','白骨墓室','熔岩深井','苍苔古阶','星霜高阁','恶念之巅'];
const THEME_EN = ['RUIN','ROT','DUST','ABYSS','RUST','BONE','MAGMA','MOSS','FROST','APEX'];
/* 主题配色：墙体材质 / 地面材质 / 环境光 / 文字色 */
const THEME_STYLE = [
  {wall:'theme0',ground:4, glow:'255,150,70',  glowA:0.07, ink:'#e8c890'}, // 破碎砖塔
  {wall:'theme1',ground:5, glow:'140,190,110', glowA:0.06, ink:'#c8d8a8'}, // 朽木之塔
  {wall:'theme2',ground:6, glow:'235,190,110', glowA:0.08, ink:'#f0d8a0'}, // 黄土高塔
  {wall:'theme3',ground:7, glow:'110,170,240', glowA:0.07, ink:'#b8d8f8'}, // 幽冥尖塔
  {wall:'theme4',ground:8, glow:'220,120,60',  glowA:0.07, ink:'#e8b890'}, // 铁锈回廊
  {wall:'theme5',ground:9, glow:'190,200,210', glowA:0.06, ink:'#dce4e8'}, // 白骨墓室
  {wall:'theme6',ground:10,glow:'255,90,50',   glowA:0.10, ink:'#ffb090'}, // 熔岩深井
  {wall:'theme7',ground:11,glow:'120,210,130', glowA:0.06, ink:'#b8e8b8'}, // 苍苔古阶
  {wall:'theme8',ground:12,glow:'140,220,255', glowA:0.07, ink:'#cdeaff'}, // 星霜高阁
  {wall:'theme9',ground:13,glow:'200,110,255', glowA:0.09, ink:'#e0b8ff'}  // 恶念之巅
];
const RARITY = [
  {name:'普通',cls:'r0',color:'#d9d9df'},
  {name:'优秀',cls:'r1',color:'#6ee08a'},
  {name:'精良',cls:'r2',color:'#63b4ff'},
  {name:'史诗',cls:'r3',color:'#c07dff'},
  {name:'传说',cls:'r4',color:'#ff9b45'},
  {name:'七彩',cls:'r5',color:'#ff7ad9'}
];
const SLOTS = ['weapon','armor','helmet','shoe','necklace','ring'];
const SLOT_NAME = {weapon:'武器',armor:'衣服',helmet:'帽子',shoe:'鞋子',necklace:'项链',ring:'戒指'};
const KEY_PRICES = [0,200,600,1600,4000,100,300];
const KEY_DIAMOND = [false,false,false,false,false,true,true];
const INST_DUNGEONS = [
  {floor:8,name:'懒念囚笼',desc:'白色装备 · 怠惰的恶念盘踞于此',price:500,diamond:false},
  {floor:18,name:'贪念囚笼',desc:'金币 · 贪婪的恶念守着它的积蓄',price:800,diamond:false},
  {floor:28,name:'馋念囚笼',desc:'生命药水 · 饕足的恶念吐出药雾',price:1200,diamond:false},
  {floor:38,name:'怯念囚笼',desc:'绿色装备 · 怯懦的恶念裹紧了破衣',price:2000,diamond:false},
  {floor:48,name:'藏念囚笼',desc:'宝箱 · 囤积的恶念什么都舍不得丢',price:3200,diamond:false},
  {floor:58,name:'妒念囚笼',desc:'蓝色装备 · 嫉妒的恶念眼里全是火',price:5000,diamond:false},
  {floor:68,name:'吝念囚笼',desc:'大量金币 · 吝啬的恶念一文也不肯花',price:8000,diamond:false},
  {floor:78,name:'怨念囚笼',desc:'紫色装备 · 怨恨的恶念低声不肯散',price:12000,diamond:false},
  {floor:88,name:'奢念囚笼',desc:'钻石 · 奢靡的恶念挥霍着碎光',price:20000,diamond:false},
  {floor:98,name:'狂念囚笼',desc:'彩色装备 · 狂乱的恶念是塔里最疯的一个',price:200,diamond:true}
];
const PLAYER_BASE = {hp:520,atkMin:22,atkMax:33,defMin:8,defMax:13,spd:7,crit:3,luk:0};

/* 四名可选角色：基础乘区不同 + 各自一个被动。
   mul 作用于装备汇总后的生命/攻击/防御（乘区），add 为攻速/暴击/幸运的直接加点。 */
const HERO_DEF = {
  sheng:{ id:'sheng', name:'笙', title:'第七队最后的执刀人', short:'执刀',
    tone:'#f4c474', art:'hero_sheng',
    quote:'能封住的东西，只有你愿意放下的东西。',
    mul:{hp:1,atk:1,def:1}, add:{spd:0,crit:0,luk:0},
    passive:{ id:'blade', name:'刀意不熄', desc:'生命低于 40% 时，攻击 +25%' },
    tag:'均衡 · 越险越强' },
  jin:{ id:'jin', name:'烬', title:'焚心的归人', short:'焚心',
    tone:'#ff8a5c', art:'hero_jin',
    quote:'烧完了，路也就看清了。',
    mul:{hp:0.88,atk:1.18,def:0.92}, add:{spd:1,crit:4,luk:0},
    passive:{ id:'ember', name:'焚心', desc:'暴击伤害由 200% 提升至 280%' },
    tag:'爆发 · 高攻高暴' },
  wu:{ id:'wu', name:'芜', title:'拾念的守夜人', short:'拾念',
    tone:'#7fe0b0', art:'hero_wu',
    quote:'名字丢了不要紧，记得回来的路就行。',
    mul:{hp:0.94,atk:1.05,def:0.94}, add:{spd:2,crit:1,luk:3},
    passive:{ id:'soul', name:'拾念', desc:'每次击杀回复 6% 最大生命；药水效果 +30%' },
    tag:'灵动 · 续航见长' },
  li:{ id:'li', name:'砺', title:'守拙的执盾者', short:'守拙',
    tone:'#e0b46a', art:'hero_li',
    quote:'慢一点不要紧，站住了就行。',
    mul:{hp:1.18,atk:0.94,def:1.15}, add:{spd:0,crit:0,luk:0},
    passive:{ id:'guard', name:'守拙', desc:'受到的伤害 -12%；每场战斗首次受伤再减 40%' },
    tag:'坚韧 · 高血高防' }
};
const HERO_ORDER = ['sheng','jin','wu','li'];
function heroDef(id){ return HERO_DEF[id]||HERO_DEF.sheng; }
const BALANCE = {
  hp:1.25, atk:0.78, def:0.667,
  hpTier:[1,1.35,1.9,0.8], atkTier:[1,1.06,1.12,1.2], defTier:[1,1,1,1.0],
  goldTier:[1,6,16,52]
};
const WALL_COLORS = {
  stone:{base:'#4a4038',light:'#6b5c4d',dark:'#2b241e',mortar:'#191411'},
  brick:{base:'#4a3126',light:'#6d4a38',dark:'#2a1a14',mortar:'#180f0b'},
  earth:{base:'#4d3c2a',light:'#6f5738',dark:'#2a2016',mortar:'#171008'},
  bluebrick:{base:'#32414c',light:'#4c6272',dark:'#1a242c',mortar:'#0e161b'},
  redwood:{base:'#4a2a22',light:'#6d3f31',dark:'#291510',mortar:'#160b08'},
  blackbrick:{base:'#31302f',light:'#4c4a46',dark:'#1c1b1a',mortar:'#0d0c0c'},
  graystone:{base:'#48484a',light:'#686a6d',dark:'#29292b',mortar:'#141415'},
  sandstone:{base:'#5a4731',light:'#7d6647',dark:'#32271b',mortar:'#1a140d'},
  /* 十个区域专属墙体配色 */
  theme0:{base:'#4a3126',light:'#6d4a38',dark:'#2a1a14',mortar:'#180f0b'},
  theme1:{base:'#33402c',light:'#4e5f42',dark:'#1d2519',mortar:'#121a10'},
  theme2:{base:'#5a4a2e',light:'#7d6844',dark:'#332a18',mortar:'#1c170e'},
  theme3:{base:'#2f3a52',light:'#48597a',dark:'#1a1f2c',mortar:'#0d1118'},
  theme4:{base:'#553026',light:'#7a4535',dark:'#2e1a15',mortar:'#1a0e0b'},
  theme5:{base:'#4a4a48',light:'#7a7a76',dark:'#2a2a28',mortar:'#151514'},
  theme6:{base:'#3a1e18',light:'#5e2a1e',dark:'#1c0d0a',mortar:'#120604'},
  theme7:{base:'#3a4432',light:'#55654a',dark:'#21281c',mortar:'#12170f'},
  theme8:{base:'#3c4a58',light:'#5d7285',dark:'#222b33',mortar:'#10161b'},
  theme9:{base:'#382a48',light:'#54406a',dark:'#1e1626',mortar:'#0f0a14'}
};
const GROUND_COLORS = [
  ['#3e352c','#514234','#2a241d'],  // 0 草地/土
  ['#3a2f25','#4c3d2e','#251d16'],  // 1 泥土
  ['#4a3b28','#5e4a31','#2b2217'],  // 2 沙土
  ['#3d3b38','#504d48','#272523'],  // 3 石砖
  /* 4~13 十个区域专属地面 */
  ['#3e3329','#544234','#2a211a'],  // 4 破碎砖塔
  ['#2f3a28','#41502f','#1c2318'],  // 5 朽木之塔
  ['#4d3f28','#675233','#2b2317'],  // 6 黄土高塔
  ['#2c3442','#3f4b5c','#181e26'],  // 7 幽冥尖塔
  ['#46302a','#5c3d31','#261a16'],  // 8 铁锈回廊
  ['#42423f','#5a5a55','#242422'],  // 9 白骨墓室
  ['#3a1d16','#54261a','#1d0d09'],  // 10 熔岩深井
  ['#303a2a','#455238','#1b2116'],  // 11 苍苔古阶
  ['#33414c','#48596a','#1b232a'],  // 12 星霜高阁
  ['#2f2438','#443354','#181020']   // 13 恶念之巅
];

function fmt(n){
  n = Math.round(n||0);
  if(Math.abs(n)>=1e8) return (n/1e8).toFixed(1).replace(/\.0$/,'')+'亿';
  if(Math.abs(n)>=1e4) return (n/1e4).toFixed(1).replace(/\.0$/,'')+'万';
  return String(n);
}
function clamp(v,a,b){ return v<a?a:v>b?b:v; }
/* 结算类随机统一走 Rng 门面（表现层粒子/抖动仍可用 Math.random） */
function rndInt(a,b){ return Rng.int(a,b); }
function pick(arr){ return Rng.pick(arr); }
function hashStr(s){ let h=2166136261; for(let i=0;i<s.length;i++){ h^=s.charCodeAt(i); h=Math.imul(h,16777619);} return h>>>0; }
function hashXY(x,y,seed){ let h=(x*374761393+y*668265263+(seed||0)*1442695041)|0; h=(h^(h>>>13))*1274126177; return ((h^(h>>>16))>>>0)/4294967295; }

/* 读取数据：串行 + 失败重试，避免弱网/高并发下连接被重置 */
async function fetchJSONRetry(url,tries){
  tries=tries||4;
  let lastErr=null;
  for(let i=0;i<tries;i++){
    try{
      const r=await fetch(url,{cache:'no-cache'});
      if(!r.ok) throw new Error('HTTP '+r.status);
      return await r.json();
    }catch(e){
      lastErr=e;
      await new Promise(r=>setTimeout(r,150*(i+1)));
    }
  }
  throw lastErr||new Error('加载失败 '+url);
}
/* p102：数据表请求也要带上页面版本串，避免发版后仍命中旧 data/*.json 缓存 */
function assetVerParam(){
  let v = '';
  try { v = (typeof window !== 'undefined' && window.QM_ASSET_VER) || ''; } catch(e) { v = ''; }
  v = String(v || '');
  if(!v) return '';
  return v.charAt(0) === '?' ? v : ('?' + v);
}
async function loadData(){
  const files = ['floors','story','equips','monsters','potions','keys','npcs','chests','drops','commissions','contracts','buffs','verdict','skills','forge'];
  const res = [];
  for(const f of files) res.push(await fetchJSONRetry('data/'+f+'.json'+assetVerParam()));
  files.forEach((f,i)=>DB[f]=res[i]);
  DB.equips.items.forEach(it=>DB.equipById.set(it.id,it));
  DB.npcs.items.forEach(n=>DB.npcById.set(n.id,n));
  const map = new Map();
  DB.monsters.skins.normal.forEach(s=>map.set(s.sprite,s));
  DB.monsters.skins.mini.forEach(s=>map.set(s.sprite,s));
  DB.monsters.skins.big.forEach(s=>map.set(s.sprite,s));
  if(DB.monsters.skins.final) map.set(DB.monsters.skins.final.sprite,DB.monsters.skins.final);
  DB.monBySprite = map;
  DB.ready = true;
}

function themeOf(floor){ return clamp(Math.floor((clamp(floor,1,100)-1)/10),0,9); }
function themeName(floor){ return THEMES[themeOf(floor)]; }
function themeStyle(floor){ return THEME_STYLE[themeOf(floor)]||THEME_STYLE[0]; }
function floorData(n){ return DB.floors.floors[String(clamp(n,1,100))] || null; }
function floorName(n){
  const f = floorData(n);
  return f && f.name ? f.name : '第 '+n+' 层';
}
function eqTpl(id){ return DB.equipById.get(id) || DB.equipById.get(0); }
function rarityName(r){ return (RARITY[r]||RARITY[0]).name; }
function potionDef(id){ return DB.potions.items[id] || DB.potions.items[0]; }
function keyName(id){ const k=DB.keys.items[(id||1)-1]; return k?k.name:'钥匙'; }
function keyColor(id){ const k=DB.keys.items[(id||1)-1]; return k?k.color:'#d8d8dc'; }
function npcDef(id){ return DB.npcById.get(id) || DB.npcById.get(0); }

function equipStats(tpl){
  const r=(a,b)=>rndInt(a,b);
  const a1=r(tpl.atk.min,tpl.atk.max), a2=r(tpl.atk.min,tpl.atk.max);
  const d1=r(tpl.def.min,tpl.def.max), d2=r(tpl.def.min,tpl.def.max);
  return {
    hp:r(tpl.hp.min,tpl.hp.max),
    atkMin:Math.min(a1,a2),atkMax:Math.max(a1,a2),
    defMin:Math.min(d1,d2),defMax:Math.max(d1,d2),
    spd:r(tpl.spd.min,tpl.spd.max),
    crit:r(tpl.crit.min,tpl.crit.max),
    luk:r(tpl.luk.min,tpl.luk.max)
  };
}
/* 武器子类型：0 刀 / 1 剑 / 2 斧 / 3 枪 / 4 弓 / 5 法杖
   数据里没有显式字段时按套系名稳定散列，保证同一件装备图标始终一致。 */
const WEAPON_KIND_NAME=['刀','剑','斧','枪','弓','法杖'];
function weaponKindOf(tpl){
  if(!tpl) return 0;
  if(tpl.wkind!=null) return clamp(tpl.wkind,0,5);
  const s=String(tpl.setName||tpl.name||'');
  let h=0;
  for(let i=0;i<s.length;i++) h=(h*31+s.charCodeAt(i))>>>0;
  return h%6;
}
function equipIconMeta(tpl){
  // p27：装备图标按 tplId 逐件生成，必须把 id/套装带进 meta，背包与商店同源
  return {type:tpl.type,rarity:tpl.rarity,wkind:tpl.type==='weapon'?weaponKindOf(tpl):0,tplId:tpl.id,setName:tpl.setName};
}
function statsLine(st, short){  const out=[];
  if(st.hp>0) out.push('生命+'+fmt(st.hp));
  if(st.atkMax>0) out.push('攻击'+fmt(st.atkMin)+'~'+fmt(st.atkMax));
  if(st.defMax>0) out.push('防御'+fmt(st.defMin)+'~'+fmt(st.defMax));
  if(st.spd>0) out.push('攻速+'+st.spd);
  if(st.crit>0) out.push('暴击+'+st.crit+'%');
  if(st.luk>0) out.push('幸运+'+st.luk);
  return short ? out.slice(0,2).join('  ') : out.join('  ');
}
function setBonusText(count, skill){
  const a=[];
  if(count>=2) a.push('2件 生命+50%');
  if(count>=4) a.push('4件 防御+50%');
  if(count>=6) a.push('6件 三项×2'+(skill?' · 大招「'+skill+'」':''));
  return a.join(' · ');
}
function equipPower(st){
  if(!st) return 0;
  const atk=(st.atkMin+st.atkMax)/2, def=(st.defMin+st.defMax)/2;
  return Math.round(st.hp*(1+def/50)*0.5 + atk*(1+0.03*(st.spd||0))*(1+(st.crit||0)/100)*(1+(st.luk||0)/150)*2);
}
/* 装备品质权重：全部是楼层的连续函数，任意相邻两层之间都不会跳变。
   1) 以楼层均值 5×floor/100 为峰的高斯权重；
   2) 高于均值的权重统一乘 0.35（连续截尾，压住高品泛化）；
   3) 5★ 在 90 层前乘 0.02，90 层起从 0.02 线性放宽到 100 层的 1.0。 */
function rarityWeights(floor){
  const f=clamp(floor,1,100);
  const mean=5*f/100;
  const w=[];
  for(let i=0;i<6;i++){
    const d=(i-mean)/1.0;
    w.push(100*Math.exp(-d*d));
  }
  // 白装保底：常量下限，不随楼层跳变
  if(w[0]<1.5) w[0]=1.5;
  const avg=w.reduce((a,b)=>a+b,0)/6;
  // 连续截尾：均值以内的部分保留，超出均值的部分乘 0.35。
  // 用「超出量打折」而不是硬阈值，保证权重随楼层连续变化（80→81 不跳变）。
  for(let i=0;i<6;i++){ if(w[i]>avg) w[i]=avg+(w[i]-avg)*0.35; }
  // 5★：90 层前 ×0.02；90→100 用二次曲线从 0.02 平滑放到 1，
  // 起点斜率为 0，90→91 不会出现结构性跳变。
  let five = 0.02;
  if (f >= 90) {
    const t = Math.min(1, (f - 90) / 10);
    five = 0.02 + 0.98 * t * t;
  }
  w[5] *= five;
  return w;
}
function rarityForFloor(floor, boost){
  boost = boost||0;
  const w=rarityWeights(floor);
  if(boost) w[clamp(Rng.int(0,5),0,5)] += 40*boost;
  const total=w.reduce((a,b)=>a+b,0);
  if(!(total>0)) return 0;
  let x=Rng.next()*total;
  for(let i=0;i<6;i++){ x-=w[i]; if(x<=0) return i; }
  return 0;
}
function randomEquipForFloor(floor, boost){
  const rar=rarityForFloor(floor, boost);
  const pool=DB.equips.items.filter(i=>i.rarity===rar);
  return pool.length ? pick(pool).id : 0;
}
function randomEquipOfRarity(rar){
  const pool=DB.equips.items.filter(i=>i.rarity===clamp(rar,0,5));
  return pool.length ? pick(pool).id : 0;
}

/* 怪物属性：沿用参考版数据，套用可通关平衡系数
   opts.muls：额外乘区（如洞窟系数），每项 {id,key,mul,add}
   opts.ignoreContract：洞窟/副本不继承本层契约 */
function monsterStatsFromEntity(e,opts){
  opts=opts||{};
  const base = e.stats || (DB.monBySprite.get(e.sprite)||{}).stats || {hp:300,atkMin:20,atkMax:26,defMin:4,defMax:7,spd:6,crit:0,luk:0};
  const tier = e.tier||0;
  const extras=[
    {id:'balance.hp',key:'hp',mul:BALANCE.hp},{id:'tier.hp',key:'hp',mul:BALANCE.hpTier[tier]||1},
    {id:'balance.atk',key:'atk',mul:BALANCE.atk},{id:'tier.atk',key:'atk',mul:BALANCE.atkTier[tier]||1},
    {id:'balance.def',key:'def',mul:BALANCE.def},{id:'tier.def',key:'def',mul:BALANCE.defTier[tier]||1}
  ];
  if(opts.muls) opts.muls.forEach(m=>{ if(m) extras.push(m); });
  const ap=(key,v)=>Mods.apply('monster',key,v,extras,!!opts.ignoreContract);
  return {
    hp:Math.max(1,Math.round(ap('hp',base.hp))),
    atkMin:Math.max(1,Math.round(ap('atk',base.atkMin))),
    atkMax:Math.max(2,Math.round(ap('atk',base.atkMax))),
    defMin:Math.max(0,Math.round(ap('def',base.defMin))),
    defMax:Math.max(1,Math.round(ap('def',base.defMax))),
    spd:clamp(Math.round(ap('spd',base.spd||6)),2,22),
    crit:clamp(base.crit||0,0,55),
    luk:clamp(base.luk||0,0,18)
  };
}
function tierLabel(t){ return t===3?'最终 BOSS':t===2?'区域 BOSS':t===1?'精英 BOSS':''; }
function threatOf(hero, mon, hp){
  if(mon&&mon.stats) mon=mon.stats;
  const dps=heroDps(hero), mdps=monDps(mon);
  const ttk = mon.hp/Math.max(1,dps);
  const survive = hp/Math.max(1,mdps);
  const ratio = survive/Math.max(0.01,ttk);
  if(dps<=0) return {key:'red',label:'致命',color:'#f0463a'};
  if(ratio>=6) return {key:'white',label:'无威胁',color:'#d8d8d8'};
  if(ratio>=3) return {key:'green',label:'轻松',color:'#78de6e'};
  if(ratio>=1.6) return {key:'yellow',label:'注意',color:'#fad648'};
  if(ratio>=1.0) return {key:'orange',label:'危险',color:'#fa982e'};
  return {key:'red',label:'致命',color:'#f4463a'};
}
function heroDps(h){
  const atk=(h.atkMin+h.atkMax)/2;
  return atk*(1+(h.crit||0)/100)*(1+(h.luk||0)/150)*(h.spd/10);
}
function monDps(m){
  if(m&&m.stats) m=m.stats;
  const atk=(m.atkMin+m.atkMax)/2;
  return atk*(1+(m.crit||0)/100)*(m.spd/10);
}
function keyLabel(id){
  const names=['白','绿','蓝','紫','橙','彩'];
  return (names[clamp((id||1)-1,0,5)])+'钥匙';
}
function bestiaryName(e){
  if(e&&e.tier===3) return '恶念';
  const s=DB.monBySprite.get(e.sprite);
  return e.name || (s&&s.name) || '恶念';
}
