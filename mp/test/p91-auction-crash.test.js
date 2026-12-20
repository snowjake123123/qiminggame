/* p91：拍卖竞价扣款窗口
   竞价走 wallet.debit + auctionSave + 同一份 commit journal：
   在扣款与落盘之间的任意崩溃点恢复，只能得到「扣款成功且出价生效」或「完全回滚」。
   运行：node mp/test/p91-auction-crash.test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

function freshDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qm-p91-bid-'));
  fs.writeFileSync(path.join(dir, 'profiles.json'), JSON.stringify({
    bidder: {
      id: 'bidder', name: '出价人', hero: 'sheng', maxFloor: 20, level: 20, exp: 0, totalExp: 0,
      levelVersion: 1, starterExpGranted: true, gold: 1000, diamond: 0,
      walletVersion: 1, walletImportedAt: Date.now(),
      keys: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }, keyVersion: 1, keyImportedAt: Date.now()
    },
    seller: { id: 'seller', name: '卖家', hero: 'sheng', maxFloor: 20, level: 20, gold: 0, diamond: 0, walletVersion: 1, walletImportedAt: Date.now() }
  }));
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
  "if (mode === 'bid') {",
  "  const { Wallet } = require(process.env.QM_WALLET);",
  "  const { Auction } = require(process.env.QM_AUCTION);",
  "  const hall = { players: new Map(), wallet: new Wallet(), social: null, mail: null };",
  "  const auction = new Auction(hall, { notify: function () {}, minLevel: 1 });",
  "  const session = { pid: 'bidder', name: '出价人', conn: { send: function () {} } };",
  "  store.__setCrashAt(Number(process.argv[2]) || 0);",
  "  try {",
  "    auction.bid(session, { reqId: 'bid-crash-' + process.argv[2], listingId: 'au_000001', amount: 200 });",
  "  } catch (e) { process.exit(7); }",
  "  process.exit(0);",
  "}",
  "if (mode === 'read') {",
  "  const l = store.auctionOf('au_000001') || {};",
  "  const out = {",
  "    gold: store.profile('bidder').gold,",
  "    top: l.topBid ? l.topBid.amount : 0,",
  "    tx: store.walletTxOf('bidder', 20).filter(function (t) { return t && t.type === 'auction_buy'; }).length,",
  "    bidRows: (l.bids || []).length,",
  "    leftover: require('fs').existsSync(store.journalPaths.journal)",
  "  };",
  "  if (process.argv[2] === 'twice') store.load();",
  "  console.log(JSON.stringify(out));",
  "}"
].join('\n');

function run(dir, args) {
  return execFileSync(process.execPath, ['-e', CHILD].concat(args || []), {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      QM_DATA_DIR: dir,
      QM_GAME_DATA: path.join(ROOT, 'game', 'data'),
      QM_STORE: path.join(ROOT, 'mp', 'store.js'),
      QM_WALLET: path.join(ROOT, 'mp', 'wallet.js'),
      QM_AUCTION: path.join(ROOT, 'mp', 'auction.js')
    }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}
function readState(dir, twice) {
  return JSON.parse(run(dir, ['read', twice ? 'twice' : '']));
}

/* 基线：正常竞价 */
{
  const dir = freshDir();
  run(dir, ['bid', '0']);
  const st = readState(dir);
  eq(st.gold, 800, '基线：出价扣款 200');
  eq(st.top, 200, '基线：最高价落盘');
  eq(st.tx, 1, '基线：一条 auction_buy 流水');
  eq(st.bidRows, 1, '基线：出价历史一条');
  eq(st.leftover, false, '基线：journal 已清理');
}

/* 崩溃点扫描 */
let pre = 0, post = 0;
for (let crashAt = 1; crashAt <= 24; crashAt++) {
  const dir = freshDir();
  let code = 0;
  try { run(dir, ['bid', String(crashAt)]); } catch (e) { code = e.status || 1; }
  const st = readState(dir);
  const isPre = st.gold === 1000 && st.top === 0 && st.tx === 0 && st.bidRows === 0;
  const isPost = st.gold === 800 && st.top === 200 && st.tx === 1 && st.bidRows === 1;
  ok(isPre || isPost, '崩溃点 ' + crashAt + ' 不允许只扣一半：' + JSON.stringify(st));
  eq(st.leftover, false, '崩溃点 ' + crashAt + ' journal 已清理');
  ok(code === 7 || code === 0, '崩溃点 ' + crashAt + ' 子进程退出码正常');
  if (isPre) pre++; else post++;
}
ok(pre >= 1, '存在竞价回滚结果');
ok(post >= 1, '存在竞价生效结果');

/* 恢复幂等 */
{
  const dir = freshDir();
  try { run(dir, ['bid', '9']); } catch (e) {}
  const once = readState(dir);
  const twice = readState(dir, true);
  eq(once.gold, twice.gold, '重复恢复余额一致');
  eq(twice.tx, 1, '重复恢复不重复扣款');
  eq(twice.bidRows, 1, '重复恢复不重复写出价历史');
  eq(twice.top, 200, '重复恢复最高价不变');
}

console.log('p91-auction-crash.test PASS · assertions=' + n);
