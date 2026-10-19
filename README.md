# dsh-plugin-love-letter

一个**最小可用**的 [DeepSeek Harness](https://github.com/deepseek-ai/dsh) 工具插件示例：往会话里注册 `love_letter` 工具，按风格生成一封中文表白信。

- 纯本地、零依赖、无网络请求
- 注册一个模型可调用的工具（`ctx.tools.register`）
- 卸载时自动注销（`ctx.effect`）
- 附单元测试，`node --test` 直接跑

## 它是怎么工作的

```
profile 的 cordis.patch.yml  ──insert──▶  插件包（dsh.bundle.patch 指向本包 cordis.patch.yml）
                                              │
                                              ▼
                                        apply(ctx) 挂载
                                              │
                                              ▼
                             ctx.tools.register(love_letter) ──▶ 模型可调用
```

## 安装到某个 profile

```bash
# 1) 装进 profile（本地目录用 file: 或绝对路径）
dsh plugin --profile web add /path/to/dsh-plugin-love-letter

# 2) 挂载（把 insert 行追加到 profile 的 cordis.patch.yml）
#    - insert:
#        - id: love-letter
#          name: 'dsh-plugin-love-letter'

# 3) 重启 DSH，然后在会话里让模型调用 love_letter
```

## 工具参数

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `to` | string | 收信人，默认「大肥鱼」 |
| `from` | string | 署名，默认「一条还在学游泳的鱼」 |
| `style` | `sweet` / `nerd` / `funny` | 风格，默认 `sweet` |
| `seed` | number | 换一封信用的种子；不传则固定 |

## 开发

```bash
node --test tests/*.test.mjs   # 单元测试
node tests/smoke.mjs           # 打印三封信，肉眼验收
```

## License

MIT
