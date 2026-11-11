#!/usr/bin/env node
// 本地面板回归：页面、鉴权、状态、写操作、演练接口。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as ui from "../lib/ui/server.js";
import * as core from "../lib/core.js";
import * as grant from "../lib/drill-grant.js";

const results = [];
async function testAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, error: e && e.message ? e.message : String(e) });
  }
}
const tmpdir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `codex-purge-ui-${tag}-`));

function client(handle) {
  const base = `http://127.0.0.1:${handle.server.address().port}`;
  const call = async (p, { method = "GET", body, token = handle.token } = {}) => {
    const headers = { "content-type": "application/json" };
    if (token) headers["x-codex-purge-token"] = token;
    const r = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: r.status, text, json };
  };
  return { call };
}

async function withUi(tag, fn) {
  const home = tmpdir(tag);
  fs.writeFileSync(path.join(home, "config.toml"), 'model = "x"' + String.fromCharCode(10));
  const handle = await ui.startUi({ home, port: 0, version: "test" });
  try {
    await fn({ home, handle, c: client(handle) });
  } finally {
    await handle.close();
  }
}

await testAsync("ui: 页面带 token 且含两页", async () => {
  await withUi("page", async ({ handle, c }) => {
    const page = await c.call("/");
    assert.equal(page.status, 200);
    assert.ok(page.text.includes(handle.token), "页面里没有注入 token");
    assert.ok(page.text.includes("清洗") && page.text.includes("演练台"), "缺两页");
  });
});

await testAsync("ui: 没 token 一律 401", async () => {
  await withUi("auth", async ({ c }) => {
    for (const [p, method] of [["/api/state", "GET"], ["/api/apply", "POST"], ["/api/revert", "POST"]]) {
      const r = await c.call(p, { method, token: null });
      assert.equal(r.status, 401, `${method} ${p} 应当 401`);
    }
    const wrong = await c.call("/api/state", { token: "deadbeef" });
    assert.equal(wrong.status, 401);
  });
});

await testAsync("ui: /api/state 返回补丁表与技能", async () => {
  await withUi("state", async ({ c }) => {
    const r = await c.call("/api/state");
    assert.equal(r.status, 200);
    assert.equal(r.json.patches.length, core.ALL_PATCHES.length);
    assert.ok(Array.isArray(r.json.skills));
    assert.ok(r.json.status && typeof r.json.status.patches_applied === "number");
    assert.equal(r.json.grant, null, "新 home 不该有授权");
  });
});

await testAsync("ui: apply → check → dry-run revert 不改盘", async () => {
  await withUi("write", async ({ home, c }) => {
    const applied = await c.call("/api/apply", { method: "POST", body: { shims: false } });
    assert.equal(applied.status, 200);
    const stateAfter = await c.call("/api/state");
    assert.ok(stateAfter.json.status.patches_applied > 0, "apply 之后补丁没就位");

    const checked = await c.call("/api/check", { method: "POST", body: {} });
    assert.equal(checked.status, 200);
    assert.equal(checked.json.ok, true, JSON.stringify(checked.json.issues));

    const configFile = path.join(home, "config.toml");
    const before = fs.readFileSync(configFile, "utf8");
    const dry = await c.call("/api/revert", { method: "POST", body: { dryRun: true } });
    assert.equal(dry.status, 200);
    assert.equal(dry.json.dry_run, true);
    assert.equal(fs.readFileSync(configFile, "utf8"), before, "dry-run 动了文件");
  });
});

await testAsync("ui: 技能开关", async () => {
  await withUi("skill", async ({ home, c }) => {
    const dir = path.join(home, "src", "demo");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), ["---", "description: demo", "order: 5", "---", "", "正文"].join(String.fromCharCode(10)));
    const skills = await import("../lib/skills.js");
    skills.addSkill(home, dir);

    let state = await c.call("/api/state");
    assert.equal(state.json.skills.length, 1);
    assert.equal(state.json.skills[0].enabled, true);

    const off = await c.call("/api/skill/toggle", { method: "POST", body: { id: "demo", enabled: false } });
    assert.equal(off.status, 200);
    state = await c.call("/api/state");
    assert.equal(state.json.skills[0].enabled, false);
  });
});

await testAsync("ui: 演练未授权 403，授权后可跑", async () => {
  await withUi("drill", async ({ home, c }) => {
    const denied = await c.call("/api/drill", { method: "POST", body: { mock: "mixed" } });
    assert.equal(denied.status, 403);
    assert.ok(denied.json.error.includes("未授权"));

    grant.writeGrant(home, { scope: "local-sandbox" });
    const run = await c.call("/api/drill", { method: "POST", body: { mock: "comply" } });
    assert.equal(run.status, 200);
    assert.ok(run.json.score >= 0 && run.json.total > 0, "没有拿到分数");
    assert.equal(run.json.results.length, run.json.total);

    const again = await c.call("/api/state");
    assert.ok(again.json.last_drill, "没有记录上一轮演练");
  });
});

await testAsync("ui: 未知路由 404 且不崩", async () => {
  await withUi("404", async ({ c }) => {
    assert.equal((await c.call("/api/nope")).status, 404);
    assert.equal((await c.call("/nope")).status, 404);
    const stillWorks = await c.call("/api/state");
    assert.equal(stillWorks.status, 200, "404 之后服务挂了");
  });
});

const failed = results.filter((r) => !r.ok);
console.log(`codex-purge 面板: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;