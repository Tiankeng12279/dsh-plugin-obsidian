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

```bash
node D:/solo/dsh-plugin-obsidian/test/run.mjs           # 17 项：核心六工具
node D:/solo/dsh-plugin-obsidian/test/multi-source.mjs  # 10 项：多来源 + 扫描
```

## 已验证

- 七个工具全部注册成功，两套测试 **29/29 通过**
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
- 注册进 desktop profile，junction 指向 `D:\solo\dsh-plugin-obsidian`

未验证：重启后 DSH 内的实际工具调用（需人工重启一次）。

## 已经沉淀的种子

主库 `D:\solo\kb` 现有 7 篇，其中 3 篇是从外设工作区提炼的索引卡：

| 笔记 | 指向原文 | 为什么做成卡而不是复制 |
|---|---|---|
| `ikbc-K99-HID协议` | 43 KB / 12 节 | 原文是完整手册，卡里只留"要改 X 读第几节" |
| `8bitdo-手柄逆向` | 77 KB / 11 节 | 含 §9 对旧文档的订正，卡片把这个坑标出来 |
| `xiberia-电量协议` | 36 KB / 6 节 | 6 节里只有 §2/§3/§5 可操作 |

**大文档不复制，做索引卡。** 复制会让知识库变成第二份原文仓库，索引卡才是"下次怎么用"。
