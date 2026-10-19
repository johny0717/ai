# dsh-plugin-love-letter

A **minimal, dependency-free** DeepSeek Harness tool plugin. It registers a `love_letter` tool that writes a short love letter in Chinese with three styles (`sweet`, `nerd`, `funny`).

- No network, no dependencies, pure functions
- Demonstrates `ctx.tools.register` + `ctx.effect` lifecycle
- Ships with `node --test` unit tests

## Install

```bash
dsh plugin --profile web add /path/to/dsh-plugin-love-letter
# then append to the profile's cordis.patch.yml:
#   - insert:
#       - id: love-letter
#         name: 'dsh-plugin-love-letter'
```

Restart DSH and ask the model to call `love_letter`.

## Test

```bash
node --test tests/*.test.mjs
node tests/smoke.mjs
```

## License

MIT
