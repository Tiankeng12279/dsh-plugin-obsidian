/**
 * shared/vault.js
 *
 * Obsidian vault 的纯函数层：frontmatter 解析、wikilink / tag 提取、
 * vault 遍历、链接解析、路径守卫、片段截取。
 *
 * 约束：
 *   - 只依赖 node 内置模块，不碰 DSH 的 ctx / tools
 *   - 不读全局配置：vaultPath / ignore / sources 一律从参数进来
 *   - 纯重构产物：函数体与原 index.js 逐字一致，行为零变化
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, relative, resolve, sep, isAbsolute, posix } from 'node:path'

/* ------------------------------------------------------------------ */
/* frontmatter 解析（不引 yaml，只认简单 key: value 与 [a, b]）          */
/* ------------------------------------------------------------------ */

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

export function parseFrontmatter(text) {
  const m = FM_RE.exec(text)
  if (!m) return { data: {}, body: text, raw: null }
  const data = {}
  for (const line of m[1].split(/\r?\n/)) {
    const t = line.trim()
    if (t.length === 0 || t.startsWith('#')) continue
    const i = t.indexOf(':')
    if (i < 0) continue
    const key = t.slice(0, i).trim()
    let val = t.slice(i + 1).trim()
    if (val.startsWith('[') && val.endsWith(']')) {
      val = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter((s) => s.length > 0)
    } else {
      val = val.replace(/^["']|["']$/g, '')
    }
    data[key] = val
  }
  return { data, body: text.slice(m[0].length), raw: m[1] }
}

export function serializeFrontmatter(data) {
  const lines = ['---']
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null) continue
    if (Array.isArray(v)) lines.push(`${k}: [${v.join(', ')}]`)
    else lines.push(`${k}: ${v}`)
  }
  lines.push('---', '')
  return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* wikilink / tag 提取                                                 */
/* ------------------------------------------------------------------ */

const WIKILINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g

/**
 * 标签必须"看起来像标签"：
 *   - 首字符是字母或中文（排除 `#47` `#8` 这类行内引用编号）
 *   - 或纯中文/含中文
 * 这个坑是实测踩到的：逆向报告里大量 `#47`「1.txt #47 起」这类行内坐标，
 * 宽松正则会把它们全当成标签，导致一条笔记挂上几十个假标签。
 */
const TAG_RE = /(?:^|[\s(（,，、])(#(?:[\p{L}_][\p{L}\p{N}_/-]*))/gu

/** 数字开头的一律不算标签（`#8` `#47` `#9295` 是引用编号）。 */
export function isRealTag(t) {
  if (!t || t.length < 2) return false
  if (/^[0-9]/.test(t)) return false
  return true
}

export function extractLinks(body) {
  const out = new Set()
  let m
  WIKILINK_RE.lastIndex = 0
  while ((m = WIKILINK_RE.exec(body)) !== null) {
    const t = m[1].trim()
    if (t.length > 0) out.add(t)
  }
  return [...out]
}

export function extractTags(body, fmTags) {
  const out = new Set()
  for (const t of Array.isArray(fmTags) ? fmTags : fmTags ? [fmTags] : []) {
    const clean = String(t).trim().replace(/^#/, '')
    if (isRealTag(clean)) out.add(clean)
  }
  let m
  TAG_RE.lastIndex = 0
  while ((m = TAG_RE.exec(body)) !== null) {
    // m[1] 带 # 前缀
    const clean = m[1].slice(1)
    if (isRealTag(clean)) out.add(clean)
  }
  return [...out]
}

/* ------------------------------------------------------------------ */
/* vault 遍历                                                          */
/* ------------------------------------------------------------------ */

export async function walk(dir, ignore, acc = []) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return acc
  }
  for (const e of entries) {
    if (ignore.includes(e.name)) continue
    const full = join(dir, e.name)
    if (e.isDirectory()) await walk(full, ignore, acc)
    // 下划线开头的 .md 是模板/草稿（_template.md 这类），不是笔记：
    // 它有 frontmatter 但不是真内容，混进列表会让人以为库里多了一篇。
    // 只排除文件，不排除目录 —— 测试用 _fixture 目录装真实笔记。
    else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
      if (e.name.startsWith('_')) continue
      acc.push(full)
    }
  }
  return acc
}

export async function loadVault(vaultPath, ignore, indexFile = 'INDEX.md', origin = null) {
  const files = await walk(vaultPath, ignore)
  const notes = []
  const indexAbs = resolve(vaultPath, indexFile)
  for (const f of files) {
    // INDEX.md 是本插件自己生成的产物：它复述了所有 frontmatter，
    // 一旦参与检索就会自我污染（搜任何词都命中索引本身）。
    if (resolve(f) === indexAbs) continue
    let text
    try {
      text = await readFile(f, 'utf8')
    } catch {
      continue
    }
    const { data, body } = parseFrontmatter(text)
    const rel = relative(vaultPath, f).split(sep).join('/')
    notes.push({
      path: f,
      rel,
      stem: posix.basename(rel, '.md'),
      fm: data,
      body,
      links: extractLinks(body),
      tags: extractTags(body, data.tags),
      size: text.length,
      mtime: (await stat(f).catch(() => null))?.mtimeMs ?? 0,
      origin,
    })
  }
  return notes
}

/**
 * 多来源加载：主库（可写）+ 若干只读外部目录。
 * 只读来源的笔记 origin 字段标明出处，写操作一律拒绝落进去。
 */
export async function loadAllSources(sources, ignore, indexFile) {
  const all = []
  for (const src of sources) {
    if (!existsSync(src.path)) continue
    const notes = await loadVault(src.path, ignore, src.primary ? indexFile : '__none__', {
      name: src.name,
      path: src.path,
      primary: Boolean(src.primary),
      readonly: !src.primary,
    })
    all.push(...notes)
  }
  return all
}

/* ------------------------------------------------------------------ */
/* wikilink 解析                                                       */
/* ------------------------------------------------------------------ */

/**
 * Obsidian 的 [[...]] 可以指向文件名(stem)、相对路径、或 frontmatter title。
 * 三种都要认，否则按 title 写的链接会被误判成"未解析"。
 */
export function resolveLink(notes, link) {
  const l = link.trim()
  const bare = l.replace(/\.md$/, '')
  return (
    notes.find((n) => n.stem === bare) ??
    notes.find((n) => n.rel === bare || n.rel === bare + '.md') ??
    notes.find((n) => String(n.fm.title ?? '') === bare) ??
    notes.find((n) => n.stem.toLowerCase() === bare.toLowerCase()) ??
    notes.find((n) => String(n.fm.title ?? '').toLowerCase() === bare.toLowerCase()) ??
    null
  )
}

/** 一篇笔记的"身份键"：stem、rel、title 都算，反链匹配时任一命中即可。 */
export function identityKeys(note) {
  const keys = new Set([note.stem, note.rel, note.rel.replace(/\.md$/, '')])
  const t = String(note.fm.title ?? '').trim()
  if (t) keys.add(t)
  return keys
}

export function linksTo(note, targetKeys) {
  return note.links.some((l) => {
    const bare = l.trim().replace(/\.md$/, '')
    return targetKeys.has(bare) || [...targetKeys].some((k) => k.toLowerCase() === bare.toLowerCase())
  })
}

/* ------------------------------------------------------------------ */
/* 路径守卫                                                            */
/* ------------------------------------------------------------------ */

export function resolveInVault(vaultPath, p) {
  const root = resolve(vaultPath)
  const target = isAbsolute(p) ? resolve(p) : resolve(root, p)
  const rel = relative(root, target)
  if (rel.startsWith('..') || rel.split(sep)[0] === '..') {
    throw new Error(`路径越界：${p} 不在 vault（${root}）内`)
  }
  return target
}

/* ------------------------------------------------------------------ */
/* 渲染辅助                                                            */
/* ------------------------------------------------------------------ */

export function snippetOf(body, words, span = 120) {
  if (words.length === 0) return body.slice(0, span).replace(/\s+/g, ' ').trim()
  const lower = body.toLowerCase()
  for (const w of words) {
    const i = lower.indexOf(w.toLowerCase())
    if (i >= 0) {
      const start = Math.max(0, i - span / 2)
      return (
        (start > 0 ? '…' : '') +
        body.slice(start, start + span).replace(/\s+/g, ' ').trim() +
        '…'
      )
    }
  }
  return body.slice(0, span).replace(/\s+/g, ' ').trim()
}
