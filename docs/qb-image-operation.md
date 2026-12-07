# QB 图片接入

`https://yippeeyi.github.io/class/qb` 是仅 URL 可达的受保护路由，不加入导航、主页或搜索索引。页面沿用站点 title 和认证回跳，面包屑显示 QB。

图片位于私有媒体库。以历史原文件名 `qb.jpg` 查找 `private-assets/content/media/` 中的实体。该媒体的固定逻辑键为 `data/attachments/qb.jpg`，目录将它映射到带摘要的 JPEG 对象。

替换时保持同一媒体 UUID 和来源记录，更新 JPEG 文件与元数据的 SHA-256，再执行 `npm run content:audit` 和 `npm run content:plan`。仅更换图片时按内容发布流程更新目录。改动 `frontend/src/lib/qb-asset.json` 的 `ready` 配置则需要前端发布。图片文件保存在私有目录，页面留用原来的加载、占位与失败重试。

前端只通过原有 `useSignedAsset`、`useBoundedImageRetry` 和私有 Storage RLS 获取图片，保留 loading/error/手动重试；按原比例缩小到视口内，小图保持自然尺寸。普通与管理员均可读，匿名及无效凭证不能签发访问地址。

安全边界沿用现有全站模型：服务端在数据读取与签名时复验凭证；已签发普通图片 URL 最长有效 600 秒，撤销不会追回已经下载的内容或立即使旧签名失效。前端可见页每分钟及重新可见时复验，发现失效立即清理凭证并返回认证。此页面没有第二套认证或公开图片副本。

Pages 构建会输出 `/qb/index.html`（只有通用空应用壳），由目录重定向解析无尾斜杠 URL；查询参数保留。`npm run test:pages` 须在 `GITHUB_ACTIONS=true GITHUB_REPOSITORY=yippeeyi/class npm run build` 后运行。
