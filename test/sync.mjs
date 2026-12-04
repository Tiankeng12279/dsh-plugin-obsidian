/**
 * test/sync.mjs — 6B 同步路由测试
 *
 * 全程在 /tmp/kb-sync-test 这个隔离仓库里跑，**绝不碰真实 vault**。
 * push 那条路径用一个假的 origin（本地 bare 仓库）验证，不连 GitHub。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

import { registerRoutes } from 'file:///D:/solo/dsh-plugin-obsidian/routes.js'

// Node 的 /tmp 在 Windows 上不存在，用 os.tmpdir()
const TMP = os.tmpdir().replace(/\\/g, '/')
const REPO = `${TMP}/kb-sync-test`
const BARE = `${TMP}/kb-sync-bare`

// PATH 里可能没有 git（Git-Bash 的 /ucrt64/bin 不在 Node 的 PATH 里）
const GIT =
  [
    'C:/Program Files/Git/cmd/git.exe',
    'C:/Program Files/Git/bin/git.exe',
    'C:/msys64/ucrt64/bin/git.exe',
  ].find((p) => fs.existsSync(p)) ?? 'git'

let pass = 0
let fail = 0
const failures = []
function t(name, cond, detail = '') {
  if (cond) {
    pass += 1
    console.log(`  PASS  ${name}`)
  } else {
    fail += 1
    failures.push(name)
    console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`)
  }
}

const git = (args, cwd = REPO) =>
  execFileSync(GIT, ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
/* ------------------------------------------------------------------ */
/* 建一个 bare 远程，把隔离仓库连上去                                  */

// 每次都从零建，避免上一轮残留（上一次跑会留下提交）
fs.rmSync(REPO, { recursive: true, force: true })
fs.mkdirSync(`${REPO}/常青`, { recursive: true })
fs.mkdirSync(`${REPO}/归档`, { recursive: true })
execFileSync(GIT, ['init', '-q', '-b', 'main'], { cwd: REPO })
git(['config', 'user.email', 'test@test.local'])
git(['config', 'user.name', 'test'])
fs.writeFileSync(`${REPO}/INDEX.md`, '# INDEX\n')
fs.writeFileSync(
  `${REPO}/常青/笔记甲.md`,
  '---\ntitle: 笔记甲\nstatus: 已验证\nupdated: 2026-01-01\n---\n\n## 正文\n\n内容甲\n',
)

fs.rmSync(BARE, { recursive: true, force: true })
fs.mkdirSync(BARE, { recursive: true })
execFileSync(GIT, ['init', '-q', '--bare', '-b', 'main'], { cwd: BARE })

git(['add', '-A'])
git(['commit', '-q', '-m', '初始提交'])
git(['remote', 'add', 'origin', BARE])
git(['push', '-q', '-u', 'origin', 'main'])

/* ------------------------------------------------------------------ */
/* 起服务                                                              */

const server = http.createServer()
await new Promise((r) => server.listen(18199, '127.0.0.1', r))
registerRoutes(
  {
    get: () => ({
      register: (route) => {
        server.on('request', (req, res) => {
          const u = new URL(req.url, 'http://127.0.0.1')
          if (u.pathname.startsWith(route.path)) route.handler(req, res)
        })
        return () => {}
      },
    }),
  },
  { vaultPath: REPO, ignore: ['.obsidian'], indexFile: 'INDEX.md', sources: [] },
)

const B = 'http://127.0.0.1:18199/api/obsidian'
const getStatus = async () => (await fetch(`${B}/sync/status`)).json()
const push = async (message) => {
  const r = await fetch(`${B}/sync/push`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(message === undefined ? {} : { message }),
  })
  return { status: r.status, body: await r.json() }
}

/* ================= 1. 干净仓库 ================= */
console.log('\n=== 1. 干净仓库 ===')
{
  const s = await getStatus()
  t('clean:true', s.clean === true, String(s.clean))
  t('changes 是空数组', Array.isArray(s.changes) && s.changes.length === 0, JSON.stringify(s.changes))
  t('branch=main', s.branch === 'main', s.branch)
  t('ahead=0', s.ahead === 0, String(s.ahead))
  t('behind=0', s.behind === 0, String(s.behind))
  t('有 lastCommit', s.lastCommit && typeof s.lastCommit.hash === 'string', JSON.stringify(s.lastCommit))
  t('lastCommit 短哈希 7 位', s.lastCommit.hash.length === 7, s.lastCommit.hash)
  t('lastCommit 有 subject', s.lastCommit.subject === '初始提交', s.lastCommit.subject)
  t('conflicts 空', Array.isArray(s.conflicts) && s.conflicts.length === 0, JSON.stringify(s.conflicts))
}

/* ================= 2. 脏仓库列出文件 ================= */
console.log('\n=== 2. 脏仓库列出文件 ===')
{
  // 改一个、加一个、删一个
  fs.appendFileSync(path.join(REPO, '常青/笔记甲.md'), '\n补充一行\n')
  fs.writeFileSync(path.join(REPO, '常青/新笔记.md'), '---\ntitle: 新笔记\n---\n\n新内容\n')
  fs.rmSync(path.join(REPO, '归档'), { recursive: true, force: true })
  fs.mkdirSync(path.join(REPO, '归档'), { recursive: true })

  const s = await getStatus()
  t('clean:false', s.clean === false, String(s.clean))
  t('列出 2 个改动', s.changes.length === 2, JSON.stringify(s.changes))
  const byPath = Object.fromEntries(s.changes.map((c) => [c.path, c.code]))
  t('M 常青/笔记甲.md', byPath['常青/笔记甲.md'] === 'M', JSON.stringify(byPath))
  t('A 常青/新笔记.md', byPath['常青/新笔记.md'] === 'A', JSON.stringify(byPath))
  t('中文路径没被转义', s.changes.every((c) => !c.path.includes('\\3')), JSON.stringify(s.changes.map((c) => c.path)))
  t('每个 change 只有 code+path', s.changes.every((c) => Object.keys(c).sort().join(',') === 'code,path'),
    JSON.stringify(Object.keys(s.changes[0] ?? {})))
}

/* ================= 3. 无改动时不 commit ================= */
console.log('\n=== 3. 无改动时 pushed:false ===')
{
  // 先清干净
  git(['reset', '--hard', 'HEAD'])
  git(['clean', '-fd'])
  const r = await push()
  t('HTTP 200', r.status === 200, String(r.status))
  t('ok:true', r.body.ok === true, JSON.stringify(r.body))
  t('pushed:false', r.body.pushed === false, String(r.body.pushed))
  t('commit:null', r.body.commit === null, JSON.stringify(r.body.commit))
  t('summary 是「无改动」', r.body.summary === '无改动', r.body.summary)
}

/* ================= 4. behind>0 时拒绝 ================= */
console.log('\n=== 4. behind>0 拒绝 ===')
{
  // 制造「远程有新提交」：在 bare 里直接造一个提交
  const clone = '/tmp/kb-sync-clone'
  fs.rmSync(clone, { recursive: true, force: true })
  execFileSync(GIT, ['clone', '-q', BARE, clone], { stdio: 'ignore' })
  execFileSync(GIT, ['config', 'user.email', 'x@x.local'], { cwd: clone })
  execFileSync(GIT, ['config', 'user.name', 'x'], { cwd: clone })
  fs.writeFileSync(path.join(clone, '远程新增.md'), '远程的内容\n')
  execFileSync(GIT, ['add', '-A'], { cwd: clone })
  execFileSync(GIT, ['commit', '-q', '-m', '远程新增提交'], { cwd: clone })
  execFileSync(GIT, ['push', '-q', 'origin', 'main'], { cwd: clone, stdio: 'ignore' })

  // 本地 fetch 一下才知道 behind
  git(['fetch', '-q', 'origin'])

  const s = await getStatus()
  t('检测到 behind>0', s.behind > 0, String(s.behind))

  // 本地也造一个改动，确保不是因为 clean 才拒绝
  fs.writeFileSync(path.join(REPO, '本地改动.md'), '本地内容\n')
  const r = await push()
  t('ok:false', r.body.ok === false, JSON.stringify(r.body))
  t('stage=precheck', r.body.stage === 'precheck', String(r.body.stage))
  t('提示远程有新提交', /远程有新提交/.test(r.body.error ?? ''), r.body.error)
  t('提示要手动 pull', /pull/.test(r.body.error ?? ''), r.body.error)
  t('没产生新提交', git(['log', '-1', '--format=%s']) !== '知识库更新：1 篇笔记', git(['log', '-1', '--format=%s']))

  // 清理：本地也同步到远程，避免影响后续
  git(['reset', '--hard', 'origin/main'])
  git(['clean', '-fd'])
  fs.rmSync(path.join(REPO, '本地改动.md'), { force: true })
}

/* ================= 5. 冲突标记拒绝 ================= */
console.log('\n=== 5. 冲突标记拒绝 ===')
{
  // 制造一个 UU 冲突
  git(['checkout', '-q', '-b', 'conflict-branch'])
  fs.writeFileSync(path.join(REPO, 'INDEX.md'), '# 分支版\n')
  git(['add', '-A'])
  git(['commit', '-q', '-m', '分支改 INDEX'])
  git(['checkout', '-q', 'main'])
  fs.writeFileSync(path.join(REPO, 'INDEX.md'), '# 主干版\n')
  git(['add', '-A'])
  git(['commit', '-q', '-m', '主干改 INDEX'])
  try {
    git(['merge', 'conflict-branch'])
  } catch {
    /* 预期冲突 */
  }

  const s = await getStatus()
  t('检测到冲突', s.conflicts.length > 0, JSON.stringify(s.conflicts))

  const r = await push()
  t('ok:false', r.body.ok === false, JSON.stringify(r.body))
  t('stage=precheck', r.body.stage === 'precheck', String(r.body.stage))
  t('提示冲突', /冲突/.test(r.body.error ?? ''), r.body.error)

  git(['merge', '--abort'])
  git(['branch', '-D', 'conflict-branch'])
}

/* ================= 6. 敏感文件拒绝 ================= */
console.log('\n=== 6. 敏感文件拒绝 ===')
{
  fs.writeFileSync(path.join(REPO, '.env'), 'SECRET=abc\n')
  const s = await getStatus()
  t('列出 .env', s.changes.some((c) => c.path === '.env'), JSON.stringify(s.changes.map((c) => c.path)))

  const r = await push()
  t('ok:false', r.body.ok === false, JSON.stringify(r.body))
  t('stage=precheck', r.body.stage === 'precheck', String(r.body.stage))
  t('提示敏感文件', /敏感文件/.test(r.body.error ?? ''), r.body.error)
  t('没提交 .env', !git(['log', '--all', '--format=%s']).includes('.env'), '')

  fs.rmSync(path.join(REPO, '.env'), { force: true })
}

/* ================= 7. 正常推送 ================= */
console.log('\n=== 7. 正常推送 ===')
{
  git(['reset', '--hard', 'HEAD'])
  git(['clean', '-fd'])
  fs.writeFileSync(path.join(REPO, '常青/要推送.md'), '---\ntitle: 要推送\n---\n\n推送内容\n')

  const r = await push()
  t('ok:true', r.body.ok === true, JSON.stringify(r.body))
  t('pushed:true', r.body.pushed === true, String(r.body.pushed))
  t('commit 是 7 位短哈希', /^[0-9a-f]{7}$/.test(r.body.commit ?? ''), String(r.body.commit))
  t('summary 含文件数', /1 个文件/.test(r.body.summary ?? ''), r.body.summary)
  t('summary 含行数变化', /\+\d+ -\d+/.test(r.body.summary ?? ''), r.body.summary)
  t('远程确实收到了', git(['log', '--oneline', 'origin/main']).includes(r.body.commit), '')

  // 推完应该干净
  const s = await getStatus()
  t('推完 clean:true', s.clean === true, String(s.clean))
  t('推完 ahead=0', s.ahead === 0, String(s.ahead))
}

/* ================= 8. 自动提交信息 ================= */
console.log('\n=== 8. 自动提交信息 ===')
{
  // 只有修改
  fs.appendFileSync(path.join(REPO, '常青/要推送.md'), '\n再改一行\n')
  const r1 = await push()
  t('只有 M 时用「修改 N 篇」', /知识库更新：修改 1 篇/.test(git(['log', '-1', '--format=%s'])),
    git(['log', '-1', '--format=%s']))
  t('推送成功', r1.body.ok === true, JSON.stringify(r1.body))

  // 有新增
  fs.writeFileSync(path.join(REPO, '常青/新增一.md'), 'x\n')
  fs.writeFileSync(path.join(REPO, '常青/新增二.md'), 'y\n')
  await push()
  const msg = git(['log', '-1', '--format=%B'])
  t('有 A 时用「N 篇笔记（日期）」', /知识库更新：2 篇笔记（\d{4}-\d{2}-\d{2}）/.test(msg), msg.split('\n')[0])
  t('列出新增文件名', /新增：新增一、新增二/.test(msg), msg)
}

/* ================= 9. 自定义 message ================= */
console.log('\n=== 9. 自定义 message ===')
{
  fs.writeFileSync(path.join(REPO, '常青/自定义.md'), 'z\n')
  await push('自定义提交信息测试')
  t('用了自定义信息', git(['log', '-1', '--format=%s']) === '自定义提交信息测试', git(['log', '-1', '--format=%s']))
}

/* ================= 10. 无 token 泄漏 ================= */
console.log('\n=== 10. 无 token 泄漏 ===')
{
  fs.writeFileSync(path.join(REPO, '常青/再改.md'), 'w\n')
  const r = await push()
  const raw = JSON.stringify(r.body)
  t('响应里没有 gh*_ token', !/gh[pousr]_[A-Za-z0-9]+/.test(raw), raw.slice(0, 200))
  t('响应里没有 x-access-token', !/x-access-token/.test(raw), raw.slice(0, 200))
  t('响应里没有 github.com', !/github\.com/.test(raw), raw.slice(0, 200))

  const s = await getStatus()
  const raw2 = JSON.stringify(s)
  t('status 里也没有 token', !/gh[pousr]_[A-Za-z0-9]+/.test(raw2), raw2.slice(0, 200))
}

/* ================= 11. 不 force push ================= */
console.log('\n=== 11. 不 force push ===')
{
  const src = fs.readFileSync('D:/solo/dsh-plugin-obsidian/routes.js', 'utf8')
  // 只检查 push 相关代码段，注释里出现「force」是允许的
  const codeLines = src.split('\n').filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
  const code = codeLines.join('\n')
  t('代码里没有 --force', !/--force/.test(code), '')
  t('push 参数里没有 -f', !/'push',\s*'-f'/.test(code) && !/'push',\s*'--force'/.test(code), '')
  // 确认 push 调用只有一种形态
  const pushCalls = code.match(/execFileP\(\s*'git',\s*\[[^\]]*'push'[^\]]*\]/g) ?? []
  t('只有一处 push 调用', pushCalls.length === 1, String(pushCalls.length))
  t('push 参数不含 force', !pushCalls.some((c) => /force|'-f'/.test(c)), pushCalls.join(' | '))
}

/* ================= 12. 方法约束 ================= */
console.log('\n=== 12. 方法约束 ===')
{
  const rGet = await fetch(`${B}/sync/push`)
  t('GET /sync/push 回 405', rGet.status === 405, String(rGet.status))

  const rPost = await fetch(`${B}/sync/status`, { method: 'POST' })
  t('POST /sync/status 回 405', rPost.status === 405, String(rPost.status))

  // 现有只读路由没被影响
  const rList = await fetch(`${B}/list`)
  t('/list 仍 200', rList.status === 200, String(rList.status))
  const rCfg = await fetch(`${B}/config`)
  t('/config 仍 200', rCfg.status === 200, String(rCfg.status))
  const rNote = await fetch(`${B}/note?path=${encodeURIComponent('常青/笔记甲.md')}`)
  t('/note 仍 200', rNote.status === 200, String(rNote.status))
  const rSearch = await fetch(`${B}/search?q=内容`)
  t('/search 仍 200', rSearch.status === 200, String(rSearch.status))
}

/* ================= 13. 路由代码不写死仓库 ================= */
console.log('\n=== 13. 远程地址从 git 读 ===')
{
  const src = fs.readFileSync('D:/solo/dsh-plugin-obsidian/routes.js', 'utf8')
  t('没写死 Tiankeng12279', !/Tiankeng12279/.test(src), '')
  t('从 remote get-url 读', /remote',\s*'get-url'/.test(src), '')
  t('脱敏函数覆盖 gh token', /gh\[pousr\]_/.test(src), '')
  t('脱敏函数覆盖 x-access-token', /x-access-token:/.test(src), '')
}

/* ================= 14. 客户端按钮静态检查 ================= */
console.log('\n=== 14. 客户端同步按钮 ===')
{
  const src = fs.readFileSync('D:/solo/dsh-plugin-obsidian/client.js', 'utf8')

  t('有 kb-sync 类', /kb-sync/.test(src), '')
  t('有 SyncIcon', /function SyncIcon/.test(src), '')
  t('有 postJson 辅助', /async function postJson/.test(src), '')
  t('调 /sync/status', /\/sync\/status/.test(src), '')
  t('调 /sync/push', /\/sync\/push/.test(src), '')
  t('用 POST 方法', /method: 'POST'/.test(src), '')

  // 按钮在 kb-side-head 内，且排在 kb-scan 之后
  const headIdx = src.indexOf("'kb-side-head'")
  const scanIdx = src.indexOf("'kb-scan' +")
  const syncIdx = src.indexOf("'kb-sync' +")
  t('按钮在 kb-side-head 之后', headIdx > 0 && syncIdx > headIdx, `${headIdx} / ${syncIdx}`)
  t('同步按钮在扫描按钮之后', scanIdx > 0 && syncIdx > scanIdx, `scan=${scanIdx} sync=${syncIdx}`)

  // 状态显示
  t('有「同步中…」', /同步中…/.test(src), '')
  t('有「已同步」', /已同步/.test(src), '')
  t('有「确认推送」', /确认推送/.test(src), '')
  t('有「取消」', /'取消'/.test(src), '')
  t('有「待提交」', /待提交/.test(src), '')
  t('有「远程状态」', /远程状态/.test(src), '')

  // 样式只用变量，无硬编码颜色
  const cssStart = src.indexOf('.kb-sync{')
  const cssEnd = src.indexOf('/* 文件树 */')
  const css = src.slice(cssStart, cssEnd)
  t('kb-sync 有样式', cssStart > 0 && cssEnd > cssStart, '')
  t('无 hex 颜色', !/#[0-9a-fA-F]{3,8}\b/.test(css), (css.match(/#[0-9a-fA-F]{3,8}/) ?? [''])[0])
  t('无 rgb()/rgba()', !/rgba?\(/.test(css), (css.match(/rgba?\([^)]*\)/) ?? [''])[0])
  // 具名颜色：要排除 white-space / blacklist 这类属性名里的巧合
  const namedColor = css.match(/(?<![\w-])(red|green|blue|white|black|gray|grey)(?![\w-])/g)
  t('无具名颜色', !namedColor, (namedColor ?? []).join(','))
  t('用了 brand-primary', /--dsw-alias-brand-primary/.test(css), '')
  t('用了 state-error-primary', /--dsw-alias-state-error-primary/.test(css), '')
  t('用了 bg-layer-2', /--dsw-alias-bg-layer-2/.test(css), '')
  t('按钮高度 24px', /height:24px/.test(css), '')

  // 有改动时高亮
  t('有 kb-sync-dirty 高亮态', /kb-sync-dirty/.test(src), '')
  t('dirty 用 brand-primary', /\.kb-sync-dirty\{[^}]*brand-primary/.test(src), '')
  // 推送中禁用
  t('pushing 时 disabled', /disabled: syncState === 'pushing'/.test(src), '')
}

server.close()

/* ------------------------------------------------------------------ */
console.log(`\n${'='.repeat(55)}`)
console.log(`PASS ${pass}   FAIL ${fail}`)
if (fail > 0) {
  console.log('\n失败项：')
  for (const f of failures) console.log('  - ' + f)
  process.exit(1)
}
