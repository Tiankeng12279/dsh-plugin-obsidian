# dsh-plugin-obsidian

[![npm](https://img.shields.io/npm/v/dsh-plugin-obsidian.svg)](https://www.npmjs.com/package/dsh-plugin-obsidian)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D18-339933.svg)](https://nodejs.org)

让 DSH 直接操作 Obsidian vault（就是一个 Markdown 文件夹，**不需要 Obsidian 在运行**）。

装上之后，模型可以自己检索知识库、读笔记、把分析结论沉淀成常青条目、查双链关系、清理孤儿笔记。

```bash
npm install dsh-plugin-obsidian
```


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
@"D:/notes/MyVault/常青/某个笔记.md"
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

> **给 agent 的说明**：这一节是写给你执行的，不是给人读的。
> 按顺序做完，每步都有验收。**第 2 步必须问用户，不能自己猜路径。**

### 先搞清配置写在哪

DSH 的配置**分层加载**，优先级从低到高：

| 层 | 位置 | 谁改 |
|---|---|---|
| bundle patch | 插件包里 `cordis.patch.example.yml` | 作者，只放默认值 |
| **profile patch** | `~/.dsh/profiles/<名>/cordis.patch.yml` | **用户，`setup.mjs write` 写这里** |
| home patch | `~/.dsh/cordis.patch.yml` | 用户，全局 |

**改插件目录里的 yml 不生效**——它只是发布时带的默认值，会被 profile patch 覆盖。
`setup.mjs write` 写的是 profile patch，那才是生效的位置。

`setup.mjs` 提供这些命令：

```bash
node setup.mjs check      # 体检：环境、配置、vault、注册状态
node setup.mjs detect     # 找候选 vault（--json 机器可读，--root 指定搜索根）
node setup.mjs write      # 写配置进 profile patch
node setup.mjs verify     # 验证配置指向的 vault 能用
node setup.mjs profile    # 打印当前操作的 profile 目录
```

全局参数 `--profile <目录>` 可指定 profile，默认 `desktop`。

### 第 1 步：体检

```bash
cd <插件目录>
node setup.mjs check
```

**退出码 0 = 已装好，1 = 还没装好。** 输出长这样（未安装）：

```
node        v24.19.0
包名        dsh-plugin-obsidian
插件目录    D:\solo\dsh-plugin-obsidian
profile     C:\Users\you\.dsh\profiles\desktop
配置        没有（C:\Users\you\.dsh\profiles\desktop\cordis.patch.yml）
已注册      否
就绪        否
问题        profile patch 里没有 obsidian 配置，跑 setup.mjs write --vault <路径>
问题        插件没链接进 profile，跑 register.mjs
问题        profile 的 package.json 没声明依赖，跑 register.mjs
问题        profile 的 dsh.profile.bundles 里没有这个包，跑 register.mjs
```

看到 `就绪 是（重启 DSH 即可用）` 才算装完，**不用继续往下走**。

### 第 2 步：问用户知识库在哪

**必须问。** 知识库是一个装满 `.md` 的目录（通常有 `.obsidian` 子目录）。

用户说不清时，帮他找：

```bash
node setup.mjs detect
```

```
候选 vault（按可信度排序）：
  C:\Users\you\Documents\ObsidianVault
    42 篇 .md，有 .obsidian
```

只扫用户主目录（含 `Documents`）一层，**不碰任何写死的绝对路径**——
所以不会认错人。vault 在别处时用 `--root` 指定：

```bash
node setup.mjs detect --root D:/我的资料
```

**把候选念给用户确认**，不要自己挑一个就写进去。

### 第 3 步：写配置（内部会先验证）

```bash
node setup.mjs write --vault "<用户确认的路径>"
```

`write` **写之前会先验证**这个目录确实是 vault，不合格就不写、退出码 1。

成功：

```
✓ 写入 C:\Users\you\.dsh\profiles\desktop\cordis.patch.yml
  vaultPath: D:\notes\MyVault（42 篇 .md）
  只读来源：无
```

失败（退出码 1，什么都没改）：

```
vault 不可用：D:\随便写的
原因：目录不存在
```

三种失败分别处理：

| 原因 | 怎么办 |
|---|---|
| `目录不存在` | 问用户是不是打错了，或要不要新建 |
| `这个目录里没有 .md 文件` | 提醒「这看起来不是知识库」，确认是否继续 |
| `这不是目录` | 用户给的是文件路径，要的是目录 |

**已有 profile patch 不会被写坏**：只替换/追加 `id: obsidian` 那一条，
其他条目和文件头注释都留着，改之前自动备份成 `.bak-obsidian`。

写完可以再验一次：

```bash
node setup.mjs verify
```

### 第 4 步：加只读来源（可选）

其他工作区里的文档，**能搜能读，但不能写**。不需要就跳过。

```bash
node setup.mjs write --vault "<路径>" \
  --source "参考资料=D:/docs/参考" \
  --source "笔记=D:/docs/笔记"
```

`--source` 可重复，格式 `名字=路径`。路径不存在会被跳过并提示。

### 第 5 步：注册

```bash
node register.mjs
```

**验收**：输出里有「重启 DSH 后生效」。

确认链接建好了：

```bash
node setup.mjs check     # 「已注册」应该是「是」
```

如果显示 `已注册 指向别处`，说明 profile 里链接的是另一个副本
（常见于在临时目录克隆一份来试），跑 `register.mjs` 重新指向即可。

### 第 6 步：告诉用户重启

插件在 DSH 启动时加载，**必须重启**。告诉用户：

> 重启 DSH 后生效。重启完左侧导航栏会出现书本图标，
> 右侧栏「开始」页会多一张知识库卡片。

### 出问题怎么办

| 症状 | 原因 | 修法 |
|---|---|---|
| 重启后没有书本图标 | 没重启 / 注册失败 | `node register.mjs`，看输出 |
| 面板空白、显示「读不到笔记」 | `vaultPath` 错 | `node setup.mjs check` 看 vault 状态 |
| 工具报「知识库目录不存在」 | 同上 | 同上，或重跑 `write` |
| 改了 `vaultPath` 不生效 | 改的是插件目录的 yml | 用 `setup.mjs write`，写的是 profile patch |
| `已注册 指向别处` | profile 链到别的副本 | 跑 `register.mjs` |
| 改了 `index.js` 没生效 | 模块代际在内存里 | `--uninstall` 再装 |
| `write` 说「vault 不可用」 | 路径错 / 目录里没 md | 问用户要正确路径 |

### 卸载

```bash
node register.mjs --uninstall
```

**不会删你的笔记**，只是从 profile 里摘掉链接。

### 从 npm 安装

已发布到 npm：<https://www.npmjs.com/package/dsh-plugin-obsidian>

```bash
npm install dsh-plugin-obsidian --registry=https://registry.npmjs.org
```

> 国内源（npmmirror）同步有延迟，装不到时加 `--registry=https://registry.npmjs.org`。

装好后进包目录跑安装：

```bash
cd node_modules/dsh-plugin-obsidian
node setup.mjs check
```

然后照上面的第 2 步往下走。

**注意**：`setup.mjs write` 和 `register.mjs` 要能写到
`~/.dsh/profiles/<名>/`。用全局安装（`-g`）时 profile 里的 junction
指向全局包目录，升级包之后要重跑 `register.mjs`。

## 配置

配置写在 **profile patch**：`~/.dsh/profiles/<名>/cordis.patch.yml`。

不要手改插件包里的 `cordis.patch.example.yml`——那只是发布时带的默认值，
DSH 读它作底，然后被 profile patch 覆盖。改了不生效。

用 `setup.mjs write` 写，它会：

- 只替换/追加 `id: obsidian` 那一条，**其他条目和注释都留着**
- 改之前自动备份成 `cordis.patch.yml.bak-obsidian`
- 写之前先验证 vault 可用，不合格就不写

| 字段 | 必填 | 说明 |
|---|---|---|
| `vaultPath` | ✅ | 知识库目录。支持 `~` 展开；反斜杠路径要加单引号 |
| `indexFile` | | 索引文件名，默认 `INDEX.md` |
| `ignore` | | 扫描时跳过的目录 |
| `sources` | | 额外只读来源，不需要就 `[]` |

路径三种写法都能用：

```yaml
vaultPath: D:/notes/MyVault            # 正斜杠，最省事
vaultPath: 'D:\notes\MyVault'          # 反斜杠必须加单引号
vaultPath: ~/Documents/ObsidianVault   # ~ 展开成用户主目录
```

`indexFile` 指定的文件**不参与检索**——它复述了所有 frontmatter，
参与检索会导致搜任何词都命中它自己。

改 `index.js` 后必须 `--uninstall` 再安装：已安装的包只链接目录，
但模块代际已在内存里，不重装不会加载新代码。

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

十一个测试文件，共 **471 项断言**，全部离线跑（不碰真实 vault、真实 profile 和 GitHub）：

```bash
cd <插件目录>
node test/run.mjs           #  18 项：核心六工具
node test/multi-source.mjs  #  12 项：多来源 + 扫描隔离
node test/render.mjs        #  19 项：Markdown 渲染器
node test/search.mjs        #   9 项：检索语义
node test/ui.mjs            #  80 项：面板结构、树、标签过滤
node test/routes.mjs        #  24 项：HTTP 路由
node test/scan.mjs          #  85 项：扫描 + 提示词生成
node test/sync.mjs          #  91 项：同步全流程（隔离 bare 仓库，约 2.5 分钟）
node test/skills.mjs        #  38 项：技能注册与分发
node test/drag.mjs          #  54 项：拖拽引用 + 右侧栏树
node test/setup.mjs         #  43 项：安装命令、profile patch 写入、新机器回归
```

一次跑完：

```bash
for f in run multi-source render search ui routes scan skills drag setup; do
  printf "%-14s " "$f"; node test/$f.mjs 2>&1 | tail -1
done
```

`sync.mjs` 在系统临时目录建本地 bare 仓库当 origin，**永远不碰真实仓库**。
`setup.mjs` 测试用临时目录造假 vault 和假 profile（靠 `DSH_HOME` 指向），
跑完自动清理，**不动你真实的 profile 和笔记**。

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
