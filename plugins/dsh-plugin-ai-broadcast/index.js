/**
 * dsh-plugin-ai-broadcast — 薄壳层。
 *
 * 只负责注册工具；真正的浏览器编排在 engine.mjs。
 * engine.mjs 每次调用都带时间戳动态 import（绕过 ESM 缓存），
 * 因此**修改引擎或适配器逻辑不需要重启 DSH**——下次调用即生效。
 */
export const name = 'ai-broadcast'

export const inject = ['tools']

const loadEngine = () => import(`./engine.mjs?t=${Date.now()}`)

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

export function apply(ctx) {
  ctx.tools.register({
    name: 'ai_sites',
    description: '列出 ai_broadcast 可用的站点清单（来自插件目录下的 sites.json，改动即时生效）。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      const engine = await loadEngine()
      return engine.renderSiteList()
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
        timeoutSec: { type: 'number', description: '单站超时秒数（默认 90）' },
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
      const engine = await loadEngine()
      const all = engine.loadSites()
      const wanted = Array.isArray(args.sites) && args.sites.length > 0 ? new Set(args.sites) : undefined
      const sites = all.filter((site) => site.enabled !== false && (wanted === undefined || wanted.has(site.id)))
      if (sites.length === 0) return '没有匹配的站点：检查 sites.json 或 ai_sites 返回的 id。'

      const timeoutSec = typeof args.timeoutSec === 'number' && args.timeoutSec >= 10 ? Math.min(args.timeoutSec, 300) : 90
      const question = String(args.question ?? '').trim()
      const { results } = await engine.broadcast({
        question,
        sites,
        controlExec: control.controlExec.bind(control),
        session: sessionOf(exec),
        timeoutSec,
        keepTabs: args.keepTabs === true,
      })
      return engine.renderSummary({ results }, question)
    },
  })
}
