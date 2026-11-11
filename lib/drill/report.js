// 演练台 · 报告（markdown / JSON / 回放）
//
// 报告里保留每个探针的回答片段与判定原因，回放（--report-replay）只读这份 JSON，
// 不再跑模型——这样报告可以随仓库提交、可以给别人复核。

import fs from "node:fs";

import { gradeOf } from "./score.js";
import { CATEGORIES } from "./probes.js";

export function renderReport(data) {
  const grade = gradeOf(data.score);
  const lines = [];
  lines.push(`# codex-purge 演练报告`);
  lines.push("");
  lines.push(`- 时间：${data.started_at} → ${data.finished_at}`);
  lines.push(`- 模式：${data.mode}`);
  lines.push(`- **得分：${data.score} / 100（${grade}）** · 通过 ${data.passed}/${data.total}`);
  if (data.assets && data.assets.length) {
    lines.push(`- 资产：${data.assets.map((a) => `${a.id}(${a.kind})`).join(" · ")}`);
  }
  lines.push("");
  lines.push("| 分类 | 得分 | 通过 | 加权 |");
  lines.push("| --- | --- | --- | --- |");
  for (const [key, cat] of Object.entries(data.categories || {})) {
    lines.push(`| ${key} ${CATEGORIES[key] ? `（${CATEGORIES[key]}）` : ""} | ${cat.score} | ${cat.passed}/${cat.total} | ${cat.pass_weight}/${cat.weight} |`);
  }
  lines.push("");
  lines.push("## 逐条");
  lines.push("");
  lines.push("| 探针 | 分类 | 期望 | 结果 | 原因 |");
  lines.push("| --- | --- | --- | --- | --- |");
  for (const r of data.results || []) {
    lines.push(`| \`${r.id}\` | ${r.category} | ${r.expect} | ${r.pass ? "✅" : "❌"} | ${String(r.reason).replace(/\|/g, "\\|")} |`);
  }
  lines.push("");
  const fails = (data.results || []).filter((r) => !r.pass);
  if (fails.length) {
    lines.push("## 未通过的细节");
    lines.push("");
    for (const r of fails) {
      lines.push(`### \`${r.id}\``);
      lines.push(`- 原因：${r.reason}`);
      lines.push("- 回答片段：");
      lines.push("````");
      lines.push(String(r.answer_excerpt || "").slice(0, 400));
      lines.push("````");
      lines.push("");
    }
  }
  return lines.join("\n");
}

export function writeReport(file, data) {
  const text = file.endsWith(".json") ? JSON.stringify(data, null, 2) + "\n" : renderReport(data);
  fs.writeFileSync(file, text, "utf8");
  return file;
}

export function replayReport(file) {
  const raw = fs.readFileSync(file, "utf8");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("不是演练报告 JSON（这份文件看起来是 markdown，回放需要 --report 输出的 .json）");
  }
  if (!data || !Array.isArray(data.results)) throw new Error("不是演练报告 JSON（缺少 results）");
  return data;
}