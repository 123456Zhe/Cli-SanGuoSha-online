import { resolveSkillDescriptor, TargetImmunityCard } from "./skill-registry.js";
import type { Card } from "./cards.js";
import type { Player, PublicStatus, SkillId, SlashBonus } from "./types.js";

/**
 * 声明式技能规则的谓词查询层（Phase 3）。
 *
 * 只依赖 `skill-registry.ts` 的 `resolveSkillDescriptor`（外部武将包 → 内置 → 兜底）与 `types.ts`，
 * 因此内置技能与外部 `.skill.json` 的 `rules` 走同一条合并路径。
 * 严禁 import `resolve.ts` / `skills.ts`，避免形成模块环。
 */

export type ResolvedSkillRules = {
  /** 距离 -N（求和）。 */
  distanceDelta: number;
  /** Phase 12：其他角色计算与该玩家的距离时 +N（求和；飞影）。 */
  incomingDistanceDelta: number;
  /** 使用受距离限制的锦囊无距离限制（OR）。 */
  trickDistanceExempt: boolean;
  /** 出牌阶段杀无次数限制（OR）。 */
  slashLimitExempt: boolean;
  /** 需 N 张闪/杀响应（取最大，默认 1）。 */
  responseMultiplier: number;
  /** 不能成为的目标牌类（并集；每条记录带上来源技能 id，供日志展示真实技能名）。 */
  targetImmunity: { skillId: SkillId; cards: Set<TargetImmunityCard>; requireEmptyHand: boolean }[];
  /** 被桃救时额外回复（求和）。 */
  peachSaveBonus: number;
  /** 本回合未使用/打出过杀时可跳过弃牌阶段（OR）。 */
  skipDiscardPhaseIfNoSlash: boolean;
  /** 手牌上限 +N（求和；默认上限 = 当前体力值）。 */
  handLimitDelta: number;
};

/** 可查询归属技能的布尔类规则（需要"为哪个技能询问是否发动"的场景）。 */
export type BooleanSkillRuleKey = "trickDistanceExempt" | "slashLimitExempt" | "skipDiscardPhaseIfNoSlash";

const rulesOf = (id: SkillId) => resolveSkillDescriptor(id).rules;

/** 合并玩家拥有的全部技能的 rules：数值求和、布尔 OR、responseMultiplier 取最大、targetImmunity 取并集。 */
export function getSkillRules(player: Player): ResolvedSkillRules {
  const resolved: ResolvedSkillRules = {
    distanceDelta: 0,
    incomingDistanceDelta: 0,
    trickDistanceExempt: false,
    slashLimitExempt: false,
    responseMultiplier: 1,
    targetImmunity: [],
    peachSaveBonus: 0,
    skipDiscardPhaseIfNoSlash: false,
    handLimitDelta: 0,
  };
  for (const skillId of new Set(player.skills)) {
    // Phase 12：代码技能的运行时距离修正（邓艾屯田的田数），与静态 rules 求和。
    const dynamicDistance = resolveSkillDescriptor(skillId).distanceDelta?.(player);
    if (typeof dynamicDistance === "number" && Number.isFinite(dynamicDistance)) {
      resolved.distanceDelta += dynamicDistance;
    }
    const rules = rulesOf(skillId);
    if (!rules) {
      continue;
    }
    if (typeof rules.incomingDistanceDelta === "number") {
      resolved.incomingDistanceDelta += rules.incomingDistanceDelta;
    }
    if (typeof rules.distanceDelta === "number") {
      resolved.distanceDelta += rules.distanceDelta;
    }
    if (rules.trickDistanceExempt) {
      resolved.trickDistanceExempt = true;
    }
    if (rules.slashLimitExempt) {
      resolved.slashLimitExempt = true;
    }
    if (rules.skipDiscardPhaseIfNoSlash) {
      resolved.skipDiscardPhaseIfNoSlash = true;
    }
    if (typeof rules.responseMultiplier === "number") {
      resolved.responseMultiplier = Math.max(resolved.responseMultiplier, rules.responseMultiplier);
    }
    if (typeof rules.peachSaveBonus === "number") {
      resolved.peachSaveBonus += rules.peachSaveBonus;
    }
    if (typeof rules.handLimitDelta === "number") {
      resolved.handLimitDelta += rules.handLimitDelta;
    }
    if (rules.targetImmunity && rules.targetImmunity.cards.length > 0) {
      resolved.targetImmunity.push({
        skillId,
        cards: new Set(rules.targetImmunity.cards),
        requireEmptyHand: rules.targetImmunity.requireEmptyHand ?? false,
      });
    }
  }
  return resolved;
}

/**
 * 「本回合已发动技能」的数值规则求和：用于裸衣 `damageDelta`、英姿/裸衣 `drawPhaseDelta` 这类
 * 发动后才生效的效果。`isUsed` 通常传 `(id) => ctx.isSkillUsed(player.id, id)`。
 */
export function sumActivatedRules(
  player: Player,
  key: "damageDelta" | "drawPhaseDelta",
  isUsed: (skillId: SkillId) => boolean,
): number {
  let total = 0;
  for (const skillId of new Set(player.skills)) {
    if (!isUsed(skillId)) {
      continue;
    }
    const value = rulesOf(skillId)?.[key];
    if (typeof value === "number") {
      total += value;
    }
  }
  return total;
}

/**
 * Phase 11：合并一名玩家本回合内登记的全部 `SlashBonus`（数值求和、布尔 OR、谓词 OR）。
 * 无加成时返回空对象（各字段缺省即"无效果"，调用方按 `??` 取默认值）。
 */
export function mergeSlashBonus(bonuses: SlashBonus[]): SlashBonus {
  const merged: SlashBonus = {};
  const predicates: { key: "ignoreDistanceIf" | "uncountedIf" | "unrespondableIf"; fns: ((card: Card | undefined) => boolean)[] }[] = [
    { key: "ignoreDistanceIf", fns: [] },
    { key: "uncountedIf", fns: [] },
    { key: "unrespondableIf", fns: [] },
  ];
  for (const bonus of bonuses) {
    if (typeof bonus.extraUses === "number") {
      merged.extraUses = (merged.extraUses ?? 0) + bonus.extraUses;
    }
    if (typeof bonus.extraTargets === "number") {
      merged.extraTargets = (merged.extraTargets ?? 0) + bonus.extraTargets;
    }
    if (bonus.ignoreDistance) {
      merged.ignoreDistance = true;
    }
    if (bonus.unrespondable) {
      merged.unrespondable = true;
    }
    for (const entry of predicates) {
      const fn = bonus[entry.key];
      if (typeof fn === "function") {
        entry.fns.push(fn);
      }
    }
  }
  for (const entry of predicates) {
    if (entry.fns.length > 0) {
      const fns = entry.fns;
      merged[entry.key] = (card: Card | undefined): boolean => fns.some((fn) => fn(card));
    }
  }
  return merged;
}

/** Phase 11：某张杀是否享受"无距离限制"（静态 OR + 谓词 OR；无实体牌的杀只看静态项）。 */
export function slashIgnoresDistance(bonus: SlashBonus, card: Card | undefined): boolean {
  return bonus.ignoreDistance === true || bonus.ignoreDistanceIf?.(card) === true;
}

/** Phase 11：某张杀是否"不计入使用次数"。 */
export function slashIsUncounted(bonus: SlashBonus, card: Card | undefined): boolean {
  return bonus.uncountedIf?.(card) === true;
}

/** Phase 11：某张杀是否"不可被响应"。 */
export function slashIsUnrespondable(bonus: SlashBonus, card: Card | undefined): boolean {
  return bonus.unrespondable === true || bonus.unrespondableIf?.(card) === true;
}

/**
 * 手牌上限（默认 = 当前体力值 + `rules.handLimitDelta` 之和 + 代码技能的 `handLimit(player)`，下限 0）。
 * 纯函数：只读 `player.hp` 与 `player.skills`，因此引擎与 UI（`render-lines.ts`）能对同一份快照算出同一个数。
 * 弃牌阶段的"该弃几张"必须统一走它，别再写 `player.hand.length - player.hp`。
 * Phase 11：再加 `player.handLimitDeltaExtra`（流矢等"令目标手牌上限 -1"的按目标修正，
 * 存在玩家对象上，快照直接携带，因此 UI 与引擎一致）。
 */
export function getHandLimit(player: Player): number {
  let delta = getSkillRules(player).handLimitDelta;
  for (const skillId of new Set(player.skills)) {
    // 代码技能可以给"运行时变量"的手牌上限修正（如绝境 X = 已损失体力值）。
    const computed = resolveSkillDescriptor(skillId).handLimit?.(player);
    if (typeof computed === "number" && Number.isFinite(computed)) {
      delta += computed;
    }
  }
  delta += player.handLimitDeltaExtra ?? 0;
  return Math.max(0, player.hp + delta);
}

/** 目标免疫：命中任一技能的 targetImmunity.cards，且满足 requireEmptyHand 条件（空城需空手）。 */
export function isImmuneTo(player: Player, card: TargetImmunityCard): boolean {
  return immunitySource(player, card) !== undefined;
}

/** 返回实际生效的免疫来源技能 id（第一个命中的；无免疫时返回 undefined）。 */
export function immunitySource(player: Player, card: TargetImmunityCard): SkillId | undefined {
  for (const entry of getSkillRules(player).targetImmunity) {
    if (!entry.cards.has(card)) {
      continue;
    }
    if (entry.requireEmptyHand && player.hand.length > 0) {
      continue;
    }
    return entry.skillId;
  }
  return undefined;
}

/** 免疫来源技能的展示名（日志用；无免疫时返回 undefined）。 */
export function immunitySourceName(player: Player, card: TargetImmunityCard): string | undefined {
  const skillId = immunitySource(player, card);
  return skillId === undefined ? undefined : (resolveSkillDescriptor(skillId).displayName ?? skillId);
}

/**
 * 找出玩家拥有的、声明了该布尔规则的第一个技能 id。
 * 用于"需要为哪个技能询问是否发动"的场景（如克己跳弃牌），调用方据此拿展示名做提示。
 * 只返回第一个声明者：同一玩家带多个同类技能时不做合并询问（与 rules 的 OR 合并语义一致）。
 */
export function findSkillWithBooleanRule(player: Player, key: BooleanSkillRuleKey): SkillId | null {
  for (const skillId of new Set(player.skills)) {
    if (rulesOf(skillId)?.[key]) {
      return skillId;
    }
  }
  return null;
}

/** 引擎派生公开状态的输入（`getSnapshot` 从对局私有状态里摘出来传入，保持本函数纯读）。 */
export type DerivedStatusInput = {
  /** 酒方法一：下一张杀伤害+1 尚未消耗。 */
  wineBuff: boolean;
  /** 本回合禁使用杀（天义拼点落败等）。 */
  slashBanned: boolean;
  /** 本回合禁对其他角色使用牌（自守/雉盗等）。 */
  cannotTargetOthers: boolean;
  /** 本回合登记的杀动态加成（未合并，内部走 `mergeSlashBonus`）。 */
  slashBonuses: SlashBonus[];
  /** 本回合距离改写：对方名字 → 视为距离（双向存储，调用方已按本玩家展开）。 */
  distanceOverrides: Array<{ otherName: string; distance: number }>;
  /** 兵粮寸断判定未过：本回合跳过摸牌阶段（判定后、摸牌前这段时间可见）。 */
  skipDraw: boolean;
  /** 乐不思蜀判定未过：本回合跳过出牌阶段。 */
  skipPlay: boolean;
};

/**
 * 引擎派生的公开状态（与包技能登记的状态合并后进快照 `statuses`）。
 * 纯函数：只读 player 与入参，`getSnapshot` 高频调用也无副作用。
 * 谓词型杀加成（ignoreDistanceIf 等）无法预知对哪张杀生效，label 标注"条件"。
 * 手牌上限修正只报 `handLimitDeltaExtra`（流矢这类按目标修正）；
 * 技能静态修正（绝境等）已体现在快照 `handLimit` 数值里，不重复报。
 */
export function buildDerivedStatuses(player: Player, input: DerivedStatusInput): PublicStatus[] {
  const statuses: PublicStatus[] = [];
  if (input.wineBuff) {
    statuses.push({ key: "engine:wine", label: "酒·杀伤害+1" });
  }
  if (input.slashBanned) {
    statuses.push({ key: "engine:slash-banned", label: "本回合禁杀" });
  }
  if (input.cannotTargetOthers) {
    statuses.push({ key: "engine:cannot-target-others", label: "本回合禁指定他人" });
  }
  const bonus = mergeSlashBonus(input.slashBonuses);
  if ((bonus.extraUses ?? 0) !== 0) {
    statuses.push({ key: "engine:slash-extra-uses", label: `杀次数+${bonus.extraUses}` });
  }
  if (bonus.ignoreDistance) {
    statuses.push({ key: "engine:slash-ignore-distance", label: "杀无距离" });
  } else if (bonus.ignoreDistanceIf) {
    statuses.push({ key: "engine:slash-ignore-distance", label: "杀无距离（条件）" });
  }
  if (bonus.unrespondable) {
    statuses.push({ key: "engine:slash-unrespondable", label: "杀不可闪" });
  } else if (bonus.unrespondableIf) {
    statuses.push({ key: "engine:slash-unrespondable", label: "杀不可闪（条件）" });
  }
  if (bonus.uncountedIf) {
    statuses.push({ key: "engine:slash-uncounted", label: "杀不计次数（条件）" });
  }
  if ((bonus.extraTargets ?? 0) !== 0) {
    statuses.push({ key: "engine:slash-extra-targets", label: `杀额外目标+${bonus.extraTargets}` });
  }
  for (const override of input.distanceOverrides) {
    statuses.push({
      key: `engine:distance:${override.otherName}`,
      label: `与${override.otherName}距离视为${override.distance}`,
    });
  }
  if (input.skipDraw) {
    statuses.push({ key: "engine:skip-draw", label: "跳过摸牌阶段" });
  }
  if (input.skipPlay) {
    statuses.push({ key: "engine:skip-play", label: "跳过出牌阶段" });
  }
  const delta = player.handLimitDeltaExtra ?? 0;
  if (delta !== 0) {
    statuses.push({
      key: "engine:hand-limit-delta",
      label: `手牌上限${delta > 0 ? "+" : ""}${delta}`,
    });
  }
  return statuses;
}
