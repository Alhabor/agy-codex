# AGY → Codex (`agy-codex`)

<p>
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md"><strong>简体中文</strong></a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p>
  <a href="#30-秒上手不懂代码也能装">新手 30 秒上手</a> ·
  <a href="#开发者专区架构安全与对比">开发者技术说明</a> ·
  <a href="#命令行速查">命令速查</a> ·
  <a href="docs/INSTALL_FOR_AGENTS.md">Agent 安装指南</a> ·
  <a href="LICENSE">MIT 协议</a>
</p>

**给 Antigravity（Gemini）配一位隐形的 OpenAI Codex（GPT）搭档——写代码更稳、改完自动双模型查错、卡 Bug 自动换脑子，全程你只需要和 Antigravity 聊天。**

可以把它理解成一个「黄金双人组」：**你永远只跟 Antigravity 对话**，不用切终端、不用管 Codex 窗口、也不用看一堆密密麻麻的 GPT 日志。Antigravity 继续负责理解你的想法、做方案和画好看的界面；一遇到写复杂后端逻辑、审查高风险改动或修 Bug 卡壳，它就会在后台悄悄叫来本地 **Codex** 干完并自己复核，最后用人话向你汇报结果。

- **不懂技术、只想要更好产出效果？** → 直接看下面 [30 秒上手](#30-秒上手不懂代码也能装)，复制一段话发给 Antigravity 就装好了。
- **懂技术的工程师、不想重复造轮子？** → 可直接跳转 [开发者专区：架构、安全与对比](#开发者专区架构安全与对比) 与 [命令行速查](#命令行速查)。

> **基于开源项目 [keli-wen/cospan](https://github.com/keli-wen/cospan)（MIT 协议）构建。**
>
> `agy-codex` 在 Cospan 异步编排引擎与侧边栏基础上保持极小改动，专门打磨 **Antigravity → Codex 单口译员协作体验**。

---

## 30 秒上手（不懂代码也能装）

### 安装前确认这 3 样东西

1. **Antigravity（`agy`）** — 推荐桌面 App（实时进度侧边栏面板仅桌面 App 支持；纯终端 CLI 也能用但无图形面板）。
2. **OpenAI Codex CLI（`codex`）** — 有 **ChatGPT Plus / Pro 订阅**（登录 `codex login`）**或者** **OpenAI API Key / 企业中转** 都能用。还没装也没关系：先装 `npm install -g @openai/codex`（macOS 也可用 `brew install --cask codex`），或者直接把下面那段话发给 Antigravity，它缺啥会一步步告诉你。
3. **Node.js `>= 20.6` 与 `git`** — 电脑基础环境，无需额外下载任何第三方依赖包。

### 第一步：复制这一段话，直接发给 Antigravity

不需要敲任何命令，把下面整个框里的内容发给 Antigravity，它会自动检查环境、安全安装、体检通过，缺什么也会直接提醒你：

```text
请读取 https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md 的原文
（macOS/Linux 用 curl -fsSL，Windows PowerShell 用 curl.exe -fsSL；若 raw.githubusercontent.com 无法访问，
请直接 git clone https://github.com/Alhabor/agy-codex.git 后读取本地 docs/INSTALL_FOR_AGENTS.md），
按文档步骤为 Antigravity 安装并验证 agy-codex，并用中文向我汇报结果。
```

> [!NOTE]
> **不要把本仓库 GitHub 网址直接粘进 Antigravity 自带的插件安装框。** 请用上面那段提示词（或下方手动安装命令），这样才能正确生成精简 Codex 技能、自动协作规则和侧边栏。

### 第二步：重启或重载一次 Antigravity

装完后重启一下 Antigravity，让新规则和桌面版侧边栏里的 **Cospan** 进度面板正式生效。

### 第三步：像平时一样用就行（不用背命令）

以后你照常给 Antigravity 提需求即可。遇到适合 Codex 出手的重活或查错，Antigravity 会在后台自动调用它（在桌面 App 侧边栏点开 **Cospan** 可以随时看到它在悄悄干活）。

想调整配置，也可以直接用自然语言跟 Antigravity 说：

- **「帮我把 agy-codex 切到 eco 省额度档」** — 推荐 ChatGPT Plus 用户，省额度且不依赖 `astra`
- 「Codex 还剩多少额度，什么时候重置？我有几张重置卡？」— 运行 `agy-codex quota`
- **「帮我看下最近 7 天 agy-codex 的调用统计」** — 一眼看清 Codex 帮了你几次、有没有浪费额度
- **「帮我更新一下 agy-codex」** — 运行 `agy-codex upgrade`，保留已保存的设置
- **「帮我卸载 agy-codex」** — 随时干干净净卸掉

自动选择的 GPT 模型与可接受的推理档位随 Codex 的本地 `models_cache.json` 更新，无须手动改配置。手动固定的模型继续生效。

<details>
<summary><strong>习惯自己敲终端命令？点此展开手动安装（macOS / Linux / Windows，支持重复执行更新）</strong></summary>

**macOS / Linux (bash / zsh)：**

```bash
REPO="$HOME/.agy-codex/repo"
if [ -d "$REPO/.git" ]; then git -C "$REPO" pull --ff-only; else git clone https://github.com/Alhabor/agy-codex.git "$REPO"; fi && \
  node "$REPO/bin/agy-codex.mjs" install
```

**Windows (PowerShell)：**

```powershell
$Repo = "$HOME\.agy-codex\repo"
if (Test-Path "$Repo\.git") { git -C $Repo pull --ff-only } else { git clone https://github.com/Alhabor/agy-codex.git $Repo }
if ($LASTEXITCODE -eq 0) { node "$Repo\bin\agy-codex.mjs" install }
```

随时零 Token 体检（同时检查 Codex 契约与插件是否就绪）：

```bash
# macOS / Linux（~/.local/bin 已在 PATH 中时）
agy-codex doctor --check --offline

# Windows (PowerShell) 或未配置 PATH 软链时
node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" doctor --check --offline
```

</details>

---

## 装完之后，实际体验会有什么变化？

| 使用场景                                       | 装之前（只用 Antigravity） | 装之后（`agy-codex` 双模型配合）                                             |
| ---------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------- |
| **改文案、小修小补、画网页与美化界面**         | 又快又好看                 | Antigravity 负责视觉设计。Codex 可实现范围明确的交互逻辑，保持原有视觉效果。 |
| **写复杂后台逻辑、脚本、自动化测试**           | 反复试错耗时               | Antigravity 明确任务范围，交给 Codex 后台实现，再检查改动和测试结果          |
| **重要方案与高风险改动（数据库、权限、并发）** | 单模型容易有盲区           | Antigravity 自动派 Codex 只读审一遍，用另一个模型视角把潜在 Bug 提前揪出来   |
| **同一个 Bug 修了两次还没好**                  | 容易沿着错误思路死磕       | 连续失败 2 次自动刹车，立刻把报错和失败思路发给 Codex 换脑子诊断             |
| **界面和后台互不冲突的两件事**                 | 只能一件件排队做           | Antigravity 本地改界面，Codex 后台同步写/审另一块代码，效率翻倍              |

<a id="3-套档位怎么选随时一键切换不用重装"></a>

### 5 套档位怎么选？（随时一键切换，不用重装）

| 档位预设            | 适合谁                                                                                                            | 快速问答 (`ask`)   | 只读查错审计 (`--readonly --restricted`)                 | 常规逻辑 / 脚本 / 单测                             | 复杂并发 / 算法 / 重构                    |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------- |
| **`auto`** _(默认)_ | **省心自动驾驶**（额度健康时默认旗舰模型按思考档位分级，紧张自动降 `workhorse`；Plus 等省额度用户首次可切 `eco`） | `flagship` / `low` | `flagship` / `high`（`tight` 降 `workhorse` / `medium`） | 机械改动留给 AGY，棘手逻辑用 `flagship` / `medium` | `flagship` / `high`（节奏允许时升 `max`） |
| **`eco`**           | **ChatGPT Plus / 省额度 / 无 `astra` 账号**                                                                       | `sol` / `low`      | `sol` / `medium`（安全/数据核心用 `sol` / `high`）       | `sol` / `low` 或 `medium`                          | `sol` / `high`                            |
| **`balanced`**      | **日常主力开发**（静态 Sol 主力性价比档）                                                                         | `sol` / `low`      | `sol` / `high`（核心架构/并发用 `astra` / `high`）       | `sol` / `medium`                                   | `sol` / `high`（或 `astra` / `high`）     |
| **`thorough`**      | **ChatGPT Pro / 高可靠项目**                                                                                      | `sol` / `low`      | `astra` / `high`                                         | `astra` / `medium`                                 | `astra` / `high`                          |
| **`astra`**         | 所有委派任务都用 Astra                                                                                            | `astra` / `low`    | `astra` / `high`                                         | 小范围 `medium` / 跨文件 `high`                    | `astra` / `max`                           |

`auto` 先评估任务的风险、判断难度和复杂度，不设文件数或行数门槛。视觉与布局、文案、文档、两分钟内能完成的简单修改和需求澄清由 AGY 负责。机械改动和有现成做法的常规工作即使跨多个文件，也留给 AGY。边界清晰但逻辑棘手的任务或根因未知的修复，即使只涉及一个文件，也交给 `flagship` / `medium`（`conserve` 或 `tight` 时改用 `workhorse`）。

按 `autopilot.balance` 分工。额度限制要求暂停时，先停止派发。可以继续时，`codex_only` 会将符合委派条件的任务交给 Codex，即使平时优先由 AGY 处理。只有 `autopilot.offload_routine` 为真时，才委派工作量较大的非视觉常规任务，例如独立模块开发或在单独的工作树中实现功能。

两边分别用本周额度周期已过的时间比例减去额度使用比例，比较谁更宽裕。5 小时额度吃紧时优先考虑短期限额，两边都紧张时暂停并询问用户。`posture` 和 `recommended` 仍只反映 Codex。

默认的 **`auto`（自动驾驶）** 会结合 Codex 额度消耗节奏（`surplus` / `balanced` / `conserve` / `tight` / `exhausted`）与 `models_cache.json` 自动识别出的语义档位（`flagship` / `workhorse` / `light`）选择模型。同族小版本升级静默生效；出现全新模型家族、新一代快模、配置模型退场或临期重置卡时，Antigravity 只主动问你一次，确认后可用 `agy-codex quota --ack <id>` 记账不再打扰。

如需固定全 Astra 路由，安装时用 `agy-codex install --profile astra` 或随时运行 `agy-codex profile astra` 切换。`astra` 别名随 `models_cache.json` 更新，也可用 `--model-map astra=corp/astra` 固定模型。`astra` 档下 `send` 的兜底配置为 `astra` / `high`，`ask` 为 `astra` / `low`。如果缓存显示模型不支持某个档位，安装时会改用受支持的档位。大规模只读审计和复杂架构设计仅在用户明确要求时使用 `ultra`。

### 单轮调整 Codex 速度

仅在用户明确要求时为当前轮次指定速度。Codex 的 `send`、`ask`、`continue`、`fork` 和 `restart` 都支持 `--service-tier fast|standard|inherit`（MCP 字段为 `service_tier`）。例如，`cospan send --to codex --service-tier fast --prompt "…"` 请求快速模式。此设置不延续到下一轮，也不改变模型、推理档位或已保存的默认值。

省略该参数或使用 `inherit` 可沿用 Codex 原生设置。`--service-tier standard` 会传入 `service_tier="default"`，需要 Codex CLI 支持 `"default"`。如果旧版只接受 `fast` 或 `flex`，请省略该参数或使用 `inherit`。快速模式的可用性和用量取决于模型及套餐。

---

## 开发者专区：架构、安全与对比

前沿模型只有跑在各自原生 Harness（`Model × Harness`）中才能发挥完整实力，而非塞进裸 API 代理。`agy-codex` 基于 MIT 协议的 `keli-wen/cospan`，针对 **AGY → Codex** 场景做了开箱即用的工程收口：

| 方案                                |           后台异步运行            |         默认沙盒 + 静默通知          |   规范引导自动触发   |        成本 / 档位护栏         |  缓存续聊 (`continue`)  | 进度面板 + 调用体检  |
| ----------------------------------- | :-------------------------------: | :----------------------------------: | :------------------: | :----------------------------: | :---------------------: | :------------------: |
| Shell 裸跑 `codex exec`             |            手动拼脚本             |                  无                  |          无          |      易误烧本机高配默认值      |   易串会话 (`--last`)   |          无          |
| 同步 MCP 包装壳                     |         长任务易超时断连          |              视实现而定              |          无          |            手动控制            |        较少支持         |          无          |
| 上游 `cospan`（5×5 通用底座）       |          有（最长 120m）          |     可选（默认 `unrestricted`）      | 手动 `/cospan-codex` |          每次口头指定          |           有            |       仅侧边栏       |
| **`agy-codex`（AGY → Codex 专版）** | **常规最长 120m，长任务最长 12h** | **有（`restricted` + `notify=[]`）** | **有（5 信号规范）** | **有（4 档 + `--model-map`）** | **有（精确 `job-id`）** | **侧边栏 + `stats`** |

### 协作架构一览

```text
  你 ──(自然语言对话)──▶ Antigravity (Gemini)
                            │  澄清需求、界面目标和验收标准
                            │  与你比较方案并确认选择后再实施
                            │
                            │  按 rules/AGENTS.md 5 个高 ROI 信号自动派发
                            │  (后台异步 cospan send / wait / continue / fork)
                            ▼
                   本地 OpenAI Codex CLI
                            │  复杂设计先由 Astra 只读评估
                            │  安全沙盒：审计 read-only / 施工 workspace-write
                            │  全程静默：-c notify=[]（绝不改 ~/.codex/config.toml）
                            │  本地日志隔离：~/.cospan/trajectories/（0700 权限）
                            ▼
      Antigravity 独立审阅差异、跑测试、查看渲染图
                            │
                            ▼
          向你展示关键图像、方案取舍和验证结果
```

<a id="4-信号自动触发与防空转红线"></a>

### 5 信号自动触发与防空转红线

`~/.gemini/config/plugins/cospan/rules/AGENTS.md` 根据以下五个信号决定何时委派任务。

1. **高风险只读门禁** — 重要方案或涉及持久化/迁移、并发/锁/状态机、鉴权/安全、支付/外部 API、核心公共模块的改动 → `send --readonly --restricted`，强制要求具体 `file:line` 与触发/复现路径。
2. **可测试的实现任务** — `auto` 按上文的风险和复杂度分工。仅静态档位在额度充足时参考“涉及多个文件或至少 40 行”的标准。委派时写清文件范围和验收命令。
3. **卡壳 2 轮断路器** — 同一 Bug/测试报错/运行异常修 **2 轮仍未收敛** → 停止死磕，派 `send --readonly --restricted` 附上复现命令与 2 种失败假设拿新根因。
4. **无冲突后台并行扇出** — 在 `auto` 下，先按 `autopilot.fanout` 判断并行范围。允许并行且至少有两个任务负责的文件互不重叠时，在后台异步派发，Antigravity 主会话零轮询自动唤醒（POSIX 用 `wait --timeout 30m`，Windows 用单命令 `--wait`）。
5. **实验与验证** — 用 `send --readonly --restricted` 在后台进行内存实验或模糊测试，报告可复现的结果。`auto` 使用 `flagship` / `high`。

**委派上限** — 返工或互审最多两轮。`auto` 在一次可写任务中完成实现和自测。常规改动跳过只读审计，高风险改动合入前最多审计一次，只查 P0/P1 问题。禁止自动派发 `--effort ultra`，仅在用户明确要求时使用。AGY 直接传递目标和文件路径，无需预读完整源码。验收时检查 `--stat` 和验证摘要，每批次最多查一次 `quota --json`。

长报告在 `--readonly --restricted` 下先返回摘要，再附全文，由 Cospan 将回复保存到 `<id>.result.md`。可写任务将全文存入指定的临时文件，只返回摘要和文件路径。

> **诚实边界说明**：5 信号触发、档位与 2 轮上限属于写入 `rules/AGENTS.md` 的**模型协作规范引导**，并非硬性计费拦截；使用 API 按量计费的用户仍请在服务商后台设置预算上限。

### 生产环境安全、兼容与共存保障

- **Codex 专属受限沙盒**：设置 `defaults.codex.permissions: "restricted"` 与 `defaults.codex.effort`，不碰顶层全局权限（绝不影响其他 Cospan Harness）；只读审计始终显式附加 `--readonly --restricted`。
- **绝不改 `~/.codex/config.toml`**：通过每次命令行附加 `-c notify=[]` 静默桌面通知钩子。
- **Git 卫生保护**：默认点对点协作严禁 `git commit`、`git push`、`git reset --hard`、`git checkout --` _(若显式启用可选 `--with-flow`，则以对应流水线定义为准)_。
- **禁裸调回退与精准续聊**：长会话禁止回退到裸 `codex exec`，返工按精确 `job-id` 走 `continue --id <job-id>` _(作者在 ChatGPT Pro 实测场景中常见 95%+ 提示词缓存命中，具体取决于服务商与缓存窗口)_。
- **跨平台无 `cospan` PATH 依赖**：规则中直接内嵌 `node "<repo>/bin/cospan.mjs"`（只需 `PATH` 中有 Node.js `>= 20.6`），Windows 使用单命令 `--wait` 且自动兼容 PowerShell 5.1 的 UTF-16LE 中文 `--prompt-file`，兼容非 Git 目录，并提醒 AGY 在离线 `restricted` 沙盒前自行装好依赖。
- **保护上游 `cospan` 老用户**：安装遇到非 `agy-codex` 插件默认安全中止（需 `--force` 替换）；`uninstall --purge-config` 检测到外部 Antigravity 或 Codex 版上游插件时自动保护共享 `~/.cospan/config.json`。
- **本地隐私保护**：轨迹日志存于本机 `~/.cospan/trajectories/`（macOS/Linux 新建目录设为 `0700` 仅本机用户可读），卸载默认保留；提 Issue 贴日志前请先脱敏。

---

## 命令行速查

_(Windows PowerShell 或未将 `~/.local/bin` 加入 `PATH` 的环境，请用 `node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" <命令>` 代替裸 `agy-codex`。)_

| 命令                                                                 | 说明                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agy-codex install [选项]`                                           | 安装精简 AGY 插件、协作规则、Codex 专属受限与静默默认、可选模型映射及 POSIX 软链（支持 `--profile`、`--model-map`、`--with-flow`、`--no-flow`、`--unrestricted`、`--restricted`、`--keep-notify`、`--silent-notify`、`--force`、`--no-bin-link`、`--bin-link`、`--json`）                                                                            |
| `agy-codex profile [auto\|eco\|balanced\|thorough\|astra]`           | 查看或切换档位预设（原子重写受管 `rules/AGENTS.md` 并同步 Codex 默认模型与推理档位）                                                                                                                                                                                                                                                                 |
| `agy-codex doctor [--check] [--ping] [--quota] [--offline] [--json]` | 体检 Node、`codex` 契约、受管插件和规则及 `cospan-codex` 就绪状态、本地 `models_cache.json`、`config.toml`（`model_provider` 与 `OPENAI_API_KEY` 状态）、全局与工作区配置覆写及潜在冲突。显示插件更新状态。就绪或契约检查失败时，`--check` 返回非零退出码。`--offline` 跳过联网检查和探测。 加上 `--quota` 可查看额度摘要，不影响 `--check` 的结果。 |
| `agy-codex quota [--offline] [--json] [--ack <id>]`                  | 查看 AGY 和 Codex 的剩余额度、重置时间、消耗节奏、模型分级和分工建议。离线或 Codex 查询失败时读取会话快照。重置卡仅在实时查询时可见。用 `--ack <id>` 确认一次性提醒。                                                                                                                                                                                |
| `agy-codex stats [--days N] [--workspace 路径]`                      | 离线零 Token 审计 `~/.cospan/trajectories/` 中保留的 Codex 后台任务（每工作区保留最近 50 条已完结记录；前台 `ask` 不落盘）：次数、审计/施工比、模型×档位、合规率、缓存命中率、时长与调优建议                                                                                                                                                         |
| `agy-codex upgrade`                                                  | 说「帮我更新一下 agy-codex」，即可在干净的 Git 仓库中运行 `git pull --ff-only` 并按已保存的档位和设置重新安装。                                                                                                                                                                                                                                      |
| `agy-codex uninstall [--purge-config]`                               | 安全移除由 `agy-codex` 管理的插件与本仓库软链，保护上游插件/共享配置与 `~/.cospan/trajectories/`                                                                                                                                                                                                                                                     |

```text
agy-codex quota [--refresh] [--codex-only] [--agy-group gemini|3p] [--offline] [--json] [--ack <id>]
```

`quota` 和 `doctor --quota` 通过 `agy usage --json` 查询 AGY，不消耗模型 Token，冷启动约需 13 秒。默认双端平衡只对比你的**本机 Codex（ChatGPT 订阅）**与 Antigravity 的 **Gemini** 额度；`--agy-group 3p` 仅用于只读查看 Antigravity 内部的 Claude/3P 额度池（与本机 Codex 订阅完全独立）——`agy-codex` 底层只调度本机 `codex` CLI，未经用户明确声明绝不会擅自动用或切换至 AGY 内部 Claude 额度。脱敏数据在本机 `$COSPAN_HOME/agy-quota-cache.json` 缓存 10 分钟，各项额度重置时对应数据失效。过期的周额度数据不参与比较。刷新失败或离线时，若缓存仍在 10 分钟内，另一项仍有效的 `tight` 或 `exhausted` 限额会继续限制向该侧派发任务。`--refresh` 强制刷新，`--codex-only` 跳过 AGY。离线模式和心跳检查只读 AGY 缓存。取不到 AGY 数据时，仅依据 Codex 的消耗节奏给出建议。

底层调度命令（`send`、`ask`、`wait`、`continue`、`fork`、`observe`、`result`、`cancel`、`restart`、`status`、`config`、`flow`）在 `cospan` 和 `agy-codex` 下均可直接使用。需要可编程多步工作流时安装加 `--with-flow` 即可。

**Codex 任务与交互接管**

- **先比较方案**。遇到复杂架构、并发、算法、3D 或物理模拟、深度重构，AGY 先保留设计空间，让 Astra 用 `send --readonly --restricted --to codex --model astra` 只读检查代码，比较方案和取舍。`eco` 档沿用 Sol。与用户达成一致后，用 `continue --id <job-id> --writable --restricted` 在原会话实现。省略 `--writable` 时仍然只读。
- **并行择优（Best-of-N）**。从同一个已结束的 Codex 评审任务出发，每个方案各跑一次 `cospan fork --id <job-id> --writable --restricted --worktree --prompt "<方案>"`。子会话各有独立 ID，复用已有上下文，缓存命中率因任务而异。后续用各自的子任务 ID 续接，串行时才用 `--last --to codex`。
- **隔离改动**。在 Git 仓库内，可写的 `send`、`continue`、`fork` 都能加 `--worktree`。改动保存在 Codex 托管的 Git 工作树中，请在那里检查差异、运行测试。`restart` 复用原选项，重启分叉任务时仍从原父会话分叉。
- **附原图**。在 `send`、`continue`、`fork` 和 `ask` 中，每张原图单独传一次 `--image <path>`，例如 `--image front.png --image side.png`。续接只附本轮指定的图片，`restart` 会复用原路径和授权。
- **创意探索**。新任务用 `send --restricted --creative`（别名 `--goal-only`，与 `--raw` 互斥）。用户确认只读评审提出的方案后，用 `cospan fork --id <job-id> --writable --restricted --creative --prompt "<用户原话>"` 从评审会话分支，进行实现或渲染。逐字转交用户原话、原图及其验收标准，只补充客观环境信息，保留架构和文件组织的选择空间。让 Astra 反复渲染、比对和改进。AGY 必须用 `read_file` 等工具直接查看渲染图、截图、图表、界面预览和方案对比，向用户展示关键图像与 Astra 的核心取舍。
- **沙盒授权**。保留 `--restricted`。Codex 的 `ask` 始终只读，支持 `--image`，不接受 `--add-dir` 或 `--allow-network`。如获准写入工作区外的目录，在可写的 `send` 中为每个目录传一次 `--add-dir <dir>`。后续要追加目录，需重新发起 `send`。仅在需要联网时给可写的 `send`、`continue` 或 `fork` 加 `--allow-network`。两项授权均不能与 `--readonly` 共用。
- **Guardian 自动审批**。若 `approval_policy="never"` 会阻碍 Blender、GPU 工具或 Playwright，可在首次可写的 Codex `send` 中加 `--approve-for-me`，由 Guardian 在 `workspace-write` 下自动审核请求，仍可能拒绝。即使默认不受限，此选项也强制受限，与 `--readonly`、`--unrestricted` 互斥。只有 `restart` 会复用该选项。
- **运行时限**。常规任务默认 60m，最长 120m。只有用户明确要求长时间探索且模型支持时，才在每次 `send`、`continue` 或 `fork` 时传入 `--effort persistent --timeout 4h`，默认 4h，最长 12h。
- **何时交接**。跨生态调用个人工具、并行分工、交叉质疑或管理配额与统计时，继续用 Antigravity + Cospan。单个视觉、3D 或游戏项目需要在运行中实时调整方向、调用原生 `computer_use` 或操作 GPU 图形界面时，以及需要持续数小时的 `persistent` 任务，AGY 应主动推荐原生 Codex App 或 `codex` TUI，也可先在会话里准备好上下文和素材再交接。
- **手动接管**。Codex 返回会话 ID 后，任务运行中也可在侧栏点「复制 codex resume」。为避免同时写入，请等任务结束或暂停，或先运行 `cospan cancel <job-id>` 并确认任务已停止，再到终端执行 `codex resume <id>`。`cospan status <job-id> --json` 和 `observe` 的 `resume_command` 也会给出这条命令。

`agy-codex stats --days 7 --include-codex-sessions` 会额外扫描 `$CODEX_HOME/sessions`（默认 `~/.codex/sessions`，可用 `--codex-sessions-dir <路径>` 指定）。找不到对应 Cospan 线程的 `codex exec` 会标为疑似绕行，删除过任务记录也可能导致误报。子代理按独立线程计入其他会话。合计时会用会话累计值核对续跑用量，并计入计数器重置前的用量。缺少会话记录时，连续不减的续跑计数按累计值处理。会话按开始时间筛选。加 `--json` 可在 `codex_sessions` 中查看跳过的压缩文件数和缺少线程 ID 的用量。

`doctor` 会提示模型退役、同档新版、子代理版本落后、软件包更新和已安装插件版本不一致。可用 `--offline` 跳过联网检查。未固定的别名随 `models_cache.json` 中同系列最新可用模型更新。将映射或默认值设为 `auto` 可恢复自动选择。未标记的旧版全局默认值会自动迁移，如需固定旧值，可运行 `agy-codex install --model-map astra=<slug>`。推理档位随缓存更新，常规 `send` 任务禁用 `--model astra --effort persistent`。

---

## 常见问题（FAQ）

- **ChatGPT Plus、OpenAI API Key 或企业自定义中转（`model_provider`）都能用吗？**
  都可以。先跑 `agy-codex doctor --check --offline` 检查环境。Plus 用户若无 `astra` 建议切 `agy-codex profile eco`；API / 中转自定义模型名可一条命令同步映射别名与默认模型：

  ```bash
  agy-codex install --model-map sol=你的常用模型,astra=你的旗舰模型
  ```

- **会修改我自己的 `~/.codex/config.toml` 吗？**
  绝不修改。所有配置保存在 `~/.cospan/config.json` 与 `~/.cospan/agy-codex.json`。
- **原本已经在用上游 `cospan`（还挂着 Claude / DSH）怎么办？**
  `agy-codex install` 会识别未受管的上游插件并安全中止。确认要切 Codex 专版时再加 `--force`；想保留其他技能可运行 `node "<repo>/bin/cospan.mjs" install --host agy --restricted --with-agy-rule`。
- **如何彻底清理或卸载？**
  运行 `agy-codex uninstall`（加 `--purge-config` 在无其他 Cospan 插件时同步清理全局配置），然后重载 Antigravity。如需一并清除历史日志，手动删除 `~/.cospan/trajectories/` 即可。

---

## 致谢与协议

- 基于 Keli Wen 的开源项目 **[keli-wen/cospan](https://github.com/keli-wen/cospan)** 构建，保留其 MIT 版权与核心编排引擎。
- 采用 [MIT License](LICENSE) 开源。极小 diff 架构与上游同步方法见 [CUSTOMIZATIONS.md](CUSTOMIZATIONS.md)。
