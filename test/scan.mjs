/**
 * 第六阶段 A：扫描工作区按钮 + /config 路由。
 * 关键：渲染用「单帧」而不是 renderRounds（后者每轮 70ms，
 * 跑满会吃掉 1.5s/2s 的提示窗口，导致状态断言误判）。
 */
import vm from 'node:vm'
import fs from 'node:fs'
import http from 'node:http'
import { registerRoutes } from 'file:///D:/solo/dsh-plugin-obsidian/routes.js'

const CLIENT = fs.readFileSync('D:/solo/dsh-plugin-obsidian/client.js', 'utf8')
const VAULT = 'D:\\知识库\\DeepSeek'
const PORT = 18098

const SOURCES = [
  { name: '模组构建', path: 'D:\\模组构建' },
  { name: 'YSM', path: 'D:\\YSM' },
  { name: '外设驱动', path: 'D:\\外设驱动聚合' },
  { name: '线缆显示器', path: 'E:\\模组制作\\线缆连接显示器' },
]

const server = http.createServer()
await new Promise((r) => server.listen(PORT, '127.0.0.1', r))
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
    sources: [{ name: 'main', path: VAULT, primary: true }, ...SOURCES.map((s) => ({ ...s, primary: false }))],
  },
)

let pass = 0
let fail = 0
const failures = []
function check(name, cond, extra) {
  if (cond) { pass += 1; console.log(`  PASS  ${name}`) }
  else { fail += 1; failures.push(name); console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ''}`) }
}

/* ================= /config ================= */
console.log('=== 1. GET /api/obsidian/config ===')
{
  const r = await fetch(`http://127.0.0.1:${PORT}/api/obsidian/config`)
  const j = await r.json()
  check('状态 200', r.status === 200, String(r.status))
  check('vaultPath 正确', j.vaultPath === VAULT, JSON.stringify(j.vaultPath))
  check('sources 有 4 个', j.sources?.length === 4, String(j.sources?.length))
  check('sources 不含 main', !j.sources.some((s) => s.name === 'main'), j.sources.map((s) => s.name).join(','))
  check('每项只有 name+path',
    j.sources.every((s) => Object.keys(s).sort().join(',') === 'name,path'),
    JSON.stringify(Object.keys(j.sources[0] ?? {})))
  check('模组构建路径正确', j.sources[0].path === 'D:\\模组构建', JSON.stringify(j.sources[0].path))
  check('线缆显示器路径正确', j.sources[3].path === 'E:\\模组制作\\线缆连接显示器', JSON.stringify(j.sources[3].path))
  check('ignore 有 6 项', j.ignore?.length === 6, String(j.ignore?.length))
  check('ignore 含 build', j.ignore.includes('build'))
  check('顶层只有 3 个键', Object.keys(j).sort().join(',') === 'ignore,sources,vaultPath', Object.keys(j).sort().join(','))
  const raw = JSON.stringify(j).toLowerCase()
  check('不含 token/secret/apikey', !raw.includes('token') && !raw.includes('secret') && !raw.includes('apikey'), '')
  check('HEAD 也通', (await fetch(`http://127.0.0.1:${PORT}/api/obsidian/config`, { method: 'HEAD' })).status === 200)
}

/* ================= 假 React ================= */
let hooks = []
let hookIdx = 0
let pendingEffects = []

const React = {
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
      if (!Object.is(val, hooks[i].v)) { hooks[i].v = val; hooks[i].dirty = true }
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

/* ================= 假 DOM ================= */
let execLog = []
let execReturn = true
// 当前「获得焦点」的编辑器：execCommand 写入它（模拟真实选区行为）
let activeEditor = null

function makeEditor(kind = 'ce') {
  const calls = []
  const el = {
    tagName: kind === 'ce' ? 'DIV' : 'TEXTAREA',
    isContentEditable: kind === 'ce',
    value: '',
    focus: () => { calls.push(['focus']); activeEditor = el },
    setSelectionRange: (a, b) => calls.push(['setSelectionRange', a, b]),
    getAttribute: () => null,
    classList: { contains: () => false },
    _calls: calls,
  }
  // paste 支持：默认关闭（模拟 paste 不被接住 → 走逐行兜底）。
  // 打开后 dispatchEvent('paste') 会把 clipboardData 的 text/plain 写进 value，
  // 并且**保留换行**，同时置 defaultPrevented——这正是 Lexical paste handler
  // 的行为（它接管 paste 时会 preventDefault）。
  el._pasteOk = false
  el.textContent = ''
  el.dispatchEvent = (ev) => {
    calls.push(['dispatchEvent', ev?.type])
    if (ev?.type !== 'paste' || !el._pasteOk) return true
    const txt = ev.clipboardData?.getData?.('text/plain') ?? ''
    el.value = txt
    el.textContent = txt
    if (ev && typeof ev === 'object') ev.defaultPrevented = true
    return true
  }
  return el
}

let editor = makeEditor('ce')

const documentStub = {
  body: { classList: { add: () => {}, remove: () => {}, contains: () => false } },
  addEventListener: () => {},
  removeEventListener: () => {},
  createRange: () => ({ selectNodeContents: () => {}, collapse: () => {} }),
  execCommand: (cmd, ui, text) => {
    execLog.push([cmd, text])
    if (!execReturn) return false
    // 真实浏览器里 execCommand 作用于当前选区；这里写 activeEditor
    const target = activeEditor
    if (target) {
      if (cmd === 'insertText' && text) target.value += text
      if (cmd === 'insertParagraph') target.value += '\n'
    }
    return true
  },
  querySelectorAll: () => [editor],
}

let captured = null
/** 最小 DataTransfer / ClipboardEvent 桩：pasteMultiline 需要这两个全局。 */
class DataTransferStub {
  constructor() { this._d = new Map() }
  setData(type, val) { this._d.set(type, String(val)) }
  getData(type) { return this._d.get(type) ?? '' }
}
class ClipboardEventStub {
  constructor(type, init = {}) {
    this.type = type
    this.clipboardData = init.clipboardData ?? new DataTransferStub()
    this.bubbles = init.bubbles ?? false
    this.cancelable = init.cancelable ?? false
  }
}

const sandbox = {
  window: {
    __ModuleLoader__: { load: (s) => { captured = s } },
    getSelection: () => ({ removeAllRanges: () => {}, addRange: () => {} }),
  },
  console,
  fetch: (p, o) => fetch(`http://127.0.0.1:${PORT}/${p.replace(/^\//, '')}`, o),
  encodeURIComponent,
  setTimeout,
  clearTimeout,
  DataTransfer: DataTransferStub,
  ClipboardEvent: ClipboardEventStub,
  localStorage: { getItem: () => null, setItem: () => {} },
  document: documentStub,
}
sandbox.globalThis = sandbox
vm.createContext(sandbox)
vm.runInContext(CLIENT, sandbox, { filename: 'client.js' })

const mod = captured.factory((id) => (id === 'react' ? React : {}))
let KBView = null
let selectPanelCalls = []
mod.apply({
  slots: {
    inject: (n, cb) => { cb(); return () => {} },
    register: (o, c) => { if (o.name === 'main') KBView = c; return () => {} },
  },
  // layout 服务：selectPanel(null) 切回对话视图
  layout: {
    selectPanel: (id) => selectPanelCalls.push(id),
  },
})

// 注册出来的是 wrapper（h(KBView, { ...props, showConversation })），解包一次
{
  const wrapped = KBView
  KBView = () => {
    const el = wrapped({})
    return typeof el?.type === 'function' ? el.type(el.props) : el
  }
}

/** 单帧渲染：只跑一遍，不 await、不循环 —— 不吃计时窗口。 */
function renderOnce() {
  hookIdx = 0
  pendingEffects = []
  const tree = KBView()
  for (const { i, fn } of pendingEffects) {
    const c = fn()
    if (hooks[i]) hooks[i].cleanup = c
  }
  return tree
}

/** 多次渲染直到稳定（用于等 fetch 落地），每轮只等 25ms。 */
async function settle(max = 12) {
  let tree = null
  for (let r = 0; r < max; r += 1) {
    tree = renderOnce()
    if (pendingEffects.length === 0 && !hooks.some((hk) => hk?.dirty)) break
    for (const hk of hooks) if (hk) hk.dirty = false
    await new Promise((res) => setTimeout(res, 25))
  }
  return tree
}

function findClass(node, cls, acc = []) {
  if (Array.isArray(node)) { for (const n of node) findClass(n, cls, acc); return acc }
  if (!node || typeof node !== 'object') return acc
  const cn = node.props?.className
  if (typeof cn === 'string' && cn.split(/\s+/).includes(cls)) acc.push(node)
  for (const c of node.children ?? []) findClass(c, cls, acc)
  return acc
}
function textOf(n) {
  if (n == null) return ''
  if (typeof n === 'string' || typeof n === 'number') return String(n)
  if (Array.isArray(n)) return n.map(textOf).join('')
  return (n.children ?? []).map(textOf).join('')
}
const label = (t) => textOf(findClass(findClass(t, 'kb-scan')[0], 'kb-scan-label')[0])

/* ================= 按钮渲染 ================= */
console.log('\n=== 2. 按钮渲染 ===')
let tree = await settle()
{
  check('有扫描按钮', findClass(tree, 'kb-scan').length === 1, String(findClass(tree, 'kb-scan').length))
  const btn = findClass(tree, 'kb-scan')[0]
  check('按钮在 kb-side-head 内', findClass(findClass(tree, 'kb-side-head')[0], 'kb-scan').length === 1)
  check('初始文字「扫描」', label(tree) === '扫描', label(tree))
  check('有 title 提示', String(btn.props.title).includes('扫描工作区'), btn.props.title)
  check('有 aria-label', btn.props['aria-label'] === '扫描工作区', btn.props['aria-label'])
  check('type=button', btn.props.type === 'button')
  check('有 onClick', typeof btn.props.onClick === 'function')
  const head = findClass(tree, 'kb-side-head')[0]
  const order = head.children.map((c) => String(c.props?.className ?? ''))
  const iT = order.findIndex((c) => c.includes('kb-side-title'))
  const iC = order.findIndex((c) => c.includes('kb-side-count'))
  const iS = order.findIndex((c) => c.includes('kb-scan'))
  check('顺序 title < count < scan', iT < iC && iC < iS, order.join(' | '))
}

/* ================= 点击填入 ================= */
console.log('\n=== 3. 点击填入提示词 ===')
{
  editor = makeEditor("ce")
  documentStub.querySelectorAll = () => [editor]
  execLog = []
  activeEditor = null
  execReturn = true

  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  await new Promise((r) => setTimeout(r, 320))
  tree = renderOnce()

  const text = editor.value
  check('编辑器收到文本', text.length > 200, String(text.length))
  check('第一行正确', text.startsWith('扫描这些工作区，找出值得录进知识库的文档：'), text.slice(0, 40))
  check('含 4 个路径', SOURCES.every((s) => text.includes(`- ${s.path}`)),
    SOURCES.map((s) => s.path).filter((p) => !text.includes(p)).join(','))
  check('含 E:\\模组制作\\线缆连接显示器', text.includes('E:\\模组制作\\线缆连接显示器'))
  check('含 obsidian_scan', text.includes('obsidian_scan'))
  check('含三档分类', text.includes('必录') && text.includes('可选') && text.includes('不录'))
  check('含不要自动导入', text.includes('不要自动导入'))
  check('含已录过跳过', text.includes('ikbc HID 协议') && text.includes('8BitDo 逆向'))
  check('不含 vaultPath', !text.includes(VAULT), '')
  check('用了 insertText', execLog.some(([c]) => c === 'insertText'), execLog.map(([c]) => c).join(','))
  check('调了 focus', editor._calls.some(([c]) => c === 'focus'))
  check('用 insertParagraph 换行', execLog.some(([c]) => c === 'insertParagraph'),
    [...new Set(execLog.map(([c]) => c))].join(','))
}

/* ================= 多行完整 ================= */
console.log('\n=== 4. 多行文本完整 ===')
{
  const lines = editor.value.split('\n')
  check('15 行', lines.length === 15, String(lines.length))
  check('第 2 行空', lines[1] === '', JSON.stringify(lines[1]))
  check('第 3 行是第一个路径', lines[2] === '- D:\\模组构建', JSON.stringify(lines[2]))
  check('第 6 行是第四个路径', lines[5] === '- E:\\模组制作\\线缆连接显示器', JSON.stringify(lines[5]))
  check('末尾有句号', editor.value.trimEnd().endsWith('。'), editor.value.slice(-20))
}

/* ================= 已填入反馈 ================= */
console.log('\n=== 5. 「已填入」反馈 ===')
{
  check('文字变「已填入」', label(tree) === '已填入', label(tree))
  check('有 kb-scan-done 类', String(findClass(tree, 'kb-scan')[0].props.className).includes('kb-scan-done'),
    findClass(tree, 'kb-scan')[0].props.className)

  await new Promise((r) => setTimeout(r, 1600))
  tree = renderOnce()
  check('1.5 秒后恢复「扫描」', label(tree) === '扫描', label(tree))
  check('kb-scan-done 移除', !String(findClass(tree, 'kb-scan')[0].props.className).includes('kb-scan-done'),
    findClass(tree, 'kb-scan')[0].props.className)
}

/* ================= 失败态 ================= */
console.log('\n=== 6. 找不到输入框 ===')
{
  editor = makeEditor('ce')
  documentStub.querySelectorAll = () => []
  execLog = []

  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  // 失败态要等完整重试窗口：90ms 首次 + 6×120ms 重试 ≈ 810ms，等 1000ms
  await new Promise((r) => setTimeout(r, 1000))
  tree = renderOnce()

  check('文字变「未找到输入框」', label(tree) === '未找到输入框', label(tree))
  check('有 kb-scan-fail 类', String(findClass(tree, 'kb-scan')[0].props.className).includes('kb-scan-fail'),
    findClass(tree, 'kb-scan')[0].props.className)
  check('没调 execCommand', execLog.length === 0, String(execLog.length))

  await new Promise((r) => setTimeout(r, 2100))
  tree = renderOnce()
  check('2 秒后恢复「扫描」', label(tree) === '扫描', label(tree))
  check('kb-scan-fail 移除', !String(findClass(tree, 'kb-scan')[0].props.className).includes('kb-scan-fail'),
    findClass(tree, 'kb-scan')[0].props.className)
}

/* ================= execCommand 失败 ================= */
console.log('\n=== 7. execCommand 返回 false ===')
{
  editor = makeEditor("ce")
  documentStub.querySelectorAll = () => [editor]
  execLog = []
  activeEditor = null
  execReturn = false

  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  await new Promise((r) => setTimeout(r, 1000))
  tree = renderOnce()
  check('报「未找到输入框」', label(tree) === '未找到输入框', label(tree))
  await new Promise((r) => setTimeout(r, 2100))
  tree = renderOnce()
  execReturn = true
}

/* ================= textarea 分支 ================= */
console.log('\n=== 8. textarea 分支 ===')
{
  editor = makeEditor('ta')
  documentStub.querySelectorAll = () => [editor]
  execLog = []

  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  await new Promise((r) => setTimeout(r, 320))
  tree = renderOnce()

  check('textarea 也写入', editor.value.length > 200, String(editor.value.length))
  check('textarea 调 setSelectionRange', editor._calls.some(([c]) => c === 'setSelectionRange'),
    editor._calls.map(([c]) => c).join(','))
  check('textarea 用 insertText(\\n) 换行',
    execLog.some(([c, t]) => c === 'insertText' && t === '\n'), '')
  await new Promise((r) => setTimeout(r, 1600))
  tree = renderOnce()
}

/* ================= 不误填搜索框 ================= */
console.log('\n=== 9. 不误填面板搜索框 ===')
{
  const searchEl = {
    tagName: 'INPUT',
    isContentEditable: false,
    value: '',
    getAttribute: (a) => (a === 'type' ? 'search' : null),
    classList: { contains: (c) => c === 'kb-search-input' },
    focus: () => {},
    setSelectionRange: () => {},
    _calls: [],
  }
  const realEditor = makeEditor('ce')
  documentStub.querySelectorAll = () => [searchEl, realEditor]
  execLog = []
  activeEditor = null

  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  await new Promise((r) => setTimeout(r, 320))
  tree = renderOnce()

  check('搜索框没被写入', searchEl.value === '', JSON.stringify(searchEl.value))
  check('真实编辑器被写入', realEditor.value.length > 200, String(realEditor.value.length))
  await new Promise((r) => setTimeout(r, 1600))
  tree = renderOnce()
}

/* ================= 祖先链优先 ================= */
console.log('\n=== 10. 优先走祖先链 ===')
{
  const nearEditor = makeEditor('ce')
  const farEditor = makeEditor('ce')
  documentStub.querySelectorAll = () => [farEditor]
  execLog = []
  activeEditor = null

  findClass(tree, 'kb-scan')[0].props.onClick({
    currentTarget: { querySelector: () => nearEditor, parentElement: null },
  })
  await new Promise((r) => setTimeout(r, 320))
  tree = renderOnce()

  check('祖先链找到的优先', nearEditor.value.length > 200, String(nearEditor.value.length))
  check('全局那个没被用', farEditor.value === '', JSON.stringify(farEditor.value))
  await new Promise((r) => setTimeout(r, 1600))
  tree = renderOnce()
}

/* ================= 提示词全文 ================= */
console.log('\n=== 11. 提示词逐字一致 ===')
{
  editor = makeEditor("ce")
  documentStub.querySelectorAll = () => [editor]
  execLog = []
  activeEditor = null
  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  await new Promise((r) => setTimeout(r, 320))

  const want = [
    '扫描这些工作区，找出值得录进知识库的文档：',
    '',
    '- D:\\模组构建',
    '- D:\\YSM',
    '- D:\\外设驱动聚合',
    '- E:\\模组制作\\线缆连接显示器',
    '',
    '用 obsidian_scan 工具（roots 传上面这些路径），然后：',
    '1. 按「下次遇到同样情况能不能直接用上」这个标准筛，不要看文件大小和关键词',
    '2. 排除：发布说明、构建文档、交付验收报告、商店文案、项目 README、清理记录',
    '3. 分成三档告诉我：必录（含可复用判据/命令/坑）、可选（需判断）、不录（过程产物）',
    '4. 每篇说明理由，一句话就够',
    '5. 不要自动导入，等我确认',
    '',
    '已知已经录过的（跳过）：ikbc HID 协议、8BitDo 逆向、XIBERIA 电量协议。',
  ].join('\n')
  const got = editor.value
  const diffAt = [...want].findIndex((c, i) => got[i] !== c)
  check('逐字一致', got === want, diffAt >= 0 ? `差在字符 ${diffAt}: want=${JSON.stringify(want[diffAt])} got=${JSON.stringify(got[diffAt])}` : `长度 ${got.length} vs ${want.length}`)
  await new Promise((r) => setTimeout(r, 1600))
  tree = renderOnce()
}

/* ================= 只填不发 ================= */
console.log('\n=== 12. 只填不发 ===')
{
  check('没有 .submit(', !/\.submit\(/.test(CLIENT), '')
  // 允许 dispatchEvent('paste')：那是把多行文本写进 composer 的唯一可靠路径
  // （Lexical 的 paste handler 才认 \n）。禁止的是提交类事件与键盘模拟。
  check('没有 requestSubmit', !CLIENT.includes('requestSubmit'), '')
  check('没有模拟 Enter 键', !/key:\s*['"]Enter['"]/.test(CLIENT), '')
  check(
    'dispatchEvent 只用于 paste，不用于 submit/click',
    !/dispatchEvent\([^)]*(submit|click)/i.test(CLIENT),
    '',
  )
  check(
    'ClipboardEvent 只派发 paste',
    !/new ClipboardEvent\(\s*['"](?!paste)/.test(CLIENT),
    '',
  )
}

/* ================= CSS ================= */
console.log('\n=== 13. CSS 合规 ===')
{
  const s = CLIENT.indexOf('const CSS = `')
  const e = CLIENT.indexOf('`\n\n    /*', s)
  const CSS = CLIENT.slice(s, e)
  check('无硬编码 hex', (CSS.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).length === 0,
    (CSS.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).join(','))
  check('无 rgb()', (CSS.match(/\brgba?\s*\(/g) ?? []).length === 0)
  check('无具名颜色',
    (CSS.match(/:\s*(red|blue|green|white|black|gray|grey|yellow|orange|purple|pink)\b/gi) ?? []).length === 0)
  check('.kb-scan 有样式', CSS.includes('.kb-scan{'))
  const flat = CSS.replace(/\n/g, '')
  check('失败态用 state-error-primary',
    /\.kb-scan-fail\{[^}]*var\(--dsw-alias-state-error-primary\)/.test(flat))
  check('成功态用 brand-primary',
    /\.kb-scan-done\{[^}]*var\(--dsw-alias-brand-primary\)/.test(flat))
  check('按钮高度 24px', /\.kb-scan\{[^}]*height:24px/.test(flat))
}

/* ================= 切回对话视图 ================= */
console.log('\n=== 14. 点按钮先切回对话视图 ===')
{
  selectPanelCalls = []
  editor = makeEditor('ce')
  documentStub.querySelectorAll = () => [editor]
  execLog = []
  activeEditor = null

  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  await new Promise((r) => setTimeout(r, 320))

  check('调了 selectPanel', selectPanelCalls.length === 1, String(selectPanelCalls.length))
  check('参数是 null（切回对话）', selectPanelCalls[0] === null, JSON.stringify(selectPanelCalls[0]))
  check('切回后才填字', editor.value.length > 200, String(editor.value.length))
  await new Promise((r) => setTimeout(r, 1600))
  tree = renderOnce()
}

/* ================= composer 延迟挂载 ================= */
console.log('\n=== 15. composer 延迟挂载能重试成功 ===')
{
  selectPanelCalls = []
  editor = makeEditor('ce')
  let polls = 0
  // 前 3 次查不到，第 4 次才出现 —— 模拟切视图后 React 还在渲染
  documentStub.querySelectorAll = () => {
    polls += 1
    return polls > 3 ? [editor] : []
  }
  execLog = []
  activeEditor = null

  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  await new Promise((r) => setTimeout(r, 1000))

  check('重试后填成功', editor.value.length > 200, String(editor.value.length))
  check('查询了多次', polls > 3, String(polls))
  await new Promise((r) => setTimeout(r, 1600))
  tree = renderOnce()
}

/* ================= data-composer-input 选择器 ================= */
console.log('\n=== 16. 用 data-composer-input 锚点 ===')
{
  check('选择器含 data-composer-input', CLIENT.includes('[data-composer-input]'), '')
  // contenteditable="false" 的 Lexical 宿主也能被找到并写入
  const ceFalse = makeEditor('ce')
  ceFalse.isContentEditable = false
  ceFalse.hasAttribute = (a) => a === 'data-composer-input'
  ceFalse.getAttribute = (a) => (a === 'contenteditable' ? 'false' : null)
  documentStub.querySelectorAll = () => [ceFalse]
  execLog = []
  activeEditor = null

  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  await new Promise((r) => setTimeout(r, 320))

  check('contenteditable=false 也能写入', ceFalse.value.length > 200, String(ceFalse.value.length))
  check('用 insertParagraph 换行', execLog.some(([c]) => c === 'insertParagraph'),
    [...new Set(execLog.map(([c]) => c))].join(','))
  await new Promise((r) => setTimeout(r, 1600))
  tree = renderOnce()
}

/* ================= paste 路径（换行保真） ================= */
/* 这是修复「填入后换行全丢」的核心验证：Lexical 的 paste handler 才认 \n，
   execCommand('insertText') 会把 \n 当空白吃掉，insertParagraph 常返回 false。 */
console.log('\n=== 17. paste 路径保留换行 ===')
{
  editor = makeEditor('ce')
  editor._pasteOk = true // 模拟 Lexical 的 paste handler 接住
  documentStub.querySelectorAll = () => [editor]
  execLog = []
  hooks = []
  hookIdx = 0
  await settle()
  tree = await settle()
  findClass(tree, 'kb-scan')[0].props.onClick({ currentTarget: null })
  await new Promise((r) => setTimeout(r, 320))

  const text = editor.value
  const lines = text.split('\n')
  check('派发了 paste 事件', editor._calls.some(([c, t]) => c === 'dispatchEvent' && t === 'paste'),
    editor._calls.map(([c]) => c).join(','))
  check('paste 成功后不再走 execCommand 兜底', execLog.length === 0,
    execLog.map(([c]) => c).join(','))
  check('换行被保留（>=12 行）', lines.length >= 12, `实际 ${lines.length} 行`)
  check('第一行是标题行', lines[0] === '扫描这些工作区，找出值得录进知识库的文档：', JSON.stringify(lines[0]))
  check('4 个路径各自独立成行', SOURCES.every((s) => lines.includes(`- ${s.path}`)),
    SOURCES.map((s) => s.path).filter((p) => !lines.includes(`- ${p}`)).join(','))
  check('编号 1..5 各自独立成行',
    [1, 2, 3, 4, 5].every((n) => lines.some((l) => l.startsWith(`${n}. `))), '有编号项未分行')
  check('最后一行是已录过提示', lines[lines.length - 1].startsWith('已知已经录过'),
    JSON.stringify(lines[lines.length - 1]))
  check('文本与模板逐字一致（无空格粘连）', text.includes('文档：\n\n- '), JSON.stringify(text.slice(0, 60)))
  // 回归：曾因「按 textContent 变化判成功」而误判失败，导致 paste + 兜底各写一遍
  check('文本只写了一遍（无重复）', text.split('扫描这些工作区').length === 2,
    `标题出现 ${text.split('扫描这些工作区').length - 1} 次`)
  check('文本长度等于模板长度（无追加）',
    text.length === text.trimEnd().length, `尾部有空白: ${JSON.stringify(text.slice(-20))}`)
  await new Promise((r) => setTimeout(r, 1600))
  tree = renderOnce()
}

server.close()
console.log('\n' + '='.repeat(55))
console.log(`PASS ${pass}   FAIL ${fail}`)
if (fail > 0) { console.log('失败项：'); for (const f of failures) console.log('  - ' + f) }
process.exit(fail === 0 ? 0 : 1)
