import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { broadcast, extractAnswer, loadSites, renderSummary } from '../engine.mjs'

/** 造一个假的控制通道：按 op 返回壳侧回执形状。 */
function makeControlExec(script) {
  const calls = []
  const fn = async (op, payload) => {
    calls.push({ op, payload })
    if (op === 'browserOpen') return { ok: true, data: { ok: true, tabId: 'tab-1', url: payload.url } }
    if (op === 'browserFollowTab' || op === 'browserCloseTab') return { ok: true, data: { ok: true } }
    if (op === 'browserState') return { ok: true, data: { ok: true, loadState: script.loadState ?? 'complete' } }
    if (op === 'browserInput') return { ok: true, data: { ok: true } }
    if (op === 'browserJs') {
      if (payload.snapshot === true) {
        return { ok: true, data: { ok: true, nodes: script.nodes ?? [], pageGeneration: 1 } }
      }
      const expr = String(payload.expr ?? '')
      // JS 注入 / JS 点击：直接判定成功
      if (expr.includes('isContentEditable')) return { ok: true, data: { ok: true, value: JSON.stringify({ ok: true }) } }
      if (expr.includes('.click()')) return { ok: true, data: { ok: true, value: JSON.stringify({ ok: true }) } }
      return { ok: true, data: { ok: true, value: JSON.stringify(script.probe(payload.expr)) } }
    }
    return { ok: true, data: { ok: true } }
  }
  return { fn, calls }
}

const QUESTION = '什么是莫比乌斯带？'
const SITE = { id: 'mock', name: 'Mock AI', url: 'https://example.com/', sendNames: ['问'] }
const NODES = [
  { ref: 'bx1', role: 'textbox', name: '输入', inView: true },
  { ref: 'bx2', role: 'button', name: '问', inView: true },
]

test('loadSites 读取合法注册表，坏文件回落空表', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sites-'))
  const good = join(dir, 'good.json')
  writeFileSync(good, JSON.stringify({ sites: [{ id: 'a', url: 'https://a.example/' }] }))
  assert.equal(loadSites(good).length, 1)
  assert.deepEqual(loadSites(join(dir, 'missing.json')), [])
})

test('extractAnswer：无选择器时剥掉提问与 UI 噪声', () => {
  const raw = `你说\n${QUESTION}\n复制\n重新生成\n莫比乌斯带只有一个面，欧拉示性数为 0。`
  const answer = extractAnswer(raw, QUESTION, {})
  assert.equal(answer, '莫比乌斯带只有一个面，欧拉示性数为 0。')
})

test('extractAnswer：有选择器时原样保留（不剥提问）', () => {
  const raw = '回答正文'
  assert.equal(extractAnswer(raw, QUESTION, { answerSelector: '.md' }), '回答正文')
})

test('broadcast：正常路径填表、点发送、抽回答', async () => {
  const control = makeControlExec({
    nodes: NODES,
    probe: () => ({ text: `${QUESTION}\n莫比乌斯带只有一个面，欧拉示性数为 0。`, generating: false, login: false, blocked: false }),
  })
  const { results } = await broadcast({
    question: QUESTION, sites: [SITE], controlExec: control.fn, session: 's1', timeoutSec: 5, sleepFn: async () => {},
  })
  assert.equal(results.length, 1)
  assert.equal(results[0].status, 'ok')
  assert.match(results[0].answer, /欧拉示性数/)
  const typed = control.calls.find((c) => c.op === 'browserInput' && c.payload.kind === 'text')
  assert.equal(typed.payload.ref, 'bx1')
  assert.equal(typed.payload.text, QUESTION)
  const tapped = control.calls.find((c) => c.op === 'browserInput' && c.payload.kind === 'tap')
  assert.equal(tapped.payload.ref, 'bx2')
  // 会话归属必须透传
  assert.equal(typed.payload.session, 's1')
})

test('broadcast：撞登录墙 → login-required，不再填表', async () => {
  const control = makeControlExec({
    nodes: NODES,
    probe: () => ({ text: '', generating: false, login: true, blocked: false }),
  })
  const { results } = await broadcast({
    question: QUESTION, sites: [SITE], controlExec: control.fn, timeoutSec: 5, sleepFn: async () => {},
  })
  assert.equal(results[0].status, 'login-required')
  assert.equal(control.calls.some((c) => c.op === 'browserInput'), false)
})

test('broadcast：找不到输入框 → no-input', async () => {
  const control = makeControlExec({
    nodes: [{ ref: 'bx9', role: 'button', name: '开始' }],
    probe: () => ({ text: '', login: false, blocked: false }),
  })
  const { results } = await broadcast({
    question: QUESTION, sites: [SITE], controlExec: control.fn, timeoutSec: 5, sleepFn: async () => {},
  })
  assert.equal(results[0].status, 'no-input')
  assert.equal(results[0].error, 'textbox-not-found')
})

test('broadcast：页面始终没有回答 → timeout', async () => {
  const control = makeControlExec({
    nodes: NODES,
    probe: () => ({ text: '', generating: false, login: false, blocked: false }),
  })
  const { results } = await broadcast({
    question: QUESTION, sites: [SITE], controlExec: control.fn, timeoutSec: 1,
    sleepFn: () => new Promise((resolve) => setTimeout(resolve, 100)),
  })
  assert.equal(results[0].status, 'timeout')
  assert.equal(results[0].error, 'no-answer-detected')
})

test('broadcast：页面加载失败 → timeout/page-load-timeout', async () => {
  const control = makeControlExec({
    loadState: 'error',
    nodes: NODES,
    probe: () => ({ text: '', login: false, blocked: false }),
  })
  const { results } = await broadcast({
    question: QUESTION, sites: [SITE], controlExec: control.fn, timeoutSec: 2,
    sleepFn: () => new Promise((resolve) => setTimeout(resolve, 100)),
  })
  assert.equal(results[0].status, 'timeout')
  assert.equal(results[0].error, 'page-load-timeout')
})

test('renderSummary 汇总成功与失败', () => {
  const text = renderSummary({
    results: [
      { name: 'A', status: 'ok', answer: '答案 A', elapsedMs: 1200 },
      { name: 'B', status: 'login-required', error: 'login-wall', elapsedMs: 300 },
    ],
  }, QUESTION)
  assert.match(text, /成功 1 个/)
  assert.match(text, /答案 A/)
  assert.match(text, /login-required/)
})

test('broadcast：给了 inputSelector/sendSelector 时走 JS 注入，无需快照输入框', async () => {
  const control = makeControlExec({
    nodes: [],
    probe: () => ({ text: `${QUESTION}\nJS 注入路径的回答。`, generating: false, login: false, blocked: false }),
  })
  const jsSite = { ...SITE, inputSelector: 'textarea', sendSelector: 'button.send' }
  const { results } = await broadcast({
    question: QUESTION, sites: [jsSite], controlExec: control.fn, timeoutSec: 5, sleepFn: async () => {},
  })
  assert.equal(results[0].status, 'ok')
  assert.match(results[0].answer, /JS 注入路径/)
  const typedByJs = control.calls.some((c) => c.op === 'browserJs' && String(c.payload.expr).includes('isContentEditable'))
  assert.equal(typedByJs, true, '应优先用 JS 注入')
  const shellTyped = control.calls.some((c) => c.op === 'browserInput' && c.payload.kind === 'text')
  assert.equal(shellTyped, false, 'JS 注入成功后不应再走壳层输入')
})

