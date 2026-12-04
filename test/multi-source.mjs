/**
 * 多来源 + 扫描工具的实测。
 * 跑法：node test/multi-source.mjs
 *
 * 主库也是临时 fixture，**不碰任何真实知识库**。
 */
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { writeFile, mkdir, rm } from 'node:fs/promises'

const TMP = path.join(os.tmpdir(), 'kb-test-multi-source').replace(/\\/g, '/')
const VAULT = `${TMP}/main`
await rm(TMP, { recursive: true, force: true })
await mkdir(`${VAULT}/常青`, { recursive: true })
await mkdir(`${TMP}/ext/docs`, { recursive: true })
await mkdir(`${TMP}/ext/_rev`, { recursive: true })

// 主库里放一篇，证明主库可写
await writeFile(
  `${VAULT}/常青/主库笔记.md`,
  '---\ntitle: 主库笔记\ntags: [主库]\n---\n\n## 症状\n\n主库里的笔记。\n',
  'utf8',
)

await writeFile(
  `${TMP}/ext/docs/IKBC-K99-HID协议.md`,
  '# ikbc K99 HID 命令协议还原\n\n' + 'A'.repeat(1500) + '\n',
  'utf8',
)
await writeFile(
  `${TMP}/ext/docs/随便记一下.md`,
  '# 随便记\n\n短。\n',
  'utf8',
)
await writeFile(
  `${TMP}/ext/_rev/已知问题.md`,
  '---\ntitle: 已知问题\nstatus: 已验证\n---\n\n## 症状\n\n' + 'B'.repeat(1200) + '\n',
  'utf8',
)
// 回归：行内引用编号 #47 不能被当成标签
await writeFile(
  `${TMP}/ext/_rev/引用编号.md`,
  '---\ntitle: 引用编号\n---\n\n见 1.txt #47 起共 8 帧，另见 #8 与 #9295。真实标签是 #hid 和 #协议。\n' +
    'C'.repeat(1200) + '\n',
  'utf8',
)

const registered = []
const ctx = { effect: (f) => f(), tools: { register: (t) => (registered.push(t), () => {}) } }
apply(ctx, {
  vaultPath: VAULT,
  indexFile: 'INDEX.md',
  ignore: ['.obsidian', '.trash', 'node_modules'],
  sources: [{ name: 'ext', path: `${TMP}/ext` }],
})
const T = Object.fromEntries(registered.map((t) => [t.name, t]))

let failed = 0
const check = (label, cond, detail) => {
  if (!cond) {
    failed++
    console.log(`FAIL: ${label} ${detail ?? ''}`)
  } else console.log(`PASS: ${label}`)
}

// 1. 搜索能跨到只读来源
const s1 = await T.obsidian_search.execute({ query: 'ikbc' })
check('跨来源搜索命中外部文档', s1.count >= 1 && s1.result.includes('IKBC'))
check('结果标注只读来源', s1.result.includes('只读来源'))

// 2. 读取外部文档
const r1 = await T.obsidian_read.execute({ path: 'docs/IKBC-K99-HID协议' })
check('读取外部文档成功', r1.content.includes('HID 命令协议还原'))
check('读取结果带来源提示', r1.content.includes('只读来源'))

// 3. 写入外部来源必须被拒
let rejected = false
try {
  await T.obsidian_write.execute({ path: 'docs/x', body: 'y', source: 'ext', dryRun: false })
} catch (e) {
  rejected = e.message.includes('只读来源')
}
check('写入只读来源被拒绝', rejected)

// 4. 主库写入仍正常
const w1 = await T.obsidian_write.execute({
  path: '常青/来源测试',
  body: '## 症状\n\n测试。',
  frontmatter: { title: '来源测试', tags: ['测试'] },
  dryRun: false,
})
check('主库写入正常', w1.written === true)
await rm(`${VAULT}/常青/来源测试.md`, { force: true })

// 5. scan 找出候选并分档
const c1 = await T.obsidian_scan.execute({ roots: [`${TMP}/ext`], minBytes: 800 })
console.log('--- scan ---')
console.log(c1.result)
check('scan 捞出协议文档', c1.result.includes('IKBC-K99-HID协议'))
check('scan 过滤掉小文件', !c1.result.includes('随便记一下'))
check('scan 区分带 frontmatter', c1.result.includes('已带 frontmatter') && c1.result.includes('裸文档'))

// 6. 索引不收外部来源
const i1 = await T.obsidian_index.execute({ dryRun: true })
check('索引不含外部文档', !i1.result.includes('IKBC'))

// 7. 回归：行内引用编号不当标签
const s7 = await T.obsidian_search.execute({ query: '引用编号', snippet: false })
// 标签渲染在路径行（`rel` · #tag #tag 那一段），snippet 里的原文不算
const tagLine = s7.result.split('\n').find((l) => l.startsWith('`')) ?? ''
check('行内编号 #47 未被当成标签', !/#(47|8|9295)\b/.test(tagLine), `标签行：${tagLine}`)
check('真实标签仍被识别', tagLine.includes('#hid') || tagLine.includes('#协议'), `标签行：${tagLine}`)

await rm(TMP, { recursive: true, force: true })
console.log('')
console.log(failed === 0 ? '全部通过' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
