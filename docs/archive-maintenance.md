# 《编日史》日常维护与续篇录入指南

在仓库根目录运行命令。私有源位于 `private-assets/`，本地维护者负责录入。邀请码不能改写原档案。网站产生的集注使用[独立审核与备份流程](annotations.md)，不纳入 content:publish、resume 或 rollback。

## 新增记录

打开编辑器录入一条毕业后的数字记录：

```sh
npm run archive -- record new
```

填写正文并保存。工具生成 UUID v4，以该身份命名文件。默认篇章为续篇，来源为数字记录，可见性为普通。可指定 `--editor` 或使用环境变量 `EDITOR`。从现有文本录入时可用下列命令，把尖括号部分替换为实际资料：

```sh
npm run archive -- record new --body '<正文文本路径>' --date '<事件年月或日期>' --title '<标题>'
npm run archive -- record new --body '<正文文本路径>' --date '<完整事件日期>' --time '<时:分>' --written '<编写日期>' --author '<人物身份>' --note '<出处>'
npm run archive -- record new --chapter main --source digital
npm run archive -- record new --chapter continuation --hidden
npm run archive -- record new --chapter main --source paper --hidden
```

事件日期可以写成年、年月或完整日期，缺乏依据时留为 `null`。实际编写日期填入 `written_date`。作者、标题及出处均据实填写。数字补录依据事件所属时期选择篇章。编排用 `within_day_order` 指定同日位置；同日、同范围已有记录时顺次安排。日期本身构成原日记条目的记录使用 `record_kind: date_entry`。数字记录无需纸页关系。

新建时，工具按编辑器最终保存的事件日期与可见范围自动续排。手工指定 `--order` 时，重复位置会被拒绝。仅知年份或月份时保留原精度，不填假定的日期或时刻。查找可用 `npm run archive -- find 日期待考`，也可按出处、编写日期或记录类型查找。

## 查找和修改

```sh
npm run archive -- find '<人物、作者、标题、正文关键词、日期、篇章或 UUID>'
npm run archive -- record edit '<UUID>'
npm run archive -- record hide '<身份>'
npm run archive -- record unhide '<身份>'
```

查找人物时可输入姓名、别名、人物 ID 或人物 UUID。结果也列出此人署名、参与或在注解中被标记的记录。重名时请从人物文件名取得 UUID 再查询，核对后再编辑。维护命令直接读取本机私有源，输出可能涉及隐藏记录，请勿公开。

编辑时保留内部 UUID 和文件名。隐藏操作会一并拆除正文中的独立名言标记，保留原话及其他嵌套标记。重新设为普通后，名言须由维护者重新审定。所有主记录只使用永久 UUID。旧 R/H 专用链接已退役。原有日期文件名仅在管理员完整范围经服务端逐条解析。

## 接着写未保存成功的记录

用编辑器新建或修改记录时，如果改动已经写入编辑文件，但 JSON、日期、身份或编排序号校验失败，工具会提示草稿名。编辑器异常退出时也会检查已经写入的改动。没有改动就退出不会生成草稿。以下第二条命令中的 `.edit-A1b2C3` 需换成列表里的实际名称。

```sh
npm run archive -- record drafts
npm run archive -- record resume .edit-A1b2C3
```

列表只显示草稿名和最后修改时间（UTC）。恢复会重新打开编辑器，沿用原 UUID，成功写入后清除该草稿。若首次指定了 `--root`，两条命令也要指定同一目录。恢复新记录时按最终事件日期和可见范围重新计算自动位置，手工指定的序号仍需避免冲突。

草稿保存在本机 `private-assets/metadata/<草稿名>/record.json`，与正式源隔离，不进入查找结果、发布清单或 Git。`base.json` 保存核对用的身份和原文件摘要，请勿改写。若原记录已变更，先对照草稿和最新版，用 `record edit` 在新版上合入需要的文字。确认已另行保存或决定放弃后，只清理对应的草稿目录。编辑器尚未写入磁盘的文字无法由此恢复。`--body` 直接导入失败时请改正输入文件或参数后重试。

## 人物、图片和原件

正文沿用 `[[person:人物身份|姓名]]`、`[[record:永久UUID|可读文字]]` 等已有标记。先用 `find` 查找。附件先导入：

```sh
npm run archive -- media import '<原始图片或视频路径>'
npm run archive -- media import '<受保护原件路径>' --hidden
```

将返回的媒体 UUID 用于 `[[illu:UUID]]`、`[[video:UUID]]` 或记录的 `attachments` 项，如 `{"file":"UUID","name":"附件名称"}`。导入器检查文件头；历史副本和正式媒体单独保存。隐藏记录中引用的媒体按受保护内容处理。同一字节被普通和隐藏记录引用时，统一收紧权限。审计后检查普通正文中的引用是否仍然完整。

纸页编排只在 `content/paper-pages/<纸页UUID>.json` 的 `members` 数组编辑。成员的 `entity_id` 指向记录、页箴言或页补充，数组次序为阅读顺序。`role` 取 `whole`、`start`、`middle`、`end`。编辑跨页关系时，每页引用同一身份，完整正文保存在记录文件中。原件只关联真实扫描媒体。致谢的管理员附件由 `credits-page.json` 的 `admin_attachments` 引用。

新增纸页原件或更新转录关联后，可在 macOS 执行 `npm run archive -- media previews`。此命令从现有纸页原件离线生成最长边 1200 像素的 JPEG，分别保存在 `media/previews/` 并登记摘要，原件保留原字节。发布机可以直接使用这份已验证的私有预览副本。

## 审计、计划和备份

```sh
npm run archive -- references check
npm run content:audit
npm run test:archive
npm run test:archive-history
```

`content:audit` 在本机编译表、权限投影及媒体清单，可离线执行。`content:plan` 会读取已配置的目标数据库和 Storage，须先确认目标与当前授权。首先在隔离副本审查增删改、旧链接、普通和完整范围。正式切换须另获生产批准。发布快照、迁移前的原树、UUID 账本和裁决均属于私有资料；备份时和正式数据一同加密保存。不得将它们放进 Pages、公开附件或 Git。

正式批准后，按发布计划顺序准备和校验资源、应用行级差异、验收并保留回退期。删除数据库行另需明确确认删除清单。退休 Storage 对象的清理独立审批。发布中断且快照中已存待执行差异时，用 `npm run admin -- resume --snapshot <目录名> --confirm-resume` 继续同一操作。回退使用精确的反向差异；存在后来修改的行时先人工合并，保留新增加的合法档案。

发布预检要求目标具备 v2 写入契约、正确的日期类型和身份约束。带有服务器维护字段的差异请在私有审阅文件中核对。显式清空使用 JSON null。缺省字段保留服务器原值。对已占用的维护字段逐项确认后，另加 `--confirm-field-overwrites`，该选项与下发的计划指纹一起复核。
