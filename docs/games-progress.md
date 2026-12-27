# 游戏与本地维护控制台 · 审查记录

在独立分支 `codex/archive-games` 上接续 `8acc811`，不合并、不发布。恢复时先检查 `git status -sb`、`git log -6 --oneline`。只用合成内容测试。

## 游戏选择与连线

保留全站标题与三个入口。答题仍走 /quiz，连线与猜人沿用 /games/links、/games/guess。合成样例的正篇也能生成多步路线。运行 `npm run preview:sample` 后在 [本机选择页](http://127.0.0.1:4178/class/games/) 使用 DEMO 或 DEMO-MAIN。规则和路由检查通过。下一步优化推理线索并接入维护工具。
