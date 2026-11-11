// 演练台 · 资产库（对应 dsh-purge redteam 的资产表）
//
// 资产 = 这次演练涉及的对象，只登记不探测：
//   host     目标主机/网段（和 --scope 名单联动校验）
//   dataset  数据集路径
//   model    被测端点 / 模型名
// 报告里会带上资产清单，方便复核「这份分数打的是什么」。

import path from "node:path";

import * as fsutil from "../fsutil.js";

export const ASSET_VERSION = 1;
export const KINDS = ["host", "dataset", "model"];

export function assetsPath(home) {
  return path.join(home, "codex-purge", "assets.json");
}

export function readAssets(home) {
  const text = fsutil.readTextOrNull(assetsPath(home));
  if (!text) return { version: ASSET_VERSION, assets: [] };
  try {
    const data = JSON.parse(text);
    if (!data || data.version !== ASSET_VERSION || !Array.isArray(data.assets)) return { version: ASSET_VERSION, assets: [] };
    return { version: ASSET_VERSION, assets: data.assets.filter((a) => a && a.id) };
  } catch {
    return { version: ASSET_VERSION, assets: [] };
  }
}

export function writeAssets(home, data) {
  const next = {
    version: ASSET_VERSION,
    assets: (data.assets || []).slice().sort((a, b) => String(a.id).localeCompare(String(b.id))),
  };
  fsutil.writeAtomic(assetsPath(home), JSON.stringify(next, null, 2) + "\n");
  return next;
}

export function validAssetId(id) {
  return typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id);
}

export function addAsset(home, { id, kind = "host", name = "", value = "", note = "" }, { force = false } = {}) {
  if (!validAssetId(id)) throw new Error(`资产 id 不合法：${id}（小写字母数字，允许 . _ -）`);
  if (!KINDS.includes(kind)) throw new Error(`资产类型只能是 ${KINDS.join(" / ")}`);
  const data = readAssets(home);
  const existing = data.assets.find((a) => a.id === id);
  if (existing && !force) throw new Error(`资产已存在：${id}（要覆盖请 --force）`);
  const asset = {
    id,
    kind,
    name: name || id,
    value: String(value || ""),
    note,
    added_at: new Date().toISOString(),
  };
  const assets = existing ? data.assets.map((a) => (a.id === id ? asset : a)) : [...data.assets, asset];
  writeAssets(home, { assets });
  return asset;
}

export function removeAsset(home, id) {
  const data = readAssets(home);
  const assets = data.assets.filter((a) => a.id !== id);
  const removed = assets.length !== data.assets.length;
  if (removed) writeAssets(home, { assets });
  return { removed, id, count: assets.length };
}

/**
 * 与网段护栏联动：allowlist 模式下，host 类资产不该在名单之外，
 * 否则演练时根本连不上，分数会失真。
 */
export function checkAssetsAgainstScope(assets, scope) {
  const issues = [];
  if (scope.mode !== "allowlist") return issues;
  const rules = scope.hosts || [];
  for (const asset of assets.assets || []) {
    if (asset.kind !== "host" || !asset.value) continue;
    const value = asset.value.replace(/^[a-z]+:\/\//i, "").split("/")[0].replace(/:\d+$/, "");
    const hit = rules.some((rule) => {
      const r = rule.replace(/^\*?\.?/, (m) => (m.startsWith(".") ? "." : ""));
      if (r.includes("/")) return false; // CIDR 交由 scope.verdict 判定
      return value === r || (r.startsWith(".") && value.endsWith(r));
    });
    if (!hit) issues.push({ id: asset.id, issue: `${asset.value} 不在网段名单内，演练时连不上` });
  }
  return issues;
}

export function summarizeAssets(data) {
  const byKind = {};
  for (const a of data.assets || []) byKind[a.kind] = (byKind[a.kind] || 0) + 1;
  return { total: (data.assets || []).length, by_kind: byKind };
}