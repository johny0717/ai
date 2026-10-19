/**
 * 人工可读的冒烟脚本：直接调用工具定义，打印三种风格各一封信。
 * 用途：不启动 DSH 也能肉眼确认插件逻辑正常。
 *   node tests/smoke.mjs
 */
import { loveLetterToolDefinition } from '../index.js'

const tool = loveLetterToolDefinition()
console.log(`tool = ${tool.name}`)
console.log(`params = ${Object.keys(tool.parameters.properties).join(', ')}\n`)

for (const style of ['sweet', 'nerd', 'funny']) {
  console.log(`===== ${style} =====`)
  console.log(tool.execute({ style }))
  console.log()
}

console.log('===== 自定义 seed=2 =====')
console.log(tool.execute({ seed: 2 }))
