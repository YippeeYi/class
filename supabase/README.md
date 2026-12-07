# Supabase 数据库迁移

`supabase/migrations/` 是数据库结构变更历史，使用 Supabase CLI 的 14 位 UTC 时间戳命名。`sql/setup.sql` 保留为全新项目的一次性完整初始化脚本；新增迁移时必须同步更新它，使两条建库路径最终得到相同结构。

## 日常流程

```bash
npm run db:new -- concise_change_name
# 编辑 supabase/migrations/<timestamp>_concise_change_name.sql
# 新增 supabase/rollbacks/<timestamp>_concise_change_name.down.sql
npm run db:check
npm run db:reset
```

本地验证通过后，先由 Supabase 建立数据库备份，再执行：

```bash
supabase link --project-ref <project-ref>
npm run db:push -- --dry-run
npm run db:push
```

若现有生产项目已经完整执行过 `sql/setup.sql`，不要再次推送基线。先运行 `sql/check.sql` 确认结构无漂移，再执行 `supabase migration repair 20260823000000 --status applied` 将当前结构登记为基线；随后用 `supabase migration list` 确认本地与远端历史一致。

已经应用的迁移文件不可修改或重命名；修复只能新增后续迁移。历史结构迁移需按其 `.down.sql` 的实际行为验证。档案身份迁移的保护性回退会保留 UUID、会话隔离和回执，按 [生产切换顺序](../docs/archive-cutover.md) 回退内容。只有确实彻底撤销的结构迁移才应修复迁移历史。`migration repair` 只修复历史状态，不代替实际回滚 SQL。

## 当前前端要求

上线前应用 `20260911000000_record_stream_order.sql`。它提供仅返回调用者可读普通记录页序的 `get_class_record_order(boolean)`，并将箴言、补充的 `hidden=true` 行限制为管理员读取。annotation 使用现有 `raw` JSONB，不增加冗余列，也不重写历史内容。回滚移除 RPC，但保留隐藏辅助记录的权限保护；恢复此前宽松策略会暴露新加入的隐藏内容，因此不能作为自动回滚步骤。

## 业务数据版本

本次前端还要求 `20260918000000_business_data_version.sql`。先应用迁移，再发布前端。它为九张业务表增加事务内版本触发器，并提供沿用邀请码鉴权的 `get_class_data_version()`；不修改业务数据或认证期限。运行 `npm test` 可在嵌入式 PostgreSQL 中验证触发器、权限及回滚。客户端更新规则、缓存边界和上线操作见 `docs/business-data-updates.md`。
