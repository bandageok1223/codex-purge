#!/usr/bin/env node
// 自更新 + 会话回退的回归。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as updater from "../lib/update.js";
import * as session from "../lib/session.js";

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
const tmpdir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `codex-purge-up-${tag}-`));
const NL = String.fromCharCode(10);

// ── 版本
test("update: 版本比较（含 v 前缀与不同段数）", () => {
  assert.equal(updater.compareVersions("0.6.0", "0.5.9"), 1);
  assert.equal(updater.compareVersions("v1.0.0", "1.0.0"), 0);
  assert.equal(updater.compareVersions("0.4.0", "0.6.0"), -1);
  assert.equal(updater.compareVersions("1.0", "1.0.0"), 0);
  assert.equal(updater.compareVersions("1.0.1", "1.0"), 1);
});

test("update: checkUpdate 三种情形", () => {
  const newer = updater.checkUpdate({ current: "0.6.0", latest: { version: "0.7.0", tarball: "t", html: "h" } });
  assert.equal(newer.update_available, true);
  assert.equal(newer.latest, "0.7.0");

  const same = updater.checkUpdate({ current: "0.6.0", latest: { version: "0.6.0" } });
  assert.equal(same.update_available, false);
  assert.equal(same.ahead_of_release, false);

  const local = updater.checkUpdate({ current: "0.8.0", latest: { version: "0.6.0" } });
  assert.equal(local.update_available, false);
  assert.equal(local.ahead_of_release, true);

  const bad = updater.checkUpdate({ current: "0.6.0", latest: { error: "HTTP 404" } });
  assert.equal(bad.ok, false);
  assert.ok(bad.reason.includes("404"));
});

test("update: 网络异常不抛，返回 error", async () => {
  const r = await updater.latestRelease({
    fetchImpl: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  });
  assert.ok(r.error.includes("ECONNREFUSED"));
});

// ── 安装
test("update: 从发行包目录安装并留备份", () => {
  const base = tmpdir("install");
  const root = path.join(base, "codex-purge");
  const src = path.join(base, "incoming");
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.mkdirSync(path.join(root, "bin"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "codex-purge", version: "0.5.0" }));
  fs.writeFileSync(path.join(root, "lib", "old.js"), "old");

  fs.mkdirSync(path.join(src, "lib"), { recursive: true });
  fs.mkdirSync(path.join(src, "bin"), { recursive: true });
  fs.writeFileSync(path.join(src, "package.json"), JSON.stringify({ name: "codex-purge", version: "0.6.0" }));
  fs.writeFileSync(path.join(src, "lib", "new.js"), "new");
  fs.writeFileSync(path.join(src, "bin", "cli.js"), "cli");

  const r = updater.installFromDir(root, src, { expectedVersion: "0.6.0" });
  assert.equal(r.installed, true);
  assert.equal(r.from_version, "0.5.0");
  assert.equal(r.to_version, "0.6.0");
  assert.ok(fs.existsSync(r.backup), "没有生成备份");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version, "0.6.0");
  assert.ok(fs.existsSync(path.join(root, "lib", "new.js")));
  assert.ok(!fs.existsSync(path.join(root, "lib", "old.js")), "旧文件应被替换而不是叠加");
  assert.ok(fs.existsSync(path.join(r.backup, "lib", "old.js")), "备份里没有旧文件");
});

test("update: 同版本不装；版本不符直接拒绝", () => {
  const base = tmpdir("same");
  const root = path.join(base, "r");
  const src = path.join(base, "s");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.6.0" }));
  fs.writeFileSync(path.join(src, "package.json"), JSON.stringify({ version: "0.6.0" }));

  const same = updater.installFromDir(root, src);
  assert.equal(same.installed, false);
  assert.ok(same.reason.includes("已是最新"));

  const forced = updater.installFromDir(root, src, { force: true });
  assert.equal(forced.installed, true);

  fs.writeFileSync(path.join(src, "package.json"), JSON.stringify({ version: "0.9.0" }));
  assert.throws(() => updater.installFromDir(root, src, { expectedVersion: "0.7.0" }), /版本不符/);
});

// ── 会话
test("session: 解析索引、跳过坏行、按时间倒序", () => {
  const home = tmpdir("sess");
  const lines = [
    JSON.stringify({ id: "aaa-1", thread_name: "第一条", updated_at: "2026-11-01T00:00:00Z" }),
    "{ 坏行",
    JSON.stringify({ id: "bbb-2", thread_name: "第二条", updated_at: "2026-11-05T00:00:00Z" }),
    JSON.stringify({ id: "ccc-3", updated_at: "2026-11-03T00:00:00Z" }),
  ];
  fs.writeFileSync(session.sessionIndexPath(home), lines.join(NL) + NL);

  const list = session.listSessions(home);
  assert.deepEqual(list.map((s) => s.id), ["bbb-2", "ccc-3", "aaa-1"]);
  assert.equal(list[0].title, "第二条");
  assert.equal(list[1].title, "(无标题)");

  assert.deepEqual(session.listSessions(home, { limit: 2 }).map((s) => s.id), ["bbb-2", "ccc-3"]);
});

test("session: 前缀查找与参数生成", () => {
  const home = tmpdir("find");
  fs.writeFileSync(
    session.sessionIndexPath(home),
    [JSON.stringify({ id: "019f501f-b205-7400", thread_name: "A", updated_at: "2026-11-01T00:00:00Z" }), JSON.stringify({ id: "019f510a-4da9", thread_name: "B", updated_at: "2026-11-02T00:00:00Z" })].join(NL) + NL,
  );
  assert.equal(session.findSession(home, "019f501f").id, "019f501f-b205-7400");
  assert.equal(session.findSession(home, "nope"), null);

  assert.deepEqual(session.resumeArgs({ last: true }), ["resume", "--last"]);
  assert.deepEqual(session.resumeArgs({ sessionId: "abc" }), ["resume", "abc"]);
  assert.deepEqual(session.resumeArgs({}), ["resume"]);
  assert.deepEqual(session.forkArgs({ sessionId: "abc" }), ["fork", "abc"]);
  assert.deepEqual(session.forkArgs({ last: true }), ["fork", "--last"]);
});

test("session: 空文件与缺失文件都返回空表", () => {
  const home = tmpdir("empty");
  assert.deepEqual(session.listSessions(home), []);
  fs.writeFileSync(session.sessionIndexPath(home), "");
  assert.deepEqual(session.listSessions(home), []);
});

const failed = results.filter((r) => !r.ok);
console.log(`codex-purge 自更新+会话: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;