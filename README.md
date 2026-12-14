# Flutter Pre-Commit Review Kit

**在 `git commit` 之前，花几秒钟把真正会导致线上闪退、资金安全事故、PR 被打回的严重问题提前揪出来。**

支持 **Antigravity / Codex / Claude Code**，不污染目标项目文件，不劫持 `git commit` / `git push`，不拿格式和变量命名之类的废话烦你。

> **推荐搭配（写前预防 + 提交前拦截）**：配合 [**`flutter-coding-kit`**](https://github.com/Solincc/flutter-coding-kit)（`flutter-safe-coding`）从源头写对代码，再用本工具在提交前守门。两者通过「上下文分层 + 按需加载」协同工作，详情见 [多 Agent 上下文卫生与 Skill 分层指南](https://github.com/Solincc/flutter-coding-kit/blob/main/docs/ai-context-hygiene-and-skills.md)。

---

## 为什么用它？

1. **第一道：1 秒脚本自动扫（不花钱、不看走眼）**  
   本地脚本秒级拦截 **19 类**可机械判定的硬伤（明文存凭证、沙箱忘关、`await` 后漏 `mounted`、空 `catch` 吞错、跨平台原生风险、内存泄漏等），同文件同类问题自动折叠，不刷屏。
2. **第二道：AI 深度查逻辑（只看真正危险的地方）**  
   脚本扫完后，AI 只盯着脚本查不出来的并发竞态、Riverpod 3.x 生命周期、音视频资源释放、支付状态机、假修复与假测试。**没大问题直接放行，绝不硬凑挑刺。**

---

## 30 秒上手

> **前提**：本机已安装 Node.js `>= 22` 和 Git `>= 2.30`（零第三方 npm 依赖）。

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
cd ~/flutter-review-kit && git pull && ./install.sh  # 更新后重跑安装脚本同步最新文件
~/flutter-review-kit/uninstall.sh                    # 随时一键卸载
```

---

## ⭐ 进阶：为私有项目挂载本机专属规则与脚本（零入库、强烈推荐）

不想修改公司/私有仓库（也不污染本开源工具），又想让 AI 记住你们项目的专属红线、并联动仓库自带脚本时，直接在本机新建以下两个文件（**不入 Git、不进 PR**）：

> **配置目录**：`~/.config/flr-projects/<主仓目录名>/`（支持用环境变量 `FLR_PROJECTS_DIR` 自定义根目录；**linked worktree 会自动解析主仓名**，无需为每个 worktree 重复配置）。

1. **`extra_rules.md`（AI 专属红线，建议 ≤ 30 行）**  
   每次跑 `flutter-pre-commit-review` 时自动优先加载，写你们项目的特有禁令（如 401 状态机、支付开关、UIKit 组件规范等）。
2. **`extra_checks.sh`（本机联动脚本）**  
   在未提交/暂存模式有逻辑源码或 `.arb` 改动时自动由 `bash` 执行（非零退出即报 `P0 / FLR-ARCH-01`）；排查单个文件或历史提交时可显式加 `--with-repo-checks` 联动触发（注意：`--with-repo-checks` 始终校验**当前工作区磁盘现状**，不会检出或回放历史 commit 快照，在历史提交模式下仅用于辅助核对当前分支是否仍存在门禁报错）：
   ```bash
   #!/usr/bin/env bash
   set -euo pipefail
   cd "$(git rev-parse --show-toplevel)"
   # 示例：联动项目自带的快速门禁脚本
   dart scripts/check_harness_quality.dart --fast
   ```

---

## 完整能力清单（5 大类 19 项自动规则 + 8 类 AI 深审）

所有发现只分两级：**`[P0]`（必须修，会出事故）** 和 **`[P1]`（重要隐患）**。自动跳过 `*.g.dart`、`*.freezed.dart`、`*.gen.dart` 和 `third_party/**`。

### 一、脚本 1 秒自动拦截（5 大类 19 条）

| 类别 | ID | 级别 | 拦截内容（通俗解释） |
| :--- | :--- | :---: | :--- |
| **安全与门禁** | `FLR-SEC-01` | **P0** | 把 Token、密码、密钥存进明文 `SharedPreferences`（应走 `FlutterSecureStorage`） |
| | `FLR-SEC-02` | **P0** | 支付/三方 `sandbox = true` 硬编码且缺少 `kDebugMode` 守卫 |
| | `FLR-SEC-03` | **P0** | 生产代码里遗留默认开启的 `useMock = true` 或 `Mock*`/`Fake*` 实现 |
| | `FLR-SEC-04` | **P0** | 误提交 `.env.dev`/`.env.prod`、`.bak` 临时文件，或偷偷扩大质量白名单 |
| **异步与周期** | `FLR-ASYNC-01` | **P0** | 在 `Widget.build()` 顶层直接调接口或 `ref.invalidate`/`refresh`（死循环风险） |
| | `FLR-ASYNC-02` | **P0** | 在 `initState`/`dispose` 或按钮回调里误用 `ref.watch()` |
| | `FLR-ASYNC-03` | **P1** | `async` 方法 `await` 后直接访问 `ref`/`state`/`Navigator`（引导先查生命周期根因） |
| | `FLR-ASYNC-04` | **P1** | `async` 方法 `await` 后直接跳路由且无防重状态（弱网连点重复入栈） |
| | `FLR-ASYNC-05` | **P1** | 单个初始化方法内一口气并发/连续发起 `≥ 5` 个接口（请求风暴预警） |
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

### 二、AI 深度审查（8 类高危语义）

1. **请求时机与连点竞态**：未等登录态/前置条件就绪或隐藏 Tab 提前发请求；`unawaited(...)` 异步失控；先发慢请求覆盖新数据；失败回滚伤及新元数据。
2. **Riverpod 3.x 隐蔽坑**：`autoDispose` 异步提交丢失回包；非幂等接口撞上默认 10 次重试；离屏暂停导致后台状态停更；断网清空整页。
3. **音视频与直播资源打架**：退场误停新页面已接管的播放器/小窗；后台预加载切页后拉起声音；PlatformView/相机/特效未成对释放。
4. **支付、登录与安全底线**：本地伪造成功或推算余额；外部支付无回调回前台卡死；Token 刷新并发雪崩或死循环。
5. **过度防御、空值与数据库**：`?? 0`/`?? ''` 掩盖后端空值；`dynamic` 逃逸；改表结构漏升级 `schemaVersion` 与迁移脚本。
6. **界面交互与无障碍**：未中和默认波纹/双下划线；弹窗打开时读屏穿透；写死文字高度导致大字号溢出。
7. **跨平台差异（Android / iOS / Web / Desktop）**：权限与隐私描述是否双端对齐、Android 返回键 vs iOS 右滑返回一致收口、刘海屏/手势导航条与软键盘遮挡、原生插件在不支持平台的降级策略。
8. **拒绝假修复 & 假测试**：禁止用机械防御掩盖上游根因；删掉修复条件后测试必须能挂；异步竞态须测乱序完成。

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
└── skills/flutter-pre-commit-review/
    ├── SKILL.md                               # 给 AI 看的极简审查说明书（仅 49 行）
    └── scripts/
        ├── pre_commit_guard.mjs               # 第一道：1 秒确定性扫描脚本（零依赖）
        └── pre_commit_guard.test.mjs          # 脚本自带的单元测试（node --test）
```

---

## 参考与延伸阅读

本工具的设计理念与防补丁机制参考了以下公开一手资料：

- **Lauren Tan (`@poteto`)** — [X 原帖：Unstructured text is a liability](https://x.com/poteto/status/2128593148456898836) & [审计与剪枝实操 Prompt](https://x.com/poteto/status/2128595523787431957) & [AI Engineer 演讲：All Code Is Slop (Except Mine)](https://ai.engineer/code/2026/talks/lauren-tan)
- **Paul Kuo（郭曜郎）** — [3,000 PRs a Month, But First: Lauren Tan on Turning Agent Mistakes into Checks](https://paulkuo.tw/en/articles/agent-mistakes-into-checks/)（信任倒金字塔与防补丁实践）
- **隅田敦（Nowcast CTO）** — [コーディングエージェントのハーネスは自作せよ（このように）](https://zenn.dev/finatext/articles/5f8e8dc8a4bc41)（极简通用 Harness 与剥离业务仓库原则）
- **Anthropic Engineering** — [How the Claude Code team does code review](https://claude.dev/blog/solving-code-review-at-anthropic/)（提交前持续验证、Fresh Context 与收敛机制）
- **OpenAI Codex** — [Codex Code Review Guide](https://developers.openai.com/codex/guides/code-review)（P0/P1 严重度口径、Strict Diff Scope 与 No Findings 原则）
- **Google Gemini Code Assist** — [Customize Gemini Code Assist with a style guide](https://developers.google.com/gemini-code-assist/docs/review-github-code)（高阈值过滤与忽略生成产物）
- **Google Engineering Practices** — [What to look for in a code review](https://github.com/google/eng-practices/blob/master/review/reviewer/looking-for.md)
- **Riverpod Official Docs** — [What's new in Riverpod 3.0](https://riverpod.dev/docs/whats_new) & [Migrating from 2.0 to 3.0](https://riverpod.dev/docs/3.0_migration)
