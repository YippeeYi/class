# 集注审核与恢复

集注跟随记录的永久 UUID，独立于档案 JSON、媒体和发布快照。一次投稿只对应一则集注。投稿者可以选择班级人物、填写昵称或以「佚名」发表。选择人物是本人自述，维护者须在发布前核对署名。昵称不关联人物，匿名指读者看不到署名，服务端仍保留限流和重试所需的会话 UUID。

## 审核

在受保护的维护机仓库根目录使用既有的本地环境配置。管理 RPC 只授予 service_role。管理员邀请码只能阅读及投稿，不能审核。核对目标项目，避免在共享终端、公开日志、录屏或工单中展示正文、审核历史或隐藏记录。先列出待审投稿，再将下面的示例 UUID 换成返回的集注 id。

```sh
npm run admin -- annotations list --status pending
note=11111111-1111-4111-8111-111111111111
npm run admin -- annotations show --id "$note"
```

核对 record 中的标题或页码、记录人、原文及 hidden 范围，也核对原稿 original、署名和独立投稿时间。确认没有泄露私藏内容、联系方式或冒用署名。正文按纯文本展示，标记和网址不会被执行。若原文缺失或 UUID 有歧义，原文上下文为空，禁止通过。请先在档案源核实身份。记录从隐藏改为普通前，也应重新审阅已发表集注，必要时先下架。

下列操作按需要选一条。通过和拒绝只适用于待审稿，下架只适用于已发表稿。审核时保留原稿，正文文件为 UTF-8，替换整则正文，建议保存在忽略目录。署名修改选项互斥，省略时沿用原署名。人物参数使用班级人物的永久 UUID。

```sh
npm run admin -- annotations approve --id "$note" --confirm-approve
npm run admin -- annotations approve --id "$note" --body-file private-exports/revised.txt --nickname "同窗" --confirm-approve
npm run admin -- annotations approve --id "$note" --person 22222222-2222-4222-8222-222222222222 --confirm-approve
npm run admin -- annotations approve --id "$note" --anonymous --confirm-approve
npm run admin -- annotations reject --id "$note" --confirm-reject
npm run admin -- annotations withdraw --id "$note" --confirm-withdraw
```

用 list 的 published、rejected、withdrawn 状态复核，也可用 show 核对 history 和各时间。写入响应丢失时先 show 核实，不会重复执行已生效的状态转换。阅读器重新展开时重读正文，聚焦或可见状态下周期刷新计数，无需重新发布档案或 Pages。

## 私有备份与恢复

```sh
npm run admin -- annotations export
npm run admin -- annotations restore --snapshot annotations-2026-12-26T04-00-00-000Z.json --confirm-restore
```

1. 定期导出，并在批量审核、数据库维护或恢复前另做一次。导出包含所有状态、原稿、版本、时间、会话 UUID、幂等键及孤立投稿，不导出凭证。命令只输出文件名，写到 Git 忽略的 private-exports/annotations/，新目录权限 0700，文件 0600。导出是明文，立即转存至有权限控制的加密备份，另存可信摘要。不要发布到 Git、Pages 或聊天记录。
2. 恢复前暂停审核，核对原项目、迁移版本和可信摘要，保留最新导出。把可信文件放回原目录，使用实际文件名。工具检查版本、项目来源及 SHA-256，数据库事务只新增缺失行，跳过相同内容，遇到同 ID 不同内容或幂等键冲突整批回退。不要手改目标或摘要绕过校验。先用 show 比对冲突，保留现场。
3. 再次导出并核对数量及抽样历史，验证普通与完整范围。恢复不会重建记录或会话，不会授予访问权限。旧记录删除后投稿保留，相同实体类型和 UUID 的原记录恢复并可见后，已发表的集注才会重新出现。项目级灾难恢复另按数据库全量备份流程执行。
4. 导出使用一次事务快照，恢复使用单次请求。超过网关限制或超时时应停止并使用经过验证的私有数据库备份，不能把失败响应视为备份。

## 发布与验证

在 20261207003000 的读写契约之上按 [生产切换与恢复](archive-cutover.md) 核验私有备份、迁移台账、权限及 CI 审批。先应用 20261226034302_collective_annotations.sql，再验收 sql/check.sql 的 annotations.private_and_moderated、读者与管理员隔离，最后切换已批准的 Pages 产物。保护性 down 脚本仅撤销客户端执行权，不删历史，保留私有导出。回退时同时恢复原前端，重新开放需审核后恢复迁移末尾的两项读者 RPC 授权，无需重建表。

运行 npm test 验证嵌入式 PostgreSQL 权限、发布隔离与恢复。构建后用相同 GITHUB_ACTIONS 和 GITHUB_REPOSITORY 环境运行 npm run test:archive-browser，浏览器使用合成档案及真实 SQL 函数验证交互。生产不使用测试邀请码或合成投稿。
