// 从 client.js 抽出渲染器做真实测试：用 h() 桩函数记录 React 元素树
import { readFileSync } from 'node:fs'

const src = readFileSync('client.js', 'utf8')

// 抽出 INLINE_SOURCE 常量 + 各 helper 函数体
function extract(name) {
  const i = src.indexOf(`function ${name}`)
  if (i < 0) throw new Error(`找不到 ${name}`)
  // 括号配对找函数结束
  let depth = 0, started = false, j = i
  for (; j < src.length; j++) {
    const c = src[j]
    if (c === '{') { depth++; started = true }
    else if (c === '}') { depth--; if (started && depth === 0) { j++; break } }
  }
  return src.slice(i, j)
}

const inlineSrcM = src.match(/const INLINE_SOURCE\s*=[\s\S]*?\n\s*\n/)
// 正则常量与箭头函数常量（isCJK 依赖 CJK）。INLINE_SOURCE 由上面单独抽，这里排除。
const constM = [...src.matchAll(/^\s*const (CJK|isCJK)\s*=[\s\S]*?$/gm)].map((m) => m[0])
const helpers = ['isTableSep', 'splitRow', 'alignOf', 'joinSoft', 'startsBlock', 'parseInline', 'mdToReact']
const code = [
  inlineSrcM ? inlineSrcM[0] : '',
  ...constM,
  ...helpers.map(extract),
].join('\n')

// h() 桩：返回 { type, props, children }
const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) })

const factory = new Function('h', `
  ${code}
  return { mdToReact, parseInline }
`)
const { mdToReact, parseInline } = factory(h)

// 收集元素类型
function types(node, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (Array.isArray(node)) { node.forEach(n => types(n, acc)); return acc }
  if (node.type) acc.push(node.type)
  if (node.children) node.children.forEach(c => types(c, acc))
  return acc
}

function textOf(node) {
  if (node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children || []).map(textOf).join('')
}

let pass = 0, fail = 0
function t(name, fn) {
  try { fn(); console.log(`PASS: ${name}`); pass++ }
  catch (e) { console.log(`FAIL: ${name} — ${e.message}`); fail++ }
}
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || ''} 期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`) }
function ok(v, msg) { if (!v) throw new Error(msg || '断言失败') }

// --- 语法覆盖 ---
t('标题层级', () => {
  const r = mdToReact('# 一级\n## 二级\n### 三级', h)
  const ts = types(r)
  ok(ts.includes('h1') && ts.includes('h2') && ts.includes('h3'), `实际: ${ts.join(',')}`)
})

t('围栏代码块', () => {
  const r = mdToReact('```js\nconst a = 1\n```', h)
  const ts = types(r)
  ok(ts.includes('pre') && ts.includes('code'), `实际: ${ts.join(',')}`)
  eq(textOf(r).trim(), 'const a = 1')
})

t('表格', () => {
  const md = '| 列A | 列B |\n|---|---|\n| 1 | 2 |'
  const ts = types(mdToReact(md, h))
  ok(ts.includes('table') && ts.includes('thead') && ts.includes('tbody') && ts.includes('td'), `实际: ${ts.join(',')}`)
})

t('无序列表', () => {
  const ts = types(mdToReact('- 甲\n- 乙', h))
  ok(ts.includes('ul') && ts.includes('li'), `实际: ${ts.join(',')}`)
})

t('有序列表', () => {
  const ts = types(mdToReact('1. 甲\n2. 乙', h))
  ok(ts.includes('ol') && ts.includes('li'), `实际: ${ts.join(',')}`)
})

t('引用块', () => {
  const ts = types(mdToReact('> 引用内容', h))
  ok(ts.includes('blockquote'), `实际: ${ts.join(',')}`)
})

t('水平线', () => {
  const ts = types(mdToReact('---', h))
  ok(ts.includes('hr'), `实际: ${ts.join(',')}`)
})

t('行内代码', () => {
  const ts = types(mdToReact('这里有 `code` 片段', h))
  ok(ts.includes('code'), `实际: ${ts.join(',')}`)
})

t('加粗', () => {
  const ts = types(mdToReact('这是 **粗体** 文字', h))
  ok(ts.includes('strong'), `实际: ${ts.join(',')}`)
})

t('斜体', () => {
  const ts = types(mdToReact('这是 *斜体* 文字', h))
  ok(ts.includes('em'), `实际: ${ts.join(',')}`)
})

t('wikilink', () => {
  const r = mdToReact('见 [[mc-依赖冲突]]', h)
  ok(types(r).includes('span'), '未生成 span')
  ok(textOf(r).includes('mc-依赖冲突'), `文字: ${textOf(r)}`)
})

t('wikilink 带别名', () => {
  const r = mdToReact('见 [[mc-依赖冲突|依赖问题]]', h)
  ok(textOf(r).includes('依赖问题'), `文字: ${textOf(r)}`)
  ok(!textOf(r).includes('[['), '残留方括号')
})

t('普通链接', () => {
  const ts = types(mdToReact('[GitHub](https://github.com)', h))
  ok(ts.includes('a'), `实际: ${ts.join(',')}`)
})

t('嵌套：加粗含行内代码', () => {
  const r = mdToReact('**重要 `code` 内容**', h)
  const ts = types(r)
  ok(ts.includes('strong') && ts.includes('code'), `实际: ${ts.join(',')}`)
})

t('代码块内不解析 Markdown', () => {
  const r = mdToReact('```\n# 这不是标题\n**不是粗体**\n```', h)
  const ts = types(r)
  ok(!ts.includes('h1'), '代码块内误解析了标题')
  ok(!ts.includes('strong'), '代码块内误解析了加粗')
})

// --- 真实结构的样本（自带，不依赖任何外部 vault）---
// 这些是知识库里最常见的几种写法，逐项验证渲染器能吃下来。
const samples = [
  [
    '标题 + 段落',
    ['h2'],
    '## 症状\n\n模组加载时崩，栈里有 ConcurrentModificationException。\n',
  ],
  [
    '代码块 + 表格',
    ['pre', 'code', 'table'],
    [
      '## 修法',
      '',
      '```bash',
      'node test/run.mjs',
      '```',
      '',
      '| 方案 | 问题 |',
      '|---|---|',
      '| 网盘 | 无冲突合并 |',
      '| Git | 有历史可回滚 |',
      '',
    ].join('\n'),
  ],
  [
    '只有表格',
    ['table'],
    '| 字段 | 说明 |\n|---|---|\n| vaultPath | 知识库目录 |\n',
  ],
  [
    '二级标题 + 列表',
    ['h2', 'ul'],
    '## 判据\n\n- 第一条\n- 第二条\n',
  ],
]

for (const [name, expect, body] of samples) {
  t(`渲染: ${name}`, () => {
    const r = mdToReact(body, h)
    const ts = types(r)
    ok(ts.length > 0, '渲染结果为空')
    for (const e of expect) ok(ts.includes(e), `缺少 <${e}>，实际: ${[...new Set(ts)].join(',')}`)
  })
}

console.log(`\n${fail === 0 ? '全部通过' : `${fail} 项失败`} (${pass} PASS / ${fail} FAIL)`)
process.exit(fail === 0 ? 0 : 1)
