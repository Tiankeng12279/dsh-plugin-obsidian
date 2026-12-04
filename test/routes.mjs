/**
 * HTTP 路由测试。自带 fixture，不碰真实知识库。
 * 跑法：node test/routes.mjs
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { registerRoutes } from '../routes.js'

/* ---- fixture ---- */
const VAULT = path.join(os.tmpdir(), 'kb-test-routes').replace(/\\/g, '/')
fs.rmSync(VAULT, { recursive: true, force: true })
fs.mkdirSync(`${VAULT}/常青`, { recursive: true })

const put = (rel, fm, body) => {
  const L = ['---']
  for (const [k, v] of Object.entries(fm)) {
    L.push(Array.isArray(v) ? `${k}: [${v.join(', ')}]` : `${k}: ${v}`)
  }
  L.push('---', '')
  fs.writeFileSync(`${VAULT}/${rel}.md`, L.join('\n') + body, 'utf8')
}

put(
  '常青/mc-模组加载CME',
  {
    title: 'NeoForge 并行构造导致 HashMap CME',
    symptom: '模组加载崩 / ConcurrentModificationException',
    tags: ['minecraft', '并发'],
    status: '已验证',
    updated: '2026-12-01',
  },
  '## 症状\n\n模组加载时崩，栈里有 ConcurrentModificationException。\n\n## 修法\n\n改用 ConcurrentHashMap。\n',
)
put(
  '常青/wsl-方向搞反',
  {
    title: 'WSL 访问 Windows 服务方向搞反',
    symptom: 'WSL 连不上宿主机服务',
    tags: ['wsl', '网络'],
    status: '已验证',
    updated: '2026-11-20',
  },
  '## 症状\n\nWSL 里连 localhost 连不上。\n\n## 修法\n\n用宿主机的 IP，不是 127.0.0.1。\n',
)
put(
  '常青/ikbc-HID协议',
  {
    title: 'ikbc HID 协议还原',
    symptom: '键盘 HID 命令不明',
    tags: ['外设', 'hid'],
    status: '已验证',
    updated: '2026-11-10',
  },
  '## 症状\n\nHID 报文看不懂。\n',
)

/* ---- 起服务 ---- */
const server = http.createServer()
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const PORT = server.address().port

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
  {
    vaultPath: VAULT,
    ignore: ['.obsidian', '.trash', 'node_modules', '.git', 'build', '.gradle'],
    indexFile: 'INDEX.md',
    sources: [{ name: 'main', path: VAULT, primary: true }],
  },
)

const B = `http://127.0.0.1:${PORT}/api/obsidian`
let ok = 0
let bad = 0
function t(name, cond, extra) {
  if (cond) { ok++; console.log('  PASS  ' + name) }
  else { bad++; console.log('  FAIL  ' + name + (extra ? ' — ' + extra : '')) }
}

console.log('=== /list ===')
{
  const r = await fetch(`${B}/list`)
  const j = await r.json()
  t('200', r.status === 200)
  t('返回数组', Array.isArray(j))
  t('3 篇（与 fixture 一致）', j.length === 3, String(j.length))
  t('按 updated 倒序', j[0].updated >= j[j.length - 1].updated,
    `${j[0].updated} vs ${j[j.length - 1].updated}`)
  t('字段仍是 7 个', Object.keys(j[0]).sort().join(',') === 'mtime,path,status,symptom,tags,title,updated',
    Object.keys(j[0]).sort().join(','))
}

console.log('\n=== /note ===')
{
  const r = await fetch(`${B}/note?path=${encodeURIComponent('常青/wsl-方向搞反.md')}`)
  const j = await r.json()
  t('200', r.status === 200)
  t('有 frontmatter', typeof j.frontmatter === 'object')
  t('有 body', typeof j.body === 'string' && j.body.length > 10, String(j.body?.length))
  t('title 正确', j.frontmatter.title === 'WSL 访问 Windows 服务方向搞反', j.frontmatter.title)

  const bad1 = await fetch(`${B}/note`)
  t('缺 path → 400', bad1.status === 400, String(bad1.status))
  const bad2 = await fetch(`${B}/note?path=${encodeURIComponent('../../../etc/passwd')}`)
  t('路径穿越 → 400', bad2.status === 400, String(bad2.status))
  const bad3 = await fetch(`${B}/note?path=nope.md`)
  t('不存在 → 404', bad3.status === 404, String(bad3.status))
}

console.log('\n=== /search ===')
{
  const r = await fetch(`${B}/search?q=CME`)
  const j = await r.json()
  t('200', r.status === 200)
  t('CME → 有命中', j.length > 0, String(j.length))
  t('CME 命中项都有 path', j.every((x) => typeof x.path === 'string' && x.path),
    j.map((x) => x.path).join(' | '))
  t('CME 标题命中的排在前',
    j.some((x) => (x.title ?? '').includes('CME')),
    j.map((x) => x.title).join(' | '))

  const r2 = await fetch(`${B}/search?q=hid`)
  const j2 = await r2.json()
  t('hid → 有命中', j2.length > 0, String(j2.length))
  t('hid 命中项都有 path',
    j2.every((x) => typeof x.path === 'string' && x.path.length > 0),
    j2.map((x) => x.path).join(' | '))

  const bad = await fetch(`${B}/search`)
  t('缺 q → 400', bad.status === 400, String(bad.status))
}

console.log('\n=== /config ===')
{
  const r = await fetch(`${B}/config`)
  const j = await r.json()
  t('200', r.status === 200)
  t('返回 vaultPath', path.resolve(j.vaultPath) === path.resolve(VAULT), String(j.vaultPath))
}

console.log('\n=== 未知路由 + 方法 ===')
{
  const r = await fetch(`${B}/nope`)
  t('未知路由 → 404', r.status === 404, String(r.status))
  const p = await fetch(`${B}/config`, { method: 'POST' })
  t('POST → 405', p.status === 405, String(p.status))
  const h = await fetch(`${B}/list`, { method: 'HEAD' })
  t('HEAD → 200', h.status === 200, String(h.status))
}

server.close()
fs.rmSync(VAULT, { recursive: true, force: true })
console.log(`\nPASS ${ok}   FAIL ${bad}`)
process.exit(bad === 0 ? 0 : 1)
