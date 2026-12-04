/**
 * routes.js — Host 端的 HTTP 路由（给 client.js 的 Web 面板取数据用）
 *
 * 四个只读路由：
 *   GET /api/obsidian/list              全部笔记元数据，按 updated 倒序
 *   GET /api/obsidian/note?path=<相对路径>  单篇笔记的 frontmatter + 正文
 *   GET /api/obsidian/search?q=<关键词>     标题/症状/标签/正文前 200 字匹配
 *   GET /api/obsidian/config            vaultPath / sources / ignore（不含任何密钥）
 *
 * 约束：
 *   - 只读，不提供任何写操作（写仍然走 Host 工具 obsidian_write）
 *   - 路径一律过 resolveInVault 守卫，越界回 400
 *   - 500 只回错误摘要，不回堆栈
 *   - webServer 不可用时返回 { ok:false }，让插件其余部分照常工作
 */
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { parseFrontmatter, loadVault, resolveInVault } from './shared/vault.js'

export const ROUTE_PREFIX = '/api/obsidian'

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

    if (method !== 'GET') {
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
