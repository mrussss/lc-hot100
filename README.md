# mrussss / lc-hot100

我的 Hot 100 本地学习站与个人学习数据。

站点来自 [Hanwen-Jiang/coding-dance](https://github.com/Hanwen-Jiang/coding-dance)，我在本地加了：

- 艾宾浩斯复习看板、真正的遗忘曲线示意图、首页入口和提前复习；
- 复习清单用首页同款三列卡片：搜索和重要程度/难度/题型三类分组同时作用于复习计划与待加入题目，空状态也显示；另有全部/今日到期/未到期筛选；
- `Ctrl+S` 本地保存 + 自动提交该仓库；
- 默认代码语言与顶栏语言偏好的同步；
- 本地版的 AI 入口隐藏、云端运行器状态说明。
- 宽屏做题页：练习区展开时铺满视口（两侧 24px），不再限制在 1744px。

## 开始使用

Windows 上双击 `start-codingdance.cmd`，或桌面的 **CodingDance 本地学习** 快捷方式。它会在需要时启动站点和本地同步桥，等 `http://127.0.0.1:8788/` 能访问后再打开浏览器。

- 首页：<http://127.0.0.1:8788/>
- 艾宾浩斯复习：<http://127.0.0.1:8788/review/>
- 详细使用说明：[LOCAL_README.md](./LOCAL_README.md)

也可以在 `site/` 里执行：

```powershell
npm.cmd install
npm.cmd run build
npm.cmd run preview:local
```

## 个人数据

- `progress/review.json`：艾宾浩斯复习计划。间隔为 1 → 3 → 7 → 15 → 30 天。
- `progress/solutions/<语言>/<题号>.<模式>.<后缀>`：按 `Ctrl+S` 保存的个人题解。
- 标题栏/题解语言的默认选择、自动换行、提示等级都保存在浏览器 localStorage。

`local-bridge/` 是只监听本机的同步桥（`127.0.0.1:8791`）。它把练习区的保存和复习评分写进这个仓库的本地 checkout，并在内容变化时执行 commit + push。它不使用写在仓库里的 Token，而是使用当前 Windows 用户的 GitHub CLI 凭证。

## 主要改动

- `site/components/review/`、`site/lib/review*`：复习看板、遗忘曲线和艾宾浩斯调度；
- `site/lib/local-sync.ts`、`local-bridge/`：`Ctrl+S` / 复习状态的本地同步；
- `site/lib/practice/options.ts`、`site/components/practice/context.tsx`：默认语言和编辑器语言统一；
- `site/lib/companion.ts`：本地版隐藏不可用的 AI 伴学入口。

## 来源与注意

上游仓库没有 `LICENSE` 文件；这里保留来源说明，后续公开分发或商用前请确认授权。题面来自力扣，版权归力扣所有。

本地版的 C++ 云端运行器没有部署；AI 在线服务也没有接入。实际做题仍可使用别的在线判题平台或本机编译器。
