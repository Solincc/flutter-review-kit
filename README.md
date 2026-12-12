# Flutter Pre-Commit Review Kit

**在 `git commit` 之前，花几秒钟把真正会导致线上闪退、资金安全事故、PR 被打回的严重问题提前揪出来。**

支持 **Antigravity / Codex / Claude Code**，不污染目标项目文件，不劫持 `git commit` / `git push`，不拿格式和变量命名之类的废话烦你。

---

## 为什么用它？

很多代码审查工具要么**太吵**（明明没大毛病，非要挑刺说变量名不好看），要么**太慢**（把几万行生成代码全扫一遍）。这个工具箱把审查拆成两步：

1. **第一道：1 秒脚本自动扫（不花钱、不看走眼）**  
   先用本地脚本把能 100% 确定出错的硬伤直接拦下来（如密码存明文、沙箱忘关、`await` 后漏 `mounted` 导致闪退、空 `catch` 吞掉报错、漏写回归测试等）。
2. **第二道：AI 深度查逻辑（只看真正危险的地方）**  
   脚本扫完后，再让 AI 只盯着脚本查不出来的并发竞态、Riverpod 3.x 生命周期、音视频资源释放、支付状态机等深层逻辑。**没大问题直接放行，绝不硬凑挑刺。**

---

## 30 秒上手

> **前提**：本机已安装 Node.js `>= 22` 和 Git `>= 2.30`（不需要 `npm install` 任何依赖）。

### 第 1 步：下载并安装

**macOS / Linux：**
```bash
git clone https://github.com/Solin-lucky/flutter-review-kit.git ~/flutter-review-kit
~/flutter-review-kit/install.sh
```

**Windows (PowerShell)：**
```powershell
git clone https://github.com/Solin-lucky/flutter-review-kit.git $HOME\flutter-review-kit
cd $HOME\flutter-review-kit
.\install.ps1
```

> 安装过程**不会修改你的任何业务项目**，只是把工具链接到你本机的 AI 助手（Antigravity / Codex / Claude Code）和终端命令 `flr-review`。

### 第 2 步：提交代码前跑一下

每次写完功能、准备 `git commit` 之前，按自己习惯任选一种方式：

- **方式 A（推荐）：在 AI 助手里跑完整两道检查**  
  新开一个干净对话（用不同模型交叉检查效果更好）：
  - **Claude Code**：输入 `/flutter-review`
  - **Codex / Antigravity**：输入 `执行 flutter-pre-commit-review`
- **方式 B：在终端 1 秒快速体检**（只跑第一道脚本）
  ```bash
  flr-review            # 扫描当前所有未提交的改动（包括新建文件）
  flr-review --staged   # 只扫描已经 git add 的改动
  flr-review --base origin/main  # 提 PR 前也可以扫整条分支
  ```

> 如果终端提示找不到 `flr-review`，把 `export PATH="$HOME/.local/bin:$PATH"` 加到你的 `~/.zshrc` 或 `~/.bashrc` 里即可。

### 第 3 步：更新与卸载

```bash
# 拉取最新规则（多台电脑同步只需 git pull，无需重装）
cd ~/flutter-review-kit && git pull

# 随时一键卸载
~/flutter-review-kit/uninstall.sh
```

---

## 它到底能帮你拦住什么坑？（完整能力清单）

所有发现只分两级：**`[P0]`（必须修，会出事故）** 和 **`[P1]`（重要隐患，建议提交前修）**。自动跳过 `*.g.dart`、`*.freezed.dart`、`*.gen.dart` 和 `third_party/**`。

### 一、脚本 1 秒自动拦截的 22 类硬伤

| 级别 | 检查项 | 通俗解释 |
| :---: | :--- | :--- |
| **P0** | `build()` 里调接口 / 无限刷新 | 在 `Widget.build()` 顶层直接调接口或 `ref.invalidate`/`refresh`，防止重复调用或死循环 |
| **P0** | 敏感凭证存明文 | 把 Token、密码、密钥存进 `SharedPreferences`，提醒改用 `FlutterSecureStorage` |
| **P0** | 沙箱开关忘关 | 支付/三方 `sandbox = true` 缺少 `kDebugMode` 等守卫，防止发到正式包 |
| **P0** | 生产残留假数据 | 正式代码里遗留默认开启的 `useMock = true` 或 `Mock*` 实现 |
| **P0** | 生命周期里用 `ref.watch` | 在 `initState` / `dispose` / 按钮点击回调里误用 `ref.watch()` |
| **P0** | 偷偷扩大白名单 | 向质量白名单或基线文件新增豁免条目 |
| **P0** | 误提交临时/环境文件 | 误提交 `.env.dev`/`.env.prod`、`.bak`/`.orig` 备份文件或评审草稿 |
| **P0** | 列表项逐条发请求 | 兼容检查项目内置的组件 N+1 远端读取门禁（若仓库存在对应脚本） |
| **P1** | 弱网连点重复跳路由 | `async` 方法 `await` 后直接 `context.push`/`go`/`Navigator.push` 且无防重锁，弱网连点会连续入栈多个页面 |
| **P1** | 内存泄漏（未释放资源） | 新增 `Timer`、`StreamSubscription`/`.listen()`、`addObserver` 或控制器，但同文件未见配对 `cancel`/`dispose`/`removeObserver` |
| **P1** | 进页/进房请求风暴 | 单个初始化方法内一口气并发/连续发 ≥ 5 个接口，提醒合并聚合接口或分级延迟加载 |
| **P1** | JSON 数值强转崩溃风险 | 对 `Map/JSON` 字段直接写 `['x'] as int` / `as double`，后端返回字符串或 `null` 时线上直接崩溃 |
| **P1** | 空 `setState(() {})` 强刷 | 写空 `setState(() {})` 靠外部可变字段硬刷整棵子树，掩盖状态流转问题 |
| **P1** | 假修复 / 巨型文件叠补丁 | 在 `catch` 里只补一句 `debugPrint`/`Log.d` 糊弄、用 `Future.delayed()` 掩盖时序，或在 > 800 行的巨型文件里继续叠加 `epoch`/`flag`/`mounted` 补丁 |
| **P1** | `await` 后直接改状态 | `async` 方法在 `await` 后直接用 `ref` / `state` / `Navigator`，缺少 `ref.mounted` / `context.mounted` 判断（Riverpod 3.x 会直接抛异常） |
| **P1** | `build()` 里新建控制器 | 在 `Widget.build()` 里直接创建 `TextEditingController` / `ScrollController` / `FocusNode`，导致每次重绘都内存泄漏 |
| **P1** | 空 `catch` 吞报错 | 写了空的 `catch {}`，线上报错悄无声息变白屏 |
| **P1** | 业务/UI 层直传裸 Map | 在 Presentation 或 Domain 层使用 `Map<String, dynamic>` / `Object?`，没在 Data 层转成强类型对象 |
| **P1** | 瀑布流空断言崩溃风险 | 新增 `findChildIndexCallback` 回调时提前发出崩溃预警 |
| **P1** | 无理由屏蔽警告 | 新增 `// ignore:` 却不写任何原因说明 |
| **P1** | 正式代码留 `print()` | 生产路径里残留原生 `print()` 调试输出 |
| **P1** | 改核心逻辑却没测试 / 提交过大 | 修改核心控制器/支付/鉴权/直播逻辑超过 15 行却 0 测试变更；或单次非生成改动超过 800 行建议拆分 |

### 二、AI 深度审查覆盖的 7 类高危逻辑

1. **请求时机与连点竞态**：没等登录态/前置配置就绪或 Tab 不可见就提前发请求；请求结果反过来触发自身重建形成循环；先发慢请求晚回来覆盖最新数据；点失败回滚误把新元数据盖回旧值。
2. **Riverpod 3.x 隐蔽坑**：`autoDispose` 在异步提交中途被销毁导致丢回包；非幂等接口撞上 Riverpod 3.x 默认最多 10 次的自动重试；离屏暂停导致后台状态停更；断网误把现有页面清空成白屏。
3. **音视频与直播资源打架**：退出旧页面时误把新页面刚接管的播放器/小窗停掉；切页面后后台预加载又把声音拉起来；相机、特效、PlatformView 没成对释放。
4. **支付、登录与安全底线**：还没等服务端确认就本地先加余额/标成功；跳去微信/支付宝支付没给回调返回 App 时按钮永远卡在“支付中”；Token 过期刷新死循环或并发雪崩。
5. **过度防御、空值误判与 `unawaited` 隐患**：到处写无意义的 `try/catch` 吞异常或冗余判空；`unawaited(...)` 丢出异步任务不管成败；把后端缺失的金额/佣金用 `?? 0` 掩盖成 `0`；`dynamic` 逃逸；改了本地数据库表结构却忘了升级版本号和迁移脚本。
6. **界面交互与无障碍**：没关掉系统默认水波纹/双下划线；弹窗打开时读屏软件还能点到底层内容；写死文字高度导致系统调大字体时文字被裁断。
7. **拒绝“只打补丁不治本”（防 AI 刷指标式假修复） & “假测试”**：是不是为了消除审查提示而机械套一层 `if (!mounted)`、`try/catch`、`?? ''`、`Log.d` 或 `Future.delayed`，却不去查上游触发时机、生命周期或状态机根因？把修 Bug 的 `if` 删掉后，刚写的测试会不会真挂？有没有测乱序场景？

---

## 目录说明

```text
flutter-review-kit/
├── install.sh / install.ps1 / uninstall.sh    # 一键安装、Windows 支持、随时卸载
├── pack.sh                                    # 离线环境一键打包（< 20 KB）
└── skills/flutter-pre-commit-review/
    ├── SKILL.md                               # 给 AI 看的极简审查说明书（仅 79 行）
    └── scripts/
        ├── pre_commit_guard.mjs               # 第一道：1 秒确定性扫描脚本（零依赖）
        └── pre_commit_guard.test.mjs          # 脚本自带的单元测试（node --test）
```

<details>
<summary>设计参考（为什么这么做）</summary>

本工具结合了多家一线工程团队的公开实践，并针对 Flutter 做了收敛：
- **@poteto（"Unstructured text is a liability"）**：能用脚本/Lint/测试检查的规则全部写成可执行代码，把给 AI 看的文档压缩到 79 行，防止长篇大论稀释模型注意力。
- **OpenAI Codex Review**：只报 `[P0]` / `[P1]` 高价值问题，严守 Diff 范围，没问题就直说 `No P0/P1 findings — ready to git commit.`。
- **Anthropic Engineering**：把审查前移到 `git commit` 之前，推荐在干净上下文或跨模型环境下核验完整调用链后报告。
- **Google Gemini Code Assist**：不教 AI 默认语法常识，自动跳过生成文件，专注仓库真正独有的架构与业务边界。

</details>
