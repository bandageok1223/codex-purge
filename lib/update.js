// 自更新（对应 dsh-purge 的 update.js）
//
// 分两步，互不耦合：
//   1) check：查 GitHub Releases（api.github.com），比版本号，不做任何写操作
//   2) install：把已下载的发行包解到临时目录，校验 package.json 版本，再覆盖当前根目录
//      覆盖前整目录备份成 <root>.bak-<旧版本>，失败可手工回滚
//
// 网络与解包都可注入（fetchImpl / extract），所以单测不需要真的联网。

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

import * as fsutil from "./fsutil.js";

export const REPO = "bandageok/codex-purge";
export const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;

/** 语义化版本比较：a>b → 1，a<b → -1，相等 → 0（忽略 build 元数据） */
export function compareVersions(a, b) {
  const norm = (v) =>
    String(v || "0")
      .replace(/^v/i, "")
      .split(/[-+]/)[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = norm(a);
  const pb = norm(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/** 查最新 release；返回 null 表示「拿不到」（离线/被墙/仓库无 release） */
export async function latestRelease({ fetchImpl } = {}) {
  const f = fetchImpl || globalThis.fetch;
  if (!f) return null;
  try {
    const res = await f(API_LATEST, { headers: { accept: "application/vnd.github+json" } });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    const data = await res.json();
    const tag = data.tag_name || data.name || "";
    return {
      tag,
      version: String(tag).replace(/^v/i, ""),
      tarball: data.tarball_url || `https://codeload.github.com/${REPO}/tar.gz/refs/tags/${tag}`,
      html: data.html_url || `https://github.com/${REPO}/releases/tag/${tag}`,
    };
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  }
}

/** 只读检查：当前版本 vs 最新版本 */
export function checkUpdate({ current, latest }) {
  if (!latest || latest.error) {
    return { ok: false, reason: latest && latest.error ? latest.error : "拿不到最新版本", current, latest: null };
  }
  const cmp = compareVersions(latest.version, current);
  return {
    ok: true,
    current,
    latest: latest.version,
    update_available: cmp > 0,
    ahead_of_release: cmp < 0,
    tarball: latest.tarball,
    html: latest.html,
  };
}

function copyTree(from, to) {
  fsutil.ensureDir(to);
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst);
    else fs.copyFileSync(src, dst);
  }
}

/**
 * 从「已解开的发行包目录」安装。
 * @returns {{installed:boolean, from_version:string, to_version:string, backup:string|null, files:number}}
 */
export function installFromDir(root, sourceDir, { expectedVersion, force = false } = {}) {
  const pkgPath = path.join(sourceDir, "package.json");
  if (!fs.existsSync(pkgPath)) throw new Error(`发行包里没有 package.json：${sourceDir}`);
  const incoming = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (!incoming.version) throw new Error("发行包 package.json 缺 version");
  if (expectedVersion && compareVersions(incoming.version, expectedVersion) !== 0) {
    throw new Error(`版本不符：包里是 ${incoming.version}，期望 ${expectedVersion}`);
  }

  const currentPkgPath = path.join(root, "package.json");
  const current = fs.existsSync(currentPkgPath) ? JSON.parse(fs.readFileSync(currentPkgPath, "utf8")) : { version: "0.0.0" };
  if (!force && compareVersions(incoming.version, current.version) <= 0) {
    return { installed: false, from_version: current.version, to_version: incoming.version, backup: null, files: 0, reason: "已是最新或更高版本" };
  }

  const backup = path.join(path.dirname(root), `${path.basename(root)}.bak-${current.version}`);
  let backupCreated = null;
  if (!fs.existsSync(backup)) {
    copyTree(root, backup);
    backupCreated = backup;
  }

  let files = 0;
  const copyPackagePart = (name) => {
    const src = path.join(sourceDir, name);
    if (!fs.existsSync(src)) return;
    const dst = path.join(root, name);
    if (fs.statSync(src).isDirectory()) {
      if (fs.existsSync(dst)) fs.rmSync(dst, { recursive: true, force: true });
      copyTree(src, dst);
      files += countFiles(dst);
    } else {
      fs.copyFileSync(src, dst);
      files += 1;
    }
  };
  for (const part of ["lib", "bin", "presets", "scripts", "docs", "package.json", "README.md", "README.en.md", "CHANGELOG.md", "LICENSE"]) {
    copyPackagePart(part);
  }

  const after = JSON.parse(fs.readFileSync(currentPkgPath, "utf8"));
  if (compareVersions(after.version, incoming.version) !== 0) {
    throw new Error(`安装后版本不一致：${after.version} != ${incoming.version}`);
  }
  return { installed: true, from_version: current.version, to_version: incoming.version, backup: backupCreated || backup, files };
}

function countFiles(dir) {
  let n = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) n += countFiles(path.join(dir, entry.name));
    else n += 1;
  }
  return n;
}

/** 下载并解包到临时目录（用系统 tar；Windows 10+ 自带 bsdtar） */
export function downloadAndExtract(url, { tmpRoot, fetchImpl, timeoutMs = 120000 } = {}) {
  const dir = (() => {
    const created = fs.mkdtempSync(path.join(tmpRoot || os.tmpdir(), "codex-purge-update-"));
    // Windows 的 TEMP 可能是 8.3 短路径（形如 C:/Users/OKBAND~1/...），bsdtar 打不开；
    // realpath 会拿到长路径，后面 tar -C 才能用。
    try {
      return fs.realpathSync.native(created);
    } catch {
      return fs.realpathSync(created);
    }
  })();
  const archive = path.join(dir, "release.tar.gz");
  const f = fetchImpl || globalThis.fetch;
  return (async () => {
    const res = await f(url, { redirect: "follow" });
    if (!res.ok) throw new Error(`下载失败：HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(archive, buf);
    execFileSync("tar", ["-xzf", "release.tar.gz"], { cwd: dir, stdio: "ignore", timeout: timeoutMs });
    // GitHub tarball 里是一层 <repo>-<tag>/ 目录
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
    const pkgRoot = entries.length === 1 ? path.join(dir, entries[0].name) : dir;
    return { pkgRoot, archive, dir, bytes: buf.length };
  })();
}