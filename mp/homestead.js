/* p76：迷宫家园（Homestead Maze）P0 服务端
   - 9×9 双层瓦片：底层 0 地面 / 1 墙 / 2 隐形墙 / 3 草丛；对象层 起点 / 终点 / 怪物 / 陷阱 / 宝箱
   - 服务端是唯一裁判：尺寸、起点终点唯一与占位、墙上禁放、数量、预算、等级、可达性、死路警告
   - 三套模板（竹林迷径 / 残垣回廊 / 雾隐花园）超预算按 草丛→陷阱→可选怪→宝箱 裁剪，不删起终点
   - 访客：草丛邻 1 格显形、隐形墙碰撞反馈、四类陷阱、终点清怪封印、断线 10 分钟恢复
   - 奖励继续走 p70 托管：发布扣款托管、领取只做转移、每日次数与金额上限、园主预演不发奖、奖励幂等
   本模块负责数据与事务；地图/战斗复用 hall.Floor + teambattle。 */
const crypto = require('crypto');
const store = require('./store');
const G = require('./gamedata');
const leveling = require('./leveling');

const COLS = 9, ROWS = 9;
/* p82：家园 P1 大宅邸 —— 9×9 与 11×11 共用同一套瓦片与校验，仅尺寸与上限不同 */
const SIZE_SMALL = 9, SIZE_LARGE = 11;
const SIZES = [SIZE_SMALL, SIZE_LARGE];
const SPAWN = { x: 1, y: 7 };
const EXIT = { x: 7, y: 1 };
/* 底层瓦片编码：与前端 tiles 二维数组一致 */
const BASE = { FLOOR: 0, WALL: 1, SECRET: 2, GRASS: 3 };
const TRAP_KINDS = ['spike', 'poison', 'warp', 'alarm'];
const CLEAR_MODES = ['all', 'reach'];
const MAX_WALL = 35;
const MAX_GRASS = 24;
const MAX_SECRET = 12;
const MAX_REWARDS = 6;
const CHEST_GOLD_MAX = 5000;
const CHEST_DIAMOND_MAX = 20;
const POOL_GOLD_MAX = 50000;
const POOL_DIAMOND_MAX = 200;
const VISITS_PER_DAY = 3;
const DAILY_GOLD = 10000;
const DAILY_DIAMOND = 50;
const HOME_VISITORS_PER_DAY = 50;
const PUBLISH_COOLDOWN_MS = 30000;
const PUBLISH_DAY_MAX = 20;
/* p76：断线恢复窗口由 2 小时收紧到 10 分钟（规格 8.4 / 13.2 V11） */
const VISIT_EXPIRE_MS = 10 * 60 * 1000;
/* p88：访客点赞 / 留言 / 排行 */
const LIKE_DAY_MAX = 10;        // 每个访客每天最多点赞 10 个家园（防跨家园刷赞）
const COMMENT_MAX = 40;         // 单条留言最多 40 字
const COMMENT_GAP_MS = 5000;    // 同账号留言最小间隔，防连发
const RANK_TOP = 20;
/* 留言敏感词：命中后用 * 替代，列表与聊天昵称口径保持一致 */
const COMMENT_WORDS = [
  '傻逼', '煞笔', '沙比', '操你', '草泥马', '他妈', '狗日', '强奸', '色情', '赌博',
  '外挂', '作弊', '代练', '加微信', '加qq', '刷钻', '骗子', 'fuck', 'shit', 'bitch', 'asshole'
];

function envInt(name, def) {
  const n = parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) ? n : def;
}
/* p73：新号 Lv1 也能体验家园，默认门槛发布 Lv3 / 访问 Lv1（环境变量仍可覆盖） */
const PUBLISH_LEVEL = envInt('QM_HOME_PUBLISH_LEVEL', 3);
const VISIT_LEVEL = envInt('QM_HOME_VISIT_LEVEL', 1);
/* p82：11×11 大宅邸解锁等级与放大上限（QM_HOME_* 可配；规格：Lv10 解锁、预算 +30%） */
const SIZE_LEVEL = envInt('QM_HOME_SIZE_LEVEL', 10);
const SIZE_BUDGET_PCT = envInt('QM_HOME_11_BUDGET_PCT', 30);
const QUICK_LEVEL = envInt('QM_HOME_QUICK_LEVEL', 5);
const P1_BONUS = {
  budgetPct: SIZE_BUDGET_PCT,
  walls: envInt('QM_HOME_11_WALLS', 12),
  grass: envInt('QM_HOME_11_GRASS', 12),
  secrets: envInt('QM_HOME_11_SECRETS', 4),
  monsters: envInt('QM_HOME_11_MONSTERS', 2),
  traps: envInt('QM_HOME_11_TRAPS', 3),
  chests: envInt('QM_HOME_11_CHESTS', 2)
};
const NO_BONUS = { budgetPct: 0, walls: 0, grass: 0, secrets: 0, monsters: 0, traps: 0, chests: 0 };
function normSize(size) { return int(size) === SIZE_LARGE ? SIZE_LARGE : SIZE_SMALL; }
function bonusOf(size) { return normSize(size) === SIZE_LARGE ? P1_BONUS : NO_BONUS; }
function sizeUnlocked(level) { return Math.max(1, int(level)) >= SIZE_LEVEL; }
function defaultSpawn(size) { return normSize(size) === SIZE_LARGE ? { x: 1, y: 9 } : { x: SPAWN.x, y: SPAWN.y }; }
function defaultExit(size) { return normSize(size) === SIZE_LARGE ? { x: 9, y: 1 } : { x: EXIT.x, y: EXIT.y }; }

function int(v) { return Math.round(Number(v) || 0); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function today() {
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
function err(code, msg, extra) { return Object.assign({ ok: false, code: code, msg: msg }, extra || {}); }
function key(x, y) { return x + ',' + y; }

/* ---------- p88：留言清洗（长度 / 敏感词 / XSS 转义） ---------- */
/* 先去掉 HTML 标签与控制字符，再把剩余 & < > " ' 转成实体，渲染端可直接当纯文本输出 */
function escapeHTML(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function maskWords(s) {
  let out = String(s == null ? '' : s);
  for (const w of COMMENT_WORDS) {
    if (!w) continue;
    /* 全局替换（忽略大小写），同一句里重复出现也能全部命中 */
    const safe = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(safe, 'gi'), '***');
  }
  return out;
}
function sanitizeComment(raw) {
  let s = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
  s = s.replace(/<[^>]*>/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  const chars = Array.from(s);
  const truncated = chars.length > COMMENT_MAX;
  s = chars.slice(0, COMMENT_MAX).join('');
  s = maskWords(s);
  return { text: escapeHTML(s), truncated: truncated };
}

/* ---------- 等级解锁：预算与数量（规格 4.3 / 附录 A） ---------- */
function budgetFor(level) {
  const lv = Math.max(1, int(level));
  if (lv >= 10) return 100;
  if (lv >= 8) return 90;
  if (lv >= 5) return 80;
  if (lv >= 3) return 70;
  return 60;
}
function maxMonsters(level) {
  const lv = Math.max(1, int(level));
  if (lv >= 10) return 5;
  if (lv >= 8) return 4;
  if (lv >= 5) return 3;
  if (lv >= 3) return 2;
  return 1;
}
function maxTraps(level) {
  const lv = Math.max(1, int(level));
  if (lv >= 8) return 8;
  if (lv >= 5) return 6;
  if (lv >= 3) return 4;
  return 2;
}
function maxChests(level) {
  const lv = Math.max(1, int(level));
  if (lv >= 5) return 3;
  if (lv >= 3) return 2;
  return 1;
}
function maxSecrets(level) { return Math.max(1, int(level)) >= 3 ? MAX_SECRET : 0; }
/* 怪物等级由园主等级与档位决定，客户端不能填超上限（规格 6.3） */
function monsterLevel(ownerLevel, tier) {
  return clamp(int(ownerLevel) * 2 + int(tier) * 2, 1, 60);
}
const COST = { wall: 1, secret: 2, grass: 1, trap: 2, monster: 4, chest: 3 };

/* ---------- 默认布局 ---------- */
function defaultTiles(size) {
  const n = normSize(size);
  const rows = [];
  for (let y = 0; y < n; y++) {
    const row = [];
    for (let x = 0; x < n; x++) {
      row.push((x === 0 || y === 0 || x === n - 1 || y === n - 1) ? BASE.WALL : BASE.FLOOR);
    }
    rows.push(row);
  }
  return rows;
}
function defaultLayout(size) {
  const n = normSize(size);
  return {
    size: n,
    themeId: 'bamboo',
    clearMode: 'all',
    tiles: defaultTiles(n),
    spawn: defaultSpawn(n),
    exit: defaultExit(n),
    monsters: [], traps: [], rewards: []
  };
}
function cloneLayout(l) {
  return JSON.parse(JSON.stringify(l || defaultLayout()));
}
function hashLayout(layout, ownerLevel) {
  const body = {
    size: layout.size || 9,
    themeId: layout.themeId || '',
    clearMode: layout.clearMode || 'all',
    tiles: layout.tiles,
    spawn: layout.spawn, exit: layout.exit,
    monsters: (layout.monsters || []).map(m => [m.id, m.x, m.y, m.tplId, m.level]),
    traps: (layout.traps || []).map(t => [t.id, t.x, t.y, t.kind]),
    rewards: (layout.rewards || []).map(r => [r.id, r.x, r.y, r.kind, r.amount]),
    lv: int(ownerLevel)
  };
  return crypto.createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 16);
}

/* ---------- 预制模板（规格 6 / 附录 B） ---------- */
const TPL_ROWS = {
  bamboo: [
    '#########',
    '#.......#',
    '#.gg.g..#',
    '#.gg.g..#',
    '#...g...#',
    '#.g...g.#',
    '#.g.g.g.#',
    '#.......#',
    '#########'
  ],
  ruin: [
    '#########',
    '#.g#....#',
    '#.##.##.#',
    '#....s..#',
    '#.##.##.#',
    '#.s.g.s.#',
    '#.##.##.#',
    '#.g#....#',
    '#########'
  ],
  mist: [
    '#########',
    '#.......#',
    '#.g.g.g.#',
    '#.g.#.g.#',
    '#...s...#',
    '#.g.#.g.#',
    '#.g.g.g.#',
    '#.......#',
    '#########'
  ],
  /* p82：11×11 大宅邸模板 —— 星屑地宫（环形回廊 + 星屑祭坛） */
  stardust: [
    '###########',
    '#.........#',
    '#.g..s..g.#',
    '#..#####..#',
    '#.g#...#.g#',
    '#..#.#.#..#',
    '#.g#...#.g#',
    '#..#####..#',
    '#.g..s..g.#',
    '#.........#',
    '###########'
  ],
  /* p82：11×11 大宅邸模板 —— 镜影回廊（对称长廊 + 镜面隐形墙） */
  mirror: [
    '###########',
    '#.........#',
    '#.##.#.##.#',
    '#....#....#',
    '#.##.#.##.#',
    '#....s....#',
    '#.##.#.##.#',
    '#....#....#',
    '#.##.#.##.#',
    '#.........#',
    '###########'
  ],
  /* p88：9×9 高难模板 —— 霜庭迷阵（内嵌密室 + 双隐形墙，绕行路线更长） */
  frost: [
    '#########',
    '#.......#',
    '#.g##s..#',
    '#.#...#.#',
    '#.#.g.#.#',
    '#.#...#.#',
    '#..s#g..#',
    '#.g.....#',
    '#########'
  ],
  /* p88：11×11 高难模板 —— 熔岩地窟（四向断轴 + 中央祭坛，主干道折成 3 段） */
  ember: [
    '###########',
    '#.........#',
    '#.###.###.#',
    '#.#g...g#.#',
    '#.#.###.#.#',
    '#...#s#...#',
    '#.#.###.#.#',
    '#.#g...g#.#',
    '#.###.###.#',
    '#.........#',
    '###########'
  ]
};
const TPL_OBJECTS = {
  bamboo: {
    spawn: { x: 1, y: 7 }, exit: { x: 7, y: 1 },
    monsters: [{ x: 4, y: 4, tplId: 'n18' }, { x: 6, y: 2, tplId: 'n0' }],
    traps: [{ x: 3, y: 3, kind: 'poison' }, { x: 5, y: 6, kind: 'spike' }, { x: 7, y: 5, kind: 'alarm' }],
    rewards: [{ x: 2, y: 7, kind: 'gold', amount: 300 }, { x: 4, y: 6, kind: 'gold', amount: 500 }]
  },
  ruin: {
    spawn: { x: 1, y: 7 }, exit: { x: 7, y: 1 },
    monsters: [{ x: 4, y: 3, tplId: 'n36' }, { x: 6, y: 3, tplId: 'n18' }, { x: 3, y: 5, tplId: 'n0' }],
    traps: [{ x: 2, y: 3, kind: 'spike' }, { x: 4, y: 5, kind: 'poison' }, { x: 1, y: 3, kind: 'warp' }, { x: 7, y: 7, kind: 'alarm' }],
    rewards: [{ x: 4, y: 1, kind: 'gold', amount: 600 }, { x: 6, y: 7, kind: 'diamond', amount: 5 }]
  },
  mist: {
    spawn: { x: 1, y: 7 }, exit: { x: 7, y: 1 },
    monsters: [{ x: 4, y: 2, tplId: 'n54' }, { x: 2, y: 2, tplId: 'n18' }, { x: 6, y: 6, tplId: 'n36' }],
    traps: [{ x: 3, y: 3, kind: 'poison' }, { x: 5, y: 5, kind: 'warp' }, { x: 3, y: 6, kind: 'alarm' }, { x: 5, y: 2, kind: 'poison' }, { x: 7, y: 4, kind: 'spike' }],
    rewards: [{ x: 4, y: 6, kind: 'gold', amount: 800 }, { x: 2, y: 7, kind: 'diamond', amount: 8 }]
  },
  stardust: {
    spawn: { x: 1, y: 9 }, exit: { x: 9, y: 1 },
    monsters: [{ x: 2, y: 2, tplId: 'n54' }, { x: 8, y: 2, tplId: 'n36' }, { x: 2, y: 8, tplId: 'n18' }, { x: 8, y: 8, tplId: 'n54' }, { x: 4, y: 1, tplId: 'n36' }],
    traps: [{ x: 5, y: 1, kind: 'poison' }, { x: 1, y: 5, kind: 'spike' }, { x: 9, y: 5, kind: 'warp' }, { x: 5, y: 9, kind: 'alarm' }, { x: 4, y: 8, kind: 'spike' }, { x: 2, y: 5, kind: 'poison' }, { x: 8, y: 5, kind: 'spike' }, { x: 6, y: 8, kind: 'warp' }],
    rewards: [{ x: 3, y: 1, kind: 'gold', amount: 600 }, { x: 7, y: 9, kind: 'gold', amount: 900 }, { x: 9, y: 2, kind: 'diamond', amount: 5 }]
  },
  mirror: {
    spawn: { x: 1, y: 9 }, exit: { x: 9, y: 1 },
    monsters: [{ x: 2, y: 3, tplId: 'n36' }, { x: 8, y: 3, tplId: 'n54' }, { x: 2, y: 7, tplId: 'n18' }, { x: 8, y: 7, tplId: 'n36' }],
    traps: [{ x: 4, y: 2, kind: 'spike' }, { x: 6, y: 2, kind: 'poison' }, { x: 4, y: 4, kind: 'warp' }, { x: 6, y: 4, kind: 'alarm' }, { x: 3, y: 7, kind: 'poison' }, { x: 7, y: 7, kind: 'spike' }],
    rewards: [{ x: 1, y: 1, kind: 'gold', amount: 700 }, { x: 9, y: 9, kind: 'gold', amount: 1000 }, { x: 6, y: 9, kind: 'diamond', amount: 6 }]
  },
  /* p88：霜庭迷阵 —— 中央密室由隐形墙封口，需绕外圈再钻进来 */
  frost: {
    spawn: { x: 1, y: 7 }, exit: { x: 7, y: 1 },
    monsters: [{ x: 5, y: 3, tplId: 'n36' }, { x: 3, y: 5, tplId: 'n54' }, { x: 6, y: 2, tplId: 'n18' }, { x: 7, y: 4, tplId: 'n36' }],
    traps: [{ x: 2, y: 2, kind: 'spike' }, { x: 4, y: 3, kind: 'poison' }, { x: 4, y: 5, kind: 'alarm' }, { x: 2, y: 6, kind: 'spike' }, { x: 6, y: 7, kind: 'warp' }, { x: 3, y: 4, kind: 'poison' }],
    rewards: [{ x: 1, y: 1, kind: 'gold', amount: 900 }, { x: 7, y: 7, kind: 'diamond', amount: 8 }]
  },
  /* p88：熔岩地窟 —— 五守卫 + 八机关，三箱分散在两条长路上 */
  ember: {
    spawn: { x: 1, y: 9 }, exit: { x: 9, y: 1 },
    monsters: [{ x: 4, y: 3, tplId: 'n54' }, { x: 6, y: 3, tplId: 'n36' }, { x: 4, y: 7, tplId: 'n36' }, { x: 6, y: 7, tplId: 'n54' }, { x: 5, y: 1, tplId: 'n18' }],
    traps: [{ x: 3, y: 3, kind: 'spike' }, { x: 7, y: 3, kind: 'poison' }, { x: 3, y: 7, kind: 'poison' }, { x: 7, y: 7, kind: 'spike' }, { x: 4, y: 1, kind: 'alarm' }, { x: 6, y: 1, kind: 'warp' }, { x: 5, y: 9, kind: 'alarm' }, { x: 4, y: 9, kind: 'spike' }],
    rewards: [{ x: 1, y: 1, kind: 'gold', amount: 1200 }, { x: 9, y: 9, kind: 'gold', amount: 1500 }, { x: 9, y: 2, kind: 'diamond', amount: 6 }]
  }
};
const TPL_META = [
  { id: 'bamboo', name: '竹林迷径', theme: 'bamboo', size: 9, recommendedLevel: 1, desc: '青竹遮径，草丛多、视野碎，适合初学布局', tags: ['草丛多', '绕路', '低视野'] },
  { id: 'ruin', name: '残垣回廊', theme: 'ruin', size: 9, recommendedLevel: 3, desc: '断墙夹道，隐形墙密集，走廊狭窄', tags: ['隐形墙', '窄走廊', '地刺'] },
  { id: 'mist', name: '雾隐花园', theme: 'mist', size: 9, recommendedLevel: 5, desc: '浓雾低视野，草丛藏怪，传送陷阱', tags: ['大雾', '藏怪', '传送'] },
  { id: 'stardust', name: '星屑地宫', theme: 'stardust', size: 11, recommendedLevel: 10, desc: '星屑铺满回廊，祭坛藏在环形墙后，机关与守卫更密', tags: ['11×11', '环形回廊', '星屑'] },
  { id: 'mirror', name: '镜影回廊', theme: 'mirror', size: 11, recommendedLevel: 10, desc: '左右镜像的长廊，镜面隐形墙把直路折成迷宫', tags: ['11×11', '镜面', '对称'] },
  { id: 'frost', name: '霜庭迷阵', theme: 'frost', size: 9, recommendedLevel: 8, desc: '霜墙围出中央密室，两道隐形墙封口，得先绕外圈再钻回来', tags: ['中央密室', '双向隐形墙', '高难 9×9'] },
  { id: 'ember', name: '熔岩地窟', theme: 'ember', size: 11, recommendedLevel: 12, desc: '四向断轴把主干道折成三段，五名守卫 + 八处机关层层设卡', tags: ['11×11', '断轴', '守卫密集'] }
];
const TPL_CODE = { '#': BASE.WALL, '.': BASE.FLOOR, 's': BASE.SECRET, 'g': BASE.GRASS };

function expandTemplate(meta) {
  const rows = TPL_ROWS[meta.id] || TPL_ROWS.bamboo;
  const obj = TPL_OBJECTS[meta.id] || TPL_OBJECTS.bamboo;
  const size = normSize(meta.size || rows.length);
  const tiles = rows.map(function (row) {
    return row.split('').map(function (ch) { return TPL_CODE[ch] == null ? BASE.FLOOR : TPL_CODE[ch]; });
  });
  const layout = {
    size: size, themeId: meta.theme, clearMode: 'all', tiles: tiles,
    spawn: { x: obj.spawn.x, y: obj.spawn.y }, exit: { x: obj.exit.x, y: obj.exit.y },
    monsters: obj.monsters.map(function (m, i) {
      const tpl = G.homeTemplate(m.tplId) || G.HOME_TPL[0];
      return { id: 'hm' + (i + 1), x: m.x, y: m.y, tplId: tpl.tplId, level: monsterLevel(meta.recommendedLevel, tpl.tier), tier: tpl.tier };
    }),
    traps: obj.traps.map(function (t, i) { return { id: 'ht' + (i + 1), x: t.x, y: t.y, kind: t.kind }; }),
    rewards: obj.rewards.map(function (r, i) { return { id: 'hr' + (i + 1), x: r.x, y: r.y, kind: r.kind, amount: r.amount }; })
  };
  return layout;
}
function templateList(ownerLevel) {
  const lv = Math.max(1, int(ownerLevel));
  return TPL_META.map(function (meta) {
    const layout = expandTemplate(meta);
    return {
      id: meta.id, name: meta.name, theme: meta.theme, size: layout.size,
      recommendedLevel: meta.recommendedLevel,
      desc: meta.desc, tags: meta.tags.slice(),
      locked: lv < meta.recommendedLevel || !sizeUnlocked(lv) && layout.size === SIZE_LARGE,
      lockReason: lv < meta.recommendedLevel ? ('需家园 Lv.' + meta.recommendedLevel)
        : (!sizeUnlocked(lv) && layout.size === SIZE_LARGE ? ('11×11 需家园 Lv.' + SIZE_LEVEL) : ''),
      tiles: layout.tiles, spawn: layout.spawn, exit: layout.exit,
      monsters: layout.monsters, traps: layout.traps, rewards: layout.rewards,
      counts: {
        walls: countBase(layout.tiles, BASE.WALL), secrets: countBase(layout.tiles, BASE.SECRET),
        grass: countBase(layout.tiles, BASE.GRASS), monsters: layout.monsters.length,
        traps: layout.traps.length, chests: layout.rewards.length
      }
    };
  });
}
function countBase(tiles, code) {
  let n = 0;
  const rows = (tiles && tiles.length) || 0;
  const cols = (tiles && tiles[0] && tiles[0].length) || 0;
  for (let y = 1; y < rows - 1; y++) for (let x = 1; x < cols - 1; x++) if (tiles[y] && tiles[y][x] === code) n++;
  return n;
}
function tileCost(tiles, layout) {
  const walls = countBase(tiles, BASE.WALL);
  const secrets = countBase(tiles, BASE.SECRET);
  const grass = countBase(tiles, BASE.GRASS);
  return walls * COST.wall + secrets * COST.secret + grass * COST.grass +
    (layout.traps || []).length * COST.trap + (layout.monsters || []).length * COST.monster +
    (layout.rewards || []).length * COST.chest;
}

/* ---------- 布局规范化与校验 ---------- */
function pointOf(v, fallback) {
  if (!v || typeof v !== 'object') return { x: fallback.x, y: fallback.y };
  return { x: int(v.x), y: int(v.y) };
}
function inBoard(x, y, size) {
  const n = normSize(size);
  return x >= 0 && y >= 0 && x < n && y < n;
}
function inInner(x, y, size) {
  const n = normSize(size);
  return x >= 1 && y >= 1 && x <= n - 2 && y <= n - 2;
}
/* p82：同一等级下按尺寸取预算与上限（11×11 放大，环境变量可配） */
function capsFor(level, size) {
  const lv = Math.max(1, int(level));
  const b = bonusOf(size);
  const secretBase = maxSecrets(lv);
  return {
    points: budgetFor(lv) + Math.round(budgetFor(lv) * b.budgetPct / 100),
    maxWalls: MAX_WALL + b.walls,
    maxSecrets: secretBase > 0 ? secretBase + b.secrets : 0,
    maxGrass: MAX_GRASS + b.grass,
    maxMonsters: maxMonsters(lv) + b.monsters,
    maxTraps: maxTraps(lv) + b.traps,
    maxChests: maxChests(lv) + b.chests
  };
}

/* 归一化：任何输入都返回可渲染的 layout + 错误/警告清单；publish=true 时附加发布门槛 */
function normalize(raw, ownerLevel, opt) {
  opt = opt || {};
  const lv = Math.max(1, int(ownerLevel));
  const src = (raw && typeof raw === 'object') ? raw : {};
  const errors = [];
  const warnings = [];

  /* 1. 尺寸：9×9 / 11×11 共用同一套瓦片与校验 */
  let size = normSize(src.size);
  if (src.size != null && SIZES.indexOf(int(src.size)) < 0) {
    errors.push({ field: 'size', code: 'SIZE_INVALID', msg: '家园仅支持 9×9 或 11×11（当前 ' + int(src.size) + '）' });
    size = SIZE_SMALL;
  }
  if (size === SIZE_LARGE && !sizeUnlocked(lv)) {
    errors.push({ field: 'size', code: 'SIZE_LOCKED', msg: '11×11 大宅邸需要家园 Lv.' + SIZE_LEVEL + '（当前 Lv.' + lv + '）' });
  }
  const n = size;
  const layout = defaultLayout(n);
  const budgetMax = capsFor(lv, n).points;
  const caps = capsFor(lv, n);
  layout.size = n;
  layout.themeId = (typeof src.themeId === 'string' && src.themeId) ? src.themeId.slice(0, 12) : 'bamboo';
  layout.clearMode = CLEAR_MODES.indexOf(src.clearMode) >= 0 ? src.clearMode : 'all';

  /* 2. 底层瓦片 */
  let tiles = null;
  if (Array.isArray(src.tiles) && src.tiles.length) {
    tiles = [];
    for (let y = 0; y < n; y++) {
      const rowSrc = Array.isArray(src.tiles[y]) ? src.tiles[y] : null;
      if (!rowSrc || rowSrc.length !== n) { tiles = null; break; }
      const row = [];
      for (let x = 0; x < n; x++) {
        const v = int(rowSrc[x]);
        if (v !== BASE.FLOOR && v !== BASE.WALL && v !== BASE.SECRET && v !== BASE.GRASS) { tiles = null; break; }
        row.push(v);
      }
      if (!tiles) break;
      tiles.push(row);
    }
  }
  if (!tiles) {
    if (src.tiles) errors.push({ field: 'tiles', code: 'TILE_INVALID', msg: '地形数据不合法，已回退默认空地' });
    tiles = defaultTiles(n);
  }
  /* 外圈永远是墙 */
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!inInner(x, y, n)) tiles[y][x] = BASE.WALL;
  }
  layout.tiles = tiles;
  const baseAt = (x, y) => (inBoard(x, y, n) ? tiles[y][x] : BASE.WALL);

  /* 3. 起点 / 终点 */
  const spawn = pointOf(src.spawn || src.start, defaultSpawn(n));
  const exit = pointOf(src.exit || src.end, defaultExit(n));
  layout.spawn = spawn; layout.exit = exit;
  const checkPoint = function (p, label, code, field) {
    if (!inInner(p.x, p.y, n)) {
      errors.push({ field: field, code: code, msg: label + '必须放在 ' + n + '×' + n + ' 外圈以内', cells: [p] });
      return;
    }
    const b = baseAt(p.x, p.y);
    if (b === BASE.WALL || b === BASE.SECRET) {
      errors.push({ field: field, code: code, msg: label + '不能放在墙 / 隐形墙上', cells: [p] });
    } else if (b === BASE.GRASS) {
      errors.push({ field: field, code: code, msg: label + '不能放在草丛里（避免开局/终点被遮挡）', cells: [p] });
    }
  };
  checkPoint(spawn, '起点', 'START_INVALID', 'spawn');
  checkPoint(exit, '终点', 'END_INVALID', 'exit');
  if (spawn.x === exit.x && spawn.y === exit.y) {
    errors.push({ field: 'spawn', code: 'START_INVALID', msg: '起点与终点不能在同一格', cells: [{ x: spawn.x, y: spawn.y }] });
  }

  /* 4. 对象层 */
  const used = {};
  const reserved = { [key(spawn.x, spawn.y)]: 1, [key(exit.x, exit.y)]: 1 };
  const takeCell = function (x, y, field, label) {
    if (!inInner(x, y, n)) {
      errors.push({ field: field, code: 'TILE_INVALID', msg: label + '位置超出家园范围', cells: [{ x: x, y: y }] });
      return false;
    }
    const b = baseAt(x, y);
    if (b === BASE.WALL || b === BASE.SECRET) {
      errors.push({ field: field, code: 'OBJECT_ON_WALL', msg: label + '不能放在墙 / 隐形墙上', cells: [{ x: x, y: y }] });
      return false;
    }
    if (reserved[key(x, y)]) {
      errors.push({ field: field, code: 'CELL_RESERVED', msg: '起点 / 终点格不能放物件', cells: [{ x: x, y: y }] });
      return false;
    }
    if (used[key(x, y)]) {
      errors.push({ field: field, code: 'CELL_TAKEN', msg: '同一格不能放置多个物件', cells: [{ x: x, y: y }] });
      return false;
    }
    used[key(x, y)] = 1;
    return true;
  };

  const mons = Array.isArray(src.monsters) ? src.monsters.slice(0, 40) : [];
  if (mons.length > caps.maxMonsters) {
    errors.push({ field: 'monsters', code: 'COUNT_LIMIT', msg: '怪物数量超出上限 ' + caps.maxMonsters + ' 只（当前 ' + mons.length + '），升级后解锁更多' });
  }
  let mIdx = 0;
  for (const m of mons) {
    if (mIdx >= caps.maxMonsters) break;
    const x = int(m && m.x), y = int(m && m.y);
    const field = 'monsters[' + mIdx + ']';
    if (!takeCell(x, y, field, '怪物')) continue;
    const tpl = G.homeTemplate(m && m.tplId);
    if (!tpl) { errors.push({ field: field, code: 'TILE_INVALID', msg: '怪物模板不存在', cells: [{ x: x, y: y }] }); continue; }
    mIdx++;
    layout.monsters.push({ id: 'hm' + mIdx, x: x, y: y, tplId: tpl.tplId, level: monsterLevel(lv, tpl.tier), tier: tpl.tier });
  }

  const traps = Array.isArray(src.traps) ? src.traps.slice(0, 60) : [];
  if (traps.length > caps.maxTraps) {
    errors.push({ field: 'traps', code: 'COUNT_LIMIT', msg: '机关数量超出上限 ' + caps.maxTraps + ' 个（当前 ' + traps.length + '），升级后解锁更多' });
  }
  let tIdx = 0;
  for (const t of traps) {
    if (tIdx >= caps.maxTraps) break;
    const x = int(t && t.x), y = int(t && t.y);
    const field = 'traps[' + tIdx + ']';
    if (!takeCell(x, y, field, '机关')) continue;
    const kind = TRAP_KINDS.indexOf(t && t.kind) >= 0 ? t.kind : 'spike';
    tIdx++;
    layout.traps.push({ id: 'ht' + tIdx, x: x, y: y, kind: kind });
  }

  const rewards = Array.isArray(src.rewards) ? src.rewards.slice(0, 30) : [];
  if (rewards.length > caps.maxChests) {
    errors.push({ field: 'rewards', code: 'COUNT_LIMIT', msg: '宝箱数量超出上限 ' + caps.maxChests + ' 个（当前 ' + rewards.length + '），升级后解锁更多' });
  }
  let rIdx = 0, poolGold = 0, poolDiamond = 0;
  for (const r of rewards) {
    if (rIdx >= caps.maxChests) break;
    const x = int(r && r.x), y = int(r && r.y);
    const field = 'rewards[' + rIdx + ']';
    if (!takeCell(x, y, field, '宝箱')) continue;
    const kind = (r && r.kind === 'diamond') ? 'diamond' : 'gold';
    const amount = int(r && r.amount);
    if (amount <= 0) { errors.push({ field: field, code: 'REWARD_AMOUNT', msg: '奖励数量必须大于 0', cells: [{ x: x, y: y }] }); continue; }
    if (kind === 'gold' && amount > CHEST_GOLD_MAX) {
      errors.push({ field: field, code: 'REWARD_AMOUNT', msg: '单个金币箱最多 ' + CHEST_GOLD_MAX, cells: [{ x: x, y: y }] });
      continue;
    }
    if (kind === 'diamond' && amount > CHEST_DIAMOND_MAX) {
      errors.push({ field: field, code: 'REWARD_AMOUNT', msg: '单个钻石箱最多 ' + CHEST_DIAMOND_MAX, cells: [{ x: x, y: y }] });
      continue;
    }
    rIdx++;
    if (kind === 'gold') poolGold += amount; else poolDiamond += amount;
    layout.rewards.push({ id: 'hr' + rIdx, x: x, y: y, kind: kind, amount: amount });
  }
  if (opt.publish) {
    if (!layout.rewards.length) errors.push({ field: 'rewards', code: 'REWARD_COUNT', msg: '至少放置 1 个通关宝箱' });
    if (poolGold > POOL_GOLD_MAX) errors.push({ field: 'rewards', code: 'REWARD_POOL', msg: '金币奖励总额不能超过 ' + POOL_GOLD_MAX });
    if (poolDiamond > POOL_DIAMOND_MAX) errors.push({ field: 'rewards', code: 'REWARD_POOL', msg: '钻石奖励总额不能超过 ' + POOL_DIAMOND_MAX });
  }

  /* 5. 数量与预算 */
  const counts = {
    walls: countBase(tiles, BASE.WALL), secrets: countBase(tiles, BASE.SECRET), grass: countBase(tiles, BASE.GRASS),
    monsters: layout.monsters.length, traps: layout.traps.length, chests: layout.rewards.length
  };
  if (counts.walls > caps.maxWalls) errors.push({ field: 'tiles', code: 'COUNT_LIMIT', msg: '墙最多 ' + caps.maxWalls + ' 格（当前 ' + counts.walls + '）' });
  if (counts.grass > caps.maxGrass) errors.push({ field: 'tiles', code: 'COUNT_LIMIT', msg: '草丛最多 ' + caps.maxGrass + ' 格（当前 ' + counts.grass + '）' });
  if (caps.maxSecrets <= 0 && counts.secrets > 0) {
    errors.push({ field: 'tiles', code: 'LEVEL_LOCKED', msg: '隐形墙需要家园 Lv.3 解锁', cells: secretCells(tiles) });
  } else if (counts.secrets > caps.maxSecrets) {
    errors.push({ field: 'tiles', code: 'COUNT_LIMIT', msg: '隐形墙最多 ' + caps.maxSecrets + ' 格（当前 ' + counts.secrets + '）' });
  }
  const usedPoints = tileCost(tiles, layout);
  if (usedPoints > budgetMax) {
    errors.push({ field: 'budget', code: 'BUDGET_EXCEEDED', msg: '建造点数 ' + usedPoints + ' / ' + budgetMax + ' 已超预算，先拆掉一些墙 / 草丛 / 机关' });
  }

  /* 6. 可达性：只把墙 / 隐形墙视为阻挡，起点必须能走到终点、宝箱与怪物 */
  const reach = new Set();
  const dist = new Map();
  const q = [[spawn.x, spawn.y]];
  if (inBoard(spawn.x, spawn.y, n)) { reach.add(key(spawn.x, spawn.y)); dist.set(key(spawn.x, spawn.y), 0); }
  while (q.length) {
    const cur = q.shift();
    const d0 = dist.get(key(cur[0], cur[1])) || 0;
    for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = cur[0] + d[0], ny = cur[1] + d[1];
      if (!inBoard(nx, ny, n)) continue;
      const b = baseAt(nx, ny);
      if (b === BASE.WALL || b === BASE.SECRET) continue;
      const k = key(nx, ny);
      if (reach.has(k)) continue;
      reach.add(k); dist.set(k, d0 + 1);
      q.push([nx, ny]);
    }
  }
  /* 封死提示：紧贴已探索区域的墙 / 隐形墙，就是「打通这里」的候选 */
  const sealedCells = [];
  for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) {
    const b = baseAt(x, y);
    if (b !== BASE.WALL && b !== BASE.SECRET) continue;
    if (reach.has(key(x + 1, y)) || reach.has(key(x - 1, y)) || reach.has(key(x, y + 1)) || reach.has(key(x, y - 1))) {
      sealedCells.push({ x: x, y: y, secret: b === BASE.SECRET });
    }
  }
  if (!reach.has(key(exit.x, exit.y))) {
    errors.push({
      field: 'exit', code: 'END_UNREACHABLE',
      msg: '起点到终点不可达：终点被墙封死，可打通高亮墙格',
      cells: [{ x: exit.x, y: exit.y }].concat(sealedCells.slice(0, 12)),
      sealed: sealedCells
    });
  }
  for (let i = 0; i < layout.rewards.length; i++) {
    const r = layout.rewards[i];
    if (!reach.has(key(r.x, r.y))) {
      errors.push({
        field: 'rewards[' + i + ']', code: 'CHEST_UNREACHABLE',
        msg: '宝箱不可达（位置 ' + (r.x + 1) + ',' + (r.y + 1) + '），先打通高亮墙格',
        cells: [{ x: r.x, y: r.y }].concat(sealedCells.slice(0, 12))
      });
    }
  }
  for (let i = 0; i < layout.monsters.length; i++) {
    const m = layout.monsters[i];
    if (!reach.has(key(m.x, m.y))) {
      errors.push({
        field: 'monsters[' + i + ']', code: 'MONSTER_UNREACHABLE',
        msg: '守卫不可达（位置 ' + (m.x + 1) + ',' + (m.y + 1) + '），先打通高亮墙格',
        cells: [{ x: m.x, y: m.y }].concat(sealedCells.slice(0, 12))
      });
    }
  }

  /* 7. 死路只警告不拦截 */
  for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) {
    const b = baseAt(x, y);
    if (b === BASE.WALL || b === BASE.SECRET) continue;
    if ((x === spawn.x && y === spawn.y) || (x === exit.x && y === exit.y)) continue;
    let nb = 0;
    for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const v = baseAt(x + d[0], y + d[1]);
      if (v !== BASE.WALL && v !== BASE.SECRET) nb++;
    }
    if (nb <= 1) {
      warnings.push({ code: 'DEAD_END', msg: '死路：位置 ' + (x + 1) + ',' + (y + 1) + ' 只有一条通路', cells: [{ x: x, y: y }] });
    }
  }

  return {
    ok: errors.length === 0,
    layout: layout,
    errors: errors,
    warnings: warnings,
    pathLen: reach.has(key(exit.x, exit.y)) ? (dist.get(key(exit.x, exit.y)) || 0) : 0,
    budget: {
      size: n,
      points: budgetMax, used: usedPoints,
      walls: counts.walls, maxWalls: caps.maxWalls,
      secrets: counts.secrets, maxSecrets: caps.maxSecrets,
      grass: counts.grass, maxGrass: caps.maxGrass,
      monsters: counts.monsters, maxMonsters: caps.maxMonsters,
      traps: counts.traps, maxTraps: caps.maxTraps,
      chests: counts.chests, maxChests: caps.maxChests,
      gold: poolGold, diamond: poolDiamond,
      chestGoldMax: CHEST_GOLD_MAX, chestDiamondMax: CHEST_DIAMOND_MAX,
      poolGoldMax: POOL_GOLD_MAX, poolDiamondMax: POOL_DIAMOND_MAX,
      cost: Object.assign({}, COST)
    }
  };
}
function secretCells(tiles) {
  const out = [];
  const rows = (tiles && tiles.length) || 0;
  const cols = (tiles && tiles[0] && tiles[0].length) || 0;
  for (let y = 1; y < rows - 1; y++) for (let x = 1; x < cols - 1; x++) if (tiles[y][x] === BASE.SECRET) out.push({ x: x, y: y });
  return out;
}

/* 模板套用：超预算/超数量时按 草丛→陷阱→可选怪→宝箱 裁剪，不删起点/终点 */
function applyTemplateLayout(tplId, ownerLevel) {
  const meta = TPL_META.find(function (t) { return t.id === tplId; });
  if (!meta) return err('TEMPLATE_NOT_FOUND', '模板不存在');
  const lv = Math.max(1, int(ownerLevel));
  const layout = expandTemplate(meta);
  const trimmed = [];
  if (lv < meta.recommendedLevel) {
    return err('LEVEL_LOCKED', '该模板需要家园 Lv.' + meta.recommendedLevel + '（当前 Lv.' + lv + '）', { needLevel: meta.recommendedLevel });
  }
  if (layout.size === SIZE_LARGE && !sizeUnlocked(lv)) {
    return err('SIZE_LOCKED', '11×11 大宅邸需要家园 Lv.' + SIZE_LEVEL + '（当前 Lv.' + lv + '）', { needLevel: SIZE_LEVEL });
  }
  const n = layout.size;
  const budgetMax = capsFor(lv, n).points;
  const caps = capsFor(lv, n);
  const trim = function (type, n2) {
    if (!n2) return;
    const hit = trimmed.find(function (t) { return t.type === type; });
    if (hit) hit.count += n2; else trimmed.push({ type: type, count: n2 });
  };
  /* 先算地形超量（模板自带数量通常不超，但保留通用裁剪） */
  const maxG = caps.maxGrass, maxS = caps.maxSecrets;
  let grassExtra = Math.max(0, countBase(layout.tiles, BASE.GRASS) - maxG);
  for (let y = 1; y < n - 1 && grassExtra > 0; y++) for (let x = 1; x < n - 1 && grassExtra > 0; x++) {
    if (!(x === layout.spawn.x && y === layout.spawn.y) && !(x === layout.exit.x && y === layout.exit.y) && layout.tiles[y][x] === BASE.GRASS) {
      layout.tiles[y][x] = BASE.FLOOR; grassExtra--;
    }
  }
  if (grassExtra) trim('grass', grassExtra);
  let secretExtra = Math.max(0, countBase(layout.tiles, BASE.SECRET) - maxS);
  if (secretExtra > 0) {
    for (let y = 1; y < n - 1 && secretExtra > 0; y++) for (let x = 1; x < n - 1 && secretExtra > 0; x++) {
      if (layout.tiles[y][x] === BASE.SECRET) { layout.tiles[y][x] = BASE.FLOOR; secretExtra--; }
    }
    if (secretExtra) trim('secret', secretExtra);
  }
  /* 预算仍超：草丛→地面 */
  let guard = 0;
  while (tileCost(layout.tiles, layout) > budgetMax && guard++ < 200) {
    let done = false;
    for (let y = 1; y < n - 1 && !done; y++) for (let x = 1; x < n - 1 && !done; x++) {
      if (layout.tiles[y][x] === BASE.GRASS && (x !== layout.spawn.x || y !== layout.spawn.y) && (x !== layout.exit.x || y !== layout.exit.y)) {
        layout.tiles[y][x] = BASE.FLOOR; trim('grass', 1); done = true;
      }
    }
    if (!done) break;
  }
  /* 陷阱超数量或预算 */
  while (layout.traps.length > caps.maxTraps || (tileCost(layout.tiles, layout) > budgetMax && layout.traps.length)) {
    layout.traps.pop(); trim('trap', 1);
    if (layout.traps.length === 0) break;
  }
  /* 可选怪：至少留 1 只，超预算时逐只裁剪 */
  while (layout.monsters.length > caps.maxMonsters || (tileCost(layout.tiles, layout) > budgetMax && layout.monsters.length > 1)) {
    layout.monsters.pop(); trim('monster', 1);
    if (layout.monsters.length <= 1 && tileCost(layout.tiles, layout) <= budgetMax) break;
  }
  /* 宝箱：至少留 1 个 */
  while (layout.rewards.length > caps.maxChests || (tileCost(layout.tiles, layout) > budgetMax && layout.rewards.length > 1)) {
    layout.rewards.pop(); trim('chest', 1);
    if (layout.rewards.length <= 1 && tileCost(layout.tiles, layout) <= budgetMax) break;
  }
  const r = normalize(layout, lv, { publish: false });
  return {
    ok: true, layout: r.layout, trimmed: trimmed, needLevel: meta.recommendedLevel,
    budget: r.budget, warnings: r.warnings, errors: r.errors,
    source: { id: meta.id, name: meta.name, theme: meta.theme }
  };
}

/* ---------- 草丛显形：邻 1 格（切比雪夫）才下发草丛中的物件 ---------- */
function grassHidden(tiles, x, y) {
  return !!(tiles && tiles[y] && tiles[y][x] === BASE.GRASS);
}
function revealedAt(tiles, x, y, px, py) {
  if (!grassHidden(tiles, x, y)) return true;
  return Math.max(Math.abs(x - px), Math.abs(y - py)) <= 1;
}
function visibilityAt(tiles, pos) {
  const out = {};
  const rows = (tiles && tiles.length) || 0;
  const cols = (tiles && tiles[0] && tiles[0].length) || 0;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    out[key(x, y)] = revealedAt(tiles, x, y, pos.x, pos.y);
  }
  return out;
}

class HomeManager {
  constructor(hall) {
    this.hall = hall;
    this.floors = new Map();      // visitId -> Floor（访客个人实例）
    this.seq = 0;
    this.lastCommentAt = new Map(); // p88：pid -> 最近留言时间（内存防连发）
  }
  wallet() { return this.hall.wallet; }
  ownerLevel(pid) { return Math.max(1, int(leveling.ensureProfile(pid).level)); }

  /* 读取或创建家园记录（首次访问生成默认空地） */
  ensure(pid) {
    let home = store.homeOf(pid);
    if (home) {
      if (!home.draft) home.draft = defaultLayout();
      if (!home.layout) home.layout = null;
      if (!home.escrow) home.escrow = { gold: 0, diamond: 0, remainingGold: 0, remainingDiamond: 0, fundedAt: 0 };
      return home;
    }
    const prof = store.profile(pid);
    const now = Date.now();
    home = {
      pid: pid,
      name: (prof.name || '旅人') + '的家园',
      status: 'draft',
      version: 0,
      draft: defaultLayout(),
      layout: null,
      themeId: 'bamboo',
      escrow: { gold: 0, diamond: 0, remainingGold: 0, remainingDiamond: 0, fundedAt: 0 },
      rules: { minLevel: VISIT_LEVEL, clearRule: 'all' },
      stats: { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0, likes: 0, bestMs: 0 },
      publishedAt: 0, updatedAt: now, createdAt: now
    };
    store.homeSave(home);
    return home;
  }
  view(home, viewerPid) {
    const mine = home.pid === viewerPid;
    const lv = this.ownerLevel(home.pid);
    const prof = store.profile(home.pid);
    const shown = (mine ? (home.draft || defaultLayout()) : home.layout) || defaultLayout();
    const r = normalize(shown, lv, { publish: false });
    const likeStat = store.homeLikeStat(home.pid);
    const comments = store.homeCommentsOf(home.pid);
    return {
      pid: home.pid, name: home.name, status: home.status, version: home.version,
      ownerName: prof.name || '旅人', level: lv,
      themeId: shown.themeId || home.themeId || 'bamboo',
      clearMode: shown.clearMode || 'all',
      size: r.layout.size, cols: r.layout.size, rows: r.layout.size,
      sizeLevel: SIZE_LEVEL, sizeUnlocked: sizeUnlocked(lv),
      budgetPoints: r.budget.points, budget: r.budget,
      maxMonsters: r.budget.maxMonsters, maxTraps: r.budget.maxTraps,
      escrow: {
        gold: int(home.escrow.gold), diamond: int(home.escrow.diamond),
        remainingGold: int(home.escrow.remainingGold), remainingDiamond: int(home.escrow.remainingDiamond)
      },
      stats: home.stats || { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0 },
      /* p88：点赞数 / 留言（只有园主本人拿到完整列表，访客只看计数） */
      social: {
        likes: Math.max(int(home.stats && home.stats.likes), int(likeStat.count)),
        myLike: likeStat.voters[viewerPid] === today(),
        commentCount: comments.length,
        rows: mine ? this.commentRows(home.pid, viewerPid) : []
      },
      counts: { monsters: r.budget.monsters, traps: r.budget.traps, rewards: r.budget.chests },
      warnings: r.warnings, errors: mine ? r.errors : [],
      layoutHash: hashLayout(shown, lv),
      // 完整布局只给园主本人；他人只看概览
      draft: mine ? cloneLayout(shown) : null,
      publishedAt: home.publishedAt || 0, updatedAt: home.updatedAt || 0,
      mine: mine
    };
  }
  caps(viewerPid) {
    const prof = store.profile(viewerPid) || {};
    const lv = this.ownerLevel(viewerPid);
    const day = today();
    const same = prof.homeDay === day;
    const small = capsFor(lv, SIZE_SMALL), large = capsFor(lv, SIZE_LARGE);
    return {
      publishLevel: PUBLISH_LEVEL, visitLevel: VISIT_LEVEL, level: lv,
      sizeLevel: SIZE_LEVEL, sizeUnlocked: sizeUnlocked(lv),
      quickLevel: QUICK_LEVEL, quickUnlocked: lv <= QUICK_LEVEL,
      sizes: SIZES.slice(),
      bySize: { 9: Object.assign({ size: SIZE_SMALL }, small), 11: Object.assign({ size: SIZE_LARGE }, large) },
      chestGoldMax: CHEST_GOLD_MAX, chestDiamondMax: CHEST_DIAMOND_MAX,
      poolGoldMax: POOL_GOLD_MAX, poolDiamondMax: POOL_DIAMOND_MAX,
      visitsPerDay: VISITS_PER_DAY,
      dailyGold: DAILY_GOLD, dailyDiamond: DAILY_DIAMOND,
      cols: COLS, rows: ROWS,
      budget: small.points,
      maxWalls: small.maxWalls, maxSecrets: small.maxSecrets, maxGrass: small.maxGrass,
      maxMonsters: small.maxMonsters, maxTraps: small.maxTraps, maxChests: small.maxChests,
      costs: Object.assign({}, COST),
      trapKinds: TRAP_KINDS.slice(),
      /* p88：点赞 / 留言额度（客户端据此显示剩余次数与字数上限） */
      likeDayMax: LIKE_DAY_MAX, commentMax: COMMENT_MAX, commentGapMs: COMMENT_GAP_MS,
      rankTop: RANK_TOP,
      themes: TPL_META.map(function (t) { return { id: t.id, name: t.name, size: t.size }; }),
      templates: templateList(lv),
      used: {
        visits: same ? Object.keys(prof.homeVisitHomes || {}).length : 0,
        gold: same ? int(prof.homeGoldDay) : 0,
        diamond: same ? int(prof.homeDiamondDay) : 0
      },
      monsters: G.HOME_TPL.map(t => ({ tplId: t.tplId, name: t.name, tier: t.tier, level: t.level })),
      spawn: SPAWN, exit: EXIT
    };
  }
  touchDay(prof) {
    const day = today();
    if (prof.homeDay !== day) {
      prof.homeDay = day;
      prof.homeVisitHomes = {};
      prof.homeClaimHomes = {};
      prof.homeGoldDay = 0;
      prof.homeDiamondDay = 0;
      prof.homePublishCount = 0;
    }
    return day;
  }

  /* ---------- 园主：草稿 / 校验 / 发布 / 下架 / 模板 ---------- */
  saveDraft(pid, raw) {
    const home = this.ensure(pid);
    const lv = this.ownerLevel(pid);
    const r = normalize(raw, lv, { pid: pid, publish: false });
    home.draft = r.layout;
    home.themeId = r.layout.themeId;
    home.updatedAt = Date.now();
    store.homeSave(home);
    return { ok: true, budget: r.budget, errors: r.errors, warnings: r.warnings, draft: cloneLayout(home.draft) };
  }
  validate(pid, raw) {
    const home = this.ensure(pid);
    const lv = this.ownerLevel(pid);
    const src = raw || home.draft;
    const r = normalize(src, lv, { pid: pid, publish: true });
    if (lv < PUBLISH_LEVEL) {
      r.errors.unshift({ field: 'level', code: 'LEVEL_LOCKED', msg: '发布家园需要等级 ≥ ' + PUBLISH_LEVEL });
      r.ok = false;
    }
    return { ok: r.ok, errors: r.errors, warnings: r.warnings, budget: r.budget };
  }
  templates(pid) {
    return templateList(this.ownerLevel(pid));
  }
  applyTemplate(pid, templateId) {
    const home = this.ensure(pid);
    const lv = this.ownerLevel(pid);
    const r = applyTemplateLayout(String(templateId || ''), lv);
    if (!r.ok) return r;
    home.draft = r.layout;
    home.themeId = r.layout.themeId;
    home.updatedAt = Date.now();
    store.homeSave(home);
    return Object.assign({ home: this.view(home, pid), draft: cloneLayout(r.layout) }, r);
  }
  publish(pid, raw, name) {
    const home = this.ensure(pid);
    const prof = leveling.ensureProfile(pid);
    if (prof.level < PUBLISH_LEVEL) return err('LEVEL_LOCKED', '发布家园需要等级 ≥ ' + PUBLISH_LEVEL);
    const st = store.profile(pid);
    if (!st.walletImportedAt) return err('E_WALLET', '钱包尚未迁移到服务端，请重新登录后再试');
    const now = Date.now();
    const day = this.touchDay(st);
    if (st.homePublishAt && now - st.homePublishAt < PUBLISH_COOLDOWN_MS) {
      return err('RATE_LIMIT', '发布过于频繁，请 ' + Math.ceil((PUBLISH_COOLDOWN_MS - (now - st.homePublishAt)) / 1000) + ' 秒后再试');
    }
    if (int(st.homePublishCount) >= PUBLISH_DAY_MAX) return err('RATE_LIMIT', '今日发布次数已用完');
    const lv = this.ownerLevel(pid);
    const r = normalize(raw || home.draft, lv, { pid: pid, publish: true });
    if (!r.ok) {
      return err(r.errors.some(e => e.code === 'BUDGET_EXCEEDED') ? 'BUDGET_EXCEEDED' : 'LAYOUT_INVALID',
        r.errors[0] ? r.errors[0].msg : '布局校验未通过', { errors: r.errors, warnings: r.warnings, budget: r.budget });
    }
    const poolGold = r.budget.gold, poolDiamond = r.budget.diamond;
    // 重新发布：先扣本次托管，成功后再退回旧版本剩余托管，避免扣款失败把旧托管也清掉
    const debit = this.wallet().debit(pid, { gold: poolGold, diamond: poolDiamond }, 'home_fund', home.pid);
    if (!debit.ok) {
      return err('E_HOME_ESCROW', debit.code === 'NO_DIAMOND' ? '钻石余额不足（需 ' + poolDiamond + '）' : '金币余额不足（需 ' + poolGold + '）',
        { wallet: debit.state });
    }
    if (home.status === 'published') {
      this.refund(home, 'republish');
    }
    home.name = String(name || home.name || (st.name || '旅人') + '的家园').slice(0, 12);
    home.status = 'published';
    home.version = int(home.version) + 1;
    home.layout = cloneLayout(r.layout);
    home.draft = cloneLayout(r.layout);
    home.themeId = r.layout.themeId;
    home.layoutHash = hashLayout(home.layout, lv);
    home.escrow = {
      gold: poolGold, diamond: poolDiamond,
      remainingGold: poolGold, remainingDiamond: poolDiamond, fundedAt: now
    };
    home.publishedAt = now;
    home.updatedAt = now;
    store.homeSave(home);
    store.updateProfile(pid, { homePublishAt: now, homePublishCount: int(st.homePublishCount) + 1, homeDay: day });
    store.homeJournalAdd({
      type: 'publish', homePid: pid, version: home.version, gold: poolGold, diamond: poolDiamond,
      monsters: r.budget.monsters, rewards: r.budget.chests
    });
    store.flush();
    console.log('[home] publish pid=' + pid + ' v' + home.version + ' gold=' + poolGold + ' diamond=' + poolDiamond);
    return { ok: true, home: this.view(home, pid), wallet: this.wallet().state(pid), escrow: home.escrow };
  }
  refund(home, reason) {
    if (!home || !home.escrow) return { gold: 0, diamond: 0 };
    const gold = Math.max(0, int(home.escrow.remainingGold));
    const diamond = Math.max(0, int(home.escrow.remainingDiamond));
    home.escrow.remainingGold = 0;
    home.escrow.remainingDiamond = 0;
    if (gold || diamond) {
      this.wallet().credit(home.pid, { gold: gold, diamond: diamond }, 'home_refund', home.pid);
      store.homeJournalAdd({ type: 'refund', homePid: home.pid, reason: reason || '', gold: gold, diamond: diamond });
    }
    return { gold: gold, diamond: diamond };
  }
  unpublish(pid) {
    const home = this.ensure(pid);
    if (home.status !== 'published') return err('E_HOME_NOT_FOUND', '家园尚未发布');
    const refund = this.refund(home, 'unpublish');
    home.status = 'disabled';
    home.updatedAt = Date.now();
    store.homeSave(home);
    store.homeJournalAdd({ type: 'unpublish', homePid: pid, gold: refund.gold, diamond: refund.diamond });
    store.flush();
    return { ok: true, refund: refund, home: this.view(home, pid), wallet: this.wallet().state(pid) };
  }

  /* ---------- 访客：进入 / 离开 ---------- */
  enter(session, homePid) {
    const pid = session && session.pid;
    if (!pid) return err('E_BUSY', '尚未登录');
    const target = String(homePid || '');
    const home = store.homeOf(target);
    const mine = target === pid;
    if (!home) return err('E_HOME_NOT_FOUND', '家园不存在');
    if (!mine && home.status !== 'published') return err('E_HOME_DISABLED', '该家园未发布或已下架');
    const lv = this.ownerLevel(pid);
    if (!mine && lv < VISIT_LEVEL) return err('LEVEL_LOCKED', '进入他人家园需要等级 ≥ ' + VISIT_LEVEL);
    const p = this.hall.players.get(pid) || this.hall.makePlayer(session, {});
    if (!p) return err('E_BUSY', '请先进入联机大厅');
    if (p.battleId) return err('E_BUSY', '战斗中无法进入家园');
    /* p76：重连后必须把玩家重新绑定到当前连接，否则 step / take 会落到旧 session */
    p.session = session;

    const st = store.profile(pid);
    const day = this.touchDay(st);
    if (!mine) {
      const homes = st.homeVisitHomes || (st.homeVisitHomes = {});
      if (!homes[target] && Object.keys(homes).length >= VISITS_PER_DAY) {
        return err('VISIT_LIMIT', '今日已逛 ' + VISITS_PER_DAY + ' 个家园，明天再来吧');
      }
      homes[target] = 1;
      store.updateProfile(pid, { homeDay: day, homeVisitHomes: homes });
    }
    // 园主每日访客上限
    if (!mine) {
      let count = 0;
      for (const v of store.homeVisitsAll()) {
        if (v && v.homePid === target && v.day === day && !v.preview) count++;
      }
      if (count >= HOME_VISITORS_PER_DAY) return err('E_HOME_LIMIT', '该家园今日访客已满，明天再来吧');
    }
    // 同日同家园复用未结束的访客实例（断线 10 分钟内重连保持击杀/领取进度）
    // p76：布局版本变化后必须开新实例，避免访客还在走旧地图
    const shown = mine ? (home.draft || home.layout || defaultLayout()) : (home.layout || defaultLayout());
    const visitHash = hashLayout(shown, this.ownerLevel(target));
    let visit = store.homeVisitsOf(pid).find(function (v) {
      return v && v.homePid === target && v.day === day && v.state === 'active' && v.layoutHash === visitHash;
    }) || null;
    if (!visit) {
      this.seq++;
      const id = 'hv_' + Date.now().toString(36) + '_' + this.seq;
      visit = {
        id: id, homePid: target, visitorPid: pid, visitorName: st.name || p.name || '旅人',
        day: day, version: int(home.version), layoutHash: visitHash,
        enteredAt: Date.now(), leftAt: 0, state: 'active',
        killed: [], claimed: {}, claimedRound: false, triggered: [],
        rewardGranted: { gold: 0, diamond: 0 }, result: '',
        preview: !!mine,
        snapshot: {
          name: home.name, ownerName: store.profile(target).name || '旅人',
          layout: cloneLayout(shown)
        }
      };
      store.homeVisitAdd(visit);
      home.stats = home.stats || { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0 };
      if (!mine) {
        home.stats.visitsTotal = int(home.stats.visitsTotal) + 1;
        store.homeSave(home);
      }
      store.homeJournalAdd({ type: 'enter', homePid: target, visitId: id, visitorPid: pid, preview: !!mine });
      store.flush();
    }
    // 已存在实例：直接复用；否则新建家园楼层
    let floor = this.floors.get(visit.id);
    if (!floor) {
      floor = new this.hall.FloorCtor(this.hall, 1, this.hall.cycleNow(), 'turn', { home: this.floorHome(home, visit) });
      floor.key = 'home:' + visit.id;
      this.floors.set(visit.id, floor);
    }
    if (p.teamId) this.hall.leaveTeam(p, true);
    this.hall.detach(session);
    this.hall.moveInto(p, floor);
    session.floorRef = floor;
    p.mode = 'turn';
    session.mode = 'turn';
    const progress = this.progressOf(home, visit, floor);
    return {
      ok: true, visitId: visit.id, homePid: target, preview: !!mine,
      name: home.name, ownerName: store.profile(target).name || '旅人',
      progress: progress, you: { x: p.x, y: p.y },
      daily: {
        visitsLeft: Math.max(0, VISITS_PER_DAY - Object.keys(store.profile(pid).homeVisitHomes || {}).length),
        goldLeft: Math.max(0, DAILY_GOLD - int(store.profile(pid).homeGoldDay)),
        diamondLeft: Math.max(0, DAILY_DIAMOND - int(store.profile(pid).homeDiamondDay))
      }
    };
  }
  floorHome(home, visit) {
    const snap = visit.snapshot || {};
    const layout = snap.layout || home.layout || defaultLayout();
    return {
      ownerPid: home.pid, ownerName: snap.ownerName || store.profile(home.pid).name || '旅人',
      name: home.name, visitId: visit.id, preview: !!visit.preview,
      layout: layout, layoutHash: visit.layoutHash || home.layoutHash || '',
      killed: visit.killed.slice(), claimed: Object.assign({}, visit.claimed),
      triggered: (visit.triggered || []).slice(),
      progress: this.progressOf(home, visit, null)
    };
  }
  progressOf(home, visit, floor) {
    const snap = visit.snapshot || {};
    const layout = snap.layout || {};
    const total = (layout.monsters || []).length;
    const rewards = (layout.rewards || []).flatMap(function (r) {
      return [{ id: r.id, kind: r.kind, amount: r.amount, claimed: !!visit.claimed[r.id], x: r.x, y: r.y }];
    });
    const claimedCount = Object.keys(visit.claimed || {}).length;
    return {
      visitId: visit.id, killed: (visit.killed || []).length, total: total,
      cleared: (visit.killed || []).length >= total,
      ended: (visit.killed || []).length >= total,
      rewards: rewards, claimed: claimedCount, preview: !!visit.preview,
      clearMode: layout.clearMode || 'all',
      exit: layout.exit || defaultExit(layout.size), spawn: layout.spawn || defaultSpawn(layout.size),
      elapsed: Math.max(0, (visit.leftAt || Date.now()) - (visit.enteredAt || Date.now()))
    };
  }
  onStep(visitId, trapId) {
    const visit = store.homeVisitOf(visitId);
    if (!visit || visit.state !== 'active') return null;
    if (!Array.isArray(visit.triggered)) visit.triggered = [];
    if (visit.triggered.indexOf(trapId) < 0) visit.triggered.push(trapId);
    store.homeVisitUpdate(visitId, visit);
    return visit;
  }
  leave(pid, result) {
    const p = this.hall.players.get(pid);
    const session = p && p.session;
    if (!p || !p.floor || !p.floor.home) return err('E_HOME_NOT_FOUND', '你不在家园中');
    const visitId = p.floor.home.visitId;
    const visit = store.homeVisitOf(visitId);
    const home = store.homeOf(p.floor.home.ownerPid);
    if (visit && visit.state === 'active') {
      const layout = (visit.snapshot && visit.snapshot.layout) || {};
      const total = (layout.monsters || []).length;
      const cleared = (visit.killed || []).length >= total;
      visit.state = (result === 'cleared' || cleared) ? 'cleared' : (result === 'failed' ? 'failed' : 'left');
      visit.leftAt = Date.now();
      visit.result = result || visit.state;
      store.homeVisitUpdate(visitId, visit);
      if (home && visit.state === 'cleared' && !visit.preview) {
        home.stats = home.stats || { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0, likes: 0, bestMs: 0 };
        home.stats.clearsTotal = int(home.stats.clearsTotal) + 1;
        /* p88：记录最快通关用时（排行按这个字段，重启后仍按家园快照统计） */
        const ms = Math.max(0, int(visit.leftAt) - int(visit.enteredAt));
        if (ms > 0 && (int(home.stats.bestMs) <= 0 || ms < int(home.stats.bestMs))) home.stats.bestMs = ms;
        store.homeSave(home);
      }
      store.homeJournalAdd({ type: 'leave', homePid: visit.homePid, visitId: visitId, result: visit.result });
      store.flush();
    }
    const floor = this.floors.get(visitId);
    this.floors.delete(visitId);
    if (session) this.hall.leaveFloor(session);
    if (floor) { try { floor.destroy(); } catch (e) {} }
    return { ok: true, visitId: visitId, result: visit ? visit.result : result, progress: visit ? this.progressOf(home || {}, visit, null) : null };
  }
  /* 掉线/换层等非主动离开：保留实例，允许 10 分钟内重连回到原进度 */
  keepVisit(visitId) {
    const floor = this.floors.get(visitId);
    if (!floor) return;
    if (!floor.players.size) {
      this.floors.delete(visitId);
      try { floor.destroy(); } catch (e) {}
    }
  }
  /* 实例回收：无人在线且超过 10 分钟的访客实例标记过期并销毁 */
  tick(now) {
    for (const entry of Array.from(this.floors.entries())) {
      const visitId = entry[0], floor = entry[1];
      let online = false;
      for (const p of floor.players.values()) {
        if (p.ws && !p.ws.closed) { online = true; break; }
      }
      if (online) {
        // 有人在线：推进楼层心跳（快照/倒地恢复），与大厅楼层一致
        try { floor.tick(now); } catch (e) {}
        continue;
      }
      const visit = store.homeVisitOf(visitId);
      if (visit && visit.state === 'active' && now - (visit.enteredAt || 0) <= VISIT_EXPIRE_MS) continue;
      this.floors.delete(visitId);
      if (visit && visit.state === 'active') {
        store.homeVisitUpdate(visitId, { state: 'expired', leftAt: now, result: 'expired' });
      }
      // 清理挂在这层上的离线玩家，避免大厅残留
      for (const p of floor.players.values()) {
        if (p.bot) continue;
        this.hall.players.delete(p.pid);
        const s = p.session;
        if (s && s.floorRef === floor) { s.floorRef = null; s.inHall = true; }
        p.floor = null;
      }
      try { floor.destroy(); } catch (e) {}
    }
  }

  /* ---------- 战斗击杀 / 领取 ---------- */
  onKill(visitId, monsterId) {
    const visit = store.homeVisitOf(visitId);
    if (!visit || visit.state !== 'active') return null;
    if (!Array.isArray(visit.killed)) visit.killed = [];
    if (visit.killed.indexOf(monsterId) < 0) visit.killed.push(monsterId);
    const total = ((visit.snapshot && visit.snapshot.layout && visit.snapshot.layout.monsters) || []).length;
    const cleared = (visit.killed || []).length >= total;
    store.homeVisitUpdate(visitId, visit);
    store.homeJournalAdd({ type: 'kill', homePid: visit.homePid, visitId: visitId, monster: monsterId, killed: visit.killed.length, total: total });
    const floor = this.floors.get(visitId);
    const progress = this.progressOf({}, visit, null);
    if (floor) {
      floor.home.progress = progress;
      floor.broadcast({ t: 'homeProgress', visitId: visitId, killed: progress.killed, total: total, cleared: cleared, rewards: progress.rewards });
      /* 清怪完成：终点封印解除 */
      if (cleared) {
        floor.broadcast({ t: 'homeCleared', visitId: visitId, total: total });
        this.unseal(visit);
      }
    }
    return progress;
  }
  /* 终点封印：把出口格在楼层里解锁（视觉上由客户端播门光） */
  unseal(visit) {
    const floor = this.floors.get(visit && visit.id);
    if (!floor) return;
    const layout = visit.snapshot && visit.snapshot.layout;
    const exit = (layout && layout.exit) || defaultExit(layout && layout.size);
    if (floor.mons) {
      for (const m of floor.mons.values()) if (m.dead && m.x === exit.x && m.y === exit.y) m.dead = true;
    }
  }
  claim(pid, visitId, rewardId) {
    const visit = store.homeVisitOf(visitId);
    if (!visit || visit.visitorPid !== pid) return err('E_HOME_NOT_FOUND', '访客实例不存在');
    if (visit.preview) return err('E_HOME_OWN', '预演模式不发奖励');
    if (visit.state !== 'active' && visit.state !== 'cleared') return err('E_HOME_NOT_FOUND', '本次挑战已结束');
    const layout = (visit.snapshot && visit.snapshot.layout) || {};
    const monsters = layout.monsters || [];
    const rewards = layout.rewards || [];
    const reward = rewards.find(function (r) { return r.id === rewardId; });
    if (!reward) return err('E_HOME_NOT_FOUND', '奖励箱不存在');
    if ((visit.killed || []).length < monsters.length) {
      return err('E_HOME_NOT_CLEARED', '终点仍被封印，还有 ' + (monsters.length - (visit.killed || []).length) + ' 只守卫');
    }
    visit.claimed = visit.claimed || {};
    if (visit.claimed[rewardId]) return err('E_HOME_CLAIMED', '这个宝箱已经领取过了');
    const home = store.homeOf(visit.homePid);
    if (!home || (home.status !== 'published' && home.status !== 'disabled')) return err('E_HOME_DISABLED', '该家园已下架');
    const st = store.profile(pid);
    const day = this.touchDay(st);
    const claims = st.homeClaimHomes || (st.homeClaimHomes = {});
    // 同一家园每天只能领一轮（本轮可领多个宝箱）
    if (claims[visit.homePid] && !visit.claimedRound) {
      return err('VISIT_LIMIT', '今日已领取过这个家园的奖励，明天再来');
    }
    const escrow = home.escrow || {};
    const isGold = reward.kind === 'gold';
    const remainTotal = isGold ? int(escrow.remainingGold) : int(escrow.remainingDiamond);
    if (remainTotal < int(reward.amount)) {
      return err('E_HOME_ESCROW', '奖励已被其他访客领完');
    }
    // 每日收益上限：超出部分不发，托管只扣实际发放
    const usedDay = isGold ? int(st.homeGoldDay) : int(st.homeDiamondDay);
    const capDay = isGold ? DAILY_GOLD : DAILY_DIAMOND;
    let grant = Math.min(int(reward.amount), Math.max(0, capDay - usedDay));
    const capped = grant < int(reward.amount);
    if (grant <= 0) {
      return err('REWARD_CAPPED', '今日家园' + (isGold ? '金币' : '钻石') + '收益已达上限 ' + capDay);
    }
    const amount = isGold ? { gold: grant, diamond: 0 } : { gold: 0, diamond: grant };
    const credit = this.wallet().credit(pid, amount, 'home_reward', visitId + ':' + rewardId);
    if (!credit.ok) return err('E_HOME_ESCROW', '领取失败，请稍后重试');
    // 扣减托管 + 记录领取（先发后扣，失败已在上一步返回）
    if (isGold) escrow.remainingGold = Math.max(0, int(escrow.remainingGold) - grant);
    else escrow.remainingDiamond = Math.max(0, int(escrow.remainingDiamond) - grant);
    home.stats = home.stats || { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0 };
    home.stats.claimsTotal = int(home.stats.claimsTotal) + 1;
    home.updatedAt = Date.now();
    store.homeSave(home);
    visit.claimed[rewardId] = Date.now();
    visit.claimedRound = true;
    visit.rewardGranted = visit.rewardGranted || { gold: 0, diamond: 0 };
    if (isGold) visit.rewardGranted.gold = int(visit.rewardGranted.gold) + grant;
    else visit.rewardGranted.diamond = int(visit.rewardGranted.diamond) + grant;
    store.homeVisitUpdate(visitId, visit);
    claims[visit.homePid] = 1;
    const patch = { homeDay: day, homeClaimHomes: claims };
    if (isGold) patch.homeGoldDay = usedDay + grant; else patch.homeDiamondDay = usedDay + grant;
    store.updateProfile(pid, patch);
    store.homeJournalAdd({
      type: 'claim', homePid: visit.homePid, visitId: visitId, rewardId: rewardId,
      kind: reward.kind, amount: grant, full: int(reward.amount), capped: capped,
      remainingGold: int(escrow.remainingGold), remainingDiamond: int(escrow.remainingDiamond)
    });
    store.flush();
    const floor = this.floors.get(visitId);
    if (floor) {
      const it = floor.items.get(rewardId);
      if (it) it.taken = true;
    }
    const progress = this.progressOf(home, visit, floor);
    if (floor) {
      floor.home.progress = progress;
      floor.broadcast({ t: 'homeProgress', visitId: visitId, killed: progress.killed, total: progress.total, cleared: progress.cleared, rewards: progress.rewards });
    }
    return {
      ok: true, reward: { id: rewardId, kind: reward.kind, amount: grant, full: int(reward.amount), capped: capped, x: reward.x, y: reward.y },
      wallet: this.wallet().state(pid), remaining: { gold: int(escrow.remainingGold), diamond: int(escrow.remainingDiamond) },
      progress: progress
    };
  }

  /* ---------- p88：访客点赞 / 留言 ---------- */
  visitedBy(visitorPid, homePid) {
    const rows = store.homeVisitsOf(visitorPid);
    for (const v of rows) if (v && v.homePid === homePid) return true;
    return false;
  }
  commentRows(homePid, viewerPid) {
    const rows = store.homeCommentsOf(homePid).slice();
    rows.sort(function (a, b) { return int(b && b.at) - int(a && a.at); });
    return rows.map(function (c) {
      return {
        id: String(c.id || ''), name: c.name || '旅人', text: c.text || '',
        at: int(c.at), day: c.day || '',
        mine: String(c.pid || '') === String(viewerPid || ''),
        canDelete: String(homePid) === String(viewerPid || '')
      };
    });
  }
  like(pid, homePid) {
    const me = String(pid || '');
    const target = String(homePid || '');
    if (!me) return err('E_BUSY', '尚未登录');
    if (!target) return err('E_HOME_NOT_FOUND', '家园不存在');
    if (target === me) return err('E_HOME_OWN', '不能给自己的家园点赞');
    const home = store.homeOf(target);
    if (!home || home.status !== 'published') return err('E_HOME_DISABLED', '该家园未发布或已下架');
    if (!this.visitedBy(me, target)) return err('E_HOME_VISIT', '进入过该家园后才能点赞');
    const st = store.profile(me);
    const day = this.touchDay(st);
    const stat = store.homeLikeStat(target);
    if (stat.voters[me] === day) {
      return err('E_LIKE_DONE', '今天已经给这个家园点过赞了', { likes: int(stat.count), myLike: true });
    }
    const vd = store.homeVoterDay(me);
    const used = vd && vd.day === day ? int(vd.n) : 0;
    if (used >= LIKE_DAY_MAX) {
      return err('E_LIKE_LIMIT', '今日点赞次数已达上限 ' + LIKE_DAY_MAX + ' 次', { likes: int(stat.count) });
    }
    stat.voters[me] = day;
    stat.count = int(stat.count) + 1;
    store.homeLikeSave(target, stat);
    store.homeVoterDaySet(me, day, used + 1);
    home.stats = home.stats || { visitsTotal: 0, clearsTotal: 0, claimsTotal: 0, likes: 0, bestMs: 0 };
    home.stats.likes = int(stat.count);
    home.updatedAt = Date.now();
    store.homeSave(home);
    store.homeJournalAdd({ type: 'like', homePid: target, visitorPid: me, likes: int(stat.count) });
    store.flush();
    return { ok: true, homePid: target, likes: int(stat.count), myLike: true, left: Math.max(0, LIKE_DAY_MAX - used - 1) };
  }
  comment(pid, homePid, raw) {
    const me = String(pid || '');
    const target = String(homePid || '');
    if (!me) return err('E_BUSY', '尚未登录');
    if (!target) return err('E_HOME_NOT_FOUND', '家园不存在');
    if (target === me) return err('E_HOME_OWN', '不能给自己的家园留言');
    const home = store.homeOf(target);
    if (!home || home.status !== 'published') return err('E_HOME_DISABLED', '该家园未发布或已下架');
    if (!this.visitedBy(me, target)) return err('E_HOME_VISIT', '进入过该家园后才能留言');
    const now = Date.now();
    const st = store.profile(me);
    const day = this.touchDay(st);
    const rows = store.homeCommentsOf(target);
    if (rows.some(function (c) { return c && String(c.pid) === me && c.day === day; })) {
      return err('E_COMMENT_DONE', '今天已经给这个家园留过言了');
    }
    const last = this.lastCommentAt.get(me) || 0;
    if (now - last < COMMENT_GAP_MS) return err('E_RATE', '留言太快，请 ' + Math.ceil((COMMENT_GAP_MS - (now - last)) / 1000) + ' 秒后再试');
    const clean = sanitizeComment(raw);
    if (!clean.text) return err('E_COMMENT_EMPTY', '留言不能为空');
    const entry = store.homeCommentPush(target, {
      pid: me, name: String(store.profile(me).name || '旅人').slice(0, 12),
      text: clean.text, day: day
    });
    this.lastCommentAt.set(me, now);
    store.homeJournalAdd({ type: 'comment', homePid: target, visitorPid: me, commentId: entry && entry.id, len: Array.from(clean.text).length });
    store.flush();
    return {
      ok: true, homePid: target, comment: { id: entry.id, name: entry.name, text: entry.text, at: entry.at },
      truncated: !!clean.truncated, rows: this.commentRows(target, me),
      commentCount: store.homeCommentsOf(target).length
    };
  }
  comments(homePid, viewerPid) {
    const target = String(homePid || viewerPid || '');
    const viewer = String(viewerPid || '');
    if (!target) return err('E_HOME_NOT_FOUND', '家园不存在');
    const home = store.homeOf(target);
    if (home && home.status !== 'published' && target !== viewer) {
      return err('E_HOME_DISABLED', '该家园未发布或已下架');
    }
    const likeStat = store.homeLikeStat(target);
    const day = today();
    const rows = this.commentRows(target, viewer);
    return {
      ok: true, homePid: target, likes: int(likeStat.count),
      myLike: likeStat.voters[viewer] === day,
      rows: rows, commentCount: rows.length,
      canComment: target !== viewer && viewer !== '' && this.visitedBy(viewer, target)
    };
  }
  deleteComment(ownerPid, homePid, commentId) {
    const owner = String(ownerPid || '');
    const target = String(homePid || owner);
    if (!owner) return err('E_BUSY', '尚未登录');
    if (target !== owner) return err('E_HOME_OWN', '只有园主可以删除留言');
    const home = store.homeOf(target);
    if (!home) return err('E_HOME_NOT_FOUND', '家园不存在');
    const okDel = store.homeCommentDelete(target, String(commentId || ''));
    if (!okDel) return err('E_HOME_NOT_FOUND', '留言不存在或已删除');
    store.homeJournalAdd({ type: 'commentDel', homePid: target, commentId: String(commentId || '') });
    store.flush();
    return { ok: true, homePid: target, commentId: String(commentId || ''), rows: this.commentRows(target, owner), commentCount: store.homeCommentsOf(target).length };
  }
  /* ---------- p88：家园排行（通关用时 / 被点赞数，前 20） ---------- */
  rank(board) {
    const mode = board === 'likes' ? 'likes' : 'speed';
    const rows = [];
    for (const h of store.homesAll()) {
      if (!h || h.status !== 'published') continue;
      const prof = store.profile(h.pid);
      const lay = h.layout || {};
      const stat = store.homeLikeStat(h.pid);
      const stats = h.stats || {};
      let bestMs = int(stats.bestMs);
      if (bestMs <= 0) {
        for (const v of store.homeVisitsAll()) {
          if (!v || v.homePid !== h.pid || v.preview || v.result !== 'cleared') continue;
          const ms = int(v.leftAt) - int(v.enteredAt);
          if (ms > 0 && (bestMs <= 0 || ms < bestMs)) bestMs = ms;
        }
      }
      rows.push({
        pid: h.pid, name: h.name,
        ownerName: prof.name || '旅人', level: this.ownerLevel(h.pid),
        themeId: lay.themeId || h.themeId || 'bamboo', size: int(lay.size) === SIZE_LARGE ? SIZE_LARGE : SIZE_SMALL,
        likes: Math.max(int(stats.likes), int(stat.count)),
        bestMs: bestMs, clears: int(stats.clearsTotal), comments: store.homeCommentsOf(h.pid).length,
        publishedAt: int(h.publishedAt)
      });
    }
    let list = rows;
    if (mode === 'speed') {
      list = rows.filter(function (r) { return r.bestMs > 0; })
        .sort(function (a, b) { return a.bestMs - b.bestMs || b.likes - a.likes; });
    } else {
      list = rows.slice().sort(function (a, b) { return b.likes - a.likes || (a.bestMs || 1e15) - (b.bestMs || 1e15); });
    }
    return list.slice(0, RANK_TOP).map(function (r, i) { return Object.assign({ rank: i + 1 }, r); });
  }

  /* ---------- 查询 ---------- */
  visitsOf(pid) {
    const rows = [];
    for (const v of store.homeVisitsAll()) {
      if (!v || v.homePid !== pid || v.preview) continue;
      rows.push({
        visitorName: v.visitorName || '旅人', at: v.enteredAt || 0, leftAt: v.leftAt || 0,
        result: v.result || v.state, killed: (v.killed || []).length,
        triggered: (v.triggered || []).length,
        total: ((v.snapshot && v.snapshot.layout && v.snapshot.layout.monsters) || []).length,
        reward: v.rewardGranted || { gold: 0, diamond: 0 }
      });
    }
    rows.sort(function (a, b) { return b.at - a.at; });
    return rows.slice(0, 50);
  }
  list(viewerPid) {
    const out = [];
    for (const h of store.homesAll()) {
      if (!h || h.status !== 'published' || h.pid === viewerPid) continue;
      const prof = store.profile(h.pid);
      const lv = this.ownerLevel(h.pid);
      const lay = h.layout || {};
      out.push({
        pid: h.pid, name: h.name, ownerName: prof.name || '旅人', level: lv,
        themeId: lay.themeId || h.themeId || 'bamboo',
        monsters: (lay.monsters || []).length,
        rewards: (lay.rewards || []).length,
        gold: int(h.escrow && h.escrow.remainingGold),
        diamond: int(h.escrow && h.escrow.remainingDiamond),
        visits: int(h.stats && h.stats.visitsTotal),
        likes: Math.max(int(h.stats && h.stats.likes), int(store.homeLikeStat(h.pid).count)),
        bestMs: int(h.stats && h.stats.bestMs),
        publishedAt: h.publishedAt || 0
      });
    }
    out.sort(function (a, b) { return b.publishedAt - a.publishedAt; });
    return out.slice(0, 30);
  }

  /* 启动恢复：负托管修正、超时实例过期、旧实例清理 */
  recover() {
    let fixed = 0;
    for (const h of store.homesAll()) {
      if (!h || !h.escrow) continue;
      if (int(h.escrow.remainingGold) < 0) { h.escrow.remainingGold = 0; fixed++; }
      if (int(h.escrow.remainingDiamond) < 0) { h.escrow.remainingDiamond = 0; fixed++; }
    }
    if (fixed) store.flush();
    const now = Date.now();
    for (const v of store.homeVisitsAll()) {
      if (v && v.state === 'active' && now - (v.enteredAt || 0) > VISIT_EXPIRE_MS) {
        store.homeVisitUpdate(v.id, { state: 'expired', leftAt: now, result: 'expired' });
      }
    }
    store.homeVisitsPrune(now);
    const homes = store.homesAll().filter(function (h) { return h && h.status === 'published'; });
    console.log('[home] recover homes=' + homes.length + ' fixed=' + fixed);
  }
}

module.exports = {
  HomeManager, normalize, templateList, applyTemplateLayout, expandTemplate,
  visibilityAt, revealedAt, grassHidden, tileCost, capsFor, sizeUnlocked,
  budgetFor, maxMonsters, maxTraps, maxChests, maxSecrets, monsterLevel,
  sanitizeComment, escapeHTML, maskWords,
  PUBLISH_LEVEL, VISIT_LEVEL, SIZE_LEVEL, QUICK_LEVEL, SIZES, SIZE_SMALL, SIZE_LARGE,
  SPAWN, EXIT, COLS, ROWS, BASE, TRAP_KINDS, COST, VISIT_EXPIRE_MS,
  LIKE_DAY_MAX, COMMENT_MAX, COMMENT_GAP_MS, RANK_TOP
};
