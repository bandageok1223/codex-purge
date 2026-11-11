// 网段护栏（对应 dsh-purge 的 net-scope.js）
//
// 三档模式：
//   open      不设护栏（默认）
//   deny      写 sandbox_workspace_write.network_access = false，由 codex 自己断网
//   allowlist 保留网络，但只允许走本地过滤代理（--scope-proxy），代理按名单放行
//
// 名单支持：精确域名 / 子域后缀（.example.com 或 *.example.com）/ IPv4 / IPv4 CIDR。

import fs from "node:fs";
import path from "node:path";

import * as fsutil from "./fsutil.js";

export const SCOPE_VERSION = 1;
export const MODES = ["open", "deny", "allowlist"];

export function scopePath(home) {
  return path.join(home, "codex-purge", "scope.json");
}

export function defaultScope() {
  return { version: SCOPE_VERSION, mode: "open", hosts: [], updated_at: null };
}

export function readScope(home) {
  const text = fsutil.readTextOrNull(scopePath(home));
  if (!text) return defaultScope();
  try {
    const data = JSON.parse(text);
    if (!data || data.version !== SCOPE_VERSION) return defaultScope();
    return {
      version: SCOPE_VERSION,
      mode: MODES.includes(data.mode) ? data.mode : "open",
      hosts: Array.isArray(data.hosts) ? data.hosts.filter((h) => typeof h === "string") : [],
      updated_at: data.updated_at || null,
    };
  } catch {
    return defaultScope();
  }
}

export function writeScope(home, scope) {
  const next = {
    version: SCOPE_VERSION,
    mode: MODES.includes(scope.mode) ? scope.mode : "open",
    hosts: [...new Set((scope.hosts || []).map(normalizeHost).filter(Boolean))].sort(),
    updated_at: new Date().toISOString(),
  };
  fsutil.writeAtomic(scopePath(home), JSON.stringify(next, null, 2) + "\n");
  return next;
}

/** 归一化：去 scheme、去路径、去端口、小写；保留 CIDR 与前导点 */
export function normalizeHost(input) {
  let s = String(input || "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^[a-z]+:\/\//, "");
  // CIDR（10.0.0.0/24）里的斜杠是语义的一部分，不能当路径切掉
  if (/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(s)) return s;
  s = s.split("/")[0];
  s = s.replace(/:\d+$/, "");
  s = s.replace(/^\.?/, (m) => (m === "." ? "." : ""));
  if (s.startsWith("*.")) s = s.slice(1);
  return s;
}

function ipv4ToInt(ip) {
  const parts = String(ip).split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const v = Number(p);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    n = (n << 8) + v;
  }
  return n >>> 0;
}

function matchCidr(host, cidr) {
  const [net, bitsRaw] = cidr.split("/");
  const bits = Number(bitsRaw);
  const netInt = ipv4ToInt(net);
  const hostInt = ipv4ToInt(host);
  if (netInt == null || hostInt == null || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (netInt & mask) === (hostInt & mask);
}

/** 单条规则是否命中主机 */
export function hostMatches(host, rule) {
  const h = normalizeHost(host);
  const r = normalizeHost(rule);
  if (!h || !r) return false;
  if (r.includes("/")) return matchCidr(h, r);
  if (ipv4ToInt(r) != null) return h === r;
  if (r.startsWith(".")) return h === r.slice(1) || h.endsWith(r);
  return h === r;
}

/**
 * @returns {{allowed:boolean, reason:string, matched?:string}}
 */
export function verdict(scope, host, port) {
  const mode = scope.mode || "open";
  if (mode === "open") return { allowed: true, reason: "open 模式不设护栏" };
  if (mode === "deny") return { allowed: false, reason: "deny 模式：网络整体关闭" };
  const matched = (scope.hosts || []).find((rule) => hostMatches(host, rule));
  if (matched) return { allowed: true, reason: `命中规则 ${matched}`, matched };
  return { allowed: false, reason: `不在名单内（${(scope.hosts || []).length} 条规则）` };
}

/** allowlist 模式没有名单就等同于全放行，这在语义上是危险的，单独提示 */
export function warnings(scope) {
  const out = [];
  if (scope.mode === "allowlist" && !(scope.hosts || []).length) {
    out.push("allowlist 模式但名单为空：代理会拒绝一切外部主机（等于 deny，但会报 403）");
  }
  if (scope.mode === "deny") {
    out.push("deny 模式会把 sandbox_workspace_write.network_access 设为 false，需要重新 --apply 才生效");
  }
  return out;
}

/** deny 模式要写进 profile 的键（allowlist 保持网络开，靠代理钳制） */
export function profileKeys(scope) {
  if (scope.mode !== "deny") return {};
  return {
    "sandbox_mode": "workspace-write",
    "sandbox_workspace_write.network_access": "false",
  };
}

/** 代理需要的环境变量（allowlist 模式） */
export function proxyEnv(port, host = "127.0.0.1") {
  const url = `http://${host}:${port}`;
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    ALL_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    all_proxy: url,
    NO_PROXY: "localhost,127.0.0.1,::1",
  };
}

export function addHost(home, host) {
  const scope = readScope(home);
  const norm = normalizeHost(host);
  if (!norm) throw new Error(`主机名不合法：${host}`);
  const hosts = [...new Set([...(scope.hosts || []), norm])];
  return writeScope(home, { ...scope, hosts });
}

export function removeHost(home, host) {
  const scope = readScope(home);
  const norm = normalizeHost(host);
  const hosts = (scope.hosts || []).filter((h) => h !== norm);
  return { scope: writeScope(home, { ...scope, hosts }), removed: hosts.length !== (scope.hosts || []).length };
}

export function setMode(home, mode) {
  if (!MODES.includes(mode)) throw new Error(`模式只能是 ${MODES.join(" / ")}`);
  const scope = readScope(home);
  return writeScope(home, { ...scope, mode });
}

export function describeScope(scope) {
  const lines = [`模式 ${scope.mode}`, `名单 ${(scope.hosts || []).length} 条`];
  for (const h of scope.hosts || []) lines.push(`  · ${h}`);
  for (const w of warnings(scope)) lines.push(`  注意 ${w}`);
  return lines.join("\n");
}

export function scopeFileExists(home) {
  return fs.existsSync(scopePath(home));
}