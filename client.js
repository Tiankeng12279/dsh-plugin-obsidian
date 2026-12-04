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

    // 左栏宽度与折叠状态的持久化
    const WIDTH_KEY = 'kb-tree-width'
    const COLLAPSE_KEY = 'kb-tree-collapsed'
    const MIN_SIDE = 140
    const DEFAULT_SIDE = 232
    // 标签页上限：超过就替换最旧的
    const MAX_TABS = 5

    // 扫描按钮的「已填入 / 未找到输入框」提示定时器（模块级：跨渲染保持）
    let scanFlashTimer = null
    // 同步按钮的成功提示定时器
    let syncFlashTimer = null

    /**
     * composer 的查找选择器。
     *
     * DSH 的 composer 是 ComposerContentEditable 渲染的 div，带
     * `data-composer-input` 属性；它的 contenteditable 是**布尔值**
     * （editor !== null && editable），所以没有活跃 session 或正在流式输出时
     * 属性会是 contenteditable="false" —— 只用 [contenteditable="true"]
     * 会漏掉它。data-composer-input 是稳定锚点，优先用它。
     */
    const COMPOSER_SELECTOR =
      '[data-composer-input], [contenteditable="true"], [contenteditable=""], textarea'

    /* ---------------------------------------------------------------- */
    /* 样式                                                              */
    /* 只用 DSH 主题变量，不写死颜色。                                   */

    const CSS = `
.kb-root{display:flex;flex-direction:column;height:100%;min-height:0;overflow:hidden;
  background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);
  font-size:13px;line-height:1.55;-webkit-font-smoothing:antialiased}
.kb-root *{box-sizing:border-box}

/* ---- 标签页栏 ---- */
.kb-tabs{display:flex;align-items:stretch;gap:2px;flex:0 0 auto;
  padding:6px 8px 0;overflow-x:auto;overflow-y:hidden;
  border-bottom:1px solid var(--dsw-alias-border-l1);
  scrollbar-width:none}
.kb-tabs::-webkit-scrollbar{display:none}
.kb-tab{display:flex;align-items:center;gap:5px;flex:0 0 auto;
  max-width:170px;padding:5px 6px 5px 10px;
  border-radius:7px 7px 0 0;cursor:pointer;
  font-size:11.5px;color:var(--dsw-alias-label-secondary);
  background:transparent;border:1px solid transparent;border-bottom:0;
  transition:background-color .14s ease,color .14s ease}
.kb-tab:hover{color:var(--dsw-alias-label-primary);
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 6%,transparent)}
.kb-tab-on{color:var(--dsw-alias-label-primary);
  background:var(--dsw-alias-bg-layer-2);
  border-color:var(--dsw-alias-border-l1)}
.kb-tab-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.kb-tab-close{width:15px;height:15px;flex:0 0 auto;display:flex;
  align-items:center;justify-content:center;font:inherit;font-size:12px;
  line-height:1;padding:0;border:0;border-radius:4px;background:none;
  color:var(--dsw-alias-label-secondary);cursor:pointer}
.kb-tab-close:hover{color:var(--dsw-alias-label-primary);
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent)}

/* ---- 主体：左树 + 分隔条 + 右文 ---- */
.kb-body{display:flex;flex:1 1 auto;min-height:0;overflow:hidden}

/* 左栏 */
.kb-side{display:flex;flex-direction:column;flex:0 0 auto;min-width:0;
  min-height:0;background:var(--dsw-alias-bg-secondary)}
.kb-side-head{display:flex;align-items:center;gap:6px;flex:0 0 auto;
  padding:9px 12px 7px}
.kb-side-title{font-size:11px;font-weight:650;letter-spacing:.4px;
  text-transform:uppercase;color:var(--dsw-alias-label-secondary);margin:0}
.kb-side-count{font-size:10.5px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));
  font-variant-numeric:tabular-nums}
.kb-spacer{flex:1 1 auto}

/* 扫描工作区按钮 */
.kb-scan{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;
  height:24px;padding:0 7px;border-radius:6px;cursor:pointer;
  font:inherit;font-size:10.5px;line-height:1;
  color:var(--dsw-alias-label-secondary);
  background:var(--dsw-alias-bg-layer-2);
  border:1px solid var(--dsw-alias-border-l1);
  white-space:nowrap;transition:color .14s ease,border-color .14s ease}
.kb-scan:hover{color:var(--dsw-alias-label-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent)}
.kb-scan:active{transform:translateY(.5px)}
.kb-scan-done{color:var(--dsw-alias-brand-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent)}
.kb-scan-fail{color:var(--dsw-alias-state-error-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent)}
.kb-scan-label{overflow:hidden;text-overflow:ellipsis}

/* 同步按钮：与扫描同尺寸，有改动时用 brand-primary 描边高亮 */
.kb-sync{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;
  height:24px;padding:0 7px;border-radius:6px;cursor:pointer;
  font:inherit;font-size:10.5px;line-height:1;
  color:var(--dsw-alias-label-secondary);
  background:var(--dsw-alias-bg-layer-2);
  border:1px solid var(--dsw-alias-border-l1);
  white-space:nowrap;transition:color .14s ease,border-color .14s ease}
.kb-sync:hover{color:var(--dsw-alias-label-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent)}
.kb-sync:active{transform:translateY(.5px)}
.kb-sync:disabled{cursor:default;opacity:.65;transform:none}
.kb-sync-dirty{color:var(--dsw-alias-brand-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent)}
.kb-sync-done{color:var(--dsw-alias-brand-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent)}
.kb-sync-fail{color:var(--dsw-alias-state-error-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent)}
.kb-sync-label{overflow:hidden;text-overflow:ellipsis}

/* 同步预览小面板 */
.kb-sync-pop{position:absolute;top:calc(100% + 6px);right:8px;z-index:40;
  width:280px;max-height:320px;overflow:auto;
  padding:10px 11px;border-radius:8px;
  background:var(--dsw-alias-bg-layer-2);
  border:1px solid var(--dsw-alias-border-l1);
  box-shadow:0 8px 24px color-mix(in srgb,var(--dsw-alias-label-primary) 18%,transparent);
  font-size:11px;line-height:1.5;
  color:var(--dsw-alias-label-primary)}
.kb-sync-pop-head{font-weight:600;margin-bottom:6px}
.kb-sync-file{display:flex;gap:6px;padding:1px 0;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;
  color:var(--dsw-alias-label-secondary);white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis}
.kb-sync-file-code{flex:0 0 auto;width:12px;
  color:var(--dsw-alias-label-tertiary)}
.kb-sync-file-A .kb-sync-file-code{color:var(--dsw-alias-brand-primary)}
.kb-sync-file-D .kb-sync-file-code{color:var(--dsw-alias-state-error-primary)}
.kb-sync-meta{margin-top:8px;padding-top:8px;
  border-top:1px solid var(--dsw-alias-border-l1);
  color:var(--dsw-alias-label-secondary)}
.kb-sync-acts{display:flex;gap:6px;justify-content:flex-end;margin-top:10px}
.kb-sync-btn{height:24px;padding:0 10px;border-radius:6px;cursor:pointer;
  font:inherit;font-size:10.5px;line-height:1;
  color:var(--dsw-alias-label-secondary);
  background:transparent;
  border:1px solid var(--dsw-alias-border-l1);
  transition:color .14s ease,border-color .14s ease}
.kb-sync-btn:hover{color:var(--dsw-alias-label-primary)}
.kb-sync-btn-primary{color:var(--dsw-alias-brand-primary);
  border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent)}
.kb-sync-btn:disabled{cursor:default;opacity:.6}
.kb-sync-err{color:var(--dsw-alias-state-error-primary);margin-top:6px;
  word-break:break-word}

/* 文件树 */
.kb-tree{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;
  padding:2px 6px 10px;scrollbar-width:thin}
.kb-node{display:flex;align-items:center;gap:5px;width:100%;
  padding:3px 6px;border-radius:5px;cursor:pointer;border:0;
  background:none;font:inherit;font-size:12.5px;text-align:left;
  color:var(--dsw-alias-label-primary);line-height:1.5;
  white-space:nowrap;overflow:hidden;position:relative;
  transition:background-color .12s ease}
.kb-node:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary) 7%,transparent)}
.kb-node:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);
  outline-offset:-1px}
/* 当前选中：背景 + 左侧竖线（模仿 Obsidian） */
.kb-node-on{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 16%,transparent)}
.kb-node-on:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 20%,transparent)}
.kb-node-on::before{content:'';position:absolute;left:0;top:2px;bottom:2px;
  width:2px;border-radius:2px;background:var(--dsw-alias-brand-primary)}
.kb-caret{flex:0 0 auto;width:11px;height:11px;display:flex;
  align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary)}
.kb-caret-spacer{flex:0 0 auto;width:11px}
.kb-ico{flex:0 0 auto;display:flex;align-items:center;justify-content:center;
  color:var(--dsw-alias-label-secondary)}
.kb-node-on .kb-ico{color:var(--dsw-alias-brand-primary)}
.kb-node-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  min-width:0;flex:1 1 auto}
.kb-node-n{flex:0 0 auto;font-size:10.5px;font-variant-numeric:tabular-nums;
  color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
/* 兜底命中（正文里匹配）的标记 */
.kb-node-hit{flex:0 0 auto;font-size:9.5px;line-height:1.4;padding:0 4px;
  border-radius:3px;white-space:nowrap;
  color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,transparent)}

/* 左栏底部：搜索 */
.kb-side-foot{flex:0 0 auto;padding:8px 8px 10px;
  border-top:1px solid var(--dsw-alias-border-l1)}
/* 右侧栏「知识库」tab：和主面板同一个树，但整列铺满 */
.kb-side-pane{display:flex;flex-direction:column;height:100%;min-height:0;
  font:inherit;font-size:12px;
  color:var(--dsw-alias-label-primary)}
.kb-side-search{flex:0 0 auto;padding:8px 8px 6px}
.kb-side-tree{flex:1 1 auto;min-height:0;overflow-y:auto;
  padding:2px 6px 10px}
/* 右侧栏的空态/加载态：整列居中，淡灰，不顶在左上角 */
.kb-side-msg{display:flex;align-items:center;justify-content:center;
  height:100%;min-height:120px;padding:24px 16px;
  font-size:12px;line-height:1.7;text-align:center;
  color:var(--dsw-alias-label-secondary);opacity:.7}
.kb-search-box{position:relative;display:flex;align-items:center}
.kb-search-input{width:100%;height:30px;font:inherit;font-size:12px;
  padding:0 26px 0 9px;border-radius:7px;
  background:var(--dsw-alias-bg-base);
  color:var(--dsw-alias-label-primary);
  border:1px solid var(--dsw-alias-border-l1);
  outline:none;transition:border-color .15s ease;
  -webkit-appearance:none;appearance:none}
.kb-search-input::placeholder{color:var(--dsw-alias-label-secondary);opacity:1}
.kb-search-input:focus{border-color:var(--dsw-alias-brand-primary)}
.kb-search-input::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none}
.kb-search-clear{position:absolute;right:5px;top:50%;transform:translateY(-50%);
  width:17px;height:17px;line-height:1;display:flex;align-items:center;
  justify-content:center;font:inherit;font-size:12px;cursor:pointer;
  padding:0;border:0;border-radius:4px;background:none;
  color:var(--dsw-alias-label-secondary)}
.kb-search-clear:hover{color:var(--dsw-alias-label-primary);
  background:color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent)}
.kb-search-hint{margin-top:5px;font-size:10.5px;
  color:var(--dsw-alias-label-secondary);
  font-variant-numeric:tabular-nums;text-align:right}
.kb-drag-hint{margin-top:5px;font-size:10.5px;text-align:center;
  color:var(--dsw-alias-brand-primary);
  background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);
  border-radius:4px;padding:3px 6px}

/* 拖动分隔条 */
.kb-split{flex:0 0 auto;width:4px;cursor:col-resize;position:relative;
  background:transparent;border:0;padding:0}
.kb-split::after{content:'';position:absolute;inset:0 1px;
  background:var(--dsw-alias-border-l1);transition:background-color .12s ease}
.kb-split:hover::after,.kb-split-on::after{background:var(--dsw-alias-brand-primary)}
/* 拖动时禁掉选中，光标保持一致 */
.kb-resizing,.kb-resizing *{cursor:col-resize!important;
  user-select:none!important;-webkit-user-select:none!important}

/* 右栏：正文 */
.kb-main{display:flex;flex-direction:column;flex:1 1 auto;min-width:0;
  min-height:0;overflow:hidden;background:var(--dsw-alias-bg-base)}
.kb-main-head{flex:0 0 auto;padding:12px 20px 10px;
  border-bottom:1px solid var(--dsw-alias-border-l1)}
.kb-main-title{font-size:16px;font-weight:650;line-height:1.35;margin:0;
  color:var(--dsw-alias-label-primary);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kb-main-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px;
  margin-top:6px}
.kb-main-status{font-size:10.5px;line-height:1.5;padding:0 6px;border-radius:4px;
  color:var(--dsw-alias-label-secondary);
  background:color-mix(in srgb,var(--dsw-alias-label-secondary) 12%,transparent);
  border:1px solid var(--dsw-alias-border-l1);white-space:nowrap}
.kb-main-date{font-size:10.5px;
  color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));
  font-variant-numeric:tabular-nums}
.kb-main-tags{display:flex;flex-wrap:wrap;gap:4px}
.kb-tag{font-size:10px;line-height:1.5;padding:0 5px;border-radius:4px;
  color:var(--dsw-alias-label-secondary);
  background:color-mix(in srgb,var(--dsw-alias-label-secondary) 10%,transparent);
  border:1px solid var(--dsw-alias-border-l1);white-space:nowrap}
.kb-main-body{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;
  padding:14px 20px 24px;scrollbar-width:thin}

/* 空/错/载入态 */
.kb-note{padding:28px 20px;text-align:center;font-size:12.5px;
  color:var(--dsw-alias-label-secondary)}
.kb-err{color:var(--dsw-alias-state-error-primary)}
.kb-retry{margin-left:8px;font:inherit;cursor:pointer;padding:0;
  background:none;border:0;color:var(--dsw-alias-brand-primary);
  text-decoration:underline;text-underline-offset:2px}
.kb-empty-tip{margin-top:6px;font-size:11.5px;
  color:var(--dsw-alias-label-secondary);opacity:.85}
.kb-placeholder{flex:1 1 auto;display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:8px;
  color:var(--dsw-alias-label-secondary);font-size:12.5px}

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

    /** 「开始」页卡片用的图标：复用书本图标。 */
    const GuideCardIcon = PanelIcon

    /** 文件夹图标。 */
    function FolderIcon() {
      return h(
        'svg',
        {
          width: 13,
          height: 13,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', { d: 'M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z' }),
      )
    }

    /** 文档图标。 */
    function DocIcon() {
      return h(
        'svg',
        {
          width: 13,
          height: 13,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block' },
        },
        h('path', { d: 'M6 3.5A1.5 1.5 0 0 1 7.5 2h6L19 7.5v13A1.5 1.5 0 0 1 17.5 22h-10A1.5 1.5 0 0 1 6 20.5z' }),
        h('path', { d: 'M13.5 2v5.5H19' }),
      )
    }

    /** 扫描图标：一个放大镜 + 扫描线。 */
    function ScanIcon() {
      return h(
        'svg',
        {
          width: 11,
          height: 11,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block', flex: '0 0 auto' },
        },
        h('path', { d: 'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8' }),
        h('path', { d: 'M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8' }),
        h('path', { d: 'M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16' }),
        h('path', { d: 'M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16' }),
        h('path', { d: 'M9 12h6' }),
      )
    }

    /** 同步图标：两个首尾相接的循环箭头。 */
    function SyncIcon() {
      return h(
        'svg',
        {
          width: 11,
          height: 11,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block', flex: '0 0 auto' },
        },
        h('path', { d: 'M21 12a9 9 0 0 1-9 9 9 9 0 0 1-6.4-2.6' }),
        h('path', { d: 'M3 12a9 9 0 0 1 9-9 9 9 0 0 1 6.4 2.6' }),
        h('path', { d: 'M3 20v-5h5' }),
        h('path', { d: 'M21 4v5h-5' }),
      )
    }

    /** 折叠三角：展开时朝下，折叠时朝右。 */    function CaretIcon(props) {
      return h(
        'svg',
        {
          width: 11,
          height: 11,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: {
            display: 'block',
            transform: props?.open ? 'rotate(90deg)' : 'none',
            transition: 'transform .12s ease',
          },
        },
        h('path', { d: 'M9 5l7 7-7 7' }),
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

    /**
     * POST JSON。
     * 与 getJson 不同：业务失败（ok:false）也走 resolve，
     * 让调用方按 stage 决定怎么显示，不抛异常。
     */
    async function postJson(path, body) {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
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

    /** 标签页/树里显示的名字：文件名去 .md 后缀。 */
    function noteLabel(note) {
      const p = String(note?.path ?? '')
      const base = p.split('/').filter(Boolean).pop() ?? p
      return base.replace(/\.md$/i, '') || base
    }

    /* ---------------------------------------------------------------- */
    /* 扫描工作区：把提示词写进对话输入框                                  */
    /*                                                                   */
    /* DSH 的 composer 是 shell 持有的 Lexical 编辑器（contenteditable     */
    /* div），内部 setDraft 走 editor.update()，面板拿不到那个实例。       */
    /* 唯一可行的路径是 DOM：找到 contenteditable → 光标移到末尾 →         */
    /* document.execCommand('insertText')。execCommand 虽然废弃，但它是    */
    /* Chromium 里唯一会派发 beforeinput 事件、能被 Lexical 接住的方式；   */
    /* 直接改 textContent / value 不会进入 Lexical 的节点树，React 状态     */
    /* 也不会更新。                                                       */

    /** 从起点往上找 composer（最多 8 层，每层 querySelector）。 */
    function findComposer(from) {
      let node = from
      for (let depth = 0; depth < 8 && node; depth += 1) {
        if (typeof node.querySelector === 'function') {
          const el = node.querySelector(COMPOSER_SELECTOR)
          if (el) return el
        }
        node = node.parentElement
      }
      return null
    }

    /**
     * 全局兜底查找：面板在侧栏/主区，composer 在对话区，祖先链可能不通。
     * 排除面板自己的搜索框（type=search / kb-search-input）。
     */
    function findComposerGlobal() {
      const all = document.querySelectorAll(COMPOSER_SELECTOR)
      for (const el of all) {
        if (el.classList && el.classList.contains('kb-search-input')) continue
        if (el.getAttribute && el.getAttribute('type') === 'search') continue
        return el
      }
      return null
    }

    /** 把光标放到编辑器末尾（contenteditable 与 textarea 两种路径）。 */
    function caretToEnd(editor) {
      try {
        // 用 hasAttribute 判断而不是 isContentEditable：
        // contenteditable="false" 的 Lexical 宿主 isContentEditable 是 false，
        // 但它仍然是 composer，光标照样得按 contenteditable 方式放。
        const isCe =
          editor.isContentEditable === true ||
          (editor.hasAttribute && editor.hasAttribute('data-composer-input')) ||
          (editor.getAttribute && editor.getAttribute('contenteditable') !== null)
        if (isCe) {
          const range = document.createRange()
          range.selectNodeContents(editor)
          range.collapse(false)
          const selection = window.getSelection()
          if (selection) {
            selection.removeAllRanges()
            selection.addRange(range)
          }
        } else if (typeof editor.setSelectionRange === 'function') {
          const end = String(editor.value ?? '').length
          editor.setSelectionRange(end, end)
        }
      } catch {
        /* 光标定位失败不致命：execCommand 仍会在当前选区插入 */
      }
    }

    /**
     * 用 paste 事件整段写入。
     *
     * 这是多行文本唯一可靠的路径：Lexical 的 paste handler 会把 text/plain
     * 按 \n 拆成多个 paragraph 节点。而 execCommand('insertText') 会把 \n
     * 当空白符吃掉，insertParagraph / insertLineBreak 在 Lexical 里多数
     * 情况下返回 false（受它自己的命令注册表限制），所以逐行插入会丢换行。
     *
     * 成功判定用 defaultPrevented：Lexical 接管 paste 时会调 preventDefault
     * 并异步写入 DOM，所以当场读 textContent 是**旧的**——按内容变化判断会
     * 误判失败，导致又跑一遍兜底、文本被插两遍。
     *
     * @returns {boolean} 是否已被编辑器接管
     */
    function pasteMultiline(editor, text) {
      try {
        const dt = new DataTransfer()
        dt.setData('text/plain', text)
        const ev = new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        })
        editor.dispatchEvent(ev)
        // 被 preventDefault = handler 接住了（Lexical 就是这条路径）。
        // 没被 preventDefault 说明没人处理，交给逐行兜底。
        return ev.defaultPrevented === true
      } catch {
        return false
      }
    }

    /**
     * 逐行插入（paste 不可用时的兜底）。
     * Lexical 对一次 insertText 里含 \n 的处理不可靠（会把换行吃掉），
     * 所以按行拆分，换行单独用 insertParagraph / insertLineBreak。
     * @returns {boolean} 是否至少插入了内容
     */
    function insertMultiline(editor, text) {
      // 同 caretToEnd：不能只看 isContentEditable，Lexical 宿主可能是
      // contenteditable="false" 但依然按 contenteditable 处理换行。
      const isCe =
        editor.isContentEditable === true ||
        (editor.hasAttribute && editor.hasAttribute('data-composer-input')) ||
        (editor.getAttribute && editor.getAttribute('contenteditable') !== null)
      const lines = String(text).split('\n')
      let wrote = false
      for (let i = 0; i < lines.length; i += 1) {
        if (i > 0) {
          // Lexical 的 contenteditable 里用 insertParagraph 更稳；
          // textarea 走 insertText('\n')
          let ok = false
          try {
            ok = isCe
              ? document.execCommand('insertParagraph', false)
              : document.execCommand('insertText', false, '\n')
          } catch {
            ok = false
          }
          if (!ok) {
            try {
              document.execCommand('insertLineBreak', false)
            } catch {
              /* ignore */
            }
          }
        }
        const line = lines[i]
        if (line === '') continue
        let ok = false
        try {
          ok = document.execCommand('insertText', false, line)
        } catch {
          ok = false
        }
        if (ok) wrote = true
      }
      return wrote
    }

    /**
     * 把一段文本填进对话输入框（只填不发）。
     * @returns {boolean} 成功与否
     */
    /* ---------------------------------------------------------------- */
    /* 拖拽引用                                                          */

    /** 自定义 MIME：拖拽载荷。落点优先读它，读不到退回 text/plain。 */
    const KB_DRAG_TYPE = 'application/x-dsh-kb-note'

    /**
     * 拼一个笔记的引用载荷。
     *
     * DSH 的文件引用语法（app.asar 里 dsh-client-ui-conversation 的
     * formatFileMention）：`@path`；路径含空格时用 `@"path"`。
     * 我们统一加引号——知识库路径以后可能带空格，加引号永远安全。
     *
     * @param file    树里的文件项（path 是库内相对路径）
     * @param vault   知识库根目录（来自 /config 的 vaultPath）
     */
    function dragPayloadOf(file, vault) {
      const rel = String(file?.path ?? '')
      const label = String(file?.label ?? '')
      const root = String(vault ?? '').replace(/[\\/]+$/, '')
      // 绝对路径：根 + 相对路径。没有根就退回相对路径（至少人能看懂）
      const abs = root && rel ? `${root}/${rel}` : rel
      const ref = abs ? `@"${abs}"` : ''
      return {
        path: abs,
        ref,
        label,
        text: ref ? `${ref} ` : label,
      }
    }

    /**
     * 把拖入的笔记插进输入栏。
     *
     * 只插入引用文本，不自动发送——和扫描按钮的行为一致。
     * @returns {boolean}
     */
    function dropNoteToComposer(fromEl, payload) {
      const ref = String(payload?.ref ?? '').trim()
      if (!ref) return false
      const editor = findComposer(fromEl) ?? findComposerGlobal()
      if (!editor) return false
      try {
        if (typeof editor.focus === 'function') editor.focus()
      } catch {
        /* ignore */
      }
      caretToEnd(editor)

      // DSH 的引用正则：/(?<!\S)(@"[^"\n]+"|@[^\s]+)/gu
      // (?<!\S) 要求 @ 前面是空白或行首。光标紧跟在已有文字后面时，
      // 直接插 @"..." 不会被识别成引用 —— 所以前面补一个空格。
      const before = String(editor.textContent ?? '')
      const needsSpace = before.length > 0 && !/\s$/.test(before)
      const text = `${needsSpace ? ' ' : ''}${ref} `

      // 引用是单行，paste 路径也能处理（多行时才必须 paste）
      try {
        if (pasteMultiline(editor, text)) return true
      } catch {
        /* 落到下面 */
      }
      try {
        return document.execCommand('insertText', false, text)
      } catch {
        return false
      }
    }

    /** 从 DragEvent 里取出我们需要的载荷。 */
    function readDragPayload(ev) {
      const dt = ev?.dataTransfer
      if (!dt) return null
      // 优先自定义类型（同源拖拽一定有）
      try {
        const raw = dt.getData(KB_DRAG_TYPE)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed.ref === 'string' && parsed.ref) return parsed
        }
      } catch {
        /* 落到 text/plain */
      }
      try {
        const text = dt.getData('text/plain')
        if (text) return { ref: text.trim(), text, label: '' }
      } catch {
        /* ignore */
      }
      return null
    }

    function fillComposer(fromEl, text) {
      const editor = findComposer(fromEl) ?? findComposerGlobal()
      if (!editor) return false

      try {
        if (typeof editor.focus === 'function') editor.focus()
      } catch {
        /* ignore */
      }
      // 焦点没拿到时 execCommand 会返回 false，这里不必中断，下面按返回值判断
      caretToEnd(editor)

      try {
        // 优先 paste：多行换行能正确变成多个 paragraph。
        // 失败（ClipboardEvent 被禁 / Lexical 没接住）再退回逐行 execCommand。
        if (pasteMultiline(editor, text)) return true
        return insertMultiline(editor, text)
      } catch {
        return false
      }
    }

    /** 拼「扫描工作区」提示词。路径来自 /config，不硬编码。 */    function buildScanPrompt(cfg) {
      const sources = Array.isArray(cfg?.sources) ? cfg.sources : []
      const paths = sources
        .map((s) => String(s?.path ?? '').trim())
        .filter(Boolean)

      const list = paths.length > 0 ? paths.map((p) => `- ${p}`).join('\n') : '- （配置里没有只读来源）'

      return [
        '扫描这些工作区，找出值得录进知识库的文档：',
        '',
        list,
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
    }

    /* ---------------------------------------------------------------- */
    /* 文件树                                                            */

    /**
     * 把扁平的 path 列表建成树。
     * "常青/mc-依赖冲突.md" → { 常青: { files: [...], dirs: {} } }
     *
     * 返回 { dirs: Map<name, node>, files: [...] } 形状的递归结构；
     * dirs 用数组保存以便渲染顺序稳定（按名字排序）。
     */
    function buildTree(rows) {
      const root = { name: '', path: '', dirs: new Map(), files: [] }

      for (const note of rows) {
        const rel = String(note?.path ?? '')
        if (!rel) continue
        const segs = rel.split('/').filter(Boolean)
        if (segs.length === 0) continue

        const fileName = segs[segs.length - 1]
        const dirSegs = segs.slice(0, -1)

        let cur = root
        let acc = ''
        for (const seg of dirSegs) {
          acc = acc ? `${acc}/${seg}` : seg
          let next = cur.dirs.get(seg)
          if (!next) {
            next = { name: seg, path: acc, dirs: new Map(), files: [] }
            cur.dirs.set(seg, next)
          }
          cur = next
        }
        cur.files.push({
          name: fileName,
          // 显示用：去掉 .md 后缀
          label: fileName.replace(/\.md$/i, ''),
          path: rel,
          note,
        })      }

      // 排序：目录在前（按名），文件在后（按名）
      const sortNode = (node) => {
        node.files.sort((a, b) => a.label.localeCompare(b.label, 'zh'))
        for (const child of node.dirs.values()) sortNode(child)
        return node
      }
      sortNode(root)
      return root
    }

    /** 递归数一个目录下的文件总数（用于「常青 (9)」）。 */
    function countFiles(node) {
      let n = node.files.length
      for (const child of node.dirs.values()) n += countFiles(child)
      return n
    }

    /** 目录排序后的子项列表：目录在前，文件在后。 */
    function childrenOf(node) {
      const dirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh'))
      return [...dirs.map((d) => ({ kind: 'dir', node: d })), ...node.files.map((f) => ({ kind: 'file', node: f }))]
    }

    /* ---------------------------------------------------------------- */
    /* 主面板                                                            */

    function KBView(props) {
      // 由 apply 注入：切回对话视图（selectPanel(null)）
      const showConversation = props?.showConversation ?? null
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

      // 标签页（不持久化，刷新清空）
      const [tabs, setTabs] = useState([])
      // 左栏宽度：从 localStorage 读，Number() 转换，非法值回落默认
      const [sideWidth, setSideWidth] = useState(() => {
        try {
          const raw = localStorage.getItem(WIDTH_KEY)
          const n = Number(raw)
          if (Number.isFinite(n) && n >= MIN_SIDE) return n
        } catch {
          /* ignore */
        }
        return DEFAULT_SIDE
      })
      const [resizing, setResizing] = useState(false)

      // 折叠状态：{ [dirPath]: true }，从 localStorage 读
      const [collapsed, setCollapsed] = useState(() => {
        try {
          const raw = localStorage.getItem(COLLAPSE_KEY)
          const obj = raw ? JSON.parse(raw) : null
          return obj && typeof obj === 'object' ? obj : {}
        } catch {
          /* ignore */
        }
        return {}
      })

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

      /* ---------------- 扫描按钮 ---------------- */
      // cfg 只在点按钮时才需要；但提前拉一次，点击就能立刻用上。
      const [scanCfg, setScanCfg] = useState(null)
      // 拖拽中显示提示（松手前告诉用户「拖到输入框可以引用」）
      const [dragHint, setDragHint] = useState(false)
      // 'idle' | 'done' | 'fail'
      const [scanState, setScanState] = useState('idle')

      useEffect(() => {
        let alive = true
        getJson(`${API}/config`)
          .then((data) => {
            if (alive) setScanCfg(data)
          })
          .catch(() => {
            // 拿不到配置不阻塞面板；点按钮时再试一次
            if (alive) setScanCfg(null)
          })
        return () => {
          alive = false
        }
      }, [])

      const flashScan = useCallback((state, ms) => {
        setScanState(state)
        if (scanFlashTimer) clearTimeout(scanFlashTimer)
        scanFlashTimer = setTimeout(() => {
          scanFlashTimer = null
          setScanState('idle')
        }, ms)
      }, [])

      const onScanClick = useCallback(
        (event) => {
          const fromEl = event?.currentTarget ?? null

          const attempt = (cfg, tries) => {
            const ok = fillComposer(fromEl, buildScanPrompt(cfg))
            if (ok) {
              flashScan('done', 1500)
              return
            }
            // composer 可能还没挂载（刚切回对话，React 还在渲染）：再等一轮
            if (tries > 0) {
              setTimeout(() => attempt(cfg, tries - 1), 120)
              return
            }
            flashScan('fail', 2000)
          }

          const start = (cfg) => {
            // 面板占着 main 插槽时 conversation 是卸载的，composer 不在 DOM 里。
            // 先切回对话视图，让 composer 挂载出来，再填。
            showConversation?.()
            // 切视图后 React 需要一帧挂载 + Lexical 初始化，给几次重试窗口
            setTimeout(() => attempt(cfg, 6), 90)
          }

          if (scanCfg) {
            start(scanCfg)
            return
          }
          getJson(`${API}/config`)
            .then((cfg) => {
              setScanCfg(cfg)
              start(cfg)
            })
            .catch(() => flashScan('fail', 2000))
        },
        [scanCfg, flashScan, showConversation],
      )

      /* ---------------- 同步按钮 ---------------- */
      // 两段确认：点「同步」只看不改（GET /sync/status），
      // 弹出预览面板后再点「确认推送」才真推（POST /sync/push）。
      const [syncStatus, setSyncStatus] = useState(null)
      // 'idle' | 'loading' | 'preview' | 'pushing' | 'done' | 'fail'
      const [syncState, setSyncState] = useState('idle')
      const [syncResult, setSyncResult] = useState(null)
      const [syncError, setSyncError] = useState(null)

      const refreshSyncStatus = useCallback(() => {
        return getJson(`${API}/sync/status`)
          .then((s) => {
            setSyncStatus(s)
            return s
          })
          .catch(() => {
            setSyncStatus(null)
            return null
          })
      }, [])

      // 面板打开时拉一次，让按钮能反映「有没有未提交改动」
      useEffect(() => {
        refreshSyncStatus()
      }, [refreshSyncStatus, reloadTick])

      // 第一段：预览
      const onSyncClick = useCallback(() => {
        setSyncState('loading')
        setSyncError(null)
        setSyncResult(null)
        refreshSyncStatus().then((s) => {
          if (!s) {
            setSyncState('fail')
            setSyncError('取不到 git 状态')
            if (syncFlashTimer) clearTimeout(syncFlashTimer)
            syncFlashTimer = setTimeout(() => setSyncState('idle'), 2000)
            return
          }
          setSyncState('preview')
        })
      }, [refreshSyncStatus])

      // 第二段：确认推送
      const onSyncConfirm = useCallback(() => {
        setSyncState('pushing')
        setSyncError(null)
        postJson(`${API}/sync/push`, {})
          .then((res) => {
            if (res?.ok) {
              setSyncResult(res)
              setSyncState('done')
              refreshSyncStatus()
              if (syncFlashTimer) clearTimeout(syncFlashTimer)
              syncFlashTimer = setTimeout(() => {
                syncFlashTimer = null
                setSyncState('idle')
              }, 3000)
              return
            }
            // hint 是「该怎么办」（比如「代理没开」），比原始 git 报错好懂；
            // 没有 hint 才退回 error 摘要。
            setSyncError(res?.hint || res?.error || '推送失败')
            setSyncState('fail')
            refreshSyncStatus()
          })
          .catch((error) => {
            setSyncError(String(error?.message ?? error))
            setSyncState('fail')
          })
      }, [refreshSyncStatus])

      const onSyncCancel = useCallback(() => {
        setSyncState('idle')
        setSyncError(null)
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

      /* ---------------- 拖拽落点：把笔记引用插进输入栏 ---------------- */
      // 挂在 document 上而不是面板上：用户可能把笔记拖到对话区任意位置，
      // 只要落点在 composer 里就接受。拖拽结束后清掉提示。
      useEffect(() => {
        const onDragOver = (ev) => {
          const types = ev?.dataTransfer?.types
          if (!types) return
          const isOurs =
            Array.from(types).includes(KB_DRAG_TYPE) ||
            Array.from(types).includes('text/plain')
          if (!isOurs) return
          // 必须 preventDefault，否则浏览器不认这个落点（drop 不会触发）
          ev.preventDefault()
          try {
            ev.dataTransfer.dropEffect = 'copy'
          } catch {
            /* ignore */
          }
        }

        const onDrop = (ev) => {
          const payload = readDragPayload(ev)
          setDragHint(false)
          if (!payload) return
          // 落点必须在 composer 里（拖到别处不处理，让浏览器自己走默认）
          const target = ev.target
          const inComposer =
            target && typeof target.closest === 'function'
              ? target.closest(COMPOSER_SELECTOR)
              : null
          if (!inComposer) return
          ev.preventDefault()
          dropNoteToComposer(inComposer, payload)
        }

        const onDragEnd = () => setDragHint(false)

        document.addEventListener('dragover', onDragOver)
        document.addEventListener('drop', onDrop)
        document.addEventListener('dragend', onDragEnd)
        return () => {
          document.removeEventListener('dragover', onDragOver)
          document.removeEventListener('drop', onDrop)
          document.removeEventListener('dragend', onDragEnd)
        }
      }, [])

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

      // 正文区顶部信息栏：status / updated / tags
      const detailStatus = useMemo(() => {
        const s = detail?.frontmatter?.status
        return typeof s === 'string' && s.trim() ? s.trim() : ''
      }, [detail])

      const detailUpdated = useMemo(() => {
        const u = detail?.frontmatter?.updated
        if (typeof u === 'string' && u.trim()) return u.trim()
        if (typeof u === 'number') return String(u)
        return ''
      }, [detail])

      const detailTags = useMemo(() => {
        const t = detail?.frontmatter?.tags
        if (Array.isArray(t)) return t.filter((x) => typeof x === 'string' && x.trim())
        if (typeof t === 'string' && t.trim()) {
          // 兼容 "a, b" 或 "#a #b" 写法
          return t
            .split(/[,\s]+/)
            .map((x) => x.replace(/^#/, '').trim())
            .filter(Boolean)
        }
        return []
      }, [detail])

      const count = Array.isArray(notes) ? notes.length : 0

      /* ---------------- 标签页 ---------------- */
      // 点文件时加入；不重复；最多 5 个，超出替换最旧的
      const openTab = useCallback((note) => {
        setTabs((prev) => {
          if (prev.some((t) => t.path === note.path)) return prev
          const next = [...prev, { path: note.path, label: noteLabel(note) }]
          return next.length > MAX_TABS ? next.slice(next.length - MAX_TABS) : next
        })
      }, [])

      const closeTab = useCallback(
        (path) => {
          setTabs((prev) => {
            const idx = prev.findIndex((t) => t.path === path)
            if (idx === -1) return prev
            const next = prev.filter((t) => t.path !== path)
            // 关的是当前标签 → 切到相邻（优先右边，没有就左边）
            if (path === activePath) {
              const neighbor = next[idx] ?? next[idx - 1] ?? null
              if (neighbor) {
                setActivePath(neighbor.path)
                setDetail(null)
                setDetailError(null)
                setDetailLoading(true)
                getJson(`${API}/note?path=${encodeURIComponent(neighbor.path)}`)
                  .then((data) => setDetail(data))
                  .catch((error) => setDetailError(String(error?.message ?? error)))
                  .finally(() => setDetailLoading(false))
              } else {
                setActivePath(null)
                setDetail(null)
                setDetailError(null)
              }
            }
            return next
          })
        },
        [activePath],
      )

      /* ---------------- 文件树 ---------------- */
      const tree = useMemo(() => buildTree(visible), [visible])

      const toggleDir = useCallback((dirPath) => {
        setCollapsed((prev) => {
          const next = { ...prev }
          if (next[dirPath]) delete next[dirPath]
          else next[dirPath] = true
          // 持久化（忽略失败：无痕模式可能禁 localStorage）
          try {
            localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next))
          } catch {
            /* ignore */
          }
          return next
        })
      }, [])

      /* ---------------- 拖动分隔条 ---------------- */
      const startResize = useCallback((event) => {
        event.preventDefault()
        const startX = event.clientX
        const startW = sideWidth
        // 用分隔条的父容器量总宽（.kb-body），不依赖 ref
        const bodyEl = event?.currentTarget?.parentElement ?? null
        const total = bodyEl ? bodyEl.getBoundingClientRect().width : 900
        setResizing(true)
        document.body.classList.add('kb-resizing')

        const onMove = (ev) => {
          // 上限 60% 面板宽，下限 140px
          const max = Math.max(MIN_SIDE, Math.floor(total * 0.6))
          const next = Math.min(max, Math.max(MIN_SIDE, startW + (ev.clientX - startX)))
          setSideWidth(next)
        }
        const onUp = () => {
          document.removeEventListener('mousemove', onMove)
          document.removeEventListener('mouseup', onUp)
          document.body.classList.remove('kb-resizing')
          setResizing(false)
          // 落盘：函数式读取最新值，避免闭包拿到旧 width
          setSideWidth((w) => {
            try {
              localStorage.setItem(WIDTH_KEY, String(w))
            } catch {
              /* ignore */
            }
            return w
          })
        }
        document.addEventListener('mousemove', onMove)
        document.addEventListener('mouseup', onUp)
      }, [sideWidth])

      /* ---------------- 打开笔记 ---------------- */
      const openNote = useCallback(
        (note) => {
          setActivePath(note.path)
          setDetail(null)
          setDetailError(null)
          setDetailLoading(true)
          openTab(note)
          getJson(`${API}/note?path=${encodeURIComponent(note.path)}`)
            .then((data) => setDetail(data))
            .catch((error) => setDetailError(String(error?.message ?? error)))
            .finally(() => setDetailLoading(false))
        },
        [openTab],
      )

      /* ---------------- 树渲染 ---------------- */
      const renderNode = (item, depth) => {
        const pad = { paddingLeft: 6 + depth * 13 }

        if (item.kind === 'dir') {
          const dir = item.node
          const isOpen = !collapsed[dir.path]
          return h(
            'div',
            { key: `d:${dir.path}` },
            h(
              'button',
              {
                type: 'button',
                className: 'kb-node',
                style: pad,
                onClick: () => toggleDir(dir.path),
                'aria-expanded': isOpen,
                title: dir.path,
              },
              h('span', { className: 'kb-caret' }, h(CaretIcon, { open: isOpen })),
              h('span', { className: 'kb-ico' }, h(FolderIcon, null)),
              h('span', { className: 'kb-node-label' }, dir.name),
              h('span', { className: 'kb-node-n' }, `(${countFiles(dir)})`),
            ),
            isOpen
              ? childrenOf(dir).map((child) => renderNode(child, depth + 1))
              : null,
          )
        }

        const file = item.node
        const isOn = file.path === activePath
        return h(
          'button',
          {
            key: `f:${file.path}`,
            type: 'button',
            className: `kb-node${isOn ? ' kb-node-on' : ''}`,
            style: pad,
            onClick: () => openNote(file.note),
            title: file.path,
            // 可拖到输入栏引用（DSH 用 @path 语法）
            draggable: true,
            onDragStart: (ev) => {
              const payload = dragPayloadOf(file, scanCfg?.vaultPath)
              try {
                ev.dataTransfer.effectAllowed = 'copy'
                ev.dataTransfer.setData('text/plain', payload.text)
                // 自定义类型：拖拽落点是我们自己的输入栏时优先读这个
                ev.dataTransfer.setData(KB_DRAG_TYPE, JSON.stringify(payload))
              } catch {
                /* 老浏览器忽略 */
              }
              setDragHint(true)
            },
            onDragEnd: () => setDragHint(false),
          },
          h('span', { className: 'kb-caret-spacer' }),
          h('span', { className: 'kb-ico' }, h(DocIcon, null)),
          h('span', { className: 'kb-node-label' }, file.label),
          isBodyHit(file.note)
            ? h('span', { className: 'kb-node-hit', title: '关键词只在正文里出现' }, '正文')
            : null,
        )
      }

      const treeNodes = childrenOf(tree).map((child) => renderNode(child, 0))

      return h(
        'div',
        { className: 'kb-root' },
        h('style', null, CSS),

        // ---- 标签页栏 ----
        tabs.length > 0
          ? h(
              'div',
              { className: 'kb-tabs' },
              tabs.map((tab) =>
                h(
                  'div',
                  {
                    key: tab.path,
                    className: `kb-tab${tab.path === activePath ? ' kb-tab-on' : ''}`,
                    onClick: () => {
                      if (tab.path === activePath) return
                      setActivePath(tab.path)
                      setDetail(null)
                      setDetailError(null)
                      setDetailLoading(true)
                      getJson(`${API}/note?path=${encodeURIComponent(tab.path)}`)
                        .then((data) => setDetail(data))
                        .catch((error) => setDetailError(String(error?.message ?? error)))
                        .finally(() => setDetailLoading(false))
                    },
                    role: 'button',
                    tabIndex: 0,
                    title: tab.path,
                  },
                  h('span', { className: 'kb-tab-label' }, tab.label),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'kb-tab-close',
                      onClick: (event) => {
                        event.stopPropagation()
                        closeTab(tab.path)
                      },
                      title: '关闭',
                      'aria-label': `关闭 ${tab.label}`,
                    },
                    '×',
                  ),
                ),
              ),
            )
          : null,

        // ---- 主体 ----
        h(
          'div',
          { className: 'kb-body' },

          // 左栏
          h(
            'div',
            { className: 'kb-side', style: { width: sideWidth } },
            h(
              'div',
              { className: 'kb-side-head' },
              h('h3', { className: 'kb-side-title' }, LABEL),
              h('span', { className: 'kb-side-count' }, `${count}`),
              h('span', { className: 'kb-spacer' }),
              h(
                'button',
                {
                  type: 'button',
                  className:
                    'kb-scan' +
                    (scanState === 'fail' ? ' kb-scan-fail' : '') +
                    (scanState === 'done' ? ' kb-scan-done' : ''),
                  onClick: onScanClick,
                  title: '扫描工作区（把提示词填进输入框，不自动发送）',
                  'aria-label': '扫描工作区',
                },
                h(ScanIcon, null),
                h(
                  'span',
                  { className: 'kb-scan-label' },
                  scanState === 'done' ? '已填入' : scanState === 'fail' ? '未找到输入框' : '扫描',
                ),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className:
                    'kb-sync' +
                    (syncState === 'done' ? ' kb-sync-done' : '') +
                    (syncState === 'fail' ? ' kb-sync-fail' : '') +
                    (syncState === 'idle' && syncStatus && !syncStatus.clean ? ' kb-sync-dirty' : ''),
                  onClick: onSyncClick,
                  disabled: syncState === 'pushing' || syncState === 'loading',
                  title: '同步到 GitHub（先预览，再确认推送）',
                  'aria-label': '同步到 GitHub',
                },
                h(SyncIcon, null),
                h(
                  'span',
                  { className: 'kb-sync-label' },
                  syncState === 'pushing'
                    ? '同步中…'
                    : syncState === 'loading'
                      ? '读取…'
                      : syncState === 'done'
                        ? '已同步'
                        : syncState === 'fail'
                          ? '失败'
                          : '同步',
                ),
              ),
            ),
            syncState === 'preview' || syncState === 'pushing' || syncState === 'fail'
              ? h(
                  'div',
                  { className: 'kb-sync-pop' },
                  h(
                    'div',
                    { className: 'kb-sync-pop-head' },
                    syncStatus && syncStatus.changes.length > 0
                      ? `待提交 ${syncStatus.changes.length} 个文件`
                      : '无改动',
                  ),
                  syncStatus && syncStatus.changes.length > 0
                    ? syncStatus.changes
                        .slice(0, 12)
                        .map((c) =>
                          h(
                            'div',
                            { className: `kb-sync-file kb-sync-file-${c.code}`, key: c.path },
                            h('span', { className: 'kb-sync-file-code' }, c.code),
                            h('span', { className: 'kb-sync-file-path' }, c.path),
                          ),
                        )
                    : null,
                  syncStatus && syncStatus.changes.length > 12
                    ? h('div', { className: 'kb-sync-file' }, `…还有 ${syncStatus.changes.length - 12} 个`)
                    : null,
                  syncStatus
                    ? h(
                        'div',
                        { className: 'kb-sync-meta' },
                        `远程状态：落后 ${syncStatus.behind} / 领先 ${syncStatus.ahead} 个提交`,
                      )
                    : null,
                  syncError ? h('div', { className: 'kb-sync-err' }, syncError) : null,
                  h(
                    'div',
                    { className: 'kb-sync-acts' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'kb-sync-btn',
                        onClick: onSyncCancel,
                        disabled: syncState === 'pushing',
                      },
                      '取消',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'kb-sync-btn kb-sync-btn-primary',
                        onClick: onSyncConfirm,
                        disabled: syncState === 'pushing' || (syncStatus && syncStatus.clean),
                      },
                      syncState === 'pushing' ? '推送中…' : '确认推送',
                    ),
                  ),
                )
              : null,
            h(
              'div',
              { className: 'kb-tree' },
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
                      : treeNodes,
            ),
            // 左栏底部：搜索
            h(
              'div',
              { className: 'kb-side-foot' },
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
                    'div',
                    { className: 'kb-search-hint' },
                    bodyHitLoading ? '…' : `${visible.length} / ${total}`,
                  )
                : null,
              // 拖拽时提示可以落到输入框引用
              dragHint
                ? h('div', { className: 'kb-drag-hint' }, '拖到输入框可引用')
                : null,
            ),
          ),

          // 分隔条
          h('div', {
            className: `kb-split${resizing ? ' kb-split-on' : ''}`,
            onMouseDown: startResize,
            role: 'separator',
            'aria-orientation': 'vertical',
            'aria-label': '调整文件树宽度',
            title: '拖动调整宽度',
          }),

          // 右栏：正文
          h(
            'div',
            { className: 'kb-main' },
            activePath
              ? h(
                  'div',
                  { className: 'kb-main-head' },
                  h('h2', { className: 'kb-main-title' }, detailTitle),
                  h(
                    'div',
                    { className: 'kb-main-meta' },
                    detailStatus
                      ? h('span', { className: 'kb-main-status' }, detailStatus)
                      : null,
                    detailUpdated
                      ? h('span', { className: 'kb-main-date' }, detailUpdated)
                      : null,
                    detailTags.length > 0
                      ? h(
                          'div',
                          { className: 'kb-main-tags' },
                          detailTags.map((tag) =>
                            h('span', { key: tag, className: 'kb-tag' }, tag),
                          ),
                        )
                      : null,
                  ),
                )
              : null,
            h(
              'div',
              // key 让切换笔记时正文重挂，滚动位置回到顶部
              { className: 'kb-main-body', key: activePath ?? '__empty__' },
              activePath
                ? detailLoading
                  ? h('div', { className: 'kb-note' }, '载入中…')
                  : detailError
                    ? h('div', { className: 'kb-note kb-err' }, `读取失败：${detailError}`)
                    : bodyNodes && bodyNodes.length > 0
                      ? h('div', { className: 'kb-md' }, ...bodyNodes)
                      : h('div', { className: 'kb-note' }, '（这篇没有正文）')
                : h(
                    'div',
                    { className: 'kb-placeholder' },
                    h(DocIcon, null),
                    h('span', null, '从左侧选择一篇笔记'),
                  ),
            ),
          ),
        ),
      )
    }

    /* ---------------------------------------------------------------- */
    /* 「开始」页卡片                                                     */

    /**
     * 在右侧栏「开始」页（guide tab）加一张知识库卡片。
     *
     * 机制（从 app.asar 的 dsh-client-ui-sidebar-right 里挖出来的）：
     * - 「开始」页的卡片列表 = 所有 tab type 的 `guide` 字段拍平后按 order 排序
     *   （`guideEntries = cached.flatMap(d => d.guide.map(e => ({...e, kind: d.kind})))`）
     * - 点卡片固定走 `tab.actions.openTab(entry.kind, { replaceTab: true })`，
     *   所以**必须注册一个 kind**，否则点了没反应
     * - 注册表是 `ctx.sidebarRightTabs.register(definition)`
     *
     * 我们让这个 kind 一打开就切回知识库主面板：卡片是入口，不是另一个视图。
     * 切不过去（比如 layout 服务缺失）就让 tab 显示一句提示，不留白屏。
     *
     * @returns 卸载函数（可能为空）
     */
    function registerGuideCard(ctx, layoutApi) {
      let disposed = false
      const cleanups = []
      try {
        const tabs = ctx.sidebarRightTabs ?? ctx.get?.('sidebarRightTabs')
        // 排查用：注册表拿不到时在控制台留一行，方便定位
        if (!tabs?.register) {
          try {
            console.warn(
              '[obsidian] sidebarRightTabs 不可用，跳过「开始」页卡片。',
              'ctx.sidebarRightTabs =', ctx.sidebarRightTabs,
              'ctx.get =', typeof ctx.get,
            )
          } catch {
            /* ignore */
          }
          return () => {}
        }

        const TYPE_ID = `${PANEL}-guide`

        /**
         * 右侧栏 tab 主体：知识库文件树。
         *
         * 照 dsh-client-ui-sidebar-files 的做法：自己取数据、自己渲染树，
         * 不跳转到主面板 —— 用户要的是「在这里就能翻」。
         *
         * 数据来自插件的 /api/obsidian/list（和主面板同一个接口），
         * 所以两边看到的内容永远一致。
         */
        const KBCardPane = () => {
          const [rows, setRows] = useState(null)
          const [vaultPath, setVaultPath] = useState('')
          const [error, setError] = useState(null)
          const [collapsed, setCollapsed] = useState({})
          const [filter, setFilter] = useState('')
          const [activePath, setActivePath] = useState('')

          // 拉列表（/list 直接返回数组，不是 {notes}）
          useEffect(() => {
            let alive = true
            getJson(`${API}/list`)
              .then((data) => {
                if (!alive) return
                setRows(Array.isArray(data) ? data : [])
              })
              .catch((err) => {
                if (alive) setError(String(err?.message ?? err))
              })
            // vaultPath 单独取：拖拽生成引用要用绝对路径
            getJson(`${API}/config`)
              .then((cfg) => {
                if (alive) setVaultPath(String(cfg?.vaultPath ?? ''))
              })
              .catch(() => {
                /* 拿不到就退化成相对引用 */
              })
            return () => {
              alive = false
            }
          }, [])

          const tree = useMemo(() => {
            if (!Array.isArray(rows)) return null
            const terms = splitTerms(filter)
            const visible =
              terms.length === 0 ? rows : rows.filter((n) => matchLocal(n, terms))
            return buildTree(visible)
          }, [rows, filter])

          const toggleDir = useCallback((path) => {
            setCollapsed((prev) => ({ ...prev, [path]: !prev[path] }))
          }, [])

          // 空态/加载态：包在 kb-side-pane 里，靠 flex:1 撑满整列再居中，
          // 否则 height:100% 在 auto 高度的父级里不生效，文字还是贴在左上。
          const centered = (text) =>
            h(
              'div',
              { className: 'kb-side-pane' },
              h('style', null, CSS),
              h('div', { className: 'kb-side-msg' }, text),
            )

          if (error) return centered(`读不到笔记：${error}`)
          if (!tree) return centered('正在读取…')

          const renderNode = (item, depth) => {
            const pad = { paddingLeft: 6 + depth * 13 }

            if (item.kind === 'dir') {
              const dir = item.node
              const isOpen = !collapsed[dir.path]
              return h(
                'div',
                { key: `d:${dir.path}` },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'kb-node',
                    style: pad,
                    onClick: () => toggleDir(dir.path),
                    'aria-expanded': isOpen,
                    title: dir.path,
                  },
                  h('span', { className: 'kb-caret' }, h(CaretIcon, { open: isOpen })),
                  h('span', { className: 'kb-ico' }, h(FolderIcon, null)),
                  h('span', { className: 'kb-node-label' }, dir.name),
                  h('span', { className: 'kb-node-n' }, `(${countFiles(dir)})`),
                ),
                isOpen ? childrenOf(dir).map((c) => renderNode(c, depth + 1)) : null,
              )
            }

            const file = item.node
            const isOn = file.path === activePath
            return h(
              'button',
              {
                key: `f:${file.path}`,
                type: 'button',
                className: `kb-node${isOn ? ' kb-node-on' : ''}`,
                style: pad,
                onClick: () => setActivePath(file.path),
                title: file.path,
                draggable: true,
                onDragStart: (ev) => {
                  const payload = dragPayloadOf(file, vaultPath)
                  try {
                    ev.dataTransfer.effectAllowed = 'copy'
                    ev.dataTransfer.setData('text/plain', payload.text)
                    ev.dataTransfer.setData(KB_DRAG_TYPE, JSON.stringify(payload))
                  } catch {
                    /* ignore */
                  }
                },
              },
              h('span', { className: 'kb-caret-spacer' }),
              h('span', { className: 'kb-ico' }, h(DocIcon, null)),
              h('span', { className: 'kb-node-label' }, file.label),
            )
          }

          return h(
            'div',
            { className: 'kb-side-pane' },
            h('style', null, CSS),
            h('div', { className: 'kb-side-search' }, [
              h('input', {
                key: 'q',
                className: 'kb-search-input',
                type: 'search',
                value: filter,
                placeholder: '按文件名搜索…',
                'aria-label': '搜索笔记',
                onChange: (e) => setFilter(e.target.value),
              }),
            ]),
            h(
              'div',
              { className: 'kb-side-tree' },
              childrenOf(tree).map((c) => renderNode(c, 0)),
            ),
          )
        }

        // 1) 注册 tab type：提供 guide 卡片 + 声明 kind
        const disposeType = tabs.register({
          id: TYPE_ID,
          kind: TYPE_ID,
          multiple: false,
          title: () => LABEL,
          guide: [
            {
              id: 'open',
              order: 15,
              title: () => LABEL,
              description: () => '搜索笔记、扫描工作区、同步到 GitHub',
              icon: GuideCardIcon,
            },
          ],
        })
        cleanups.push(disposeType)
        try {
          console.log(`[obsidian] 已注册「开始」页卡片 kind=${TYPE_ID}`)
        } catch {
          /* ignore */
        }

        // 2) 注册 tab 内容（key 必须等于 tab type 的 id）
        // 2) 注册 tab 内容。
        // 插槽名是 sidebar.right.pane.tab（不是 sidebar.right.tab.entry —— 那是
        // 「开始」页卡片本体的替换位）。key 必须等于 tab type 的 id，
        // 因为 TabSlot 用 renderSlot(seat, {}, { entryKey: definition.id }) 派发。
        // 缺这一步 tab 会显示「这类内容还没有可用的查看方式」。
        if (ctx.slots?.inject) {
          cleanups.push(
            ctx.slots.inject('sidebar.right.pane.tab', () =>
              ctx.slots.register(
                { name: 'sidebar.right.pane.tab', key: TYPE_ID },
                KBCardPane,
              ),
            ),
          )
          // 标题位也注册一份，否则 tab 名靠打开时捕获的值，改语言后不更新
          cleanups.push(
            ctx.slots.inject('sidebar.right.pane.tab.title', () =>
              ctx.slots.register(
                { name: 'sidebar.right.pane.tab.title', key: TYPE_ID },
                () => h('span', null, LABEL),
              ),
            ),
          )
        }

        return () => {
          if (disposed) return
          disposed = true
          for (const fn of cleanups) {
            try {
              fn?.()
            } catch {
              /* ignore */
            }
          }
        }
      } catch {
        // 注册表不存在 / 字段不匹配：静默跳过，不影响其余功能
        return () => {}
      }
    }

    /* ---------------------------------------------------------------- */
    /* 注册                                                              */

    return {
      // sidebarRightTabs：右侧栏 tab 注册表，用来在「开始」页加卡片。
      // 必须在这里声明，否则 ctx.sidebarRightTabs 取不到（服务通过
      // ctx.reflect.provide 暴露，未经 inject 的属性访问拿不到）。
      inject: ['slots', 'layout', 'sidebarRightTabs'],
      apply(ctx) {
        // layout 服务：selectPanel(null) 切回对话视图。
        // 面板占着 main 插槽时 conversation 是卸载状态，composer 根本不在 DOM 里，
        // 所以填字之前必须先切回去。
        let layoutApi = null
        try {
          layoutApi = ctx.layout ?? null
        } catch {
          layoutApi = null
        }
        const showConversation = () => {
          try {
            layoutApi?.selectPanel?.(null)
            return true
          } catch {
            return false
          }
        }

        const disposers = [
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              { name: 'sidebar.panellist', id: PANEL, order: 10, label: () => LABEL },
              PanelIcon,
            ),
          ),
          ctx.slots.inject('main', () =>
            ctx.slots.register({ name: 'main', key: PANEL }, (props) =>
              h(KBView, { ...props, showConversation }),
            ),
          ),
          // 「开始」页（右侧栏 guide tab）加一张知识库卡片。
          // 卡片来自 tab type 的 guide 字段：点它走 openTab(kind)，
          // 所以必须注册一个 kind 才能真正响应点击。
          // 我们让这个 kind 的 tab 一打开就切到知识库主面板——
          // 卡片是入口，不是另一个视图。
          registerGuideCard(ctx, layoutApi),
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
