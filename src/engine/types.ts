import { Card, CardType } from "./cards.js";
import { CardSource, ResponseKind } from "./interaction.js";

export type { CardSource, DecisionHandler, InteractionDecision, InteractionRequest, ResponseKind } from "./interaction.js";

export enum TurnPhase {
  Judgment = "判定阶段",
  Draw = "摸牌阶段",
  Play = "出牌阶段",
  Discard = "弃牌阶段",
  End = "结束阶段",
}

export type Player = {
  id: string;
  name: string;
  role: PlayerRole;
  gender: "男" | "女";
  general: string;
  /**
   * Phase 11：武将势力（建局时由 `createPlayer` 从武将定义填入；快照直接携带，
   * 供"全场势力数"（自守）等技能读取。缺省时用 `getKingdom(player)` 从武将名反查。
   */
  kingdom?: string;
  /**
   * Phase 11：额外手牌上限修正（求和；默认 0）。由 `ctx.addHandLimitDelta(target, delta)`
   * 设置（如流矢令目标手牌上限 -1），`getHandLimit` 统一计入；过期由设置方在合适的
   * 触发点清零（如目标回合结束时加回）。存在玩家对象上而非对局 map 里，
   * 因此快照/UI 与引擎算出同一个上限。
   */
  handLimitDeltaExtra?: number;
  skills: SkillId[];
  isAI: boolean;
  hp: number;
  maxHp: number;
  hand: Card[];
  weapon: WeaponType | null;
  armor: ArmorType | null;
  defenseHorse: DefenseHorseType | null;
  attackHorse: AttackHorseType | null;
  treasure: TreasureType | null;
  treasureCards: Card[];
  delayedTricks: Array<{ cardType: CardType; sourcePlayerId: string; card?: Card }>;
  alive: boolean;
  faceDown: boolean;
  /** 铁索连环状态（横置）：受到属性伤害时会向其他连环角色传导 */
  chained: boolean;
};

export const SkillName = {
  Heroic: "英姿",
  Roar: "咆哮",
  Assault: "强袭",
  JuShou: "据守",
  JieWei: "解围",
  JianXiong: "奸雄",
  HuJia: "护驾",
  QingGuo: "倾国",
  LuoShen: "洛神",
  GangLie: "刚烈",
  LuoYi: "裸衣",
  TuXi: "突袭",
  TianDu: "天妒",
  YiJi: "遗计",
  FanKui: "反馈",
  GuiCai: "鬼才",
  RenDe: "仁德",
  JiJiang: "激将",
  WuSheng: "武圣",
  LongDan: "龙胆",
  MaShu: "马术",
  TieQi: "铁骑",
  GuanXing: "观星",
  KongCheng: "空城",
  JiZhi: "集智",
  QiCai: "奇才",
  ZhiHeng: "制衡",
  JiuYuan: "救援",
  FanJian: "反间",
  KuRou: "苦肉",
  QianXun: "谦逊",
  LianYing: "连营",
  GuoSe: "国色",
  LiuLi: "流离",
  JieYin: "结姻",
  XiaoJi: "枭姬",
  WuShuang: "无双",
  LiJian: "离间",
  BiYue: "闭月",
  QingNang: "青囊",
  JiJiu: "急救",
  JiAng: "激昂",
  HunZi: "魂姿",
  YingHun: "英魂",
  ZhiBa: "制霸",
} as const;

/** 技能身份：内置技能名，或外部武将包的命名空间 id（如 `吕蒙/克己`）。 */
export type SkillId = string;

/** 兼容旧写法：类型位置仍可用 `SkillName` / `SkillName[]`（等价 `SkillId`）。 */
export type SkillName = SkillId;

/** 内置技能的字面量联合（用于注册表穷尽性校验）。 */
export type BuiltinSkillId = (typeof SkillName)[keyof typeof SkillName];

/** 势力常量。外部包可用自定义势力字符串。 */
export const KINGDOM = {
  Wei: "魏",
  Shu: "蜀",
  Wu: "吴",
  Qun: "群雄",
} as const;


export type GameAction =
  | {
      type: "play";
      cardIndex: number;
      label: string;
      requiresTarget: boolean;
      targets: string[];
      /** 该牌结算时需要从目标处选择一张牌（如顺手牵羊/过河拆桥），客户端据此决定是否弹出选牌提示 */
      needsTargetCard?: boolean;
      /**
       * 当牌转换（Phase 7）：本次"使用"是外部武将包 `conversion` 把这张牌当成 `convertTo` 用。
       * `cardIndex <= -10000` 时必填（手牌 `-10000 - 手牌下标`；木牛流马内牌 `-20000 - 木牛下标`）。
       */
      convertVia?: SkillId;
      convertTo?: CardType;
    }
  | {
      type: "skill";
      skill: SkillId;
      label: string;
      requiresTarget: boolean;
      targets: string[];
    }
  | {
      type: "end";
      label: string;
    };

/**
 * 公开状态条目：一切"场上所有人都能看到"的持续效果（标记数、增伤、禁杀、计数进度…）
 * 统一以 {key, label} 出现在快照里，三端只渲染 label，不必认识每个技能。
 * key 是稳定标识（同 key 覆盖更新、label=null 清除），label 是给玩家看的文案。
 */
export type PublicStatus = {
  key: string;
  label: string;
};

/**
 * 快照里的玩家：在引擎 `Player` 之上多出派生/登记的公开信息。
 * 这些字段只存在于快照（`getSnapshot` 每次现算、恒有值），不回写引擎玩家对象。
 * 类型上标可选：向后兼容（旧服务端/手写 mock 快照没有这些字段，客户端按缺省处理），
 * 也避免把 `Player` 当快照玩家用的既有代码（AI 层类型谓词）被必填字段打爆。
 */
export type SnapshotPlayer = Player & {
  /** 公开状态：包技能经 `ctx.setPublicStatus` 登记 + 引擎派生（酒/禁杀/杀加成/距离改写等）。 */
  statuses?: PublicStatus[];
  /** 计算后的手牌上限（`getHandLimit`：体力 + 技能修正 + 流矢等按目标修正）。 */
  handLimit?: number;
  /** 本回合已发动过的技能 id（限一次类技能的"已用"展示）。 */
  usedSkillsThisTurn?: string[];
  /** 本轮已发动过的技能 id（每轮限一次类）。 */
  usedSkillsThisRound?: string[];
};

export type GameSnapshot = {
  turn: number;
  /** 当前轮次（从 1 开始；回到起始座位时 +1）。 */
  round: number;
  currentPlayerId: string;
  phase: TurnPhase;
  players: SnapshotPlayer[];
  winner: "human" | "ai" | "draw" | null;
  gameOver: boolean;
  slashUsed: boolean;
  deckCount: number;
  discardCount: number;
};

export type GameInitOptions = {
  playerCount: number;
  aiCount: number;
  openingHandCount: number;
  humanName: string;
  humanRole: PlayerRole;
  humanGeneral: string;
};

export type NetworkPlayerConfig = {
  id: string;
  name: string;
  isAI?: boolean;
  /**
   * 调试用：直接指定该座位使用的武将（`GENERAL_LIBRARY` 里的名字，联机 CLI `--general=<武将名>`）。
   * 缺省为随机分配未占用的武将；指定的武将若不在池中或已被前面的座位占用，建局即报错（不静默改名）。
   */
  general?: string;
};

export type GeneralDefinition = {
  kingdom: string;
  name: string;
  gender: "男" | "女";
  maxHp: number;
  skills: SkillId[];
  /**
   * 潜在技能（Phase 8）：觉醒/获得类技能的"未解锁"形态。loader 会加载并注册它们，
   * 但**不开局持有**——`skills` 才是玩家开局的技能表；潜在技能需由其他技能在对局中
   * 把命名空间 id（如 `"群杜预/滅吳"`）push 进 `player.skills` 才能生效。
   * 声明在 `general.json` 的 `latentSkills` 里，与 `skills` 不得重叠。
   */
  latentSkills?: SkillId[];
  /** 可选的一句话设定（外部包 `general.json` 的 `description`）；给 UI/未来 AI 用，引擎逻辑不读。 */
  description?: string;
};

/**
 * Phase 11：本回合内对某名玩家使用【杀】的动态加成（由技能在条件满足时经
 * `ctx.addSlashBonus(player, bonus)` 登记，回合开始时清空；多个加成按"数值求和、
 * 布尔 OR、谓词 OR"合并）。静态的"杀无次数限制"仍走 `rules.slashLimitExempt`，
 * 这里只表达"发动后才生效"的条件型加成（天义获胜 / 枪舞判定 / 诈降等）。
 * 谓词收到本次使用的杀牌（`undefined` = 无实体牌的杀，如丈八蛇矛转化）：
 *  - `ignoreDistanceIf`：该杀无距离限制；
 *  - `uncountedIf`：该杀不计入使用次数（也不消耗次数上限）；
 *  - `unrespondableIf`：该杀不可被响应（不可被闪，八卦阵也不判定）。
 */
export type SlashBonus = {
  /** 本回合可多使用【杀】的次数（求和）。 */
  extraUses?: number;
  /** 本回合使用的【杀】无距离限制（OR）。 */
  ignoreDistance?: boolean;
  ignoreDistanceIf?: (card: Card | undefined) => boolean;
  /** 本回合【杀】可额外指定的目标数（求和；自动挑选，见 `expandSlashTargets`）。 */
  extraTargets?: number;
  /** 本回合使用的【杀】不可被响应（OR）。 */
  unrespondable?: boolean;
  unrespondableIf?: (card: Card | undefined) => boolean;
  uncountedIf?: (card: Card | undefined) => boolean;
};

/**
 * 技能触发点 / 拦截点（Phase 0 的 4 个基础触发点 + Phase 6 的 7 个拦截点 + Phase 7 的 `provide_response`
 * + Phase 8 的准备/结束阶段触发点 + Phase 9 的 `dying` + Phase 10 的 `card_discarded`
 * + Phase 11 的 10 个（`play_phase_end` / `discard_phase_end` / `heal` / `judgment_resolved` /
 * `slash_dodged` / `slash_additional_targets` / `card_given` / `game_start` / `hp_lost` /
 * `pindian_resolved`），共 26 个）。
 *
 * 事件类触发点只通知（钩子可改写 payload 里的数值，如 `drawCount`）；
 * 拦截类触发点可改写/否决引擎即将执行的行为（`judgment` / `slash_targeted` / `peach_save` /
 * `discard_phase_start` / `provide_response`，见各字段注释）。
 * `dying` 是事件类（`actor` 为濒死者，`reason` 为"濒死"），在桃救援之前发出：
 * 钩子可直接回复濒死者体力救人（如挽危/约俭），体力回到 1 点以上后救援循环自动跳过；
 * 监听"其他角色濒死"时技能须声明 `globalHook: true`。
 * `card_discarded` 是事件类（`actor` 为牌的原主，`card` 为进入弃牌堆的牌，`reason` 为"弃置"/"判定"），
 * 在牌置入弃牌堆后逐张发出：钩子可把该牌从弃牌堆移走获得之（如落英）；监听"其他角色弃牌"时
 * 技能须声明 `globalHook: true`。只有"弃置/判定"原因的入堆才发此触发点，"使用/打出"的牌入堆不发
 * （如使用过的杀、打出的闪）；装备重建牌、拼点牌、洛神红牌也不发。
 * 单一真相：`SkillTrigger` 由本数组派生，loader 校验与钩子分发都读它，避免多处清单漂移。
 */
export const SKILL_TRIGGERS = [
  // Phase 8：准备阶段（回合开始、判定阶段之前）与结束阶段（弃牌阶段之后、回合结束之前）。
  "prepare_phase_start",
  "turn_start",
  "before_draw",
  "before_damage",
  "after_damage",
  "judgment",
  "slash_targeted",
  "hand_card_lost",
  "equip_lost",
  "card_used",
  "peach_save",
  // Phase 9：进入濒死状态时（桃救援之前发出；钩子可直接回复濒死者体力救人）。
  "dying",
  // Phase 10：牌因弃置/判定进入弃牌堆时（逐张发出，见 `card`/`reason` 字段注释）。
  "card_discarded",
  "discard_phase_start",
  "end_phase_start",
  "provide_response",
  // Phase 11：出牌阶段结束时（出牌阶段真正跑完才发；出牌阶段被跳过时不发）。
  "play_phase_end",
  // Phase 11：弃牌阶段结束时（弃牌结算完成后、结束阶段之前；跳过弃牌阶段时也发）。
  "discard_phase_end",
  // Phase 11：回复体力时（实际回复量 > 0 才发；`actor` 为回复来源，`target` 为被回复者，`amount` 为实际回复量）。
  "heal",
  // Phase 11：判定牌生效后（改判/鬼才之后、内置天妒之前；钩子可从弃牌堆取走判定牌，如戏志才天妒）。
  "judgment_resolved",
  // Phase 11：【杀】被【闪】抵消后（闪避最终成立时；贯石斧强制命中、青龙偃月刀追加杀时不发）。
  "slash_dodged",
  // Phase 11：【杀】目标已定、结算之前；钩子可往 `targets` 里追加目标（如短兵/寄篱）。
  "slash_additional_targets",
  // Phase 11：把牌交给其他角色时（`actor` 为给牌者，`target` 为受牌者，`cards` 为给出的牌）。
  "card_given",
  // Phase 11：对局开始时（发完初始手牌、第一回合开始之前；每名玩家各发一次，`actor` 为该玩家）。
  "game_start",
  // Phase 11：失去体力时（`actor` 为失去者，`amount` 为失去量；与"受到伤害"不同，如苦肉/绝情）。
  "hp_lost",
  // Phase 11：拼点结算后（拼点牌已交给赢家；`actor` 为拼点发起者，`target` 为另一方，
  // `winner` 为赢家，`initiatorCard`/`targetCard` 为双方亮出的拼点牌，如太史慈酣战）。
  "pindian_resolved",
  // Phase 12：角色阵亡后（濒死救援失败、`alive=false` 之后、击杀奖惩之前发出；
  // `actor` 为阵亡者，`source` 为击杀者（无来源/自杀时为 null）；钩子可在此结算
  // 死亡时效果，如神关羽武魂。钩子内让其他角色掉到 0 体力时，外层重扫会继续结算。
  "death",
  // Phase 13：摸牌阶段结束时（摸牌结算后、出牌阶段之前；摸牌阶段被跳过时也发，
  // 翻面跳过整个回合时不发；actor 为回合角色，如神诸葛亮七星换星）。
  "draw_phase_end",
] as const;

export type SkillTrigger = (typeof SKILL_TRIGGERS)[number];

export type SkillEventPayload = {
  actor?: Player;
  source?: Player | null;
  target?: Player;
  /**
   * `card_used`：本次使用牌的目标（结算前发出；无目标的牌为空数组）。
   * 全体锦囊按实际影响范围填入：南蛮入侵/万箭齐发 = 除使用者外的所有存活角色；
   * 五谷丰登/桃园结义 = 所有存活角色；闪电 = 使用者本人。
   * 打出响应牌（reason="打出"）时不填。
   * Phase 11：`slash_additional_targets` 复用本字段作追加目标列表（钩子就地 push；
   * 引擎只结算其中存活且非主目标的角色）。
   */
  targets?: Player[];
  drawCount?: number;
  damage?: number;
  /** Phase 13：before_damage/after_damage 的伤害属性（fire 火焰/thunder 雷电/null 普通），如狂风/大雾。 */
  damageKind?: "fire" | "thunder" | null;
  reason?: string;
  /**
   * 造成本次伤害的牌（如杀/决斗/锦囊），供奸雄等技能获取；`card_used`/`hand_card_lost` 里也复用此字段。
   * `card_discarded`：进入弃牌堆的牌（钩子可按 id 从 `ctx.discardPile` 取走）。
   */
  card?: Card;
  /**
   * `judgment`：本次判定牌。钩子可把它换成别的牌实现"改判"（引擎负责把替换牌置入弃牌堆并记录日志）。
   */
  judgmentCard?: Card;
  /** `equip_lost`：失去的装备牌类（装备区没有 Card 实体，只有牌类）。 */
  equip?: CardType;
  /**
   * `slash_targeted`：钩子置 `true` 表示取消本次杀（目标不再响应、不再受伤）。
   * 与"流离"这类改换目标不同，取消是直接终止结算。
   */
  canceled?: boolean;
  /**
   * `slash_targeted`：钩子可改写本次杀需要的闪张数（如短兵令距离为 1 的目标
   * 需 2 张闪抵消；不填时取攻击方 `rules.responseMultiplier`，默认 1）。
   */
  requireDodgeCount?: number;
  /** 与 `requireDodgeCount` 配对：日志里说明"需 N 张闪"的原因（如"短兵"）。 */
  requireDodgeCountLabel?: string;
  /** `discard_phase_start`：钩子置 `true` 表示跳过本次弃牌阶段。 */
  skipDiscardPhase?: boolean;
  /** `peach_save`：钩子可累加"每张桃额外回复"的点数（求和）。 */
  peachSaveBonus?: number;
  /**
   * `provide_response`：本次响应需要的牌（闪/杀/无懈可击/桃）。
   * 钩子据此判断自己的当牌转换能不能顶上。
   */
  need?: ResponseKind;
  /**
   * `provide_response`：本次响应可选牌来源。引擎先放好基础来源（含声明式 `conversion` 的转换来源），
   * 钩子可**就地 push** 额外来源（如代码技能把某种牌当闪）；
   * 这样"手上没有闪但技能能变出闪"的情况下也会询问玩家，而不是直接判定无法响应。
   * 钩子 push 的来源应带 `viaSkill`，否则 `consumeResponseCard` 不认（防伪造直接响应）。
   * Phase 11：来源也可来自牌堆顶（`origin: "deck"`，如傲才观看牌堆顶两张并用其中基本牌响应）；
   * 牌堆顶来源同样须带 `viaSkill`，引擎按 id 从牌堆取走该牌。
   */
  responseSources?: CardSource[];
  /**
   * Phase 11：`heal` / `hp_lost` 的实际回复/失去量（已按体力上限封顶后的实数）。
   */
  amount?: number;
  /**
   * Phase 11：`card_given` 给出的牌（一次给牌动作里的全部牌）。
   */
  cards?: Card[];
  /**
   * Phase 11：`slash_dodged` 的抵消方式：`"dodge"`（打出闪）/ `"bagua"`（八卦阵判定为红视为闪）。
   */
  via?: string;
  /**
   * Phase 11：`pindian_resolved` 的赢家（拼点牌已交给赢家）。
   */
  winner?: Player;
  /**
   * Phase 11：`pindian_resolved` 双方亮出的拼点牌（`initiatorCard` 为发起者的牌，
   * `targetCard` 为另一方的牌；此时两张牌都在赢家手牌里）。
   */
  initiatorCard?: Card;
  targetCard?: Card;
};

export type SkillHook = (payload: SkillEventPayload, logs: string[]) => void | Promise<void>;

export type RngFn = () => number;

export type ResponsePolicy = Partial<Record<ResponseKind, boolean>>;

export type ResponseOption = {
  id: string;
  kind: ResponseKind;
  label: string;
};

export type DiscardOption = {
  handIndex: number;
  cardId: string;
  cardType: CardType;
};

export type RemovableCardOption = {
  id: string;
  zone: "hand" | "weapon" | "armor" | "defenseHorse" | "attackHorse" | "treasure";
  cardType: CardType | null;
  label: string;
};

export enum PlayerRole {
  Lord = "主公",
  Loyalist = "忠臣",
  Rebel = "反贼",
  Traitor = "内奸",
}

export type WeaponType =
  | CardType.Crossbow
  | CardType.FemaleSword
  | CardType.QinggangSword
  | CardType.IceSword
  | CardType.SilverMoonSpear
  | CardType.GudingBlade
  | CardType.SerpentSpear
  | CardType.GreenDragonBlade
  | CardType.RockCleavingAxe
  | CardType.Halberd
  | CardType.KylinBow
  | CardType.VermilionFan;
export type ArmorType =
  | CardType.EightDiagram
  | CardType.RenWangShield
  | CardType.VineArmor
  | CardType.SilverLion;
export type DefenseHorseType = CardType.Dilu | CardType.JueYing | CardType.ZhuaHuangFeiDian | CardType.HuaLiu;
export type AttackHorseType = CardType.ChiTu | CardType.DaYuan | CardType.ZiXing;
export type TreasureType = CardType.WoodenOx;
export type EquipCardType = WeaponType | ArmorType | DefenseHorseType | AttackHorseType | TreasureType;
