// 生成 revert 的「回滚计划」：只读，不写盘。
// revert 执行与 --dry-run 展示共用这一份判断，保证「看到什么就执行什么」。

import path from "node:path";

import * as fsutil from "./fsutil.js";
import * as agents from "./agents.js";
import * as cfg from "./config.js";
import * as shim from "./shim.js";
import * as paths from "./paths.js";
import * as state from "./state.js";

/**
 * @param {{home:string, keepInstructions?:boolean}} opts
 * @returns {{home:string, ops:Array, warnings:string[]}}
 */
export function planRevert(opts = {}) {
  const home = opts.home;
  const ledger = state.readState(home);
  const ops = [];
  const warnings = [];

  // shim：先还原，避免回滚 config 时仍被注入
  const bin = paths.findNpmBin();
  if (bin) {
    for (const name of paths.shimNames()) {
      const file = path.join(bin.dir, name);
      const backup = shim.backupPathFor(file);
      const id = name === "codex.cmd" ? 12 : name === "codex.ps1" ? 13 : 14;
      if (!fsutil.readTextOrNull(backup) && !fileExists(backup)) {
        ops.push({ id, action: "noop", file, reason: "没有备份" });
        continue;
      }
      // 只有「当前确实是我们的 shim」才还原：
      // npm 升级会把启动器换回官方版本，此时备份是旧的，还原等于把新版打回去。
      if (!shim.isShimInstalled(file)) {
        ops.push({ id, action: "noop", file, reason: "启动器不是我们的 shim（未接管或已被升级覆盖）" });
        continue;
      }
      ops.push({ id, action: "restore", file, from: backup });
    }
  }

  // AGENTS.md：没动过 → 字节还原；用户改过 → 只摘我们的块
  const agentsFile = paths.agentsPath(home);
  const agentsText = fsutil.readTextOrNull(agentsFile);
  if (agentsText != null) {
    const verdict = state.fileState(ledger, agentsFile);
    if (verdict === "modified") {
      ops.push({ id: 11, action: "strip", file: agentsFile, keep_user_edits: true });
      warnings.push(`AGENTS.md 在 apply 之后被改过，将只摘除受管块（保留你的改动）：${agentsFile}`);
    } else if (fileExists(agentsFile + fsutil.BACKUP_SUFFIX)) {
      const polluted = agents.hasBlock(fsutil.readTextOrNull(agentsFile + fsutil.BACKUP_SUFFIX) ?? "");
      ops.push({
        id: 11,
        action: "restore",
        file: agentsFile,
        from: agentsFile + fsutil.BACKUP_SUFFIX,
        note: polluted ? "备份含受管块，还原后再剥一层" : null,
      });
    } else {
      const stripped = agents.removeBlock(agentsText);
      ops.push({
        id: 11,
        action: stripped.trim() === "" ? "delete" : "strip",
        file: agentsFile,
        reason: "没有备份，按受管块剥离",
      });
    }
  }

  // config.toml
  const configFile = paths.configPath(home);
  const configText = fsutil.readTextOrNull(configFile);
  if (configText == null) {
    ops.push({ id: 10, action: "noop", file: configFile, reason: "文件不存在" });
  } else if (cfg.hasManagedBlock(configText)) {
    const verdict = state.fileState(ledger, configFile);
    if (verdict === "modified") {
      ops.push({ id: 10, action: "strip", file: configFile, keep_user_edits: true });
      warnings.push(`config.toml 在 apply 之后被改过，将只摘除受管块并还原被注释的键（保留你的改动）：${configFile}`);
    } else if (fileExists(configFile + fsutil.BACKUP_SUFFIX)) {
      ops.push({ id: 10, action: "restore", file: configFile, from: configFile + fsutil.BACKUP_SUFFIX });
    } else {
      const next = cfg.restoreCommentedKeys(cfg.removeManagedBlock(configText));
      ops.push({ id: 10, action: next.trim() === "" ? "delete" : "strip", file: configFile, reason: "没有备份，按受管块剥离" });
    }
  } else {
    ops.push({ id: 10, action: "noop", file: configFile, reason: "没有受管块" });
  }

  // 归我们所有的文件：指令层与 profile
  for (const [id, file] of [
    [9, paths.profilePath(home)],
    [1, paths.instructionsPath(home)],
  ]) {
    if (opts.keepInstructions && id === 1) {
      ops.push({ id, action: "noop", file, reason: "--keep-instructions" });
      continue;
    }
    ops.push({ id, action: fileExists(file) ? "delete" : "noop", file });
  }

  return { home, ops, warnings, has_ledger: !!ledger };
}

function fileExists(file) {
  return fsutil.readBufferOrNull(file) != null;
}