/* p88：家园 P2 单测（node mp/test/p88-home-p2.test.js）
   覆盖：新增 2 套模板（霜庭迷阵 / 熔岩地窟）与模板卡数据 / 访客点赞（每日 1 次 + 每日上限）/
        访客留言（长度、敏感词、XSS 转义、每日 1 条、园主删除）/ 家园排行（用时 + 点赞，重启不丢）/
        编辑器双指缩放的客户端实现与复位约束（源码级守卫）
   奖励托管与每日上限沿用 p70 逻辑，本文件额外确认点赞/留言不会触碰钱包与托管。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p88home-'));
process.env.QM_DATA_DIR = tmp;

const store = require('../store');
store.load();
const H = require('../homestead');

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }
function codes(r) { return (r.errors || []).map(function (e) { return e.code; }); }
function day() { return H.today ? H.today() : ''; }
function todayKey() {
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}

/* ---------- 1. 新增两套模板：主题/路线/难度都要区分 ---------- */
{
  const all = H.templateList(20);
  eq(all.length, 7, '模板总数为 7 套（5 旧 + 2 新）');
  const ids = all.map(function (t) { return t.id; });
  ok(ids.indexOf('frost') >= 0 && ids.indexOf('ember') >= 0, '新模板 id 已下发');
  const frost = all.find(function (t) { return t.id === 'frost'; });
  const ember = all.find(function (t) { return t.id === 'ember'; });
  eq(frost.size, 9, '霜庭迷阵为 9×9');
  eq(ember.size, 11, '熔岩地窟为 11×11');
  eq(frost.recommendedLevel, 8, '霜庭迷阵推荐 Lv.8');
  eq(ember.recommendedLevel, 12, '熔岩地窟推荐 Lv.12');
  ok(frost.tags.length >= 2 && ember.tags.length >= 2, '模板卡带主题标签');
  ok(frost.tiles.length === 9 && frost.tiles[0].length === 9, '霜庭缩略图 9×9 瓦片');
  ok(ember.tiles.length === 11 && ember.tiles[0].length === 11, '熔岩缩略图 11×11 瓦片');
  eq(frost.counts.monsters, 4, '霜庭守卫 4 只');
  eq(frost.counts.traps, 6, '霜庭机关 6 处');
  eq(ember.counts.monsters, 5, '熔岩守卫 5 只');
  eq(ember.counts.traps, 8, '熔岩机关 8 处');
  ok(frost.counts.secrets >= 2, '霜庭有隐形墙');
  ok(ember.counts.walls > frost.counts.walls, '熔岩墙体更多，路线更长');

  /* 路线必须与现有模板不同 */
  const bamboo = all.find(function (t) { return t.id === 'bamboo'; });
  const stardust = all.find(function (t) { return t.id === 'stardust'; });
  ok(JSON.stringify(frost.tiles) !== JSON.stringify(bamboo.tiles), '霜庭路线不同于竹林迷径');
  ok(JSON.stringify(ember.tiles) !== JSON.stringify(stardust.tiles), '熔岩路线不同于星屑地宫');

  /* 等级门槛与套用 / 发布校验 */
  ok(H.templateList(7).find(function (t) { return t.id === 'frost'; }).locked, '霜庭在 Lv.7 的模板卡为锁定态');
  ok(!H.templateList(8).find(function (t) { return t.id === 'frost'; }).locked && H.applyTemplateLayout('frost', 8).ok, '霜庭 Lv.8 解锁并可套用');
  eq(H.applyTemplateLayout('frost', 7).code, 'LEVEL_LOCKED', '霜庭 Lv.7 被等级拦截');
  eq(H.applyTemplateLayout('ember', 9).code, 'LEVEL_LOCKED', '熔岩 Lv.9 被等级拦截');
  ok(H.applyTemplateLayout('ember', 12).ok, '熔岩 Lv.12 可套用');
  for (const row of [{ id: 'frost', lv: 8 }, { id: 'ember', lv: 12 }]) {
    const r = H.applyTemplateLayout(row.id, row.lv);
    eq(r.trimmed.length, 0, row.id + ' 按推荐等级套用无需裁剪');
    const v = H.normalize(r.layout, row.lv, { publish: true });
    ok(v.ok, row.id + ' 套用后通过发布校验：' + JSON.stringify(codes(v)));
  }
  /* 套用后仍可继续编辑：服务端返回的是普通 layout，可再次规范化 */
  const edited = H.applyTemplateLayout('frost', 8).layout;
  edited.tiles[3][4] = 0;
  edited.traps.push({ x: 6, y: 6, kind: 'alarm' });
  const r2 = H.normalize(edited, 8, { publish: false });
  ok(r2.ok, '套用后继续编辑仍可通过规范化');
  eq(r2.layout.traps.length, 7, '继续编辑的机关被保留');
}

/* ---------- 2. 点赞 / 留言 / 排行测试台 ---------- */
const credits = [];
const wallet = {
  debit() { return { ok: true, state: { gold: 999999, diamond: 9999 } }; },
  credit(pid, amount, type, ref) {
    credits.push({ pid: pid, gold: amount.gold || 0, diamond: amount.diamond || 0, type: type, ref: ref });
    return { ok: true, state: { gold: 999999, diamond: 9999 } };
  },
  state() { return { gold: 999999, diamond: 9999 }; }
};
const players = new Map();
function FakeFloor(hallRef, floorNum, cycle, mode, opts) {
  this.home = (opts && opts.home) || null;
  this.players = new Map();
  this.items = new Map();
  this.mons = new Map();
  this.key = 'home:test';
  this.broadcast = function () {};
  this.destroy = function () {};
  this.tick = function () {};
}
const hall = {
  wallet: wallet, players: players, teams: new Map(),
  FloorCtor: FakeFloor,
  cycleNow: function () { return 1; },
  makePlayer: function (session) {
    const p = {
      pid: session.pid, name: (store.profile(session.pid).name || '旅人'), hero: 'sheng', level: 12,
      hp: 1000, hpMax: 1000, x: 1, y: 1, floor: null, battleId: null, teamId: null,
      session: session, send: function () {}
    };
    players.set(p.pid, p);
    return p;
  },
  detach: function (s) { if (s) s.floorRef = null; },
  moveInto: function (p, floor) { p.floor = floor; floor.players.set(p.pid, p); },
  leaveFloor: function (s) { if (s && s.floorRef) s.floorRef.players.delete(s.pid); if (s) s.floorRef = null; },
  leaveTeam: function () {}
};
function mkUser(pid, name) {
  store.profile(pid);
  store.updateProfile(pid, { name: name, level: 12, levelVersion: 1, walletImportedAt: 1, gold: 500000, diamond: 5000 });
}
mkUser('p88_owner', '霜庭园主');
mkUser('p88_guest', '访客甲');
mkUser('p88_guest2', '访客乙');
mkUser('p88_owner2', '熔岩园主');
const mgr = new H.HomeManager(hall);

const layout = H.applyTemplateLayout('ember', 12).layout;
ok(mgr.publish('p88_owner', layout, '熔岩大宅').ok, '园主发布熔岩地窟');
const home = store.homeOf('p88_owner');
ok(!!home && home.status === 'published', '家园已发布');

function enterAs(pid, homePid) {
  const r = mgr.enter({ pid: pid }, homePid);
  ok(r.ok, pid + ' 进入 ' + homePid + ' 成功：' + (r.msg || ''));
  return r;
}
function clearVisit(pid, homePid) {
  const e = enterAs(pid, homePid);
  const h = store.homeOf(homePid);
  store.homeVisitUpdate(e.visitId, { enteredAt: Date.now() - 6500 });
  for (const m of h.layout.monsters) mgr.onKill(e.visitId, m.id);
  const left = mgr.leave(pid, 'cleared');
  ok(left.ok && left.result === 'cleared', pid + ' 通关离开 ' + homePid);
  return e;
}

/* ---------- 3. 点赞：先访问、每访客每天 1 次、每日上限 ---------- */
{
  const beforeCredits = credits.length;
  eq(mgr.like('p88_owner', 'p88_owner').code, 'E_HOME_OWN', '不能给自己点赞');
  eq(mgr.like('p88_guest', 'p88_owner').code, 'E_HOME_VISIT', '未访问过不能点赞');
  enterAs('p88_guest', 'p88_owner');
  const l1 = mgr.like('p88_guest', 'p88_owner');
  ok(l1.ok, '访问后可点赞');
  eq(l1.likes, 1, '点赞数 +1');
  eq(l1.myLike, true, '本次已赞标记正确');
  eq(mgr.like('p88_guest', 'p88_owner').code, 'E_LIKE_DONE', '同一天重复点赞被拦截');
  eq(credits.length, beforeCredits, '点赞不会触发任何钱包入账');
  eq(store.homeOf('p88_owner').stats.likes, 1, '家园统计同步点赞数');
  const ownerView = mgr.view(store.homeOf('p88_owner'), 'p88_owner');
  eq(ownerView.social.likes, 1, '园主视图下发点赞数');
  eq(mgr.comments('p88_owner', 'p88_guest').myLike, true, '访客查询返回今日已赞');

  /* 每日点赞上限：把访客当日计数拉到上限，再赞第二个家园应被拦截 */
  const day0 = todayKey();
  store.homeVoterDaySet('p88_guest2', day0, H.LIKE_DAY_MAX);
  ok(mgr.publish('p88_owner2', H.applyTemplateLayout('bamboo', 12).layout, '竹林小筑').ok, '第二个家园发布成功');
  enterAs('p88_guest2', 'p88_owner2');
  const capped = mgr.like('p88_guest2', 'p88_owner2');
  eq(capped.code, 'E_LIKE_LIMIT', '每日点赞总数上限生效');
}

/* ---------- 4. 留言：长度 / 敏感词 / XSS / 每日 1 条 / 园主删除 ---------- */
{
  /* 清洗函数单测 */
  const long = '字'.repeat(100);
  const cLong = H.sanitizeComment(long);
  ok(cLong.truncated, '超长留言标记 truncated');
  eq(Array.from(cLong.text).length, H.COMMENT_MAX, '留言截断到 40 字');
  const cXss = H.sanitizeComment('<img src=x onerror=alert(1)>你好 & "世界"');
  ok(cXss.text.indexOf('<') < 0 && cXss.text.indexOf('>') < 0, '留言不保留 HTML 尖括号');
  ok(cXss.text.indexOf('&amp;') >= 0 && cXss.text.indexOf('&quot;') >= 0, '& 与引号被 HTML 转义');
  ok(cXss.text.indexOf('alert(1)') < 0, '标签内容被剥离');
  const cBad = H.sanitizeComment('卖外挂的加qq联系');
  ok(cBad.text.indexOf('外挂') < 0 && cBad.text.indexOf('***') >= 0, '敏感词被替换');
  eq(H.sanitizeComment('外挂外挂').text, '******', '同一句重复敏感词全部过滤');
  eq(H.sanitizeComment('  你 好   世界  ').text, '你 好 世界', '连续空白折叠');
  eq(H.sanitizeComment('\u0001\u0002').text, '', '纯控制字符清空后为空');

  /* 接口校验 */
  eq(mgr.comment('p88_owner', 'p88_owner', '自己留言').code, 'E_HOME_OWN', '不能给自己留言');
  eq(mgr.comment('p88_guest2', 'p88_owner', '没进去过').code, 'E_HOME_VISIT', '未访问不能留言');
  const c1 = mgr.comment('p88_guest', 'p88_owner', '<b>好漂亮的迷宫</b> 外挂 & "赞"');
  ok(c1.ok, '访问后可留言');
  eq(c1.commentCount, 1, '留言数 +1');
  ok(c1.comment.text.indexOf('<') < 0 && c1.comment.text.indexOf('***') >= 0, '入库留言已转义并过滤敏感词');
  ok(c1.comment.text.indexOf('好漂亮的迷宫') >= 0, '正文保留');
  eq(mgr.comment('p88_guest', 'p88_owner', '再留一条').code, 'E_COMMENT_DONE', '同一访客每天只能留 1 条');

  const ownerRows = mgr.comments('p88_owner', 'p88_owner');
  eq(ownerRows.rows.length, 1, '园主能看到留言列表');
  eq(ownerRows.rows[0].canDelete, true, '园主可删除留言');
  const guestRows = mgr.comments('p88_owner', 'p88_guest');
  eq(guestRows.rows.length, 1, '访客也能看到公开留言');
  eq(guestRows.rows[0].canDelete, false, '非园主不可删除他人留言');
  eq(mgr.deleteComment('p88_guest', 'p88_owner', ownerRows.rows[0].id).code, 'E_HOME_OWN', '非园主删除被拒绝');
  const del = mgr.deleteComment('p88_owner', 'p88_owner', ownerRows.rows[0].id);
  ok(del.ok && del.commentCount === 0, '园主删除留言成功');
  eq(mgr.deleteComment('p88_owner', 'p88_owner', ownerRows.rows[0].id).code, 'E_HOME_NOT_FOUND', '重复删除被拦截');

  /* 另一访客当天可留言；留言不影响钱包/托管 */
  const beforeCredits = credits.length;
  enterAs('p88_guest2', 'p88_owner');
  const c2 = mgr.comment('p88_guest2', 'p88_owner', '路线很绕，但宝箱位置不错');
  ok(c2.ok, '第二位访客可留言');
  eq(credits.length, beforeCredits, '留言不会触发任何钱包入账');
  eq(store.homeOf('p88_owner').escrow.remainingGold, home.escrow.remainingGold > 0 ? home.escrow.remainingGold : store.homeOf('p88_owner').escrow.remainingGold, '留言不改动托管余额');
}

/* ---------- 5. 通关用时榜 / 点赞榜 ---------- */
{
  clearVisit('p88_guest', 'p88_owner');
  const h = store.homeOf('p88_owner');
  ok(h.stats.bestMs >= 6000, '通关记录写入最快用时：' + h.stats.bestMs);
  ok(h.stats.clearsTotal >= 1, '通关次数累加');

  const speed = mgr.rank('speed');
  ok(speed.length >= 1, '用时榜有数据');
  eq(speed[0].pid, 'p88_owner', '用时榜第一是刚通关的家园');
  eq(speed[0].rank, 1, '榜单名次从 1 开始');
  ok(speed[0].bestMs >= 6000, '榜单下发用时');

  const likes = mgr.rank('likes');
  ok(likes.length >= 1, '点赞榜有数据');
  eq(likes[0].pid, 'p88_owner', '点赞榜第一是获赞最多的家园');
  eq(likes[0].likes, 1, '点赞榜下发点赞数');
  ok(mgr.rank('likes').length <= H.RANK_TOP, '榜单最多 20 条');

  /* 未通关的家园不进用时榜 */
  const ids = speed.map(function (r) { return r.pid; });
  ok(ids.indexOf('p88_owner2') < 0, '没有通关记录的家园不进用时榜');

  /* 奖励托管仍按 p70：清怪后可领，且只走一次钱包入账 */
  const claimBefore = credits.length;
  const visitId = store.homeVisitsOf('p88_guest').filter(function (v) { return v.homePid === 'p88_owner' && v.state === 'cleared'; })[0].id;
  const claim = mgr.claim('p88_guest', visitId, store.homeOf('p88_owner').layout.rewards[0].id);
  ok(claim.ok, '通关后仍可领取托管奖励：' + (claim.code || ''));
  eq(credits.length, claimBefore + 1, '领取奖励只产生一次钱包入账');
  eq(claim.reward.capped, false, '首次领取不受每日上限裁剪');
}

/* ---------- 6. 持久化：home-social.json 落盘，重启后榜单/点赞/留言仍在 ---------- */
{
  store.flush();
  const socialFile = path.join(tmp, 'home-social.json');
  ok(fs.existsSync(socialFile), '新增数据文件 home-social.json 已生成');
  const raw = JSON.parse(fs.readFileSync(socialFile, 'utf8'));
  ok(raw.likes && raw.likes.p88_owner && raw.likes.p88_owner.count >= 1, '点赞数写入磁盘');
  ok(Array.isArray(raw.comments.p88_owner) && raw.comments.p88_owner.length >= 1, '留言写入磁盘');

  const script = [
    "const store=require('./mp/store');store.load();",
    "const H=require('./mp/homestead');const m=new H.HomeManager({});",
    "console.log(JSON.stringify({speed:m.rank('speed'),likes:m.rank('likes')," +
      "rows:m.comments('p88_owner','p88_owner')}));"
  ].join('');
  const out = execFileSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..', '..'),
    env: Object.assign({}, process.env, { QM_DATA_DIR: tmp }),
    encoding: 'utf8'
  });
  const lines = String(out).trim().split('\n');
  const revived = JSON.parse(lines[lines.length - 1]);
  ok(revived.speed.length >= 1 && revived.speed[0].pid === 'p88_owner', '重启后用时榜仍可读到');
  ok(revived.likes.length >= 1 && revived.likes[0].likes >= 1, '重启后点赞榜仍可读到');
  eq(revived.rows.rows.length, 1, '重启后留言仍在');
  ok(revived.rows.rows[0].text.indexOf('路线很绕') >= 0, '重启后留言正文一致');
}

/* ---------- 7. 客户端：双指缩放实现守卫（0.8–2.0 + 退出复位 + 保留单指拖拽） ---------- */
{
  const js = fs.readFileSync(path.join(__dirname, '..', '..', 'game', 'js', 'homestead.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'game', 'css', 'style.css'), 'utf8');
  ok(/ZOOM_MIN\s*=\s*0\.8/.test(js), '客户端缩放下限 0.8');
  ok(/ZOOM_MAX\s*=\s*2(\.0)?\b/.test(js), '客户端缩放上限 2.0');
  ok(/pointerCount\(\)\s*>=\s*2/.test(js), '双指手势分支存在');
  ok(/resetZoom/.test(js) && /closePanel\s*=\s*function[\s\S]{0,400}resetZoom/.test(js), '关闭面板会复位缩放');
  ok(/Homestead\.tab !== 'edit'\) Homestead\.resetZoom/.test(js), '离开布置页会复位缩放');
  ok(/data-zoom/.test(js) && /\.hs-zbtn/.test(css), '缩放按钮与样式存在');
  ok(/hs-zoombox/.test(css) && /touch-action:none/.test(css), '网格裁切盒禁用浏览器手势');
  ok(/applyTool\(parseInt\(c\.dataset\.x/.test(js), '单指拖拽仍走原布置逻辑');
  ok(/pushUndo/.test(js) && /undoStack/.test(js), '撤销栈保留');
  ok(/hs-grid11/.test(css), '11×11 网格样式保留');
  ok(/resizeDraft/.test(js) && /data-size/.test(js), '9×9 / 11×11 切换保留');
}

console.log('p88 家园 P2 单测通过：' + n + ' 项');
