# CodingDance 本地学习站

## 打开

当前服务已经启动：

- 首页：<http://127.0.0.1:8788/>
- **艾宾浩斯复习**：<http://127.0.0.1:8788/review/>
- 题目示例：<http://127.0.0.1:8788/p/3/>

站点头部的「复习」可以直接进入复习看板，有到期题时还会显示到期数量。
首页「智能下一步」下面也有一张「艾宾浩斯记忆曲线」入口卡片。

## 日常使用

### Ctrl+S：本地保存 + GitHub 提交

在题目页进入练习区，选 C++ 等语言写代码，按 **Ctrl+S**：

1. 浏览器草稿立即保存到 localStorage；
2. 站点调用本机同步桥 `http://127.0.0.1:8791`；
3. 同步桥把代码写到：
   `C:\Users\Lenovo\Documents\deepseek-harness\default-workspace\lc-hot100-userdata\progress\solutions\<语言>\<题号>.<模式>.<后缀>`
4. 如果代码和上次不同，同步桥自动生成一个 Git commit 并 push 到 **[mrussss/lc-hot100](https://github.com/mrussss/lc-hot100)**；
5. 如果内容没变化，不会产生空 commit。

编辑器底部状态栏会显示「已存本地并提交 GitHub」「本地已是最新」「本地/GitHub 保存失败」等结果。如果同步桥暂时不可用，浏览器草稿仍然在。

本地仓库里已有的题解，可以在清掉浏览器数据后重新打开题目页时恢复。当前绑定的是公开仓库；如果不想公开，可以在 GitHub 把仓库改成 private，本地同步仍可用。

### 宽屏做题页

桌面宽度 ≥ 1200px 且练习区展开时，整行不再限制在 1744px，而是铺满视口并在两侧各保留 24px（和窄屏一致）。2560px 屏上整行从 1744px 增加到 2512px，题面与练习区一起变宽；顶栏、页脚、拖拽把手和关闭后的阅读布局都已对齐。拖拽练习区宽度、浏览器宽度记忆和收起态保持原逻辑。

### 艾宾浩斯复习

页面 `/review/`（中文）和 `/en/review/`（英文）提供：

- 每个题目的 `Ctrl+S` 题解与复习计划；
- 今日到期列表、已加入计划、已掌握统计、下次到期日期；
- 「开始今日复习」：先回忆 → 点「显示思路与答案」→ 四档自评；
- 可在任意题目页点「加入复习」；也可以在复习页的「添加题目到复习计划」搜索添加；
- 「我的复习计划」也改成首页同款三列卡片：支持搜索（按 `/` 聚焦），可按 **重要程度 / 难度 / 题型** 三类分组顺序切换，并可筛选「全部 / 今日到期 / 未到期」；这些控件在空状态也始终显示，搜索和三类分组同时作用于复习计划与下方待加入题目。每张卡都有「第 N 天 · 下次复习 日期」小字和「复习 / 提前复习」入口；无结果时可一键「清除搜索和筛选」，筛选期间不会挡住结果；
- 「添加题目」用首页同款三列卡片直接铺开（没有内部滚动框）；每张卡都显示「加入后：明天首复 → 3 → 7 → 15 → 30 天」的复习节奏，悬停只高亮当前卡片；
- 每次加入、评分、移出都会写入同一份 `progress/review.json`，并同步 GitHub。
- 没到期的题也点「提前复习」，不用等到明天才能试一次。
- 页面上方有真正的遗忘曲线示意图（1 / 3 / 7 / 15 / 30 天复习节点），并标注“节奏示意，不是个人记忆实测数据”。

复习阶梯是 **1 → 3 → 7 → 15 → 30 天**（从上次复习算起）：

| 自评 | 调度 |
|---|---|
| 完全不会 | 回到第 1 天档，1 天后再来 |
| 需要提示 | 降一档，1 天后再来 |
| 独立完成但不熟 | 不升档，当前间隔缩短到一半（至少 1 天） |
| 熟练独立完成 | 升一档；走完 30 天档后标记「已掌握」 |

加入计划时默认第 1 次复习在明天；只有到期（含逾期）的题会进入「今日到期」筛选。

### 本地化设置

- **白天 / 深色**：沿用站点的主题设置，写入浏览器 localStorage，刷新和重新打开页面都保持。
- **默认语言**：顶栏「常用语言」里把 C++ 设为默认后，会同时更新练习区编辑器的默认语言；已有页面立即切换，刷新后仍保持 C++。旧版本残留的 `language=python` 会在本机做一次迁移。
- **自动换行 / 完整提示 / 无提示**：都是本地设置，保存在浏览器里，不需要 AI。
- **AI 伴学**：本地版不接 AI 服务，相关入口已隐藏（`AI_COMPANION_ENABLED = false`）。
- **云端编译**：本地未部署云端运行器；C++ 编辑器会明确提示“本机版请使用已有的做题平台或本机编译器”，不再显示容易误导的 GitHub 登录提示。

### 数据在哪里

| 数据 | 位置 |
|---|---|
| 浏览器临时草稿、当前浏览器里的复习状态 | browser localStorage |
| 题解文件、复习计划（Git 数据仓） | `C:\Users\Lenovo\Documents\deepseek-harness\default-workspace\lc-hot100-userdata` |
| 个人数据远端 | <https://github.com/mrussss/lc-hot100> |
| 站点源码（本地修改版） | `C:\Users\Lenovo\Documents\deepseek-harness\default-workspace\coding-dance-local` |

按你的要求，`mrussss/lc-hot100` 现在同时包含这份**本地修改后的站点源码**和 `progress/` 个人学习数据。上游没有 LICENSE，后续公开分发前请确认授权。

## 下次启动

桌面已创建 **CodingDance 本地学习** 快捷方式；也可以双击本目录的 `start-codingdance.cmd`。它们会：

1. 如果站点已经在运行，打开浏览器；
2. 否则启动本地预览（`preview:local` 现在还会自动启动 8791 的本地同步桥），等 `http://127.0.0.1:8788/` 真正能访问后再打开浏览器；
3. 缺少依赖或没有构建时，会先安装和构建；
4. 保持窗口打开，按 `Ctrl+C` 可停止。

也可以手动在 PowerShell 中执行：

```powershell
cd "C:\Users\Lenovo\Documents\deepseek-harness\default-workspace\coding-dance-local\site"
npm.cmd run preview:local
```

> 这个环境里 PowerShell 可能拦截 `npm`（`npm.ps1` 执行策略）。请用 `npm.cmd`，或在命令提示符（cmd）里运行。

本地同步桥也可以单独启动：

```powershell
cd "C:\Users\Lenovo\Documents\deepseek-harness\default-workspace\coding-dance-local"
node local-bridge/server.mjs
```

它只监听 `127.0.0.1:8791`，使用当前 Windows 用户已登录的 GitHub CLI 凭证推送，不在站点或配置文件里保存 token。

## 没有配置什么

- 作者线上站的 GitHub 登录、线上进度仓、力扣同步：没有配置；
- C++ / Java / Go 等云端运行器：没有部署，点「运行」仍会提示「云端运行还没有部署」；
- AI 解题 / AI 伴学：没有接入，本地 UI 已隐藏相关入口；
- Python / JavaScript / TypeScript 浏览器运行：站点代码里带有浏览器运行时，但本环境未作为本次工作的验证范围；需要编译运行的题目继续用你已有的做题平台或本机 `g++`。

## 来源与授权

- 原项目：<https://github.com/Hanwen-Jiang/coding-dance>
- 本次基于部署的提交：`c6b57b30d4d735ea43b848ecc476d19fcbc5c404`（2026-12-10）
- 上游没有 `LICENSE` 文件。站点源码仅用于你自己的本地学习，不要公开部署或再分发。
- 题面来自力扣，版权归力扣所有。

## 验证记录

已用浏览器和 HTTP 请求验证过的基础项：

- `/`、`/p/3/`、`/learn/`、`/learn/sliding-window/` 正常；
- 题目页逐步动画可以前进，C++ 起始模板可以加载；
- `/api/problems`、`/api/practice/3` 正常；
- `/review/` 可以加载，空状态、统计、复习阶梯和「添加题目」面板显示正常；
- 复习调度核心（加入、熟练、生疏、需提示、完全不会、掌握、清洗）有独立测试：`npm.cmd run test:review`。
- 最终回归：复习看板 `33/33`、Ctrl+S 链路 `67/67`、隔离同步桥 `493/493`、主题与默认语言 `3/3` 全部通过；
- 额外验证：提前复习（今天加入 → 立即复习 → good 升到第 3 天档）通过；AI 入口与云端登录提示已隐藏。
- 细节验证：空状态不提示不存在的「提前复习」；搜索/筛选时隐藏 CLEAR 卡片并可一键清除；全部题都加入后添加区显示「所有题目都已加入复习计划」；英文卡片显示 Day N；`/` 聚焦不吞字符；320/390/1440 宽度无横向溢出。
- 宽屏练习页验证：`verify-practice-wide.mjs` 在 2560 / 1920 / 1440 / 1200 四个宽度均通过（整行 = 视口 - 48px，两侧 24px）；1792 及以下与之前一致，1024 的内联布局不变，Ctrl+S 回归仍为 67/67。
- 站点已通过真实同步桥向 `mrussss/lc-hot100` 推入一次空复习状态提交（`cc7558b`），确认 GitHub 推送链路真实可用。

截图和交互验证脚本在 `site/deployment-validation/`、`site/verify-review.mjs`、`site/verify-local.mjs`。

## 更新源码后重建

```powershell
cd "C:\Users\Lenovo\Documents\deepseek-harness\default-workspace\coding-dance-local"
git pull --ff-only
cd site
npm.cmd install --no-fund --no-audit
npm.cmd run build
```

改完内容后重启 `preview:local` 即可。
