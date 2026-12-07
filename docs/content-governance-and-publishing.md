# 档案内容治理与发布流程

`content:audit` 和 `content:plan` 只读；`content:publish` 明确执行线上同步，内部将
`--confirm-publish` 直接传给同一管理脚本。发布以 `private-assets/` 中的完整本地源为准，
会同步数据库行和专用私有 Storage，不适合只发布单个文件。

## 命令与环境

在项目根目录执行以下命令，不要在 `content:publish` 后再加确认参数：

```bash
npm run content:audit
npm run content:plan
# 确认差异符合预期后，才执行：
npm run content:publish
```

根目录 `.env` 中配置 `SUPABASE_URL` 和 `SUPABASE_SERVICE_ROLE_KEY`；普通内容上传不需要 `INVITE_CODE_PEPPER`。本地内容必须是完整的 `private-assets/`，目录结构见根 README。不要把 `.env` 或私密源文件提交到 Git。

`npm warn Unknown cli config "--confirm-publish"` 来自 npm 参数解析，不是 Supabase 上传错误。
`npm run admin publish --confirm-publish` 缺少参数分隔符，确认参数可能被 npm 消耗，脚本只显示发布计划。
推荐直接使用上面的固定命令。手动调用的正确等价写法为：

```bash
node scripts/admin.mjs publish --confirm-publish
# 或保留 npm 的参数分隔符：
npm run admin -- publish --confirm-publish
```

数据发布写入 Supabase，与 GitHub Pages 前端部署分开。仅更新档案数据无需重新构建前端；修改前端代码或 QB 的 `ready` 配置时，仍需走现有 GitHub Actions 部署流程。

## 1. 本地内容审计

```bash
npm run content:audit
# 需要给自动化工具读取时：
npm --silent run admin -- audit --json
```

审计不需要 Supabase 凭据，也不会访问网络。它会检查：

- 记录文件名、ID、真实日历日期、正文和重复项；
- 人物、资料的必填字段和重复 ID；
- 记录、资料、人物、名言标记的引用关系；
- 纸页成员顺序、跨页关系和 `hidden` 规范列一致性；
- 所有被引用私有资源是否存在、路径是否越界或超出白名单；
- 本次完整发布的表、记录、人物、页、资料、名言和资源数量。

`ERROR` 会阻止发布；`WARN` 需要人工确认，但不会在没有内容编辑授权时自动补写或猜测档案。

## 2. 只读线上差异预览

```bash
npm run content:plan
# 精简的机器可读结果：
npm run --silent content:plan -- --json
```

该命令比较本地发布清单与目标数据库、Storage 清单。计划摘要区分新增、修改、未变和逐行移除。Storage 同名对象须通过字节验证，可复用的对象保持原样。计划输出中的退休对象供后续清理审核。

计划与审核时的源行、配置目标和目标对象清单绑定。出现意外移除、远端身份不符或计划在审核后发生变化时，先核对差异，重新生成计划。

## 3. 正式发布

审核时运行 `npm run check`，用 `sql/check.sql` 核对目标权限，并保留足以存放数据库、旧 Storage 和待上传文件的空间。取得本次目标环境的写入批准后，执行：

```bash
npm run content:publish
```

本次确实包含已批准的数据库行移除时，再追加 `-- --confirm-deletions`。脚本先在 `private-exports/publish-snapshots/` 建立按目标绑定的完整备份，保存每个旧对象的 SHA-256。随后在同一快照暂存二进制与待执行差异，上传缺少的不可变资源并回读校验。最后由服务角色调用 RPC，逐行比较审核时的状态，一次事务应用差异和写入回执。退休 Storage 对象留到独立的清理窗口。

## 4. 恢复和回退

若已经生成 `pending-patch.json`，使用快照名称恢复同一次发布。数据库已提交而回执响应丢失时，相同操作 ID 返回已保存的结果。暂存前中断时，重新审查目标状态并生成发布计划。

```bash
npm run admin -- resume --snapshot '<快照目录>' --confirm-resume
npm run admin -- rollback --snapshot '<快照目录>' --confirm-rollback
```

回退先核对二进制备份摘要，再保存当时目标状态。反向事务只恢复本次修改且仍与回执一致的行，冲突整批停止。新文件和后来合法新增的行仍保留。第一轮身份切换的恢复边界见[生产切换顺序](archive-cutover.md)。恢复后重新验证普通会话、管理员完整模式、纸页与地图。

## 5. 会话与限流运维

```bash
npm run admin -- sessions overview
npm run admin -- sessions list
npm run admin -- sessions revoke --id <UUID> --confirm-revoke
npm run admin -- sessions revoke-all --confirm-revoke-all
npm run admin -- attempts cleanup --confirm-cleanup
```

只读会话命令不输出访问 token、token hash 或来源 hash。撤销和清理都要求独立确认参数。
限流器打开后不再为同一批已拒绝请求追加记录，避免恶意流量把限流表本身变成写放大路径；
过期尝试记录由显式 cleanup 命令清理。
