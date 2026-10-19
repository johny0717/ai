# dsh-config — DeepSeek Harness 配置与技能备份

本机 DSH `web` profile 的配置快照，用于重装或换机后快速恢复。**不含任何密钥**（API key 存在 `~/.dsh/.credentials.yaml`，不在本目录）。

## 文件

| 文件 | 对应本机位置 | 说明 |
| --- | --- | --- |
| `cordis.patch.yml` | `~/.dsh/profiles/web/cordis.patch.yml` | profile 补丁层：禁用项、插件挂载、模型配置、PTC 执行器路径等 |
| `profile-package.json` | `~/.dsh/profiles/web/package.json` | profile 依赖与 `dsh.profile.bundles` 清单 |
| `skills/babylon-assembly/SKILL.md` | `~/.agents/skills/babylon-assembly/` | 拜占庭作者议会技能 |

## 恢复步骤

```bash
# 1) 先备份现有文件
cp ~/.dsh/profiles/web/cordis.patch.yml ~/.dsh/profiles/web/cordis.patch.yml.bak
cp ~/.dsh/profiles/web/package.json     ~/.dsh/profiles/web/package.json.bak

# 2) 覆盖
cp dsh-config/cordis.patch.yml       ~/.dsh/profiles/web/cordis.patch.yml
cp dsh-config/profile-package.json   ~/.dsh/profiles/web/package.json

# 3) 技能
mkdir -p ~/.agents/skills/babylon-assembly
cp dsh-config/skills/babylon-assembly/SKILL.md ~/.agents/skills/babylon-assembly/

# 4) 安装依赖并重启 DSH
dsh plugin --profile web install
```

## 注意

- `cordis.patch.yml` 里含**本机绝对路径**（`/data/data/com.dsharnessmobile.shell/...`，用于 PTC 的 node 执行器）。换设备必须替换成新设备的路径，否则 PTC 代码块会启动失败。
- `profile-package.json` 的 `name` 字段绑定 profile 名（`dsh-profile-web`），换 profile 名时要同步改。
- 恢复前建议先做一次 DSH 快照（dsh-undo-savepoint），改错了能撤。
