import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 苦肉（界黄盖）— 主动技，出牌阶段限一次。
//
// 规则（界限突破版）：出牌阶段限一次，你可以弃置一张牌，然后失去1点体力。
//
// 实现要点：
// - 限一次：canUse 读 `skillCountsThisTurn` Map；play 内直接对 Map 计次
//   （`counts.set(SKILL_ID, …+1)` + `markSkillUsed`，反间口径——单调 markSkillUsed
//   只写另一 Set、不进 Map，界伊籍机捷初版即因此失效）。
// - 弃牌：官方文本为「弃置一张牌」，含装备区——requestDiscardAnyCard（手牌 + 木牛流马内牌
//   + 装备区，allowPass true：客户端显示「放弃」，放弃则不发动、不计次）。它直接弃置：
//   入弃牌堆（发 card_discarded）；弃装备时清空槽位并结算失去装备（白银狮子先回血，
//   随后才失去体力——FAQ「弃白银狮子先回血再失血」）。
//   canUse 同口径按 buildAnyDiscardSources 判断（手牌为空但有装备也可发动）。
// - 失去体力：ctx.loseHp（只扣体力发 hp_lost，不经过伤害钩子；诈降随之触发），
//   随后 resolveDeaths → resolveWinner → advanceIfCurrentPlayerDead
//   （失去体力可能致死，如 1 体力时发动苦肉）。

const SKILL_ID = "界黄盖/苦肉";

export default {
  id: "苦肉",
  displayName: "苦肉",
  kind: "active",
  requiresTarget: false,
  label: "发动【苦肉】（弃置一张牌，然后失去 1 点体力）",
  description: "出牌阶段限一次，你可以弃置一张牌，然后失去1点体力。",
  canUse: (ctx: SkillModuleCtx, player: Player) => {
    if (!player.alive || ctx.phase !== "出牌阶段") return false;
    if ((ctx.skillCountsThisTurn.get(player.id)?.get(SKILL_ID) ?? 0) >= 1) return false;
    return ctx.buildAnyDiscardSources(player).length > 0;
  },
  play: async (ctx: SkillModuleCtx, player: Player) => {
    const logs: string[] = [];
    const discardLogs: string[] = [];
    const discarded = await ctx.requestDiscardAnyCard(
      player,
      "【苦肉】：弃置一张牌（含装备区），然后失去 1 点体力（放弃则不发动）",
      discardLogs,
      true,
    );
    if (!discarded) {
      return [`${player.name} 放弃发动【苦肉】`];
    }
    const counts = ctx.skillCountsThisTurn.get(player.id) ?? new Map<string, number>();
    counts.set(SKILL_ID, (counts.get(SKILL_ID) ?? 0) + 1);
    ctx.skillCountsThisTurn.set(player.id, counts);
    ctx.markSkillUsed(player.id, SKILL_ID);
    logs.push(`${player.name} 发动【苦肉】：弃置 ${discarded.type}，失去 1 点体力`);
    logs.push(...discardLogs);
    await ctx.loseHp(player, 1, "苦肉", logs);
    logs.push(...(await ctx.resolveDeaths()));
    logs.push(...ctx.resolveWinner());
    await ctx.advanceIfCurrentPlayerDead(logs);
    return logs;
  },
} satisfies SkillModule;
