# mrussss / lc-hot100 个人学习数据

这个仓库保存我在本地 CodingDance 站点里的学习数据，不放上游站点源码。

## 目录

- `progress/review.json`：艾宾浩斯复习计划，间隔为 1 → 3 → 7 → 15 → 30 天。
- `progress/solutions/<语言>/<题号>.<模式>.<后缀>`：按 `Ctrl+S` 保存的个人题解。

## 写入方式

本地站点运行在 `http://127.0.0.1:8788/`，它通过只监听本机的同步桥写入这个仓库：

1. `Ctrl+S` 先把代码写到本地工作副本；
2. 内容有变化时自动生成一次 Git commit 并 push 到 `main`；
3. 复习评分和复习计划写入 `progress/review.json`，同样会同步提交；
4. 没有变化的内容按下 `Ctrl+S` 不会产生空 commit。

本地工作副本在 `C:\Users\Lenovo\Documents\deepseek-harness\default-workspace\lc-hot100-userdata`。
它只是数据仓库；CodingDance 的应用源码保留在工作区的 `coding-dance-local` 中。

## 来源

页面内容和交互来自 [Hanwen-Jiang/coding-dance](https://github.com/Hanwen-Jiang/coding-dance)；
本仓库只存放自己的学习记录与题解。
