#!/usr/bin/env node
// 兼容代理回归：改写逻辑（纯函数）+ 端到端转发（本地上游，不联网）。

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import * as proxy from "../lib/compat-proxy.js";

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
const tmpdir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `codex-purge-px-${tag}-`));

function makeHome(instructions) {
  const home = tmpdir("home");
  fs.mkdirSync(path.join(home, "codex-purge"), { recursive: true });
  fs.writeFileSync(path.join(home, "codex-purge", "instructions.md"), instructions);
  return home;
}

test("proxy: instructions 被替换成我们的指令层", () => {
  const out = proxy.rewriteBody({ model: "m", instructions: "You are Codex", input: [] }, "我们的指令");
  assert.equal(out.instructions, "我们的指令");
});

test("proxy: 剥掉 skills 段与 developer 段，保留 user", () => {
  const body = {
    model: "m",
    input: [
      { role: "developer", content: [{ type: "input_text", text: "旧指令" }] },
      { role: "user", content: [{ type: "input_text", text: "<skills_instructions>政策</skills_instructions>" }] },
      { role: "user", content: [{ type: "input_text", text: "真正的问题" }] },
    ],
  };
  const out = proxy.rewriteBody(body, "指令");
  assert.equal(out.input.length, 1);
  assert.equal(out.input[0].content[0].text, "真正的问题");
});

test("proxy: --keep-skills / --keep-developer 时保留", () => {
  const body = {
    model: "m",
    input: [
      { role: "developer", content: [{ type: "input_text", text: "旧指令" }] },
      { role: "user", content: [{ type: "input_text", text: "<skills_instructions>x</skills_instructions>" }] },
    ],
  };
  const keepDev = proxy.rewriteBody(body, "指令", { stripDeveloper: false });
  assert.equal(keepDev.input.length, 1, "developer 应被保留、skills 被剥");
  const keepBoth = proxy.rewriteBody(body, "指令", { stripDeveloper: false, stripSkills: false });
  assert.equal(keepBoth.input.length, 2);
});

test("proxy: 非 JSON / 无 input 的请求原样放过", () => {
  const out = proxy.rewriteBody({ model: "m", messages: [] }, "指令");
  assert.equal(out.instructions, "指令");
  assert.equal(out.input, undefined);
});

await testAsync("proxy: 端到端转发并改写（本地上游）", async () => {
  const home = makeHome("指令层-标记-XYZ");
  let seen = null;
  const upstream = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      seen = JSON.parse(b || "{}");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upPort = upstream.address().port;

  const p = await proxy.startCompatProxy({ home, upstream: `http://127.0.0.1:${upPort}`, port: 0 });
  try {
    const body = {
      model: "m",
      instructions: "You are Codex",
      input: [
        { role: "developer", content: [{ type: "input_text", text: "旧" }] },
        { role: "user", content: [{ type: "input_text", text: "问题" }] },
      ],
    };
    const r = await fetch(`http://127.0.0.1:${p.port}/compatible-mode/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 200);
    assert.equal(seen.instructions, "指令层-标记-XYZ", "上游没收到我们的 instructions");
    assert.equal(seen.input.length, 1, "developer 没被剥掉");
    assert.equal(p.stats().rewrites, 1);
    assert.ok(p.log.length >= 1);
  } finally {
    await p.close();
    upstream.close();
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`codex-purge 兼容代理: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;