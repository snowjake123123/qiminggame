/* 联机 Phase 1：双人同层
   大厅 / 房间 / 同层地图 / 共享战斗 / 交付归属 / 队长发起上楼
   未连接或单机时完全不进入本模块，原单机逻辑保持不变。 */
const MP = {
  active: false, inLobby: false, room: null, layout: null, code: null,
  pid: null, name: '', hero: 'sheng', profile: null,
  peers: {}, dead: new Set(), taken: new Set(), monHP: {}, snap: null,
  stairs: null, selfPos: null, attackTarget: null, attackTimer: null,
  downBanner: null, hud: null, statsHash: '', statsTick: 0, fx: [],
  lastVote: null, everConnected: false, pending: null, resuming: false,
  /* p57：已主动返回主页。置位后忽略迟到的房间/楼层/离场回执，避免被自动拉回游戏 */
  away: false,
  mode: 'hall', floor: 0, hall: null, team: null, queued: null,
  combatMode: 'click', serverMode: 'click', lastModeSwitchAt: 0, diff: null, serverOffset: 0,
  bubbles: {},
  /* p63：头顶名牌改为屏幕坐标绘制；复活渐入时间戳 */
  peerTags: [], reviveAt: {}, serverKeys: null,
  dropEnts: new Map(), dropUid: 1, pendingFloor: 0, floorCount: 0, helloDone: false,
  // p49 G2：服务端钱包展示缓存（金币/钻石的唯一来源）
  wallet: { gold: 0, diamond: 0, version: 0, imported: false, ready: false },
  /* p70：家园访客状态（进入后由 layout.home 填充） */
  home: null, _homeReconnect: false,
  /* p91：服务端会话令牌；登录时下发，重连必须带回，公开 id 仅用于展示 */
  token: '', publicId: '',
  /* p96：本机设备指纹，legacy 重绑时证明来源 */
  deviceId: '',
  /* p101：管理员一次性迁移码（认领未绑定老档案 / 恢复账号） */
  claimCode: ''
};

MP.storageKey = 'qianceng_mota_mp_v1';
MP.authKey = 'qianceng_mota_mp_auth_v1';
/* p101：管理员发放的一次性迁移码，用于认领未绑定老档案 / 恢复丢失令牌的账号 */
MP.claimKey = 'qianceng_mota_mp_claim_v1';
/* p106：无令牌重绑失败的本地刹车状态（避免重复自动重试把 p96 的锁定次数打满） */
MP.authGuardKey = 'qianceng_mota_mp_auth_guard_v1';
MP.sessionKey = 'qianceng_mota_mp_room_v1';
/* p55：刷新前最后一帧的血量（sessionStorage，仅本标签页），用于重连时上报残血 */
MP.hpKey = 'qianceng_mota_mp_hp_v1';
/* 页面启动即记住刷新前的残血：标题页/关闭浮层可能先清 sessionStorage，这里留一份内存副本 */
MP.lastHpHint = (function () {
  try { return Math.max(0, Math.round(Number(sessionStorage.getItem(MP.hpKey)) || 0)); } catch (e) { return 0; }
})();
MP.rememberHp = function () {
  const hp = Math.max(0, Math.round(Number(S.hp) || 0));
  MP.lastHpHint = hp;
  try { sessionStorage.setItem(MP.hpKey, String(hp)); } catch (e) {}
};
MP.clearHp = function () {
  MP.lastHpHint = 0;
  try { sessionStorage.removeItem(MP.hpKey); } catch (e) {}
};

/* 联机属性唯一来源：所选角色模板 + 装备/天赋/套装，显示与上报完全同源 */
/* B2：玩家名会进 innerHTML，统一转义，避免昵称注入 */
MP.escName = function (v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};
MP.stats = function () { return playerStats(MP.hero); };
/* p93：他人统一用 publicId 寻址，自己保留内部 pid（服务端按 viewer 区分）。
   peerKey 接受「id 字符串」或「服务端下发的玩家对象」，永远返回可直接用于寻址的键。 */
MP.peerKey = function (v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (v.pid && String(v.pid) === String(MP.pid)) return String(v.pid);
  return String(v.publicId || v.pid || '');
};
MP.isSelf = function (v) {
  if (v == null || v === '') return false;
  const id = (typeof v === 'string') ? v : String(v.pid || '');
  return !!id && id === String(MP.pid);
};
MP.build = function () {
  const b = playerBuild(MP.hero);
  // 告知服务端本角色装备覆盖了哪些 Buff 词条，服务端按同一套 Buff 公式结算
  b.affixBuffs = (typeof BuffEngine !== 'undefined') ? Object.keys(BuffEngine.affixBuffs()) : [];
  return b;
};
/* B2：上报给服务端的资料卡快照（服务端据此登记物品归属、拼资料卡）
   注意：不含金币以外的钱包信息、不含任务与内部 id；装备只带交易必需的 uid / 词条 */
MP.cardInfo = function () {
  const gear = [], items = [], uids = [], equippedUids = [];
  SLOTS.forEach(function (slot) {
    const it = S.equipped[slot];
    if (!it || it.tplId == null) return;
    const tpl = eqTpl(it.tplId);
    if (it.uid) equippedUids.push(it.uid);
    gear.push({
      slot: slot, uid: it.uid || 0, tplId: it.tplId, name: tpl.name, rarity: tpl.rarity,
      enh: it.enh || 0, stats: itemStats(it), affixes: it.affixes || []
    });
  });
  (S.bag || []).forEach(function (b) {
    if (!b || b.kind !== 'equip' || b.tplId == null || !b.uid) return;
    const tpl = eqTpl(b.tplId);
    uids.push(b.uid);
    items.push({
      uid: b.uid, tplId: b.tplId, name: tpl.name, rarity: tpl.rarity,
      enh: b.enh || 0, stats: itemStats(b), affixes: b.affixes || []
    });
  });
  return {
    level: MP.level || 1, exp: MP.exp || 0, maxFloor: S.maxFloor || 1,
    hp: Math.round(S.hp || 0), hpMax: playerStats().hpMax,
    power: (typeof power === 'function') ? power() : 0,
    skillPower: (typeof Skills !== 'undefined' && Skills.powerBonus) ? Skills.powerBonus() : 0,
    gold: Math.max(0, Math.round(S.gold || 0)), diamond: Math.max(0, Math.round(S.diamond || 0)),
    bagCount: (S.bag || []).length,
    uids: uids, equippedUids: equippedUids, gear: gear, items: items,
    talents: { atk: (S.talents && S.talents.atk) || 0, def: (S.talents && S.talents.def) || 0, hp: (S.talents && S.talents.hp) || 0 }
  };
};

/* ---------- p106：身份存储分级降级 ----------
   微信内置浏览器（Android X5 / iOS WKWebView）会禁用或清理 localStorage：读写抛
   SecurityError / QuotaExceededError 时，p91 的会话令牌与 p96 的设备指纹会一起丢失，
   客户端只剩 pid，于是每次都走「无令牌重绑」，撞上 p96 的 24h 限频 / 24h 锁定，
   表现就是「身份校验失败」且越试越锁。
   这里按 localStorage → sessionStorage → cookie 逐级降级，并保留内存兜底：
   - 写入时尽量写满所有可用层级，任一层活下来就能恢复身份
   - 读取时按写入时间戳取最新值，避免某层残留旧令牌覆盖新令牌 */
MP.storeTiers = ['local', 'session', 'cookie'];
MP._memStore = {};
/* 180 天；令牌本身服务端只存哈希，cookie 仅作为 localStorage 的后备 */
MP.cookieLifetime = 15552000;
MP.cookieGet = function (name) {
  let all = '';
  try { all = String(document.cookie || ''); } catch (e) { return ''; }
  const parts = all.split(';');
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i].replace(/^\s+/, '');
    const eq = s.indexOf('=');
    if (eq <= 0) continue;
    if (s.slice(0, eq) !== name) continue;
    const raw = s.slice(eq + 1);
    try { return decodeURIComponent(raw); } catch (e) { return raw; }
  }
  return '';
};
MP.cookieSet = function (name, value) {
  try {
    document.cookie = name + '=' + encodeURIComponent(String(value)) +
      '; path=/; max-age=' + MP.cookieLifetime + '; SameSite=Lax';
    return MP.cookieGet(name) === String(value);
  } catch (e) { return false; }
};
MP.cookieDel = function (name) {
  try { document.cookie = name + '=; path=/; max-age=0; SameSite=Lax'; } catch (e) {}
};
/* 返回成功写入的层级，供自检与测试断言。
   opts.noCookie：失败计数这类非关键状态只写本地存储，避免每个静态资源请求都带上大 cookie */
MP.storeSet = function (key, value, opts) {
  const wrap = JSON.stringify({ at: Date.now(), v: String(value == null ? '' : value) });
  const done = [];
  try { localStorage.setItem(key, wrap); done.push('local'); } catch (e) {}
  try { sessionStorage.setItem(key, wrap); done.push('session'); } catch (e) {}
  if (!(opts && opts.noCookie) && MP.cookieSet(key, wrap)) done.push('cookie');
  MP._memStore[key] = wrap;
  MP.storeTiers = done;
  return done;
};
MP.storeGet = function (key) {
  let best = null;
  const consider = function (raw) {
    if (raw == null || raw === '') return;
    let at = 0, v = String(raw);
    try {
      const o = JSON.parse(v);
      if (o && typeof o === 'object' && typeof o.v === 'string' && typeof o.at === 'number') { at = o.at; v = o.v; }
    } catch (e) {}
    if (!best || at > best.at) best = { at: at, v: v };
  };
  try { consider(localStorage.getItem(key)); } catch (e) {}
  try { consider(sessionStorage.getItem(key)); } catch (e) {}
  try { consider(MP.cookieGet(key)); } catch (e) {}
  consider(MP._memStore[key]);
  return best ? best.v : '';
};
MP.storeRemove = function (key) {
  try { localStorage.removeItem(key); } catch (e) {}
  try { sessionStorage.removeItem(key); } catch (e) {}
  MP.cookieDel(key);
  delete MP._memStore[key];
};
/* p106：deviceId 不依赖安全上下文 —— HTTP 下 crypto.randomUUID / subtle 不可用，
   老 X5 内核也可能没有 getRandomValues；有就优先用，没有就用时间 + Math.random 兜底。 */
MP.newDeviceId = function () {
  let hex = '';
  try {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function' &&
      typeof Uint8Array !== 'undefined') {
      const arr = new Uint8Array(12);
      crypto.getRandomValues(arr);
      for (let i = 0; i < arr.length; i++) hex += ('0' + arr[i].toString(16)).slice(-2);
    }
  } catch (e) { hex = ''; }
  if (hex) return 'd' + hex;
  let rnd = '';
  for (let i = 0; i < 5; i++) rnd += Math.random().toString(36).slice(2, 10);
  return 'd' + Date.now().toString(36) + rnd;
};

MP.loadIdentity = function () {
  let d = null;
  try { d = JSON.parse(MP.storeGet(MP.storageKey) || 'null'); } catch (e) { d = null; }
  /* p106：一次打开里标题页 / 大厅 / 断线恢复都会调用本函数；内存已有身份时不再重新生成，
     否则存储写不进去的微信环境会每次换 deviceId，把 p96 的来源校验直接打到锁定 */
  if ((!d || !d.pid) && MP.pid) {
    d = { pid: MP.pid, name: MP.name, hero: MP.hero, level: MP.level, exp: MP.exp, device: MP.deviceId };
  }
  if (!d || !d.pid) d = { pid: 'p' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3), name: '' };
  MP.pid = d.pid;
  /* p96：本机设备指纹（只用于服务端 legacy 重绑的来源校验，不对外展示） */
  if (!d.device && MP.deviceId) d.device = MP.deviceId;
  if (!d.device) d.device = MP.newDeviceId();
  MP.deviceId = String(d.device);
  /* p91：读取服务端会话令牌；pid 变更（换号/清档）时旧令牌作废。
     读不到（存储被清理）时保留内存里的令牌，避免一次读取失败就被当成丢失。 */
  try {
    const a = JSON.parse(MP.storeGet(MP.authKey) || 'null');
    if (a && a.pid === MP.pid && a.token) { MP.token = String(a.token); MP.publicId = String(a.publicId || ''); }
    else if (a) { MP.token = ''; MP.publicId = ''; }
  } catch (e) {}
  /* p101：迁移码优先取地址栏 ?claim=，其次取本机暂存（授权后立即从地址栏抹掉） */
  MP.claimCode = '';
  try {
    const q = new URLSearchParams(location.search || '');
    const c = q.get('claim') || '';
    if (c) {
      MP.claimCode = String(c).toUpperCase().replace(/[^0-9A-Z]/g, '');
      MP.storeSet(MP.claimKey, MP.claimCode);
      q.delete('claim');
      const rest = q.toString();
      history.replaceState(null, '', location.pathname + (rest ? '?' + rest : '') + (location.hash || ''));
      /* p106：带了新迁移码说明玩家在做主动恢复，清掉本机刹车状态，允许重新握手 */
      MP.resetAuthGuard();
    } else {
      MP.claimCode = String(MP.storeGet(MP.claimKey) || '');
    }
  } catch (e) { MP.claimCode = ''; }
  /* p69：联机昵称以单人存档为准，存档里没有才退回本地联机身份 */
  const soloName = (typeof S !== 'undefined' && typeof sanitizeNickname === 'function')
    ? sanitizeNickname(S.name).name : '';
  MP.name = soloName || d.name || ('游侠' + MP.pid.slice(-3).toUpperCase());
  // p47：联机等级/经验优先读取本地身份，其次读取单人存档；两者保持同步
  const soloLv = (typeof S !== 'undefined' && Number(S.level)) ? Number(S.level) : 1;
  const soloExp = (typeof S !== 'undefined' && Number(S.exp)) ? Number(S.exp) : 0;
  if ((Number(d.level) || 1) >= soloLv) {
    MP.level = Math.max(1, Math.min(60, Math.round(Number(d.level) || 1)));
    MP.exp = Math.max(0, Math.round(Number(d.exp) || 0));
  } else {
    MP.level = Math.max(1, Math.min(60, Math.round(soloLv)));
    MP.exp = Math.max(0, Math.round(soloExp));
  }
  if (typeof S !== 'undefined') { S.level = MP.level; S.exp = MP.exp; }
  // B2-05：优先使用玩家当前存档角色，避免联机身份固定成笙
  if (typeof S !== 'undefined' && HERO_DEF[S.hero]) MP.hero = S.hero;
  else MP.hero = HERO_DEF[d.hero] ? d.hero : 'sheng';
  // p26：联机战斗模式（click 点击 / turn 回合制）随身份持久化
  MP.combatMode = d.combat === 'turn' ? 'turn' : 'click';
  MP.saveIdentity();
};
MP.saveIdentity = function () {
  MP.storeSet(MP.storageKey, JSON.stringify({
    pid: MP.pid, name: MP.name, hero: MP.hero, combat: MP.combatMode,
    level: MP.level || 1, exp: MP.exp || 0, device: MP.deviceId || ''
  }));
};
/* p91：令牌只存本机，用于重连时证明身份；服务端只保存哈希。
   p106：同时写入 cookie 等后备层级，微信清 localStorage 后仍能证明身份 */
MP.saveToken = function (token, publicId) {
  if (!token) return;
  MP.token = String(token);
  if (publicId) MP.publicId = String(publicId);
  MP.storeSet(MP.authKey, JSON.stringify({ pid: MP.pid, token: MP.token, publicId: MP.publicId }));
  MP.resetAuthGuard();
};
/* ---------- p106：无令牌重绑的客户端刹车 ----------
   p96 的规则是「来源指纹连续不匹配 5 次锁 24 小时」。微信里存储被清理时每次打开都会
   重新生成 deviceId，若继续自动重试，失败次数会很快打满并永久锁定；
   所以本机连续失败 2 次（或遇到限频 / 锁定 / 认领类致命码）就停止自动握手，
   改成弹出可操作提示：重试、复制链接到系统浏览器、或使用迁移码。
   时间型错误（限频 / 锁定）冷却 30 分钟后再自动试一次；来源不匹配这类需要换环境
   才能解决的问题只能手动重试，避免隔一段时间自动重试把 5 次失败慢慢打满。 */
MP.AUTH_FAIL_MAX = 2;
MP.AUTH_GUARD_TTL = 30 * 60 * 1000;
MP.AUTH_MANUAL_TTL = 24 * 3600 * 1000;
MP.AUTH_COOLDOWN = { E_AUTH_REBIND_LIMIT: MP.AUTH_GUARD_TTL, E_AUTH_LOCKED: MP.AUTH_GUARD_TTL };
MP.AUTH_STOP_CODES = {
  E_AUTH_REBIND_LIMIT: 1, E_AUTH_LOCKED: 1, E_AUTH_REBIND_PUBLIC: 1,
  E_AUTH_CLAIM_REQUIRED: 1, E_AUTH_CLAIM_FAILED: 1, E_AUTH_CLAIM_LOCKED: 1,
  E_AUTH_CLAIM_CODE: 1, E_AUTH_CLAIM_LIMIT: 1
};
MP.authGuard = { fails: 0, code: '', at: 0, blocked: false };
MP.loadAuthGuard = function () {
  MP.authGuard = { fails: 0, code: '', at: 0, blocked: false };
  let g = null;
  try { g = JSON.parse(MP.storeGet(MP.authGuardKey) || 'null'); } catch (e) { g = null; }
  if (!g || typeof g !== 'object') return MP.authGuard;
  const at = Number(g.at) || 0;
  const code = String(g.code || '').slice(0, 32);
  if (g.blocked) {
    const ttl = MP.AUTH_COOLDOWN[code] || MP.AUTH_MANUAL_TTL;
    if (Date.now() - at > ttl) return MP.authGuard;
  }
  MP.authGuard = {
    fails: Math.max(0, Math.round(Number(g.fails) || 0)),
    code: code, at: at, blocked: !!g.blocked
  };
  return MP.authGuard;
};
MP.saveAuthGuard = function () {
  const tiers = MP.storeSet(MP.authGuardKey, JSON.stringify(MP.authGuard), { noCookie: true });
  /* localStorage 可用时不额外占用 cookie（每个静态请求都会带上）；
     只有微信把 localStorage 写挂时才把刹车状态放进 cookie，保证刷新后仍然停手 */
  if (tiers.indexOf('local') < 0) MP.cookieSet(MP.authGuardKey, MP._memStore[MP.authGuardKey] || '');
};
MP.resetAuthGuard = function () {
  MP.authGuard = { fails: 0, code: '', at: 0, blocked: false };
  MP._authRetried = false;
  MP.storeRemove(MP.authGuardKey);
};
/* 返回是否已经需要停止自动重试 */
MP.noteAuthFail = function (code) {
  const g = MP.authGuard;
  const now = Date.now();
  if (code && MP.AUTH_STOP_CODES[code]) {
    g.blocked = true; g.code = String(code); g.at = now;
    MP.saveAuthGuard();
    return true;
  }
  if (!g.at || now - g.at > MP.AUTH_GUARD_TTL) g.fails = 0;
  g.fails = Math.max(0, Number(g.fails) || 0) + 1;
  g.code = String(code || 'E_AUTH');
  g.at = now;
  if (g.fails >= MP.AUTH_FAIL_MAX) g.blocked = true;
  MP.saveAuthGuard();
  return g.blocked;
};
/* 手动重试：清掉刹车状态再握手（只在用户点击时用，绝不自动循环） */
MP.retryAuth = function () {
  MP.resetAuthGuard();
  MP._helloSentConn = false;
  try { toast('正在重新校验身份…', '#ffe0a0'); } catch (e) {}
  if (typeof Net === 'undefined') return false;
  if (!Net.connected) { MP.ensureNet(); return true; }
  MP.hello(true);
  return true;
};
MP.copyLink = function () {
  const url = String((typeof location !== 'undefined' && location.href) || '');
  try {
    if (url && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url);
      toast('链接已复制，请粘贴到手机系统浏览器打开', '#7ecb8f');
      return true;
    }
  } catch (e) {}
  try { toast('请长按地址栏复制链接，再用手机系统浏览器打开', '#ffe0a0'); } catch (e) {}
  return false;
};
/* 身份失败的可操作恢复面板：不再让玩家对着「请刷新重试」无限重试 */
MP.showAuthRecovery = function (code) {
  let has = null;
  try { has = document.querySelector('.auth-recover-mask'); } catch (e) { has = null; }
  if (has) return false;
  const c = code || (MP.authGuard && MP.authGuard.code) || 'E_AUTH';
  const why = (c === 'E_AUTH_LOCKED' || c === 'E_AUTH_REBIND_LIMIT')
    ? '服务端已限制本机重新绑定（同一网络 24 小时 1 次，连续失败会锁定 24 小时），锁定到点会自动解除。'
    : (c === 'E_AUTH_CLAIM_REQUIRED' || c === 'E_AUTH_CLAIM_FAILED' || c === 'E_AUTH_CLAIM_CODE' ||
      c === 'E_AUTH_CLAIM_LOCKED' || c === 'E_AUTH_CLAIM_LIMIT')
      ? '这个档案还没有和当前浏览器绑定，需要一次性迁移码。'
      : '本机的登录凭证和服务器对不上（微信内置浏览器会清理本地存储）。';
  const body =
    '<div style="font-size:24px;line-height:1.9;color:#d8c8ad">' +
      '<div style="color:#e8c88a">' + why + '</div>' +
      '<div style="margin-top:12px">为避免「反复自动重绑 → 触发锁定」，本页已停止自动重试。可以这样恢复：</div>' +
      '<div style="margin-top:10px;color:#c8b89a">1. 完全关闭微信后重新进入本页；<br>' +
      '2. 点「复制链接」，粘贴到手机系统浏览器打开（系统浏览器里的登录凭证仍然有效）；<br>' +
      '3. 仍失败请联系客服获取一次性迁移码（形如 ?claim=XXXX 的链接）。</div>' +
    '</div>';
  let mask = null;
  try {
    mask = Screens.modal({
      title: '身 份 校 验 失 败', sub: '已停止自动重试 · 保护账号不被锁定', body: body,
      buttons: [
        { label: '重 试 连 接', fn: function () { MP.retryAuth(); } },
        { label: '复 制 链 接', fn: function () { MP.copyLink(); } },
        { label: '知 道 了', cls: 'ghost' }
      ]
    });
  } catch (e) { return false; }
  try { if (mask && mask.classList) mask.classList.add('auth-recover-mask'); } catch (e) {}
  return true;
};
MP.loadAuthGuard();
/* p49 G1：等级曲线与服务端一致（round(80*lv^1.6+120*lv)，上限 60） */
MP.MAX_LEVEL = 60;
MP.expNeed = function (level) {
  const lv = Math.max(1, Math.min(MP.MAX_LEVEL, Math.round(Number(level) || 1)));
  return Math.round(80 * Math.pow(lv, 1.6) + 120 * lv);
};
MP.level = MP.level || 1;
MP.exp = MP.exp || 0;
/* p102：服务端档案未到之前，大厅等级显示占位，避免首帧 Lv.1 闪烁 */
MP.levelReady = false;
MP.levelLabel = function () { return MP.levelReady ? ('Lv.' + (MP.level || 1)) : 'Lv.—'; };
MP.updateLevelUI = function () {
  const lv = document.querySelector('#mpLvNum');
  if (lv) lv.textContent = MP.levelLabel();
  const txt = document.querySelector('#mpLvExp');
  if (txt) txt.textContent = MP.levelReady ? (Math.max(0, MP.exp || 0) + ' / ' + MP.expNeed(MP.level || 1)) : '档案同步中…';
  const fill = document.querySelector('#mpLvFill');
  if (fill) fill.style.width = MP.levelReady
    ? Math.max(0, Math.min(100, (MP.exp || 0) / MP.expNeed(MP.level || 1) * 100)) + '%' : '0%';
  const tl = document.querySelector('#mpLvTeam');
  if (tl) tl.textContent = MP.levelReady
    ? ('Lv.' + (MP.level || 1) + ' · ' + (MP.exp || 0) + '/' + MP.expNeed(MP.level || 1)) : 'Lv.—';
};
MP.applyLevelState = function (m) {
  if (!m) return;
  // p49 G1：等级与经验以服务端为唯一来源，客户端上报值不再参与
  const lv = Math.max(1, Math.min(MP.MAX_LEVEL, Math.round(Number(m.level) || 1)));
  const exp = Math.max(0, Math.round(Number(m.exp) || 0));
  MP.level = lv;
  MP.exp = exp;
  MP.levelReady = true;
  if (typeof S !== 'undefined') { S.level = MP.level; S.exp = MP.exp; try { save(); } catch (e) {} }
  MP.saveIdentity();
  MP.updateLevelUI();
  if (m.up > 0) toast('升级！Lv.' + MP.level + ' · 生命/攻击/防御提升', '#ffe0a0');
  else if (m.gain > 0) toast('经验 +' + m.gain + ' · ' + MP.exp + '/' + MP.expNeed(MP.level), '#b8d98a');
};
/* ---------- p49 G2：服务端钱包 ---------- */
MP.WALLET_LABEL = {
  import: '资产迁移', kill: '击杀', chest: '宝箱', arena: '竞技', trade: '交易',
  shop: '商店', talent: '天赋', cave: '洞窟', admin: '管理', compensate: '补偿', mail: '邮件附件', signin: '七日签到',
  auction_fee: '拍卖上架费', auction_buy: '拍卖购买', auction_sale: '拍卖成交', auction_refund: '拍卖退款'
};
MP.walletActive = function () {
  return !!(MP.wallet && MP.wallet.ready && typeof Net !== 'undefined' && Net.connected);
};
MP.refreshWalletUI = function () {
  const g = document.querySelector('#shopGold');
  if (g) g.textContent = fmt(S.gold || 0);
  const d = document.querySelector('#shopDiamond');
  if (d) d.textContent = String(S.diamond || 0);
  const tg = document.querySelector('#talGold');
  if (tg) tg.textContent = fmt(S.gold || 0);
};
MP.applyWallet = function (m) {
  if (!m) return;
  const had = MP.wallet.ready;
  MP.wallet.gold = Math.max(0, Math.round(Number(m.gold) || 0));
  MP.wallet.diamond = Math.max(0, Math.round(Number(m.diamond) || 0));
  MP.wallet.version = Math.max(0, Math.round(Number(m.version) || 0));
  MP.wallet.imported = !!m.imported;
  MP.wallet.ready = true;
  // 客户端只做展示缓存：本地金币/钻石完全以服务端为准
  S.gold = MP.wallet.gold;
  S.diamond = MP.wallet.diamond;
  try { save(); } catch (e) {}
  if (typeof updateHUD === 'function') updateHUD();
  MP.refreshWalletUI();
  /* p63：钱包刷新完成后触发一次性回调（学习战技前先取最新余额） */
  if (MP._walletCb) {
    const cb = MP._walletCb;
    MP._walletCb = null;
    if (MP._walletTimer) { clearTimeout(MP._walletTimer); MP._walletTimer = 0; }
    try { cb(true); } catch (e) {}
  }
  if (m.imported && !m.tx) {
    /* p51：资产迁移提示每个账号只弹一次，之后进大厅不再重复 */
    const key = 'qmMigrated_' + (MP.pid || '');
    let seen = false;
    try { seen = localStorage.getItem(key) === '1'; } catch (e) {}
    if (!seen) {
      toast('资产已迁移到服务端 · 金币 ' + fmt(MP.wallet.gold) + ' · 钻石 ' + MP.wallet.diamond, '#ffe0a0');
      try { localStorage.setItem(key, '1'); } catch (e) {}
    }
  }
  if (m.capped && (m.capped.gold || m.capped.diamond)) {
    toast('本地资产超出迁移上限，已按上限导入（金币 100 万 / 钻石 1 万）', '#ffb08a');
  }
  if (m.tx) {
    const tx = m.tx;
    const parts = [];
    if (tx.gold) parts.push('金币 ' + (tx.gold > 0 ? '+' : '') + fmt(tx.gold));
    if (tx.diamond) parts.push('钻石 ' + (tx.diamond > 0 ? '+' : '') + tx.diamond);
    if (parts.length) {
      const label = MP.WALLET_LABEL[tx.type] || '钱包';
      toast(label + ' · ' + parts.join(' · ') + ' · 余 ' + fmt(MP.wallet.gold), tx.gold < 0 || tx.diamond < 0 ? '#ffb08a' : '#ffd88a');
    }
  }
};
/* 商店购买意图：客户端只发“买什么”，价格与扣款在服务端 */
MP.buy = function (kind, id, count, cb) {
  if (!MP.wallet.ready) { toast('钱包同步中，请稍候', '#ffb08a'); return false; }
  MP._shopCb = MP._shopCb || [];
  MP._shopCb.push(cb || null);
  Net.send({ t: 'shopBuy', kind: kind, id: id, count: count || 1 });
  return true;
};
MP.talentBuy = function (key, cb) {
  if (!MP.wallet.ready) { toast('钱包同步中，请稍候', '#ffb08a'); return false; }
  MP._talentCb = cb || null;
  Net.send({ t: 'talentBuy', key: key });
  return true;
};
/* p63：主动刷新服务端钱包，回调在 walletState 到达后触发（1.2s 超时兜底） */
MP.refreshWallet = function (cb) {
  if (!Net.connected) { if (cb) cb(false); return false; }
  MP._walletCb = cb || null;
  if (MP._walletTimer) clearTimeout(MP._walletTimer);
  MP._walletTimer = setTimeout(function () {
    MP._walletTimer = 0;
    if (MP._walletCb) { const f = MP._walletCb; MP._walletCb = null; try { f(false); } catch (e) {} }
  }, 1200);
  Net.send({ t: 'walletGet' });
  return true;
};
/* p63：战技学习/升级走服务端钱包扣费，成功后再落本地等级 */
MP.skillBuy = function (op, id, lv, cb) {
  if (!Net.connected) { if (cb) cb({ ok: false, msg: '未连接服务端，无法学习' }); return false; }
  MP._skillCb = cb || null;
  Net.send({ t: 'skillBuy', op: op, id: id, lv: lv });
  return true;
};
Net.on('skillAck', function (m) {
  const cb = MP._skillCb;
  MP._skillCb = null;
  if (cb) cb(m || { ok: false, msg: '服务端无响应' });
});
MP.openLedger = function () {
  if (!Net.connected) { toast('请先连接联机服务', '#ffb08a'); return; }
  Net.send({ t: 'walletLedger' });
};
MP.renderLedger = function (rows) {
  rows = rows || [];
  const body = rows.length
    ? '<div style="max-height:56vh;overflow:auto;font-size:21px;line-height:1.75;color:#d8c8ad">' + rows.map(function (r) {
      const d = new Date(r.at || Date.now());
      const hh = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      const delta = [];
      if (r.gold) delta.push((r.gold > 0 ? '+' : '') + fmt(r.gold) + ' 金');
      if (r.diamond) delta.push((r.diamond > 0 ? '+' : '') + r.diamond + ' 钻');
      return '<div style="display:flex;justify-content:space-between;gap:10px;border-bottom:1px solid rgba(255,255,255,.06);padding:6px 0">' +
        '<span style="color:#8a7356">' + hh + '</span>' +
        '<span style="flex:1;margin-left:8px">' + (MP.WALLET_LABEL[r.type] || '钱包') + '</span>' +
        '<b style="color:' + ((r.gold || 0) + (r.diamond || 0) >= 0 ? '#8ed178' : '#ef5f42') + '">' + (delta.join(' · ') || '—') + '</b>' +
        '<span style="color:#8a7356;min-width:92px;text-align:right">余 ' + fmt(r.balanceGold || 0) + '</span></div>';
    }).join('') + '</div>'
    : '<div style="text-align:center;color:#8a7356;font-size:23px;padding:30px 0">暂无流水</div>';
  Screens.modal({ title: '钱 包 账 单', sub: '最近 50 条 · 服务端权威', body: body, buttons: [{ label: '关 闭' }] });
};
MP.chestOpen = function (stacks, cb) {
  stacks = (stacks || []).filter(function (s) { return s && s.level && s.count > 0; });
  if (!stacks.length) { toast('没有可开启的宝箱'); return false; }
  if (!Net.connected) { toast('请先连接联机服务', '#ffb08a'); return false; }
  MP._chestCb = cb || null;
  Net.send({ t: 'chestOpen', stacks: stacks });
  toast('正在向服务端开启 ' + stacks.reduce(function (a, s) { return a + (s.count || 0); }, 0) + ' 个宝箱…', '#ffe0a0');
  return true;
};
MP.applyChestAck = function (m) {
  if (!m || !m.ok) {
    toast((m && m.msg) || '宝箱开启失败', '#ffb08a');
    if (MP._chestCb) { const cb = MP._chestCb; MP._chestCb = null; try { cb(m); } catch (e) {} }
    return;
  }
  const usedTotal = (m.stacks || []).reduce(function (a, s) { return a + (s.count || 0); }, 0);
  // 只扣除服务端确认的宝箱数量
  (m.stacks || []).forEach(function (st) {
    let remain = st.count || 0;
    for (let i = S.bag.length - 1; i >= 0 && remain > 0; i--) {
      const b = S.bag[i];
      if (!b || b.kind !== 'chest' || clamp(b.id || 1, 1, 99) !== st.level) continue;
      const take = Math.min(b.count || 0, remain);
      b.count -= take; remain -= take;
      if (b.count <= 0) S.bag.splice(i, 1);
    }
  });
  const lines = [];
  if (m.gold) lines.push('金币 +' + fmt(m.gold));
  if (m.diamond) lines.push('钻石 +' + m.diamond);
  (m.items || []).forEach(function (it) {
    if (it.kind === 'potion') { addPotion(it.id || 0, it.count || 1); lines.push(potionDef(it.id || 0).name + ' ×' + (it.count || 1)); }
    else if (it.kind === 'key') { addKey(it.id || 1, it.count || 1); lines.push(keyLabel(it.id || 1) + ' ×' + (it.count || 1)); }
    else if (it.kind === 'equip') { addEquip(it.tplId); lines.push('装备「' + eqTpl(it.tplId).name + '」'); }
  });
  try { save(); } catch (e) {}
  if (typeof updateHUD === 'function') updateHUD();
  MP.sendStats(false);
  Audio2.coin();
  /* p63：联机开箱同样走主题化开箱演出（光柱 + 掉落卡片翻出） */
  const lv0 = (m.stacks && m.stacks[0] && m.stacks[0].level) || 1;
  if (typeof P63 !== 'undefined' && P63.chestReveal) {
    P63.chestReveal({
      level: lv0, title: '宝 箱 开 启',
      sub: '服务端结算 · ' + usedTotal + ' 个',
      cards: P63.rewardCards({ gold: m.gold, diamond: m.diamond, items: m.items }, lv0),
      emptyText: '只有灰尘…'
    });
  } else {
    Screens.modal({
      title: '宝箱开启', sub: '服务端结算 · ' + usedTotal + ' 个',
      body: '<div style="font-size:25px;line-height:1.9;text-align:center;color:#e8d8bd">' + (lines.join('<br>') || '只有灰尘…') + '</div>',
      buttons: [{ label: '收下' }]
    });
  }
  if (MP._chestCb) { const cb = MP._chestCb; MP._chestCb = null; try { cb(m); } catch (e) {} }
};
/* ---------- p51 G3：邮箱（系统邮件 / 奖励附件 / 离线私聊 / 好友申请） ---------- */
MP.mail = { rows: [], unread: 0, cap: 50, open: false, sel: '' };
/* p54 G4：七日签到面板状态 */
MP.signin = { open: false, state: null, pending: false };
MP.mailBadge = function () {
  const b = document.querySelector('#mpMailBadge');
  if (b) {
    b.textContent = MP.mail.unread > 0 ? String(MP.mail.unread) : '0';
    b.style.display = MP.mail.unread > 0 ? 'inline-flex' : 'none';
  }
  const head = document.querySelector('#mpMailHead');
  if (head) head.textContent = '未读 ' + MP.mail.unread + ' · 共 ' + MP.mail.rows.length + ' / ' + MP.mail.cap;
};
MP.applyMailState = function (m) {
  if (!m) return;
  MP.mail.unread = Math.max(0, Number(m.unread) || 0);
  MP.mail.cap = Math.max(1, Number(m.cap) || 50);
  MP.mailBadge();
};
MP.mailTime = function (at) {
  const d = new Date(Number(at) || Date.now());
  const p = function (n) { return n < 10 ? '0' + n : String(n); };
  return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
};
MP.mailKind = function (m) {
  if (m.kind === 'friend') return '好友';
  if (m.kind === 'pm') return '私聊';
  if (m.kind === 'system') return '系统';
  return '邮件';
};
MP.mailAttachHtml = function (m) {
  const a = m && m.attach;
  if (!a) return '';
  const parts = [];
  if (a.gold) parts.push('金币 ' + fmt(a.gold));
  if (a.diamond) parts.push('钻石 ' + a.diamond);
  (a.items || []).forEach(function (it) {
    if (it.kind === 'equip') { let n = '装备'; try { n = eqTpl(it.tplId).name; } catch (e) {} parts.push(n); }
    else if (it.kind === 'potion') { let n = '药水'; try { n = potionDef(it.id || 0).name; } catch (e) {} parts.push(n + ' ×' + (it.count || 1)); }
    else if (it.kind === 'key') parts.push(keyLabel(it.id || 1) + ' ×' + (it.count || 1));
    else parts.push('物品');
  });
  (a.chests || []).forEach(function (c) { parts.push('宝箱 Lv' + (c.level || 1) + ' ×' + (c.count || 1)); });
  return parts.join(' · ');
};
MP.openMail = function () {
  if (!Net.connected) { toast('请先连接联机服务', '#ffb08a'); return; }
  MP.mail.open = true;
  MP.renderMail();
  Net.send({ t: 'mailList' });
};
MP.closeMail = function () {
  MP.mail.open = false;
  const n = document.querySelector('.mail-mask');
  if (n) n.remove();
  if (MP._mailEsc) { Screens.removeEsc(MP._mailEsc); MP._mailEsc = null; }
};
MP.renderMail = function () {
  const old = document.querySelector('.mail-mask');
  if (old) old.remove();
  if (!MP.mail.open) return;
  const rows = MP.mail.rows || [];
  const list = rows.length
    ? rows.map(function (m) {
      const attach = MP.mailAttachHtml(m);
      const tag = attach ? '<span class="mail-tag' + (m.claimed ? ' done' : '') + '">' + (m.claimed ? '已领' : '附件') + '</span>' : '';
      return '<button class="mail-row' + (m.read ? '' : ' unread') + '" data-mid="' + m.id + '">' +
        '<i class="mail-dot"></i>' +
        '<span class="mail-ic">' + (m.kind === 'friend' ? '友' : m.kind === 'pm' ? '聊' : '邮') + '</span>' +
        '<span class="mail-main"><b>' + MP.escName(m.title || '邮件') + '</b>' +
        '<em>' + MP.mailKind(m) + (m.from && m.from.name ? ' · ' + MP.escName(m.from.name) : '') + '</em>' +
        '<span class="mail-when">' + MP.mailTime(m.at) + '</span></span>' +
        tag + '</button>';
    }).join('')
    : '<div class="mail-empty">邮箱空空如也</div>';
  const mask = el('div', 'modal-mask mail-mask');
  mask.innerHTML =
    '<div class="panel modal mail-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="mail-head"><b>邮 箱</b><span id="mpMailHead">未读 ' + MP.mail.unread + ' · 共 ' + rows.length + ' / ' + MP.mail.cap + '</span>' +
        '<button class="mail-close" id="mailClose">×</button></div>' +
      '<div class="mail-list" id="mpMailList">' + list + '</div>' +
      '<div class="mail-foot">奖励附件需手动领取 · 邮箱上限 ' + MP.mail.cap + ' 封</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) MP.closeMail(); };
  mask.querySelector('#mailClose').onclick = function () { Audio2.click(); MP.closeMail(); };
  /* p57：与签到一致，× / 点遮罩 / ESC 三种关闭方式 */
  if (MP._mailEsc) Screens.removeEsc(MP._mailEsc);
  MP._mailEsc = Screens.pushEsc(function () { MP.closeMail(); return true; });
  mask.querySelectorAll('[data-mid]').forEach(function (b) {
    b.onclick = function () { Audio2.click(); MP.openMailDetail(b.dataset.mid); };
  });
};
/* ---------- p54 G4：七日签到 ---------- */
MP.openSignin = function () {
  if (!Net.connected) { toast('请先连接联机服务', '#ffb08a'); return; }
  MP.signin.open = true;
  MP.renderSignin();
  Net.send({ t: 'signinState' });
};
MP.closeSignin = function () {
  MP.signin.open = false;
  const n = document.querySelector('.signin-mask');
  if (n) n.remove();
  if (MP._signinEsc) { Screens.removeEsc(MP._signinEsc); MP._signinEsc = null; }
};
MP.signinBadge = function () {
  const b = document.querySelector('#mpSignBadge');
  if (!b) return;
  const st = MP.signin.state;
  b.style.display = (st && st.canClaim) ? '' : 'none';
};
MP.claimSignin = function () {
  if (MP.signin.pending) return;
  const st = MP.signin.state;
  if (!st || !st.canClaim) return;
  MP.signin.pending = true;
  Net.send({ t: 'signinClaim' });
  MP.renderSignin();
};
MP.renderSignin = function () {
  const old = document.querySelector('.signin-mask');
  if (old) old.remove();
  if (!MP.signin.open) return;
  const st = MP.signin.state || { day: 1, streak: 0, canClaim: false, rewards: [], total: 0 };
  const rewards = st.rewards || [];
  const cards = rewards.map(function (r, i) {
    const d = i + 1;
    const claimed = st.claimedToday ? d <= (st.streak || 0) : d < (st.day || 1);
    const today = !claimed && d === st.day && st.canClaim;
    const cls = claimed ? ' done' : today ? ' today' : '';
    const tag = claimed ? '已领取' : today ? '今日可领' : '未解锁';
    const parts = [];
    if (r.gold) parts.push('金币 ' + r.gold);
    if (r.diamond) parts.push('钻石 ' + r.diamond);
    return '<div class="signin-day' + cls + '">' +
      '<div class="sd-n">第 ' + d + ' 天</div>' +
      '<div class="sd-ic">' + (r.diamond ? '钻' : '金') + '</div>' +
      '<div class="sd-r">' + (parts.join(' · ') || r.label || '奖励') + '</div>' +
      '<div class="sd-t">' + tag + '</div></div>';
  }).join('');
  const mask = el('div', 'modal-mask signin-mask');
  mask.innerHTML =
    '<div class="panel modal signin-panel" style="width:960px">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="signin-head"><b>七 日 签 到</b><span>每日 00:00 重置 · 连续 7 天为一轮 · 断签从第 1 天重来</span>' +
        '<button class="mail-close" id="signinClose">×</button></div>' +
      '<div class="signin-days">' + cards + '</div>' +
      '<div class="signin-foot">' +
        '<span class="signin-stat">已连续 ' + (st.streak || 0) + ' 天 · 累计签到 ' + (st.total || 0) + ' 次</span>' +
        '<button class="btn gold" id="signinClaim" ' + ((!st.canClaim || MP.signin.pending) ? 'disabled' : '') + '>' +
          (st.canClaim ? (MP.signin.pending ? '领 取 中…' : '领 取 今 日 奖 励') : '今 日 已 签 到') + '</button>' +
      '</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) MP.closeSignin(); };
  mask.querySelector('#signinClose').onclick = function () { Audio2.click(); MP.closeSignin(); };
  const btn = mask.querySelector('#signinClaim');
  if (btn) btn.onclick = function () { Audio2.click(); MP.claimSignin(); };
  if (MP._signinEsc) Screens.removeEsc(MP._signinEsc);
  MP._signinEsc = Screens.pushEsc(function () { MP.closeSignin(); return true; });
};
MP.mailRow = function (id) {
  return (MP.mail.rows || []).find(function (m) { return m.id === id; }) || null;
};
MP.openMailDetail = function (id) {
  const m = MP.mailRow(id);
  if (!m) return;
  if (!m.read) { m.read = true; Net.send({ t: 'mailRead', id: id }); }
  const attach = MP.mailAttachHtml(m);
  const body = '<div class="mail-detail">' +
    '<div class="md-top"><span>' + MP.mailKind(m) + '</span><em>' + MP.mailTime(m.at) + '</em></div>' +
    '<div class="md-body">' + MP.escName(m.body || '（无正文）') + '</div>' +
    (attach ? '<div class="md-attach"><span>奖励附件</span><b>' + MP.escName(attach) + '</b>' +
      '<i>' + (m.claimed ? '已领取' : '未领取') + '</i></div>' : '') +
    '</div>';
  const buttons = [];
  if (m.attach && !m.claimed) buttons.push({ label: '领 取 附 件', cls: 'gold', fn: function () { MP.mailClaim(id); } });
  if (m.kind === 'friend' && m.action && m.action.state === 'pending') {
    buttons.push({ label: '通 过', cls: 'gold', fn: function () { MP.mailAction(id, 'accept'); } });
    buttons.push({ label: '拒 绝', fn: function () { MP.mailAction(id, 'decline'); } });
  }
  /* p94：拍卖离线提醒邮件带「前往交易所」链接 */
  if (m.action && m.action.type === 'auction' && MP.auction && MP.auction.gotoMail) {
    buttons.push({ label: '前 往 交 易 所', cls: 'gold', fn: function () { MP.auction.gotoMail(m.action); return true; } });
  }
  buttons.push({ label: '删 除', fn: function () { MP.mailDelete(id); } });
  buttons.push({ label: '关 闭' });
  MP.renderMail();
  Screens.modal({
    title: MP.escName(m.title || '邮件'),
    sub: (m.from && m.from.name ? MP.escName(m.from.name) + ' · ' : '') + MP.mailTime(m.at),
    body: body, buttons: buttons
  });
};
MP.mailClaim = function (id) {
  if (!Net.connected) { toast('请先连接联机服务', '#ffb08a'); return; }
  Net.send({ t: 'mailClaim', id: id });
};
MP.mailDelete = function (id) {
  if (!Net.connected) return;
  Net.send({ t: 'mailDelete', id: id });
};
MP.mailAction = function (id, action) {
  if (!Net.connected) return;
  Net.send({ t: 'mailAction', id: id, action: action === 'accept' ? 'accept' : 'decline' });
};
MP.applyMailAck = function (m) {
  if (!m) return;
  if (m.state) MP.applyMailState(m.state);
  if (m.op === 'claim') {
    if (!m.ok) {
      toast(m.code === 'ALREADY' ? '附件已领取过'
        : m.code === 'NO_ATTACH' ? '这封邮件没有附件'
        : m.code === 'BAG_FULL' ? '背包已满，请先清理装备'
        : '领取失败，请稍后再试', '#ffb08a');
    } else {
      const parts = [];
      if (m.gold) parts.push('金币 +' + fmt(m.gold));
      if (m.diamond) parts.push('钻石 +' + m.diamond);
      toast('附件已领取' + (parts.length ? ' · ' + parts.join(' · ') : ''), '#ffe0a0');
      Audio2.coin();
      // 物品由服务端 loot 包结算；这里只更新邮件状态
      const row = MP.mailRow(m.mail && m.mail.id);
      if (row) { row.claimed = true; row.read = true; }
      MP.renderMail();
    }
    return;
  }
  if (m.op === 'delete') {
    const ids = m.ids || [];
    if (m.removed) MP.mail.rows = MP.mail.rows.filter(function (x) { return ids.indexOf(x.id) < 0; });
    MP.renderMail();
    return;
  }
  if (m.op === 'read') {
    const row = MP.mailRow(m.mail && m.mail.id);
    if (row) row.read = true;
    return;
  }
  if (m.op === 'action') {
    if (!m.ok) { toast('申请已失效', '#ffb08a'); return; }
    const row = MP.mailRow(m.id);
    if (row && row.action) row.action.state = m.action;
    toast(m.action === 'accepted' ? '已通过好友申请' : '已拒绝好友申请', '#7fe0b0');
    if (typeof Social !== 'undefined' && m.action === 'accepted') Net.send({ t: 'friendList' });
    MP.renderMail();
  }
};
/* p32：切换模式必须回大厅、5 秒冷却、战斗中禁止；服务端二次校验 */
MP.setCombatMode = function (mode, silent) {
  mode = mode === 'turn' ? 'turn' : 'click';
  if (mode === MP.combatMode) { MP.modeSwitch = null; MP.updateModeUI(); return; }
  if (MP.active) {
    // p42：楼层内点模式按钮时自动回大厅再切换，不再只提示“请先返回大厅”
    if (MP.mode === 'hall') {
      MP.modeSwitch = { mode: mode, at: Date.now(), until: Date.now() + 6000 };
      toast('先返回大厅，正在切换模式…', '#ffb08a');
      MP.leaveFloorToHall();
      MP.lastModeSwitchAt = 0;
      setTimeout(function () { MP.setCombatMode(mode, true); }, 650);
    } else {
      toast('请先返回大厅，再切换联机模式', '#ffb08a');
    }
    return;
  }
  const wait = 5000 - (Date.now() - (MP.lastModeSwitchAt || 0));
  if (wait > 0) {
    toast('切换模式冷却中，还需 ' + Math.ceil(wait / 1000) + ' 秒', '#ffb08a');
    return;
  }
  /* p61.1：切换期间挂起楼层点击，收到 mode 回执后再进入，避免 enterFloor / switchMode 竞态 */
  MP.modeSwitch = { mode: mode, at: Date.now(), until: Date.now() + 6000 };
  clearTimeout(MP._modeTimer);
  MP._modeTimer = setTimeout(function () {
    if (!MP.modeSwitch) return;
    MP.modeSwitch = null;
    MP.flushQueuedFloor();
  }, 6200);
  MP.combatMode = mode;
  MP.lastModeSwitchAt = Date.now();
  MP.saveIdentity();
  MP.updateModeUI();
  if (Net.connected) Net.send({ t: 'switchMode', mode: mode });
  if (!silent) {
    toast(mode === 'turn'
      ? '已切换 · 回合制模式：点怪后全队进入回合战斗'
      : '已切换 · 点击模式：贴身点怪实时互殴，怪物会反击', '#ffe0a0');
  }
  if (MP.inLobby) MP.renderHall();
};
MP.flushQueuedFloor = function () {
  const q = MP.queuedFloor;
  MP.queuedFloor = null;
  if (!q || !q.floor) return;
  setTimeout(function () { MP.enterFloor(q.floor, q.mode); }, 60);
};
MP.modeLabel = function (mode) {
  const m = mode || MP.combatMode;
  return m === 'turn' ? '回合制模式' : (m === 'arena' ? '竞技场' : '点击模式');
};
MP.hudModeLabel = function () { return MP.combatMode === 'turn' ? '回合制' : '点击'; };
MP.modeCount = function (mode) {
  const md = MP.hall && MP.hall.modes && MP.hall.modes[mode];
  return md && md.total != null ? md.total : 0;
};
/* p46：大厅底栏模式切换（按设计稿收成紧凑分段控件） */
MP.modeHTML = function () {
  const clickN = MP.modeCount('click'), turnN = MP.modeCount('turn');
  return '<div class="mp-mode mp-mode-compact">' +
    '<div class="mp-mode-seg mp-mode-entry">' +
      '<button data-cmode="click" class="' + (MP.combatMode === 'click' ? 'on' : '') + '"><b>点击模式</b><em id="mpClickCount">' + clickN + ' 人在线</em></button>' +
      '<button data-cmode="turn" class="' + (MP.combatMode === 'turn' ? 'on' : '') + '"><b>回合制</b><em id="mpTurnCount">' + turnN + ' 人在线</em></button>' +
    '</div></div>';
};
MP.bindModeUI = function (root) {
  if (!root) return;
  root.querySelectorAll('[data-cmode]').forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      Audio2.click();
      MP.setCombatMode(b.dataset.cmode);
    };
  });
};
MP.updateModeUI = function () {
  document.querySelectorAll('[data-cmode]').forEach(function (b) {
    b.classList.toggle('on', b.dataset.cmode === MP.combatMode);
  });
  const note = document.querySelector('#mpModeNote');
  if (note) {
    note.textContent = MP.combatMode === 'turn'
      ? '当前：回合制 · 一人点怪全队进入'
      : '当前：点击 · 只能打贴身 1 格，怪物会反击';
  }
};

/* 刷新回到楼层：大厅模式存楼层，房间制存房间码 */
MP.saveSession = function () {
  /* p70：家园访客进度由服务端保存，不再把家园当成普通楼层恢复 */
  if (MP.home) { MP.clearSession(); return; }
  const data = { pid: MP.pid, hero: MP.hero, name: MP.name, ts: Date.now(), mode: MP.mode, combat: MP.arenaMap ? 'arena' : MP.combatMode };
  if (MP.mode === 'hall') {
    if (!MP.floor) return;
    data.floor = MP.floor;
  } else {
    if (!MP.code) return;
    data.code = MP.code;
  }
  try { sessionStorage.setItem(MP.sessionKey, JSON.stringify(data)); } catch (e) {}
};
MP.clearSession = function () {
  try { sessionStorage.removeItem(MP.sessionKey); } catch (e) {}
};
MP.readSession = function () {
  try { return JSON.parse(sessionStorage.getItem(MP.sessionKey) || 'null'); } catch (e) { return null; }
};
MP.resume = function () {
  if (MP.active || MP.inLobby || MP.resuming) return;
  /* p70：上次停留在家园时，交给大厅/家园自动重连，避免恢复成普通楼层 */
  let homePid = '';
  try { homePid = sessionStorage.getItem('qm_home_pid') || ''; } catch (e) {}
  if (homePid) { MP.clearSession(); return; }
  const d = MP.readSession();
  if (!d || (!d.floor && !d.code)) return;
  if (Date.now() - (d.ts || 0) > 10 * 60 * 1000) { MP.clearSession(); return; }
  MP.loadIdentity();
  MP.hero = HERO_DEF[S.hero] ? S.hero : (HERO_DEF[d.hero] ? d.hero : MP.hero);
  /* p69：昵称只认单人存档，刷新回层也不允许被旧的联机身份覆盖 */
  MP.name = (typeof S !== 'undefined' && typeof sanitizeNickname === 'function')
    ? (sanitizeNickname(S.name).name || d.name || MP.name) : (d.name || MP.name);
  MP.resuming = true;
  /* p67：刷新后仍回竞技场共享地图，不覆盖战斗模式 */
  if (d.combat && d.combat !== 'arena') MP.combatMode = d.combat === 'turn' ? 'turn' : 'click';
  /* p55：刷新前客户端最后一次显示的残血，随进层上报；服务端只接受更低值，避免残血被补满 */
  let memHp = MP.lastHpHint || 0;
  if (!memHp) { try { memHp = Math.round(Number(sessionStorage.getItem(MP.hpKey)) || 0); } catch (e) {} }
  toast('正在回到联机楼层…', '#ffe0a0');
  MP.queueAction(function () {
    if (d.combat === 'arena') MP.sendEnterFloor(1, 'arena', memHp);
    else if (MP.mode === 'hall' && d.floor) MP.sendEnterFloor(d.floor, MP.combatMode, memHp);
    else if (d.code) Net.send({ t: 'join', code: d.code, stats: MP.stats(), build: MP.build(), level: MP.level || 1, exp: MP.exp || 0, maxFloor: S.maxFloor || 1, hero: MP.hero, name: MP.name });
  });
  setTimeout(function () { if (!MP.active) MP.resuming = false; }, 12000);
};

/* ---------- 连接 ---------- */
MP.ensureNet = function () {
  if (Net.connected) { MP.onOpen(); return; }
  if (Net.ws && (Net.ws.readyState === 0 || Net.ws.readyState === 1)) return;
  Net.connect(Net.url());
};
/* 连接/握手完成后执行一次操作（创建或加入房间） */
MP.queueAction = function (fn) {
  MP.pending = fn;
  if (Net.connected) MP.hello();
  else MP.ensureNet();
};
MP.hello = function (force) {
  /* p106：已判定身份失败就停手，等玩家手动重试，避免把 p96 的连续失败锁定打满 */
  if (!force && MP.authGuard.blocked) {
    MP.showAuthRecovery(MP.authGuard.code);
    return false;
  }
  /* p106：同一条连接只握手一次。open 回调和 queueAction / 标题页都会触发 hello，
     而「无令牌重绑」每次都是服务端的一次真实尝试，重复发送会加速触发限频 / 锁定 */
  if (!force && !MP.token && MP._helloSentConn && MP._helloWs === Net.ws) return false;
  MP._helloSentConn = true;
  MP._helloWs = Net.ws;
  /* p69：联机必须建立在单人存档之上，握手不再伪造「已开局」存档 */
  Net.send({
    t: 'hello', pid: MP.pid, token: MP.token || undefined, deviceId: MP.deviceId || undefined,
    claimCode: MP.claimCode || undefined,
    name: MP.name, hero: MP.hero,
    level: MP.level || 1, exp: MP.exp || 0, maxFloor: S.maxFloor || 1, stats: MP.stats(), build: MP.build(), card: MP.cardInfo()
  });
  return true;
};
MP.onOpen = function () {
  MP.everConnected = true;
  MP.hello();
  if (MP.active && MP.mode === 'hall' && MP.floor) MP.reconnectFloor = MP.floor;
  else if (MP.active && MP.mode === 'legacy' && MP.code) MP.reconnectCode = MP.code;
};
Net.on('open', function () {
  /* p106：新连接允许重新握手一次（断线重连仍然要 hello） */
  MP._helloSentConn = false;
  MP._authRetried = false;
  MP.onOpen();
});
Net.on('status', function (s) {
  if (MP.inLobby) MP.renderLobbyStatus(s);
});

Net.on('helloErr', function (m) {
  /* p91：令牌与 pid 不匹配时服务端拒绝绑定，不能静默继续 */
  MP.helloDone = false;
  MP.pending = null;
  const code = m && m.code;
  /* p106：账号已在其它设备重绑 —— 本地令牌已被轮换作废，先清掉，
     否则下次又会拿旧令牌撞 token_mismatch，白白累计失败次数 */
  if (code === 'E_AUTH_REVOKED') {
    MP.token = '';
    MP.publicId = '';
    MP.storeRemove(MP.authKey);
    try { toast((m && m.msg) || '账号已在其他设备重新绑定，请刷新页面', '#e06060'); } catch (e) {}
    return;
  }
  /* p101：未绑定老档案需要迁移码或本地存档证明，给出可执行的恢复提示
     p106：补上微信里最常见的限频 / 锁定两种致命码的明确说法 */
  const hint = code === 'E_AUTH_CLAIM_REQUIRED' || code === 'E_AUTH_CLAIM_FAILED'
    ? '该档案尚未绑定账号，请使用管理员发放的迁移链接（?claim=）或联系客服恢复'
    : (code === 'E_AUTH_CLAIM_LOCKED' ? '认领尝试过多已临时锁定，请稍后再试或联系客服发放迁移码'
      : (code === 'E_AUTH_CLAIM_CODE' ? '迁移码无效或已过期，请联系客服重新发放'
        : (code === 'E_AUTH_REBIND_LIMIT' ? '本机今日的身份重绑次数已用完（同一网络 24 小时 1 次），已停止自动重试'
          : (code === 'E_AUTH_LOCKED' ? '本机身份重绑已被临时锁定，已停止自动重试以免越试越锁'
            : (code === 'E_AUTH_CLAIM_LIMIT' ? '认领尝试过多，请稍后再试或联系客服' : '')))));
  try { toast(hint || (m && m.msg) || '身份校验失败，请刷新页面重试', '#e06060'); } catch (e) {}
  /* p106：本地令牌被服务端判为不匹配（可能已被轮换 / 档案换机）时，
     丢掉失效令牌再走一次无令牌重绑；只重试一次，失败就进恢复面板，不形成循环 */
  if (code === 'E_AUTH' && MP.token && !MP._authRetried) {
    MP._authRetried = true;
    MP.token = '';
    MP.publicId = '';
    MP.storeRemove(MP.authKey);
    MP.hello(true);
    return;
  }
  /* p106：连续失败 / 致命错误 / 已经无令牌可用 -> 停止自动重试并弹可操作恢复面板 */
  const blocked = MP.noteAuthFail(code);
  if (blocked || !MP.token) MP.showAuthRecovery(code);
});

/* p105：服务端档案为准 —— 把档案里的角色 / 构筑 / 装备摘要回写本机缓存。
   只在登录握手后执行；正常玩法切换角色 / 构筑仍走 heroSet / stats 等原有协议。
   装备摘要只含 6 件穿戴的名称 / 品质，不参与战斗数值计算。 */
MP.applyServerProfile = function (m) {
  const prof = m && m.profile;
  if (!prof || typeof prof !== 'object' || typeof S === 'undefined' || !S) return false;
  let changed = false;
  /* 角色：只接受已知角色 id，避免脏数据把本地角色写坏 */
  const srvHero = String(prof.hero || '');
  if (srvHero && typeof HERO_DEF !== 'undefined' && HERO_DEF[srvHero] && MP.hero !== srvHero) {
    MP.hero = srvHero;
    S.hero = srvHero;
    changed = true;
  }
  /* 构筑：天赋与战技配置以档案为准 */
  const b = prof.build && typeof prof.build === 'object' ? prof.build : null;
  if (b) {
    if (b.talents && typeof b.talents === 'object') {
      const t = {
        atk: Math.max(0, Number(b.talents.atk) || 0),
        def: Math.max(0, Number(b.talents.def) || 0),
        hp: Math.max(0, Number(b.talents.hp) || 0)
      };
      if (!S.talents || S.talents.atk !== t.atk || S.talents.def !== t.def || S.talents.hp !== t.hp) {
        S.talents = t;
        changed = true;
      }
    }
    if (b.skills && typeof b.skills === 'object' && S.sys) {
      const cur = S.sys.skills && typeof S.sys.skills === 'object' ? S.sys.skills : {};
      const next = Object.assign({}, cur);
      if (b.skills.levels && typeof b.skills.levels === 'object') next.levels = Object.assign({}, b.skills.levels);
      if (Array.isArray(b.skills.slots)) next.slots = b.skills.slots.slice(0, 3);
      if (JSON.stringify(next) !== JSON.stringify(cur)) {
        S.sys.skills = next;
        changed = true;
      }
    }
  }
  /* 装备摘要：服务端 6 件穿戴摘要即大厅 / 资料卡展示的唯一来源 */
  if (Array.isArray(prof.cardGear)) MP.cardGear = prof.cardGear.slice(0, 6);
  if (changed) {
    try { if (typeof touch === 'function') touch(); else if (typeof save === 'function') save(); } catch (e) {}
    MP.statsHash = '';
    MP.saveIdentity();
  }
  return changed;
};

Net.on('hello', function (m) {
  /* p103：认领后切到档案真实 pid，否则刷新仍带临时 pid 被拒 */
  if (m.pid && String(m.pid) !== String(MP.pid)) { MP.pid = String(m.pid); MP.saveIdentity(); }
  /* p91：保存服务端下发的会话令牌；后续重连必须携带 */
  if (m.token) MP.saveToken(m.token, m.publicId);
  else if (m.publicId) MP.publicId = String(m.publicId);
  /* p101：迁移码已被服务端消费，本机不再保留 */
  if (MP.claimCode) {
    MP.claimCode = '';
    MP.storeRemove(MP.claimKey);
  }
  if (m.claimed) { try { toast('老档案已迁移到当前账号', '#7ecb8f'); } catch (e) {} }
  MP.profile = m.profile || null;
  /* p102：登录即用服务端 me.stacks 校准行囊，刷新后已购药水仍在 */
  if (m.me && typeof P83 !== 'undefined' && P83.takeMe) { try { P83.takeMe(m.me); } catch (e) {} }
  /* p106：握手成功即清除本机失败刹车，并允许下一次连接正常重试 */
  MP.resetAuthGuard();
  MP._authRetried = false;
  /* p105：服务端档案为准 —— 用服务端返回的角色 / 构筑 / 装备摘要覆盖本机缓存，
     换设备或刷新后大厅不再显示新设备临时内容（正常切换角色仍走 heroSet / stats 协议） */
  try { MP.applyServerProfile(m); } catch (e) {}
  /* p103：认领后把老档案昵称写回本机存档，刷新与换浏览器都沿用原昵称
     p104：档案已有昵称即服务端权威值，普通令牌登录（换设备 / 无存档）也同步回本机，
           避免本地临时昵称继续显示在大厅 */
  if (m.profile && m.profile.name) {
    const srvName = String(m.profile.name);
    if (srvName !== MP.name) {
      MP.name = srvName;
      if (typeof S !== 'undefined' && S) {
        S.name = MP.name;
        try { if (typeof save === 'function') save(); } catch (e) {}
      }
      MP.saveIdentity();
    }
  }
  /* p102：拿到服务端档案后才算等级就绪，首帧不再先显示 Lv.1 */
  MP.levelReady = true;
  MP.mode = m.mode === 'legacy' ? 'legacy' : 'hall';
  MP.helloDone = true;
  /* p51：等级/经验以服务端快照为准，本地存档被改写也不会在大厅显示 Lv.60 */
  if (Number(m.level) > 0) {
    MP.applyLevelState({ level: m.level, exp: m.exp, need: m.need, gain: 0, up: 0 });
  }
  /* p52：登录即拉取服务端钥匙账本
     p63：先按颜色合并本地钥匙（补齐迁移遗漏），再拉一次账本；同时刷新钱包与装备背包 */
  try { Net.send({ t: 'keyMerge', keys: S.keys || {} }); } catch (e) {}
  try { Net.send({ t: 'keyGet' }); } catch (e) {}
  try { Net.send({ t: 'walletGet' }); } catch (e) {}
  try { MP.syncInventory(); } catch (e) {}
  // p46：标题页只取在线人数，不重建大厅
  if (MP.wantTitleOnline && !MP.inLobby && !MP.active) Net.send({ t: 'hall' });
  if (MP.inLobby && !MP.active) {
    if (MP.mode === 'legacy') MP.renderLegacyLobby(); else MP.renderHall();
  }
  if (MP.profile && MP.profile.maxFloor && MP.profile.maxFloor > (S.maxFloor || 1)) {
    S.maxFloor = MP.profile.maxFloor; save();
  }
  // 握手完成后再执行"进入楼层/创建房间"意图，避免身份还没绑定
  if (MP.pending) {
    const fn = MP.pending;
    MP.pending = null;
    setTimeout(fn, 30);
  } else if (MP.reconnectFloor) {
    const f = MP.reconnectFloor; MP.reconnectFloor = 0;
    setTimeout(function () { MP.sendEnterFloor(f, MP.serverMode || MP.combatMode); }, 120);
  } else if (MP.reconnectCode) {
    const code = MP.reconnectCode; MP.reconnectCode = 0;
    setTimeout(function () {
      Net.send({ t: 'join', code: code, stats: MP.stats(), build: MP.build(), level: MP.level || 1, exp: MP.exp || 0, maxFloor: S.maxFloor || 1, hero: MP.hero, name: MP.name });
    }, 120);
  }
});
Net.on('room', function (m) {
  if (MP.away) return;
  MP.room = m.room;
  if (m.code) MP.code = m.code;
  else if (m.room && m.room.code) MP.code = m.room.code;
  if (MP.code) MP.saveSession();
  if (MP.active) { MP.updateHud(); return; }
  if (MP.room.state === 'playing' && !MP.layout) { MP.renderRoom(); return; }
  MP.renderRoom();
});
Net.on('hall', function (m) {
  MP.hall = m;
  MP.titleOnline = m && m.total != null ? m.total : 0;
  const node = document.getElementById('titleOnline');
  if (node) node.textContent = MP.titleOnline;
  MP.updateHallCounts();
});
Net.on('queued', function (m) {
  const first = !MP.queued || MP.queued.floor !== m.floor;
  MP.queued = m;
  MP.pendingFloor = 0;
  if (first && MP.active) MP.teardownFloor();
  MP.inLobby = true;
  /* p63：排队中的进度刷新只更新排队条，避免每条 queued 都重绘整个大厅 */
  if (MP.mode === 'hall') {
    if (first) MP.renderHall(); else MP.renderQueueBar();
  }
  /* p63：客户端排队兜底超时——到点立即释放本地票据并提示，避免面板卡死 */
  if (MP.queueTimer) clearTimeout(MP.queueTimer);
  MP.queueTimer = setTimeout(function () {
    MP.queueTimer = 0;
    if (!MP.queued) return;
    MP.cancelQueueLocal(true);
    toast('排队超时，已释放排队票据，可重新选择楼层', '#ffb45a');
  }, 90000);
  if (first) toast('第 ' + m.floor + ' 层已满 · 排队第 ' + m.pos + ' 位，请稍候', '#ffe0a0');
});
Net.on('queueLeft', function (m) {
  MP.queued = null;
  if (MP.queueTimer) { clearTimeout(MP.queueTimer); MP.queueTimer = 0; }
  if (MP.queueCancelTimer) { clearInterval(MP.queueCancelTimer); MP.queueCancelTimer = 0; }
  MP.updateHallCounts();
  if (m && m.timeout) toast((m.msg || '排队超时，已释放票据') + '，可重新选择楼层', '#ffb45a');
  else toast('已取消第 ' + m.floor + ' 层排队', '#c8b89a');
});
Net.on('floorLeft', function () {
  /* p57：从联机楼层返回主页后，服务端的离场回执不能再把界面拉回大厅 */
  if (MP.away) return;
  MP.home = null;
  MP.teardownFloor();
  MP.inLobby = true;
  MP.clearSession();
  if (MP.mode === 'hall') MP.renderHall(); else Screens.home();
});
Net.on('team', function (m) {
  MP.team = m.team || null;
  if (MP.team) {
    const me = MP.team.members.find(function (x) { return x.pid === MP.pid; });
    if (!me) MP.team = null;
  }
  if (MP.active) MP.updateHud();
  if (MP.team) {
    const names = MP.team.members.map(function (x) { return x.name; }).join(' · ');
    toast('队伍：' + names, '#7fe0b0');
    /* p54 G4：新手引导 · 组队节点 */
    if (typeof Guide !== 'undefined') Guide.node('team');
  }
});
Net.on('invite', function (m) {
  // B2-02：屏蔽同样拦截组队邀请（直接拒绝，不弹窗打扰）
  if (typeof Social !== 'undefined' && Social.blocked && Social.blocked.has(String(m.fromPid))) {
    Net.send({ t: 'teamDecline', fromPid: m.fromPid });
    return;
  }
  const hd = heroDef(m.fromHero);
  Screens.confirm({
    title: '组 队 邀 请',
    sub: '来自第 ' + (m.fromFloor || '?') + ' 层的 ' + (m.fromName || '玩家'),
    body: '<div style="text-align:center;font-size:27px;line-height:1.9;color:#e8d8bd">' +
      '<span style="color:' + hd.tone + '">' + (m.fromName || '玩家') + '</span> 邀请你组队。<br>' +
      '组队后共享怪物锁定与掉落保护，最多 4 人。</div>',
    ok: '接 受', cancel: '拒 绝',
    onOk: function () { Net.send({ t: 'teamAccept', fromPid: m.fromPid }); },
    onCancel: function () { Net.send({ t: 'teamDecline', fromPid: m.fromPid }); }
  });
});
Net.on('teamInviteResult', function (m) {
  if (!m || m.ok !== false) return;
  toast((m.name || '对方') + ' 拒绝了你的组队邀请', '#ffb08a');
});
/* p45：队长请离队伍 */
Net.on('teamKicked', function (m) {
  if (!m) return;
  const isMe = m.targetPid === MP.pid;
  if (isMe) {
    MP.team = null;
    MP.followLeader = null;
    toast('你已被请离队伍', '#ff8a6a');
  } else {
    if (m.team) MP.team = m.team;
    toast((m.targetName || '成员') + ' 已被请离队伍', '#ffb45a');
  }
  const layer = document.getElementById('mpTeamManage');
  if (layer) layer.remove();
  if (MP.active) MP.updateHud();
  if (typeof Social !== 'undefined' && Social.renderFoot) { try { Social.renderFoot(); } catch (e) {} }
});
Net.on('teamKickResult', function (m) {
  if (!m || m.ok) return;
  const map = {
    NOT_IN_TEAM: '你不在队伍中',
    NOT_LEADER: '只有队长可以请离成员',
    KICK_SELF: '不能请离自己',
    BATTLE_ACTIVE: '战斗中不可请离，请先结束战斗',
    ARENA_ACTIVE: '竞技场中不可管理队伍',
    KICK_COOLDOWN: '刚请离过该成员，请 30 秒后再试',
    RATE_LIMIT: '操作过于频繁，请稍后再试'
  };
  toast(map[m.code] || m.msg || '请离失败', '#ff8a6a');
  const cf = document.getElementById('mpTeamConfirm');
  if (cf) cf.remove();
});

/* ---------- B2：资料卡 / 交易 / 聊天 ---------- */
Net.on('profileCard', function (m) { if (typeof Social !== 'undefined') Social.onProfileCard(m); });
Net.on('tradeAsk', function (m) { if (typeof Social !== 'undefined') Social.onTradeAsk(m); });
Net.on('tradeResult', function (m) { if (typeof Social !== 'undefined') Social.onTradeResult(m); });
Net.on('tradeState', function (m) { if (typeof Social !== 'undefined') Social.onTradeState(m); });
Net.on('tradeErr', function (m) { if (typeof Social !== 'undefined') Social.onTradeErr(m); });
Net.on('chat', function (m) { if (typeof Social !== 'undefined') Social.onChat(m); });
/* p33：服务端驱动的 AI 发言同样走头顶气泡 */
Net.on('say', function (m) {
  if (!m || !m.pid || !m.text) return;
  MP.pushBubble(m.pid, m.name || '玩家', m.text, m.ch || 'world');
});
Net.on('chatHistory', function (m) { if (typeof Social !== 'undefined') Social.onChatHistory(m); });
Net.on('chatUnread', function (m) { if (typeof Social !== 'undefined') Social.onChatUnread(m); });
Net.on('chatErr', function (m) { if (typeof Social !== 'undefined') Social.onChatErr(m); });
Net.on('blockState', function (m) { if (typeof Social !== 'undefined') Social.onBlockState(m); });
Net.on('blockList', function (m) { if (typeof Social !== 'undefined') Social.onBlockList(m); });
/* p48：好友列表 / 申请 / 在线状态 */
Net.on('friendList', function (m) { if (typeof Social !== 'undefined') Social.onFriendList(m); });
Net.on('drop', function (m) {
  if (m.drop) MP.addDrop(m.drop);
});
Net.on('dropGone', function (m) {
  if (m && m.id) MP.removeDrop(m.id);
});
Net.on('floorReset', function (m) {
  MP.fx = [];
  toast('第 ' + m.floor + ' 层已重置 · 魔物与宝箱刷新', '#ffe0a0');
});
Net.on('statsAck', function (m) {
  // 服务端核算后的权威属性：用于校验显示一致（诊断用，不覆盖本地展示）
  MP.serverStats = m.stats || null;
  MP.serverHero = m.hero || null;
});
Net.on('layout', function (m) { MP.onLayout(m); });
Net.on('mode', function (m) {
  if (m && m.mode) {
    MP.serverMode = m.mode;
    MP.combatMode = m.mode;
    MP.saveIdentity();
    MP.updateModeUI();
    /* p61.1：切换回执后放行被挂起的楼层点击 */
    MP.modeSwitch = null;
    clearTimeout(MP._modeTimer);
    MP.flushQueuedFloor();
    if (MP.inLobby && !MP.active) MP.renderHall();
  }
});
/* p34：全服排行榜（服务端 Top100，分页 20）
   p35：真人榜新增竞技胜场列，可按战力 / 胜场切换排序 */
MP.rank = { open: false, board: 'real', page: 1, data: null, sort: 'power' };
Net.on('rankData', function (m) {
  if (!MP.rank.open || !m) return;
  if (m.board !== MP.rank.board) return;
  // p35：排序切换后忽略迟到的旧排序回包，避免列表被覆盖
  if (m.board === 'real' && m.sort && m.sort !== MP.rank.sort) return;
  MP.rank.data = m;
  MP.rank.page = m.page || 1;
  clearTimeout(MP.rank.retry);
  MP.renderRank();
});
Net.on('respawn', function (m) { MP.onRespawn(m); });
Net.on('floorDiff', function (m) { MP.onFloorDiff(m); });
Net.on('snap', function (m) { MP.onSnap(m); });
Net.on('hit', function (m) { MP.onHit(m); });
Net.on('hitP', function (m) { MP.onHitPlayer(m); });
Net.on('strike', function (m) { MP.onStrike(m); });
Net.on('kill', function (m) { MP.onKill(m); });
Net.on('loot', function (m) { MP.applyLoot(m.items || [], m.from); });
/* p70：家园协议统一转给 Homestead 模块，避免把面板逻辑塞进 mp.js */
Net.on('homeState', function (m) { if (typeof Homestead !== 'undefined') Homestead.onState(m); });
Net.on('homeDraftAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onDraftAck(m); });
Net.on('homeValidateAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onValidateAck(m); });
Net.on('homePublishAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onPublishAck(m); });
Net.on('homeUnpublishAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onUnpublishAck(m); });
Net.on('homeEnterAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onEnterAck(m); });
Net.on('homeProgress', function (m) { if (typeof Homestead !== 'undefined') Homestead.onProgress(m); });
Net.on('homeClaimAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onClaimAck(m); });
Net.on('homeLeft', function (m) { if (typeof Homestead !== 'undefined') Homestead.onLeft(m); });
Net.on('homeVisitsAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onVisits(m); });
Net.on('homeListAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onList(m); });
/* p88：家园点赞 / 留言 / 排行 */
Net.on('homeLikeAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onLikeAck(m); });
Net.on('homeCommentAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onCommentAck(m); });
Net.on('homeCommentsAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onComments(m); });
Net.on('homeCommentDeleteAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onCommentDelete(m); });
Net.on('homeRankData', function (m) { if (typeof Homestead !== 'undefined') Homestead.onRank(m); });
Net.on('homeTrap', function (m) { if (typeof Homestead !== 'undefined') Homestead.onTrap(m); });
Net.on('homePoison', function (m) { if (typeof Homestead !== 'undefined') Homestead.onPoison(m); });
Net.on('homeHealAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onHealAck(m); });
/* p76：迷宫家园 —— 模板 / 碰撞涟漪 / 草丛显形 / 终点封印 */
Net.on('homeTemplatesAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onTemplates(m); });
Net.on('homeTemplateAck', function (m) { if (typeof Homestead !== 'undefined') Homestead.onTemplateAck(m); });
Net.on('homeBump', function (m) { if (typeof Homestead !== 'undefined') Homestead.onBump(m); });
Net.on('homeReveal', function (m) { if (typeof Homestead !== 'undefined') Homestead.onReveal(m); });
Net.on('homeSeal', function (m) { if (typeof Homestead !== 'undefined') Homestead.onSeal(m); });
Net.on('homeCleared', function (m) { if (typeof Homestead !== 'undefined') Homestead.onCleared(m); });
Net.on('picked', function (m) {
  MP.taken.add(m.id);
  MP.removeDrop(m.id);
});
Net.on('down', function (m) { MP.onDown(m); });
Net.on('revive', function (m) { MP.onRevive(m); });
Net.on('heal', function (m) {
  if (m.hp && MP.snap) S.hp = m.hp;
  if (MapScreen.root) floatText(MapScreen.hx, MapScreen.hy - 60, '+'+fmt(m.amount || 0), '#8ed178', 28);
});
Net.on('stairsOpen', function () {
  MP.updateHud();
  if (MP.active) toast(MP.mode === 'hall' ? '本层已清 · 石阶显现，踩上去即可上楼' : '本层已清 · 石阶显现，房主可发起上楼', '#ffe0a0');
  // p26：楼梯开启时若玩家正站在石阶上，直接触发上楼，不用再走开重踩
  if (MP.active && MP.selfPos && MP.onStairCell(MP.selfPos.x, MP.selfPos.y)) {
    setTimeout(function () { if (MP.active) MP.tryStairs(); }, 180);
  }
});
Net.on('stairsVote', function (m) { MP.onStairsVote(m); });
Net.on('floor', function (m) {
  if (S.maxFloor < m.floor) { S.maxFloor = m.floor; }
  save();
});
Net.on('correct', function (m) {
  if (!MP.active) return;
  MP.stopAttack();
  MapScreen.walking = false; MapScreen.queue = []; MapScreen.onArrive = null;
  S.px = m.x; S.py = m.y;
  MapScreen.px = m.x; MapScreen.py = m.y;
  MapScreen.hx = (m.x + 0.5) * TILE; MapScreen.hy = (m.y + 0.5) * TILE;
  if (MP.selfPos) { MP.selfPos.x = m.x; MP.selfPos.y = m.y; }
  // 自动接近怪物时被队友/服务端挡回：等对方挪位后重试，不要静默停在原地
  if (MP.reachTarget) {
    const id = MP.reachTarget;
    setTimeout(function () {
      if (!MP.active || MP.attackTarget || MP.reachTarget !== id) return;
      const ent = MapScreen.entities.find(function (x) { return x.id === id; });
      if (ent) MP.walkAndEngage(ent, 4);
    }, 600);
  }
});
Net.on('notice', function (m) {
  if (!m.msg) return;
  toast(m.msg, '#ffb08a');
  /* p79：明确被拒绝/取消时结束竞技场 pending；“等待对方回应”类提示不能清 */
  if (MP.arena && MP.arena.pending && /拒绝|超时|取消|不在线|战斗中|冷却|不能挑战|请在竞技场/.test(m.msg)) {
    MP.clearArenaPending();
  }
  // 回房失败（房间已解散 / 已经开局）：清掉会话，避免刷新反复重试
  if (/房间不存在|已经开始|房间已满/.test(m.msg)) {
    MP.resuming = false;
    MP.clearSession();
  }
});
/* p93：服务端拒绝伪造/失效的身份标识（publicId 无法还原）时给出明确提示 */
Net.on('peerErr', function (m) {
  toast((m && m.msg) || '身份标识无效或已失效，请刷新页面重试', '#ff8a6a');
  if (MP.arena && MP.arena.pending) MP.clearArenaPending();
});
/* p47：服务端权威等级/经验，升级后同步本地存档与大厅展示 */
Net.on('levelState', function (m) { MP.applyLevelState(m); });
/* p49 G2：钱包 / 商店 / 宝箱 / 天赋回包 */
Net.on('walletState', function (m) { MP.applyWallet(m); });
Net.on('walletLedger', function (m) { MP.renderLedger(m.rows || []); });
Net.on('shopAck', function (m) {
  const cb = MP._shopCb && MP._shopCb.length ? MP._shopCb.shift() : null;
  if (!m || !m.ok) toast((m && m.msg) || '购买失败', '#ffb08a');
  else toast('购得 ' + (m.name || '商品'), '#ffe0a0');
  /* p102：购买成功立即按服务端账本校准行囊，不依赖本地 loot 帧 */
  if (m && m.ok && m.me && typeof P83 !== 'undefined' && P83.takeMe) { try { P83.takeMe(m.me); } catch (e) {} }
  MP.refreshWalletUI();
  if (cb) { try { cb(m); } catch (e) {} }
});
/* p61.1：服务端装备账本下发 / 回执 */
Net.on('invState', function (m) { MP.applyServerInventory(m); });
Net.on('invAck', function (m) { if (m && !m.ok) toast('装备同步失败，请稍后重试', '#ffb08a'); });
Net.on('talentAck', function (m) {
  if (m && m.ok && m.talents && typeof S !== 'undefined') {
    S.talents = Object.assign({}, S.talents, m.talents);
    try { save(); } catch (e) {}
    MP.sendStats(true);
    toast('天赋提升 · ' + m.key.toUpperCase() + ' Lv.' + m.level, '#8ed178');
  } else if (m && !m.ok) {
    toast(m.msg || '天赋提升失败', '#ffb08a');
  }
  const cb = MP._talentCb; MP._talentCb = null;
  if (cb) { try { cb(m); } catch (e) {} }
});
Net.on('chestAck', function (m) { MP.applyChestAck(m); });
/* p51 G3：邮箱回包 */
Net.on('mailState', function (m) { MP.applyMailState(m); });
Net.on('mailList', function (m) {
  MP.mail.rows = Array.isArray(m.rows) ? m.rows : [];
  if (m.state) MP.applyMailState(m.state);
  MP.renderMail();
});
Net.on('mailNew', function (m) {
  if (!m || !m.mail) return;
  MP.mail.rows = (MP.mail.rows || []).filter(function (x) { return x.id !== m.mail.id; });
  MP.mail.rows.unshift(m.mail);
  toast('收到新邮件 · ' + (m.mail.title || '邮件') + (m.mail.attach ? '（含附件）' : ''), '#ffe0a0');
  if (MP.mail.open) MP.renderMail();
});
Net.on('chatAck', function (m) {
  if (m && !m.ok) toast(m.msg || (m.code === 'MAIL_FULL' ? '对方邮箱已满，消息未送达' : '消息未送达'), '#ffb08a');
});
/* p54：系统邮件满箱时服务端明确提示，不再静默 */
Net.on('mailFull', function (m) {
  if (!m) return;
  toast(m.msg || ('邮箱已满（' + (m.cap || 50) + ' 封），「' + (m.title || '系统邮件') + '」未送达，请先领取或删除邮件'), '#ff7a4a');
});
/* p54：服务端权威血量 —— 重连/进层/复活以服务端为准，残血保留 */
Net.on('hpState', function (m) {
  if (!m || typeof m.hp !== 'number') return;
  const max = Math.max(1, Math.round(Number(m.hpMax) || playerStats().hpMax));
  S.hp = m.down ? 0 : Math.max(1, Math.min(max, Math.round(m.hp)));
  MapScreen.mpDown = !!m.down;
  MP.rememberHp();
  if (m.down) { if (MP.showDownBanner) MP.showDownBanner(true); }
  else if (MP.downBanner) MP.showDownBanner(false);
  if (typeof updateHUD === 'function') updateHUD();
});
/* p54 G4：七日签到 */
Net.on('signinState', function (m) {
  if (!m) return;
  MP.signin.state = m;
  MP.signin.pending = false;
  MP.signinBadge();
  if (MP.signin.open) MP.renderSignin();
});
Net.on('signinAck', function (m) {
  MP.signin.pending = false;
  if (!m) return;
  if (m.state) MP.signin.state = m.state;
  if (m.ok) toast('签到成功 · 第 ' + m.day + ' 天' + (m.gold ? ' · 金币 +' + m.gold : '') + (m.diamond ? ' · 钻石 +' + m.diamond : ''), '#ffe0a0');
  else toast(m.code === 'ALREADY' ? '今天已经签到过了' : '签到失败，请稍后再试', '#ffb08a');
  MP.signinBadge();
  if (MP.signin.open) MP.renderSignin();
});
Net.on('mailAck', function (m) { MP.applyMailAck(m); });
/* p53：商品价格以服务端为准，避免界面价格与实际扣费不一致 */
Net.on('shopPrices', function (m) {
  if (!m) return;
  if (Array.isArray(m.keys)) {
    for (let i = 0; i < m.keys.length; i++) {
      const v = Math.max(0, Math.round(Number(m.keys[i]) || 0));
      if (typeof KEY_PRICES !== 'undefined') KEY_PRICES[i] = v;
    }
  }
  if (Array.isArray(m.keyDiamond)) {
    for (let i = 0; i < m.keyDiamond.length; i++) {
      if (typeof KEY_DIAMOND !== 'undefined') KEY_DIAMOND[i] = !!m.keyDiamond[i];
    }
  }
});
/* p52：钥匙以服务端账本为准，客户端按服务端数量重建本地背包（仅展示与单机逻辑用） */
MP.applyServerKeys = function (keys) {
  if (!keys) return;
  MP.serverKeys = keys;
  for (let i = 1; i <= 6; i++) {
    const want = Math.max(0, Math.round(Number(keys[i]) || 0));
    let cur = countKey(i);
    while (cur > want) { consumeKey(i); cur--; }
    if (cur < want) addKey(i, want - cur);
  }
  try { save(); } catch (e) {}
  if (MP.hud) MP.updateHud();
};
/* p63：钥匙数量以服务端账本为准（同步前回落到本地存档），避免提示「没有某色钥匙」 */
MP.keyCount = function (id) {
  const k = Math.max(1, Math.min(6, Math.round(Number(id) || 1)));
  if (MP.serverKeys && typeof Net !== 'undefined' && Net.connected) {
    return Math.max(0, Math.round(Number(MP.serverKeys[k]) || 0));
  }
  return countKey(k);
};
Net.on('keyState', function (m) {
  if (!m) return;
  MP.applyServerKeys(m.keys);
  if (m.imported) {
    const key = 'qmKeysMigrated_' + (MP.pid || '');
    let seen = false;
    try { seen = localStorage.getItem(key) === '1'; } catch (e) {}
    if (!seen) {
      toast('本地钥匙已迁入服务端账本', '#ffe0a0');
      try { localStorage.setItem(key, '1'); } catch (e) {}
    }
  }
});
/* p46：队伍洞窟。服务端负责队长/钥匙/实例隔离校验，客户端只做表现 */
Net.on('caveResult', function (m) {
  if (!m) return;
  if (!m.ok) { toast(m.msg || '无法开启洞窟', '#ffb08a'); return; }
  // p52：钥匙数量以服务端回包为准，不再本地扣减
  MP.applyServerKeys(m.keys || null);
  toast('洞窟已开启 · 消耗 ' + keyLabel(m.keyLevel || 1) + ' ×1', '#ffe0a0');
  MP.closeCaveDialog();
});
Net.on('caveEntered', function (m) {
  if (!m) return;
  toast((m.byName ? m.byName + ' 开启了洞窟 · ' : '') + (m.name || '洞窟') + ' · 全队已进入', '#8ed178');
  /* p54 G4：新手引导 · 洞窟节点 */
  if (typeof Guide !== 'undefined') Guide.node('cave');
});
Net.on('caveLeft', function (m) {
  MP.cave = false;
  toast('已离开洞窟 · 洞窟内的一切已重置', '#c8b89a');
});
/* p65：联机囚笼石门回执与全队进入提示 */
Net.on('instResult', function (m) {
  if (!m) return;
  if (!m.ok) { toast(m.msg || '无法进入囚笼', '#f0463a'); return; }
  const idx = clamp(Math.round(m.instIdx) || 0, 0, 9);
  consumeScroll(idx + 1);
  updateHUD();
  toast('进入「' + (m.name || '囚笼') + '」· 消耗 ' + scrollName(idx + 1) + ' ×1', '#c58cff');
});
Net.on('instEntered', function (m) {
  if (!m) return;
  toast((m.byName ? m.byName + ' 开启了囚笼 · ' : '') + (m.name || '副本') + ' · 全队已进入', '#c58cff');
});
Net.on('peerLeft', function (m) {
  if (!m || !m.pid) return;
  const key = MP.peerKey(m.pid);
  delete MP.peers[key];
  if (MP.hud) MP.updateHud();
  if (MP.active) {
    const why = m.reason === 'timeout' ? '断线超时，已离开本层' : m.reason === 'kick' ? '被移出房间' : (MP.mode === 'hall' ? '离开了本层' : '离开了房间');
    toast((m.name || '队友') + why, '#e0aa3c');
    if (MP.snap) MP.snap.players = MP.snap.players.filter(function (p) { return MP.peerKey(p.pid) !== key; });
  } else if (MP.room) {
    MP.renderRoom();
  }
});
Net.on('kicked', function () {
  toast('你已被房主移出房间','#f0463a');
  MP.clearSession();
  MP.reset();
  Screens.home();
});

/* p46：标题页显示联机在线人数。只做轻量握手，不进入大厅、不恢复楼层。 */
MP.titleOnline = 0;
MP.watchTitleOnline = function () {
  MP.loadIdentity();
  MP.wantTitleOnline = true;
  MP.ensureNet();
  if (Net.connected && MP.helloDone) Net.send({ t: 'hall' });
};
/* ---------- 大厅 ---------- */
/* p69：联机身份完全沿用单人存档；没有存档/还没创建角色时不给进大厅 */
MP.ensureSoloLoaded = function () {
  if (typeof S === 'undefined') return false;
  if (S.started) return true;
  try { if (localStorage.getItem(SAVE_KEY)) return !!load(); } catch (e) {}
  return false;
};
MP.renderNeedSolo = function () {
  MP.inLobby = false;
  MP.away = true;
  if (!MP.active) Net.keep = false;
  Screens.clearUI();
  const wrap = el('div', 'screen show mp-needsolo');
  wrap.innerHTML =
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);opacity:.36"></div>' +
    '<div class="bgdimmer"></div>' +
    '<div class="ns-box">' +
      '<div class="ns-kicker">SOLO FIRST · ONLINE LATER</div>' +
      '<div class="ns-title gold-text">先 去 单 人 模 式 历 练 历 练</div>' +
      '<div class="ns-sub">联机大厅直接沿用单人存档的角色与昵称。<br>你还没有单人存档，先去塔里走一趟吧。</div>' +
      '<button class="btn gold wide" id="nsGo"><span>前 往 单 人 模 式</span><span class="sub">创建角色 · 留下昵称</span></button>' +
      '<div class="ns-hint">单人模式 · 新的征程</div>' +
    '</div>';
  Screens.show(wrap);
  wrap.querySelector('#nsGo').onclick = function () {
    Audio2.click();
    Screens.title();
  };
};
MP.openLobby = function () {
  /* p69：没有单人存档或尚未创建角色，先引导去单人模式 */
  const ok = MP.ensureSoloLoaded();
  if (!ok) { MP.renderNeedSolo(); return; }
  if (!S.name) {
    /* 旧档没有昵称：补一次，写回存档后继续进大厅 */
    Screens.pickName(function (n) {
      S.name = n;
      try { save(); } catch (e) {}
      MP.openLobby();
    }, { old: true });
    return;
  }
  MP.loadIdentity();
  MP.away = false;
  MP.inLobby = true;
  MP.queued = null;
  /* p73：回到大厅即放弃战斗中暂存的 PK 邀请，避免迟到弹窗 */
  if (MP.clearPkPending) MP.clearPkPending();
  MP.queueAction(function () { Net.send({ t: 'hall' }); });
  /* p51：进大厅重新拉服务端等级快照，覆盖本地可能被改写的等级 */
  if (Net.connected && MP.helloDone) Net.send({ t: 'levelGet' });
  else MP.queueAction(function () { Net.send({ t: 'levelGet' }); });
  if (MP.mode === 'legacy') MP.renderLegacyLobby(); else MP.renderHall();
};

/* ---------- 统一大厅 ---------- */
MP.pad2 = function (n) { return n < 10 ? '0' + n : String(n); };
MP.floorName = function (f) {
  const fd = DB.floors && DB.floors.floors && DB.floors.floors[String(f)];
  if (!fd || !fd.name) return '第 ' + f + ' 层';
  return String(fd.name).replace(/^第\s*\d+\s*层\s*·?\s*/, '') || ('第 ' + f + ' 层');
};
MP.floorsHTML = function (mode) {
  mode = mode === 'turn' ? 'turn' : 'click';
  const h = MP.hall || { floors: {}, queues: {}, cap: 30, modes: {} };
  const md = (h.modes && h.modes[mode]) || { floors: h.floors || {}, queues: h.queues || {} };
  const cap = h.cap || 30;
  let out = '';
  for (let start = 1; start <= 99; start += 10) {
    out += '<div class="mp-floor-group"><div class="mp-floor-region">' +
      MP.pad2(start) + '–' + MP.pad2(Math.min(99, start + 9)) + ' · ' + themeName(start) + '</div><div class="mp-floor-grid">';
    for (let f = start; f <= Math.min(99, start + 9); f++) {
      const c = (md.floors && md.floors[f]) || 0;
      const q = (md.queues && md.queues[f]) || 0;
      const cls = 'mp-floor' + (f === (S.maxFloor || 1) ? ' rec' : '') + (f === MP.floor ? ' cur' : '') + (c >= cap ? ' full' : '');
      out += '<button class="' + cls + '" data-floor="' + f + '" data-mode="' + mode + '" title="' + MP.floorName(f) + '">' +
        '<b>' + MP.pad2(f) + '</b><span class="nm">' + MP.floorName(f) + '</span>' +
        '<i class="cnt">' + c + '/' + cap + '</i>' +
        (q ? '<em class="qq">排队 ' + q + '</em>' : '') +
        '</button>';
    }
    out += '</div></div>';
  }
  return out;
};
MP.renderHall = function () {
  /* p69：任何异步大厅重绘也先校验单人身份，避免绕过无档引导 */
  if (typeof S === 'undefined' || !S.started || !S.name) { MP.renderNeedSolo(); return; }
  if (MP.mode !== 'hall') { MP.renderLegacyLobby(); return; }
  MP.inLobby = true;
  Screens.clearUI();
  const wrap = el('div', 'screen show mp-lobby mp-hall');
  /* p69：联机不再选身影、不再改昵称；身份只读展示，全部来自单人存档 */
  const hd = HERO_DEF[MP.hero] || HERO_DEF.sheng;
  /* p102：服务端档案未到时用占位，避免大厅首帧先闪 Lv.1 */
  const lvTxt = MP.levelLabel();
  const lvExpTxt = MP.levelReady ? (MP.exp || 0) + ' / ' + MP.expNeed(MP.level || 1) : '档案同步中…';
  const lvFillPct = MP.levelReady
    ? Math.max(0, Math.min(100, (MP.exp || 0) / MP.expNeed(MP.level || 1) * 100)) : 0;
  const idHTML =
    '<div class="mp-idline"><span class="mp-label">你的身份</span>' +
      '<span class="mp-idname" id="mpIdName">' + MP.escName(MP.name) + '</span>' +
      '<span class="mp-idhero" style="color:' + hd.tone + '">' + hd.name + ' · ' + hd.title + '</span>' +
      '<span class="mp-idhint">昵称与角色取自单人存档 · 想换请开新的单人征程</span></div>';
  wrap.innerHTML =
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);opacity:.32"></div>' +
    '<div class="bgdimmer"></div>' +
    /* p46：顶部 288 高功能带：返回主页固定左上，竞技场/排行榜/聊天上移 */
    '<div class="mp-topbar">' +
      '<div class="mp-tb-row1">' +
        '<button class="mp-tb-back" id="mpBackTop"><span class="mp-bk-full">‹ 返 回 主 页</span><span class="mp-bk-short">‹ 返 回</span></button>' +
        '<div class="mp-tb-title"><span class="k">CO-OP · SHARED FLOORS</span>' +
          '<b><span class="mp-tt-full">联 机 · 千 层 大 厅</span><span class="mp-tt-short">联 机 大 厅</span></b></div>' +
        /* p56：邮箱/签到移到右侧功能组，标题改为弹性居中，任何宽度下都不再压住标题 */
        '<div class="mp-tb-right">' +
          /* p70：家园入口（布置 / 发布托管 / 访客挑战） */
          '<button class="mp-tb-mail" id="mpHomeBtn">家 园</button>' +
          '<button class="mp-tb-mail" id="mpAuctionBtn">交 易</button>' +
          '<button class="mp-tb-mail" id="mpMailBtn">✉ 邮 箱<i class="fnum" id="mpMailBadge" style="display:none">0</i></button>' +
          '<button class="mp-tb-mail" id="mpSignBtn">签 到<i class="fnum" id="mpSignBadge" style="display:none">!</i></button>' +
          '<div class="mp-tb-status" id="mpTotalBox"><i></i><span>在线·含 AI</span><b id="mpTotal">--</b></div>' +
        '</div>' +
      '</div>' +
      '<div class="mp-tb-row2 mp-tb-four">' +
        '<button class="mp-fn" id="mpArenaBtn"><span class="fni red">剑</span>' +
          '<span class="fnt">竞 技 场<em>1v1 · 今日第 1–3 场全额</em></span><span class="fchev">›</span></button>' +
        '<button class="mp-fn" id="mpRankBtn"><span class="fni">榜</span>' +
          '<span class="fnt">排 行 榜<em>全服 · 战力 / 层数</em></span><span class="fchev">›</span></button>' +
        '<button class="mp-fn" id="mpFriendBtn"><span class="fni jade">友</span>' +
          '<span class="fnt">好 友<em>在线 / 所在层 · 私聊</em></span><span class="fchev">›</span>' +
          '<i class="fnum" id="mpFriendBadge" style="display:none">0</i></button>' +
        '<button class="mp-fn" id="mpChatBtn"><span class="fni jade">聊</span>' +
          '<span class="fnt">大 厅 聊 天<em>世界频道 · 队伍招募</em></span><span class="fchev">›</span>' +
          '<i class="fnum" id="mpChatBadge" style="display:none">0</i></button>' +
        /* p71：每日任务入口 */
        '<button class="mp-fn" id="mpDailyBtn"><span class="fni">匣</span>' +
          '<span class="fnt">任 务<em>每日 · 活跃度奖励</em></span><span class="fchev">›</span>' +
          '<i class="fnum" id="mpDailyBadge" style="display:none">!</i></button>' +
      '</div>' +
    '</div>' +
    '<div id="mpQueued" class="mp-queue-bar" style="display:none"></div>' +
    '<div class="panel mp-hall-card">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="mp-hall-top">' +
        idHTML +
        '<div class="mp-idline mp-lvline"><span class="mp-label">修行</span>' +
          '<span class="mp-lv"><b id="mpLvNum">' + lvTxt + '</b>' +
          '<i class="mp-lvbar"><em id="mpLvFill" style="width:' + lvFillPct + '%"></em></i>' +
          '<span id="mpLvExp">' + lvExpTxt + '</span></span>' +
          '<span class="mp-idhint">击杀怪物获得经验 · 经验满自动升级</span></div>' +
      '</div>' +
      '<div class="mp-hall-stats">' +
        '<div class="mp-hs"><span>联机在线</span><b id="mpHallTotal">--</b></div>' +
        '<div class="mp-hs"><span>大厅候场</span><b id="mpHall">--</b></div>' +
        '<div class="mp-hs"><span>楼层上限</span><b id="mpCap">30</b></div>' +
        '<div class="mp-hs"><span>连接状态</span><b class="mp-state" id="mpState"></b></div>' +
      '</div>' +
      '<div class="mp-floor-head"><span>选择楼层直接进入 · ' + (MP.combatMode === 'turn' ? '回合制模式' : '点击模式') + '</span><span class="mp-floor-hint">两种模式实例隔离 · 满员自动排队 · 人数含 AI</span></div>' +
      '<div class="mp-floors" id="mpFloors">' + MP.floorsHTML(MP.combatMode) + '</div>' +
      '<div class="mp-hall-foot"><span class="mp-hall-pop" id="mpHallPop">本层 -- 人 · 怪物生命 +8%</span>' + MP.modeHTML() + '</div>' +
    '</div>' +
    '<div class="mp-hall-bottom">千层大厅 · 同层共享怪物、宝箱与掉落 · 队伍最多 4 人</div>';
  Screens.show(wrap);
  MP.renderLobbyStatus({ status: Net.status });
  MP.updateHallCounts();
  MP.bindModeUI(wrap);
  MP.updateModeUI();
  wrap.querySelector('#mpFloors').onclick = function (e) {
    const b = e.target.closest('.mp-floor');
    if (!b) return;
    Audio2.click();
    MP.enterFloor(parseInt(b.dataset.floor, 10), b.dataset.mode || MP.combatMode);
  };
  const qbtn = wrap.querySelector('#mpQueued');
  if (qbtn) qbtn.onclick = function (e) {
    if (e.target.closest('.mp-qcancel')) { Audio2.click(); MP.cancelQueueLocal(false); }
  };
  const backTop = wrap.querySelector('#mpBackTop');
  if (backTop) backTop.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    MP.leave(true);
  };
  const chatBtn = wrap.querySelector('#mpChatBtn');
  if (chatBtn) chatBtn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    if (typeof Social !== 'undefined') Social.openChat('world');
  };
  const arenaBtn = wrap.querySelector('#mpArenaBtn');
  if (arenaBtn) arenaBtn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    MP.enterArenaMap();
  };
  /* p71：每日任务入口（面板与结算在 p71.js） */
  const dailyBtn = wrap.querySelector('#mpDailyBtn');
  if (dailyBtn) dailyBtn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    if (typeof P71 !== 'undefined') P71.openDaily();
  };
  if (typeof P71 !== 'undefined') P71.updateBadge();
  const rankBtn = wrap.querySelector('#mpRankBtn');
  if (rankBtn) rankBtn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    MP.openRank('real');
  };
  const friendBtn = wrap.querySelector('#mpFriendBtn');
  if (friendBtn) friendBtn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    if (typeof Social !== 'undefined') Social.openFriends();
  };
  /* p70：家园入口 */
  const homeBtn = wrap.querySelector('#mpHomeBtn');
  if (homeBtn) homeBtn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    if (typeof Homestead !== 'undefined') Homestead.openPanel();
  };
  /* p66：交易所入口（拍卖行） */
  const auctionBtn = wrap.querySelector('#mpAuctionBtn');  if (auctionBtn) auctionBtn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    if (typeof Auction !== 'undefined') Auction.open();
  };
  /* p51 G3：邮箱入口（系统邮件 / 离线私聊 / 好友申请） */
  const mailBtn = wrap.querySelector('#mpMailBtn');
  if (mailBtn) mailBtn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    MP.openMail();
  };
  MP.mailBadge();
  /* p54 G4：签到入口 */
  const signBtn = wrap.querySelector('#mpSignBtn');
  if (signBtn) signBtn.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    MP.openSignin();
  };
  MP.signinBadge();
  /* p54 G4：新手引导 · 大厅节点 */
  if (typeof Guide !== 'undefined') { Guide.boot(); Guide.node('hall'); }
  // p48：进入大厅即拉取好友与申请，顶部功能带显示待处理数量
  if (typeof Social !== 'undefined') Net.send({ t: 'friendList' });
  // p48：同步当前选中角色，PvP 立绘与资料卡不再回落成第一位角色
  if (Net.connected) Net.send({ t: 'heroSet', hero: MP.hero });
  /* p70：刷新/断线后若还在家园里，自动回到原访客实例（进度由服务端保存）
     p79：只认 10 分钟内确认过的访客会话，过期/残留标记一律清掉，避免刷新后被锁回访客模式 */
  if (!MP.active && !MP._homeReconnect && typeof Homestead !== 'undefined') {
    let hp = '', at = 0;
    try {
      hp = sessionStorage.getItem('qm_home_pid') || '';
      at = Number(sessionStorage.getItem('qm_home_at') || 0) || 0;
    } catch (e) {}
    if (hp && at && Date.now() - at <= 10 * 60 * 1000) {
      MP._homeReconnect = true;
      setTimeout(function () {
        MP._homeReconnect = false;
        if (!MP.active && Net.connected) Homestead.enterHome(hp);
      }, 420);
    } else if (hp) {
      try { sessionStorage.removeItem('qm_home_pid'); sessionStorage.removeItem('qm_home_at'); } catch (e) {}
    }
  }
  /* p102：离线成交 / 退还汇总等大厅渲染完再补弹，避免被 clearUI 吞掉 */
  if (typeof P83 !== 'undefined' && P83.maybeOpenSummary) {
    try { P83.maybeOpenSummary(); } catch (e) {}
  }
};
/* p35：竞技场（回合制 1v1）
   - 大厅入口 + 资料卡挑战；对方 30 秒内接受/拒绝
   - 战斗复用回合制界面（TBB），服务端结算 */
MP.arena = { open: false, rows: [], daily: 0, ask: null, askTimer: 0, pending: null, pendingTimer: 0 };
MP.openArena = function () {
  // p46：入口移到大厅顶部功能带后，任意模式都可打开面板查看；发起挑战仍由服务端校验回合制
  MP.arena.open = true;
  Net.send({ t: 'arenaList' });
  MP.renderArena(null);
};
MP.closeArena = function () {
  MP.arena.open = false;
  const n = document.querySelector('.arena-mask');
  if (n) n.remove();
};
/* p79：挑战发出后保留 pending，30 秒没有 tbState/明确拒绝就提示超时，避免“点了没反应” */
MP.clearArenaPending = function () {
  MP.arena.pending = null;
  if (MP.arena.pendingTimer) { clearTimeout(MP.arena.pendingTimer); MP.arena.pendingTimer = 0; }
  MP.showArenaLoading(false);
};
/* p102：挑战 loading —— 非阻塞的小提示，失败原因仍由服务端 notice 给出 */
MP.showArenaLoading = function (text) {
  const old = document.querySelector('.arena-loading');
  if (old) old.remove();
  if (!text) return;
  const n = el('div', 'arena-loading', text);
  document.getElementById('ui').appendChild(n);
};
MP.sendArenaChallenge = function (pid, name) {
  if (!pid) return false;
  if (typeof Net === 'undefined' || !Net.connected) { toast('未连接服务器，无法发起挑战', '#ffb08a'); return false; }
  if (MP.arena.pending) { toast('挑战已发出 · 请等待对方回应', '#ffe0a0'); return false; }
  Net.send({ t: 'arenaChallenge', pid: pid });
  MP.arena.pending = { pid: pid, at: Date.now() };
  if (MP.arena.pendingTimer) clearTimeout(MP.arena.pendingTimer);
  MP.showArenaLoading('挑战中 · 等待' + (name ? '「' + name + '」' : '对方') + '回应…');
  MP.arena.pendingTimer = setTimeout(function () {
    if (!MP.arena.pending) return;
    MP.arena.pending = null;
    MP.arena.pendingTimer = 0;
    MP.showArenaLoading(false);
    toast('挑战 30 秒未回应 · 已超时，可重新发起', '#ffb08a');
  }, 32000);
  toast('已发起挑战 · 等待对手回应（30 秒）', '#ffe0a0');
  return true;
};
MP.arenaRow = function (r) {
  const hd = heroDef(r.hero);
  const cd = r.cdLeft > 0 ? Math.ceil(r.cdLeft / 1000) + ' 秒冷却' : '';
  const dis = r.self || r.busy || r.cdLeft > 0;
  const tag = r.self ? '你' : r.busy ? '战斗中' : cd || '可挑战';
  return '<div class="arena-row' + (r.self ? ' me' : '') + '">' +
    '<i class="arena-dot" style="background:' + hd.tone + '"></i>' +
    '<div class="arena-id"><div class="arena-name">' + MP.escName(r.name || '玩家') + '</div>' +
      '<div class="arena-sub">' + hd.name + ' · Lv.' + (r.level || 1) + (r.floor ? ' · 最高 ' + r.floor + ' 层' : '') + ' · 胜场 ' + (r.wins || 0) +
        (r.ai ? ' · AI' : '') + (r.aiRelaxed ? ' · 已放宽战力' : '') + '</div></div>' +
    '<div class="arena-pw"><span>战力</span><b>' + fmt(r.power || 0) + '</b></div>' +
    '<div class="arena-state">' + tag + '</div>' +
    '<button class="btn sm gold arena-go" data-pid="' + MP.escName(r.pid) + '"' + (dis ? ' disabled' : '') + '>挑 战</button>' +
    '</div>';
};
MP.renderArena = function (d) {
  const old = document.querySelector('.arena-mask');
  if (old) old.remove();
  if (d) {
    MP.arena.rows = d.rows || [];
    MP.arena.daily = d.daily || 0;
    MP.arena.match = d.match || null;
  }
  const rows = MP.arena.rows;
  const match = MP.arena.match;
  /* p85：同段 AI 放宽战力窗口时在面板上明确说明，避免玩家误以为没对手 */
  const aiNote = match && match.aiRelaxed
    ? '<div class="arena-note arena-note-ai">同段 AI 已放宽战力窗口 · 任意段位都有可打的对手（AI 战力按段位校准）</div>'
    : '';
  const mask = el('div', 'modal-mask arena-mask');
  mask.innerHTML =
    '<div class="panel modal arena-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="arena-head"><b>竞 技 场 · 1v1</b><span class="arena-tip">回合制模式 · 今日前 3 场全额</span>' +
        '<button class="rk-close" id="arClose">×</button></div>' +
      '<div class="arena-note">今日第 <b id="arDaily">' + MP.arena.daily + '</b> 场 · 前 3 场全额 · 超出后奖励 ×0.2（至少 1） · 同对手 10 分钟冷却 · 认输判负</div>' +
      aiNote +
      '<div class="arena-list">' + (rows.length ? rows.map(MP.arenaRow).join('')
        : '<div class="rank-empty">' + (d ? '当前回合制大厅没有其他在线玩家' : '加载中…') + '</div>') + '</div>' +
      '<div class="arena-foot"><button class="btn sm ghost" id="arRefresh">刷 新</button>' +
        '<span class="arena-rule">每人 1 瓶药水 · 最多 20 回合 · 15 秒不操作自动普攻</span></div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) MP.closeArena(); };
  mask.querySelector('#arClose').onclick = function () { Audio2.click(); MP.closeArena(); };
  mask.querySelector('#arRefresh').onclick = function () { Audio2.click(); Net.send({ t: 'arenaList' }); };
  mask.querySelectorAll('.arena-go').forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      Audio2.click();
      if (MP.arena.pending) { toast('挑战已发出 · 请等待对方回应', '#ffe0a0'); return; }
      const pid = b.dataset.pid;
      const row = (MP.arena.rows || []).find(function (x) { return String(x.pid) === String(pid); });
      MP.sendArenaChallenge(pid, row && row.name);
      MP.closeArena();
    };
  });
};
/* p102：竞技场挑战（含 AI）不再用全屏 modal 打断操作。
   与 p90 的队伍邀请共用一套队列：单卡、可关闭、10 秒过期、不 lockUI，
   排行榜 / 队伍管理 / 确认框都不会被盖住。 */
MP.showArenaAsk = function (m) { MP.enqueueArenaAsk(m); };
Net.on('arenaList', function (m) { if (MP.arena.open) MP.renderArena(m); });
Net.on('arenaAsk', function (m) { MP.enqueueArenaAsk(m); });
/* p79：收到竞技场开战状态/结束包即视为挑战成功，撤掉超时计时 */
Net.on('tbState', function (m) { if (m && m.arena && MP.clearArenaPending) MP.clearArenaPending(); });
Net.on('tbEnd', function (m) { if (m && m.arena && MP.clearArenaPending) MP.clearArenaPending(); });
/* p67：竞技场地图 队伍 PK 邀请 / 轮次 / 结束 */
/* p90：邀请队列化。此前每条 pkAsk 都直接弹 modal 并 lockUI，AI 队伍一多就互相覆盖，
   还会盖住排行榜、队伍管理与请离确认。现在：
   - 同一时间最多一张邀请卡，其余排队；同 fromPid + 模式 + 队伍名去重
   - 单条 10 秒倒计时，超时自动拒绝；卡片不再 lockUI，不阻塞其他面板与确认框
   - 战斗中只进队列并显示角标；设置关闭 AI 邀请后，AI/陪练邀请直接拒绝 */
MP.pkInvite = {
  maxMs: 10000,
  queue: [],
  current: null,
  key: function (m) {
    const mode = m && (m.mode || (m.teamBattle ? 'team' : 'kof'));
    const kind = (m && m.kind) || 'pk';
    return String((m && m.fromPid) || '') + '|' + String(kind) + '|' + String(mode || '') + '|' + String((m && m.teamName) || '');
  },
  isAi: function (m) {
    if (!m) return false;
    if (m.ai === true || m.bot === true) return true;
    return /^(ai_|rk_)/i.test(String(m.fromPid || ''));
  },
  add: function (m, now) {
    if (!m || !m.fromPid) return false;
    const key = this.key(m);
    if (this.current && this.key(this.current) === key) return false;
    if (this.queue.some(function (x) { return x.key === key; })) return false;
    this.queue.push({ m: m, key: key, at: Number(now) || Date.now() });
    return true;
  },
  next: function (now) {
    now = Number(now) || Date.now();
    while (this.queue.length) {
      const item = this.queue.shift();
      /* 排队期间已超过 10 秒的邀请直接作废，避免战斗结束后补弹一堆过期邀请 */
      if (now - item.at > this.maxMs) continue;
      this.current = item.m;
      return item.m;
    }
    return null;
  },
  count: function () { return this.queue.length + (this.current ? 1 : 0); },
  done: function () { this.current = null; },
  clear: function () { this.queue.length = 0; this.current = null; }
};
MP.pkInviteTimer = 0;
MP.pkBadge = function (show) {
  const old = document.querySelector('.pk-badge');
  if (old) old.remove();
  if (!show) return;
  const n = MP.pkInvite.count();
  if (!n) return;
  const b = el('div', 'pk-badge', '<b>联机邀请</b><span>' + (n > 1 ? '待处理 ' + n + ' 条 · ' : '') + '战斗结束后逐条处理</span>');
  b.onclick = function () {
    Audio2.click();
    toast('战斗结束后会逐条弹出邀请', '#ffd88a');
  };
  document.getElementById('ui').appendChild(b);
};
/* p73：战斗结束不再用固定 1.2s 猜 TBB.active（结算面板开着时邀请永远弹不出来）。
   结束包只做标记，等结算面板关闭（TBB.close 回调）后再补弹；回大厅/主动关闭则清理。 */
MP.onTbClosed = function () {
  if (MP.pkInviteTimer) return;
  if (!MP.pkInvite.count()) { MP.pkBadge(false); return; }
  MP.pkBadge(false);
  setTimeout(function () { MP.pumpPkQueue(); }, 220);
};
MP.clearPkPending = function () {
  if (MP.pkInviteTimer) { clearInterval(MP.pkInviteTimer); MP.pkInviteTimer = 0; }
  const card = document.querySelector('.pk-invite-card');
  if (card) card.remove();
  MP.pkInvite.clear();
  MP.pkBadge(false);
};
Net.on('tbEnd', function () {
  if (!MP.pkInvite.count()) return;
  /* 战斗界面已经关掉（如刷新重连后收到结束包）时直接补弹；否则交给 TBB.close */
  setTimeout(function () {
    if (typeof TBB === 'undefined' || !TBB.active) MP.onTbClosed();
  }, 300);
});
MP.showPkInvite = function (m) {
  if (!m || !m.fromPid) return;
  const old = document.querySelector('.pk-invite-card');
  if (old) old.remove();
  const isArena = m.kind === 'arena';
  const teamMode = m.mode === 'team' || !!m.teamBattle;
  const card = el('div', 'pk-invite-card' + (isArena ? ' pkiv-arena' : ''));
  const head = isArena ? '竞 技 场 挑 战' : (teamMode ? '同 屏 团 队 战 邀 请' : '队 伍 P K 邀 请');
  const line = isArena
    ? MP.escName(m.fromName || '玩家') + ' · 战力 ' + fmt(m.power || 0) + ' · Lv.' + (m.level || 1) + (m.floor ? ' · 最高 ' + m.floor + ' 层' : '')
    : MP.escName(m.teamName || m.fromName || '对方队伍') + ' · ' + (m.fromSize || 1) + ' 人';
  const sub = isArena
    ? '竞技场 1v1 · 10 秒未处理自动拒绝'
    : (teamMode ? '全队同屏 · 速度序行动 · 倒地可救' : '擂台 KOF · 双方轮流 1v1') + ' · 10 秒未处理自动拒绝';
  card.innerHTML =
    '<div class="pkiv-head"><b>' + head + '</b>' +
      '<span class="pkiv-cd" id="pkivCd">10s</span>' +
      '<button class="pkiv-x" id="pkivX" aria-label="关闭">×</button></div>' +
    '<div class="pkiv-line">' + line + '</div>' +
    '<div class="pkiv-line dim">' + sub + '</div>' +
    '<div class="pkiv-btns">' +
      '<button class="btn ghost" data-pk="0">拒 绝</button>' +
      '<button class="btn gold" data-pk="1">接 受</button>' +
    '</div>';
  document.getElementById('ui').appendChild(card);
  let left = Math.max(1, Math.round(MP.pkInvite.maxMs / 1000));
  if (MP.pkInviteTimer) { clearInterval(MP.pkInviteTimer); MP.pkInviteTimer = 0; }
  MP.pkInviteTimer = setInterval(function () {
    left--;
    const n = card.querySelector('#pkivCd');
    if (n) n.textContent = Math.max(0, left) + 's';
    if (left <= 0) MP.answerPkInvite(false, true);
  }, 1000);
  const x = card.querySelector('#pkivX');
  if (x) x.onclick = function () { Audio2.click(); MP.answerPkInvite(false, false); };
  card.querySelectorAll('[data-pk]').forEach(function (b) {
    b.onclick = function () {
      Audio2.click();
      MP.answerPkInvite(b.dataset.pk === '1', false);
    };
  });
};
MP.answerPkInvite = function (ok, expired) {
  const m = MP.pkInvite.current;
  if (!m) return;
  if (MP.pkInviteTimer) { clearInterval(MP.pkInviteTimer); MP.pkInviteTimer = 0; }
  const card = document.querySelector('.pk-invite-card');
  if (card) card.remove();
  MP.pkInvite.done();
  const isArena = m.kind === 'arena';
  Net.send(isArena
    ? { t: 'arenaAnswer', fromPid: m.fromPid, ok: !!ok }
    : { t: 'pkAnswer', fromPid: m.fromPid, ok: !!ok });
  if (ok) {
    /* 接受后服务端会作废其他待处理邀请，本地队列也逐条拒绝，避免结束后补弹 */
    while (MP.pkInvite.queue.length) {
      const it = MP.pkInvite.queue.shift();
      Net.send(it.m.kind === 'arena'
        ? { t: 'arenaAnswer', fromPid: it.m.fromPid, ok: false }
        : { t: 'pkAnswer', fromPid: it.m.fromPid, ok: false });
    }
  }
  if (expired) toast(isArena ? '竞技场挑战已超时 · 自动拒绝' : '队伍 PK 邀请已超时 · 自动拒绝', '#c8b89a');
  setTimeout(function () { MP.pumpPkQueue(); }, 140);
};
MP.pumpPkQueue = function (force) {
  if (MP.pkInviteTimer || MP.pkInvite.current) return;
  if (!force && typeof TBB !== 'undefined' && TBB.active) {
    MP.pkBadge(MP.pkInvite.count() > 0);
    return;
  }
  const m = MP.pkInvite.next();
  if (!m) { MP.pkBadge(false); return; }
  MP.pkBadge(false);
  MP.showPkInvite(m);
};
MP.enqueuePkAsk = function (m) {
  if (!m || !m.fromPid) return;
  /* p80：已在团队战/竞技场战斗中，自动拒绝迟到的队伍 PK 邀请，避免弹窗盖住战斗界面 */
  if (MP.pkBusy) {
    Net.send({ t: 'pkAnswer', fromPid: m.fromPid, ok: false });
    toast('团队战中，已自动拒绝队伍 PK 邀请', '#ffb08a');
    return;
  }
  if (MP.pkInvite.isAi(m) && typeof S !== 'undefined' && S.aiInviteOff) {
    Net.send({ t: 'pkAnswer', fromPid: m.fromPid, ok: false });
    return;
  }
  if (!MP.pkInvite.add(m)) return;
  if (typeof TBB !== 'undefined' && TBB.active) {
    MP.pkBadge(true);
    toast('战斗中的队伍 PK 邀请已暂存 · 结束后逐条处理（' + MP.pkInvite.count() + ' 条）', '#ffd88a');
    return;
  }
  MP.pumpPkQueue();
};
MP.setAiInviteOff = function (off) {
  if (typeof S !== 'undefined') { S.aiInviteOff = !!off; if (typeof save === 'function') save(); }
  if (!off) return;
  const keep = [];
  MP.pkInvite.queue.forEach(function (it) {
    if (MP.pkInvite.isAi(it.m)) {
      Net.send(it.m.kind === 'arena'
        ? { t: 'arenaAnswer', fromPid: it.m.fromPid, ok: false }
        : { t: 'pkAnswer', fromPid: it.m.fromPid, ok: false });
    } else keep.push(it);
  });
  MP.pkInvite.queue = keep;
  if (MP.pkInvite.current && MP.pkInvite.isAi(MP.pkInvite.current)) MP.answerPkInvite(false, false);
  MP.pkBadge(MP.pkInvite.count() > 0);
};
MP.showPkAsk = MP.enqueuePkAsk;
/* p102：竞技场挑战（真人 / AI）与队伍邀请共用同一队列与卡片交互 */
MP.enqueueArenaAsk = function (m) {
  if (!m || !m.fromPid) return;
  m.kind = 'arena';
  if (MP.pkBusy) {
    Net.send({ t: 'arenaAnswer', fromPid: m.fromPid, ok: false });
    return;
  }
  if (MP.pkInvite.isAi(m) && typeof S !== 'undefined' && S.aiInviteOff) {
    Net.send({ t: 'arenaAnswer', fromPid: m.fromPid, ok: false });
    return;
  }
  if (!MP.pkInvite.add(m)) return;
  if (typeof TBB !== 'undefined' && TBB.active) {
    MP.pkBadge(true);
    toast('战斗中的竞技场挑战已暂存 · 结束后逐条处理（' + MP.pkInvite.count() + ' 条）', '#ffd88a');
    return;
  }
  MP.pumpPkQueue();
};
Net.on('pkAsk', function (m) {
  if (!m || !m.fromPid) return;
  MP.enqueuePkAsk(m);
});
Net.on('pkStart', function (m) {
  if (!m) return;
  MP.pkBusy = true;
  /* p80/p90：开战即清掉迟到的 PK 邀请卡与队列，避免遮挡同屏战斗 */
  MP.clearPkPending();
  if (m.teamBattle) {
    toast('同屏团队战开始 · ' + ((m.teams && m.teams[0] && m.teams[0].name) || '我方') + ' ' + ((m.teamSizes && m.teamSizes[0]) || '?') + ' 人 vs ' +
      ((m.teams && m.teams[1] && m.teams[1].name) || '对手') + ' ' + ((m.teamSizes && m.teamSizes[1]) || '?') + ' 人', '#ffd88a');
    return;
  }
  toast('队伍 PK 开始 · ' + ((m.teams && m.teams[0] && m.teams[0].name) || '我方') + ' vs ' + ((m.teams && m.teams[1] && m.teams[1].name) || '对手'), '#ffd88a');
});
Net.on('pkRound', function (m) {
  if (!m) return;
  if (m.fighters && m.fighters.length === 2) {
    toast('KOF 第 ' + (m.round || 1) + ' 场 · ' + m.fighters[0].name + ' vs ' + m.fighters[1].name, '#ffe0a0');
  } else if (m.waiting) {
    const next = (m.next && m.next.filter(Boolean).join(' / ')) || '';
    toast('本场结束 · 比分 ' + ((m.scores || [0, 0]).join(' : ')) + (next ? ' · 下一场 ' + next : ''), '#c8b89a');
  }
});
Net.on('pkEnd', function (m) {
  MP.pkBusy = false;
  if (MP.peers) for (const id in MP.peers) MP.peers[id].pkBusy = false;
  if (!m) return;
  if (m.teamBattle) {
    if (m.winner) toast('同屏团队战结束 · ' + (m.winner.name || '胜方') + ' 获胜', '#ffd88a');
    else toast('同屏团队战结束 · ' + (m.reason || '平局'), '#c8b89a');
    return;
  }
  if (m.winner) toast('队伍 PK 结束 · ' + m.winner.name + ' 获胜 · 比分 ' + ((m.scores || [0, 0]).join(' : ')), '#ffd88a');
  else toast('队伍 PK 结束 · ' + (m.reason || '平局'), '#c8b89a');
});
/* p80：同屏团队战状态/结束即同步 pkBusy，避免战斗面板关闭后队伍仍被锁 */
Net.on('tbState', function (m) {
  if (!m || !m.teamBattle) return;
  MP.pkBusy = true;
  MP.clearPkPending();
  if (MP.peers) for (const id in MP.peers) MP.peers[id].pkBusy = true;
});
Net.on('tbEnd', function (m) {
  if (!m || !m.teamBattle) return;
  MP.pkBusy = false;
  if (MP.peers) for (const id in MP.peers) MP.peers[id].pkBusy = false;
  if (MP.clearArenaPending) MP.clearArenaPending();
});
/* p34：排行榜弹层（真人 / AI 分榜，每页 20，自己的排名置顶） */
MP.openRank = function (board) {
  MP.rank.open = true;
  MP.rank.board = board === 'ai' ? 'ai' : 'real';
  MP.rank.page = 1;
  MP.rank.sort = 'power';
  MP.rank.data = null;
  MP.renderRank();
  Net.send({ t: 'rankGet', board: MP.rank.board, page: 1, sort: MP.rank.sort });
  // p44：3 秒内没拿到榜单就自动重发一次，避免弱网或首包丢失导致「排行榜一直加载中」
  clearTimeout(MP.rank.retry);
  MP.rank.retry = setTimeout(function () {
    if (MP.rank.open && !MP.rank.data) {
      Net.send({ t: 'rankGet', board: MP.rank.board, page: 1, sort: MP.rank.sort });
    }
  }, 3000);
};
MP.closeRank = function () {
  MP.rank.open = false;
  const n = document.querySelector('.rank-mask');
  if (n) n.remove();
};
MP.rankGear = function (list) {
  const arr = (list || []).slice(0, 6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    const g = arr[i];
    if (!g || !g.name || g.name === '—') { out += '<i class="rk-g dim">—</i>'; continue; }
    const col = (typeof RARITY !== 'undefined' && RARITY[g.rarity] && RARITY[g.rarity].color) || '#e8d8bd';
    out += '<i class="rk-g" style="color:' + col + ';border-color:' + col + '55">' + MP.escName(g.name) + '</i>';
  }
  return out;
};
MP.rankRow = function (r, me) {
  const unranked = !!r.unranked;
  return '<div class="rank-row' + (me ? ' me' : '') + '">' +
    '<b class="rk-no">' + (unranked ? '—' : (r.rank || '-')) + '</b>' +
    '<div class="rk-mid"><div class="rk-name">' + MP.escName(r.name || '无名') +
      (unranked ? '<em class="rk-unranked">未上榜 · 共 ' + (r.total || 0) + ' 人</em>' : '') +
      '<em>Lv.' + (r.level || 1) + ' · 最高 ' + (r.maxFloor || 1) + ' 层</em>' +
      '<em class="rk-wins">竞技胜场 ' + (r.arenaWins || 0) + '</em></div>' +
      '<div class="rk-gear">' + MP.rankGear(r.gear) + '</div></div>' +
    '<div class="rk-pw"><span>战力</span><b>' + fmt(r.power || 0) + '</b></div></div>';
};
MP.renderRank = function () {
  const old = document.querySelector('.rank-mask');
  if (old) old.remove();
  const d = MP.rank.data;
  const board = MP.rank.board;
  const rows = d && d.board === board && Array.isArray(d.rows) ? d.rows : [];
  const pages = d ? d.pages : 1;
  const page = d ? d.page : 1;
  const me = d && d.me ? d.me : null;
  const mask = el('div', 'modal-mask rank-mask');
  mask.innerHTML =
    '<div class="panel modal rank-panel">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="rank-head"><b>全 服 排 行 榜</b><span class="rk-tip">服务端按账号档案重算 · 缓存 60 秒</span>' +
        '<button class="rk-close" id="rkClose">×</button></div>' +
      '<div class="rank-tabs">' +
        '<button data-b="real" class="' + (board === 'real' ? 'on' : '') + '">真 人 榜</button>' +
        '<button data-b="ai" class="' + (board === 'ai' ? 'on' : '') + '">AI 榜</button>' +
      '</div>' +
      (board === 'real'
        ? '<div class="rank-sort"><span>排序</span>' +
          '<button data-s="power" class="' + (MP.rank.sort !== 'wins' ? 'on' : '') + '">按战力</button>' +
          '<button data-s="wins" class="' + (MP.rank.sort === 'wins' ? 'on' : '') + '">按竞技胜场</button></div>'
        : '') +
      (board === 'real' && me ? '<div class="rank-my">' + MP.rankRow(me, true) + '</div>' : '') +
      '<div class="rank-list">' + (rows.length ? rows.map(function (r) { return MP.rankRow(r, false); }).join('')
        : '<div class="rank-empty">' + (d ? '暂无上榜玩家' : '加载中…') + '</div>') + '</div>' +
      '<div class="rank-pager">' +
        '<button class="btn sm ghost" id="rkPrev"' + (page <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<span>第 ' + page + ' / ' + pages + ' 页 · 共 ' + (d ? d.total : 0) + ' 人</span>' +
        '<button class="btn sm ghost" id="rkNext"' + (page >= pages ? ' disabled' : '') + '>下一页</button>' +
      '</div>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  mask.onclick = function (e) { if (e.target === mask) MP.closeRank(); };
  mask.querySelector('#rkClose').onclick = function () { Audio2.click(); MP.closeRank(); };
  mask.querySelectorAll('[data-b]').forEach(function (b) {
    b.onclick = function () {
      const bd = b.dataset.b;
      if (bd === MP.rank.board) return;
      Audio2.click();
      MP.rank.board = bd;
      MP.rank.page = 1;
      MP.rank.data = null;
      MP.renderRank();
      Net.send({ t: 'rankGet', board: bd, page: 1, sort: MP.rank.sort });
    };
  });
  mask.querySelectorAll('[data-s]').forEach(function (b) {
    b.onclick = function () {
      const s = b.dataset.s === 'wins' ? 'wins' : 'power';
      if (s === MP.rank.sort) return;
      Audio2.click();
      MP.rank.sort = s;
      MP.rank.page = 1;
      MP.rank.data = null;
      MP.renderRank();
      Net.send({ t: 'rankGet', board: 'real', page: 1, sort: s });
    };
  });
  mask.querySelector('#rkPrev').onclick = function () {
    if (page <= 1) return;
    Audio2.click();
    Net.send({ t: 'rankGet', board: board, page: page - 1, sort: MP.rank.sort });
  };
  mask.querySelector('#rkNext').onclick = function () {
    if (page >= pages) return;
    Audio2.click();
    Net.send({ t: 'rankGet', board: board, page: page + 1, sort: MP.rank.sort });
  };
};
MP.renderQueueBar = function () {  const node = document.querySelector('#mpQueued');
  if (!node) return;
  if (!MP.queued) { node.style.display = 'none'; node.innerHTML = ''; return; }
  const q = MP.queued;
  node.style.display = 'flex';
  node.innerHTML = '<span class="mp-qtxt">第 ' + q.floor + ' 层已满 · 正在排队 <b>第 ' + q.pos + ' 位</b>（共 ' + (q.total || q.pos) + ' 人）</span>' +
    '<button class="btn sm ghost mp-qcancel">取 消 排 队</button>';
};
/* p63：取消排队必须立即关面板并释放票据，不能等服务端回执才动 UI；
   票据释放失败时自动重发，配合 90 秒本地超时兜底 */
MP.cancelQueueLocal = function (auto) {
  const had = !!MP.queued;
  MP.queued = null;
  if (MP.queueTimer) { clearTimeout(MP.queueTimer); MP.queueTimer = 0; }
  const node = document.querySelector('#mpQueued');
  if (node) { node.style.display = 'none'; node.innerHTML = ''; }
  if (MP.inLobby && MP.mode === 'hall') MP.renderHall();
  else MP.updateHallCounts();
  if (!had) return;
  if (!auto) toast('已取消排队', '#c8b89a');
  MP.queueCancelTries = 0;
  if (MP.queueCancelTimer) clearInterval(MP.queueCancelTimer);
  const send = function () { Net.send({ t: 'leaveQueue' }); };
  send();
  MP.queueCancelTimer = setInterval(function () {
    MP.queueCancelTries = (MP.queueCancelTries || 0) + 1;
    if (MP.queueCancelTries > 3) { clearInterval(MP.queueCancelTimer); MP.queueCancelTimer = 0; return; }
    send();
  }, 1200);
};
MP.updateHallCounts = function () {
  const h = MP.hall;
  if (!h) return;
  const cap = h.cap || 30;
  /* p107：在线/候场口径含 AI，数字后明确标注 AI 数量，真实连接数仍保留在 real/realHall */
  const ai = h.ai || null;
  const aiTotal = ai ? Math.max(0, Number(ai.total) || 0) : 0;
  const aiHall = ai ? Math.max(0, Number(ai.arena) || 0) : 0;
  const aiTag = function (n) { return ai ? '<em class="mp-hs-ai">含 AI ' + n + '</em>' : ''; };
  const totalTxt = h.total != null ? String(h.total) : '--';
  const hallTxt = h.hall != null ? String(h.hall) : '--';
  const total = document.querySelector('#mpTotal');
  if (total) {
    total.textContent = totalTxt;
    const box = document.querySelector('#mpTotalBox');
    if (box && ai) box.title = '在线（含 AI ' + aiTotal + '）';
  }
  const total2 = document.querySelector('#mpHallTotal');
  if (total2) total2.innerHTML = totalTxt + aiTag(aiTotal);
  const hc = document.querySelector('#mpHall');
  if (hc) hc.innerHTML = hallTxt + aiTag(aiHall);
  const cp = document.querySelector('#mpCap');
  if (cp) cp.textContent = cap + ' 人';
  const cc = document.querySelector('#mpClickCount');
  if (cc) cc.textContent = MP.modeCount('click') + ' 人在线';
  const tc = document.querySelector('#mpTurnCount');
  if (tc) tc.textContent = MP.modeCount('turn') + ' 人在线';
  const md = (h.modes && h.modes[MP.combatMode]) || { floors: h.floors || {}, queues: h.queues || {} };
  const pop = document.querySelector('#mpHallPop');
  if (pop) {
    const f = MP.floor || 1;
    const n = (md.floors && md.floors[f]) || 0;
    const diff = MP.diff || { hp: 1.08, atk: 1.05 };
    pop.innerHTML = '本层 <b>' + n + ' / ' + cap + '</b> 人（含 AI） · 怪物生命 <b>+' + Math.round((diff.hp - 1) * 100) + '%</b> · 攻击 <b>+' + Math.round((diff.atk - 1) * 100) + '%</b>';
  }
  if (typeof Social !== 'undefined' && Social.updateBadge) Social.updateBadge();
  document.querySelectorAll('.mp-floor').forEach(function (b) {
    const f = parseInt(b.dataset.floor, 10);
    const c = (md.floors && md.floors[f]) || 0;
    const q = (md.queues && md.queues[f]) || 0;
    const cnt = b.querySelector('.cnt');
    if (cnt) cnt.textContent = c + '/' + cap;
    b.classList.toggle('full', c >= cap);
    b.classList.toggle('cur', f === MP.floor);
    let qq = b.querySelector('.qq');
    if (q) {
      if (!qq) { qq = document.createElement('em'); qq.className = 'qq'; b.appendChild(qq); }
      qq.textContent = '排队 ' + q;
    } else if (qq) qq.remove();
  });
  MP.renderQueueBar();
};
/* p46：单人存档里的洞窟钥匙包，随进层同步给服务端做开洞校验 */
MP.keyBag = function () {
  const out = {};
  for (let i = 1; i <= 6; i++) out[i] = countKey(i);
  return out;
};
MP.sendEnterFloor = function (floor, mode, hp) {
  mode = mode === 'turn' ? 'turn' : (mode === 'arena' ? 'arena' : (mode === 'click' ? 'click' : MP.combatMode));
  const msg = {
    t: 'enterFloor', floor: floor, mode: mode,
    modeSwitch: mode !== 'arena' && (MP.serverMode || mode) !== 'arena' && mode !== (MP.serverMode || mode),
    stats: MP.stats(), build: MP.build(), keys: MP.keyBag(),
    level: MP.level || 1, exp: MP.exp || 0, maxFloor: S.maxFloor || 1, hero: MP.hero, name: MP.name, card: MP.cardInfo()
  };
  /* p55：仅刷新重连时带上刷新前的残血；服务端取更低值，正常进层不带 hp */
  if (Number(hp) > 1) msg.hp = Math.round(Number(hp));
  Net.send(msg);
};
MP.enterFloor = function (floor, mode) {
  floor = clamp(Math.round(floor) || 1, 1, 99);
  mode = mode === 'turn' ? 'turn' : (mode === 'arena' ? 'arena' : (mode === 'click' ? 'click' : MP.combatMode));
  MP.away = false;
  /* p61.1：模式切换尚未完成时先记下目标楼层，避免 enterFloor 与 switchMode 抢跑 */
  if (MP.modeSwitch && Date.now() < MP.modeSwitch.until) {
    MP.queuedFloor = { floor: floor, mode: MP.modeSwitch.mode };
    toast('正在切换模式 · 完成后自动进入第 ' + floor + ' 层', '#ffe0a0');
    return;
  }
  if (MP.active && MP.floor === floor && MP.combatMode === mode) { toast('你已在本层', '#c8b89a'); return; }
  MP.pendingFloor = floor;
  MP.queued = null;
  if (mode !== 'arena' && mode !== MP.combatMode && !MP.active) { MP.combatMode = mode; MP.saveIdentity(); }
  if (Net.connected && MP.helloDone) {
    MP.sendEnterFloor(floor, mode);
    toast('正在进入第 ' + floor + ' 层 · ' + MP.modeLabel(mode) + '…', '#ffe0a0');
  } else {
    MP.queueAction(function () { MP.sendEnterFloor(floor, mode); });
    toast('正在连接联机服务…', '#ffe0a0');
  }
};
/* p67：竞技场入口直接落到共享地图，不再先弹玩家列表 */
MP.enterArenaMap = function () {
  MP.away = false;
  if (MP.active && MP.arenaMap) { toast('你已在竞技场', '#c8b89a'); return; }
  if (Net.connected && MP.helloDone) {
    MP.enterFloor(1, 'arena');
    return;
  }
  MP.queueAction(function () { MP.sendEnterFloor(1, 'arena'); });
  toast('正在连接联机服务 · 进入竞技场…', '#ffe0a0');
};
MP.openFloorSwitch = function () {
  if (MP.arenaMap) { toast('竞技场为共享地图 · 回大厅后可选择其他楼层', '#e0aa54'); return; }
  if (MP.mode !== 'hall') return;
  const old = document.querySelector('.mp-switch');
  if (old) old.remove();
  const wrap = el('div', 'mp-switch show');
  wrap.innerHTML = '<div class="mp-switch-card">' +
    '<div class="mp-switch-head"><b>切 换 楼 层</b><span>当前第 ' + (MP.floor || '?') + ' 层 · ' + MP.modeLabel(MP.serverMode || MP.combatMode) + '</span></div>' +
    '<div class="mp-floors mp-floors-switch">' + MP.floorsHTML(MP.serverMode || MP.combatMode) + '</div>' +
    '<div class="mp-switch-foot"><button class="btn ghost" id="mpSwitchClose">返 回 本 层</button></div>' +
    '</div>';
  document.getElementById('ui').appendChild(wrap);
  wrap.addEventListener('click', function (e) {
    if (e.target === wrap) { wrap.remove(); return; }
    if (e.target.closest('#mpSwitchClose')) { wrap.remove(); return; }
    const b = e.target.closest('.mp-floor');
    if (!b) return;
    const f = parseInt(b.dataset.floor, 10);
    MP.enterFloor(f, b.dataset.mode || MP.serverMode || MP.combatMode);
    wrap.remove();
  });
  MP.updateHallCounts();
};

MP.renderLobbyStatus = function (s) {
  const node = document.querySelector('#mpState');
  if (!node) return;
  const map = { idle: ['未连接', '#e0aa54'], connecting: ['连接中…', '#e0aa54'], online: ['已连接', '#7fe0b0'], offline: ['连接断开 · 重试中', '#f0463a'] };
  const it = map[s.status] || map.idle;
  node.textContent = it[0];
  node.style.color = it[1];
  node.style.borderColor = hexA(it[1], 0.4);
};

/* 房间制兼容界面（LEGACY_ROOMS=1 时由服务端下发 legacy） */
MP.renderLegacyLobby = function () {
  /* p69：房间制同样先校验单人身份 */
  if (typeof S === 'undefined' || !S.started || !S.name) { MP.renderNeedSolo(); return; }
  MP.inLobby = true;
  Screens.clearUI();
  const wrap = el('div', 'screen show mp-lobby');
  /* p69：房间制同样不再选身影/改昵称，身份只读沿用单人存档 */
  const lhd = HERO_DEF[MP.hero] || HERO_DEF.sheng;
  const lidHTML =
    '<div class="mp-row"><span class="mp-label">你的身份</span>' +
      '<span class="mp-idname">' + MP.escName(MP.name) + '</span>' +
      '<span class="mp-idhero" style="color:' + lhd.tone + '">' + lhd.name + ' · ' + lhd.title + '</span></div>';
  wrap.innerHTML =
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);opacity:.35"></div>' +
    '<div class="bgdimmer"></div>' +
    '<div class="mp-head">' +
      '<div class="mp-kicker">CO-OP · LEGACY ROOMS</div>' +
      '<div class="mp-title gold-text">联 机 · 房 间 制</div>' +
      '<div class="mp-lead">当前为 LEGACY_ROOMS 兼容模式，使用 4 位房间码邀请队友。</div>' +
    '</div>' +
    '<div class="mp-mode-wrap">' + MP.modeHTML() + '</div>' +
    '<div class="panel mp-card">' +
      '<div class="corner tl"></div><div class="corner tr"></div><div class="corner bl"></div><div class="corner br"></div>' +
      '<div class="mp-row"><span class="mp-label">房间状态</span><span class="mp-state" id="mpState"></span></div>' +
      lidHTML +
      '<div class="mp-btns">' +
        '<button class="btn gold" id="mpCreate"><span>创 建 房 间</span><span class="sub">生成 4 位房间码</span></button>' +
      '</div>' +
      '<div class="mp-divider"><span>或加入好友的房间</span></div>' +
      '<div class="mp-join">' +
        '<input id="mpCode" class="mp-code-in" maxlength="4" placeholder="房间码" autocomplete="off">' +
        '<button class="btn" id="mpJoin">加 入</button>' +
      '</div>' +
      '<div class="mp-hint">联机层从房主当前层开始；个人最高层只增不减。洞窟、剧情、层主与最终 BOSS 仍为单机内容。</div>' +
    '</div>' +
    '<div class="mp-back"><button class="btn ghost" id="mpBack">返 回</button></div>';
  Screens.show(wrap);
  MP.renderLobbyStatus({ status: Net.status });
  MP.bindModeUI(wrap);
  MP.updateModeUI();
  wrap.querySelector('#mpCreate').onclick = function () {
    Audio2.click();
    MP.queueAction(function () {
      Net.send({ t: 'create', floor: Math.min(99, S.floor || 1), stats: MP.stats(), build: MP.build(), level: MP.level || 1, exp: MP.exp || 0, maxFloor: S.maxFloor || 1, hero: MP.hero, name: MP.name });
    });
  };
  wrap.querySelector('#mpJoin').onclick = function () {
    Audio2.click();
    var code = (wrap.querySelector('#mpCode').value || '').trim().toUpperCase();
    if (code.length !== 4) { toast('请输入 4 位房间码'); return; }
    MP.queueAction(function () {
      Net.send({ t: 'join', code: code, stats: MP.stats(), build: MP.build(), level: MP.level || 1, exp: MP.exp || 0, maxFloor: S.maxFloor || 1, hero: MP.hero, name: MP.name });
    });
  };
  wrap.querySelector('#mpBack').onclick = function () {
    Audio2.click();
    MP.inLobby = false;
    if (!MP.active) Net.keep = false;
    Screens.home();
  };
};

/* ---------- 房间 ---------- */
MP.renderRoom = function () {
  if (!MP.room) return;
  MP.inLobby = true;
  Screens.clearUI();
  const room = MP.room;
  const isHost = room.hostPid === MP.pid;
  const slots = [];
  for (let i = 0; i < 2; i++) {
    const p = room.players[i];
    if (p) {
      const hd = heroDef(p.hero);
      slots.push('<div class="mp-slot filled">' +
        '<div class="mp-ava" style="border-color:' + hexA(hd.tone, 0.6) + ';color:' + hd.tone + '">' + hd.name + '</div>' +
        '<div class="mp-slot-info"><div class="mp-slot-name">' + MP.escName(p.name) + (p.host ? '<i class="mp-crown">房主</i>' : '') + '</div>' +
        '<div class="mp-slot-sub">' + hd.title + '</div>' +
        '<div class="mp-hp"><i style="width:' + clamp(p.hp / Math.max(1, p.hpMax) * 100, 0, 100) + '%"></i></div>' +
        '<div class="mp-slot-sub">生命 ' + fmt(p.hp) + ' / ' + fmt(p.hpMax) + '</div></div>' +
        (isHost && p.pid !== MP.pid ? '<button class="btn sm ghost mp-kick" data-kick="' + p.pid + '">踢出</button>' : '') +
        (p.pid === MP.pid ? '<div class="mp-you">你</div>' : '') +
        '</div>');
    } else {
      slots.push('<div class="mp-slot empty"><div class="mp-ava">?</div><div class="mp-slot-info"><div class="mp-slot-name">等待队友…</div><div class="mp-slot-sub">把房间码发给朋友</div></div></div>');
    }
  }
  const wrap = el('div', 'screen show mp-room');
  wrap.innerHTML =
    '<div class="bgimg" style="background-image:url(art/home_bg.jpg);opacity:.3"></div>' +
    '<div class="bgdimmer"></div>' +
    '<div class="mp-room-head">' +
      '<div class="mp-kicker">ROOM · 双人同层</div>' +
      '<div class="mp-code-big" id="mpCodeBig">' + room.code + '</div>' +
      '<div class="mp-room-sub">第 ' + room.floor + ' 层 · ' + themeName(room.floor) + ' · 房间码 4 位</div>' +
    '</div>' +
    '<div class="mp-slots">' + slots.join('') + '</div>' +
    '<div class="mp-room-foot">' +
      (isHost
        ? '<button class="btn gold wide" id="mpStart"' + (room.players.length < 2 ? ' disabled' : '') + '><span>开 始 探 索</span><span class="sub">' + (room.players.length < 2 ? '等待队友加入' : '两人进入第 ' + room.floor + ' 层') + '</span></button>'
        : '<div class="mp-wait">等待房主开始…</div>') +
      '<div class="mp-room-state" id="mpRoomState">' + (room.state === 'playing' ? '正在进入楼层…' : '两人都就位后由房主开始') + '</div>' +
      '<button class="btn ghost" id="mpLeaveRoom">离 开 房 间</button>' +
    '</div>';
  Screens.show(wrap);
  const kick = wrap.querySelector('[data-kick]');
  if (kick) kick.onclick = function () {
    Audio2.click();
    Net.send({ t: 'kick', pid: kick.dataset.kick });
  };
  const start = wrap.querySelector('#mpStart');
  if (start) start.onclick = function () {
    if (start.disabled) return;
    Audio2.click();
    Net.send({ t: 'start', floor: Math.min(99, S.floor || 1) });
    const st = wrap.querySelector('#mpRoomState');
    if (st) st.textContent = '正在生成同一层布局…';
  };
  wrap.querySelector('#mpLeaveRoom').onclick = function () {
    Audio2.click();
    MP.leave();
  };
  MP.copyCode();
};
MP.copyCode = function () {
  const node = document.querySelector('#mpCodeBig');
  if (!node || node._bound) return;
  node._bound = true;
  node.style.cursor = 'pointer';
  node.title = '点击复制房间码';
  node.onclick = function () {
    const code = MP.room ? MP.room.code : '';
    try { navigator.clipboard.writeText(code); toast('房间码已复制：' + code, '#ffe0a0'); }
    catch (e) { toast('房间码：' + code, '#ffe0a0'); }
  };
};

/* ---------- 进入楼层 ---------- */
MP.gone = function (e) {
  if (!e) return true;
  if (e.kind === 'monster') return MP.dead.has(e.id);
  /* p76：草丛中的物件未显形前不渲染、不可交互 */
  if (MP.home && e.hidden) return true;
  /* p70：家园机关常显；宝箱按服务端下发的 taken 隐藏 */
  if (e.kind === 'homeTrap') return false;
  if (e.kind === 'homeReward') return MP.taken.has(e.id);
  if (e.kind === 'mpdrop') return MP.taken.has(e.id) || !MP.dropEnts.has(e.id);
  if (e.kind === 'spawn' || e.kind === 'stair_up' || e.kind === 'stair_down') return false;
  // p65：囚笼石门在联机层同样始终显示，队长靠近后带全队进入
  if (e.kind === 'caveGate' || e.kind === 'instDoor') return false;
  if (e.kind === 'door' || e.kind === 'warden' || e.kind === 'npc' || e.kind === 'storyNpc') return true;
  return MP.taken.has(e.id);
};
MP.buildFD = function (layout) {
  const cols = layout.cols, rows = layout.rows;
  const cells = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) {
    const row = (layout.tiles[y] || '').padEnd(cols, '#');
    for (let x = 0; x < cols; x++) {
      const ch = row[x];
      let c = CELL.WALL;
      if (ch === '.' || ch === 'g' || ch === ' ' || ch === '_') c = CELL.FLOOR;
      else if (ch === '~') c = CELL.WATER;
      else if (ch === 'L') c = CELL.LOCK;
      else if (ch === '^' || ch === 'v') c = CELL.FLOOR;
      else if (ch >= '1' && ch <= '9') c = CELL.DOOR;
      cells[y * cols + x] = c;
    }
  }
  const entities = (layout.entities || []).map(function (e, idx) {
    const o = Object.assign({}, e);
    // uid 必须是数字（渲染层会用它做抖动种子）；协议里的唯一标识仍是 id
    o.uid = idx + 1;
    if (e.kind === 'monster' && e.mon) o.mon = Object.assign({}, e.mon, { theme: layout.theme });
    return o;
  });
  return {
    key: 'mp', floor: layout.floor, cols, rows, cells, entities, doors: {},
    stairUp: layout.stairUp, stairDown: layout.stairDown, locks: [],
    name: layout.name || ('第 ' + layout.floor + ' 层'),
    wallMat: layout.wallMat || 'stone',
    groundMat: layout.groundMat != null ? layout.groundMat : 3,
    groundVar: layout.groundVar || 1,
    theme: layout.theme != null ? layout.theme : themeOf(layout.floor),
    // p46：联机洞窟沿用单机洞窟的传送门/出口表现
    cave: !!layout.cave, caveKey: layout.caveKey || 0, caveLevel: layout.floor,
    portal: layout.portal || null, spawn: layout.spawn || null,
    isDungeon: !!layout.cave, mp: true, layoutHash: layout.layoutHash,
    arena: !!layout.arena,
    /* p70：家园场景标记（地图绘制沿用同一套渲染） */
    home: !!layout.home, homeOwner: layout.ownerName || '',
    // p65：联机囚笼副本沿用单机标题与石门表现
    instIdx: layout.instIdx != null ? layout.instIdx : null
  };
};

/* p49 hotfix：进层/重连时先清掉本地倒地残留，服务端快照随后会再次校正 */
MP.resetDownUi = function () {
  MapScreen.mpDown = false;
  MP.showDownBanner(false);
  if (S.hp <= 0) S.hp = Math.max(1, Math.round(playerStats().hpMax * 0.5));
  if (typeof updateHUD === 'function') updateHUD();
};
MP.onLayout = function (m) {
  /* p57：已点「返回主页」时，迟到的楼层下发不得把玩家重新拉进游戏 */
  if (MP.away) return;
  const layout = m.layout;
  if (!layout) return;
  // 同一层重复下发（如属性同步后的重发）不重建地图，避免已击杀/已拾取状态回滚
  const same = MP.active && MP.layout && MP.layout.layoutHash === layout.layoutHash && MapScreen.running;
  if (same) { MP.selfPos = m.you || MP.selfPos; MP.arenaMap = !!layout.arena; if (!layout.home) MP.home = null; else if (m.home) MP.home = m.home; MP.attachHud(); MP.resetDownUi(); if (MP.home && typeof Homestead !== 'undefined') Homestead.visitHud(); return; }
  MP.resetDownUi();
  const wasActive = MP.active;
  if (!wasActive) {
    // 记录单机现场，离开房间时原样恢复（联机坐标不写进单机存档）
    MP.soloPos = { px: S.px, py: S.py, floor: S.floor, hp: S.hp, inDungeon: S.inDungeon };
  }
  MP.layout = layout;
  MP.cave = !!layout.cave;
  MP.floor = layout.floor;
  MP.serverMode = m.mode || (layout.diff && layout.diff.mode) || MP.serverMode || MP.combatMode;
  MP.arenaMap = (m.mode || '') === 'arena' || !!layout.arena;
  const hi = m.home || {};
  const lh = (layout.home && typeof layout.home === 'object') ? layout.home : {};
  MP.home = layout.home ? {
    visitId: hi.visitId || lh.visitId || '',
    ownerPid: hi.ownerPid || lh.ownerPid || '',
    ownerName: hi.ownerName || lh.ownerName || '',
    name: hi.name || lh.name || '家园',
    preview: !!(hi.preview || lh.preview),
    themeId: hi.themeId || layout.homeTheme || 'bamboo'
  } : null;
  if (m.mode && m.mode !== 'arena' && !layout.home) MP.combatMode = m.mode;
  /* p70：断线重连时 layout 带回访客进度，客户端恢复 HUD / 结算所需状态 */
  if (MP.home && typeof Homestead !== 'undefined') {
    Homestead.visit = {
      visitId: MP.home.visitId, homePid: MP.home.ownerPid, preview: MP.home.preview,
      progress: (m.home && m.home.progress) || null
    };
  }
  MP.pendingFloor = 0;
  MP.queued = null;
  MP.selfPos = m.you || MP.selfPos;
  MP.dead = new Set(m.dead || []); MP.taken = new Set(m.taken || []); MP.monHP = {};
  MP.peers = {}; MP.dropEnts = new Map(); MP.fx = []; MP.homeFx = [];
  for (const e of layout.entities) {
    if (e.kind === 'monster') MP.monHP[e.id] = { id: e.id, hp: e.mon.hp, maxHp: e.mon.maxHp, dead: false, x: e.x, y: e.y };
  }
  MP.inLobby = false;
  MP.active = true;
  MP.resuming = false;
  MapScreen.auto = false;
  MP.saveSession();
  if (MP.mode === 'legacy' && MP.code) MP.room = MP.room || { code: MP.code };
  if (MP.mode === 'hall') MP.room = null;
  const doOpen = function () {
    Screens.clearUI();
    if (typeof Social !== 'undefined' && Social.unmountLobbyChat) Social.unmountLobbyChat();
    MapScreen.open({ silent: true });
    MP.attachHud();
    MP.syncDrops(m.drops || []);
    MP.sendStats(true);
    if (layout.home) {
      // p70：家园不切换玩家模式，战斗强制走回合制
      toast('进入 ' + ((layout.home.ownerName || '旅人') + ' 的家园') + ' · 击败全部怪物后可领取宝箱', '#ffe0a0');
      if (typeof Homestead !== 'undefined') {
        Homestead.visitHud();
        if (Homestead.visit) Homestead.updateHud();
      }
    } else if (layout.cave) {
      toast('进入洞窟 · ' + (layout.name || ('Lv.' + layout.floor)) + ' · 离开后洞窟重置', '#ffe0a0');
    } else if (MP.arenaMap) {
      toast('进入竞技场 · 共享擂台 · 点击玩家可挑战/组队/交易', '#ffe0a0');
    } else {
      toast('进入第 ' + layout.floor + ' 层 · ' + (layout.name || ''), '#ffe0a0');
    }
    /* p54 G4：新手引导 · 进层节点（家园有自己的访客引导，不再叠加进层气泡） */
    if (typeof Guide !== 'undefined' && !layout.home) Guide.node(layout.cave ? 'cave' : 'floor');
  };
  const fade = document.getElementById('fade');
  if (wasActive && fade) {
    fade.classList.add('on');
    setTimeout(function () { doOpen(); fade.classList.remove('on'); }, 320);
  } else {
    doOpen();
  }
};
/* p30：人数变化后同步新难度与怪物血量上限（服务端权威），保证血条上限即时刷新 */
MP.onFloorDiff = function (m) {
  if (!m || !m.diff) return;
  MP.diff = m.diff;
  MP.floorCount = m.diff.players || MP.floorCount;
  if (MP.layout) MP.layout.diff = m.diff;
  const map = {};
  (m.mons || []).forEach(function (x) { map[x.id] = x; });
  (MapScreen.entities || []).forEach(function (ent) {
    if (ent.kind !== 'monster') return;
    const s = map[ent.id];
    if (!s) return;
    if (ent.mon) {
      ent.mon.hp = s.hp;
      ent.mon.maxHp = s.maxHp;
      ent.mon.hpMax = s.maxHp;
      if (ent.mon.stats) {
        if (s.atkMin) ent.mon.stats.atkMin = s.atkMin;
        if (s.atkMax) ent.mon.stats.atkMax = s.atkMax;
        if (s.defMin) ent.mon.stats.defMin = s.defMin;
        if (s.defMax) ent.mon.stats.defMax = s.defMax;
      }
    }
    const st = MP.monHP[ent.id];
    if (st) { st.hp = s.hp; st.maxHp = s.maxHp; }
    else MP.monHP[ent.id] = { id: ent.id, hp: s.hp, maxHp: s.maxHp, dead: false, x: ent.x, y: ent.y };
  });
  MP.updateHud();
};

/* ---------- 地面掉落袋（共享 / 30 秒队伍保护） ---------- */
MP.addDrop = function (d) {
  if (!d || !d.id) return;
  let ent = MP.dropEnts.get(d.id);
  if (!ent) {
    ent = {
      uid: 900000 + (MP.dropUid++), kind: 'mpdrop', id: d.id,
      x: d.x, y: d.y, team: d.team, protectUntil: d.protectUntil, items: d.items || []
    };
    MP.dropEnts.set(d.id, ent);
    if (MapScreen.entities && !MapScreen.entities.some(function (e) { return e.id === d.id; })) {
      MapScreen.entities.push(ent);
    }
  } else {
    ent.x = d.x; ent.y = d.y; ent.team = d.team;
    ent.protectUntil = d.protectUntil; ent.items = d.items || ent.items;
  }
};
MP.removeDrop = function (id) {
  if (!id) return;
  MP.dropEnts.delete(id);
  if (MapScreen.entities) {
    for (let i = MapScreen.entities.length - 1; i >= 0; i--) {
      if (MapScreen.entities[i].id === id && MapScreen.entities[i].kind === 'mpdrop') MapScreen.entities.splice(i, 1);
    }
  }
};
MP.syncDrops = function (list) {
  const seen = {};
  for (const d of list || []) { seen[d.id] = 1; MP.addDrop(d); }
  for (const id of Array.from(MP.dropEnts.keys())) {
    if (!seen[id]) MP.removeDrop(id);
  }
};
MP.teamKey = function () {
  if (MP.team && MP.team.id) return MP.team.id;
  return MP.pid ? ('solo:' + MP.pid) : '';
};
MP.dropMine = function (d) {
  return !d || !d.team || d.team === MP.teamKey() || !(d.protectUntil > Date.now());
};
MP.onSnap = function (s) {
  if (MP.away) return;
  MP.snap = s;
  MP.stairs = s.stairs;
  if (s.ts) MP.serverOffset = s.ts - Date.now();
  MP.diff = s.diff || MP.diff;
  if (s.diff && MP.layout) MP.layout.diff = s.diff;
  // p42：本层人数包含 AI，与实际看到的人头一致
  MP.floorCount = s.players.length;
  const prevHp = S.hp;
  const me = s.players.find(function (p) { return p.pid === MP.pid; });
  if (me) {
    MP.selfPos = { x: me.x, y: me.y };
    /* p76：家园路线回顾只记录服务端确认过的落点 */
    if (MP.home && typeof Homestead !== 'undefined' && Homestead.trackStep) Homestead.trackStep(me.x, me.y);
    if (me.down) S.hp = 0; else S.hp = Math.max(1, Math.round(me.hp));
    MP.rememberHp();
    MapScreen.mpDown = !!me.down;
    MP.pkBusy = !!me.pkBusy;
    // p49 hotfix：服务端已复活时同步清掉倒地横幅，避免刷新后残留
    if (!me.down && MP.downBanner) MP.showDownBanner(false);
  }
  /* p76：其它界面清理 #ui 后，家园 HUD / 迷雾需要在下一帧补回 */
  if (MP.home && typeof Homestead !== 'undefined' && !document.querySelector('.hs-hud')) Homestead.visitHud();
  /* p79：家园生命条与迷雾圆心都以服务端快照为准，落点更新时同步刷新 */
  if (MP.home && typeof Homestead !== 'undefined') {
    if (typeof Homestead.renderHp === 'function') Homestead.renderHp();
    if (typeof Homestead.updateFog === 'function') Homestead.updateFog();
  }
  for (const p of s.players) {
    if (MP.isSelf(p.pid)) continue;
    const key = MP.peerKey(p);
    let peer = MP.peers[key];
    if (!peer) {
      peer = MP.peers[key] = {
        pid: key, rx: (p.x + 0.5) * TILE, ry: (p.y + 0.5) * TILE,
        x: p.x, y: p.y, queue: [], moving: false, dir: p.dir || 'down'
      };
    } else if (p.x !== peer.x || p.y !== peer.y) {
      // p47：把服务端两次快照间的位移拆成格子路径，客户端沿路径连续行走，不再逐格停顿
      let cx = peer.x, cy = peer.y;
      while ((cx !== p.x || cy !== p.y) && peer.queue.length < 24) {
        if (cx !== p.x) cx += p.x > cx ? 1 : -1;
        else cy += p.y > cy ? 1 : -1;
        peer.queue.push({ x: cx, y: cy });
      }
      // 只有真正的大跨度瞬移（>24 格）才落到最新格，其余保持逐格插值
      if (peer.queue.length >= 24) peer.queue = [{ x: p.x, y: p.y }];
    }
    peer.x = p.x; peer.y = p.y;
    peer.hp = p.hp; peer.hpMax = p.hpMax; peer.hero = p.hero; peer.name = p.name;
    peer.down = !!p.down; peer.team = p.team || null;
    if (!peer.mvDur) peer.dir = p.dir || peer.dir || 'down';
    peer.bot = !!p.bot; peer.level = p.level || p.maxFloor || 1;
    peer.pkBusy = !!p.pkBusy; peer.pkKind = p.pkKind || null; peer.leader = !!p.leader;
    peer.spd = p.spd || (p.bot ? 420 : 0);
    if (MP.team && MP.team.members) {
      const mem = MP.team.members.find(function (x) { return x.pid === p.pid; });
      if (mem) { mem.hp = p.hp; mem.hpMax = p.hpMax; mem.down = !!p.down; mem.floor = s.floor; }
    }
  }
  // 队友被移出/掉线后，快照里不再出现 → 立即清理残留，避免 HUD 与画面残留
  const aliveIds = new Set(s.players.filter(function (p) { return !MP.isSelf(p.pid); }).map(function (p) { return MP.peerKey(p); }));
  for (const id in MP.peers) {
    if (!aliveIds.has(id)) delete MP.peers[id];
  }
  for (const m of s.mons) {
    const st = MP.monHP[m.id];
    if (st) { st.hp = m.hp; st.maxHp = m.maxHp; st.dead = m.dead; st.x = m.x; st.y = m.y; st.dmg = m.dmg; st.lock = m.lock; st.lockUntil = m.lockUntil; st.respawnAt = m.respawnAt || 0; st.deadAt = m.deadAt || 0; st.first = m.first !== false; st.claim = m.claim || null; st.revision = m.revision || 0; }
    else MP.monHP[m.id] = m;
    if (m.dead) MP.dead.add(m.id);
    const ent = MapScreen.entities && MapScreen.entities.find(function (e) { return e.id === m.id; });
    if (ent && ent.mon) { ent.mon.hp = m.hp; ent.mon.maxHp = m.maxHp; ent.mon.hpMax = m.maxHp; }
  }
  MP.syncDrops(s.drops || []);
  /* p92：地图 HUD 只在生命变化时刷新；金币/装备等由各自事件触发，避免 10Hz 全量重建 */
  if (S.hp !== prevHp && typeof updateHUD === 'function') updateHUD();
  MP.updateHud();
};

/* ---------- 帧更新（队友插值 + 攻击节流） ---------- */
MP.update = function (dt) {
  const peers = MP.peers;
  for (const id in peers) {
    const p = peers[id];
    if (!p.queue || !p.queue.length) {
      p.moving = false;
    } else {
      // p48：AI 步频由服务端下发；p56：850ms / 700ms；p57：420ms / 350ms
      const target = p.queue[0];
      const tx = (target.x + 0.5) * TILE, ty = (target.y + 0.5) * TILE;
      const tileMs = p.bot ? (p.spd || 420) : 200;
      // p49 hotfix：单帧最多走 1/6 格，避免 dt 异常或队列抖动导致“整格瞬移”
      const step = Math.max(1, Math.min(TILE / 6, dt * 1000 * (TILE / tileMs)));
      let dx = tx - p.rx, dy = ty - p.ry;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (Math.abs(dx) >= Math.abs(dy)) { if (dx > 0.5) p.dir = 'right'; else if (dx < -0.5) p.dir = 'left'; }
      else if (dy > 0.5) p.dir = 'down'; else if (dy < -0.5) p.dir = 'up';
      if (dist <= step) {
        p.rx = tx; p.ry = ty;
        p.queue.shift();
        p.moving = p.queue.length > 0;
      } else {
        p.rx += dx / dist * step;
        p.ry += dy / dist * step;
        p.moving = true;
      }
    }
    // 行走相位与攻击余韵：与主角同一套立绘动作
    if (p.moving) p.ph = ((p.ph || 0) + dt * 2.4) % 1;
    if (p.atk > 0) p.atk = Math.max(0, p.atk - dt * 3.2);
  }
  // 装备/天赋变化后同步属性（HP 由服务端权威，不回传）
  MP.statsTick += dt;
  if (MP.statsTick > 2) {
    MP.statsTick = 0;
    const h = JSON.stringify(MP.build());
    if (h !== MP.statsHash) { MP.statsHash = h; MP.sendStats(false); }
  }
};
MP.sendStats = function (force) {
  if (!MP.active) return;
  const build = MP.build();
  MP.statsHash = JSON.stringify(build);
  Net.send({ t: 'stats', stats: statsFromBuild(build), build: build, card: MP.cardInfo() });
};

/* ---------- 队友与 HUD ---------- */
/* p33：头顶聊天气泡。同一玩家只保留最新一条，5 秒淡出。 */
MP.pushBubble = function (pid, name, text, ch) {
  if (!pid || !text) return;
  if (!MP.active) return;
  const onFloor = pid === MP.pid || !!MP.peers[pid];
  if (!onFloor) return;
  MP.bubbles[pid] = {
    text: String(text).slice(0, 40), ch: ch || 'world', name: name || '',
    until: Date.now() + 5000, born: Date.now()
  };
};
MP.bubbleColor = function (ch) {
  return ch === 'team' ? '#7fe0b0' : ch === 'dm' ? '#ffb08a' : '#8cc0ff';
};
MP.drawBubbles = function (ctx) {
  const now = Date.now();
  for (const pid in MP.bubbles) {
    const b = MP.bubbles[pid];
    if (!b || now >= b.until) { delete MP.bubbles[pid]; continue; }
    let x = null, y = null;
    if (pid === MP.pid && MP.selfPos) { x = (MP.selfPos.x + 0.5) * TILE; y = MP.selfPos.y * TILE; }
    else if (MP.peers[pid]) { x = MP.peers[pid].rx; y = MP.peers[pid].ry; }
    if (x == null) continue;
    const alpha = Math.min(1, (b.until - now) / 900);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = 'bold 19px "Noto Serif CJK SC",serif';
    const maxW = 260;
    let txt = b.text;
    while (ctx.measureText(txt).width > maxW - 28 && txt.length > 4) txt = txt.slice(0, -2);
    if (txt !== b.text) txt = txt.slice(0, -1) + '…';
    const w = Math.min(maxW, ctx.measureText(txt).width + 28);
    const bx = clamp(x - w / 2, 8, MapScreen.fd.cols * TILE - w - 8);
    const by = y - 128;
    ctx.fillStyle = 'rgba(8,6,4,.86)';
    rrect(ctx, bx, by, w, 38, 10); ctx.fill();
    ctx.strokeStyle = MP.bubbleColor(b.ch); ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = MP.bubbleColor(b.ch);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(txt, bx + w / 2, by + 20);
    ctx.beginPath();
    ctx.moveTo(x - 7, by + 38); ctx.lineTo(x + 7, by + 38); ctx.lineTo(x, by + 47);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }
};
MP.drawPeers = function (ctx) {
  const t = MapScreen.t;
  const now = Date.now();
  /* p63：名牌统一在屏幕空间绘制，这里只收集数据 */
  MP.peerTags = [];
  let pIdx = 0;
  for (const id in MP.peers) {
    const p = MP.peers[id];
    if (p.rx == null) continue;
    pIdx++;
    const hd = heroDef(p.hero);
    const mate = !!(MP.team && p.team === MP.team.id);
    // p63：复活渐入（700ms 由暗到亮），倒地 8 秒复苏由服务端广播
    const revK = p.reviveAt ? Math.min(1, (now - p.reviveAt) / 700) : 1;
    ctx.save();
    // p42：所有玩家/AI 统一脚底阴影，避免立绘悬空
    ctx.globalAlpha = p.down ? 0.2 : 0.5;
    const shg = ctx.createRadialGradient(p.rx, p.ry + 32, 4, p.rx, p.ry + 32, 34);
    shg.addColorStop(0, 'rgba(0,0,0,.62)'); shg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = shg;
    ctx.beginPath(); ctx.ellipse(p.rx, p.ry + 32, 34, 12, 0, 0, 7); ctx.fill();
    ctx.restore();
    ctx.save();
    // 地面光圈：队友金色，其他玩家角色色
    ctx.globalAlpha = p.down ? 0.25 : (mate ? 0.8 : 0.45);
    ctx.strokeStyle = mate ? 'rgba(255,216,138,.9)' : hexA(hd.tone, 0.6);
    ctx.lineWidth = mate ? 3.4 : 2.2;
    ctx.beginPath();
    ctx.ellipse(p.rx, p.ry + 30, 34, 13, 0, 0, 7);
    ctx.stroke();
    ctx.restore();
    if (p.down) {
      ctx.save();
      ctx.globalAlpha = 0.5 * revK;
      const downOk = Art.drawHeroFigure(ctx, Art.heroCutoutKey(p.hero), p.rx, p.ry + 40, 160, t,
        { dir: p.dir, state: 'down', low: MapScreen.mobile });
      if (!downOk) Art.drawHero(ctx, p.rx, p.ry, 120, t, p.dir, { walk: false });
      ctx.restore();
      // p63：倒地尘土 / 光点；倒地名字统一变灰
      if (typeof P63 !== 'undefined' && P63.downFx) P63.downFx(ctx, p.rx, p.ry + 18, 160, pIdx * 7.3, t);
      ctx.fillStyle = 'rgba(190,182,168,.92)';
      ctx.font = 'bold 18px "Noto Serif CJK SC",serif';
      ctx.textAlign = 'center';
      ctx.fillText('倒地', p.rx, p.ry - 46);
    } else {
      ctx.save();
      ctx.globalAlpha *= revK;
      const state = p.atk > 0.15 ? 'attack' : (p.moving ? 'walk' : 'idle');
      const ok = Art.drawHeroFigure(ctx, Art.heroCutoutKey(p.hero), p.rx, p.ry + 40, 160, t,
        { dir: p.dir, state: state, phase: p.ph || 0, attackK: p.atk || 0, low: MapScreen.mobile, fxColor: Art.heroFxColor(p.hero) });
      if (!ok) Art.drawHero(ctx, p.rx, p.ry, 120, t, p.dir, { walk: p.moving });
      ctx.restore();
      if (revK < 1 && typeof P63 !== 'undefined' && P63.reviveFx) P63.reviveFx(ctx, p.rx, p.ry + 30, 160, revK);
    }
    const me = MP.selfPos;
    const near = me && Math.max(Math.abs(p.x - me.x), Math.abs(p.y - me.y)) <= 4;
    if (mate || near || p.down || p.bot) {
      MP.peerTags.push({
        wx: p.rx, wy: p.ry, name: (p.pkBusy ? '[PK] ' : '') + (p.name || '玩家'), color: hd.tone,
        mate: mate, bot: !!p.bot, down: !!p.down, hp: p.hp, hpMax: p.hpMax, level: p.level
      });
    } else {
      const ratio = clamp((p.hp || 0) / Math.max(1, p.hpMax || 1), 0, 1);
      ctx.fillStyle = 'rgba(0,0,0,.55)';
      ctx.fillRect(p.rx - 26, p.ry - 126, 52, 6);
      ctx.fillStyle = p.down ? '#7a2a22' : (ratio > 0.4 ? '#5fd07a' : '#e8b03c');
      ctx.fillRect(p.rx - 25, p.ry - 125, 50 * ratio, 4);
    }
  }
};
/* p63：队友与自己的名牌统一走屏幕坐标：先应用相机偏移，再按头顶高度定位，
   任何地图 y 位置都贴在头顶，且被钳制在可视区内，不会跑到界面顶部 */
MP.drawPeerTags = function (ctx, view) {
  if (!view || typeof P63 === 'undefined' || !P63.drawNamePlate) return;
  const used = [];
  for (const tag of MP.peerTags) {
    const sx = view.ox + tag.wx * view.z;
    const sy = view.oy + tag.wy * view.z;
    if (sx < -120 || sx > 1200) continue;
    P63.drawNamePlate(ctx, {
      x: sx, headY: sy - 138 * view.z, view: view,
      name: tag.name, color: tag.color, mate: tag.mate, bot: tag.bot,
      down: tag.down, hp: tag.hp, hpMax: tag.hpMax, level: tag.level, used: used
    });
  }
  // 自己头顶也显示名字（联机楼层内）
  if (MapScreen.running && MP.selfPos && typeof MapScreen.hx === 'number') {
    const sx = view.ox + MapScreen.hx * view.z;
    const sy = view.oy + MapScreen.hy * view.z;
    const down = !!MapScreen.mpDown;
    P63.drawNamePlate(ctx, {
      x: sx, headY: sy - 144 * view.z, view: view,
      name: MP.name || '我', color: '#ffe6b0', self: true, down: down,
      hp: S.hp, hpMax: (typeof playerStats === 'function' ? playerStats().hpMax : 1), used: used
    });
  }
};

/* 联机攻击特效队列：按角色特效绘制，最多同时 8 条，移动端自动降级 */
MP.pushFx = function (hero, x, y, size, crit, kill) {
  if (!MP.fx) MP.fx = [];
  if (MP.fx.length > 8) MP.fx.shift();
  const id = hero || 'sheng';
  MP.fx.push({
    hero: id, x: x, y: y, size: size || 120, crit: !!crit, kill: !!kill,
    t0: MapScreen.t, dur: Art.heroFxDur(id) * (kill ? 1.5 : (crit ? 1.2 : 1))
  });
};
MP.drawFx = function (ctx) {
  if (MP.fx && MP.fx.length) {
    const low = !!MapScreen.mobile;
    for (let i = MP.fx.length - 1; i >= 0; i--) {
      const f = MP.fx[i];
      const k = (MapScreen.t - f.t0) / f.dur;
      if (k >= 1) { MP.fx.splice(i, 1); continue; }
      Art.heroFx(ctx, f.hero, f.x, f.y, f.size, k, { crit: f.crit, kill: f.kill, low: low });
    }
  }
  if (MP.home) MP.drawHomeFx(ctx);
};
/* p76：家园访客层 —— 宝箱光柱 + 涟漪/陷阱/开箱/封印 */
MP.drawHomeFx = function (ctx) {
  if (!MapScreen.entities) return;
  const t = MapScreen.t;
  /* 宝箱光柱：未开启且已显形的宝箱常驻 4s 呼吸 */
  for (const e of MapScreen.entities) {
    if (e.kind !== 'homeReward' || e.hidden || MP.taken.has(e.id)) continue;
    const cx = (e.x + 0.5) * TILE, cy = (e.y + 0.5) * TILE;
    const breathe = 0.72 + 0.28 * Math.sin(t * 1.57 + e.x);
    const g = ctx.createLinearGradient(cx, cy - 150, cx, cy + 16);
    g.addColorStop(0, 'rgba(255,215,150,0)');
    g.addColorStop(0.55, 'rgba(255,215,150,' + (0.32 * breathe).toFixed(2) + ')');
    g.addColorStop(1, 'rgba(255,215,150,' + (0.5 * breathe).toFixed(2) + ')');
    ctx.save();
    ctx.fillStyle = g;
    ctx.fillRect(cx - 18, cy - 150, 36, 166);
    const halo = ctx.createRadialGradient(cx, cy, 4, cx, cy, 52);
    halo.addColorStop(0, 'rgba(255,196,110,' + (0.45 * breathe).toFixed(2) + ')');
    halo.addColorStop(1, 'rgba(255,196,110,0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(cx, cy, 52, 0, 7); ctx.fill();
    ctx.restore();
  }
  if (!MP.homeFx || !MP.homeFx.length) return;
  for (let i = MP.homeFx.length - 1; i >= 0; i--) {
    const f = MP.homeFx[i];
    const k = (t - f.t0) / (f.dur || 0.6);
    if (k >= 1) { MP.homeFx.splice(i, 1); continue; }
    const cx = (f.x + 0.5) * TILE, cy = (f.y + 0.5) * TILE;
    ctx.save();
    if (f.kind === 'ripple') {
      for (let r = 0; r < 3; r++) {
        const kk = Math.max(0, k - r * 0.16);
        if (kk <= 0) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, 18 + kk * 96, 0, 7);
        ctx.strokeStyle = 'rgba(150,240,210,' + ((1 - kk) * 0.9).toFixed(2) + ')';
        ctx.lineWidth = 4;
        ctx.shadowColor = 'rgba(95,201,168,.65)';
        ctx.shadowBlur = 14;
        ctx.stroke();
      }
    } else if (f.kind === 'dust') {
      ctx.globalAlpha = 1 - k;
      ctx.fillStyle = 'rgba(200,180,150,.55)';
      for (let r = 0; r < 5; r++) {
        const a = r * 1.3;
        ctx.beginPath(); ctx.arc(cx + Math.cos(a) * k * 30, cy + Math.sin(a) * k * 26, 4 * (1 - k) + 1, 0, 7); ctx.fill();
      }
    } else if (f.kind === 'trap') {
      ctx.beginPath();
      ctx.arc(cx, cy, 40 + k * 86, 0, 7);
      ctx.strokeStyle = 'rgba(255,106,82,' + ((1 - k) * 0.95).toFixed(2) + ')';
      ctx.lineWidth = 6;
      ctx.stroke();
      MapScreen.shake = Math.max(MapScreen.shake || 0, 6 * (1 - k));
    } else if (f.kind === 'alarm') {
      ctx.beginPath();
      ctx.arc(cx, cy, 30 + k * 110, 0, 7);
      ctx.strokeStyle = 'rgba(255,150,90,' + ((1 - k) * 0.8).toFixed(2) + ')';
      ctx.lineWidth = 5;
      ctx.stroke();
    } else if (f.kind === 'poison') {
      ctx.globalAlpha = 1 - k;
      for (let r = 0; r < 8; r++) {
        const a = r * 0.9 + k * 2;
        ctx.fillStyle = 'rgba(127,224,176,.55)';
        ctx.beginPath(); ctx.arc(cx + Math.cos(a) * (10 + k * 42), cy + Math.sin(a) * (8 + k * 34), 5, 0, 7); ctx.fill();
      }
    } else if (f.kind === 'warp') {
      ctx.beginPath();
      ctx.arc(cx, cy, 24 + k * 70, 0, 7);
      ctx.strokeStyle = 'rgba(185,140,255,' + ((1 - k) * 0.9).toFixed(2) + ')';
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,' + ((1 - k) * 0.5).toFixed(2) + ')';
      ctx.fillRect(cx - 60, cy - 60, 120, 120);
    } else if (f.kind === 'chest') {
      for (let r = 0; r < 12; r++) {
        const a = r * 0.72;
        const rise = k * 78;
        ctx.globalAlpha = (1 - k) * 0.9;
        ctx.fillStyle = r % 3 ? '#ffd79a' : '#f7dfae';
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * (8 + k * 26), cy - rise - r * 2, 3.2, 0, 7);
        ctx.fill();
      }
    } else if (f.kind === 'grass') {
      ctx.globalAlpha = (1 - k) * 0.6;
      ctx.strokeStyle = 'rgba(111,191,143,.9)';
      ctx.lineWidth = 3;
      for (let r = 0; r < 4; r++) {
        const ox = cx - 24 + r * 16;
        ctx.beginPath();
        ctx.moveTo(ox, cy + 18);
        ctx.quadraticCurveTo(ox + Math.sin(k * 6 + r) * 8, cy + 2, ox + Math.cos(r) * 6, cy - 16);
        ctx.stroke();
      }
    } else if (f.kind === 'seal') {
      ctx.beginPath();
      ctx.arc(cx, cy, 26 + k * 60, 0, 7);
      ctx.strokeStyle = 'rgba(255,215,150,' + ((1 - k) * 0.95).toFixed(2) + ')';
      ctx.lineWidth = 5;
      ctx.stroke();
    } else if (f.kind === 'shake') {
      MapScreen.shake = Math.max(MapScreen.shake || 0, (f.power || 3) * (1 - k));
    }
    ctx.restore();
  }
};

MP.HUD_FOLD_KEY = 'qianceng_mota_hud_fold_v1';
/* 折叠状态：用户手动切换后写 localStorage；首次进入移动端默认折叠 */
MP.hudFold = function () {
  if (MP.hudCollapsed == null) {
    let v = null;
    try { v = localStorage.getItem(MP.HUD_FOLD_KEY); } catch (e) {}
    MP.hudCollapsed = v == null ? !!MapScreen.mobile : v === '1';
  }
  return MP.hudCollapsed;
};
MP.setHudFold = function (v) {
  MP.hudCollapsed = !!v;
  try { localStorage.setItem(MP.HUD_FOLD_KEY, MP.hudCollapsed ? '1' : '0'); } catch (e) {}
  MP.applyHudFold();
  /* p92：折叠期间跳过队伍/同行渲染，展开时强制补一次完整 HUD */
  MP.updateHud(true);
};
MP.applyHudFold = function () {
  const hud = MP.hud;
  if (!hud) return;
  hud.classList.toggle('collapsed', MP.hudFold());
};
MP.attachHud = function () {
  if (!MapScreen.root) return;
  if (!MP.home) document.body.classList.remove('mp-home');
  if (MP.hud && MapScreen.root.contains(MP.hud)) { MP.updateHud(); MP.applyHudFold(); return; }
  const old = MapScreen.root.querySelector('.mp-hud');
  if (old) old.remove();
  const hud = document.createElement('div');
  hud.className = 'mp-hud' + (MP.mode === 'hall' ? ' mp-hud-hall' : '');
  hud.innerHTML =
    '<button class="mp-hud-tab" id="mpHudToggle" title="收起 / 展开"><span id="mpHudTabTxt">队伍</span><i>›</i></button>' +
    /* p59：楼层名只保留左上楼层牌，HUD 里不再重复「第 N 层」 */
    '<div class="mp-hud-top"><span class="mp-hud-code" id="mpHudCount">' + (MP.mode === 'hall' ? '本层 1 人' : '房间 <b>' + (MP.room ? MP.room.code : (MP.code || '----')) + '</b>') + '</span></div>' +
    '<div class="mp-hud-team" id="mpHudTeam"></div>' +
    '<div class="mp-hud-peer" id="mpHudPeer"></div>' +
    '<div class="mp-hud-btns">' +
      /* p56：换层已由地图顶栏「地图」承担，离开洞窟已由顶栏「离开」承担，这里去重 */
      '<button class="btn sm" id="mpHudStairs">' + (MP.mode === 'hall' ? '上楼' : '发起上楼') + '</button>' +
      '<button class="btn sm ghost" id="mpHudLeave">' + (MP.mode === 'hall' ? '回大厅' : '离开') + '</button>' +
    '</div>';
  MapScreen.root.appendChild(hud);
  MP.hud = hud;
  MP.hudRefs = null;
  MP.hudRows = { team: {}, peer: {} };
  MP.hudOrder = { team: '', peer: '' };
  MP.hudOrderAt = { team: 0, peer: 0 };
  MP.hudEmpty = { team: null, peer: null };
  if (typeof Social !== 'undefined') Social.attach();
  const tab = hud.querySelector('#mpHudToggle');
  if (tab) tab.onclick = function (e) {
    e.stopPropagation();
    Audio2.click();
    MP.setHudFold(!MP.hudFold());
  };
  hud.querySelector('#mpHudLeave').onclick = function (e) {
    e.stopPropagation();
    /* p51：洞窟内先走洞窟退出确认，按钮语义与文案一致 */
    if (MP.cave) MP.askExitCave();
    else if (MP.mode === 'hall') MP.leaveFloorToHall(); else MP.leave();
  };
  hud.querySelector('#mpHudStairs').onclick = function (e) { e.stopPropagation(); MP.onStairsButton(); };
  const sw = hud.querySelector('#mpHudSwitch');
  if (sw) sw.onclick = function (e) { e.stopPropagation(); MP.openFloorSwitch(); };  const teamNode = hud.querySelector('#mpHudTeam');
  if (teamNode) teamNode.onclick = function (e) {
    if (e.target.closest('[data-teammanage]')) {
      Audio2.click();
      MP.openTeamManage();
      return;
    }
    if (e.target.closest('[data-teamleave]')) {
      Audio2.click();
      Net.send({ t: 'teamLeave' });
    }
  };
  const peerNode = hud.querySelector('#mpHudPeer');
  if (peerNode) peerNode.onclick = function (e) {
    const row = e.target.closest('[data-invite]');
    if (!row) return;
    MP.clickPeer(row.dataset.invite);
  };
  MP.updateHud();
  MP.applyHudFold();
};
MP.updateHud = function (force) {
  const hud = MP.hud;
  if (!hud || !hud.isConnected) return;
  const refs = MP.hudRefs && MP.hudRefs.hud === hud ? MP.hudRefs : MP.initHudRefs(hud);
  const floorNode = refs.floor;
  if (floorNode) {
    MP.hudText(floorNode, MP.cave
      ? ('洞窟 Lv.' + (MP.layout ? MP.layout.floor : (S.floor || 1)))
      : ('第 ' + (MP.layout ? MP.layout.floor : (S.floor || 1)) + ' 层'));
  }
  const countNode = refs.count;
  if (countNode) {
    if (MP.cave) MP.hudText(countNode, '洞窟 · 队伍 ' + (MP.team ? MP.team.members.length : 1) + ' 人');
    else if (MP.arenaMap) MP.hudText(countNode, '竞技场 · ' + (MP.floorCount || 1) + ' 人');
    else if (MP.mode === 'hall') MP.hudText(countNode, '本层 ' + (MP.floorCount || 1) + ' 人' + (MP.team ? ' · 队伍 ' + (MP.team.members || []).length + '/4' : ''));
    else MP.hudHtml(countNode, '房间 <b>' + (MP.room ? MP.room.code : (MP.code || '----')) + '</b>');
  }
  // p48：洞窟与模式切换按钮已从层人数卡片移除，洞窟改走地图入口
  const swNode = refs.switchBtn;
  if (swNode) {
    const show = MP.cave ? 'none' : '';
    if (swNode.style.display !== show) swNode.style.display = show;
  }
  /* p56：洞窟内「离开」与「上楼」由地图顶栏/出口承担，HUD 不再重复 */
  const stairNode = refs.stairs;
  if (stairNode) {
    const show = (MP.cave || MP.arenaMap) ? 'none' : '';
    if (stairNode.style.display !== show) stairNode.style.display = show;
  }
  /* p51：洞窟内离层按钮文案改为「离开洞窟」，避免与大厅概念混淆 */
  const leaveNode = refs.leave;
  if (leaveNode) {
    const show = MP.cave ? 'none' : '';
    if (leaveNode.style.display !== show) leaveNode.style.display = show;
    MP.hudText(leaveNode, MP.mode === 'hall' ? '回大厅' : '离开');
  }
  // 折叠态窄条也要有信息量：队伍人数 / 本层人数 / 房间码
  const tabTxt = refs.tabTxt;
  if (tabTxt) {
    if (MP.cave) MP.hudText(tabTxt, '洞窟·' + ((MP.team && MP.team.members ? MP.team.members.length : 1)) + '人');
    else if (MP.arenaMap) MP.hudText(tabTxt, '竞技场 ' + (MP.floorCount || 1) + '人');
    else if (MP.mode === 'hall' && MP.team) MP.hudText(tabTxt, '队伍' + (MP.team.members || []).length + '/4');
    else if (MP.mode === 'hall') MP.hudText(tabTxt, '本层 ' + (MP.floorCount || 1) + ' 人');
    else MP.hudText(tabTxt, '房间' + (MP.room ? MP.room.code : (MP.code || '----')));
  }
  /* p92：折叠时队伍/同行玩家被 CSS 隐藏，跳过整段渲染；展开时 force 补一次 */
  if (MP.hudFold() && !force) {
    MP.hudUpdateStairs(stairNode);
    return;
  }
  const teamNode = refs.team;
  if (teamNode) {
    const head = refs.teamHead;
    const rowsEl = refs.teamRows;
    if (MP.mode === 'hall' && MP.team) {
      if (head) head.style.display = '';
      const members = MP.team.members || [];
      const headHtml = '<span>队伍 ' + members.length + '/4</span>' +
        (MP.team.leader === MP.pid ? '<button class="mp-team-manage" data-teammanage>队伍管理</button>' : '') +
        '<button class="mp-team-leave" data-teamleave>退出队伍</button>';
      MP.hudHtml(head, headHtml);
      const rows = members.map(function (m) {
        /* p93：队友统一用 peerKey（他人为 publicId，自己保留内部 pid） */
        const peer = MP.peers[MP.peerKey(m)];
        const hp = peer ? peer.hp : m.hp;
        const hpMax = peer ? peer.hpMax : m.hpMax;
        const hd = heroDef(m.hero);
        return {
          key: MP.peerKey(m), name: m.name || '队友', color: MP.isSelf(m.pid) ? '#ffe0a0' : hd.tone,
          leader: !!m.leader, floor: (m.floor && m.floor !== MP.floor) ? m.floor : 0,
          hp: hp || 0, hpMax: hpMax || 1, down: !!m.down
        };
      });
      MP.hudSync(rowsEl, 'team', rows);
    } else if (MP.mode === 'hall') {
      if (head) head.style.display = 'none';
      MP.hudSync(rowsEl, 'team', [], '<span class="p59-nw">未组队</span><span>点同层玩家邀请</span>');
    } else {
      if (head) head.style.display = 'none';
      MP.hudSync(rowsEl, 'team', []);
    }
  }
  const peerNode = refs.peer;
  if (peerNode) {
    if (MP.mode !== 'hall') {
      const rows = Object.values(MP.peers).map(function (p) {
        const hd = heroDef(p.hero);
        return {
          key: p.pid, name: p.name || '队友', color: hd.tone,
          hp: p.hp || 0, hpMax: p.hpMax || 1, down: !!p.down, invite: false
        };
      });
      MP.hudSync(peerNode, 'peer', rows, '等待队友加入…');
    } else {
      const me = MP.selfPos;
      const mateIds = {};
      if (MP.team && MP.team.members) MP.team.members.forEach(function (m) { mateIds[MP.peerKey(m)] = 1; });
      const list = Object.values(MP.peers)
        .filter(function (p) { return !mateIds[p.pid]; })
        .sort(function (a, b) {
          const da = me ? Math.abs(a.x - me.x) + Math.abs(a.y - me.y) : 0;
          const db = me ? Math.abs(b.x - me.x) + Math.abs(b.y - me.y) : 0;
          return da - db;
        }).slice(0, 6);
      const rows = list.map(function (p) {
        const hd = heroDef(p.hero);
        return {
          key: MP.peerKey(p), name: p.name || '玩家', color: hd.tone,
          hp: p.hp || 0, hpMax: p.hpMax || 1, down: !!p.down, invite: true
        };
      });
      MP.hudSync(peerNode, 'peer', rows, '同层暂无其他玩家');

    }
  }
  MP.hudUpdateStairs(stairNode);
};
/* p92：HUD 差量更新基础设施。节点只建一次，之后只改真正变化的文本 / 血条宽度。 */
MP.hudText = function (node, text) {
  if (node && (node.__p92t !== text || node.__p92h != null)) {
    node.textContent = text;
    node.__p92t = text;
    node.__p92h = null;
  }
};
MP.hudHtml = function (node, html) {
  if (node && node.__p92h !== html) {
    node.innerHTML = html;
    node.__p92h = html;
    node.__p92t = null;
  }
};
MP.initHudRefs = function (hud) {
  const teamNode = hud.querySelector('#mpHudTeam');
  let teamHead = null, teamRows = null;
  if (teamNode) {
    teamHead = document.createElement('div');
    teamHead.className = 'mp-team-head';
    teamHead.style.display = 'none';
    teamRows = document.createElement('div');
    teamRows.className = 'mp-hud-team-rows';
    teamNode.appendChild(teamHead);
    teamNode.appendChild(teamRows);
  }
  MP.hudRefs = {
    hud: hud,
    floor: hud.querySelector('#mpHudFloor'),
    count: hud.querySelector('#mpHudCount'),
    switchBtn: hud.querySelector('#mpHudSwitch'),
    stairs: hud.querySelector('#mpHudStairs'),
    leave: hud.querySelector('#mpHudLeave'),
    tabTxt: hud.querySelector('#mpHudTabTxt'),
    team: teamNode,
    teamHead: teamHead,
    teamRows: teamRows,
    peer: hud.querySelector('#mpHudPeer')
  };
  MP.hudRows = { team: {}, peer: {} };
  MP.hudOrder = { team: '', peer: '' };
  MP.hudOrderAt = { team: 0, peer: 0 };
  MP.hudEmpty = { team: null, peer: null };
  return MP.hudRefs;
};
MP.hudMakeRow = function (kind, key) {
  const row = document.createElement('div');
  row.className = 'mp-hud-p';
  row.dataset.hudKey = key;
  if (kind === 'team') {
    row.innerHTML = '<span class="mp-team-name"><b class="mp-team-star">★ </b><span class="mp-team-txt"></span><i class="mp-other-floor"></i></span>' +
      '<i class="mp-hud-hp"><b></b></i><span class="mp-hud-num"></span>';
    row.__txt = row.querySelector('.mp-team-txt');
    row.__star = row.querySelector('.mp-team-star');
    row.__floor = row.querySelector('.mp-other-floor');
    row.__name = row.querySelector('.mp-team-name');
  } else {
    row.innerHTML = '<span class="mp-peer-name"><span class="mp-peer-txt"></span></span>' +
      '<i class="mp-hud-hp"><b></b></i><span class="mp-hud-num"></span>';
    row.__txt = row.querySelector('.mp-peer-txt');
    row.__name = row.querySelector('.mp-peer-name');
  }
  row.__hp = row.querySelector('.mp-hud-hp b');
  row.__num = row.querySelector('.mp-hud-num');
  return row;
};
MP.hudUpdateRow = function (row, d, kind) {
  MP.hudText(row.__txt, d.name);
  if (row.__name && row.__name.style.color !== d.color) row.__name.style.color = d.color;
  if (row.__star) {
    const show = d.leader ? '' : 'none';
    if (row.__star.style.display !== show) row.__star.style.display = show;
  }
  if (row.__floor) {
    if (d.floor) {
      MP.hudText(row.__floor, '第' + d.floor + '层');
      if (row.__floor.style.display === 'none') row.__floor.style.display = '';
    } else if (row.__floor.style.display !== 'none') {
      row.__floor.style.display = 'none';
    }
  }
  if (kind === 'peer') {
    const invite = !!d.invite;
    if (row.classList.contains('mp-invite-row') !== invite) row.classList.toggle('mp-invite-row', invite);
    if (invite) row.setAttribute('data-invite', d.key); else row.removeAttribute('data-invite');
    if (invite && !row.title) row.title = '点击查看资料 / 组队 / 交易';
  }
  const ratio = clamp((d.hp || 0) / Math.max(1, d.hpMax || 1), 0, 1);
  const w = (ratio * 100).toFixed(1) + '%';
  if (row.__hp) {
    if (row.__hp.style.width !== w) row.__hp.style.width = w;
    const bg = d.down ? '#7a2a22' : '';
    if (row.__hp.style.background !== bg && (bg || row.__hp.style.background)) row.__hp.style.background = bg;
  }
  MP.hudText(row.__num, fmt(d.hp || 0));
};
MP.hudSync = function (container, kind, rows, emptyHtml) {
  if (!container) return;
  const map = (MP.hudRows && MP.hudRows[kind]) || (MP.hudRows[kind] = {});
  const seen = {};
  let membershipChanged = false;
  for (const d of rows) {
    seen[d.key] = 1;
    let row = map[d.key];
    if (!row) {
      row = MP.hudMakeRow(kind, d.key);
      map[d.key] = row;
      container.appendChild(row);
      membershipChanged = true;
    }
    MP.hudUpdateRow(row, d, kind);
  }
  for (const key of Object.keys(map)) {
    if (!seen[key]) { map[key].remove(); delete map[key]; membershipChanged = true; }
  }
  /* 空态节点按需创建，内容不变不写 DOM */
  let empty = MP.hudEmpty[kind];
  if (!rows.length && emptyHtml) {
    if (!empty || !empty.isConnected) {
      empty = document.createElement('div');
      empty.className = 'mp-hud-empty';
      container.appendChild(empty);
      MP.hudEmpty[kind] = empty;
    }
    MP.hudHtml(empty, emptyHtml);
  } else if (empty && empty.isConnected) {
    empty.remove();
    MP.hudEmpty[kind] = null;
  }
  const order = rows.map(function (d) { return d.key; }).join('|');
  const now = Date.now();
  if (membershipChanged || MP.hudOrder[kind] !== order) {
    const throttle = kind === 'peer' && !membershipChanged && now - (MP.hudOrderAt[kind] || 0) < 1000;
    if (!throttle) {
      let idx = 0;
      for (const d of rows) {
        const row = map[d.key];
        const ref = container.children[idx] || null;
        if (ref !== row) container.insertBefore(row, ref);
        idx++;
      }
      MP.hudOrder[kind] = order;
      MP.hudOrderAt[kind] = now;
    }
  }
};
MP.hudUpdateStairs = function (btn) {
  if (!btn) return;
  // p46：洞窟内没有楼梯，按钮改为离开洞窟（仅队长可带队离开）
  if (MP.cave) {
    const isLead = !MP.team || MP.team.leader === MP.pid;
    MP.hudText(btn, isLead ? '离开洞窟' : '队长带队离开');
    btn.disabled = !isLead;
    return;
  }
  const open = MP.stairs && MP.stairs.open;
  if (MP.mode === 'hall') {
    MP.hudText(btn, open ? '上楼' : '清层后可上楼');
    btn.disabled = !open;
    return;
  }
  const room = MP.room;
  const isHost = room ? room.hostPid === MP.pid : false;
  const vote = MP.stairs && MP.stairs.votes ? MP.stairs.votes : [];
  const voted = vote.indexOf(MP.pid) >= 0;
  if (isHost) {
    if (vote.length) { MP.hudText(btn, '等待队友同意'); btn.disabled = true; }
    else { MP.hudText(btn, open ? '发起上楼' : '清层后可上楼'); btn.disabled = !open; }
  } else {
    if (vote.length && !voted) { MP.hudText(btn, '同意上楼'); btn.disabled = false; }
    else if (vote.length) { MP.hudText(btn, '已同意 · 等待房主'); btn.disabled = true; }
    else { MP.hudText(btn, '等待房主发起'); btn.disabled = true; }
  }
};
/* p45：队伍管理抽屉 —— 队长可请离真人/AI 成员（战斗外），二次确认 */
MP.openTeamManage = function () {
  const team = MP.team;
  if (!team) { toast('你还没有队伍', '#e0aa3c'); return; }
  const isLeader = team.leader === MP.pid;
  const inBattle = team.state === 'battle' || (typeof TBB !== 'undefined' && TBB.active);
  if (document.getElementById('mpTeamManage')) MP.closeTeamManage();
  const layer = document.createElement('div');
  layer.id = 'mpTeamManage';
  layer.className = 'mp-tm-layer';
  const rows = (team.members || []).map(function (m) {
    const hd = heroDef(m.hero);
    const self = m.pid === MP.pid;
    const canKick = isLeader && !self && !inBattle;
    return '<div class="mp-tm-row' + (self ? ' self' : '') + '">' +
      '<span class="mp-tm-av" style="color:' + hd.tone + '">' + (m.leader ? '★' : '侠') + '</span>' +
      '<span class="mp-tm-name" style="color:' + (self ? '#ffe0a0' : hd.tone) + '">' + MP.escName(m.name || '队友') + '</span>' +
      (m.bot ? '<i class="mp-tm-tag">AI</i>' : '') +
      (m.online === false ? '<i class="mp-tm-tag off">离线</i>' : '') +
      (m.leader ? '<i class="mp-tm-tag lead">队长</i>' : '') +
      (isLeader && !self
        ? '<button class="mp-tm-kick" data-kick="' + MP.peerKey(m) + '" data-name="' + MP.escName(m.name || '队友') + '"' + (canKick ? '' : ' disabled') + '>' + (inBattle ? '战斗中' : '请离') + '</button>'
        : '<span class="mp-tm-cant">' + (isLeader ? '' : '仅队长可管理') + '</span>') +
      '</div>';
  }).join('');
  layer.innerHTML =
    '<div class="mp-tm-panel">' +
      '<div class="mp-tm-head"><b>队 伍 管 理</b><span>' + (team.members || []).length + ' / ' + (team.maxSize || 4) + ' 人</span>' +
        '<button class="mp-tm-x" id="mpTmX" title="关闭">×</button></div>' +
      '<div class="mp-tm-body">' +
        (inBattle ? '<div class="mp-tm-warn">战斗中不可请离，请先结束战斗</div>' : '') +
        '<div class="mp-tm-list">' + rows + '</div>' +
        '<div class="mp-tm-tip">请离后被请离者原地停止跟随；若队伍正在排队，排队将被取消。</div>' +
      '</div>' +
      '<div class="mp-tm-foot"><button class="btn ghost" id="mpTmClose">关 闭</button></div>' +
    '</div>';
  document.getElementById('ui').appendChild(layer);
  // p47：× / ESC / 点遮罩 三种关闭方式，任何状态下都能关掉
  const esc = Screens.pushEsc(function () { closeTm(); return true; });
  MP._teamEsc = esc;
  function closeTm() { MP.closeTeamManage(); }
  layer.onclick = function (e) {
    if (e.target === layer) { closeTm(); return; }
    const kb = e.target.closest('[data-kick]');
    if (kb && !kb.disabled) MP.confirmKick(kb.dataset.kick, kb.dataset.name || '队友');
  };
  layer.querySelector('#mpTmX').onclick = function () { Audio2.click(); closeTm(); };
  layer.querySelector('#mpTmClose').onclick = function () { Audio2.click(); closeTm(); };
};
MP.closeTeamManage = function () {
  const n = document.getElementById('mpTeamManage');
  if (n) n.remove();
  if (MP._teamEsc) { Screens.removeEsc(MP._teamEsc); MP._teamEsc = null; }
};
MP.confirmKick = function (pid, name) {
  let cf = document.getElementById('mpTeamConfirm');
  if (cf) cf.remove();
  cf = document.createElement('div');
  cf.id = 'mpTeamConfirm';
  cf.className = 'mp-tm-layer confirm';
  cf.innerHTML =
    '<div class="mp-tm-cf">' +
      '<b>请离「' + (name || '队友') + '」</b>' +
      '<p>请离后该成员将停止跟随，队伍恢复为 ' + Math.max(1, ((MP.team && MP.team.members) || []).length - 1) + ' 人；<br>若队伍正在排队，排队将被取消。</p>' +
      '<div class="mp-tm-cf-btns"><button class="btn ghost" id="mpTmNo">取 消</button><button class="btn danger" id="mpTmYes">确认请离</button></div>' +
    '</div>';
  document.getElementById('ui').appendChild(cf);
  const esc = Screens.pushEsc(function () { closeCf(); return true; });
  function closeCf() {
    if (cf.isConnected) cf.remove();
    Screens.removeEsc(esc);
  }
  cf.onclick = function (e) { if (e.target === cf) closeCf(); };
  cf.querySelector('#mpTmNo').onclick = function () { closeCf(); };
  cf.querySelector('#mpTmYes').onclick = function () {
    Net.send({ t: 'teamKick', targetPid: MP.peerKey(pid) });
    closeCf();
    toast('正在请离…', '#e0aa3c');
  };
};
/* p46：洞窟入口。队长选择钥匙开启，队伍进入同一个洞窟实例 */
MP.openCaveDialog = function () {
  if (MP.cave) { toast('你已经在洞窟中', '#c8b89a'); return; }
  if (MP.team && MP.team.leader !== MP.pid) {
    toast('只有队长可以开启洞窟', '#e0aa3c');
    return;
  }
  if (MapScreen.mpDown) { toast('倒地中无法开启洞窟', '#f0463a'); return; }
  if (document.getElementById('mpCaveDlg')) MP.closeCaveDialog();
  const cols = ['#d8d8dc', '#3fd05f', '#3a9cff', '#b45cf0', '#ff8a2b', '#ff5ec8'];
  let best = 0;
  const rows = [];
  for (let i = 1; i <= 6; i++) {
    const n = MP.keyCount ? MP.keyCount(i) : countKey(i);
    if (n > 0 && !best) best = i;
    rows.push('<button class="p63-keyrow' + (n > 0 ? '' : ' off') + '" data-key="' + i + '"' + (n > 0 ? '' : ' disabled') + '>' +
      '<b style="color:' + cols[i - 1] + '">' + keyLabel(i) + '</b>' +
      '<span>持有 ' + n + ' 把</span>' +
      '<em>' + (n > 0 ? '开 启' : '钥匙不足') + '</em>' +
      '</button>');
  }
  /* p64：联机洞窟面板与单机 P63.cavePanel 使用同一套石拱主题 */
  if (typeof P63 !== 'undefined' && P63.cavePanel) {
    const mask = P63.cavePanel({
      title: '开 启 洞 窟',
      sub: '当前第 ' + (MP.floor || 1) + ' 层 · ' + MP.modeLabel(),
      color: '#8fd0ff',
      body: '队长消耗 1 把对应颜色钥匙，全队进入同一个洞窟；<br>离开后洞窟内的一切都会重置。' +
        '<div class="p63-keylist">' + rows.join('') + '</div>',
      hint: '钥匙不返还',
      ok: best ? ('用 ' + keyLabel(best) + ' 开 启') : '钥匙不足',
      cancel: '关 闭',
      onOk: function () { if (best) MP.doOpenCave(best); else toast('没有可用的洞窟钥匙', '#e0aa3c'); }
    });
    if (mask) {
      mask.querySelectorAll('.p63-keyrow[data-key]').forEach(function (btn) {
        btn.onclick = function () {
          const keyLevel = parseInt(btn.dataset.key, 10);
          if (!(keyLevel >= 1 && keyLevel <= 6)) return;
          if ((MP.keyCount ? MP.keyCount(keyLevel) : countKey(keyLevel)) <= 0) { toast('该颜色钥匙不足', '#e0aa3c'); return; }
          P63.sfx('click');
          if (mask._p63close) mask._p63close();
          MP.doOpenCave(keyLevel);
        };
      });
    }
    return;
  }
  const layer = document.createElement('div');
  layer.id = 'mpCaveDlg';
  layer.className = 'mp-tm-layer cave';
  layer.innerHTML =
    '<div class="mp-tm-panel mp-cave-panel">' +
      '<div class="mp-tm-head"><b>开 启 洞 窟</b><span>当前第 ' + (MP.floor || 1) + ' 层 · ' + MP.modeLabel() + '</span>' +
        '<button class="mp-tm-x" id="mpCaveX" title="关闭">×</button></div>' +
      '<div class="mp-tm-body">' +
        '<div class="mp-cave-tip">队长消耗 1 把对应颜色钥匙，全队进入同一个洞窟；<br>洞窟怪物、奖励与退出规则沿用单人洞窟，离开后重置。</div>' +
        '<div class="mp-cave-list">' + rows.join('') + '</div>' +
      '</div>' +
      '<div class="mp-tm-foot"><button class="btn ghost" id="mpCaveClose">关 闭</button></div>' +
    '</div>';
  document.getElementById('ui').appendChild(layer);
  const esc = Screens.pushEsc(function () { closeCave(); return true; });
  MP._caveEsc = esc;
  function closeCave() {
    MP.closeCaveDialog();
  }
  layer.onclick = function (e) {
    if (e.target === layer) { closeCave(); return; }
    const b = e.target.closest('[data-key]');
    if (b && !b.disabled) {
      const keyLevel = parseInt(b.dataset.key, 10);
      Screens.confirm({
        title: '开启洞窟',
        sub: keyLabel(keyLevel) + ' ×1',
        body: '<div style="text-align:center;font-size:26px;line-height:1.7;color:#e8d8bd">消耗 1 把' + keyLabel(keyLevel) + '，<br>全队进入洞窟 Lv.' + (MP.floor || 1) + '。<br><span style="color:#b69c78">钥匙不返还，离开后洞窟内的一切都会重置。</span></div>',
        ok: '开启洞窟',
        cancel: '再想想',
        onOk: function () { MP.doOpenCave(keyLevel); }
      });
    }
  };
  layer.querySelector('#mpCaveX').onclick = function () { Audio2.click(); closeCave(); };
  layer.querySelector('#mpCaveClose').onclick = function () { Audio2.click(); closeCave(); };
};
MP.closeCaveDialog = function () {
  const n = document.getElementById('mpCaveDlg');
  if (n) n.remove();
  if (MP._caveEsc) { Screens.removeEsc(MP._caveEsc); MP._caveEsc = null; }
};
MP.doOpenCave = function (keyLevel) {
  keyLevel = clamp(Math.round(keyLevel) || 1, 1, 6);
  if (countKey(keyLevel) <= 0) { toast('缺少' + keyLabel(keyLevel) + '，无法开启洞窟', '#e0aa3c'); return; }
  Net.send({ t: 'caveOpen', keyLevel: keyLevel, keys: MP.keyBag() });
};
MP.askExitCave = function () {
  if (MP.team && MP.team.leader !== MP.pid) { toast('只有队长可以带队离开洞窟', '#e0aa3c'); return; }
  Screens.confirm({
    title: '离开洞窟',
    sub: '洞窟内的一切都会重置',
    body: '<div style="text-align:center;font-size:26px;line-height:1.7;color:#e8d8bd">离开后未拾取的战利品与未击杀的魔物都会消失，<br>再次进入需要重新消耗钥匙。</div>',
    ok: '离开洞窟',
    cancel: '继续探索',
    onOk: function () { Net.send({ t: 'caveExit' }); }
  });
};
MP.onStairsButton = function () { MP.tryStairs(); };
/* p26：清层后踩楼梯直接上楼。
   大厅模式直接进入下一层；房间制由房主发起投票，非房主踩楼梯会收到同意面板。 */
MP.onStairCell = function (x, y) {
  const f = MapScreen.fd;
  if (!f) return false;
  const su = f.stairUp, sd = f.stairDown;
  return !!((su && su.x === x && su.y === y) || (sd && sd.x === x && sd.y === y));
};
MP.tryStairs = function () {
  if (!MP.active) return;
  /* p76：家园终点 —— 由服务端判定「封印 / 通关」，清怪前只提示，清怪后直接结算 */
  if (MP.home) {
    const now = Date.now();
    if (MP._homeStairAt && now - MP._homeStairAt < 1500) return;
    MP._homeStairAt = now;
    Net.send({ t: 'stairs', dir: 'down' });
    return;
  }
  if (MP.cave) { MP.askExitCave(); return; }
  if (MapScreen.mpDown) { toast('倒地中无法行动', '#f0463a'); return; }
  // p44：踩到下行石阶可直接下楼，不要求清怪；上行规则保持不变
  const f = MapScreen.fd, me = MP.selfPos;
  const onUp = !!(f && f.stairUp && me && me.x === f.stairUp.x && me.y === f.stairUp.y);
  const onDown = !!(f && f.stairDown && me && me.x === f.stairDown.x && me.y === f.stairDown.y);
  if (MP.mode === 'hall' && onDown && !onUp) {
    MP.stopAttack();
    Net.send({ t: 'stairs', dir: 'down' });
    return;
  }
  const open = MP.stairs && MP.stairs.open;
  if (!open) {
    const left = Object.values(MP.monHP).filter(function (m) { return !m.dead; }).length;
    toast(left ? ('本层还有 ' + left + ' 只魔物未清，石阶尚未显现') : '本层已清 · 正在开启石阶，请稍候', '#e0aa3c');
    return;
  }
  if (MP.mode === 'hall') { Net.send({ t: 'stairs' }); return; }
  const room = MP.room;
  const isHost = room ? room.hostPid === MP.pid : false;
  const votes = (MP.stairs && MP.stairs.votes) ? MP.stairs.votes : [];
  if (isHost) {
    if (votes.length) return;
    Net.send({ t: 'stairs' });
    return;
  }
  if (votes.length && votes.indexOf(MP.pid) < 0) {
    MP.onStairsVote({ by: room ? room.hostPid : '', votes: votes });
    return;
  }
  if (votes.indexOf(MP.pid) >= 0) { toast('已同意上楼 · 等待队友', '#ffe0a0'); return; }
  toast('等待房主发起上楼', '#e0aa3c');
};

/* ---------- 交互 ---------- */
MP.hitPeer = function (cx, cy, view) {
  if (!MP.active || !view) return null;
  let best = null, bd = 1e9;
  for (const id in MP.peers) {
    const p = MP.peers[id];
    if (p.rx == null) continue;
    const sx = view.ox + p.rx * view.z;
    const sy = view.oy + p.ry * view.z;
    const d = Math.hypot(cx - sx, cy - sy);
    if (d < 64 && d < bd) { bd = d; best = p; }
  }
  return best;
};
MP.clickPeer = function (pid) {
  pid = MP.peerKey(pid);
  if (!pid || MP.isSelf(pid)) return;
  if (MP.mode !== 'hall') return;
  /* p67：竞技场地图点击玩家弹交互菜单；普通楼层仍走资料卡 */
  if (MP.arenaMap) { MP.peerMenu(pid); return; }
  // B2：点击玩家先看资料卡，组队/交易/私聊都在资料卡上完成
  if (typeof Social !== 'undefined') { Social.openCard(pid); return; }
  if (MP.team) {
    const mem = (MP.team.members || []).find(function (x) { return x.pid === pid; });
    if (mem) { toast(MP.escName(mem.name) + ' 已在你的队伍中', '#7fe0b0'); return; }
  }
  Net.send({ t: 'teamInvite', pid: pid });
};
/* p67：竞技场地图玩家交互菜单（挑战 / 组队 / 交易 / 资料 / 聊天 / 队伍 PK） */
MP.peerMenu = function (pid) {
  const p = MP.peers[MP.peerKey(pid)];
  if (!p) return;
  const old = document.querySelector('.arena-peer-mask');
  if (old) old.remove();
  const mate = !!(MP.team && p.team && MP.team.id === p.team);
  const lead = !!(MP.team && MP.team.leader === MP.pid);
  /* p85：竞技场 AI 也能作为团队战对手（服务端会按我方人数即时组 2/3/4 人 AI 队） */
  const canPk = lead && !p.pkBusy && (!MP.team || MP.team.id !== p.team) && (!!p.bot || (!!p.leader && !!p.team));
  const hd = heroDef(p.hero);
  const ratio = clamp((p.hp || 0) / Math.max(1, p.hpMax || 1), 0, 1);
  const mask = el('div', 'modal-mask arena-peer-mask show');
  mask.innerHTML =
    '<div class="panel modal arena-peer-panel">' +
      '<div class="ap-head"><b style="color:' + hd.tone + '">' + MP.escName(p.name || '玩家') + '</b>' +
        '<span>Lv.' + (p.level || 1) + ' · ' + (p.bot ? 'AI' : '玩家') + (p.pkBusy ? ' · PK 中' : '') + '</span></div>' +
      '<div class="ap-hp"><i><b style="width:' + (ratio * 100) + '%' + (p.down ? ';background:#7a2a22' : '') + '"></b></i>' +
        '<span>' + fmt(p.hp || 0) + ' / ' + fmt(p.hpMax || 0) + '</span></div>' +
      '<div class="ap-btns">' +
        '<button class="btn gold" data-act="challenge"' + (p.pkBusy || p.down ? ' disabled' : '') + '>挑 战</button>' +
        '<button class="btn" data-act="team"' + (mate ? ' disabled' : '') + '>' + (mate ? '已在队伍' : '组 队') + '</button>' +
        '<button class="btn" data-act="trade"' + (p.pkBusy || p.bot ? ' disabled' : '') + '>交 易</button>' +
        '<button class="btn ghost" data-act="profile">资 料</button>' +
        '<button class="btn ghost" data-act="chat">聊 天</button>' +
        (canPk ? '<button class="btn gold" data-act="teamPk">团队战</button><button class="btn ghost" data-act="pk">KOF</button>' : '') +
      '</div>' +
      '<button class="ap-close" data-act="close">×</button>' +
    '</div>';
  document.getElementById('ui').appendChild(mask);
  lockUI();
  const close = function () {
    if (!mask.parentNode) return;
    hideLayer(mask);
    unlockUI();
    if (typeof Screens !== 'undefined') Screens.removeEsc(close);
  };
  mask.addEventListener('click', function (e) {
    if (e.target === mask || e.target.closest('[data-act="close"]')) { close(); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    Audio2.click();
    close();
    if (act === 'challenge') MP.sendArenaChallenge(pid, p.name);
    else if (act === 'team') Net.send({ t: 'teamInvite', pid: pid });
    else if (act === 'trade') Net.send({ t: 'tradeAsk', pid: pid, card: MP.cardInfo() });
    else if (act === 'profile' && typeof Social !== 'undefined') Social.openCard(pid);
    else if (act === 'chat' && typeof Social !== 'undefined') Social.openChat('dm', pid, p.name);
    else if (act === 'teamPk') Net.send({ t: 'pkChallenge', pid: pid, mode: 'team' });
    else if (act === 'pk') Net.send({ t: 'pkChallenge', pid: pid, mode: 'kof' });
  });
  if (typeof Screens !== 'undefined') Screens.pushEsc(close);
};
MP.selfCell = function () {
  if (MP.selfPos) return MP.selfPos;
  return { x: MapScreen.px, y: MapScreen.py };
};
MP.peerAt = function (x, y) {
  for (const id in MP.peers) {
    const p = MP.peers[id];
    if (!p.down && p.x === x && p.y === y) return p;
  }
  return null;
};
MP.adjacentSpot = function (ent) {
  const me = MP.selfCell();
  const spots = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    .map(function (d) { return { x: ent.x + d[0], y: ent.y + d[1] }; })
    .filter(function (p) {
      if (!walkable(p.x, p.y)) return false;
      const occ = liveEntityAt(p.x, p.y);
      // 物品格可以站（走上去自动拾取），只有活着的魔物/层主挡路
      if (occ && (occ.kind === 'monster' || occ.kind === 'warden')) return false;
      return true;
    });
  let best = null, bestLen = 1e9;
  for (const s of spots) {
    const path = findPath(me.x, me.y, s.x, s.y);
    if (path && path.length < bestLen) { best = s; bestLen = path.length; }
  }
  return best;
};
MP.peerAtAny = function (x, y) {
  for (const id in MP.peers) {
    const p = MP.peers[id];
    if (p.x === x && p.y === y) return p;
  }
  return null;
};
MP.isMate = function (pid) {
  if (!MP.team || !MP.team.members) return false;
  return MP.team.members.some(function (m) { return m.pid === pid; });
};
/* 攻击距离（p26 点击模式）：与服务端 attackRangeOk 同一套规则——只有贴身 1 格能出手。
   不再支持隔格协战/远程白打；站到怪物身边才能打，怪物也会在同一距离反击。 */
MP.attackRange = 1;
MP.canReachMonster = function (st) {
  if (!st) return false;
  const me = MP.selfCell();
  return Math.max(Math.abs(me.x - st.x), Math.abs(me.y - st.y)) <= MP.attackRange;
};
/* p48：点击地图上的洞窟入口，寻路到旁边后打开开洞面板。
   队长消耗钥匙；非队长/没钥匙由 openCaveDialog 与服务端给出提示 */
MP.walkToCaveGate = function (ent) {
  if (!ent) return;
  if (MP.cave) { toast('你已经在洞窟中', '#c8b89a'); return; }
  const me = MP.selfCell();
  if (Math.abs(me.x - ent.x) + Math.abs(me.y - ent.y) <= 1) { MP.openCaveDialog(); return; }
  const spot = MP.adjacentSpot(ent);
  if (spot) { walkTo(spot.x, spot.y, function () { MP.openCaveDialog(); }); return; }
  /* p55：贴身位被玩家/怪物占住或入口在墙角时，退回任意可走相邻格；
     服务端开洞校验到入口的距离为 2 格内，走不到贴身位也能开启 */
  let alt = null, bestLen = 1e9;
  [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
    const x = ent.x + d[0], y = ent.y + d[1];
    if (!walkable(x, y)) return;
    const path = findPath(me.x, me.y, x, y);
    if (path && path.length < bestLen) { bestLen = path.length; alt = { x: x, y: y }; }
  });
  if (alt) { walkTo(alt.x, alt.y, function () { MP.openCaveDialog(); }); return; }
  if (Math.max(Math.abs(me.x - ent.x), Math.abs(me.y - ent.y)) <= 2) { MP.openCaveDialog(); return; }
  toast('洞窟入口被挡住了', '#e0aa3c');
};
MP.walkToInstDoor = function (ent) {
  if (!ent) return;
  if (MP.cave) { toast('你已经在副本中', '#c8b89a'); return; }
  if (MP.team && MP.team.leader !== MP.pid) { toast('只有队长可以开启囚笼石门', '#e0aa3c'); return; }
  if (MapScreen.mpDown) { toast('倒地中无法进入囚笼', '#f0463a'); return; }
  const me = MP.selfCell();
  if (Math.abs(me.x - ent.x) + Math.abs(me.y - ent.y) <= 1) { MP.openInstDialog(ent); return; }
  const spot = MP.adjacentSpot(ent);
  if (spot) { walkTo(spot.x, spot.y, function () { MP.openInstDialog(ent); }); return; }
  let alt = null, bestLen = 1e9;
  [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (d) {
    const x = ent.x + d[0], y = ent.y + d[1];
    if (!walkable(x, y)) return;
    const path = findPath(me.x, me.y, x, y);
    if (path && path.length < bestLen) { bestLen = path.length; alt = { x: x, y: y }; }
  });
  if (alt) { walkTo(alt.x, alt.y, function () { MP.openInstDialog(ent); }); return; }
  if (Math.max(Math.abs(me.x - ent.x), Math.abs(me.y - ent.y)) <= 2) { MP.openInstDialog(ent); return; }
  toast('囚笼石门被挡住了', '#e0aa3c');
};
MP.openInstDialog = function (ent) {
  const idx = clamp(Math.round(ent && ent.instIdx) || 0, 0, 9);
  const def = (typeof INST_DUNGEONS !== 'undefined' && INST_DUNGEONS[idx]) || { name: '囚笼', floor: 8, desc: '' };
  const scrollId = idx + 1;
  const have = countScroll(scrollId);
  if (have <= 0) { toast('缺少「' + scrollName(scrollId) + '」，无法进入' + def.name); return; }
  if (MapScreen.mpDown) { toast('倒地中无法进入囚笼', '#f0463a'); return; }
  /* p65：面板与单机囚笼石门一致，紫色囚笼色调 */
  if (typeof P63 !== 'undefined' && P63.cavePanel) {
    P63.cavePanel({
      title: def.name,
      sub: '副本 · 第 ' + def.floor + ' 层 · 全队同行',
      color: '#c58cff',
      body: def.desc + '。<br>队长消耗 1 张卷轴，全队进入同一个副本；<br>杀光所有怪物后整场刷新，可反复刷资源。',
      cost: { kind: 'scroll', id: scrollId, color: '#c58cff', label: scrollName(scrollId) + ' ×1 · 持有 ' + have },
      hint: '进入消耗 1 张卷轴',
      ok: '进 入 副 本', cancel: '再准备一下',
      onOk: function () { MP.doOpenInst(idx); }
    });
    return;
  }
  Screens.confirm({
    title: def.name,
    sub: scrollName(scrollId) + ' ×1 · 第 ' + def.floor + ' 层副本',
    body: '<div style="text-align:center;font-size:26px;line-height:1.8;color:#e8d8bd">队长消耗 1 张' + scrollName(scrollId) + '，<br>全队进入同一个副本。<br><span style="color:#b69c78">离开后副本内的一切都会重置。</span></div>',
    ok: '进入副本', cancel: '再准备一下',
    onOk: function () { MP.doOpenInst(idx); }
  });
};
MP.scrollBag = function () {
  const o = {};
  for (let i = 1; i <= 10; i++) o[i] = countScroll(i);
  return o;
};
MP.doOpenInst = function (idx) {
  idx = clamp(Math.round(idx) || 0, 0, 9);
  const def = (typeof INST_DUNGEONS !== 'undefined' && INST_DUNGEONS[idx]) || { name: '囚笼' };
  if (MP.team && MP.team.leader !== MP.pid) { toast('只有队长可以开启囚笼石门', '#e0aa3c'); return; }
  if (countScroll(idx + 1) <= 0) { toast('缺少卷轴，无法进入' + def.name, '#e0aa3c'); return; }
  Net.send({ t: 'instOpen', instIdx: idx, scrolls: MP.scrollBag() });
};
MP.walkToDrop = function (ent) {
  if (!ent) return;
  const me = MP.selfCell();
  if (Math.abs(me.x - ent.x) + Math.abs(me.y - ent.y) <= 1) { Net.send({ t: 'take', id: ent.id }); return; }
  const spot = MP.adjacentSpot(ent);
  if (spot) {
    walkTo(spot.x, spot.y, function () { MP.arrive(ent, spot.x, spot.y, CELL.FLOOR); });
  } else {
    walkTo(ent.x, ent.y, function () { arriveAt(ent.x, ent.y); });
  }
};
/* 找不到贴身位时的替代落点：p26 点击模式只允许贴身攻击，不再远程协战 */
MP.walkAndEngage = function (ent, retry) {
  retry = retry || 0;
  const st = MP.monHP[ent.id];
  const me = MP.selfCell();
  if (Math.abs(me.x - ent.x) <= 1 && Math.abs(me.y - ent.y) <= 1) { MP.engage(ent); return; }
  if (MP.canReachMonster(st)) { MP.engage(ent); return; }
  const spot = MP.adjacentSpot(ent);
  if (spot) {
    const path = findPath(me.x, me.y, spot.x, spot.y);
    if (path) { MP.startReachWalk(ent, path); return; }
  }
  // 队友正在路过入口时可能暂时无路可走：短重试，等对方让位后自动开打
  if (retry < 12) {
    if (MP.reachRetry && MP.reachRetry.id === ent.id) return;
    MP.reachRetry = { id: ent.id, timer: setTimeout(function () {
      MP.reachRetry = null;
      if (!MP.active || MP.attackTarget) return;
      const cur = MapScreen.entities.find(function (x) { return x.id === ent.id; });
      if (cur) MP.walkAndEngage(cur, retry + 1);
    }, 700) };
    return;
  }
  toast('需要站到魔物身边才能攻击 · 周围站位被占满，稍后再试', '#e0aa3c');
};
MP.startReachWalk = function (ent, path) {
  if (MP.reachRetry) { clearTimeout(MP.reachRetry.timer); MP.reachRetry = null; }
  startWalk(path, function () {
    if (MP.canReachMonster(MP.monHP[ent.id])) MP.engage(ent);
    else MP.walkAndEngage(ent, 2);
  });
  MP.reachTarget = ent.id;
};
MP.engage = function (ent) {
  const st = MP.monHP[ent.id];
  if (!st || st.dead) { toast('这只魔物已经倒下了'); return; }
  if (!MP.canReachMonster(st)) {
    MP.walkAndEngage(ent); return;
  }
  if (MapScreen.mpDown) { toast('倒地中，无法攻击','#f0463a'); return; }
  // p38：回合制模式点任何怪都进回合制战斗，单人也可以
  // p70：家园固定回合制，玩家大厅模式保持不变
  if (MP.combatMode === 'turn' || MP.home) {
    // 3 格内即使寻路被队友挡住也直接发起，服务端会再校验距离
    const me = MP.selfCell();
    const close = Math.max(Math.abs(me.x - ent.x), Math.abs(me.y - ent.y)) <= 3;
    if (!MP.canReachMonster(st) && !close) {
      MP.walkAndEngage(ent); return;
    }
    if (MP.tbRequested === ent.id) return;
    MP.tbRequested = ent.id;
    MP.stopAttack();
    Net.send({ t: 'tbStart', target: ent.id, tbVer: 2, quick: (MP.home && MP.homeQuick && typeof Homestead !== 'undefined' && Homestead.quickUnlocked && Homestead.quickUnlocked()) ? 1 : 0 });
    toast((MP.team && MP.team.members && MP.team.members.length > 1 ? '全队进入战斗…' : '进入回合制战斗…'), '#ffe0a0');
    setTimeout(function () { if (MP.tbRequested === ent.id) MP.tbRequested = null; }, 4000);
    return;
  }
  MP.attackTarget = ent.id;
  MP.reachTarget = null;
  MP.attackLoop();
};
/* 轮到全队战斗的条件：自己不在战斗中，且至少一名队友同层在线 */
MP.teamBattleReady = function () {
  if (typeof TBB !== 'undefined' && TBB.active) return false;
  if (!MP.team || !MP.team.members) return false;
  const floor = MP.layout ? MP.layout.floor : (MP.floor || 0);
  const mates = MP.team.members.filter(function (m) {
    return m.pid !== MP.pid && m.online !== false && (m.floor || 0) === floor;
  });
  return mates.length >= 1;
};
MP.attackLoop = function () {
  if (MP.attackTimer) { clearTimeout(MP.attackTimer); MP.attackTimer = null; }
  if (!MP.active || !MP.attackTarget) return;
  const id = MP.attackTarget;
  const st = MP.monHP[id];
  if (!st || st.dead) { MP.stopAttack(); return; }
  if (!MP.canReachMonster(st)) { MP.stopAttack(); return; }
  // 地图上的攻击动作与朝向（本地演出，服务端结算仍以 attack 消息为准）
  if (MapScreen.mpDown) { MP.stopAttack(); return; }
  if (MP.selfPos && typeof mapPlayAttack === 'function') {
    const dx = st.x - MP.selfPos.x, dy = st.y - MP.selfPos.y;
    mapPlayAttack(Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'down' : 'up'));
  }
  Net.send({ t: 'attack', target: id });
  const ps = MP.stats();
  const iv = Math.max(300, Math.min(1400, 1000 / Math.max(0.6, ps.spd / 6)));
  MP.attackTimer = setTimeout(MP.attackLoop, iv * 1.06);
};
MP.stopAttack = function () {
  MP.attackTarget = null;
  if (MP.attackTimer) { clearTimeout(MP.attackTimer); MP.attackTimer = null; }
};
MP.arrive = function (ent, x, y, cell) {
  if (MP.attackTarget) MP.stopAttack();
  if (ent) {
    if (ent.kind === 'monster') { MP.engage(ent); return; }
    // 物品/宝箱：服务端结算归属
    if (['gold', 'diamond', 'potion', 'key', 'equip', 'chest', 'tablet', 'scroll', 'mpdrop', 'homeReward'].indexOf(ent.kind) >= 0) {
      Net.send({ t: 'take', id: ent.id });
      return;
    }
  }
  // p46：洞窟踩到传送门即询问离开
  const f = MapScreen.fd;
  if (MP.cave && f && f.portal && f.portal.x === x && f.portal.y === y) { MP.askExitCave(); return; }
  if (cell === CELL.STAIR_UP || cell === CELL.STAIR_DOWN || MP.onStairCell(x, y)) { MP.tryStairs(); }
};

/* ---------- 事件表现 ---------- */
MP.onHit = function (m) {
  const st = MP.monHP[m.target];
  if (st) { st.hp = m.hp; st.maxHp = m.maxHp; }
  const ent = MapScreen.entities && MapScreen.entities.find(function (e) { return e.id === m.target; });
  const x = ent ? (ent.x + 0.5) * TILE : (m.x + 0.5) * TILE;
  const y = ent ? ent.y * TILE + 30 : m.y * TILE + 30;
  const mine = MP.isSelf(m.by);
  floatText(x + (mine ? -18 : 18), y, (m.crit ? '暴击 ' : '') + '-' + fmt(m.dmg), mine ? '#ffe0a0' : '#ff9b6a', m.crit ? 40 : 30);
  burst(x, y + 24, m.crit ? '#ffd06a' : '#ff6a4a', m.crit ? 12 : 6);
  // 攻击者对应的角色特效：自己与队友都按 p.hero 绘制
  let fxHero = S.hero;
  if (!mine) {
    const pp = Object.values(MP.peers).find(function (p) { return MP.peerKey(p.pid) === MP.peerKey(m.by); });
    if (pp) {
      fxHero = pp.hero || 'sheng';
      pp.atk = 1;
      if (ent) {
        const dx = ent.x - pp.x, dy = ent.y - pp.y;
        pp.dir = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'down' : 'up');
      }
    }
  }
  const fxSize = ent && ent.mon && ent.mon.tier >= 2 ? 160 : 122;
  MP.pushFx(fxHero, x, y + 20, fxSize, !!m.crit);
  if (m.crit) { MapScreen.shake = Math.min(9, MapScreen.shake + 4); Audio2.beep(180, 0.09, 'square', 0.07); }
  else if (mine) Audio2.beep(240, 0.05, 'square', 0.04);
};
MP.onHitPlayer = function (m) {
  if (MP.isSelf(m.pid)) {
    S.hp = Math.max(1, m.hp);
    MP.rememberHp();
    floatText(MapScreen.hx, MapScreen.hy - 40, '-' + fmt(m.dmg), '#ff6a4a', 32);
    MapScreen.shake = Math.min(10, MapScreen.shake + 5);
    Audio2.beep(120, 0.08, 'sawtooth', 0.06);
    updateHUD();
  } else {
    const list = Object.values(MP.peers);
    const p = list.find(function (x) { return MP.peerKey(x.pid) === MP.peerKey(m.pid); }) || list[0];
    if (p) {
      floatText(p.rx, p.ry - 40, '-' + fmt(m.dmg), '#ff6a4a', 28);
      p.hp = m.hp; p.hpMax = m.hpMax;
      MP.updateHud();
    }
  }
};
MP.onStrike = function (m) {
  const st = MP.monHP[m.id];
  if (!st) return;
  burst((st.x + 0.5) * TILE, st.y * TILE + 46, 'rgba(255,120,80,.9)', 6);
};
MP.onRespawn = function (m) {
  if (!m || !m.id) return;
  // p43：同一只魔物的重生只提示一次（服务端 2 秒内重复广播时忽略）
  MP.seenRespawn = MP.seenRespawn || {};
  const now = Date.now();
  if (MP.seenRespawn[m.id] && now - MP.seenRespawn[m.id] < 2000) return;
  MP.seenRespawn[m.id] = now;
  MP.dead.delete(m.id);
  const st = MP.monHP[m.id];
  if (st) {
    st.dead = false; st.hp = m.hp; st.maxHp = m.maxHp;
    st.respawnAt = 0; st.deadAt = 0; st.first = false;
  }
  const ent = MapScreen.entities && MapScreen.entities.find(function (e) { return e.id === m.id; });
  if (ent && ent.mon) { ent.mon.hp = m.hp; ent.mon.maxHp = m.maxHp; ent.mon.hpMax = m.maxHp; }
  toast('魔物重生 · ' + (m.name || '') + '（重生收益 60% 金币）', '#e0aa3c');
};
MP.seenKills = {};
MP.onKill = function (m) {
  if (!m || !m.id) return;
  // p43：同一次击杀的去重键，服务端重复广播时只提示一次
  const killKey = m.id + ':' + (m.deadAt || 0);
  const dup = !!MP.seenKills[killKey];
  MP.seenKills[killKey] = Date.now();
  const keys = Object.keys(MP.seenKills);
  if (keys.length > 200) keys.slice(0, keys.length - 200).forEach(function (k) { delete MP.seenKills[k]; });
  MP.dead.add(m.id);
  const st = MP.monHP[m.id];
  if (st) { st.dead = true; st.respawnAt = m.respawnAt || 0; st.deadAt = m.deadAt || 0; }
  MP.stopAttack();
  // 回合制结算面板已经展示战果，同一次战斗击杀不再重复弹击杀提示
  if (dup || (m.viaBattle && typeof TBB !== 'undefined' && TBB.active)) return;
  const name = m.name || '魔物';
  // 击杀强化反馈：击杀者角色特效放大一档
  let killHero = S.hero;
  if (!MP.isSelf(m.owner)) {
    const pp = Object.values(MP.peers).find(function (p) { return MP.peerKey(p.pid) === MP.peerKey(m.owner); });
    if (pp) killHero = pp.hero || 'sheng';
  }
  MP.pushFx(killHero, (m.x + 0.5) * TILE, m.y * TILE + 54, 130, false, true);
  const firstTxt = m.first === false ? ' · 本轮首杀奖励已用尽，仅金币' : '';
  if (m.drops && m.drops.length) toast('击杀 ' + name + ' · 战利品已掉落' + firstTxt, MP.isSelf(m.owner) ? '#ffe0a0' : '#c8b89a');
  else toast('击杀 ' + name, MP.isSelf(m.owner) ? '#ffe0a0' : '#c8b89a');
  burst((m.x + 0.5) * TILE, m.y * TILE + 40, '#ffd590', 20);
  Audio2.coin();
  updateHUD();
};
MP.applyLoot = function (items, from) {
  if (!items || !items.length) return;
  const names = [];
  for (const it of items) {
    // p49 G2：联机钱包在线时货币由服务端结算并单独推送，物品清单里不再本地加钱
    if (it.kind === 'gold') { if (!MP.walletActive()) { addGold(it.count || 0); names.push('金币 +' + fmt(it.count || 0)); } continue; }
    if (it.kind === 'diamond') { if (!MP.walletActive()) { addDiamond(it.count || 0); names.push('钻石 +' + (it.count || 0)); } continue; }
    else if (it.kind === 'potion') { addPotion(it.id || 0, it.count || 1); names.push(potionDef(it.id || 0).name + ' ×' + (it.count || 1)); }
    else if (it.kind === 'key') { addKey(it.id || 1, it.count || 1); names.push(keyLabel(it.id || 1) + ' ×' + (it.count || 1)); }
    else if (it.kind === 'equip') {
      /* p66：拍卖 / 邮件退回的装备必须保留强化与词条，不能重新随机 */
      const ex = {};
      if (it.uid != null) ex.uid = it.uid;
      if (it.enh != null) ex.enh = Math.max(0, Math.min(10, Math.round(Number(it.enh) || 0)));
      if (Array.isArray(it.affixes)) ex.affixes = it.affixes;
      addEquip(it.tplId, it.stats || undefined, ex);
      names.push('装备「' + eqTpl(it.tplId).name + '」');
    }
    else if (it.kind === 'exp') { S.exp = (S.exp || 0) + (it.count || 0); names.push('经验 +' + fmt(it.count || 0)); }
    else if (it.kind === 'chest') { addChest(it.level || 1, 1); names.push('宝箱 Lv' + (it.level || 1)); }
    else if (it.kind === 'tablet') { addTablet(it.idx || 0); names.push('石板'); }
    else if (it.kind === 'scroll') { addScroll(it.id || 1, it.count || 1); names.push('囚笼卷轴'); }
  }
  if (!names.length) return;
  save();
  updateHUD();
  toast('获得 ' + names.join(' · '), '#ffd88a');
  // 背包变化后同步属性给服务端
  MP.sendStats(false);
  /* p61.1：装备类战利品立刻写入服务端账本，避免刷新后只剩金币 */
  if (items.some(function (it) { return it && it.kind === 'equip'; })) MP.syncInventory();
};

/* ---------- p61.1：服务端装备账本 ---------- */
MP.lastInvUids = new Set();
MP._invSig = '';
MP.invSnapshot = function () {
  const items = [];
  if (typeof SLOTS === 'undefined') return items;
  SLOTS.forEach(function (slot) {
    const it = S.equipped[slot];
    if (it && it.tplId != null) {
      items.push({ uid: it.uid, tplId: it.tplId, enh: it.enh || 0, stats: it.stats, affixes: it.affixes || [], slot: slot });
    }
  });
  (S.bag || []).forEach(function (b) {
    if (b && b.kind === 'equip' && b.tplId != null && b.uid) {
      items.push({ uid: b.uid, tplId: b.tplId, enh: b.enh || 0, stats: b.stats, affixes: b.affixes || [], slot: '' });
    }
  });
  return items;
};
MP.invSig = function (items) {
  return (items || []).map(function (it) { return String(it.uid) + ':' + it.tplId + ':' + (it.enh || 0) + ':' + (it.slot || ''); }).sort().join('|');
};
MP.syncInventory = function (extraRemoved) {
  if (!Net.connected || !MP.helloDone) return false;
  const items = MP.invSnapshot();
  const sig = MP.invSig(items);
  MP._invSig = sig;
  const now = new Set(items.map(function (it) { return String(it.uid); }));
  const removed = [];
  MP.lastInvUids.forEach(function (uid) { if (!now.has(uid)) removed.push(uid); });
  (extraRemoved || []).forEach(function (uid) { const k = String(uid); if (!now.has(k) && removed.indexOf(k) < 0) removed.push(k); });
  MP.lastInvUids = now;
  Net.send({ t: 'invSync', items: items, removed: removed });
  return true;
};
MP.scheduleInvSync = function () {
  if (!Net.connected || !MP.helloDone || MP._invTimer) return;
  const items = MP.invSnapshot();
  if (MP.invSig(items) === MP._invSig) return;
  MP._invTimer = setTimeout(function () {
    MP._invTimer = 0;
    MP.syncInventory();
  }, 1200);
};
MP.applyServerInventory = function (m) {
  if (!m || !Array.isArray(m.items)) return;
  const local = new Set();
  if (typeof SLOTS !== 'undefined') {
    SLOTS.forEach(function (slot) {
      const it = S.equipped[slot];
      if (it && it.uid != null) local.add(String(it.uid));
    });
  }
  (S.bag || []).forEach(function (b) { if (b && b.uid != null) local.add(String(b.uid)); });
  let changed = false;
  const wantEquip = [];
  for (const it of m.items) {
    if (!it || it.uid == null || it.tplId == null) continue;
    const uid = String(it.uid);
    MP.lastInvUids.add(uid);
    if (!local.has(uid)) {
      let tpl = null;
      try { tpl = eqTpl(it.tplId); } catch (e) {}
      if (!tpl) continue;
      addStack({
        kind: 'equip', tplId: it.tplId,
        stats: it.stats || equipStats(tpl),
        enh: it.enh || 0, uid: it.uid,
        affixes: (Array.isArray(it.affixes) && it.affixes.length) ? it.affixes :
          (typeof BuffEngine !== 'undefined' ? BuffEngine.rollAffixes(tpl.rarity || 0) : []),
        count: 1
      });
      local.add(uid);
      changed = true;
    }
    if (it.slot && typeof S.equipped !== 'undefined' && !S.equipped[it.slot]) wantEquip.push(uid);
  }
  // 服务端记录为「已穿戴」的装备，在本地对应槽位为空时补穿回去
  for (const uid of wantEquip) {
    if (typeof S.equipped !== 'undefined' && S.equipped[itSlotOf(uid)]) continue;
    const idx = (S.bag || []).findIndex(function (b) { return b && b.kind === 'equip' && String(b.uid) === uid; });
    if (idx >= 0 && equipFromBag(idx)) changed = true;
  }
  function itSlotOf(uid) {
    for (const it of m.items) if (it && String(it.uid) === uid) return it.slot;
    return '';
  }
  if (changed) {
    try { save(); } catch (e) {}
    if (typeof updateHUD === 'function') updateHUD();
    if (MP.active && MP.sendStats) MP.sendStats(true);
    MP.syncInventory();
  }
};
MP.onDown = function (m) {
  MP.stopAttack();
  if (MP.isSelf(m.pid)) {
    MapScreen.mpDown = true;
    MapScreen.reviveAt = 0;
    S.hp = 0;
    MP.rememberHp();
    MP.showDownBanner(true);
    updateHUD();
  } else {
    // p49 hotfix：倒地提示只在队伍内广播，不打扰同层其他玩家
    const mate = !!(MP.team && Array.isArray(MP.team.members) && MP.team.members.some(function (x) { return x.pid === m.pid; }));
    if (mate) toast('队友倒下了 · 8 秒后会在队长身边复苏（50% 生命）', '#f0463a');
  }
};
MP.onRevive = function (m) {
  if (MP.isSelf(m.pid)) {
    MapScreen.mpDown = false;
    MapScreen.reviveAt = Date.now();
    S.hp = m.hp;
    MP.rememberHp();
    MP.showDownBanner(false);
    /* p63：服务端下发复苏位置（队长身边），客户端立即归位，避免还停在入口 */
    if (m.x != null && m.y != null) {
      MapScreen.walking = false;
      MapScreen.queue = [];
      MapScreen.onArrive = null;
      S.px = m.x; S.py = m.y;
      MapScreen.px = m.x; MapScreen.py = m.y;
      MapScreen.hx = (m.x + 0.5) * TILE;
      MapScreen.hy = (m.y + 0.5) * TILE;
      if (MP.selfPos) { MP.selfPos.x = m.x; MP.selfPos.y = m.y; }
    }
    toast(m.auto ? '你在队长身边重新站了起来（50% 生命）' : '你重新站了起来', '#7fe0b0');
    updateHUD();
  } else {
    const p = MP.peers[m.pid];
    if (p) {
      p.down = false;
      p.reviveAt = Date.now();
      if (m.hp != null) p.hp = m.hp;
      if (m.hpMax != null) p.hpMax = m.hpMax;
      if (m.x != null && m.y != null) {
        p.x = m.x; p.y = m.y;
        p.rx = (m.x + 0.5) * TILE;
        p.ry = (m.y + 0.5) * TILE;
      }
    }
    const mate = !!(MP.team && Array.isArray(MP.team.members) && MP.team.members.some(function (x) { return x.pid === m.pid; }));
    if (mate) toast('队友已复苏', '#7fe0b0');
  }
};
MP.showDownBanner = function (show) {
  if (!MapScreen.root) return;
  if (!show) {
    if (MP.downBanner) { MP.downBanner.remove(); MP.downBanner = null; }
    return;
  }
  if (MP.downBanner && MP.downBanner.isConnected) return;
  const div = document.createElement('div');
  div.className = 'mp-down';
  div.innerHTML = '<div class="mp-down-t">你 已 倒 下</div>' +
    '<div class="mp-down-s">约 8 秒后在队长身边复苏（50% 生命）</div>' +
    '<div class="mp-down-rev">队友也可用回春诀 / 还魂丹立即救起</div>';
  MapScreen.root.appendChild(div);
  MP.downBanner = div;
};

/* ---------- 上楼投票 ---------- */
MP.onStairsVote = function (m) {
  const votes = m.votes || [];
  if (!votes.length) {
    toast('上楼被拒绝，继续在本层探索','#e0aa3c');
    MP.updateHud();
    return;
  }
  MP.updateHud();
  if (MP.isSelf(m.by)) {
    toast('已发起上楼 · 等待队友同意','#ffe0a0');
    return;
  }
  // 队友发起：弹确认框
  Screens.confirm({
    title: '队 友 发 起 上 楼',
    sub: '当前第 ' + (MP.layout ? MP.layout.floor : S.floor) + ' 层已清',
    body: '<div style="text-align:center;font-size:27px;line-height:1.8;color:#e8d8bd">同意后两人一起进入下一层。<br>本层未拾取的物品会留在原地。</div>',
    ok: '同 意', cancel: '再 探 索 一 会',
    onOk: function () { Net.send({ t: 'stairsVote', agree: true }); },
    onCancel: function () { Net.send({ t: 'stairsVote', agree: false }); }
  });
};

/* ---------- 离开 ---------- */
MP.teardownFloor = function () {
  MP.stopAttack();
  // Phase C：离开楼层/回大厅时关闭回合制战斗界面
  if (typeof TBB !== 'undefined' && TBB.active) TBB.close(true);
  MP.tbRequested = null;
  MP.active = false;
  MP.room = null; MP.layout = null; MP.snap = null; MP.stairs = null;
  MP.cave = false;
  MP.arenaMap = false;
  MP.closeCaveDialog();
  MP.peers = {}; MP.dead = new Set(); MP.taken = new Set(); MP.monHP = {};
  MP.fx = []; MP.dropEnts = new Map(); MP.floorCount = 0; MP.homeFx = [];
  MP.attackTarget = null; MP.selfPos = null; MP.floor = 0; MP.hud = null;
  if (MP.downBanner) { MP.downBanner.remove(); MP.downBanner = null; }
  MapScreen.mpDown = false;
  MapScreen.reviveAt = 0;
  /* p63：离开楼层/重开界面时清掉排队兜底计时器 */
  if (MP.queueTimer) { clearTimeout(MP.queueTimer); MP.queueTimer = 0; }
  if (MP.queueCancelTimer) { clearInterval(MP.queueCancelTimer); MP.queueCancelTimer = 0; }
  MP.queued = null;
  if (MapScreen.root) {
    const hud = MapScreen.root.querySelector('.mp-hud');
    if (hud) hud.remove();
  }
  const sw = document.querySelector('.mp-switch');
  if (sw) sw.remove();
  if (typeof Social !== 'undefined' && Social.unmountLobbyChat) Social.unmountLobbyChat();
  // 恢复单机现场并落盘（联机期间 save 被跳过）
  if (MP.soloPos) {
    S.px = MP.soloPos.px; S.py = MP.soloPos.py;
    S.floor = MP.soloPos.floor; S.hp = MP.soloPos.hp;
    S.inDungeon = MP.soloPos.inDungeon || null;
    MP.soloPos = null;
  }
  /* p55：离开联机楼层后清掉刷新血量缓存，避免下次正常进层误带旧残血 */
  MP.clearHp();
  if (S.started) save();
};
MP.leaveFloorToHall = function () {
  if (MP.mode !== 'hall') { MP.leave(); return; }
  MP.away = false;
  MP.clearSession();
  MP.queued = null;
  if (MP.clearPkPending) MP.clearPkPending();
  Net.send({ t: 'leaveFloor' });
  MP.teardownFloor();
  MP.inLobby = true;
  MP.renderHall();
  toast('已回到大厅', '#c8b89a');
};
MP.leave = function (toTitle) {
  MP.stopAttack();
  MP.clearSession();
  MP.resuming = false;
  if (MP.clearPkPending) MP.clearPkPending();
  try { Net.send({ t: 'leave' }); } catch (e) {}
  const wasHall = MP.mode === 'hall';
  MP.reset();
  /* p57：标记已主动离开，清掉待执行/待重连意图；此后迟到的楼层消息一律忽略 */
  MP.away = true;
  MP.pending = null;
  MP.reconnectFloor = 0;
  MP.reconnectCode = 0;
  // p42：明确断开联机连接，避免从主页又被自动重连拉回大厅
  setTimeout(function () { try { if (typeof Net.close === 'function') Net.close(); } catch (e) {} }, 120);
  if (toTitle) Screens.title(); else Screens.home();
  toast(wasHall ? '已退出联机大厅' : '已离开联机房间');
};
MP.reset = function () {
  MP.teardownFloor();
  MP.inLobby = false;
  MP.team = null; MP.queued = null; MP.code = null;
  MP.pendingFloor = 0; MP.resuming = false;
  MP.pending = null; MP.reconnectFloor = 0; MP.reconnectCode = 0;
};
