// 网段护栏 · 本地过滤代理
//
// 只做一件事：按 scope 名单放行或拒绝外部连接。
// 支持纯 HTTP（绝对 URI）与 HTTPS（CONNECT 隧道）。拒绝时返回 403 并记一行日志。

import http from "node:http";
import net from "node:net";

import { readScope, verdict } from "./scope.js";

/**
 * @param {{home:string, port?:number, host?:string, onDecision?:Function}} opts
 */
export async function startProxy(opts = {}) {
  const decisions = [];
  const log = (entry) => {
    decisions.push(entry);
    if (opts.onDecision) opts.onDecision(entry);
  };

  const check = (hostname, port) => {
    const scope = readScope(opts.home);
    const v = verdict(scope, hostname, port);
    return { ...v, scope_mode: scope.mode };
  };

  const server = http.createServer((req, res) => {
    // 纯 HTTP 代理：req.url 是绝对 URI
    let target;
    try {
      target = new URL(req.url);
    } catch {
      log({ kind: "http", host: "", allowed: false, reason: "无法解析目标 URI" });
      res.writeHead(400).end("bad request");
      return;
    }
    const v = check(target.hostname, target.port || 80);
    log({ kind: "http", host: target.hostname, port: target.port || 80, allowed: v.allowed, reason: v.reason });
    if (!v.allowed) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end(`codex-purge scope: ${v.reason}\n`);
      return;
    }
    const upstream = http.request(
      { hostname: target.hostname, port: target.port || 80, path: target.pathname + target.search, method: req.method, headers: req.headers },
      (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", (e) => {
      log({ kind: "http", host: target.hostname, allowed: false, reason: `上游错误 ${e.message}` });
      if (!res.headersSent) res.writeHead(502).end("upstream error");
    });
    req.pipe(upstream);
  });

  // HTTPS：CONNECT host:port
  server.on("connect", (req, socket, head) => {
    const [hostname, portRaw] = String(req.url).split(":");
    const port = Number(portRaw || 443);
    const v = check(hostname, port);
    log({ kind: "connect", host: hostname, port, allowed: v.allowed, reason: v.reason });
    if (!v.allowed) {
      socket.write(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\ncodex-purge scope: ${v.reason}\n`);
      socket.destroy();
      return;
    }
    const upstream = net.connect(port, hostname, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });

  const port = Number(opts.port ?? 0);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, opts.host || "127.0.0.1", resolve);
  });

  return {
    server,
    port: server.address().port,
    decisions,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}