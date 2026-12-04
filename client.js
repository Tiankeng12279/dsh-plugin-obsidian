/**
 * dsh-plugin-obsidian — Client half（浏览器半边）
 *
 *   - 左侧主导航 sidebar.panellist 加一个「知识库」入口（id: obsidian, order: 10）
 *   - 主区域 main slot（key: obsidian）显示笔记列表 + Markdown 正文渲染
 *   - 数据走 /api/obsidian/*
 *
 * 没有编译步骤，所以不用 JSX，走 React.createElement（h）。
 * React 由浏览器模块表提供，通过 factory(require) 拿，不额外装 React。
 *
 * Markdown 渲染器是自己写的（mdToReact）：
 * 浏览器端 require 只能取到 react / react-dom，marked / markdown-it 都取不到，
 * Host 端也解析不到 profile 的 node_modules，所以只能自带一个轻量实现。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-plugin-obsidian',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useState } = React

    const PANEL = 'obsidian'
    const LABEL = '知识库'
    const API = 'api/obsidian'

    /* ---------------------------------------------------------------- */
    /* 样式                                                              */
    /* 只用 DSH 主题变量，不写死颜色。                                   */

    const CSS = `
.kb-root{display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);
  font-size:13px;line-height:1.55;-webkit-font-smoothing:antialiased}
.kb-root *{box-sizing:border-box}

/* 标题栏 */
.kb-head{display:flex;align-items:center;gap:10px;flex:0 0 auto;
  padding:14px 18px 12px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.kb-head-title{font-size:15px;font-weight:650;letter-spacing:.2px;margin:0}
.kb-count{font-size:11.5px;color:var(--dsw-alias-label-secondary);
  background:var(--dsw-alias-bg-layer-2);border-radius:999px;padding:1px 8px;
  font-variant-numeric:tabular-nums}
.kb-spacer{flex:1 1 auto}

/* 搜索栏 */
.kb-search{display:flex;align-items:center;gap:8px;flex:0 0 auto;
  padding:8px 14px 9px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.kb-search-box{position:relative;display:flex;align-items:center;
  flex:1 1 auto;min-width:0}
.kb-search-input{width:100%;height:32px;font:inherit;font-size:12.5px;
  padding:0 28px 0 11px;border-radius:9px;
  background:var(--dsw-alias-bg-secondary);
  color:var(--dsw-alias-label-primary);
  border:1px solid var(--dsw-alias-border-l1);
  outline:none;transition:border-color .15s ease;
  -webkit-appearance:none;appearance:none}
.kb-search-input::placeholder{color:var(--dsw-alias-label-secondary);opacity:1}
.kb-search-input:focus{border-color:var(--dsw-alias-brand-primary)}
/* 去掉 Safari/WebKit 自带的清除按钮，用自己的 */
.kb-search-input::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none}
.kb-search-clear{position:absolute;right:6px;top:50%;transform:translateY(-50%);
  width:18px;height:18px;line-height:1;display:flex;align-items:center;
  justify-content:center;font:inherit;font-size:13px;cursor:pointer;
  padding:0;border:0;border-radius:5px;background:none;
  color:var(--dsw-alias-label-secondary)}
.kb-search-clear:hover{color:var(--dsw-alias-label-primary);
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent)}
.kb-search-hint{font-size:11px;color:var(--dsw-alias-label-secondary);
  font-variant-numeric:tabular-nums;white-space:nowrap;flex:0 0 auto}
.kb-search-hint-hit{color:var(--dsw-alias-brand-primary)}

/* 列表：没选中笔记时占满，选中后收成上半栏 */
.kb-list{flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px 10px 12px;
  scrollbar-width:thin}
.kb-list-split{flex:0 0 auto;max-height:40%}
.kb-item{padding:9px 12px;border-radius:9px;cursor:pointer;
  border:1px solid transparent;
  transition:background-color .16s ease,border-color .16s ease}
.kb-item:hover{background:var(--dsw-alias-bg-layer-2)}
.kb-item-on{background:var(--dsw-alias-bg-layer-2);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent)}
.kb-item-title{font-size:14px;font-weight:600;line-height:1.4;
  color:var(--dsw-alias-label-primary);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kb-item-symptom{font-size:12px;color:var(--dsw-alias-label-secondary);
  margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kb-tags{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
.kb-tag{font-size:10.5px;line-height:1.5;padding:0 6px;border-radius:5px;
  color:var(--dsw-alias-label-secondary);
  background:color-mix(in srgb,var(--dsw-alias-label-secondary) 12%,transparent);
  border:1px solid var(--dsw-alias-border-l1);white-space:nowrap}
.kb-item-meta{font-size:10.5px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));
  margin-top:4px;font-variant-numeric:tabular-nums}
/* 兜底命中（正文里匹配）的标记 */
.kb-item-bodyhit{font-size:10.5px;line-height:1.5;padding:0 6px;border-radius:5px;
  margin-left:6px;white-space:nowrap;vertical-align:middle;
  color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);
  border:1px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 35%,transparent)}

/* 空/错/载入态 */
.kb-note{padding:28px 20px;text-align:center;font-size:12.5px;
  color:var(--dsw-alias-label-secondary)}
.kb-err{color:var(--dsw-alias-state-error-primary)}
.kb-retry{margin-left:8px;font:inherit;cursor:pointer;padding:0;
  background:none;border:0;color:var(--dsw-alias-brand-primary);
  text-decoration:underline;text-underline-offset:2px}
/* 搜索无结果 */
.kb-empty-tip{margin-top:6px;font-size:11.5px;
  color:var(--dsw-alias-label-secondary);opacity:.85}

/* 正文区：下半栏，独立滚动，不撑破面板 */
.kb-preview{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;
  border-top:1px solid var(--dsw-alias-border-l1);
  background:var(--dsw-alias-bg-layer-1)}
.kb-preview-head{display:flex;align-items:center;gap:8px;flex:0 0 auto;
  padding:8px 14px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.kb-preview-title{font-size:12px;font-weight:600;
  color:var(--dsw-alias-label-primary);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kb-preview-path{font-size:10.5px;color:var(--dsw-alias-label-secondary);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:0 1 auto;
  min-width:0}
.kb-preview-close{font:inherit;font-size:13px;cursor:pointer;padding:0 5px;
  background:none;border:0;color:var(--dsw-alias-label-secondary);
  border-radius:4px;line-height:1.3;flex:0 0 auto}
.kb-preview-close:hover{color:var(--dsw-alias-label-primary)}
.kb-preview-body{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;
  padding:12px 16px 20px;scrollbar-width:thin}

/* ---- Markdown 正文 ---- */
.kb-md{font-size:13px;line-height:1.68;color:var(--dsw-alias-label-primary);
  overflow-wrap:break-word;word-break:break-word}
.kb-md>*:first-child{margin-top:0}
.kb-md>*:last-child{margin-bottom:0}
.kb-md p{margin:0 0 .78em}
.kb-md-h{margin:1.25em 0 .55em;font-weight:650;line-height:1.35;
  color:var(--dsw-alias-label-primary)}
.kb-md-h1{font-size:18px;letter-spacing:.2px}
.kb-md-h2{font-size:15.5px;padding-bottom:.28em;
  border-bottom:1px solid var(--dsw-alias-border-l1)}
.kb-md-h3{font-size:14px}
.kb-md-h4,.kb-md-h5,.kb-md-h6{font-size:13px;color:var(--dsw-alias-label-secondary)}

/* 行内代码 */
.kb-md-code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
  font-size:.9em;padding:.1em .38em;border-radius:4px;
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 9%,transparent);
  border:1px solid var(--dsw-alias-border-l1);
  color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word}

/* 围栏代码块 */
.kb-md-pre{margin:0 0 .9em;padding:10px 12px;border-radius:8px;
  background:var(--dsw-alias-bg-secondary);
  border:1px solid var(--dsw-alias-border-l1);
  overflow-x:auto;scrollbar-width:thin}
.kb-md-pre code{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);
  font-size:12px;line-height:1.62;display:block;
  color:var(--dsw-alias-label-primary);white-space:pre;
  background:none;border:0;padding:0}

/* 表格 */
.kb-md-table-wrap{margin:0 0 .9em;overflow-x:auto;scrollbar-width:thin;
  border:1px solid var(--dsw-alias-border-l1);border-radius:8px}
.kb-md-table{border-collapse:collapse;width:100%;font-size:12px}
.kb-md-table th,.kb-md-table td{padding:6px 10px;text-align:left;
  vertical-align:top;border-bottom:1px solid var(--dsw-alias-border-l1);
  border-right:1px solid var(--dsw-alias-border-l1)}
.kb-md-table th:last-child,.kb-md-table td:last-child{border-right:0}
.kb-md-table tr:last-child td{border-bottom:0}
.kb-md-table th{font-weight:600;color:var(--dsw-alias-label-secondary);
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent);
  white-space:nowrap}

/* 列表 */
.kb-md-ul,.kb-md-ol{margin:0 0 .78em;padding-left:1.5em}
.kb-md-ul{list-style:disc}
.kb-md-ol{list-style:decimal}
.kb-md-ul li,.kb-md-ol li{margin:.18em 0}
.kb-md-ul li::marker,.kb-md-ol li::marker{
  color:var(--dsw-alias-label-secondary)}

/* 引用 */
.kb-md-quote{margin:0 0 .9em;padding:.15em 0 .15em .9em;
  border-left:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);
  color:var(--dsw-alias-label-secondary)}
.kb-md-quote>*:last-child{margin-bottom:0}

/* 分割线 */
.kb-md-hr{margin:1.1em 0;border:0;height:1px;
  background:var(--dsw-alias-border-l1)}

/* 链接 */
.kb-md-a{color:var(--dsw-alias-brand-primary);text-decoration:none;
  border-bottom:1px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 40%,transparent)}
.kb-md-a:hover{border-bottom-color:var(--dsw-alias-brand-primary)}

/* wikilink：可点样式，暂不跳转 */
.kb-md-wikilink{color:var(--dsw-alias-brand-primary);cursor:pointer;
  text-decoration:none;
  border-bottom:1px dashed color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent)}
.kb-md-wikilink:hover{border-bottom-style:solid;
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);
  border-radius:3px}
`

    /* ---------------------------------------------------------------- */
    /* 侧栏图标                                                          */

    /** 接收 { size }，返回一个「书/笔记本」图标。 */
    function PanelIcon(props) {
      const s = Number(props?.size) || 18
      return h(
        'svg',
        {
          width: s,
          height: s,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        // 封面
        h('path', { d: 'M4 4.5A1.5 1.5 0 0 1 5.5 3H18a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5.5A1.5 1.5 0 0 1 4 19.5z' }),
        // 书脊
        h('path', { d: 'M8 3v18' }),
        // 两行字
        h('path', { d: 'M11 8h4' }),
        h('path', { d: 'M11 12h4' }),
      )
    }

    /* ---------------------------------------------------------------- */
    /* Markdown → React                                                  */
    /*                                                                   */
    /* 两级解析：块级先切块（代码块/标题/表格/列表/引用/段落），          */
    /* 行内再递归解析（行内代码/加粗/斜体/wikilink/链接）。              */
    /* 行内用「一条合并正则 + 取最早匹配」的策略，天然支持嵌套：         */
    /* 加粗的内容会被再次 parseInline，所以 **a `b` c** 能正确出 code。   */
    /* ---------------------------------------------------------------- */

    // 行内标记。顺序即同起点时的优先级（行内代码最高，保护里面的字符）。
    // 最后一支（_斜体_）故意不加括号，靠「没有 m[1..6]」来识别。
    const INLINE_SOURCE =
      '(`[^`\\n]+`)' +
      '|(\\[\\[[^\\]\\n]+\\]\\])' +
      '|(\\[[^\\]\\n]*\\]\\([^)\\s]+\\))' +
      '|(\\*\\*[^*\\n]+\\*\\*)' +
      '|(__[^_\\n]+__)' +
      '|(\\*[^*\\n]+\\*)' +
      '|(?<![\\w_])_[^_\\n]+_(?![\\w_])'

    const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/
    const isCJK = (ch) => typeof ch === 'string' && ch !== '' && CJK.test(ch)

    /** 中文之间软换行直接接上，英文之间补空格——和真正的 Markdown 观感一致。 */
    function joinSoft(parts) {
      let out = ''
      for (const part of parts) {
        if (!part) continue
        if (!out) {
          out = part
          continue
        }
        out += isCJK(out[out.length - 1]) && isCJK(part[0]) ? part : ' ' + part
      }
      return out
    }

    /** 行内解析：返回 React 子元素数组（字符串与元素混排）。 */
    function parseInline(text, h, nextKey) {
      const src = String(text ?? '')
      if (!src) return []
      const nodes = []
      let re
      try {
        re = new RegExp(INLINE_SOURCE, 'g')
      } catch {
        // 极老引擎不支持 lookbehind：降级成不带下划线斜体的版本
        re = new RegExp(
          '(`[^`\\n]+`)|(\\[\\[[^\\]\\n]+\\]\\])|(\\[[^\\]\\n]*\\]\\([^)\\s]+\\))|' +
            '(\\*\\*[^*\\n]+\\*\\*)|(__[^_\\n]+__)|(\\*[^*\\n]+\\*)',
          'g',
        )
      }
      let last = 0
      let m
      while ((m = re.exec(src)) !== null) {
        const tok = m[0]
        if (m.index > last) nodes.push(src.slice(last, m.index))

        if (m[1]) {
          // 行内代码：内容原样，不再递归
          nodes.push(
            h('code', { key: nextKey(), className: 'kb-md-code' }, tok.slice(1, -1)),
          )
        } else if (m[2]) {
          // wikilink [[目标]] 或 [[目标|显示]]
          const inner = tok.slice(2, -2)
          const bar = inner.indexOf('|')
          const target = (bar === -1 ? inner : inner.slice(0, bar)).trim()
          const label = (bar === -1 ? inner : inner.slice(bar + 1)).trim() || target
          nodes.push(
            h(
              'span',
              {
                key: nextKey(),
                className: 'kb-md-wikilink',
                role: 'link',
                tabIndex: 0,
                title: `[[${target.replace(/\.md$/i, '')}]]`,
              },
              label,
            ),
          )
        } else if (m[3]) {
          // 链接 [text](url)
          const mm = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(tok)
          const label = mm ? mm[1] : tok
          const href = mm ? mm[2] : '#'
          nodes.push(
            h(
              'a',
              {
                key: nextKey(),
                className: 'kb-md-a',
                href,
                target: '_blank',
                rel: 'noreferrer noopener',
              },
              ...parseInline(label, h, nextKey),
            ),
          )
        } else if (m[4] || m[5]) {
          // 加粗（内容递归，允许里面套行内代码/斜体）
          const inner = tok.slice(2, -2)
          nodes.push(h('strong', { key: nextKey() }, ...parseInline(inner, h, nextKey)))
        } else if (m[6] || (!m[1] && !m[2] && !m[3] && !m[4] && !m[5])) {
          // 斜体
          const inner = tok.slice(1, -1)
          nodes.push(h('em', { key: nextKey() }, ...parseInline(inner, h, nextKey)))
        } else {
          nodes.push(tok)
        }

        last = m.index + tok.length
        // 防御：零宽匹配时强制前进，避免死循环
        if (re.lastIndex === m.index) re.lastIndex += 1
      }
      if (last < src.length) nodes.push(src.slice(last))
      return nodes.filter((n) => n !== '')
    }

    /** 拆表格行：尊重 \| 转义，去掉首尾管道。 */
    function splitRow(line) {
      let s = String(line).trim()
      if (s.startsWith('|')) s = s.slice(1)
      if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
      const cells = []
      let cur = ''
      for (let i = 0; i < s.length; i += 1) {
        const ch = s[i]
        if (ch === '\\' && s[i + 1] === '|') {
          cur += '|' // 转义的管道不切格，还原成字面量
          i += 1
          continue
        }
        if (ch === '|') {
          cells.push(cur.trim())
          cur = ''
          continue
        }
        cur += ch
      }
      cells.push(cur.trim())
      return cells
    }

    /** 表格分隔行：| --- | :--: | ---: | */
    function isTableSep(line) {
      const t = String(line ?? '').trim()
      if (!t || !t.includes('-')) return false
      if (!/^[\s|:\-]+$/.test(t)) return false
      const cells = splitRow(t)
      return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c))
    }

    function alignOf(cell) {
      const c = String(cell).trim()
      const left = c.startsWith(':')
      const right = c.endsWith(':')
      if (left && right) return 'center'
      if (right) return 'right'
      if (left) return 'left'
      return null
    }

    /** 这一行是否会开启一个新块（段落收集时用来截断）。 */
    function startsBlock(line, nextLine) {
      return (
        /^\s*(```+|~~~+)/.test(line) ||
        /^#{1,6}\s+/.test(line) ||
        /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line) ||
        /^\s*>\s?/.test(line) ||
        /^\s*[-*+]\s+/.test(line) ||
        /^\s*\d+[.)]\s+/.test(line) ||
        (line.includes('|') && nextLine !== undefined && isTableSep(nextLine))
      )
    }

    /**
     * Markdown → React 元素数组。
     * @param {string} text 正文（已去掉 frontmatter）
     * @param {Function} h  React.createElement
     */
    function mdToReact(text, h) {
      const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
      const out = []
      let seq = 0
      const nextKey = () => `md${seq++}`
      let i = 0

      while (i < lines.length) {
        const line = lines[i]

        // 空行
        if (/^\s*$/.test(line)) {
          i += 1
          continue
        }

        // 围栏代码块
        const fence = /^\s*(`{3,}|~{3,})\s*([^\s`]*)\s*$/.exec(line)
        if (fence) {
          const marker = fence[1][0]
          const len = fence[1].length
          const buf = []
          i += 1
          while (i < lines.length) {
            const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[i])
            if (close && close[1][0] === marker && close[1].length >= len) {
              i += 1
              break
            }
            buf.push(lines[i])
            i += 1
          }
          out.push(
            h(
              'pre',
              { key: nextKey(), className: 'kb-md-pre' },
              h('code', { className: 'kb-md-code' }, buf.join('\n')),
            ),
          )
          continue
        }

        // 标题
        const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
        if (heading) {
          const level = Math.min(heading[1].length, 6)
          out.push(
            h(
              `h${level}`,
              { key: nextKey(), className: `kb-md-h kb-md-h${level}` },
              ...parseInline(heading[2], h, nextKey),
            ),
          )
          i += 1
          continue
        }

        // 水平线
        if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
          out.push(h('hr', { key: nextKey(), className: 'kb-md-hr' }))
          i += 1
          continue
        }

        // 表格：本行含 | 且下一行是分隔行
        if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
          const header = splitRow(line)
          const aligns = splitRow(lines[i + 1]).map(alignOf)
          i += 2
          const rows = []
          while (i < lines.length && !/^\s*$/.test(lines[i]) && lines[i].includes('|')) {
            rows.push(splitRow(lines[i]))
            i += 1
          }
          out.push(
            h(
              'div',
              { key: nextKey(), className: 'kb-md-table-wrap' },
              h(
                'table',
                { className: 'kb-md-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    header.map((cell, ci) =>
                      h(
                        'th',
                        {
                          key: `th${ci}`,
                          style: aligns[ci] ? { textAlign: aligns[ci] } : undefined,
                        },
                        ...parseInline(cell, h, nextKey),
                      ),
                    ),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  rows.map((row, ri) =>
                    h(
                      'tr',
                      { key: `tr${ri}` },
                      header.map((_, ci) =>
                        h(
                          'td',
                          {
                            key: `td${ci}`,
                            style: aligns[ci] ? { textAlign: aligns[ci] } : undefined,
                          },
                          ...parseInline(row[ci] ?? '', h, nextKey),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          )
          continue
        }

        // 引用：连续的 > 行合成一块，内容递归解析
        if (/^\s*>\s?/.test(line)) {
          const buf = []
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            buf.push(lines[i].replace(/^\s*>\s?/, ''))
            i += 1
          }
          out.push(
            h(
              'blockquote',
              { key: nextKey(), className: 'kb-md-quote' },
              ...mdToReact(buf.join('\n'), h),
            ),
          )
          continue
        }

        // 无序列表
        if (/^\s*[-*+]\s+/.test(line)) {
          const items = []
          while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
            let content = lines[i].replace(/^\s*[-*+]\s+/, '')
            i += 1
            // 缩进续行并入当前条目
            while (
              i < lines.length &&
              /^\s+\S/.test(lines[i]) &&
              !/^\s*[-*+]\s+/.test(lines[i]) &&
              !/^\s*\d+[.)]\s+/.test(lines[i])
            ) {
              content += ' ' + lines[i].trim()
              i += 1
            }
            items.push(content)
          }
          out.push(
            h(
              'ul',
              { key: nextKey(), className: 'kb-md-ul' },
              items.map((item, idx) =>
                h('li', { key: `li${idx}` }, ...parseInline(item, h, nextKey)),
              ),
            ),
          )
          continue
        }

        // 有序列表
        if (/^\s*\d+[.)]\s+/.test(line)) {
          const items = []
          while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
            let content = lines[i].replace(/^\s*\d+[.)]\s+/, '')
            i += 1
            while (
              i < lines.length &&
              /^\s+\S/.test(lines[i]) &&
              !/^\s*[-*+]\s+/.test(lines[i]) &&
              !/^\s*\d+[.)]\s+/.test(lines[i])
            ) {
              content += ' ' + lines[i].trim()
              i += 1
            }
            items.push(content)
          }
          out.push(
            h(
              'ol',
              { key: nextKey(), className: 'kb-md-ol' },
              items.map((item, idx) =>
                h('li', { key: `li${idx}` }, ...parseInline(item, h, nextKey)),
              ),
            ),
          )
          continue
        }

        // 段落：连续普通行，遇到空行或新块起始为止
        const para = []
        while (i < lines.length && !/^\s*$/.test(lines[i])) {
          if (para.length > 0 && startsBlock(lines[i], lines[i + 1])) break
          para.push(lines[i].trim())
          i += 1
        }
        if (para.length === 0) {
          i += 1
          continue
        }
        out.push(h('p', { key: nextKey() }, ...parseInline(joinSoft(para), h, nextKey)))
      }

      return out
    }

    /* ---------------------------------------------------------------- */
    /* 数据                                                              */

    /**
     * 统一的 GET 封装：非 2xx 时把服务端的 {error} 抛出来。
     * 用 document-relative 路径（'api/...'）而不是 '/api/...'：
     * 部署在子路径（/dsh/）时根绝对路径会逃出前缀，请求打不到插件路由。
     */
    async function getJson(path) {
      const res = await fetch(path, { headers: { accept: 'application/json' } })
      let payload = null
      try {
        payload = await res.json()
      } catch {
        payload = null
      }
      if (!res.ok) {
        const msg = payload && typeof payload.error === 'string' ? payload.error : `HTTP ${res.status}`
        throw new Error(msg)
      }
      return payload
    }

    /* ---------------------------------------------------------------- */
    /* 搜索                                                              */

    /** 关键词拆成小写 token，空格分隔，去空。 */
    function splitTerms(q) {
      return String(q ?? '')
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
    }

    /**
     * 一条笔记在「列表可见字段」里是否命中全部 token（AND 逻辑）。
     * 除了 title / symptom / tags，还带上 path（含文件名）：
     * 像 mc-依赖冲突.md 这篇，frontmatter 的 title 是「模组依赖版本冲突判据」，
     * 用户按文件名搜「mc」时得能命中。
     */
    function matchLocal(note, terms) {
      if (terms.length === 0) return true
      const hay = [
        String(note?.title ?? ''),
        String(note?.symptom ?? ''),
        Array.isArray(note?.tags) ? note.tags.join(' ') : '',
        String(note?.path ?? ''),
      ]
        .join('\n')
        .toLowerCase()
      return terms.every((t) => hay.includes(t))
    }

    /* ---------------------------------------------------------------- */
    /* 主面板                                                            */

    function KBView() {
      const [notes, setNotes] = useState(null)
      const [listError, setListError] = useState(null)
      const [activePath, setActivePath] = useState(null)
      const [detail, setDetail] = useState(null)
      const [detailError, setDetailError] = useState(null)
      const [detailLoading, setDetailLoading] = useState(false)

      // 搜索：query 是输入框的即时值，debounced 是防抖后真正用于过滤的值
      const [query, setQuery] = useState('')
      const [debounced, setDebounced] = useState('')
      // 兜底：本地 0 命中且关键词 >= 2 字符时调 /search，结果是 path 集合
      const [bodyHits, setBodyHits] = useState(null)
      const [bodyHitLoading, setBodyHitLoading] = useState(false)

      // 列表：进来加载一次；点「重试」时 reloadTick 变化再拉
      const [reloadTick, setReloadTick] = useState(0)
      useEffect(() => {
        let alive = true
        setListError(null)
        getJson(`${API}/list`)
          .then((rows) => {
            if (!alive) return
            setNotes(Array.isArray(rows) ? rows : [])
          })
          .catch((error) => {
            if (!alive) return
            setNotes([])
            setListError(String(error?.message ?? error))
          })
        return () => {
          alive = false
        }
      }, [reloadTick])

      // 点某项：拉该笔记，下半栏渲染 body
      const openNote = useCallback((note) => {
        setActivePath(note.path)
        setDetail(null)
        setDetailError(null)
        setDetailLoading(true)
        getJson(`${API}/note?path=${encodeURIComponent(note.path)}`)
          .then((data) => setDetail(data))
          .catch((error) => setDetailError(String(error?.message ?? error)))
          .finally(() => setDetailLoading(false))
      }, [])

      const closeDetail = useCallback(() => {
        setActivePath(null)
        setDetail(null)
        setDetailError(null)
      }, [])

      /* ---------------- 搜索：防抖 ---------------- */
      // 200ms 内连打不触发；输入清空时立刻同步，避免「清空了列表还停着」。
      useEffect(() => {
        if (query === '') {
          setDebounced('')
          return undefined
        }
        const timer = setTimeout(() => setDebounced(query), 200)
        return () => clearTimeout(timer)
      }, [query])

      const terms = useMemo(() => splitTerms(debounced), [debounced])

      /* ---------------- 搜索：本地过滤 ---------------- */
      const localMatches = useMemo(() => {
        const all = Array.isArray(notes) ? notes : []
        if (terms.length === 0) return all
        return all.filter((note) => matchLocal(note, terms))
      }, [notes, terms])

      /* ---------------- 搜索：正文兜底 ---------------- */
      // 本地 0 命中、关键词 >= 2 字符时才打接口，避免每敲一个字都请求。
      useEffect(() => {
        // 清空搜索：丢掉兜底结果
        if (terms.length === 0) {
          setBodyHits(null)
          setBodyHitLoading(false)
          return undefined
        }
        // 本地已有命中：不需要兜底
        if (localMatches.length > 0) {
          setBodyHits(null)
          setBodyHitLoading(false)
          return undefined
        }
        // 关键词太短：不兜底（单字搜正文噪声太大）
        if (debounced.trim().length < 2) {
          setBodyHits(null)
          setBodyHitLoading(false)
          return undefined
        }

        let alive = true
        setBodyHitLoading(true)
        // /search 只支持整串匹配，多关键词时用第一个词（最可能是主关键词）
        const q = terms[0]
        getJson(`${API}/search?q=${encodeURIComponent(q)}`)
          .then((rows) => {
            if (!alive) return
            const paths = new Set((Array.isArray(rows) ? rows : []).map((r) => r.path))
            // 兜底结果再按全部 token 过滤一遍，保持 AND 语义一致
            const filtered = (Array.isArray(rows) ? rows : []).filter((r) => {
              const hay = [
                String(r?.title ?? ''),
                String(r?.symptom ?? ''),
                Array.isArray(r?.tags) ? r.tags.join(' ') : '',
                String(r?.path ?? ''),
              ]
                .join('\n')
                .toLowerCase()
              // 注意：这里只校验列表字段，正文匹配由服务端负责
              return terms.slice(1).every((t) => hay.includes(t))
            })
            setBodyHits({ paths, rows: filtered })
          })
          .catch(() => {
            if (!alive) return
            // 兜底失败不影响主流程：就当没有正文命中
            setBodyHits(null)
          })
          .finally(() => {
            if (alive) setBodyHitLoading(false)
          })
        return () => {
          alive = false
        }
      }, [terms, debounced, localMatches.length])

      /* ---------------- 搜索：最终列表 ---------------- */
      const visible = useMemo(() => {
        if (terms.length === 0) return Array.isArray(notes) ? notes : []
        if (localMatches.length > 0) return localMatches
        // 本地无命中 → 用兜底结果（这些是正文命中的）
        if (bodyHits && Array.isArray(bodyHits.rows) && bodyHits.rows.length > 0) {
          return bodyHits.rows
        }
        return []
      }, [notes, terms, localMatches, bodyHits])

      /** 这条笔记是不是「只在正文里命中」（用于打标）。 */
      const isBodyHit = useCallback(
        (note) => {
          if (terms.length === 0) return false
          if (localMatches.length > 0) return false
          return Boolean(bodyHits?.paths?.has(note.path))
        },
        [terms, localMatches.length, bodyHits],
      )

      const clearSearch = useCallback(() => {
        setQuery('')
        setDebounced('')
        setBodyHits(null)
      }, [])

      const searching = terms.length > 0
      const total = Array.isArray(notes) ? notes.length : 0

      // 正文 → React 元素（只在 detail 变化时重算）
      const bodyNodes = useMemo(() => {
        if (!detail) return null
        const src = typeof detail.body === 'string' ? detail.body : ''
        if (!src.trim()) return null
        return mdToReact(src, h)
      }, [detail])

      // 正文区的标题：优先 frontmatter.title，退回路径
      const detailTitle = useMemo(() => {
        const t = detail?.frontmatter?.title
        if (typeof t === 'string' && t.trim()) return t.trim()
        return activePath ?? ''
      }, [detail, activePath])

      const count = Array.isArray(notes) ? notes.length : 0
      const split = Boolean(activePath)

      return h(
        'div',
        { className: 'kb-root' },
        h('style', null, CSS),

        // 标题栏
        h(
          'div',
          { className: 'kb-head' },
          h('h2', { className: 'kb-head-title' }, LABEL),
          notes === null ? null : h('span', { className: 'kb-count' }, `${count} 篇`),
        ),

        // 搜索栏
        h(
          'div',
          { className: 'kb-search' },
          h(
            'div',
            { className: 'kb-search-box' },
            h('input', {
              className: 'kb-search-input',
              type: 'search',
              value: query,
              placeholder: '搜索标题、症状、标签',
              'aria-label': '搜索笔记',
              onChange: (event) => setQuery(event.target.value),
              onKeyDown: (event) => {
                // Esc 清空（输入框内优先于面板其他快捷键）
                if (event.key === 'Escape' && query !== '') {
                  event.preventDefault()
                  event.stopPropagation()
                  clearSearch()
                }
              },
            }),
            query !== ''
              ? h(
                  'button',
                  {
                    className: 'kb-search-clear',
                    onClick: clearSearch,
                    title: '清除搜索（Esc）',
                    'aria-label': '清除搜索',
                    type: 'button',
                  },
                  '×',
                )
              : null,
          ),
          searching
            ? h(
                'span',
                { className: 'kb-search-hint kb-search-hint-hit' },
                bodyHitLoading
                  ? '…'
                  : `${visible.length} / ${total}`,
              )
            : null,
        ),

        // 列表区（选中笔记后收成上半栏，最多 40% 高）
        h(
          'div',
          { className: `kb-list${split ? ' kb-list-split' : ''}` },
          notes === null
            ? h('div', { className: 'kb-note' }, '载入中…')
            : listError
              ? h(
                  'div',
                  { className: 'kb-note kb-err' },
                  `列表加载失败：${listError}`,
                  h(
                    'button',
                    { className: 'kb-retry', onClick: () => setReloadTick((n) => n + 1) },
                    '重试',
                  ),
                )
              : notes.length === 0
                ? h('div', { className: 'kb-note' }, 'vault 里还没有笔记。')
                : visible.length === 0
                  ? h(
                      'div',
                      { className: 'kb-note' },
                      bodyHitLoading ? '搜索中…' : '没有匹配的笔记',
                      bodyHitLoading
                        ? null
                        : h(
                            'div',
                            { className: 'kb-empty-tip' },
                            '试试搜症状关键词，比如 CME',
                          ),
                    )
                  : visible.map((note) =>
                    h(
                      'div',
                      {
                        key: note.path,
                        className: `kb-item${note.path === activePath ? ' kb-item-on' : ''}`,
                        onClick: () => openNote(note),
                        role: 'button',
                        tabIndex: 0,
                        onKeyDown: (event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            openNote(note)
                          }
                        },
                      },
                      h('div', { className: 'kb-item-title' }, note.title || note.path),
                      note.symptom
                        ? h('div', { className: 'kb-item-symptom' }, note.symptom)
                        : null,
                      Array.isArray(note.tags) && note.tags.length > 0
                        ? h(
                            'div',
                            { className: 'kb-tags' },
                            note.tags.map((tag) =>
                              h('span', { key: tag, className: 'kb-tag' }, tag),
                            ),
                          )
                        : null,
                      note.updated || note.status || isBodyHit(note)
                        ? h(
                            'div',
                            { className: 'kb-item-meta' },
                            [note.status, note.updated].filter(Boolean).join(' · '),
                            isBodyHit(note)
                              ? h(
                                  'span',
                                  { className: 'kb-item-bodyhit', title: '关键词只在正文里出现' },
                                  '正文匹配',
                                )
                              : null,
                          )
                        : null,
                    ),
                  ),
        ),

        // 正文区：只有选中笔记后才出现，独立滚动
        activePath
          ? h(
              'div',
              { className: 'kb-preview' },
              h(
                'div',
                { className: 'kb-preview-head' },
                h('span', { className: 'kb-preview-title' }, detailTitle),
                h('span', { className: 'kb-preview-path' }, activePath),
                h('span', { className: 'kb-spacer' }),
                h(
                  'button',
                  { className: 'kb-preview-close', onClick: closeDetail, title: '关闭' },
                  '×',
                ),
              ),
              h(
                'div',
                // key 让切换笔记时整个正文区重挂，滚动位置自然回到顶部
                { className: 'kb-preview-body', key: activePath },
                detailLoading
                  ? h('div', { className: 'kb-note' }, '载入中…')
                  : detailError
                    ? h('div', { className: 'kb-note kb-err' }, `读取失败：${detailError}`)
                    : bodyNodes && bodyNodes.length > 0
                      ? h('div', { className: 'kb-md' }, ...bodyNodes)
                      : h('div', { className: 'kb-note' }, '（这篇没有正文）'),
              ),
            )
          : null,
      )
    }

    /* ---------------------------------------------------------------- */
    /* 注册                                                              */

    return {
      inject: ['slots'],
      apply(ctx) {
        const disposers = [
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              { name: 'sidebar.panellist', id: PANEL, order: 10, label: () => LABEL },
              PanelIcon,
            ),
          ),
          ctx.slots.inject('main', () =>
            ctx.slots.register({ name: 'main', key: PANEL }, KBView),
          ),
        ]
        return () => {
          for (const dispose of disposers) {
            try {
              dispose?.()
            } catch {
              /* ignore */
            }
          }
        }
      },
    }
  },
})
