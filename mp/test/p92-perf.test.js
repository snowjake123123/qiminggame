/* p92：前端掉帧治理静态回归（node mp/test/p92-perf.test.js）
   锁定四件事，防止后续把 10Hz 全量重建 / 全树 getComputedStyle 加回来：
   1) P72 观察器只做增量批处理，先跳过不可见节点，缩放变化才全量重算
   2) 联机 HUD 队伍/同行列表按行差量更新，折叠时整段跳过
   3) 地图 HUD（p55 覆盖版）只在展示值变化时写 DOM
   4) 快照只在对局内生命值变化时刷新地图 HUD */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
let n = 0;
function ok(v, label) { n++; assert.ok(v, label); }
function not(v, label) { n++; assert.ok(!v, label); }
function block(src, startMark, endMark) {
  const a = src.indexOf(startMark);
  if (a < 0) return '';
  const b = endMark ? src.indexOf(endMark, a + startMark.length) : src.length;
  return src.slice(a, b < 0 ? src.length : b);
}

const mainSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'main.js'), 'utf8');
const mpSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'mp.js'), 'utf8');
const mapSrc = fs.readFileSync(path.join(ROOT, 'game', 'js', 'map.js'), 'utf8');
const p55Src = fs.readFileSync(path.join(ROOT, 'game', 'js', 'p55.js'), 'utf8');

/* ---------- 1. P72 ---------- */
const onMut = block(mainSrc, 'P72.onMutations = function', 'P72.watch = function');
ok(/rec\.addedNodes/.test(onMut), 'MutationObserver 只处理新增节点，不再整树重扫');
ok(/P72\.enqueue\(el\)/.test(onMut) && /P72\.pump\(\)/.test(onMut), '新增节点合并入队后批量处理');
not(/P72\.schedule\s*\)\s*;/.test(block(mainSrc, 'P72.obs = new MutationObserver', 'P72.obs.observe')), '观察器回调不再直接触发全量 P72.schedule');
const pump = block(mainSrc, 'P72.pump = function', 'P72.schedule = function');
ok(/P72\.visible\(e\)/.test(pump) && pump.indexOf('P72.visible(e)') < pump.indexOf('P72.measureLift(e, min)'), '先判断可见性再取计算样式');
ok(/n < 220/.test(pump), '每帧最多处理 220 个候选，避免长任务');
const lift = block(mainSrc, 'P72.measureLift = function', 'P72.mobileMin = function');
ok(/getClientRects/.test(block(mainSrc, 'P72.visible = function', 'P72.measureLift = function')), '用布局矩形跳过不可见节点');
ok(/P72\.cs\(e\)/.test(lift), '仅对通过可见性过滤的节点调用 getComputedStyle');
ok(/P72\.applyLift/.test(pump) && pump.indexOf('P72.measureLift') < pump.indexOf('P72.applyLift'), '先批量读布局、再批量写字号，避免逐节点强制回流');
ok(/P72\.revert\(stage\)/.test(block(mainSrc, 'P72.apply = function', 'P72.adaptList = function')), '缩放变化仍先 revert，保留 p86 回落');
ok(/data-p84-fs/.test(mainSrc) && /data-p84-fsp/.test(mainSrc) && /p84-wrap/.test(mainSrc) && /p84-grow/.test(mainSrc), 'p84 字号抬升 / 换行适配逻辑保留');
ok(/P72\.min = min/.test(block(mainSrc, 'P72.apply = function', 'P72.adaptList = function')), '全量重算会同步字号档位');

/* ---------- 2. 联机 HUD ---------- */
const hud = block(mpSrc, 'MP.updateHud = function', 'MP.hudText = function');
ok(/MP\.hudSync\(/.test(hud), '队伍/同行列表走行级同步');
ok(/MP\.hudText\(/.test(hud), '文本按值差量写入');
not(/teamNode\.innerHTML/.test(hud), '队伍节点不再整段 innerHTML 重建');
not(/peerNode\.innerHTML/.test(hud), '同行节点不再整段 innerHTML 重建');
ok(/MP\.hudFold\(\) && !force/.test(hud), '折叠（不可见）时跳过队伍/同行渲染');
ok(/MP\.updateHud\(true\)/.test(block(mpSrc, 'MP.setHudFold = function', 'MP.applyHudFold = function')), '展开折叠 HUD 时强制补一次完整渲染');
const row = block(mpSrc, 'MP.hudUpdateRow = function', 'MP.hudSync = function');
ok(/row\.__hp\.style\.width !== w/.test(row), '血条只在宽度变化时写 style');
ok(/MP\.hudText\(row\.__num/.test(row), '血量数字按值差量写入');
ok(/seen\[d\.key\]/.test(block(mpSrc, 'MP.hudSync = function', 'MP.hudUpdateStairs = function')), '按 pid 复用行节点');

/* ---------- 3. 地图 HUD ---------- */
const p55 = block(p55Src, 'updateHUD = function', '/* ---------- 对话');
ok(/cache\.p55Chips !== chipsHtml/.test(p55), 'p55 地图 HUD 只有 chips 内容变化才 innerHTML');
not(/stats\.innerHTML = chips\.map/.test(p55), '去掉无条件 chips 重建');
ok(/fill\.style\.width !== w/.test(p55), '血条宽度按值写入');
ok(/txt\.textContent !== hpText/.test(p55), '生命文本按值写入');
const mapHud = block(mapSrc, 'function updateHUD(){', 'function chip(');
ok(/cache\.statsHtml\s*!==\s*html/.test(mapHud), 'map.js 基础 HUD 同样按内容变化写 DOM');

/* ---------- 4. 快照触发 ---------- */
ok(/const prevHp = S\.hp/.test(mpSrc), '快照记录刷新前生命值');
ok(/S\.hp !== prevHp && typeof updateHUD === 'function'/.test(mpSrc), '生命未变化时 10Hz 快照不再重建地图 HUD');

console.log('p92-perf.test PASS · assertions=' + n);
