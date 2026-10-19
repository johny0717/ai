/**
 * dsh-plugin-ai-broadcast — 把同一个问题广播给多个「免费 AI 聊天网页」，收集各自回答。
 *
 * 通道：应用内隔离 WebView（壳侧 browser* 控制 op，经 ctx.androidPrivilege.controlExec）。
 * 不碰真实屏幕、不需要无障碍 / ADB / 各家的 API key。
 *
 * 设计要点：
 *  1. 站点差异放在 sites.json（每次调用现读），改适配器不用重启 DSH；
 *  2. 逐站串行（BrowserHost 是单 WebView 多页签，串行最稳）；
 *  3. 回答抽取优先用适配器给的 CSS 选择器，退化时用「问题之后的正文」启发式；
 *  4. 失败分类：login-required / blocked / no-input / send-failed / timeout / error。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

export const name = 'ai-broadcast'

/** 只需 tools；androidPrivilege 惰性获取，缺席时工具给出明确引导而不是让插件 pending。 */
export const inject = ['tools']

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_REGISTRY = join(HERE, 'sites.json')

const DEFAULT_TIMEOUT_SEC = 90
const POLL_MS = 1200
const STABLE_HITS = 3
const MAX_ANSWER_CHARS = 6000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function jsonParse(raw) {
  if (typeof raw !== 'string') return undefined
  try {
    const value = JSON.parse(raw)
    return value !== null && typeof value === 'object' ? value : undefined
  } catch {
    return undefined
  }
}

/** 读取站点注册表；坏数据 fail-closed（返回空表，不猜）。 */
export function loadSites(path = DEFAULT_REGISTRY) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    const sites = Array.isArray(parsed?.sites) ? parsed.sites : []
    return sites.filter((s) => s !== null && typeof s === 'object' && typeof s.id === 'string' && typeof s.url === 'string')
  } catch {
    return []
  }
}

/** 单次控制 op 调用（与 dsh-android-browser 同契约：reply.ok + data.ok 双检查）。 */
async function callOp(controlExec, session, op, args, timeoutMs = 15000) {
  let reply
  try {
    reply = await controlExec(op, { ...args, session }, timeoutMs)
  } catch (error) {
    throw new Error(`${op}: ${String(error?.message ?? error)}`)
  }
  if (reply === null || typeof reply !== 'object' || reply.ok !== true) {
    throw new Error(`${op}: ${typeof reply?.error === 'string' ? reply.error : 'control-failed'}`)
  }
  const data = reply.data ?? {}
  if (data.ok === false) {
    throw new Error(`${op}: ${typeof data.reason === 'string' ? data.reason : 'op-rejected'}`)
  }
  return data
}

/** 在页面里执行表达式并取回 JSON 结果。 */
async function evalPage(controlExec, session, expr, timeoutMs = 8000) {
  const data = await callOp(controlExec, session, 'browserJs', { expr }, timeoutMs)
  return jsonParse(data.value) ?? {}
}

/** 默认探针：正文、是否仍在生成、是否撞登录墙/风控。 */
function defaultProbeExpr(site) {
  const selector = typeof site?.answerSelector === 'string' && site.answerSelector !== '' ? site.answerSelector : ''
  if (selector !== '') {
    return `(function(){var els=document.querySelectorAll(${JSON.stringify(selector)});var el=els.length?els[els.length-1]:null;var t=el?el.innerText:'';`
      + `var body=document.body?document.body.innerText:'';`
      + `var gen=!!document.querySelector('[data-testid="stop-button"],button[aria-label*="Stop"],button[aria-label*="停止"]');`
      + `var login=!!document.querySelector('input[type="password"]');`
      + `var blocked=/验证码|人机验证|Just a moment|Cloudflare|访问受限/i.test(body.slice(0,3000));`
      + `return JSON.stringify({text:String(t),generating:gen,login:login,blocked:blocked});})()`
  }
  return `(function(){var body=document.body?document.body.innerText:'';`
    + `var gen=!!document.querySelector('[data-testid="stop-button"],button[aria-label*="Stop"],button[aria-label*="停止"]');`
    + `var login=!!document.querySelector('input[type="password"]');`
    + `var blocked=/验证码|人机验证|Just a moment|Cloudflare|访问受限/i.test(body.slice(0,3000));`
    + `return JSON.stringify({text:String(body).slice(-24000),generating:gen,login:login,blocked:blocked});})()`
}

/** 富文本输入框（ProseMirror 等）的 JS 注入：聚焦 + insertText/原生 setter + input 事件。 */
function jsTypeExpr(selector, text) {
  const sel = JSON.stringify(selector)
  const value = JSON.stringify(text)
  return `(function(){var el=document.querySelector(${sel});if(!el)return JSON.stringify({ok:false,reason:'no-input'});`
    + `el.focus();var done=false;`
    + `try{`
    + `if(el.isContentEditable){var r=document.createRange();r.selectNodeContents(el);var s=window.getSelection();s.removeAllRanges();s.addRange(r);done=document.execCommand('insertText',false,${value});}`
    + `if(!done&&(el.tagName==='TEXTAREA'||el.tagName==='INPUT')){var proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;var setter=Object.getOwnPropertyDescriptor(proto,'value').set;setter.call(el,${value});done=true;}`
    + `}catch(e){}`
    + `el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));`
    + `var current=el.isContentEditable?el.innerText:(el.value||'');`
    + `return JSON.stringify({ok:done||String(current).length>0,value:String(current).slice(0,200)});})()`
}

/** 页面稳定等待：轮询 loadState。 */
async function waitForLoad(controlExec, session, tabId, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const state = await callOp(controlExec, session, 'browserState', { tabId }, 6000)
    // 壳侧 loadState 实测取值：loading / loaded / complete / error。
    // 只认 complete 会必然超时（WebView 的 SPA 大多停在 loaded）——两者都算就绪。
    if (state.loadState === 'complete' || state.loadState === 'loaded') return true
    if (state.loadState === 'error') return false
    await sleep(400)
  }
  // 软超时：页面可能长期停在 loading，但 DOM 已经可用。交给后续「找输入框」判定真实可用性。
  return true
}

/**
 * 抽取回答。有 answerSelector 时直接用选择器结果；否则取「最后一次提问之后的正文」。
 */
export function extractAnswer(raw, question, site) {
  let text = String(raw ?? '')
  if (typeof site?.answerSelector !== 'string' || site.answerSelector === '') {
    const idx = question === '' ? -1 : text.lastIndexOf(question)
    if (idx >= 0) text = text.slice(idx + question.length)
  }
  const noise = /^(复制|拷贝|重新生成|重新回答|换一个|继续|停止生成|赞|踩|分享|举报|朗读|编辑|删除|Copy|Regenerate|Retry|Share|Like|Dislike|Stop|Send|发送|发送消息|问|提交)$/i
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !noise.test(line))
  const cleaned = lines.join('\n').trim()
  return cleaned.length > MAX_ANSWER_CHARS ? cleaned.slice(0, MAX_ANSWER_CHARS) + '\n…（已截断）' : cleaned
}

/** 从快照节点里挑输入框。 */
function pickTextbox(nodes, site) {
  const list = Array.isArray(nodes) ? nodes : []
  const nameHint = typeof site?.inputName === 'string' ? site.inputName : ''
  const usable = list.filter((node) => node !== null && typeof node === 'object' && typeof node.ref === 'string')
  const textboxes = usable.filter((node) => String(node.role ?? '').toLowerCase() === 'textbox')
  if (nameHint !== '') {
    const hinted = textboxes.find((node) => String(node.name ?? '').includes(nameHint))
    if (hinted !== undefined) return hinted
  }
  const inView = textboxes.find((node) => node.inView === true && node.disabled !== true)
  return inView ?? textboxes.find((node) => node.disabled !== true) ?? textboxes[0]
}

/** 从快照节点里挑发送按钮。 */
function pickSendButton(nodes, site) {
  const list = Array.isArray(nodes) ? nodes : []
  const names = Array.isArray(site?.sendNames) ? site.sendNames : []
  const usable = list.filter((node) => node !== null && typeof node === 'object' && typeof node.ref === 'string')
  const buttons = usable.filter((node) => {
    const role = String(node.role ?? '').toLowerCase()
    return (role === 'button' || role === 'link' || role === 'tab') && node.disabled !== true
  })
  for (const name of names) {
    const hit = buttons.find((node) => String(node.name ?? '').includes(name))
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * 广播主流程。
 * @param {object} options
 * @param {string} options.question - 问题
 * @param {object[]} options.sites - 站点列表（已过滤）
 * @param {Function} options.controlExec - ctx.androidPrivilege.controlExec
 * @param {string} [options.session] - 会话 id（壳侧归属校验）
 * @param {number} [options.timeoutSec] - 单站超时
 * @param {boolean} [options.keepTabs] - 是否保留页签
 * @param {Function} [options.sleepFn] - 测试注入
 * @returns {Promise<{results: object[]}>}
 */
export async function broadcast(options) {
  const {
    question,
    sites,
    controlExec,
    session,
    timeoutSec = DEFAULT_TIMEOUT_SEC,
    keepTabs = false,
    sleepFn = sleep,
  } = options
  const results = []

  for (const site of sites) {
    const started = Date.now()
    const result = { id: site.id, name: site.name ?? site.id, url: site.url, status: 'error' }
    let tabId
    try {
      const opened = await callOp(controlExec, session, 'browserOpen', { url: site.url, newTab: true }, 20000)
      tabId = typeof opened.tabId === 'string' ? opened.tabId : ''
      result.tabId = tabId
      if (tabId !== '') {
        try { await callOp(controlExec, session, 'browserFollowTab', { tabId }, 8000) } catch { /* 单页时可能不存在 */ }
      }

      const loaded = await waitForLoad(controlExec, session, tabId, Math.min(25000, timeoutSec * 1000))
      if (!loaded) {
        result.status = 'timeout'
        result.error = 'page-load-timeout'
        results.push({ ...result, elapsedMs: Date.now() - started })
        continue
      }

      // 预备动作（同意条款 / 关引导弹窗等）
      for (const action of Array.isArray(site.preActions) ? site.preActions : []) {
        if (action !== null && typeof action === 'object' && typeof action.selector === 'string') {
          try { await evalPage(controlExec, session, `(function(){var el=document.querySelector(${JSON.stringify(action.selector)});if(el){el.click();}return JSON.stringify({ok:true});})()`, 6000) } catch { /* 忽略 */ }
          await sleepFn(400)
        }
      }

      const probe = await evalPage(controlExec, session, defaultProbeExpr(site), 8000)
      if (probe.login === true) {
        result.status = 'login-required'
        result.error = 'login-wall'
        results.push({ ...result, elapsedMs: Date.now() - started })
        continue
      }
      if (probe.blocked === true) {
        result.status = 'blocked'
        result.error = 'captcha-or-blocked'
        results.push({ ...result, elapsedMs: Date.now() - started })
        continue
      }

      const inputSelector = typeof site.inputSelector === 'string' && site.inputSelector !== '' ? site.inputSelector : ''
      // 快照找输入框：SPA 水合可能比 loadState 慢，最多重取 5 次（每次 800ms）。
      let snapshot = { nodes: [], pageGeneration: 0 }
      let nodes = []
      let pageGeneration = 0
      let textbox
      for (let attempt = 0; attempt < 5; attempt += 1) {
        snapshot = await callOp(controlExec, session, 'browserJs', { snapshot: true }, 15000)
        nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : []
        pageGeneration = typeof snapshot.pageGeneration === 'number' ? snapshot.pageGeneration : 0
        textbox = pickTextbox(nodes, site)
        if (textbox !== undefined || inputSelector !== '') break
        await sleepFn(800)
      }
      if (textbox === undefined && inputSelector === '') {
        result.status = 'no-input'
        result.error = 'textbox-not-found'
        results.push({ ...result, elapsedMs: Date.now() - started })
        continue
      }

      // 输入：给了 inputSelector 就先走 JS 注入（富文本框 / ProseMirror 更可靠），
      // 否则走壳层 input；两条都失败才判 input-failed。
      let typedOk = false
      if (inputSelector !== '') {
        try {
          const typed = await evalPage(controlExec, session, jsTypeExpr(inputSelector, question), 8000)
          typedOk = typed.ok === true
        } catch { /* 继续走壳层 */ }
      }
      if (!typedOk && textbox !== undefined) {
        try {
          await callOp(controlExec, session, 'browserInput', {
            kind: 'text', ref: textbox.ref, text: question, replace: true, tabId, pageGeneration,
          }, 15000)
          typedOk = true
        } catch {
          if (inputSelector !== '') {
            try {
              const typed = await evalPage(controlExec, session, jsTypeExpr(inputSelector, question), 8000)
              typedOk = typed.ok === true
            } catch { /* 放弃 */ }
          }
        }
      }
      if (!typedOk) {
        result.status = 'send-failed'
        result.error = 'input-failed'
        results.push({ ...result, elapsedMs: Date.now() - started })
        continue
      }
      result.typed = true

      // 发送：sendSelector（JS 点击）> 快照按钮（tap）> Enter
      let sent = false
      const sendSelector = typeof site.sendSelector === 'string' && site.sendSelector !== '' ? site.sendSelector : ''
      if (sendSelector !== '') {
        try {
          const clicked = await evalPage(controlExec, session,
            `(function(){var el=document.querySelector(${JSON.stringify(sendSelector)});`
            + `var blocked=!el||el.disabled===true||el.getAttribute('aria-disabled')==='true'||el.classList.contains('disabled');`
            + `if(!blocked){el.click();return JSON.stringify({ok:true});}`
            + `return JSON.stringify({ok:false,reason:el?'disabled':'no-button'});})()`, 6000)
          sent = clicked.ok === true
        } catch { /* 继续退路 */ }
      }
      if (!sent) {
        // 输入后按钮才从 disabled 变可用——必须重新取一次快照，
        // 否则会拿到输入前的旧禁用态，被过滤掉后误退到 Enter（Duck.ai 的 Enter 不提交）。
        try {
          await sleepFn(300)
          const afterType = await callOp(controlExec, session, 'browserJs', { snapshot: true }, 15000)
          const nodesAfter = Array.isArray(afterType.nodes) ? afterType.nodes : []
          const sendButton = pickSendButton(nodesAfter, site)
          if (sendButton !== undefined) {
            await callOp(controlExec, session, 'browserInput', {
              kind: 'tap', ref: sendButton.ref, tabId,
              pageGeneration: typeof afterType.pageGeneration === 'number' ? afterType.pageGeneration : pageGeneration,
            }, 15000)
            sent = true
          }
        } catch { /* 退到 Enter */ }
      }
      if (!sent) {
        await callOp(controlExec, session, 'browserInput', { kind: 'key', key: 'Enter', tabId, pageGeneration }, 10000)
      }

      // 轮询回答
      let previous = ''
      let stable = 0
      let lastText = ''
      let lastProbe = {}
      let sentConfirmed = false
      const pollStart = Date.now()
      const deadline = Date.now() + timeoutSec * 1000
      while (Date.now() < deadline) {
        await sleepFn(POLL_MS)
        lastProbe = await evalPage(controlExec, session, defaultProbeExpr(site), 8000)
        const raw = typeof lastProbe.text === 'string' ? lastProbe.text : ''
        if (lastProbe.login === true) { result.status = 'login-required'; break }
        if (lastProbe.blocked === true) { result.status = 'blocked'; break }
        if (raw !== '' && raw === previous) stable += 1
        else { stable = 0; previous = raw }
        lastText = raw
        if (lastProbe.generating === true) stable = 0

        // 发送兜底：12 秒后若输入框里仍有内容，说明上一次没发出去——补一次 Enter。
        // 只在有 inputSelector（能读到输入框）时做，避免盲重发导致双问。
        if (!sentConfirmed && inputSelector !== '' && Date.now() - pollStart > 12000) {
          sentConfirmed = true
          try {
            const still = await evalPage(controlExec, session,
              `(function(){var el=document.querySelector(${JSON.stringify(inputSelector)});`
              + `var v=el?(el.isContentEditable?el.innerText:(el.value||'')):'';`
              + `return JSON.stringify({value:String(v)});})()`, 6000)
            if (String(still.value ?? '').trim() !== '') {
              await callOp(controlExec, session, 'browserInput', { kind: 'key', key: 'Enter', tabId, pageGeneration }, 10000)
            }
          } catch { /* 忽略 */ }
        }

        if (stable >= STABLE_HITS && raw.trim() !== '') break
      }

      if (result.status === 'login-required') result.error = 'login-wall'
      else if (result.status === 'blocked') result.error = 'captcha-or-blocked'
      else {
        const answer = extractAnswer(lastText, question, site)
        if (answer === '') {
          result.status = 'timeout'
          result.error = 'no-answer-detected'
        } else {
          result.status = 'ok'
          result.answer = answer
        }
      }
      result.elapsedMs = Date.now() - started
      results.push(result)
    } catch (error) {
      result.error = String(error?.message ?? error)
      result.elapsedMs = Date.now() - started
      results.push(result)
    } finally {
      if (keepTabs !== true && tabId !== undefined && tabId !== '') {
        try { await callOp(controlExec, session, 'browserCloseTab', { tabId }, 8000) } catch { /* 忽略 */ }
      }
    }
  }

  return { results }
}

/** 汇总成模型可读的文本。 */
export function renderSummary({ results }, question) {
  const ok = results.filter((r) => r.status === 'ok')
  const lines = [`广播「${question}」→ ${results.length} 个站点，成功 ${ok.length} 个`, '']
  for (const r of results) {
    lines.push(`## ${r.name}（${r.status}${r.elapsedMs === undefined ? '' : `，${(r.elapsedMs / 1000).toFixed(1)}s`}）`)
    if (r.status === 'ok') {
      lines.push(r.answer)
    } else {
      lines.push(`失败：${r.error ?? 'unknown'}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

/** 惰性取桥服务。 */
function bridgeOf(ctx) {
  try {
    return ctx.get('androidPrivilege')
  } catch {
    return undefined
  }
}

function sessionOf(exec) {
  const session = exec?.agent?.session
  if (typeof session === 'string' && session !== '') return session
  if (session !== null && session !== undefined && typeof session === 'object' && typeof session.id === 'string') return session.id
  return undefined
}

/** Cordis 插件入口。 */
export function apply(ctx) {
  ctx.tools.register({
    name: 'ai_sites',
    description: '列出 ai_broadcast 可用的站点清单（来自插件目录下的 sites.json，改动即时生效）。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute() {
      const sites = loadSites()
      const lines = sites.map((s) => `${s.enabled === false ? '○' : '●'} ${s.id.padEnd(14)} ${s.name ?? ''}  ${s.loginRequired === true ? '[需登录]' : '[免登录]'}  ${s.url}`)
      return `共 ${sites.length} 个站点：\n\n${lines.join('\n')}`
    },
  })

  ctx.tools.register({
    name: 'ai_broadcast',
    description:
      '把同一个问题广播给多个免费 AI 聊天网页（应用内隔离 WebView，不碰真实屏幕、不需要各家 API key），收集各自回答。'
      + '逐站串行执行；站点适配器在插件目录 sites.json 中，可随时修改。'
      + '返回每个站点的状态（ok / login-required / blocked / no-input / timeout / error）与回答原文。'
      + '耗时为每站 10~90 秒，站点越多越久。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '要广播的问题' },
        sites: { type: 'array', items: { type: 'string' }, description: '站点 id 列表（缺省=全部启用的站点）；可先用 ai_sites 查看' },
        timeoutSec: { type: 'number', description: `单站超时秒数（默认 ${DEFAULT_TIMEOUT_SEC}）` },
        keepTabs: { type: 'boolean', description: '保留页签供人工查看（默认 false，自动关闭以省内存）' },
      },
      required: ['question'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const control = bridgeOf(ctx)
      if (control?.controlExec === undefined) {
        return '桥服务 androidPrivilege 未装配：ai_broadcast 需要 DSH 的 Android 壳（web profile）。'
      }
      const all = loadSites()
      const wanted = Array.isArray(args.sites) && args.sites.length > 0 ? new Set(args.sites) : undefined
      const sites = all.filter((site) => site.enabled !== false && (wanted === undefined || wanted.has(site.id)))
      if (sites.length === 0) return '没有匹配的站点：检查 sites.json 或 ai_sites 返回的 id。'

      const timeoutSec = typeof args.timeoutSec === 'number' && args.timeoutSec >= 10 ? Math.min(args.timeoutSec, 300) : DEFAULT_TIMEOUT_SEC
      const question = String(args.question ?? '').trim()
      const { results } = await broadcast({
        question,
        sites,
        controlExec: control.controlExec.bind(control),
        session: sessionOf(exec),
        timeoutSec,
        keepTabs: args.keepTabs === true,
      })
      return renderSummary({ results }, question)
    },
  })
}
