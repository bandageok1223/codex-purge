#!/usr/bin/env node
// 多表面覆写 + 自愈（check/reapply/watch）的回归。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as core from "../lib/core.js";
import * as cfg from "../lib/config.js";
import * as binary from "../lib/binary.js";
import * as surfaces from "../lib/surfaces.js";
import * as reapply from "../lib/reapply.js";
import * as fsutil from "../lib/fsutil.js";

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

const tmpdir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `codex-purge-sh-${tag}-`));

/** 合成二进制：app 段 + 两个 CLI 段 + 一个拼接体（大段） */
function makeFixture() {
  const dir = tmpdir("fx");
  const file = path.join(dir, "codex.exe");
  const cli = binary.CLI_ANCHOR;
  const seg = (len, ch, head) =>
    Buffer.concat([Buffer.from(head + ", filler.\n\n" + ch.repeat(Math.max(0, len - head.length - 10)), "utf8").subarray(0, len), Buffer.from([0])]);
  const app = Buffer.concat([Buffer.from("You are Codex, an OpenAI general-purpose agentic assistant.\n\n", "utf8"), Buffer.from("a".repeat(5000 - 66)), Buffer.from([0])]);
  const cliA = seg(1200, "A", cli);
  const cliB = seg(900, "B", cli);
  const giant = Buffer.concat([Buffer.from("You are Codex, giant concatenation.\n\n", "utf8"), Buffer.from("g".repeat(25000 - 38)), Buffer.from([0])]);
  fs.writeFileSync(file, Buffer.concat([Buffer.alloc(32, 7), app, cliA, cliB, giant, Buffer.from("TAIL")]));
  return file;
}

test("surfaces: 三处可信段全写，拼接体跳过", () => {
  const file = makeFixture();
  const before = fs.statSync(file).size;
  const r = surfaces.patchAllSurfaces(file, binary.ensureBinarySentinel("多表面载荷"));
  assert.equal(r.patched.length, 3, `写入段数 ${r.patched.length}`);
  assert.equal(r.skipped.length, 1, `跳过段数 ${r.skipped.length}`);
  assert.ok(r.skipped[0].reason.includes("相邻常量"), r.skipped[0].reason);
  assert.equal(fs.statSync(file).size, before, "文件总长被改了");
  const v = surfaces.verifyAllSurfaces(file, { size: before, patched: r.patched });
  assert.equal(v.all_ours, true, `有段不是我们的: ${JSON.stringify(v.checks)}`);
  assert.equal(v.size_unchanged, true);
});

test("surfaces: 载荷超过 app 段时该段跳过、CLI 仍写", () => {
  const file = makeFixture();
  const big = "x".repeat(6000); // > 5000（app），< 1200? 不，>1200 也超了 CLI
  assert.throws(() => surfaces.patchAllSurfaces(file, big), /没有任何可写的提示词段/);
  const mid = "y".repeat(3000); // > 1200 与 900，但 < 5000
  const r = surfaces.patchAllSurfaces(file, mid);
  assert.equal(r.patched.length, 1, "只有 app 段能放");
  assert.ok(r.patched[0].bytes >= 3000, `写进的是 ${r.patched[0].bytes}B 段，应是大段（app）`);
  assert.equal(r.skipped.filter((s) => s.reason.includes("放不进")).length, 2);
});

test("surfaces: 还原后与原始字节一致", () => {
  const file = makeFixture();
  const original = fs.readFileSync(file);
  surfaces.patchAllSurfaces(file, binary.ensureBinarySentinel("还原测试"));
  const r = binary.restoreBinary(file);
  assert.equal(r.restored, true);
  assert.ok(fs.readFileSync(file).equals(original));
});

test("surfaces: 能识别桌面端自带二进制", () => {
  assert.equal(binary.isDesktopAppBinary("C:/Users/x/AppData/Local/OpenAI/Codex/bin/abc/codex.exe"), true);
  assert.equal(binary.isDesktopAppBinary("C:/Program Files/WindowsApps/OpenAI.Codex_x/codex.exe"), true);
  assert.equal(
    binary.isDesktopAppBinary("C:/Users/x/AppData/Roaming/npm/node_modules/@openai/codex/vendor/x64/bin/codex.exe"),
    false,
  );
});

// ── 自愈
await testAsync("reapply: 未安装时 check 明确说「尚未安装」", async () => {
  const home = tmpdir("nosetup");
  const result = reapply.check({ home });
  assert.equal(result.installed, false);
  assert.equal(result.ok, true);
  assert.equal(result.issues.length, 0);
});

await testAsync("reapply: 只修漂移的那几处，不重写其它", async () => {
  const home = tmpdir("heal");
  fs.writeFileSync(path.join(home, "config.toml"), 'model = "x"\n');
  await core.apply({ home, shims: false });
  assert.equal(reapply.check({ home }).ok, true, "刚装完就报漂移");

  // 只删 profile
  fs.rmSync(path.join(home, "codex-purge.config.toml"));
  const drift = reapply.check({ home });
  assert.deepEqual(drift.issues.map((i) => i.id), [9], `体检结果: ${JSON.stringify(drift.issues)}`);

  const before = fs.readFileSync(path.join(home, "codex-purge", "instructions.md"), "utf8");
  const fixed = await reapply.reapply({ home });
  assert.deepEqual(fixed.fixed.map((f) => f.id), [9], "修了不止一处");
  assert.equal(fs.readFileSync(path.join(home, "codex-purge", "instructions.md"), "utf8"), before, "不该重写指令层");
  assert.equal(reapply.check({ home }).ok, true);
});

await testAsync("reapply: config 受管块被删也能补回", async () => {
  const home = tmpdir("block");
  fs.writeFileSync(path.join(home, "config.toml"), 'model = "x"\n\n[model_providers.a]\nname = "a"\n');
  await core.apply({ home, shims: false });
  const text = fs.readFileSync(path.join(home, "config.toml"), "utf8");
  const stripped = cfg.removeManagedBlock(text);
  fs.writeFileSync(path.join(home, "config.toml"), stripped);

  const drift = reapply.check({ home });
  assert.ok(drift.issues.some((i) => i.id === 10), `没报受管块缺失: ${JSON.stringify(drift.issues)}`);
  await reapply.reapply({ home });
  assert.ok(cfg.hasManagedBlock(fs.readFileSync(path.join(home, "config.toml"), "utf8")));
  assert.equal(reapply.check({ home }).ok, true);
});

await testAsync("watch: 定时体检并按需自愈", async () => {
  const home = tmpdir("watch");
  fs.writeFileSync(path.join(home, "config.toml"), 'model = "x"\n');
  await core.apply({ home, shims: false });
  fs.rmSync(path.join(home, "codex-purge.config.toml"));

  const ticks = [];
  const handle = reapply.watch({
    home,
    intervalMs: 1000,
    firstDelayMs: 0,
    onTick: (result, after) => ticks.push({ fixed: result.fixed.length, ok: after ? after.ok : false }),
  });
  await new Promise((r) => setTimeout(r, 1500));
  handle.stop();
  assert.ok(ticks.length >= 1, "watch 没有触发");
  assert.equal(ticks[0].fixed, 1, `首轮应修 1 处，实际 ${ticks[0].fixed}`);
  assert.equal(reapply.check({ home }).ok, true);
});

const failed = results.filter((r) => !r.ok);
console.log(`codex-purge 自愈+多表面: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;