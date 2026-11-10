// codex-purge — 状态账本
//
// 记录「apply 之后文件应该长什么样」（sha256），让 revert 能分辨两种情况：
//   A) 文件自 apply 后没动过 → 从 .codexpurge.bak 整份还原（字节级）
//   B) 文件被用户改过      → 只摘除我们的受管块，保留用户改动
// 没有这层账本，B 情形会直接吞掉用户 apply 之后的编辑（实测确实会丢）。

import fs from "node:fs";
import path from "node:path";

import * as fsutil from "./fsutil.js";

export const STATE_VERSION = 1;

export function statePath(home) {
  return path.join(home, "codex-purge", "state.json");
}

export function readState(home) {
  const text = fsutil.readTextOrNull(statePath(home));
  if (!text) return null;
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || data.version !== STATE_VERSION) return null;
    return data;
  } catch {
    return null;
  }
}

export function writeState(home, files) {
  const data = {
    version: STATE_VERSION,
    applied_at: new Date().toISOString(),
    files: files || {},
  };
  fsutil.writeAtomic(statePath(home), JSON.stringify(data, null, 2) + "\n");
  return data;
}

export function forgetState(home) {
  fsutil.removeIfExists(statePath(home));
}

/** 记录一个「我们写过」的文件 */
export function record(state, file, info) {
  state = state || { version: STATE_VERSION, applied_at: new Date().toISOString(), files: {} };
  state.files[path.resolve(file)] = {
    after_sha: info.after_sha ?? fsutil.sha256(fsutil.readBufferOrNull(file)),
    existed_before: info.existed_before ?? null,
    backup: info.backup ?? null,
    managed: info.managed ?? true,
  };
  return state;
}

/** 记下「打过二进制补丁」，供 --check / --reapply 判断它是否被升级冲掉 */
export function recordBinaryPatch(home, target, shaAfter) {
  const current = readState(home) || { version: STATE_VERSION, applied_at: new Date().toISOString(), files: {} };
  current.binary = { path: target, sha_after: shaAfter, patched_at: new Date().toISOString() };
  fsutil.writeAtomic(statePath(home), JSON.stringify(current, null, 2) + "\n");
  return current;
}

/**
 * 判断某个文件自 apply 后是否被改过。
 * @returns {"clean"|"modified"|"missing"|"unknown"}
 */
export function fileState(state, file) {
  const key = path.resolve(file);
  const entry = state && state.files ? state.files[key] : null;
  if (!entry || !entry.after_sha) return "unknown";
  const now = fsutil.sha256(fsutil.readBufferOrNull(file));
  if (now == null) return "missing";
  return now === entry.after_sha ? "clean" : "modified";
}

/** 列出 apply 之后被改动过的文件（status 展示用） */
export function drift(state) {
  if (!state || !state.files) return [];
  const out = [];
  for (const [file, entry] of Object.entries(state.files)) {
    const now = fsutil.sha256(fsutil.readBufferOrNull(file));
    if (now == null) {
      out.push({ file, state: "missing", applied_sha: entry.after_sha });
    } else if (now !== entry.after_sha) {
      out.push({ file, state: "modified", applied_sha: entry.after_sha, current_sha: now });
    }
  }
  return out;
}