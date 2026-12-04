# dsh-plugin-obsidian

让 DSH 直接操作 Obsidian vault（就是一个 Markdown 文件夹，**不需要 Obsidian 在运行**）。

装上之后，模型可以自己检索知识库、读笔记、把分析结论沉淀成常青条目、查双链关系、清理孤儿笔记。

## 为什么不是"对接 Obsidian"

Obsidian 没有必须调用的 API——vault 是纯文本目录。真正有价值的是**语义层**：

- frontmatter 字段（`title` / `symptom` / `tags` / `status` / `updated`）
- wikilink 与反链
- 标签

这三样靠 `grep` 拼不出来，靠向量库又会因为模型升级而失效。插件直接把这三样做成工具，vault 保持纯 Markdown，Obsidian 那边照常能打开、照常能编辑。

## 七个工具

| 工具 | 干什么 | 典型用法 |
|---|---|---|
| `obsidian_search` | 全文 + 标签 + 目录 + frontmatter 联合检索 | 按症状词搜「模组加载崩」；筛 `status: 已验证` |
| `obsidian_read` | 读一篇，可只取某个 `##` 节 | 只要「修法」那一段，不把整篇塞进上下文 |
| `obsidian_write` | 写/更新笔记，自动合并 frontmatter | 把本次分析结论沉淀成常青条目 |
| `obsidian_links` | 出链 + 反链 + 可选二跳 | 判断这篇被谁依赖、该不该合并 |
| `obsidian_index` | 生成 INDEX.md（Dataview 的零依赖替代） | 不装 Obsidian 插件也能有索引 |
| `obsidian_orphans` | 找无反链且无标签的死资产 | 定期跑，控制熵增 |
| `obsidian_scan` | 扫其他工作区，捞常青候选 | 298 篇散落文档里找出真正值得沉淀的 51 篇 |

## 界面

除了给模型用的工具，插件还在 DSH 里加了两块界面，**都是给人用的**。

### 主面板：仿 Obsidian 的阅读器

左侧导航栏点书本图标进入。布局照 Obsidian 原版：

```
┌──────────┬───────────────────────────────┐
│ 搜索框    │  笔记标题                      │
│ ─────    │  ─────────────────────        │
│ ▾ 常青    │  ## 症状                       │
│   · 笔记1 │  ## 判据                       │
│   · 笔记2 │  ## 修法                       │
│ ▸ 归档    │  ## 反例                       │
└──────────┴───────────────────────────────┘
```

- 文件树显示**文件名**（去掉 `.md`），目录带文件计数，可折叠
- 支持按文件名搜索、按标签过滤
- 点笔记在右侧渲染 Markdown（自带渲染器，不依赖外部库）
- 顶部有**扫描**按钮：把「找出可沉淀文档」的提示词填进输入框
- 顶部有**同步**按钮：两段式确认后推送到 GitHub

### 右侧栏：知识库 tab

「开始」页（右侧栏 guide tab）里有一张**知识库**卡片，点开是一个独立的树视图：

- 和主面板用同一个 `/list` 接口，内容永远同步
- 目录可折叠、文件可搜索
- **笔记可以直接拖进对话输入框**，变成 `@"绝对路径"` 引用

### 拖拽引用

从任意一处文件树（主面板或右侧栏）把笔记拖到输入框：

```
@"D:/知识库/DeepSeek/常青/mc-依赖冲突.md"
```

插入后光标停在引用后面，**只填不发**。

这里有个必须处理的细节：DSH 的引用解析正则是

```js
/(?<!\S)(@"[^"\n]+"|@[^\s]+)/gu
```

`(?<!\S)` 要求 `@` 前面是空白或行首。所以光标紧跟在已有文字后面时，
直接插 `@"..."` **不会被识别成引用**——前面必须补一个空格。

## GitHub 同步

面板上的同步按钮走两段式确认，防手滑：

1. 第一次点：显示将要推送的改动摘要（`/sync/status`）
2. 第二次点：真正推送（`/sync/push`）

安全约束：

| 约束 | 说明 |
|---|---|
| 不 force push | 永远不做 |
| 拒绝 `behind > 0` | 远端有新提交时先让你 pull |
| 拒绝冲突标记 | `UU/AA/DD/AU/UA/DU/UD` 一律拒绝 |
| 脱敏 | 错误信息里的 `gh[pousr]_*`、`x-access-token:` 会被替换 |
| `execFile` 不用 `exec` | 避免 shell 注入 |
| 退避重试 | 网络抖动时自动重试，附带人话提示 |

推送失败会给**可操作的建议**，不是甩一行 git 报错。比如代理没开时：

```
连不上 github.com。检查代理是否在运行（当前 http://127.0.0.1:7890）。
```

## 技能

插件自带两个技能，随插件一起分发，不依赖 `~/.dsh/skills`：

| 技能 | 什么时候触发 |
|---|---|
| `kb` | 遇到技术问题前先查知识库，避免重复踩坑 |
| `distill` | 把对话里有价值的部分整理成笔记 |

`distill` 的核心是**判断什么值得记**：

| 该记 | 不该记 |
|---|---|
| 踩过的坑 | 一次就成的事 |
| 反直觉的行为 | 官方文档里写着的 |
| 可复制的命令 | 纯配置值 |
| 失败的方案（为什么不行） | 对话过程本身 |
| 验证过的判据 | 未验证的猜测 |

还有一个容易忽略的规则：**写入前必须查重**。同一个坑记两遍比不记还糟——
以后检索出两条不一致的笔记，你不知道信哪条。

## 多来源：主库可写，外部只读

知识库不该只有一个目录。配置里可以挂任意多个 `sources`：

```yaml
sources:
  - name: 模组构建
    path: D:\模组构建
  - name: 外设驱动
    path: D:\外设驱动聚合
```

规则：

- **搜索/读取覆盖全部来源**，结果标注「只读来源「外设驱动」」
- **写入只能落主库**，`obsidian_write` 传 `source: 外设驱动` 会被直接拒绝
- **索引和孤儿判定只针对主库**——外部工程文档本来就不按 vault 规矩写，混进来只会污染
- **反链只在同一来源内计算**，不同 vault 的 wikilink 本来就不互通

这样你既能用一句话搜遍所有工作区，又不会把工程目录改乱。

## 关键设计

**1. 路径锁在 vault 内。** `../` 穿越一律拒绝，防止模型写飞。

**2. 写操作默认 dryRun。** `obsidian_write` 不传 `dryRun: false` 就只回报"将要写什么"。沉淀知识是低频高价值动作，值得多一次确认。

**3. INDEX.md 不参与检索。** 索引复述了所有 frontmatter，若参与检索则搜任何词都命中它自己。`loadVault` 按绝对路径排除。

**4. 链接三种身份都认。** Obsidian 的 `[[...]]` 可以指向文件名、相对路径、或 frontmatter `title`。只按文件名匹配会把按 title 写的链接误判成"未解析"——这是实测踩到的坑。

**5. frontmatter 手写解析，不引 yaml。** 只认 `key: value` 和 `key: [a, b]`，够用且不会和 DSH 依赖树打架。

**6. 扫描器会主动排噪音。** 构建产物（`out/` `dist/` `build/`）、备份（`backup_*` `_spark/`）、临时区（`.scratch/`）、清理记录一律过滤。实测 298 篇里滤掉 47 篇噪音，候选从 68 降到 51——**噪音不是知识，是过程的残渣**。

**7. 标签必须"长得像标签"。** 逆向报告里满是 `#47` `#8` 这类行内引用编号（`1.txt #47 起`），宽松正则会把它全当标签——一条笔记挂上几十个假标签，检索就废了。规则：数字开头的一律不算标签。这是实测踩到的第三个坑。

## 安装

```bash
node D:/solo/dsh-plugin-obsidian/register.mjs          # 安装
node D:/solo/dsh-plugin-obsidian/register.mjs --uninstall  # 注销
```

重启 DSH 生效。

## 配置

`cordis.patch.yml`：

```yaml
- insert:
    - id: obsidian
      name: '@local/dsh-plugin-obsidian'
      config:
        vaultPath: D:\知识库\DeepSeek
        indexFile: INDEX.md
        ignore: [.obsidian, .trash, node_modules, .git, build, .gradle]
        sources:
          - name: 模组构建
            path: D:\模组构建
          - name: YSM
            path: D:\YSM
          - name: 外设驱动
            path: D:\外设驱动聚合
          - name: 线缆显示器
            path: E:\模组制作\线缆连接显示器
```

改 `index.js` 后必须 `--uninstall` 再安装：已安装的包只链接目录，但模块代际已在内存里，不重装不会加载新代码。

## 笔记格式约定

```markdown
---
title: NeoForge 并行构造导致 HashMap CME
symptom: 模组加载崩 / ConcurrentModificationException / create 附属
tags: [minecraft, neoforge, 并发, 崩溃]
status: 已验证
updated: 2026-10-25
source: 故障分析报告-2026-10-25-createdeco并行加载竞态.md
---

## 症状
## 判据
## 修法
## 反例
```

`symptom` 是**检索主键**——人记得的是现象，不是机理。这条字段决定知识库能不能被找到。

## 测试

十个测试文件，共 **427 项断言**，全部离线跑（不碰真实 vault 和 GitHub）：

```bash
cd D:/solo/dsh-plugin-obsidian
node test/run.mjs           #  18 项：核心六工具
node test/multi-source.mjs  #  12 项：多来源 + 扫描隔离
node test/render.mjs        #  19 项：Markdown 渲染器
node test/search.mjs        #   9 项：检索语义
node test/ui.mjs            #  80 项：面板结构、树、标签过滤
node test/routes.mjs        #  21 项：HTTP 路由
node test/scan.mjs          #  85 项：扫描 + 提示词生成
node test/sync.mjs          #  91 项：同步全流程（隔离 bare 仓库，约 2.5 分钟）
node test/skills.mjs        #  38 项：技能注册与分发
node test/drag.mjs          #  54 项：拖拽引用 + 右侧栏树
```

一次跑完：

```bash
for f in run multi-source render search ui routes scan skills drag; do
  printf "%-14s " "$f"; node test/$f.mjs 2>&1 | tail -1
done
```

`sync.mjs` 在 `/tmp/kb-sync-test` 建本地 bare 仓库当 origin，**永远不碰真实仓库**。

## 已验证

- 七个工具全部注册成功
- `obsidian_search` 四维过滤（关键词 / tag / where / fm）实测正确
- `obsidian_read` 的 `section` 取节 + 缺失节列出可用标题
- `obsidian_write` 的 dryRun 默认、真写、append 保留原正文并合并 frontmatter
- `obsidian_links` 按 title 的链接能正确解析为出链/反链
- 路径穿越 `../../../etc/passwd` 被拒
- **跨来源搜索**命中外部工作区文档，结果标注「只读来源」
- **写入只读来源被拒绝**
- **索引不含外部文档**（隔离验证）
- **行内编号 `#47` 不被误判为标签**（回归测试）
- `obsidian_scan` 实测扫 4 个工作区 298 篇，滤掉 47 篇噪音，输出 51 篇候选并分档
- **拖拽引用**：拖进输入框生成 `@"绝对路径"`，前导空格规则有反证测试
- **「开始」页卡片**：右侧栏 guide tab 出现知识库入口
- **右侧栏树视图**：可折叠、可搜索、可拖拽，与主面板同源
- **Git 同步**：两段式确认、冲突拒绝、错误脱敏、退避重试全部实测
- 注册进 desktop profile，junction 指向 `D:\solo\dsh-plugin-obsidian`

## 踩过的坑（给后来的自己）

| 症状 | 原因 |
|---|---|
| 右侧栏 tab 显示「这类内容还没有可用的查看方式」 | 内容要注册到 `sidebar.right.pane.tab`，不是 `sidebar.right.tab.entry` |
| 卡片点了没反应 | 点卡片固定走 `openTab(kind)`，必须注册 tab type 才有响应 |
| `ctx.sidebarRightTabs` 是 undefined | 服务要在 `inject` 数组里声明，否则拿不到 |
| 树是空的 | `/list` 直接返回数组，不是 `{ notes }` |
| 空态文字贴在左上角 | `height:100%` 在 auto 高度父级里不生效，要包一层撑满的容器 |
| 引用插进去不生效 | 引用正则要求 `@` 前是空白或行首，紧贴文字时要补前导空格 |

## 已经沉淀的种子

主库 `D:\solo\kb` 现有 7 篇，其中 3 篇是从外设工作区提炼的索引卡：

| 笔记 | 指向原文 | 为什么做成卡而不是复制 |
|---|---|---|
| `ikbc-K99-HID协议` | 43 KB / 12 节 | 原文是完整手册，卡里只留"要改 X 读第几节" |
| `8bitdo-手柄逆向` | 77 KB / 11 节 | 含 §9 对旧文档的订正，卡片把这个坑标出来 |
| `xiberia-电量协议` | 36 KB / 6 节 | 6 节里只有 §2/§3/§5 可操作 |

**大文档不复制，做索引卡。** 复制会让知识库变成第二份原文仓库，索引卡才是"下次怎么用"。
