#!/usr/bin/env node
/**
 * dsh-plugin-obsidian 的安装辅助脚本。
 *
 * 这个脚本是给 **agent** 用的，不是给人交互的。
 * 人看 README「安装」一节；agent 按 README 的步骤调用这个脚本。
 *
 *   node setup.mjs check                        体检：环境 + 现有配置
 *   node setup.mjs detect                       找候选 vault，输出 JSON
 *   node setup.mjs write --vault <路径> [--source <名>=<路径>]...
 *                                               生成 cordis.patch.yml
 *   node setup.mjs verify                       验证配置指向的 vault 可用
 *
 * 全部输出为可解析的文本（check/detect 的 JSON 部分用 --json 输出纯 JSON）。
 * 出错时退出码非 0，并把原因打到 stderr。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const PATCH = path.join(PLUGIN_DIR, 'cordis.patch.yml')
const EXAMPLE = path.join(PLUGIN_DIR, 'cordis.patch.example.yml')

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
/* YAML                                                                */

/** 值里含特殊字符就加单引号；Windows 反斜杠路径必须加引号。 */
function yamlStr(s) {
  const str = String(s)
  if (/^[A-Za-z0-9_./~:-]+$/.test(str)) return str
  return `'${str.replace(/'/g, "''")}'`
}

function buildYml({ vaultPath, sources }) {
  const L = []
  L.push('# 由 setup.mjs 生成。重跑 setup.mjs write 会覆盖本文件。')
  L.push('# 模板与字段说明见 cordis.patch.example.yml')
  L.push('')
  L.push('- insert:')
  L.push('    - id: obsidian')
  L.push("      name: '@local/dsh-plugin-obsidian'")
  L.push('      config:')
  L.push(`        vaultPath: ${yamlStr(vaultPath)}`)
  L.push('        indexFile: INDEX.md')
  L.push('        ignore:')
  for (const ig of ['.obsidian', '.trash', 'node_modules', '.git', 'build', '.gradle']) {
    L.push(`          - ${ig}`)
  }
  if (!sources.length) {
    L.push('        sources: []')
  } else {
    L.push('        # 只读来源：能搜能读，不能写。')
    L.push('        sources:')
    for (const s of sources) {
      L.push(`          - name: ${yamlStr(s.name)}`)
      L.push(`            path: ${yamlStr(s.path)}`)
    }
  }
  return L.join('\n') + '\n'
}

/** 从现有 yml 里抠出 vaultPath（够用的极简解析）。 */
function readVaultFromPatch() {
  if (!fs.existsSync(PATCH)) return null
  const txt = fs.readFileSync(PATCH, 'utf8')
  const m = txt.match(/^\s*vaultPath:\s*(.+)$/m)
  if (!m) return null
  let v = m[1].trim()
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) {
    v = v.slice(1, -1).replace(/''/g, "'")
  }
  return v
}

/* ------------------------------------------------------------------ */
/* 命令                                                                */

function cmdCheck() {
  const report = { node: process.version, pluginDir: PLUGIN_DIR, problems: [], notes: [] }

  const major = Number(process.version.replace(/^v/, '').split('.')[0])
  if (major < 18) report.problems.push(`Node 版本过低（${process.version}），需要 18+`)

  for (const f of ['index.js', 'client.js', 'routes.js', 'register.mjs', 'cordis.patch.example.yml']) {
    if (!fs.existsSync(path.join(PLUGIN_DIR, f))) report.problems.push(`缺文件：${f}`)
  }

  report.patchExists = fs.existsSync(PATCH)
  if (report.patchExists) {
    report.vaultPath = readVaultFromPatch()
    if (!report.vaultPath) {
      report.problems.push('cordis.patch.yml 里没有 vaultPath')
    } else {
      const r = inspectVault(expand(report.vaultPath))
      report.vault = { path: expand(report.vaultPath), ...r }
      if (!r.ok) report.problems.push(`vault 不可用：${r.reason}`)
    }
  } else {
    // 没配置就是没装完 —— 算问题，不是「提示」。
    // 之前放在 notes 里导致退出码 0，agent 会误判「已经装好了」。
    report.problems.push('还没有 cordis.patch.yml，需要跑 setup.mjs write --vault <路径>')
  }

  // profile 里有没有链接。
  // 光看「存在」不够：链接可能指向另一个副本（比如你在临时目录克隆了一份来试，
  // 而 profile 里注册的还是老的那份）。那样 check 会说「已注册」，但重启后
  // 加载的并不是你手上这份代码 —— 必须比对链接指向的目录。
  const profile = path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
  const link = path.join(profile, 'node_modules', '@local', 'dsh-plugin-obsidian')
  report.linked = fs.existsSync(link)
  report.linkedTo = null
  if (report.linked) {
    try {
      report.linkedTo = fs.realpathSync(link)
    } catch {
      report.linkedTo = null
    }
    const same = report.linkedTo && path.resolve(report.linkedTo).toLowerCase() === path.resolve(PLUGIN_DIR).toLowerCase()
    report.linkedHere = !!same
    if (!same) {
      report.problems.push(
        `profile 里注册的是另一个副本（${report.linkedTo}），不是当前目录；要跑 register.mjs 重新指向`,
      )
    }
  } else {
    report.linkedHere = false
    report.problems.push('插件还没注册进 profile，需要跑 register.mjs')
  }

  // 装完的标志：三个条件全满足
  report.ready = report.problems.length === 0 && report.linkedHere && !!report.vault?.ok

  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(`node        ${report.node}`)
    console.log(`插件目录    ${report.pluginDir}`)
    console.log(`配置文件    ${report.patchExists ? '有' : '没有'}`)
    if (report.vaultPath) console.log(`vaultPath   ${report.vaultPath}`)
    if (report.vault) {
      console.log(
        `vault 状态  ${report.vault.ok ? `OK，${report.vault.mdCount} 篇 .md` : `不可用：${report.vault.reason}`}`,
      )
    }
    console.log(`已注册      ${report.linkedHere ? '是' : report.linked ? '指向别处' : '否'}`)
    if (report.linked && !report.linkedHere && report.linkedTo) {
      console.log(`            → ${report.linkedTo}`)
    }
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

  // 插件自己不是 vault，别把自己列进候选。
  const SELF = path.resolve(PLUGIN_DIR)

  const consider = (p) => {
    const dir = expand(p)
    if (seen.has(dir)) return
    if (dir === SELF || dir.startsWith(SELF + path.sep)) return
    seen.add(dir)
    const r = inspectVault(dir)
    if (r.ok) out.push({ path: dir, mdCount: r.mdCount, hasObsidian: !!r.hasObsidian })
  }

  // 1. 现有配置指向的（最可信：上次装过）
  const cur = readVaultFromPatch()
  if (cur) consider(cur)

  // 2. 用户主目录下的常见位置。
  //    注意：这里**只扫 home 里**，不写死任何开发机的绝对路径。
  //    写死会导致在别人机器上 detect 出根本不存在的目录，
  //    或者更糟——认出上一个用户的知识库。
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

  // 3. 扫 home 一层子目录 + Documents 一层子目录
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

  // 4. 显式指定额外的搜索根（给非标准布局用）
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

  if (fs.existsSync(PATCH)) {
    fs.copyFileSync(PATCH, `${PATCH}.bak`)
    console.log(`旧配置备份到 ${path.basename(PATCH)}.bak`)
  }
  fs.writeFileSync(PATCH, buildYml({ vaultPath, sources }), 'utf8')

  console.log(`✓ 写入 ${PATCH}`)
  console.log(`  vaultPath: ${vaultPath}（${info.mdCount} 篇 .md）`)
  if (sources.length) {
    console.log(`  只读来源 ${sources.length} 个：`)
    for (const s of sources) console.log(`    · ${s.name} → ${s.path}`)
  } else {
    console.log('  只读来源：无')
  }
  console.log('')
  console.log('下一步：node register.mjs')
  process.exit(0)
}

function cmdVerify() {
  const raw = readVaultFromPatch()
  if (!raw) die('没有 cordis.patch.yml，或里面没有 vaultPath。先跑 setup.mjs write。')

  const vaultPath = expand(raw)
  const info = inspectVault(vaultPath)
  if (!info.ok) die(`✗ vault 不可用：${vaultPath}\n  原因：${info.reason}`)

  console.log(`✓ vault 可用：${vaultPath}`)
  console.log(`  ${info.mdCount} 篇 .md${info.hasObsidian ? '，检测到 .obsidian' : ''}`)

  // 顺手看看 indexFile 在不在
  const txt = fs.readFileSync(PATCH, 'utf8')
  const im = txt.match(/^\s*indexFile:\s*(.+)$/m)
  const idx = im ? im[1].trim().replace(/^['"]|['"]$/g, '') : 'INDEX.md'
  const idxPath = path.join(vaultPath, idx)
  if (fs.existsSync(idxPath)) {
    console.log(`  索引文件 ${idx} 存在`)
  } else {
    console.log(`  索引文件 ${idx} 还没有（第一次写笔记或跑 obsidian_index 后会生成）`)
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
  case '-h':
  case '--help':
  case 'help':
    console.log(
      [
        '用法：',
        '  node setup.mjs check                    体检环境与现有配置',
        '  node setup.mjs detect [--json]          找候选 vault',
        '  node setup.mjs write --vault <路径>     生成 cordis.patch.yml',
        '        [--source 名字=路径]...           可重复，加只读来源',
        '  node setup.mjs verify                   验证配置可用',
        '',
        '安装流程见 README「安装」一节。',
      ].join('\n'),
    )
    break
  default:
    die(`不认识的命令：${cmd}\n跑 node setup.mjs --help 看用法。`)
}
