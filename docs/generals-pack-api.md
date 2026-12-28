# 武将包 API

对应 `docs/generals-pack-plan.md` §二/§三。M1 落地契约类型与「AI 只读本局武将技能」，M2 落地外部包加载与执行，M3 落地声明式规则数据化（`.skill.json` 的 `rules` 经 `skill-rules.ts` 谓词层参与结算），Phase 6 落地拦截点，Phase 7 落地声明式当牌转换 `conversions` / `provide_response` / `useSlash` / 手牌上限（见「触发点与拦截点」「当牌转换」「手牌上限」）。

**作者资源**（不读 `src/` 也能写出武将）：`schema/general.schema.json`、`schema/skill.schema.json`（机器可读结构约束，编辑器/agent 可直接消费）、`types/generals-pack.d.ts`（`SkillModule` / `SkillModuleCtx` 的完整作者接口签名）。

## 目录与文件格式

```
generals/                      # 项目根目录（在 src 之外，不进 typecheck/lint/test/build）
  吕蒙/
    general.json               # 元数据 + 技能声明
    克己.skill.json            # 声明式技能
    涉猎.skill.ts              # 代码技能（或 .skill.mjs）
    general.md                 # 可选：给 UI/AI 的描述文本
```

`general.json`：

```json
{
  "apiVersion": 1,
  "name": "吕蒙",
  "kingdom": "吴",
  "gender": "男",
  "maxHp": 4,
  "skills": ["克己", "涉猎"],
  "description": "吴国武将，善于据守与突袭。"
}
```

- `apiVersion` 必须为 `1`；`name`/`kingdom`/`gender`（`男`/`女`）/`maxHp`（正整数）/`skills`（字符串数组）必填。
- `description` 可选：一句话设定，会保留进已加载池（`getGeneralLibrary()`），供 UI/未来 AI 使用；引擎结算逻辑不读它。
- `skills` 是**原始技能名**数组；对应文件名为 `<技能名>.skill.json|.ts|.mjs`（二选一，不要 JSON+代码成对出现，避免双源真相）。
- `latentSkills` 可选（Phase 8）：**潜在技能**名数组——觉醒/获得类技能的"未解锁"形态。loader 会加载并注册它们，但**不开局持有**（`skills` 才是玩家开局的技能表）；需由其他技能在对局中把命名空间 id（如 `"群杜预/滅吳"`）push 进 `player.skills` 才能生效。与 `skills` 不得重叠。包内多个技能共享标记等跨回合状态时，用包内共享模块（如群杜预的 `wuku-state.ts`，loader 与校验器只认技能文件，共享模块不被当作技能加载）；但凡是场上可见的状态（标记数/计数/增伤），必须再经 `ctx.setPublicStatus` 登记到快照（见下「公开状态」），只存包内状态三端看不见。
- **未知字段会被 loader 静默忽略**——拼错字段名不会报错。跑 `npm run generals:check` 会让它变成一条警告。

完整的可运行示例见 `examples/generals/`：

- `吕蒙/`：`克己`（声明式 `rules`）+ `涉猎`（代码主动技能）。
- `神赵云/`：`绝境`（代码技能：`before_draw` 钩子 + `handLimit(player)` 纯函数）+ `龙魂`（声明式 `conversions`：红桃当桃/方块当火杀/梅花当闪/黑桃当无懈可击；校验器 **0 错误 / 0 警告**）。
- 其余参考武将（覆盖改判/取消杀/支援型主动技/失去装备/使用锦囊等机制）见 `examples/generals/`，**默认不加载**。
- **gallery 是 `generals/` 的逐字节镜像**：这 7 个包同时存在于 `generals/`（默认加载，单一数据源）与 `examples/generals/`（gallery），两份必须一致。改包只改 `generals/<武将>/`，然后 `npm run examples:sync`；`npm run examples:check`（与 `npm test`）会卡住失步。

## 技能身份与命名空间

- 外部技能 id = `${文件夹名}/${技能名}`（如 `吕蒙/克己`）。`Player.skills`、快照、线协议存这个 id；UI/AI 展示用 `displayName`。
- 内置技能 id 就是技能名本身（如 `制衡`）。
- `type SkillName = SkillId = string`：`SkillName.X` 值写法与 `SkillName[]` 类型标注都保留；`SKILL_REGISTRY[某string]` 需 `as BuiltinSkillId`。

## SkillKind

`active`（出牌阶段发动）/ `triggered`（钩子触发）/ `conversion`（当牌转换）/ `passive`（锁定被动）/ `lord`（主公技）。

## 技能契约（`SkillModule`，见 `src/engine/skill-module.ts`）

```ts
type SkillModule = {
  id: string;
  displayName: string;
  kind: SkillKind;
  description: string;            // 必填：AI 与 UI 的唯一来源
  triggers?: SkillTrigger[];      // 触发点/拦截点（共 25 个，见下表）
  optional?: boolean;
  priority?: number;
  requiresTarget?: boolean;
  targetIntent?: "enemy" | "ally" | "any";  // 主动技能目标取向（供 AI 选目标，缺省 any）
  label?: string;                 // 出牌动作标签
  rules?: SkillRules;             // 声明式规则数值/豁免（见下「规则词汇表」）
  conversions?: SkillConversion[]; // 当牌转换（见下「当牌转换」；一个技能可多条）
  handLimit?(player): number;     // 手牌上限的运行时修正（纯函数；见下「手牌上限」）
  canUse?(ctx, player): boolean;
  getTargets?(ctx, player): string[];
  play?(ctx, player, targetId?): Promise<string[]>;
  onTrigger?: Partial<Record<SkillTrigger, (ctx, payload, logs) => void | Promise<void>>>;
};
```

内置 45 个技能的元数据登记在 `src/engine/skill-registry.ts`，`description` 以**代码行为**为准（已知与旧文档的漂移按实现写，注释标 `NOTE(§8歧义N)`）。

## 触发点与拦截点（`SkillTrigger`）

单一真相是 `src/engine/types.ts` 的 `SKILL_TRIGGERS` 数组（`SkillTrigger` 由它派生），loader 的 `triggers` 校验与钩子分发都读它。

| 触发点 | 类别 | 发出位置 | payload 里钩子可改写的字段 |
|---|---|---|---|
| `prepare_phase_start` | 事件 | 回合开始（判定阶段之前，官方回合流程的第一阶段） | — |
| `turn_start` | 事件 | 回合开始 | — |
| `before_draw` | 事件 | 摸牌阶段开始前 | `drawCount` |
| `before_damage` | 事件 | 造成伤害前 | `damage`（改写伤害值）；只读 `damageKind`（Phase 13：`fire`/`thunder`/`null` 普通，如狂风/大雾） |
| `after_damage` | 事件 | 造成伤害后 | — |
| `judgment` | 拦截 | 判定牌已翻开并进入弃牌堆后、内置鬼才之前 | `judgmentCard`（换成别的牌 = 改判；替换牌须由钩子自己从原区域移除，引擎负责把它置入弃牌堆并记日志） |
| `slash_targeted` | 拦截 | 杀已确定目标、目标尚未响应时 | `canceled = true` 取消本次杀；`requireDodgeCount` 改写本次杀需闪张数（配 `requireDodgeCountLabel` 说明原因，如短兵令距离 1 的目标需 2 张闪） |
| `hand_card_lost` | 事件 | 任何"失去手牌"路径（`removeHandCardAt`） | — |
| `equip_lost` | 事件 | 装备离开装备区（被弃置/获得/替换） | — |
| `card_used` | 事件 | 使用一张牌（`reason="使用"`）或打出一张响应牌（`reason="打出"`） | —（只读字段 `targets`：本次使用牌的目标，结算前填入；无目标的牌为空数组；全体锦囊按实际影响范围展开；`reason="打出"` 时不填） |
| `peach_save` | 拦截 | 濒死时每消耗一张救援桃 | `peachSaveBonus`（累加额外回复点数） |
| `dying` | 事件 | 进入濒死状态时（桃救援之前） | —（钩子可直接回复濒死者体力救人，体力回到 1 点以上后救援循环自动跳过；监听他人濒死须声明 `globalHook: true`） |
| `card_discarded` | 事件 | 牌因弃置（`reason="弃置"`）或判定（`reason="判定"`）进入弃牌堆后，逐张发出 | —（`actor` 为牌的原主，`card` 为入堆的牌；钩子可按 id 从 `ctx.discardPile` 取走该牌，如落英；监听他人弃牌须声明 `globalHook: true`。只有弃置/判定原因才发，"使用/打出"的牌入堆、装备重建牌、拼点牌、洛神红牌均不发。判定牌在判定结算前即入堆，故落英先于天妒获得是既定顺序） |
| `discard_phase_start` | 拦截 | 弃牌阶段入口 | `skipDiscardPhase = true` 跳过整个弃牌阶段（钩子自行处理"是否发动"询问） |
| `end_phase_start` | 事件 | 结束阶段入口（弃牌阶段之后、回合结束之前） | — |
| `provide_response` | 拦截 | 需要响应（闪/杀/无懈可击/桃）、**在"没有任何来源 → 判定无法响应"之前** | `responseSources`（就地 push 额外可选来源；push 的来源必须带 `viaSkill`，否则不被接受） |
| `play_phase_end` | 事件 | 出牌阶段结束时（出牌阶段真正跑完才发；出牌阶段被跳过时不发） | — |
| `discard_phase_end` | 事件 | 弃牌阶段结束时（弃牌结算完成后、结束阶段之前；跳过弃牌阶段时也发） | — |
| `heal` | 事件 | 回复体力时（实际回复量 > 0 才发；`actor` 为回复来源，`target` 为被回复者，`amount` 为实际回复量） | — |
| `judgment_resolved` | 事件 | 判定牌生效后（改判/鬼才之后、内置天妒之前） | —（钩子可按 id 从 `ctx.discardPile` 取走判定牌，如戏志才天妒） |
| `slash_dodged` | 事件 | 【杀】被【闪】抵消后（闪避最终成立时；贯石斧强制命中、青龙偃月刀追加杀时不发；`via` 为 `"dodge"` / `"bagua"`） | — |
| `slash_additional_targets` | 拦截 | 【杀】目标已定、结算之前 | `targets`（就地 push 追加目标；引擎只结算其中存活且非主目标的角色，如短兵/寄篱） |
| `card_given` | 事件 | 把牌交给其他角色时（`actor` 为给牌者，`target` 为受牌者，`cards` 为给出的牌） | — |
| `game_start` | 事件 | 对局开始时（发完初始手牌、第一回合开始之前；每名玩家各发一次，`actor` 为该玩家） | — |
| `hp_lost` | 事件 | 失去体力时（`actor` 为失去者，`amount` 为失去量；与"受到伤害"不同，如苦肉/绝情） | — |
| `pindian_resolved` | 事件 | 拼点结算后（拼点牌已交给赢家；`actor` 为拼点发起者，`target` 为另一方，`winner` 为赢家，`initiatorCard` / `targetCard` 为双方亮出的拼点牌） | —（钩子可按 id 从赢家手牌取走拼点牌，如太史慈酣战） |
| `death` | 事件 | Phase 12：角色阵亡后（濒死救援失败之后、击杀奖惩之前；`actor` 为阵亡者，`source` 为击杀者或 null） | —（钩子可结算死亡时效果，如神关羽武魂；钩子内让其他角色掉到 0 体力时外层重扫继续结算） |
| `draw_phase_end` | 事件 | Phase 13：摸牌阶段结束时（摸牌结算后、出牌阶段之前；摸牌阶段被跳过时也发，翻面跳过回合不发；`actor` 为回合角色） | —（如神诸葛亮【七星】换星） |

`provide_response` 让"手上没有闪但技能能变出闪"也能询问玩家。钩子 push 的来源形如：

```ts
onTrigger: {
  provide_response: (ctx, payload) => {
    if (payload.need !== "dodge" || !payload.actor || !payload.responseSources) return;
    for (const card of payload.actor.hand) {
      if (card.suit !== "club") continue;
      payload.responseSources.push({
        sourceId: `hand:${card.id}`,
        origin: "hand",
        card,
        label: `${card.type}当闪`,
        viaSkill: ctx.id,          // 必填：引擎据此复算技能的真实声明
        asType: CardType.Dodge,
      });
    }
  },
}
```

**声明式当牌转换请优先用 `conversions`**（见下节）：它是纯数据、不用写代码，且出牌阶段与响应时机都覆盖。`provide_response` 留给声明不了的情况。

注意：`createSkillHooks` 在 `SanGuoGame` **构造时**快照外部钩子，因此加载武将包必须在建对局之前完成（与 `loadGeneralPacks` 的既有约定一致）；进行中的对局只认建局时已注册的技能。

## 当牌转换（`conversions`，Phase 7）

把满足 `from` 的牌当作 `to` 使用或打出，**一个技能可以声明多条**（龙魂就是 4 条花色映射）：

```json
{
  "kind": "conversion",
  "description": "你可以将一张手牌按花色当下列牌使用或打出：红桃当桃，方块当火杀，梅花当闪，黑桃当无懈可击。",
  "conversions": [
    { "from": { "suit": ["heart"] },   "to": "桃",       "asResponse": ["peach"] },
    { "from": { "suit": ["diamond"] }, "to": "火杀" },
    { "from": { "suit": ["club"] },    "to": "闪",       "asResponse": ["dodge"] },
    { "from": { "suit": ["spade"] },   "to": "无懈可击", "asResponse": ["negate"] }
  ]
}
```

| 字段 | 类型 | 语义 |
|---|---|---|
| `from` | `{ suit?: CardSuit[]; color?: ("red"\|"black")[]; type?: CardType[] }` | 源牌筛选。三个条件之间是 **AND**；至少要给一个（什么都不给会被 loader 拒绝，防"任意牌都能变"）。`suit` 取值 `heart/diamond/club/spade` |
| `to` | `CardType` | 当成什么牌。**只放行**任意基本牌与普通锦囊：`杀 / 火杀 / 雷杀 / 桃 / 酒 / 闪 / 无懈可击 / 过河拆桥 / 顺手牵羊 / 决斗 / 无中生有 / 南蛮入侵 / 万箭齐发 / 借刀杀人 / 火攻 / 铁索连环 / 桃园结义 / 五谷丰登`——延时锦囊（乐不思蜀/兵粮寸断/闪电）与装备 loader 会明确报错 |
| `asResponse` | `ResponseKind[]`（可选） | 可作为哪些响应时机**打出**：`dodge`（闪）/`slash`（杀）/`negate`（无懈可击）/`peach`（桃）。必须与 `to` 对得上（杀↔`slash` 允许三种杀）。缺省 = 只能在出牌阶段主动使用 |

生效路径（都是引擎自动的，作者不用写代码）：

- **出牌阶段主动使用**：`getPlayableActions` 为持有者枚举 `{type:"play", convertVia, convertTo, targets}`，
  手牌 `cardIndex = -10000 - 手牌下标`，木牛流马内牌 `cardIndex = -20000 - 木牛下标`（避免与内置转换技的 -100/-200/-400/-500/-1000 段冲突）。
  与响应侧同口径：手牌与木牛内牌都可当转换源牌。
  `playAction` **不信任客户端**：会复算技能归属、`from` 筛选、杀次数、目标合法性（射程/空城/自己）。
  只有 `to` 是可玩牌类（基本牌与普通锦囊）才会枚举；`to` 是 `闪/无懈可击` 时必须给 `asResponse`，否则那条转换永远不会生效（校验器会警告）。
  酒每回合限一次（与手牌酒同口径）；普通锦囊当牌时，目标合法性与手牌使用同口径（决斗受空城保护、顺手牵羊看距离 1、铁索连环可指定自己），
  拆/顺的目标牌选择走随机（转换动作不带选牌步骤）。
- **响应打出**：`requestCardResponse` 在"没有任何来源"判定**之前**发出 `provide_response`，
  把 `asResponse` 命中的转换来源（带 `viaSkill`/`asType`）并入可选来源。所以"手里没有闪但梅花手牌能当闪"会正常询问玩家。
  `consumeResponseCard` 收到该来源后，会以技能的真实声明复算一次 `from`，伪造的 `sourceId` 不被接受。

**转换门控与扣费（Phase 8，代码技能专有）**：声明式 `conversions` 本身没有消耗与限次——
需要"每回合限次/消耗标记"的技能（如灭吴"每回合每种牌名限一次、移去 1 枚武庫标记"）用这两个钩子：

- `canUseConversion(ctx, player, conversion): boolean`——**纯函数**，只读。引擎在枚举可玩转换与响应来源时调用，返回 `false` 则该条转换不出现；结算时再复算一次（不信任客户端）。
- `onConversionUsed(ctx, player, conversion, logs)`——转换**成功**使用/打出后调用一次，用于扣费（移去标记、记一次"本回合已用过该牌名"）。

限次计数用引擎的 `ctx.skillCountsThisTurn`（每回合自动清零，见强袭的复合键 `强袭:${targetId}` 前例；灭吴用 `滅吳:${conversion.to}`）。
标记的结算真相可以存在技能模块的 `WeakMap<Player, …>` 里（多技能共享时用包内共享模块，如群杜预的 `wuku-state.ts`），
但**必须同步登记公开状态**（见下节），否则标记数在三端界面上看不见——校验器对「用 WeakMap/WeakSet 却全包无 `setPublicStatus`」的包会警告。

**内置转换技（武圣/龙胆/国色/倾国/急救）仍是各自硬编码的分支**，不要给它们再填 `conversions`（否则会重复枚举）。
`to` 为延时锦囊/装备的转换（如国色的方块当乐不思蜀）暂不支持。

## 公开状态（`setPublicStatus` / 快照 `statuses`）

一切场上所有人都能看到的持续效果——标记数（武库×2）、置于武将牌上的牌（方×2：杀7、闪3）、
增伤（裸衣·增伤）、判定颜色（双雄·红）、计数进度（勤政·已用/打出3/8、精策·用牌2）、
已飞军目标、觉醒完成（已觉醒·灭吴）——都必须登记到公开状态通道，
进快照 `players[].statuses: Array<{key, label}>`，三端（WebUI/线上站/手机 App）只渲染 `label`，
不必认识每个技能。快照同时下发 `handLimit`（计算后手牌上限）、`usedSkillsThisTurn` /
`usedSkillsThisRound`（限次已用展示）与 `round`（轮次）；酒增益、禁杀、禁指定他人、
杀动态加成、距离改写、跳过摸牌/出牌、手牌上限修正由引擎自动派生，作者不用登记。

```ts
// 状态变化处同步登记（同 key 覆盖）；label 写给玩家看，带上进度/数量
ctx.setPublicStatus(player, "群杜预/武库", `武库×${marks}`);
// 状态失效时清除：标记耗尽、回合结束、效果被移除……
ctx.setPublicStatus(player, "群杜预/武库", null);
```

约定：

- `key` 用技能命名空间 id（多状态时加后缀区分）；与引擎派生 key 相同
  （如 `"engine:hand-limit-delta"`）时登记 label 覆盖派生 label（流矢用它把
  通用的「手牌上限-1」换成带来源的「流矢·手牌上限-1」，避免重复显示）。
- **失效必须清除**：回合结束/标记耗尽/效果移除时传 `null`。不清除就会一直挂在
  三端界面上误导玩家（计数类技能在 `end_phase_start` 清除是现成前例）。
- 只影响展示，不参与结算：结算真相仍在技能自己的状态（WeakMap/计数）里，
  登记只是把同一份状态同步一份给快照。两处不一致时以结算状态为准，所以
  登记必须紧贴状态变化处写，不要事后补。
- 纯内部状态（id 唯一计数之类）不要登记，也不要用 WeakMap 存——用
  `ctx.nextInteractionId()` 等引擎能力，免得触发校验器的未登记警告。

## 手牌上限（`handLimit` / `rules.handLimitDelta`）

默认手牌上限 = 当前体力值（弃牌阶段"该弃几张"与 UI 提示都走 `skill-rules.ts` 的 `getHandLimit`）：

- `rules.handLimitDelta`：**固定数值**修正（多个技能求和）。
- `handLimit(player)`：**运行时变量**修正，代码技能提供，必须是**纯函数**（只读传入的 player）——
  因为 UI（`render-lines.ts`）与引擎拿同一份快照要算出同一个上限，读全局状态会让两边不一致。

```ts
// 绝境：手牌上限 + 已损失体力值
handLimit: (player) => Math.max(0, player.maxHp - player.hp),
```


## 目标取向（`targetIntent`）

`kind: "active"` 且 `requiresTarget` 的技能建议声明 `targetIntent`，否则本地策略 AI 会按"敌方"处理目标：

- `enemy`：强袭/反间/离间…
- `ally`：青囊/仁德/结姻/制霸…
- `any`（缺省）

它只影响 AI 选目标的启发式（`src/agent/local-engine.ts`），不参与引擎的合法性校验——把 `targetIntent` 写错不会让非法目标变合法，只会让 AI 打错人。

## 规则词汇表（`SkillRules`）

声明式技能通过 `rules`（见 `src/engine/skill-registry.ts`）表达数值/豁免；`src/engine/skill-rules.ts` 的谓词层把玩家拥有的**全部技能**（内置 + 外部包，经 `resolveSkillDescriptor`）合并后供引擎调用。合并语义：

| 字段 | 类型 | 语义 | 合并 | 内置使用者 |
|---|---|---|---|---|
| `distanceDelta` | number | 计算与他人距离时 -N | 求和 | 马术 |
| `incomingDistanceDelta` | number | Phase 12：其他角色计算与持有者的距离时 +N | 求和 | 飞影（神曹操包） |
| `trickDistanceExempt` | boolean | 使用受距离限制的锦囊无距离限制 | OR | 奇才 |
| `slashLimitExempt` | boolean | 出牌阶段使用杀无次数限制 | OR | 咆哮 |
| `responseMultiplier` | number | 需 N 张闪/杀响应 | 取最大（默认 1） | 无双 |
| `targetImmunity` | `{ cards: TargetImmunityCard[]; requireEmptyHand?: boolean }` | 不能成为某些牌的目标 | 并集 | 空城（`slash/duel` + requireEmptyHand）、谦逊（`snatch/indulgence`） |
| `drawPhaseDelta` | number | 摸牌阶段 ±N | 求和 | 英姿、裸衣 |
| `damageDelta` | number | 杀/决斗伤害 ±N | 求和（仅「本回合已发动」的技能） | 裸衣 |
| `peachSaveBonus` | number | 被桃救时额外回复 N | 求和 | 救援（吴势力主公） |
| `skipDiscardPhaseIfNoSlash` | boolean | 本回合未使用/打出过杀时可跳过弃牌阶段 | OR（需玩家确认发动） | 无内置使用者（示例包吕蒙「克己」） |
| `handLimitDelta` | number | 手牌上限 +N（默认上限 = 当前体力值） | 求和 | 无内置使用者；运行时变量请用代码技能的 `handLimit(player)`（示例包神赵云「绝境」） |

- `TargetImmunityCard` = `"slash" \| "duel" \| "snatch" \| "indulgence" \| "supplies-cut"`。
- `drawPhaseDelta` / `damageDelta` 属「发动后本回合生效」：触发时机仍由技能自身的钩子 / `isSkillUsed` 门控，`rules` 只提供数值。
- 外部包的 `rules` 会被 **schema 校验**（`general-pack.ts validateRules`）：未知键、类型不符、`targetImmunity.cards` 非法 → 抛错（隔离进 `report.errors`；`--strict-generals` 时整体失败）。词汇表的单一真相是 `skill-registry.ts` 的 `SKILL_RULE_KEY_KINDS`（校验器/文档/测试都读它；有测试卡住它与 `validateRules` 的漂移）。

## 执行语义（M2/M3）

- **主动技能（`kind: "active"`）**：`getPlayableActions` 会为「持有该技能」的当前玩家枚举 `{type:"skill", skill: id, label, requiresTarget, targets}`；`requiresTarget` 为真但 `getTargets` 返回空时跳过。`playAction` 命中后调用 `play`，返回值并入对局日志。
- **触发钩子（`onTrigger`）**：`createSkillHooks` 会在每个触发点的内置钩子之后追加外部钩子；钩子首参是引擎 ctx（运行时就是存活的 `SanGuoGame` 实例），需自行用 `ctx.hasSkill(player, id)` 判断归属。
- **声明式技能（`.skill.json`）**：M2 加载 + 校验 + 供 AI 阅读；M3 起其 `rules` 经谓词层参与结算（见上表）；Phase 6 起 `skipDiscardPhaseIfNoSlash` 这类"开关型"效果也能声明。非 `rules` 词汇表可表达的效果仍需代码技能 + 拦截点。
- **`play` 抛错不炸对局**：`useSkillAction` 对包技能的 `play` 整体 try/catch，返回 `发动…失败：<msg>` 日志。

## Context 能力清单与隐式约定

代码技能只能用 `ctx`（`SkillModuleCtx = SkillUseContext & SkillHooksContext`，见 `skills.ts`、`skill-hooks.ts`）暴露的能力，禁止直接碰牌堆/手牌数组（只读遍历除外）。常用能力：

- Phase 12：`ctx.killPlayer(player, source, logs)` 直接死亡（不进濒死、不求桃，发 `death` 并结算击杀奖惩，如神关羽武魂）；胜负/回合推进仍由调用方外层结算。
- Phase 12：代码技能可用 `distanceDelta(player)` 纯函数做运行时距离修正（与 `rules.distanceDelta` 求和，正数 = 距离 -N，如邓艾屯田按田数）；`rules.incomingDistanceDelta` 是目标侧距离 +N（飞影）。`removeRandomCardFromPlayer` / `hasRemovableCard` 的可拆/顺/获得范围含判定区延时锦囊。
- 摸牌/看牌：`drawCard` / `drawCards` / `drawTopCards` / `placeCardsOnTop` / `placeCardsOnBottom`。
- 牌堆底（Phase 11）：`peekBottomCards`（只看不取）/ `drawBottomCards`（取牌）；牌堆顶只看：`peekTopCards`（不取走，傲才"观看牌堆顶"用）。
- 势力/距离（Phase 11）：`getKingdom(player)` / `countKingdoms()`（存活势力数）/ `getDistance(attacker, target)` / `getAttackRange(player)` / `canReachForSlash(attacker, target, card?)`（可带本次杀牌，供条件型加成判断）。
- 体力/给牌（Phase 11）：`healPlayer(target, amount, source, reason, logs)`（发 `heal`，返回实际回复量；桃/桃园/青囊/濒死救援都走这里）/ `loseHp(player, amount, reason, logs)`（发 `hp_lost`；调用方随后结算死亡/胜负）/ `giveCards(from, to, cards, reason, logs)`（发 `card_given`；给牌类技能一律走这里，不要直接 `target.hand.push`）。
- 公开状态：`setPublicStatus(player, key, label | null)`（标记/计数/增伤等场上可见状态登记进快照 `statuses`，失效传 null 清除，见上「公开状态」一节）。
- 杀动态加成（Phase 11）：`addSlashBonus(player, bonus)`（本回合生效；`extraUses` 杀次数+1、`ignoreDistance` / `ignoreDistanceIf(card)` 无距离、`extraTargets` 额外目标数、`unrespondable` / `unrespondableIf(card)` 不可被响应、`uncountedIf(card)` 不计入次数；谓词收到本次杀牌，`undefined` = 无实体牌的杀）/ `banSlashForTurn(player)`（本回合禁该角色使用【杀】，优先于连弩/不计次数等豁免，如天义拼点落败）/ `setDistanceForTurn(attacker, target, distance)`（本回合距离视为指定值，双向生效）/ `setCannotTargetOthers(player)` + `isTargetingOthersBlocked(player)`（本回合禁对其他角色使用牌）/ `addHandLimitDelta(target, delta)`（目标手牌上限修正，如流矢 -1）。
- 拼点（Phase 11）：`pindian(initiator, target, logs)`（双方各随机亮一张手牌比点数，赢家获得两张拼点牌；平局视为发起者没赢；任一方无手牌返回 null；结算后发 `pindian_resolved`）。
- 交互：`decide(request)` + `nextInteractionId()` + `shouldActivateOptionalEffect`。
- 弃牌/失去牌：`requestDiscardSelection`（只含手牌 + 木牛内牌，不可放弃）/ `requestDiscardAnyCard`（"弃置一张牌"含装备区，可选 `allowPass`，直接弃置并结算失去装备；范围见 `buildAnyDiscardSources`）/ `requestFlexibleDiscard` / `removeHandCardAt` / `removeUsableCardBySourceId` / `discardFromPlayerHand` / `discardSelfCards` / `discardCards`（牌因弃置/判定入堆的中央入口，见下）。
- 伤害/死亡：`applyDamage`（随后必须自己结算死亡/胜负，见下）、`useSlash(attacker, target, {kind, card})`（完整结算一张杀：含闪响应/铁骑/藤甲/濒死/胜负/回合推进）。
- 回合状态：`skillUsedThisTurn` / `markSkillUsed`（外部技能无 `oncePerTurn` 自动限制，需要限次请在 `canUse` 里查 `skillUsedThisTurn` 并在 `play` 里 `markSkillUsed`）。
- 牌类判定：`isEquipCard(cardType)`（是否为装备牌，引擎的装备列表，新增装备自动跟进；不要在包里硬编码装备名——群杜预/武库曾因此静默漏计）。
- 轮次状态（Phase 9）：`skillUsedThisRound` / `markSkillUsedThisRound` / `isSkillUsedThisRound`（"每轮限一次"类技能用；轮次回到起始座位时引擎自动清空，与每回合口径对应）。

调用方必须自己做的事（漏做会静默坏掉）：

- `requestDiscardSelection` 返回的牌**不会自动进弃牌堆**，调用方必须自己用 `ctx.discardCards([card], actor, "弃置", logs)` 置入（逐张发 `card_discarded` 触发点，供落英等技能监听）；不要直接 `ctx.discardPile.push`，否则监听弃牌的技能收不到触发点。**例外**："使用/打出"的牌入堆、展示后置入弃牌堆（如涯角/称象未获得的牌）、装备重建牌仍直接 `discardPile.push`——这些不是"弃置"，落英不应触发。
- 造成伤害后必须走 `resolveDeaths` → `resolveWinner` → `advanceIfCurrentPlayerDead`，否则濒死/胜负不结算。
- 失去手牌必须走 `removeHandCardAt`，否则连营不触发。
- 随机数禁止 `Math.random`，用 `ctx.randomIndex`，否则 `--seed` 复现与联机一致性失效。
- `judgment` 钩子改判时，必须自己把替换牌从原区域移除（`removeHandCardAt` / `removeUsableCardBySourceId`）；引擎只负责把它置入弃牌堆。
- `hand_card_lost` 属于"通知"型钩子：调用方没传 `logs` 时（如 `takeRandomHandCard`）钩子日志会被丢弃，别把关键状态只写进日志。
- `peach_save` / `discard_phase_start` 是"拦截"型钩子：改的是 payload 字段（`peachSaveBonus` / `skipDiscardPhase`），不要自己直接改 `player.hp` 或跳过结算。`dying` 是"事件"型钩子，救人就是靠直接回复濒死者体力（与 `peach_save` 不同）；钩子内让其他玩家掉到 0 体力时，引擎会在同一次死亡结算里重扫处理，不会漏结算。
- **触发性技能没有"交互式选目标"**：`InteractionRequest` 只有 `respond`/`collateral`/`choose-discard`/`choose-suit`/`optional-effect` 五种，没有"选一名玩家"。内置技能的做法是**自动挑选**（「英魂」按体力/手牌排序取第一个）或使用固定目标（「反馈」= 伤害来源、「奸雄」= 自己）。需要玩家真正点人的技能请做成 `kind: "active"`（`getTargets` + `play(targetId)`），或像内置那样自动挑并在 `description` 里说明。
- **`judgment` 钩子只能改判"归属者自己"的判定**：`drawJudgmentCard` 的 payload 只有 `actor = owner`，包钩子又只在事件相关玩家（`actor`/`target`/`source`）拥有该技能时执行。所以外部「鬼道」这类技能影响不到别人的判定——内置「鬼才」不受限，因为它的实现在 `game.ts` 里做全局玩家搜索。这是内置与外部的一处真实能力不对称。
- **需要监听他人事件的钩子请声明 `globalHook: true`**（Phase 8）：默认过滤下，事件相关玩家不持有本技能时钩子根本不会执行（如武庫要监听"其他角色失去装备"，失去者不是持有者）。置 `true` 后每次事件都触发，钩子必须先在 `ctx.players` 里定位持有者（`ctx.hasSkill(player, "群杜预/武库")`）再做事，否则会在无关事件上空转。
- **别在钩子里做会再次触发同一钩子的事**：`card_used` 钩子里再"使用一张牌"、`hand_card_lost` 钩子里再移除手牌都会无限递归（引擎不设保护）。需要递归语义时用 `skillFlagsThisTurn` 之类的状态自己打断。

## 作者类型补全与结构校验（§17 ②③）

- **类型签名**：`types/generals-pack.d.ts` 是独立于 `src/` 的作者契约。代码技能顶部加
  `import type { SkillModule, SkillModuleCtx } from "../../types/generals-pack.js";`（包在 `examples/generals/<武将>/` 下时多一层 `../../../`），
  对象写成 `export default { … } satisfies SkillModule;`，即可获得补全与类型检查。`import type` 在运行时被完全擦除，因此该相对路径不影响加载。
  > `.ts` 技能只有 bun/tsx（`npm run dev`/`host`/`generals:check`）会做语法转译；纯 node 环境请用 `.mjs` 或 `--generals-json-only`。
- **结构约束**：`schema/general.schema.json` / `schema/skill.schema.json`（JSON Schema draft-07）供编辑器与 agent 机器读取。
  两份 schema 与代码的枚举/字段一一对应，由 `src/tools/pack-schema.test.ts` 卡住漂移；`.skill.json` 里写代码技能专有字段（`play`/`onTrigger`/`handLimit`…）会被 schema 判为未知字段。
- **可抄的参考实现**：`examples/generals/`（默认不加载；是 `generals/` 的逐字节镜像，由 `npm run examples:sync` 同步），机制覆盖矩阵见 `examples/generals/README.md`。
  注意外部包**不能与内置武将同名**（loader 会以"武将名重复"整包拒绝）。

## AI 如何认识本局武将（4 个消费点）

数据源统一是**快照的 `player.skills`**（不是武将定义），因此魂姿觉醒等"临时获得技能"自动覆盖：

| 消费点 | 落点 | 用法 |
|---|---|---|
| LLM | `src/agent/prompt.ts` + `ai.ts`、`server.ts`、`app.ts` | `buildMatchGeneralsText(snapshot)` 作为 `matchGeneralsText` 注入 systemPrompt |
| Jev 快决策 | `src/agent/jev-advisor.ts` | state 的 `match_skills` 字段 |
| 本地策略 | `src/agent/local-engine.ts` | `getMatchGeneralsText()` 持有同一份文本（缓存），并用 `resolveSkillDescriptor` 读 `targetIntent` 等元数据选目标 |
| 规则文本 | `src/agent/match-context.ts` | `stripGeneralsSections` 从 `rules.md` 剔除 §14/§16.3，避免与动态注入重复 |

## 写完就自检（M4）

**不读 `src/`** 也能拿到反馈的三条通道：

```bash
npm run generals:check -- --dir=generals          # schema + 语义 lint（文本报告）
npm run generals:check -- --dir=generals --json   # 机器可读（CI / agent 消费）
npm run generals:check -- --dir=generals --strict # 警告也算失败
npm run generals:check -- --dir=generals --selfplay=3  # 每个武将强制上场跑 3 局不变量断言
```

校验器（`src/tools/generals-check.ts`）做两件事：

1. **权威检查**：直接调用真实 loader，报告 schema/文件缺失/rules 非法等错误；
2. **静态 lint**：抓 loader 会**静默吞掉**的东西——未知触发点名（会被丢弃）、未知顶层字段（拼错 `rule`/`trigers`）、
   既无 `triggers` 也无 `rules` 的"空技能"、`kind: "active"` 但没有 `play()`、`kind: "conversion"` 却没有 `conversions`、
   非主动技能上写了 `targetIntent`、`general.json` 的 name 与文件夹名不一致、技能同时存在 JSON 与代码版本……
   （"合法但永远不会生效"的 `conversions`——比如 `to` 是闪却没有 `asResponse`——也在这一类。）

退出码：有错误（或 `--strict` 下的警告）为 `1`，`--json` 时完整报告打到 stdout，可直接给 agent 当反馈。

`--selfplay=N` 会用 `src/tools/selfplay.ts` 的无头自对弈（`forceGeneral` 把该武将指派给全场，保证技能被走到），
断言"不崩、不卡死、体力/生死自洽"，同一 seed 必然复现同一局。规则文档的武将章节则由 `npm run rules:check` 卡住漂移。

## 加载与开关

`loadGeneralPacks(options)`（`src/engine/general-pack.ts`）：

- `dir`：武将包根目录，默认 `generals`（相对 `process.cwd()`）。
- `pool`：`all` 合并外部包；`builtin` 只保留内置池并清空外部技能。
- `jsonOnly`：只允许声明式 JSON 技能，遇到 `.ts`/`.mjs` 报错。
- `strict`：任一包加载失败即抛错（CI / 主机严格模式）。
- 每包 try/catch 隔离：坏包只记录错误，不影响其他包；与内置或已加载包重名的武将整包跳过。

命令行开关：

| 命令 | 默认 | 说明 |
|---|---|---|
| `--generals-dir=<dir>` | `generals` | 武将包目录 |
| `--generals-pool=all\|builtin` | dev=`all`，host=`builtin` | host 默认不加载外部包（等价任意代码执行），需显式 `all` |
| `--generals-json-only[=true]` | 关 | 拒绝代码技能 |
| `--strict-generals[=true]` | 关 | 任一包失败即退出 |

- `.ts` 技能依赖 bun/tsx 运行时（`dev`/`host`/`join`/`webui` 均可用）；跨环境分发用 `.mjs`。
- 注册表挂 `globalThis.__sanguoPackRegistry__`，热重载重建 `src/engine` 模块图后仍存活；`reload` 不重新扫目录（决策 5，不维护代码热重载）。
- 外部包默认进入随机抽将池；提供 `--generals-pool=builtin` 作为临时排除开关。

## 手动验收

```bash
# 默认目录 generals/ 里就有参考武将（吕蒙/神赵云…），npm run dev 随机抽将可能抽到
npm run dev

# 或者直接把 gallery 当武将包目录（只含参考武将，默认不加载）
npm run dev -- --generals-dir=examples/generals

# 改了 generals/ 里的参考武将后镜像到 gallery（examples:check 校验是否已同步）
npm run examples:sync

# 自检：0 错误 / 0 警告（示例包是干净基线）
npm run generals:check -- --dir=examples/generals

# host 默认不含外部包；显式 all 才加载
npm run host -- --players=3
npm run host -- --players=3 --generals-pool=all
```
