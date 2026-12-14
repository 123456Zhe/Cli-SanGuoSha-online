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
// - 限一次：ctx.skillCountsThisTurn + ctx.markSkillUsed（反间口径），成功交给后才计次。
// - 不预设目标（requiresTarget: false）：先观看牌堆底的牌（peekBottomCards），再由持有者
//   在 play 内用 choose-discard（无 card 的匿名来源，sourceId 为玩家 id）选接收者，
//   贴合官方"先看牌、再决定交给谁"的顺序；接收者含自己（"任意角色"，与急援的"其他角色"不同），
//   候选顺序为其他角色在前、自己在最后（自动应答默认交给第一名其他角色）。
// - 给牌：drawBottomCards(1) 取出牌堆底的牌（返回牌对象，不直接进手牌），先 player.hand.push
//   再走 ctx.giveCards 中央入口（发 card_given，急援才能收到；giveCards 要求牌在给牌者手牌中）。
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
    const bottom = ctx.peekBottomCards(1);
    if (bottom.length === 0) {
      return [`${player.name} 发动【机捷】失败：牌堆底没有牌`];
    }
    const drawn = ctx.drawBottomCards(1);
    if (drawn.length === 0) {
      return [`${player.name} 发动【机捷】失败：牌堆底没有牌`];
    }
    const card = drawn[0];
    player.hand.push(card);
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
      sources: recipients.map((candidate) => ({
        sourceId: candidate.id,
        label: candidate.name,
      })),
      count: 1,
      allowPass: false,
    });
    if (pick.choice !== "card") {
      return [`${player.name} 发动【机捷】失败：未选择接收者`];
    }
    const target = ctx.players.find(
      (candidate) => candidate.id === pick.sourceId && candidate.alive,
    );
    if (!target) {
      return [`${player.name} 发动【机捷】失败：接收者不合法`];
    }
    await ctx.giveCards(player, target, [card], "机捷", logs);
    const counts = ctx.skillCountsThisTurn.get(player.id) ?? new Map<string, number>();
    counts.set(SKILL_ID, (counts.get(SKILL_ID) ?? 0) + 1);
    ctx.skillCountsThisTurn.set(player.id, counts);
    ctx.markSkillUsed(player.id, SKILL_ID);
    logs.push(`${player.name} 的【机捷】将牌堆底的一张牌交给了 ${target.name}`);
    return logs;
  },
} satisfies SkillModule;
