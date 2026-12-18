/* 联机传输层：原生 WebSocket + 自动重连 + 消息分发
   同源走 /ws（Nginx 反代），本地 8080 调试直连 18082，也可用 ?ws= 覆盖 */
const Net = {
  ws: null, url: '', target: '', status: 'idle', connected: false,
  handlers: new Map(), keep: false, tries: 0, timer: null, lastError: ''
};

Net.url = function () {
  try {
    const q = new URLSearchParams(location.search);
    const forced = q.get('ws');
    if (forced) return forced;
  } catch (e) {}
  if (location.port === '8080') return 'ws://' + (location.hostname || '127.0.0.1') + ':18082/ws';
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return proto + '//' + location.host + '/ws';
};

Net.on = function (type, fn) {
  if (!Net.handlers.has(type)) Net.handlers.set(type, []);
  Net.handlers.get(type).push(fn);
};
Net.emit = function (type, payload) {
  const list = Net.handlers.get(type) || [];
  for (const fn of list) {
    try { fn(payload); } catch (e) { console.warn('net handler ' + type, e); }
  }
};
Net.setStatus = function (s, detail) {
  Net.status = s;
  Net.connected = s === 'online';
  Net.lastError = detail || '';
  Net.emit('status', { status: s, detail: detail || '' });
};

Net.connect = function (url) {
  Net.keep = true;
  if (Net.ws && (Net.ws.readyState === 0 || Net.ws.readyState === 1)) return;
  const target = url || (typeof Net.url === 'function' ? Net.url() : Net.target);
  Net.target = target;
  try {
    const ws = new WebSocket(target);
    Net.ws = ws;
    Net.setStatus('connecting');
    ws.onopen = function () {
      Net.tries = 0;
      Net.setStatus('online');
      Net.emit('open', {});
    };
    ws.onmessage = function (ev) {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (!msg || !msg.t) return;
      Net.emit('raw', msg);
      Net.emit(msg.t, msg);
    };
    ws.onclose = function () {
      Net.connected = false;
      Net.setStatus('offline');
      Net.emit('close', {});
      if (Net.keep) Net.scheduleReconnect();
    };
    ws.onerror = function () {
      Net.lastError = '无法连接联机服务';
    };
  } catch (e) {
    Net.setStatus('offline', String(e && e.message || e));
    if (Net.keep) Net.scheduleReconnect();
  }
};

Net.scheduleReconnect = function () {
  if (Net.timer) return;
  Net.tries++;
  const wait = Math.min(5000, 600 * Net.tries);
  Net.timer = setTimeout(function () {
    Net.timer = null;
    if (!Net.keep) return;
    Net.connect(Net.target);
  }, wait);
};

Net.send = function (obj) {
  if (!Net.ws || Net.ws.readyState !== 1) return false;
  try { Net.ws.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
};

Net.close = function () {
  Net.keep = false;
  if (Net.timer) { clearTimeout(Net.timer); Net.timer = null; }
  if (Net.ws) {
    try { Net.ws.close(); } catch (e) {}
  }
  Net.ws = null;
  Net.setStatus('idle');
};

/* 应用层心跳：30s 一次 ping，避免长连接被中间设备静默断开 */
setInterval(function () {
  if (Net.connected) Net.send({ t: 'ping', ts: Date.now() });
}, 30000);
