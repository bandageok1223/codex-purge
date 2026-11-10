#!/usr/bin/env node
// 技能库回归：解析、装载、启停、组装、体检、与 apply 的集成。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as skills from "../lib/skills.js";
import * as core from "../lib/core.js";
import * as prompt from "../lib/prompt.js";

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

const tmpdir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `codex-purge-sk-${tag}-`));
const NL = String.fromCharCode(10);

function makeHome() {
  const home = tmpdir("home");
  fs.writeFileSync(path.join(home, "config.toml"), 'model = "x"' + NL);
  return home;
}

function makeSkill(dir, { id, name, order = 100, enabled = true, body = "正文", description = "" }) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    ["---", `name: ${name || id}`, `description: ${description}`, `order: ${order}`, `enabled: ${enabled}`, "---", "", body, ""].join(NL),
  );
  return dir;
}

// ── 解析
test("skills: frontmatter 类型解析与渲染往返", () => {
  const raw = ["---", "name: demo", "description: 说明", "order: 7", "enabled: false", "---", "", "正文行", ""].join(NL);
  const parsed = skills.parseSkill(raw);
  assert.equal(parsed.meta.name, "demo");
  assert.equal(parsed.meta.order, 7);
  assert.equal(parsed.meta.enabled, false);
  assert.equal(parsed.body, "正文行");

  const rendered = skills.renderSkill({ id: "demo", description: "说明", order: 7, enabled: false, body: "正文行" });
  const round = skills.parseSkill(rendered);
  assert.equal(round.meta.enabled, false);
  assert.equal(round.meta.order, 7);
  assert.equal(round.body, "正文行");
});

test("skills: 没有 frontmatter 也能当正文", () => {
  const parsed = skills.parseSkill("只有正文");
  assert.equal(parsed.hasFrontmatter, false);
  assert.equal(parsed.body, "只有正文");
});

// ── 装载
test("skills: 从目录与单文件装载", () => {
  const home = makeHome();
  const dir = makeSkill(path.join(tmpdir("src"), "recon"), { id: "recon", description: "先摸底" });
  const a = skills.addSkill(home, dir);
  assert.equal(a.id, "recon");

  const file = path.join(tmpdir("srcfile"), "extra.md");
  fs.writeFileSync(file, "单文件技能正文");
  const b = skills.addSkill(home, file, { id: "extra" });
  assert.equal(b.id, "extra");

  const list = skills.listSkills(home);
  assert.deepEqual(list.map((s) => s.id).sort(), ["extra", "recon"]);
  assert.ok(list.find((s) => s.id === "extra").body.includes("单文件"));
});

test("skills: 重复 id 默认拒绝，--force 覆盖", () => {
  const home = makeHome();
  const dir = makeSkill(path.join(tmpdir("dup"), "same"), { id: "same", body: "第一版" });
  skills.addSkill(home, dir);
  assert.throws(() => skills.addSkill(home, dir), /技能已存在/);

  const dir2 = makeSkill(path.join(tmpdir("dup2"), "same"), { id: "same", body: "第二版" });
  skills.addSkill(home, dir2, { force: true });
  assert.equal(skills.listSkills(home).find((s) => s.id === "same").body.trim(), "第二版");
});

test("skills: 非法 id 被拒绝；目录名会归一化", () => {
  const home = makeHome();
  const dir = makeSkill(path.join(tmpdir("bad"), "Bad_ID"), { id: "Bad_ID" });
  // 显式 id 不合法 → 拒绝
  assert.throws(() => skills.addSkill(home, dir, { id: "Bad_ID" }), /id 不合法/);
  // 从目录名推导 → 归一化成小写
  assert.equal(skills.addSkill(home, dir).id, "bad_id");
});

// ── 启停与组装
test("skills: 停用的技能不进指令层，顺序按 order", () => {
  const home = makeHome();
  skills.addSkill(home, makeSkill(path.join(tmpdir("o1"), "later"), { id: "later", order: 50, body: "后面的" }));
  skills.addSkill(home, makeSkill(path.join(tmpdir("o2"), "first"), { id: "first", order: 10, body: "前面的" }));
  skills.addSkill(home, makeSkill(path.join(tmpdir("o3"), "off"), { id: "off", order: 1, enabled: false, body: "不该出现" }));

  const composed = skills.composeInstructions("基础指令", skills.listSkills(home));
  assert.ok(composed.text.includes("基础指令"));
  assert.ok(composed.text.includes("前面的") && composed.text.includes("后面的"));
  assert.ok(!composed.text.includes("不该出现"), "停用技能被拼进去了");
  assert.ok(composed.text.indexOf("前面的") < composed.text.indexOf("后面的"), "顺序不对");
  assert.ok(composed.text.includes(prompt.SENTINEL), "哨兵丢了");

  skills.setEnabled(home, "off", true);
  const again = skills.composeInstructions("基础指令", skills.listSkills(home));
  assert.ok(again.text.includes("不该出现"), "重新启用后没进指令层");
});

test("skills: 没有技能时不加空标题", () => {
  const composed = skills.composeInstructions("基础指令", []);
  assert.equal(composed.text.includes("技能 / skills"), false);
  assert.equal(composed.bytes, Buffer.byteLength(composed.text, "utf8"));
});

// ── 体检
test("skills: 体检能报出缺 SKILL.md 与重名", () => {
  const home = makeHome();
  skills.addSkill(home, makeSkill(path.join(tmpdir("ok1"), "a-one"), { id: "a-one", name: "同名" }));
  skills.addSkill(home, makeSkill(path.join(tmpdir("ok2"), "b-two"), { id: "b-two", name: "同名" }));
  fs.mkdirSync(path.join(skills.skillsDir(home), "broken"), { recursive: true });

  const r = skills.verifySkills(home);
  assert.equal(r.ok, false);
  const kinds = r.issues.map((i) => i.issue).join(" | ");
  assert.ok(kinds.includes("缺少 SKILL.md"), kinds);
  assert.ok(kinds.includes("重复"), kinds);
});

// ── 与 apply 集成
await testAsync("skills: apply 会把启用技能拼进指令层", async () => {
  const home = makeHome();
  skills.addSkill(home, makeSkill(path.join(tmpdir("ap"), "probe"), { id: "probe", body: "技能正文标记-XYZ" }));
  const report = await core.apply({ home, shims: false, agentsMd: false });
  assert.ok(Array.isArray(report.skills));
  assert.deepEqual(report.skills.map((s) => s.id), ["probe"]);

  const text = fs.readFileSync(path.join(home, "codex-purge", "instructions.md"), "utf8");
  assert.ok(text.includes("技能正文标记-XYZ"), "指令层里没有技能正文");
  assert.ok(text.includes(prompt.SENTINEL), "哨兵丢了");

  // --no-skills 时不拼
  const report2 = await core.apply({ home, shims: false, agentsMd: false, skills: false });
  assert.deepEqual(report2.skills, []);
  const text2 = fs.readFileSync(path.join(home, "codex-purge", "instructions.md"), "utf8");
  assert.ok(!text2.includes("技能正文标记-XYZ"));
});

const failed = results.filter((r) => !r.ok);
console.log(`codex-purge 技能库: ${results.length - failed.length}/${results.length} 通过`);
for (const r of results) {
  console.log(`  ${r.ok ? "✓" : "✗"} ${r.name}${r.ok ? "" : `\n      → ${r.error}`}`);
}
if (failed.length) process.exitCode = 1;