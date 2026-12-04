#!/usr/bin/env node
/**
 * 把 dsh-plugin-obsidian 注册进 DSH 的 desktop profile（或从中注销）。
 *
 *   node register.mjs               安装/更新（幂等）
 *   node register.mjs --uninstall   注销
 *
 * 做的事：
 *   1. profile/package.json → dependencies 加 "link:<插件目录>"，dsh.profile.bundles 加包名；
 *   2. profile/node_modules/<包名> → 指向本目录的 junction；
 *   3. 打印"重启 DSH 生效"。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const UNINSTALL = args.includes('--uninstall')
const opt = (flag, fallback) => {
  const i = args.indexOf(flag)
  return i === -1 ? fallback : args[i + 1]
}

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const PKG = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'package.json'), 'utf8'))
const NAME = PKG.name

// 和 setup.mjs 保持同一套 profile 解析：DSH_HOME 优先，
// 再退回 <home>/.dsh。两边解析不一致会导致配置写到一个 profile、
// 注册写到另一个 profile（实测踩过）。
const USER_HOME =
  process.env.DSH_USER_HOME ||
  process.env.USERPROFILE ||
  process.env.HOME ||
  os.homedir()
const DSH_HOME = process.env.DSH_HOME || path.join(USER_HOME, '.dsh')

/** 找 profile：--profile 优先，否则 desktop，再否则唯一的那个。 */
function resolveProfile() {
  const explicit = opt('--profile')
  if (explicit) return path.resolve(explicit)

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
    } catch {
      /* ignore */
    }
  }
  return desktop
}

const PROFILE = resolveProfile()
const PROFILE_PKG = path.join(PROFILE, 'package.json')
// 链接位置跟随包名：scoped 包（@scope/name）落在 node_modules/@scope/name，
// 裸名（name）直接落在 node_modules/name。
const LINK = path.join(PROFILE, 'node_modules', ...NAME.split('/'))

if (!fs.existsSync(PROFILE_PKG)) {
  console.error(`profile 不存在：${PROFILE_PKG}`)
  process.exit(1)
}

const profile = JSON.parse(fs.readFileSync(PROFILE_PKG, 'utf8'))
profile.dependencies ??= {}
profile.dsh ??= {}
profile.dsh.profile ??= {}
profile.dsh.profile.bundles ??= []

const hadDep = Object.hasOwn(profile.dependencies, NAME)
const hadBundle = profile.dsh.profile.bundles.includes(NAME)

if (UNINSTALL) {
  delete profile.dependencies[NAME]
  profile.dsh.profile.bundles = profile.dsh.profile.bundles.filter((b) => b !== NAME)
  fs.writeFileSync(PROFILE_PKG, `${JSON.stringify(profile, null, 2)}\n`)
  if (fs.existsSync(LINK)) {
    try {
      fs.rmdirSync(LINK)
    } catch {
      fs.unlinkSync(LINK)
    }
  }
  console.log(`已注销 ${NAME}（依赖 ${hadDep ? '已移除' : '本来没有'}，bundles ${hadBundle ? '已移除' : '本来没有'}）`)
  console.log('重启 DSH 后不再加载。')
  process.exit(0)
}

profile.dependencies[NAME] = `link:${PLUGIN_DIR.replaceAll('\\', '/')}`
if (!profile.dsh.profile.bundles.includes(NAME)) profile.dsh.profile.bundles.push(NAME)
fs.writeFileSync(PROFILE_PKG, `${JSON.stringify(profile, null, 2)}\n`)

fs.mkdirSync(path.dirname(LINK), { recursive: true })
let linkState = '已存在且指向本目录'
try {
  const st = fs.lstatSync(LINK)
  if (st.isSymbolicLink() || st.isDirectory()) {
    const current = fs.realpathSync(LINK)
    if (path.resolve(current).toLowerCase() !== path.resolve(PLUGIN_DIR).toLowerCase()) {
      fs.rmSync(LINK, { recursive: true, force: true })
      fs.symlinkSync(PLUGIN_DIR, LINK, 'junction')
      linkState = '已重建 junction'
    }
  }
} catch {
  fs.symlinkSync(PLUGIN_DIR, LINK, 'junction')
  linkState = '已创建 junction'
}

console.log(`${NAME} → ${LINK}（${linkState}）`)
console.log(`profile: ${PROFILE_PKG}`)
console.log(`依赖 ${hadDep ? '已更新' : '已加入'}，bundles ${hadBundle ? '已存在' : '已加入（末尾）'}`)
console.log('重启 DSH 后生效。注销：node register.mjs --uninstall')
