#!/usr/bin/env node
// 逆向层与状态卡的回归：用合成二进制做，不碰真实安装。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as binary from "../lib/binary.js";
import * as badge from "../lib/badge.js";

const results = [];
function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (e) {
    results.push({ name, ok: false, error: e && e.message ? e.message : String(e) });
  }
}

const tmpdir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `codex-purge-bin-${tag}-`));

/**
 * 合成一个「像真二进制」的 fixture：
 *   [64B 头部][CLI 段 A (1200B)][NUL][64B 指针垃圾][CLI 段 B (900B)][NUL][尾]
 */
function makeFixture() {
  const dir = tmpdir("fx");
  const file = path.join(dir, "codex.exe");
  const head = Buffer.alloc(64, 0x11);
  const bodyA = Buffer.concat([
    Buffer.from(binary.CLI_ANCHOR + ", a terminal-based coding assistant.\n\n", "utf8"),
    Buffer.from("A".repeat(1200 - (binary.CLI_ANCHOR.length + 34)), "utf8"),
    Buffer.from([0]),
  ]);
  const mid = Buffer.alloc(64, 0x22);
  const bodyB = Buffer.concat([
    Buffer.from(binary.CLI_ANCHOR + ", second copy for the app surface.\n\n", "utf8"),
    Buffer.from("B".repeat(900 - (binary.CLI_ANCHOR.length + 39)), "utf8"),
    Buffer.from([0]),
  ]);
  const tail = Buffer.from("models-manager\0tail-data", "utf8");
  fs.writeFileSync(file, Buffer.concat([head, bodyA, mid, bodyB, tail]));
  return { dir, file };
}

test("binary: inspect 找到两段 CLI 提示词", () => {
  const { file } = makeFixture();
  const info = binary.extractPrompt(file);
  assert.equal(info.cli_surfaces.length, 2, `应有两段，实际 ${info.cli_surfaces.length}`);
  assert.ok(info.primary, "没有主段");
  assert.equal(info.primary.patched, false);
  assert.ok(info.primary.text.startsWith(binary.CLI_ANCHOR));
});

test("binary: 等长覆写两段，长度不变、哨兵出现、锚点消失", () => {
  const { file } = makeFixture();
  const before = fs.readFileSync(file);
  const r = binary.patchPrompt(file, binary.ensureBinarySentinel("替换后的短提示词"));
  assert.equal(r.surfaces.length, 2);
  for (const s of r.surfaces) assert.equal(s.written + s.padded, s.bytes, "段长被改变了");

  const after = fs.readFileSync(file);
  assert.equal(after.length, before.length, "文件总长被改变");
  const v = binary.verifyPatch(file);
  assert.equal(v.sentinel_count, 2, `哨兵数量异常: ${v.sentinel_count}`);
  assert.equal(v.original_anchor_present, false, "原锚点还在");
});

test("binary: 覆写是幂等的（不会越写越多）", () => {
  const { file } = makeFixture();
  const text = binary.ensureBinarySentinel("幂等测试");
  binary.patchPrompt(file, text);
  binary.patchPrompt(file, text);
  assert.equal(binary.verifyPatch(file).sentinel_count, 2);
});

test("binary: 换更短的载荷重写，段长不漂移", () => {
  const { file } = makeFixture();
  const sizes = [];
  for (const text of ["第一次比较长的载荷".repeat(10), "第二次短载荷", "第三次又换一个"]) {
    const r = binary.patchPrompt(file, binary.ensureBinarySentinel(text));
    sizes.push(r.surfaces.map((s) => s.bytes).join(","));
  }
  assert.equal(new Set(sizes).size, 1, `段长发生漂移: ${sizes.join(" → ")}`);
  assert.equal(binary.verifyPatch(file).sentinel_count, 2);
});

test("binary: 超长提示词必须被拒绝（等长硬约束）", () => {
  const { file } = makeFixture();
  const tooLong = "x".repeat(5000);
  assert.throws(() => binary.patchPrompt(file, tooLong), /超过最短 CLI 段/, "超长没有被拒绝");
  assert.equal(binary.verifyPatch(file).sentinel_present, false, "失败时不应写盘");
});

test("binary: revert 字节级还原", () => {
  const { file } = makeFixture();
  const original = fs.readFileSync(file);
  binary.patchPrompt(file, binary.ensureBinarySentinel("回滚测试"));
  assert.notEqual(fs.readFileSync(file).toString("base64"), original.toString("base64"));
  const r = binary.restoreBinary(file);
  assert.equal(r.restored, true);
  assert.ok(fs.readFileSync(file).equals(original), "还原后字节不一致");
});

test("binary: 没有备份时 revert 给出原因而不是崩", () => {
  const { file } = makeFixture();
  const r = binary.restoreBinary(file);
  assert.equal(r.restored, false);
  assert.ok(String(r.reason).includes("没有备份"));
});

test("badge: 渲染出合法 SVG 且包含关键信息", () => {
  const svg = badge.renderBadge({
    codexVersion: "0.167.0",
    patchesApplied: 11,
    patchesTotal: 14,
    verifyOk: true,
    binaryPatched: true,
    upstream: "0.167.0",
    at: new Date("2026-11-10T06:00:00Z"),
  });
  assert.ok(svg.startsWith("<svg"), "不是 SVG");
  assert.ok(svg.includes("codex 0.167.0"), "缺版本");
  assert.ok(svg.includes("patches 11/14"), "缺补丁计数");
  assert.ok(svg.includes("binary patched"), "缺二进制状态");
  assert.ok(!svg.includes("undefined"), "渲染出现 undefined");
  // 粗校验：标签闭合数量一致
  const opens = (svg.match(/<rect/g) || []).length;
  const closes = (svg.match(/\/>/g) || []).length;
  assert.ok(closes >= opens, "标签未闭合");
});

test("badge: 写文件", () => {
  const dir = tmpdir("badge");
  const out = path.join(dir, "state.svg");
  badge.writeBadge(out, { codexVersion: "0.163.0", patchesApplied: 0, patchesTotal: 14 });
  const text = fs.readFileSync(out, "utf8");
  assert.ok(text.includes("<svg") && text.includes("patches 0/14"));
});

const failed = results.filter((r) => !r.ok);
console.log(`codex-purge 逆向层: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;