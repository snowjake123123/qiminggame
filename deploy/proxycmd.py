#!/usr/bin/env python3
"""SSH ProxyCommand：通过 http_proxy 的 CONNECT 隧道连接 22 端口。"""
import base64
import os
import socket
import sys
import threading
from urllib.parse import urlparse


def main():
    host = sys.argv[1]
    port = int(sys.argv[2])
    proxy = os.environ.get('http_proxy') or os.environ.get('HTTP_PROXY') or ''
    u = urlparse(proxy)
    s = socket.create_connection((u.hostname, u.port or 8080), 25)
    auth = ''
    if u.username:
        raw = ('%s:%s' % (u.username, u.password or '')).encode()
        auth = 'Proxy-Authorization: Basic %s\r\n' % base64.b64encode(raw).decode()
    s.sendall(('CONNECT %s:%d HTTP/1.1\r\nHost: %s:%d\r\n%s\r\n' % (host, port, host, port, auth)).encode())
    buf = b''
    while b'\r\n\r\n' not in buf:
        d = s.recv(4096)
        if not d:
            sys.exit(1)
        buf += d
    if b' 200 ' not in buf.split(b'\r\n')[0]:
        sys.stderr.write(buf.decode('utf-8', 'ignore'))
        sys.exit(1)

    def pump_in(sock):
        fd = sys.stdin.buffer.fileno()
        try:
            while True:
                data = os.read(fd, 65536)
                if not data:
                    break
                sock.sendall(data)
        except Exception:
            pass
        try:
            sock.shutdown(socket.SHUT_WR)
        except Exception:
            pass

    def pump_out(sock):
        try:
            while True:
                data = sock.recv(65536)
                if not data:
                    break
                os.write(1, data)
        except Exception:
            pass

    threading.Thread(target=pump_in, args=(s,), daemon=True).start()
    pump_out(s)


if __name__ == '__main__':
    main()
