# CLI-SanGuoSha

> 基于原仓库 [DonyLeno/CLI-SanGuoSha](https://github.com/DonyLeno/CLI-SanGuoSha) 的联机交互增强分支。

# CliSanGuo 开发说明

## 联机游玩

联机模式采用“房主权威服务器”架构，支持 2 到 6 名玩家。房主只负责运行服务，所有玩家（包括房主本人）再各自启动一个客户端加入。

```bash
# 房主：创建一个 3 人房间，默认监听 0.0.0.0:9527
npm run host -- --players=3

# 每位玩家：通过房主 IP 加入
npm run join -- --host=192.168.1.20 --port=9527 --name=玩家名
```

> ⚠️ **`npm run` 的参数必须用 `--` 分隔**。写成 `npm run host --players=3`（少了 `--`）时，npm 会打印
> `npm warn Unknown cli config "--players"`，并且**不会把参数传给游戏**——服务器会按默认的 2 人房启动，
> 看起来就像「参数没生效」。正确写法是 `npm run host -- --players=3`；`join`/`webui` 同理。

**调试参数 `--general=<武将名>`（直接指定自己出场的武将）**：联机模式默认由服务端随机分配武将，这个调试能力让玩家跳过随机、自己点将。**它默认是关闭的，房主必须显式开启**：

```bash
# 房主：显式开启武将自选（不加这个参数时，玩家的 --general 会被直接拒绝）
npm run host -- --players=3 --allow-general-pick

# 玩家：指定自己的武将
npm run join -- --host=192.168.1.20 --port=9527 --name=玩家名 --general=赵云
```

- **房主开关 `--allow-general-pick`（默认关闭）**：关闭时该调试能力整体不可用——带 `general` 的 `join` 会被明确拒绝（客户端直接退出并提示“请去掉 --general”），**不会静默改成随机分配**。
- 名称必须与**房主已加载的武将池**完全一致。房主默认只加载内置武将（`--generals-pool=builtin`），要选外部武将包里的武将，房主需以 `--generals-pool=all` 启动。
- 服务端在 `join` 时校验：武将不在池中、或已被同房间其他座位选走（先到先得），都会**明确报错并拒绝加入**，不会静默换人；客户端收到这类错误后直接退出并提示，不会空转重连。
- 只对**新加入的座位**生效：已开局的对局里重连只沿用本座位当前武将，此时传 `--general` 会被忽略并记一条服务端日志（重连不会被这个参数挡住）。
- 未开局就离开的座位会立刻释放他占用的武将名。
- 同一局内武将仍然互不重复；未指定该参数的玩家（以及 AI 座位）照旧随机分配，且随机分配永远让位于显式指定。
- 协议上是 `join` 消息的新增可选字段 `general`，老客户端不发即为原行为，因此不涉及协议版本升级；WebUI 暂未提供该输入框。

### 联机 AI（房主补位）

`--ai=N` 让服务端自动填充 N 个 AI 玩家（AI 名带 `[AI]` 前缀），人类只需加入 `players-N` 名：

```bash
# 4 人局，其中 2 个是 AI，等 2 名人类加入即开局
npm run host -- --players=4 --ai=2
```

host 的 AI 相关参数：

| 参数 | 默认 | 说明 |
|---|---|---|
| `--ai=N` | 0 | AI 玩家数量（0 到 players-1，至少保留 1 个人类） |
| `--ai-driver=qwen\|ollama\|simple\|system-one\|hybrid` | qwen | AI 决策驱动；qwen 走 OpenAI 兼容接口，ollama 走本地模型，simple 仅用本地策略引擎，system-one 走内置快思考打分，hybrid=LLM+判断层快慢结合 |
| `--hybrid=true\|false` | true | 是否开启 hybrid 快慢结合（仅对 qwen/ollama 生效）。`--ai-driver=hybrid` 等效于 qwen+开启 |
| `--ai-thinking-ms` | 1200 | 每回合思考时间基数（毫秒），按推理等级乘以系数 |
| `--ai-context-rounds` | 30 | 提示词保留的最近回合数（适配 256k 上下文模型，可调大） |
| `--ai-reasoning=auto\|fast\|normal\|deep` | auto | 推理等级；auto 按局势自动选择 |
| `--ai-strategy=own\|always` | own | 回合结束策略博弈的触发时机：own=AI 自己回合结束，always=每回合结束 |

服务端日志：

| 参数 | 默认 | 说明 |
|---|---|---|
| `--log-level=info\|debug` | info | 服务端日志等级。`debug` 时把每一条对局日志（出牌/结算/交互/断线托管等）实时回显到房主控制台，并**完整**追加写入 `devlog/server-log.md`（跨局保留、不截断，已 gitignore） |
| `--interaction-timeout=秒` | 120 | 交互超时。超时视为“**未响应**”，按默认不响应（pass/不出牌）继续结算，并在日志中写明；避免整局被一个不应答的连接永久挂死。这不是替玩家出牌，引擎仍不代玩家做选择 |
| `--max-connections=N` | 32 | 最大并发 TCP 连接数（中继/浏览器会各占一条）。超限的新连接会收到明确错误后被断开；单条消息（一行 JSON）另有 1 MiB 上限，超限直接断连，未 join 的空连接 30 秒后清理 |

AI 决策逻辑（与离线模式一致）：

- **推理等级**影响 OpenAI 兼容的 `reasoning_effort` 参数（fast→low / normal→medium / deep→high）、思考时间、上下文轮数与提示词指令。auto 模式下：**有人濒死或阵亡时用 deep，其余局面 normal**。
- **出杀/闪/无懈可击等交互响应也是博弈的一部分**，不会由引擎自动代答：hybrid 下由 Jev 决策，纯 LLM 模式下由 LLM 决策；仅纯概率响应（如反间花色声明）走引擎自动决策。
- **回合结束时 AI 以 deep 推理做一次结构化策略复盘**（单次调用，成本与旧版持平）：输出 执行回看 + 经验教训 + 下回合战术 + 战略方针更新，写入**分层策略记忆**（战术笔记/跨回合战略方针/滚动教训），注入后续决策上下文，影响后续出牌与交互。
- LLM 不可用或超时自动回退本地策略引擎（`simple` 驱动），无 API Key 也能正常对局。

**Hybrid（`--hybrid=true`，默认开启）= LLM 总规划 + Jev 局内快决策**：开启后 LLM 只负责战略规划（回合开始规划 + 回合末复盘，以 `strategic_plan` 下发给 Jev），**局内出牌与交互响应全部由 Jev 快速决策**（`src/agent/jev-advisor.ts`）——一次请求问 `best_action`（choice：该出哪个动作，带概率分布）或 `should_respond`（noul：该不该响应）。配置了 Jev 时**不再使用任何本地决策模型**。

- 接入的是 TypeSafe [Jev](https://docs.typesafe.ai)（**System One 决策模型**，不是 chat 模型）：`POST {JEV_BASE_URL}/systemone`，传 `state` + 带类型的 `questions`，返回结构化 `answers`。配置 `JEV_API_KEY`（或官方 SDK 惯例名 `TYPESAFE_API_KEY`）即启用。
- **未配置 `JEV_*` 时 hybrid 自动退回纯 LLM**，不影响开箱可用。
- **Jev 调用失败（网络/超时/无法解析）时，决定层返回"没有决策"并回退本地策略引擎**，而不是随便挑一个动作或固定放弃——否则 AI 会在濒死求桃、必闪时白送，日志里的驱动名也会说谎。仅当 Jev 明确回答（如 noul 低于阈值）时才按"不出"处理。
- 可调 `JEV_ACCEPT_THRESHOLD`（默认 0.5，调高=更严格地判定"该响应"）与 `JEV_MAX_CANDIDATES`（默认 40）。
- 本地 `--ai-driver=system-one` 仍保留为独立驱动（不参与 hybrid 判断层）。
- Jev 官方标注：英文准确率最高、CJK 可用但建议自行验证 —— 因此判断用 instructions 走英文，state 里的武将/卡牌保持中文原名。

玩家在对局中断线或主动退出时，**座位立即由 AI 托管**（与 `--ai-driver` 一致：qwen/ollama 走 LLM，simple 走本地策略），牌局不会停滞，也不再有“超时未重连即关闭房间”的行为。玩家可随时重新连回（自动重连或按提示重连），AI 交还控制权后继续由本人操作。

### 重连与座位归属（座位令牌）

`playerId` 与玩家名在对局中都是公开信息（大厅/状态广播），因此不能仅凭它们接管座位，否则任何人发一条 `reconnect` 就能踢掉真人并以该座位视角看到手牌与身份。服务端现在在 `join` 时签发**座位令牌**（随 `welcome` 下发，`seatToken`），重连时按下述顺序校验：

1. 带上且匹配座位令牌 → 放行（换设备也是这条路）；
2. 未带令牌，但连接来自该座位当初加入的**同一台机器**（来源指纹一致）→ 放行——尚未存储令牌的现有 CLI/WebUI/Go 客户端在本机重连依旧可用；
3. 其余情况（典型：跨机、凭公开 playerId 顶座）→ 明确拒绝并提示“请更新到最新客户端或改用原设备重连”，**不会踢掉**当前连接。

同名顶座也走同一套校验：座位**仍在线**时必须证明身份（令牌或原设备）；座位**已离线**（玩家已退出/断线）时维持原有的“换设备登录”行为。

三端都已保存并在重连时上报令牌：**WebUI** 持久化到 localStorage（`sgsSeatToken`，与 `sgsPlayerId` 同生命周期，清座位时一起清），**CLI** 与 **Go 轻客户端** 保存在内存——这两者的 `playerId` 本来就只存内存（重启进程后无法重连），内存保存已覆盖它们全部的重连场景。因此第 1 条（令牌）是常规路径，第 2 条（同机指纹）只是尚未更新的第三方/旧客户端的兜底。

### 同机单账号校验

为防止同一人开多个客户端（CLI/WebUI/Go）双开整人，服务器默认**同一台机器同一时间只允许一个活跃玩家**：来源指纹 = `sha1(IP:机器标识)`，机器标识由客户端持久化（WebUI 存浏览器 localStorage，CLI 存 `~/.clisanguo/machine-id`，中继会把浏览器真实 IP 补上再转发）。因此：

- **同一公网 IP（NAT 后多人）不会互相误伤**——不同机器的机器标识不同、指纹不同，都可正常加入；
- 同一台机器开第二个窗口/终端/标签页会被拒绝（提示“本机已有玩家在线”），关闭一个即可；
- 同一名字在**不同机器**上加入会接管原座位（换设备登录），原连接收到“已在其他设备登录”提示并停止自动重连，不再互相抢座；
- 未发送机器标识的第三方/旧版客户端只按名字规则处理，不受机器校验限制。

CLI 与**轻量 Go 客户端共用同一个 `~/.clisanguo/machine-id` 配置文件**，所以同一台机器上 CLI/Go 任意组合双开都会被识别；WebUI 用浏览器 localStorage 持久化，与 CLI/Go 跨端双开**不同名**时仍可能无法识别（同名始终按一个座位处理）。若房主确实需要同一台机器多开（如本地测试、局域网单机聚会），可用 `--allow-multi-source` 关闭该校验。

主动出牌、目标选择、指定目标牌、弃牌以及"闪""杀""无懈可击"等被动响应均通过统一的交互协议联机结算，不再由引擎策略自动代答。

朋友电脑没有 Node.js/npm 时，可以用零依赖的 Go 轻客户端（源码 `tools/light-client/`，Go 1.21+）。发布包由仓库内的打包脚本产出，不需要手工敲 `go build`：

```bash
# 在仓库根目录；需要 Go 1.21+（打包机装一次即可）
npm run light-client:pack
```

产物在 `dist/light-client/`（已 gitignore，不入库）：

| 文件 | 内容 |
|---|---|
| `clisanguo-lite-linux-x64.gz` | Linux x64 静态二进制（`go build` 交叉编译，`gzip -d` 解开即用） |
| `clisanguo-lite-windows-x64.zip` | Windows x64 二进制 + `start-client.bat` 启动脚本 |

- 打包脚本是 `src/tools/pack-light-client.ts`：用与客户端相同的 Go 源码交叉编译，归档时间戳固定，同一份源码重复打包得到**字节一致**的产物（便于核对 `sha256`）。它只用 Node 内置模块打包，打包机除 Go 外不需要 `zip`/`gzip` 等工具。
- `--targets=linux-x64` / `--targets=windows-x64` 只打一个平台；`--out=<目录>` 改输出目录。
- **发布包里不含源码**，源码始终是本仓库的 `tools/light-client/`（`go.mod` + `main.go`，零第三方依赖）；产物被 `.gitignore` 忽略，因此仓库里不提交二进制，需要时按上面的命令现场打包。
- 网络协议变更后必须重新打包（见 `AGENTS.md`）。

玩家拿到包之后：Windows 解压后双击 `start-client.bat`，按提示输入房主 IP、端口和玩家名；Linux 解压后直接运行：

```bash
gzip -d clisanguo-lite-linux-x64.gz
chmod +x clisanguo-lite-linux-x64
./clisanguo-lite-linux-x64 -host=房主IP -port=9527 -name=玩家名
```

轻量客户端运行时不安装依赖，也不需要联网访问 npm。

### Web 浏览器客户端（零依赖 WebUI）

不想装任何东西的话，朋友打开浏览器就能玩。房主额外启动一个 WebUI 中继即可：

```bash
# 终端 1：照常开房
npm run host -- --players=4

# 终端 2：启动 WebUI（默认 http://0.0.0.0:8080，转发到 127.0.0.1:9527）
npm run webui
# 或指定游戏服务器地址与端口：npm run webui -- --host=192.168.1.20 --port=9527 --web-port=8080
```

朋友们在浏览器打开 `http://房主IP:8080`，输入名字即可加入。WebUI 是**静态页面（Vue 3 + Vite）+ WebSocket 中继**：`src/webui/relay.ts` 用 `ws` 包把浏览器的 WebSocket 与游戏服务器的 TCP 协议双向互转，前端源码位于 `webui/src/`（`npm run webui:build` 构建到 `webui/dist`）。断线后刷新页面即自动重连，取回 AI 托管的控制权。

## 1. 目录结构

- `src/index.ts`：程序入口，解析运行参数与环境变量，创建 `SanGuoGame` 与 `CliSanGuoApp` 并启动。
- `src/ui/app.ts`：CLI 交互层，负责界面分区渲染、键盘事件处理、游戏设置流程、用户行动输入、AI 回合驱动。
- `src/engine/game.ts`：核心引擎门面（`SanGuoGame`：玩家/牌堆状态、交互管线、技能状态），
  具体流程拆在下面的模块里——每块都以 context-interface 模式接入（首参 `XxxContext`），`game.ts` 只保留薄封装：
  - `game-setup.ts`：建局（默认人机局 / 联机局）、身份与武将分配。
  - `turn-flow.ts`：回合流程（准备/判定/摸牌/出牌/弃牌/结束）与座位轮转。
  - `card-zones.ts`：摸牌/弃牌/判定牌/手牌移除、击杀归属与 `applyDamage`（含铁索传导）。
  - `card-sources.ts`：`CardSource` 来源枚举（手牌/木牛流马/装备）、响应来源（闪/杀/无懈/桃）与逐张弃牌。
  - `response-pipeline.ts`：`decide()` 分发（`DecisionHandler` / 自动决策）、响应牌打出与求桃。
  - `play-enumerate.ts`：`getPlayableActions`、当牌转换门控与目标复算、`findTargetsByCard`。
  - `play-execute.ts`：`playAction` 的负下标分支（当牌转换/国色/龙胆/武圣/木牛/丈八蛇矛）与 `resolveUsedCard`。
  - `ai-driver.ts`：`runAITurn` / `getBestAiDecision` 与“回合内局面重复”防空转。
- `src/engine/general-pack.ts`：外部武将包 loader（扫描 `generals/*/general.json`、schema 校验、技能文件加载、命名空间 id、每包 try/catch 隔离）。
- `src/engine/skill-module.ts`：外部技能运行时契约（`SkillModule`）与全局注册表（挂 `globalThis`，热重载后存活）。
- `src/engine/skill-registry.ts`：内置技能元数据注册表（45 技能）+ 统一查询 `resolveSkillDescriptor`。
- `src/engine/cards.ts`：卡牌枚举与牌库构成，提供洗牌/建立牌堆能力。
- `src/agent/ai.ts`：AI 决策循环，维护每个 AI 角色的子代理，调用模型并把 JSON 决策映射为引擎动作。
- `src/agent/local-engine.ts`：本地简单策略引擎（Simple AI），用于离线决策与模型失败回退。
- `src/agent/prompt.ts`：Prompt 组装器，拼接静态上下文与动态局面（含近三轮上下文）。
- `src/agent/qwen.ts`：Qwen 调用与连通性探测。
- `src/agent/ollama.ts`：Ollama 调用、模型列表读取与连通性探测。
- `src/agent/system-one.ts`：System-One 快思考 AI（本地启发式打分）+ `FastAdvisor` 接口，兼顾独立驱动与 hybrid 判断层。
- `src/agent/jev.ts` / `src/agent/jev-advisor.ts`：Jev 判断模型 API 适配器（OpenAI 兼容）与判断层实现，配置 `JEV_*` 后替代本地判断。
- `src/agent/turn-decision.ts`：出牌决策链（LLM/System-One → 本地策略 → 引擎启发式）与结果校验。
- `src/devlog/ailog.ts`：AI 日志写入模块，实时追加到 `devlog/ai-log.md`。
- `src/engine/game.test.ts`：引擎层测试，覆盖关键规则与流程回归。

## 2. 启动与初始化流程

1. 入口读取 `--ai`、`--opening-hand`、`--seed` 以及环境变量同名配置。
2. 若指定 `seed`，使用确定性 RNG，便于复盘与测试复现。
3. 创建 `SanGuoGame` 后交给 `CliSanGuoApp`。
4. 设置阶段完成后，UI 调用引擎 `init` 完成身份/武将/起始手牌初始化。
5. AI 决策环启动，为每个 AI 玩家创建子代理。

## 3. 引擎状态模型（game.ts）

`game.ts` 只保留 `SanGuoGame` 的状态字段、构造与薄封装；建局、回合流程、牌区/伤害、
牌来源、响应管线、出牌枚举/执行、AI 驱动分别在 §1 列出的 `game-*.ts` / `turn-flow.ts` /
`card-*.ts` / `response-pipeline.ts` / `play-*.ts` / `ai-driver.ts` 里。

- `GameSnapshot` 是 UI 与 AI 的统一只读视图，包含：
  - `turn`：当前轮次（按“当前行动玩家的一次完整回合”为单位）。
  - `currentPlayerId`、`phase`：当前行动者与阶段。
  - `players`：完整玩家公开状态快照。
  - `winner`、`gameOver`：终局信息。
  - `deckCount`、`discardCount`：牌堆规模信息。
- `Player` 结构保存角色身份、体力、手牌、装备区、武将技能、存活状态。
- 引擎对外暴露动作与查询接口：
  - `getPlayableActions`：给定玩家，返回可执行动作清单（实现在 `play-enumerate.ts`）。
  - `playAction`：执行动作并返回本次结算日志（实现在 `play-execute.ts`）。
  - 响应相关接口：用于“闪/杀/无懈可击”等被动应对与策略选择。

## 4. 回合推进与结算主线

1. 摸牌阶段：默认摸牌，技能可改写摸牌数量或来源。
2. 出牌阶段：根据手牌、技能、目标合法性生成可行动作。
3. 弃牌阶段：手牌超过体力上限时进入弃牌处理；人类玩家支持交互弃牌。
4. 结束阶段：执行结束阶段逻辑并轮转至下一名存活玩家。
5. 结算中若出现濒死、伤害转化、响应链，按当前实现的优先级顺序逐步处理。

## 5. UI 分层与交互逻辑（app.ts）

- 显示层分为三个区域：显示区、操作区、状态区。
- 核心模式：
  - `setup`：游戏设置（人数、身份、武将、模型等）。
  - `game`：常规出牌输入。
  - `response`：被动响应选择（如打闪、打杀、无懈可击）。
  - `discard`：用户弃牌交互。
  - `command`：`/` 命令输入与帮助展示。
- 显示区支持分页浏览；默认保持自动跟随最新日志，手动翻页后可脱离跟随。
- 三个区域均支持分页与焦点切换：
  - `← / →`：在显示区、操作区、状态区间切换焦点。
  - `↑ / ↓`：对当前焦点区域翻页。
- 操作区为每个可执行动作提供用途提示，覆盖基础牌、锦囊、武器、防具、进攻马、防御马与木牛流马寄存牌动作。
- AI 回合由 UI 主循环驱动：请求 AI 决策 -> 检查响应需求 -> 执行动作 -> 追加日志 -> 刷新界面。
- AI 回合遇到“当前行动者已阵亡”时，会自动跳过其回合并推进到下一名存活角色，避免回合卡死。

## 6. AI 决策架构（agent/ai.ts）

- 支持三类驱动：`simple`（本地策略）、`ollama`、`qwen`，可在设置阶段选择默认模型。
- 子代理机制：每个 AI 玩家对应一个子代理，包含其身份、武将、角色名，以及**分层策略记忆**（`strategy-memory.ts`：战术笔记 L1 + 跨回合战略方针 L2 + 经验教训 L3 + 执行回看；回合末结构化复盘产出，注入后续决策上下文）。
- 决策协议：模型必须输出 JSON（`actionIndex` 与可选 `targetId`）；交互响应（出杀/闪/无懈/桃/弃牌/技能可选）同样由模型输出对应 JSON 契约，**仅纯概率响应（如反间花色）走引擎自动决策**。
- **推理等级**（fast/normal/deep）：影响 OpenAI 兼容 `reasoning_effort` 参数、思考时间、上下文轮数与提示词指令；auto 模式下有人濒死/阵亡时用 deep，其余 normal。
- **思考时间**：每次决策前按等级等待 `aiThinkingMs × 系数`，联机时广播「正在思考…」便于观战。
- 决策容错：
  - 第一次输出无法解析时，发起一次“修正请求”。
  - 连续失败会记录失败原因，必要时回退到本地策略。
  - 当选择 `simple` 时，直接使用本地策略引擎，不进行远端模型调用与探测。
- 节奏控制：
  - 本地 AI 每个动作会增加 0.5 秒延时，便于观察对局过程。
- 日志记录：
  - `probe`、`decision`、`decision-repair`、`interaction`、`strategy` 阶段都会写入 AI 日志。
  - 记录模型名、提示词、返回文本、token 统计。

## 7. Prompt 组装逻辑（agent/prompt.ts）

- 静态部分：
  - AI 角色定位：三国杀对局高手、以阵营胜利为目标。
  - 规则上下文：来自 `rules.md` 的规则文本，但**加载时剔除 §14（武将与技能说明）与 §16.3（武将速查）**（`agent/match-context.ts` 的 `stripGeneralsSections`）。
  - 本局武将技能：按快照 `player.skills` 动态生成（`buildMatchGeneralsText`），只注入本场出现的武将技能说明（含魂姿觉醒等临时获得的技能），有总长上限；见 `engine/skill-registry.ts`。
- 动态部分：
  - 最近多轮上下文（默认 30 轮，`SG_AI_CONTEXT_ROUNDS` / `--ai-context-rounds` 可调，适配长上下文模型）：
    - 每轮显示区的出牌/结算内容。
    - 每轮对应的战场状态快照。
  - 策略记忆块（若有）：AI 回合末结构化复盘产出的分层策略笔记（方针→执行→教训→战术），总长有界（≤1000 字符）。
  - 本轮快照：当前行动者、阶段、玩家状态等。
  - 可行动作列表：含编号、目标要求、候选目标。
- 设计目标：降低提示词长度波动，保证信息连贯，便于模型稳定输出可解析 JSON。

## 8. 规则与实现映射原则

- 文档规则以“项目当前实现”为准，不以桌游全量裁定为目标。
- 新增卡牌、技能、结算时，需同步三处：
  1. `cards.ts`（牌定义/牌库）
  2. `game.ts`（可行动作与结算）
  3. 规则文档对应章节（规则说明与帮助速查）
- 若涉及 AI 行为变化，同时更新：
  - `prompt.ts`（上下文结构）
  - `ai.ts`（决策与回退策略）
  - `devlog` 输出字段（便于观测）

## 9. 常见扩展点

- 扩展命令：在 UI 命令处理分支新增 `/xxx` 并接入帮助文本。
- 扩展卡牌：增加枚举与牌库，再在引擎里实现目标合法性与结算。
- 扩展技能：在技能触发点注册处理器，并补充单元测试覆盖触发时机。
- 扩展模型：在 `agent` 层新增 provider 适配，再接入 `GameAiLoop` 的请求分发。

## 10. 开发与排障建议

- 优先通过 `GameSnapshot` 定位状态，避免直接推断私有字段。
- 观察 AI 行为先看 `devlog/ai-log.md`：可快速定位是提示词问题、模型输出问题还是解析问题。
- 处理交互类问题时，先区分 UI 模式（`setup/game/response/discard/command`）再排查事件分支。
- 引擎改动后优先补 `game.test.ts` 场景，保证回归安全。

### CI（GitHub Actions）

`.github/workflows/ci.yml` 在 push 到 `main` 和 PR 上并行跑四个 job，本地等价命令如下：

| Job | 命令 | 拦什么 |
| --- | --- | --- |
| Lint | `npm run lint:ci` | `src/` 与 `generals/`（武将包）的 eslint 违规（历史错误已冻结为基线，新增违规失败；含 `no-floating-promises`） |
| Typecheck + sync checks | `npm run typecheck` / `npm run rules:check` / `npm run examples:check` | `src/` 类型错误；`generals/` 与 `examples/generals/` 技能包类型错误（`tsconfig.generals.json`，验证包里的 `satisfies SkillModule`，payload 字段名写错等）；`rules.md` 武将章节与武将库漂移；`examples/generals/` 镜像与 `generals/` 漂移 |
| Unit tests | `cd webui && npm ci && npm run build`，然后 `npm test` | `src/**/*.test.ts` 全部单测（WebUI 中继测试需要 `webui/dist`，所以先构建 WebUI） |
| Self-play smoke test | `npm run generals:check -- --strict --selfplay=5` | 每个武将强制上场 5 局的不变量断言（`--strict` 警告也算失败） |

- Lint 仓库里有一批历史遗留错误（见 `AGENTS.md`），用 ESLint 9 的 bulk suppressions 记在 `eslint-suppressions.json`：基线内不报错，**新增违规照样失败**。修掉历史错误后跑 `npx eslint src generals --ext .ts --prune-suppressions` 收缩基线。
- 武将包类型检查：`generals/<武将>/` 与镜像 `examples/generals/<武将>/` 逐字节相同，两边都写 `../../../types/generals-pack.js`（只在 examples/ 下是真实路径；`import type` 运行时擦除不影响加载），`tsconfig.generals.json` 用 `rootDirs` 让它在 generals/ 下也解析到仓库内的类型。逐项豁免（目前只有 `界伊籍/机捷`，见文件内注释）修好后从 `exclude` 与 `eslint.config.mjs` 的 `ignores` 移出。
- 自对局冒烟用 `--strict`（警告也算失败）与 `--selfplay=5`（每个武将强制上场跑 5 局）。

## 11. 外部武将包

放一个文件夹即可新增武将，无需改 `src/`、无需重新编译：

```
generals/<武将名>/
  general.json          # 元数据 + 技能名列表
  <技能名>.skill.json   # 声明式技能
  <技能名>.skill.ts     # 或 代码技能（.skill.mjs 跨环境）
```

- 技能身份 = `<文件夹名>/<技能名>`（命名空间 id），展示用 `displayName`。
- 完整文件格式、`SkillModule` 契约、Context 能力清单与隐式约定见 `docs/generals-pack-api.md`。
- 可运行示例：`examples/generals/吕蒙/`（`克己` 声明式 + `涉猎` 代码主动技能）、`examples/generals/神赵云/`（`绝境` 代码技能：`before_draw` 钩子 + `handLimit(player)` 纯函数 + `龙魂` 声明式 `conversions` 4 条花色映射，出牌阶段与响应时机都生效）。更多覆盖各机制的参考武将见 `examples/generals/`（默认不加载）。
- **`examples/generals/` 是 `generals/` 的镜像**：gallery 里那 7 个参考武将同时存在于默认目录 `generals/<武将>/`，两份**逐字节相同**，`generals/` 才是单一数据源。改包只改 `generals/`，然后 `npm run examples:sync` 镜像到 gallery；`npm run examples:check`（以及 `npm test`）会卡住任何失步。

```bash
# 默认目录就有参考武将，npm run dev 随机抽将可能抽到吕蒙
npm run dev
# 或只把 gallery 当武将包目录（默认不加载，显式指定才进池）
npm run dev -- --generals-dir=examples/generals
# 改完 generals/ 里的包后镜像到 gallery（examples:check 校验是否已同步）
npm run examples:sync

# 联机主机默认只内置（外部包等价任意代码执行），需显式开启：
npm run host -- --players=3 --generals-pool=all
# 只信任声明式 JSON / 任一包失败即退出：
npm run host -- --players=3 --generals-pool=all --generals-json-only --strict-generals
```

- `dev`（`npm run dev`）默认加载 `generals/`；`host`（`npm run host`）默认 `builtin`，必须显式 `--generals-pool=all`。
- `.ts` 技能依赖 bun/tsx 运行时；跨环境分发用 `.mjs`，或用 `--generals-json-only` 只放行声明式 JSON。
- 声明式技能的 `rules`（`SkillRules` 词汇表：距离/杀次数/伤害/目标免疫/跳过弃牌阶段等）经谓词层参与结算，内置与外部包统一。详见 `docs/generals-pack-api.md`「规则词汇表」。
- 代码技能共可挂 26 个触发点/拦截点（单一真相是 `src/engine/types.ts` 的 `SKILL_TRIGGERS`）：20 个事件——`prepare_phase_start`（准备阶段）、`turn_start`、`before_draw`、`before_damage`、`after_damage`、`hand_card_lost`、`equip_lost`、`card_used`、`dying`（濒死）、`card_discarded`（弃置/判定入堆）、`end_phase_start`（结束阶段）、`play_phase_end`（出牌阶段结束）、`discard_phase_end`（弃牌阶段结束）、`heal`（回复体力）、`judgment_resolved`（判定生效后）、`slash_dodged`（杀被闪抵消）、`card_given`（给牌）、`game_start`（对局开始）、`hp_lost`（失去体力）、`pindian_resolved`（拼点结算后）；6 个拦截——`judgment`（改判）、`slash_targeted`（取消杀）、`peach_save`（追加回复）、`discard_phase_start`（跳过弃牌阶段）、`provide_response`（提供响应牌来源）、`slash_additional_targets`（杀追加目标）。
- 主动技能可声明 `targetIntent`（`enemy`/`ally`/`any`），让 AI 知道该打敌人还是支援队友。
- **当牌转换**（Phase 7）用声明式 `conversions`：一个技能可写多条 `{ from: {suit/color/type}, to, asResponse }` 映射
  （龙魂就是 4 条：红桃当桃、方块当火杀、梅花当闪、黑桃当无懈可击）。出牌阶段主动使用与"打出"响应都自动生效，
  不用写代码；`to` 只放行任意基本牌与普通锦囊共 18 类（`杀/火杀/雷杀/桃/酒/闪/无懈可击/过河拆桥/顺手牵羊/决斗/无中生有/南蛮入侵/万箭齐发/借刀杀人/火攻/铁索连环/桃园结义/五谷丰登`），延时锦囊与装备 loader 会明确拒绝。响应时机的接入点是 `provide_response`（6 个拦截点之一）。
- **手牌上限**可以改：静态用 `rules.handLimitDelta`，运行时变量用代码技能的纯函数 `handLimit(player)`（绝境：上限 + 已损失体力值）。
- AI 只注入本局出场武将的技能说明（数据源是快照 `player.skills`，觉醒临时获得的技能自动生效）；LLM、Jev、本地策略三个消费点同源。
- **作者资源（不读 `src/` 也能写对）**：`schema/general.schema.json` + `schema/skill.schema.json`（机器可读结构约束，编辑器/agent 可直接消费）、`types/generals-pack.d.ts`（`SkillModule` / `SkillModuleCtx` 的完整作者签名）、`examples/generals/` 参考武将 gallery（默认不加载，是 `generals/` 的逐字节镜像、由 `npm run examples:sync` 同步，`examples/generals/README.md` 有机制覆盖矩阵）。
- **触发性技能没有"交互式选目标"**：`InteractionRequest` 里没有"选一名玩家"，内置技能都是自动挑（「英魂」取体力最少者）或用固定目标（「反馈」= 伤害来源）；需要玩家点人的效果请做成 `kind: "active"`（`getTargets` + `play(targetId)`）。

**写完就自检（M4）**——不读 `src/` 也能拿到反馈：

```bash
npm run generals:check -- --dir=generals            # schema + 语义 lint
npm run generals:check -- --dir=generals --json     # 机器可读报告（CI / agent 反馈）
npm run generals:check -- --dir=generals --strict   # 警告也算失败
npm run generals:check -- --dir=generals --selfplay=3   # 每个武将强制上场跑 3 局不变量断言
```

- 校验器直接调用真实 loader，并额外抓 loader 会**静默吞掉**的写法：未知触发点名、拼错的字段名、既无 `triggers` 也无 `rules` 的"空技能"、`kind: "active"` 但没有 `play()`、`kind: "conversion"` 却没有 `conversions` 的"空转换技"、非主动技能上的 `targetIntent`、`general.json` 缺文末换行、文案丢牌名、误用 `payload.player`……避免"写错了却不报错"。
- `--selfplay=N` 用无头自对弈（`src/tools/selfplay.ts`）断言"不崩、不卡死、体力/生死自洽"，同一 seed 可复现。
- `rules.md` 的 §14 与 §16.3 由武将库 + 技能注册表生成：改完技能说明跑 `npm run rules:gen`，`npm run rules:check`（及 `src/tools/gen-rules.test.ts`）会卡住文档漂移。

Cerberus 多仓派活测试标记行
