/**
 * CLI 三国杀 · 外部武将包作者类型契约（计划 §17 的 ③）
 *
 * 这个文件是**给武将包作者用的独立类型声明**：不依赖 `src/`，让"只能读 API 文档 +
 * 本文件 + `schema/`"的人也能拿到 `SkillModule` 与 `SkillModuleCtx` 的完整签名。
 *
 * 用法（代码技能 `<技能名>.skill.ts`）：
 *
 * ```ts
 * // 若包放在 <仓库根>/generals/<武将>/ 下：
 * import type { SkillModule, SkillModuleCtx } from "../../types/generals-pack.js";
 * // 若包放在 <仓库根>/examples/generals/<武将>/ 下，多一层：
 * // import type { SkillModule, SkillModuleCtx } from "../../../types/generals-pack.js";
 *
 * export default {
 *   id: "示例",
 *   displayName: "示例",
 *   kind: "triggered",
 *   description: "……",
 *   triggers: ["after_damage"],
 *   onTrigger: {
 *     after_damage: (ctx, payload, logs) => {
 *       const target = payload.target;      // 触发相关玩家
 *       if (!target) return;
 *       ctx.drawCards(target.id, 1);        // 只能用 ctx 暴露的能力
 *       logs.push(`${target.name} 摸 1 张`);
 *     },
 *   },
 * } satisfies SkillModule;
 * ```
 *
 * 说明：
 * - 类型只在开发期生效（`import type` 运行时被擦除），因此这个相对路径**不影响加载**；
 *   引擎实际加载的是对象字面量，字段名与语义以 `docs/generals-pack-api.md` 为准。
 * - 这里的 `CardType` 等是**字符串字面量联合**（不是 TS enum）：直接写 `"闪"` 即可，
 *   不需要（也无法）在运行时 import 引擎的枚举。
 * - 只读遍历 `ctx.players` / `player.hand` 是允许的；**修改引擎状态必须走 ctx 方法**，
 *   否则会绕过日志/钩子（例如"失去手牌"必须走 `removeHandCardAt`，否则连营不触发）。
 * - 禁止 `Math.random`，用 `ctx.randomIndex(n)`（`--seed` 复现与联机一致性依赖它）。
 *
 * 本文件与真实实现的漂移由 `src/tools/generals-pack-types.test.ts` 卡住（成员名 + 联合成员逐项比对）。
 */

/** 牌的颜色；`colorless` 是无色（装备/部分锦囊）。 */
export type CardColor = "red" | "black" | "colorless";

/** 牌的花色；`none` 是无花色（技术值，不作为当牌转换的筛选条件）。 */
export type CardSuit = "heart" | "diamond" | "club" | "spade" | "none";

/** 牌类（官方标准版 + 军争篇 + 木牛流马）。 */
export type CardType =
  | "杀"
  | "火杀"
  | "雷杀"
  | "闪"
  | "桃"
  | "酒"
  | "过河拆桥"
  | "顺手牵羊"
  | "决斗"
  | "无中生有"
  | "南蛮入侵"
  | "万箭齐发"
  | "借刀杀人"
  | "无懈可击"
  | "桃园结义"
  | "五谷丰登"
  | "火攻"
  | "铁索连环"
  | "诸葛连弩"
  | "雌雄双股剑"
  | "青釭剑"
  | "寒冰剑"
  | "银月枪"
  | "古锭刀"
  | "丈八蛇矛"
  | "青龙偃月刀"
  | "贯石斧"
  | "方天画戟"
  | "麒麟弓"
  | "朱雀羽扇"
  | "八卦阵"
  | "仁王盾"
  | "藤甲"
  | "白银狮子"
  | "的卢"
  | "绝影"
  | "爪黄飞电"
  | "骅骝"
  | "赤兔"
  | "大宛"
  | "紫骍"
  | "木牛流马"
  | "乐不思蜀"
  | "兵粮寸断"
  | "闪电";

export type Card = {
  id: string;
  type: CardType;
  color: CardColor;
  suit: CardSuit;
  rank: number;
};

export type PlayerRole = "主公" | "忠臣" | "反贼" | "内奸";

export type TurnPhase = "判定阶段" | "摸牌阶段" | "出牌阶段" | "弃牌阶段" | "结束阶段";

/** `ctx.useSlash` 的杀类型（火杀/雷杀触发藤甲/铁索等）。 */
export type SlashKind = "normal" | "fire" | "thunder";

/** 属性伤害类型（`ctx.applyDamage` 的 `damageKind`）。 */
export type DamageKind = "fire" | "thunder";

/** 响应时机：闪 / 杀 / 无懈可击 / 桃。 */
export type ResponseKind = "dodge" | "slash" | "negate" | "peach";

/** 可选牌来源的区域。Phase 11 增加 `"deck"`（牌堆顶，如傲才用牌堆顶基本牌响应；须带 `viaSkill`）。 */
export type CardOrigin = "hand" | "treasure" | "equip" | "deck";

/**
 * 触发点与拦截点（共 28 个）。**单一真相**是 `src/engine/types.ts` 的 `SKILL_TRIGGERS`，
 * loader 只接受这里的字符串，写错会被静默丢弃（`npm run generals:check` 会报出来）。
 *
 * - 事件类：`prepare_phase_start` / `turn_start` / `before_draw` / `before_damage` / `after_damage` /
 *   `dying`（进入濒死状态时，桃救援之前；钩子可直接回血救人）/
 *   `card_discarded`（牌因弃置/判定进入弃牌堆时，逐张发出；钩子可把牌从弃牌堆取走）/
 *   `play_phase_end`（出牌阶段结束时；出牌阶段被跳过时不发）/
 *   `discard_phase_end`（弃牌阶段结束时；跳过弃牌阶段时也发）/
 *   `heal`（回复体力时，实际回复量 > 0 才发）/
 *   `judgment_resolved`（判定牌生效后，改判/鬼才之后、内置天妒之前）/
 *   `slash_dodged`（【杀】被【闪】抵消后）/
 *   `card_given`（把牌交给其他角色时）/
 *   `game_start`（对局开始时，每名玩家各发一次）/
 *   `hp_lost`（失去体力时，与"受到伤害"不同）/
 *   `pindian_resolved`（拼点结算后，拼点牌已交给赢家）/
 *   `death`（角色阵亡后、击杀奖惩之前；`actor` 为阵亡者，`source` 为击杀者或 null）/
 *   `draw_phase_end`（摸牌阶段结束时，摸牌结算后、出牌阶段之前；摸牌阶段被跳过时也发）
 * - 拦截类：`judgment` / `slash_targeted` / `hand_card_lost` / `equip_lost` /
 *   `card_used` / `peach_save` / `discard_phase_start` / `end_phase_start` / `provide_response` /
 *   `slash_additional_targets`（【杀】目标已定、结算之前；钩子可往 `targets` 里追加目标）
 */
export type SkillTrigger =
  | "prepare_phase_start"
  | "turn_start"
  | "before_draw"
  | "before_damage"
  | "after_damage"
  | "judgment"
  | "slash_targeted"
  | "hand_card_lost"
  | "equip_lost"
  | "card_used"
  | "peach_save"
  | "dying"
  | "card_discarded"
  | "discard_phase_start"
  | "end_phase_start"
  | "provide_response"
  | "play_phase_end"
  | "discard_phase_end"
  | "heal"
  | "judgment_resolved"
  | "slash_dodged"
  | "slash_additional_targets"
  | "card_given"
  | "game_start"
  | "hp_lost"
  | "pindian_resolved"
  | "death"
  | "draw_phase_end";

export type SkillKind = "active" | "triggered" | "conversion" | "passive" | "lord";

/** 主动技能的目标取向（只影响 AI 选目标，不参与合法性校验）。 */
export type SkillTargetIntent = "enemy" | "ally" | "any";

/** `rules.targetImmunity.cards` 允许的牌类。 */
export type TargetImmunityCard = "slash" | "duel" | "snatch" | "indulgence" | "supplies-cut";

export type WeaponType =
  | "诸葛连弩"
  | "雌雄双股剑"
  | "青釭剑"
  | "寒冰剑"
  | "银月枪"
  | "古锭刀"
  | "丈八蛇矛"
  | "青龙偃月刀"
  | "贯石斧"
  | "方天画戟"
  | "麒麟弓"
  | "朱雀羽扇";
export type ArmorType = "八卦阵" | "仁王盾" | "藤甲" | "白银狮子";
export type DefenseHorseType = "的卢" | "绝影" | "爪黄飞电" | "骅骝";
export type AttackHorseType = "赤兔" | "大宛" | "紫骍";
export type TreasureType = "木牛流马";

/** 判定区里的一张延时锦囊（`player.delayedTricks` 的元素）。 */
export type DelayedTrickEntry = { cardType: CardType; sourcePlayerId: string; card?: Card };

/** 玩家状态（只读视图；改动必须走 ctx 方法）。 */
export type Player = {
  id: string;
  name: string;
  role: PlayerRole;
  gender: "男" | "女";
  general: string;
  /** Phase 11：武将势力（建局时从武将定义填入；`getKingdom(player)` 缺省时反查武将名）。 */
  kingdom?: string;
  /** Phase 11：额外手牌上限修正（求和；默认 0），由 `ctx.addHandLimitDelta` 设置。 */
  handLimitDeltaExtra?: number;
  /** 技能 id 列表：内置技能就是中文技能名，外部技能是 `<文件夹名>/<技能名>`。 */
  skills: string[];
  isAI: boolean;
  hp: number;
  maxHp: number;
  hand: Card[];
  weapon: WeaponType | null;
  armor: ArmorType | null;
  defenseHorse: DefenseHorseType | null;
  attackHorse: AttackHorseType | null;
  treasure: TreasureType | null;
  /** 木牛流马里的牌（也算手牌上限；用 ctx 的 sources 接口操作）。 */
  treasureCards: Card[];
  delayedTricks: DelayedTrickEntry[];
  alive: boolean;
  faceDown: boolean;
  /** 铁索连环（横置）状态。 */
  chained: boolean;
};

export type GeneralDefinition = {
  kingdom: string;
  name: string;
  gender: "男" | "女";
  maxHp: number;
  skills: string[];
  /** 潜在技能（觉醒获得类）：loader 会加载并注册，但不开局持有。 */
  latentSkills?: string[];
  description?: string;
};

/**
 * 声明式规则词汇表（`rules`）；语义与合并方式见 `docs/generals-pack-api.md`「规则词汇表」。
 * 固定数值用这里，运行时变量用代码技能的 `handLimit(player)`。
 */
export type SkillRules = {
  /** 计算距离时 -N（求和）。 */
  distanceDelta?: number;
  /** Phase 12：其他角色计算与持有者的距离时 +N（求和；飞影）。 */
  incomingDistanceDelta?: number;
  /** 使用受距离限制的锦囊无距离限制（OR）。 */
  trickDistanceExempt?: boolean;
  /** 出牌阶段使用【杀】无次数限制（OR）。 */
  slashLimitExempt?: boolean;
  /** 需 N 张闪/杀响应（取最大，默认 1）。 */
  responseMultiplier?: number;
  /** 不能成为某些牌的目标（并集）。 */
  targetImmunity?: { cards: TargetImmunityCard[]; requireEmptyHand?: boolean };
  /** 摸牌阶段摸牌数 ±N（求和）。 */
  drawPhaseDelta?: number;
  /** 【杀】/【决斗】伤害 ±N（求和，仅本回合已发动的技能）。 */
  damageDelta?: number;
  /** 被【桃】救起时额外回复 N（求和）。 */
  peachSaveBonus?: number;
  /** 本回合未使用/打出过【杀】时可跳过弃牌阶段（OR）。 */
  skipDiscardPhaseIfNoSlash?: boolean;
  /** 手牌上限 +N（求和；默认上限 = 当前体力值）。 */
  handLimitDelta?: number;
};

/** 当牌转换：把满足 `from` 的牌当作 `to` 使用或打出。 */
export type SkillConversion = {
  from: {
    suit?: CardSuit[];
    color?: CardColor[];
    type?: CardType[];
  };
  /** 只放行 `杀/火杀/雷杀/桃/闪/无懈可击`；其他牌类 loader 报错。 */
  to: CardType;
  /** 可作为哪些响应时机打出；必须与 `to` 对得上。缺省 = 只能在出牌阶段主动使用。 */
  asResponse?: ResponseKind[];
};

/** 触发钩子收到的上下文数据；只有部分字段对特定触发点有意义（见各字段注释）。 */
export type SkillEventPayload = {
  /** 触发相关玩家（多数触发点的"你"）。 */
  actor?: Player;
  source?: Player | null;
  target?: Player;
  /**
   * `card_used`：本次使用牌的目标（结算前；无目标的牌为空数组）。
   * 全体锦囊按实际影响范围填入（南蛮/万箭 = 除使用者外的存活角色；五谷/桃园 = 所有存活角色；闪电 = 使用者本人）。
   */
  targets?: Player[];
  /** `before_draw`：可改写摸牌数。 */
  drawCount?: number;
  damage?: number;
  /** Phase 13：`before_damage`/`after_damage` 的伤害属性（fire/thunder/null 普通），如狂风/大雾。 */
  damageKind?: DamageKind | null;
  /**
   * `card_used`：`"使用"` 或 `"打出"`；`card_discarded`：`"弃置"` 或 `"判定"`；
   * 其他触发点含义另见文档。
   */
  reason?: string;
  /**
   * `card_discarded`：进入弃牌堆的牌（钩子可按 id 从 `ctx.discardPile` 取走，如落英）。
   * 其他触发点见 `src/engine/types.ts` 的字段注释。
   */
  card?: Card;
  /** `judgment`：判定牌；改成别的牌 = 改判（替换牌须由钩子自己从原区域移除）。 */
  judgmentCard?: Card;
  /** `equip_lost`：失去的装备牌类（装备区没有 Card 实体）。 */
  equip?: CardType;
  /** `slash_targeted`：置 `true` 取消本次杀。 */
  canceled?: boolean;
  /**
   * `slash_targeted`：钩子可改写本次杀需要的闪张数（如短兵令距离为 1 的目标
   * 需 2 张闪抵消；不填时取攻击方 `rules.responseMultiplier`，默认 1）。
   */
  requireDodgeCount?: number;
  /** 与 `requireDodgeCount` 配对：日志里说明"需 N 张闪"的原因（如"短兵"）。 */
  requireDodgeCountLabel?: string;
  /** `discard_phase_start`：置 `true` 跳过整个弃牌阶段。 */
  skipDiscardPhase?: boolean;
  /** `peach_save`：累加"每张桃额外回复"的点数。 */
  peachSaveBonus?: number;
  /** `provide_response`：本次要响应的时机。 */
  need?: ResponseKind;
  /** `provide_response`：可选来源；钩子可就地 push（来源必须带 `viaSkill`）。 */
  responseSources?: CardSource[];
  /** Phase 11：`heal` / `hp_lost` 的实际回复/失去量（已按体力上限封顶后的实数）。 */
  amount?: number;
  /** Phase 11：`card_given` 给出的牌（一次给牌动作里的全部牌）。 */
  cards?: Card[];
  /** Phase 11：`slash_dodged` 的抵消方式：`"dodge"`（打出闪）/ `"bagua"`（八卦阵判定为红视为闪）。 */
  via?: string;
  /** Phase 11：`pindian_resolved` 的赢家（拼点牌已交给赢家）。 */
  winner?: Player;
  /** Phase 11：`pindian_resolved` 双方亮出的拼点牌（`initiatorCard` 为发起者的牌，`targetCard` 为另一方的牌；此时两张牌都在赢家手牌里）。 */
  initiatorCard?: Card;
  targetCard?: Card;
};

/** 一个可选牌来源（手牌 / 木牛内牌 / 装备区 / 牌堆顶）。 */
export type CardSource = {
  sourceId: string;
  origin: CardOrigin;
  card?: Card;
  label: string;
  /** 当牌转换来源的技能 id（防伪造凭据）。 */
  viaSkill?: string;
  /** 当牌转换成的牌类。 */
  asType?: CardType;
};

/**
 * Phase 11：本回合内对某名玩家使用【杀】的动态加成（由技能在条件满足时经
 * `ctx.addSlashBonus(player, bonus)` 登记，回合开始时清空；多个加成按"数值求和、
 * 布尔 OR、谓词 OR"合并）。静态的"杀无次数限制"仍走 `rules.slashLimitExempt`，
 * 这里只表达"发动后才生效"的条件型加成（天义获胜 / 枪舞判定 / 诈降等）。
 * 谓词收到本次使用的杀牌（`undefined` = 无实体牌的杀，如丈八蛇矛转化）。
 */
export type SlashBonus = {
  /** 本回合可多使用【杀】的次数（求和）。 */
  extraUses?: number;
  /** 本回合使用的【杀】无距离限制（OR）。 */
  ignoreDistance?: boolean;
  ignoreDistanceIf?: (card: Card | undefined) => boolean;
  /** 本回合【杀】可额外指定的目标数（求和；自动挑选）。 */
  extraTargets?: number;
  /** 本回合使用的【杀】不可被响应（OR）。 */
  unrespondable?: boolean;
  unrespondableIf?: (card: Card | undefined) => boolean;
  uncountedIf?: (card: Card | undefined) => boolean;
};

export type InteractionTrigger = { cardName: string; actorId: string };

export type InteractionRequest =
  | {
      kind: "respond";
      requestId: number;
      responderId: string;
      trigger: InteractionTrigger;
      responseKind: ResponseKind;
      sources: CardSource[];
      allowPass: true;
      reason: string;
    }
  | {
      kind: "collateral";
      requestId: number;
      targetId: string;
      actorId: string;
      victims: string[];
      sources: CardSource[];
      allowHandOverWeapon: boolean;
      reason: string;
    }
  | {
      kind: "choose-discard";
      requestId: number;
      playerId: string;
      reason: string;
      sources: CardSource[];
      count: number;
      allowPass: boolean;
      passLabel?: string;
    }
  | {
      kind: "choose-suit";
      requestId: number;
      playerId: string;
      reason: string;
      suits: CardSuit[];
    }
  | {
      kind: "optional-effect";
      requestId: number;
      playerId: string;
      effect: string;
      reason: string;
    };

export type InteractionDecision =
  | { choice: "pass" }
  | { choice: "card"; sourceId: string }
  | { choice: "target"; targetId: string; sourceId?: string }
  | { choice: "suit"; suit: CardSuit }
  | { choice: "effect"; enabled: boolean };

/**
 * 代码技能能用的引擎能力集合（运行时就是存活的对局实例）。
 *
 * 隐式约定（漏做会**静默**坏掉，详见 `docs/generals-pack-api.md`）：
 * - `requestDiscardSelection` 返回的牌**不会自动进弃牌堆**，调用方要走 `ctx.discardCards(...)` 置入
 *   （逐张发 `card_discarded` 触发点）；**不要直接 `ctx.discardPile.push`**，否则落英等监听弃牌的技能收不到
 *   （例外：「使用/打出」的牌入堆、展示后置入弃牌堆如涯角/称象未获得的牌、装备重建牌——这些不是「弃置」）；
 * - 造成伤害后必须走 `resolveDeaths()` → `resolveWinner()` → `advanceIfCurrentPlayerDead(logs)`；
 * - 失去手牌必须走 `removeHandCardAt`，否则连营等"失去手牌"技能不触发；
 * - `judgment` 改判时替换牌要从原区域移除，引擎只负责把它置入弃牌堆；
 * - 别在钩子里做会再次触发同一钩子的事（`card_used` 里再"使用"牌会无限递归）；
 * - 触发钩子里**无法交互式选目标**（`InteractionRequest` 没有"选玩家"类型）：
 *   需要选人的效果请像内置「英魂」那样自动挑选，或把技能做成 `kind: "active"` + `getTargets`。
 */
export type SkillModuleCtx = {
  /** 全部玩家（只读遍历；改状态用下面的方法）。 */
  players: Player[];
  discardPile: Card[];
  currentPlayer: Player;
  phase: TurnPhase;
  slashUsedThisTurn: boolean;
  /** Phase 11：本回合内各玩家已使用的【杀】次数（按玩家计）。 */
  slashUsedCountThisTurn: Map<string, number>;
  /** Phase 11：本回合内各玩家登记的【杀】动态加成（回合开始时清空）。 */
  slashBonusThisTurn: Map<string, SlashBonus[]>;
  /** Phase 11：本回合内"距离视为指定值"的改写（attackerId → targetId → 距离，双向存储）。 */
  distanceOverrideThisTurn: Map<string, Map<string, number>>;
  /** Phase 11：本回合内被禁"对其他角色使用牌"的玩家。 */
  cannotTargetOthersThisTurn: Set<string>;
  /** Phase 11：本回合内被禁使用【杀】的玩家（天义拼点落败）。 */
  slashBannedThisTurn: Set<string>;
  rng: () => number;
  skillUsedThisTurn: Map<string, Set<string>>;
  /** Phase 9：本轮已用过的技能（轮次回到起始座位时引擎自动清空）。 */
  skillUsedThisRound: Map<string, Set<string>>;
  skillCountsThisTurn: Map<string, Map<string, number>>;
  skillFlagsThisTurn: Map<string, Set<string>>;
  optionalEffectDecisions: Map<string, boolean>;
  /** 按 id 取玩家；不存在即抛错。 */
  mustGetPlayer(id: string): Player;
  /** 引擎 RNG（禁止 Math.random）。 */
  randomIndex(length: number): number;
  /** 问一次交互（返回决策；无人应答时引擎给默认）。 */
  decide(request: InteractionRequest): Promise<InteractionDecision>;
  nextInteractionId(): number;
  hasSkill(player: Player, skill: string): boolean;
  markSkillUsed(playerId: string, skill: string): void;
  /** Phase 9：记一次"本轮已用过该技能" / 查"本轮是否已用过该技能"（"每轮限一次"类技能用）。 */
  markSkillUsedThisRound(playerId: string, skill: string): void;
  isSkillUsedThisRound(playerId: string, skill: string): boolean;
  shouldActivateOptionalEffect(player: Player, effect: string): Promise<boolean>;
  /** 玩家可用的全部来源（手牌 + 木牛内牌），统一编号。 */
  buildUsableSources(player: Player): CardSource[];
  /** 按来源 id 看一张可用牌（不取走；供"先看牌再给牌"用）。 */
  peekUsableCard(player: Player, sourceId: string): (CardSource & { card: Card }) | undefined;
  /** 是否为装备牌（引擎的装备列表，新增装备自动跟进；包里不要硬编码装备名）。 */
  isEquipCard(cardType: CardType): boolean;
  requestDiscardSelection(player: Player, count: number, reason: string, providedSources?: CardSource[]): Promise<Card[]>;
  /** "弃置任意张牌"：逐张询问直到放弃，返回实际弃置张数（已入弃牌堆并结算失去装备）。 */
  requestFlexibleDiscard(player: Player, reason: string, logs: string[]): Promise<number>;
  /** "弃置一张牌"的可选范围：手牌 + 木牛流马内存牌 + 装备区（装备来源 id 为 `equip:<槽位>`）。 */
  buildAnyDiscardSources(player: Player): Array<CardSource & { card: Card }>;
  /**
   * 弃置一张牌（含装备区；官方文本为「弃置一张牌」时用它，而不是只含手牌/木牛的
   * `requestDiscardSelection`）：选一张并**直接弃置**——入弃牌堆并发 `card_discarded`；
   * 弃装备时清空槽位、木牛流马连带弃内存牌、结算失去装备（白银狮子回血/枭姬等）。
   * `allowPass` 为 true 时客户端显示「放弃」；放弃或无牌可弃返回 null。
   * 不写"某某弃置了 X"一行（调用方按技能口径写），结算附带日志写入 `logs`。
   */
  requestDiscardAnyCard(player: Player, reason: string, logs: string[], allowPass?: boolean): Promise<Card | null>;
  removeUsableCardBySourceId(player: Player, sourceId: string): Promise<Card | undefined>;
  removeHandCardAt(player: Player, index: number, logs?: string[]): Promise<Card | undefined>;
  /** 摸牌（从牌堆顶）。 */
  drawCard(): Card | null;
  drawCards(playerId: string, count: number): number;
  drawTopCards(count: number): Card[];
  /** Phase 11：只看牌堆顶 N 张（不取走）。 */
  peekTopCards(count: number): Card[];
  /** Phase 11：只看牌堆底 N 张（不取走）。 */
  peekBottomCards(count: number): Card[];
  /** Phase 11：从牌堆底取 N 张。 */
  drawBottomCards(count: number): Card[];
  placeCardsOnTop(cards: Card[]): void;
  placeCardsOnBottom(cards: Card[]): void;
  /** Phase 11：按武将名取势力（内置与外部包通用）。 */
  getKingdom(player: Player): string;
  /** Phase 11：存活角色的势力数（自守的 X）。 */
  countKingdoms(): number;
  /** Phase 11：两名角色的距离（按座位环 + 马匹 + 静态修正 + 本回合距离改写）。 */
  getDistance(attacker: Player, target: Player): number;
  /** Phase 11：角色的攻击范围（武器决定）。 */
  getAttackRange(player: Player): number;
  /** Phase 11：能否在攻击范围内对目标使用【杀】（可带本次杀牌，供条件型加成判断）。 */
  canReachForSlash(attacker: Player, target: Player, card?: Card): boolean;
  /** Phase 11：把牌交给其他角色（发 `card_given`）。 */
  giveCards(from: Player, to: Player, cards: Card[], reason: string, logs: string[]): Promise<void>;
  /** Phase 11：回复体力（发 `heal`；返回实际回复量）。 */
  healPlayer(target: Player, amount: number, source: Player | null, reason: string, logs: string[]): Promise<number>;
  /** Phase 11：失去体力（发 `hp_lost`；调用方随后结算死亡/胜负）。 */
  loseHp(player: Player, amount: number, reason: string, logs: string[]): Promise<void>;
  /**
   * Phase 11：拼点（双方各随机亮一张手牌比点数；赢家获得两张拼点牌；
   * 任一方无手牌时返回 null；平局视为发起者没赢）。
   */
  pindian(initiator: Player, target: Player, logs: string[]): Promise<{ winner: Player; initiatorCard: Card; targetCard: Card } | null>;
  /** Phase 11：登记本回合的【杀】动态加成（天义/枪舞/诈降等；回合开始时清空）。 */
  addSlashBonus(player: Player, bonus: SlashBonus): void;
  /** Phase 11：本回合内禁该角色使用【杀】（天义拼点落败；回合开始时清空）。 */
  banSlashForTurn(player: Player): void;
  /** Phase 11：本回合内把两名角色的距离视为指定值（奋迅；双向生效，回合开始时清空）。 */
  setDistanceForTurn(attacker: Player, target: Player, distance: number): void;
  /** Phase 11：本回合内该角色不能对其他角色使用牌（自守第 1 版/雉盗；回合开始时清空）。 */
  setCannotTargetOthers(player: Player): void;
  /** Phase 11：查本回合是否已被禁指定他人。 */
  isTargetingOthersBlocked(player: Player): boolean;
  /** Phase 11：给目标的手牌上限加修正（流矢 -1；存在玩家对象上，快照/UI 与引擎一致）。 */
  addHandLimitDelta(target: Player, delta: number): void;
  /**
   * 登记/更新/清除公开状态（标记数/计数进度/增伤等场上可见效果，进快照 `statuses`，
   * 三端只渲染 label）。同 key 覆盖旧 label；label 传 null 清除。
   * 状态变化处必须同步登记、失效（回合结束/标记耗尽等）时必须清除，否则界面显示过期状态。
   * key 建议用技能命名空间 id（如 "群杜预/武库"）；与引擎派生 key 相同
   * （如 "engine:hand-limit-delta"）时登记 label 覆盖派生 label。
   * 只影响展示，不参与结算——结算真相仍在技能自己的状态里。
   */
  setPublicStatus(player: Player, key: string, label: string | null): void;
  discardFromPlayerHand(player: Player, count: number, logs: string[]): Promise<number>;
  discardSelfCards(player: Player, count: number): Promise<string[]>;
  /**
   * Phase 10：牌因"弃置/判定"进入弃牌堆的中央入口——逐张置入并发出 `card_discarded`
   * 触发点（`actor` 为牌的原主）。**包技能弃牌时一律走这里，不要直接 `ctx.discardPile.push`**，
   * 否则落英等监听弃牌的技能收不到触发点；"使用/打出"的牌入堆仍直接 push。
   * 调用方负责先把牌从原区域移出（`requestDiscardSelection` 返回的牌已移出）。
   */
  discardCards(cards: Card[], actor: Player, reason: "弃置" | "判定", logs: string[]): Promise<void>;
  takeRandomHandCard(player: Player, receiver: Player): Promise<Card | undefined>;
  hasRemovableCard(player: Player): boolean;
  removeRandomCardFromPlayer(player: Player, mode: "弃置" | "获得", receiver?: Player): Promise<string[]>;
  /** 判定：翻一张判定牌（会自动触发 `judgment` 钩子）。 */
  drawJudgmentCard(reason: string, logs: string[], owner: Player): Promise<Card | null>;
  /** 造成伤害（**之后必须自己结算死亡/胜负**）。 */
  applyDamage(
    source: Player | null,
    target: Player,
    amount: number,
    reason: string,
    logs: string[],
    damageCard?: Card,
    damageKind?: DamageKind | null,
    isChainSpread?: boolean,
  ): Promise<void>;
  resolveDuel(user: Player, target: Player): Promise<string[]>;
  /**
   * 完整结算一张杀（含闪响应/铁骑/藤甲/濒死/胜负/回合推进）。
   * 调用方自己负责把源牌移出手牌并置入弃牌堆，并把 `card` 传进来当伤害来源牌。
   */
  useSlash(
    attacker: Player,
    target: Player,
    options?: { kind?: SlashKind; card?: Card; fromSerpent?: boolean },
  ): Promise<string[]>;
  resolveDeaths(): Promise<string[]>;
  /** Phase 12：直接死亡（不进濒死、不求桃；发 `death` 触发点并结算击杀奖惩，如神关羽武魂）。 */
  killPlayer(player: Player, source: Player | null, logs: string[]): Promise<void>;
  resolveWinner(): string[];
  advanceIfCurrentPlayerDead(logs: string[]): Promise<void>;
};

/** 公开状态条目（快照 `players[].statuses` 的元素；key 稳定标识，label 给玩家看）。 */
export type PublicStatus = { key: string; label: string };

export type PackSkillHook = (ctx: SkillModuleCtx, payload: SkillEventPayload, logs: string[]) => void | Promise<void>;

/**
 * 一个技能的完整声明（`.skill.json` 与 `.skill.ts` 归一到此结构）。
 *
 * 代码技能专有：`canUse` / `getTargets` / `play` / `handLimit` / `onTrigger` /
 * `canUseConversion` / `onConversionUsed` / `globalHook`；
 * 声明式技能（`.skill.json`）只能用其余的字段，见 `schema/skill.schema.json`。
 */
export type SkillModule = {
  id: string;
  displayName: string;
  kind: SkillKind;
  /** 必填：AI 与 UI 的唯一来源（会进 AI 上下文与 rules.md §14）。 */
  description: string;
  triggers?: SkillTrigger[];
  /** 需要询问"是否发动"。 */
  optional?: boolean;
  /** 预留的钩子顺序（当前引擎不排序，写了也不生效）。 */
  priority?: number;
  requiresTarget?: boolean;
  targetIntent?: SkillTargetIntent;
  /** 出牌动作标签。 */
  label?: string;
  rules?: SkillRules;
  /** 当牌转换（声明式即可生效；出牌阶段与响应时机都覆盖）。 */
  conversions?: SkillConversion[];
  /** 手牌上限的运行时修正（**纯函数**，只读传入的 player）。 */
  handLimit?(player: Player): number;
  /** Phase 12：运行时距离修正（纯函数；正数 = 计算与其他角色的距离 -N），与 rules.distanceDelta 求和。 */
  distanceDelta?(player: Player): number;
  canUse?(ctx: SkillModuleCtx, player: Player): boolean;
  getTargets?(ctx: SkillModuleCtx, player: Player): string[];
  play?(ctx: SkillModuleCtx, player: Player, targetId?: string): Promise<string[]>;
  onTrigger?: Partial<Record<SkillTrigger, PackSkillHook>>;
  /** 全局钩子：置 true 后每次事件都触发（默认只在事件相关玩家拥有该技能时触发）；钩子需自行定位持有者。 */
  globalHook?: boolean;
  /** 当牌转换的门控（只对带 `conversions` 的代码技能有意义；必须纯，只读）。 */
  canUseConversion?(ctx: SkillModuleCtx, player: Player, conversion: SkillConversion): boolean;
  /** 当牌转换成功结算后调用一次（扣费：移去标记、记限次）。 */
  onConversionUsed?(ctx: SkillModuleCtx, player: Player, conversion: SkillConversion, logs: string[]): void | Promise<void>;
};
