/**
 * skill 提供方：把插件自带的 skills/<name>/SKILL.md 注册进 DSH 的 skill 目录。
 *
 * 为什么插件要自己注册：DSH 不会扫描插件目录找 skill，必须显式调用
 * `ctx.skills.registerProvider(fn)`。参考 dsh-guizang-design/lib/skills.js。
 *
 * 两个 skill：
 *   kb       — 动手前先查知识库（检索侧）
 *   distill  — 把对话里有价值的部分整理成笔记（写入侧）
 *
 * 用户自己在 ~/.dsh/skills 或项目里装了同名 skill 时，那一份优先——
 * 本提供方用 rank 600（「随包提供」档）排在最后。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** 「随包提供」的 rank，比用户自己装的低。 */
const RANK = 600
const INVOCATION = { modelInvocable: true, userInvocable: true }

/** 解析 SKILL.md 的 frontmatter，只取 name / description / enabled。 */
function parse(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return null
  const field = (k) => {
    const line = m[1].match(new RegExp(`^${k}:\\s*(.+)$`, 'm'))
    return line ? line[1].trim().replace(/^(["'])(.*)\1$/, '$2') : ''
  }
  const name = field('name')
  const description = field('description')
  if (!name || !description) return null
  // enabled: false 的 skill 不注册（保留这个约定，方便临时关掉）
  if (field('enabled').toLowerCase() === 'false') return null
  return { name, description, body: text.slice(m[0].length) }
}

/** 读一个目录下所有 <name>/SKILL.md。目录不存在返回空数组。 */
function readDir(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue
    const file = join(dir, d.name, 'SKILL.md')
    if (!existsSync(file)) continue
    const parsed = parse(file)
    if (parsed) out.push({ dir: join(dir, d.name), file, ...parsed })
  }
  return out
}

export function readSkills(dirs) {
  return [].concat(dirs).flatMap(readDir)
}

/**
 * 插件环境下对 skill 正文的补充。
 *
 * skill 是独立文件，不知道自己被装在插件里。这里补上它需要知道的两件事：
 * 知识库路径从插件配置读（可能不是默认值），以及写入用哪些工具。
 */
function addendum(skill, pluginRoot, vaultPath) {
  const lines = ['', '---', '', '## 在 dsh-plugin-obsidian 插件里使用', '']
  lines.push(`- 本 skill 的目录是 \`${skill.dir}\`。`)
  lines.push(`- 知识库路径以插件配置为准：\`${vaultPath}\`（skill 正文里写的是默认值，不一致时用这个）。`)
  if (skill.name === 'kb') {
    lines.push('- 检索工具由本插件提供：`obsidian_search` / `obsidian_read` / `obsidian_links` / `obsidian_orphans` / `obsidian_index`。')
    lines.push('- 面板里也能直接看：左侧导航「知识库」。')
  }
  if (skill.name === 'distill') {
    lines.push('- 写入用 `obsidian_write`（默认 `dryRun: true` 只预览，确认后传 `false` 落盘）。')
    lines.push('- 写完跑 `obsidian_index` 更新索引，不要手改 `INDEX.md`。')
    lines.push('- 面板顶部的「同步」按钮可以把改动推到 GitHub（两段确认）。')
  }
  return lines.join('\n') + '\n'
}

/**
 * 建一个 provider 对象。
 *
 * @param {string[]} dirs        skill 根目录（通常是 <插件>/skills）
 * @param {string} pluginRoot    插件根目录，正文里的 <PLUGIN_ROOT> 会被替换
 * @param {string} vaultPath     当前配置的知识库路径
 */
export function createSkillProvider(dirs, pluginRoot, vaultPath) {
  const list = () => readSkills(dirs)

  const candidate = (s) => ({
    name: s.name,
    description: s.description,
    path: s.file,
    invocation: INVOCATION,
    source: 'bundled',
    provider: 'obsidian',
    rank: RANK,
    locator: s.dir,
    resourceBase: { kind: 'directory', path: s.dir },
  })

  return {
    name: 'obsidian',
    async list() {
      return list().map(candidate)
    },
    async get(c) {
      const s = list().find((x) => x.dir === c.locator && x.name === c.name)
      if (!s) return undefined
      const content =
        s.body
          .replaceAll('<SKILL_ROOT>', s.dir)
          .replaceAll('<PLUGIN_ROOT>', pluginRoot) +
        addendum(s, pluginRoot, vaultPath)
      const { rank, locator, ...summary } = candidate(s)
      return { ...summary, content }
    },
  }
}
