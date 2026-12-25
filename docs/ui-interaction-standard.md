# 全站 UI 交互反馈规范

本规范是业务页面的统一交互基线。`frontend/src/components/ui` 是只读的 shadcn/ui 组件目录；
业务页面只要已有对应 shadcn 组件，就必须组合该组件及其官方 API，不自制基础控件；跨页面语义确实相同且
需要锁定 variant、尺寸或反馈契约时，可以增加轻量业务封装，但不得复制底层状态机。

## 1. 组件使用边界

- 按钮、输入框、文本域、选择器、单选、多选、开关、标签页、菜单、弹窗、抽屉、提示、表格、卡片、
  骨架屏、空状态、分页及侧边栏优先直接使用 `@/components/ui/*`。
- `frontend/src/components/archive/interaction.tsx` 只保留 shadcn 没有覆盖的业务表面与文本链接样式，
  不导出 Button、variant 或基础交互状态机。
- `FilterToggle` 是持久筛选的项目级语义组件：内部只组合 shadcn `Toggle`，统一 outline variant、默认尺寸、
  pressed、focus 与 disabled 契约；记录、人物、搜索、答题不得各自改用 Button 模拟同一语义。
- 业务组件可以组合 shadcn 组件，但不得复制 shadcn 已有组件、修改 shadcn 源码或绕过其可访问性语义。
- 原生元素只用于没有对应 shadcn 语义的正文、媒体画布、图表与必要的结构元素。

## 2. 状态标准

- Default：使用主题 token，不额外改变布局或创建装饰层。
- Hover：仅在精细指针设备生效；使用轻微背景、边框或文字色变化，不移动、抬升或缩放真实命中区。
- Pressed：按钮在 82ms 内以合成层缩放至约 `0.985 × 0.97` 并下移 `0.75px`，210ms
  平滑恢复；不得改变盒模型、命中区或周围布局。Disabled、Loading 不执行正常按压反馈。
- Focus：保留 shadcn 的 `focus-visible` ring，键盘操作不得依赖 Hover 才可见。
- Selected：由组件自身的 `data-state`、`data-active`、`aria-selected`、`aria-pressed` 或业务语义类表达；
  紧凑分段模式切换与全局 Sidebar 导航可以增加一个不接管状态的共享选中层。
- Disabled/Loading：同时阻止重复操作并保持可读；异步按钮设置 `disabled` 与 `aria-busy`，使用 shadcn Spinner。
- Invalid/Success：只使用对应语义色，不借用普通 Hover 或 Selected 状态。

## 3. 动效 token

| Token | 值 | 用途 |
| --- | --- | --- |
| `--interaction-duration-fast` | 120ms | 菜单项与轻量提示 |
| `--interaction-duration-press-in` | 82ms | 按下反馈 |
| `--interaction-duration-release` | 210ms | 松开恢复 |
| `--interaction-duration-standard` | 160ms | 常规控件反馈 |
| `--interaction-duration-slow` | 200ms | 内容与较大区域反馈 |
| `--interaction-duration-scene` | 500ms | 记录跳转高亮淡出 |
| `--interaction-ease-standard` | `cubic-bezier(0.2, 0, 0, 1)` | 全站统一缓动 |

- 场景时长不得用于按钮、菜单或连续选择操作。
- 点按侧栏字标、收起后的“日”字图标或手机顶栏字标时，整张海报自上向下覆盖当前页面。侧栏的导览直接进入“历史上的今天”所在页。未选中的导航项在悬停或键盘聚焦时显示短红斜条。切换时旧蓝条向左收起，新蓝条从左向右展开。
- 从其他页面进入记录时，默认显示全部篇章，两支箭头从朱红菱形向两端绘线。指定篇章、定位记录和恢复阅读位置时保留原目标。切换到正篇时向右绘线，续篇向左绘线，正文保持原位。
- 封面目录的关闭按钮与目录入口共用尺寸和位置，列表单独滚动。
- 内容页左下角的多边形和圆点共用 SVG 坐标系，切页时从当前轮廓原位变形，可以通过移动指针、滚动或触摸触发，不依赖页内选择按钮。图形只使用侧栏或页角留白，展开和收起时与侧栏同步过渡。
- 背景向右上方连续移动。斜带与水平线成 35°，在视口外起止。密点阵与等宽等距的浅朱红实心平行四边形交替出现，组间保留大片留白。切页时从当前速度平滑提速，再回到每秒约 11 像素。筛选和排序不重置背景位置。
- 小圆点、圆环和菱形按屏幕刷新节奏逐帧更新，沿不同方向以每秒约 14–21 像素匀速移动，完全移出画面后才从另一侧进入。每次与斜带相交时随机决定前后层次，穿过期间保持不变。所有装饰都在正文后方。
- 筛选、补齐年月和排序不触发跨页转场。正文和控件不使用循环动画。禁止新增 `transition-all`、弹跳、果冻效果或与 token 冲突的任意时长。
- `prefers-reduced-motion: reduce` 下停止非必要动画，并将必要状态切换压缩为近即时反馈。

## 4. 选择控件

- Tabs 直接使用 shadcn `Tabs`、`TabsList`、`TabsTrigger`、`TabsContent`。记录模式、人物记录模式和
  统计指标通过 `SegmentedTabsList` 组合这些原语，只扩展原有的共享选中层移动，不复制 Tabs 状态机。
- RadioGroup、Checkbox、Switch 和 ButtonGroup 使用对应 shadcn 组件；跨页面持久筛选使用
  `FilterToggle` 组合 shadcn Toggle。一次性命令、单选导航和答题答案仍使用 Button，不混入筛选语义。
- 分段模式选中层读取真实 TabsTrigger 布局边界，以 200ms 标准缓动移动；快速连续选择从当前可见位置
  继续且始终只保留一个动画，Reduced Motion 下即时落位。
- 快速连续选择应立即更新业务状态，不等待动画结束。

## 5. 方框风格

- 正式版本不再保留独立方框风格设置；全部圆角来自 shadcn `--radius` 与 `--radius-sm/md/lg/xl`，业务布局只选择对应 utility。
- 原生滚动条与 shadcn `ScrollArea` 的滑块使用相同的静止、精细指针 Hover 和 Pressed 颜色层级；
  只改变绘制颜色，不改变滑块尺寸或滚动位置。
- 圆角方框采用普通 Card、Border、Background 与状态 token，不附加模糊、折射、透光、跟随高光、
  流动、融合、焦散或额外材质层。
- 原生 scrollbar 与 shadcn `ScrollArea` 共用 `--scrollbar-edge-inset` 和 `--scrollbar-thumb-radius`。

## 6. Sidebar

- 应用侧边栏直接使用 shadcn `SidebarProvider`、`Sidebar`、`SidebarHeader`、`SidebarContent`、
  `SidebarGroup`、`SidebarGroupContent`、`SidebarGroupLabel`、`SidebarMenu`、`SidebarMenuItem`、
  `SidebarMenuButton`、`SidebarFooter`、`SidebarTrigger`、`SidebarRail` 与 `SidebarInset`。
- 展开、icon collapse、移动端 Sheet、快捷键、Tooltip、active、focus、hover 与 Rail 交互由官方组件负责。
- 业务层只提供导航数据、路由 active 判断、预加载、登出逻辑，以及位于官方 `SidebarMenuButton`
  背后的单一共享选中层；不得另建折叠状态机、宽度动画或自定义 Rail。
- Sidebar 右边界只由官方 Sidebar 容器绘制；`SidebarInset` 不得重复绘制相邻边线，Rail 保留命中区但
  不产生第二条错位边界。

## 7. 业务交互补充

- 可点击业务卡片与列表项使用 `interactiveSurfaceVariants`，但内部基础结构仍组合 shadcn Card 等组件。
- 文本链接使用 `textLinkClassName`；纯展示内容不得使用 pointer 光标。
- 图片查看器直接组合 shadcn Dialog，保留其焦点管理、关闭语义与滚动锁定。
- 注释和插图浮层在包含触发器的滚动祖先发生纵向位移时关闭，避免浮层与锚点错位。

- 人名链接将点线与实线的透明度绑定到同一个 `--link-emphasis`。精细指针 Hover 与 Focus-visible 共用标准 160ms 缓动，离开可反向，减少动效时即时切换。避免给嵌套公式另加底边。用截图验证线宽，用行盒验证没有跳动。
- 名言卡片中的黑幕保留揭示反馈，点击文字或聚焦后按 Enter 跳转到原记录。内嵌链接和注释仍独立操作。原文中同一句名言的幕外链接联动，悬浮黑幕时幕内链接也变实线，相邻名言互不影响。
- 导览的模式提示与“小提示”并存。退出使用原 Button。比较开启前、开启后和退出后的控件坐标，窄屏允许滚动到页尾。
- 双栏导览的历史标题与「隐藏脏话」标题齐平，预选框上下沿分别对齐右栏两个入口的外沿。优先调整预览行距，保持功能区和右栏尺寸。单栏保留原有留白。分别悬浮三个入口，核对内容位置、按压与焦点环。

## 8. 图片加载与缓存

- 手写页预览与原件分别取址，优先读取已登记的缩略图，缺少缩略图时回退到原件。
  其他私有图片的宽度和质量提示不触发服务端缩放，预览和放大共用同一有效的受保护地址。
  共享 `ImageViewer` 在原图就绪前保留可用的预览，原图加载失败时仍能重试。
- 私有媒体统一通过 `signAssetUrl` 和受保护的同源临时地址读取。相同请求复用运行中的 Promise
  和仍有效的地址。访问权限清理或页面退出时清空私有运行时缓存，不将临时地址写入持久存储。
- 优先加载视口内的预览和主动打开的大图，相邻页预取使用低优先级。
- 所有媒体框在请求前提供已知宽高、数据库尺寸、持久尺寸缓存或稳定后备比例，禁止因图片加载导致明显
  布局跳动。

- 普通失焦不清除媒体。当前会话与已核准版本未变时，聚焦、重新可见及恢复事件合并复核，既有授权只持续到原期限。网络错误不能续期。真正离开文档、授权过期、凭据变动或撤权应清理句柄。刷新只从会话存储读取与当前授权起始时间匹配的模式意愿，先经过访问门禁和完整权限校验。

## 9. 图表与答题反馈

- 图例高亮以整个图例容器为交互边界：进入新项目时切换，经过项目间距时保留上一个项目，只有指针
  离开完整图例区域后才清除。键盘焦点独立保留，不能被一次无关的 Pointer Leave 擦除。
- 同一组图例统一复用 `usePersistentHighlight`，不在每个图例按钮上分别实现 Leave/Blur 清空逻辑。
- 饼图只用透明度与边界色表达关联高亮，不放大扇形、不改变半径或布局；图表数据切换时同步清理旧高亮。
- 答题提交结果由一个 `result` 状态同时驱动题卡边界、题目内容底色、答案控件、提交按钮与固定页脚，
  正确和错误使用主题语义 token。结果动画只执行一次短距离淡入，不能阻塞“下一题”。
- 最终答案提交使用同步锁防止快速重复计分；隐藏题的长度错误、部分正确与重试仍属于可继续输入状态，
  不得错误锁定或提前累计分数。

- 记录 annotation 字段使用非模态 shadcn Popover，沿用注解标记的方框样式，完整调用 MarkupContent。父容器滚动时关闭；浮层自身可滚动，嵌套图片继续由统一查看器处理。

## 10. 书册标识与阅读版式

- `ChronicleLogo` 使用 `public/favicon.svg` 中的朱红底、日字与指针。浏览器小图标、触屏图标、
  应用清单图标都从同一母版导出。`ChronicleWordmark` 是随文字颜色变化的矢量字标。
  在紧凑位置保留图标，链接名称仍要说明目的地。正篇沿用 `BookOpen`，续篇沿用 `Send`。
- 标题使用 `font-heading`，书页正文使用 `--font-book` 指定的本机衬线字族。界面文字用
  `font-sans`。正文以 `text-reading` 的 1.9 倍行高为基准，计数与日期用等宽数字。
- 全站统一使用纸色、朱红、群青和墨色。记录之间只用左侧短楔形分隔，楔形沿用 `--rule`，
  跳转高亮时与底色一起变色。危险操作仍用 `--destructive`。
- 常规页面复用 `PageHeading` 注册标题，主内容只保留一个一级标题。顶栏高 4rem，宽度达到
  640px 时由 `PageHeaderActions` 把同一组操作放入顶栏，窄屏放在正文之前。
  横向留白随断点使用 `px-3.5 sm:px-6 lg:px-9`，抽屉与侧栏切换沿用 Sidebar 的 768px 断点。
- 记录栏宽度达到 43rem 时日期与正文分栏。倾斜的月日和小号年份共用一行，署名和操作紧随其下。
  窄栏先列日期再读正文。
  数字书页正文最大宽度为 44rem。长表格、插图和注解按所在栏宽度适配，不能拉宽正文。
- 目录、统计图和可点击整行都需实测键盘操作。关闭目录或大图后应能找到焦点，图表不能只靠悬停
  传达数值，日历缩写应配合完整日期和数量。加载、失败和重试时保留已有操作的位置。
