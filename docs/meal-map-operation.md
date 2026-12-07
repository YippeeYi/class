# 蹭饭图维护

蹭饭图和档案使用同一私有媒体目录。地图媒体的 `purpose` 为 `map`，文件为 `private-assets/media/attachments/<UUID>.png`，元数据位于 `private-assets/content/media/<UUID>.json`。保留该媒体 UUID，修改图片时更新文件的 SHA-256。保持 PNG 格式。发布器从文件读取尺寸，将其写入 `class_private_assets`，并把逻辑键 `images/private/meal-map.png` 映射到新的摘要对象。

```bash
npm run archive -- references check
npm run content:audit
npm run content:plan
```

在隔离环境审查地图与原有页面，确认目标和差异。取得目标写入批准后，按[发布流程](content-governance-and-publishing.md)执行。备份存有旧对象字节和映射。新发布写入不可变路径，回退可恢复前一映射。

地图对有效普通和管理员会话开放。浏览器通过受保护的流读取图片，服务端对每次访问复验邀请码会话。尺寸接口只返回业务逻辑键、像素尺寸和更新时间。原图、密钥和媒体目录不进入 GitHub Pages。迁移时检查匿名访问拒绝、两类会话的显示、旧签名的到期窗口及私有 bucket 策略。
