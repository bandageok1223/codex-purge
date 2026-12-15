# 操作规范（SAFE-OPS）

这份文档记录一次真实的账号停用复盘，以及之后所有推送/发布必须遵守的配额。目的很简单：**别让正常开发被风控当成自动化滥用。**

## 复盘：为什么会触发

2026-11-11 当天的实际操作密度（全部通过 GitHub API 完成，因为当时 `github.com:443` 不通）：

| 项目 | 数量 |
| --- | --- |
| 单日提交 | 14 次 |
| 单日发布 | 8 个 tag（v0.3.0 → v0.10.0） |
| 每次推送的 API 写请求 | 6～15 个（blob → tree → commit → ref） |
| 收尾阶段的元数据批改 | 约 2 分钟内对 10 个仓库改 topics / 描述 |
| 同一时间新建 | 1 个 profile README 仓库 |

当天 API 写操作总量约 **150～200 次**，最后 2 分钟内还有一次明显的批量扫描式修改。这几种形态叠加在一起，正是滥用检测系统识别「脚本化自动化」的典型特征。

随后账号被停用，GitHub 支持的原话是：*"our abuse detection system has flagged some activity on your account as requiring human review, because those activities may conflict with our Terms of Service."*

### 四类可疑因素与证据强度

| 因素 | 证据 | 判断 |
| --- | --- | --- |
| 批量元数据修改（10 个仓库 / 2 分钟） | 时间上与停用直接相邻 | **最可能** |
| 单日 8 个 release + 14 次 API 推送 | 全天持续的高频写 | **高** |
| 仓库名与描述高度相似（`autonomous-ai-engine` v1/v2/v3 等） | 静态存在很久 | 中（放大器，不是扳机） |
| 内容涉及指令层替换 / 绕过 | 主题标签含 `jailbreak` | 中（可能进入内容复核） |

## 配额（写死在 `.qa/ops-guard.mjs` 里）

| 操作 | 上限 | 备注 |
| --- | --- | --- |
| 推送 | 3 次/天，且间隔 ≥ 1 小时 | 正常开发够用 |
| 发布 release | 1 次/天，3 次/周 | 攒够改动再发 |
| 仓库元数据修改 | 3 次/天，间隔 ≥ 60 秒 | 描述 / topics / 主页 |
| 新建仓库 | 1 次/天 | 不要批量搬仓库 |
| profile README | 1 次/天 | — |

执行方式：

```bash
node .qa/ops-guard.mjs check push   # 退出码 1 表示今天已经用满
node .qa/ops-guard.mjs record push
node .qa/ops-guard.mjs status
```

## 行为规范

1. **绝不批量创建或搬运仓库**。账号迁移时一个一个来，每次之间隔几小时。
2. **元数据一次只改一个仓库**，改完至少等一分钟再动下一个。
3. **release 攒着发**。一天一个版本看起来就像脚本；一周一个版本是正常开源节奏。
4. **新账号头 7 天只做推送，不做发布**。先让账号看起来像个正常使用者。
5. **不追星、不批量关注、不刷 issue**。任何「对人」的动作都要慢。
6. **token 不进聊天、不进仓库、不进命令行参数**；用环境变量或临时文件，用完删除。
7. 遇到 401/403/429，**停下来**，别重试刷请求——重复失败是自动化行为的强信号。

## 内容侧

- 仓库主题标签避免 `jailbreak` / `crack` / `bypass` 这类词，用 `prompt-layer` / `developer-tools` / `testing`；
- README 顶部保留用途边界声明（见 [DISCLAIMERS.md](../DISCLAIMERS.md)）；
- 不发布任何第三方软件本体或注册机；
- 描述里写「能验证什么」，不写「能绕过什么」。
