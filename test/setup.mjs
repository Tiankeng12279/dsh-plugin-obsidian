/**
 * test/setup.mjs — setup.mjs 的安装命令测试
 *
 * 全是离线跑：用临时目录造假 vault + 假 profile，不碰真实知识库和真实 profile。
 *
 * 重点验：
 *   1. 不可用的路径必须被拒（不能写坏配置）
 *   2. 配置写进 profile patch（DSH 真正读的位置），不是插件目录
 *   3. 生成的 YAML 能被正确解析（路径带空格/反斜杠/中文都不崩）
 *   4. 已存在的 profile patch 不被写坏（其他条目、注释都留着）
 *   5. check 的退出码能反映真实状态
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '')
const SETUP = path.join(PLUGIN, 'setup.mjs')
const TMP = os.tmpdir().replace(/\\/g, '/')

let pass = 0
let fail = 0

function t(name, fn) {
  try {
    fn()
    console.log(`  PASS  ${name}`)
    pass += 1
  } catch (err) {
    console.log(`  FAIL  ${name} — ${err.message}`)
    fail += 1
  }
}

const ok = (cond, msg = '断言失败') => {
  if (!cond) throw new Error(msg)
}
const eq = (a, b, msg = '') => {
  if (a !== b) throw new Error(`${msg} 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`)
}

/* ------------------------------------------------------------------ */
/* 假 profile：所有写操作都落在这里                                    */

const SIM_HOME = `${TMP}/kb-setup-home`
const PROFILE = `${SIM_HOME}/.dsh/profiles/desktop`
const PROFILE_PATCH = `${PROFILE}/cordis.patch.yml`
const PROFILE_PKG = `${PROFILE}/package.json`

function resetProfile() {
  fs.rmSync(SIM_HOME, { recursive: true, force: true })
  fs.mkdirSync(PROFILE, { recursive: true })
  fs.writeFileSync(
    PROFILE_PKG,
    JSON.stringify({ name: 'test-profile', dependencies: {}, dsh: { profile: { bundles: [] } } }, null, 2),
    'utf8',
  )
}

/** 跑 setup.mjs，DSH_HOME 指向假 profile。返回 {code, out, err}。 */
function run(args) {
  try {
    const out = execFileSync(process.execPath, [SETUP, ...args], {
      cwd: PLUGIN,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
      // DSH_HOME 是 setup.mjs 的显式入口，比依赖 os.homedir() 可靠：
      // Windows 上 homedir() 可能不认 USERPROFILE。
      env: { ...process.env, DSH_HOME: `${SIM_HOME}/.dsh` },
    })
    return { code: 0, out, err: '' }
  } catch (err) {
    return { code: err.status ?? 1, out: err.stdout ?? '', err: err.stderr ?? '' }
  }
}

/* ------------------------------------------------------------------ */
/* 假 vault                                                            */

const VAULT_OK = `${TMP}/kb-setup-ok`
const VAULT_EMPTY = `${TMP}/kb-setup-empty`
const VAULT_FILE = `${TMP}/kb-setup-file.txt`
const VAULT_SPACE = `${TMP}/kb setup 带 空格`
const VAULT_CN = `${TMP}/知识库 测试`

function prepVaults() {
  for (const d of [VAULT_OK, VAULT_EMPTY, VAULT_SPACE, VAULT_CN]) {
    fs.rmSync(d, { recursive: true, force: true })
    fs.mkdirSync(d, { recursive: true })
  }
  fs.rmSync(VAULT_FILE, { force: true })
  fs.writeFileSync(VAULT_FILE, 'x', 'utf8')

  fs.mkdirSync(path.join(VAULT_OK, '.obsidian'), { recursive: true })
  fs.writeFileSync(path.join(VAULT_OK, 'a.md'), '# a', 'utf8')
  fs.mkdirSync(path.join(VAULT_OK, 'sub'), { recursive: true })
  fs.writeFileSync(path.join(VAULT_OK, 'sub', 'b.md'), '# b', 'utf8')

  fs.mkdirSync(path.join(VAULT_SPACE, '.obsidian'), { recursive: true })
  fs.writeFileSync(path.join(VAULT_SPACE, 'x.md'), '# x', 'utf8')

  fs.writeFileSync(path.join(VAULT_CN, '笔记.md'), '# 笔记', 'utf8')
}

prepVaults()
resetProfile()

/* ================= 1. 拒绝坏路径 ================= */
console.log('\n=== 1. 坏路径必须被拒（不能写坏配置）===')

t('目录不存在 → 退出码 1', () => {
  const r = run(['write', '--vault', `${TMP}/kb-setup-nope`])
  eq(r.code, 1, '退出码')
  ok(/不存在/.test(r.err) || /不存在/.test(r.out), '没说原因')
})

t('目录存在但没有 md → 拒绝', () => {
  const r = run(['write', '--vault', VAULT_EMPTY])
  eq(r.code, 1, '退出码')
  ok(/没有 \.md/.test(r.err) || /没有 \.md/.test(r.out), `原因不对：${r.err}`)
})

t('给的是文件不是目录 → 拒绝', () => {
  const r = run(['write', '--vault', VAULT_FILE])
  eq(r.code, 1, '退出码')
  ok(/不是目录/.test(r.err) || /不是目录/.test(r.out), `原因不对：${r.err}`)
})

t('缺 --vault 参数 → 拒绝', () => {
  const r = run(['write'])
  eq(r.code, 1, '退出码')
  ok(/--vault/.test(r.err), '没提示用法')
})

t('--source 格式错 → 拒绝', () => {
  const r = run(['write', '--vault', VAULT_OK, '--source', '没有等号'])
  eq(r.code, 1, '退出码')
  ok(/名字=路径/.test(r.err), '没提示正确格式')
})

t('坏路径时配置文件没被创建', () => {
  fs.rmSync(PROFILE_PATCH, { force: true })
  run(['write', '--vault', `${TMP}/kb-setup-nope`])
  ok(!fs.existsSync(PROFILE_PATCH), '不该创建配置文件')
})

/* ================= 2. 写入 profile patch ================= */
console.log('\n=== 2. 写进 profile patch（不是插件目录）===')

t('可用 vault → 退出码 0 且写进 profile', () => {
  resetProfile()
  const r = run(['write', '--vault', VAULT_OK])
  eq(r.code, 0, `退出码 ${r.err}`)
  ok(fs.existsSync(PROFILE_PATCH), `没写进 profile patch：${PROFILE_PATCH}`)
  ok(!fs.existsSync(path.join(PLUGIN, 'cordis.patch.yml')), '不该写进插件目录')
})

t('写出的条目结构正确', () => {
  const yml = fs.readFileSync(PROFILE_PATCH, 'utf8')
  ok(yml.includes('- id: obsidian'), '缺 id')
  ok(yml.includes('name: dsh-plugin-obsidian'), '缺包名')
  ok(yml.includes('vaultPath'), '缺 vaultPath')
  ok(yml.includes('indexFile: INDEX.md'), '缺 indexFile')
})

t('写出的路径能被正确解析回来', () => {
  const yml = fs.readFileSync(PROFILE_PATCH, 'utf8')
  const m = yml.match(/^\s+vaultPath:\s*(.+)$/m)
  ok(m, '解析不到 vaultPath')
  let v = m[1].trim()
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) {
    v = v.slice(1, -1).replace(/''/g, "'")
  }
  eq(path.resolve(v), path.resolve(VAULT_OK), '路径不一致')
})

t('带空格的路径能写能读', () => {
  resetProfile()
  const r = run(['write', '--vault', VAULT_SPACE])
  eq(r.code, 0, r.err)
  const yml = fs.readFileSync(PROFILE_PATCH, 'utf8')
  ok(yml.includes('kb setup 带 空格'), '路径没写进去')
  const m = yml.match(/^\s+vaultPath:\s*(.+)$/m)
  ok(/^['"]/.test(m[1].trim()), '含空格的路径没加引号')
})

t('中文路径能写', () => {
  resetProfile()
  const r = run(['write', '--vault', VAULT_CN])
  eq(r.code, 0, r.err)
  ok(fs.readFileSync(PROFILE_PATCH, 'utf8').includes('知识库 测试'), '中文路径没写进去')
})

t('--source 可重复，生成 sources 列表', () => {
  resetProfile()
  const r = run([
    'write',
    '--vault', VAULT_OK,
    '--source', `甲=${VAULT_SPACE}`,
    '--source', `乙=${VAULT_CN}`,
  ])
  eq(r.code, 0, r.err)
  const yml = fs.readFileSync(PROFILE_PATCH, 'utf8')
  ok(/sources:\s*\n\s+- name:/.test(yml), '没生成 sources 列表')
  ok(yml.includes('甲'), '缺第一个来源')
  ok(yml.includes('乙'), '缺第二个来源')
})

t('不存在的 --source 被跳过而不是报错', () => {
  resetProfile()
  const r = run(['write', '--vault', VAULT_OK, '--source', `幽灵=${TMP}/kb-setup-ghost`])
  eq(r.code, 0, '应该成功')
  ok(!fs.readFileSync(PROFILE_PATCH, 'utf8').includes('幽灵'), '不存在的来源不该写进配置')
})

t('没有 --source 时写 sources: []', () => {
  resetProfile()
  run(['write', '--vault', VAULT_OK])
  ok(/sources:\s*\[\]/.test(fs.readFileSync(PROFILE_PATCH, 'utf8')), '应该是空数组')
})

/* ================= 3. 不写坏已有 profile ================= */
console.log('\n=== 3. 已有 profile patch 不能被写坏 ===')

const EXISTING = `# 我的 profile 配置
- id: ui-chat
  name: "@deepseek-ai/dsh-client-ui-chat"
  config:
    transcriptView: standard

- id: theme-x
  disabled: true
`

t('追加时保留原有条目', () => {
  resetProfile()
  fs.writeFileSync(PROFILE_PATCH, EXISTING, 'utf8')
  const r = run(['write', '--vault', VAULT_OK])
  eq(r.code, 0, r.err)
  const yml = fs.readFileSync(PROFILE_PATCH, 'utf8')
  ok(yml.includes('ui-chat'), '原有条目丢了')
  ok(yml.includes('theme-x'), '原有条目丢了')
  ok(yml.includes('- id: obsidian'), '没追加 obsidian')
})

t('追加时保留文件头注释', () => {
  const yml = fs.readFileSync(PROFILE_PATCH, 'utf8')
  ok(yml.includes('# 我的 profile 配置'), '文件头注释丢了')
})

t('重复 write 只替换 obsidian，不叠加', () => {
  resetProfile()
  fs.writeFileSync(PROFILE_PATCH, EXISTING, 'utf8')
  run(['write', '--vault', VAULT_OK])
  run(['write', '--vault', VAULT_SPACE])
  const yml = fs.readFileSync(PROFILE_PATCH, 'utf8')
  const count = (yml.match(/^- id: obsidian$/gm) ?? []).length
  eq(count, 1, 'obsidian 条目数量')
  ok(yml.includes('kb setup 带 空格'), '第二次的路径没生效')
  ok(!yml.includes(path.resolve(VAULT_OK).replaceAll('\\', '\\\\')), '旧路径没被替换掉')
})

t('替换时备份旧配置', () => {
  resetProfile()
  fs.writeFileSync(PROFILE_PATCH, EXISTING, 'utf8')
  run(['write', '--vault', VAULT_OK])
  run(['write', '--vault', VAULT_SPACE])
  ok(fs.existsSync(`${PROFILE_PATCH}.bak-obsidian`), '没生成备份')
})

t('空数组 [] 的 profile 能被正常追加', () => {
  resetProfile()
  fs.writeFileSync(PROFILE_PATCH, '[]\n', 'utf8')
  const r = run(['write', '--vault', VAULT_OK])
  eq(r.code, 0, r.err)
  const yml = fs.readFileSync(PROFILE_PATCH, 'utf8')
  ok(yml.includes('- id: obsidian'), '没写进去')
  ok(!/^\s*\[\s*\]\s*$/m.test(yml), '空的 [] 没被替换掉')
})

/* ================= 4. verify ================= */
console.log('\n=== 4. verify ===')

t('配置可用时 verify 退出码 0', () => {
  resetProfile()
  run(['write', '--vault', VAULT_OK])
  const r = run(['verify'])
  eq(r.code, 0, r.err)
  ok(/vault 可用/.test(r.out), '没说可用')
})

t('vault 被删后 verify 退出码 1', () => {
  const gone = `${TMP}/kb-setup-gone`
  fs.rmSync(gone, { recursive: true, force: true })
  fs.mkdirSync(gone, { recursive: true })
  fs.writeFileSync(path.join(gone, 'z.md'), '# z', 'utf8')
  resetProfile()
  run(['write', '--vault', gone])
  fs.rmSync(gone, { recursive: true, force: true })
  const r = run(['verify'])
  eq(r.code, 1, '应该失败')
  ok(/不可用|不存在/.test(r.err), `原因不对：${r.err}`)
})

t('没有配置时 verify 退出码 1 并提示 write', () => {
  resetProfile()
  const r = run(['verify'])
  eq(r.code, 1)
  ok(/write/.test(r.err), '没提示跑 write')
})

/* ================= 5. detect ================= */
console.log('\n=== 5. detect ===')

t('detect 输出候选（含现有配置指向的）', () => {
  resetProfile()
  run(['write', '--vault', VAULT_OK])
  const r = run(['detect'])
  eq(r.code, 0, r.err)
  ok(r.out.includes(path.resolve(VAULT_OK)), '没列出当前配置的 vault')
})

t('detect --json 是合法 JSON', () => {
  const r = run(['detect', '--json'])
  eq(r.code, 0, r.err)
  let arr
  try {
    arr = JSON.parse(r.out)
  } catch {
    throw new Error(`不是合法 JSON：${r.out.slice(0, 200)}`)
  }
  ok(Array.isArray(arr), '应该是数组')
  for (const it of arr) {
    ok(typeof it.path === 'string', '缺 path')
    ok(typeof it.mdCount === 'number', '缺 mdCount')
  }
})

t('detect 结果按 hasObsidian 优先排序', () => {
  const arr = JSON.parse(run(['detect', '--json']).out)
  for (let i = 1; i < arr.length; i += 1) {
    const prev = Number(arr[i - 1].hasObsidian)
    const cur = Number(arr[i].hasObsidian)
    ok(prev >= cur, `排序错了：位置 ${i}`)
  }
})

t('detect --root 能指定搜索根', () => {
  const root = `${TMP}/kb-setup-root`
  const inner = path.join(root, 'my-vault')
  fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(inner, { recursive: true })
  fs.writeFileSync(path.join(inner, 'a.md'), '# a', 'utf8')

  const r = run(['detect', '--root', root])
  eq(r.code, 0, r.err)
  ok(r.out.includes(path.resolve(inner)), `没找到 --root 下的 vault：${r.out}`)

  fs.rmSync(root, { recursive: true, force: true })
})

/* ================= 6. check ================= */
console.log('\n=== 6. check ===')

t('check 输出关键字段', () => {
  resetProfile()
  run(['write', '--vault', VAULT_OK])
  const r = run(['check'])
  for (const k of ['node', '包名', '插件目录', 'profile', '配置', 'vaultPath', 'vault 状态', '已注册', '就绪']) {
    ok(r.out.includes(k), `缺字段：${k}`)
  }
})

t('check --json 是合法 JSON 且有 problems 数组', () => {
  const r = run(['check', '--json'])
  let obj
  try {
    obj = JSON.parse(r.out)
  } catch {
    throw new Error(`不是合法 JSON：${r.out.slice(0, 300)}`)
  }
  ok(Array.isArray(obj.problems), '缺 problems 数组')
  ok(typeof obj.node === 'string', '缺 node 字段')
})

t('没配置文件时 check 退出码必须是 1', () => {
  resetProfile()
  const r = run(['check'])
  eq(r.code, 1, '没配置却返回 0，agent 会误判')
  ok(/cordis\.patch\.yml|配置/.test(r.out), '没说缺配置')
})

t('未装完时「就绪」是否为', () => {
  resetProfile()
  const r = run(['check'])
  ok(r.out.includes('就绪'), '缺「就绪」字段')
  ok(/就绪\s+否/.test(r.out), '未装完却说就绪')
})

t('check --json 带 ready 布尔字段', () => {
  const r = run(['check', '--json'])
  const obj = JSON.parse(r.out)
  ok(typeof obj.ready === 'boolean', '缺 ready 布尔字段')})

t('vault 不可用时 check 退出码 1', () => {
  const gone = `${TMP}/kb-setup-gone2`
  fs.mkdirSync(gone, { recursive: true })
  fs.writeFileSync(path.join(gone, 'q.md'), '# q', 'utf8')
  resetProfile()
  run(['write', '--vault', gone])
  fs.rmSync(gone, { recursive: true, force: true })
  const r = run(['check'])
  eq(r.code, 1, '应该报问题')
  ok(/不可用|不存在/.test(r.out), `问题没打出来：${r.out}`)
})

/* ================= 7. 新机器场景（回归）================= */
console.log('\n=== 7. 新机器场景（回归）===')

t('detect 不写死开发机绝对路径', () => {
  const src = fs.readFileSync(SETUP, 'utf8')
  const seg = src.slice(src.indexOf('function cmdDetect'), src.indexOf('function cmdWrite'))
  ok(!/[A-Z]:\\?\/[^\s'"]*知识库/.test(seg), 'cmdDetect 里有写死的盘符路径')
  ok(!/[A-Z]:\\?\/[^\s'"]*模组/.test(seg), 'cmdDetect 里有写死的盘符路径')
  ok(seg.includes('path.join(home'), '没用 home 派生候选路径')
})

t('detect 不把自己（插件目录）列成候选', () => {
  const src = fs.readFileSync(SETUP, 'utf8')
  const seg = src.slice(src.indexOf('function cmdDetect'), src.indexOf('function cmdWrite'))
  ok(seg.includes('SELF'), '没有排除自身的逻辑')
})

t('check 能识别链接指向另一个副本', () => {
  const src = fs.readFileSync(SETUP, 'utf8')
  ok(src.includes('realpathSync'), '没有解析链接真实指向')
  ok(src.includes('linkedHere'), '没有 linkedHere 判定字段')
  ok(src.includes('指向别处'), '输出里没有「指向别处」这个状态')
})

t('check --json 带 linkedHere 字段', () => {
  const r = run(['check', '--json'])
  const obj = JSON.parse(r.out)
  ok(typeof obj.linkedHere === 'boolean', '缺 linkedHere 布尔字段')
})

/* ================= 8. 帮助与 CLI 边界 ================= */
console.log('\n=== 8. CLI 边界 ===')

t('--help 列出所有命令', () => {
  const r = run(['--help'])
  eq(r.code, 0)
  for (const c of ['check', 'detect', 'write', 'verify', 'profile']) {
    ok(r.out.includes(c), `帮助里缺 ${c}`)
  }
})

t('profile 命令打印 profile 目录', () => {
  const r = run(['profile'])
  eq(r.code, 0)
  ok(r.out.trim().length > 0, '没输出')
})

t('未知命令退出码 1 并提示', () => {
  const r = run(['nonsense'])
  eq(r.code, 1)
  ok(/不认识的命令/.test(r.err), '没提示')
})

t('无参数默认跑 check', () => {
  const r = run([])
  ok(r.out.includes('插件目录'), '没跑 check')
})

/* ================= 9. 两个脚本的 profile 解析必须一致 ================= */
console.log('\n=== 9. setup.mjs 和 register.mjs 的 profile 解析一致 ===')

// 实测踩过：setup.mjs 认 DSH_HOME，register.mjs 只认 os.homedir()。
// 结果配置写进一个 profile，注册写进另一个 —— 装完 check 说「没注册」。
t('register.mjs 也认 DSH_HOME', () => {
  const src = fs.readFileSync(path.join(PLUGIN, 'register.mjs'), 'utf8')
  ok(src.includes('DSH_HOME'), 'register.mjs 没读 DSH_HOME')
  ok(src.includes('process.env'), 'register.mjs 没读环境变量')
})

t('两个脚本对同一个 DSH_HOME 解析出同一个 profile', () => {
  resetProfile()
  // setup.mjs profile → 打印它认的目录
  const setupProfile = run(['profile']).out.trim()

  // register.mjs 注册时会把 junction 建在它认的 profile 下，
  // 注册完检查那个 junction 是否出现在 setup.mjs 认的目录里。
  let regOut = ''
  try {
    regOut = execFileSync(process.execPath, [path.join(PLUGIN, 'register.mjs')], {
      cwd: PLUGIN,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
      env: { ...process.env, DSH_HOME: `${SIM_HOME}/.dsh` },
    })
  } catch (err) {
    regOut = (err.stdout ?? '') + (err.stderr ?? '')
  }

  const link = path.join(setupProfile, 'node_modules', 'dsh-plugin-obsidian')
  ok(
    fs.existsSync(link),
    `register.mjs 没把链接建到 setup.mjs 认的 profile 里。\n  setup 认：${setupProfile}\n  register 输出：${regOut.trim().slice(0, 300)}`,
  )
})

t('register.mjs 的 --profile 能指定目录', () => {
  const src = fs.readFileSync(path.join(PLUGIN, 'register.mjs'), 'utf8')
  ok(/opt\('--profile'\)/.test(src), '不支持 --profile')
})

/* ================= 收尾 ================= */
for (const d of [VAULT_OK, VAULT_EMPTY, VAULT_SPACE, VAULT_CN, SIM_HOME]) {
  fs.rmSync(d, { recursive: true, force: true })
}
fs.rmSync(VAULT_FILE, { force: true })

console.log(`\n${'='.repeat(55)}`)
console.log(`PASS ${pass}   FAIL ${fail}`)
process.exit(fail === 0 ? 0 : 1)
