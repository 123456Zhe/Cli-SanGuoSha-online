import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 反间（界周瑜）— 主动技，出牌阶段限一次。
//
// 规则（Fandom 周瑜页，界限突破）：
// 出牌阶段限一次，你可以展示一张手牌并交给一名其他角色，令其选择一项：
// 1. 展示所有手牌，然后弃置与此牌花色相同的所有牌；
// 2. 失去1点体力。
//
// 实现要点：
// - 限一次：按 ctx.skillCountsThisTurn 计数（key "反间"，引擎每回合自动清零，
//   与强袭的 `强袭:<targetId>` 同口径）；同时调 ctx.markSkillUsed 记一次发动。
// - 选牌复用 choose-discard（count 1，allowPass true）：放弃则不发动、不计次；
//   选定后 removeUsableCardBySourceId 移出手牌，再 target.hand.push 交给目标
//   （与仁德给牌同口径）。
// - 目标选择走 optional-effect（向目标询问）：effect 启用 = 选项 1（展示并弃置
//   同花色手牌），不启用 = 选项 2（失去 1 点体力）。
// - 选项 1 弃置范围：目标手牌中与反间牌花色相同的牌（含刚交给他的反间牌本身，
//   与 FAQ 一致）；逐张 removeHandCardAt 移出，再走 ctx.discardCards 置入弃牌堆
//   （中央入口，落英等监听弃牌的技能能收到）。
// - 选项 2 是"失去体力"而非"受到伤害"：直接 hp -= 1，不触发伤害类钩子；
//   之后走 resolveDeaths → resolveWinner → advanceIfCurrentPlayerDead
//   （与苦肉/强袭同口径）。
// - 展示：反间牌与目标展示的手牌都在日志里点名（展示后是公开信息）。
//
// 已知限制：
// - 同花色装备牌无法一并弃置：引擎不记录装备牌的花色（Player 只存装备牌类），
//   无法判定装备是否与反间牌同花色（FAQ 要求同花色装备也弃置）；木牛流马内牌同理不处理。

const SKILL_ID = "界周瑜/反间";

const SUIT_NAMES = { heart: "红桃", diamond: "方片", club: "梅花", spade: "黑桃", none: "无花色" } as const;

const usedCount = (ctx: SkillModuleCtx, playerId: string): number =>
  ctx.skillCountsThisTurn.get(playerId)?.get("反间") ?? 0;

const markUsed = (ctx: SkillModuleCtx, playerId: string): void => {
  const counts = ctx.skillCountsThisTurn.get(playerId) ?? new Map<string, number>();
  counts.set("反间", (counts.get("反间") ?? 0) + 1);
  ctx.skillCountsThisTurn.set(playerId, counts);
  ctx.markSkillUsed(playerId, "反间");
};

export default {
  id: "反间",
  displayName: "反间",
  kind: "active",
  requiresTarget: true,
  targetIntent: "enemy",
  label: "发动反间（展示一张手牌交给一名其他角色）",
  description:
    "出牌阶段限一次，你可以展示一张手牌并交给一名其他角色，令其选择一项：1. 展示所有手牌，然后弃置与此牌花色相同的所有牌；2. 失去1点体力。",
  canUse: (ctx: SkillModuleCtx, player: Player) => {
    if (!player.alive || ctx.phase !== "出牌阶段") return false;
    if (player.hand.length === 0) return false;
    if (usedCount(ctx, player.id) > 0) return false;
    return ctx.players.some(
      (candidate) => candidate.alive && candidate.id !== player.id,
    );
  },
  getTargets: (ctx: SkillModuleCtx, player: Player) =>
    ctx.players
      .filter((candidate) => candidate.alive && candidate.id !== player.id)
      .map((candidate) => candidate.id),
  play: async (ctx: SkillModuleCtx, player: Player, targetId?: string) => {
    const logs: string[] = [];
    const target = ctx.players.find(
      (candidate) => candidate.id === targetId && candidate.alive,
    );
    if (!target || usedCount(ctx, player.id) > 0) {
      return [`${player.name} 发动【反间】失败：目标不合法或本回合已发动过`];
    }
    if (player.hand.length === 0) {
      return [`${player.name} 发动【反间】失败：没有手牌可展示`];
    }
    // 步骤一：选一张手牌展示（放弃则不发动、不计次）。
    const sources = ctx
      .buildUsableSources(player)
      .filter((source) => source.origin === "hand" && source.card !== undefined);
    if (sources.length === 0) {
      return [`${player.name} 发动【反间】失败：没有手牌可展示`];
    }
    const pick = await ctx.decide({
      kind: "choose-discard",
      requestId: ctx.nextInteractionId(),
      playerId: player.id,
      reason: "【反间】：选择一张手牌展示并交给目标",
      sources,
      count: 1,
      allowPass: true,
      passLabel: "放弃发动",
    });
    if (pick.choice !== "card") {
      return [`${player.name} 放弃发动【反间】`];
    }
    const card = await ctx.removeUsableCardBySourceId(player, pick.sourceId);
    if (!card) {
      return [`${player.name} 发动【反间】失败：未找到所选手牌`];
    }
    // 步骤二：交给目标（与仁德同口径：直接 push 进目标手牌）。
    target.hand.push(card);
    markUsed(ctx, player.id);
    logs.push(
      `${player.name} 发动【反间】，展示 ${SUIT_NAMES[card.suit]}${card.rank} ${card.type} 并交给 ${target.name}`,
    );
    // 步骤三：目标选择一项。
    const choice = await ctx.decide({
      kind: "optional-effect",
      requestId: ctx.nextInteractionId(),
      playerId: target.id,
      effect: "界周瑜/反间弃置同花色",
      reason: `【反间】：展示所有手牌并弃置与${SUIT_NAMES[card.suit]}花色相同的所有牌（是），还是失去 1 点体力（否）？`,
    });
    if (choice.choice === "effect" && choice.enabled) {
      // 选项 1：展示所有手牌，弃置同花色手牌（含刚给的反间牌）。
      const shown = target.hand
        .map((c) => `${SUIT_NAMES[c.suit]}${c.rank} ${c.type}`)
        .join("、");
      const sameSuit = target.hand.filter((c) => c.suit === card.suit);
      const discarded: typeof sameSuit = [];
      for (const doomed of sameSuit) {
        const index = target.hand.findIndex((c) => c.id === doomed.id);
        if (index < 0) continue;
        const removed = await ctx.removeHandCardAt(target, index, logs);
        if (removed) discarded.push(removed);
      }
      if (discarded.length > 0) {
        await ctx.discardCards(discarded, target, "弃置", logs);
      }
      logs.push(
        `${target.name} 选择展示所有手牌（${shown || "无牌"}），弃置其中与${SUIT_NAMES[card.suit]}花色相同的 ${discarded.length} 张牌`,
      );
    } else {
      // 选项 2：失去 1 点体力（非伤害，不触发伤害类钩子）。
      target.hp -= 1;
      logs.push(`${target.name} 选择失去 1 点体力（剩余 ${target.hp}）`);
      logs.push(...(await ctx.resolveDeaths()));
      logs.push(...ctx.resolveWinner());
      await ctx.advanceIfCurrentPlayerDead(logs);
    }
    return logs;
  },
} satisfies SkillModule;
