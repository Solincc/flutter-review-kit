# Flutter Pre-Commit Review Kit

**在 `git commit` 之前，花几秒钟把真正会导致线上闪退、资金安全事故、PR 被打回的严重问题提前揪出来。**

支持 **Antigravity / Codex / Claude Code**，不污染目标项目文件，不劫持 `git commit` / `git push`，不拿格式和变量命名之类的废话烦你。

> **推荐搭配（写前预防 + 提交前拦截）**：配合 [**`flutter-coding-kit`**](https://github.com/Solincc/flutter-coding-kit)（`flutter-safe-coding`）从源头写对代码，再用本工具在提交前守门。两者通过「上下文分层 + 按需加载」协同工作，详情见 [多 Agent 上下文卫生与 Skill 分层指南](https://github.com/Solincc/flutter-coding-kit/blob/main/docs/ai-context-hygiene-and-skills.md)。

---

## 为什么用它？（融合四大一线架构的 4 阶段混合审查）

参考 **Alibaba `open-code-review`（确定性分包 + 100% 文件覆盖）**、**OpenAI Codex（`rubric.md` 作者必修判定与触发场景实证）**、**Anthropic `code-review`（独立核验 + ≥80% 置信度过滤）** 与 **CodeRabbit v2（`Investigate` 跨文件调用链调查 + `Reconcile` 全局去重）**，构建 4 阶段混合流水线：

1. **第一道：1 秒脚本自动扫 + 智能分包（确定性工程，不花钱、不漏文件）**  
   本地脚本秒级拦截 **22 类**可机械判定的硬伤（含目标分支 `git merge-tree` 冲突预检、`PopScope` 返回绕过、金额格式化器盲删分隔符、明文存凭证、沙箱忘关、`await` 后漏生命周期守卫、空 `catch` 吞错、跨平台原生风险、内存泄漏等），并按模块生成 `reviewBundles` 清单，杜绝大 PR 漏审。
2. **第二道：AI 分包对抗式推演 + 独立核验（只报可复现真问题）**  
   AI 按 `reviewBundles` 逐包审满 **100% 覆盖率**，按需加载 `references/adversarial_probes.md` 主动做对抗场景推演（兄弟路径一致性、支付/写操作超时幂等、Widget 树切换卸载播放器、A→B→A 撤回与换号残影、Android 音频焦点与 320px/200% 字号），所有候选结论须经全文与全 PR 复核（置信度 ≥ 80%）后才输出。**没真问题直接放行，绝不凑 P2 废话。**

---

## 30 秒上手

> **前提**：本机已安装 Node.js `>= 22` 和 Git `>= 2.38`（零第三方 npm 依赖；旧版 Git `< 2.38` 会自动降级兼容合并冲突预检）。

### 第 1 步：下载并安装

**macOS / Linux：**
```bash
git clone https://github.com/Solincc/flutter-review-kit.git ~/flutter-review-kit
~/flutter-review-kit/install.sh
```

**Windows (PowerShell)：**
```powershell
git clone https://github.com/Solincc/flutter-review-kit.git $HOME\flutter-review-kit
cd $HOME\flutter-review-kit
.\install.ps1
```

> 安装过程**不会修改你的任何业务项目**，只是把工具链接到本机 AI 助手（Antigravity / Codex / Claude Code）和终端命令 `flr-review`。

### 第 2 步：随时开审（6 个极简场景，无需记复杂参数）

- **方式 A（推荐）：在 AI 助手里跑完整两道检查**（新开干净对话效果最好，**内置 `flr` 短别名 Skill，无需手敲长名字**）：
  - **Antigravity**：敲 `/fl` 回车选 **`/flr`**（或 `/flutter-pre-commit-review`），也可直接说「做一下提交前审查」（安装后新开会话生效）
  - **Claude Code**：敲 `/fl` 回车选 **`/flr`**（或 `/flutter-review`），后面可直接跟参数（如 `/flr --base origin/main`、`/flr a1b2c3d`）
  - **Codex 桌面端 / CLI**：敲 `$fl` 回车选 **`$flr`**（或 `$flutter-pre-commit-review`，**桌面端首次安装后请 `Cmd+Q` 完全重启以刷新技能列表**）
  - 常用一句话示例：
    - 默认直接审当前分支（自动识别所基于的分支如 `dev/2.0.0` / `origin/main`，一并审所有已提交未 PR + 未提交改动）：`/flr`（或 `$flutter-pre-commit-review`）
    - 只审未提交改动 / 暂存区：`/flr --uncommitted` 或 `/flr --staged`
    - 手动指定基线分支：`/flr --base origin/main`
    - 审某个已合并的 PR 或提交：`/flr a1b2c3d`
    - 审某个指定模块或文件：`/flr lib/features/live`
    - 审整个项目的全部代码：`/flr lib`（全量体检建议先跑脚本定位模块再分块深审）
- **方式 B：在终端 1 秒快速体检**（只跑第一道确定性脚本）：
  ```bash
  flr-review                    # 1. 默认：自动识别当前分支基线（如 dev/2.0.0 / main），审全部已提交未 PR + 未提交改动
  flr-review --uncommitted      # 2. 仅工作区：只扫描相对 HEAD 的未提交改动（含新建文件）
  flr-review --staged           # 3. 暂存区：只扫描已经 git add 的改动
  flr-review --base origin/main # 4. 指定基线：手动指定对比基线分支（也可用 git config flr.baseBranch 固定）
  flr-review a1b2c3d            # 5. 查历史：自动识别普通提交或合并 PR，回放该次改动
  flr-review lib/features/live  # 6. 查模块：直接扫描指定目录或单个文件现状（flr-review lib 查全仓）
  ```

> 若终端提示找不到 `flr-review`，把 `export PATH="$HOME/.local/bin:$PATH"` 加到 `~/.zshrc` 或 `~/.bashrc` 即可。

### 第 3 步：更新与卸载

```bash
cd ~/flutter-review-kit && git pull && ./install.sh  # macOS / Linux 更新同步
~/flutter-review-kit/uninstall.sh                    # macOS / Linux 一键卸载
```
```powershell
cd $HOME\flutter-review-kit; git pull; .\install.ps1 # Windows 更新同步
.\uninstall.ps1                                      # Windows 一键卸载
```

---

## ⭐ 进阶：为私有项目挂载本机专属规则与脚本（零入库、强烈推荐）

不想修改公司/私有仓库（也不污染本开源工具），又想让 AI 记住你们项目的专属红线、并联动仓库自带脚本时，直接在本机新建以下两个文件（**不入 Git、不进 PR**）：

> **配置目录**：`~/.config/flr-projects/<主仓目录名>/`（支持用环境变量 `FLR_PROJECTS_DIR` 自定义根目录；**linked worktree 会自动解析主仓名**，无需为每个 worktree 重复配置）。

1. **`extra_rules.md`（AI 专属红线，建议 ≤ 30 行）**  
   每次跑 `flutter-pre-commit-review` 时自动优先加载，写你们项目的特有禁令（如 401 状态机、支付开关、UIKit 组件规范等）。
2. **`extra_checks.sh`（本机联动脚本）**  
   在默认 `branch`、未提交（`--uncommitted`）及暂存（`--staged`）模式有逻辑源码或 `.arb` 改动时自动由 `bash` 执行（非零退出即报 `P0 / FLR-ARCH-01`）；排查单个文件或历史提交时可显式加 `--with-repo-checks` 联动触发（注意：`--with-repo-checks` 始终校验**当前工作区磁盘现状**，不会检出或回放历史 commit 快照，在历史提交模式下仅用于辅助核对当前分支是否仍存在门禁报错）：
   ```bash
   #!/usr/bin/env bash
   set -euo pipefail
   cd "$(git rev-parse --show-toplevel)"
   # 示例：联动项目自带的快速门禁脚本
   dart scripts/check_harness_quality.dart --fast
   ```

---

## 完整能力清单（22 项自动规则 + 4 阶段对抗式 AI 深审）

所有发现只分两级：**🔴 `[P0]`（阻塞必须修复）** 和 **🟡 `[P1]`（明确行为缺陷与高危隐患，建议修复）**，严禁夹带 P2 风格挑刺。自动跳过 `*.g.dart`、`*.freezed.dart`、`*.gen.dart` 和 `third_party/**`。

### 一、脚本 1 秒自动拦截（6 大类 22 条）

| 类别 | ID | 级别 | 拦截内容（通俗解释） |
| :--- | :--- | :---: | :--- |
| **安全与合并门禁** | `FLR-SEC-01` | **P0** | 把 Token、密码、密钥存进明文 `SharedPreferences`（应走 `FlutterSecureStorage`） |
| | `FLR-SEC-02` | **P0** | 支付/三方 `sandbox = true` 硬编码且缺少 `kDebugMode` 守卫 |
| | `FLR-SEC-03` | **P0** | 生产代码里遗留默认开启的 `useMock = true` 或 `Mock*`/`Fake*` 实现 |
| | `FLR-SEC-04` | **P0** | 误提交 `.env.dev`/`.env.prod`、`.bak` 临时文件，或偷偷扩大质量白名单 |
| | `FLR-MERGE-01` | **P0** | 只读执行 `git merge-tree` 预检相对基线分支的合并冲突（如 `.arb` / 生成文件冲突） |
| **异步与路由** | `FLR-ASYNC-01` | **P0** | 在 `Widget.build()` 顶层直接调接口或 `ref.invalidate`/`refresh`（死循环风险） |
| | `FLR-ASYNC-02` | **P0** | 在 `initState`/`dispose` 或按钮回调里误用 `ref.watch()` |
| | `FLR-ASYNC-03` | **P1** | `async` 方法 `await` 后直接访问 `ref`/`state`/`Navigator`（引导先查生命周期根因） |
| | `FLR-ASYNC-04` | **P1** | `async` 方法 `await` 后直接跳路由且无防重状态（弱网连点重复入栈） |
| | `FLR-ASYNC-05` | **P1** | 单个初始化方法内一口气并发/连续发起 `≥ 5` 个接口（请求风暴预警） |
| | `FLR-NAV-02` | **P1** | 同文件存在 `PopScope(canPop: ...)` 却直接调用 `Navigator.pop()` 绕过返回拦截 |
| | `FLR-INPUT-01` | **P1** | `TextInputFormatter` / `FilteringTextInputFormatter.deny` 盲删逗号/空格/换行符导致粘贴金额被篡改拼接 |
| **架构与测试** | `FLR-ARCH-01` | **P0** | 联动执行本机项目外挂门禁脚本 `~/.config/flr-projects/<主仓目录名>/extra_checks.sh`（非零退出即阻断） |
| | `FLR-ARCH-02` | **P1** | Presentation / Domain 层直接透传 `Map<String, dynamic>` / `Object?` |
| | `FLR-ARCH-03` | **P1** | 对 `Map/JSON` 字段直接写 `['x'] as int` / `as double` 强转（线上易崩溃） |
| | `FLR-ARCH-04` | **P1** | 修改核心逻辑 `≥ 15` 行却 `0` 测试变更，或单次非生成业务改动（不含 `test/`）超 `800` 行（可用 `FLR_MAX_DIFF_LINES` 调整，路径扫描模式不误报） |
| **跨平台与原生** | `FLR-PLAT-01` | **P0/P1** | `AndroidManifest.xml` 明文流量/缺 `exported`、`Info.plist` 禁用 ATS、Web 项目裸导 `dart:io` 或未守卫 `kIsWeb` 调 `Platform.is*` |
| | `FLR-PLAT-02` | **P0** | Presentation UI 层直接构造/调用 `MethodChannel`/`EventChannel`（绕过防腐层） |
| **防补丁与内存** | `FLR-PATCH-01` | **P1** | 在 `build()` 内新建控制器，或 `Timer`/`Stream`/Observer/Controller 缺配对释放 |
| | `FLR-PATCH-02` | **P1** | 空 `catch` 吞异常，或只写一句 `debugPrint`/`Log.d` 敷衍过检查 |
| | `FLR-PATCH-03` | **P1** | `Future.delayed` 延时补丁、空 `setState(() {})`、`print()`、`findChildIndexCallback`、无理由 `ignore` |
| | `FLR-PATCH-04` | **P1** | 在超 `800` 行的巨型状态文件里继续叠加 `epoch`/`flag`/`mounted` 补丁 |

### 二、AI 4 阶段对抗式深审（`SKILL.md` + 按需 `references/adversarial_probes.md`）

1. **兄弟路径一致性与调用方影响**：修了一条入口（如空态重试/单频道/单回调）后，反向核查所有同级入口与被删改接口的调用方。
2. **支付、金额与写操作幂等**：提交超时服务端已受理防重、待确认单跨页/重启持久化、原生未知/漏回包查单、金额格式化器粘贴边界与整数溢出。
3. **路由周期、`PopScope` 与嵌套 Navigator**：自定义顶栏/共享 PageShell 绕过 `PopScope`、退场动画期间 `mounted == true` 误弹父页、`isCurrent` vs `isActive`、嵌套 `RouteObserver` 监听错层。
4. **状态撤回、缓存键与广播放大**：A→B→A 切源撤回竞态、换号/登出草稿与权限数据源清理、刷新空字段删旧缓存、`items=[] && hasMore=true`、可见性埋点、全局监听列表 N+1 放大。
5. **媒体、表面池与 OS 音频焦点**：无接收方退出停流与释放租约、门禁拒绝撤销交接、释放前二次校验租约、`stop()` 超时保护、Android 临时/永久失焦状态机与优先级抢占。
6. **Widget 树稳定性、手势与极端布局**：条件切换外层组件类型卸载原生播放器/卡死共享控制器、`FittedBox` 缩窄与手势冲突、后台回前台绕过弹窗锁、Android 16 大屏方向与系统栏、`320×568` + `200%` 字号裁切与读屏语义。

---

### 为什么 AI 审查不做成每次 `git commit` 自动强拦截？

1. **零侵入**：不改动团队 `.husky` / `.git/hooks`，避免与仓库原有钩子冲突。
2. **不卡 WIP 提交**：第一道 `flr-review` 脚本只需 1 秒（可按需挂本地 hook）；第二道 AI 深度审查耗时十数秒，保留给正式提交/PR 前按需触发更顺滑。
3. **干净上下文（Isolate Reviewers）**：在刚写完代码的长会话里“顺手自审”容易出现确认偏误，准备提交时新开对话跑 `/flutter-review` 效果最好。

---

## 目录说明

```text
flutter-review-kit/
├── install.sh / install.ps1 / uninstall.sh    # 一键安装、Windows 支持、随时卸载
├── pack.sh                                    # 离线环境一键打包（< 20 KB）
└── skills/
    ├── flr/SKILL.md                           # 3 字母短别名 Skill（/flr、$flr）
    └── flutter-pre-commit-review/
        ├── SKILL.md                           # 4 阶段混合审查总控说明书（~55 行）
        ├── references/
        │   └── adversarial_probes.md          # 按需加载的 6 大类对抗式推演手册
        └── scripts/
            ├── pre_commit_guard.mjs           # 第一道：确定性扫描 + 智能分包 + 冲突预检
            └── pre_commit_guard.test.mjs      # 脚本自带的单元测试（node --test）
```

---

## 参考与延伸阅读

本工具的设计理念与防补丁机制参考了以下公开一手资料：

- **Lauren Tan (`@poteto`)** — [X 原帖：Unstructured text is a liability](https://x.com/poteto/status/2128593148456898836) & [审计与剪枝实操 Prompt](https://x.com/poteto/status/2128595523787431957) & [AI Engineer 演讲：All Code Is Slop (Except Mine)](https://ai.engineer/code/2026/talks/lauren-tan)
- **Paul Kuo（郭曜郎）** — [3,000 PRs a Month, But First: Lauren Tan on Turning Agent Mistakes into Checks](https://paulkuo.tw/en/articles/agent-mistakes-into-checks/)（信任倒金字塔与防补丁实践）
- **隅田敦（Nowcast CTO）** — [コーディングエージェントのハーネスは自作せよ（このように）](https://zenn.dev/finatext/articles/5f8e8dc8a4bc41)（极简通用 Harness 与剥离业务仓库原则）
- **Alibaba OpenCodeReview** — [alibaba/open-code-review](https://github.com/alibaba/open-code-review)（确定性工程 × Agent 混合架构、智能文件分包、强制 100% 覆盖率统计与 AACR-Bench 评测理念）
- **Anthropic Claude Code** — [anthropics/claude-plugins-official `code-review`](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/code-review/commands/code-review.md) & [How the Claude Code team does code review](https://claude.dev/blog/solving-code-review-at-anthropic/)（独立核验阶段、≥80% 置信度过滤与 Fresh Context）
- **OpenAI Codex** — [openai/codex `review/rubric.md`](https://github.com/openai/codex/blob/main/codex-rs/prompts/templates/review/rubric.md) & [Codex Code Review Guide](https://developers.openai.com/codex/guides/code-review)（作者必修判定准则、显式触发场景实证与 Strict Diff Scope）
- **CodeRabbit v2 Harness** — [CodeRabbit v2 Review Architecture](https://www.coderabbit.ai/)（`Investigate` 跨文件调用链探索与 `Reconcile` 全 PR 对账去噪）
- **Google Gemini Code Assist** — [Customize Gemini Code Assist with a style guide](https://developers.google.com/gemini-code-assist/docs/review-github-code)（高阈值过滤与忽略生成产物）
- **Google Engineering Practices** — [What to look for in a code review](https://github.com/google/eng-practices/blob/master/review/reviewer/looking-for.md)
- **Riverpod Official Docs** — [What's new in Riverpod 3.0](https://riverpod.dev/docs/whats_new) & [Migrating from 2.0 to 3.0](https://riverpod.dev/docs/3.0_migration)
