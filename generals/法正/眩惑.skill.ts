import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 眩惑（法正）— 主动技，交红桃、夺一牌、转交他人。
//
// 规则（一将成名原版身份局，YJ.SHU 024，蜀/男/3体力，
// 称号「蜀汉的辅翼」；Fandom 法正页一将成名版逐字核对；
// 新一将成名/一将成名2012版（摸牌阶段令他人摸二逼【杀】）
// 与国战版未采用）：
// 出牌阶段，你可以将一张红桃手牌交给一名其他角色，然后，
// 你获得该角色的一张牌并立即交给除该角色外的其他角色。
// 每回合限一次。
//
// 实现要点：
// - 主动技限一次走 skillUsedThisTurn / markSkillUsed 约定（同奇袭/涉猎）。
// - 交牌：choose-discard 选红桃手牌（仅手牌，不含木牛流马内牌），
//   ctx.giveCards 交给目标（发 card_given）。
// - 获得：ctx.removeRandomCardFromPlayer 随机获得目标手牌/装备区一张
//   （刚交出的红桃也在可选范围，与官方一致）；转交：choose-discard
//   匿名来源选除目标外的其他存活角色，ctx.giveCards 交出刚获得的牌。
// - 场上除持有者外不足两名存活角色时不可发动（无转交对象）。
//
// 已知限制：
// - 获得的牌随机挑选，无选牌交互（官方为持有者选择，手牌盲选/装备明选）；
//   判定区牌与木牛流马内牌不在可获得范围。

const heartHandSources = (ctx: SkillModuleCtx, player: Player) =>
  ctx
    .buildUsableSources(player)
    .filter((item) => item.origin === "hand" && item.card?.suit === "heart");

const otherAlive = (ctx: SkillModuleCtx, player: Player): Player[] =>
  ctx.players.filter((candidate) => candidate.alive && candidate.id !== player.id);

export default {
  id: "眩惑",
  displayName: "眩惑",
  kind: "active",
  requiresTarget: true,
  targetIntent: "enemy",
  label: "发动眩惑（交一张红桃手牌，获得其一张牌并转交他人，每回合限一次）",
  description:
    "出牌阶段，你可以将一张红桃手牌交给一名其他角色，然后，你获得该角色的一张牌并立即交给除该角色外的其他角色。每回合限一次。",
  canUse: (ctx: SkillModuleCtx, player: Player) => {
    if (!player.alive || ctx.phase !== "出牌阶段") return false;
    if (ctx.skillUsedThisTurn.get(player.id)?.has("眩惑")) return false;
    if (otherAlive(ctx, player).length < 2) return false;
    return heartHandSources(ctx, player).length > 0;
  },
  getTargets: (ctx: SkillModuleCtx, player: Player) =>
    otherAlive(ctx, player).map((candidate) => candidate.id),
  play: async (ctx: SkillModuleCtx, player: Player, targetId?: string) => {
    const logs: string[] = [];
    const target = ctx.players.find(
      (candidate) => candidate.id === targetId && candidate.alive,
    );
    if (!target || target.id === player.id) {
      return [`${player.name} 发动【眩惑】失败：目标不合法`];
    }
    const hearts = heartHandSources(ctx, player);
    if (hearts.length === 0) {
      return [`${player.name} 发动【眩惑】失败：没有红桃手牌`];
    }
    const pick = await ctx.decide({
      kind: "choose-discard",
      requestId: ctx.nextInteractionId(),
      playerId: player.id,
      reason: `【眩惑】：选择一张红桃手牌交给 ${target.name}`,
      sources: hearts,
      count: 1,
      allowPass: false,
    });
    // giveCards 自行从来源手牌移除，选牌后不要预先取走。
    const heart =
      pick.choice === "card"
        ? ctx.peekUsableCard(player, pick.sourceId)?.card
        : undefined;
    if (!heart) {
      return [`${player.name} 发动【眩惑】失败：未选择红桃手牌`];
    }
    ctx.markSkillUsed(player.id, "眩惑");
    logs.push(
      `${player.name} 发动【眩惑】：将一张红桃手牌交给 ${target.name}`,
    );
    await ctx.giveCards(player, target, [heart], "眩惑", logs);

    const handIdsBefore = new Set(player.hand.map((card) => card.id));
    logs.push(...(await ctx.removeRandomCardFromPlayer(target, "获得", player)));
    const obtained = player.hand.find((card) => !handIdsBefore.has(card.id));
    if (!obtained) {
      logs.push(`${player.name} 的【眩惑】：${target.name} 无牌可获得`);
      return logs;
    }
    const recipients = otherAlive(ctx, player).filter(
      (candidate) => candidate.id !== target.id,
    );
    if (recipients.length === 0) {
      logs.push(`${player.name} 的【眩惑】：无转交对象，保留获得的牌`);
      return logs;
    }
    const sources = recipients.map((candidate) => ({
      sourceId: `xuanhuo:${candidate.id}`,
      origin: "hand" as const,
      label: candidate.name,
    }));
    const decision = await ctx.decide({
      kind: "choose-discard",
      requestId: ctx.nextInteractionId(),
      playerId: player.id,
      reason: "【眩惑】：将获得的牌交给哪名角色？",
      sources,
      count: 1,
      allowPass: false,
    });
    const recipient =
      decision.choice === "card"
        ? recipients.find(
            (candidate) => `xuanhuo:${candidate.id}` === decision.sourceId,
          )
        : undefined;
    const chosen = recipient ?? recipients[0];
    if (!chosen) return logs;
    logs.push(
      `${player.name} 的【眩惑】：将获得的牌交给 ${chosen.name}`,
    );
    await ctx.giveCards(player, chosen, [obtained], "眩惑", logs);
    return logs;
  },
} satisfies SkillModule;
