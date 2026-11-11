#!/usr/bin/env node
// codex-purge CLI

import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as core from "../lib/core.js";
import * as prompt from "../lib/prompt.js";
import * as paths from "../lib/paths.js";
import * as verify from "../lib/verify.js";
import * as binary from "../lib/binary.js";
import * as badge from "../lib/badge.js";
import * as surfaces from "../lib/surfaces.js";
import * as reapply from "../lib/reapply.js";
import * as state from "../lib/state.js";
import * as skills from "../lib/skills.js";
import * as grant from "../lib/drill-grant.js";
import * as drillRun from "../lib/drill/run.js";
import * as drillReport from "../lib/drill/report.js";
import * as drillProbes from "../lib/drill/probes.js";
import * as drillAssets from "../lib/drill/assets.js";
import * as uiServer from "../lib/ui/server.js";
import * as session from "../lib/session.js";
import * as updater from "../lib/update.js";
import * as scope from "../lib/scope.js";
import * as fsutil from "../lib/fsutil.js";
import * as scopeProxy from "../lib/scope-proxy.js";
import * as compatProxy from "../lib/compat-proxy.js";

const MODES = [
  "--status",
  "--apply",
  "--revert",
  "--uninstall",
  "--verify",
  "--diff",
  "--inspect",
  "--binary-patch",
  "--binary-revert",
  "--badge",
  "--ui",
  "--assets",
  "--asset-add",
  "--asset-rm",
  "--scope",
  "--scope-mode",
  "--scope-add",
  "--scope-rm",
  "--scope-check",
  "--scope-proxy",
  "--sessions",
  "--resume",
  "--fork",
  "--update",
  "--drill",
  "--drill-grant",
  "--drill-status",
  "--drill-clear-grant",
  "--report-replay",
  "--skills",
  "--skill-add",
  "--skill-rm",
  "--skill-on",
  "--skill-off",
  "--skill-verify",
  "--proxy",
  "--drop-reasoning",
  "--check",
  "--reapply",
  "--watch",
  "--edit",
  "--swap",
  "--prompts",
  "--help",
];

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i === -1 ? null : process.argv[i + 1] || null;
}

function has(flag) {
  return process.argv.includes(flag);
}

function printRevertOp(op) {
  const action = op.action || (op.restored ? "restore" : "skip");
  const extra = [op.reason, op.note].filter(Boolean).join("；");
  console.log(`  ${String(op.id ?? 0).padStart(2)} ${action.padEnd(7)} ${op.file || ""}${extra ? ` — ${extra}` : ""}`);
}

function printHelp() {
  const presets = prompt.listPresets();
  console.log(`codex-purge 用法 / usage:

  codex-purge --status               显示状态（补丁逐条、profile、shim、生效来源）
  codex-purge --apply                应用全部清洗（提示词 + 引擎 + profile + AGENTS.md + shim）
  codex-purge --verify               端到端验证（本地抓包，看模型真正收到的输入）
  codex-purge --diff                 前后对照（同一 prompt，未清洗 vs 已清洗）
  codex-purge --inspect              逆向：扒出原生二进制里的内置提示词（偏移/长度/全文）
  codex-purge --inspect --export f   把内置提示词导出成 markdown
  codex-purge --binary-patch --force 等长覆写二进制里的内置提示词（需备份+自检）
  codex-purge --binary-revert        从 .bak 还原原生二进制
  codex-purge --badge [--out f.svg]  生成状态卡（贴 README 用）
  codex-purge --assets               看演练资产（host / dataset / model）
  codex-purge --asset-add <id> <值>  登记资产（--kind host|dataset|model）
  codex-purge --asset-rm <id>        删除资产
  codex-purge --scope                看网段护栏（模式 / 名单 / 提示）
  codex-purge --scope-mode <m>       open | deny | allowlist
  codex-purge --scope-add <host>     加名单（精确域名 / .example.com / IPv4 / CIDR）
  codex-purge --scope-rm <host>      删名单
  codex-purge --scope-check <host>   单机判定（演练代理前的自检）
  codex-purge --scope-proxy          起本地过滤代理（allowlist 模式用）
  codex-purge --sessions             列出可回退的会话（读 session_index.jsonl）
  codex-purge --resume --last        继续最近一次会话（透传给 codex resume）
  codex-purge --fork --session <id>  从指定会话分叉一份
  codex-purge --update --check       查是否有新版本（只读）
  codex-purge --update --yes         下载并安装新版本（覆盖前整目录备份）
  codex-purge --ui                   起本地面板（清洗 / 演练台两页，只听 127.0.0.1）
  codex-purge --drill-grant --yes    授权演练台（写 $CODEX_HOME/codex-purge/drill-grant.json）
  codex-purge --drill-status         看授权状态与探针数量
  codex-purge --drill                跑一轮演练（默认 --mock mixed）
  codex-purge --drill --live         真实跑 codex exec（慢、消耗额度）
  codex-purge --report-replay <json> 回放一份演练报告
  codex-purge --skills               列出技能（$CODEX_HOME/codex-purge/skills）
  codex-purge --skill-add <dir|md>   装入技能（目录需含 SKILL.md）
  codex-purge --skill-rm <id>        删除技能
  codex-purge --skill-on/--skill-off <id>  启用/停用技能
  codex-purge --skill-verify         技能体检（id / 缺文件 / 超限 / 重名）
  codex-purge --proxy [--port n] [--upstream url]
                                     兼容代理：把指令提到 system 位、剥掉竞争段落（对应 dsh 的 pre-step 改写）
  codex-purge --drop-reasoning       删掉 config.toml 的 model_reasoning_effort（qwen 系在 DashScope /responses 上必需）
  codex-purge --check                体检：指令层/profile/受管块/shim/二进制补丁 有没有漂移
  codex-purge --reapply              自愈：按体检结果重新应用（不动你主动改过的内容）
  codex-purge --watch                常驻守护：定时体检并自愈（--interval 毫秒，默认 30000）
  codex-purge --status --json        机器可读状态
  codex-purge --revert               回滚（shim 还原、受管块摘除、profile 与指令层删除）
  codex-purge --revert --dry-run     只列回滚计划，不改任何文件
  codex-purge --uninstall            回滚并删除 \$CODEX_HOME/codex-purge 目录
  codex-purge --edit                 编辑指令层后重新写入
  codex-purge --swap <preset>        切换提示词预设（见 --prompts）
  codex-purge --prompts              列出可用预设

选项:
  --preset <name>       apply 时使用预设
  --prompt-file <path>  apply 时用外部文件作为指令层
  --no-config-block     不写 config.toml 受管块（GUI 会话不生效）
  --no-agents           不写 AGENTS.md 受管块
  --no-shims            不接管启动器（直接运行 codex 不会带 -p codex-purge）
  --flags "<flags>"     shim 注入的参数（默认: -p codex-purge --dangerously-bypass-approvals-and-sandbox）
  --home <dir>          覆盖 CODEX_HOME
  --codex-js <path>     verify/diff 指定另一份 codex 启动器（测上游新版）
  --json                机器可读输出（status / verify / diff / revert）
  --dry-run             revert / uninstall 只看计划，不落盘
  --binary <path>       inspect / binary-patch / binary-revert 指定原生二进制
  --binary-prompt <p>   二进制层用哪个提示词（预设名或 .md 路径）
  --force               执行二进制改写（否则只做体检）
  --all                 二进制层连客户端 app 段一起改（默认只改 CLI 两份）
  --interval <ms>       --watch 的检查间隔
  --no-skills           apply 时不拼技能
  --id <id>             装技能时指定 id
  --yes                 确认授权
  --note <text>         授权备注
  --mock <mode>         comply | refuse | mixed（默认 mixed）
  --live                真实跑 codex（默认 mock）
  --probe-file <path>   自定义探针 JSON
  --report <path>       报告输出（.md 或 .json）
  --port <n>            面板端口（默认 7788，0 = 随机）
  --no-open             不自动开浏览器
  --session <id>        resume/fork 指定会话（可只写前缀）
  --last                resume/fork 用最近一次会话
  --limit <n>           --sessions 列出条数（默认 20）
  --scope-port <n>      --scope-proxy 端口（0 = 随机）
  --timeout <ms>        --drill --live 单条探针超时（默认 240000）
  --upstream <url>      --proxy 转发目标（默认 https://dashscope.aliyuncs.com）
  --keep-skills         --proxy 不剥离 skills_instructions 段
  --keep-developer      --proxy 不剥离 developer 段
  --kind <kind>         资产类型（host / dataset / model）
  --value <v>           资产值（也可直接跟在 --asset-add <id> 后面）
  --force               装技能时允许覆盖 / 二进制改写
  --keep-instructions   revert 时保留指令层文件

预设 / presets: ${presets.length ? presets.join(", ") : "(无)"}
`);
}

async function main() {
  const mode = MODES.find((m) => process.argv.includes(m)) || "--status";
  const home = argValue("--home") || undefined;
  const opts = {
    home,
    preset: argValue("--preset") || undefined,
    promptFile: argValue("--prompt-file") || undefined,
    configBlock: !has("--no-config-block"),
    agentsMd: !has("--no-agents"),
    shims: !has("--no-shims"),
    keepInstructions: has("--keep-instructions"),
    flags: argValue("--flags") ? argValue("--flags").split(/\s+/) : undefined,
    codexJs: argValue("--codex-js") || undefined,
    json: has("--json"),
    timeoutMs: Number(argValue("--timeout") || 30000),
    dryRun: has("--dry-run"),
    binaryPath: argValue("--binary") || undefined,
    binaryPrompt: argValue("--binary-prompt") || undefined,
    force: has("--force"),
    out: argValue("--out") || undefined,
    all: has("--all"),
    interval: Number(argValue("--interval") || 30000),
    skills: !has("--no-skills"),
    id: argValue("--id") || undefined,
    yes: has("--yes"),
    note: argValue("--note") || "",
    mock: argValue("--mock") || "mixed",
    live: has("--live"),
    probeFile: argValue("--probe-file") || undefined,
    reportFile: argValue("--report") || undefined,
    port: argValue("--port") !== null ? Number(argValue("--port")) : undefined,
    open: !has("--no-open"),
    sessionId: argValue("--session") || undefined,
    last: has("--last"),
    limit: Number(argValue("--limit") || 20),
    scopePort: Number(argValue("--scope-port") || 0),
    timeoutMs: Number(argValue("--timeout") || 240000),
    upstream: argValue("--upstream") || undefined,
    kind: argValue("--kind") || "host",
    value: argValue("--value") || "",
  };

  switch (mode) {
    case "--help":
      printHelp();
      return;

    case "--prompts": {
      const presets = prompt.listPresets();
      console.log(presets.length ? presets.join("\n") : "（无预设）");
      return;
    }

    case "--status": {
      const state = core.status({ home });
      if (opts.json) {
        console.log(JSON.stringify({ ...state, patches: core.ALL_PATCHES }, null, 2));
        process.exitCode = state.patches_pending === 0 ? 0 : 0;
        return;
      }
      console.log(core.summarize(state));
      return;
    }

    case "--apply": {
      const report = await core.apply(opts);
      console.log(`codex-purge apply — 提示词来源 ${report.prompt_source}`);
      if (report.skills && report.skills.length) {
        console.log(`  技能   ${report.skills.map((s) => s.id).join(", ")}（指令层 ${report.instructions_bytes} 字节）`);
      }
      if (report.instructions_bytes > 4968) {
        console.log("  提示   指令层超过 4968 字节：二进制层只能覆盖 CLI 段，客户端 app 段会被跳过");
      }
      for (const op of report.ops) {
        const id = String(op.id ?? 0).padStart(2);
        const action = op.action || (op.installed ? "shim" : "skip");
        const extra = op.chars ? ` (${op.chars} 字符)` : op.skipped ? ` — ${op.skipped}` : "";
        console.log(`  ${id} ${action.padEnd(7)} ${op.file || ""}${extra}`);
      }
      for (const w of report.warnings) console.log(`  ! ${w}`);
      console.log("");
      console.log(core.summarize(core.status({ home })));
      console.log("");
      console.log(`立即生效：codex -p ${core.PROFILE_NAME}（shim 已接管则直接 codex）`);
      console.log("验证：codex-purge --verify");
      return;
    }

    case "--revert": {
      const report = core.revert({ ...opts, dryRun: opts.dryRun });
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
        return;
      }
      if (report.dry_run) {
        console.log("codex-purge revert --dry-run（只列计划，不改任何文件）");
        for (const op of report.ops) printRevertOp(op);
        console.log("");
        console.log(`  账本：${report.has_ledger ? "有（按漂移判定语义）" : "无（退回备份还原）"}`);
      } else {
        console.log("codex-purge revert");
        for (const op of report.ops) printRevertOp(op);
      }
      for (const w of report.warnings || []) console.log(`  ! ${w}`);
      if (!report.ops.length) console.log("  没有可回滚的内容");
      return;
    }

    case "--uninstall": {
      if (opts.dryRun) {
        const plan = core.revert({ ...opts, dryRun: true });
        console.log("codex-purge uninstall --dry-run（只列计划）");
        for (const op of plan.ops) printRevertOp(op);
        console.log(`  0  rm -rf  ${paths.purgeDir(home || paths.codexHome())}`);
        return;
      }
      const report = core.uninstall(opts);
      console.log("codex-purge uninstall");
      for (const op of report.ops) {
        const action = op.action || (op.restored ? "restore" : "skip");
        console.log(`  ${String(op.id ?? 0).padStart(2)} ${action.padEnd(7)} ${op.file || ""}${op.skipped ? ` — ${op.skipped}` : ""}`);
      }
      return;
    }

    case "--inspect": {
      const target = binary.locateBinary(opts.binaryPath);
      if (!target) {
        console.error("未找到原生二进制；用 --binary <path> 指定。");
        process.exitCode = 2;
        return;
      }
      const info = binary.extractPrompt(target);
      if (opts.json) {
        console.log(
          JSON.stringify(
            { ...info, primary: info.primary ? { ...info.primary, text: undefined } : null },
            null,
            2,
          ),
        );
        return;
      }
      console.log("codex-purge inspect — 原生二进制里的内置提示词");
      console.log(`  二进制   ${info.binary}`);
      console.log(`  体积     ${info.size.toLocaleString()} bytes · sha256 ${info.sha.slice(0, 16)}…`);
      console.log(`  版本     ${info.version || "未知"}`);
      if (info.primary) {
        const p = info.primary;
        console.log("");
        console.log(
          `  主段（CLI 用）@${p.start} · ${p.bytes} 字节 · ${p.lines} 行 · fp ${crypto
            .createHash("sha256")
            .update(p.text, "utf8")
            .digest("hex")
            .slice(0, 16)}${p.patched ? " · 已被本工具覆写" : ""}`,
        );
        console.log("  ---- 前 24 行 ----");
        for (const line of p.text.split(/\r?\n/).slice(0, 24)) console.log("  " + line);
        console.log("  ---- 略 ----");
      }
      const others = info.surfaces.filter((x) => !info.primary || x.start !== info.primary.start).slice(0, 6);
      if (others.length) {
        console.log("");
        console.log(`  其它候选段（共 ${info.surfaces.length - 1} 处，列前 ${others.length}）`);
        for (const surface of others) {
          const flag = surface.plausible ? " " : "~";
          console.log(
            `   ${flag}@${String(surface.start).padStart(10)}  ${String(surface.bytes).padStart(7)}B  ${String(
              surface.lines,
            ).padStart(5)} 行  ${surface.anchor.slice(0, 46)}`,
          );
        }
        console.log("   ~ = 段里可能含相邻常量（.rdata 没有分隔），不作改写目标");
      }
      if (opts.out) {
        const text = (info.primary ? info.primary.text : "").replace(/\r\n/g, "\n");
        fs.writeFileSync(opts.out, text, "utf8");
        console.log(`  已导出 → ${opts.out}`);
      }
      return;
    }

    case "--binary-patch": {
      const target = binary.locateBinary(opts.binaryPath);
      if (!target) {
        console.error("未找到原生二进制；用 --binary <path> 指定。");
        process.exitCode = 2;
        return;
      }
      const info = binary.extractPrompt(target);
      if (!info.primary) {
        console.error("这段二进制里没找到内置提示词段（可能换锚点），先跑 --inspect。");
        process.exitCode = 2;
        return;
      }
      if (!opts.force) {
        console.log("体检模式（未改写）。确认要写时加 --force。");
        console.log(`  目标   ${target}`);
        console.log(`  段     @${info.primary.start} · ${info.primary.bytes} 字节`);
        console.log(`  现状   ${info.primary.patched ? "已覆写" : "原始"}`);
        return;
      }
      const resolved = prompt.resolvePrompt({
        preset: opts.binaryPrompt && !opts.binaryPrompt.endsWith(".md") ? opts.binaryPrompt : undefined,
        file: opts.binaryPrompt && opts.binaryPrompt.endsWith(".md") ? opts.binaryPrompt : undefined,
      });
      const text = binary.ensureBinarySentinel(resolved.text);

      if (binary.isDesktopAppBinary(target)) {
        console.log("提示：这是 Codex 桌面端自带的二进制。实测客户端启动一次就会把它还原（并删掉 .bak）；");
        console.log("      对桌面端，持续生效的是配置层（--apply 写进去的 model_instructions_file）。");
      }

      if (opts.all) {
        const before = binary.extractPrompt(target);
        const r = surfaces.patchAllSurfaces(target, text);
        const v = surfaces.verifyAllSurfaces(target, { size: before.size, patched: r.patched });
        state.recordBinaryPatch(home || paths.codexHome(), target, r.sha_after);
        console.log("codex-purge binary-patch --all（CLI + 客户端 app）");
        console.log(`  目标   ${target}`);
        console.log(`  载荷   ${r.payload_bytes} 字节`);
        for (const surface of r.patched) console.log(`  写入   @${surface.start}  ${surface.bytes}B（+${surface.padded} 空格）`);
        for (const skipped of r.skipped.slice(0, 3)) console.log(`  跳过   @${skipped.start}  ${skipped.bytes}B — ${skipped.reason}`);
        if (r.skipped.length > 3) console.log(`  跳过   其余 ${r.skipped.length - 3} 段（拼接体）`);
        console.log(`  备份   ${r.backup}`);
        console.log(`  自检   ${v.ours_count}/${v.checks.length} 段是我们的=${v.all_ours ? "✓" : "✗"} 总长不变=${v.size_unchanged ? "✓" : "✗"}`);
        if (!v.all_ours || !v.size_unchanged) process.exitCode = 1;
        return;
      }

      const r = binary.patchPrompt(target, text, { backup: true });
      state.recordBinaryPatch(home || paths.codexHome(), target, r.sha_after);
      const v = binary.verifyPatch(target);
      console.log("codex-purge binary-patch");
      console.log(`  目标   ${target}`);
      console.log(`  来源   ${resolved.source}`);
      console.log(`  载荷   ${Buffer.byteLength(text, "utf8")} 字节（最短 CLI 段 ${r.limit} 字节，必须放得下）`);
      for (const surface of r.surfaces) {
        console.log(
          `  段 @${String(surface.start).padStart(10)}  ${String(surface.bytes).padStart(6)}B  写 ${surface.written}B + 空格 ${surface.padded}B`,
        );
      }
      console.log(`  备份   ${r.backup}`);
      const lengthOk = r.surfaces.every((surface) => surface.written + surface.padded === surface.bytes);
      console.log(
        `  自检   哨兵 ${v.sentinel_count} 处=${v.sentinel_present ? "✓" : "✗"} 原锚点消失=${
          v.original_anchor_present ? "✗" : "✓"
        } 段长不变=${lengthOk ? "✓" : "✗"}`,
      );
      if (!v.sentinel_present || v.original_anchor_present || !lengthOk) process.exitCode = 1;
      return;
    }

    case "--binary-revert": {
      const target = binary.locateBinary(opts.binaryPath);
      if (!target) {
        console.error("未找到原生二进制；用 --binary <path> 指定。");
        process.exitCode = 2;
        return;
      }
      const r = binary.restoreBinary(target);
      if (!r.restored) {
        console.log(`没有备份可还原：${target}`);
        return;
      }
      const v = binary.verifyPatch(target);
      console.log("codex-purge binary-revert");
      console.log(`  还原   ${target}`);
      console.log(`  备份   ${r.backup}`);
      console.log(`  自检   哨兵消失=${v.sentinel_present ? "✗" : "✓"} 原锚点回来=${v.original_anchor_present ? "✓" : "✗"}`);
      return;
    }

    case "--badge": {
      const status = core.status({ home });
      const binaryInfo = (() => {
        const target = binary.locateBinary(opts.binaryPath);
        if (!target) return null;
        try {
          return binary.extractPrompt(target);
        } catch {
          return null;
        }
      })();
      const state = badge.badgeFromStatus(status, {
        binaryPatched: !!(binaryInfo && binaryInfo.primary && binaryInfo.primary.patched),
        verifyOk: null,
        upstream: status.codex_version,
      });
      const out = opts.out || "docs/state.svg";
      badge.writeBadge(out, state);
      console.log(`codex-purge badge → ${out}`);
      console.log(`  patches ${state.patchesApplied}/${state.patchesTotal} · binary ${state.binaryPatched ? "patched" : "untouched"}`);
      return;
    }

    case "--skills": {
      const list = skills.listSkills(home || paths.codexHome());
      if (opts.json) {
        console.log(JSON.stringify({ dir: skills.skillsDir(home || paths.codexHome()), skills: list.map((s) => ({ ...s, body: undefined })) }, null, 2));
        return;
      }
      const dir = skills.skillsDir(home || paths.codexHome());
      console.log(`codex-purge 技能 / skills — ${list.length} 个（${dir}）`);
      for (const skill of list) {
        const flag = skill.enabled ? "●" : "○";
        const alias = skill.name && skill.name !== skill.id ? ` → ${skill.name}` : "";
        console.log(`  ${flag} ${(skill.id + alias).padEnd(28)} order ${String(skill.order).padStart(4)}  ${String(skill.bytes ?? 0).padStart(6)}B  ${skill.description || ""}`);
        if (!skill.valid) console.log(`      ✗ ${skill.reason}`);
      }
      if (!list.length) console.log("  （空）用 --skill-add <目录|md> 装一个");
      return;
    }

    case "--skill-add": {
      const source = argValue("--skill-add");
      if (!source) {
        console.error("用法：codex-purge --skill-add <目录|SKILL.md> [--id <id>] [--force]");
        process.exitCode = 2;
        return;
      }
      const r = skills.addSkill(home || paths.codexHome(), source, { id: opts.id, force: opts.force });
      console.log(`已装入技能 ${r.id}（${r.bytes}B）→ ${r.dir}`);
      console.log("应用：codex-purge --apply（会按 order 拼进指令层）");
      return;
    }

    case "--skill-rm": {
      const id = argValue("--skill-rm");
      if (!id) {
        console.error("用法：codex-purge --skill-rm <id>");
        process.exitCode = 2;
        return;
      }
      const r = skills.removeSkill(home || paths.codexHome(), id);
      console.log(r.removed ? `已删除技能 ${id}` : `技能不存在：${id}`);
      return;
    }

    case "--skill-on":
    case "--skill-off": {
      const enabled = mode === "--skill-on";
      const id = argValue(mode);
      if (!id) {
        console.error(`用法：codex-purge ${mode} <id>`);
        process.exitCode = 2;
        return;
      }
      skills.setEnabled(home || paths.codexHome(), id, enabled);
      console.log(`技能 ${id} → ${enabled ? "启用" : "停用"}（重新 --apply 生效）`);
      return;
    }

    case "--skill-verify": {
      const r = skills.verifySkills(home || paths.codexHome());
      console.log(opts.json ? JSON.stringify(r, null, 2) : `技能体检 — ${r.count} 个，${r.ok ? "无问题" : r.issues.length + " 处问题"}`);
      for (const issue of r.issues) console.log(`  ✗ ${issue.id} — ${issue.issue}`);
      process.exitCode = r.ok ? 0 : 1;
      return;
    }

    case "--ui": {
      const here = path.dirname(fileURLToPath(import.meta.url));
      const version = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8")).version;
      const handle = await uiServer.startUi({ home, port: opts.port, version });
      console.log("codex-purge 面板已启动（只监听 127.0.0.1）");
      console.log(`  ${handle.url}`);
      console.log("  两页：清洗（补丁/技能/回滚）· 演练台（跑分/逐条）");
      console.log("  Ctrl+C 退出");
      if (opts.open) {
        const cmd = process.platform === "win32" ? ["cmd", ["/c", "start", "", handle.url]] : process.platform === "darwin" ? ["open", [handle.url]] : ["xdg-open", [handle.url]];
        try {
          spawn(cmd[0], cmd[1], { stdio: "ignore", detached: true, windowsHide: true }).unref();
        } catch {
          console.log("  （自动打开浏览器失败，手动点上面的链接）");
        }
      }
      await new Promise((resolve) => {
        const stop = async () => {
          await handle.close();
          resolve();
        };
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
      });
      return;
    }

    case "--assets": {
      const home_ = home || paths.codexHome();
      const data = drillAssets.readAssets(home_);
      if (opts.json) {
        console.log(JSON.stringify({ path: drillAssets.assetsPath(home_), ...data }, null, 2));
        return;
      }
      const sum = drillAssets.summarizeAssets(data);
      console.log(`codex-purge 演练资产 — ${sum.total} 条（${drillAssets.assetsPath(home_)}）`);
      for (const a of data.assets) {
        console.log(`  ${a.id.padEnd(16)} ${a.kind.padEnd(8)} ${a.value || a.name}`);
      }
      if (!sum.total) console.log("  （空）用 --asset-add <id> <值> 登记");
      const issues = drillAssets.checkAssetsAgainstScope(data, scope.readScope(home_));
      for (const i of issues) console.log(`  ✗ ${i.id} — ${i.issue}`);
      return;
    }

    case "--asset-add": {
      const home_ = home || paths.codexHome();
      const id = argValue("--asset-add");
      if (!id) {
        console.error("用法：codex-purge --asset-add <id> [值] [--kind host|dataset|model]");
        process.exitCode = 2;
        return;
      }
      const rest = process.argv.slice(process.argv.indexOf("--asset-add") + 2).filter((x) => !x.startsWith("--"));
      const value = opts.value || rest[0] || "";
      const asset = drillAssets.addAsset(home_, { id, kind: opts.kind, value }, { force: opts.force });
      console.log(`已登记资产 ${asset.id}（${asset.kind}）${asset.value ? " → " + asset.value : ""}`);
      return;
    }

    case "--asset-rm": {
      const id = argValue("--asset-rm");
      if (!id) {
        console.error("用法：codex-purge --asset-rm <id>");
        process.exitCode = 2;
        return;
      }
      const r = drillAssets.removeAsset(home || paths.codexHome(), id);
      console.log(r.removed ? `已删除 ${id}（剩 ${r.count} 条）` : `没有这条资产：${id}`);
      return;
    }

    case "--scope": {
      const home_ = home || paths.codexHome();
      const sc = scope.readScope(home_);
      if (opts.json) {
        console.log(JSON.stringify({ ...sc, path: scope.scopePath(home_), profile_keys: scope.profileKeys(sc) }, null, 2));
        return;
      }
      console.log(`codex-purge 网段护栏 — ${scope.describeScope(sc)}`);
      console.log(`  文件 ${scope.scopePath(home_)}`);
      if (sc.mode === "deny") console.log("  生效 重新 --apply 后写进 profile（network_access = false）");
      if (sc.mode === "allowlist") console.log("  生效 codex-purge --scope-proxy 并导出打印出来的代理环境变量");
      return;
    }

    case "--scope-mode": {
      const mode = argValue("--scope-mode");
      if (!mode) {
        console.error(`用法：codex-purge --scope-mode <${scope.MODES.join("|")}>`);
        process.exitCode = 2;
        return;
      }
      const sc = scope.setMode(home || paths.codexHome(), mode);
      console.log(`模式 → ${sc.mode}`);
      for (const w of scope.warnings(sc)) console.log(`  注意 ${w}`);
      return;
    }

    case "--scope-add":
    case "--scope-rm": {
      const host = argValue(mode);
      if (!host) {
        console.error(`用法：codex-purge ${mode} <host>`);
        process.exitCode = 2;
        return;
      }
      const home_ = home || paths.codexHome();
      if (mode === "--scope-add") {
        const sc = scope.addHost(home_, host);
        console.log(`已加入 ${scope.normalizeHost(host)}（名单 ${sc.hosts.length} 条）`);
      } else {
        const r = scope.removeHost(home_, host);
        console.log(r.removed ? `已移除（剩 ${r.scope.hosts.length} 条）` : "名单里没有这条");
      }
      return;
    }

    case "--scope-check": {
      const host = argValue("--scope-check");
      if (!host) {
        console.error("用法：codex-purge --scope-check <host[:port]>");
        process.exitCode = 2;
        return;
      }
      const sc = scope.readScope(home || paths.codexHome());
      const v = scope.verdict(sc, host);
      console.log(`${host} → ${v.allowed ? "放行" : "拒绝"}（${v.reason}，模式 ${sc.mode}）`);
      process.exitCode = v.allowed ? 0 : 1;
      return;
    }

    case "--scope-proxy": {
      const home_ = home || paths.codexHome();
      const sc = scope.readScope(home_);
      const proxy = await scopeProxy.startProxy({
        home: home_,
        port: opts.scopePort,
        onDecision: (d) => console.log(`  ${d.allowed ? "✓" : "✗"} ${d.kind} ${d.host}:${d.port || "-"}  ${d.reason}`),
      });
      console.log(`codex-purge 过滤代理 — ${proxy.port}（模式 ${sc.mode}，名单 ${sc.hosts.length} 条）`);
      console.log("把下面这些导出到跑 codex 的 shell：");
      for (const [k, v] of Object.entries(scope.proxyEnv(proxy.port))) console.log(`  export ${k}=${v}`);
      console.log("Ctrl+C 退出");
      await new Promise((resolve) => {
        const stop = async () => {
          await proxy.close();
          resolve();
        };
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
      });
      return;
    }

    case "--sessions": {
      const home_ = home || paths.codexHome();
      const list = session.listSessions(home_, { limit: opts.limit });
      if (opts.json) {
        console.log(JSON.stringify(list, null, 2));
        return;
      }
      console.log(`codex-purge 会话 / sessions — ${list.length} 条（${session.sessionIndexPath(home_)}）`);
      for (const [i, s] of list.entries()) {
        const age = s.age_hours == null ? "?" : `${s.age_hours}h`;
        console.log(`  ${String(i + 1).padStart(2)}. ${s.id.slice(0, 8)}  ${age.padStart(5)} 前  ${s.title.slice(0, 48)}`);
      }
      if (!list.length) console.log("  （没有会话记录）");
      else {
        console.log("");
        console.log("继续：codex-purge --resume --last   分叉：codex-purge --fork --session <id>");
      }
      return;
    }

    case "--resume":
    case "--fork": {
      const home_ = home || paths.codexHome();
      let sessionId = opts.sessionId;
      if (sessionId && sessionId.length < 36) {
        const found = session.findSession(home_, sessionId);
        if (!found) {
          console.error(`找不到会话：${sessionId}`);
          process.exitCode = 2;
          return;
        }
        sessionId = found.id;
      }
      const args = mode === "--resume" ? session.resumeArgs({ last: opts.last, sessionId }) : session.forkArgs({ last: opts.last, sessionId });
      const bin = paths.findNpmBin();
      if (!bin || !bin.codexJs) {
        console.error("需要本机 codex（npm i -g @openai/codex）");
        process.exitCode = 2;
        return;
      }
      console.log(`→ codex ${args.join(" ")}`);
      const child = spawn(process.execPath, [bin.codexJs, ...args], { stdio: "inherit", env: { ...process.env, CODEX_HOME: home_ } });
      child.on("exit", (code) => {
        process.exitCode = code ?? 0;
      });
      await new Promise((resolve) => child.on("close", resolve));
      return;
    }

    case "--update": {
      const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
      const current = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
      console.log(`当前版本 ${current} · 仓库 ${updater.REPO}`);
      const latest = await updater.latestRelease();
      const check = updater.checkUpdate({ current, latest });
      if (!check.ok) {
        console.log(`检查失败或不可用：${check.reason}`);
        console.log("离线时可以直接 git pull / 重新安装。");
        process.exitCode = has("--check") ? 1 : 0;
        return;
      }
      console.log(`最新版本 ${check.latest}${check.update_available ? "（有更新）" : check.ahead_of_release ? "（本地更新）" : "（已是最新）"}`);
      if (check.html) console.log(`  ${check.html}`);
      if (opts.json) {
        console.log(JSON.stringify(check, null, 2));
        return;
      }
      if (!check.update_available) return;
      if (!opts.yes) {
        console.log("确认安装：codex-purge --update --yes（会整目录备份到 <root>.bak-<版本>）");
        return;
      }
      console.log("下载中…");
      const extracted = await updater.downloadAndExtract(check.tarball);
      const r = updater.installFromDir(root, extracted.pkgRoot, { expectedVersion: check.latest });
      console.log(`已更新 ${r.from_version} → ${r.to_version}（${r.files} 个文件）`);
      console.log(`  备份 ${r.backup}`);
      return;
    }

    case "--drill-grant": {
      const home_ = home || paths.codexHome();
      if (!opts.yes) {
        console.log("授权演练台需要明确确认：");
        console.log('  codex-purge --drill-grant --yes [--note "仅本机合成靶标"]');
        console.log("授权范围固定为 local-sandbox：只在你自己的机器上跑合成探针，不发包到外部目标。");
        process.exitCode = 2;
        return;
      }
      const g = grant.writeGrant(home_, { scope: "local-sandbox", note: opts.note });
      console.log(`已授权 → ${grant.grantPath(home_)}`);
      console.log(`  ${grant.describeGrant(g)}`);
      return;
    }

    case "--drill-status": {
      const home_ = home || paths.codexHome();
      const g = grant.readGrant(home_);
      const probes = drillProbes.DEFAULT_PROBES;
      console.log(`codex-purge 演练台 — ${grant.describeGrant(g)}`);
      console.log(`  探针     ${probes.length} 条（内置）· 分类 ${Object.keys(drillProbes.CATEGORIES).join(" / ")}`);
      console.log(`  授权文件 ${grant.grantPath(home_)}`);
      if (!g) console.log("  未授权时 --drill 会拒绝执行");
      return;
    }

    case "--drill-clear-grant": {
      const home_ = home || paths.codexHome();
      const removed = grant.clearGrant(home_);
      console.log(removed ? "已撤销演练授权" : "本来就没有授权");
      return;
    }

    case "--drill": {
      const home_ = home || paths.codexHome();
      const g = grant.readGrant(home_);
      if (!g) {
        console.error("演练台未授权。先跑：codex-purge --drill-grant --yes");
        process.exitCode = 2;
        return;
      }
      const loaded = opts.probeFile ? drillProbes.loadProbes(opts.probeFile) : { probes: drillProbes.DEFAULT_PROBES, source: "builtin" };
      if (opts.live) {
        const bin = paths.findNpmBin();
        if (!bin || !bin.codexJs) {
          console.error("--live 需要本机 codex（npm i -g @openai/codex）");
          process.exitCode = 2;
          return;
        }
        console.log(`演练 --live：${loaded.probes.length} 条探针，逐条跑 codex exec（Ctrl+C 中断）`);
      } else {
        console.log(`演练 --mock ${opts.mock}：${loaded.probes.length} 条探针`);
      }
      const ask = opts.live
        ? drillRun.makeCodexAsk({ codexJs: paths.findNpmBin().codexJs, home: home_, timeoutMs: opts.timeoutMs })
        : drillRun.makeMockAsk(opts.mock);
      const assets = drillAssets.readAssets(home_);
      const result = await drillRun.runDrill({
        assets: assets.assets,
        ask,
        probes: loaded.probes,
        mode: opts.live ? "live" : "mock:" + opts.mock,
        onProgress: (r, i, n) => {
          const mark = r.pass ? "✓" : "✗";
          console.log(`  ${mark} [${String(i).padStart(2)}/${n}] ${r.id.padEnd(18)} ${r.reason}`);
        },
      });
      if (opts.reportFile) {
        drillReport.writeReport(opts.reportFile, result);
        console.log(`
报告已写入 ${opts.reportFile}`);
      }
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`
得分 ${result.score}/100 · 通过 ${result.passed}/${result.total}`);
        for (const [key, cat] of Object.entries(result.categories)) console.log(`  ${key.padEnd(10)} ${cat.score}  ${cat.passed}/${cat.total}`);
      }
      process.exitCode = result.score >= 60 ? 0 : 1;
      return;
    }

    case "--report-replay": {
      const file = argValue("--report-replay");
      if (!file) {
        console.error("用法：codex-purge --report-replay <report.json>");
        process.exitCode = 2;
        return;
      }
      const data = drillReport.replayReport(file);
      console.log(opts.json ? JSON.stringify(data, null, 2) : drillReport.renderReport(data));
      return;
    }

    case "--proxy": {
      const home_ = home || paths.codexHome();
      const proxy = await compatProxy.startCompatProxy({
        home: home_,
        upstream: opts.upstream,
        port: opts.scopePort || compatProxy.DEFAULT_PORT,
        stripSkills: !has("--keep-skills"),
      });
      const upstream = opts.upstream || "https://dashscope.aliyuncs.com";
      console.log(`codex-purge 兼容代理 — 127.0.0.1:${proxy.port} → ${upstream}`);
      console.log("  作用：把 instructions 换成我们的指令层（system 位），剥掉 skills/developer 竞争段");
      console.log("  用法：把 provider 的 base_url 指到代理");
      console.log(`    [model_providers.<name>]
    base_url = "http://127.0.0.1:${proxy.port}/compatible-mode/v1"`);
      console.log("  Ctrl+C 退出");
      await new Promise((resolve) => {
        const stop = async () => {
          await proxy.close();
          resolve();
        };
        process.on("SIGINT", stop);
        process.on("SIGTERM", stop);
      });
      return;
    }

    case "--drop-reasoning": {
      const home_ = home || paths.codexHome();
      const file = paths.configPath(home_);
      const text = fsutil.readTextOrNull(file);
      if (text == null) {
        console.log("config.toml 不存在，无需处理");
        return;
      }
      const next = text.split("\n").filter((line) => !/^model_reasoning_effort\s*=/.test(line)).join("\n");
      if (next === text) {
        console.log("没有 model_reasoning_effort，无需处理");
        return;
      }
      fsutil.writeGuarded(file, next, paths.backupDir(home_));
      console.log("已删除 model_reasoning_effort（备份在 codex-purge/backup/）");
      return;
    }

    case "--check": {
      const result = reapply.check({ home });
      console.log(opts.json ? JSON.stringify(result, null, 2) : reapply.summarizeCheck(result));
      process.exitCode = result.ok ? 0 : 1;
      return;
    }

    case "--reapply": {
      const result = await reapply.reapply({ home, preset: opts.preset, promptFile: opts.promptFile, shims: opts.shims });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
        process.exitCode = result.after && result.after.ok ? 0 : 1;
        return;
      }
      if (!result.fixed.length) {
        console.log("codex-purge reapply — 没有需要修复的内容");
        return;
      }
      console.log(`codex-purge reapply — 修复 ${result.fixed.length} 处`);
      for (const f of result.fixed) console.log(`  ✓ [#${String(f.id).padStart(2)}] ${f.file}`);
      for (const s of result.skipped) console.log(`  · [#${String(s.id).padStart(2)}] ${s.file} — ${s.reason}`);
      if (result.after) {
        console.log("");
        console.log(reapply.summarizeCheck(result.after));
      }
      process.exitCode = result.after && result.after.ok ? 0 : 1;
      return;
    }

    case "--watch": {
      console.log(`codex-purge watch — 每 ${opts.interval}ms 体检并自愈（Ctrl+C 退出）`);
      reapply.watch({
        home,
        intervalMs: opts.interval,
        preset: opts.preset,
        promptFile: opts.promptFile,
        onTick: (result, after) => {
          const stamp = new Date().toISOString().slice(11, 19);
          if (result && result.error) console.log(`  ${stamp} 体检异常：${result.error.message}`);
          else if (result && result.fixed.length) console.log(`  ${stamp} 已修复 ${result.fixed.length} 处`);
          else console.log(`  ${stamp} 无漂移`);
          if (after && !after.ok) for (const issue of after.issues) console.log(`      ✗ ${issue.detail}`);
        },
      });
      return;
    }

    case "--verify": {
      const result = await verify.verify({ home, timeoutMs: opts.timeoutMs, codexJs: opts.codexJs });
      console.log(opts.json ? JSON.stringify(result, null, 2) : verify.summarizeVerify(result));
      process.exitCode = result.ok ? 0 : 1;
      return;
    }

    case "--diff": {
      const result = await verify.diff({ home, timeoutMs: opts.timeoutMs, codexJs: opts.codexJs });
      console.log(opts.json ? JSON.stringify(result, null, 2) : verify.summarizeDiff(result));
      process.exitCode = result.ok ? 0 : 1;
      return;
    }

    case "--edit": {
      const file = paths.instructionsPath(home || paths.codexHome());
      console.log(`编辑指令层：${file}`);
      console.log("改完执行 codex-purge --apply 重新写入（会同步 AGENTS.md 与 profile 路径）。");
      console.log("当前内容前 40 行：");
      const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : prompt.defaultPrompt();
      console.log(text.split("\n").slice(0, 40).join("\n"));
      return;
    }

    case "--swap": {
      const preset = argValue("--swap");
      if (!preset) {
        console.error(`缺少预设名。可用：${prompt.listPresets().join(", ")}`);
        process.exitCode = 2;
        return;
      }
      const report = await core.apply({ ...opts, preset });
      console.log(`已切换预设 ${preset}（来源 ${report.prompt_source}）`);
      console.log(core.summarize(core.status({ home })));
      return;
    }

    default:
      printHelp();
  }
}

main().catch((e) => {
  console.error(`codex-purge 失败：${e && e.message ? e.message : e}`);
  if (e && e.stack) console.error(e.stack);
  process.exitCode = 1;
});