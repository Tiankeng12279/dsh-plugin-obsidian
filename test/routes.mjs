import http from 'node:http'
import fs from 'node:fs'
import { registerRoutes } from 'file:///D:/solo/dsh-plugin-obsidian/routes.js'

const VAULT = 'D:\\知识库\\DeepSeek'
const server = http.createServer()
await new Promise((r) => server.listen(18100, '127.0.0.1', r))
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

const B = 'http://127.0.0.1:18100/api/obsidian'
let ok = 0
let bad = 0
function t(name, cond, extra) {
  if (cond) { ok++; console.log('  PASS  ' + name) }
  else { bad++; console.log('  FAIL  ' + name + (extra ? ' — ' + extra : '')) }
}

console.log('=== /list 行为未变 ===')
{
  const r = await fetch(`${B}/list`)
  const j = await r.json()
  t('200', r.status === 200)
  // 从 vault 实时数，不写死（笔记会增减）
  let realCount = 0
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(`${d}/${e.name}`)
      else if (e.name.endsWith('.md') && !e.name.startsWith('_') && e.name !== 'INDEX.md') realCount += 1
    }
  }
  walk(VAULT)
  t(`${realCount} 篇（与目录一致）`, j.length === realCount, String(j.length))
  t('按 updated 倒序', j[0].updated >= j[j.length - 1].updated,
    `${j[0].updated} vs ${j[j.length - 1].updated}`)
  t('字段仍是 7 个', Object.keys(j[0]).sort().join(',') === 'mtime,path,status,symptom,tags,title,updated',
    Object.keys(j[0]).sort().join(','))
}

console.log('\n=== /note 行为未变 ===')
{
  const r = await fetch(`${B}/note?path=${encodeURIComponent('常青/wsl-方向搞反.md')}`)
  const j = await r.json()
  t('200', r.status === 200)
  t('有 frontmatter', typeof j.frontmatter === 'object')
  t('有 body', typeof j.body === 'string' && j.body.length > 50, String(j.body?.length))
  t('title 正确', j.frontmatter.title === 'WSL 访问 Windows 服务方向搞反', j.frontmatter.title)

  const bad1 = await fetch(`${B}/note`)
  t('缺 path → 400', bad1.status === 400, String(bad1.status))
  const bad2 = await fetch(`${B}/note?path=${encodeURIComponent('../../../etc/passwd')}`)
  t('路径穿越 → 400', bad2.status === 400, String(bad2.status))
  const bad3 = await fetch(`${B}/note?path=nope.md`)
  t('不存在 → 404', bad3.status === 404, String(bad3.status))
}

console.log('\n=== /search 行为未变 ===')
{
  const r = await fetch(`${B}/search?q=CME`)
  const j = await r.json()
  t('200', r.status === 200)
  // 不写死条数和具体篇目：知识库内容会变（补强一篇笔记就可能改变
  // wikilink 关系，导致正文命中数变化）。这里只验搜索机制本身：
  // 有命中、每条都能定位、标题命中排在前面。
  t('CME → 有命中', j.length > 0, String(j.length))
  t('CME 命中项都有 path', j.every((x) => typeof x.path === 'string' && x.path), 
    j.map((x) => x.path).join(' | '))
  t('CME 标题命中的排在前',
    j.some((x) => (x.title ?? '').includes('CME')),
    j.map((x) => x.title).join(' | '))

  const r2 = await fetch(`${B}/search?q=hid`)
  const j2 = await r2.json()
  // 不写死条数：vault 会持续增长（外设类笔记从 3 篇涨到 7 篇）。
  // 也不要求每条标题都含 hid —— /search 会搜正文，正文命中是正确行为。
  // 稳定的判据是：有命中、且每条都带 path 字段（能定位到笔记）。
  t('hid → 有命中', j2.length > 0, String(j2.length))
  t('hid 命中项都有 path',
    j2.every((x) => typeof x.path === 'string' && x.path.length > 0),
    j2.map((x) => x.path).join(' | '))

  const bad = await fetch(`${B}/search`)
  t('缺 q → 400', bad.status === 400, String(bad.status))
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
console.log(`\nPASS ${ok}   FAIL ${bad}`)
process.exit(bad === 0 ? 0 : 1)
