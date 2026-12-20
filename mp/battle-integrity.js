/* p98：战斗结算幂等 + 战斗状态对账
   - 结算幂等：所有战斗按「类型 + battleId」领取一次性结算令牌，重复 tbEnd / 重复 ack /
     重连重放都只能结算一次，奖励、金币、掉落、段位分不会重复发放
   - 三时机对账：登录、切层/退出、战斗结束扫描 battleId / arena.byPid / teamBattles /
     kofs / pkBusy 的一致性，清理孤儿引用并写审计流水（沿用 store.addLedger 的 p91 journal）
   - 5 秒巡检：低频兜底清理团队战残留等「一处清、别处残留」，可用环境变量关闭
   注意：只做引用清理，不改玩法与数值；不产生新的下行帧，因此不涉及 p93 脱敏层。 */
const store = require('./store');

const SETTLE_TTL_MS = 30 * 60 * 1000;
const SETTLE_MAX = 8000;
const AUDIT_LIMIT = 40;
const DEFAULT_SWEEP_MS = 5000;
const SWEEP_MIN_MS = 1000;
const SWEEP_MAX_MS = 60000;
const KINDS = {
  PVE: 'pve',
  HOME: 'home',
  ARENA: 'arena',
  KOF: 'kof',
  ARENA_TEAM: 'arena-team'
};

function envOff(v) {
  return /^(0|off|false|no)$/i.test(String(v == null ? '' : v).trim());
}

class BattleIntegrity {
  constructor(hall, opts) {
    opts = opts || {};
    this.hall = hall || {};
    this.settled = new Map();   // 'kind:id' -> { at, hits }
    this.dups = new Set();      // 已写过审计的重复结算键，避免刷屏
    this.lastSweep = 0;
    /* 默认开启；测试/本地可用 QM_BATTLE_SWEEP=0 关闭 5 秒巡检，不影响三时机对账 */
    this.sweepEnabled = opts.sweep != null ? !!opts.sweep : !envOff(process.env.QM_BATTLE_SWEEP);
    const envMs = parseInt(process.env.QM_BATTLE_SWEEP_MS || '', 10);
    this.sweepMs = Math.max(SWEEP_MIN_MS, Math.min(SWEEP_MAX_MS, Math.round(Number(opts.sweepMs || envMs || DEFAULT_SWEEP_MS) || DEFAULT_SWEEP_MS)));
    this.auditHandler = typeof opts.audit === 'function' ? opts.audit : null;
    this.stats = { settled: 0, duplicates: 0, reconciles: 0, fixed: 0, audits: 0, lastReason: '', lastAt: 0 };
  }

  key(kind, battleId) { return String(kind || 'battle') + ':' + String(battleId || ''); }

  /* 领取结算令牌：同一类型 + battleId 只有第一次返回 ok=true。
     无 battleId 的历史战斗无法去重，保持放行（结算前仍受各战斗自身的 ended 守卫）。 */
  claim(kind, battleId) {
    const id = String(battleId || '');
    if (!id) return { ok: true, key: '' };
    const k = this.key(kind, id);
    const now = Date.now();
    const hit = this.settled.get(k);
    if (hit) {
      hit.hits = (hit.hits || 0) + 1;
      this.stats.duplicates++;
      if (!this.dups.has(k)) {
        this.dups.add(k);
        this.audit('settle_duplicate', { kind: kind, battleId: id, why: '重复结算被拦截', hits: hit.hits });
      }
      return { ok: false, duplicate: true, key: k, hits: hit.hits };
    }
    this.settled.set(k, { at: now, hits: 0 });
    this.stats.settled++;
    this._prune(now);
    return { ok: true, key: k };
  }

  alreadySettled(kind, battleId) {
    const id = String(battleId || '');
    return !!id && this.settled.has(this.key(kind, id));
  }

  _prune(now) {
    if (this.settled.size <= SETTLE_MAX) return;
    for (const [k, v] of Array.from(this.settled.entries())) {
      if (now - (v.at || 0) > SETTLE_TTL_MS) {
        this.settled.delete(k);
        this.dups.delete(k);
      }
    }
    /* 仍超限：按插入顺序淘汰最旧的一批，避免长进程内存无限增长 */
    let extra = this.settled.size - SETTLE_MAX;
    if (extra <= 0) return;
    for (const k of Array.from(this.settled.keys())) {
      if (extra-- <= 0) break;
      this.settled.delete(k);
      this.dups.delete(k);
    }
  }

  /* 审计：统一走 store.addLedger（p91 两阶段提交 journal 会随 drops-ledger 落盘） */
  audit(action, detail) {
    detail = detail || {};
    const entry = {
      ts: Date.now(), source: 'battle-integrity', action: String(action || ''),
      owner: String(detail.pid || ''), why: String(detail.why || ''),
      kind: String(detail.kind || ''), battleId: String(detail.battleId || '')
    };
    if (detail.detail) entry.detail = String(detail.detail).slice(0, 200);
    this.stats.audits++;
    if (this.auditHandler) {
      try { this.auditHandler(entry); } catch (e) { /* 测试注入的审计器异常不影响对账 */ }
      return;
    }
    try { store.addLedger(entry); } catch (e) { /* 落盘失败不影响清理 */ }
  }

  _fix(res, action, pid, detail) {
    res.fixed++;
    if (res.audits >= AUDIT_LIMIT) { res.suppressed = (res.suppressed || 0) + 1; return; }
    res.audits++;
    this.audit(action, Object.assign({ pid: pid }, detail || {}));
  }

  /* ---------- 存活性判定 ---------- */
  _livePve(b) {
    const bm = this.hall.battles;
    return !!(b && !b.ended && b.phase !== 'settled' && bm && bm.battles instanceof Map && bm.battles.get(b.id) === b);
  }
  _liveArena(b) {
    const a = this.hall.arena;
    if (!a || !b || b.ended) return false;
    if (b.teamBattle) return a.teamBattles instanceof Map && a.teamBattles.get(b.id) === b;
    return a.battles instanceof Map && a.battles.get(b.id) === b;
  }
  _kofOf(pid, skipId) {
    const a = this.hall.arena;
    if (!a || !(a.kofs instanceof Map)) return null;
    for (const kof of a.kofs.values()) {
      if (!kof || kof.ended || kof.id === skipId) continue;
      const teams = kof.teams || [];
      for (const t of teams) if (t && t.pids && t.pids.indexOf(pid) >= 0) return kof;
    }
    return null;
  }
  _teamOf(pid) {
    const a = this.hall.arena;
    if (!a || !(a.teamBattles instanceof Map)) return null;
    for (const b of a.teamBattles.values()) {
      if (!b || b.ended) continue;
      const mm = (b.members || []).find(x => x && x.pid === pid);
      if (mm && !mm.left) return b;
    }
    return null;
  }

  /* ---------- 三时机 / 巡检共用对账 ---------- */
  reconcile(reason, opts) {
    opts = opts || {};
    const now = Date.now();
    const hall = this.hall || {};
    const players = hall.players instanceof Map ? hall.players : new Map();
    const bm = hall.battles || null;
    const arena = hall.arena || null;
    const res = {
      reason: String(reason || ''), at: now,
      fixed: 0, orphans: 0, cleanedBattles: 0, relinked: 0, audits: 0, suppressed: 0
    };
    const pveByPid = bm && bm.byPid instanceof Map ? bm.byPid : null;
    const pveBattles = bm && bm.battles instanceof Map ? bm.battles : null;
    const arByPid = arena && arena.byPid instanceof Map ? arena.byPid : null;
    const arBattles = arena && arena.battles instanceof Map ? arena.battles : null;
    const teamBattles = arena && arena.teamBattles instanceof Map ? arena.teamBattles : null;
    const kofs = arena && arena.kofs instanceof Map ? arena.kofs : null;

    /* 1) PvE byPid：玩家已不存在 / 战斗已结束或已不在注册表 -> 删引用 */
    if (pveByPid) {
      for (const [pid, b] of Array.from(pveByPid.entries())) {
        const p = players.get(pid);
        if (!p) {
          pveByPid.delete(pid);
          res.orphans++;
          this._fix(res, 'pve_bypid_no_player', pid, { battleId: b && b.id });
          continue;
        }
        if (!this._livePve(b)) {
          pveByPid.delete(pid);
          res.orphans++;
          if (p.battleId === (b && b.id)) p.battleId = null;
          this._fix(res, 'pve_bypid_stale', pid, { battleId: b && b.id });
        }
      }
    }

    /* 2) PvE 注册表：已结束/已结算的僵尸战斗 */
    if (pveBattles) {
      for (const [id, b] of Array.from(pveBattles.entries())) {
        if (!b || b.ended || b.phase === 'settled') {
          pveBattles.delete(id);
          res.cleanedBattles++;
          if (pveByPid) for (const [pid, ref] of Array.from(pveByPid.entries())) if (ref === b) pveByPid.delete(pid);
          this._fix(res, 'pve_battle_zombie', '', { battleId: id });
        }
      }
    }

    /* 3) 竞技场 byPid：玩家已不存在 / 战斗已结束或已不在注册表 */
    if (arByPid) {
      for (const [pid, b] of Array.from(arByPid.entries())) {
        const p = players.get(pid);
        if (!p) {
          arByPid.delete(pid);
          res.orphans++;
          this._fix(res, 'arena_bypid_no_player', pid, { battleId: b && b.id });
          continue;
        }
        if (!this._liveArena(b)) {
          arByPid.delete(pid);
          res.orphans++;
          if (p.battleId === (b && b.id)) p.battleId = null;
          this._fix(res, 'arena_bypid_stale', pid, { battleId: b && b.id });
        }
      }
    }

    /* 4) 竞技场 1v1 注册表：已结束战斗与残留引用 */
    if (arBattles) {
      for (const [id, b] of Array.from(arBattles.entries())) {
        if (!b || b.ended) {
          arBattles.delete(id);
          res.cleanedBattles++;
          if (arByPid) for (const [pid, ref] of Array.from(arByPid.entries())) if (ref === b) arByPid.delete(pid);
          this._fix(res, 'arena_battle_zombie', '', { battleId: id });
        }
      }
    }

    /* 5) 同屏团队战：已结束 / 全员离开（团队战队友残留的主要来源） */
    if (teamBattles) {
      for (const [id, b] of Array.from(teamBattles.entries())) {
        if (!b) {
          teamBattles.delete(id);
          res.cleanedBattles++;
          this._fix(res, 'team_battle_empty', '', { battleId: id });
          continue;
        }
        if (b.ended) {
          teamBattles.delete(id);
          res.cleanedBattles++;
          if (arByPid) for (const [pid, ref] of Array.from(arByPid.entries())) if (ref === b) arByPid.delete(pid);
          this._fix(res, 'team_battle_zombie', '', { battleId: id });
          continue;
        }
        const members = b.members || [];
        const live = members.filter(mm => mm && !mm.left && players.has(mm.pid));
        if (!live.length) {
          b.ended = true;
          b.phase = 'settled';
          b.cur = null;
          if (b.timer) { try { clearTimeout(b.timer); } catch (e) {} b.timer = null; }
          teamBattles.delete(id);
          res.cleanedBattles++;
          for (const mm of members) {
            if (!mm) continue;
            if (arByPid && arByPid.get(mm.pid) === b) arByPid.delete(mm.pid);
            const p = players.get(mm.pid);
            if (!p) continue;
            if (p.battleId === id) p.battleId = null;
            p.pkBusy = false;
            p.pkKind = null;
          }
          this._fix(res, 'team_battle_orphan', '', { battleId: id, detail: '全员离开/离线，清理团队战残留' });
          continue;
        }
        /* byPid 中指向该团队战、但并不是其成员的外来引用 */
        if (arByPid) {
          for (const [pid, ref] of Array.from(arByPid.entries())) {
            if (ref !== b) continue;
            if (members.some(mm => mm && mm.pid === pid)) continue;
            arByPid.delete(pid);
            res.orphans++;
            this._fix(res, 'team_bypid_foreign', pid, { battleId: id });
          }
        }
      }
    }

    /* 6) KOF：已结束 / 无在线队员且没有进行中的单场（避免队友永久 pkBusy） */
    if (kofs) {
      for (const [id, kof] of Array.from(kofs.entries())) {
        if (!kof || kof.ended) {
          kofs.delete(id);
          res.cleanedBattles++;
          this._fix(res, 'kof_zombie', '', { battleId: id });
          continue;
        }
        const pids = [];
        for (const t of kof.teams || []) for (const pid of (t && t.pids) || []) if (pids.indexOf(pid) < 0) pids.push(pid);
        const duelActive = (kof.current || []).some(pid => arByPid && arByPid.has(pid));
        if (duelActive) continue;
        const online = pids.filter(pid => {
          const p = players.get(pid);
          return p && (p.ws || p.arenaAI);
        });
        if (online.length) continue;
        kof.ended = true;
        if (kof.timer) { try { clearTimeout(kof.timer); } catch (e) {} kof.timer = null; }
        kofs.delete(id);
        res.cleanedBattles++;
        for (const pid of pids) {
          const p = players.get(pid);
          if (!p) continue;
          if (p.pkKind === 'kof') { p.pkBusy = false; p.pkKind = null; }
        }
        this._fix(res, 'kof_orphan', '', { battleId: id, detail: 'KOF 无在线队员，释放 pkBusy' });
      }
    }

    /* 7) 玩家侧：battleId / pkBusy / pkKind 三面一致性 */
    for (const [pid, p] of players) {
      if (!p) continue;
      const pveB = pveByPid ? pveByPid.get(pid) : null;
      const arB = arByPid ? arByPid.get(pid) : null;
      const teamB = this._teamOf(pid);
      const kof = this._kofOf(pid);
      const pveLive = this._livePve(pveB);
      const arenaLive = this._liveArena(arB);

      if (p.battleId) {
        const id = p.battleId;
        const arenaMatch = arenaLive && arB.id === id;
        const pveMatch = pveLive && pveB.id === id;
        const teamMatch = teamB && teamB.id === id;
        if (!arenaMatch && !pveMatch && !teamMatch) {
          /* 还有一场进行中的对局包含本人：优先把引用修回该对局，避免误放行 */
          if (arenaLive) {
            p.battleId = arB.id;
            res.relinked++;
            this._fix(res, 'player_battleid_relink_arena', pid, { battleId: arB.id, detail: '旧 battleId=' + id });
          } else if (teamB) {
            p.battleId = teamB.id;
            res.relinked++;
            this._fix(res, 'player_battleid_relink_team', pid, { battleId: teamB.id, detail: '旧 battleId=' + id });
          } else if (pveLive) {
            p.battleId = pveB.id;
            res.relinked++;
            this._fix(res, 'player_battleid_relink_pve', pid, { battleId: pveB.id, detail: '旧 battleId=' + id });
          } else {
            p.battleId = null;
            res.orphans++;
            this._fix(res, 'player_battleid_orphan', pid, { battleId: id });
          }
        }
      }

      if (p.pkBusy) {
        if (!(arenaLive || kof || teamB)) {
          p.pkBusy = false;
          const kind = p.pkKind || '';
          p.pkKind = null;
          res.orphans++;
          this._fix(res, 'player_pkbusy_orphan', pid, { kind: kind });
        }
      } else if (p.pkKind) {
        p.pkKind = null;
        res.orphans++;
        this._fix(res, 'player_pkkind_orphan', pid, {});
      }
    }

    this.stats.reconciles++;
    this.stats.fixed += res.fixed;
    this.stats.lastReason = res.reason;
    this.stats.lastAt = now;
    if (res.fixed > 0) {
      try {
        console.warn('[battle-integrity] reconcile ' + res.reason + ' fixed=' + res.fixed +
          ' orphans=' + res.orphans + ' battles=' + res.cleanedBattles + ' relinked=' + res.relinked +
          (res.suppressed ? (' suppressed=' + res.suppressed) : ''));
      } catch (e) { /* 忽略日志异常 */ }
    }
    return res;
  }

  /* 5 秒巡检入口：由 hall.tick 调用，环境变量可整体关闭 */
  tick(now) {
    if (!this.sweepEnabled) return null;
    now = Number(now) || Date.now();
    if (this.lastSweep && now - this.lastSweep < this.sweepMs) return null;
    this.lastSweep = now;
    return this.reconcile('sweep');
  }

  state() {
    return {
      sweepEnabled: this.sweepEnabled, sweepMs: this.sweepMs,
      settled: this.settled.size, stats: Object.assign({}, this.stats)
    };
  }
}

module.exports = { BattleIntegrity, KINDS, SETTLE_TTL_MS, DEFAULT_SWEEP_MS };
