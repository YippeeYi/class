# 书面记录页箴言和页补充

页箴言位于 `private-assets/content/page-messages/<UUID>.json`，页补充位于 `private-assets/content/page-supplements/<UUID>.json`。文件的 `id` 与文件名一致。旧文件名和编号由私有兼容映射保留。

- `page` 填实际纸页号。页补充的 `supplement_index` 保留本页补充编号。
- `content` 填原文，`author` 填已确认的人物身份。缺乏依据的作者可留空。
- `annotation` 文本沿用正文的嵌套标记。空注解不显示入口。
- `hidden` 明确设置为布尔值。具有独立名言标记的隐藏正文须拆除名言外壳，保留原话和其他嵌套标记。
- 在对应纸页 JSON 的 `members` 数组按真实阅读顺序引用 `entity_id`。同页插入及补记的位置以这个数组为准。

隐藏的箴言和补充只在管理员完整模式显示。普通记录流与书面模式用同一可见性规则。改动后运行 `npm run archive -- references check` 和 `npm run content:audit`。纸页模型和权限细节见[日常录入指南](archive-maintenance.md)。
