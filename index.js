/**
 * dsh-plugin-love-letter — 一个最小可用的 DeepSeek Harness 工具插件示例。
 *
 * 它往会话里注册一个 `love_letter` 工具：按风格生成一封给指定对象的中文表白信。
 * 无网络、无依赖、纯函数——正适合当作「插件长什么样、怎么跑通」的第一课。
 */

/** Cordis 插件名（用于日志与依赖声明）。 */
export const name = 'love-letter'

/** 本插件需要宿主注入的服务：tools（注册模型可调用的工具）。 */
export const inject = ['tools']

/** 三条鱼，收信人看到的时候心情会好一点。 */
const FISH = [
  '  ><(((°>    ><(((°>',
  '><(((°>~~~~~~><(((°>',
  ' ~~><(((°>~~><(((°>~~',
]

/**
 * 信件模板：{to}/{from} 是占位符。
 * 每种风格三封，按 seed 选一封。
 */
const TEMPLATES = {
  sweet: [
    '亲爱的{to}：\n' +
      '今天其实没什么大事，只是忽然很想告诉你：你在我心里，连等电梯这种事都变得值得。\n' +
      '你笑起来的时候，我脑子里那台一直转的服务器，风扇会悄悄降速。\n' +
      '所以——{to}，我喜欢你，像鱼离不开水那样理所当然。\n' +
      '                                        ——{from}',

    '{to}：\n' +
      '我的时间管理一向很糟，可奇怪的是，关于你的事我一件都没忘。\n' +
      '你说过的话、你随口提过的店、你皱眉时眉毛的弧度，全都好好存着。\n' +
      '如果你问这算什么，这大概就是我不想修好的毛病。\n' +
      '                                        ——{from}',

    '致{to}：\n' +
      '我总说自己是个很懒的人，懒得解释、懒得争辩、懒得心动。\n' +
      '结果遇见你之后，前两条还在，第三条废了。\n' +
      '                                        ——{from}',
  ],

  nerd: [
    '{to}：\n' +
      '我最近发现一个 bug：每次你出现，我的注意力就会从主线程上掉下来，而且怎么都复现不了修复。\n' +
      '日志里只有一行 warning：target = {to}，severity = fatal，catch 不住。\n' +
      '结论：这不是缺陷，是特性。\n' +
      '                                        ——{from}',

    '至{to}：\n' +
      '如果喜欢一个人要写单元测试，我对你的用例大概已经覆盖了 100% 的分支。\n' +
      '边界条件是你偶尔的沉默，我至今没有 mok 好，但我愿意一直跑集成测试。\n' +
      '                                        ——{from}',

    '{to}：\n' +
      '在我的人生依赖树里，你是那个只有一个版本、且永不废弃的包。\n' +
      '不需要 semver，不需要 changelog，我接受你的一切 breaking change。\n' +
      '                                        ——{from}',
  ],

  funny: [
    '{to}：\n' +
      '本着诚实守信的原则，我必须向你坦白一件事：\n' +
      '我最近研究了很多撩人话术，结果一句都用不上——因为一见到你，我大脑直接蓝屏。\n' +
      '所以我决定用最朴素的表达：我喜欢你，真的。\n' +
      '                                        ——{from}',

    '亲爱的{to}：\n' +
      '我统计了一下我们认识的这段时间：\n' +
      '我主动找你 47 次，你主动找我 3 次，我假装路过 29 次。\n' +
      '数据不会说谎——我是真的很闲，而且很很喜欢你。\n' +
      '                                        ——{from}',

    '{to}：\n' +
      '我朋友让我别喜欢你了，说会浪费时间。\n' +
      '我认真想了想：我的一天本来也就是刷手机、发呆、再刷手机。\n' +
      '把这三件事换成想你，一点都没亏。\n' +
      '                                        ——{from}',
  ],
}

const STYLE_IDS = Object.keys(TEMPLATES)
const DEFAULT_STYLE = 'sweet'
const DEFAULT_TO = '大肥鱼'
const DEFAULT_FROM = '一条还在学游泳的鱼'

/** 稳定哈希：同一 (to, style, seed) 永远得到同一封信。 */
function hash(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * love_letter 工具定义。
 * @returns {object} 可直接交给 ctx.tools.register 的工具定义。
 */
export function loveLetterToolDefinition() {
  return {
    name: 'love_letter',
    description:
      '生成一封给指定对象的中文表白信（纯本地、无网络）。可选风格：sweet=温柔、nerd=极客梗、funny=搞笑。' +
      '同一个 to/style/seed 组合会稳定得到同一封信；不传 seed 时按收信人与风格固定选一封。' +
      '返回值为整封信的纯文本（含一条 ASCII 小鱼）。',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: `收信人，默认「${DEFAULT_TO}」` },
        from: { type: 'string', description: `署名，默认「${DEFAULT_FROM}」` },
        style: {
          type: 'string',
          enum: STYLE_IDS,
          description: `风格：${STYLE_IDS.join(' / ')}，默认 ${DEFAULT_STYLE}`,
        },
        seed: { type: 'number', description: '可选：换一封信用的种子（不传则固定）' },
      },
      required: [],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute(args = {}) {
      const to = String(args.to ?? '').trim() || DEFAULT_TO
      const from = String(args.from ?? '').trim() || DEFAULT_FROM
      const style = STYLE_IDS.includes(args.style) ? args.style : DEFAULT_STYLE
      const rawSeed = Number(args.seed)
      const seed = Number.isFinite(rawSeed) ? Math.trunc(rawSeed) : hash(`${to}|${style}`)
      const pool = TEMPLATES[style]
      const letter = pool[Math.abs(seed) % pool.length]
        .replaceAll('{to}', to)
        .replaceAll('{from}', from)
      const fish = FISH[Math.abs(seed + 1) % FISH.length]
      return `${letter}\n\n${fish}`
    },
  }
}

/**
 * Cordis 插件入口：挂载时注册工具，卸载时自动注销。
 * @param {object} ctx - cordis 上下文（需已注入 tools）。
 */
export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(loveLetterToolDefinition()), 'dsh-plugin-love-letter: love_letter tool')
}
