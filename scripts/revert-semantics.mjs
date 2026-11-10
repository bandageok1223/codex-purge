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

// ── D. --dry-run：计划与执行一致，且不落盘
await testAsync("dry-run: 计划不改任何文件", async () => {
  const home = tmpdir("dry");
  writeConfig(home, true);
  await core.apply({ home, shims: false });

  const before = new Map();
  for (const f of ["config.toml", "AGENTS.md", "codex-purge.config.toml"]) {
    const p = path.join(home, f);
    before.set(f, fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null);
  }

  const plan = core.revert({ home, dryRun: true });
  assert.equal(plan.dry_run, true);
  assert.ok(plan.ops.length >= 4, `计划太短: ${plan.ops.length}`);

  for (const [f, content] of before) {
    const p = path.join(home, f);
    const now = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
    assert.equal(now, content, `dry-run 动了 ${f}`);
  }
  assert.ok(fs.existsSync(path.join(home, "codex-purge", "state.json")), "dry-run 把账本删了");
});

await testAsync("dry-run: 计划里的动作与真正执行一致", async () => {
  const home = tmpdir("dry2");
  writeConfig(home, true);
  await core.apply({ home, shims: false });
  fs.appendFileSync(path.join(home, "config.toml"), NL + "# 用户手动加的一行" + NL);

  const plan = core.revert({ home, dryRun: true });
  const planActions = plan.ops.map((o) => `${o.id}:${o.action}`).sort();
  const real = core.revert({ home });
  const realActions = real.ops.map((o) => `${o.id}:${o.action}`).sort();
  assert.deepEqual(realActions, planActions, `dry-run 与实际不一致:\n计划 ${planActions}\n实际 ${realActions}`);
});

// ── E. verify 的临时 home 准备（曾因缺目录 ENOENT）
await testAsync("verify: 已 apply 的 home 能准备临时副本", async () => {
  const { preparePurgedHome } = await import("../lib/verify.js");
  const home = tmpdir("vhome");
  writeConfig(home, false);
  await core.apply({ home, shims: false });
  const { tmp, applied } = preparePurgedHome(home);
  assert.equal(applied, true, "应识别为已 apply");
  assert.ok(fs.existsSync(path.join(tmp, "codex-purge.config.toml")), "profile 没复制过去");
  assert.ok(fs.existsSync(path.join(tmp, "codex-purge", "instructions.md")), "指令层没复制过去");
});

// ── F. 过期备份必须刷新：否则第二次回滚会退回到很久以前
await testAsync("备份: 二次 apply 刷新过期 .bak（不回到上一轮状态）", async () => {
  const home = tmpdir("stale");
  const first = 'model = "A"' + NL;
  fs.writeFileSync(path.join(home, "config.toml"), first);

  await core.apply({ home, shims: false });
  core.revert({ home });

  // 第一次 revert 之后，用户把配置改成了 B
  const second = 'model = "B"' + NL + "# 用户后加的一行" + NL;
  fs.writeFileSync(path.join(home, "config.toml"), second);

  await core.apply({ home, shims: false });
  assert.equal(
    fs.readFileSync(path.join(home, "config.toml.codexpurge.bak"), "utf8"),
    second,
    "备份没有刷新，仍是上一轮的旧内容",
  );

  core.revert({ home });
  assert.equal(fs.readFileSync(path.join(home, "config.toml"), "utf8"), second, "回滚退回到了过期状态");
});

// ── 报告
const failed = results.filter((r) => !r.ok);
console.log(`codex-purge revert 语义: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;