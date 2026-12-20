/* p86：聊天关闭后回到大厅 · 字号抬升可逆回归（node mp/test/p86-hall-chat-return.test.js）
   现象：手机进大厅 → 打开聊天（输入框聚焦、键盘弹出、视口变矮）→ 关闭聊天，
   大厅文字一直停在键盘态被抬到的 54px，卡片互相叠压。
   根因：P72.apply 抬字号时只判断“当前计算字号是否小于下限”，键盘收起后下限从
   54 降回 34，已内联成 54px 的元素因为“不小于下限”被跳过，旧值永久残留。
   本用例直接加载 game/js/main.js 里的 P72 适配块（不复制实现），用极简 DOM 走一遍
   “窄屏 → 键盘 → 聊天关闭回大厅 → 转宽屏”，断言字号能回落且不吞掉元素原有内联字号。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..', '..');
const src = fs.readFileSync(path.join(ROOT, 'game', 'js', 'main.js'), 'utf8');
const from = src.indexOf('const P72 =');
const to = src.indexOf('function fitStage(){');
assert.ok(from > 0 && to > from, 'main.js 中找不到 P72 适配块（const P72 ... function fitStage）');
const CODE = src.slice(from, to);

let n = 0;
function eq(a, b, label) { n++; assert.strictEqual(a, b, label + ' -> ' + JSON.stringify(a) + ' != ' + JSON.stringify(b)); }
function ok(v, label) { n++; assert.ok(v, label); }

/* ---------------- 极简 DOM：只实现 P72 用到的接口 ---------------- */
function El(opts) {
  opts = opts || {};
  this.cssFs = opts.cssFs == null ? 16 : opts.cssFs;
  this.inlineFs = opts.inlineFs || '';
  this.inlinePrio = opts.inlinePrio || '';
  this.childNodes = [];
  this.children = [];
  this.isConnected = true;
  this.isButton = !!opts.button;
  this.clientWidth = opts.clientWidth == null ? 300 : opts.clientWidth;
  this.scrollWidth = opts.scrollWidth == null ? this.clientWidth : opts.scrollWidth;
  this.attrs = {};
  const set = new Set(String(opts.cls || '').split(' ').filter(Boolean));
  const self = this;
  this.classList = {
    add() { for (const c of arguments) set.add(c); },
    remove() { for (const c of arguments) set.delete(c); },
    contains(c) { return set.has(c); },
    toggle(c, on) { if (on) set.add(c); else set.delete(c); }
  };
  this.style = {
    getPropertyValue(k) { return k === 'font-size' ? self.inlineFs : ''; },
    getPropertyPriority(k) { return k === 'font-size' ? self.inlinePrio : ''; },
    setProperty(k, v, p) { if (k === 'font-size') { self.inlineFs = String(v); self.inlinePrio = p || ''; } },
    removeProperty(k) { if (k === 'font-size') { self.inlineFs = ''; self.inlinePrio = ''; } }
  };
}
El.prototype.text = function (t) { this.childNodes.push({ nodeType: 3, nodeValue: t }); return this; };
El.prototype.append = function (c) { this.childNodes.push(c); this.children.push(c); return this; };
El.prototype.setAttribute = function (k, v) { this.attrs[k] = v == null ? '' : String(v); };
El.prototype.getAttribute = function (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; };
El.prototype.hasAttribute = function (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); };
El.prototype.removeAttribute = function (k) { delete this.attrs[k]; };
El.prototype.closest = function () { return this.isButton ? this : null; };
El.prototype.querySelectorAll = function (sel) {
  const out = [];
  const walk = function (node) {
    for (const c of node.children) {
      if (sel === '*') out.push(c);
      else if (sel === '[data-p84-lift]' && c.hasAttribute('data-p84-lift')) out.push(c);
      walk(c);
    }
  };
  walk(this);
  return out;
};

function makeDom(scale, innerWidth) {
  const stage = new El({ cssFs: 16 });
  stage.transform = 'matrix(' + scale + ', 0, 0, ' + scale + ', 0, 0)';
  const dom = {
    stage,
    scale,
    window: { innerWidth: innerWidth || 390, addEventListener() {} },
    document: {
      readyState: 'complete',
      getElementById(id) { return id === 'stage' ? stage : null; },
      addEventListener() {}
    },
    getComputedStyle(el) {
      const fs = el.inlineFs ? parseFloat(el.inlineFs) : el.cssFs;
      return {
        fontSize: fs + 'px',
        display: 'block',
        visibility: 'visible',
        transform: el.transform || 'none'
      };
    },
    DOMMatrixReadOnly: function (t) {
      const m = /matrix\(([^,]+),/.exec(String(t || ''));
      this.a = m ? parseFloat(m[1]) : 1;
    },
    MutationObserver: function () { this.observe = function () {}; },
    requestAnimationFrame: function () { return 1; }
  };
  dom.window.document = dom.document;
  return dom;
}

/* 大厅里的真实结构：功能卡文案（30px）+ 22px 说明 + 自带内联字号的标题 */
function buildHall(stage) {
  const btn = new El({ cls: 'mp-fn', button: true });
  const title = new El({ cls: 'fnt', cssFs: 30 });
  title.text('大 厅 聊 天');
  const sub = new El({ cls: 'fnt em', cssFs: 22 });
  sub.text('世界频道 · 队伍招募');
  const slot = new El({ cls: 'mp-tb-slot', cssFs: 22 });
  slot.text('返回');
  btn.append(title).append(sub).append(slot);
  /* 返回按钮自身带文案：溢出时应按最长文案撑开，而不是折行 */
  const back = new El({ cls: 'mp-tb-back', button: true, cssFs: 30 });
  back.text('‹ 返 回');
  const card = new El({ cls: 'mp-hall-card', cssFs: 30 });
  const cap = new El({ cls: 'mp-hall-bottom', cssFs: 22, inlineFs: '22px', inlinePrio: 'important' });
  cap.text('千层大厅 · 同层共享怪物、宝箱与掉落 · 队伍最多 4 人');
  const big = new El({ cls: 'logo', cssFs: 96, inlineFs: '96px', inlinePrio: 'important' });
  big.text('千层魔塔');
  card.append(cap).append(big);
  const chat = new El({ cls: 'sc-chat-stage', cssFs: 34 });
  chat.text('聊天');
  stage.append(btn).append(back).append(card).append(chat);
  return { btn, title, sub, back, card, cap, big, chat };
}

function boot(scale, innerWidth) {
  const dom = makeDom(scale, innerWidth);
  const hall = buildHall(dom.stage);
  const ctx = {
    window: dom.window,
    document: dom.document,
    getComputedStyle: dom.getComputedStyle,
    DOMMatrixReadOnly: dom.DOMMatrixReadOnly,
    MutationObserver: dom.MutationObserver,
    requestAnimationFrame: dom.requestAnimationFrame,
    console
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  return { dom, hall, P72: ctx.window.P72 || ctx.P72 };
}

/* ---------------- 1. 390 档：正常进入大厅，字号抬到 34 ---------------- */
{
  const env = boot(0.3611, 390);
  env.P72.apply();
  eq(env.P72.minVisual, 12.2, '视觉字号下限仍是 12.2');
  eq(env.hall.title.style.getPropertyValue('font-size'), '34px', '30px 功能卡文案抬到 34px');
  eq(env.hall.title.style.getPropertyPriority('font-size'), 'important', '抬升使用 !important');
  eq(env.hall.sub.style.getPropertyValue('font-size'), '34px', '22px 说明文案同样抬到 34px');
  ok(env.hall.title.hasAttribute('data-p84-lift'), '抬升元素打 data-p84-lift 标记');
  eq(env.hall.cap.style.getPropertyValue('font-size'), '34px', '22px 内联小字同样抬到 34px');
  eq(env.hall.big.style.getPropertyValue('font-size'), '96px', '本就够大的内联字号不被改动');
}

/* ---------------- 2. 聊天输入框聚焦：键盘压缩视口，字号抬到 54 ---------------- */
{
  const env = boot(0.3611, 390);
  env.P72.apply();
  // 键盘弹出：同一批节点，舞台缩放变小
  env.dom.stage.transform = 'matrix(0.2281, 0, 0, 0.2281, 0, 0)';
  env.P72.apply();
  eq(env.hall.title.style.getPropertyValue('font-size'), '54px', '键盘态（缩放 0.2281）抬到 54px');
  eq(env.hall.sub.style.getPropertyValue('font-size'), '54px', '键盘态说明文案同样抬到 54px');
  eq(env.hall.chat.style.getPropertyValue('font-size'), '54px', '聊天面板文案一并抬到 54px');
}

/* ---------------- 3. 关闭聊天回到大厅：缩放回到 0.3611，字号必须回落到 34 ---------------- */
{
  const env = boot(0.3611, 390);
  env.P72.apply();
  env.dom.stage.transform = 'matrix(0.2281, 0, 0, 0.2281, 0, 0)';
  env.P72.apply();
  // 关闭聊天：面板节点移除（触发 MutationObserver → P72.schedule → apply），键盘收起
  const i = env.dom.stage.children.indexOf(env.hall.chat);
  if (i >= 0) env.dom.stage.children.splice(i, 1);
  env.hall.chat.isConnected = false;
  env.dom.stage.transform = 'matrix(0.3611, 0, 0, 0.3611, 0, 0)';
  env.P72.apply();
  eq(env.hall.title.style.getPropertyValue('font-size'), '34px', '回到大厅后功能卡文案回落 34px（不再停留 54px）');
  eq(env.hall.sub.style.getPropertyValue('font-size'), '34px', '回到大厅后说明文案回落 34px');
  eq(env.hall.cap.style.getPropertyValue('font-size'), '34px', '回到大厅后下沿说明回落 34px');
  eq(env.hall.big.style.getPropertyValue('font-size'), '96px', '自带 96px 内联的大标题始终不受影响');
  // 再跑一次（聊天关闭本身还会触发一次重算）必须幂等
  env.P72.apply();
  eq(env.hall.title.style.getPropertyValue('font-size'), '34px', '重复适配后字号保持稳定（幂等）');
}

/* ---------------- 4. 转回宽屏：撤掉全部内联抬升 ---------------- */
{
  const env = boot(0.3611, 390);
  env.P72.apply();
  eq(env.hall.title.style.getPropertyValue('font-size'), '34px', '窄屏先抬到 34px');
  env.dom.window.innerWidth = 1200;
  env.P72.apply();
  eq(env.hall.title.style.getPropertyValue('font-size'), '', '宽屏撤掉窄屏抬升');
  ok(!env.hall.title.hasAttribute('data-p84-lift'), '宽屏清掉 data-p84-lift');
  eq(env.hall.cap.style.getPropertyValue('font-size'), '22px', '宽屏还原元素原有的内联字号');
  eq(env.hall.cap.style.getPropertyPriority('font-size'), 'important', '原有内联字号优先级不被吞掉');
}

/* ---------------- 5. 抬升后的二次适配：溢出打 p84-wrap，按钮打 p84-grow ---------------- */
{
  const env = boot(0.3611, 390);
  env.hall.title.clientWidth = 100; env.hall.title.scrollWidth = 180;
  env.hall.back.clientWidth = 100; env.hall.back.scrollWidth = 180;
  env.P72.apply();
  ok(env.hall.title.classList.contains('p84-wrap'), '普通文本溢出改折行 p84-wrap');
  ok(env.hall.back.classList.contains('p84-grow'), '按钮自身文案溢出按最长行撑开 p84-grow');
  // 缩放回升、不再溢出时，折行标记要撤掉
  env.hall.title.clientWidth = 300; env.hall.title.scrollWidth = 300;
  env.hall.back.clientWidth = 300; env.hall.back.scrollWidth = 300;
  env.P72.apply();
  ok(!env.hall.title.classList.contains('p84-wrap'), '不再溢出时撤掉 p84-wrap');
  ok(!env.hall.back.classList.contains('p84-grow'), '不再溢出时撤掉 p84-grow');
}

console.log('p86-hall-chat-return.test.js 通过 ' + n + ' 条断言');
