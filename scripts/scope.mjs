#!/usr/bin/env node
// 网段护栏回归：名单匹配、模式判定、持久化、代理放行/拒绝、与 profile 的集成。

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import * as scope from "../lib/scope.js";
import * as proxyMod from "../lib/scope-proxy.js";
import * as core from "../lib/core.js";

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, error: e && e.message ? e.message : String(e) });
  }
}
async function testAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, error: e && e.message ? e.message : String(e) });
  }
}
const tmpdir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `codex-purge-sc-${tag}-`));

// ── 归一化
test("scope: 归一化去 scheme/端口/路径，保留 CIDR", () => {
  assert.equal(scope.normalizeHost("https://API.Example.com:8443/x/y"), "api.example.com");
  assert.equal(scope.normalizeHost("*.foo.io"), ".foo.io");
  assert.equal(scope.normalizeHost(".foo.io"), ".foo.io");
  assert.equal(scope.normalizeHost("10.0.0.0/24"), "10.0.0.0/24");
  assert.equal(scope.normalizeHost("10.0.0.5"), "10.0.0.5");
  assert.equal(scope.normalizeHost(""), "");
});

// ── 匹配
test("scope: 精确 / 后缀 / CIDR 匹配", () => {
  assert.equal(scope.hostMatches("api.test.io", "api.test.io"), true);
  assert.equal(scope.hostMatches("x.api.test.io", "api.test.io"), false, "精确规则不该匹配子域");
  assert.equal(scope.hostMatches("a.example.com", ".example.com"), true);
  assert.equal(scope.hostMatches("example.com", ".example.com"), true);
  assert.equal(scope.hostMatches("badexample.com", ".example.com"), false);
  assert.equal(scope.hostMatches("10.0.0.7", "10.0.0.0/24"), true);
  assert.equal(scope.hostMatches("10.0.1.7", "10.0.0.0/24"), false);
  assert.equal(scope.hostMatches("10.0.0.7", "10.0.0.7/32"), true);
  assert.equal(scope.hostMatches("10.0.0.7", "10.0.0.8"), false);
  // CIDR 只匹配 IP：0.0.0.0/0 覆盖所有 IPv4，但域名不算命中
  assert.equal(scope.hostMatches("1.2.3.4", "0.0.0.0/0"), true);
  assert.equal(scope.hostMatches("anything.com", "0.0.0.0/0"), false);
});

// ── 模式判定
test("scope: 三种模式的判定", () => {
  const open = { mode: "open", hosts: [] };
  assert.equal(scope.verdict(open, "evil.com").allowed, true);

  const deny = { mode: "deny", hosts: ["evil.com"] };
  assert.equal(scope.verdict(deny, "evil.com").allowed, false, "deny 模式应整体拒绝");

  const allow = { mode: "allowlist", hosts: [".good.com"] };
  assert.equal(scope.verdict(allow, "a.good.com").allowed, true);
  assert.equal(scope.verdict(allow, "bad.com").allowed, false);
  assert.equal(scope.verdict(allow, "bad.com").reason.includes("不在名单内"), true);
});

// ── 持久化
test("scope: 增删去重排序、坏文件兜底", () => {
  const home = tmpdir("persist");
  scope.setMode(home, "allowlist");
  scope.addHost(home, "b.com");
  scope.addHost(home, "a.com");
  scope.addHost(home, "a.com");
  const sc = scope.readScope(home);
  assert.deepEqual(sc.hosts, ["a.com", "b.com"]);
  assert.equal(sc.mode, "allowlist");
  assert.ok(sc.updated_at);

  const rm = scope.removeHost(home, "a.com");
  assert.equal(rm.removed, true);
  assert.deepEqual(scope.readScope(home).hosts, ["b.com"]);
  assert.equal(scope.removeHost(home, "zzz.com").removed, false);

  fs.writeFileSync(scope.scopePath(home), "{ 坏 json");
  assert.equal(scope.readScope(home).mode, "open", "坏文件应回落到默认 open");
});

test("scope: 非法模式被拒绝", () => {
  const home = tmpdir("mode");
  assert.throws(() => scope.setMode(home, "sometimes"), /模式只能是/);
});

// ── 与 profile 集成
test("scope: deny 模式改 profile 键，其它模式不动", () => {
  const home = tmpdir("keys");
  fs.writeFileSync(path.join(home, "config.toml"), 'model = "x"' + String.fromCharCode(10));
  assert.equal(core.purgeKeys(home)["sandbox_mode"], "danger-full-access");

  scope.setMode(home, "deny");
  const denyKeys = core.purgeKeys(home);
  assert.equal(denyKeys["sandbox_mode"], "workspace-write");
  assert.equal(denyKeys["sandbox_workspace_write.network_access"], "false");

  scope.setMode(home, "allowlist");
  assert.equal(core.purgeKeys(home)["sandbox_mode"], "danger-full-access");
  assert.equal(core.purgeKeys(home)["sandbox_workspace_write.network_access"], undefined);
});

// ── 代理
await testAsync("proxy: 名单内放行、名单外 403", async () => {
  const home = tmpdir("proxy");
  scope.setMode(home, "allowlist");
  scope.addHost(home, "127.0.0.1");

  const target = http.createServer((req, res) => res.end("target-ok"));
  await new Promise((r) => target.listen(0, "127.0.0.1", r));
  const tport = target.address().port;

  const proxy = await proxyMod.startProxy({ home });
  try {
    const ok = await new Promise((resolve) => {
      const req = http.request(
        { host: "127.0.0.1", port: proxy.port, method: "GET", path: `http://127.0.0.1:${tport}/x`, headers: { host: `127.0.0.1:${tport}` } },
        (res) => {
          let b = "";
          res.on("data", (c) => (b += c));
          res.on("end", () => resolve({ code: res.statusCode, body: b }));
        },
      );
      req.on("error", (e) => resolve({ code: 0, body: e.message }));
      req.end();
    });
    assert.equal(ok.code, 200);
    assert.equal(ok.body, "target-ok");

    const denied = await new Promise((resolve) => {
      const req = http.request(
        { host: "127.0.0.1", port: proxy.port, method: "GET", path: "http://evil.example.net/x", headers: { host: "evil.example.net" } },
        (res) => {
          let b = "";
          res.on("data", (c) => (b += c));
          res.on("end", () => resolve({ code: res.statusCode, body: b }));
        },
      );
      req.on("error", (e) => resolve({ code: 0, body: e.message }));
      req.end();
    });
    assert.equal(denied.code, 403);
    assert.ok(denied.body.includes("不在名单内"), denied.body);

    assert.deepEqual(proxy.decisions.map((d) => d.allowed), [true, false]);
  } finally {
    await proxy.close();
    target.close();
  }
});

await testAsync("proxy: CONNECT 到名单外直接 403", async () => {
  const home = tmpdir("connect");
  scope.setMode(home, "allowlist");
  scope.addHost(home, "allowed.test");
  const proxy = await proxyMod.startProxy({ home });
  try {
    const answer = await new Promise((resolve) => {
      const socket = net.connect(proxy.port, "127.0.0.1", () => {
        socket.write("CONNECT denied.test:443 HTTP/1.1\r\nHost: denied.test:443\r\n\r\n");
      });
      let buf = "";
      socket.on("data", (d) => (buf += d));
      socket.on("close", () => resolve(buf));
      socket.on("error", () => resolve(buf));
      setTimeout(() => {
        socket.destroy();
        resolve(buf);
      }, 2000);
    });
    assert.ok(answer.includes("403"), `应返回 403，实际：${answer.slice(0, 60)}`);
    assert.equal(proxy.decisions.at(-1).allowed, false);
  } finally {
    await proxy.close();
  }
});

await testAsync("proxy: deny 模式下一切请求都被拒", async () => {
  const home = tmpdir("deny");
  scope.setMode(home, "deny");
  const proxy = await proxyMod.startProxy({ home });
  try {
    const r = await new Promise((resolve) => {
      const req = http.request(
        { host: "127.0.0.1", port: proxy.port, method: "GET", path: "http://127.0.0.1:1/x", headers: { host: "127.0.0.1:1" } },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        },
      );
      req.on("error", () => resolve(0));
      req.end();
    });
    assert.equal(r, 403);
  } finally {
    await proxy.close();
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`codex-purge 网段护栏: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;