/**
 * 离线测试：用假 ctx 驱动插件的全部工具，验证真实行为。
 * 跑法：node test/run.mjs
 */
import { apply } from '../index.js'

const registered = []
const ctx = {
  effect(fn) {
    fn()
  },
  tools: {
    register(tool) {
      registered.push(tool)
      return () => {}
    },
  },
}

apply(ctx, { vaultPath: 'D:/知识库/DeepSeek', indexFile: 'INDEX.md', ignore: ['.obsidian', '.trash'] })

const byName = Object.fromEntries(registered.map((t) => [t.name, t]))
console.log('注册工具:', Object.keys(byName).join(', '))
console.log('')

const show = (label, v) => {
  console.log(`=== ${label} ===`)
  const text = typeof v === 'object' && v && 'result' in v ? v.result : v && 'content' in v ? v.content : String(v)
  console.log(text)
  console.log('')
}

let failed = 0
const check = (label, cond, detail) => {
  if (!cond) {
    failed++
    console.log(`FAIL: ${label} ${detail ?? ''}`)
  } else {
    console.log(`PASS: ${label}`)
  }
}

// 1. search: 症状词
const s1 = await byName.obsidian_search.execute({ query: '模组加载崩' })
show('search: 症状词「模组加载崩」', s1)
check('症状词能命中 CME 笔记', s1.count === 1 && s1.result.includes('CME'))

// 2. search: 标签
const s2 = await byName.obsidian_search.execute({ tag: 'minecraft' })
show('search: tag=minecraft', s2)
check('标签过滤只命中 minecraft 笔记', s2.count >= 2 && !s2.result.includes('wsl'))

// 3. search: frontmatter 状态
const s3 = await byName.obsidian_search.execute({ fm: { status: '已验证' } })
show('search: status=已验证', s3)
check('状态过滤只返回已验证的', s3.count >= 2 && !s3.result.includes('草稿'))

// 4. search: 目录
const s4 = await byName.obsidian_search.execute({ where: '归档' })
show('search: where=归档', s4)
check('目录过滤命中 1 篇', s4.count === 1)

// 5. read: 整篇
const r1 = await byName.obsidian_read.execute({ path: '常青/mc-模组加载CME' })
show('read: 整篇', r1)
check('读到 frontmatter', r1.content.includes('symptom'))

// 6. read: 单节
const r2 = await byName.obsidian_read.execute({ path: '常青/mc-模组加载CME', section: '修法' })
show('read: section=修法', r2)
check('只返回修法节', r2.content.includes('FMLClientSetupEvent') && !r2.content.includes('## 症状'))

// 7. read: 不存在的节
try {
  await byName.obsidian_read.execute({ path: '常青/mc-模组加载CME', section: '不存在' })
  check('缺失节应报错', false)
} catch (e) {
  check('缺失节报错并列出可用标题', e.message.includes('症状'))
}

// 8. links
const l1 = await byName.obsidian_links.execute({ path: '常青/mc-模组加载CME', depth: 2 })
show('links: CME 笔记', l1)
check('出链含依赖冲突', l1.result.includes('mc-依赖冲突'))
// 反链条数会随 vault 增长（新笔记引用 CME 后从 1 变 3），
// 只断言「至少有一条反链」，不写死数字。
check('有反链', /反链 \([1-9]\d*\)/.test(l1.result), l1.result.match(/反链 \(\d+\)/)?.[0] ?? '无反链')

// 9. orphans — 有 tags 的不算孤儿，所以先造一个真孤儿
const { writeFile: wf, unlink: uf } = await import('node:fs/promises')
await wf('D:/知识库/DeepSeek/常青/真孤儿.md', '---\ntitle: 真孤儿\n---\n\n没人引用，也没标签。\n', 'utf8')
const o1 = await byName.obsidian_orphans.execute({})
show('orphans', o1)
check('真孤儿被识别', o1.result.includes('真孤儿'))
check('有 tags 的归档笔记不算孤儿', !o1.result.includes('脚本清理报告'))
await uf('D:/知识库/DeepSeek/常青/真孤儿.md').catch(() => {})

// 10. write: dryRun 默认
const w1 = await byName.obsidian_write.execute({
  path: '常青/测试新笔记',
  body: '## 症状\n\n测试。',
  frontmatter: { title: '测试', symptom: '测试用', tags: ['测试'] },
})
show('write: dryRun 默认', w1)
check('dryRun 默认不写', w1.written === false)

// 11. write: 真写
const w2 = await byName.obsidian_write.execute({
  path: '常青/测试新笔记',
  body: '## 症状\n\n测试。',
  frontmatter: { title: '测试', symptom: '测试用', tags: ['测试'], status: '草稿' },
  dryRun: false,
})
show('write: 真写', w2)
check('真写成功', w2.written === true)

// 12. write: 追加保留 frontmatter
const w3 = await byName.obsidian_write.execute({
  path: '常青/测试新笔记',
  body: '## 追加节\n\n追加内容。',
  mode: 'append',
  frontmatter: { status: '已验证' },
  dryRun: false,
})
const r3 = await byName.obsidian_read.execute({ path: '常青/测试新笔记' })
show('write: append 后读回', r3)
check('append 保留原正文', r3.content.includes('## 症状') && r3.content.includes('## 追加节'))
check('append 保留 title 并更新 status', r3.content.includes('已验证') && r3.content.includes('测试用'))

// 13. 路径穿越守卫
try {
  await byName.obsidian_read.execute({ path: '../../../etc/passwd' })
  check('路径穿越应被拒', false)
} catch (e) {
  check('路径穿越被拒', e.message.includes('越界'))
}

// 14. index 生成
const i1 = await byName.obsidian_index.execute({ sortBy: 'updated' })
show('index: 生成', i1)
check('索引条数 >= 4', i1.count >= 4)
check('索引表头正确', i1.result.includes('按 updated 排序'))

// 清理测试笔记
const { unlink } = await import('node:fs/promises')
await unlink('D:/知识库/DeepSeek/常青/测试新笔记.md').catch(() => {})

console.log('')
console.log(failed === 0 ? `全部通过` : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
