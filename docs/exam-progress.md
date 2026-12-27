# 游戏与考试开发检查点

基线为 `70008ef`，独立审查分支 `codex/archive-exam`。检查 `git status -sb`、`git log --oneline 70008ef..HEAD` 和本文，先保留未提交修改。仅用合成档案及隔离库，不操作生产。每阶段的文件与提交用 `git log --stat 70008ef..HEAD` 核查。

1. 已验证并保存于 `db515e3` 检查点。连线限定按压效果，答案保留全局最短路径和不重复的后续解。猜人从可见的人物标记生成脱敏摘录，按证据排除歧义。修改 connection-game、guess、guess-game、tailwind 和两份游戏测试。单测、类型、Lint、构建、Chromium 和 WebKit 的 320、768、1280 游戏交互全部通过。
2. 已验证并保存于 `feat(exam): freeze` 检查点。新增 exam 页面、模型与题型，调整游戏入口、受保护路由与题源导入。新增 exam-bank、迁移 20261228001600、setup/check、保护性回退、合成预览和测试。npm test、类型、Lint、构建、Pages 静态检查、预算和 Chromium 三宽游戏及双端答卷通过。PGlite 验证同卷、锁卷、多解、权限、限流、跨日和并列名次。未连接线上。
3. 待办。历史榜、挑战、会话隔离草稿和成绩单。
4. 待办。隔离恢复演练、桌面及移动端、跨日、权限、并发、构建与 CI。未经确认不迁移生产或发布。
