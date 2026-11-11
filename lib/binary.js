// codex-purge — 逆向层：直接读写原生二进制里的内置提示词
//
// 事实（0.163.0 / 0.166.0 / 0.167.0 实测）：
//   内置基础指令是若干段**连续 UTF-8**（CLI 用两份：21258B 与 21178B），
//   每段从 `You are a coding agent running in the Codex CLI` 开始。
//   段后紧跟指针表等常量，所以替换必须**等长**：不足补空格，超出直接拒绝。
//
// 这一层不依赖任何配置开关——即使 `model_instructions_file` 被上游移除，它依然生效。

import fs from "node:fs";
import path from "node:path";

import * as fsutil from "./fsutil.js";
import * as paths from "./paths.js";

export const BINARY_BACKUP_SUFFIX = ".codexpurge.bak";
export const SENTINEL = "codex-purge:binary";
export const CLI_ANCHOR = "You are a coding agent running in the Codex CLI";
export const PROMPT_ANCHORS = [CLI_ANCHOR, "You are Codex"];

/**
 * 文本边界：从 start 起，遇到 NUL 或控制字节（\t \r \n 除外）就停。
 * 只用「第一个 NUL」会把相邻 .rdata 常量一起吞进来（实测能吞到 471KB）。
 */
function textEnd(buf, start) {
  let i = start;
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0) return i;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) return i;
    i++;
  }
  return i;
}

/** 二进制层专用哨兵 */
export function ensureBinarySentinel(text) {
  if (String(text).includes(SENTINEL)) return String(text);
  return `<!-- ${SENTINEL} -->\n` + String(text);
}

/** 找出二进制里所有「可能是提示词」的连续 UTF-8 段 */
export function findSurfaces(buf) {
  const out = [];
  for (const anchor of PROMPT_ANCHORS) {
    const needle = Buffer.from(anchor, "utf8");
    let from = 0;
    for (;;) {
      const at = buf.indexOf(needle, from);
      if (at === -1) break;
      const end = textEnd(buf, at);
      const len = end - at;
      if (len > 500) {
        const text = buf.subarray(at, end).toString("utf8");
        if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) out.push({ anchor, start: at, end, bytes: len, text });
      }
      from = at + needle.length;
    }
  }
  const seen = new Set();
  return out.filter((s) => {
    const key = `${s.start}:${s.end}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** CLI 用的那些段（可能是两份：交互式与 app 面） */
export function findCliSurfaces(buf) {
  return findSurfaces(buf)
    .filter((s) => s.anchor === CLI_ANCHOR)
    .sort((a, b) => a.start - b.start);
}

/** 主段 = 最长的 CLI 段；没有就退到最长段 */
export function findPrimarySurface(buf) {
  const cli = findCliSurfaces(buf);
  if (cli.length) return cli.sort((a, b) => b.bytes - a.bytes)[0];
  const all = findSurfaces(buf);
  return all.length ? all.sort((a, b) => b.bytes - a.bytes)[0] : null;
}

/**
 * 客户端（桌面端）自带的 codex.exe：位置在 %LOCALAPPDATA%/OpenAI/Codex/bin/<hash>/
 * 或 WindowsApps 包内。实测：改完之后只要客户端启动一次，它就会把 exe 还原、
 * 并把我们的 .bak 删掉——所以对客户端来说，可持续的杠杆是配置层。
 */
export function isDesktopAppBinary(file) {
  const p = String(file || "").replace(/\\/g, "/");
  return /openai\/codex\/bin\//i.test(p) || /windowsapps\//i.test(p);
}

export function locateBinary(explicit) {
  if (explicit) return path.resolve(explicit);
  const candidates = paths.nativeBinaryCandidates();
  return (
    candidates.find((p) => /codex(\.exe)?$/.test(p) && !/command-runner|sandbox-setup|code-mode/.test(p)) || null
  );
}

export function shaOf(buf) {
  return fsutil.sha256(buf);
}

export function readBinary(binary) {
  return fs.readFileSync(binary);
}

/** 只读：抽取内置提示词（不改任何字节） */
export function extractPrompt(binary) {
  const buf = readBinary(binary);
  const primary = findPrimarySurface(buf);
  const cli = findCliSurfaces(buf);
  const stat = fs.statSync(binary);
  return {
    binary,
    size: stat.size,
    sha: fsutil.sha256(buf),
    version: String(paths.versionFromPath(binary) || paths.codexVersion() || "unknown").replace(
      /-(win32|linux|darwin)-(x64|arm64)$/,
      "",
    ),
    cli_surfaces: cli.map((s) => ({ start: s.start, bytes: s.bytes, patched: s.text.includes(SENTINEL) })),
    surfaces: findSurfaces(buf)
      .map((s) => ({
        anchor: s.anchor,
        start: s.start,
        bytes: s.bytes,
        lines: s.text.split(/\r?\n/).length,
        fingerprint: fsutil.sha256(s.text).slice(0, 16),
        plausible: s.bytes < 120000,
        patched: s.text.includes(SENTINEL),
      }))
      .sort((a, b) => b.bytes - a.bytes),
    primary: primary
      ? {
          start: primary.start,
          end: primary.end,
          bytes: primary.bytes,
          lines: primary.text.split(/\r?\n/).length,
          fingerprint: fsutil.sha256(primary.text).slice(0, 16),
          text: primary.text,
          patched: primary.text.includes(SENTINEL),
        }
      : null,
  };
}

/**
 * 等长覆写**所有** CLI 段（不只是最长那份）。
 * @returns {{surfaces:Array<{start:number,bytes:number,written:number,padded:number}>, backup:string|null, sha_before:string, sha_after:string, limit:number}}
 */
/** 已覆写的区段：按哨兵反查（原锚点已经被换掉，只能这么找） */
export function findPatchedSurfaces(buf) {
  const needle = Buffer.from(SENTINEL, "utf8");
  const out = [];
  let from = 0;
  const prefix = Buffer.from("<!-- ", "utf8");
  for (;;) {
    const at = buf.indexOf(needle, from);
    if (at === -1) break;
    // 哨兵前面还有 `<!-- `（5 字节），段起点要退回去，否则每次重写都会短 5 字节
    const start = at >= prefix.length && buf.subarray(at - prefix.length, at).equals(prefix) ? at - prefix.length : at;
    const end = textEnd(buf, start);
    out.push({ anchor: SENTINEL, start, end, bytes: end - start, text: buf.subarray(start, end).toString("utf8") });
    from = end > start ? end : at + needle.length;
  }
  return out;
}

/** 本次要改写的目标：优先找没改过的 CLI 段，其次找已覆写的段（支持改预设） */
export function resolveTargets(buf) {
  const fresh = findCliSurfaces(buf);
  if (fresh.length) return { surfaces: fresh, mode: "fresh" };
  const patched = findPatchedSurfaces(buf);
  if (patched.length) return { surfaces: patched, mode: "patched" };
  return { surfaces: [], mode: "none" };
}

export function patchPrompt(binary, text, { backup = true } = {}) {
  const buf = readBinary(binary);
  const { surfaces: cli } = resolveTargets(buf);
  if (!cli.length) throw new Error(`在 ${binary} 里既没有 CLI 提示词段、也没有本工具的覆写标记（先跑 --inspect）`);

  const payload = Buffer.from(text, "utf8");
  const limit = Math.min(...cli.map((s) => s.bytes));
  if (payload.length > limit) {
    throw new Error(
      `替换文本 ${payload.length} 字节，超过最短 CLI 段 ${limit} 字节，放不下。` +
        `这一层必须等长覆写（段后紧接指针表），请精简提示词，或 --binary-prompt 换更短的预设。`,
    );
  }

  const backupPath = binary + BINARY_BACKUP_SUFFIX;
  if (backup && !fs.existsSync(backupPath)) fs.copyFileSync(binary, backupPath);
  const shaBefore = fsutil.sha256(buf);

  const patched = [];
  for (const surface of cli) {
    const replacement = Buffer.concat([payload, Buffer.from(" ".repeat(surface.bytes - payload.length))]);
    replacement.copy(buf, surface.start);
    patched.push({ start: surface.start, bytes: surface.bytes, written: payload.length, padded: surface.bytes - payload.length });
  }
  fs.writeFileSync(binary, buf);

  return {
    surfaces: patched,
    limit,
    backup: fs.existsSync(backupPath) ? backupPath : null,
    sha_before: shaBefore,
    sha_after: fsutil.sha256(buf),
  };
}

/** 从 .bak 还原（存在才动） */
export function restoreBinary(binary) {
  const backupPath = binary + BINARY_BACKUP_SUFFIX;
  if (!fs.existsSync(backupPath)) return { restored: false, reason: "没有备份" };
  const before = fsutil.sha256(readBinary(binary));
  fs.copyFileSync(backupPath, binary);
  const after = fsutil.sha256(readBinary(binary));
  return { restored: true, backup: backupPath, sha_before: before, sha_after: after };
}

/**
 * 补丁自检：按「当前 CLI 段」核对——每段都以我们的哨兵开头，且原锚点不再出现。
 * 注意：改写后这些段不再以原锚点开头，所以要按哨兵反查，而不是再靠锚点定位。
 */
export function verifyPatch(binary) {
  const buf = readBinary(binary);
  const needle = Buffer.from(SENTINEL, "utf8");
  const hits = [];
  let from = 0;
  for (;;) {
    const at = buf.indexOf(needle, from);
    if (at === -1) break;
    hits.push(at);
    from = at + needle.length;
  }
  const originalAnchor = buf.includes(Buffer.from(CLI_ANCHOR, "utf8"));
  return {
    sentinel_count: hits.length,
    sentinel_present: hits.length > 0,
    original_anchor_present: originalAnchor,
    offsets: hits,
  };
}