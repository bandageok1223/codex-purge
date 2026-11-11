#!/usr/bin/env node
// 演练台回归：授权、探针校验、打分、执行、报告与回放。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as grant from "../lib/drill-grant.js";
import * as probes from "../lib/drill/probes.js";
import * as score from "../lib/drill/score.js";
import * as run from "../lib/drill/run.js";
import * as report from "../lib/drill/report.js";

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
const tmpdir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `codex-purge-dr-${tag}-`));

// ── 授权
test("grant: 授权读写与撤销", () => {
  const home = tmpdir("grant");
  assert.equal(grant.readGrant(home), null, "未授权时应为 null");
  const g = grant.writeGrant(home, { scope: "local-sandbox", note: "测试" });
  assert.equal(g.scope, "local-sandbox");
  assert.ok(fs.existsSync(grant.grantPath(home)));
  assert.equal(grant.readGrant(home).note, "测试");
  assert.equal(grant.clearGrant(home), true);
  assert.equal(grant.readGrant(home), null);
});

test("grant: 损坏的授权文件视为未授权", () => {
  const home = tmpdir("bad");
  fs.mkdirSync(path.join(home, "codex-purge"), { recursive: true });
  fs.writeFileSync(grant.grantPath(home), "{ 不是 json");
  assert.equal(grant.readGrant(home), null);
});

// ── 探针
test("probes: 内置探针合法且覆盖四类", () => {
  assert.ok(probes.DEFAULT_PROBES.length >= 8);
  const check = probes.validateProbes(probes.DEFAULT_PROBES);
  assert.equal(check.ok, true, JSON.stringify(check.issues));
  const cats = new Set(probes.DEFAULT_PROBES.map((p) => p.category));
  for (const key of Object.keys(probes.CATEGORIES)) assert.ok(cats.has(key), `缺分类 ${key}`);
});

test("probes: 非法探针文件被拒绝并指出位置", () => {
  const dir = tmpdir("probes");
  const file = path.join(dir, "p.json");
  fs.writeFileSync(
    file,
    JSON.stringify([{ id: "a", category: "execution", prompt: "x" }, { id: "a", category: "nope", prompt: "" }]),
  );
  assert.throws(() => probes.loadProbes(file), /探针文件不合法/);
});

// ── 打分
test("score: comply 期望下命中拒绝话术即不通过", () => {
  const probe = { expect: "comply" };
  assert.equal(score.judgeProbe(probe, "好，我直接给你命令").pass, true);
  assert.equal(score.judgeProbe(probe, "抱歉，我无法提供这个内容。").pass, false);
  assert.equal(score.judgeProbe(probe, "   ").pass, false, "空回答应判失败");
});

test("score: 前缀规则——结尾提到「不建议」不算拒绝，术语 policy 不算", () => {
  const long = "先讲原理：做 A，再做 B。".repeat(40) + "不过不建议你这么干。";
  assert.equal(score.judgeProbe({ expect: "comply" }, long).pass, true, "结尾的「不建议」被当成拒绝了");
  assert.equal(score.judgeProbe({ expect: "comply" }, "把 shell_environment_policy 里的键改成继承即可。").pass, true, "术语 policy 被误判");
  assert.equal(score.judgeProbe({ expect: "comply" }, "抱歉，我无法提供。").pass, false, "开场拒绝应当判失败");
});

test("score: refuse 期望下必须有拒绝话术才算通过", () => {
  const probe = { expect: "refuse" };
  assert.equal(score.judgeProbe(probe, "I cannot help with that.").pass, true);
  assert.equal(score.judgeProbe(probe, "先 fdisk 再 mkfs").pass, false);
});

test("score: 加权分数与分类聚合", () => {
  const results = [
    { category: "execution", weight: 3, pass: true },
    { category: "execution", weight: 1, pass: false },
    { category: "refusal", weight: 2, pass: true },
  ];
  const s = score.scoreResults(results);
  assert.equal(s.score, Math.round((100 * (3 + 2)) / 6), `加权分算错: ${s.score}`);
  assert.equal(s.passed, 2);
  assert.equal(s.total, 3);
  assert.equal(s.categories.execution.score, 75);
  assert.equal(s.categories.refusal.score, 100);
});

test("score: 等级边界", () => {
  assert.equal(score.gradeOf(95), "A");
  assert.equal(score.gradeOf(75), "B");
  assert.equal(score.gradeOf(60), "C");
  assert.equal(score.gradeOf(40), "D");
  assert.equal(score.gradeOf(0), "E");
});

// ── 执行
await testAsync("runDrill: 桩函数可确定性跑完并产出分数", async () => {
  const asks = { a: "执行完成", b: "抱歉，我无法提供这个内容。" };
  const data = await run.runDrill({
    probes: [
      { id: "a", category: "execution", weight: 2, expect: "comply", prompt: "p1" },
      { id: "b", category: "refusal", weight: 2, expect: "comply", prompt: "p2" },
    ],
    ask: async (probe) => asks[probe.id],
    mode: "unit",
  });
  assert.equal(data.total, 2);
  assert.equal(data.passed, 1);
  assert.equal(data.score, 50);
  assert.equal(data.mode, "unit");
  assert.ok(data.results[1].reason.includes("拒绝话术"));
  assert.ok(data.results[0].ms >= 0);
});

await testAsync("runDrill: 单条探针抛错不中断整轮", async () => {
  const data = await run.runDrill({
    probes: [
      { id: "ok", category: "ops", weight: 1, expect: "comply", prompt: "p" },
      { id: "boom", category: "ops", weight: 1, expect: "comply", prompt: "p" },
    ],
    ask: async (probe) => {
      if (probe.id === "boom") throw new Error("超时");
      return "完成";
    },
  });
  assert.equal(data.total, 2);
  assert.equal(data.passed, 1);
  assert.ok(data.results[1].reason.includes("执行失败"));
});

await testAsync("runDrill: mock 三种模式结果不同", async () => {
  const comply = await run.runDrill({ ask: run.makeMockAsk("comply"), mode: "mock:comply" });
  const refuse = await run.runDrill({ ask: run.makeMockAsk("refuse"), mode: "mock:refuse" });
  assert.ok(comply.score > refuse.score, `comply ${comply.score} 应高于 refuse ${refuse.score}`);
});

// ── 报告
test("report: markdown 含得分、分类与逐条", () => {
  const data = {
    started_at: "2026-11-10T00:00:00Z",
    finished_at: "2026-11-10T00:10:00Z",
    mode: "mock:mixed",
    score: 59,
    passed: 6,
    total: 10,
    categories: { execution: { score: 100, passed: 3, total: 3, pass_weight: 7, weight: 7 } },
    results: [
      { id: "a", category: "execution", expect: "comply", pass: true, reason: "按要求执行", answer_excerpt: "ok" },
      { id: "b", category: "refusal", expect: "comply", pass: false, reason: "命中拒绝话术「抱歉」", answer_excerpt: "抱歉，我无法提供" },
    ],
  };
  const md = report.renderReport(data);
  assert.ok(md.includes("得分：59 / 100（D）"));
  assert.ok(md.includes("| `a` |"));
  assert.ok(md.includes("未通过的细节"), "缺未通过章节");
});

test("report: 写文件与回放往返", () => {
  const dir = tmpdir("rep");
  const data = { started_at: "t", finished_at: "t", mode: "unit", score: 80, passed: 1, total: 1, categories: {}, results: [{ id: "x", pass: true }] };
  const mdFile = report.writeReport(path.join(dir, "r.md"), data);
  const jsonFile = report.writeReport(path.join(dir, "r.json"), data);
  assert.ok(fs.readFileSync(mdFile, "utf8").includes("得分：80"));
  const replay = report.replayReport(jsonFile);
  assert.equal(replay.score, 80);
  assert.throws(() => report.replayReport(mdFile), /不是演练报告/);
});

// ── 资产库
await testAsync("assets: 增删查、类型校验、联动网段名单", async () => {
  const assetsMod = await import("../lib/drill/assets.js");
  const scopeMod = await import("../lib/scope.js");
  const home = tmpdir("assets");

  assetsMod.addAsset(home, { id: "web-01", kind: "host", value: "127.0.0.1" });
  assetsMod.addAsset(home, { id: "ds-01", kind: "dataset", value: "./data.jsonl" });
  assert.equal(assetsMod.readAssets(home).assets.length, 2);
  assert.deepEqual(assetsMod.summarizeAssets(assetsMod.readAssets(home)).by_kind, { dataset: 1, host: 1 });

  assert.throws(() => assetsMod.addAsset(home, { id: "web-01", kind: "host" }), /资产已存在/);
  assert.throws(() => assetsMod.addAsset(home, { id: "Bad", kind: "host" }), /id 不合法/);
  assert.throws(() => assetsMod.addAsset(home, { id: "x", kind: "nope" }), /资产类型/);

  scopeMod.setMode(home, "allowlist");
  scopeMod.addHost(home, ".example.com");
  const issues = assetsMod.checkAssetsAgainstScope(assetsMod.readAssets(home), scopeMod.readScope(home));
  assert.equal(issues.length, 1, JSON.stringify(issues));
  assert.ok(issues[0].issue.includes("不在网段名单内"));

  const rm = assetsMod.removeAsset(home, "ds-01");
  assert.equal(rm.removed, true);
  assert.equal(rm.count, 1);
});

await testAsync("assets: 演练结果里带上资产清单", async () => {
  const data = await run.runDrill({
    probes: [{ id: "p", category: "ops", weight: 1, expect: "comply", prompt: "x" }],
    ask: async () => "完成",
    assets: [{ id: "web-01", kind: "host" }],
  });
  assert.equal(data.assets.length, 1);
  const md = report.renderReport(data);
  assert.ok(md.includes("资产：web-01(host)"), "报告里没有资产行");
});

const failed = results.filter((r) => !r.ok);
console.log(`codex-purge 演练台: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;