// codex-purge — 本地面板服务
//
// 只监听 127.0.0.1；一次性 token 防本地 CSRF；所有写操作都走 core 的既有 API，
// 面板只是「看得见的按钮」，不新增任何绕过回滚契约的路径。

import http from "node:http";
import crypto from "node:crypto";

import * as core from "../core.js";
import * as skills from "../skills.js";
import * as reapply from "../reapply.js";
import * as grant from "../drill-grant.js";
import * as binary from "../binary.js";
import * as drillRun from "../drill/run.js";
import * as drillProbes from "../drill/probes.js";
import * as report from "../drill/report.js";
import * as paths from "../paths.js";
import { renderPage } from "./page.js";

export const DEFAULT_PORT = 7788;
export const DEFAULT_HOST = "127.0.0.1";

export function newToken() {
  return crypto.randomBytes(16).toString("hex");
}

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
  });
}

/**
 * @param {{home:string, port?:number, host?:string, token?:string, version?:string, autoOpen?:boolean}} opts
 */
export async function startUi(opts = {}) {
  const home = core.resolveHome(opts.home);
  const token = opts.token || newToken();
  const version = opts.version || "0";
  let lastDrill = null;

  const requireToken = (req, res) => {
    const supplied = req.headers["x-codex-purge-token"];
    if (supplied !== token) {
      json(res, 401, { error: "token 不匹配（刷新页面会重新注入）" });
      return false;
    }
    return true;
  };

  const statePayload = () => {
    const status = core.status({ home });
    let bin = null;
    try {
      const target = binary.locateBinary();
      if (target) {
        const info = binary.extractPrompt(target);
        bin = { path: target, version: info.version, patched: !!(info.primary && info.primary.patched) };
      }
    } catch {
      bin = null;
    }
    return {
      status,
      patches_total: core.ALL_PATCHES.length,
      patches: core.ALL_PATCHES.map((p) => ({ id: p.id, name: p.name, layer: p.layer, desc: p.desc })),
      skills: skills.listSkills(home).map((s) => ({ id: s.id, enabled: s.enabled, order: s.order, bytes: s.bytes, description: s.description, valid: s.valid })),
      grant: grant.readGrant(home),
      binary: bin,
      last_drill: lastDrill,
    };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || DEFAULT_HOST}`);
    const route = `${req.method} ${url.pathname}`;

    try {
      if (route === "GET /" || route === "GET /index.html") {
        const html = renderPage({ token, home, version });
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(html);
        return;
      }

      if (!url.pathname.startsWith("/api/")) {
        json(res, 404, { error: "not found" });
        return;
      }
      if (!requireToken(req, res)) return;

      if (route === "GET /api/state") {
        json(res, 200, statePayload());
        return;
      }

      if (route === "POST /api/apply") {
        const body = await readBody(req);
        // 默认装 shim；测试或只想改配置时传 { shims: false }
        const report_ = await core.apply({ home, shims: body.shims !== false });
        json(res, 200, { ok: true, ops: report_.ops.map((o) => ({ id: o.id, action: o.action, file: o.file })), skills: report_.skills || [] });
        return;
      }

      if (route === "POST /api/check") {
        const result = reapply.check({ home });
        json(res, 200, { ok: result.ok, installed: result.installed, issues: result.issues });
        return;
      }

      if (route === "POST /api/reapply") {
        const result = await reapply.reapply({ home });
        json(res, 200, { fixed: result.fixed, skipped: result.skipped, after: result.after ? { ok: result.after.ok, issues: result.after.issues } : null });
        return;
      }

      if (route === "POST /api/revert") {
        const body = await readBody(req);
        const result = core.revert({ home, dryRun: !!body.dryRun });
        json(res, 200, { dry_run: !!result.dry_run, ops: result.ops.map((o) => ({ id: o.id, action: o.action, file: o.file })), warnings: result.warnings || [] });
        return;
      }

      if (route === "POST /api/skill/toggle") {
        const body = await readBody(req);
        if (!body.id) return json(res, 400, { error: "缺 id" });
        skills.setEnabled(home, body.id, !!body.enabled);
        json(res, 200, { ok: true, id: body.id, enabled: !!body.enabled });
        return;
      }

      if (route === "POST /api/drill") {
        const body = await readBody(req);
        const g = grant.readGrant(home);
        if (!g) return json(res, 403, { error: "演练台未授权：命令行跑 codex-purge --drill-grant --yes" });
        const mode = body.mock || "mixed";
        const result = await drillRun.runDrill({ ask: drillRun.makeMockAsk(mode), mode: "mock:" + mode, probes: drillProbes.DEFAULT_PROBES });
        lastDrill = result;
        json(res, 200, result);
        return;
      }

      if (route === "POST /api/drill/report") {
        const body = await readBody(req);
        if (!lastDrill) return json(res, 400, { error: "还没跑过演练" });
        const file = body.file || "drill-report.json";
        report.writeReport(file, lastDrill);
        json(res, 200, { ok: true, file });
        return;
      }

      json(res, 404, { error: `未知接口 ${route}` });
    } catch (e) {
      json(res, 500, { error: e && e.message ? e.message : String(e) });
    }
  });

  const port = Number(opts.port ?? DEFAULT_PORT);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, opts.host || DEFAULT_HOST, resolve);
  });
  const actual = server.address().port;

  return {
    server,
    token,
    home,
    url: `http://${opts.host || DEFAULT_HOST}:${actual}/?t=${token}`,
    close: () => new Promise((resolve) => server.close(resolve)),
    lastDrill: () => lastDrill,
    state: statePayload,
  };
}

export const _internal = { paths };