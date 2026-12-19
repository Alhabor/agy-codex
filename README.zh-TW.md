# AGY → Codex (`agy-codex`)

<p>
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md"><strong>繁體中文</strong></a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p>
  <a href="#30-秒快速上手不會寫程式也能裝">新手 30 秒上手</a> ·
  <a href="#給工程師架構安全與比較">工程師技術說明</a> ·
  <a href="#常用指令速查">指令速查</a> ·
  <a href="docs/INSTALL_FOR_AGENTS.md">Agent 安裝指南</a> ·
  <a href="LICENSE">MIT 授權</a>
</p>

**替 Antigravity（Gemini）配上一位隱形的 OpenAI Codex（GPT）搭檔——產出更穩、改完自動雙模型把關、卡 Bug 自動換腦袋，全程你只需要和 Antigravity 聊天。**

可以把它想像成雙人拍檔：**你只需要像平常一樣跟 Antigravity 對話**，不用切換終端機、不用管 Codex 視窗，也不用讀一大串 GPT 原始日誌。Antigravity 負責釐清需求、規劃與美化介面；遇到複雜後端邏輯、高風險程式碼審查或修 Bug 卡關時，它會在背景默默請本機 **Codex** 處理並親自驗收，最後用清楚的白話向你回報。

- **沒有技術背景、只想要更好的產出結果？** → 直接看下方 [30 秒快速上手](#30-秒快速上手不會寫程式也能裝)，只要複製一段話貼給 Antigravity 就能裝好。
- **懂技術的工程師、不想重複造輪子？** → 可直接跳轉 [給工程師：架構、安全與比較](#給工程師架構安全與比較) 與 [常用指令速查](#常用指令速查)。

> **基於開源專案 [keli-wen/cospan](https://github.com/keli-wen/cospan)（MIT 授權）打造。**
>
> `agy-codex` 在 Cospan 非同步編排引擎與側邊欄之上保持極小差異，專注打磨 **Antigravity → Codex 單一窗口協作體驗**。

---

## 30 秒快速上手（不會寫程式也能裝）

### 安裝前先確認 3 件事

1. **Antigravity（`agy`）** — 建議使用桌面版 App（即時進度側邊欄僅支援桌面 App；純終端 CLI 也能用但沒有圖形面板）。
2. **OpenAI Codex CLI（`codex`）** — 支援 **ChatGPT Plus / Pro 訂閱**（`codex login`）**或** **OpenAI API Key / 企業自訂中轉**。還沒安裝也沒關係：可用 `npm install -g @openai/codex`（macOS 也可用 `brew install --cask codex`），或直接把下面那段話貼給 Antigravity，它會一步步告訴你缺了什麼。
3. **Node.js `>= 20.6` 與 `git`** — 常見免費基礎工具，不需下載額外執行期套件。

### 第一步：複製這段話，直接貼給 Antigravity

不需要自己敲指令，直接傳給 Antigravity，它會自動檢查環境、安全安裝、跑完驗證，缺任何工具都會直接提醒你：

```text
請讀取 https://raw.githubusercontent.com/Alhabor/agy-codex/main/docs/INSTALL_FOR_AGENTS.md 的原文
（macOS/Linux 用 curl -fsSL，Windows PowerShell 用 curl.exe -fsSL；若無法連線至 raw.githubusercontent.com，
請直接 git clone https://github.com/Alhabor/agy-codex.git 後讀取本機 docs/INSTALL_FOR_AGENTS.md），
依照指南為 Antigravity 安裝並驗證 agy-codex，並以繁體中文向我回報結果。
```

> [!NOTE]
> **請勿直接將此 GitHub 網址貼進 Antigravity 原生外掛安裝器。** 請使用上方提示詞（或下方手動安裝指令），才能正確產生精簡 Codex 技能、自動協作規則與側邊欄設定。

### 第二步：重新載入或重啟 Antigravity

重啟一次 Antigravity，新的協作規範與桌面版側邊欄的 **Cospan** 進度面板就會生效。

### 第三步：照平常的方式對話即可（不用背指令）

之後像平常一樣向 Antigravity 提需求即可。遇到適合 Codex 出手的重型任務或審查，Antigravity 會在背景自動指派它（桌面版側邊欄可隨時打開 **Cospan** 查看進度）。

想切換設定也可以直接用口語告訴 Antigravity：

- **「幫我把 agy-codex 切換到 eco 省額度模式」** — 推薦 ChatGPT Plus 用戶，省額度且不依賴 `astra`
- 「Codex 還剩多少額度，什麼時候重設？我有幾張重置卡？」— 執行 `agy-codex quota`
- **「幫我看看最近 7 天 agy-codex 的呼叫統計」** — 查看 Codex 幫了多少次、額度使用是否合理
- **「幫我更新一下 agy-codex」** — 執行 `agy-codex upgrade`，保留已儲存的設定
- **「幫我移除 agy-codex」** — 隨時乾淨移除

自動選擇的 GPT 模型與可用的推理等級會跟著 Codex 的本機 `models_cache.json` 更新，無須手動改設定。手動指定的模型繼續生效。

<details>
<summary><strong>習慣手動執行終端機指令？展開檢視（macOS / Linux / Windows，可重複執行更新）</strong></summary>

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

隨時零 Token 檢查（同時確認 Codex CLI 契約與外掛就緒狀態）：

```bash
# macOS / Linux（~/.local/bin 已在 PATH 時）
agy-codex doctor --check --offline

# Windows (PowerShell) 或未設定 PATH 連結時
node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" doctor --check --offline
```

</details>

---

## 安裝後，體驗有什麼差別？

| 使用情境                                   | 安裝前（單靠 Antigravity） | 安裝後（`agy-codex` 雙模型協作）                                         |
| ------------------------------------------ | -------------------------- | ------------------------------------------------------------------------ |
| **改文案、小修補、網頁排版與視覺設計**     | 快速美觀                   | Antigravity 負責視覺設計。Codex 可實作範圍明確的互動邏輯，維持原有外觀。 |
| **複雜後端邏輯、腳本、自動化測試**         | 容易反覆試錯耗時           | Antigravity 界定工作範圍，交給 Codex 在背景實作，再檢視變更與測試結果    |
| **高風險方案與異動（資料庫、權限、併發）** | 單一模型易有盲點           | Antigravity 自動派發唯讀沙盒 Codex 審查，在交付前抓出實質缺陷            |
| **同一個 Bug 修兩次還沒解決**              | 容易陷入錯誤假設迴圈       | 連續失敗 2 次自動煞車，立即請 Codex 用乾淨視角重新診斷根因               |
| **互不衝突的兩項工作（前端 + 後端）**      | 只能逐項排隊處理           | Antigravity 本機改介面，Codex 背景同步建置或審查後端                     |

<a id="3-種模式預設隨時一鍵切換免重裝"></a>

### 5 種模式預設（隨時一鍵切換，免重裝）

| 模式                | 適合對象                                                                                                    | 快速問答 (`ask`)   | 唯讀審查 (`--readonly --restricted`)                     | 一般邏輯 / 腳本 / 測試                               | 複雜併發 / 演算法 / 重構                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------ | -------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------- |
| **`auto`** _(預設)_ | **省心自動駕駛**（額度健康時預設旗艦模型依思考層級分級，吃緊自動降 `workhorse`；Plus 使用者首次可選 `eco`） | `flagship` / `low` | `flagship` / `high`（`tight` 降 `workhorse` / `medium`） | 機械式修改留給 AGY，棘手邏輯用 `flagship` / `medium` | `flagship` / `high`（節奏允許時升 `max`） |
| **`eco`**           | **ChatGPT Plus / 省額度 / 無 `astra` 權限**                                                                 | `sol` / `low`      | `sol` / `medium`（安全/資料核心用 `sol` / `high`）       | `sol` / `low` 或 `medium`                            | `sol` / `high`                            |
| **`balanced`**      | **日常主力開發**（靜態 Sol 綜合性價比模式）                                                                 | `sol` / `low`      | `sol` / `high`（關鍵架構/併發用 `astra` / `high`）       | `sol` / `medium`                                     | `sol` / `high`（或 `astra` / `high`）     |
| **`thorough`**      | **ChatGPT Pro / 高可靠專案**                                                                                | `sol` / `low`      | `astra` / `high`                                         | `astra` / `medium`                                   | `astra` / `high`                          |
| **`astra`**         | 所有委派工作都用 Astra                                                                                      | `astra` / `low`    | `astra` / `high`                                         | 小範圍 `medium` / 跨檔案 `high`                      | `astra` / `max`                           |

`auto` 先評估工作的風險、判斷難度與複雜度，不設檔案數或行數門檻。視覺設計與版面配置、文案、文件、兩分鐘內能完成的簡單修改及需求釐清由 AGY 負責。機械式修改與有既定做法的例行工作即使跨多個檔案，也留給 AGY。範圍明確但邏輯棘手的工作，或根因不明的問題修復，即使只涉及一個檔案，也交給 `flagship` / `medium`（`conserve` 或 `tight` 時改用 `workhorse`）。

依 `autopilot.balance` 分工。額度限制要求暫停時，先停止派發。可以繼續時，`codex_only` 會將符合委派條件的工作交給 Codex，即使平常優先由 AGY 處理。只有 `autopilot.offload_routine` 為真時，才委派工作量較大的非視覺例行工作，例如開發獨立模組或在個別工作樹中實作功能。

雙方各以每週額度週期已過的時間比例減去額度使用比例，比較哪一方較有餘裕。5 小時額度吃緊時優先考量短期限額，雙方都吃緊時暫停並詢問使用者。`posture` 和 `recommended` 仍只反映 Codex。

預設的 **`auto`（自動駕駛）** 會依 Codex 額度消耗節奏（`surplus` / `balanced` / `conserve` / `tight` / `exhausted`）與 `models_cache.json` 自動歸類的語意角色（`flagship` / `workhorse` / `light`）選擇模型，僅在出現新模型家族、新一代快模、模型退役或臨期重置卡時主動詢問一次（可用 `agy-codex quota --ack <id>` 確認）。安裝時使用 `agy-codex install --profile astra`，安裝後可用 `agy-codex profile astra` 切換。`astra` 別名會隨 `models_cache.json` 更新，也可用 `--model-map astra=corp/astra` 固定模型。未指定時，`astra` 模式的 `send` 預設為 `astra` / `high`，`ask` 為 `astra` / `low`。若快取顯示模型不支援某個等級，安裝時會改用支援的等級。大型唯讀審查與複雜架構設計僅在使用者明確要求時使用 `ultra`。

### 單次調整 Codex 速度

僅在使用者明確要求時為當前回合指定速度。Codex 的 `send`、`ask`、`continue`、`fork` 和 `restart` 都支援 `--service-tier fast|standard|inherit`（MCP 欄位為 `service_tier`）。例如，`cospan send --to codex --service-tier fast --prompt "…"` 會要求使用快速模式。這項設定不會沿用到下一回合，也不會變更模型、推理層級或已儲存的預設值。

省略參數或使用 `inherit` 即可沿用 Codex 原生設定。`--service-tier standard` 會傳入 `service_tier="default"`，需要 Codex CLI 支援 `"default"`。若舊版僅接受 `fast` 或 `flex`，請省略參數或使用 `inherit`。快速模式的可用性與用量取決於模型和訂閱方案。

---

## 給工程師：架構、安全與比較

前沿模型在原生 Harness（`Model × Harness`）中表現最佳。`agy-codex` 在 `keli-wen/cospan` 上做極小差異封裝，提供開箱即用的 **AGY → Codex** 工程基線：

| 方案                           |            背景非同步執行             |         預設沙盒 + 靜默通知          |   規範引導自動觸發   |         成本 / 模型護欄          |  精準續聊 (`continue`)  | 進度面板 + 統計體檢  |
| ------------------------------ | :-----------------------------------: | :----------------------------------: | :------------------: | :------------------------------: | :---------------------: | :------------------: |
| Shell 裸跑 `codex exec`        |              手動拼腳本               |                  無                  |          無          |        易誤用本機高配預設        |   易串會話 (`--last`)   |          無          |
| 同步 MCP 包裝                  |           長任務易逾時斷線            |              視實作而定              |          無          |             手動控制             |        較少支援         |          無          |
| 上游 `cospan`（5×5 通用）      |            有（最長 120m）            |     可選（預設 `unrestricted`）      | 手動 `/cospan-codex` |           每次口頭指定           |           有            |       僅側邊欄       |
| **`agy-codex`（AGY → Codex）** | **一般最長 120m，長時間探索最長 12h** | **有（`restricted` + `notify=[]`）** | **有（5 訊號規範）** | **有（4 預設 + `--model-map`）** | **有（精準 `job-id`）** | **側邊欄 + `stats`** |

### 核心架構

```text
  你 ──(自然語言對話)──▶ Antigravity (Gemini)
                            │  釐清需求、介面目標與驗收標準
                            │  與你比較方案並確認選擇後再實作
                            │
                            │  依 rules/AGENTS.md 5 個高 ROI 訊號自動派發
                            │  (背景非同步 cospan send / wait / continue / fork)
                            ▼
                   本機 OpenAI Codex CLI
                            │  複雜設計先由 Astra 進行唯讀評估
                            │  安全沙盒：審查 read-only / 實作 workspace-write
                            │  背景靜默：-c notify=[]（絕不修改 ~/.codex/config.toml）
                            │  本機日誌隔離：~/.cospan/trajectories/（0700 權限）
                            ▼
    Antigravity 獨立審查差異、執行測試並檢視算圖結果
                            │
                            ▼
          向你展示關鍵圖像、方案取捨與驗證結果
```

<a id="4-訊號自動觸發防空轉紅線與安全保障"></a>

### 5 訊號自動觸發、防空轉紅線與安全保障

1. **高風險審查** — 持久化、併發、權限、付款、外部 API 或共用核心模組的設計與變更使用 `send --readonly --restricted`。
2. **可驗證的實作** — `auto` 依前述風險與複雜度分工。只有靜態模式在額度充足時才參考「涉及多個檔案或至少 40 行」的標準。委派時列明檔案範圍和驗收指令。
3. **診斷** — 同一問題修復失敗兩次後，附上重現指令與兩個失敗的假設，改請 Codex 進行唯讀診斷。
4. **平行執行** — 工作負責的檔案互不重疊且 `autopilot.fanout` 允許時，`auto` 才會平行派發。
5. **實驗與驗證** — 用 `send --readonly --restricted` 在背景於記憶體中進行實驗或模糊測試，回報可重現的結果。`auto` 使用 `flagship` / `high`。

- **委派上限** — 返工或交互審查最多兩輪。`auto` 在一次可寫入的工作中完成實作與自我驗證。一般變更略過唯讀審查，高風險變更合併前最多審查一次，只查 P0/P1 問題。禁止自動派發 `--effort ultra`，僅在使用者明確要求時使用。AGY 無須預讀整份原始碼，驗收時檢視 `--stat` 與驗證摘要。
- 長篇報告在 `--readonly --restricted` 模式下先回傳摘要，再附全文，由 Cospan 將回覆儲存至 `<id>.result.md`。允許寫入時，將全文存入指定的暫存檔，只回傳摘要和檔案路徑。
- **誠實邊界**：觸發條件、模式與 2 輪上限皆屬 `rules/AGENTS.md` 的模型規範引導，並非強制計費攔截；API 計費使用者請另於服務商後台設定預算上限。
- **安全與共存保證**：設定 `defaults.codex.permissions: "restricted"` 與 `defaults.codex.effort`（不影響其他 Cospan Harness）；唯讀審查固定帶 `--readonly --restricted`；規則內嵌 `node "<repo>/bin/cospan.mjs"`（無須設定 `cospan` PATH）；Windows 採用單指令 `--wait` 且相容 PowerShell 5.1 UTF-16LE 中文 `--prompt-file`；保護未受管上游 Cospan 外掛與共享設定；軌跡目錄於 POSIX 設為 `0700`（提 Issue 前請先遮罩敏感路徑與內容）。

---

## 常用指令速查

_(Windows PowerShell 或未將 `~/.local/bin` 加入 `PATH` 時，請以 `node "$HOME/.agy-codex/repo/bin/agy-codex.mjs" <指令>` 取代 `agy-codex`。)_

| 指令                                                                 | 說明                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agy-codex install [選項]`                                           | 安裝精簡外掛、規則、Codex 專屬沙盒與靜默預設、模型映射與 POSIX 連結（`--profile`、`--model-map`、`--with-flow`、`--no-flow`、`--unrestricted`、`--restricted`、`--keep-notify`、`--silent-notify`、`--force`、`--no-bin-link`、`--bin-link`、`--json`）                                         |
| `agy-codex profile [auto\|eco\|balanced\|thorough\|astra]`           | 查看或切換模式（同步更新 `rules/AGENTS.md` 與 Codex 預設模型及推理層級）                                                                                                                                                                                                                        |
| `agy-codex doctor [--check] [--ping] [--quota] [--offline] [--json]` | 檢查 Node、`codex` 契約、外掛及規則就緒狀態、本機 `models_cache.json`、`config.toml`（含 `model_provider` 與 `OPENAI_API_KEY` 狀態）與衝突路由。顯示外掛更新狀態。`--check` 檢查失敗時回傳非零退出碼。`--offline` 略過網路檢查與探測。 加上 `--quota` 可查看額度摘要，不影響 `--check` 的結果。 |
| `agy-codex quota [--offline] [--json] [--ack <id>]`                  | 查看 AGY 和 Codex 的剩餘額度、重設時間、消耗節奏、模型角色及分工建議。離線或 Codex 查詢失敗時讀取工作階段快照。只有即時查詢能顯示重置卡。用 `--ack <id>` 確認一次性提醒。                                                                                                                       |
| `agy-codex stats [--days N] [--workspace 路徑]`                      | 零 Token 離線統計 `~/.cospan/trajectories/` 保留之 Codex 背景任務（每工作區最多保留 50 筆已結束紀錄）                                                                                                                                                                                           |
| `agy-codex upgrade`                                                  | 說「幫我更新一下 agy-codex」，即可在乾淨的 Git 目錄執行 `git pull --ff-only`，並沿用已儲存的模式與設定重新安裝。                                                                                                                                                                                |
| `agy-codex uninstall [--purge-config]`                               | 安全移除受管外掛與連結，保護上游安裝/共享設定與 `~/.cospan/trajectories/`                                                                                                                                                                                                                       |

```text
agy-codex quota [--refresh] [--codex-only] [--agy-group gemini|3p] [--offline] [--json] [--ack <id>]
```

`quota` 和 `doctor --quota` 透過 `agy usage --json` 查詢 AGY，不消耗模型 Token，冷啟動約需 13 秒。預設雙端平衡只對比你的**本機 Codex（ChatGPT 訂閱）**與 Antigravity 的 **Gemini** 額度；`--agy-group 3p` 僅用於只讀查看 Antigravity 內部的 Claude/3P 額度池（與本機 Codex 訂閱完全獨立）——`agy-codex` 底層只排程本機 `codex` CLI，未經使用者明確聲明絕不會擅自動用或切換至 AGY 內部 Claude 額度。移除敏感資訊後，資料會在本機 `$COSPAN_HOME/agy-quota-cache.json` 快取 10 分鐘，各項額度重設時對應資料即失效。過期的每週額度資料不參與比較。更新失敗或離線時，若快取仍在 10 分鐘內，另一項仍有效的 `tight` 或 `exhausted` 限額會繼續限制派往該方的工作量。`--refresh` 強制更新，`--codex-only` 略過 AGY。離線模式與心跳檢查只讀取 AGY 快取。無法取得 AGY 資料時，僅依 Codex 的消耗節奏提供建議。

底層調度指令（`send`、`ask`、`wait`、`continue`、`fork`、`observe`、`result`、`cancel`、`restart`、`status`、`config`、`flow`）於 `cospan` 與 `agy-codex` 皆可使用；需要可編程工作流可於安裝時加 `--with-flow`。

**Codex 工作與互動接手**

- **先比較方案**。遇到複雜架構、併發、演算法、3D 或物理模擬、深度重構，AGY 先保留設計空間，請 Astra 用 `send --readonly --restricted --to codex --model astra` 以唯讀模式檢視程式碼，分析各方案的取捨。`eco` 沿用 Sol。與使用者達成共識後，使用 `continue --id <job-id> --writable --restricted` 在原工作階段實作。省略 `--writable` 時仍為唯讀。
- **平行評選（Best-of-N）**。從同一個已結束的 Codex 審查工作出發，每個方案各執行一次 `cospan fork --id <job-id> --writable --restricted --worktree --prompt "<方案>"`。各分支都有獨立的工作階段 ID，沿用既有脈絡，快取命中率因工作而異。後續使用各自的子工作 ID，只有循序執行時才用 `--last --to codex`。
- **隔離變更**。在 Git 儲存庫內，可寫入的 `send`、`continue`、`fork` 都能加上 `--worktree`。變更儲存在 Codex 管理的 Git 工作樹，請在該處檢查差異並執行測試。`restart` 沿用原選項，重新啟動分支工作時仍從原本的父工作階段分支。
- **附上原圖**。在 `send`、`continue`、`fork` 和 `ask` 中，每張原圖各用一次 `--image <path>`，例如 `--image front.png --image side.png`。續接只會附上這一輪指定的圖片，`restart` 會沿用原始路徑與授權。
- **創意探索**。新任務使用 `send --restricted --creative`（別名 `--goal-only`，與 `--raw` 互斥）。使用者確認唯讀審查提出的方案後，用 `cospan fork --id <job-id> --writable --restricted --creative --prompt "<使用者原話>"` 從審查對話建立分支，進行實作或算圖。逐字轉交使用者的原話、原圖與驗收標準，只補充客觀環境資訊，保留架構和檔案組織方式的選擇空間。讓 Astra 反覆算圖、比對和改進。AGY 必須用 `read_file` 等工具直接檢視算圖結果、螢幕擷取畫面、圖表、介面預覽與方案比較，向使用者展示關鍵圖像與 Astra 的主要取捨。
- **沙箱授權**。保留 `--restricted`。Codex 的 `ask` 一律唯讀，支援 `--image`，不接受 `--add-dir` 或 `--allow-network`。若獲准寫入工作區外的目錄，請在可寫入的 `send` 中為每個目錄指定一次 `--add-dir <dir>`。之後要新增目錄，需重新執行 `send`。只有需要連網時才在可寫入的 `send`、`continue` 或 `fork` 加上 `--allow-network`。兩項授權皆不可搭配 `--readonly`。
- **Guardian 自動審核**。若 `approval_policy="never"` 會阻礙 Blender、GPU 工具或 Playwright，可在首次可寫入的 Codex `send` 加上 `--approve-for-me`，由 Guardian 在 `workspace-write` 下自動審核請求，仍可能拒絕。即使預設不受限，此選項也會強制使用受限模式，與 `--readonly`、`--unrestricted` 互斥。只有 `restart` 會沿用此選項。
- **執行時限**。一般工作預設 60m，最長 120m。只有使用者明確要求長時間探索且模型支援時，才在每次 `send`、`continue` 或 `fork` 時指定 `--effort persistent --timeout 4h`，預設 4h，最長 12h。
- **何時交接**。跨生態系使用個人工具、平行分工、交叉檢驗或管理額度與統計時，繼續使用 Antigravity + Cospan。單一視覺、3D 或遊戲專案需要在執行中即時調整方向、使用原生 `computer_use` 或操作 GPU 圖形介面時，以及需要持續數小時的 `persistent` 工作，AGY 應主動推薦原生 Codex App 或 `codex` TUI，也可先在工作階段準備好脈絡與素材再交接。
- **手動接手**。Codex 提供工作階段 ID 後，即使工作仍在執行，也可在側邊欄按一下「複製 codex resume」。為避免同時寫入，請等工作結束或暫停，或先執行 `cospan cancel <job-id>` 並確認工作已停止，再到終端機執行 `codex resume <id>`。`cospan status <job-id> --json` 和 `observe` 的 `resume_command` 也會提供這項指令。

`agy-codex stats --days 7 --include-codex-sessions` 會額外掃描 `$CODEX_HOME/sessions`（預設為 `~/.codex/sessions`，可用 `--codex-sessions-dir <路徑>` 指定）。找不到對應 Cospan 執行緒的 `codex exec` 會標示為可能繞過 Cospan，刪除過工作紀錄也可能造成誤判。子代理依獨立執行緒計入其他工作階段。合計時會用工作階段的累計值核對續跑用量，並計入計數器重設前的用量。缺少工作階段紀錄時，連續未下降的續跑計數視為累計值。工作階段依開始時間篩選。加上 `--json` 可在 `codex_sessions` 查看略過的壓縮檔數量及缺少執行緒 ID 的用量。

`doctor` 會提示模型退役、同級新版、子代理版本落後、套件更新及已安裝的外掛版本不符。使用 `--offline` 可略過網路檢查。未固定的別名會跟隨 `models_cache.json` 中同系列最新可用的模型。將對應或預設值設為 `auto` 即可恢復自動選擇。未標記的舊版全域預設值會自動移轉，若要固定舊值，可執行 `agy-codex install --model-map astra=<slug>`。推理層級隨快取更新，一般 `send` 工作請勿使用 `--model astra --effort persistent`。

---

## 常見問題（FAQ）

- **ChatGPT Plus、OpenAI API Key 或企業自訂 `model_provider` 都能用嗎？**
  可以。Plus 無 `astra` 可切 `agy-codex profile eco`；API / 中轉自訂模型可用 `agy-codex install --model-map sol=<常用模型>,astra=<旗艦模型>` 一次設定別名與預設模型。
- **會改動 `~/.codex/config.toml` 嗎？**
  絕不修改。
- **原本就在用上游 `cospan` 怎麼辦？**
  `agy-codex install` 會自動偵測未受管的上游外掛並安全中止；確認改用 Codex 專版再加 `--force`，或執行 `node "<repo>/bin/cospan.mjs" install --host agy --restricted --with-agy-rule` 保留其他技能。

---

## 致謝與授權

- 基於 Keli Wen 的開源專案 **[keli-wen/cospan](https://github.com/keli-wen/cospan)** 打造，保留其 MIT 授權與核心編排引擎。
- 以 [MIT License](LICENSE) 開源釋出。架構與上游同步說明詳見 [CUSTOMIZATIONS.md](CUSTOMIZATIONS.md)。
