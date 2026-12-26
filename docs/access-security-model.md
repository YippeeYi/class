# 《当前访问权限安全模型说明》

## 1. 当前安全架构

网站没有账号体系。一次性邀请码只用于兑换一个 256 位随机访问 token；邀请码消费与 session 创建在同一个数据库事务内完成。浏览器只收到这一次生成的原始 token，数据库只保存加入服务端 pepper 后的 SHA-256 哈希，因此仅泄露数据库中的 session 表不能直接还原可用 token。

每个请求都把 token 放在自定义请求头 `x-class-record-access` 中。Database RLS、Storage policy 和签名 URL 创建均在服务端重新验证 token；修改 `localStorage` 中的本地状态不能产生权限。普通 token 只能读取未隐藏资源，管理员 token 才能读取三类隐藏记录、全部书面页和 Quiz 彩蛋。

session 同时受以下条件约束：90 天未使用失效、`expires_at` 绝对到期（创建后 365 天）、`revoked_at` 撤销后立即拒绝。刷新只能更新仍处于有效期内且未撤销的 session，不能重新激活过期或撤销的 token。

## 2. 为什么不绑定 IP 或设备

班级成员会在校园网、家庭网络和移动网络之间切换，NAT、IPv6 临时地址和运营商出口也会变化。强制 IP/设备绑定会产生大量误封，并引入额外的个人信息收集，不符合本站“不上传个人信息”的原则。

系统只保存经过 pepper 哈希的最近请求来源指纹，用于识别五分钟内快速切换来源的异常；不保存原始 IP、地区或 User-Agent，也不会因该标记自动阻断访问。

## 3. token 泄露后的影响范围

token 是 bearer credential：攻击者取得原始 token 后，可以在另一台设备上以该 session 的权限访问，直到 session 到期或管理员撤销。普通 token 可为有权阅读的原文投稿，不能修改原档案、审核或读取隐藏 Quiz；管理员 token 的泄露影响更大，应更谨慎保管。

档案升级后，受保护扫描和隐藏媒体通过 archive-media Edge Function 逐请求复核邀请码。Range 请求同样复核。普通资源仍使用限时签名。迁移前已签发的链接要等原有效期结束，已经下载的副本由设备持有人控制。生产策略和有效期以切换前实际目录及授权测试为准。

## 4. 当前防护措施

- token 使用 32 字节密码学随机数生成，原始值仅返回一次。
- 数据库仅保存带 pepper 的哈希，并限制 hash 格式；前端无法从 hash 推算 token。
- RLS 和 Storage policy 每次请求服务端验权，anon key 本身不授予内容读取或写入能力。
- 90 天空闲期限、365 天绝对期限和单个/全部撤销共同限制泄露窗口。
- 记录 `created_at`、`last_seen_at`（管理员视图中显示为 `last_used_at`）、`expires_at`、`revoked_at`。
- 十分钟超过 60 次刷新会标记 `high_refresh_rate`；五分钟内来源哈希变化会标记 `rapid_origin_change`。标记仅供检查，不自动封禁移动网络用户。
- signed URL 只在页面内存中短暂缓存，不写入 `sessionStorage`，页面退出时清理。
- GitHub Pages 文档 CSP 只允许本站脚本和指定 Supabase 项目连接；Supabase SDK 由 npm lockfile 固定并随 Vite 产物打包，不从运行时 CDN 加载，也未接入统计脚本。
- token 不进入 URL、DOM、控制台输出或用户错误提示。

## 5. 管理员如何检查和撤销

以下操作只授权 `service_role`，应通过本地管理命令或受保护的后台环境执行。返回结果不包含原始 token、token hash 或来源 hash。

```bash
npm run admin -- sessions overview
npm run admin -- sessions list
npm run admin -- sessions revoke --id <UUID> --confirm-revoke
npm run admin -- sessions revoke-all --confirm-revoke-all
```

需要在 Supabase SQL Editor 直接排障时，对应函数为：

```sql
select public.get_invite_access_session_overview();
select * from public.list_invite_access_sessions();

-- 撤销单个 session（使用上一个查询返回的 id）
select public.revoke_invite_access_session('session-uuid-here');

-- 紧急撤销全部 session；所有同学之后都需要新邀请码
select public.revoke_all_invite_access_sessions();
```

风险标记不是入侵结论。管理员应结合最近使用时间、权限等级和实际情况判断；确认泄露时撤销对应 session，无法定位时再执行全部撤销。

## 6. 用户需要注意什么

- 不要复制、截图或发送浏览器存储中的访问 token。
- 不要在公共电脑上长期保留访问状态；使用后主动清除本站数据。
- 不要在本站页面运行来源不明的 DevTools 代码、书签脚本或浏览器扩展。
- 发现异常访问或设备丢失时，联系管理员撤销 session。

## 存储方案结论

当前继续使用 `localStorage` 是合适的工程取舍。改用 HttpOnly Cookie 需要新增同源后端代理、Cookie 会话和 CSRF 防护，会实质改变当前纯前端 + Supabase 架构。本站已通过自托管全部运行时脚本、严格 CSP、系统性 HTML 注入防护和服务端最小权限，将 localStorage 的主要风险收敛到“本站发生 XSS 或用户主动运行恶意代码”这一剩余场景。集注不解析用户输入的标记，不扩展脚本或嵌入来源。

## 档案范围与切换验收

服务端独立验证访问会话和管理员身份。浏览器仅在当前受保护会话内保存完整展示状态。失焦和编辑框输入清空键盘匹配缓冲。关闭完整模式会清空运行缓存、正文解析及媒体句柄，卸载旧视图。会话定期复核，完整模式另外检查完整范围版本；标签页间只同步退出及普通业务版本。

新策略以媒体目录中的授权和摘要为准。带用户邀请码头的 Edge 请求先调用普通角色 RPC，再由服务端读取已获准对象；每个视频 Range 单独复核。浏览器用同源临时句柄向当前标签页索取此次请求所需凭据，worker 不写 Cache Storage。纸本预览使用本地导出的压缩副本，查看和下载原件时再独立授权读取原始字节。其余敏感媒体不启用额外的付费变换。切换前核对 Edge 限额、CDN 不缓存私有响应、撤销后新 Range、历史签名剩余有效期，以及没有旁路 policy 和公开 bucket。

生产目录由维护者在 Supabase SQL Editor 运行 `sql/archive-production-catalog.sql`，将结果保存在受保护审查目录。另在 Dashboard 读取项目签名、Storage、函数环境及部署设置，只提供脱敏配置和授权测试结果。仓库 SQL 与本地模拟无法证明生产现状。

## 集注边界

私有表启用 RLS 并撤销直接读写。安全定义函数固定搜索路径，显式撤销默认授权。get_class_annotations 和 submit_class_annotation 复用邀请码请求头和服务端权限函数，完整范围必须另有管理员权限。服务端先检查记录、箴言、页补充之间 UUID 的唯一性，再按当前 hidden 和实体类型关联。无权、缺失和重号都不返回集注或计数。manage_class_annotations 仅供 service_role 调用。

写入只接受目标、范围、幂等 UUID、纯文本正文和署名。正文限 1–2000 字，昵称限 1–24 字。每会话每 10 分钟最多新增 5 则，锁定会话行后先检查重复请求，复用同一键不得更改内容。独立保存原稿、投稿时的署名、服务端时间及审核变化。后台保留内部会话 UUID，读者只收到发表的集注 UUID、正文、署名和发表时间。匿名仅指公开署名。

权限由请求时数据库判断。已打开的网页在现有授权复核、范围变更、缓存清理或接口拒绝时卸载相应数据并取消请求。远程撤销到浏览器得知之间仍有复核间隔，无法收回已经阅读的内容。详见[审核与恢复](annotations.md)。
