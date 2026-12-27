# 编日史（Class Record）

编日史是一套面向班级内部的档案网站。它把日常记录、人物、原话、书面页、补充资料、统计和游戏统一到一个 React 单页应用中；结构化内容与私有资源来自 Supabase，访问者必须先使用一次性邀请码换取服务端访问凭证。

本文件与 `docs/` 专题文档描述当前正式实现。数据库结构与权限以版本化迁移、`sql/setup.sql` 和 `sql/check.sql` 为准。

档案录入、部分日期、纸页顺序和本地审计见[日常维护与续篇录入指南](docs/archive-maintenance.md)。

## 产品边界与安全模型

- 网站没有注册、账号、密码、个人中心或用户身份表。
- 一次性邀请码由 `verify_invite_code` RPC 原子校验并作废，成功后换取一个 256 位随机访问 token；浏览器不保存原始邀请码。
- token 通过 `x-class-record-access` 请求头发送。表 RLS、Storage policy 和签名 URL 都在服务端重新验证 token，修改浏览器本地数据不能生成权限。
- 普通会话只能读取未隐藏档案；普通记录、箴言和补充均支持 `hidden`。管理员会话才可读取隐藏记录、全部书面页和隐藏题图。
- 浏览器候选凭证采用 90 天闲置期限和 365 天绝对期限；每次恢复页面都要调用 `refresh_invite_access` 服务端复验；可见标签页每分钟、重新可见及跨标签页凭证变更时也会复验，过期或撤销后卸载受保护页面。
- 普通和管理员会话可为可见记录提交待审核的集注。原档案只读，已发表集注不进入浏览器持久缓存。
- “移除访问权限”会清除凭证和 Web Storage，并清理内存数据、签名 URL、IndexedDB、Cache Storage 和同源 Service Worker；下次访问需要新邀请码。
- 已签发的普通资源 URL 最长有效 600 秒；地图、全部书面页、`hidden/` 和 `images/quiz/` 等敏感资源最长 180 秒。

更完整的威胁模型、撤销与管理员检查方式见 [访问权限安全模型](docs/access-security-model.md)。

## 页面与功能

| 路由 | 页面职责与主要交互 |
| --- | --- |
| `/auth` | 邀请码验证。输入与提交在请求期间统一禁用并显示 loading；验证成功后只消费一次同源回跳地址。 |
| `/` | 海报封面。可直接进入正篇、续篇，或向下滚动展开导览。顶栏的房子图标可返回封面。 |
| `/guide` | 导览。侧栏与封面目录可直接打开，提供获权的篇章条数、“历史上的今天”、随机记录和脏话显示偏好。 |
| `/records` | 记录浏览。普通状态固定为列表模式；管理员在导览页进入隐藏模式后可浏览隐藏记录并切换其列表/书面模式。 |
| `/people` | 人物。按同学、老师、其他分组；每组可独立按 ID、参与数、记录数、字数或学科排序，老师可优先显示主要老师。 |
| `/person?id=...` | 人物详情。支持人物短 ID 或永久 UUID，可用 `chapter` 选择篇章，`mode=authored` 定位到记录人视图。 |
| `/quotes` | 名言列表。按 ID 或内容升降序，点击可定位到对应篇章的来源记录。匹配缺失或不唯一时显示明确错误。 |
| `/timeline` | 统计。默认高中时期，可选毕业以后或全档案。按记录条数或正文字符数查看年、月、日、记录人、重要记录、活跃人物与名言。 |
| `/search?q=...` | 搜索。120ms 防抖，按相关度搜索记录、箴言、页补充、人物、名言和资料；资料正文及引用资料的关联记录可命中，结果按内容类型区分。 |
| `/games` | 游戏选择页。侧栏「探索」进入，每款游戏都能通过顶部「游戏」返回。 |
| `/games/links` | 连线。沿共同出现的记录选人，比较实际路径与参考最短路径。 |
| `/games/guess` | 猜人。通过姓名搜索和六次猜测推理，结束后查看线索出处。 |
| `/quiz` | 答题。由记录、页补充、人物和名言实时生成选择、填空、判断题；支持题型/内容筛选、换题、即时判题和本次页面分数。 |
| `/materials?id=...` | 资料阅读。URL 保存当前资料；目录与正文独立滚动，非法 ID 会回退到第一项并提示。 |
| `/map` | 私有地图。固定比例占位、短时签名加载、有界自动重签和手动重试；可进入统一大图查看器。 |
| `/credits` | 致谢。展示分组成员、致谢正文和附件说明，支持统一正文标记。 |
| `/404`、未知路径 | 公开 404，不挂载档案数据。受保护路由允许尾斜杠，但不会把未知子路径放入受保护应用。 |

### 全局壳层与导航

- 桌面端使用可折叠 shadcn Sidebar，移动端使用同一组件的 Sheet 行为；切换路由后移动侧栏自动关闭。
- 顶栏统一包含侧栏触发器、面包屑、页面级操作和全屏切换。人物详情会在顶栏显示当前人物名，同时侧栏仍选中“人物”。
- 路由前进时统一回到顶部，浏览器后退/前进保留原生 POP 位置；记录引用跳转由记录页独占一次测量滚动，避免二次回弹。
- 导航项在 pointer/focus 意图出现时预加载对应按需 chunk；页面仍由 React Router lazy route 拆分。
- 根级错误边界会接管渲染异常和 lazy chunk 下载失败，提供重新加载/返回主页恢复入口；仅在当前标签页保存诊断编号、故障类型、构建模式、路径和时间，不记录查询参数、fragment、正文或访问凭证。
- 提供“跳到主要内容”链接、focus-visible、键盘可操作浮层、可读 loading/empty/error 状态，并尊重 `prefers-reduced-motion`。

### 记录与书面页

普通阅读时，`/records` 支持以下可恢复的 URL 参数。

| 参数 | 含义 |
| --- | --- |
| `view=written` | 仅在管理员已于导览页输入 `qibaishihuaxia`、进入隐藏记录界面后生效；其他情况会被规范化为列表模式。 |
| `chapter` | 留空查看全部，`main` 查看正篇，`continuation` 查看续篇。 |
| `q` | 搜索标题和渲染后的正文，不把日期、记录人或附件名混入。 |
| `year`、`month`、`day` | 按事件日期联动。相应字段的 `unknown` 分别筛选年份未知、仅知年份、仅知年月的记录。 |
| `important=1` | 仅显示重要记录。 |
| `excludeDaily=1` | 排除 `record_kind=date_entry` 的每日例行记录。 |

记录页默认按条倒序显示获权记录、箴言和补充。正序依次阅读正篇和续篇，篇内按事件日期排列，续篇还会使用已知的日内时间，同日采用稳定编排属性。逆序整体反转。跨页主记录按永久 UUID 只出现一次。续篇目录按可见结果的自然年生成，缺少日期的事件单列待考。暂无续篇时可从主页或筛选进入空状态。

管理员在导览页使用授权序列并经服务端复核后，才能在当前标签页进入完整范围并切换到书面阅读。导览页会显示“已进入隐藏模式”。点击提示框中的“退出”或刷新任意页面可恢复普通范围，直接访问 `view=written` 不能绕过门禁。完整范围中输入的筛选词、统计周期和阅读位置仅在内存中保存。普通会话只接收 `get_class_paper_members` 返回的获权成员，不读取纸页原图或隐藏记录标识。

书面阅读按校定纸页及成员顺序呈现原件和转录。跨页记录可跳到关联原件并返回正文起页。正篇数字补录和续篇按事件一条一页，省去扫描栏和扫描预热。可用上一页、下一页、目录或阅读区的左右方向键翻页。

记录、箴言和页补充中的可选 `annotation` 作为只读「原注」在正文下展开，保留完整 MarkupContent，不计入集注数量。正文词句注解仍用 `[[anno:注解内容|被注释文字]]`。无需为历史 JSON 补字段。

在记录页（含书面模式）或人物详情页的固定顶栏选择「撰写集注」，窄屏点笔形图标。可按正文、日期、记录人或永久记录链接查找可见记录，选定后撰写。班级人物可按姓名中的任意字筛选，也可选昵称或匿名。

普通模式每个授权会话在当前浏览器的 localStorage 暂存一份草稿。再次打开时可以恢复或放弃。暂存内容包含正文和署名，共用设备请在离开前放弃草稿或移除访问权限。完整范围仅在内存暂存，退出该范围或刷新即清除。提交成功或确认放弃后清除对应草稿。

只有原注或已发表集注的记录才显示阅读入口。每则独立署名，审核后按发表顺序在原文下阅读。集注不进入原文统计、人物索引、答题或搜索。审核、修订、下架及私有导出恢复见[集注维护指南](docs/annotations.md)。

```json
{
  "content": "记录正文。",
  "author": "人物ID",
  "hidden": false,
  "annotation": "补充解释 [[person:人物ID|人物]] [[red:重点]]"
}
```

永久链接使用 `/records#record-<UUID>`。浏览器无法自动复制时，可在弹窗中手动复制同一地址。访问链接仍需原有权限。正文引用优先保留兼容的筛选，跨篇时可切换篇章并返回跳转前的视图、筛选、原页和阅读位置。旧日期文件名仅由管理员在完整范围经服务端解析。附件在用户点击后通过受保护的媒体通道打开。

### 人物、名言、搜索与统计规则

- `[[person:...]]` 计入人物参与事件；记录 JSON 的 `author` 与 `[[author:...]]` 计入记录事件。点击参与者、记录署名或共同记录人会打开人物页对应的事件列表。未知署名 `???` 保留原文，不链接到人物页。
- 人物统计和详情会复用已解析的引用/字符缓存；页箴言与页补充会异步补入人物详情，不阻塞基本资料首屏。
- 在同一标签页连续查看人物时，前进、后退可以恢复最近 32 次人物访问的事件模式、篇章、筛选、排序和阅读位置。仅在内存中保留，刷新或切换权限范围会清空。
- `loadQuotes` 从当前模式下两篇获权记录的 `[[quote:...]]` 标记去重派生名言，保留来源记录与日期。
- 全站搜索支持按姓名和别名查找本人撰写、共同撰写或参与的事件。关联使用人物身份，避免混淆同名者。记录页和人物详情里的局部搜索仍只匹配标题和正文。
- 搜索默认跨篇，`chapter` 可限制记录、名言和资料的关联记录范围。索引包括标题、正文、篇章、事件日期、编写日期、出处、记录人、附件名、页箴言、页补充、人物及资料，不索引内部文件路径。结果先按相关度分级，再按事件编排排序。
- 统计仅计获权主记录。仅知年份计入年，已知月份计入月，精确到日才计入每日分布、活跃天数和“历史上的今天”。日期未知计入总数和待考统计。点击待考数量可打开相应记录。
- 图表使用 Recharts 与 shadcn Chart；图例 hover/focus 通过同一个持久高亮状态联动，不通过放大扇形改变布局。年份、月份和名言可继续跳到对应记录视图。

### 游戏规则

- 连线和猜人取材于当前可见档案，使用现有正文解析器。回合只在页面内存中保留，离开页面、切换范围或变更档案版本会重新开始。答题保留原来的路径和规则。
- 共现按同一则原文内不同的人物标记计算。重复标记只计一次，记录人身份本身不算参与。连线仅说明共同出现，不表示现实中的关系。优先选择最短路径为二至四步的起终点，每次只保留不重访人物且仍可抵达终点的路线。
- 猜人仅选择有多则原文、已知事件月份且线索可区分的同学。初始条件至少有两人符合。六次机会内比较姓名、出现的首末时间、篇章和类型、共现次数与距离。根据本轮剩余候选补充月份、共同参与者及具体日期，三次未中后可查看候选，结算时可展开依据。姓氏按首字和常见复姓推定。

### 答题规则

- 普通自动题使用正篇未隐藏的非例行记录、页箴言、页补充、人物和合规来源的名言。题面、答案、干扰项共用范围。导览页开启隐藏模式后，自动题扩展到两篇获权的非例行记录及其名言、箴言和补充，隐藏题库仍需单独开启。
- 题源先等权选择，再在该题源的可用内容与题型中选择，避免题目多的单条记录获得更高概率。
- 题型包括选择、填空、判断；内容包括记录人、记录时间、人名和名言。筛选不会允许用户移除到零个可生成组合。
- 填空与判断使用统一正文 AST 的安全子集；需要猜测的目标标签被替换为空位，敏感 ID、注释正文和插图路径不会进入题面树。
- 最终提交使用同步锁防止快速双击重复计分；答案、输入、结果和隐藏题进度在换题时一起重置。分数只存在当前页面，不上传。
- 管理员会话输入 `lamian` 后才按需读取隐藏题库；普通会话不会读取隐藏题行或题图。隐藏填空按 grapheme 校验长度，并保留本轮已猜中的字符位置。

### 图片、浮层与大图

- 记录书面页、正文插图、人物头像、题图和地图均通过受保护的媒体接口读取。浏览器无法启用媒体 Service Worker 时，常用位图与尺寸索引仍通过同一接口鉴权，临时地址只在内存中保留，退出页面或清除授权时释放。
- 记录 JSON 加载后会扫描正文中的媒体标记，并读取同一发布流程生成的受保护尺寸索引；索引按公开与隐藏内容分开，尺寸在页面间共享并去重。缺失尺寸才通过有并发上限的预览图 Range 请求或视频 metadata 补读，接近视口时才加载缩略图，打开大图时再加载原图。
- 正文图片按原比例显示为当前文字两行行高，极宽图片受容器宽度约束；已知尺寸时图片和视频在预览加载前保持最终比例，加载期间仅显示居中的圆环。含图片的表格优先为媒体列保留可读宽度，窄屏时只允许表格区域横向滚动。
- 大图查看等既有图片组件解码失败最多自动强制重签一次；正文缩略图加载失败时仅在该媒体节点显示错误状态。
- 注解使用 shadcn HoverCard；正文插图直接显示缩略图，点击后使用统一大图查看器。
- 大图查看器组合 shadcn Dialog、Tooltip 和 Button，支持 1×–8× 缩放、滚轮/双击/双指缩放、拖动、方向键移动、复位和焦点锁定；打开期间统一冻结 document 与页面内独立滚动容器，关闭时恢复原位置和样式。

### 界面与内容偏好

全站统一使用纸色、墨色、朱红和群青。旧版 `/backgrounds` 地址会返回封面，浏览器中保存的旧配色和背景不再生效。

内容偏好单独保存在 `classRecord:contentPreferences:v1`。主页“隐藏脏话”默认开启，只在解析完成的人类可读文本节点上动态替换为 `***`，不修改源 JSON，也不处理标记 ID、参数和资源路径。

## 数据来源与数据流

### Supabase 表与用途

| 表 | 前端用途 | 权限 |
| --- | --- | --- |
| `class_archive_internal.annotations` | 集注及审核历史 | 私有表，读者仅可通过 RPC 读取获准的已发表内容或投稿 |
| `class_archive_records` | 主记录、附件、日期及注解 | 普通读取公开投影；管理员可读取获权的隐藏行。物理文件键仅用于维护 |
| `class_people` | 人物基本资料、角色、学科、头像 | 有效会话可读 |
| `class_record_pages` | 书面页范围、排序、图像路径 | 仅管理员可读 |
| `class_page_messages` | 每页箴言、注解 | 普通可读未隐藏行；管理员可读 hidden 行 |
| `class_page_supplements` | 每页补充记录、注解 | 普通可读未隐藏行；管理员可读 hidden 行 |
| `class_materials` | 资料目录与正文 | 有效会话可读 |
| `class_quiz_questions` | 管理员隐藏题 | 仅管理员可读 |
| `class_credits_page` | 制作组、致谢、附件说明 | 有效会话可读 |
| `class_private_assets` | 地图等私有资源的无路径尺寸元数据 | 有效会话可读 |

私有二进制对象位于非公开 `classrecord-private` bucket。普通会话可访问 `data/attachments/` 和 `images/private/meal-map.png`；全部 `images/record-pages/`、`hidden/` 与 `images/quiz/` 路径均要求管理员权限。源 JSON 不上传到 Storage。

### 前端加载与缓存

1. `AuthProvider` 从本机读取候选 token，并调用 `refresh_invite_access`。未通过前不挂载业务数据树。
2. `ArchiveProvider` 按需并行加载记录和人物，再从记录派生名言；其中一类失败时保留已成功的数据，并向页面暴露部分失败。
3. 页面专属数据在进入页面后再加载：书面页、资料、隐藏题、地图元数据和致谢不会由主页全量预取。
4. `loadCached` 合并同授权范围、同 key 的在途请求。默认缓存层为内存 → 15 分钟 sessionStorage → IndexedDB（24 小时新鲜、最多 7 天 stale）→ 网络。
5. 网络失败时只允许回退到同一授权范围内仍在 stale 窗口的数据。缓存 scope 包含授权时间，新的邀请码不会读取旧会话缓存。
6. hidden 数据和管理员隐藏题不写入 sessionStorage/IndexedDB；签名 URL 也从不持久化。

`force` 表示绕过已完成缓存，不表示制造重复请求；同 key 的在途请求仍合并。达到签名寿命 80% 后，仅下一次真实使用会重签，不存在后台 interval 定时替换已解码图片。

## 记录正文标记

正文、记录注解、人物简介、资料和致谢使用统一的平衡括号语法 `[[type:参数]]`。解析结果是类型化 AST，React 直接渲染文本节点，不拼接 HTML，也不使用 `dangerouslySetInnerHTML`。

| 功能 | 写法 |
| --- | --- |
| 人物参与者 / 额外记录人 | `[[person:人物ID|显示文字]]` / `[[author:人物ID|显示文字]]` |
| 名言 / 记录 / 资料引用 | `[[quote:名言ID|原话]]` / `[[record:文件名|文字]]` / `[[material:资料ID|文字]]` |
| 注解 / 插图 / 视频 / 公式 | `[[anno:注解内容|被注释文字]]` / `[[illu:example.png]]` / `[[video:example.mp4]]` / `[[latex:x^2+y^2]]` |
| 样式 | `[[del:删除线]]`、`[[under:下划线]]`、`[[red:标红]]`、`[[hide:黑幕]]` |
| 对齐 | `[[center:居中]]`、`[[right:右对齐]]` |
| 表格 | `[[table:2x3|A1|A2|A3|B1|B2|B3]]` |

标记参数可以递归嵌套，最大解析深度为 24。表格限制为 1–30 行、1–12 列。使用 `\|`、`\[`、`\]`、`\\` 转义特殊字符；在 JSON 字符串中反斜杠还需再次转义。未知类型、非法 ID、非法插图路径、缺少参数或未闭合标记会按原文显示。

普通 `illu` 参数只能是安全图片文件名；渲染器固定映射到 `data/attachments/`。上传脚本会把三类隐藏记录正文及 annotation 里的同类引用改写成受控 `hidden/文件名`，再映射到 `hidden/data/attachments/`。完整语法、浮层和排版保证见 [记录正文标记语法](docs/record-content-markup.md)。

## 公共 UI 与交互体系

- `frontend/src/components/ui/` 是 shadcn CLI 生成的 Base UI / Nova 组件源码，按项目约定只读。业务修改不得直接编辑这里。
- `components/archive/filter-toggle.tsx` 统一记录、人物、搜索和答题中的持久筛选：底层复用 shadcn Toggle，固定 outline variant、默认尺寸和 pressed/focus/disabled 契约。
- `SegmentedTabsList` 统一记录模式、人物记录模式和统计指标；状态仍由 shadcn Tabs 管理，共享层只绘制选中移动反馈。
- `PageHeading` + `PageHeaderProvider` 统一页面标题与响应式顶栏操作；`AsyncState` 统一 loading、empty、error、retry。
- `RecordCard`、`RecordFilters`、`ImageViewer`、`SelectionMotionLayer` 和 `interactiveSurfaceVariants` 分别统一记录、筛选、大图、选中动画与可点击业务表面。
- Button、IconButton、Select、Dialog、AlertDialog、HoverCard、Tooltip、Input、RadioGroup、Sidebar、Card、Table、ScrollArea 等都组合 shadcn 组件；业务源码不再用原生 button/input/select 复制控件状态机。
- 全局交互 token 统一 hover、pressed、focus、selected、disabled、loading、时长、缓动、阴影和 reduced-motion。具体约定见 [全站 UI 交互反馈规范](docs/ui-interaction-standard.md)。

## 工程结构

```text
.
├─ frontend/
│  ├─ public/                    # 图标、应用清单与静态资源
│  ├─ src/
│  │  ├─ components/ui/          # 只读 shadcn Base UI 组件
│  │  ├─ components/archive/     # 可复用档案业务组件
│  │  ├─ components/layout/      # AppShell、页头、封面转场
│  │  ├─ features/auth/          # 邀请门禁与凭证生命周期
│  │  ├─ features/archive/       # 全站档案数据 Context
│  │  ├─ features/records/       # 书面页数据、映射与呈现
│  │  ├─ features/timeline/      # 时间线统计模型
│  │  ├─ features/quiz/          # 题目生成、筛选与抽样规则
│  │  ├─ hooks/                  # 异步、图片、浮层、图表交互 hooks
│  │  ├─ lib/                    # 标记、路由跳转、统计和纯工具函数
│  │  ├─ pages/                  # 路由页面
│  │  ├─ services/               # Supabase、数据、缓存和清理
│  │  ├─ styles/                 # Tailwind v4 与项目 token/业务样式
│  │  └─ types/                  # 领域类型
│  ├─ components.json            # shadcn Base UI / Nova 配置
│  └─ vite.config.ts             # Vite、React、Tailwind 与 Pages base
├─ scripts/                      # 环境检查、管理 CLI、安全与回归测试
├─ supabase/migrations/          # Supabase CLI 版本化数据库迁移
├─ supabase/rollbacks/           # 与迁移配套、需人工执行的 down SQL
├─ sql/setup.sql                 # 表、RPC、RLS、Storage policy
├─ sql/check.sql                 # 生产 Supabase 只读漂移检查
├─ docs/                         # 当前功能、安全、内容与运维文档
├─ private-assets/               # Git 忽略的本地私密源数据/资源
├─ .github/workflows/            # GitHub Pages 发布流程
```

添加页面时至少同步检查 `app.tsx` 的受保护白名单与 Route、`route-preload.ts`、AppShell 导航、文档和静态测试；不能只新增一个页面文件。

## 技术栈

- React 19、React DOM 19、TypeScript 7、React Router 8
- Vite 8、Tailwind CSS 4、Biome 2
- shadcn CLI 4、Base UI、class-variance-authority、tailwind-merge
- Supabase JS 2（PostgREST、RPC、Storage）与锁定版本的 Supabase CLI
- Recharts 3、Lucide React、Geist Variable Font
- Node.js 内建测试脚本；Playwright Chromium 用于 CI 强制真实布局回归

依赖版本以根 `package-lock.json` 为发布锁定来源，不应手工推断或在文档中维护另一份精确版本表。

## 本地开发

要求 Node.js `>=22.12.0`；仓库 `.nvmrc` 使用 Node 22。

只想体验各个页面时，使用独立的本机样例。安装依赖后运行 `npm run preview:sample`，打开 [http://127.0.0.1:4178/class/](http://127.0.0.1:4178/class/)。可用 `npm run preview:sample -- 4190` 指定其他端口。程序在内存中构建，使用虚构的档案和模拟接口，不需要私密源、服务端密钥或真实邀请码。运行 `npm run test:sample` 可检查该预览。

| 仅用于本机样例的演示码 | 可验证的场景 |
| --- | --- |
| `DEMO` | 两篇的普通记录、月份与日期待考、搜索、名言、下载及跨篇往返 |
| `DEMO-MAIN` | 仅有正篇时的续篇空状态 |
| `DEMO-ADMIN` | 默认普通范围，在记录页按既有方式切换完整范围后可以核对跨页原件和数字页 |

演示码可重复使用，切换身份时退出当前会话或另开无痕窗口。预览只绑定本机回环地址，按 Ctrl+C 停止。支持 H.264 录制的 Chromium 会生成一段本机测试影片。正式开发使用以下命令，默认前端会访问配置的数据服务。

```bash
nvm install
nvm use
npm ci
npm run doctor
npm run dev
```

开发地址为 `http://127.0.0.1:5173/`。如果从另一操作系统复制项目，不要复用旧 `node_modules`；删除安装目录后在当前系统重新执行 `npm ci`。

前端已经内置当前 Supabase 项目的公开 URL 与 anon key。需要连接另一项目时，在 `frontend/.env.local` 配置：

```text
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-public-anon-key
```

anon key 不是 service role 密钥，但新项目仍必须执行同一套 RLS/Storage policy。更换 Supabase 域名时同步更新文档 CSP。

## 检查、测试与构建

```bash
npm run doctor             # Node/依赖/跨平台原生包检查
npm run db:check           # 迁移顺序、命名、基线与回滚配对检查
npm run typecheck          # TypeScript project build
npm run lint               # Biome 只读检查
npm test                   # 安全、缓存、路由、正文、记录、答题、搜索等回归
npm run content:audit      # 本地档案、引用关系和私有资源完整性审计
npm run test:layout        # 真实 Chromium 正文/响应式布局回归
npm run test:app           # 完整应用路由、三类隐藏记录、注解与触摸回归
npm run build              # 输出 frontend/dist
npm run test:games         # 在刚构建的站点上运行游戏浏览器回归，保持与构建时相同的环境变量
npm run budget             # 检查单 chunk、CSS、总 JS 与 dist 体积预算
npm run preview            # http://127.0.0.1:4173/
npm run check              # doctor + db:check + content:audit + typecheck + lint + test + build + budget
```

`npm test` 覆盖安全边界、私有图片、签名/重试、门禁、三级缓存、插图尺寸、标记 AST、记录身份与跳转、滚动边界、记录视图、答题/统计算法、搜索、尾斜杠路由和静态 UI/部署契约。`test:layout` 和 `test:app` 需要兼容的 Playwright Chromium，CI 会显式安装后执行。`test:app` 使用隔离的测试接口响应，不修改真实档案；可用 `CLASS_RECORD_BROWSER=webkit npm run test:app` 复验 WebKit。`content:audit` 与完整 `check` 需要 Git 忽略的私密源数据，CI 单独执行不依赖私密数据的检查。

默认的 `test:app` 给每个浏览器会话分配独立的本机测试接口，保留真实的媒体 Service Worker。用 `CLASS_RECORD_PREVIEW=1 npm run test:app` 可以复验静态版。Chromium 会读取已构建的 `frontend/dist` 并拦截数据请求。WebKit 的 Service Worker 请求可能绕过页面拦截，因此 `CLASS_RECORD_BROWSER=webkit CLASS_RECORD_PREVIEW=1 npm run test:app` 会在临时目录构建连接本机测试接口的版本，退出时清理。

构建后运行 `npm run test:archive-browser`，在静态产物上验收续篇、双权限、原件与移动视口。验收 `/class/` 时，构建与专项测试均使用相同的 GitHub Pages 环境变量。

可选在线安全检查：

```bash
npm run verify-security-live

# 进一步验证真实普通或管理员 token、现存对象和 5 秒 signed URL 过期
CLASS_RECORD_ACCESS_TOKEN=64字符访问token npm run verify-security-live
```

不提供 token 时，脚本只验证匿名请求和伪造 token 不能读取保护表/Storage；真实普通与管理员链路仍需分别提供合法 token 才能完成。

## Supabase 初始化与本地管理

发布当前前端前必须先应用 `20260911000000_record_stream_order.sql`：它新增受权限约束的排序 RPC，并为隐藏箴言、补充补齐管理员 RLS。该迁移不修改内容行。

1. 新项目可在 Supabase SQL Editor 以 owner 身份完整执行 `sql/setup.sql`；受管理项目使用 `supabase/migrations/` 与 `npm run db:push`，不要重复执行基线。
2. 执行 `npm run db:check`，再执行 `sql/check.sql`，确认迁移历史、表、函数权限、RLS、private bucket 和唯一 Storage SELECT policy 没有漂移。完整流程见 [`supabase/README.md`](supabase/README.md)。
3. 复制 `.env.example` 为仓库根 `.env`，填入本地管理变量：

```text
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=local-service-role-key
INVITE_CODE_PEPPER=long-random-secret
CLASS_RECORD_BUCKET=classrecord-private
```

`SUPABASE_SERVICE_ROLE_KEY` 和 `INVITE_CODE_PEPPER` 只允许存在于本地或受保护的运维环境，绝不能加 `VITE_` 前缀、提交到 Git、写入前端或粘贴到浏览器控制台。

### 邀请码

```bash
npm run admin -- invites generate --count 30 --expires-days 14 --note "首批邀请码"
npm run admin -- invites generate --count 1 --expires-days 7 --access-level admin --note "管理员"
npm run admin -- invites list
npm run admin -- invites check --code CR-ABCD-EFGH-2345
```

邀请码明文只在 generate 成功时输出一次；数据库只保存带 pepper 的哈希。list/check 不输出 hash 或访问 token。

### 私密内容组织

```text
private-assets/
├─ content/{records,people,materials,paper-pages,page-messages,page-supplements,media,quiz}/
├─ content/credits-page.json
├─ media/{scans,attachments}/
├─ metadata/legacy/
└─ backups/
```

记录、人物、资料、纸页、页箴言、页补充和媒体使用一次分配的 UUID v4。已有编号、旧文件名和原 DB 键由私有映射保留。正篇和续篇共用记录目录。纸页的 `members` 数组保存阅读顺序和跨页关系。原始扫描件与其离线压缩预览分开保存。详见[录入指南](docs/archive-maintenance.md)和[页箴言维护](docs/page-messages.md)。

### 本机维护控制台

在维护机运行 `npm run admin:console`，打开终端列出的本机地址，在启动终端输入网页配对码。档案录入、集注审核、审计发布共用一个控制台。审核和正式发布会写入所示目标，请先阅读[启动与操作指南](docs/admin-console.md)。原命令行入口保留。

### 内容治理、发布与回退

```bash
npm run archive -- references check
npm run content:audit
npm run content:plan
npm run content:publish
npm run admin -- resume --snapshot '<快照目录>' --confirm-resume
npm run admin -- rollback --snapshot '<快照目录>' --confirm-rollback
```

`content:audit` 离线运行。`content:plan` 读取配置的目标项目，将审核差异与源及目标状态绑定。`content:publish` 创建完整备份，验证不可变媒体，再在一个数据库事务中应用实际差异。确认删除数据库行时另传 `--confirm-deletions`。中断后以同一快照恢复。回退在比较当前行后应用反向差异，保留后来合法档案。旧 Storage 对象单独审查、单独授权清理。详见[档案内容治理与发布流程](docs/content-governance-and-publishing.md)及[生产切换顺序](docs/archive-cutover.md)。

### 会话与限流运维

```bash
npm run admin -- sessions overview
npm run admin -- sessions list
npm run admin -- sessions revoke --id <UUID> --confirm-revoke
npm run admin -- sessions revoke-all --confirm-revoke-all
npm run admin -- attempts cleanup --confirm-cleanup
```

查询结果不包含访问 token、token hash 或来源 hash；撤销与清理都需要显式确认参数。更完整的判断标准见 [访问权限安全模型](docs/access-security-model.md)。

## 部署

正式入口为 GitHub Pages <https://yippeeyi.github.io/class/>。Supabase 负责数据与资源授权。

### GitHub Pages

`.github/workflows/deploy-pages.yml` 对指向 `main` 的 PR、`main` 推送和手动触发执行 `npm ci`、doctor、typecheck、lint、Node 回归、Playwright Chromium 布局回归和 build。CI 只验证及保存构建产物。正式部署使用独立的 `publish-pages.yml` 和获批 SHA 对应的产物。构建根据统一受保护路由表为每个正式路径生成空应用入口（如 `qb/index.html`），并生成 `404.html` 处理未知路径；深层路径首次访问及刷新不再依赖 HTTP 404。Vite 根据 `GITHUB_REPOSITORY` 自动设置项目子路径，BrowserRouter 使用同一 `BASE_URL` 作为 basename。

首次部署需在仓库 `Settings → Pages → Build and deployment` 选择 GitHub Actions。

GitHub Pages 不允许仓库配置任意 HTTP 响应头，因此 `frontend/index.html` 内置 CSP 与 referrer policy，覆盖脚本、连接、图片、表单、frame、worker、object 和 base URL 等浏览器可由文档策略控制的边界。HSTS、`frame-ancestors`、nosniff、Permissions-Policy、COOP 和 Origin-Agent-Cluster 只能由托管平台作为响应头设置，这些响应头由 GitHub Pages 平台控制；这项平台差异不能通过客户端脚本补偿。


## 维护约定

- 禁止直接编辑 `frontend/src/components/ui/`；通过业务组合、`className`、variant、设计 token 或公共业务组件扩展。
- 不要为了视觉重构改变记录编号、日期、人物关系、题目抽样、hidden 权限或上传数据规则。
- 不要恢复 HTML 字符串渲染、原生控件模拟、后台签名 URL 定时刷新、跨页面无关数据预取或 hidden 持久缓存。
- 新增异步操作必须同时处理 loading、disabled/aria-busy、empty、error 和可重试状态；图片失败必须有界。
- 生产数据行为以 `services/data.ts`、`features/quiz/quiz-engine.ts`、`lib/markup.ts`、SQL 与管理脚本为准；修改规则时同步更新测试和本文档。
- `.env`、`private-assets/`、邀请码、service role key、访问 token 和管理命令输出不得提交到 Git。
- 发布前至少执行 `npm run check`、`npm run test:layout` 和 `npm run test:app`；CI 会为 PR 安装 Chromium，执行无需私密源数据的检查及两套浏览器回归。正式发布还需检查 GitHub Pages 正式入口，并完成普通/管理员合法 token 的完整人工回归。

### URL 彩蛋 `/qb`

`/qb` 复用普通邀请码 AccessGate，无任何正常页面导航入口。图片配置为 `frontend/src/lib/qb-asset.json`；图片尚未提供时 `ready=false`，页面显示统一空状态且不请求图片。接入步骤及资源权限见 [QB 图片接入](docs/qb-image-operation.md)。
