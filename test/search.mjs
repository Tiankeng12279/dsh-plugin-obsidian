/**
 * 验证搜索的匹配规则：从 client.js 抽 splitTerms / matchLocal，用自带 fixture 跑验收项。
 *
 * 跑法：node test/search.mjs
 *
 * 自带数据，不依赖任何外部 vault —— 别人 clone 下来直接能跑。
 */
import { readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { loadVault } from '../shared/vault.js'

const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

function extract(name) {
  const i = src.indexOf(`function ${name}`)
  if (i < 0) throw new Error(`找不到 ${name}`)
  let depth = 0, started = false, j = i
  for (; j < src.length; j++) {
    const c = src[j]
    if (c === '{') { depth++; started = true }
    else if (c === '}') { depth--; if (started && depth === 0) { j++; break } }
  }
  return src.slice(i, j)
}

const factory = new Function(`
  ${extract('splitTerms')}
  ${extract('matchLocal')}
  return { splitTerms, matchLocal }
`)
const { splitTerms, matchLocal } = factory()

/* ------------------------------------------------------------------ */
/* 自带 fixture                                                        */

const VAULT = path.join(os.tmpdir(), 'kb-test-search').replace(/\\/g, '/')
rmSync(VAULT, { recursive: true, force: true })
mkdirSync(`${VAULT}/常青`, { recursive: true })
mkdirSync(`${VAULT}/归档`, { recursive: true })

const put = (rel, fm, body) => {
  const L = ['---']
  for (const [k, v] of Object.entries(fm)) {
    L.push(Array.isArray(v) ? `${k}: [${v.join(', ')}]` : `${k}: ${v}`)
  }
  L.push('---', '')
  writeFileSync(`${VAULT}/${rel}.md`, L.join('\n') + body, 'utf8')
}

put(
  '常青/mc-模组加载CME',
  { title: 'NeoForge 并行构造导致 HashMap CME', symptom: '模组加载崩 / ConcurrentModificationException', tags: ['minecraft', '并发'], status: '已验证' },
  '## 症状\n\n加载时崩。\n',
)
put(
  '常青/mc-依赖冲突',
  { title: '模组依赖冲突判据', symptom: '模组冲突 / 启动报依赖缺失', tags: ['minecraft', '依赖'], status: '已验证' },
  '## 症状\n\n依赖缺失。\n',
)
put(
  '常青/ikbc-K99-HID协议',
  { title: 'ikbc K99 HID 协议', symptom: '键盘 HID 命令', tags: ['外设', 'hid'], status: '已验证' },
  '## 症状\n\nHID 命令不明。\n',
)
put(
  '常青/8bitdo-手柄逆向',
  { title: '8bitdo 手柄逆向', symptom: '手柄协议 hid 报文', tags: ['外设', 'hid'], status: '已验证' },
  '## 症状\n\n报文看不懂。\n',
)
put(
  '常青/xiberia-电量协议',
  { title: 'xiberia 电量协议', symptom: '耳机电量 HID', tags: ['外设', 'hid'], status: '已验证' },
  '## 症状\n\n电量读不到。\n',
)
put(
  '常青/手机端同步',
  { title: '手机端同步知识库', symptom: '手机 git 同步', tags: ['git', '手机'], status: '已验证' },
  '## 症状\n\n手机上 pull 冲突。\n',
)
put(
  '常青/桌面端同步',
  { title: '桌面端同步', symptom: '电脑 git 同步', tags: ['git'], status: '草稿' },
  '## 症状\n\npush 失败。\n',
)
put(
  '归档/旧笔记',
  { title: '旧笔记', symptom: '归档的旧东西', tags: ['归档'], status: '已验证' },
  '## 症状\n\n旧。\n',
)

const IGNORE = ['.obsidian', '.trash', 'node_modules', '.git', 'build', '.gradle']
const notes = (await loadVault(VAULT, IGNORE, 'INDEX.md')).map((n) => ({
  path: n.rel,
  title: String(n.fm?.title ?? '').trim() || n.stem,
  symptom: String(n.fm?.symptom ?? '').trim(),
  tags: Array.isArray(n.tags) ? n.tags : [],
  status: String(n.fm?.status ?? '').trim(),
  updated: String(n.fm?.updated ?? '').trim(),
}))

let pass = 0, fail = 0
function t(name, fn) {
  try { const r = fn(); console.log(`PASS: ${name}${r ? ' → ' + r : ''}`); pass++ }
  catch (e) { console.log(`FAIL: ${name} — ${e.message}`); fail++ }
}
function eq(a, b, m) { if (a !== b) throw new Error(`${m || ''} 期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`) }
function ok(v, m) { if (!v) throw new Error(m || '断言失败') }

function search(q) {
  const terms = splitTerms(q)
  return terms.length === 0 ? notes : notes.filter((n) => matchLocal(n, terms))
}

console.log(`笔记总数: ${notes.length}\n`)

t('输入 CME', () => {
  const r = search('CME')
  ok(r.length >= 1, '应至少命中 1 篇')
  ok(r.some((n) => n.path.includes('CME')), `命中: ${r.map(n => n.path).join(',')}`)
  return `${r.length} 篇`
})

t('输入 hid（大小写不敏感）', () => {
  const lower = search('hid')
  const upper = search('HID')
  eq(lower.length, upper.length, '大小写结果应一致')
  ok(lower.length >= 3, `应至少 3 篇，实际 ${lower.length}`)
  return `${lower.length} 篇`
})

t('输入 mc 依赖（AND 逻辑）', () => {
  const r = search('mc 依赖')
  ok(r.length >= 1, '应命中')
  // AND 的本质是「比单关键词更窄」
  const onlyMc = search('mc').length
  const onlyDep = search('依赖').length
  ok(r.length < onlyMc, `AND 结果(${r.length}) 应少于单个 mc(${onlyMc})`)
  ok(r.length <= Math.min(onlyMc, onlyDep), `AND 结果(${r.length}) 应不超过任一单关键词`)
  return `${r.length} 篇`
})

t('输入 zzzz（无结果）', () => {
  eq(search('zzzz').length, 0)
  return '0 篇'
})

t('空查询恢复全部', () => {
  eq(search('').length, notes.length)
  eq(search('   ').length, notes.length)
  return `${notes.length} 篇`
})

t('按文件名搜能命中', () => {
  const r = search('mc-依赖冲突')
  ok(r.some((n) => n.path.includes('mc-依赖冲突')), `命中: ${r.map(n => n.path).join(',')}`)
  return `${r.length} 篇`
})

t('按症状词搜 ConcurrentModificationException', () => {
  const r = search('ConcurrentModificationException')
  ok(r.length >= 1, '应命中 CME 那篇（symptom 里有这个词）')
  return `${r.length} 篇`
})

t('按标签搜 外设', () => {
  const r = search('外设')
  ok(r.length >= 3, `应有 3 篇外设相关，实际 ${r.length}`)
  return `${r.length} 篇`
})

t('多关键词全部命中才留（AND 严格性）', () => {
  const a = search('git')
  const b = search('git 手机')
  ok(b.length <= a.length, `AND 不应扩大结果：git=${a.length}, git+手机=${b.length}`)
  ok(b.length >= 1, '应至少命中手机端那篇')
  return `git=${a.length} → git 手机=${b.length}`
})

rmSync(VAULT, { recursive: true, force: true })

console.log(`\n${fail === 0 ? '全部通过' : `${fail} 项失败`} (${pass} PASS / ${fail} FAIL)`)
process.exit(fail === 0 ? 0 : 1)
