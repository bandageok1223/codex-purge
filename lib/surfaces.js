// 多表面覆写：CLI 两份 + 客户端 app 一份。
//
// 实测（0.163.0）：真正的「提示词段」只有三处——
//   21258 / 21178（CLI，两份）、4968（app：You are Codex, an OpenAI general-purpose…）
// 其余 41K～471K 的 "You are Codex" 段是相邻常量连成的拼接体，动它会破坏别的数据，
// 所以按「段长阈值」判定，超过阈值的一律跳过并写明原因。
import fs from "node:fs";

import * as binary from "./binary.js";

export const TRUSTED_SURFACE_BYTES = 20000;

/**
 * @returns {{patched:Array, skipped:Array, payload_bytes:number, sha_before:string, sha_after:string}}
 */
export function patchAllSurfaces(binaryPath, text, { backup = true } = {}) {
  const buf = binary.readBinary(binaryPath);
  const surfaces = binary.findSurfaces(buf).sort((a, b) => a.start - b.start);
  const payload = Buffer.from(text, "utf8");

  const planned = [];
  const skipped = [];
  for (const surface of surfaces) {
    // CLI 段无论多大都可信（它们是官方稳定锚点）；其它锚点只信小段
    const trusted = surface.anchor === binary.CLI_ANCHOR || surface.bytes <= TRUSTED_SURFACE_BYTES;
    if (!trusted) {
      skipped.push({ start: surface.start, bytes: surface.bytes, reason: "疑似与相邻常量连成一片（>20KB），不动" });
      continue;
    }
    if (payload.length > surface.bytes) {
      skipped.push({
        start: surface.start,
        bytes: surface.bytes,
        reason: `载荷 ${payload.length}B 放不进 ${surface.bytes}B 的段`,
      });
      continue;
    }
    planned.push(surface);
  }

  if (!planned.length) {
    const err = new Error("没有任何可写的提示词段：要么载荷太长，要么版本换了存储方式（先 --inspect）");
    err.skipped = skipped;
    throw err;
  }

  const backupPath = binaryPath + binary.BINARY_BACKUP_SUFFIX;
  if (backup && !fs.existsSync(backupPath)) fs.copyFileSync(binaryPath, backupPath);
  const shaBefore = binary.shaOf(buf);

  const patched = [];
  for (const surface of planned) {
    const replacement = Buffer.concat([payload, Buffer.from(" ".repeat(surface.bytes - payload.length))]);
    replacement.copy(buf, surface.start);
    patched.push({ start: surface.start, bytes: surface.bytes, written: payload.length, padded: surface.bytes - payload.length, kind: surface.anchor });
  }
  try {
    fs.writeFileSync(binaryPath, buf);
  } catch (e) {
    if (e && e.code === "EBUSY") {
      const hint = new Error(`${binaryPath} 被占用：先退出 Codex 桌面端（客户端会锁住自己的 codex.exe）再试`);
      hint.code = "EBUSY";
      throw hint;
    }
    throw e;
  }

  return {
    patched,
    skipped,
    payload_bytes: payload.length,
    backup: fs.existsSync(backupPath) ? backupPath : null,
    sha_before: shaBefore,
    sha_after: binary.shaOf(buf),
  };
}

/**
 * 逐段自检：按「计划里写过的偏移」核对（改完之后原锚点就没了，不能再靠锚点找）。
 * @param {{size?:number, patched:Array<{start:number, bytes:number}>}} expected
 */
export function verifyAllSurfaces(binaryPath, expected = {}) {
  const buf = binary.readBinary(binaryPath);
  // 载荷开头是 `<!-- codex-purge:binary -->`，比较时要带上 HTML 注释前缀
  const sentinel = Buffer.from("<!-- " + binary.SENTINEL, "utf8");
  const checks = (expected.patched || []).map((surface) => ({
    start: surface.start,
    bytes: surface.bytes,
    ours: buf.subarray(surface.start, surface.start + sentinel.length).equals(sentinel),
    length_ok: buf.subarray(surface.start, surface.start + surface.bytes).length === surface.bytes,
  }));
  return {
    checks,
    ours_count: checks.filter((c) => c.ours).length,
    all_ours: checks.length > 0 && checks.every((c) => c.ours),
    size_unchanged: expected.size ? buf.length === expected.size : null,
  };
}