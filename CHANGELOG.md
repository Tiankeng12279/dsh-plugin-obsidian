# 更新日志

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.0.0] - 2026-12-05

首个发布版。

### 新增

**工具（7 个）**

- `obsidian_search` — 全文 / 标签 / 目录 / frontmatter 字段过滤，返回标题、路径、状态、标签、正文片段
- `obsidian_read` — 读整篇或只读某个二级标题下的段落
- `obsidian_write` — 写入或追加，默认 `dryRun` 只回报将要写什么
- `obsidian_links` — 出链、反链、二跳关系
- `obsidian_orphans` — 找没有反链也没有标签的孤儿笔记
- `obsidian_index` — 生成 `INDEX.md`
- `obsidian_scan` — 从任意目录捞候选文档，按「值得沉淀」分档，主动过滤构建产物和备份

**界面**

- 左侧导航栏书本图标 → 主面板：左树右文，可折叠、可搜索、多标签
- 右侧栏「开始」页卡片 → 独立树视图，可直接拖拽笔记到对话输入框
- 拖拽引用：把笔记拖进 composer，插入 `@path` 或 `@"path with space"`

**技能（2 个）**

- `kb` — 任务开始前先查知识库
- `distill` — 把对话沉淀成笔记，写入前强制查重

**同步**

- GitHub 同步按钮，两阶段确认，push 前显示将要推送的提交

**安装**

- `setup.mjs` 四个命令：`check` / `detect` / `write` / `verify`
- 配置写进 profile patch（`~/.dsh/profiles/<名>/cordis.patch.yml`），这是 DSH 真正读取的位置
- 写配置时只替换 `id: obsidian` 那一条，其他条目和注释保留，改前自动备份
- `register.mjs` 建 junction 并登记到 profile

### 设计要点

- **路径锁在 vault 内**，`../` 穿越一律拒绝
- **写操作默认 dryRun**，沉淀知识是低频高价值动作，值得多一次确认
- **`INDEX.md` 不参与检索**，它复述所有 frontmatter，参与会导致搜任何词都命中自己
- **链接三种身份都认**：文件名、相对路径、frontmatter `title`
- **标签必须「长得像标签」**：数字开头的一律不算，否则 `#47` 这类行内编号会污染检索
- **零运行时依赖**：frontmatter 手写解析，Markdown 渲染器自带

### 已验证

- 11 个测试文件，468 项断言，全部离线跑（不碰真实 vault、真实 profile、GitHub）
- 在干净环境（假 home、假 profile、假 vault）走完整安装流程

[1.0.0]: https://github.com/Tiankeng12279/dsh-plugin-obsidian/releases/tag/v1.0.0
