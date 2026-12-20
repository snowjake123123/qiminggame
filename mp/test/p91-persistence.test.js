/* p91：持久化原子性 / 崩溃注入
   1) 单事务（钱包扣款 + 拍卖落单 + 摆摊 + 邮件）在不同文件系统写点断电：
      恢复后要么整笔生效，要么整笔回滚，不能只落一半
   2) journal 重放幂等：同一事务恢复两次不会重复记账
   运行：node mp/test/p91-persistence.test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const STORE = path.join(ROOT, 'mp', 'store.js');
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

function freshDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p91-crash-'));
  const profiles = {
    buyer: {
      id: 'buyer', name: '买家', hero: 'sheng', maxFloor: 20, level: 20, exp: 0, totalExp: 0,
      levelVersion: 1, starterExpGranted: true, gold: 1000, diamond: 0,
      walletVersion: 1, walletImportedAt: Date.now(),
      keys: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }, keyVersion: 1, keyImportedAt: Date.now(),
      signin: { last: '', streak: 0, cycle: 0, total: 0 }, starterGiftAt: 1
    },
    seller: {
      id: 'seller', name: '卖家', hero: 'sheng', maxFloor: 20, level: 20,
      gold: 0, diamond: 0, walletVersion: 1, walletImportedAt: Date.now(),
      keys: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }, keyVersion: 1, keyImportedAt: Date.now()
    }
  };
  fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify(profiles));
  fs.writeFileSync(path.join(dir, 'auction-listings.json'), JSON.stringify({
    seq: 1,
    listings: {
      au_000001: {
        id: 'au_000001', sellerPid: 'seller', sellerName: '卖家', mode: 'bid', status: 'active',
        itemId: 'ai_000001', startPrice: 50, step: 10, currentPrice: 50, topBid: null,
        createdAt: Date.now(), expireAt: Date.now() + 3600000, bidCount: 0, bids: [],
        snapshot: { name: '测试长剑', tplId: 1, rarity: 0, enh: 0 }
      }
    }
  }));
  return dir;
}

const CHILD = [
  "const store = require(process.env.QM_STORE);",
  "store.load();",
  "const mode = process.argv[1];",
  "if (mode === 'write') {",
  "  const p = store.profile('buyer');",
  "  p.gold = 940;",
  "  store.addWalletTx({ id: 'w_tx_crash', pid: 'buyer', type: 'auction_buy', gold: -60, diamond: 0, balanceGold: 940, balanceDiamond: 0, refId: 'au_000001', at: Date.now() });",
  "  const l = store.auctionOf('au_000001');",
  "  l.topBid = { pid: 'buyer', name: '买家', amount: 60, at: Date.now(), txId: 'w_tx_crash' };",
  "  l.currentPrice = 60; l.bidCount = 1;",
  "  store.auctionSave(l);",
  "  store.auctionJournalAdd({ kind: 'bid', state: 'held', listingId: 'au_000001', bidderPid: 'buyer', amount: 60, txBid: 'w_tx_crash' });",
  "  store.stallSave({ id: 'st_000001', ownerPid: 'buyer', ownerName: '买家', name: '测试摊', status: 'open', x: 5, y: 5, createdAt: Date.now(), expireAt: Date.now() + 60000, items: [], totals: { sold: 0, gross: 0, tax: 0, net: 0 } });",
  "  store.mailAdd('buyer', { kind: 'system', title: '崩溃注入邮件', body: 'x', attach: { gold: 1 } });",
  "  store.__setCrashAt(Number(process.argv[2]) || 0);",
  "  try { store.flush(); } catch (e) { process.exit(7); }",
  "  process.exit(0);",
  "}",
  "if (mode === 'read') {",
  "  const l = store.auctionOf('au_000001') || {};",
  "  const out = {",
  "    gold: store.profile('buyer').gold,",
  "    top: l.topBid ? l.topBid.amount : 0,",
  "    tx: store.walletTxOf('buyer', 20).filter(function (t) { return t && t.id === 'w_tx_crash'; }).length,",
  "    journal: store.auctionJournalAll().filter(function (e) { return e && e.txBid === 'w_tx_crash'; }).length,",
  "    mail: store.mailList('buyer').filter(function (m) { return m && m.title === '崩溃注入邮件'; }).length,",
  "    stalls: store.stallsAll().filter(function (s) { return s && s.id === 'st_000001'; }).length,",
  "    leftover: require('fs').existsSync(store.journalPaths.journal),",
  "    commit: require('fs').existsSync(store.journalPaths.commit)",
  "  };",
  "  if (process.argv[2] === 'twice') { store.load(); }",
  "  console.log(JSON.stringify(out));",
  "}"
].join('\n');

function run(dir, args) {
  return execFileSync(process.execPath, ['-e', CHILD].concat(args || []), {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      QM_DATA_DIR: dir,
      QM_GAME_DATA: path.join(ROOT, 'game', 'data'),
      QM_STORE: STORE
    }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}
function readState(dir, twice) {
  const raw = run(dir, ['read', twice ? 'twice' : '']);
  try { return JSON.parse(raw); } catch (e) { console.error('[debug] raw=', JSON.stringify(raw)); throw e; }
}

/* ---------- 0. 无崩溃基线：一笔事务四类数据都落盘 ---------- */
{
  const dir = freshDir();
  run(dir, ['write', '0']);
  const st = readState(dir);
  eq(st.gold, 940, '基线：钱包扣款落盘');
  eq(st.top, 60, '基线：拍卖最高价落盘');
  eq(st.tx, 1, '基线：钱包流水一条');
  eq(st.journal, 1, '基线：拍卖流水一条');
  eq(st.mail, 1, '基线：邮件一封');
  eq(st.stalls, 1, '基线：摊位一个');
  eq(st.leftover, false, '基线：journal 已清理');
}

/* ---------- 1. 崩溃点扫描：只允许“整笔生效”或“整笔回滚” ---------- */
let pre = 0, post = 0;
for (let crashAt = 1; crashAt <= 24; crashAt++) {
  const dir = freshDir();
  let code = 0;
  try { run(dir, ['write', String(crashAt)]); } catch (e) { code = e.status || 1; }
  const st = readState(dir);
  const isPre = st.gold === 1000 && st.top === 0 && st.tx === 0 && st.mail === 0 && st.stalls === 0 && st.journal === 0;
  const isPost = st.gold === 940 && st.top === 60 && st.tx === 1 && st.mail === 1 && st.stalls === 1 && st.journal === 1;
  ok(isPre || isPost, '崩溃点 ' + crashAt + ' 不允许半提交：' + JSON.stringify(st));
  eq(st.leftover, false, '崩溃点 ' + crashAt + ' 恢复后 journal 已清理');
  if (isPre) pre++; else post++;
  ok(code === 7 || code === 0, '崩溃点 ' + crashAt + ' 子进程正常退出');
}
ok(pre >= 1, '存在“回滚”结果（崩溃在 journal 落盘前）');
ok(post >= 1, '存在“重放生效”结果（崩溃在 journal 落盘后）');

/* ---------- 2. 恢复幂等：恢复两次不会重复记账 ---------- */
{
  const dir = freshDir();
  try { run(dir, ['write', '8']); } catch (e) {}
  const once = readState(dir);
  const twice = readState(dir, true);
  eq(once.gold, twice.gold, '重复恢复后余额一致');
  eq(once.tx, twice.tx, '重复恢复不重复写钱包流水');
  eq(once.mail, twice.mail, '重复恢复不重复写邮件');
  eq(once.stalls, twice.stalls, '重复恢复不重复写摊位');
  eq(twice.tx, 1, '钱包流水仍然只有一条');
}

/* ---------- 3. 损坏 journal：不阻塞启动 ---------- */
{
  const dir = freshDir();
  run(dir, ['write', '0']);
  const bad = path.join(dir, 'commit-journal.json');
  fs.writeFileSync(bad, '{broken');
  const st = readState(dir);
  eq(st.gold, 940, '损坏 journal 时仍能读取已提交数据');
  ok(!fs.existsSync(bad), '损坏 journal 被移走');
}

console.log('p91-persistence.test PASS · assertions=' + n);
