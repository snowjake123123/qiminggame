/* p54 G4：新手引导
   - 覆盖五个节点：大厅 → 进层 → 战斗 → 组队 → 洞窟
   - 每个节点只在第一次到达时提示一次，进度存 localStorage，可整体跳过
   - 提示为不阻挡操作的小卡片，8 秒自动收起 */
const Guide = {
  key: 'qianceng_guide_v1',
  done: {},
  showing: '',
  timer: 0,
  STEPS: {
    hall: { t: '大厅', d: '顶部功能带可以进邮箱、签到、竞技场与排行榜；点击任意楼层即可进入联机层。' },
    floor: { t: '进层', d: '点击地面移动，靠近魔物进入战斗；同层怪物、宝箱与掉落由所有人共享。' },
    battle: { t: '战斗', d: '回合制下选择攻击 / 技能 / 药水 / 防御，15 秒不操作会自动普攻；倒地后可等待队友救援。' },
    team: { t: '组队', d: '同层可邀请最多 4 人组队，由队长带队上楼；队伍击杀的掉落有 30 秒保护期。' },
    cave: { t: '洞窟', d: '队长消耗一把对应颜色的钥匙开启洞窟，全队进入同一个实例；离开洞窟后进度重置。' }
  }
};
Guide.boot = function () {
  if (Guide.booted) return;
  Guide.booted = true;
  try {
    const raw = JSON.parse(localStorage.getItem(Guide.key) || 'null');
    if (raw && raw.done) Guide.done = raw.done;
    if (raw && raw.skip) Guide.skipAll = true;
  } catch (e) {}
};
Guide.save = function () {
  try { localStorage.setItem(Guide.key, JSON.stringify({ done: Guide.done, skip: !!Guide.skipAll })); } catch (e) {}
};
Guide.mark = function (k) {
  if (!k) return;
  Guide.done[k] = 1;
  Guide.save();
};
Guide.node = function (k) {
  Guide.boot();
  /* 面板/地图重建会把提示节点一起清掉；此时允许重新挂回，不把玩家卡死在「已显示」状态 */
  if (Guide.showing && (!Guide.box || !Guide.box.isConnected)) Guide.clear();
  /* 新节点优先：旧的提示还没关就让位，保证五个节点都有机会露出 */
  if (Guide.showing && Guide.showing !== k) Guide.clear();
  if (!k || Guide.skipAll || Guide.done[k] || Guide.showing) return false;
  const st = Guide.STEPS[k];
  if (!st) return false;
  Guide.show(k, st);
  return true;
};
Guide.show = function (k, st) {
  if (!document.body) return;
  Guide.clear();
  const box = document.createElement('div');
  box.className = 'guide-tip';
  box.innerHTML =
    '<div class="guide-k">新 手 引 导 · ' + st.t + '</div>' +
    '<div class="guide-d">' + st.d + '</div>' +
    '<div class="guide-btns"><button class="guide-ok" id="guideOk">知 道 了</button>' +
    '<button class="guide-skip" id="guideSkip">跳过引导</button></div>';
  /* p56：挂到 1080×1920 舞台内，跟随舞台缩放与安全区，避免固定在视口时压住 HUD */
  (document.getElementById('stage') || document.body).appendChild(box);
  Guide.box = box;
  Guide.showing = k;
  const close = function (mark) {
    if (mark) Guide.mark(k);
    Guide.clear();
  };
  box.querySelector('#guideOk').onclick = function () { Audio2.click(); close(true); };
  box.querySelector('#guideSkip').onclick = function () { Audio2.click(); Guide.skipAll = true; Guide.save(); close(false); };
  clearTimeout(Guide.timer);
  Guide.timer = setTimeout(function () { close(false); }, 8000);
};
Guide.clear = function () {
  clearTimeout(Guide.timer);
  if (Guide.box && Guide.box.parentNode) Guide.box.parentNode.removeChild(Guide.box);
  Guide.box = null;
  Guide.showing = '';
};
