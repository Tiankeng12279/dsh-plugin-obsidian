#!/usr/bin/env node
/**
 * dsh-plugin-obsidian 的安装辅助脚本。
 *
 * 这个脚本是给 **agent** 用的，不是给人交互的。
 * 人看 README「安装」一节；agent 按 README 的步骤调用这个脚本。
 *
 *   node setup.mjs check                        体检：环境 + 现有配置 + 注册状态
 *   node setup.mjs detect                       找候选 vault，输出候选列表
 *   node setup.mjs write --vault <路径> [--source <名>=<路径>]...
 *                                               把配置写进 DSH 的 profile patch
 *   node setup.mjs verify                       验证配置指向的 vault 可用
 *
 * 全部输出为可解析文本（--json 输出纯 JSON）。出错退出码非 0。
 *
 * 为什么写 profile patch 而不是插件目录的 yml：
 *   DSH 的配置分层加载，优先级从低到高是
 *     bundle patch（package.json 的 dsh.bundle.patch）
 *     profile patch（~/.dsh/profiles/<名>/cordis.patch.yml）
 *     home patch（~/.dsh/cordis.patch.yml）
 *   插件目录里的 yml 只是发布时带的**默认值**，用户改了也不会被读。
 *   用户级配置必须写进 profile patch。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const PKG = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'package.json'), 'utf8'))
const PLUGIN_NAME = PKG.name

// 用户主目录：优先环境变量，再退回 os.homedir()。
// Windows 上 os.homedir() 有时读注册表而不认 USERPROFILE，
// 环境变量优先能保证测试和 CI 里可覆盖。
const HOME =
  process.env.DSH_USER_HOME ||
  process.env.USERPROFILE ||
  process.env.HOME ||
  os.homedir()
const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh')

const argv = process.argv.slice(2)
const cmd = argv[0] ?? 'check'
const JSON_OUT = argv.includes('--json')

/** 取 --flag value 的所有出现。 */
function flags(name) {
  const out = []
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === name && i + 1 < argv.length) out.push(argv[i + 1])
  }
  return out
}
const flag = (name, fallback = null) => flags(name)[0] ?? fallback

const die = (msg, code = 1) => {
  console.error(msg)
  process.exit(code)
}

/* ------------------------------------------------------------------ */
/* profile 定位                                                        */

/** 找出要操作的 profile 目录。--profile 优先，否则 desktop，再否则第一个存在的。 */
function resolveProfile() {
  const explicit = flag('--profile')
  if (explicit) {
    const p = path.resolve(expand(explicit))
    if (!fs.existsSync(p)) die(`profile 目录不存在：${p}`)
    return p
  }
  const profilesDir = path.join(DSH_HOME, 'profiles')
  const desktop = path.join(profilesDir, 'desktop')
  if (fs.existsSync(desktop)) return desktop
  if (fs.existsSync(profilesDir)) {
    try {
      const dirs = fs
        .readdirSync(profilesDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => path.join(profilesDir, e.name))
      if (dirs.length === 1) return dirs[0]
      if (dirs.length > 1) {
        die(`有多个 profile，用 --profile 指定：\n${dirs.map((d) => '  ' + d).join('\n')}`)
      }
    } catch {
      /* ignore */
    }
  }
  return desktop
}

const PROFILE_DIR = resolveProfile()
const PROFILE_PATCH = path.join(PROFILE_DIR, 'cordis.patch.yml')
const PROFILE_PKG = path.join(PROFILE_DIR, 'package.json')

/* ------------------------------------------------------------------ */
/* 路径处理                                                            */

/** `~` 展开 + 去引号 + 归一。和插件里 expandHome 保持同一套语义。 */
function expand(p) {
  let s = String(p ?? '').trim()
  if (!s) return ''
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1)
  }
  if (s === '~') s = os.homedir()
  else if (s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(2))
  return path.resolve(s)
}

/** 判断一个目录像不像 vault。 */
function inspectVault(dir) {
  if (!fs.existsSync(dir)) return { ok: false, reason: '目录不存在' }
  let st
  try {
    st = fs.statSync(dir)
  } catch {
    return { ok: false, reason: '读不到这个目录' }
  }
  if (!st.isDirectory()) return { ok: false, reason: '这不是目录' }

  let mdCount = 0
  let hasObsidian = false
  const walk = (d, depth) => {
    if (depth > 3 || mdCount >= 200) return
    let entries
    try {
      entries = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === '.git' || e.name === 'node_modules') continue
      if (e.name === '.obsidian') hasObsidian = true
      if (e.isDirectory()) walk(path.join(d, e.name), depth + 1)
      else if (/\.md$/i.test(e.name)) mdCount += 1
    }
  }
  walk(dir, 0)

  if (mdCount === 0) return { ok: false, reason: '这个目录里没有 .md 文件', hasObsidian }
  return { ok: true, mdCount, hasObsidian }
}

/* ------------------------------------------------------------------ */
/* profile patch 读写                                                  */
/*
 * profile patch 是一个顶层 YAML 数组，每个条目形如：
 *   - id: obsidian
 *     name: dsh-plugin-obsidian
 *     config:
 *       vaultPath: ...
 *
 * 这个文件里还有注释和 !!js 标签，整份 YAML 解析再序列化会丢注释。
 * 所以按「顶层 `- ` 开头的行」切块，只替换/追加我们要的那一块。
 */

/** 把 patch 文本切成块。返回 [{ id, text }]，注释和空行归到前一块。 */
function splitPatchBlocks(text) {
  const lines = text.split('\n')
  const blocks = []
  let cur = null
  for (const line of lines) {
    if (/^- /.test(line)) {
      if (cur) blocks.push(cur)
      cur = { lines: [line] }
    } else if (cur) {
      cur.lines.push(line)
    } else {
      // 文件头注释
      blocks.push({ lines: [line], head: true })
    }
  }
  if (cur) blocks.push(cur)
  return blocks.map((b) => {
    const text = b.lines.join('\n')
    const m = text.match(/^-\s+id:\s*(\S+)/m)
    return { id: m ? m[1].replace(/['"]/g, '') : null, text, head: !!b.head }
  })
}

/** 从 profile patch 里读出 obsidian 条目的 vaultPath。 */
function readConfigFromProfile() {
  if (!fs.existsSync(PROFILE_PATCH)) return null
  let text
  try {
    text = fs.readFileSync(PROFILE_PATCH, 'utf8')
  } catch {
    return null
  }
  const block = splitPatchBlocks(text).find((b) => b.id === 'obsidian')
  if (!block) return null

  const vm = block.text.match(/^\s+vaultPath:\s*(.+)$/m)
  let vaultPath = vm ? vm[1].trim() : null
  if (vaultPath) {
    if (
      (vaultPath.startsWith("'") && vaultPath.endsWith("'")) ||
      (vaultPath.startsWith('"') && vaultPath.endsWith('"'))
    ) {
      vaultPath = vaultPath.slice(1, -1).replace(/''/g, "'")
    }
  }
  const idx = block.text.match(/^\s+indexFile:\s*(.+)$/m)
  return {
    vaultPath,
    indexFile: idx ? idx[1].trim().replace(/^['"]|['"]$/g, '') : 'INDEX.md',
    raw: block.text,
  }
}

function yamlStr(s) {
  const str = String(s)
  if (/^[A-Za-z0-9_./~:-]+$/.test(str)) return str
  return `'${str.replace(/'/g, "''")}'`
}

function buildBlock({ vaultPath, sources }) {
  const L = []
  L.push('- id: obsidian')
  L.push(`  name: ${yamlStr(PLUGIN_NAME)}`)
  L.push('  config:')
  L.push(`    vaultPath: ${yamlStr(vaultPath)}`)
  L.push('    indexFile: INDEX.md')
  L.push('    ignore:')
  for (const ig of ['.obsidian', '.trash', 'node_modules', '.git', 'build', '.gradle']) {
    L.push(`      - ${ig}`)
  }
  if (!sources.length) {
    L.push('    sources: []')
  } else {
    L.push('    sources:')
    for (const s of sources) {
      L.push(`      - name: ${yamlStr(s.name)}`)
      L.push(`        path: ${yamlStr(s.path)}`)
    }
  }
  return L.join('\n')
}

/** 把 obsidian 条目写进 profile patch（有则替换，无则追加）。 */
function upsertProfilePatch(config) {
  const block = buildBlock(config)
  let text = fs.existsSync(PROFILE_PATCH) ? fs.readFileSync(PROFILE_PATCH, 'utf8') : '[]\n'

  // 空数组 `[]` 直接当空文件处理
  if (/^\s*\[\s*\]\s*$/.test(text)) text = ''

  const blocks = splitPatchBlocks(text)
  const idx = blocks.findIndex((b) => b.id === 'obsidian')

  let out
  if (idx >= 0) {
    blocks[idx] = { id: 'obsidian', text: block, head: false }
    out = blocks.map((b) => b.text).join('\n')
  } else {
    const body = blocks.map((b) => b.text).join('\n')
    out = body.trim() ? `${body.replace(/\n+$/, '')}\n${block}\n` : `${block}\n`
  }

  fs.mkdirSync(path.dirname(PROFILE_PATCH), { recursive: true })
  if (fs.existsSync(PROFILE_PATCH)) {
    fs.copyFileSync(PROFILE_PATCH, `${PROFILE_PATCH}.bak-obsidian`)
  }
  fs.writeFileSync(PROFILE_PATCH, out, 'utf8')
  return { replaced: idx >= 0 }
}

/* ------------------------------------------------------------------ */
/* 注册状态                                                            */

/** profile 里有没有指向本目录的链接。 */
function linkState() {
  const link = path.join(PROFILE_DIR, 'node_modules', PLUGIN_NAME)
  if (!fs.existsSync(link)) return { exists: false, here: false, to: null }
  let to = null
  try {
    to = fs.realpathSync(link)
  } catch {
    to = null
  }
  const here = !!to && path.resolve(to).toLowerCase() === path.resolve(PLUGIN_DIR).toLowerCase()
  return { exists: true, here, to }
}

/** profile 的 package.json 里有没有声明这个包。 */
function depState() {
  if (!fs.existsSync(PROFILE_PKG)) return { declared: false, bundled: false }
  try {
    const pkg = JSON.parse(fs.readFileSync(PROFILE_PKG, 'utf8'))
    return {
      declared: Object.hasOwn(pkg.dependencies ?? {}, PLUGIN_NAME),
      bundled: (pkg.dsh?.profile?.bundles ?? []).includes(PLUGIN_NAME),
    }
  } catch {
    return { declared: false, bundled: false }
  }
}

/* ------------------------------------------------------------------ */
/* 命令                                                                */

function cmdCheck() {
  const report = {
    node: process.version,
    pluginName: PLUGIN_NAME,
    pluginDir: PLUGIN_DIR,
    profileDir: PROFILE_DIR,
    profilePatch: PROFILE_PATCH,
    problems: [],
    notes: [],
  }

  const major = Number(process.version.replace(/^v/, '').split('.')[0])
  if (major < 18) report.problems.push(`Node 版本过低（${process.version}），需要 18+`)

  for (const f of ['index.js', 'client.js', 'routes.js', 'register.mjs']) {
    if (!fs.existsSync(path.join(PLUGIN_DIR, f))) report.problems.push(`缺文件：${f}`)
  }

  // 配置
  const cfg = readConfigFromProfile()
  report.config = cfg
  if (!cfg) {
    report.problems.push(`profile patch 里没有 obsidian 配置，跑 setup.mjs write --vault <路径>`)
  } else if (!cfg.vaultPath) {
    report.problems.push('obsidian 条目里没有 vaultPath')
  } else {
    const r = inspectVault(expand(cfg.vaultPath))
    report.vault = { path: expand(cfg.vaultPath), ...r }
    if (!r.ok) report.problems.push(`vault 不可用：${r.reason}`)
  }

  // 注册
  const ls = linkState()
  const ds = depState()
  report.linked = ls.exists
  report.linkedHere = ls.here
  report.linkedTo = ls.to
  report.declared = ds.declared
  report.bundled = ds.bundled

  if (!ls.exists) {
    report.problems.push('插件没链接进 profile，跑 register.mjs')
  } else if (!ls.here) {
    report.problems.push(`profile 里链接的是另一个副本（${ls.to}），不是当前目录；跑 register.mjs 重新指向`)
  }
  if (!ds.declared) report.problems.push('profile 的 package.json 没声明依赖，跑 register.mjs')
  if (!ds.bundled) report.problems.push('profile 的 dsh.profile.bundles 里没有这个包，跑 register.mjs')

  report.ready = report.problems.length === 0 && report.vault?.ok === true

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`node        ${report.node}`)
    console.log(`包名        ${report.pluginName}`)
    console.log(`插件目录    ${report.pluginDir}`)
    console.log(`profile     ${report.profileDir}`)
    console.log(`配置        ${cfg ? '有' : '没有'}（${PROFILE_PATCH}）`)
    if (cfg?.vaultPath) console.log(`vaultPath   ${cfg.vaultPath}`)
    if (report.vault) {
      console.log(
        `vault 状态  ${report.vault.ok ? `OK，${report.vault.mdCount} 篇 .md` : `不可用：${report.vault.reason}`}`,
      )
    }
    console.log(`已注册      ${ls.here ? '是' : ls.exists ? '指向别处' : '否'}`)
    if (ls.exists && !ls.here && ls.to) console.log(`            → ${ls.to}`)
    console.log(`就绪        ${report.ready ? '是（重启 DSH 即可用）' : '否'}`)
    for (const n of report.notes) console.log(`提示        ${n}`)
    for (const p of report.problems) console.log(`问题        ${p}`)
  }
  process.exit(report.problems.length === 0 ? 0 : 1)
}

function cmdDetect() {
  const home = os.homedir()
  const seen = new Set()
  const out = []
  const SELF = path.resolve(PLUGIN_DIR)

  const consider = (p) => {
    const dir = expand(p)
    if (seen.has(dir)) return
    if (dir === SELF || dir.startsWith(SELF + path.sep)) return
    seen.add(dir)
    const r = inspectVault(dir)
    if (r.ok) out.push({ path: dir, mdCount: r.mdCount, hasObsidian: !!r.hasObsidian })
  }

  // 1. 现有配置指向的
  const cfg = readConfigFromProfile()
  if (cfg?.vaultPath) consider(cfg.vaultPath)

  // 2. 用户主目录下的常见位置。不写死任何开发机绝对路径。
  for (const p of [
    path.join(home, 'Documents', 'ObsidianVault'),
    path.join(home, 'Documents', '知识库'),
    path.join(home, 'Documents', 'Obsidian'),
    path.join(home, 'Obsidian'),
    path.join(home, 'ObsidianVault'),
    path.join(home, '知识库'),
    path.join(home, 'notes'),
    path.join(home, 'Notes'),
  ]) {
    consider(p)
  }

  // 3. 扫 home 一层 + Documents 一层
  for (const base of [home, path.join(home, 'Documents')]) {
    if (!fs.existsSync(base)) continue
    try {
      for (const e of fs.readdirSync(base, { withFileTypes: true })) {
        if (e.isDirectory() && !e.name.startsWith('.')) consider(path.join(base, e.name))
      }
    } catch {
      /* ignore */
    }
  }

  // 4. --root 指定额外搜索根
  for (const extra of flags('--root')) {
    const dir = expand(extra)
    if (!fs.existsSync(dir)) continue
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory() && !e.name.startsWith('.')) consider(path.join(dir, e.name))
      }
    } catch {
      /* ignore */
    }
  }

  out.sort((a, b) => Number(b.hasObsidian) - Number(a.hasObsidian) || b.mdCount - a.mdCount)

  if (JSON_OUT) {
    console.log(JSON.stringify(out, null, 2))
  } else if (out.length === 0) {
    console.log('没找到候选 vault。问用户知识库在哪。')
  } else {
    console.log('候选 vault（按可信度排序）：')
    for (const c of out) {
      console.log(`  ${c.path}`)
      console.log(`    ${c.mdCount} 篇 .md${c.hasObsidian ? '，有 .obsidian' : ''}`)
    }
  }
  process.exit(0)
}

function cmdWrite() {
  const vaultRaw = flag('--vault')
  if (!vaultRaw) die('缺 --vault <路径>。用法：node setup.mjs write --vault D:/notes/MyVault')

  const vaultPath = expand(vaultRaw)
  const info = inspectVault(vaultPath)
  if (!info.ok) die(`vault 不可用：${vaultPath}\n原因：${info.reason}`)

  const sources = []
  for (const spec of flags('--source')) {
    const i = spec.indexOf('=')
    if (i < 0) die(`--source 格式是 名字=路径，收到：${spec}`)
    const name = spec.slice(0, i).trim()
    const p = expand(spec.slice(i + 1))
    if (!fs.existsSync(p)) {
      console.error(`跳过不存在的来源：${p}`)
      continue
    }
    sources.push({ name: name || path.basename(p), path: p })
  }

  const { replaced } = upsertProfilePatch({ vaultPath, sources })

  console.log(`✓ ${replaced ? '更新' : '写入'} ${PROFILE_PATCH}`)
  console.log(`  vaultPath: ${vaultPath}（${info.mdCount} 篇 .md）`)
  if (sources.length) {
    console.log(`  只读来源 ${sources.length} 个：`)
    for (const s of sources) console.log(`    · ${s.name} → ${s.path}`)
  } else {
    console.log('  只读来源：无')
  }
  if (replaced) console.log(`  旧配置备份：${path.basename(PROFILE_PATCH)}.bak-obsidian`)
  console.log('')
  console.log('下一步：node register.mjs')
  process.exit(0)
}

function cmdVerify() {
  const cfg = readConfigFromProfile()
  if (!cfg) die(`profile patch 里没有 obsidian 配置（${PROFILE_PATCH}）。先跑 setup.mjs write。`)
  if (!cfg.vaultPath) die('obsidian 条目里没有 vaultPath。')

  const vaultPath = expand(cfg.vaultPath)
  const info = inspectVault(vaultPath)
  if (!info.ok) die(`✗ vault 不可用：${vaultPath}\n  原因：${info.reason}`)

  console.log(`✓ vault 可用：${vaultPath}`)
  console.log(`  ${info.mdCount} 篇 .md${info.hasObsidian ? '，检测到 .obsidian' : ''}`)

  const idxPath = path.join(vaultPath, cfg.indexFile || 'INDEX.md')
  if (fs.existsSync(idxPath)) {
    console.log(`  索引文件 ${cfg.indexFile} 存在`)
  } else {
    console.log(`  索引文件 ${cfg.indexFile} 还没有（第一次写笔记或跑 obsidian_index 后会生成）`)
  }
  process.exit(0)
}

/* ------------------------------------------------------------------ */

switch (cmd) {
  case 'check':
    cmdCheck()
    break
  case 'detect':
    cmdDetect()
    break
  case 'write':
    cmdWrite()
    break
  case 'verify':
    cmdVerify()
    break
  case 'profile':
    console.log(PROFILE_DIR)
    break
  case '-h':
  case '--help':
  case 'help':
    console.log(
      [
        '用法：',
        '  node setup.mjs check                    体检环境、配置、注册状态',
        '  node setup.mjs detect [--json]          找候选 vault（--root 指定搜索根）',
        '  node setup.mjs write --vault <路径>     写配置进 profile patch',
        '        [--source 名字=路径]...           可重复，加只读来源',
        '  node setup.mjs verify                   验证配置可用',
        '  node setup.mjs profile                  打印 profile 目录',
        '',
        '全局参数：--profile <目录>  指定 profile（默认 desktop）',
        '',
        '安装流程见 README「安装」一节。',
      ].join('\n'),
    )
    break
  default:
    die(`不认识的命令：${cmd}\n跑 node setup.mjs --help 看用法。`)
}
