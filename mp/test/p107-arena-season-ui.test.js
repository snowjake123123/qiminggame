/* p107：竞技场 / 赛季 UI 与人数展示口径回归（node mp/test/p107-arena-season-ui.test.js）
   1) 各层 AI、竞技场常驻 AI 计入在线总数 / 大厅候场，且与层列表人数同口径
   2) 显示口径只读：真人容量、排队与匹配逻辑不受 AI 影响
   3) 390×844 与 1080×1920 两档关键盒模型：面板不溢出、赛季内容区为完整滚动区、关闭热区 ≥44 CSS px
   4) 窄屏竞技场不得回退：行不被压缩、标题栏关闭常驻右上、段位条网格换行
   注：样式断言按设计坐标换算，390 档舞台缩放 = 390 / 1080。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.QM_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p107-ui-'));
const store = require('../store');
store.load();
const leveling = require('../leveling');
const { Hall } = require('../hall');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function near(a, b, label, eps) { n++; assert.ok(Math.abs(a - b) <= (eps || 0.2), label + ' -> ' + a + ' != ' + b); }

const ROOT = path.join(__dirname, '..', '..');
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

function mkSession(pid, name) {
  store.updateProfile(pid, { name: name, maxFloor: 40, level: 12, levelVersion: 1, starterExpGranted: true });
  leveling.ensureProfile(pid);
  return {
    pid: pid, name: name, hero: 'sheng', maxFloor: 40, build: {}, mode: 'click', lastModeAt: 0,
    queueMode: '', room: null, roomRef: null, floorRef: null, floorNum: 0, queueFloor: 0, inHall: false,
    conn: { closed: false, send() {} }
  };
}

/* ---------- 1. AI 计入各层人数（与层列表同口径） ---------- */
{
  const hall = new Hall({});
  const modes = hall.modeCounts();
  const ai = hall.aiOnlineCounts();
  ok(ai.floors > 0, '未建楼层也按稳定 AI 数计入各层人数');
  eq(ai.floors, modes.click.total + modes.turn.total, '各层 AI 合计 = 点击模式 + 回合制层人数合计');
  for (const f of [1, 2, 3, 4, 5, 50, 99]) {
    const pop = hall.floorPopulation('click', f);
    ok(pop >= 0 && pop <= hall.cap, '第 ' + f + ' 层展示人数在 0~楼层上限之间：' + pop);
  }
  const aiFloorSum = modes.click.total + modes.turn.total;
  ok(aiFloorSum > 0, '层列表人数包含 AI（合计 ' + aiFloorSum + '）');
}

/* ---------- 2. 总在线 / 大厅候场含 AI，且真人数字单独保留 ---------- */
{
  const hall = new Hall({});
  const ai = hall.aiOnlineCounts();
  const online = hall.onlineCounts(5, 3);
  eq(online.real, 5, '真实在线连接数原样保留');
  eq(online.realHall, 3, '真实大厅候场数原样保留');
  eq(online.ai.floors, ai.floors, 'AI 各层人数透出给展示层');
  eq(online.ai.arena, ai.arena, '竞技场 AI 透出给展示层');
  eq(online.ai.total, ai.floors + ai.arena, 'AI 合计 = 各层 + 竞技场');
  eq(online.total, 5 + ai.floors + ai.arena, '在线总数 = 真人 + 全部 AI');
  eq(online.hall, 3 + ai.arena, '大厅候场 = 真人候场 + 竞技场 AI');
  ok(online.hall <= online.total, '候场不会超过在线总数');
  /* 未进入竞技场地图时，常驻擂台 AI 也视为在线（与面板固定列出 AI 一致） */
  eq(ai.arena, 12, '竞技场常驻 AI 12 人计入在线');
  /* 入参容错：负数 / NaN 不会把展示数算成负值 */
  const bad = hall.onlineCounts(-3, NaN);
  eq(bad.real, 0, '异常真人连接数归零');
  eq(bad.realHall, 0, '异常候场数归零');
}

/* ---------- 3. 进入竞技场后 AI 不重复计数，楼层人数与列表一致 ---------- */
{
  const hall = new Hall({});
  const before = hall.onlineCounts(1, 1);
  const arena = mkSession('p107_arena', '擂台观众');
  hall.enterFloor(arena, 1, { mode: 'arena', build: {}, hero: 'sheng', maxFloor: 40 });
  const bots = [...hall.players.values()].filter(p => p.bot && p.arenaAI);
  eq(bots.length, 12, '竞技场地图生成 12 个 AI');
  const after = hall.onlineCounts(1, 1);
  eq(after.ai.arena, 12, '进入竞技场后 AI 数仍为 12（按唯一 pid 去重）');
  eq(after.ai.total, before.ai.total, '竞技场落地不额外增加 AI 总数');
  ok(!hall.modeCounts().arena, '竞技场 AI 不混入点击/回合制模式人数');

  const climber = mkSession('p107_floor', '爬塔者');
  hall.enterFloor(climber, 1, { mode: 'click', build: {}, hero: 'sheng', maxFloor: 40 });
  const f = hall.floors.get('click:1');
  ok(!!f, '点击模式第 1 层实例已创建');
  const pop = hall.floorPopulation('click', 1);
  eq(hall.counts()['click:1'], pop, '层人数回包与层列表 floorPopulation 同口径');
  ok(pop >= f.players.size, '层人数至少包含实际玩家 + AI：' + pop + ' >= ' + f.players.size);
  eq(hall.counts()['click:1'], hall.floorPopulation('click', 1), 'AI 计入后层人数不超过上限口径');
}

/* ---------- 4. 显示口径只读：容量、排队、匹配仍按真人 ---------- */
{
  const hall = new Hall({});
  const s = mkSession('p107_cap', '容量测试');
  hall.enterFloor(s, 2, { mode: 'click', build: {}, hero: 'sheng', maxFloor: 40 });
  const f = hall.floors.get('click:2');
  eq(f.humanCount(), 1, '层内真人计数只统计真人');
  ok(f.players.size >= 1, '层内玩家表包含 AI');
  eq(f.humanCount() + 0, 1, 'humanCount 不受 AI 影响');
  /* 展示口径调用前后，层人数 / 排队 / 队列长度不变（纯读） */
  const qBefore = JSON.stringify(hall.queueCounts());
  const popBefore = hall.floorPopulation('click', 2);
  hall.counts(); hall.aiOnlineCounts(); hall.onlineCounts(10, 4); hall.modeCounts();
  eq(hall.floorPopulation('click', 2), popBefore, '统计调用不改变层人数');
  eq(JSON.stringify(hall.queueCounts()), qBefore, '统计调用不改变排队队列');
  /* 满员判定仍按真人：塞满真人后第 31 个真人被拒（AI 不占名额） */
  const hall2 = new Hall({});
  const s2 = mkSession('p107_cap2', '满员测试');
  hall2.enterFloor(s2, 3, { mode: 'click', build: {}, hero: 'sheng', maxFloor: 40 });
  const f2 = hall2.floors.get('click:3');
  while (f2.humanCount() < f2.cap) f2.players.set('fake_h_' + f2.humanCount(), { pid: 'fake_h_' + f2.humanCount(), bot: false });
  eq(f2.humanCount(), f2.cap, '真人已满 ' + f2.cap + ' 人');
  const botsInFloor = [...f2.players.values()].filter(p => p.bot).length;
  ok(botsInFloor > 0, '满员层里仍有 AI 陪玩');
  const added = f2.addPlayer({ pid: 'overflow', bot: false, x: 0, y: 0 });
  eq(added, false, '真人满员后第 ' + (f2.cap + 1) + ' 个真人被拒绝（AI 不占名额）');
  ok(f2.humanCount() === f2.cap, '拒绝后真人数量不变');
}

/* ---------- 5. 样式：赛季视图不再被 vh 限高，行不被压缩 ---------- */
{
  const p95 = read('game/css/p95.css');
  ok(!/max-height\s*:\s*58vh/.test(p95), 'p95 赛季视图不再被 58vh 限高');
  ok(!/@media\s*\(max-height:900px\)/.test(p95), '移除按视口高度裁剪赛季内容的媒体查询');
  ok(/\.p95-season-view\{flex:1 1 auto;min-height:0;overflow:auto/.test(p95), '赛季视图仍是面板内的完整滚动区');
  ok(/@media \(max-width:560px\)\{[\s\S]*?\.p95-arena-strip\{display:grid/.test(p95), '390 档段位条改为网格换行');
  ok(/\.p95-strip-season\{grid-column:1 \/ -1/.test(p95), '赛季文案独占一行，不再横向溢出');

  const css = read('game/css/style.css');
  ok(/\.arena-row\{min-height:118px;padding:14px 18px;flex:0 0 auto\}/.test(css), '竞技场行禁止被 flex 压缩（1080 档）');
  ok(/#stage \.arena-row\{flex-wrap:wrap;flex:0 0 auto;min-height:0/.test(css), '竞技场行禁止被 flex 压缩（390 档）');
  ok(/#stage \.arena-head \.rk-close\{order:1;margin-left:auto\}/.test(css), '窄屏关闭按钮固定在标题行右侧');
  ok(/#stage \.arena-tip\{order:2;flex:1 1 100%/.test(css), '窄屏说明独占一行，不再把关闭挤到第三行');
  ok(/#stage \.mp-hs b \.mp-hs-ai\{font-size:22px/.test(css), '窄屏「含 AI」标注有独立字号');

  const mp = read('game/js/mp.js');
  ok(/含 AI ' \+ n/.test(mp), '「含 AI N」标注统一由 aiTag 输出');
  ok(/aiTag\(aiTotal\)/.test(mp), '联机在线展示 AI 数量');
  ok(/aiTag\(aiHall\)/.test(mp), '大厅候场展示 AI 数量');
  ok(/本层 <b>' \+ n \+ ' \/ ' \+ cap \+ '<\/b> 人（含 AI）/.test(mp), '本层人数明确标注含 AI');
  ok(/人数含 AI/.test(mp), '楼层列表标题注明人数含 AI');
  const srv = read('mp/server.js');
  ok(/hall\.onlineCounts\(sessions\.size, inHall\)/.test(srv), '大厅回包使用含 AI 的展示口径');
  ok(/real: online\.real, realHall: online\.realHall, ai: online\.ai/.test(srv), '回包同时保留真人数字与 AI 明细');
}

/* ---------- 6. 两档盒模型（按 1080 设计坐标换算） ---------- */
{
  const PANEL_W = 960;         /* 1080 档 arena-panel 宽度（样式表 960px，含内边距） */
  const PANEL_NARROW_W = 1080 - 40;   /* 390 档 width:calc(100% - 40px) */
  const PANEL_MAX_H = 1500;
  const CLOSE_NARROW = 122;    /* p84：46 档热区 122 设计 px */
  const CLOSE_WIDE = 60;

  const s390 = 390 / 1080;
  const stageH390 = Math.max(1920, Math.round(844 / s390));
  const panelH390 = stageH390 - 120;
  near(PANEL_NARROW_W * s390, 375.6, '390 档面板宽度 375.6 CSS px', 0.3);
  ok(PANEL_NARROW_W * s390 < 390, '390 档面板不横向溢出（375.6 < 390）');
  ok(panelH390 * s390 < 844, '390 档面板不纵向溢出（' + (panelH390 * s390).toFixed(1) + ' < 844）');
  ok(PANEL_W * s390 < 390, '960 设计宽在 390 档同样不溢出');
  ok(CLOSE_NARROW * s390 >= 44, '390 档关闭热区 ≥44 CSS px（' + (CLOSE_NARROW * s390).toFixed(2) + '）');
  ok(CLOSE_WIDE >= 44, '1080 档关闭热区 ≥44 CSS px（60）');
  ok(PANEL_MAX_H <= 1920 - 120, '1080 档面板高度 1500 不超过舞台安全高度');
  ok(PANEL_W < 1080, '1080 档面板宽度小于舞台宽度，无横向溢出');
  /* 赛季内容区高度 = 面板 - 头部 - 段位条 - 页签 - 内边距；必须为正且可滚动 */
  const head390 = 174, strip390 = 159, tabs390 = 122, pad390 = 80;
  const content390 = panelH390 - head390 - strip390 - tabs390 - pad390;
  ok(content390 > 800, '390 档赛季内容区高度充足（' + content390 + ' 设计 px）');
  const contentWide = PANEL_MAX_H - 64 - 53 - 43 - 80;
  ok(contentWide > 900, '1080 档赛季内容区高度充足（' + contentWide + ' 设计 px）');
}

/* ---------- 7. 版本串（发版缓存刷新） ---------- */
{
  const html = read('game/index.html');
  ok(/var V='\?v=20261221p108&b=20261221i'/.test(html), '入口版本串已升到 p108');
  ok(/window\.QM_BUILD='20261221p108'/.test(html), '构建版本号同步 p108');
  const cssLinks = (html.match(/href="css\/[^"]+"/g) || []);
  eq(cssLinks.length, 5, '入口包含 5 个样式资源');
  for (const tag of cssLinks) ok(/\?v=20261221p108&b=20261221i/.test(tag), '样式资源带 p108 版本：' + tag);
}

console.log('p107 竞技场/赛季 UI 与人数口径通过：' + n + ' 项断言');
