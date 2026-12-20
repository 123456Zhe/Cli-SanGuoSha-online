import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 奋迅（丁奉）— 主动技，出牌阶段限一次，拉近与一名角色的距离；回合结束未对其造成伤害则弃一张牌。
//
// 规则（OL 经典版；小米游戏中心 OL 互通版丁奉攻略逐字核对）：
// 出牌阶段限一次，你可以选择一名其他角色，然后本回合你计算与其的距离视为 1，
// 若如此做，若你直到结束阶段未对其造成过伤害，结束阶段，你弃置一张牌。
// 身份局旧版（出牌阶段限一次，弃置一张牌并选择一名其他角色，然后本回合你与该角色的
// 距离视为 1）未采用：本包用 OL 经典版（无须先弃牌，回合结束未造成伤害才弃 1 张）。
//
// 实现要点：
// - 限一次：按 ctx.skillCountsThisTurn 计数（key "奋迅"，引擎每回合自动清零，
//   与反间同口径）；同时调 ctx.markSkillUsed 记一次发动。
// - 距离改写：ctx.setDistanceForTurn(player, target, 1)（本回合生效，双向存储，
//   见 general.md 已知收窄）。
// - 未造成伤害的追踪：模块级 WeakMap（持有者 → 奋迅目标 id）+ WeakSet（已对其造成伤害
//   的持有者）；after_damage 钩子在伤害来源为持有者、受伤者为奋迅目标时记一笔。
// - 结算时机：end_phase_start（结束阶段入口）——持有者进入结束阶段时，若本回合未对奋迅
//   目标造成过伤害，requestDiscardSelection 选 1 张牌（手牌+木牛流马内牌）再
//   ctx.discardCards 置入弃牌堆（中央入口）；手牌与木牛内牌都为空才免除。
//   目标在回合结束前阵亡（非丁奉造成伤害）时照常弃牌——文本没有"目标阵亡则免除"的例外
//   （#25）；日志里的目标名用发动时记下的名字。所有返回路径统一清理记录与公开状态。
// - turn_start 钩子清理陈旧记录（防持有者回合异常结束导致记录跨回合残留）。

const SKILL_ID = "丁奉/奋迅";

/** 本回合奋迅的目标（持有者 → 目标 id 与发动时的名字；WeakMap 以对局内玩家对象为键）。 */
const fenxunTarget = new WeakMap<object, { id: string; name: string }>();
/** 本回合已对奋迅目标造成过伤害的持有者。 */
const fenxunDamaged = new WeakSet<object>();

const usedCount = (ctx: SkillModuleCtx, playerId: string): number =>
  ctx.skillCountsThisTurn.get(playerId)?.get("奋迅") ?? 0;

const markUsed = (ctx: SkillModuleCtx, playerId: string): void => {
  const counts = ctx.skillCountsThisTurn.get(playerId) ?? new Map<string, number>();
  counts.set("奋迅", (counts.get("奋迅") ?? 0) + 1);
  ctx.skillCountsThisTurn.set(playerId, counts);
  ctx.markSkillUsed(playerId, "奋迅");
};

export default {
  id: "奋迅",
  displayName: "奋迅",
  kind: "active",
  requiresTarget: true,
  targetIntent: "enemy",
  label: "发动奋迅（本回合与一名其他角色的距离视为1）",
  description:
    "出牌阶段限一次，你可以选择一名其他角色，然后本回合你计算与其的距离视为1；若你直到回合结束时未对其造成过伤害，你弃置一张牌。",
  canUse: (ctx: SkillModuleCtx, player: Player) => {
    if (!player.alive || ctx.phase !== "出牌阶段") return false;
    if (usedCount(ctx, player.id) > 0) return false;
    return ctx.players.some((candidate) => candidate.alive && candidate.id !== player.id);
  },
  getTargets: (ctx: SkillModuleCtx, player: Player) =>
    ctx.players
      .filter((candidate) => candidate.alive && candidate.id !== player.id)
      .map((candidate) => candidate.id),
  play: async (ctx: SkillModuleCtx, player: Player, targetId?: string) => {
    const target = ctx.players.find(
      (candidate) => candidate.id === targetId && candidate.alive,
    );
    if (!target || usedCount(ctx, player.id) > 0) {
      return [`${player.name} 发动【奋迅】失败：目标不合法或本回合已发动过`];
    }
    ctx.setDistanceForTurn(player, target, 1);
    fenxunTarget.set(player, { id: target.id, name: target.name });
    ctx.setPublicStatus(player, SKILL_ID, `奋迅·未伤${target.name}则回合结束弃牌`);
    markUsed(ctx, player.id);
    return [
      `${player.name} 发动【奋迅】：本回合与 ${target.name} 的距离视为 1（若回合结束时未对其造成过伤害，弃置一张牌）`,
    ];
  },
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx, payload) => {
      if (payload.actor) {
        fenxunTarget.delete(payload.actor);
        fenxunDamaged.delete(payload.actor);
        ctx.setPublicStatus(payload.actor, SKILL_ID, null);
      }
    },
    after_damage: (ctx: SkillModuleCtx, payload) => {
      const source = payload.source;
      const target = payload.target;
      if (!source || !target) return;
      const marked = fenxunTarget.get(source);
      if (marked === undefined || marked.id !== target.id) return;
      fenxunDamaged.add(source);
      // 已造成伤害，弃牌义务解除（距离视为 1 由引擎派生状态继续展示）。
      ctx.setPublicStatus(source, SKILL_ID, null);
    },
    end_phase_start: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const actor = payload.actor;
      if (!actor || !ctx.hasSkill(actor, SKILL_ID)) return;
      const marked = fenxunTarget.get(actor);
      const damaged = fenxunDamaged.has(actor);
      // 先统一清理（后面无论哪条路径返回都不残留到下回合）。
      fenxunTarget.delete(actor);
      fenxunDamaged.delete(actor);
      ctx.setPublicStatus(actor, SKILL_ID, null);
      if (marked === undefined || damaged) return;
      const targetName =
        ctx.players.find((player) => player.id === marked.id)?.name ?? marked.name;
      if (actor.hand.length === 0 && actor.treasureCards.length === 0) {
        logs.push(`${actor.name} 的【奋迅】：回合结束时未对 ${targetName} 造成过伤害，但没有牌可弃`);
        return;
      }
      const picked = await ctx.requestDiscardSelection(
        actor,
        1,
        `【奋迅】：回合结束时未对 ${targetName} 造成过伤害，弃置一张牌`,
      );
      if (picked.length > 0) {
        await ctx.discardCards(picked, actor, "弃置", logs);
        logs.push(`${actor.name} 的【奋迅】：回合结束时未对 ${targetName} 造成过伤害，弃置一张牌`);
      }
    },
  },
} satisfies SkillModule;
