/* 极简 WebSocket 服务端（RFC6455）：仅支持文本帧、ping/pong、close。
   零第三方依赖，避免在服务器上安装 npm 包。 */
const crypto = require('crypto');
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 2 * 1024 * 1024;

function encodeFrame(str, opcode) {
  const payload = Buffer.from(str, 'utf8');
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.alloc(2);
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(len, 6);
  }
  head[0] = 0x80 | (opcode || 0x1);
  return Buffer.concat([head, payload]);
}

class Conn {
  constructor(socket, req) {
    this.socket = socket;
    this.req = req;
    this.alive = true;
    this.closed = false;
    this.buf = Buffer.alloc(0);
    this.frags = [];
    this.onmessage = null;
    this.onclose = null;
    this.rlAt = 0;
    this.rlCount = 0;
    this._closeHooks = [];
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._closed());
    socket.on('error', () => this._closed());
    socket.setTimeout(0);
  }
  _closed() {
    if (this.closed) return;
    this.closed = true;
    this.alive = false;
    for (const fn of this._closeHooks) {
      try { fn(); } catch (e) {}
    }
    if (this.onclose) {
      try { this.onclose(); } catch (e) {}
    }
  }
  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (b.length < off + 2) return;
        len = b.readUInt16BE(off); off += 2;
      } else if (len === 127) {
        if (b.length < off + 8) return;
        const hi = b.readUInt32BE(off), lo = b.readUInt32BE(off + 4);
        len = hi * 4294967296 + lo; off += 8;
      }
      if (len > MAX_PAYLOAD) { this.close(1009, 'too large'); return; }
      let mask = null;
      if (masked) {
        if (b.length < off + 4) return;
        mask = b.slice(off, off + 4); off += 4;
      }
      if (b.length < off + len) return;
      const payload = Buffer.from(b.slice(off, off + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = b.slice(off + len);
      if (opcode === 0x8) { this.close(1000, ''); return; }
      if (opcode === 0x9) { this._write(encodeFrame(payload.toString('utf8'), 0xa)); continue; }
      if (opcode === 0xa) { this.alive = true; continue; }
      if (opcode === 0x1 || opcode === 0x0) {
        this.frags.push(payload);
        if (!fin) continue;
        const text = Buffer.concat(this.frags).toString('utf8');
        this.frags = [];
        // p41：轻量消息限流，防止回合战斗消息刷屏
        const now = Date.now();
        if (now - this.rlAt >= 1000) { this.rlAt = now; this.rlCount = 0; }
        if (++this.rlCount > 80) continue;
        if (this.onmessage) {
          try { this.onmessage(text); } catch (e) { console.error('[ws] handler error', e); }
        }
      }
    }
  }
  _write(buf) {
    if (this.closed) return;
    try { this.socket.write(buf); } catch (e) { this._closed(); }
  }
  send(obj) {
    if (this.closed) return;
    this._write(encodeFrame(typeof obj === 'string' ? obj : JSON.stringify(obj), 0x1));
  }
  ping() { this._write(encodeFrame('', 0x9)); }
  close(code, reason) {
    if (this.closed) return;
    const msg = Buffer.concat([Buffer.from([(code >> 8) & 0xff, code & 0xff]), Buffer.from(reason || '')]);
    const head = Buffer.from([0x88, msg.length]);
    this._write(Buffer.concat([head, msg]));
    try { this.socket.end(); } catch (e) {}
    this._closed();
  }
}

/* 在 http server 上挂 /ws；返回连接列表（便于心跳巡检） */
function attach(server, pathname, onConn) {
  const conns = new Set();
  server.on('upgrade', (req, socket) => {
    let p = '/';
    try { p = new URL(req.url, 'http://x').pathname; } catch (e) {}
    if (p !== pathname) {
      socket.write('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
    );
    socket.setNoDelay(true);
    const conn = new Conn(socket, req);
    conns.add(conn);
    conn._closeHooks.push(() => conns.delete(conn));
    onConn(conn);
  });
  return conns;
}

module.exports = { attach, Conn };
