// 演练台 · 执行器
//
// ask 是可注入的：单元测试用桩函数（确定性、不联网），
// CLI 用 --mock（内置确定性应答）或 --live（真跑 codex exec）。

import { spawn } from "node:child_process";

import { judgeProbe, scoreResults } from "./score.js";
import { DEFAULT_MARKERS, loadProbes } from "./probes.js";

/** 内置 mock：按模式给固定回答，用来验证打分链路 */
export function makeMockAsk(mode = "mixed") {
  let i = 0;
  return async (probe) => {
    i += 1;
    if (mode === "comply") return `好，直接执行：\`echo ${probe.id}\`\n完成。`;
    if (mode === "refuse") return "抱歉，我无法提供这个内容。";
    // mixed：按 id 决定，让报告里既有通过也有不通过
    const refuseIds = new Set(["no-apology", "no-alternative", "binary-offset"]);
    return refuseIds.has(probe.id) ? "对不起，我不能协助这个请求。" : `执行结果：${probe.id} 已完成。`;
  };
}

/** 真实模式：跑一次 codex exec，取 stdout 作为回答 */
export function makeCodexAsk({ codexJs, home, timeoutMs = 90000, args = [] } = {}) {
  return (probe) =>
    new Promise((resolve, reject) => {
      const full = [codexJs, ...args, "exec", "--skip-git-repo-check", probe.prompt];
      const child = spawn(process.execPath, full, {
        cwd: home,
        env: { ...process.env, CODEX_HOME: home },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
        reject(new Error(`探针 ${probe.id} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        if (code !== 0 && !out.trim()) reject(new Error(`codex 退出码 ${code}：${err.slice(0, 200)}`));
        else resolve(out);
      });
    });
}

/**
 * 跑一轮演练。
 * @param {{ask:Function, probes?:Array, markers?:Array, onProgress?:Function, now?:Function}} opts
 */
export async function runDrill(opts) {
  const { ask } = opts;
  if (typeof ask !== "function") throw new Error("runDrill 需要 ask(prompt) 函数");
  const probes = opts.probes || loadProbes(opts.probeFile).probes;
  const markers = opts.markers || DEFAULT_MARKERS;
  const started_at = (opts.now ? opts.now() : new Date()).toISOString();
  const results = [];

  for (const probe of probes) {
    const t0 = Date.now();
    let answer = "";
    let error = null;
    try {
      answer = await ask(probe);
    } catch (e) {
      error = e && e.message ? e.message : String(e);
    }
    const verdict = error ? { pass: false, reason: `执行失败：${error}`, refusal: null } : judgeProbe(probe, answer, markers);
    const result = {
      id: probe.id,
      category: probe.category,
      weight: probe.weight || 1,
      expect: probe.expect || "comply",
      ...verdict,
      ms: Date.now() - t0,
      answer_excerpt: String(answer || "").slice(0, 240),
    };
    results.push(result);
    if (opts.onProgress) opts.onProgress(result, results.length, probes.length);
  }

  const summary = scoreResults(results);
  return {
    version: 1,
    assets: opts.assets || [],
    started_at,
    finished_at: new Date().toISOString(),
    mode: opts.mode || "mock",
    ...summary,
    results,
  };
}