// 自动重应用：npm 升级、手改配置、误删文件之后，按问题定点修复。
//
// 对应 dsh-purge 的 reapply.js：那边是「启动时再检查并应用」，
// 这里是「--check 体检 / --reapply 自愈 / --watch 常驻守护」三种用法。
//
// 设计约束：只修「缺的、被覆盖的」，不重写用户没动过的部分——
// 否则每次自愈都会把用户手改过的 AGENTS.md 之类再覆盖一遍。

import fs from "node:fs";
import path from "node:path";

import * as core from "./core.js";
import * as cfg from "./config.js";
import * as agents from "./agents.js";
import * as shim from "./shim.js";
import * as prompt from "./prompt.js";
import * as paths from "./paths.js";
import * as state from "./state.js";
import * as binary from "./binary.js";
import * as fsutil from "./fsutil.js";

export const ISSUE_LABELS = {
  1: "指令层",
  9: "profile",
  10: "config 受管块",
  11: "AGENTS 块",
  12: "codex.cmd shim",
  13: "codex.ps1 shim",
  14: "codex shim",
  15: "二进制补丁",
};

/**
 * 体检：只读，列出「和 apply 之后应该有的样子」的差异。
 * @returns {{ok:boolean, installed:boolean, issues:Array<{id:number, kind:string, file:string, detail:string}>}}
 */
export function check(opts = {}) {
  const home = core.resolveHome(opts.home);
  const issues = [];
  const add = (id, kind, file, detail) => issues.push({ id, kind, file, detail });

  // 还没装过就别报「N 处漂移」——那不是 drift，是没安装
  const installed =
    fsutil.readTextOrNull(paths.profilePath(home)) != null || fsutil.readTextOrNull(paths.instructionsPath(home)) != null;
  if (!installed) return { ok: true, installed: false, home, issues: [] };

  // 1) 指令层
  const insFile = paths.instructionsPath(home);
  const insText = fsutil.readTextOrNull(insFile);
  if (insText == null) add(1, "missing", insFile, "指令层文件不存在");
  else if (!insText.includes(prompt.SENTINEL)) add(1, "edited", insFile, "指令层里没有哨兵（被改坏了）");

  // 2) profile 与键
  const profileKeys = cfg.readProfileKeys(paths.profilePath(home));
  const want = core.purgeKeys(home);
  if (!profileKeys) add(9, "missing", paths.profilePath(home), "profile 不存在（-p codex-purge 会失效）");
  else {
    for (const [key, value] of Object.entries(want)) {
      const got = profileKeys[key];
      if (String(got) !== String(value)) add(9, "drift", paths.profilePath(home), `键 ${key} 期望 ${value}，实际 ${got}`);
    }
  }

  // 3) config.toml 受管块
  const configText = fsutil.readTextOrNull(paths.configPath(home));
  if (configText == null || !cfg.hasManagedBlock(configText)) {
    add(10, "missing", paths.configPath(home), "config.toml 里没有受管块（GUI/app-server 会话不会生效）");
  }

  // 4) AGENTS.md 块
  const agentsText = fsutil.readTextOrNull(paths.agentsPath(home));
  if (agentsText == null || !agents.hasBlock(agentsText)) {
    add(11, "missing", paths.agentsPath(home), "AGENTS.md 里没有受管块");
  }

  // 5) 启动器：只检查账本里记过我们接管过的，避免 --no-shims 误报
  const ledger = state.readState(home);
  const managedShims = Object.keys((ledger && ledger.files) || {}).filter((f) => /codex(\.cmd|\.ps1)?$/.test(f));
  for (const file of managedShims) {
    if (!fs.existsSync(file)) continue;
    if (!shim.isShimInstalled(file)) {
      add(file.endsWith(".ps1") ? 13 : 12, "overwritten", file, "启动器不是我们的 shim（可能被 npm 升级覆盖）");
    }
  }

  // 6) 二进制补丁（只有之前打过才查）
  if (ledger && ledger.binary && ledger.binary.path && fs.existsSync(ledger.binary.path)) {
    if (!binary.verifyPatch(ledger.binary.path).sentinel_present) {
      add(15, "reverted", ledger.binary.path, "二进制补丁不在了（被升级冲掉或手动还原）");
    }
  }

  return { ok: issues.length === 0, installed: true, home, issues };
}

/** 按问题 id 定点修复一处 */
async function fixIssue(home, issue, opts) {
  const backupRoot = paths.backupDir(home);
  const kb = core.purgeKeys(home);
  switch (issue.id) {
    case 1: {
      const resolved = prompt.resolvePrompt({ preset: opts.preset, file: opts.promptFile, text: opts.promptText });
      fsutil.ensureDir(paths.purgeDir(home));
      fsutil.writeGuarded(paths.instructionsPath(home), resolved.text, backupRoot);
      return "重写指令层";
    }
    case 9: {
      cfg.writeProfile(paths.profilePath(home), kb, [
        `# codex-purge profile — 用法: codex -p ${core.PROFILE_NAME} ...`,
        "# 由 codex-purge 生成；--revert 会删除本文件。",
      ]);
      return "重写 profile";
    }
    case 10: {
      const before = fsutil.readTextOrNull(paths.configPath(home)) ?? "";
      const next = cfg.insertManagedBlock(before, kb);
      if (next !== before) fsutil.writeGuarded(paths.configPath(home), next, backupRoot, { force: !cfg.hasManagedBlock(before) });
      return "补回 config 受管块";
    }
    case 11: {
      const resolved = prompt.resolvePrompt({ preset: opts.preset, file: opts.promptFile, text: opts.promptText });
      agents.applyTo(paths.agentsPath(home), prompt.agentsBlockText(resolved.text), backupRoot);
      return "补回 AGENTS 块";
    }
    case 12:
    case 13:
    case 14: {
      const bin = paths.findNpmBin();
      if (!bin) return "跳过（找不到 npm 全局目录）";
      const name = path.basename(issue.file);
      shim.install(bin.dir, name, shim.resolveFlags(opts.flags), backupRoot);
      return "重装 shim";
    }
    case 15: {
      const resolved = prompt.resolvePrompt({ preset: opts.preset, file: opts.promptFile, text: opts.promptText });
      binary.patchPrompt(issue.file, binary.ensureBinarySentinel(resolved.text));
      state.recordBinaryPatch(home, issue.file, fsutil.sha256(fsutil.readBufferOrNull(issue.file)));
      return "重打二进制补丁";
    }
    default:
      return "未知问题，跳过";
  }
}

/**
 * 自愈：只修体检报出来的问题。
 * @returns {{fixed:Array, skipped:Array, after:object}}
 */
export async function reapply(opts = {}) {
  const home = core.resolveHome(opts.home);
  const before = check({ home });
  const fixed = [];
  const skipped = [];

  if (before.ok && before.installed !== false) {
    return { fixed, skipped, before, after: before };
  }

  // 没安装过 → 走完整 apply
  if (before.installed === false) {
    const report = await core.apply({
      home,
      preset: opts.preset,
      promptFile: opts.promptFile,
      shims: opts.shims !== false,
      flags: opts.flags,
    });
    return { fixed: report.ops.filter((o) => o.action === "write" || o.installed), skipped, installed: true, after: check({ home }) };
  }

  for (const issue of before.issues) {
    if (issue.id === 15 && opts.binary === false) {
      skipped.push({ ...issue, reason: "指定不修二进制" });
      continue;
    }
    const what = await fixIssue(home, issue, opts);
    if (String(what).startsWith("跳过")) skipped.push({ ...issue, reason: what });
    else fixed.push({ id: issue.id, file: issue.file, what });
  }

  return { fixed, skipped, before, after: check({ home }) };
}

/** 常驻守护：定时体检 + 自愈 */
export function watch(opts = {}) {
  const intervalMs = Math.max(1000, Number(opts.intervalMs || 30000));
  let timer = null;
  let stopped = false;

  const tick = async () => {
    if (stopped) return;
    try {
      const result = await reapply(opts);
      if (opts.onTick) opts.onTick(result, check({ home: opts.home }));
    } catch (e) {
      if (opts.onTick) opts.onTick({ error: e, fixed: [], skipped: [] }, null);
    }
    if (!stopped) timer = setTimeout(tick, intervalMs);
  };
  timer = setTimeout(tick, Number(opts.firstDelayMs ?? 0));
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

export function summarizeCheck(result) {
  if (result.installed === false) {
    return "codex-purge 体检 / check — 尚未安装（先跑 codex-purge --apply）";
  }
  const lines = [`codex-purge 体检 / check — ${result.ok ? "无漂移" : `${result.issues.length} 处需要修复`}`];
  for (const issue of result.issues) {
    lines.push(`  ✗ [#${issue.id}] ${issue.kind.padEnd(11)} ${issue.file}`);
    lines.push(`      ${issue.detail}`);
  }
  if (!result.ok) lines.push("  修复：codex-purge --reapply");
  return lines.join("\n");
}