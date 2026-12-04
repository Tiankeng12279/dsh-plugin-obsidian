/**
 * 第六阶段（UI 重构）验证：左树右文 + 拖动 + 标签页 + 搜索。
 * 假 React 多轮渲染 KBView，真实 HTTP 路由。
 *
 * 自带 fixture，不碰真实知识库。
 */
import vm from 'node:vm'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import { registerRoutes } from '../routes.js'

const CLIENT = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/* ---------- fixture：常青 + 归档，够 UI 断言用 ---------- */
const VAULT = path.join(os.tmpdir(), 'kb-test-ui').replace(/\\/g, '/')
fs.rmSync(VAULT, { recursive: true, force: true })
fs.mkdirSync(`${VAULT}/常青`, { recursive: true })
fs.mkdirSync(`${VAULT}/归档`, { recursive: true })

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
  { title: '并行构造导致 CME', symptom: '模组加载崩', tags: ['minecraft'], status: '已验证', updated: '2026-12-01' },
  '## 症状\n\n崩。\n\n## 修法\n\n改容器。\n',
)
put(
  '常青/wsl-网络',
  { title: 'WSL 网络', symptom: 'WSL 连不上', tags: ['wsl', '网络', 'windows'], status: '已验证', updated: '2026-11-20' },
  [
    '## 症状',
    '',
    'WSL 里访问 Windows 宿主机上的服务，连 localhost 连不上。',
    '',
    '## 判据',
    '',
    'WSL2 是独立虚拟网络，宿主机不在 127.0.0.1 上。',
    '',
    '## 修法',
    '',
    '用宿主机的实际 IP，或者改用 mirrored 网络模式。',
    '',
  ].join('\n'),
)
put(
  '常青/ikbc-HID',
  { title: 'ikbc HID', symptom: 'HID 报文', tags: ['外设'], status: '草稿', updated: '2026-11-10' },
  '## 症状\n\n看不懂。\n',
)
put(
  '归档/旧报告',
  { title: '旧报告', symptom: '归档', tags: ['归档'], status: '已验证', updated: '2026-10-01' },
  '## 症状\n\n旧。\n',
)
// 下面几篇是为了「标签上限 5」那组断言凑够 6 个可点文件
put(
  '常青/填充一',
  { title: '填充一', symptom: '占位', tags: ['占位'], status: '草稿', updated: '2026-09-01' },
  '## 症状\n\n占位。\n',
)
put(
  '常青/填充二',
  { title: '填充二', symptom: '占位', tags: ['占位'], status: '草稿', updated: '2026-08-01' },
  '## 症状\n\n占位。\n',
)
put(
  '常青/填充三',
  { title: '填充三', symptom: '占位', tags: ['占位'], status: '草稿', updated: '2026-07-01' },
  '## 症状\n\n占位。\n',
)

const PORT = 18096

/* ---------- 真实路由 ---------- */
const server = http.createServer()
await new Promise((r) => server.listen(PORT, '127.0.0.1', r))
registerRoutes(
  {
    get: () => ({
      register: (route) => {
        server.on('request', (req, res) => {
          const url = new URL(req.url, 'http://127.0.0.1')
          if (url.pathname.startsWith(route.path)) route.handler(req, res)
        })
        return () => {}
      },
    }),
  },
  { vaultPath: VAULT, ignore: ['.obsidian', '.trash', 'node_modules', '.git'], indexFile: 'INDEX.md' },
)

/* ---------- 假 React ---------- */
let hooks = []
let hookIdx = 0
let pendingEffects = []

function makeReact() {
  return {
    createElement: (type, props, ...children) => ({
      type,
      props: props ?? {},
      children: children.flat(Infinity).filter((c) => c !== null && c !== undefined),
    }),
    useState(init) {
      const i = hookIdx++
      if (hooks.length <= i) hooks[i] = { v: typeof init === 'function' ? init() : init }
      const setter = (next) => {
        const val = typeof next === 'function' ? next(hooks[i].v) : next
        if (!Object.is(val, hooks[i].v)) {
          hooks[i].v = val
          hooks[i].dirty = true
        }
      }
      return [hooks[i].v, setter]
    },
    useEffect(fn, deps) {
      const i = hookIdx++
      const prev = hooks[i]
      const changed =
        !prev || !deps || !prev.deps || deps.length !== prev.deps.length ||
        deps.some((d, k) => !Object.is(d, prev.deps[k]))
      if (changed) {
        hooks[i] = { deps, cleanup: prev?.cleanup }
        pendingEffects.push({ i, fn })
      }
    },
    useMemo(fn) { hookIdx += 1; return fn() },
    useCallback(fn) { hookIdx += 1; return fn },
    useRef(init) { hookIdx += 1; return { current: init ?? null } },
  }
}

/* ---------- localStorage 桩 ---------- */
const store = new Map()
const localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
}

/* ---------- document 桩 ---------- */
const listeners = new Map()
const bodyClasses = new Set()
const document = {
  body: {
    classList: {
      add: (c) => bodyClasses.add(c),
      remove: (c) => bodyClasses.delete(c),
      contains: (c) => bodyClasses.has(c),
    },
  },
  addEventListener: (ev, fn) => {
    if (!listeners.has(ev)) listeners.set(ev, [])
    listeners.get(ev).push(fn)
  },
  removeEventListener: (ev, fn) => {
    const arr = listeners.get(ev) ?? []
    const i = arr.indexOf(fn)
    if (i >= 0) arr.splice(i, 1)
  },
}
function fire(ev, payload) {
  for (const fn of [...(listeners.get(ev) ?? [])]) fn(payload)
}

/* ---------- 沙箱 ---------- */
let captured = null
const sandbox = {
  window: { __ModuleLoader__: { load: (s) => { captured = s } } },
  console,
  fetch: (p, o) => fetch(`http://127.0.0.1:${PORT}/${p.replace(/^\//, '')}`, o),
  encodeURIComponent,
  setTimeout,
  clearTimeout,
  localStorage,
  document,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(CLIENT, sandbox, { filename: 'client.js' })

const React = makeReact()
const mod = captured.factory((id) => {
  if (id === 'react') return React
  if (id === 'react-dom') return {}
  throw new Error(`unexpected require: ${id}`)
})

let KBView = null
mod.apply({
  slots: {
    inject: (name, cb) => { cb(); return () => {} },
    register: (opts, comp) => {
      if (opts.name === 'main') KBView = comp
      return () => {}
    },
  },
})
if (!KBView) { console.log('FAIL 没抓到 KBView'); process.exit(1) }

// 注册出来的是 wrapper（h(KBView, { ...props, showConversation })），
// 测试里要直接跑真实组件，所以解包一次。
{
  const wrapped = KBView
  KBView = () => {
    const el = wrapped({})
    // wrapper 返回 h(KBView, props)，type 就是真组件
    return typeof el?.type === 'function' ? el.type(el.props) : el
  }
}

/* ---------- 渲染驱动 ---------- */
async function renderRounds(maxRounds = 40) {
  let tree = null
  for (let r = 0; r < maxRounds; r += 1) {
    hookIdx = 0
    pendingEffects = []
    tree = KBView()
    for (const { i, fn } of pendingEffects) {
      const cleanup = fn()
      if (hooks[i]) hooks[i].cleanup = cleanup
    }
    await new Promise((res) => setTimeout(res, 70))
    const dirty = hooks.some((hk) => hk && hk.dirty)
    if (pendingEffects.length === 0 && !dirty) {
      hookIdx = 0
      pendingEffects = []
      tree = KBView()
      if (pendingEffects.length === 0) return tree
    }
    for (const hk of hooks) if (hk) hk.dirty = false
  }
  return tree
}

/* ---------- 查询工具 ---------- */
function findClass(node, cls, acc = []) {
  if (Array.isArray(node)) { for (const n of node) findClass(n, cls, acc); return acc }
  if (!node || typeof node !== 'object') return acc
  const cn = node.props?.className
  if (typeof cn === 'string' && cn.split(/\s+/).includes(cls)) acc.push(node)
  for (const c of node.children ?? []) findClass(c, cls, acc)
  return acc
}
function textOf(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children ?? []).map(textOf).join('')
}
/** 找 class 含指定前缀的（模糊）。 */
function findAll(node, pred, acc = []) {
  if (Array.isArray(node)) { for (const n of node) findAll(n, pred, acc); return acc }
  if (!node || typeof node !== 'object') return acc
  if (pred(node)) acc.push(node)
  for (const c of node.children ?? []) findAll(c, pred, acc)
  return acc
}

let pass = 0, fail = 0
const failures = []
function check(name, cond, extra) {
  if (cond) { pass += 1; console.log(`  PASS  ${name}`) }
  else { fail += 1; failures.push(name); console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ''}`) }
}

async function type(tree, text) {
  const input = findClass(tree, 'kb-search-input')[0]
  input.props.onChange({ target: { value: text } })
  await new Promise((r) => setTimeout(r, 230))
  return renderRounds()
}

/* ================= 1. 整体布局 ================= */
console.log('=== 1. 左树右文布局 ===')
let tree = await renderRounds()
{
  check('有 .kb-body 主体容器', findClass(tree, 'kb-body').length === 1)
  check('有左栏 .kb-side', findClass(tree, 'kb-side').length === 1)
  check('有分隔条 .kb-split', findClass(tree, 'kb-split').length === 1)
  check('有右栏 .kb-main', findClass(tree, 'kb-main').length === 1)
  const side = findClass(tree, 'kb-side')[0]
  check('左栏有固定宽度', typeof side?.props?.style?.width === 'number', JSON.stringify(side?.props?.style))
  check('左栏宽度 = 默认 232', side?.props?.style?.width === 232, String(side?.props?.style?.width))
  check('分隔条有 onMouseDown', typeof findClass(tree, 'kb-split')[0]?.props?.onMouseDown === 'function')
  check('分隔条 aria-orientation=vertical',
    findClass(tree, 'kb-split')[0]?.props?.['aria-orientation'] === 'vertical')
}

/* ================= 2. 文件树 ================= */
console.log('\n=== 2. 文件树结构 ===')
{
  // 从 vault 真实数一遍，避免写死数字（笔记会增减）
  const countMd = (dir) => {
    let n = 0
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(`${d}/${e.name}`)
        else if (e.name.endsWith('.md') && !e.name.startsWith('_') && e.name !== 'INDEX.md') n += 1
      }
    }
    walk(dir)
    return n
  }
  const realChangqing = countMd(`${VAULT}/常青`)
  const realGuidang = countMd(`${VAULT}/归档`)
  const realTotal = realChangqing + realGuidang

  const nodes = findClass(tree, 'kb-node')
  check('有树节点', nodes.length > 0, String(nodes.length))
  const labels = nodes.map((n) => textOf(findClass(n, 'kb-node-label')[0] ?? n))
  check('有「常青」文件夹', labels.includes('常青'), labels.slice(0, 5).join(' | '))
  check('有「归档」文件夹', labels.includes('归档'), labels.slice(0, 5).join(' | '))
  // 计数（跟真实目录对比，不写死）
  const changqing = nodes.find((n) => textOf(findClass(n, 'kb-node-label')[0] ?? n) === '常青')
  const cn = changqing ? textOf(findClass(changqing, 'kb-node-n')[0] ?? { children: [] }) : ''
  check(`常青显示 (${realChangqing})`, cn === `(${realChangqing})`, cn)
  const guidang = nodes.find((n) => textOf(findClass(n, 'kb-node-label')[0] ?? n) === '归档')
  const gn = guidang ? textOf(findClass(guidang, 'kb-node-n')[0] ?? { children: [] }) : ''
  check(`归档显示 (${realGuidang})`, gn === `(${realGuidang})`, gn)

  // 文件名不带 .md
  const fileLabels = labels.filter((l) => l && !['常青', '归档'].includes(l))
  check('文件名不带 .md 后缀', !fileLabels.some((l) => l.endsWith('.md')), fileLabels.slice(0, 3).join(' | '))
  check('有 mc-模组加载CME', fileLabels.includes('mc-模组加载CME'), fileLabels.join(' | '))
  check(`文件总数 ${realTotal}`, fileLabels.length === realTotal, String(fileLabels.length))
}

/* ================= 3. 折叠 ================= */
console.log('\n=== 3. 文件夹折叠 ===')
{
  const before = findClass(tree, 'kb-node').length
  const changqing = findClass(tree, 'kb-node').find(
    (n) => textOf(findClass(n, 'kb-node-label')[0] ?? n) === '常青',
  )
  check('找到常青文件夹节点', Boolean(changqing))
  check('折叠前 aria-expanded=true', changqing?.props?.['aria-expanded'] === true,
    String(changqing?.props?.['aria-expanded']))
  changqing.props.onClick()
  tree = await renderRounds()
  const after = findClass(tree, 'kb-node').length
  check('折叠后节点变少', after < before, `${before} → ${after}`)
  // 常青折叠后：常青 + 归档 + 归档/脚本清理报告 = 3（归档仍展开）
  check('折叠后剩 3 个节点（2 文件夹 + 归档下 1 文件）', after === 3, String(after))
  check('折叠状态写入 localStorage', store.has('kb-tree-collapsed'),
    store.get('kb-tree-collapsed') ?? 'null')
  const saved = JSON.parse(store.get('kb-tree-collapsed') ?? '{}')
  check('localStorage 里记了常青', saved['常青'] === true, JSON.stringify(saved))

  // 再展开
  const cq2 = findClass(tree, 'kb-node').find(
    (n) => textOf(findClass(n, 'kb-node-label')[0] ?? n) === '常青',
  )
  cq2.props.onClick()
  tree = await renderRounds()
  check('展开后恢复', findClass(tree, 'kb-node').length === before,
    String(findClass(tree, 'kb-node').length))
}

/* ================= 4. 点击文件 ================= */
console.log('\n=== 4. 点击文件 → 正文 ===')
{
  check('初始显示占位', findClass(tree, 'kb-placeholder').length === 1)
  check('占位文字正确', textOf(findClass(tree, 'kb-placeholder')[0]).includes('从左侧选择一篇笔记'),
    textOf(findClass(tree, 'kb-placeholder')[0]))

  const wsl = findClass(tree, 'kb-node').find(
    (n) => textOf(findClass(n, 'kb-node-label')[0] ?? n) === 'wsl-网络',
  )
  check('找到 wsl 文件节点', Boolean(wsl))
  wsl.props.onClick()
  tree = await renderRounds()

  check('占位消失', findClass(tree, 'kb-placeholder').length === 0)
  check('出现正文信息栏', findClass(tree, 'kb-main-head').length === 1)
  check('出现正文内容', findClass(tree, 'kb-md').length === 1)
  const title = findClass(tree, 'kb-main-title')[0]
  check('标题是「WSL 网络」',
    textOf(title) === 'WSL 网络', textOf(title))
  // 选中高亮
  const on = findClass(tree, 'kb-node-on')
  check('恰好 1 个节点高亮', on.length === 1, String(on.length))
  check('高亮的是 wsl', textOf(findClass(on[0], 'kb-node-label')[0]) === 'wsl-网络',
    textOf(findClass(on[0], 'kb-node-label')[0]))
}

/* ================= 5. 信息栏 ================= */
console.log('\n=== 5. 正文区信息栏 ===')
{
  const status = findClass(tree, 'kb-main-status')
  check('显示 status', status.length === 1, String(status.length))
  check('status 是「已验证」', textOf(status[0]) === '已验证', status[0] ? textOf(status[0]) : '-')
  const date = findClass(tree, 'kb-main-date')
  check('显示 updated', date.length === 1)
  check('updated 是 2026-11-20', textOf(date[0]) === '2026-11-20', date[0] ? textOf(date[0]) : '-')
  const tags = findClass(tree, 'kb-tag')
  check('显示 3 个 tag', tags.length === 3, String(tags.length))
  check('tag 含 wsl', tags.some((t) => textOf(t) === 'wsl'), tags.map(textOf).join(','))
}

/* ================= 6. 标签页 ================= */
console.log('\n=== 6. 标签页 ===')
{
  let tabs = findClass(tree, 'kb-tab')
  check('有 1 个标签', tabs.length === 1, String(tabs.length))
  check('标签文字是文件名', textOf(findClass(tabs[0], 'kb-tab-label')[0]) === 'wsl-网络',
    textOf(findClass(tabs[0], 'kb-tab-label')[0]))
  check('标签是选中态', findClass(tree, 'kb-tab-on').length === 1)

  // 开第二篇
  const ikbc = findClass(tree, 'kb-node').find(
    (n) => textOf(findClass(n, 'kb-node-label')[0] ?? n) === 'ikbc-HID',
  )
  ikbc.props.onClick()
  tree = await renderRounds()
  tabs = findClass(tree, 'kb-tab')
  check('有 2 个标签', tabs.length === 2, String(tabs.length))
  check('新标签是 ikbc', textOf(findClass(tabs[1], 'kb-tab-label')[0]) === 'ikbc-HID',
    textOf(findClass(tabs[1], 'kb-tab-label')[0]))

  // 重复点同一篇不重复加
  ikbc.props.onClick()
  tree = await renderRounds()
  check('重复点击不新增标签', findClass(tree, 'kb-tab').length === 2,
    String(findClass(tree, 'kb-tab').length))

  // 切回第一个
  const first = findClass(tree, 'kb-tab')[0]
  first.props.onClick()
  tree = await renderRounds()
  check('切回后正文是 wsl', textOf(findClass(tree, 'kb-main-title')[0]) === 'WSL 网络',
    textOf(findClass(tree, 'kb-main-title')[0]))
  check('第 1 个标签变选中', findClass(tree, 'kb-tab-on').length === 1)

  // 关掉当前标签 → 切到相邻
  const closeBtn = findClass(tree, 'kb-tab-on')[0].children.find(
    (c) => typeof c === 'object' && String(c.props?.className).includes('kb-tab-close'),
  )
  check('找到关闭按钮', Boolean(closeBtn))
  closeBtn.props.onClick({ stopPropagation: () => {} })
  tree = await renderRounds()
  check('关掉后剩 1 个标签', findClass(tree, 'kb-tab').length === 1,
    String(findClass(tree, 'kb-tab').length))
  check('自动切到 ikbc', textOf(findClass(tree, 'kb-main-title')[0]).includes('ikbc'),
    textOf(findClass(tree, 'kb-main-title')[0]))

  // 关掉最后一个 → 占位
  const lastClose = findClass(tree, 'kb-tab-on')[0].children.find(
    (c) => typeof c === 'object' && String(c.props?.className).includes('kb-tab-close'),
  )
  lastClose.props.onClick({ stopPropagation: () => {} })
  tree = await renderRounds()
  check('标签清空', findClass(tree, 'kb-tab').length === 0)
  check('回到占位', findClass(tree, 'kb-placeholder').length === 1)
  check('标签栏消失', findClass(tree, 'kb-tabs').length === 0)
}

/* ================= 7. 标签上限 5 ================= */
console.log('\n=== 7. 标签上限 5 ===')
{
  const files = findClass(tree, 'kb-node').filter(
    (n) => !textOf(findClass(n, 'kb-node-n')[0] ?? { children: [] }),
  )
  check('有足够文件', files.length >= 6, String(files.length))
  for (let i = 0; i < 6; i += 1) {
    const f = findClass(tree, 'kb-node').filter(
      (n) => !textOf(findClass(n, 'kb-node-n')[0] ?? { children: [] }),
    )[i]
    if (f) { f.props.onClick(); tree = await renderRounds() }
  }
  check('最多 5 个标签', findClass(tree, 'kb-tab').length === 5,
    String(findClass(tree, 'kb-tab').length))
}

/* ================= 8. 拖动分隔条 ================= */
console.log('\n=== 8. 拖动分隔条 ===')
{
  tree = await renderRounds()
  const split = findClass(tree, 'kb-split')[0]
  const sideBefore = findClass(tree, 'kb-side')[0].props.style.width

  let prevented = false
  split.props.onMouseDown({
    preventDefault: () => { prevented = true },
    clientX: 232,
    currentTarget: {
      parentElement: { getBoundingClientRect: () => ({ width: 1000 }) },
    },
  })
  check('拖动时 preventDefault', prevented)
  check('拖动时加 kb-resizing 类', bodyClasses.has('kb-resizing'))
  check('拖动时状态 kb-split-on', findClass(await renderRounds(), 'kb-split-on').length === 1)

  // 右移 100px
  fire('mousemove', { clientX: 332 })
  tree = await renderRounds()
  const sideAfter = findClass(tree, 'kb-side')[0].props.style.width
  check('宽度增加约 100', sideAfter === sideBefore + 100, `${sideBefore} → ${sideAfter}`)

  // 松手 → 落盘
  fire('mouseup', {})
  check('松手后移除 kb-resizing', !bodyClasses.has('kb-resizing'))
  check('宽度写入 localStorage', store.get('kb-tree-width') === String(sideAfter),
    store.get('kb-tree-width') ?? 'null')
  check('localStorage 存的是数字字符串', /^\d+$/.test(store.get('kb-tree-width') ?? ''),
    store.get('kb-tree-width') ?? 'null')
}

/* ================= 9. 拖动边界 ================= */
console.log('\n=== 9. 拖动范围限制 ===')
{
  // 往左狂拖 → 下限 140
  const split = findClass(tree, 'kb-split')[0]
  split.props.onMouseDown({
    preventDefault: () => {},
    clientX: 500,
    currentTarget: { parentElement: { getBoundingClientRect: () => ({ width: 1000 }) } },
  })
  fire('mousemove', { clientX: -5000 })
  tree = await renderRounds()
  check('下限 140px', findClass(tree, 'kb-side')[0].props.style.width === 140,
    String(findClass(tree, 'kb-side')[0].props.style.width))
  fire('mouseup', {})

  // 往右狂拖 → 上限 60% = 600
  const split2 = findClass(tree, 'kb-split')[0]
  split2.props.onMouseDown({
    preventDefault: () => {},
    clientX: 140,
    currentTarget: { parentElement: { getBoundingClientRect: () => ({ width: 1000 }) } },
  })
  fire('mousemove', { clientX: 9999 })
  tree = await renderRounds()
  check('上限 60% = 600px', findClass(tree, 'kb-side')[0].props.style.width === 600,
    String(findClass(tree, 'kb-side')[0].props.style.width))
  fire('mouseup', {})
}

/* ================= 10. 宽度持久化恢复 ================= */
console.log('\n=== 10. 宽度从 localStorage 恢复 ===')
{
  store.set('kb-tree-width', '318')
  hooks = []
  tree = await renderRounds()
  check('重开后读回 318', findClass(tree, 'kb-side')[0].props.style.width === 318,
    String(findClass(tree, 'kb-side')[0].props.style.width))

  // 非法值回落默认
  store.set('kb-tree-width', 'abc')
  hooks = []
  tree = await renderRounds()
  check('非法值回落 232', findClass(tree, 'kb-side')[0].props.style.width === 232,
    String(findClass(tree, 'kb-side')[0].props.style.width))
}

/* ================= 11. 搜索 ================= */
console.log('\n=== 11. 搜索过滤文件树 ===')
{
  store.clear()
  hooks = []
  tree = await renderRounds()
  check('搜索框在左栏底部', findClass(tree, 'kb-side-foot').length === 1)
  check('搜索框在 .kb-side 内', findClass(findClass(tree, 'kb-side')[0], 'kb-search-input').length === 1)

  tree = await type(tree, 'CME')
  const labels = findClass(tree, 'kb-node').map(
    (n) => textOf(findClass(n, 'kb-node-label')[0] ?? n),
  )
  const files = labels.filter((l) => !['常青', '归档'].includes(l))
  check('只剩 1 个文件', files.length === 1, files.join(' | '))
  check('是 mc-模组加载CME', files[0] === 'mc-模组加载CME', files[0] ?? '-')
  const hint = findClass(tree, 'kb-search-hint')
  const totalNotes = (await (await fetch(`http://127.0.0.1:${PORT}/api/obsidian/list`)).json()).length
  check(`计数 1 / ${totalNotes}`, textOf(hint[0]) === `1 / ${totalNotes}`,
    hint[0] ? textOf(hint[0]) : '-')

  // 清空
  findClass(tree, 'kb-search-clear')[0].props.onClick()
  tree = await renderRounds()
  const fileNodes = findClass(tree, 'kb-node').filter(
    (n) => !textOf(findClass(n, 'kb-node-n')[0] ?? { children: [] }),
  )
  check(`清空后恢复 ${totalNotes} 个文件`, fileNodes.length === totalNotes, String(fileNodes.length))
}

/* ================= 12. 搜索时正文保持 ================= */
console.log('\n=== 12. 搜索时正文不消失 ===')
{
  tree = await renderRounds()
  const wsl = findClass(tree, 'kb-node').find(
    (n) => textOf(findClass(n, 'kb-node-label')[0] ?? n) === 'wsl-网络',
  )
  wsl.props.onClick()
  tree = await renderRounds()
  const before = textOf(findClass(tree, 'kb-md')[0])
  check('正文已打开', before.length > 50, String(before.length))

  tree = await type(tree, 'CME')
  check('搜索后正文仍在', findClass(tree, 'kb-md').length === 1)
  check('正文内容未变', textOf(findClass(tree, 'kb-md')[0]) === before)

  tree = await type(tree, 'zzzz')
  check('无结果时正文仍在', findClass(tree, 'kb-md').length === 1)
}

/* ================= 13. CSS 合规 ================= */
console.log('\n=== 13. CSS 合规 ===')
{
  const s = CLIENT.indexOf('const CSS = `')
  const e = CLIENT.indexOf('`\n\n    /*', s)
  const CSS = CLIENT.slice(s, e)
  const hex = CSS.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []
  const rgb = CSS.match(/\brgba?\s*\(/g) ?? []
  const named = CSS.match(/:\s*(red|blue|green|white|black|gray|grey|yellow|orange|purple|pink)\b/gi) ?? []
  check('无硬编码 hex', hex.length === 0, hex.join(','))
  check('无 rgb()', rgb.length === 0, String(rgb.length))
  check('无具名颜色', named.length === 0, named.join(','))
  const vars = [...new Set(CSS.match(/--dsw-[a-z0-9-]+/g) ?? [])]
  check('用了主题变量', vars.length >= 8, String(vars.length))
  check('无 !important 滥用', (CSS.match(/!important/g) ?? []).length <= 3,
    String((CSS.match(/!important/g) ?? []).length))
}

server.close()
console.log('\n' + '='.repeat(55))
console.log(`PASS ${pass}   FAIL ${fail}`)
if (fail > 0) {
  console.log('失败项：')
  for (const f of failures) console.log('  - ' + f)
}
process.exit(fail === 0 ? 0 : 1)
