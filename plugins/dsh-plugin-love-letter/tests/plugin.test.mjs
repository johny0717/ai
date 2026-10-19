import test from 'node:test'
import assert from 'node:assert/strict'

import { apply, inject, loveLetterToolDefinition, name } from '../index.js'

/** 造一个最小的假 Cordis ctx，记录 tools.register 的调用。 */
function fakeCtx() {
  const registered = []
  return {
    registered,
    ctx: {
      effect(fn, label) {
        const disposer = fn()
        registered.push({ disposer, label })
        return () => disposer?.()
      },
      tools: {
        register(tool) {
          registered.tools = registered.tools ?? []
          registered.tools.push(tool)
          return () => {
            registered.tools = registered.tools.filter((t) => t !== tool)
          }
        },
      },
    },
  }
}

test('插件元信息合法', () => {
  assert.equal(name, 'love-letter')
  assert.deepEqual(inject, ['tools'])
  assert.equal(typeof apply, 'function')
})

test('apply 注册 love_letter 工具且可注销', () => {
  const fake = fakeCtx()
  apply(fake.ctx)
  const tools = fake.registered.tools ?? []
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'love_letter')
  assert.equal(tools[0].parameters.type, 'object')
  assert.ok(tools[0].description.length > 20)
  // 触发 effect disposer，工具应从注册表移除
  for (const entry of fake.registered) entry.disposer?.()
  assert.equal((fake.registered.tools ?? []).length, 0)
})

test('默认写给大肥鱼', () => {
  const tool = loveLetterToolDefinition()
  const text = tool.execute({})
  assert.match(text, /大肥鱼/)
  assert.match(text, /一条还在学游泳的鱼/)
})

test('自定义收信人 / 署名生效', () => {
  const tool = loveLetterToolDefinition()
  const text = tool.execute({ to: '阿花', from: '阿狗', style: 'funny' })
  assert.match(text, /阿花/)
  assert.match(text, /阿狗/)
  assert.doesNotMatch(text, /\{to\}|\{from\}/)
})

test('同一 seed 结果稳定，不同 seed 可换一封', () => {
  const tool = loveLetterToolDefinition()
  const a = tool.execute({ seed: 7 })
  const b = tool.execute({ seed: 7 })
  assert.equal(a, b)
  const variants = new Set([0, 1, 2].map((seed) => tool.execute({ seed })))
  assert.ok(variants.size > 1, '不同 seed 至少应抽出不同的信')
})

test('三种风格都能产出非空信件', () => {
  const tool = loveLetterToolDefinition()
  for (const style of ['sweet', 'nerd', 'funny']) {
    const text = tool.execute({ style })
    assert.ok(text.length > 30, `${style} 信件过短`)
    assert.match(text, /[><()°~]{3,}/, `${style} 缺少 ASCII 小鱼`)
  }
})

test('非法风格回落 sweet，非法 seed 不崩溃', () => {
  const tool = loveLetterToolDefinition()
  const text = tool.execute({ style: 'nonsense', seed: Number.NaN })
  assert.ok(text.length > 30)
})
