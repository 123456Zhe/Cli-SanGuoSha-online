import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 机捷（界伊籍）— 主动技，出牌阶段限一次。
//
// 规则（Fandom 伊籍页逐字核对，2019 标准版 = 界伊籍技能相同）：
// 出牌阶段限一次，你可以观看牌堆底的一张牌，然后交给任意角色。
//
// 实现要点：
// - 限一次：ctx.skillCountsThisTurn + ctx.markSkillUsed（反间口径）。观看（取出牌堆底的牌）
//   即视为发动，**取牌后立刻计次**，选人失败也不能再次发动（#26）。
// - 不预设目标（requiresTarget: false）：先观看牌堆底的牌（peekBottomCards），再由持有者
//   在 play 内用 choose-discard（无 card 的匿名来源，sourceId 为玩家 id）选接收者，
//   贴合官方"先看牌、再决定交给谁"的顺序；接收者含自己（"任意角色"，与急援的"其他角色"不同），
//   候选顺序为其他角色在前、自己在最后（自动应答默认交给第一名其他角色）。
// - 给牌：drawBottomCards(1) 取出牌堆底的牌（返回牌对象，不直接进手牌）；选定合法接收者后
//   才 player.hand.push 再走 ctx.giveCards 中央入口（发 card_given，急援才能收到；giveCards
//   要求牌在给牌者手牌中）。选人失败（非 card 应答，如超时/断线自动应答；或接收者在等待期间
//   失效）时，牌**放回牌堆底**（placeCardsOnBottom），不进任何人手牌——不能白拿牌（#26）。
// - 牌堆空时 peek/draw 均返回 []，发动失败、不计次。
// - 观看的牌在日志里点名（涉猎同口径；本引擎日志全局可见，属已知限制）。

const SKILL_ID = "界伊籍/机捷";

export default {
  id: "机捷",
  displayName: "机捷",
  kind: "active",
  requiresTarget: false,
  label: "发动【机捷】（观看牌堆底的一张牌，然后交给任意角色）",
  description:
    "出牌阶段限一次，你可以观看牌堆底的一张牌，然后交给任意角色。",
  canUse: (ctx: SkillModuleCtx, player: Player) => {
    if (!player.alive || ctx.phase !== "出牌阶段") return false;
    return (ctx.skillCountsThisTurn.get(player.id)?.get(SKILL_ID) ?? 0) < 1;
  },
  play: async (ctx: SkillModuleCtx, player: Player) => {
    const logs: string[] = [];
    if ((ctx.skillCountsThisTurn.get(player.id)?.get(SKILL_ID) ?? 0) >= 1) {
      return [`${player.name} 发动【机捷】失败：本回合已发动过`];
    }
    const bottom = ctx.peekBottomCards(1);
    if (bottom.length === 0) {
      return [`${player.name} 发动【机捷】失败：牌堆底没有牌`];
    }
    const drawn = ctx.drawBottomCards(1);
    const card = drawn[0];
    if (!card) {
      return [`${player.name} 发动【机捷】失败：牌堆底没有牌`];
    }
    // 观看即发动：先计次，后面任何失败路径都不能再次发动。
    const counts = ctx.skillCountsThisTurn.get(player.id) ?? new Map<string, number>();
    counts.set(SKILL_ID, (counts.get(SKILL_ID) ?? 0) + 1);
    ctx.skillCountsThisTurn.set(player.id, counts);
    ctx.markSkillUsed(player.id, SKILL_ID);
    logs.push(`${player.name} 发动【机捷】，观看牌堆底的一张牌：${card.type}`);
    const recipients = [
      ...ctx.players.filter((candidate) => candidate.alive && candidate.id !== player.id),
      ...ctx.players.filter((candidate) => candidate.alive && candidate.id === player.id),
    ];
    const pick = await ctx.decide({
      kind: "choose-discard",
      requestId: ctx.nextInteractionId(),
      playerId: player.id,
      reason: "【机捷】：选择一名角色，将牌堆底的这张牌交给其",
      // 匿名来源（无 card）：origin 仅为满足 CardSource 类型，选人请求不读它（先辅同款）。
      sources: recipients.map((candidate) => ({
        sourceId: candidate.id,
        origin: "hand" as const,
        label: candidate.name,
      })),
      count: 1,
      allowPass: false,
    });
    const target =
      pick.choice === "card" && player.alive
        ? ctx.players.find((candidate) => candidate.id === pick.sourceId && candidate.alive)
        : undefined;
    if (!target) {
      // 选人失败：牌放回牌堆底，不进任何人手牌（已计次，本回合不能再发动）。
      ctx.placeCardsOnBottom([card]);
      logs.push(
        pick.choice === "card"
          ? `${player.name} 的【机捷】：接收者不合法，牌放回牌堆底`
          : `${player.name} 的【机捷】：未选择接收者，牌放回牌堆底`,
      );
      return logs;
    }
    player.hand.push(card);
    await ctx.giveCards(player, target, [card], "机捷", logs);
    logs.push(`${player.name} 的【机捷】将牌堆底的一张牌交给了 ${target.name}`);
    return logs;
  },
} satisfies SkillModule;
