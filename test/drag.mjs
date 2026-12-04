/**
 * 拖拽引用测试。
 *
 * 覆盖：
 * - 引用语法：@path / @"path"（含空格、含中文）
 * - dragPayloadOf 用 vaultPath 拼绝对路径
 * - readDragPayload 优先读自定义 MIME，退回 text/plain
 * - 文件项可拖（draggable + onDragStart + onDragEnd）
 * - 落点只在 composer 里接受（别处不拦截）
 * - dragover 必须 preventDefault（否则 drop 不触发）
 * - 只插入引用，不自动发送
 */
import { readFileSync } from 'node:fs'

const CLIENT = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

let pass = 0
let fail = 0
function t(name, fn) {
  try {
    const extra = fn()
    console.log(`  PASS  ${name}${extra ? ' → ' + extra : ''}`)
    pass += 1
  } catch (e) {
    console.log(`  FAIL  ${name} — ${e.message}`)
    fail += 1
  }
}
function ok(v, m) { if (!v) throw new Error(m || '断言失败') }
function eq(a, b, m) { if (a !== b) throw new Error(`${m || ''} 期望 ${JSON.stringify(b)} 实际 ${JSON.stringify(a)}`) }

/** 用花括号配对从源码里抠一个函数出来。 */
function extractFn(name) {
  const start = CLIENT.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`找不到 function ${name}`)
  let depth = 0
  let i = CLIENT.indexOf('{', start)
  const from = i
  for (; i < CLIENT.length; i += 1) {
    const c = CLIENT[i]
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return CLIENT.slice(start, i + 1)
    }
  }
  throw new Error(`${name} 花括号不配对（起点 ${from}）`)
}

/** 抠一个 const 声明（到行尾或分号）。 */
function extractConst(name) {
  const m = CLIENT.match(new RegExp(`const ${name} =[^\\n]*`))
  if (!m) throw new Error(`找不到 const ${name}`)
  return m[0]
}

/* ================= 1. 常量与语法 ================= */
console.log('\n=== 1. 引用语法 ===')

const sandboxSrc = [
  extractConst('KB_DRAG_TYPE'),
  extractFn('dragPayloadOf'),
  extractFn('readDragPayload'),
].join('\n')

const factory = new Function(`${sandboxSrc}; return { KB_DRAG_TYPE, dragPayloadOf, readDragPayload }`)
const { KB_DRAG_TYPE, dragPayloadOf, readDragPayload } = factory()

t('KB_DRAG_TYPE 是自定义 MIME', () => {
  ok(/^application\/x-/.test(KB_DRAG_TYPE), `实际 ${KB_DRAG_TYPE}`)
})

t('无空格路径：仍加引号（安全）', () => {
  const p = dragPayloadOf({ path: '常青/mc-依赖冲突.md', label: 'mc-依赖冲突' }, '/vault/DeepSeek')
  eq(p.ref, '@"/vault/DeepSeek/常青/mc-依赖冲突.md"')
  return p.ref
})

t('含空格路径：加引号', () => {
  const p = dragPayloadOf({ path: '常青/手机端 同步.md', label: 'x' }, '/vault')
  eq(p.ref, '@"/vault/常青/手机端 同步.md"')
})

t('vaultPath 末尾斜杠被去掉', () => {
  const p = dragPayloadOf({ path: 'a.md', label: 'a' }, '/vault/DeepSeek/')
  eq(p.ref, '@"/vault/DeepSeek/a.md"')
})

t('vaultPath 末尾反斜杠也去掉', () => {
  const p = dragPayloadOf({ path: 'a.md', label: 'a' }, 'D:\\知识库\\DeepSeek\\')
  // 反斜杠是路径分隔符，只去尾部；中间保留原样
  ok(p.ref.startsWith('@"D:\\知识库\\DeepSeek/a.md"'), p.ref)
})

t('没有 vaultPath 时退回相对路径', () => {
  const p = dragPayloadOf({ path: '常青/a.md', label: 'a' }, '')
  eq(p.ref, '@"常青/a.md"')
})

t('没有路径时 ref 为空', () => {
  const p = dragPayloadOf({ path: '', label: '只有标签' }, 'D:/库')
  eq(p.ref, '')
  eq(p.text, '只有标签')
})

t('text 带尾随空格（方便继续输入）', () => {
  const p = dragPayloadOf({ path: 'a.md', label: 'a' }, 'D:/库')
  ok(p.text.endsWith(' '), `实际 ${JSON.stringify(p.text)}`)
})

/* ================= 2. 读取拖拽载荷 ================= */
console.log('\n=== 2. readDragPayload ===')

function fakeDT(store) {
  return {
    getData(k) { return store[k] ?? '' },
    setData(k, v) { store[k] = v },
  }
}

t('优先读自定义 MIME', () => {
  const payload = { ref: '@"D:/库/a.md"', path: 'D:/库/a.md', label: 'a' }
  const ev = { dataTransfer: fakeDT({ [KB_DRAG_TYPE]: JSON.stringify(payload) }) }
  const got = readDragPayload(ev)
  eq(got.ref, payload.ref)
})

t('自定义 MIME 坏了退回 text/plain', () => {
  const ev = {
    dataTransfer: fakeDT({
      [KB_DRAG_TYPE]: '{坏 json',
      'text/plain': '@"D:/库/b.md"',
    }),
  }
  const got = readDragPayload(ev)
  eq(got.ref, '@"D:/库/b.md"')
})

t('自定义 MIME 没有 ref 字段时退回', () => {
  const ev = {
    dataTransfer: fakeDT({
      [KB_DRAG_TYPE]: JSON.stringify({ path: 'x' }),
      'text/plain': '@"D:/库/c.md"',
    }),
  }
  eq(readDragPayload(ev).ref, '@"D:/库/c.md"')
})

t('两种都没有返回 null', () => {
  eq(readDragPayload({ dataTransfer: fakeDT({}) }), null)
})

t('没有 dataTransfer 返回 null', () => {
  eq(readDragPayload({}), null)
})

/* ================= 3. 拖拽源 ================= */
console.log('\n=== 3. 文件项可拖 ===')

t('有 draggable: true', () => {
  ok(/draggable:\s*true/.test(CLIENT), '文件项没设 draggable')
})

t('有 onDragStart', () => ok(/onDragStart:\s*\(ev\)/.test(CLIENT)))
t('有 onDragEnd', () => ok(/onDragEnd:\s*\(\)\s*=>\s*setDragHint\(false\)/.test(CLIENT)))

t('dragstart 设了 effectAllowed = copy', () => {
  ok(/effectAllowed = 'copy'/.test(CLIENT))
})

t('dragstart 写两种 MIME', () => {
  const i = CLIENT.indexOf('onDragStart:')
  const seg = CLIENT.slice(i, i + 700)
  ok(seg.includes("setData('text/plain'"), '缺 text/plain')
  ok(seg.includes('KB_DRAG_TYPE'), '缺自定义 MIME')
})

t('dragstart 用 scanCfg 的 vaultPath', () => {
  const i = CLIENT.indexOf('onDragStart:')
  ok(CLIENT.slice(i, i + 300).includes('scanCfg?.vaultPath'))
})

t('dragstart 有 try/catch（dataTransfer 可能不可用）', () => {
  const i = CLIENT.indexOf('onDragStart:')
  ok(CLIENT.slice(i, i + 600).includes('catch'))
})

/* ================= 4. 落点处理 ================= */
console.log('\n=== 4. 落点 ===')

t('监听 dragover / drop / dragend', () => {
  ok(CLIENT.includes("addEventListener('dragover'"), '缺 dragover')
  ok(CLIENT.includes("addEventListener('drop'"), '缺 drop')
  ok(CLIENT.includes("addEventListener('dragend'"), '缺 dragend')
})

t('三个监听都解绑', () => {
  ok(CLIENT.includes("removeEventListener('dragover'"), '缺 dragover 解绑')
  ok(CLIENT.includes("removeEventListener('drop'"), '缺 drop 解绑')
  ok(CLIENT.includes("removeEventListener('dragend'"), '缺 dragend 解绑')
})

t('dragover 必须 preventDefault', () => {
  const i = CLIENT.indexOf('const onDragOver')
  const seg = CLIENT.slice(i, i + 700)
  ok(seg.includes('ev.preventDefault()'), '没 preventDefault，drop 不会触发')
})

t('drop 只在 composer 里处理', () => {
  const i = CLIENT.indexOf('const onDrop')
  const seg = CLIENT.slice(i, i + 900)
  ok(seg.includes('closest(COMPOSER_SELECTOR)'), '没判断落点是否在 composer 里')
  ok(seg.includes('if (!inComposer) return'), '不在 composer 里时没退出')
})

t('drop 前 preventDefault', () => {
  const i = CLIENT.indexOf('const onDrop')
  const seg = CLIENT.slice(i, i + 900)
  const pi = seg.indexOf('ev.preventDefault()')
  const ci = seg.indexOf('dropNoteToComposer')
  ok(pi > 0 && pi < ci, 'preventDefault 应在插入之前')
})

/* ================= 5. 插入行为 ================= */
console.log('\n=== 5. 插入 ===')

t('dropNoteToComposer 存在', () => ok(CLIENT.includes('function dropNoteToComposer')))

t('插入带尾随空格', () => {
  const i = CLIENT.indexOf('function dropNoteToComposer')
  const seg = CLIENT.slice(i, i + 1200)
  // 现在拼的是 text 变量：`${needsSpace ? ' ' : ''}${ref} ` —— 尾随空格在最后
  ok(seg.includes('${ref} `'), '插入时没带尾随空格')
})

t('不自动发送（无 submit / Enter 派发）', () => {
  const i = CLIENT.indexOf('function dropNoteToComposer')
  const seg = CLIENT.slice(i, i + 1200)
  ok(!/submit\(/.test(seg), '不应调用 submit')
  ok(!/KeyboardEvent/.test(seg), '不应派发键盘事件')
})

t('ref 为空时不动作', () => {
  const i = CLIENT.indexOf('function dropNoteToComposer')
  const seg = CLIENT.slice(i, i + 400)
  ok(seg.includes('if (!ref) return false'), '缺空值保护')
})

/* ================= 5b. 引用语法约束 ================= */
console.log('\n=== 5b. 引用正则约束 ===')

// DSH 解析器（dsh-client-ui-reference/lib/client.js 的 nextPath）：
//   /(?<!\S)(@"[^"\n]+"|@[^\s]+)/gu
// (?<!\S) 要求 @ 前是空白或行首。这条约束决定了插入时必须补前导空格。

t('插入前检查前一个字符是否为空白', () => {
  const i = CLIENT.indexOf('function dropNoteToComposer')
  const seg = CLIENT.slice(i, i + 1200)
  ok(seg.includes('needsSpace'), '没有前导空格判断')
  ok(/\\s\$/.test(seg) || seg.includes('/\\s$/'), '没检查前一个字符是否空白')
})

t('需要时补一个空格', () => {
  const i = CLIENT.indexOf('function dropNoteToComposer')
  const seg = CLIENT.slice(i, i + 1200)
  ok(seg.includes("needsSpace ? ' ' : ''"), '没拼前导空格')
})

t('注释里记了 DSH 的引用正则（防止以后改坏）', () => {
  const i = CLIENT.indexOf('function dropNoteToComposer')
  const seg = CLIENT.slice(i, i + 1200)
  ok(seg.includes('(?<!\\S)') || seg.includes('(?<!'), '注释里没记正则约束')
})

t('我们的引用能被该正则匹配（实测）', () => {
  // 复刻 DSH 的正则
  const RE = /(?<!\S)(@"[^"\n]+"|@[^\s]+)/gu
  const cases = [
    { input: '@"/vault/DeepSeek/常青/a.md" ', want: '/vault/DeepSeek/常青/a.md' },
    { input: ' @"D:/库/带 空格.md" ', want: 'D:/库/带 空格.md' },
    { input: '前面有字 @"D:/库/b.md" ', want: 'D:/库/b.md' },
  ]
  for (const c of cases) {
    RE.lastIndex = 0
    const m = RE.exec(c.input)
    ok(m, `没匹配到: ${c.input}`)
    const path = m[0].slice(1).replace(/^"|"$/gu, '')
    eq(path, c.want, c.input)
  }
})

t('紧贴文字时（不补空格）确实匹配不到 —— 证明补空格必要', () => {
  const RE = /(?<!\S)(@"[^"\n]+"|@[^\s]+)/gu
  const bad = '前面有字@"D:/库/b.md"'
  RE.lastIndex = 0
  eq(RE.exec(bad), null, '居然匹配到了，那补空格就是多余的')
})

/* ================= 6. UI 提示 ================= */
console.log('\n=== 6. 提示 ===')

t('有 dragHint 状态', () => ok(/const \[dragHint, setDragHint\] = useState\(false\)/.test(CLIENT)))
t('提示文案存在', () => ok(CLIENT.includes('拖到输入框可引用')))
t('有 kb-drag-hint 类', () => ok(CLIENT.includes('kb-drag-hint')))
t('CSS 用主题变量', () => {
  const i = CLIENT.indexOf('.kb-drag-hint{')
  const seg = CLIENT.slice(i, i + 400)
  ok(seg.includes('var(--dsw-alias-'), '没用主题变量')
})

/* ================= 7. CSS 合规 ================= */
console.log('\n=== 7. CSS 合规 ===')

t('kb-drag-hint 无硬编码颜色', () => {
  const i = CLIENT.indexOf('.kb-drag-hint{')
  const seg = CLIENT.slice(i, i + 400)
  ok(!/#[0-9a-fA-F]{3,8}/.test(seg), '有 hex 颜色')
  ok(!/rgb\(/.test(seg), '有 rgb()')
})

/* ================= 8. 「开始」页卡片 ================= */
console.log('\n=== 8. 开始页卡片 ===')

/** 取 registerGuideCard 函数体（花括号配对）。 */
function guideCardSrc() {
  const start = CLIENT.indexOf('function registerGuideCard(')
  if (start < 0) throw new Error('找不到 registerGuideCard')
  let depth = 0
  for (let i = CLIENT.indexOf('{', start); i < CLIENT.length; i += 1) {
    if (CLIENT[i] === '{') depth += 1
    else if (CLIENT[i] === '}') {
      depth -= 1
      if (depth === 0) return CLIENT.slice(start, i + 1)
    }
  }
  throw new Error('花括号不配对')
}

t('有 registerGuideCard', () => ok(CLIENT.includes('function registerGuideCard')))

t('注册时调用 sidebarRightTabs.register', () => {
  const seg = guideCardSrc()
  ok(seg.includes('sidebarRightTabs'), '没取注册表')
  ok(seg.includes('.register('), '没调 register')
})

t('tab type 带 guide 数组（卡片来源）', () => {
  ok(/guide:\s*\[/.test(guideCardSrc()), '缺 guide 数组')
})

t('卡片有 title / description / icon', () => {
  const seg = guideCardSrc()
  ok(seg.includes('title: () =>'), '缺 title')
  ok(seg.includes('description: () =>'), '缺 description')
  ok(seg.includes('icon:'), '缺 icon')
})

// tab 内容必须注册到 sidebar.right.pane.tab。
// TabSlot 用 renderSlot(seat, {}, { entryKey: definition.id }) 派发，
// seat 就是 "sidebar.right.pane.tab"；注册错插槽会让 tab 显示
// 「这类内容还没有可用的查看方式」——这个坑踩过一次，锁死它。
t('tab 内容注册到 sidebar.right.pane.tab', () => {
  const seg = guideCardSrc()
  ok(seg.includes("'sidebar.right.pane.tab'"), '插槽名不对')
  ok(!seg.includes("'sidebar.right.tab.entry'"), 'sidebar.right.tab.entry 是卡片替换位，不是 tab 内容位')
  ok(!/\brender:\s*\(/.test(seg), 'tab type 没有 render 字段，不该用')
})

t('标题位也注册（sidebar.right.pane.tab.title）', () => {
  ok(guideCardSrc().includes("'sidebar.right.pane.tab.title'"), '缺标题位注册')
})

t('tab 内容 key 对上 tab type id', () => {
  const seg = guideCardSrc()
  ok(seg.includes('key: TYPE_ID'), 'key 没对上')
  ok(seg.includes('id: TYPE_ID'), 'tab type id 不是 TYPE_ID')
})

// 右侧栏 tab 是内嵌的树，不是跳转。用户明确要「像文件 tab 那样」。
t('tab 里内嵌文件树（不跳转主面板）', () => {
  const seg = guideCardSrc()
  ok(seg.includes('kb-side-tree'), '没有树容器')
  ok(seg.includes('buildTree('), '没复用 buildTree')
  ok(seg.includes('childrenOf('), '没复用 childrenOf')
  ok(!seg.includes('selectPanel?.(PANEL)'), '不该再跳转主面板')
})

t('树节点可拖拽引用', () => {
  const seg = guideCardSrc()
  ok(seg.includes('draggable: true'), '节点不可拖')
  ok(seg.includes('KB_DRAG_TYPE'), '没写自定义 MIME')
  ok(seg.includes('dragPayloadOf('), '没复用拖拽载荷')
})

t('树里有搜索框', () => {
  const seg = guideCardSrc()
  ok(seg.includes('kb-side-search'), '缺搜索区')
  ok(seg.includes('kb-search-input'), '缺输入框')
})

// 空态原来贴在左上角，很突兀。要求：上下左右居中 + 淡灰。
t('空态居中且淡灰', () => {
  const i = CLIENT.indexOf('.kb-side-msg{')
  ok(i > 0, '找不到 .kb-side-msg 样式')
  const seg = CLIENT.slice(i, i + 260)
  ok(seg.includes('align-items:center'), '没垂直居中')
  ok(seg.includes('justify-content:center'), '没水平居中')
  ok(seg.includes('text-align:center'), '文字没居中')
  ok(seg.includes('--dsw-alias-label-secondary'), '不是淡灰')
  ok(/opacity:\s*\.\d+/.test(seg), '没有降低不透明度')
})

// height:100% 在 auto 高度的父级里不生效 —— 空态必须包在撑满整列的容器里。
t('空态包在撑满整列的容器里', () => {
  const seg = guideCardSrc()
  ok(seg.includes('const centered ='), '没有统一的空态包装')
  ok(/centered\(/.test(seg), '空态没走包装')
})

t('服务缺失时静默跳过', () => {
  const seg = guideCardSrc()
  ok(seg.includes('try'), '缺 try')
  ok(seg.includes('catch'), '缺 catch')
  ok(seg.includes('return () => {}'), '缺空卸载函数')
})

t('接进了 disposers', () => {
  ok(CLIENT.includes('registerGuideCard(ctx, layoutApi)'), '没接进注册列表')
})

t('GuideCardIcon 已定义', () => ok(CLIENT.includes('const GuideCardIcon = PanelIcon')))

console.log(`\n${'='.repeat(55)}`)
console.log(`PASS ${pass}   FAIL ${fail}`)
process.exit(fail === 0 ? 0 : 1)
