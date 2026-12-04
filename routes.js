/**
 * routes.js — Host 端的 HTTP 路由（给 client.js 的 Web 面板取数据用）
 *
 * 只读路由：
 *   GET  /api/obsidian/list              全部笔记元数据，按 updated 倒序
 *   GET  /api/obsidian/note?path=<相对路径>  单篇笔记的 frontmatter + 正文
 *   GET  /api/obsidian/search?q=<关键词>     标题/症状/标签/正文前 200 字匹配
 *   GET  /api/obsidian/config            vaultPath / sources / ignore（不含任何密钥）
 *   GET  /api/obsidian/sync/status       分支 / ahead / behind / 未提交改动
 *
 * 写操作路由（6B 新增，唯一一个）：
 *   POST /api/obsidian/sync/push         add -A → commit → push（带退避重试）
 *
 * 约束：
 *   - 除 sync/push 外全部只读
 *   - 路径一律过 resolveInVault 守卫，越界回 400
 *   - 500 只回错误摘要，不回堆栈
 *   - webServer 不可用时返回 { ok:false }，让插件其余部分照常工作
 *   - **永不 force push**；behind > 0 一律拒绝；冲突标记一律拒绝
 *   - token 只在子进程内取用，返回值与错误摘要都脱敏
 */
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { parseFrontmatter, loadVault, resolveInVault } from './shared/vault.js'

const execFileP = promisify(execFile)

export const ROUTE_PREFIX = '/api/obsidian'

/* ------------------------------------------------------------------ */
/* 敏感信息脱敏                                                        */

/**
 * 把字符串里的 GitHub token 抹掉。
 * 覆盖 ghp_/gho_/ghu_/ghs_/ghr_ 前缀；同时兜住 URL 里嵌的
 * x-access-token:<token>@ 形式（token 本身可能是任意字符）。
 */
function redact(text) {
  return String(text ?? '')
    .replace(/(gh[pousr]_|gho_)[A-Za-z0-9]+/g, '***')
    .replace(/(x-access-token:)[^@\s]+(@)/g, '$1***$2')
}

/**
 * 把 git 的原始报错翻译成「该怎么办」。
 *
 * 原样返回 `Failed to connect to github.com:443 over proxy 127.0.0.1`
 * 有两个问题：一是英文，二是没说是代理没开还是代理坏了。
 * 这里按错误特征给出可操作的提示，同时保留原始摘要供排查。
 *
 * @returns {{ hint: string, retryable: boolean }}
 */
function explainGitError(raw) {
  const text = String(raw ?? '')

  // 代理存在但连不上：代理进程没开 / 端口不对
  if (/over proxy .*Could not connect|proxy.*refused/i.test(text)) {
    return {
      hint: '代理连不上。代理软件没开，或端口不是配置里的那个。开代理后重试。',
      retryable: true,
    }
  }
  // 完全没有 proxy 字样，但连不上 github
  if (/Could not connect to server|Connection was reset|Recv failure|Failed to connect to github\.com/i.test(text)) {
    return {
      hint: 'github.com 连不上。国内网络通常需要代理，开代理后重试。',
      retryable: true,
    }
  }
  if (/Authentication failed|Invalid username or token|Permission denied|403/i.test(text)) {
    return {
      hint: 'GitHub 认证失败。token 可能过期，终端跑 gh auth login 重新登录。',
      retryable: false,
    }
  }
  if (/repository not found/i.test(text)) {
    return {
      hint: '仓库不存在或无权访问。确认仓库名，以及 token 是否有该仓库权限。',
      retryable: false,
    }
  }
  if (/src refspec .* does not match/i.test(text)) {
    return {
      hint: '本地没有这个分支。检查分支名（当前应该是 main）。',
      retryable: false,
    }
  }
  if (/remote end hung up|unexpected disconnect|sideband/i.test(text)) {
    return {
      hint: '传输中断，通常是网络不稳。重试一般能过。',
      retryable: true,
    }
  }
  if (/non-fast-forward|fetch first|rejected/i.test(text)) {
    return {
      hint: '远程有新提交，本地落后。先在终端 pull，再回来同步。',
      retryable: false,
    }
  }
  return { hint: '', retryable: true }
}

/* ------------------------------------------------------------------ */
/* git 辅助                                                            */

/**
 * 跑一条 git 命令。
 * 一律带 -c core.quotepath=false：默认 git 会把中文路径转义成
 * "\345\270\270\351\235\222/..." 形式，面板里没法看。
 * @returns {{ ok:boolean, stdout:string, stderr:string, code:number }}
 */
async function runGit(cwd, args, opts = {}) {
  try {
    const { stdout, stderr } = await execFileP('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      ...opts,
    })
    return { ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code: 0 }
  } catch (error) {
    return {
      ok: false,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? '') || String(error?.message ?? error),
      code: Number(error?.code) || 1,
    }
  }
}

/**
 * 解析 `git status --porcelain` 的一行。
 * 格式：XY <path>，XY 是两位状态码；重命名是 "R  old -> new"。
 */
function parsePorcelainLine(line) {
  if (!line || line.length < 4) return null
  const code = line.slice(0, 2)
  let p = line.slice(3)
  // 重命名/复制：取箭头后面的新路径
  const arrow = p.indexOf(' -> ')
  if (arrow >= 0) p = p.slice(arrow + 4)
  // 路径可能被引号包住（理论上 -c core.quotepath=false 后不会，但兜一下）
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1)
  // 面板显示用的单字母状态：优先取暂存区状态，没有就取工作区
  const staged = code[0]
  const worktree = code[1]
  const single = staged !== ' ' && staged !== '?' ? staged : worktree === '?' ? 'A' : worktree
  return { code: single === '?' ? 'A' : single, path: p, raw: code }
}

/** 冲突标记：UU / AA / DD / AU / UA / DU / UD。 */
function isConflict(rawCode) {
  return ['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD'].includes(rawCode)
}

/** 读取 sync 状态。只读，不碰工作区。 */
async function readSyncStatus(vaultPath) {
  const branchRes = await runGit(vaultPath, ['branch', '--show-current'])
  const branch = branchRes.ok ? branchRes.stdout.trim() : ''

  const statusRes = await runGit(vaultPath, ['status', '--porcelain'])
  const lines = statusRes.ok ? statusRes.stdout.split('\n').filter((l) => l.trim()) : []
  const parsed = lines.map(parsePorcelainLine).filter(Boolean)
  const changes = parsed.map((c) => ({ code: c.code, path: c.path }))
  const conflicts = parsed.filter((c) => isConflict(c.raw)).map((c) => c.path)

  // ahead / behind：需要 origin/<branch> 存在
  let ahead = 0
  let behind = 0
  if (branch) {
    const cmp = await runGit(vaultPath, ['rev-list', '--left-right', '--count', `origin/${branch}...HEAD`])
    if (cmp.ok) {
      const m = cmp.stdout.trim().split(/\s+/)
      // --left-right: 左边是 origin 独有（behind），右边是 HEAD 独有（ahead）
      behind = Number(m[0]) || 0
      ahead = Number(m[1]) || 0
    }
  }

  const logRes = await runGit(vaultPath, ['log', '-1', '--format=%h|%s|%ad', '--date=short'])
  let lastCommit = null
  if (logRes.ok && logRes.stdout.trim()) {
    const [hash, subject, date] = logRes.stdout.trim().split('|')
    lastCommit = { hash: hash ?? '', subject: subject ?? '', date: date ?? '' }
  }

  return {
    branch,
    ahead,
    behind,
    changes,
    clean: changes.length === 0,
    conflicts,
    lastCommit,
  }
}

/**
 * 自动生成提交信息。
 * - 只有修改 → 「知识库更新：修改 N 篇」
 * - 有新增 → 「知识库更新：N 篇笔记（日期）」，并列出最多 3 个新增文件名
 */
function buildCommitMessage(changes, dateStr) {
  const adds = changes.filter((c) => c.code === 'A')
  const mods = changes.filter((c) => c.code === 'M')
  const dels = changes.filter((c) => c.code === 'D')
  const n = changes.length

  if (adds.length === 0 && dels.length === 0 && mods.length > 0) {
    return `知识库更新：修改 ${mods.length} 篇`
  }

  let msg = `知识库更新：${n} 篇笔记（${dateStr}）`
  if (adds.length > 0) {
    const names = adds
      .slice(0, 3)
      .map((c) => c.path.split('/').pop().replace(/\.md$/i, ''))
    const tail = adds.length > 3 ? ' 等' : ''
    msg += `\n\n新增：${names.join('、')}${tail}`
  }
  return msg
}

/** 暂存区里是否有敏感文件。 */
function hasSensitiveFile(paths) {
  const BAD = [/(^|\/)\.env(\.|$)/i, /\.key$/i, /(^|\/)id_rsa/i, /(^|\/)id_ed25519/i, /\.pem$/i, /(^|\/)\.npmrc$/i, /(^|\/)credentials$/i]
  return paths.filter((p) => BAD.some((re) => re.test(p)))
}

/** 退避序列：3s → 6s → 12s → 20s（与 gh-retry.sh 一致）。 */
const BACKOFF_MS = [3000, 6000, 12000, 20000]

/** 读取请求体（限 64KB，防止意外大包）。 */
function readBody(req) {
  if (!req || typeof req.on !== 'function') return Promise.resolve('')
  return new Promise((resolve) => {
    let data = ''
    let size = 0
    const done = (v) => resolve(v)
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 64 * 1024) {
        done('')
        return
      }
      data += chunk
    })
    req.on('end', () => done(data))
    req.on('error', () => done(''))
  })
}

/**
 * 带退避重试的 push。
 *
 * token 只在子进程环境里用：先 `gh auth token` 取，再拼进 URL 交给
 * `git -c credential.helper= push <url>`。URL 不出本函数，
 * 返回的 error 已经过 redact()。
 *
 * **永不 force**：参数表里没有 --force / -f，也不接受调用方传入。
 *
 * @param remoteUrl 远程地址（已去掉 token 的干净形式）。由调用方从
 *   `git remote get-url origin` 读出，不写死。
 */
async function pushWithRetry(vaultPath, branch, remoteUrl) {
  if (!remoteUrl) return { ok: false, error: '取不到远程地址（git remote -v 检查一下）' }

  // 取 token
  let token = ''
  try {
    const { stdout } = await execFileP('gh', ['auth', 'token'], {
      windowsHide: true,
      timeout: 20000,
    })
    token = String(stdout ?? '').trim()
  } catch (error) {
    return { ok: false, error: `取不到 gh token：${redact(String(error?.message ?? error))}` }
  }
  if (!token) return { ok: false, error: '取不到 gh token（gh auth status 检查一下）' }

  // 把 token 注入 https URL：https://github.com/a/b.git → https://x-access-token:TOKEN@github.com/a/b.git
  const authedUrl = remoteUrl.replace(
    /^https:\/\/(?:[^@/]*@)?/,
    `https://x-access-token:${token}@`,
  )

  let lastError = ''
  let lastHint = ''
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt += 1) {
    try {
      await execFileP(
        'git',
        ['-c', 'credential.helper=', 'push', authedUrl, `${branch}:${branch}`],
        { cwd: vaultPath, windowsHide: true, timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
      )
      return { ok: true }
    } catch (error) {
      lastError = redact(`${error?.stderr ?? ''}\n${error?.message ?? error}`)
      const { hint, retryable } = explainGitError(lastError)
      lastHint = hint
      // 不可重试的错误（认证失败 / 分支不存在 / 仓库不存在 / 落后远程）立刻返回
      if (!retryable) {
        return { ok: false, error: lastError, hint }
      }
      if (attempt < BACKOFF_MS.length) {
        await new Promise((r) => setTimeout(r, BACKOFF_MS[attempt]))
      }
    }
  }
  return { ok: false, error: lastError || 'push 重试后仍失败', hint: lastHint }
}


/* ------------------------------------------------------------------ */
/* 响应辅助                                                            */

/** 统一的 JSON 响应：优先写 node:http 的 ServerResponse，否则回 WHATWG Response。 */
function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  }
  if (res && typeof res.setHeader === 'function' && typeof res.end === 'function') {
    res.statusCode = status
    for (const [key, value] of Object.entries(headers)) res.setHeader(key, value)
    res.end(text)
    return undefined
  }
  return new Response(text, { status, headers })
}

function sendError(res, status, message) {
  return sendJson(res, status, { error: String(message) })
}

/* ------------------------------------------------------------------ */
/* 元数据投影                                                          */

/** 把 loadVault 的一条笔记压成面板要的 7 个字段。 */
function toMeta(note) {
  const fm = note.fm ?? {}
  const title = String(fm.title ?? '').trim()
  return {
    path: note.rel,
    title: title || note.stem,
    symptom: String(fm.symptom ?? '').trim(),
    tags: Array.isArray(note.tags) ? note.tags : [],
    status: String(fm.status ?? '').trim(),
    updated: String(fm.updated ?? '').trim(),
    mtime: Number(note.mtime) || 0,
  }
}

/** updated 倒序；没有 updated 的排后面，再按 mtime 倒序兜底。 */
function byUpdatedDesc(a, b) {
  if (a.updated && b.updated) {
    if (a.updated !== b.updated) return a.updated < b.updated ? 1 : -1
  } else if (a.updated) return -1
  else if (b.updated) return 1
  return b.mtime - a.mtime
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */

/**
 * 注册 /api/obsidian/* 前缀路由。
 * @param ctx Cordis Context（需要能拿到 webServer）
 * @param opts { vaultPath, ignore, indexFile, sources }
 * @returns { ok:true, dispose } 或 { ok:false, reason }
 */
export function registerRoutes(ctx, opts) {
  const webServer = typeof ctx?.get === 'function' ? ctx.get('webServer') : ctx?.webServer
  if (!webServer || typeof webServer.register !== 'function') {
    return { ok: false, reason: 'webServer 不可用（面板将无法连接 Host）' }
  }

  const vaultPath = resolve(opts?.vaultPath ?? process.cwd())
  const ignore = Array.isArray(opts?.ignore) && opts.ignore.length > 0 ? opts.ignore : ['.obsidian', '.trash', 'node_modules', '.git']
  const indexFile = opts?.indexFile ?? 'INDEX.md'

  /**
   * 只读来源列表：只取 name + path，且剔除主库本身。
   * 面板用它拼「扫描工作区」提示词里的路径清单。
   * 刻意不包含任何配置里的其他字段（避免把密钥之类漏出去）。
   */
  const sourceList = Array.isArray(opts?.sources)
    ? opts.sources
        .filter((s) => s && typeof s.path === 'string' && s.path.trim() && !s.primary)
        .map((s) => ({ name: String(s.name ?? ''), path: String(s.path) }))
    : []

  const guardVault = () => {
    if (!existsSync(vaultPath)) throw new Error(`vault 不存在：${vaultPath}`)
  }

  /** 加载主库。只读外部来源不参与：它们的 rel 相对各自根目录，无法用主库守卫解析。 */
  const loadNotes = async () => {
    guardVault()
    return loadVault(vaultPath, ignore, indexFile, null)
  }

  const handler = async (req, res) => {
    const method = String(req?.method ?? 'GET').toUpperCase()
    let url
    try {
      url = new URL(String(req?.url ?? '/'), 'http://127.0.0.1')
    } catch {
      return sendError(res, 400, '请求地址无法解析')
    }
    const rawRoute = url.pathname.slice(ROUTE_PREFIX.length) || '/'
    // 容忍尾斜杠：/list/ 等价于 /list
    const route = rawRoute.length > 1 && rawRoute.endsWith('/') ? rawRoute.replace(/\/+$/, '') : rawRoute

    if (method === 'HEAD') {
      if (res && typeof res.setHeader === 'function' && typeof res.end === 'function') {
        res.statusCode = 200
        res.end()
        return undefined
      }
      return new Response(null, { status: 200 })
    }

    // sync/push 是唯一的写操作路由，用 POST；其余一律只读
    const isPushRoute = route === '/sync/push'

    if (isPushRoute) {
      if (method !== 'POST') {
        if (res && typeof res.setHeader === 'function') res.setHeader('allow', 'POST')
        return sendError(res, 405, `不支持的方法：${method}`)
      }
    } else if (method !== 'GET') {
      if (res && typeof res.setHeader === 'function') {
        res.setHeader('allow', 'GET, HEAD')
        return sendError(res, 405, `不支持的方法：${method}`)
      }
      return sendError(res, 405, `不支持的方法：${method}`)
    }

    try {
      /* ---------------- /list ---------------- */
      if (route === '/list') {
        const notes = await loadNotes()
        const rows = notes.map(toMeta).sort(byUpdatedDesc)
        return sendJson(res, 200, rows)
      }

      /* ---------------- /note ---------------- */
      if (route === '/note') {
        const raw = url.searchParams.get('path')
        if (raw === null || raw.trim() === '') return sendError(res, 400, '缺少参数 path')

        let abs
        try {
          const p = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '')
          abs = resolveInVault(vaultPath, /\.md$/i.test(p) ? p : `${p}.md`)
        } catch (error) {
          // 路径穿越 / 绝对路径越界：一律 400，不回显内部路径
          return sendError(res, 400, String(error?.message ?? '路径非法').replace(vaultPath, '<vault>'))
        }

        if (!existsSync(abs)) return sendError(res, 404, '笔记不存在')

        let text
        try {
          text = await readFile(abs, 'utf8')
        } catch {
          return sendError(res, 404, '笔记不存在')
        }

        const { data, body, raw: rawFm } = parseFrontmatter(text)
        const rel = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.md$/i, '') + '.md'
        return sendJson(res, 200, {
          path: rel,
          frontmatter: data,
          body,
          raw: rawFm,
        })
      }

      /* ---------------- /search ---------------- */
      if (route === '/search') {
        const q = (url.searchParams.get('q') ?? '').trim()
        if (q === '') return sendError(res, 400, '缺少参数 q')

        const needle = q.toLowerCase()
        const notes = await loadNotes()
        const rows = notes
          .filter((note) => {
            const fm = note.fm ?? {}
            const hay = [
              String(fm.title ?? ''),
              String(fm.symptom ?? ''),
              (Array.isArray(note.tags) ? note.tags : []).join(' '),
              note.body.slice(0, 200),
            ]
              .join('\n')
              .toLowerCase()
            return hay.includes(needle)
          })
          .map(toMeta)
          .sort(byUpdatedDesc)
        return sendJson(res, 200, rows)
      }

      /* ---------------- /config ---------------- */
      // 只读的配置快照：面板用它拼「扫描工作区」提示词里的路径清单。
      // 只回 vaultPath / sources(name+path) / ignore，不含任何密钥。
      if (route === '/config') {
        return sendJson(res, 200, {
          vaultPath,
          sources: sourceList,
          ignore,
        })
      }

      /* ---------------- /sync/status（只读） ---------------- */
      // 面板点「同步」先看这里：有哪些改动、远程领先/落后多少。
      // 纯读：只跑 status / rev-list / log，不动工作区、不碰网络。
      if (route === '/sync/status') {
        const status = await readSyncStatus(vaultPath)
        return sendJson(res, 200, {
          branch: status.branch,
          ahead: status.ahead,
          behind: status.behind,
          changes: status.changes,
          clean: status.clean,
          conflicts: status.conflicts,
          lastCommit: status.lastCommit,
        })
      }

      /* ---------------- /sync/push（唯一写操作） ---------------- */
      // 流程：预检（冲突 / behind / 敏感文件）→ add -A → commit → push（退避重试）
      // 硬约束：永不 force、永不自动 pull、behind>0 直接拒绝。
      if (route === '/sync/push') {
        // 读请求体（可选 message）
        let body = {}
        try {
          const raw = await readBody(req)
          if (raw) body = JSON.parse(raw)
        } catch {
          body = {}
        }
        const customMessage =
          typeof body?.message === 'string' && body.message.trim() ? body.message.trim() : ''

        const status = await readSyncStatus(vaultPath)

        /* --- 预检 1：冲突标记，直接拒绝 --- */
        if (status.conflicts.length > 0) {
          return sendJson(res, 200, {
            ok: false,
            stage: 'precheck',
            error: `存在未解决的冲突：${status.conflicts.slice(0, 3).join('、')}`,
          })
        }

        /* --- 预检 2：远程有新提交 → 拒绝，不合并、不 pull --- */
        if (status.behind > 0) {
          return sendJson(res, 200, {
            ok: false,
            stage: 'precheck',
            error: `远程有新提交（落后 ${status.behind} 个），请先手动 pull`,
          })
        }

        /* --- 预检 3：没有改动 → 不 commit --- */
        if (status.clean) {
          return sendJson(res, 200, { ok: true, commit: null, pushed: false, summary: '无改动' })
        }

        /* --- 预检 4：暂存区敏感文件 --- */
        const risky = hasSensitiveFile(status.changes.map((c) => c.path))
        if (risky.length > 0) {
          return sendJson(res, 200, {
            ok: false,
            stage: 'precheck',
            error: `拒绝提交敏感文件：${risky.slice(0, 3).join('、')}`,
          })
        }

        /* --- 1. git add -A --- */
        const addRes = await runGit(vaultPath, ['add', '-A'])
        if (!addRes.ok) {
          return sendJson(res, 200, {
            ok: false,
            stage: 'commit',
            error: redact(addRes.stderr).split('\n')[0],
          })
        }

        /* --- 2. 暂存后复查敏感文件（.gitignore 之外漏进来的） --- */
        const stagedRes = await runGit(vaultPath, ['diff', '--cached', '--name-only'])
        const stagedFiles = stagedRes.ok
          ? stagedRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean)
          : []
        const stagedRisky = hasSensitiveFile(stagedFiles)
        if (stagedRisky.length > 0) {
          // 撤回暂存，避免误提交
          await runGit(vaultPath, ['reset'])
          return sendJson(res, 200, {
            ok: false,
            stage: 'precheck',
            error: `暂存区含敏感文件，已撤回：${stagedRisky.slice(0, 3).join('、')}`,
          })
        }

        /* --- 3. commit --- */
        const dateStr = new Date().toISOString().slice(0, 10)
        const message = customMessage || buildCommitMessage(status.changes, dateStr)
        const commitRes = await runGit(vaultPath, ['commit', '-m', message])
        if (!commitRes.ok) {
          const combined = redact(`${commitRes.stdout}\n${commitRes.stderr}`)
          // 没东西可提交：不算失败
          if (/nothing to commit|no changes added/i.test(combined)) {
            return sendJson(res, 200, { ok: true, commit: null, pushed: false, summary: '无改动' })
          }
          return sendJson(res, 200, {
            ok: false,
            stage: 'commit',
            error: combined.split('\n').find((l) => l.trim()) ?? 'commit 失败',
          })
        }

        const headRes = await runGit(vaultPath, ['rev-parse', '--short', 'HEAD'])
        const commitHash = headRes.ok ? headRes.stdout.trim() : ''

        /* --- 4. push（带退避重试，永不 force） --- */
        // 远程地址从 git remote 读，不写死仓库名
        const remoteRes = await runGit(vaultPath, ['remote', 'get-url', 'origin'])
        const remoteUrl = remoteRes.ok ? remoteRes.stdout.trim() : ''
        const pushRes = await pushWithRetry(vaultPath, status.branch || 'main', remoteUrl)
        if (!pushRes.ok) {
          return sendJson(res, 200, {
            ok: false,
            stage: 'push',
            error: redact(pushRes.error).split('\n')[0],
            // hint 是给人看的「该怎么办」；error 是原始摘要，留着排查
            hint: pushRes.hint ?? '',
            commit: commitHash,
          })
        }

        /* --- 5. 统计行数变化 --- */
        const statRes = await runGit(vaultPath, [
          'diff', '--shortstat', 'HEAD~1', 'HEAD',
        ])
        const statLine = statRes.ok ? statRes.stdout.trim() : ''
        const addN = Number((statLine.match(/(\d+) insertion/) ?? [])[1]) || 0
        const delN = Number((statLine.match(/(\d+) deletion/) ?? [])[1]) || 0
        const summary = `${status.changes.length} 个文件，+${addN} -${delN} 行`

        return sendJson(res, 200, { ok: true, commit: commitHash, pushed: true, summary })
      }

      return sendError(res, 404, `未知路由：${route}`)
    } catch (error) {
      // 内部异常：只回摘要，不泄露堆栈
      return sendError(res, 500, String(error?.message ?? error).split('\n')[0])
    }
  }

  const disposer = webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    // 用 handler 而不是 resource：resource 路由对非 GET/HEAD 一律回 405
    handler,
  })

  return { ok: true, dispose: () => disposer?.() }
}
