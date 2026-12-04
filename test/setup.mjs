/**
 * test/setup.mjs — setup.mjs 的安装命令测试
 *
 * 全是离线跑：用临时目录造假 vault，不碰真实知识库。
 * 重点验三件事：
 *   1. 不可用的路径必须被拒（不能写坏配置）
 *   2. 生成的 yml 能被插件正确解析（路径带空格/反斜杠/中文都不崩）
 *   3. check 的退出码能反映真实状态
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

/** 跑 setup.mjs，返回 {code, out, err}。不抛错。 */
function run(args, cwd = PLUGIN) {
  try {
    const out = execFileSync(process.execPath, [SETUP, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    })
    return { code: 0, out, err: '' }
  } catch (err) {
    return { code: err.status ?? 1, out: err.stdout ?? '', err: err.stderr ?? '' }
  }
}

/* ------------------------------------------------------------------ */
/* 造假 vault                                                          */

const VAULT_OK = `${TMP}/kb-setup-ok`
const VAULT_EMPTY = `${TMP}/kb-setup-empty`
const VAULT_FILE = `${TMP}/kb-setup-file.txt`
const VAULT_SPACE = `${TMP}/kb setup 带 空格`
const VAULT_CN = `${TMP}/知识库 测试`

function prep() {
  for (const d of [VAULT_OK, VAULT_EMPTY, VAULT_SPACE, VAULT_CN]) {
    fs.rmSync(d, { recursive: true, force: true })
    fs.mkdirSync(d, { recursive: true })
  }
  fs.rmSync(VAULT_FILE, { force: true })
  fs.writeFileSync(VAULT_FILE, 'x', 'utf8')

  // 正常的：有 md + .obsidian
  fs.mkdirSync(path.join(VAULT_OK, '.obsidian'), { recursive: true })
  fs.writeFileSync(path.join(VAULT_OK, 'a.md'), '# a', 'utf8')
  fs.mkdirSync(path.join(VAULT_OK, 'sub'), { recursive: true })
  fs.writeFileSync(path.join(VAULT_OK, 'sub', 'b.md'), '# b', 'utf8')

  // 带空格的
  fs.mkdirSync(path.join(VAULT_SPACE, '.obsidian'), { recursive: true })
  fs.writeFileSync(path.join(VAULT_SPACE, 'x.md'), '# x', 'utf8')

  // 中文 + 空格
  fs.writeFileSync(path.join(VAULT_CN, '笔记.md'), '# 笔记', 'utf8')
  // VAULT_EMPTY 保持空
}
prep()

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

/* ================= 2. 正常写入 ================= */
console.log('\n=== 2. 正常写入 ===')

const PATCH = path.join(PLUGIN, 'cordis.patch.yml')
const BEFORE = fs.existsSync(PATCH) ? fs.readFileSync(PATCH, 'utf8') : null

t('可用 vault → 退出码 0 且写出配置', () => {
  const r = run(['write', '--vault', VAULT_OK])
  eq(r.code, 0, `退出码 ${r.err}`)
  ok(fs.existsSync(PATCH), '没生成 cordis.patch.yml')
  const yml = fs.readFileSync(PATCH, 'utf8')
  ok(yml.includes('vaultPath'), '缺 vaultPath')
  ok(yml.includes('- id: obsidian'), '缺插件条目')
  ok(yml.includes("name: '@local/dsh-plugin-obsidian'"), '缺包名')
})

t('写出的路径能被正确解析回来', () => {
  const yml = fs.readFileSync(PATCH, 'utf8')
  const m = yml.match(/^\s*vaultPath:\s*(.+)$/m)
  ok(m, '解析不到 vaultPath')
  let v = m[1].trim()
  if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) {
    v = v.slice(1, -1).replace(/''/g, "'")
  }
  eq(path.resolve(v), path.resolve(VAULT_OK), '路径不一致')
})

t('带空格的路径能写能读', () => {
  const r = run(['write', '--vault', VAULT_SPACE])
  eq(r.code, 0, r.err)
  const yml = fs.readFileSync(PATCH, 'utf8')
  ok(yml.includes('kb setup 带 空格'), '路径没写进去')
  // 含空格必须加引号，否则 yaml 解析成多个 token
  const m = yml.match(/^\s*vaultPath:\s*(.+)$/m)
  ok(/^['"]/.test(m[1].trim()), '含空格的路径没加引号')
})

t('中文路径能写', () => {
  const r = run(['write', '--vault', VAULT_CN])
  eq(r.code, 0, r.err)
  ok(fs.readFileSync(PATCH, 'utf8').includes('知识库 测试'), '中文路径没写进去')
})

t('--source 可重复，生成 sources 列表', () => {
  const r = run([
    'write',
    '--vault', VAULT_OK,
    '--source', `甲=${VAULT_SPACE}`,
    '--source', `乙=${VAULT_CN}`,
  ])
  eq(r.code, 0, r.err)
  const yml = fs.readFileSync(PATCH, 'utf8')
  ok(/sources:\s*\n\s+- name:/.test(yml), '没生成 sources 列表')
  ok(yml.includes('甲'), '缺第一个来源')
  ok(yml.includes('乙'), '缺第二个来源')
})

t('不存在的 --source 被跳过而不是报错', () => {
  const r = run(['write', '--vault', VAULT_OK, '--source', `幽灵=${TMP}/kb-setup-ghost`])
  eq(r.code, 0, '应该成功')
  const yml = fs.readFileSync(PATCH, 'utf8')
  ok(!yml.includes('幽灵'), '不存在的来源不该写进配置')
})

t('没有 --source 时写 sources: []', () => {
  run(['write', '--vault', VAULT_OK])
  ok(/sources:\s*\[\]/.test(fs.readFileSync(PATCH, 'utf8')), '应该是空数组')
})

t('重复 write 会备份旧配置', () => {
  run(['write', '--vault', VAULT_OK])
  run(['write', '--vault', VAULT_SPACE])
  ok(fs.existsSync(`${PATCH}.bak`), '没生成 .bak')
})

/* ================= 3. verify ================= */
console.log('\n=== 3. verify ===')

t('配置可用时 verify 退出码 0', () => {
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
  run(['write', '--vault', gone])
  fs.rmSync(gone, { recursive: true, force: true })
  const r = run(['verify'])
  eq(r.code, 1, '应该失败')
  ok(/不可用|不存在/.test(r.err), `原因不对：${r.err}`)
})

/* ================= 4. detect ================= */
console.log('\n=== 4. detect ===')

t('detect 输出候选（含现有配置指向的）', () => {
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

/* ================= 5. check ================= */
console.log('\n=== 5. check ===')

t('check 输出关键字段', () => {
  run(['write', '--vault', VAULT_OK])
  const r = run(['check'])
  for (const k of ['node', '插件目录', '配置文件', 'vaultPath', 'vault 状态', '已注册']) {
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

t('vault 不可用时 check 退出码 1', () => {
  const gone = `${TMP}/kb-setup-gone2`
  fs.mkdirSync(gone, { recursive: true })
  fs.writeFileSync(path.join(gone, 'q.md'), '# q', 'utf8')
  run(['write', '--vault', gone])
  fs.rmSync(gone, { recursive: true, force: true })
  const r = run(['check'])
  eq(r.code, 1, '应该报问题')
  ok(/不可用|不存在/.test(r.out), `问题没打出来：${r.out}`)
})

/* ================= 6. 帮助与未知命令 ================= */
console.log('\n=== 6. CLI 边界 ===')

t('--help 列出四个命令', () => {
  const r = run(['--help'])
  eq(r.code, 0)
  for (const c of ['check', 'detect', 'write', 'verify']) {
    ok(r.out.includes(c), `帮助里缺 ${c}`)
  }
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

/* ================= 7. 模拟新机器 ================= */
console.log('\n=== 7. 新机器场景（回归）===')

// 缺陷 1：detect 曾经写死开发机的绝对路径，
// 在别人机器上会认出根本不存在的目录，或更糟——认出上一个用户的知识库。
t('detect 不写死开发机绝对路径', () => {
  const src = fs.readFileSync(SETUP, 'utf8')
  const seg = src.slice(src.indexOf('function cmdDetect'), src.indexOf('function cmdWrite'))
  // 盘符 + 固定中文目录名，是这类写死的典型形态
  ok(!/[A-Z]:\\?\/[^\s'"]*知识库/.test(seg), 'cmdDetect 里有写死的盘符路径')
  ok(!/[A-Z]:\\?\/[^\s'"]*模组/.test(seg), 'cmdDetect 里有写死的盘符路径')
  // 应该只用 home 派生
  ok(seg.includes('path.join(home'), '没用 home 派生候选路径')
})

t('detect 不把自己（插件目录）列成候选', () => {
  const src = fs.readFileSync(SETUP, 'utf8')
  const seg = src.slice(src.indexOf('function cmdDetect'), src.indexOf('function cmdWrite'))
  ok(seg.includes('SELF'), '没有排除自身的逻辑')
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

// 缺陷 2：没配置文件时 check 曾经退出码 0（放在 notes 里），
// agent 会误判「已经装好了」。
t('没配置文件时 check 退出码必须是 1', () => {
  const saved = fs.existsSync(PATCH) ? fs.readFileSync(PATCH, 'utf8') : null
  fs.rmSync(PATCH, { force: true })
  try {
    const r = run(['check'])
    eq(r.code, 1, '没配置却返回 0，agent 会误判')
    ok(/cordis\.patch\.yml/.test(r.out), '没说缺配置')
  } finally {
    if (saved !== null) fs.writeFileSync(PATCH, saved, 'utf8')
  }
})

t('check 有「就绪」字段且未装完时为否', () => {
  const saved = fs.existsSync(PATCH) ? fs.readFileSync(PATCH, 'utf8') : null
  fs.rmSync(PATCH, { force: true })
  try {
    const r = run(['check'])
    ok(r.out.includes('就绪'), '缺「就绪」字段')
    ok(/就绪\s+否/.test(r.out), '未装完却说就绪')
  } finally {
    if (saved !== null) fs.writeFileSync(PATCH, saved, 'utf8')
  }
})

t('check --json 带 ready 布尔字段', () => {
  const r = run(['check', '--json'])
  let obj
  try {
    obj = JSON.parse(r.out)
  } catch {
    throw new Error(`不是合法 JSON：${r.out.slice(0, 200)}`)
  }
  ok(typeof obj.ready === 'boolean', '缺 ready 布尔字段')
})

t('装完时 check 退出码 0 且 ready 为真', () => {
  run(['write', '--vault', VAULT_OK])
  const r = run(['check', '--json'])
  const obj = JSON.parse(r.out)
  // 这台机器上插件是注册过的，所以应该 ready
  if (obj.linkedHere) {
    eq(r.code, 0, `应该 0，problems: ${JSON.stringify(obj.problems)}`)
    eq(obj.ready, true, 'ready 应该是 true')
  } else {
    eq(obj.ready, false, '没注册到当前目录时 ready 应该是 false')
  }
})

// 缺陷 3：光看「profile 里有链接」不够。
// 在临时目录克隆一份来试时，profile 里注册的还是老的那份，
// check 却说「已注册」——重启后加载的不是手上这份代码。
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

t('链接指向别处时 ready 必须为假', () => {
  const r = run(['check', '--json'])
  const obj = JSON.parse(r.out)
  if (obj.linked && !obj.linkedHere) {
    eq(obj.ready, false, '指向别处时不能报 ready')
    ok(obj.problems.some((p) => p.includes('另一个副本')), `没报指向问题：${obj.problems.join(' / ')}`)
  } else {
    ok(true) // 本机指向自己，跳过
  }
})

/* ================= 收尾：恢复真实配置 ================= */
console.log('\n=== 恢复 ===')

t('恢复测试前的配置', () => {
  if (BEFORE !== null) {
    fs.writeFileSync(PATCH, BEFORE, 'utf8')
    ok(true)
  } else {
    fs.rmSync(PATCH, { force: true })
    ok(true)
  }
  fs.rmSync(`${PATCH}.bak`, { force: true })
})

for (const d of [VAULT_OK, VAULT_EMPTY, VAULT_SPACE, VAULT_CN]) {
  fs.rmSync(d, { recursive: true, force: true })
}
fs.rmSync(VAULT_FILE, { force: true })

console.log(`\n${'='.repeat(55)}`)
console.log(`PASS ${pass}   FAIL ${fail}`)
process.exit(fail === 0 ? 0 : 1)
