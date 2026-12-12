# Flutter Pre-Commit Review Kit

一套**开箱即用、跨 Agent、提交前运行指令驱动**的 Flutter / Dart（Riverpod 3.x + Clean Architecture）代码审查工具包。

> **核心理念**：不劫持 `git push`，不在仓库里堆砌几百行无人读的 Markdown 教条——**在每次 `git commit` 之前主动运行一条审查指令**，先用确定性代码把所有可机械判定的 `[P0]`/`[P1]` 高危问题秒级扫出，再让干净上下文的 Agent 只审查“代码拦不住的 7 类高危语义判断”。

---

## 设计依据（融合主流 AI Code Review 一手实践）

本套件吸收并融合了以下 4 套业界验证的工程原则：

| 来源 | 吸收的核心原则 | 在本套件中的具体落地 |
| :--- | :--- | :--- |
| **@poteto（Lauren Tan）**<br>*"Unstructured text is a liability"* | 审计所有给 Agent 看的非结构化文本：① 重复代码/类型的直接删；② 可机械判定的全部转成**可执行脚本/Lint/测试并删掉散文**；③ 仅保留极简且经得起检验的不可化约判断；反复出现的缺陷转成脚本或测试，而非追加新散文 | 删除冗余长文档；将 14 条可机械校验的高危规则全部下沉到 `pre_commit_guard.mjs`；`SKILL.md` 压缩到 **79 行**，零废话 |
| **OpenAI Codex Review**<br>(`codex-rs/core/review_prompt.md` & `AGENTS.md`) | ① 严格 **`[P0]` / `[P1]`** 严重度门槛，过滤低噪建议；② **Strict Diff Scope**（仅审本次改动，不借机翻存量旧账）；③ **No Findings 原则**（无 `[P0]`/`[P1]` 直接报无问题，不硬凑挑刺）；④ 聚焦仓库里“模型无法从代码猜出的约束” | 输出只报 `[P0]` / `[P1]`；Diff-Hunk 精确过滤；无高危问题直接输出 `No P0/P1 findings — ready to git commit.` |
| **Anthropic Engineering**<br>《How the Claude Code team does code review》 | ① **提交前持续验证**，先跑确定性检查再由 **Fresh Context / 跨模型** 审 Diff；② 报告前必须读完整文件与调用链核验真伪，剔除误报；③ 按**缺陷类别**横扫并设收敛上限（≤ 3 轮） | 提交前先跑确定性脚本再做跨 Agent 语义审查；强制按类汇总、禁止凭 Diff 片段猜测 |
| **Google Gemini Code Assist**<br>(`styleguide.md` & `config.yaml`) | ① 扩展而非复述模型默认常识（不写“注意代码整洁”）；② **高阈值过滤**（`HIGH` / P0+P1）；③ 明确 `ignore_patterns` 跳过自动生成产物 | 自动跳过 `*.g.dart` / `*.freezed.dart` / `*.gen.dart` / `third_party/**`；所有规则均为可验证的二元触发条件 |

---

## 目录结构

```text
flutter-review-kit/
├── install.sh                                  # macOS / Linux 一键安装（三端 Skill 软链 + flr-review 指令）
├── install.ps1                                 # Windows PowerShell 一键安装
├── uninstall.sh                                # 一键卸载清理
├── pack.sh                                     # < 20 KB 离线同步打包兜底
└── skills/
    └── flutter-pre-commit-review/
        ├── SKILL.md                            # 极简跨 Agent Skill（79 行，Antigravity / Codex / Claude Code 通用）
        └── scripts/
            ├── pre_commit_guard.mjs            # Layer 1：14 条确定性 P0/P1 规则（Node 22 零依赖，秒级）
            └── pre_commit_guard.test.mjs       # 原生 node --test 单元测试套件
```

---

## 快速开始

> **环境要求**：Node.js `>= 22`、Git `>= 2.30`（零第三方 npm 依赖）。

### 1. 克隆仓库到本地

```bash
git clone https://github.com/Solin-lucky/flutter-review-kit.git ~/flutter-review-kit
cd ~/flutter-review-kit
```

### 2. 一键安装（零仓库侵入，不修改任何目标项目文件）

**macOS / Linux：**
```bash
./install.sh
```

**Windows (PowerShell)：**
```powershell
.\install.ps1
```

安装完成后，你的本机将同时获得：
- **三端 Agent 共享同一份 Skill 软链接**：
  - **Antigravity**：`~/.agents/skills/flutter-pre-commit-review`
  - **Codex**：`~/.codex/skills/flutter-pre-commit-review`
  - **Claude Code**：`~/.claude/skills/flutter-pre-commit-review` + `/flutter-review` 斜杠命令
- **终端快捷指令 `flr-review`**（位于 `~/.local/bin/flr-review`，若终端提示找不到，将 `export PATH="$HOME/.local/bin:$PATH"` 加入 `~/.zshrc` / `~/.bashrc` 即可）。

### 3. 日常更新与多设备同步

由于三端均通过软链接指向本目录，后续更新规则或同步多台电脑只需拉取最新代码，**即刻生效、无需重装**：

```bash
cd ~/flutter-review-kit
git pull
```

> 若目标环境无法访问 GitHub，可在已联网机器执行 `./pack.sh` 生成 < 20 KB 的离线压缩包，拷贝解压后运行 `./install.sh` 即可。

---

## 提交前日常用法（替代 Push 前拦截）

### 方式 A：在 Agent 中运行提交前审查（推荐，交叉模型效果最好）
写完代码、准备 `git commit` 前，**新开一个干净会话**（例如 Codex 写完，切到 Claude Code 或 Antigravity）：
- Claude Code 输入：`/flutter-review`
- Codex / Antigravity 输入：`执行 flutter-pre-commit-review`（可附加“只审暂存区”或“对比 origin/develop”）

Agent 会自动执行：
1. 先跑 `pre_commit_guard.mjs --json` 扫完全部 14 条确定性 `[P0]`/`[P1]` 规则 + 自动发现本仓 `AGENTS.md` / `openspec/specs/*` + 串联仓库既有脚本；
2. 仅针对命中的变更域，做 7 类不可化约的高危语义审查；
3. 按 `[P0]`/`[P1]` 给出 `file:line` 证据与最小修复方案；修完复跑归零后即可放心 `git commit`。

### 方式 B：终端一键运行确定性预检（1~2 秒）
```bash
# 默认扫描提交前所有未提交改动（staged + unstaged + untracked）
flr-review

# 仅扫描已 git add 的暂存区
flr-review --staged

# 提 PR 前也可以扫整条分支相对基线的改动
flr-review --base origin/main
```

### 可选：测试与卸载
```bash
# 运行套件自身单元测试
node --test ~/flutter-review-kit/skills/flutter-pre-commit-review/scripts/pre_commit_guard.test.mjs

# 随时一键卸载
~/flutter-review-kit/uninstall.sh
```
