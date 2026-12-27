# 游戏与考试开发检查点

基线为 `70008ef`，独立审查分支 `codex/archive-exam`。检查 `git status -sb`、`git log --oneline 70008ef..HEAD` 和本文，先保留未提交修改。仅用合成档案及隔离库，不操作生产。每阶段的文件与提交用 `git log --stat 70008ef..HEAD` 核查。

1. 已验证并保存于 `db515e3` 检查点。连线限定按压效果，答案保留全局最短路径和不重复的后续解。猜人从可见的人物标记生成脱敏摘录，按证据排除歧义。修改 connection-game、guess、guess-game、tailwind 和两份游戏测试。单测、类型、Lint、构建、Chromium 和 WebKit 的 320、768、1280 游戏交互全部通过。
2. 已验证并保存于 `d7ff7a0` 检查点。新增 exam 页面、模型与题型，调整游戏入口、受保护路由与题源导入。新增 exam-bank、迁移 20261228001600、setup/check、保护性回退、合成预览和测试。npm test、类型、Lint、构建、Pages 静态检查、预算和 Chromium 三宽游戏及双端答卷通过。PGlite 验证同卷、锁卷、多解、权限、限流、跨日和并列名次。未连接线上。
3. 已验证并保存于 `cf631df` 检查点。修改 exam-page、model 和浏览器用例，新增 progress 与 score。会话隔离本地进度、每日历史与自愿排名、挑战链接与发起者成绩、往期练习、成绩图片均接入。双引擎桌面与触屏验证作答、刷新、交卷、撤权、跨日与 PNG 下载。系统分享用浏览器模拟接口验证。运行 `npm run preview:exam` 打开 http://127.0.0.1:4179/class/games/exam/ ，只用 DEMO 或 DEMO-ADMIN。
4. `test(exam): verify` 检查点包括 PostgreSQL 恢复脚本、长文摘录、重复路径去重、报名开关、浏览器与安全回归，以及 CI 里的两个浏览器命令。PostgreSQL 17 前后备份分别恢复、8 路并发和回退、数据库规则、两引擎考试、类型、Lint、构建与原预算均通过。视觉复跑 83 个画面，只有 375px 封面 (326,245) 一个像素有色差，布局数据一致。详见 [考试维护与验收](exams.md)。

续作先核对工作区和 `git log`，按最终 HEAD 查询分支 Frontend CI 的 workflow_dispatch 运行。检查本地 /tmp/class-op-examlast.log、examwkfinal 和 examapp 同前缀日志及当前会话最终报告。若验证通过，无需改动或新建任务。未经确认不迁移生产或发布。
