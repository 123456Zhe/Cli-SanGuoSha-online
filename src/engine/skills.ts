import { Card, CardType } from "./cards.js";
import { DamageKind, SlashKind } from "./card-utils.js";
import { resolveGeneralByName } from "./generals.js";
import { getPackSkill } from "./skill-module.js";
import { getSkillRules, mergeSlashBonus, slashIsUncounted } from "./skill-rules.js";
import type { SkillModuleCtx } from "./skill-module.js";
import {
  CardSource,
  EquipCardType,
  GameAction,
  InteractionDecision,
  InteractionRequest,
  KINGDOM,
  Player,
  PlayerRole,
  SkillName,
  SlashBonus,
  TurnPhase,
} from "./types.js";

export type SkillUseContext = {
  players: Player[];
  discardPile: Card[];
  currentPlayer: Player;
  phase: TurnPhase;
  slashUsedThisTurn: boolean;
  /**
   * Phase 11：本回合内各玩家已使用的【杀】次数（按玩家计；忠勇追杀等"他人回合内用杀"
   * 也要单独计数，不能只用全局 `slashUsedThisTurn` 布尔量）。
   * `canPlaySlashInTurn` 以它为准；回合开始时由 `resetTurnSkillState` 清空。
   */
  slashUsedCountThisTurn: Map<string, number>;
  /**
   * Phase 11：本回合内各玩家登记的【杀】动态加成（天义/枪舞/诈降等；
   * `resetTurnSkillState` 清空）。合并语义见 `mergeSlashBonus`。
   */
  slashBonusThisTurn: Map<string, SlashBonus[]>;
  /**
   * Phase 11：本回合内"距离视为指定值"的改写（奋迅；attackerId → targetId → 距离，
   * 双向存储；`resetTurnSkillState` 清空）。
   */
  distanceOverrideThisTurn: Map<string, Map<string, number>>;
  /**
   * Phase 11：本回合内被禁"对其他角色使用牌"的玩家（自守第 1 版/雉盗；
   * `resetTurnSkillState` 清空）。
   */
  cannotTargetOthersThisTurn: Set<string>;
  /**
   * Phase 11：本回合内被禁使用【杀】的玩家（天义拼点落败；`resetTurnSkillState` 清空）。
   * `canPlaySlashInTurn` 优先于连弩/不计次数等豁免检查它。
   */
  slashBannedThisTurn: Set<string>;
  skillUsedThisTurn: Map<string, Set<SkillName>>;
  /** Phase 9：本轮已用过的技能（轮次回到起始座位时引擎自动清空）。 */
  skillUsedThisRound: Map<string, Set<SkillName>>;
  skillCountsThisTurn: Map<string, Map<SkillName, number>>;
  skillFlagsThisTurn: Map<string, Set<SkillName>>;
  optionalEffectDecisions: Map<string, boolean>;
  mustGetPlayer(id: string): Player;
  randomIndex(length: number): number;
  decide(request: InteractionRequest): Promise<InteractionDecision>;
  nextInteractionId(): number;
  buildUsableSources(player: Player): CardSource[];
  /** 按来源 id 看一张可用牌（不取走；供仁德等"先看牌再给牌"用）。 */
  peekUsableCard(player: Player, sourceId: string): (CardSource & { card: Card }) | undefined;
  /** 是否为装备牌（引擎的装备列表，新增装备自动跟进；包里不要硬编码装备名）。 */
  isEquipCard(cardType: CardType): cardType is EquipCardType;
  requestDiscardSelection(player: Player, count: number, reason: string, providedSources?: CardSource[]): Promise<Card[]>;
  /** "弃置任意张牌"（制衡）：逐张询问直到玩家放弃，返回实际弃置张数（已入弃牌堆并结算失去装备） */
  requestFlexibleDiscard(player: Player, reason: string, logs: string[]): Promise<number>;
  /** "弃置一张牌"的可选范围：手牌 + 木牛流马内存牌 + 装备区（装备来源 id 为 `equip:<槽位>`）。 */
  buildAnyDiscardSources(player: Player): Array<CardSource & { card: Card }>;
  /**
   * 弃置一张牌（含装备区）：选一张并直接弃置（入弃牌堆、发 `card_discarded`；弃装备时结算失去装备）。
   * `allowPass` 为 true 时可放弃；放弃或无牌可弃返回 null。
   */
  requestDiscardAnyCard(player: Player, reason: string, logs: string[], allowPass?: boolean): Promise<Card | null>;
  removeUsableCardBySourceId(player: Player, sourceId: string): Promise<Card | undefined>;
  removeHandCardAt(player: Player, index: number, logs?: string[]): Promise<Card | undefined>;
  /** Phase 11：把牌交给其他角色（发 `card_given`；仁德走这里）。 */
  giveCards(from: Player, to: Player, cards: Card[], reason: string, logs: string[]): Promise<void>;
  /** Phase 11：回复体力（发 `heal`；返回实际回复量）。 */
  healPlayer(target: Player, amount: number, source: Player | null, reason: string, logs: string[]): Promise<number>;
  /** Phase 11：失去体力（发 `hp_lost`；调用方随后结算死亡/胜负）。 */
  loseHp(player: Player, amount: number, reason: string, logs: string[]): Promise<void>;
  /**
   * Phase 10：牌因"弃置/判定"进入弃牌堆的中央入口——逐张置入并发出 `card_discarded`
   * 触发点（`actor` 为牌的原主）。"使用/打出"的牌入堆不要走这里（直接 `discardPile.push`）。
   */
  discardCards(cards: Card[], actor: Player, reason: "弃置" | "判定", logs: string[]): Promise<void>;
  drawCards(playerId: string, count: number): number;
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
   * 以"使用一张杀"完整结算（含濒死/胜负/回合推进），供外部代码技能实现当牌转换。
   * 调用方自己负责：把源牌移出手牌并置入弃牌堆、把 `card` 传进来当伤害来源牌。
   * `kind` 决定火杀/雷杀（`rules.responseMultiplier`、藤甲、铁骑等由引擎内部处理）。
   */
  useSlash(
    attacker: Player,
    target: Player,
    options?: { kind?: SlashKind; card?: Card; fromSerpent?: boolean },
  ): Promise<string[]>;
  resolveDeaths(): Promise<string[]>;
  /** Phase 12：直接死亡（不进濒死、不求桃；发 death 触发点并结算击杀奖惩）。 */
  killPlayer(player: Player, source: Player | null, logs: string[]): Promise<void>;
  resolveWinner(): string[];
  advanceIfCurrentPlayerDead(logs: string[]): Promise<void>;
};

export function hasSkill(player: Player, skill: SkillName): boolean {
  return player.skills.includes(skill);
}

export function resetTurnSkillState(ctx: SkillUseContext, playerId: string): void {
  ctx.skillUsedThisTurn.set(playerId, new Set<SkillName>());
  ctx.skillCountsThisTurn.set(playerId, new Map<SkillName, number>());
  ctx.skillFlagsThisTurn.set(playerId, new Set<SkillName>());
  // Phase 11：回合开始时清空该玩家的本回合动态状态（杀加成/杀计数/距离改写/禁指定他人/禁杀）。
  ctx.slashBonusThisTurn.delete(playerId);
  ctx.slashUsedCountThisTurn.delete(playerId);
  ctx.distanceOverrideThisTurn.delete(playerId);
  // 距离改写双向存储：对方名下那份也要删，否则残留到对方下个回合（issue #17）。
  for (const inner of ctx.distanceOverrideThisTurn.values()) {
    inner.delete(playerId);
  }
  ctx.cannotTargetOthersThisTurn.delete(playerId);
  ctx.slashBannedThisTurn.delete(playerId);
}

export function markSkillUsed(ctx: SkillUseContext, playerId: string, skill: SkillName): void {
  const state = ctx.skillUsedThisTurn.get(playerId) ?? new Set<SkillName>();
  state.add(skill);
  ctx.skillUsedThisTurn.set(playerId, state);
}

export function isSkillUsed(ctx: SkillUseContext, playerId: string, skill: SkillName): boolean {
  const state = ctx.skillUsedThisTurn.get(playerId);
  if (!state) {
    return false;
  }
  return state.has(skill);
}

/** Phase 9：记一次"本轮已用过该技能"（与 `markSkillUsed` 的每回合口径对应）。 */
export function markSkillUsedThisRound(ctx: SkillUseContext, playerId: string, skill: SkillName): void {
  const state = ctx.skillUsedThisRound.get(playerId) ?? new Set<SkillName>();
  state.add(skill);
  ctx.skillUsedThisRound.set(playerId, state);
}

/** Phase 9：查"本轮是否已用过该技能"。 */
export function isSkillUsedThisRound(ctx: SkillUseContext, playerId: string, skill: SkillName): boolean {
  return ctx.skillUsedThisRound.get(playerId)?.has(skill) ?? false;
}

export function getTurnSkillCount(ctx: SkillUseContext, playerId: string, skill: SkillName): number {
  return ctx.skillCountsThisTurn.get(playerId)?.get(skill) ?? 0;
}

export function incrementTurnSkillCount(ctx: SkillUseContext, playerId: string, skill: SkillName): number {
  const counts = ctx.skillCountsThisTurn.get(playerId) ?? new Map<SkillName, number>();
  const next = (counts.get(skill) ?? 0) + 1;
  counts.set(skill, next);
  ctx.skillCountsThisTurn.set(playerId, counts);
  return next;
}

export function hasTurnSkillFlag(ctx: SkillUseContext, playerId: string, skill: SkillName): boolean {
  return ctx.skillFlagsThisTurn.get(playerId)?.has(skill) ?? false;
}

export function setTurnSkillFlag(ctx: SkillUseContext, playerId: string, skill: SkillName): void {
  const flags = ctx.skillFlagsThisTurn.get(playerId) ?? new Set<SkillName>();
  flags.add(skill);
  ctx.skillFlagsThisTurn.set(playerId, flags);
}

export function shouldActivateOptionalEffect(
  ctx: SkillUseContext,
  player: Player,
  effect: SkillName | CardType,
): Promise<boolean> {
  const key = `${player.id}:${effect}`;
  const decision = ctx.optionalEffectDecisions.get(key);
  ctx.optionalEffectDecisions.delete(key);
  if (decision !== undefined) {
    return Promise.resolve(decision);
  }
  return (async () => {
    const result = await ctx.decide({
      kind: "optional-effect",
      requestId: ctx.nextInteractionId(),
      playerId: player.id,
      effect: effect.toString(),
      reason: `是否发动${effect}？`,
    });
    return result.choice === "effect" ? result.enabled : false;
  })();
}

export function canPlaySlashInTurn(ctx: SkillUseContext, player: Player, card?: Card): boolean {
  // Phase 11：本回合被禁杀（天义拼点落败）优先于一切豁免（连弩/不计次数/咆哮）。
  if (ctx.slashBannedThisTurn.has(player.id)) {
    return false;
  }
  if (getSkillRules(player).slashLimitExempt) {
    return true;
  }
  if (player.weapon === CardType.Crossbow) {
    return true;
  }
  // Phase 11：按玩家计数的杀次数（忠勇追杀等"他人回合内用杀"也要单独计数），
  // 上限 = 1 + 本回合登记的 extraUses；不计入次数的杀（枪舞点数大者）永远可出。
  const bonus = mergeSlashBonus(ctx.slashBonusThisTurn.get(player.id) ?? []);
  if (card && slashIsUncounted(bonus, card)) {
    return true;
  }
  const used = ctx.slashUsedCountThisTurn.get(player.id) ?? 0;
  // 兼容旧测试直接置 slashUsedThisTurn = true 的写法：布尔量只对当前玩家有效。
  const usedByFlag = ctx.slashUsedThisTurn && player.id === ctx.currentPlayer.id ? 1 : 0;
  return Math.max(used, usedByFlag) < 1 + (bonus.extraUses ?? 0);
}

  /**
   * Phase 11：记一次"本回合使用过【杀】"（按玩家计数；当前玩家用杀时同步置
   * `slashUsedThisTurn` 布尔量，供克己等"本回合是否用过杀"判定）。
   * 调用点与原先 `slashUsedThisTurn = true` 的位置一一对应。
   */
export function noteSlashUsed(ctx: SkillUseContext, player: Player, card?: Card): void {
  const bonus = mergeSlashBonus(ctx.slashBonusThisTurn.get(player.id) ?? []);
  if (card && slashIsUncounted(bonus, card)) {
    return;
  }
  ctx.slashUsedCountThisTurn.set(player.id, (ctx.slashUsedCountThisTurn.get(player.id) ?? 0) + 1);
  if (player.id === ctx.currentPlayer.id) {
    ctx.slashUsedThisTurn = true;
  }
}

  /**
   * Phase 11：拼点（天义等）。双方各随机亮一张手牌比点数；点数大者赢，
   * 平局视为发起者没赢（与制霸同口径：守方赢）；赢家获得两张拼点牌。
   * 任一方无手牌时返回 null（无法拼点）。亮牌走 `removeHandCardAt`，
   * 因此"失去手牌"钩子与连营正常触发。
   */
export async function pindian(
  ctx: SkillUseContext,
  initiator: Player,
  target: Player,
  logs: string[],
): Promise<{ winner: Player; initiatorCard: Card; targetCard: Card } | null> {
  if (initiator.hand.length === 0 || target.hand.length === 0) {
    return null;
  }
  const initiatorCard = await ctx.removeHandCardAt(initiator, ctx.randomIndex(initiator.hand.length), logs);
  const targetCard = await ctx.removeHandCardAt(target, ctx.randomIndex(target.hand.length), logs);
  if (!initiatorCard || !targetCard) {
    // 边缘：中间钩子清空了某方手牌导致取不到牌——已取出的牌放回原主手牌，不凭空消失（issue #17）。
    if (initiatorCard) {
      initiator.hand.push(initiatorCard);
    }
    if (targetCard) {
      target.hand.push(targetCard);
    }
    return null;
  }
  logs.push(
    `${initiator.name} 与 ${target.name} 拼点：${initiatorCard.type}（点数 ${initiatorCard.rank}）对 ${targetCard.type}（点数 ${targetCard.rank}）`,
  );
  const winner = initiatorCard.rank > targetCard.rank ? initiator : target;
  winner.hand.push(initiatorCard, targetCard);
  logs.push(`${winner.name} 拼点获胜，获得两张拼点牌`);
  return { winner, initiatorCard, targetCard };
}

export function canUseAssault(ctx: SkillUseContext, player: Player): boolean {
  if (!hasSkill(player, SkillName.Assault)) {
    return false;
  }
  if (player.hand.length === 0) {
    return false;
  }
  return !isSkillUsed(ctx, player.id, SkillName.Assault);
}

export function getLordWithZhiBa(ctx: SkillUseContext): Player | null {
  const lord = ctx.players.find((item) => item.alive && item.role === PlayerRole.Lord && hasSkill(item, SkillName.ZhiBa));
  return lord ?? null;
}

export function canUseZhiBa(ctx: SkillUseContext, player: Player): boolean {
  const lord = getLordWithZhiBa(ctx);
  if (!lord) {
    return false;
  }
  if (lord.id === player.id) {
    return false;
  }
  if (resolveGeneralByName(player.general).kingdom !== KINGDOM.Wu) {
    return false;
  }
  if (player.hand.length === 0 || lord.hand.length === 0) {
    return false;
  }
  return !isSkillUsed(ctx, player.id, SkillName.ZhiBa);
}

export function canUseFanJian(ctx: SkillUseContext, player: Player): boolean {
  if (!hasSkill(player, SkillName.FanJian) || player.hand.length === 0) {
    return false;
  }
  return !isSkillUsed(ctx, player.id, SkillName.FanJian);
}

export function canUseZhiHeng(ctx: SkillUseContext, player: Player): boolean {
  if (!hasSkill(player, SkillName.ZhiHeng)) {
    return false;
  }
  if (!hasDiscardableCard(player)) {
    return false;
  }
  return !isSkillUsed(ctx, player.id, SkillName.ZhiHeng);
}

/** 手牌 / 木牛流马内存牌 / 装备区是否有可弃置的牌（制衡等"弃置任意张"技能用）。 */
export function hasDiscardableCard(player: Player): boolean {
  return (
    player.hand.length > 0 ||
    player.treasureCards.length > 0 ||
    player.weapon !== null ||
    player.armor !== null ||
    player.defenseHorse !== null ||
    player.attackHorse !== null ||
    player.treasure !== null
  );
}

export function canUseQingNang(ctx: SkillUseContext, player: Player): boolean {
  if (!hasSkill(player, SkillName.QingNang)) {
    return false;
  }
  if (player.hand.length === 0) {
    return false;
  }
  return !isSkillUsed(ctx, player.id, SkillName.QingNang);
}

export function canUseKuRou(ctx: SkillUseContext, player: Player): boolean {
  if (!hasSkill(player, SkillName.KuRou)) {
    return false;
  }
  return player.hp > 0;
}

export function canUseRenDe(ctx: SkillUseContext, player: Player): boolean {
  if (!hasSkill(player, SkillName.RenDe) || player.hand.length === 0) {
    return false;
  }
  return ctx.players.some((item) => item.alive && item.id !== player.id);
}

export function canUseLiJian(ctx: SkillUseContext, player: Player): boolean {
  if (!hasSkill(player, SkillName.LiJian) || player.hand.length === 0) {
    return false;
  }
  const maleCount = ctx.players.filter((p) => p.alive && p.gender === "男").length;
  if (maleCount < 2) {
    return false;
  }
  return !isSkillUsed(ctx, player.id, SkillName.LiJian);
}

export function canUseJieYin(ctx: SkillUseContext, player: Player): boolean {
  if (!hasSkill(player, SkillName.JieYin) || player.hand.length < 2) {
    return false;
  }
  const hasMaleWounded = ctx.players.some(
    (p) => p.alive && p.gender === "男" && p.id !== player.id && p.hp < p.maxHp,
  );
  if (!hasMaleWounded) {
    return false;
  }
  return !isSkillUsed(ctx, player.id, SkillName.JieYin);
}

export async function useSkillAction(
  ctx: SkillUseContext,
  playerId: string,
  action: Extract<GameAction, { type: "skill" }>,
  targetId?: string,
): Promise<string[]> {
  const player = ctx.mustGetPlayer(playerId);
  if (!player.alive || player.id !== ctx.currentPlayer.id || ctx.phase !== TurnPhase.Play) {
    return [];
  }
  if (action.skill === SkillName.Assault) {
    if (!canUseAssault(ctx, player)) {
      return [`${player.name} 当前无法发动${SkillName.Assault}`];
    }
    if (!targetId) {
      return ["需要选择目标"];
    }
    const target = ctx.mustGetPlayer(targetId);
    if (!target.alive || target.id === player.id) {
      return ["目标无效"];
    }
    const [discarded] = await ctx.requestDiscardSelection(player, 1, `发动：选择弃置1张牌`);
    if (!discarded) {
      return [`${player.name} 没有可弃置的牌，无法发动${SkillName.Assault}`];
    }
    const logs = [`${player.name} 发动${SkillName.Assault}，弃置 ${discarded.type}`];
    await ctx.discardCards([discarded], player, "弃置", logs);
    markSkillUsed(ctx, player.id, SkillName.Assault);
    await ctx.applyDamage(player, target, 1, SkillName.Assault, logs, discarded);
    logs.push(...(await ctx.resolveDeaths()));
    logs.push(...ctx.resolveWinner());
    await ctx.advanceIfCurrentPlayerDead(logs);
    return logs;
  }
  if (action.skill === SkillName.ZhiHeng) {
    if (!canUseZhiHeng(ctx, player)) {
      return [`${player.name} 当前无法发动${SkillName.ZhiHeng}`];
    }
    const logs: string[] = [];
    const discardedCount = await ctx.requestFlexibleDiscard(
      player,
      `${player.name} 发动${SkillName.ZhiHeng}：选择弃置任意张牌（可放弃）`,
      logs,
    );
    if (discardedCount === 0) {
      logs.push(`${player.name} 没有弃置任何牌，${SkillName.ZhiHeng}未发动`);
      return logs;
    }
    const drawn = ctx.drawCards(player.id, discardedCount);
    markSkillUsed(ctx, player.id, SkillName.ZhiHeng);
    logs.push(`${player.name} 发动${SkillName.ZhiHeng}，弃置 ${discardedCount} 张并摸了 ${drawn} 张牌`);
    return logs;
  }
  if (action.skill === SkillName.QingNang) {
    if (!canUseQingNang(ctx, player)) {
      return [`${player.name} 当前无法发动${SkillName.QingNang}`];
    }
    if (!targetId) {
      return ["需要选择目标"];
    }
    const target = ctx.mustGetPlayer(targetId);
    if (!target.alive || target.hp >= target.maxHp) {
      return ["目标无效"];
    }
    const [discarded] = await ctx.requestDiscardSelection(player, 1, `发动：选择弃置1张手牌`);
    if (!discarded) {
      return [`${player.name} 没有可弃置的牌，无法发动${SkillName.QingNang}`];
    }
    const logs = [`${player.name} 发动${SkillName.QingNang}，弃置 ${discarded.type}，令${target.name}回复 1 点体力`];
    await ctx.discardCards([discarded], player, "弃置", logs);
    await ctx.healPlayer(target, 1, player, SkillName.QingNang, logs);
    markSkillUsed(ctx, player.id, SkillName.QingNang);
    return logs;
  }
  if (action.skill === SkillName.KuRou) {
    if (!canUseKuRou(ctx, player)) {
      return [`${player.name} 当前无法发动${SkillName.KuRou}`];
    }
    const logs: string[] = [];
    await ctx.loseHp(player, 1, SkillName.KuRou, logs);
    const drawn = ctx.drawCards(player.id, 2);
    logs.push(`${player.name} 发动${SkillName.KuRou}，失去 1 点体力并摸了 ${drawn} 张牌`);
    logs.push(...(await ctx.resolveDeaths()));
    logs.push(...ctx.resolveWinner());
    await ctx.advanceIfCurrentPlayerDead(logs);
    return logs;
  }
  if (action.skill === SkillName.RenDe) {
    if (!canUseRenDe(ctx, player)) {
      return [`${player.name} 当前无法发动${SkillName.RenDe}`];
    }
    if (!targetId) {
      return ["需要选择目标"];
    }
    const target = ctx.mustGetPlayer(targetId);
    if (!target.alive || target.id === player.id) {
      return ["目标无效"];
    }
    const logs: string[] = [];
    let given = 0;
    while (player.hand.length > 0) {
      const sources = ctx.buildUsableSources(player);
      if (sources.length === 0) {
        break;
      }
      const decision = await ctx.decide({
        kind: "choose-discard",
        requestId: ctx.nextInteractionId(),
        playerId: player.id,
        reason: `${SkillName.RenDe}：将手牌交给 ${target.name}（每张一次，放弃则停止）`,
        sources,
        count: 1,
        allowPass: true,
        passLabel: `停止${SkillName.RenDe}`,
      });
      if (decision.choice !== "card") {
        break;
      }
      // Phase 11：仁德改为"先看牌再给牌"，给牌走 `giveCards` 中央入口（发 `card_given`，
      // 急援等"交给其他角色牌时"技能靠它触发）；给出的牌不再用 `removeUsableCardBySourceId`
      // 直接取走，改为由 `giveCards` 从手牌移出。
      const card = ctx.peekUsableCard(player, decision.sourceId)?.card ?? player.hand[ctx.randomIndex(player.hand.length)];
      if (!card) {
        break;
      }
      await ctx.giveCards(player, target, [card], SkillName.RenDe, logs);
      given += 1;
      logs.push(`${player.name} 发动${SkillName.RenDe}，将 ${card.type} 交给 ${target.name}`);
    }
    if (given === 0) {
      return ["未给出任何手牌"];
    }
    let total = getTurnSkillCount(ctx, player.id, SkillName.RenDe);
    for (let i = 0; i < given; i += 1) {
      total = incrementTurnSkillCount(ctx, player.id, SkillName.RenDe);
    }
    if (total >= 2 && !hasTurnSkillFlag(ctx, player.id, SkillName.RenDe)) {
      setTurnSkillFlag(ctx, player.id, SkillName.RenDe);
      await ctx.healPlayer(player, 1, player, SkillName.RenDe, logs);
      logs.push(`${player.name} 发动${SkillName.RenDe}累计给出 ${total} 张，回复 1 点体力`);
    }
    return logs;
  }
  if (action.skill === SkillName.FanJian) {
    if (!canUseFanJian(ctx, player)) {
      return [`${player.name} 当前无法发动${SkillName.FanJian}`];
    }
    if (!targetId) {
      return ["需要选择目标"];
    }
    const target = ctx.mustGetPlayer(targetId);
    if (!target.alive || target.id === player.id) {
      return ["目标无效"];
    }
    const suitOptions: Card["suit"][] = ["heart", "diamond", "club", "spade"];
    const suitDecision = await ctx.decide({
      kind: "choose-suit",
      requestId: ctx.nextInteractionId(),
      playerId: target.id,
      reason: `${player.name} 对你发动${SkillName.FanJian}：请声明1种花色`,
      suits: suitOptions,
    });
    const declaredSuit =
      suitDecision.choice === "suit" && suitOptions.includes(suitDecision.suit)
        ? suitDecision.suit
        : suitOptions[ctx.randomIndex(suitOptions.length)] ?? "heart";
    const pickDecision = await ctx.decide({
      kind: "choose-discard",
      requestId: ctx.nextInteractionId(),
      playerId: target.id,
      reason: `${SkillName.FanJian}：从 ${player.name} 的手牌中选择1张获得`,
      sources: player.hand.map((handCard, index) => ({
        sourceId: `hand:${handCard.id}`,
        origin: "hand" as const,
        // 故意不带 card：这是周瑜的手牌，目标只能盲选，牌面不能发给客户端
        label: `${player.name} 的手牌 ${index + 1}`,
      })),
      count: 1,
      allowPass: false,
    });
    const card =
      pickDecision.choice === "card"
        ? (await ctx.removeUsableCardBySourceId(player, pickDecision.sourceId)) ??
          (await ctx.removeHandCardAt(player, ctx.randomIndex(player.hand.length)))
        : await ctx.removeHandCardAt(player, ctx.randomIndex(player.hand.length));
    if (!card) {
      return [`${player.name} 没有可交给目标的手牌`];
    }
    target.hand.push(card);
    markSkillUsed(ctx, player.id, SkillName.FanJian);
    const suitNames = { heart: "红桃", diamond: "方片", club: "梅花", spade: "黑桃", none: "无花色" } as const;
    const logs = [
      `${player.name} 发动${SkillName.FanJian}，${target.name} 声明${suitNames[declaredSuit]}并获得 ${card.type}`,
    ];
    if (card.suit !== declaredSuit) {
      await ctx.applyDamage(player, target, 1, SkillName.FanJian, logs);
      logs.push(...(await ctx.resolveDeaths()));
      logs.push(...ctx.resolveWinner());
      await ctx.advanceIfCurrentPlayerDead(logs);
    } else {
      logs.push(`${card.type} 的花色与声明相同，${target.name} 未受到伤害`);
    }
    return logs;
  }
  if (action.skill === SkillName.ZhiBa) {
    const lord = getLordWithZhiBa(ctx);
    if (!lord || !canUseZhiBa(ctx, player)) {
      return [`${player.name} 当前无法发动${SkillName.ZhiBa}`];
    }
    if (lord.skills.includes(SkillName.YingHun)) {
      markSkillUsed(ctx, player.id, SkillName.ZhiBa);
      return [`${lord.name} 已觉醒，拒绝${player.name} 的${SkillName.ZhiBa}拼点`];
    }
    const attackerIndex = ctx.randomIndex(player.hand.length);
    const attackerCard = await ctx.removeHandCardAt(player, attackerIndex);
    const lordIndex = ctx.randomIndex(lord.hand.length);
    const lordCard = await ctx.removeHandCardAt(lord, lordIndex);
    markSkillUsed(ctx, player.id, SkillName.ZhiBa);
    const logs = [
      `${player.name} 发动${SkillName.ZhiBa}，与${lord.name}拼点`,
      `${player.name} 拼点牌：${attackerCard?.type}（点数 ${attackerCard?.rank}）`,
      `${lord.name} 拼点牌：${lordCard?.type}（点数 ${lordCard?.rank}）`,
    ];
    const attackerWon = attackerCard && lordCard && attackerCard.rank > lordCard.rank;
    if (attackerWon) {
      if (attackerCard) ctx.discardPile.push(attackerCard);
      if (lordCard) ctx.discardPile.push(lordCard);
      logs.push(`${player.name} 拼点获胜，两张拼点牌置入弃牌堆`);
    } else {
      if (attackerCard) lord.hand.push(attackerCard);
      if (lordCard) lord.hand.push(lordCard);
      logs.push(`${player.name} 拼点未胜，${lord.name} 获得${SkillName.ZhiBa}两张拼点牌`);
    }
    return logs;
  }
  if (action.skill === SkillName.LiJian) {
    if (!canUseLiJian(ctx, player)) {
      return [`${player.name} 当前无法发动${SkillName.LiJian}`];
    }
    if (!targetId) {
      return ["需要选择目标"];
    }
    const firstMale = ctx.mustGetPlayer(targetId);
    if (!firstMale.alive || firstMale.id === player.id || firstMale.gender !== "男") {
      return ["目标无效"];
    }
    const secondMale = ctx.players
      .filter((p) => p.alive && p.gender === "男" && p.id !== firstMale.id && p.id !== player.id)
      .sort((a, b) => a.id.localeCompare(b.id))[0];
    if (!secondMale) {
      return ["没有足够的男性角色"];
    }
    const [discarded] = await ctx.requestDiscardSelection(player, 1, `发动：选择弃置1张牌`);
    if (!discarded) {
      return [`${player.name} 没有可弃置的牌，无法发动${SkillName.LiJian}`];
    }
    const logs = [`${player.name} 发动${SkillName.LiJian}，弃置 ${discarded.type}，令${firstMale.name}与${secondMale.name}决斗`];
    await ctx.discardCards([discarded], player, "弃置", logs);
    markSkillUsed(ctx, player.id, SkillName.LiJian);
    logs.push(...(await ctx.resolveDuel(firstMale, secondMale)));
    logs.push(...(await ctx.resolveDeaths()));
    logs.push(...ctx.resolveWinner());
    await ctx.advanceIfCurrentPlayerDead(logs);
    return logs;
  }
  if (action.skill === SkillName.JieYin) {
    if (!canUseJieYin(ctx, player)) {
      return [`${player.name} 当前无法发动${SkillName.JieYin}`];
    }
    if (!targetId) {
      return ["需要选择目标"];
    }
    const target = ctx.mustGetPlayer(targetId);
    if (!target.alive || target.id === player.id || target.gender !== "男" || target.hp >= target.maxHp) {
      return ["目标无效"];
    }
    const discarded = await ctx.requestDiscardSelection(player, 2, `发动：选择弃置2张手牌`);
    if (discarded.length < 2) {
      return [`${player.name} 手牌不足 2 张，无法发动${SkillName.JieYin}`];
    }
    const logs = [`${player.name} 发动${SkillName.JieYin}，弃置 2 张手牌，${player.name}与${target.name}各回复 1 点体力`];
    await ctx.discardCards(discarded, player, "弃置", logs);
    await ctx.healPlayer(target, 1, player, SkillName.JieYin, logs);
    await ctx.healPlayer(player, 1, player, SkillName.JieYin, logs);
    markSkillUsed(ctx, player.id, SkillName.JieYin);
    return logs;
  }
  // 外部武将包主动技能（阶段 2）：委托给包的 play 实现，坏技能不炸对局。
  // 不信任客户端：执行前校验技能归属（`player.skills` 存命名空间 id）与 `canUse`，
  // 改包客户端发来自己没有的技能 id 直接拒绝。
  const packSkill = getPackSkill(action.skill);
  if (packSkill) {
    if (!player.skills.includes(packSkill.id)) {
      return [`${player.name} 没有技能${packSkill.displayName}，无法发动`];
    }
    if (!packSkill.play) {
      return [`${player.name} 的${packSkill.displayName}没有可执行的出牌逻辑`];
    }
    if (packSkill.canUse && !packSkill.canUse(ctx as unknown as SkillModuleCtx, player)) {
      return [`${player.name} 当前无法发动${packSkill.displayName}`];
    }
    try {
      return await packSkill.play(ctx as unknown as SkillModuleCtx, player, targetId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return [`${player.name} 发动${packSkill.displayName}失败：${message}`];
    }
  }
  return [`${player.name} 发动了未知技能`];
}
