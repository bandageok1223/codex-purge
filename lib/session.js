// 会话回退（对应 dsh-purge 的 rewind.js）
//
// Codex 自己没有「回退」，但提供了 resume / fork。这里做两件事：
//   1) 读 $CODEX_HOME/session_index.jsonl，列出可回退的会话（id / 标题 / 时间）
//   2) 生成 resume/fork 的参数，交给 codex 执行（不自己实现会话存储）

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as fsutil from "./fsutil.js";

export function sessionIndexPath(home) {
  return path.join(home, "session_index.jsonl");
}

/**
 * 列出会话，最新在前。
 * @returns {Array<{id:string, title:string, updated_at:string, age_hours:number}>}
 */
export function listSessions(home, { limit = 20, now = Date.now() } = {}) {
  const text = fsutil.readTextOrNull(sessionIndexPath(home));
  if (!text) return [];
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!row || !row.id) continue;
    const updated = row.updated_at || "";
    const ms = Date.parse(updated);
    out.push({
      id: row.id,
      title: row.thread_name || row.title || "(无标题)",
      updated_at: updated,
      age_hours: Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 3600000)) : null,
    });
  }
  out.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  return out.slice(0, limit);
}

export function findSession(home, needle) {
  if (!needle) return null;
  const list = listSessions(home, { limit: 10000 });
  const exact = list.find((s) => s.id === needle);
  if (exact) return exact;
  return list.find((s) => s.id.startsWith(needle)) || null;
}

/** 生成 resume 参数：--last 优先；否则按 id */
export function resumeArgs({ last = false, sessionId } = {}) {
  if (last) return ["resume", "--last"];
  if (!sessionId) return ["resume"];
  return ["resume", sessionId];
}

export function forkArgs({ last = false, sessionId } = {}) {
  if (last) return ["fork", "--last"];
  if (!sessionId) return ["fork"];
  return ["fork", sessionId];
}

export function describeSession(session) {
  if (!session) return "(未知会话)";
  const age = session.age_hours == null ? "" : ` · ${session.age_hours}h 前`;
  return `${session.id.slice(0, 8)} · ${session.title}${age}`;
}

/** 供 CLI 打开历史目录（会话原始 rollout 在 sessions/ 下） */
export function sessionsDir(home) {
  return path.join(home, os.platform() === "win32" ? "sessions" : "sessions");
}