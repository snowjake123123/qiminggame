/* p71：举报与屏蔽闭环（服务端权威）
   - 举报单与证据落盘：分类（辱骂/广告/作弊/其他）+ 补充说明 + 最近 N 条相关聊天快照
   - 限频：同举报人 30 秒 1 单、同一目标 10 分钟去重、每人每日上限
   - 阈值：窗口内被不同举报人累计达到阈值，自动临时限制世界频道发言与交易 N 分钟
   - 到期自动解除（惰性判定 + tick 清理），限制状态通过 moderationState 下发
   - 管理查询：仅 127.0.0.1 + QM_ADMIN_TOKEN（同 /admin/wallet），GET 列表/详情，POST 处理状态
   - 屏蔽复用 social 已有的双向拦截；本模块只负责举报与临时限制 */
const fs = require('fs');
const path = require('path');
const store = require('./store');

const STATE_FILE = 'moderation.json';
const REPORT_KEEP = 3000;
const DUP_MS = 10 * 60 * 1000;          // 同一举报人对同一目标 10 分钟去重
const CATS = { abuse: '辱骂', ads: '广告', cheat: '作弊', other: '其他' };
const LEGACY_CAT = [
  { words: ['辱骂', '言语', '骂'], cat: 'abuse' },
  { words: ['广告', '刷屏', '推销'], cat: 'ads' },
  { words: ['作弊', '漏洞', '外挂', '脚本'], cat: 'cheat' }
];
const STATUSES = ['pending', 'processing', 'done', 'rejected'];

function int(v) { return Math.round(Number(v) || 0); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function dayKey(ts) {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
}
function clean(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max || 120);
}
function threadKey(a, b) { return a < b ? a + '|' + b : b + '|' + a; }
function isBot(pid) { return !pid || /^ai[_:]/.test(String(pid)); }
function numEnv(name, def) {
  const v = Math.round(Number(process.env[name]));
  return Number.isFinite(v) && v > 0 ? v : def;
}
function catOf(raw, legacy) {
  const c = String(raw || '').toLowerCase();
  if (CATS[c]) return c;
  const text = String(legacy || '');
  for (const row of LEGACY_CAT) {
    if (row.words.some(function (w) { return text.indexOf(w) >= 0; })) return row.cat;
  }
  return 'other';
}

class Moderation {
  constructor(opts) {
    opts = opts || {};
    this.hall = opts.hall || null;
    this.notifier = opts.notify || null;
    this.dataDir = opts.dataDir || store.DATA_DIR;
    this.file = path.join(this.dataDir, STATE_FILE);
    this.now = typeof opts.now === 'function' ? opts.now : function () { return Date.now(); };
    const cfg = opts.config || {};
    this.threshold = clamp(int(cfg.threshold) || numEnv('QM_REPORT_THRESHOLD', 3), 1, 100);
    this.windowMs = clamp(int(cfg.windowMs) || numEnv('QM_REPORT_WINDOW_H', 72) * 3600000, 60000, 30 * 86400000);
    this.muteMs = clamp(int(cfg.muteMs) || numEnv('QM_REPORT_MUTE_MIN', 30) * 60000, 60000, 7 * 86400000);
    this.gapMs = clamp(int(cfg.gapMs) || numEnv('QM_REPORT_GAP_MS', 30000), 1000, 3600000);
    this.dailyMax = clamp(int(cfg.dailyMax) || numEnv('QM_REPORT_DAILY_MAX', 10), 1, 200);
    this.evidenceMax = clamp(int(cfg.evidenceMax) || numEnv('QM_REPORT_EVIDENCE_MAX', 20), 1, 50);
    this.seq = 0;
    this.reports = [];
    this.punishments = {};        // pid -> { until, at, minutes, reason, reportId }
    this.reporterDay = {};        // pid -> { day, n }
    this.load();
  }

  /* ---------- 持久化 ---------- */
  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.seq = Math.max(0, int(raw.seq));
        this.reports = Array.isArray(raw.reports) ? raw.reports : [];
        this.punishments = raw.punishments && typeof raw.punishments === 'object' ? raw.punishments : {};
        this.reporterDay = raw.reporterDay && typeof raw.reporterDay === 'object' ? raw.reporterDay : {};
      }
    } catch (e) {
      this.reports = []; this.punishments = {}; this.reporterDay = {};
    }
  }
  save() {
    const tmp = this.file + '.tmp';
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({
        seq: this.seq, reports: this.reports,
        punishments: this.punishments, reporterDay: this.reporterDay
      }));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('[moderation] 落盘失败', e.message);
    }
  }
  flush() { this.save(); }
  stats() {
    const by = {};
    for (const r of this.reports) by[r.status || 'pending'] = (by[r.status || 'pending'] || 0) + 1;
    let muted = 0;
    const now = this.now();
    for (const pid of Object.keys(this.punishments)) {
      if (Number(this.punishments[pid].until) > now) muted++;
    }
    return { reports: this.reports.length, byStatus: by, muted: muted, threshold: this.threshold, muteMinutes: Math.round(this.muteMs / 60000) };
  }

  /* ---------- 限制状态 ---------- */
  remaining(pid) {
    const p = this.punishments[String(pid || '')];
    if (!p) return 0;
    const left = Number(p.until) - this.now();
    if (left <= 0) {
      delete this.punishments[String(pid)];
      this.save();
      console.log('[moderation] 到期自动解除 pid=' + pid);
      return 0;
    }
    return left;
  }
  isMuted(pid) { return this.remaining(pid) > 0; }
  mute(pid, minutes, reason, reportId) {
    const key = String(pid || '');
    if (!key) return 0;
    const mins = clamp(int(minutes) || Math.round(this.muteMs / 60000), 1, 7 * 1440);
    const until = Math.max(Number((this.punishments[key] || {}).until) || 0, this.now() + mins * 60000);
    this.punishments[key] = {
      until: until, at: this.now(), minutes: mins,
      reason: String(reason || 'report').slice(0, 60), reportId: String(reportId || '')
    };
    this.save();
    console.log('[moderation] 临时限制 pid=' + key + ' ' + mins + ' 分钟 reason=' + this.punishments[key].reason);
    return until;
  }
  unmute(pid) {
    const key = String(pid || '');
    if (!this.punishments[key]) return false;
    delete this.punishments[key];
    this.save();
    return true;
  }
  muteState(pid) {
    const left = this.remaining(pid);
    const p = this.punishments[String(pid || '')] || null;
    return {
      t: 'moderationState', muted: left > 0, leftMs: left,
      until: left > 0 ? Number(p.until) : 0, minutes: left > 0 ? Math.ceil(left / 60000) : 0
    };
  }
  /* 世界频道发言拦截：队伍 / 私聊不受影响，与屏蔽（social.isBlocked）互补 */
  checkChat(session, msg) {
    if (!session || !session.pid) return false;
    const ch = msg && (msg.ch === 'team' || msg.ch === 'dm') ? msg.ch : 'world';
    if (ch !== 'world') return false;
    const left = this.remaining(session.pid);
    if (left <= 0) return false;
    const mins = Math.max(1, Math.ceil(left / 60000));
    session.conn.send({ t: 'chatErr', code: 'muted', msg: '因举报被临时限制世界频道发言，剩余 ' + mins + ' 分钟' });
    session.conn.send(this.muteState(session.pid));
    return true;
  }
  /* 交易拦截：发起与接受都校验，返回 true 表示已拦下 */
  checkTrade(session) {
    if (!session || !session.pid) return false;
    const left = this.remaining(session.pid);
    if (left <= 0) return false;
    const mins = Math.max(1, Math.ceil(left / 60000));
    const text = '因举报被临时限制交易，剩余 ' + mins + ' 分钟';
    session.conn.send({ t: 'tradeErr', code: 'muted', msg: text });
    session.conn.send({ t: 'notice', msg: text });
    session.conn.send(this.muteState(session.pid));
    return true;
  }

  /* ---------- 证据：服务端聊天快照 ---------- */
  evidence(targetPid, reporterPid, quote) {
    const target = String(targetPid || '');
    const reporter = String(reporterPid || '');
    const social = this.hall && this.hall.social;
    const out = [];
    const seen = {};
    const push = function (m, ch) {
      if (!m || !m.from || !m.text) return;
      const key = (m.id || '') + '|' + (m.ts || 0);
      if (seen[key]) return;
      seen[key] = 1;
      out.push({
        ts: Number(m.ts) || 0, ch: ch,
        from: { pid: String(m.from.pid || ''), name: clean(m.from.name || '玩家', 12) },
        to: m.to ? String(m.to) : '',
        text: clean(m.text, 200)
      });
    };
    if (social) {
      const isRelated = function (m) {
        return m.from && (m.from.pid === target || m.from.pid === reporter);
      };
      for (const m of (social.world || [])) if (isRelated(m)) push(m, 'world');
      const dm = social.dms && social.dms.get ? social.dms.get(threadKey(reporter, target)) : null;
      for (const m of (dm || [])) push(m, 'dm');
      const me = this.hall.players && this.hall.players.get(reporter);
      const team = me && me.teamId && social.teams ? social.teams.get(me.teamId) : null;
      for (const m of (team || [])) if (isRelated(m)) push(m, 'team');
    }
    out.sort(function (a, b) { return a.ts - b.ts; });
    const list = out.slice(-this.evidenceMax);
    const q = clean(quote, 200);
    if (q) list.push({
      ts: this.now(), ch: 'quote',
      from: { pid: reporter, name: clean((this.hall && this.hall.players && this.hall.players.get(reporter) || {}).name || '举报人', 12) },
      to: target, text: q
    });
    return list.slice(-this.evidenceMax);
  }

  /* ---------- 举报 ---------- */
  /* p75b：目标校验兜底 = 在线大厅名单 ∪ 账号档案存在
     - 在线名单取 social.sessions()，覆盖「在主页/大厅、未进入楼层或房间」的玩家
     - 档案取 store.allProfiles()，覆盖「已离线但账号真实存在」的玩家
     资料卡举报与聊天举报都走 moderation.report，因此共用本方法；
     昵称按 在线对象 → 在线会话 → 账号档案 依次回退，避免旧账号昵称为空时被判成不存在 */
  resolveTarget(pid) {
    const key = String(pid || '');
    if (!key) return null;
    const online = this.hall && this.hall.players ? this.hall.players.get(key) : null;
    let session = null;
    const social = this.hall && this.hall.social;
    if (social && typeof social.sessions === 'function') {
      for (const s of social.sessions()) {
        if (s && String(s.pid) === key) { session = s; break; }
      }
    }
    const prof = store.allProfiles()[key] || null;
    if (!online && !session && !prof) return null;
    return {
      pid: key,
      online: !!(online || session),
      prof: prof,
      name: clean((online && online.name) || (session && session.name) || (prof && prof.name) || '', 12)
    };
  }
  countRecent(target, exceptReporter) {
    const since = this.now() - this.windowMs;
    const seen = {};
    for (const r of this.reports) {
      if (!r || String(r.target) !== String(target)) continue;
      if (Number(r.ts) < since) continue;
      if (r.status === 'rejected') continue;
      if (exceptReporter && String(r.from) === String(exceptReporter)) continue;
      seen[String(r.from)] = 1;
    }
    return Object.keys(seen).length;
  }
  report(session, msg) {
    msg = msg || {};
    const reporter = session && session.pid ? String(session.pid) : '';
    const target = String(msg.pid || msg.target || '');
    const send = function (obj) { if (session && session.conn) session.conn.send(obj); };
    if (!reporter) return send({ t: 'reportAck', ok: false, code: 'NO_LOGIN', msg: '请先登录' });
    if (!target || target === reporter || isBot(target)) return send({ t: 'reportAck', ok: false, code: 'BAD_TARGET', msg: '举报对象无效' });
    /* p75b：在线大厅名单 ∪ 账号档案存在，任一命中即视为合法目标 */
    const targetInfo = this.resolveTarget(target);
    if (!targetInfo) return send({ t: 'reportAck', ok: false, code: 'BAD_TARGET', msg: '举报对象不存在' });
    const targetOnline = this.hall && this.hall.players ? this.hall.players.get(target) : null;
    const now = this.now();
    /* 限频：同一举报人最小间隔 / 每日上限 / 同目标去重 */
    const day = dayKey(now);
    let rc = this.reporterDay[reporter];
    if (!rc || rc.day !== day) { rc = { day: day, n: 0 }; this.reporterDay[reporter] = rc; }
    if (rc.n >= this.dailyMax) return send({ t: 'reportAck', ok: false, code: 'LIMIT', msg: '今日举报次数已达上限' });
    for (let i = this.reports.length - 1; i >= 0 && i >= this.reports.length - 40; i--) {
      const r = this.reports[i];
      if (!r || String(r.from) !== reporter) continue;
      if (now - Number(r.ts) < this.gapMs) return send({ t: 'reportAck', ok: false, code: 'RATE', msg: '举报太频繁，请稍后再试' });
      if (String(r.target) === target && now - Number(r.ts) < DUP_MS) {
        return send({ t: 'reportAck', ok: false, code: 'DUP', msg: '已收到你对这位玩家的举报，请等待处理' });
      }
      break;
    }
    const cat = catOf(msg.cat, msg.reason);
    const note = clean(msg.note || msg.text || '', 120);
    const quote = clean(msg.quote || '', 200);
    const entry = {
      id: 'r' + (++this.seq), ts: now,
      from: reporter, fromName: clean((this.hall && this.hall.players && this.hall.players.get(reporter) || {}).name || (session && session.name) || '', 12),
      target: target, targetName: targetInfo.name,
      cat: cat, reason: CATS[cat], note: note,
      floor: Number(session.floorNum) || 0,
      evidence: this.evidence(target, reporter, quote),
      status: 'pending', handledAt: 0, handledBy: '', handleNote: '', muteApplied: false, muteUntil: 0
    };
    this.reports.push(entry);
    if (this.reports.length > REPORT_KEEP) this.reports = this.reports.slice(-Math.round(REPORT_KEEP * 0.9));
    rc.n += 1;
    /* 阈值：同一目标窗口内不同举报人数量达到阈值 → 临时限制（已有生效限制则不重复延长） */
    let muted = false;
    if (this.remaining(target) <= 0) {
      const distinct = this.countRecent(target, reporter) + 1;
      if (distinct >= this.threshold) {
        entry.muteApplied = true;
        entry.muteUntil = this.mute(target, Math.round(this.muteMs / 60000), 'report-threshold:' + distinct, entry.id);
        muted = true;
      }
    }
    this.save();
    console.log('[moderation] report id=' + entry.id + ' from=' + reporter + ' target=' + target + ' cat=' + cat +
      ' evidence=' + entry.evidence.length + ' muted=' + muted);
    send({ t: 'reportAck', ok: true, code: 'OK', id: entry.id });
    if (muted) {
      const payload = this.muteState(target);
      if (this.notifier) {
        try { this.notifier(target, payload); } catch (e) { console.error('[moderation] notify failed', e.message); }
      } else if (targetOnline && targetOnline.send) {
        try { targetOnline.send(payload); } catch (e) {}
      }
    }
    return entry;
  }

  /* ---------- 管理查询 ---------- */
  listReports(filter) {
    filter = filter || {};
    const status = STATUSES.indexOf(String(filter.status || '')) >= 0 ? String(filter.status) : '';
    const target = String(filter.target || '');
    const limit = clamp(int(filter.limit) || 50, 1, 200);
    const out = [];
    for (let i = this.reports.length - 1; i >= 0 && out.length < limit; i--) {
      const r = this.reports[i];
      if (!r) continue;
      if (status && (r.status || 'pending') !== status) continue;
      if (target && String(r.target) !== target) continue;
      out.push({
        id: r.id, ts: r.ts, from: r.from, fromName: r.fromName,
        target: r.target, targetName: r.targetName,
        cat: r.cat, reason: r.reason, note: r.note, floor: r.floor,
        status: r.status || 'pending', handledAt: r.handledAt || 0,
        handledBy: r.handledBy || '', handleNote: r.handleNote || '',
        muteApplied: !!r.muteApplied, evidenceCount: (r.evidence || []).length
      });
    }
    return out;
  }
  detail(id) {
    const key = String(id || '');
    const r = this.reports.find(function (x) { return x && x.id === key; });
    if (!r) return null;
    const now = this.now();
    const p = this.punishments[String(r.target)] || null;
    return {
      report: r,
      punishment: p && Number(p.until) > now
        ? { pid: r.target, until: p.until, leftMs: Number(p.until) - now, minutes: Math.ceil((Number(p.until) - now) / 60000), reason: p.reason }
        : null
    };
  }
  updateStatus(id, status, note, by) {
    const key = String(id || '');
    const st = String(status || '');
    if (STATUSES.indexOf(st) < 0) return { ok: false, code: 'BAD_STATUS' };
    const r = this.reports.find(function (x) { return x && x.id === key; });
    if (!r) return { ok: false, code: 'NOT_FOUND' };
    r.status = st;
    r.handledAt = this.now();
    r.handledBy = clean(by || 'admin', 24);
    r.handleNote = clean(note || '', 200);
    this.save();
    console.log('[moderation] handle id=' + key + ' status=' + st + ' by=' + r.handledBy);
    return { ok: true, id: key, status: st, note: r.handleNote };
  }
  activePunishments() {
    const now = this.now();
    const out = [];
    for (const pid of Object.keys(this.punishments)) {
      const p = this.punishments[pid];
      if (!p || Number(p.until) <= now) continue;
      out.push({ pid: pid, until: p.until, leftMs: Number(p.until) - now, minutes: Math.ceil((Number(p.until) - now) / 60000), reason: p.reason || '' });
    }
    out.sort(function (a, b) { return b.until - a.until; });
    return out;
  }
  tick() {
    const now = this.now();
    let changed = false;
    for (const pid of Object.keys(this.punishments)) {
      if (Number(this.punishments[pid].until) <= now) {
        delete this.punishments[pid];
        changed = true;
        console.log('[moderation] 到期自动解除 pid=' + pid);
      }
    }
    if (changed) this.save();
  }

  /* ---------- 管理 HTTP（仅 127.0.0.1 + token） ---------- */
  admin(req, res) {
    const sendJSON = function (code, obj) {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    const remote = String((req.socket && req.socket.remoteAddress) || '');
    if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
      return sendJSON(403, { ok: false, error: '仅允许本机访问' });
    }
    const token = process.env.QM_ADMIN_TOKEN || '';
    if (!token) return sendJSON(503, { ok: false, error: '未配置 QM_ADMIN_TOKEN，管理入口已关闭' });
    const parsed = new URL(req.url || '/', 'http://localhost');
    const header = req.headers['x-admin-token'] || req.headers['authorization'] || '';
    const got = String(header || '').replace(/^Bearer\s+/i, '') || parsed.searchParams.get('token') || '';
    if (got !== token) return sendJSON(401, { ok: false, error: 'token 无效' });
    if (req.method === 'GET') {
      const id = parsed.searchParams.get('id');
      if (id) {
        const d = this.detail(id);
        if (!d) return sendJSON(404, { ok: false, error: '举报单不存在' });
        return sendJSON(200, Object.assign({ ok: true }, d));
      }
      return sendJSON(200, {
        ok: true,
        reports: this.listReports({
          status: parsed.searchParams.get('status') || '',
          target: parsed.searchParams.get('target') || '',
          limit: parsed.searchParams.get('limit')
        }),
        punishments: this.activePunishments(),
        stats: this.stats()
      });
    }
    if (req.method !== 'POST') return sendJSON(405, { ok: false, error: 'method not allowed' });
    let raw = '';
    req.on('data', function (chunk) { raw += chunk; if (raw.length > 16384) req.destroy(); });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw || '{}'); } catch (e) { return sendJSON(400, { ok: false, error: 'JSON 解析失败' }); }
      const action = String(body.action || 'status');
      if (action === 'unmute') {
        const ok = this.unmute(String(body.pid || ''));
        return sendJSON(ok ? 200 : 404, { ok: ok, pid: String(body.pid || ''), punishments: this.activePunishments() });
      }
      if (action === 'mute') {
        if (!body.pid) return sendJSON(400, { ok: false, error: '缺少 pid' });
        const until = this.mute(String(body.pid), int(body.minutes) || Math.round(this.muteMs / 60000), 'admin', 'admin');
        return sendJSON(200, { ok: true, pid: String(body.pid), until: until, punishments: this.activePunishments() });
      }
      const r = this.updateStatus(String(body.id || ''), String(body.status || ''), body.note, String(body.by || 'admin'));
      if (!r.ok) return sendJSON(r.code === 'NOT_FOUND' ? 404 : 400, { ok: false, error: r.code });
      return sendJSON(200, { ok: true, id: r.id, status: r.status, stats: this.stats() });
    });
  }
}

module.exports = { Moderation, CATS, STATUSES, STATE_FILE };
