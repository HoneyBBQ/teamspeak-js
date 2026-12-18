---
"@honeybbq/teamspeak": patch
---

Disable Nagle's algorithm (`TCP_NODELAY`) on the default Node.js SSH ServerQuery connection (`sshQuery` / `connectSsh`), matching `tcpQuery` and avoiding Linux's 40 ms delayed-ACK stall during the SSH handshake and each command round trip.
