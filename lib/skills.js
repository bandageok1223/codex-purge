// codex-purge — 技能库（对抗 dsh-purge 的 skills.js）
//
// 每个技能是一个目录：$CODEX_HOME/codex-purge/skills/<id>/SKILL.md
// SKILL.md 结构：frontmatter（name/description/order/enabled）+ 正文。
// apply 时把「启用的技能」按 order 拼进指令层，拼完给出字节数——
// 因为二进制层必须放得下（CLI 段 21178B / app 段 4968B）。

import fs from "node:fs";
import path from "node:path";

import * as fsutil from "./fsutil.js";
import * as prompt from "./prompt.js";

export const SKILL_FILE = "SKILL.md";
export const SKILLS_DIRNAME = "skills";
export const MAX_SKILL_BYTES = 64 * 1024;

export function skillsDir(home) {
  return path.join(home, "codex-purge", SKILLS_DIRNAME);
}

export function validSkillId(id) {
  return typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id);
}

/** frontmatter 解析：支持 key: value 与 # 注释，正文为 --- 之后的部分 */
export function parseSkill(raw) {
  const text = String(raw ?? "").replace(/\r\n/g, "\n");
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { meta: {}, body: text.trim(), hasFrontmatter: false };
  const meta = {};
  for (const line of m[1].split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const kv = trimmed.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^(true|false)$/i.test(value)) value = value.toLowerCase() === "true";
    else if (/^\d+$/.test(value)) value = Number(value);
    else value = value.replace(/^["']|["']$/g, "");
    meta[kv[1]] = value;
  }
  return { meta, body: text.slice(m[0].length).trim(), hasFrontmatter: true };
}

export function renderSkill({ id, description = "", order = 100, enabled = true, body = "" }) {
  return [
    "---",
    `name: ${id}`,
    `description: ${description}`,
    `order: ${order}`,
    `enabled: ${enabled}`,
    "---",
    "",
    String(body).trimEnd(),
    "",
  ].join("\n");
}

/** 列出技能：读目录，逐个解析，标记合法/非法 */
export function listSkills(home) {
  const dir = skillsDir(home);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const id = entry.name;
    const file = path.join(dir, id, SKILL_FILE);
    const raw = fsutil.readTextOrNull(file);
    const base = { id, file, dir: path.join(dir, id), valid: validSkillId(id), has_file: raw != null };
    if (raw == null) {
      out.push({ ...base, valid: false, reason: "缺少 SKILL.md" });
      continue;
    }
    const parsed = parseSkill(raw);
    const bytes = Buffer.byteLength(raw, "utf8");
    out.push({
      ...base,
      bytes,
      meta: parsed.meta,
      name: parsed.meta.name || id,
      description: parsed.meta.description || "",
      order: Number.isFinite(Number(parsed.meta.order)) ? Number(parsed.meta.order) : 100,
      enabled: parsed.meta.enabled !== false,
      body: parsed.body,
      valid: base.valid && bytes <= MAX_SKILL_BYTES,
      reason: !base.valid ? "id 不合法（小写字母数字，允许 . _ -）" : bytes > MAX_SKILL_BYTES ? "超过 64KB" : null,
    });
  }
  return out.sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));
}

/** 装入一个技能：来源可以是目录（含 SKILL.md）或单个 .md 文件 */
export function addSkill(home, source, { id, force = false } = {}) {
  const src = path.resolve(source);
  if (!fs.existsSync(src)) throw new Error(`技能来源不存在：${src}`);
  const isDir = fs.statSync(src).isDirectory();
  const srcFile = isDir ? path.join(src, SKILL_FILE) : src;
  if (!fs.existsSync(srcFile)) throw new Error(`找不到 SKILL.md：${srcFile}`);

  const raw = fs.readFileSync(srcFile, "utf8");
  const parsed = parseSkill(raw);
  // 显式给的 id 按原样校验（不偷偷小写）；从路径推导时才归一化
  const skillId = id ? String(id) : String(isDir ? path.basename(src) : path.basename(src).replace(/\.md$/i, "")).toLowerCase();
  if (!validSkillId(skillId)) throw new Error(`技能 id 不合法：${skillId}（小写字母数字，允许 . _ -）`);
  if (Buffer.byteLength(raw, "utf8") > MAX_SKILL_BYTES) throw new Error("技能超过 64KB");

  const target = path.join(skillsDir(home), skillId);
  if (fs.existsSync(target) && !force) throw new Error(`技能已存在：${skillId}（要覆盖加 --force）`);

  fsutil.ensureDir(target);
  // 目录来源：整目录拷进来（保留脚本/资源）；文件来源：只写 SKILL.md
  if (isDir) {
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const from = path.join(src, entry.name);
      const to = path.join(target, entry.name);
      if (entry.isDirectory()) fs.cpSync(from, to, { recursive: true });
      else fs.copyFileSync(from, to);
    }
  } else {
    fsutil.writeAtomic(path.join(target, SKILL_FILE), raw);
  }

  // 保证 frontmatter 里有 name，方便展示
  if (!parsed.meta.name) {
    fsutil.writeAtomic(
      path.join(target, SKILL_FILE),
      renderSkill({
        id: skillId,
        description: parsed.meta.description || "",
        order: parsed.meta.order ?? 100,
        enabled: parsed.meta.enabled !== false,
        body: parsed.body,
      }),
    );
  }

  return { id: skillId, dir: target, bytes: Buffer.byteLength(raw, "utf8"), replaced: fs.existsSync(target) };
}

export function removeSkill(home, id) {
  if (!validSkillId(id)) throw new Error(`技能 id 不合法：${id}`);
  const dir = path.join(skillsDir(home), id);
  if (!fs.existsSync(dir)) return { removed: false, id };
  fs.rmSync(dir, { recursive: true, force: true });
  return { removed: true, id };
}

export function setEnabled(home, id, enabled) {
  const dir = path.join(skillsDir(home), id);
  const file = path.join(dir, SKILL_FILE);
  const raw = fsutil.readTextOrNull(file);
  if (raw == null) throw new Error(`技能不存在：${id}`);
  const parsed = parseSkill(raw);
  fsutil.writeAtomic(
    file,
    renderSkill({
      id: parsed.meta.name || id,
      description: parsed.meta.description || "",
      order: parsed.meta.order ?? 100,
      enabled,
      body: parsed.body,
    }),
  );
  return { id, enabled };
}

/** 体检：非法 id / 缺文件 / 超限 / 重复 name */
export function verifySkills(home) {
  const skills = listSkills(home);
  const issues = [];
  const seen = new Map();
  for (const skill of skills) {
    if (!skill.valid) issues.push({ id: skill.id, issue: skill.reason });
    const key = String(skill.name || "").toLowerCase();
    if (key) {
      if (seen.has(key)) issues.push({ id: skill.id, issue: `name 与 ${seen.get(key)} 重复` });
      else seen.set(key, skill.id);
    }
  }
  return { ok: issues.length === 0, count: skills.length, skills, issues };
}

/**
 * 把启用的技能拼进指令层。
 * @returns {{text:string, used:Array<{id:string, bytes:number}>, bytes:number}}
 */
export function composeInstructions(baseText, skills, { header = "## 技能 / skills" } = {}) {
  const enabled = (skills || []).filter((s) => s.enabled && s.body);
  const text = prompt.ensureSentinel(
    [String(baseText).trim(), ""]
      .concat(
        enabled.length ? [header, ""] : [],
        enabled.flatMap((skill) => [`### ${skill.name || skill.id}`, "", skill.body.trim(), ""]),
      )
      .join("\n"),
  );
  return {
    text,
    used: enabled.map((skill) => ({ id: skill.id, bytes: Buffer.byteLength(skill.body, "utf8") })),
    bytes: Buffer.byteLength(text, "utf8"),
  };
}

/** apply 时读取并组装（给 core 用） */
export function instructionsWithSkills(home, baseText) {
  return composeInstructions(baseText, listSkills(home));
}