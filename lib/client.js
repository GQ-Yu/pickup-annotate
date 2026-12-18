window.__ModuleLoader__.load({
  id: `pickup-annotate`,
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: `Module` })
    let react = require("react")
    let reactDom = null
    try { reactDom = require("react-dom") } catch (e) { reactDom = null }

    const name = `pickup-annotate`
    const inject = [`slots`]
    const DEBUG = false
    const HL_NAME = `pa-mark`
    postDebug(`boot`, { ver: `1.3.6` })

    // ---------- 状态仓库 ----------
    const store = { drafts: {}, items: {}, expanded: {} }
    const listeners = new Set()
    let version = 0
    const getVersion = () => version
    const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }
    const notify = () => { for (const l of listeners) l() }
    const setDraft = (sid, d) => { store.drafts[sid] = d; version++; notify() }
    const clearDraft = (sid) => { delete store.drafts[sid]; version++; notify() }
    const setItems = (sid, items) => { store.items[sid] = items; version++; notify() }
    const isExpanded = (sid, id) => {
      const s = store.expanded[sid]
      return !!(s && s.has(id))
    }
    const expandOne = (sid, id) => {
      if (!store.expanded[sid]) store.expanded[sid] = new Set()
      if (!store.expanded[sid].has(id)) { store.expanded[sid].add(id); version++; notify() }
    }
    const collapseOne = (sid, id) => {
      const s = store.expanded[sid]
      if (s && s.has(id)) { s.delete(id); version++; notify() }
    }
    const toggleOne = (sid, id) => {
      if (isExpanded(sid, id)) collapseOne(sid, id)
      else expandOne(sid, id)
    }

    async function api(action, sessionId, annotation) {
      const r = await fetch(`/api/pickup-annotate`, {
        method: `POST`,
        headers: { 'Content-Type': `application/json` },
        body: JSON.stringify({ action, sessionId, annotation }),
      })
      return r.json()
    }

    function postDebug(where, payload) {
      if (!DEBUG) return
      try {
        fetch(`/api/pickup-annotate`, {
          method: `POST`,
          headers: { 'Content-Type': `application/json` },
          body: JSON.stringify({
            action: `add`, sessionId: `_debug`,
            annotation: { seq: 0, text: where, occurrence: 0, note: JSON.stringify(payload), kind: `once` },
          }),
        }).catch(() => {})
      } catch { /* ignore */ }
    }

    if (DEBUG) {
      try {
        window.addEventListener(`error`, (e) => {
          postDebug(`window-error`, { msg: String(e && e.message), file: e && e.filename, line: e && e.lineno })
        })
        window.addEventListener(`unhandledrejection`, (e) => {
          const r = e && e.reason
          postDebug(`unhandled-rejection`, { msg: String((r && r.message) || r) })
        })
      } catch { /* ignore */ }
    }

    function useStore() {
      return react.useSyncExternalStore(subscribe, getVersion, getVersion)
    }

    function groupKeyOf(nodeKey) {
      return String(nodeKey || ``).replace(/:\d+$/, ``)
    }

    // ---------- DOM 定位 ----------
    function nodeElement(nodeKey) {
      if (!nodeKey) return null
      try {
        const all = document.querySelectorAll(`[data-chat-node-key="${CSS.escape(nodeKey)}"]`)
        for (const el of all) {
          if (!el.isConnected) continue
          const r = el.getBoundingClientRect()
          if (r.width > 0 && r.height > 0) return el
        }
        return all.length ? all[0] : null
      } catch { return null }
    }

    function flowInfo(el) {
      let cur = el
      let turn = null
      while (cur && cur !== document.body) {
        const elm = cur.nodeType === 3 ? cur.parentElement : cur
        if (!elm) break
        if (turn === null && elm.hasAttribute && elm.hasAttribute(`data-chat-turn`)) {
          turn = elm.getAttribute(`data-chat-turn`)
        }
        if (elm.hasAttribute && elm.hasAttribute(`data-chat-node-key`)) {
          const nodeKey = elm.getAttribute(`data-chat-node-key`)
          const blockHead = (elm.textContent || ``).replace(/\s+/g, ` `).trim().slice(0, 24)
          return { nodeKey, el: elm, turn, blockHead }
        }
        cur = elm.parentElement
      }
      return null
    }

    // 与 findRange 同口径：把 host 里的文本节点按顺序拼起来，再从选区端点切出文本。
    // 不能用 sel.toString()：跨块（列表项/段落）选区在它那里带 \n，文本节点拼接没有，
    // 于是保存后（或插入草稿框时）findRange 永远搜不到 → 点「标注」看起来没反应。
    function rangeAnchorText(range, host) {
      const nodes = []
      collectTextNodes(host, nodes)
      let startIdx = -1
      let endIdx = -1
      for (let i = 0; i < nodes.length; i++) {
        if (nodes[i] === range.startContainer) startIdx = i
        if (nodes[i] === range.endContainer) endIdx = i
      }
      if (startIdx < 0 || endIdx < startIdx) return null
      let text = ``
      for (let i = startIdx; i <= endIdx; i++) {
        const n = nodes[i]
        const s = i === startIdx ? range.startOffset : 0
        const e = i === endIdx ? range.endOffset : n.data.length
        text += n.data.slice(s, e)
      }
      let prefix = ``
      for (let i = 0; i < startIdx; i++) prefix += nodes[i].data
      prefix += nodes[startIdx].data.slice(0, range.startOffset)
      return { text, occurrence: text ? prefix.split(text).length - 1 : 0 }
    }

    function selectionAnchor() {
      const sel = window.getSelection && window.getSelection()
      if (!sel || sel.rangeCount === 0) return null
      const range = sel.getRangeAt(0)
      const info = flowInfo(range.commonAncestorContainer)
      if (!info || !info.nodeKey) return null
      const anchorText = rangeAnchorText(range, info.el)
      const text = anchorText ? anchorText.text : sel.toString()
      if (!text || !text.trim()) return null
      let occurrence = anchorText ? anchorText.occurrence : 0
      if (!anchorText) {
        const pre = range.cloneRange()
        pre.selectNodeContents(info.el)
        try { pre.setEnd(range.startContainer, range.startOffset) } catch { return null }
        occurrence = pre.toString().split(text).length - 1
      }
      return {
        nodeKey: info.nodeKey,
        el: info.el,
        turn: info.turn,
        blockHead: info.blockHead,
        text,
        occurrence,
      }
    }

    // ---------- 高亮 + 注N（注N 即胶囊，点击展开/收起） ----------
    const markerState = new Map() // id -> { el, num }

    function ensureStyle() {
      if (document.getElementById(`pa-annotation-style`)) return
      const s = document.createElement(`style`)
      s.id = `pa-annotation-style`
      s.textContent = `::highlight(${HL_NAME}){background-color:#f0e2b0;}`
      document.head.appendChild(s)
    }

    function collectTextNodes(root, out) {
      if (!root) return
      const stack = [root]
      while (stack.length) {
        const cur = stack.pop()
        if (cur.nodeType === 3) {
          const par = cur.parentElement
          if (par && par.hasAttribute && (
            par.hasAttribute(`data-pa-id`) ||
            par.hasAttribute(`data-pa-card`) ||
            par.hasAttribute(`data-pa-draft-host`)
          )) continue
          out.push(cur)
          continue
        }
        // 跳过我们自己插入的卡片/草稿容器（指纹与文本搜索都不能算上它们）
        if (cur.nodeType === 1 && cur.hasAttribute && (
          cur.hasAttribute(`data-pa-card`) || cur.hasAttribute(`data-pa-draft-host`)
        )) continue
        if (cur.shadowRoot) stack.push(cur.shadowRoot)
        if (cur.querySelectorAll) {
          for (const el of cur.querySelectorAll(`iframe`)) {
            try { const d = el.contentDocument; if (d && d.body) stack.push(d.body) } catch { /* cross-origin */ }
          }
        }
        const kids = cur.childNodes
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
      }
    }

    function findRange(wrap, text, occurrence) {
      if (!text || !wrap) return null
      const nodes = []
      collectTextNodes(wrap, nodes)
      let joined = ``
      const map = []
      for (const n of nodes) { map.push({ node: n, start: joined.length }); joined += n.data }
      let from = 0
      let seen = 0
      while (true) {
        const idx = joined.indexOf(text, from)
        if (idx < 0) return null
        if (seen === occurrence) {
          const end = idx + text.length
          let s = map[0]
          let e = map[0]
          for (const m of map) {
            if (m.start <= idx) s = m
            if (m.start < end) e = m
          }
          const r = document.createRange()
          r.setStart(s.node, idx - s.start)
          r.setEnd(e.node, end - e.start)
          return r
        }
        seen++
        from = idx + Math.max(1, text.length)
      }
    }

    function locateRange(a) {
      const host = nodeElement(a.nodeKey)
      if (host) {
        const r = findRange(host, a.text, a.occurrence)
        const headOk = !a.blockHead || blockHeadOf(host) === a.blockHead
        const turnOk = a.turn == null || (host.getAttribute && String(host.getAttribute(`data-chat-turn`) || ``) === String(a.turn))
        if (r && headOk && turnOk) return r
      }
      // 兜底：按指纹（turn + 块头）挑最匹配的元素，不再盲目用序号
      const all = document.querySelectorAll(`[data-chat-node-key]`)
      let best = null
      let bestScore = 0
      for (const el of all) {
        const nodes = []
        collectTextNodes(el, nodes)
        let contains = false
        for (const n of nodes) {
          if (n.data.includes(a.text)) { contains = true; break }
        }
        if (!contains) continue
        let score = 1
        if (a.blockHead && blockHeadOf(el) === a.blockHead) score += 8
        if (a.turn != null && el.getAttribute && String(el.getAttribute(`data-chat-turn`) || ``) === String(a.turn)) score += 4
        if (score > bestScore) { bestScore = score; best = el }
      }
      if (best && bestScore >= 5) return findRange(best, a.text, a.occurrence)
      return null
    }

    function blockHeadOf(el) {
      const nodes = []
      collectTextNodes(el, nodes)
      return nodes.map((n) => n.data).join(``).replace(/\s+/g, ` `).trim().slice(0, 24)
    }

    function ensureMarker(range, num, id, sid) {
      const prev = markerState.get(id)
      if (prev && prev.el && prev.el.isConnected) {
        if (prev.num !== num) { prev.el.textContent = `注${num}`; prev.num = num }
        return prev.el
      }
      const parent = range.endContainer.parentNode
      if (!parent) return null
      const sup = document.createElement(`sup`)
      sup.setAttribute(`data-pa-id`, id)
      sup.textContent = `注${num}`
      sup.style.cssText = `font-size:0.7em;font-weight:600;color:#7a5b1e;background:#f1e7c8;border:1px solid #e2d5ae;border-radius:5px;padding:0 5px;margin-left:3px;cursor:pointer;vertical-align:super;`
      sup.title = `点击展开/收起这条标注`
      sup.addEventListener(`click`, (ev) => {
        ev.stopPropagation()
        ev.preventDefault()
        const clicked = sup.getAttribute(`data-pa-id`)
        postDebug(`sup-click`, { label: sup.textContent, id: clicked })
        toggleOne(sid, clicked)
      })
      const end = range.cloneRange()
      end.collapse(false)
      try { end.insertNode(sup) } catch { return null }
      markerState.set(id, { el: sup, num })
      return sup
    }

    function applyDecorations(sid, items) {
      if (typeof CSS === `undefined` || !CSS.highlights) return
      ensureStyle()
      const list = items || []
      const groups = new Map()
      for (const a of list) {
        const g = groupKeyOf(a.nodeKey)
        if (!groups.has(g)) groups.set(g, [])
        groups.get(g).push(a)
      }
      const numbering = new Map()
      const wanted = new Set()
      const allRanges = []
      for (const [, arr] of groups) {
        const sorted = [...arr].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        sorted.forEach((a, i) => {
          const r = locateRange(a)
          if (!r) return
          numbering.set(a.id, i + 1)
          wanted.add(a.id)
          ensureMarker(r, i + 1, a.id, sid)
          const r2 = locateRange(a)
          if (r2) allRanges.push(r2)
        })
      }
      for (const [id, st] of Array.from(markerState.entries())) {
        if (!wanted.has(id) || !st.el || !st.el.isConnected) {
          try { if (st.el) st.el.remove() } catch { /* ignore */ }
          markerState.delete(id)
        }
      }
      CSS.highlights.delete(HL_NAME)
      if (allRanges.length) {
        try { CSS.highlights.set(HL_NAME, new Highlight(...allRanges)) } catch { /* ignore */ }
      }
      return numbering
    }

    // ---------- 选中浮条按钮 ----------
    function AnnotateButton(props) {
      const onClick = () => {
        let sel = null
        try { sel = window.getSelection ? window.getSelection() : null } catch { sel = null }
        let selText = ``
        try { selText = sel ? String(sel).slice(0, 40) : `` } catch { selText = `` }
        const a = selectionAnchor()
        postDebug(`annotate-click`, {
          sid: props.sessionId ? String(props.sessionId).slice(-10) : null,
          rangeCount: sel ? sel.rangeCount : -1,
          selText,
          anchor: a ? { nodeKey: a.nodeKey, turn: a.turn, blockHead: a.blockHead, occ: a.occurrence, len: a.text.length } : null,
        })
        if (!a) { if (props.dismiss) props.dismiss(); return }
        setDraft(props.sessionId, { nodeKey: a.nodeKey, el: a.el, turn: a.turn, blockHead: a.blockHead, text: a.text, occurrence: a.occurrence })
        postDebug(`draft-set`, { sid: props.sessionId ? String(props.sessionId).slice(-10) : null })
        if (props.clearSelection) props.clearSelection()
        if (props.dismiss) props.dismiss()
      }
      return react.createElement(`button`, {
        type: `button`,
        onClick,
        onPointerDown: (e) => e.preventDefault(),
        style: {
          color: `var(--dsw-alias-label-primary, inherit)`, font: `var(--dsw-font-xs-13, 13px sans-serif)`,
          whiteSpace: `nowrap`, cursor: `pointer`, background: `transparent`, border: `0`,
          borderLeft: `1px solid var(--dsw-alias-border-l3, #d9d2c2)`,
          borderRadius: 0, padding: `5px 10px`, marginLeft: 2,
        },
      }, `标注`)
    }

    // ---------- 单条标注卡片（内联在注N 标记之后） ----------
    function AnnotateCard(props) {
      const { sid, a, num } = props
      const [editing, setEditing] = react.useState(false)
      const [value, setValue] = react.useState(a.note || ``)
      const focusOnce = react.useRef(false)

      const noteArea = editing
        ? react.createElement(`div`, { style: { marginTop: 4 } },
            react.createElement(`textarea`, {
              rows: 2, defaultValue: a.note || ``,
              onChange: (e) => setValue(e.target.value),
              ref: (el) => {
                if (el && !focusOnce.current) {
                  focusOnce.current = true
                  requestAnimationFrame(() => {
                    try {
                      el.focus()
                      const len = el.value.length
                      el.setSelectionRange(len, len)
                    } catch { /* ignore */ }
                  })
                }
              },
              style: { width: `100%`, boxSizing: `border-box`, resize: `vertical`, fontSize: 13 },
            }),
            react.createElement(`div`, { style: { marginTop: 4, display: `flex`, gap: 8 } },
              react.createElement(`button`, { type: `button`, style: btnStyle(true), onClick: async () => {
                try {
                  const note = (value || ``).trim()
                  if (!note) return
                  const r = await api(`update`, sid, { id: a.id, note })
                  if (r && r.ok) {
                    setEditing(false)
                    const l = await api(`list`, sid)
                    if (l && l.ok) setItems(sid, l.items)
                  }
                } catch { /* ignore */ }
              } }, `保存`),
              react.createElement(`button`, { type: `button`, style: btnStyle(false), onClick: () => setEditing(false) }, `取消`),
            ),
          )
        : react.createElement(`div`, {
            style: { marginTop: 4, whiteSpace: `pre-wrap`, cursor: `text` },
            title: `点击修改标注内容`,
            onClick: () => { focusOnce.current = false; setValue(a.note || ``); setEditing(true) },
          }, a.note)

      return react.createElement(`div`, {},
        react.createElement(`div`, { style: { display: `flex`, alignItems: `baseline`, gap: 6 } },
          react.createElement(`b`, { style: { color: `#7a5b1e`, fontSize: 12 } }, `注${num}`),
          react.createElement(`span`, { style: { color: `#8a7a52`, fontSize: 12, fontStyle: `italic` } }, `“` + (a.text || ``).replace(/\s+/g, ` `).slice(0, 60) + ((a.text || ``).length > 60 ? `…` : ``) + `”`),
          a.kind === `persistent` ? react.createElement(`span`, { style: { color: `#b3541e`, fontSize: 11 } }, `长期`) : null,
          react.createElement(`span`, { style: { marginLeft: `auto`, display: `inline-flex`, gap: 6, alignItems: `center` } },
            react.createElement(`button`, { type: `button`, style: miniBtn(), onClick: async () => {
              try {
                const r = await api(`remove`, sid, { id: a.id })
                if (r && r.ok) { const l = await api(`list`, sid); if (l && l.ok) setItems(sid, l.items) }
              } catch { /* ignore */ }
            } }, `删除`),
            react.createElement(`button`, { type: `button`, style: miniBtn(), onClick: async () => {
              try {
                const r = await api(`update`, sid, { id: a.id, kind: a.kind === `persistent` ? `once` : `persistent` })
                if (r && r.ok) { const l = await api(`list`, sid); if (l && l.ok) setItems(sid, l.items) }
              } catch { /* ignore */ }
            } }, a.kind === `persistent` ? `改为一次性` : `设为长期`),
            react.createElement(`button`, { type: `button`, style: miniBtn(), onClick: () => collapseOne(sid, a.id) }, `收起 ▾`),
          ),
        ),
        noteArea,
      )
    }

    function draftBody(sid, draft) {
      const ta = react.createElement(`textarea`, {
        autoFocus: true, placeholder: `标注内容……`, rows: 2,
        defaultValue: draft.note || ``,
        onChange: (e) => { const d = store.drafts[sid]; if (d) { d.note = e.target.value } },
        style: { width: `100%`, boxSizing: `border-box`, resize: `vertical`, fontSize: 13 },
      })
      return react.createElement(`div`, {},
        react.createElement(`div`, { style: { color: `#8a7a52`, marginBottom: 4, fontSize: 12 } }, `标注这段文字（保存后高亮并注入下一轮）`),
        ta,
        react.createElement(`div`, { style: { marginTop: 6, display: `flex`, gap: 8 } },
          react.createElement(`button`, { type: `button`, style: btnStyle(true), onClick: async () => {
            try {
              const note = ((draft.note) || ``).trim()
              if (!note) return
              const r = await api(`add`, sid, { nodeKey: draft.nodeKey, text: draft.text, occurrence: draft.occurrence, turn: draft.turn, blockHead: draft.blockHead, note, kind: `once` })
              if (r && r.ok) {
                if (r.item && r.item.id) expandOne(sid, r.item.id)
                clearDraft(sid)
                const l = await api(`list`, sid)
                if (l && l.ok) setItems(sid, l.items)
              }
            } catch { /* ignore */ }
          } }, `保存`),
          react.createElement(`button`, { type: `button`, style: btnStyle(false), onClick: () => clearDraft(sid) }, `取消`),
        ),
      )
    }

    // ---------- 管理器 ----------
    const leaders = new Set()
    const cardHosts = new Map() // sessionId -> Map(annotation id -> 内联容器元素)
    const draftHosts = new Map() // sessionId -> 草稿内联容器元素
    let lastMgrSig = ``

    function AnnotationManager(props) {
      const sid = props.sessionId
      const state = useStore()
      const [, bump] = react.useReducer((x) => x + 1, 0)
      const isLeader = react.useRef(false)

      react.useLayoutEffect(() => {
        if (sid && !leaders.has(sid)) { leaders.add(sid); isLeader.current = true; bump() }
        return () => {
          if (isLeader.current && sid) {
            leaders.delete(sid)
            const myCards = cardHosts.get(sid)
            if (myCards) { for (const [, c] of myCards.entries()) { try { c.remove() } catch { /* ignore */ } } cardHosts.delete(sid) }
            const hh = draftHosts.get(sid)
            if (hh) { try { hh.remove() } catch { /* ignore */ } draftHosts.delete(sid) }
            postDebug(`leader-cleanup`, { sid: String(sid).slice(-8) })
          }
        }
      }, [sid])

      react.useEffect(() => {
        if (sid) {
          api(`list`, sid).then((r) => {
            postDebug(`list-ok`, { items: r && r.items ? r.items.length : null, ok: !!(r && r.ok), err: r && r.error })
            if (r && r.ok) setItems(sid, r.items)
          }).catch((e) => {
            postDebug(`list-fail`, { msg: String((e && e.message) || e) })
          })
        }
      }, [sid])

      const draft = store.drafts[sid] || null
      const items = store.items[sid] || []
      const mgrSig = `${String(sid || ``).slice(-10)}|L${isLeader.current ? 1 : 0}|I${items.length}|D${draft ? 1 : 0}|R${reactDom ? 1 : 0}`
      if (mgrSig !== lastMgrSig) {
        lastMgrSig = mgrSig
        postDebug(`mgr-render`, { sig: mgrSig })
      }

      const groups = new Map()
      for (const a of items) {
        const g = groupKeyOf(a.nodeKey)
        if (!groups.has(g)) groups.set(g, [])
        groups.get(g).push(a)
      }
      const numbering = new Map()
      for (const [, arr] of groups) {
        const sorted = [...arr].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        sorted.forEach((a, i) => numbering.set(a.id, i + 1))
      }
      const expandedIds = items.filter((a) => isExpanded(sid, a.id)).map((a) => a.id)

      function syncCardHosts() {
        let myCards = cardHosts.get(sid)
        if (!myCards) { myCards = new Map(); cardHosts.set(sid, myCards) }
        // 为展开的标注在注N 之后挂内联容器；收起的移除
        for (const [id, c] of Array.from(myCards.entries())) {
          if (!expandedIds.includes(id)) {
            try { c.remove() } catch { /* ignore */ }
            myCards.delete(id)
          }
        }
        for (const id of expandedIds) {
          const st = markerState.get(id)
          const sup = st && st.el && st.el.isConnected ? st.el : null
          if (!sup) continue
          let c = myCards.get(id)
          if (!c || !c.isConnected) {
            c = document.createElement(`div`)
            c.setAttribute(`data-pa-card`, id)
            c.style.cssText = `display:block;margin:6px 0 4px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-base,#ffffff);border:1px solid var(--dsw-alias-border-l3,#e4ddc8);font-size:13px;line-height:1.5;max-width:760px;`
            sup.insertAdjacentElement(`afterend`, c)
            myCards.set(id, c)
          } else if (c.previousElementSibling !== sup) {
            sup.insertAdjacentElement(`afterend`, c)
          }
        }
      }

      function syncDraftHost() {
        if (!draft) {
          const h = draftHosts.get(sid)
          if (h) { try { h.remove() } catch { /* ignore */ } draftHosts.delete(sid) }
          return
        }
        let host = draftHosts.get(sid)
        if (host && host.isConnected) return
        // 内联：插到选中文字之后，位置随文本流稳定
        const r = locateRange(draft)
        if (r && r.endContainer && r.endContainer.isConnected) {
          host = document.createElement(`div`)
          host.setAttribute(`data-pa-draft-host`, sid)
          host.style.cssText = `display:block;margin:6px 0 4px;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-base,#ffffff);border:1px solid var(--dsw-alias-border-l3,#e4ddc8);box-shadow:0 2px 10px rgba(0,0,0,.12);font-size:13px;line-height:1.5;max-width:760px;`
          const end = r.cloneRange()
          end.collapse(false)
          try { end.insertNode(host) } catch { return }
          draftHosts.set(sid, host)
          postDebug(`draft-host-create`, { ok: true })
        } else {
          postDebug(`draft-host-miss`, { nodeKey: draft.nodeKey, turn: draft.turn, text: (draft.text || ``).slice(0, 30), rFound: !!r })
        }
      }

      react.useLayoutEffect(() => {
        if (!isLeader.current || !sid) return
        syncCardHosts()
        syncDraftHost()
        applyDecorations(sid, items)
        if (draft) {
          const h = draftHosts.get(sid)
          postDebug(`deco`, { host: !!(h && h.isConnected), draftHosts: draftHosts.size })
        }
        bump()
      }, [state, sid])

      react.useEffect(() => {
        if (!isLeader.current || !sid) return
        let timer = null
        const mo = new MutationObserver(() => {
          if (timer) clearTimeout(timer)
          timer = setTimeout(() => {
            const itemsNow = store.items[sid] || []
            if (itemsNow.length > 0) {
              const hasMarkers = document.querySelector(`sup[data-pa-id]`) !== null
              const hasHl = typeof CSS !== `undefined` && CSS.highlights && CSS.highlights.has(HL_NAME)
              if (!hasMarkers || !hasHl) applyDecorations(sid, itemsNow)
            }
            syncCardHosts()
            syncDraftHost()
          }, 250)
        })
        mo.observe(document.body, { childList: true, subtree: true })
        return () => { mo.disconnect(); if (timer) clearTimeout(timer) }
      }, [state, sid])

      if (!isLeader.current || !sid || !reactDom || !reactDom.createPortal) {
        if (draft) postDebug(`portal-blocked`, { leader: isLeader.current, hasSid: !!sid, reactDom: !!reactDom, portal: !!(reactDom && reactDom.createPortal) })
        return null
      }

      const portals = []
      try {
        for (const id of expandedIds) {
          const myCards = cardHosts.get(sid)
          const c = myCards ? myCards.get(id) : null
          if (!c || !c.isConnected) continue
          const a = items.find((x) => x.id === id)
          if (!a) continue
          portals.push(reactDom.createPortal(
            react.createElement(AnnotateCard, { sid, a, num: numbering.get(a.id) || 1 }),
            c,
            id,
          ))
        }
        const dh = draftHosts.get(sid)
        if (draft && dh && dh.isConnected) {
          portals.push(reactDom.createPortal(draftBody(sid, draft), dh, `draft`))
        }
      } catch (e) {
        postDebug(`portal-error`, { msg: String((e && e.message) || e) })
      }
      if (draft) {
        const h = draftHosts.get(sid)
        postDebug(`portals`, { n: portals.length, host: !!(h && h.isConnected), reactDom: !!reactDom })
      }
      return react.createElement(react.Fragment, null, portals)
    }

    function btnStyle(primary) {
      return {
        cursor: `pointer`, fontSize: 12, padding: `3px 10px`, borderRadius: 6,
        border: primary ? `1px solid #7a5b1e` : `1px solid #c8bfa6`,
        background: primary ? `#7a5b1e` : `transparent`,
        color: primary ? `#fff` : `#8a7a52`,
      }
    }
    function miniBtn() {
      return { cursor: `pointer`, fontSize: 11, padding: `1px 6px`, borderRadius: 5, border: `1px solid #c8bfa6`, background: `transparent`, color: `#8a7a52` }
    }

    function apply(ctx) {
      postDebug(`apply`, {})
      // 用 slots.inject 等插槽被声明后再注册：selection-actions 由 message-quotes 的交互插件声明，
      // 不同 profile 加载顺序可能不同，直接 register 会在未声明时报错导致整个客户端插件不激活。
      ctx.slots.inject(`conversation.chat.selection-actions`, () => ctx.slots.register({ name: `conversation.chat.selection-actions`, id: `annotate`, order: 10, label: `标注` }, AnnotateButton))
      ctx.slots.inject(`conversation.chat.turnTail`, () => ctx.slots.register({ name: `conversation.chat.turnTail`, id: `annotations`, order: 5, label: `标注` }, AnnotationManager))
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = name
    return module.exports
  },
})
