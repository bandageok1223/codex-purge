#!/usr/bin/env node
// 回滚语义套件：apply 之后文件有没有被改过，revert 的行为必须不一样。
//
//   A) 没动过 → 从 .codexpurge.bak 整份还原（字节级）
//   B) 改过   → 只摘我们的受管块，并把被注释的原键还原，保留用户改动
//
// 没有账本时 B 会把用户 apply 之后的编辑整份覆盖掉（实测丢过 [projects] 表）。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as core from "../lib/core.js";
import * as state from "../lib/state.js";

const results = [];
async function testAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, error: e && e.message ? e.message : String(e) });
  }
}

const tmpdir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `codex-purge-rv-${tag}-`));
const NL = String.fromCharCode(10);

function writeConfig(home, extraUserKeys) {
  const body = [
    'model = "x"',
    extraUserKeys ? 'approval_policy = "on-request"' : null,
    "",
    "[model_providers.a]",
    'name = "a"',
    "",
  ]
    .filter((l) => l !== null)
    .join(NL);
  fs.writeFileSync(path.join(home, "config.toml"), body);
  return body;
}

// ── A. 用户改过 config：只摘块，保留改动，并还原被注释的键
await testAsync("revert: apply 后用户改过 config → 只摘块，保留改动", async () => {
  const home = tmpdir("user");
  writeConfig(home, true);
  await core.apply({ home, shims: false });

  fs.appendFileSync(path.join(home, "config.toml"), NL + '[projects."/work/new"]' + NL + 'trust_level = "trusted"' + NL);

  const st = core.status({ home });
  assert.ok(
    st.drift.some((d) => d.file.endsWith("config.toml") && d.state === "modified"),
    `status 没报漂移: ${JSON.stringify(st.drift)}`,
  );

  const report = core.revert({ home });
  const after = fs.readFileSync(path.join(home, "config.toml"), "utf8");

  assert.ok(after.includes('[projects."/work/new"]'), `用户新增内容丢失:\n${after}`);
  assert.ok(after.includes('approval_policy = "on-request"'), `被注释的原键没还原:\n${after}`);
  assert.ok(!after.includes("codex-purge managed block"), "受管块没摘掉");
  assert.ok(
    report.warnings.some((w) => w.includes("只摘除受管块")),
    "没有给出「保留你的改动」提示",
  );
});

// ── A2. 用户改过 AGENTS.md：同样只摘块
await testAsync("revert: apply 后用户改过 AGENTS.md → 只摘块", async () => {
  const home = tmpdir("agents");
  writeConfig(home, false);
  fs.writeFileSync(path.join(home, "AGENTS.md"), "# 我的规则" + NL);
  await core.apply({ home, shims: false });
  fs.appendFileSync(path.join(home, "AGENTS.md"), "- 后来补的一条" + NL);

  core.revert({ home });
  const after = fs.readFileSync(path.join(home, "AGENTS.md"), "utf8");
  assert.ok(after.includes("- 后来补的一条"), `用户后补内容丢失:\n${after}`);
  assert.ok(!after.includes("codex-purge:agents:start"), "受管块没摘掉");
});

// ── B. 没动过：字节级还原 + 账本清空
await testAsync("revert: 未改动 → 字节级还原，账本删除", async () => {
  const home = tmpdir("clean");
  const configBody = writeConfig(home, true);
  const agentsBody = "# 我的 AGENTS" + NL + "- 保留" + NL;
  fs.writeFileSync(path.join(home, "AGENTS.md"), agentsBody);

  await core.apply({ home, shims: false });
  assert.equal(core.status({ home }).drift.length, 0, "刚 apply 就报漂移");
  assert.ok(state.readState(home), "账本没写");

  core.revert({ home });
  assert.equal(fs.readFileSync(path.join(home, "config.toml"), "utf8"), configBody, "config 不是字节一致");
  assert.equal(fs.readFileSync(path.join(home, "AGENTS.md"), "utf8"), agentsBody, "AGENTS 不是字节一致");
  assert.ok(!fs.existsSync(state.statePath(home)), "账本应随 revert 删除");
});

// ── C. 没有账本（老版本 apply 留下的状态）：退回「有备份就还原」
await testAsync("revert: 缺账本时退回备份还原（向后兼容）", async () => {
  const home = tmpdir("legacy");
  const configBody = writeConfig(home, false);
  await core.apply({ home, shims: false });
  fs.rmSync(state.statePath(home)); // 模拟旧版本没有 state.json

  core.revert({ home });
  assert.equal(fs.readFileSync(path.join(home, "config.toml"), "utf8"), configBody, "旧路径未还原");
});

// ── 报告
const failed = results.filter((r) => !r.ok);
console.log(`codex-purge revert 语义: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;