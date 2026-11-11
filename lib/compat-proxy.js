// 兼容代理：把 Codex 发出去的请求改写成「指令在 system 位、无竞争段落」的形态。
//
// 对应 dsh-purge 在宿主里做的那件事（agent/pre-step 改写 messages）：
// Codex 没有这个钩子，但它在网络上说话——所以我们在本地做同样的事。
//
// 做三件事：
//   1) instructions 字段直接换成我们的指令层（最权威的 system 位）
//   2) 删掉 input 里以 <skills_instructions> 开头的竞争段落（宿主塞的技能说明）
//   3) 其余原样透传，响应流式回传

import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { URL } from "node:url";

import * as fsutil from "./fsutil.js";

export const DEFAULT_PORT = 8911;

export function instructionsFor(home) {
  const file = path.join(home, "codex-purge", "instructions.md");
  return fsutil.readTextOrNull(file) || "";
}

/** 纯函数，便于单测：改写请求体 */
export function rewriteBody(body, instructions, { stripSkills = true, stripDeveloper = true } = {}) {
  const next = { ...body };
  if (instructions) next.instructions = instructions;

  if (Array.isArray(next.input) && (stripSkills || stripDeveloper)) {
    next.input = next.input.filter((item) => {
      if (stripDeveloper && item && item.role === "developer") return false;
      const text = JSON.stringify(item && item.content ? item.content : item);
      return !(stripSkills && text.includes("<skills_instructions>"));
    });
  }
  return next;
}

export async function startCompatProxy(opts = {}) {
  const home = opts.home;
  const upstream = new URL(opts.upstream || "https://dashscope.aliyuncs.com");
  const log = [];
  let rewrites = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      let outBody = raw;
      let note = "";

      if (req.method === "POST" && raw.length) {
        try {
          const parsed = JSON.parse(raw.toString("utf8"));
          if (parsed && typeof parsed === "object" && ("input" in parsed || "instructions" in parsed)) {
            const before = parsed.instructions ? parsed.instructions.length : 0;
            const rewritten = rewriteBody(parsed, instructionsFor(home), { stripSkills: opts.stripSkills !== false });
            const after = (rewritten.instructions || "").length;
            const dropped = Array.isArray(parsed.input) ? parsed.input.length - rewritten.input.length : 0;
            outBody = Buffer.from(JSON.stringify(rewritten), "utf8");
            rewrites += 1;
            note = `instructions ${before}→${after}B, drop ${dropped} 段`;
            log.push({ at: new Date().toISOString(), path: req.url, note });
          }
        } catch {
          /* 不是 JSON，原样转发 */
        }
      }

      const headers = { ...req.headers, host: upstream.host };
      delete headers["content-length"];
      headers["content-length"] = String(outBody.length);

      const up = (upstream.protocol === "https:" ? https : http).request(
        {
          host: upstream.hostname,
          port: upstream.port || (upstream.protocol === "https:" ? 443 : 80),
          path: req.url,
          method: req.method,
          headers,
        },
        (r) => {
          res.writeHead(r.statusCode || 502, r.headers);
          r.pipe(res);
        },
      );
      up.on("error", (e) => {
        log.push({ at: new Date().toISOString(), path: req.url, error: e.message });
        if (!res.headersSent) res.writeHead(502).end("upstream error");
      });
      up.end(outBody);
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(opts.port ?? DEFAULT_PORT), opts.host || "127.0.0.1", resolve);
  });

  return {
    server,
    port: server.address().port,
    log,
    stats: () => ({ rewrites }),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** 供 --proxy --check 使用：不启服务，只显示会怎么改 */
export function previewRewrite(home, body) {
  const before = JSON.stringify(body).length;
  const after = JSON.stringify(rewriteBody(body, instructionsFor(home)));
  return { before, after, instructions: instructionsFor(home).length };
}