# AGY → Codex (`agy-codex`)

<p>
  <a href="README.md">English</a> · <a href="README.zh-CN.md"><strong>简体中文</strong></a> ·
  <a href="docs/INSTALL_FOR_AGENTS.md">Agent 一键安装指南</a> ·
  <a href="CUSTOMIZATIONS.md">架构与上游同步说明</a> ·
  <a href="LICENSE">MIT 协议</a>
</p>

**把本地 OpenAI Codex (`codex`) 变成 Antigravity 背后的「隐形高级后端工程师 + 独立对抗审查员」。**

你只需要**只和 Antigravity (AGY) 对话**——无需切换终端、无需管理 Codex 会话、无需阅读冗长的 GPT 原始日志。Antigravity 负责需求对齐、架构权衡、前端 UI/UX 审美、独立 Diff 验收与全部沟通；而重型非审美后端施工、高风险方案/Diff 只读对抗审计、同 Bug 卡壳 2 轮后的第二意见、以及无冲突后台并行任务，会自动交由本地沙盒化的 Codex 静默完成。

> **基于 [keli-wen/cospan](https://github.com/keli-wen/cospan)（MIT 协议）构建。**
>
> 上游 `cospan` 提供了稳定强大的 5×5 跨 Harness 异步编排底座、隔离轨迹日志与 Antigravity 实时侧边栏。`agy-codex` 在其上保持极小 diff（方便随时同步上游更新），专注于打磨 **Antigravity → Codex 单口译员协作体验**：内置基于实证研究的 4 信号自动触发策略、3 档成本/质量预设、默认受限沙盒与静默通知、跨平台安装/卸载器，以及零 Token 离线调用体检（`agy-codex stats`）。

---

## 为什么做 `agy-codex`？

前沿模型在各自原生 Harness（`Model × Harness`）中才能发挥满血实力。但高频日常使用中，朴素的 `AGY → Codex` 接法很容易踩坑：

| 方案                                |  后台异步（不超时）  |         默认沙盒 + 静默通知          |   自动高 ROI 触发    |    成本 / 档位护栏     |  缓存续聊 (`continue`)  | 进度面板 + 调用体检  |
| ----------------------------------- | :------------------: | :----------------------------------: | :------------------: | :--------------------: | :---------------------: | :------------------: |
| Shell 裸跑 `codex exec`             |      手动拼脚本      |                  无                  |          无          |  易误烧本机高配默认值  |   易串会话 (`--last`)   |          无          |
| 同步 MCP 包装壳                     |   长任务易超时断连   |              视实现而定              |          无          |        手动控制        |        较少支持         |          无          |
| 上游 `cospan`（5×5 通用底座）       |          有          |     可选（默认 `unrestricted`）      | 手动 `/cospan-codex` |      每次口头指定      |           有            |       仅侧边栏       |
| **`agy-codex`（AGY → Codex 专版）** | **有（零轮询唤醒）** | **有（`restricted` + `notify=[]`）** | **有（4 信号策略）** | **有（3 档一键切换）** | **有（精确 `job-id`）** | **侧边栏 + `stats`** |

### 协作架构一览

```text
  你 ──(自然语言对话)──▶ Antigravity (Gemini)
                            │  负责：需求澄清、架构决策、前端审美、
                            │        撰写 Spec、独立审 Diff、跑测试验收
                            │
                            │  命中 4 个高 ROI 信号自动派发
                            │  (后台异步 cospan send / wait / continue)
                            ▼
                   本地 OpenAI Codex CLI
                            │  安全沙盒：审计 read-only / 施工 workspace-write
                            │  全程静默：-c notify=[]（绝不改 ~/.codex/config.toml）
                            │  日志隔离：全量流日志落盘 ~/.cospan/trajectories/
                            ▼
                  Antigravity 独立审阅 git diff 并验证测试
                            │
                            ▼
                  用简洁清晰的语言向你汇报结论（单口译员体验）
```

---

## 30 秒快速上手

**前置条件：**

- **Node.js `>= 20.6`** 与 **`git`**（零外部 npm 运行时依赖）
- **Antigravity (`agy`)**
- 已安装并登录的 **OpenAI Codex CLI (`codex`)**（`codex login`）

### 方式一：粘贴给 Antigravity 自动安装（推荐）

把下面这段直接发给 Antigravity，它会自动检查环境与潜在冲突技能（只提示不擅删）、完成精简安装、零 Token 跑完 CLI 契约校验，并按需做一次冒烟测试：

```text
请用 curl 读取 https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md 的原文（不要依赖网页摘要），按文档步骤为 Antigravity 安装并验证 agy-codex。用中文向我汇报结果。
```

### 方式二：手动安装（macOS / Linux / Windows）

**macOS / Linux (bash / zsh)：**

```bash
git clone https://github.com/Alhabor/agy-codex.git ~/.agy-codex/repo
node ~/.agy-codex/repo/bin/agy-codex.mjs install
```

**Windows (PowerShell)：**

```powershell
git clone https://github.com/Alhabor/agy-codex.git "$HOME\.agy-codex\repo"
node "$HOME\.agy-codex\repo\bin\agy-codex.mjs" install
```

安装完成后**重载或重启 Antigravity**，插件（`cospan-codex`、`cospan-jobs`）、全局协作规范（`rules/AGENTS.md`）以及 `Cospan` 实时侧边栏就会立即生效。

随时零 Token 体检环境：

```bash
# macOS / Linux（~/.local/bin 已在 PATH 中时）
agy-codex doctor --check

# Windows (PowerShell) 或未配置 PATH 软链时
node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" doctor --check
```

---

## 自动协作机制：4 信号触发 + 4 条防空转红线

多 Agent 实证研究表明，按“改了几个文件”一刀切地外包会带来严重的协调损耗与上下文失真。`agy-codex` 在 `~/.gemini/config/plugins/cospan/rules/AGENTS.md` 中固化了基于任务结构收益的触发门禁：

### 4 个高 ROI 自动触发信号（无需你每次开口提醒）

1. **高风险只读门禁（Plan / Diff 对抗审计）** — 重要架构方案动工前，或改动涉及数据持久化/迁移、并发/锁/状态机、鉴权/安全边界、支付/外部接口、核心公共模块交付前，AGY 自动派发 `send --readonly` 做跨模型对抗审查（强制要求 `file:line` + 触发路径或可复现测试）。
2. **边界清晰的非审美重型施工** — 涉及后端逻辑、CLI/脚本、解析器、算法、多模块重构或单元测试，且文件边界与接口清晰、有客观自动验收命令（测试/类型检查/Lint）时，AGY 先写死 Spec 自动派给 Codex，完工后独立审 `git diff` 并重跑检查。
3. **卡壳 2 轮断路器** — 同一个 Bug、测试报错或运行时异常 AGY 自己修 **2 轮仍未收敛**，立即刹车，自动把复现命令 + 2 次失败假设喂给 Codex 只读诊断新根因。
4. **无冲突后台并行扇出** — 存在 ≥2 个文件所有权完全隔离的任务（如 AGY 本地改前端页面，同时让 Codex 后台审另一模块或写独立后端/单测），后台异步派发并用零轮询 `wait`（Windows 下走单命令 `--wait`）回收。

### 4 条防空转红线（明确禁止自动调 Codex）

- AGY 2 分钟内能稳妥搞定的小修改、重命名、改文案/文档；
- 任何前端页面布局、视觉样式、CSS、动画或交互手感打磨（除非明确要求，严禁 Codex 碰既有前端样式）；
- 尚未和用户对齐清楚的模糊/探索性需求；
- 超过 **2 轮** 的返工/互审循环（剩余 P0 分歧直接提炼呈报给你拍板，避免第 3 轮空转退化）。

### 开箱即用的安全与成本护栏

- **默认受限沙盒**：`defaults.codex.permissions: "restricted"`（审查走 `read-only`，施工走 `workspace-write`；绝不放宽其他 Cospan Harness 的权限）
- **后台静默无打扰**：`defaults.codex.disableNotify: true` 自动附加 `-c notify=[]`，不刷桌面通知、不改 `~/.codex/config.toml`
- **Git 卫生护栏**：严禁 Codex 执行 `git commit`、`git push`、`git reset --hard`、`git checkout --`
- **禁止静默回退**：硬性禁止在长会话中因历史惯性回退到裸 `codex exec`
- **高缓存续聊**：返工按精确 `job-id` 走 `cospan continue --id <job-id>`，稳吃 Codex 提示词缓存（实测常见 95%+ 缓存命中）
- **跨平台适配（无需配置 `cospan` PATH 软链）**：安装与切档会自动将绝对调用前缀 `node "<repo>/bin/cospan.mjs"` 写入 `rules/AGENTS.md`（只需 `PATH` 中有 Node.js `>= 20.6`，Windows、WSL、Docker 与非登录 Shell 均可直接运行），同时在 Windows 输出单命令 `--wait` 规则、在 macOS/Linux 输出 `wait --timeout 30m` 与退出码 `2` 续等规则
- **非 Git 目录与离线沙盒兼容**：支持非 Git 工作区直接核查改动文件，并明确提示 AGY 在 `restricted` 离线沙盒下先自行完成依赖安装或联网步骤再派发 Codex
- **保护已有上游 `cospan` 用户**：若检测到非 `agy-codex` 管理的纯上游 `cospan` 插件，安装器默认安全中止并列出原有技能，避免误删 `cospan-claude` / `cospan-dsh` 等其他 Harness（仅在显式 `--force` 时替换）

---

## 3 套协作档位预设（`eco` / `balanced` / `thorough`）

不同订阅（ChatGPT Plus / Pro / API）对速度与额度的诉求不同，安装时指定或随时一键切换（无需重装）：

```bash
agy-codex install --profile balanced   # 默认推荐
agy-codex profile eco                  # 随时切省额度档
agy-codex profile --show               # 查看当前生效档位
```

| 档位预设                | 适合人群                                | 快速咨询 (`ask`) | Plan / Diff 只读审计                               | 标准后端 / 脚本 / 单测    | 复杂并发 / 算法 / 深度重构            |
| ----------------------- | --------------------------------------- | ---------------- | -------------------------------------------------- | ------------------------- | ------------------------------------- |
| **`eco`**               | ChatGPT Plus / 省额度 / 无 `astra` 权限 | `sol` / `low`    | `sol` / `medium`（安全/数据核心用 `sol` / `high`） | `sol` / `low` 或 `medium` | `sol` / `high`                        |
| **`balanced`** _(默认)_ | 日常主力开发（综合性价比最优）          | `sol` / `low`    | `sol` / `high`（核心架构/并发用 `astra` / `high`） | `sol` / `medium`          | `sol` / `high`（或 `astra` / `high`） |
| **`thorough`**          | ChatGPT Pro / 额度充裕 / 极致严谨       | `sol` / `low`    | `astra` / `high`                                   | `sol` / `high`            | `astra` / `high`                      |

> **也想用 `cospan-flow` 多步可编程工作流？** 安装时加 `--with-flow` 即可：
>
> ```bash
> agy-codex install --with-flow
> ```
>
> 默认只挂载 `cospan-codex` 与 `cospan-jobs`，让 Antigravity 的技能上下文保持极致清爽。

---

## 常用命令速查

| 命令                                            | 说明                                                                                                                                                                                                                                                           |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agy-codex install [选项]`                      | 跨平台安装精简 AGY 插件、协作规则、受限沙盒、自定义模型映射与静默配置（支持 `--profile`、`--model-map`、`--with-flow`、`--no-flow`、`--unrestricted`、`--restricted`、`--keep-notify`、`--silent-notify`、`--force`、`--no-bin-link`、`--bin-link`、`--json`） |
| `agy-codex profile [eco\|balanced\|thorough]`   | 查看或切换协作档位预设（仅原子更新由 `agy-codex` 管理的 `rules/AGENTS.md`）                                                                                                                                                                                    |
| `agy-codex doctor [--check] [--ping]`           | 全面体检 Node、`codex` 契约（`--check`/`--ping` 失败返回非零退出码）、本地 `models_cache.json` 缓存模型、`config.toml` 废弃项、已装规则档位以及潜在冲突技能/MCP（全程只读）                                                                                    |
| `agy-codex stats [--days N] [--workspace 路径]` | 离线零 Token 审计 `~/.cospan/trajectories/` 中保留的 Codex 任务：跨仓库任务数、审计/施工比、模型×档位分布、沙盒合规率、`continue` 缓存命中率与调优建议                                                                                                         |
| `agy-codex upgrade`                             | 在干净的 Git 仓库中拉取最新提交（`git pull --ff-only`）并按你已保存的档位与选项自动重装                                                                                                                                                                        |
| `agy-codex uninstall [--purge-config]`          | 安全移除由 `agy-codex` 管理的 AGY 插件包与本仓库软链，不误删纯上游安装，默认完整保留 `~/.cospan/trajectories/` 历史轨迹                                                                                                                                        |

底层调度命令（`send`、`ask`、`wait`、`continue`、`observe`、`result`、`cancel`、`restart`、`status`、`config`、`flow`）在 `cospan` 和 `agy-codex` 下均可直接使用。

---

## 自检调用活跃度与额度卫生（`stats`）

装好之后想知道各工作区下 Codex 的调用情况、模型档位开得合不合理？跑一条离线零 Token 命令即可：

```bash
agy-codex stats --days 7
```

它会扫描 `~/.cospan/trajectories/` 中保留的 Codex 任务记录（Cospan 每个工作区默认保留最近 50 条已完结任务），输出：

- 各工作区保留任务数、实时校正状态、只读审计 vs 可写施工占比与 `continue` 次数
- 模型 × 思考档位分布（自动标出高消耗 `max`/`ultra` 或隐式 `inherit`）
- `restricted` 沙盒与静默通知合规率
- 总体及 `continue` 续聊的提示词缓存命中率
- 可读时长统计与针对性档位调优建议

也可以随时在 Antigravity 侧边栏打开 **Cospan** 面板（`Session | All`）实时查看后台任务进度。

---

## 常见问题（FAQ）

- **会修改我自己的 `~/.codex/config.toml` 吗？**
  绝不修改。所有配置保存在 `~/.cospan/config.json` 与 `~/.cospan/agy-codex.json`，静默通知通过每次命令行附加 `-c notify=[]` 实现。
- **如果我的账号使用 API Key、企业网关/自定义 `model_provider`，或者没有 `gpt-6.2-astra` 怎么办？**
  运行 `agy-codex doctor` 即可自动检测 `~/.codex/config.toml`（含 `model_provider` 与 `OPENAI_API_KEY` 状态，绝不读取密钥值）及本机 `~/.codex/models_cache.json`。可直接切换 `agy-codex profile eco`（纯 `sol` 路线），或一条命令写入自定义模型映射：

  ```bash
  agy-codex install --model-map sol=你的常用模型,astra=你的旗舰模型
  ```

  映射会安全合并到 `~/.cospan/config.json` 的 `mappings.codex`。

- **如果我原本已经在用上游 `cospan`（比如还挂着 Claude / DSH）怎么办？**
  `agy-codex install` 会自动识别非 `agy-codex` 管理的上游插件并安全中止，不会静默删除你原有的其他 Harness 技能。确认要切到 Codex 专版时再加 `--force`，或者直接用 `cospan install --host agy --with-agy-rule` 保留其他技能。
- **之前装过 Orca `orchestration` 或旧版 `codex-mcp` 会冲突吗？**
  `agy-codex install` 和 `agy-codex doctor` 会自动做只读冲突扫描并给出明确路径提示，绝不擅自删除你的配置。
- **如何干净卸载？**
  运行 `agy-codex uninstall`（如需同时清理配置可加 `--purge-config`），再重载 Antigravity 即可。卸载会校验归属标记，不会误删纯上游 Cospan 安装或外部 CLI 软链，且始终保留 `~/.cospan/trajectories/`。

---

## 致谢与协议

- 基于 Keli Wen 的开源项目 **[keli-wen/cospan](https://github.com/keli-wen/cospan)** 构建，完整保留其 MIT 版权与核心编排能力。
- 本项目采用 [MIT License](LICENSE) 开源。极小 diff 定制结构与上游同步方法见 [CUSTOMIZATIONS.md](CUSTOMIZATIONS.md)。
