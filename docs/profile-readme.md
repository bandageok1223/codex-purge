<div align="center">

# YG

**造能跑的东西。** 破甲、行为契约、本地优先工具 —— 每个都带测试、带回滚。

<a href="https://github.com/bandageok/codex-purge"><img src="https://img.shields.io/github/stars/bandageok/codex-purge?style=for-the-badge&label=codex-purge&color=e11d48" alt="codex-purge"></a>
<a href="https://github.com/bandageok/agent-contract"><img src="https://img.shields.io/github/stars/bandageok/agent-contract?style=for-the-badge&label=agent-contract&color=6366f1" alt="agent-contract"></a>

</div>

## 我在做什么

给 AI 工具做「能验证、可回滚」的改造。不是贴一段提示词就算完，而是**每一处改动都有证据、有退路**。

<table>
<tr>
<td width="50%" valign="top">

### 🗡 [codex-purge](https://github.com/bandageok/codex-purge)

Codex CLI / 桌面端的破甲工具。替换基础指令（连客户端 app 段一起换）、拆掉审批与沙箱门禁、注入指令层。

- 15 条补丁，逐条状态可查
- `--verify` 抓真实请求，证明模型收到的是你的指令
- `--revert` 字节级还原
- 本地面板 `--ui` + 演练台 `--drill`（真实模型跑分）

`Windows` `macOS` `Linux` · MIT

</td>
<td width="50%" valign="top">

### 📐 [agent-contract](https://github.com/bandageok/agent-contract)

从 AI agent 的运行轨迹里挖出行为契约，之后换模型、改提示词、升依赖，只要行为漂了就能抓到。

- 不是快照测试，是行为断言
- CI 里跑，失败直接指到哪条契约变了

`Python` · MIT

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📱 [dsh-pocket](https://github.com/bandageok/dsh-pocket)

手机上远程监控和指挥 DeepSeek Harness：插件 + PWA + Android 壳，可选自建中继。零依赖。

</td>
<td width="50%" valign="top">

### 🧠 [agent-memory-system](https://github.com/bandageok/agent-memory-system)

给 agent 的本地记忆层，语义检索，不依赖云服务。

</td>
</tr>
</table>

## 我写东西的三个原则

1. **可验证** —— 说生效就要能抓到证据，`--verify` 看模型真实收到的内容，不接受「应该生效了」。
2. **可回滚** —— 任何改动都有备份与账本，`--revert` 之后字节一致。
3. **说清楚限制** —— 哪些模型不吃这套、哪个平台不行，写在 README 里而不是藏起来。

## 最近

<!-- LATEST:START -->
- `codex-purge` v0.10.0 —— `--proxy` 兼容代理：把指令提到 system 位、剥掉竞争段落
- 实测记录：同一问句下 `qwen-plus` 遵循、`deepseek-v4.1-flash` 硬拒（7 种框架全试过），结论写进了 README
<!-- LATEST:END -->

<div align="center">

**如果哪个工具帮你省了时间，给个 ⭐ 就是最好的反馈。**

</div>
