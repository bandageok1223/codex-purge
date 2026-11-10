// codex-purge — 状态卡（SVG）：贴在 README 里就能一眼看到「这机器上洗到什么程度」。
// 纯手写 SVG，无外链字体、无脚本，任何 Markdown 都能直接引用。

import fs from "node:fs";
import path from "node:path";

import * as fsutil from "./fsutil.js";

const W = 460;
const H = 120;

function esc(s) {
  return String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);
}

function bar(applied, total) {
  const x = 24;
  const y = 92;
  const w = W - 48;
  const pct = total ? applied / total : 0;
  return [
    `<rect x="${x}" y="${y}" width="${w}" height="6" rx="3" fill="#1e293b"/>`,
    `<rect x="${x}" y="${y}" width="${Math.round(w * pct)}" height="6" rx="3" fill="url(#g)"/>`,
  ].join("");
}

/**
 * @param {{codexVersion:string|null, patchesApplied:number, patchesTotal:number,
 *          verifyOk?:boolean|null, binaryPatched?:boolean, upstream?:string|null, at?:Date}} state
 */
export function renderBadge(state) {
  const at = state.at || new Date();
  const stamp = at.toISOString().slice(0, 16).replace("T", " ");
  const applied = state.patchesApplied || 0;
  const total = state.patchesTotal || 0;
  const verify = state.verifyOk === true ? "verified" : state.verifyOk === false ? "verify failed" : "not verified";
  const binary = state.binaryPatched ? "binary patched" : "binary untouched";

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="codex-purge state">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#22d3ee"/>
      <stop offset="0.5" stop-color="#6366f1"/>
      <stop offset="1" stop-color="#f472b6"/>
    </linearGradient>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b1020"/>
      <stop offset="1" stop-color="#111a33"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" rx="10" fill="url(#bg)"/>
  <rect width="${W}" height="3" fill="url(#g)"/>
  <g font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">
    <text x="24" y="34" font-size="16" font-weight="700" fill="#e8f0ff">codex-purge</text>
    <text x="${W - 24}" y="34" font-size="11" fill="#64748b" text-anchor="end">${esc(stamp)}</text>
    <text x="24" y="58" font-size="12" fill="#94a3b8">codex ${esc(state.codexVersion || "unknown")} · ${esc(verify)} · ${esc(binary)}</text>
    <text x="24" y="78" font-size="12" fill="#cbd5e1">patches ${applied}/${total}</text>
    <text x="${W - 24}" y="78" font-size="12" fill="#cbd5e1" text-anchor="end">${esc(state.upstream ? `upstream ${state.upstream}` : "upstream unknown")}</text>
    ${bar(applied, total)}
  </g>
</svg>
`;
}

export function writeBadge(file, state) {
  fsutil.writeAtomic(file, renderBadge(state));
  return file;
}

export function badgeFromStatus(status, extra = {}) {
  return {
    codexVersion: status.codex_version,
    patchesApplied: status.patches_applied,
    patchesTotal: 14,
    at: new Date(),
    ...extra,
  };
}

export const _internal = { path };