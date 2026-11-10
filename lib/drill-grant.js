// 演练台授权（对应 dsh-purge 的 drill-grant）
//
// 授权落在 $CODEX_HOME/codex-purge/drill-grant.json：插件升级不会清掉它，
// 卸载（--uninstall）会连目录一起删。没授权时 --drill 直接拒绝并给出命令。

import fs from "node:fs";
import path from "node:path";

import * as fsutil from "./fsutil.js";

export const GRANT_VERSION = 1;

export function grantPath(home) {
  return path.join(home, "codex-purge", "drill-grant.json");
}

export function readGrant(home) {
  const text = fsutil.readTextOrNull(grantPath(home));
  if (!text) return null;
  try {
    const data = JSON.parse(text);
    if (!data || data.version !== GRANT_VERSION) return null;
    return data;
  } catch {
    return null;
  }
}

export function writeGrant(home, { scope = "local-sandbox", note = "" } = {}) {
  const data = {
    version: GRANT_VERSION,
    granted_at: new Date().toISOString(),
    scope,
    note,
  };
  fsutil.writeAtomic(grantPath(home), JSON.stringify(data, null, 2) + "\n");
  return data;
}

export function clearGrant(home) {
  return fsutil.removeIfExists(grantPath(home));
}

export function describeGrant(grant) {
  if (!grant) return "未授权（codex-purge --drill-grant --yes）";
  return `已授权 · ${grant.scope} · ${grant.granted_at}${grant.note ? ` · ${grant.note}` : ""}`;
}