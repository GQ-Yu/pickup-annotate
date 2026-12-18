// pickup-annotate host：标注存储（JSONL）+ 客户端 HTTP API + 下一轮注入。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

export const name = 'pickup-annotate'
export const inject = ['webServer', 'agents']

const ANN_DIR = path.join(os.homedir(), '.dsh', 'annotations')
const MAX_ITEMS = 500
const MAX_LEN = 2000

// 串行化写操作，避免两个并发请求读-改-写互相覆盖
let queue = Promise.resolve()
function withLock(fn) {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

function fileFor(sessionId) {
  const safe = String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_')
  return path.join(ANN_DIR, safe + '.jsonl')
}

function readAll(sessionId) {
  const f = fileFor(sessionId)
  if (!fs.existsSync(f)) return []
  const out = []
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try { out.push(JSON.parse(line)) } catch { /* skip corrupt line */ }
  }
  return out
}

function writeAll(sessionId, items) {
  fs.mkdirSync(ANN_DIR, { recursive: true })
  const f = fileFor(sessionId)
  const tmp = f + '.tmp-' + crypto.randomUUID()
  fs.writeFileSync(tmp, items.map((i) => JSON.stringify(i)).join('\n') + (items.length ? '\n' : ''), 'utf8')
  fs.renameSync(tmp, f)
}

function groupKeyOf(nodeKey) {
  return String(nodeKey || '').replace(/:\d+$/, '')
}

function buildNoteText(pending) {
  const sorted = [...pending].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  // 与界面一致：按“同一条回答”分组，组内从注1 起编号
  const groups = new Map()
  for (const a of sorted) {
    const g = groupKeyOf(a.nodeKey)
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g).push(a)
  }
  const numbering = new Map()
  for (const [, arr] of groups) {
    arr.forEach((a, i) => numbering.set(a.id, i + 1))
  }
  const lines = ['【标注】天宇对你之前的回答做了如下标注（与你正在输入的用户消息同等地位，请纳入本轮回答考虑）：']
  sorted.forEach((a) => {
    const excerpt = String(a.text || '').replace(/\s+/g, ' ').slice(0, 200)
    const note = String(a.note || '').slice(0, 300)
    lines.push(`注${numbering.get(a.id)}（原文"${excerpt}"）：${note}`)
  })
  return lines.join('\n')
}

function json(res, code, value) {
  const body = JSON.stringify(value)
  res.statusCode = code
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(body)
}

export function apply(ctx) {
  fs.mkdirSync(ANN_DIR, { recursive: true })

  // ---- HTTP API（同源，客户端 fetch 调用；required = 需活跃 Peer，即登录的浏览器会话） ----
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/api/pickup-annotate',
    auth: 'required',
    handler: async (req, res) => {
      try {
        const chunks = []
        for await (const c of req) chunks.push(c)
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
        const sessionId = body.sessionId || (req.url && new URL(req.url, 'http://x').searchParams.get('sessionId'))
        if (!sessionId) return json(res, 400, { ok: false, error: 'sessionId required' })
        const action = body.action || 'list'
        switch (action) {
          case 'list': {
            json(res, 200, { ok: true, items: readAll(sessionId) })
            return
          }
          case 'add': {
            const a = body.annotation || {}
            if (typeof a.text !== 'string' || typeof a.note !== 'string' || !a.note.trim()) {
              return json(res, 400, { ok: false, error: 'annotation 缺少 text/note' })
            }
            if (typeof a.nodeKey !== 'string' && typeof a.seq !== 'number') {
              return json(res, 400, { ok: false, error: 'annotation 缺少 nodeKey' })
            }
            const text = a.text.slice(0, MAX_LEN)
            const note = a.note.slice(0, MAX_LEN)
            const rec = await withLock(async () => {
              const items = readAll(sessionId)
              const item = {
                id: crypto.randomUUID(),
                sessionId,
              nodeKey: typeof a.nodeKey === 'string' ? a.nodeKey : null,
              seq: typeof a.seq === 'number' ? a.seq : null,
              turn: (typeof a.turn === 'number' || typeof a.turn === 'string') ? a.turn : null,
              blockHead: typeof a.blockHead === 'string' ? a.blockHead.slice(0, 24) : null,
              text,
                occurrence: typeof a.occurrence === 'number' ? a.occurrence : 0,
                note,
                kind: a.kind === 'persistent' ? 'persistent' : 'once',
                createdAt: new Date().toISOString(),
                editedAt: null,
                consumedAt: null,
              }
              items.push(item)
              // 裁剪：优先删最旧的已消费一次性标注，仍超限再删最旧
              if (items.length > MAX_ITEMS) {
                const once = items.filter((x) => x.consumedAt && x.kind !== 'persistent')
                once.sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)))
                const drop = once.slice(0, items.length - MAX_ITEMS).map((x) => x.id)
                if (drop.length < items.length - MAX_ITEMS) {
                  const all = [...items].sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt)))
                  for (const x of all) { if (drop.length >= items.length - MAX_ITEMS) break; if (!drop.includes(x.id)) drop.push(x.id) }
                }
                const kept = items.filter((x) => !drop.includes(x.id))
                writeAll(sessionId, kept)
              } else {
                writeAll(sessionId, items)
              }
              return item
            })
            json(res, 200, { ok: true, item: rec })
            return
          }
          case 'update': {
            const a = body.annotation || {}
            if (typeof a.id !== 'string') return json(res, 400, { ok: false, error: 'annotation.id required' })
            const rec = await withLock(async () => {
              const items = readAll(sessionId)
              const i = items.findIndex((x) => x.id === a.id)
              if (i < 0) return null
              const next = {
                ...items[i],
                note: typeof a.note === 'string' ? a.note.slice(0, MAX_LEN) : items[i].note,
                kind: a.kind === 'persistent' || a.kind === 'once' ? a.kind : items[i].kind,
                editedAt: new Date().toISOString(),
              }
              items[i] = next
              writeAll(sessionId, items)
              return next
            })
            if (!rec) return json(res, 404, { ok: false, error: 'not found' })
            json(res, 200, { ok: true, item: rec })
            return
          }
          case 'remove': {
            const a = body.annotation || {}
            if (typeof a.id !== 'string') return json(res, 400, { ok: false, error: 'annotation.id required' })
            await withLock(async () => {
              const items = readAll(sessionId).filter((x) => x.id !== a.id)
              writeAll(sessionId, items)
            })
            json(res, 200, { ok: true })
            return
          }
          default:
            return json(res, 400, { ok: false, error: 'unknown action: ' + action })
        }
      } catch (e) {
        json(res, 400, { ok: false, error: String((e && e.message) || e) })
      }
    },
  }), 'pickup-annotate: http api')

  // ---- 注入：agent/pre-step 瀑布，把未消费标注作为 user 消息并入本步 ----
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (!decision || decision.kind !== 'enter') return decision
    let items = []
    try {
      items = readAll(payload.agent.session.id)
    } catch {
      return decision
    }
    const pending = items.filter((a) => !a.consumedAt)
    if (pending.length === 0) return decision
    const message = {
      id: 'annotation-' + crypto.randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: buildNoteText(pending) }],
      source: { kind: 'user' },
    }
    const now = new Date().toISOString()
    const consumedIds = pending.filter((a) => a.kind !== 'persistent').map((a) => a.id)
    if (consumedIds.length > 0) {
      try {
        await withLock(async () => {
          const cur = readAll(payload.agent.session.id)
          const updated = cur.map((a) => (consumedIds.includes(a.id) ? { ...a, consumedAt: now } : a))
          writeAll(payload.agent.session.id, updated)
        })
      } catch { /* 注入优先，落盘失败不阻断 */ }
    }
    const baseMessages = Array.isArray(decision.messages) ? decision.messages : []
    return { ...decision, messages: [...baseMessages, message] }
  })
}
