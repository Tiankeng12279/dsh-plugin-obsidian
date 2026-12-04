// 验证搜索的匹配规则：从 client.js 抽 splitTerms / matchLocal，用真实列表数据跑验收项
import { readFileSync } from 'node:fs'
import { loadVault } from '../shared/vault.js'

const src = readFileSync('client.js', 'utf8')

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

// 用真实 vault 数据，模拟 routes.js 的 toMeta 投影
const IGNORE = ['.obsidian', '.trash', 'node_modules', '.git', 'build', '.gradle']
const notes = (await loadVault('D:/知识库/DeepSeek', IGNORE, 'INDEX.md')).map((n) => ({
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
  return `${r.length} 篇 · ${r.map(n => n.title).join(' / ')}`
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
  // 不写死上限：vault 增长后命中数会变（曾 1 篇，现 4 篇）。
  // AND 的本质是「比单关键词更窄」，用这个判据才稳定。
  const onlyMc = search('mc').length
  const onlyDep = search('依赖').length
  ok(r.length < onlyMc, `AND 结果(${r.length}) 应少于单个 mc(${onlyMc})`)
  ok(r.length <= Math.min(onlyMc, onlyDep), `AND 结果(${r.length}) 应不超过任一单关键词`)
  return `${r.length} 篇 · ${r.map(n => n.title).join(' / ')}`
})

t('输入 zzzz（无结果）', () => {
  const r = search('zzzz')
  eq(r.length, 0)
  return '0 篇'
})

t('空查询恢复全部', () => {
  eq(search('').length, notes.length)
  eq(search('   ').length, notes.length)
  return `${notes.length} 篇`
})

t('按文件名搜 mc 能命中 mc-依赖冲突', () => {
  const r = search('mc-依赖冲突')
  ok(r.some((n) => n.path.includes('mc-依赖冲突')), `命中: ${r.map(n => n.path).join(',')}`)
  return `${r.length} 篇`
})

t('按症状词搜 ConcurrentModificationException', () => {
  const r = search('ConcurrentModificationException')
  ok(r.length >= 1, '应命中 CME 那篇（symptom 里有这个词）')
  return `${r.length} 篇 · ${r.map(n => n.title).join(' / ')}`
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
  return `git=${a.length} → git 手机=${b.length}`
})

console.log(`\n${fail === 0 ? '全部通过' : `${fail} 项失败`} (${pass} PASS / ${fail} FAIL)`)
process.exit(fail === 0 ? 0 : 1)
