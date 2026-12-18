#!/usr/bin/env python3
"""SSH ProxyCommand: HTTP CONNECT via local proxy (blocking splice)."""
import os
import select
import socket
import sys

host = sys.argv[1]
port = int(sys.argv[2])
proxy_host = os.environ.get('TRAE_SSH_PROXY_HOST', '127.0.0.1')
proxy_port = int(os.environ.get('TRAE_SSH_PROXY_PORT', '18080'))
s = socket.create_connection((proxy_host, proxy_port), timeout=15)
s.sendall(("CONNECT %s:%d HTTP/1.1\r\nHost: %s:%d\r\n\r\n" % (host, port, host, port)).encode())
resp = b''
while b'\r\n\r\n' not in resp:
    chunk = s.recv(4096)
    if not chunk:
        sys.exit(1)
    resp += chunk
if b' 200 ' not in resp.split(b'\r\n')[0] + b' ':
    sys.stderr.write(resp.decode('latin1')[:200])
    sys.exit(1)
s.settimeout(None)
while True:
    r, _, _ = select.select([s, 0], [], [])
    if s in r:
        data = s.recv(65536)
        if not data:
            break
        os.write(1, data)
    if 0 in r:
        data = os.read(0, 65536)
        if not data:
            break
        s.sendall(data)
