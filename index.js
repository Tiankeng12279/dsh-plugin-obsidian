/**
 * dsh-plugin-obsidian
 *
 * 让 DSH 直接操作 Obsidian vault（就是一堆 Markdown 文件夹，不需要 Obsidian 运行）。
 *
 * 注册的工具：
 *   obsidian_search    按关键词/标签/frontmatter 字段检索笔记
 *   obsidian_read      读一篇笔记（可选只读某节）
 *   obsidian_write     写/更新笔记（自动补 frontmatter，保留已有字段）
 *   obsidian_links     查一篇笔记的出链与反链
 *   obsidian_index     重新生成 INDEX.md（Dataview 的脚本替代品）
 *   obsidian_orphans   找出无入链/无标签的孤儿笔记
 *
 * 设计原则：
 *   - 只依赖 node 内置模块，零外部依赖，避免和 DSH 的依赖树打架
 *   - 所有路径强制限制在 vault 内，拒绝 .. 穿越
 *   - 写操作默认 dryRun，真要落盘必须显式传 dryRun=false
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'

import {
  parseFrontmatter,
  serializeFrontmatter,
  loadVault,
  loadAllSources,
  resolveLink,
  identityKeys,
  linksTo,
  resolveInVault,
  snippetOf,
} from './shared/vault.js'
import { registerRoutes } from './routes.js'
import { createSkillProvider } from './skills.js'
import { fileURLToPath } from 'node:url'

export const name = 'obsidian'

/**
 * Cordis 在 apply 之前会等这些服务就绪。
 * 缺了这条，apply 会在 ctx.tools 还没挂上时就被调用，
 * 第一个 ctx.tools.register 直接抛 TypeError，整段 apply 中断——
 * 7 个工具和 HTTP 路由一条都注册不上。
 */
export const inject = ['tools']

const DEFAULT_IGNORE = ['.obsidian', '.trash', 'node_modules', '.git']

/* ------------------------------------------------------------------ */
/* 工具定义                                                            */
/* ------------------------------------------------------------------ */

const SEARCH_SCHEMA = {
  type: 'object',
  properties: {
    query: { type: 'string', description: '全文关键词，空格分隔多个词（全部命中才算匹配）。留空则不过滤正文。' },
    tag: { type: 'string', description: '按标签过滤，可带 # 前缀。' },
    where: {
      type: 'string',
      description: '只搜某目录（相对 vault），如 "常青" 或 "归档/mc"。',
    },
    fm: {
      type: 'object',
      description: '按 frontmatter 字段精确过滤，如 {"status":"已验证"}。',
      additionalProperties: true,
    },
    limit: { type: 'integer', minimum: 1, maximum: 200, description: '最多返回几条，默认 20。' },
    snippet: { type: 'boolean', description: '是否带正文片段（默认 true）。' },
  },
  additionalProperties: false,
}

const READ_SCHEMA = {
  type: 'object',
  properties: {
    path: { type: 'string', description: '笔记路径（相对 vault，可省 .md）。' },
    section: { type: 'string', description: '只返回某个二级标题下的内容（标题文字，不含 ##）。' },
    source: { type: 'string', description: '指定只读来源名（配置里的 sources[].name）。省略则主库优先、再依次查各来源。' },
    maxChars: { type: 'integer', minimum: 200, description: '正文截断长度，默认 8000。' },
  },
  required: ['path'],
  additionalProperties: false,
}

const WRITE_SCHEMA = {
  type: 'object',
  properties: {
    path: { type: 'string', description: '笔记路径（相对 vault，可省 .md）。' },
    body: { type: 'string', description: '正文（不含 frontmatter）。' },
    frontmatter: {
      type: 'object',
      description: '要写入/覆盖的 frontmatter 字段；已有字段会保留，除非显式覆盖。',
      additionalProperties: true,
    },
    mode: {
      type: 'string',
      enum: ['overwrite', 'append', 'prepend'],
      description: '正文写入方式，默认 overwrite。append/prepend 保留原正文。',
    },
    dryRun: { type: 'boolean', description: '默认 true，只回报将要写什么；要真正落盘传 false。' },
    source: { type: 'string', description: '只能省略或传 "main"（主库可写；其他来源只读）。' },
  },
  required: ['path', 'body'],
  additionalProperties: false,
}

const LINKS_SCHEMA = {
  type: 'object',
  properties: {
    path: { type: 'string', description: '笔记路径（相对 vault，可省 .md）。' },
    depth: { type: 'integer', minimum: 1, maximum: 3, description: '反链展开层数，默认 1。' },
  },
  required: ['path'],
  additionalProperties: false,
}

const INDEX_SCHEMA = {
  type: 'object',
  properties: {
    out: { type: 'string', description: '索引输出路径（相对 vault），默认 INDEX.md。' },
    sortBy: {
      type: 'string',
      enum: ['updated', 'title', 'status'],
      description: '排序字段，默认 updated。',
    },
    dryRun: { type: 'boolean', description: '默认 false（索引是生成物，直接写）。' },
  },
  additionalProperties: false,
}

const ORPHAN_SCHEMA = {
  type: 'object',
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 200, description: '默认 50。' },
  },
  additionalProperties: false,
}

const SCAN_SCHEMA = {
  type: 'object',
  properties: {
    roots: {
      type: 'array',
      items: { type: 'string' },
      description: '要扫描的目录（绝对路径）。省略则用配置里的 sources。',
    },
    keywords: {
      type: 'array',
      items: { type: 'string' },
      description: '路径/标题里出现任一词就算常青候选。默认一套技术文档关键词。',
    },
    minBytes: { type: 'integer', minimum: 0, description: '小于这个体积的忽略（默认 800，滤掉空壳）。' },
    limit: { type: 'integer', minimum: 1, maximum: 300, description: '最多列几条，默认 80。' },
  },
  additionalProperties: false,
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

function renderSearch(rows) {
  if (rows.length === 0) return '没有匹配的笔记。'
  const out = [`找到 ${rows.length} 篇：`, '']
  for (const r of rows) {
    const tags = r.tags.length ? ` · #${r.tags.join(' #')}` : ''
    const status = r.fm.status ? ` · ${r.fm.status}` : ''
    const src = r.origin && !r.origin.primary ? ` · 只读来源「${r.origin.name}」` : ''
    out.push(`## ${r.fm.title || r.stem}`)
    out.push(`\`${r.rel}\`${status}${tags}${src}`)
    if (r.snippet) out.push('', `> ${r.snippet}`)
    out.push('')
  }
  return out.join('\n')
}

function renderLinks(target, outlinks, backlinks, depth, all) {
  const out = [`# ${target.fm.title || target.stem}`, `\`${target.rel}\``, '']
  out.push(`## 出链 (${outlinks.length})`)
  if (outlinks.length === 0) out.push('_无_')
  for (const l of outlinks) {
    const hit = resolveLink(all, l)
    out.push(hit ? `- [[${l}]] → \`${hit.rel}\`` : `- [[${l}]] _(未解析，可能是新笔记)_`)
  }
  out.push('', `## 反链 (${backlinks.length})`)
  if (backlinks.length === 0) out.push('_无_ ← 这是个入口笔记或孤儿')
  for (const b of backlinks) out.push(`- \`${b.rel}\` — ${b.fm.title || b.stem}`)
  if (depth > 1 && backlinks.length > 0) {
    out.push('', `## 二跳反链`)
    const second = new Set()
    const direct = new Set(backlinks.map((b) => b.rel))
    for (const b of backlinks) {
      const bk = identityKeys(b)
      for (const n of all) {
        if (n.rel === target.rel || direct.has(n.rel)) continue
        if (linksTo(n, bk)) second.add(n.rel)
      }
    }
    if (second.size === 0) out.push('_无_')
    else for (const s of second) out.push(`- \`${s}\``)
  }
  return out.join('\n')
}

function renderIndex(notes, sortBy) {
  const rows = notes.filter((n) => !n.rel.endsWith('INDEX.md') && !n.stem.startsWith('_template'))
  const key = (n) =>
    sortBy === 'title'
      ? (n.fm.title || n.stem).toLowerCase()
      : sortBy === 'status'
        ? (n.fm.status || 'zzz')
        : (n.fm.updated || '0000')
  rows.sort((a, b) => (sortBy === 'updated' ? String(key(b)).localeCompare(String(key(a))) : String(key(a)).localeCompare(String(key(b)))))

  const out = [
    '# 知识库索引',
    '',
    `> 由 dsh-plugin-obsidian 生成 · ${rows.length} 条 · 勿手改`,
    '',
    '| 标题 | 症状 | 标签 | 状态 | 更新 |',
    '|---|---|---|---|---|',
  ]
  for (const n of rows) {
    const title = n.fm.title || n.stem
    const symptom = n.fm.symptom || ''
    const tags = n.tags.map((t) => `#${t}`).join(' ')
    const status = n.fm.status || ''
    const updated = n.fm.updated || ''
    out.push(`| [[${n.stem}\\|${title}]] | ${symptom} | ${tags} | ${status} | ${updated} |`)
  }
  return out.join('\n') + '\n'
}

/* ------------------------------------------------------------------ */
/* 插件入口                                                            */
/* ------------------------------------------------------------------ */

export function apply(ctx, config) {
  // 配置里的路径支持 ~ 展开：手写 cordis.patch.yml 时写 ~/Documents/... 更省事。
  const expandHome = (p) => {
    const s = String(p ?? '').trim()
    if (!s) return s
    if (s === '~') return homedir()
    if (s.startsWith('~/') || s.startsWith('~\\')) return resolve(homedir(), s.slice(2))
    return s
  }

  const vaultPath = resolve(expandHome(config?.vaultPath ?? process.cwd()))
  const ignore = Array.isArray(config?.ignore) && config.ignore.length > 0 ? config.ignore : DEFAULT_IGNORE
  const indexFile = config?.indexFile ?? 'INDEX.md'

  // 只读外部来源：其他工作区里的文档，能搜能读，不能写。
  const extraSources = Array.isArray(config?.sources)
    ? config.sources
        .filter((s) => s && typeof s.path === 'string' && s.path.trim())
        .map((s, i) => ({
          name: s.name ?? `src${i + 1}`,
          path: resolve(expandHome(s.path)),
          primary: false,
        }))
    : []

  const sources = [{ name: 'main', path: vaultPath, primary: true }, ...extraSources]

  const opts = { vaultPath, ignore, indexFile, sources }

  /* ---------------- 自带 skill（kb / distill） ---------------- */
  // DSH 不扫描插件目录找 skill，必须显式注册 provider。
  // 拿不到 ctx.skills 就静默跳过：不影响工具和面板。
  try {
    const skillsDir = fileURLToPath(new URL('./skills', import.meta.url))
    const pluginRoot = fileURLToPath(new URL('.', import.meta.url))
    const registerSkillProvider = () => {
      if (!ctx.skills?.registerProvider) return
      ctx.effect(() =>
        ctx.skills.registerProvider(() =>
          createSkillProvider([skillsDir], pluginRoot, vaultPath),
        ),
      )
    }
    // skills 服务可能晚于本插件激活，和 webServer 一样处理
    if (ctx.skills) registerSkillProvider()
    else ctx.inject?.(['skills'], registerSkillProvider)
  } catch {
    /* skill 注册失败不影响其余功能 */
  }

  // vault 不存在时不要抛裸错误：模型看到「ENOENT」帮不上忙，
  // 人看到堆栈也帮不上忙。给一句能照做的话。
  const guard = () => {
    if (existsSync(vaultPath)) return
    throw new Error(
      [
        `知识库目录不存在：${vaultPath}`,
        '',
        '怎么办（任选一种）：',
        '  1. 在插件目录跑 node setup.mjs，按提示选目录；',
        '  2. 手动改 cordis.patch.yml 里的 vaultPath（模板见 cordis.patch.example.yml）；',
        '  3. 如果目录还没建，先建一个，往里放几个 .md。',
      ].join('\n'),
    )
  }

  /** 主库 + 只读来源，统一加载。 */
  const loadEverything = () => loadAllSources(sources, ignore, indexFile)

  /* ---------------- Web 面板路由（/api/obsidian/*） ---------------- */
  // 放在工具注册之前：路由和工具彼此独立，任何一边出问题都不该拖垮另一边。
  // webServer 可能比本插件晚激活：先试 ctx.get，拿不到再等 inject。
  // 拿不到就静默降级——工具照常可用，只是面板没数据。
  const wireRoutes = (target) => {
    try {
      const result = registerRoutes(target, { vaultPath, ignore, indexFile, sources })
      if (result.ok) {
        ctx.effect(() => () => {
          try {
            result.dispose?.()
          } catch {
            /* ignore */
          }
        }, 'obsidian: http routes')
      }
      return result
    } catch {
      return { ok: false, reason: 'registerRoutes 抛错' }
    }
  }

  if (typeof ctx.get === 'function' && ctx.get('webServer')) {
    wireRoutes(ctx)
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (childCtx) => {
      wireRoutes(childCtx)
    })
  } else {
    wireRoutes(ctx)
  }

  /* ---------------- search ---------------- */
  ctx.effect(() =>
    ctx.tools.register({
      name: 'obsidian_search',
      description:
        '在 Obsidian vault 里检索笔记。支持全文关键词、标签、目录、frontmatter 字段过滤，返回标题/路径/状态/标签/正文片段。' +
        '这是找知识的首选工具——比 grep 准，因为它理解 frontmatter 和 tag。' +
        '典型用法：按症状词搜（"模组加载崩"），按 status 过滤（{"status":"已验证"}），按标签归类（tag="minecraft"）。',
      parameters: SEARCH_SCHEMA,
      output: {
        schema: { type: 'object', properties: { result: { type: 'string' }, count: { type: 'integer' } }, required: ['result'] },
        render(_a, v) {
          return [{ type: 'text', text: String(v?.result ?? '(no output)') }]
        },
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        guard()
        const a = args ?? {}
        const words = typeof a.query === 'string' ? a.query.trim().split(/\s+/).filter(Boolean) : []
        const tag = typeof a.tag === 'string' ? a.tag.replace(/^#/, '') : null
        const where = typeof a.where === 'string' ? a.where.replace(/^\/+|\/+$/g, '') : null
        const fm = a.fm && typeof a.fm === 'object' ? a.fm : null
        const limit = Number.isInteger(a.limit) ? a.limit : 20
        const wantSnippet = a.snippet !== false

        let notes = await loadEverything()
        if (where) notes = notes.filter((n) => n.rel.startsWith(where + '/') || n.rel === where)
        if (tag) notes = notes.filter((n) => n.tags.some((t) => t === tag || t.startsWith(tag + '/')))
        if (fm) {
          notes = notes.filter((n) =>
            Object.entries(fm).every(([k, v]) => {
              const got = n.fm[k]
              if (Array.isArray(got)) return got.includes(v)
              return String(got ?? '') === String(v)
            }),
          )
        }
        if (words.length > 0) {
          notes = notes.filter((n) => {
            const hay = (n.rel + '\n' + n.body + '\n' + JSON.stringify(n.fm)).toLowerCase()
            return words.every((w) => hay.includes(w.toLowerCase()))
          })
        }

        notes.sort((x, y) => y.mtime - x.mtime)
        const rows = notes.slice(0, limit).map((n) => ({
          rel: n.rel,
          stem: n.stem,
          fm: n.fm,
          tags: n.tags,
          origin: n.origin,
          snippet: wantSnippet ? snippetOf(n.body, words) : null,
        }))
        return { result: renderSearch(rows), count: rows.length }
      },
    }),
  )

  /* ---------------- read ---------------- */
  ctx.effect(() =>
    ctx.tools.register({
      name: 'obsidian_read',
      description:
        '读一篇 Obsidian 笔记。可只取某个二级标题下的段落（section），避免把整篇塞进上下文。返回 frontmatter 与正文。',
      parameters: READ_SCHEMA,
      output: {
        schema: { type: 'object', properties: { content: { type: 'string' }, path: { type: 'string' } }, required: ['content'] },
        render(_a, v) {
          return [{ type: 'text', text: String(v?.content ?? '(no output)') }]
        },
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        guard()
        const a = args ?? {}
        const p = String(a.path ?? '').trim()
        if (!p) throw new Error('obsidian_read: path 不能为空')
        const norm = p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.md$/, '')

        // 先在主库找；找不到再依次查只读来源（rel 可能重名，用 source 参数可指定）。
        const wantSrc = typeof a.source === 'string' && a.source.trim() ? a.source.trim() : null
        const order = wantSrc ? sources.filter((s) => s.name === wantSrc) : sources
        let hit = null
        for (const src of order) {
          const full = resolveInVault(src.path, norm + '.md')
          if (existsSync(full)) {
            hit = { src, full }
            break
          }
        }
        if (!hit) {
          const avail = sources.filter((s) => existsSync(s.path)).map((s) => s.name).join(' / ')
          throw new Error(`读不到笔记：${norm}.md（已查来源：${avail}）`)
        }
        let text
        try {
          text = await readFile(hit.full, 'utf8')
        } catch {
          throw new Error(`读不到笔记：${relative(hit.src.path, hit.full)}`)
        }
        const { data, body } = parseFrontmatter(text)
        let content = body
        if (typeof a.section === 'string' && a.section.trim()) {
          const want = a.section.trim()
          const lines = body.split(/\r?\n/)
          const start = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, '').trim() === want)
          if (start < 0) {
            const heads = lines.filter((l) => /^##\s+/.test(l)).map((l) => l.replace(/^##\s+/, '').trim())
            throw new Error(`没有二级标题「${want}」。现有：${heads.join(' / ') || '(无)'}`)
          }
          let end = lines.length
          for (let i = start + 1; i < lines.length; i++) {
            if (/^##\s+/.test(lines[i])) {
              end = i
              break
            }
          }
          content = lines.slice(start, end).join('\n')
        }
        const max = Number.isInteger(a.maxChars) ? a.maxChars : 8000
        let out = ''
        if (!hit.src.primary) {
          out += `> 只读来源「${hit.src.name}」· \`${hit.src.path}\`\n\n`
        }
        if (Object.keys(data).length > 0) {
          out += '```yaml\n' + serializeFrontmatter(data).replace(/^---\n|\n---\n$/g, '').trim() + '\n```\n\n'
        }
        out += content.length > max ? content.slice(0, max) + `\n\n…（截断，原文 ${content.length} 字符）` : content
        return { content: out, path: relative(hit.src.path, hit.full).split(sep).join('/') }
      },
    }),
  )

  /* ---------------- write ---------------- */
  ctx.effect(() =>
    ctx.tools.register({
      name: 'obsidian_write',
      description:
        '写入或更新 Obsidian 笔记。会自动处理 frontmatter：已有字段保留，传入的字段覆盖。' +
        '默认 dryRun=true 只回报将写什么；确认无误后传 dryRun=false 落盘。' +
        '这是把「分析结论」沉淀成常青知识的入口——建议 frontmatter 至少带 title/symptom/tags/status/updated。',
      parameters: WRITE_SCHEMA,
      output: {
        schema: { type: 'object', properties: { result: { type: 'string' }, path: { type: 'string' }, written: { type: 'boolean' } }, required: ['result'] },
        render(_a, v) {
          return [{ type: 'text', text: String(v?.result ?? '(no output)') }]
        },
      },
      async execute(args) {
        guard()
        const a = args ?? {}
        const p = String(a.path ?? '').trim()
        if (!p) throw new Error('obsidian_write: path 不能为空')
        const body = String(a.body ?? '')

        // 写入只允许落进主库。传了 source 且不是 main 的，直接拒绝。
        if (typeof a.source === 'string' && a.source.trim() && a.source.trim() !== 'main') {
          throw new Error(
            `obsidian_write: 「${a.source.trim()}」是只读来源，不能写。要沉淀知识请写主库（不传 source 或 source="main"）。`,
          )
        }

        const full = resolveInVault(vaultPath, p.endsWith('.md') ? p : p + '.md')
        const rel = relative(vaultPath, full).split(sep).join('/')
        const mode = a.mode === 'append' || a.mode === 'prepend' ? a.mode : 'overwrite'
        const dryRun = a.dryRun !== false

        let existing = null
        if (existsSync(full)) {
          try {
            existing = await readFile(full, 'utf8')
          } catch {
            existing = null
          }
        }
        const prev = existing ? parseFrontmatter(existing) : { data: {}, body: '' }

        const fm = { ...prev.data }
        if (a.frontmatter && typeof a.frontmatter === 'object') {
          for (const [k, v] of Object.entries(a.frontmatter)) {
            if (v === null) delete fm[k]
            else fm[k] = v
          }
        }
        if (!fm.updated) fm.updated = new Date().toISOString().slice(0, 10)

        let nextBody
        if (mode === 'append') nextBody = prev.body.replace(/\s*$/, '') + '\n\n' + body
        else if (mode === 'prepend') nextBody = body.replace(/\s*$/, '') + '\n\n' + prev.body
        else nextBody = body

        const content = serializeFrontmatter(fm) + nextBody.replace(/\r\n/g, '\n')

        if (dryRun) {
          return {
            written: false,
            path: rel,
            result:
              `**dryRun** — 将写入 \`${rel}\`（${existing ? '更新已有' : '新建'}，mode=${mode}）\n\n` +
              '```markdown\n' +
              content.slice(0, 1200) +
              (content.length > 1200 ? '\n…' : '') +
              '\n```\n\n确认后传 `dryRun: false` 落盘。',
          }
        }

        await mkdir(dirname(full), { recursive: true })
        await writeFile(full, content, 'utf8')
        return {
          written: true,
          path: rel,
          result: `已写入 \`${rel}\`（${content.length} 字符，${existing ? '更新' : '新建'}，mode=${mode}）`,
        }
      },
    }),
  )

  /* ---------------- links ---------------- */
  ctx.effect(() =>
    ctx.tools.register({
      name: 'obsidian_links',
      description:
        '查一篇笔记的 wikilink 关系：出链（它引用了谁）+ 反链（谁引用了它）+ 可选二跳。' +
        '用来判断一篇知识笔记是否被别处依赖、以及它该不该被合并/拆分。',
      parameters: LINKS_SCHEMA,
      output: {
        schema: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] },
        render(_a, v) {
          return [{ type: 'text', text: String(v?.result ?? '(no output)') }]
        },
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        guard()
        const a = args ?? {}
        const p = String(a.path ?? '').trim()
        if (!p) throw new Error('obsidian_links: path 不能为空')
        const notes = await loadEverything()
        const stem = p.replace(/\.md$/, '').split('/').pop()
        const target = notes.find((n) => n.rel === p || n.rel === p + '.md' || n.stem === stem)
        if (!target) throw new Error(`vault 里没有这篇：${p}`)
        // 反链只在同一来源内计算：不同 vault 的 wikilink 本来就不互通。
        const sameScope = notes.filter((n) => n.origin?.name === target.origin?.name)
        const backlinks = sameScope.filter((n) => n.rel !== target.rel && linksTo(n, identityKeys(target)))
        const depth = Number.isInteger(a.depth) ? a.depth : 1
        return { result: renderLinks(target, target.links, backlinks, depth, sameScope) }
      },
    }),
  )

  /* ---------------- index ---------------- */
  ctx.effect(() =>
    ctx.tools.register({
      name: 'obsidian_index',
      description:
        '重新生成 vault 的 INDEX.md（标题/症状/标签/状态/更新五列表，标题是 wikilink）。' +
        'Obsidian 里装了 Dataview 的话可以不用它；不装就用它当零依赖索引。',
      parameters: INDEX_SCHEMA,
      output: {
        schema: { type: 'object', properties: { result: { type: 'string' }, path: { type: 'string' }, count: { type: 'integer' } }, required: ['result'] },
        render(_a, v) {
          return [{ type: 'text', text: String(v?.result ?? '(no output)') }]
        },
      },
      async execute(args) {
        guard()
        const a = args ?? {}
        const outRel = typeof a.out === 'string' && a.out.trim() ? a.out.trim() : indexFile
        const sortBy = a.sortBy === 'title' || a.sortBy === 'status' ? a.sortBy : 'updated'
        // 索引只收主库：外部来源是只读的工程文档，不该混进知识库索引。
        const notes = await loadVault(vaultPath, ignore, indexFile, { name: 'main', path: vaultPath, primary: true })
        const md = renderIndex(notes, sortBy)
        const full = resolveInVault(vaultPath, outRel)
        if (a.dryRun === true) {
          return { count: notes.length, path: outRel, result: '**dryRun**\n\n```markdown\n' + md.slice(0, 2000) + '\n```' }
        }
        await mkdir(dirname(full), { recursive: true })
        await writeFile(full, md, 'utf8')
        const listed = notes.filter((n) => !n.rel.endsWith('INDEX.md') && !n.stem.startsWith('_template')).length
        return { count: listed, path: outRel, result: `索引已生成 → \`${outRel}\`（${listed} 条，按 ${sortBy} 排序）` }
      },
    }),
  )

  /* ---------------- orphans ---------------- */
  ctx.effect(() =>
    ctx.tools.register({
      name: 'obsidian_orphans',
      description:
        '找出孤儿笔记：没有反链、且没有标签的笔记。这些是知识库里的死资产——要么补链接/标签，要么删掉。定期跑一次控制熵增。',
      parameters: ORPHAN_SCHEMA,
      output: {
        schema: { type: 'object', properties: { result: { type: 'string' }, count: { type: 'integer' } }, required: ['result'] },
        render(_a, v) {
          return [{ type: 'text', text: String(v?.result ?? '(no output)') }]
        },
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        guard()
        const a = args ?? {}
        const limit = Number.isInteger(a.limit) ? a.limit : 50
        // 孤儿判定只针对主库：外部来源本来就不是按 vault 规矩写的，报出来没意义。
        const notes = await loadVault(vaultPath, ignore, indexFile, { name: 'main', path: vaultPath, primary: true })
        const orphans = notes.filter((n) => {
          if (n.stem === 'INDEX' || n.stem.startsWith('_template')) return false
          // 有标签 → 不算孤儿
          if (n.tags.length > 0) return false
          // 被别的笔记链到（按 stem / rel / title 任一命中）→ 不算孤儿
          const keys = identityKeys(n)
          const inbound = notes.some((m) => m.rel !== n.rel && linksTo(m, keys))
          return !inbound
        })
        if (orphans.length === 0) return { count: 0, result: '没有孤儿笔记，vault 结构健康。' }
        const out = [`找到 ${orphans.length} 篇孤儿（无反链 + 无标签）：`, '']
        for (const n of orphans.slice(0, limit)) out.push(`- \`${n.rel}\` — ${n.fm.title || n.stem}`)
        if (orphans.length > limit) out.push('', `…还有 ${orphans.length - limit} 篇`)
        return { count: orphans.length, result: out.join('\n') }
      },
    }),
  )

  /* ---------------- scan（跨工作区捞常青候选） ---------------- */
  const DEFAULT_KEYWORDS = [
    '协议', '判据', '踩坑', '避坑', '逆向', '故障', '分析', '报告', '规格',
    '约束', 'constraint', 'known-issues', 'requirement', 'handoff', 'handover',
    'verification', 'architecture', 'design', '复盘', '指南', '手册', '清单',
    '已知问题', '问题', '兼容', 'compat', '冲突', 'matrix', 'api', '接入',
    'release', '发布', '构建', 'build', '部署', 'deploy', '配置', 'config',
  ]

  /**
   * 扫描时的噪音路径：构建产物、备份、临时区、清理记录。
   * 这些不是知识，是过程的残渣——列出来只会淹掉真正的候选。
   */
  const NOISE_RE =
    /(^|\/)(out|dist|build|node_modules|\.git|\.gradle|\.scratch|_spark|_build|target|bin|obj|coverage|tmp|temp|cache|\.cache|archive|backup[_0-9]*|\.trash)(\/|$)/i
  const NOISE_NAME_RE = /^(清理|cleanup|verify_report|校验报告|RELEASE_CHECKLIST)/i

  ctx.effect(() =>
    ctx.tools.register({
      name: 'obsidian_scan',
      description:
        '扫描任意目录（通常是其他 DSH 工作区），找出「值得沉淀进知识库」的文档候选：' +
        '按文件名/路径关键词 + 体积过滤，自动排除构建产物/备份/清理记录等噪音，并按是否已有 frontmatter 分档。' +
        '输出是待办清单，不会自动导入——导入要用 obsidian_write 逐条确认。' +
        '用途：工作区散落着几十篇逆向报告/协议还原/避坑指南，这个工具把它们捞出来。',
      parameters: SCAN_SCHEMA,
      output: {
        schema: { type: 'object', properties: { result: { type: 'string' }, count: { type: 'integer' } }, required: ['result'] },
        render(_a, v) {
          return [{ type: 'text', text: String(v?.result ?? '(no output)') }]
        },
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const a = args ?? {}
        const roots = Array.isArray(a.roots) && a.roots.length > 0
          ? a.roots.map((r) => resolve(String(r)))
          : sources.filter((s) => !s.primary).map((s) => s.path)
        if (roots.length === 0) {
          throw new Error('obsidian_scan: 没有可扫的目录。传 roots，或在配置里加 sources。')
        }
        const keywords = Array.isArray(a.keywords) && a.keywords.length > 0
          ? a.keywords.map((k) => String(k).toLowerCase())
          : DEFAULT_KEYWORDS
        const minBytes = Number.isInteger(a.minBytes) ? a.minBytes : 800
        const limit = Number.isInteger(a.limit) ? a.limit : 80

        const out = []
        let scanned = 0
        let skippedNoise = 0
        for (const root of roots) {
          if (!existsSync(root)) {
            out.push(`> 跳过不存在的目录：\`${root}\``)
            continue
          }
          const notes = await loadVault(root, ignore, '__none__', { name: root, path: root, primary: false })
          scanned += notes.length
          const hits = notes.filter((n) => {
            if (n.size < minBytes) return false
            if (NOISE_RE.test(n.rel) || NOISE_NAME_RE.test(n.stem)) {
              skippedNoise++
              return false
            }
            const hay = (n.rel + ' ' + String(n.fm.title ?? '')).toLowerCase()
            return keywords.some((k) => hay.includes(k))
          })
          const withFm = hits.filter((n) => Object.keys(n.fm).length > 0)
          const noFm = hits.filter((n) => Object.keys(n.fm).length === 0)

          out.push(`## \`${root}\``)
          out.push(`扫到 ${notes.length} 篇 · 候选 ${hits.length}（已带 frontmatter ${withFm.length} / 裸文档 ${noFm.length}）`)
          out.push('')
          if (withFm.length > 0) {
            out.push('**已带 frontmatter（可直接被检索）**')
            for (const n of withFm.slice(0, limit)) {
              out.push(`- \`${n.rel}\` — ${n.fm.title || n.stem}${n.fm.status ? ` · ${n.fm.status}` : ''}`)
            }
            out.push('')
          }
          if (noFm.length > 0) {
            out.push('**裸文档（导入时需补 frontmatter）**')
            for (const n of noFm.slice(0, limit)) {
              out.push(`- \`${n.rel}\` — ${n.stem}（${(n.size / 1024).toFixed(1)} KB）`)
            }
            out.push('')
          }
        }

        const total = out.filter((l) => l.startsWith('- `')).length
        return {
          count: total,
          result:
            `扫描 ${roots.length} 个目录，共 ${scanned} 篇 Markdown（过滤噪音 ${skippedNoise} 篇）。\n\n` +
            out.join('\n') +
            '\n---\n导入建议：优先挑「裸文档」里标题带协议/判据/踩坑的，用 obsidian_write 补 frontmatter 后落进主库。' +
            '先 dryRun 看一眼再确认。',
        }
      },
    }),
  )
}
