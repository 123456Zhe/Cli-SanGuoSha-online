import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Card, CardType } from "./cards.js";
import { resetGeneralPacks } from "./general-pack.js";
import { GameAction, InteractionDecision, InteractionRequest, Player, SanGuoGame, TurnPhase } from "./game.js";
import { registerPackSkill, SkillModule } from "./skill-module.js";
import { getHandLimit } from "./skill-rules.js";

/**
 * Phase 11：新触发点（`play_phase_end` / `discard_phase_end` / `heal` / `judgment_resolved` /
 * `slash_dodged` / `slash_additional_targets` / `card_given` / `game_start` / `hp_lost`）与新
 * ctx 能力（牌堆底、拼点、杀动态加成、距离改写、禁指定他人、手牌上限修正、回血/给牌/失去体力
 * 中央入口、牌堆顶响应来源）的回归测试。
 *
 * 钩子一律走真实注册表（`registerPackSkill`）+ 真实 emit 路径；主动技走真实 `playAction`。
 * 注意：`createSkillHooks` 在 `SanGuoGame` 构造时快照外部钩子，因此**必须先注册技能再建对局**。
 */

type Runtime = {
  currentPlayerIndex: number;
  players: Player[];
  phase: TurnPhase;
  slashUsedThisTurn: boolean;
  slashPlayedThisTurn: boolean;
  discardPile: Card[];
  deck: Card[];
};

const makeCard = (id: string, type: CardType, suit: Card["suit"] = "heart", rank = 7): Card => ({
  id,
  type,
  color: suit === "spade" || suit === "club" ? "black" : "red",
  suit,
  rank,
});

/** 注册一个测试用外部技能；返回命名空间 id（在 `setup()` 之前调用才生效）。 */
const registerTestSkill = (
  name: string,
  onTrigger?: SkillModule["onTrigger"],
  extra?: Partial<SkillModule>,
): string => {
  const id = `测试/${name}`;
  registerPackSkill({
    id,
    displayName: name,
    kind: "triggered",
    description: `测试技能 ${name}`,
    generalName: "测试",
    ...(onTrigger ? { onTrigger } : {}),
    ...(extra ?? {}),
  });
  return id;
};

/** 注册一个测试用主动技能（`play` 走真实 `useSkillAction` 委托）。 */
const registerActiveSkill = (name: string, play: NonNullable<SkillModule["play"]>): string => {
  const id = `测试/${name}`;
  registerPackSkill({
    id,
    displayName: name,
    kind: "active",
    description: `测试主动技能 ${name}`,
    generalName: "测试",
    play,
  });
  return id;
};

const setup = async (playerCount = 2): Promise<{ game: SanGuoGame; runtime: Runtime; players: Player[] }> => {
  const names = ["甲", "乙", "丙", "丁"].slice(0, playerCount);
  const game = new SanGuoGame(() => 0);
  await game.initNetworkGame(
    names.map((name, index) => ({ id: `p${index}`, name })),
    4,
    false,
  );
  const runtime = game as unknown as Runtime;
  for (const player of runtime.players) {
    player.skills = [];
    player.hand = [];
    player.hp = player.maxHp;
  }
  runtime.currentPlayerIndex = 0;
  runtime.phase = TurnPhase.Play;
  runtime.slashUsedThisTurn = false;
  runtime.slashPlayedThisTurn = false;
  return { game, runtime, players: runtime.players };
};

/** 统一应答：可选效果一律发动；响应/弃牌取第一个来源。 */
const autoAnswer = (request: InteractionRequest): InteractionDecision => {
  if (request.kind === "optional-effect") {
    return { choice: "effect", enabled: true };
  }
  if (request.kind === "choose-suit") {
    return { choice: "suit", suit: request.suits[0] ?? "heart" };
  }
  const source = request.sources[0];
  return source ? { choice: "card", sourceId: source.sourceId } : { choice: "pass" };
};

type PlayAction = Extract<GameAction, { type: "play" }>;

const firstCardAction = (game: SanGuoGame, playerId: string): PlayAction | undefined =>
  game.getPlayableActions(playerId).find((action): action is PlayAction => action.type === "play" && action.cardIndex === 0);

const skillAction = (game: SanGuoGame, playerId: string, skillId: string): Extract<GameAction, { type: "skill" }> | undefined =>
  game
    .getPlayableActions(playerId)
    .find((action): action is Extract<GameAction, { type: "skill" }> => action.type === "skill" && action.skill === skillId);

const endPlayPhase = async (game: SanGuoGame, playerId: string): Promise<string[]> => {
  const end = game.getPlayableActions(playerId).find((action) => action.type === "end");
  assert.ok(end, "应有结束出牌阶段动作");
  return game.playAction(playerId, end);
};

beforeEach(() => {
  resetGeneralPacks();
});

afterEach(() => {
  resetGeneralPacks();
});

void test("Phase 11 heal：使用桃回复体力时发 heal（带实际回复量）", async () => {
  const seen: { amount: number | undefined; target: string | undefined }[] = [];
  const id = registerTestSkill("回血监听", {
    heal: (_ctx, payload) => {
      seen.push({ amount: payload.amount, target: payload.target?.name });
    },
  });
  const { game, players } = await setup();
  const [me] = players as [Player, Player];
  me.skills = [id];
  me.hp = 1;
  me.hand = [makeCard("peach", CardType.Peach)];
  game.setDecisionHandler(me.id, autoAnswer);
  const action = firstCardAction(game, me.id);
  assert.ok(action, "应能使用桃");
  const logs = await game.playAction(me.id, action);
  assert.equal(me.hp, 2, "桃应回复 1 点体力");
  assert.equal(seen.length, 1, `heal 应发一次：${logs.join(" / ")}`);
  assert.equal(seen[0]?.amount, 1);
  assert.equal(seen[0]?.target, me.name);
});

void test("Phase 11 hp_lost：失去体力时发 hp_lost（与受到伤害不同）", async () => {
  const seen: { amount: number | undefined; reason: string | undefined }[] = [];
  const hookId = registerTestSkill("失血监听", {
    hp_lost: (_ctx, payload) => {
      seen.push({ amount: payload.amount, reason: payload.reason });
    },
  });
  const activeId = registerActiveSkill("自损", async (ctx, player) => {
    const logs: string[] = [];
    await ctx.loseHp(player, 1, "测试自损", logs);
    return logs;
  });
  const { game, players } = await setup();
  const [me] = players as [Player, Player];
  me.skills = [hookId, activeId];
  me.hp = 3;
  const action = skillAction(game, me.id, activeId);
  assert.ok(action, "应能发动自损");
  await game.playAction(me.id, action);
  assert.equal(me.hp, 2);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.amount, 1);
  assert.equal(seen[0]?.reason, "测试自损");
});

void test("Phase 11 card_given：给牌时发 card_given（带给出的牌）", async () => {
  const seen: { cards: Card[] | undefined; from: string | undefined; to: string | undefined }[] = [];
  const hookId = registerTestSkill("给牌监听", {
    card_given: (_ctx, payload) => {
      seen.push({ cards: payload.cards, from: payload.actor?.name, to: payload.target?.name });
    },
  });
  const activeId = registerActiveSkill("送牌", async (ctx, player, targetId) => {
    const logs: string[] = [];
    const target = targetId ? ctx.mustGetPlayer(targetId) : undefined;
    if (!target) {
      return ["需要选择目标"];
    }
    await ctx.giveCards(player, target, [player.hand[0]!], "测试送牌", logs);
    return logs;
  });
  const { game, players } = await setup();
  const [me, other] = players as [Player, Player];
  me.skills = [hookId, activeId];
  other.skills = [];
  me.hand = [makeCard("gift", CardType.Duel)];
  const action = skillAction(game, me.id, activeId);
  assert.ok(action, "应能发动送牌");
  await game.playAction(me.id, action, other.id);
  assert.equal(me.hand.length, 0, "给出的牌应离手");
  assert.equal(other.hand.length, 1, "受牌者应得牌");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.cards?.[0]?.id, "gift");
  assert.equal(seen[0]?.from, me.name);
  assert.equal(seen[0]?.to, other.name);
});

void test("Phase 11 slash_dodged：打出闪抵消杀后发 slash_dodged（via=dodge）", async () => {
  const seen: { via: string | undefined }[] = [];
  const id = registerTestSkill("闪避监听", {
    slash_dodged: (_ctx, payload) => {
      seen.push({ via: payload.via });
    },
  });
  const { game, players } = await setup();
  const [attacker, me] = players as [Player, Player];
  attacker.hand = [makeCard("slash", CardType.Slash, "spade")];
  me.skills = [id];
  me.hand = [makeCard("dodge", CardType.Dodge)];
  game.setDecisionHandler(attacker.id, autoAnswer);
  game.setDecisionHandler(me.id, autoAnswer);
  const action = firstCardAction(game, attacker.id);
  assert.ok(action, "攻击者应能用杀");
  const logs = await game.playAction(attacker.id, action, me.id);
  assert.equal(me.hp, me.maxHp, "闪应抵消杀");
  assert.equal(seen.length, 1, `slash_dodged 应发一次：${logs.join(" / ")}`);
  assert.equal(seen[0]?.via, "dodge");
});

void test("Phase 11 slash_additional_targets：钩子追加目标后两名目标都结算", async () => {
  const id = registerTestSkill("多目标", {
    slash_additional_targets: (ctx, payload) => {
      if (!payload.source || !payload.targets) {
        return;
      }
      const extra = ctx.players.find((player) => player.alive && player.id !== payload.source!.id && player.id !== payload.target!.id);
      if (extra) {
        payload.targets.push(extra);
      }
    },
  });
  const { game, players } = await setup(3);
  const [attacker, first, second] = players as [Player, Player, Player];
  attacker.skills = [id];
  attacker.hand = [makeCard("slash", CardType.Slash, "spade")];
  first.hand = [];
  second.hand = [];
  for (const player of players) {
    game.setDecisionHandler(player.id, autoAnswer);
  }
  const action = firstCardAction(game, attacker.id);
  assert.ok(action, "攻击者应能用杀");
  await game.playAction(attacker.id, action, first.id);
  assert.equal(first.hp, first.maxHp - 1, "主目标应受伤");
  assert.equal(second.hp, second.maxHp - 1, "追加目标应受伤");
});

void test("Phase 11 slash_targeted requireDodgeCount：钩子改写需闪张数（短兵②）", async () => {
  const id = registerTestSkill("双闪", {
    slash_targeted: (ctx, payload) => {
      if (!payload.source || !payload.target) {
        return;
      }
      if (!ctx.hasSkill(payload.source, id)) {
        return;
      }
      if (ctx.getDistance(payload.source, payload.target) !== 1) {
        return;
      }
      payload.requireDodgeCount = 2;
      payload.requireDodgeCountLabel = "短兵";
    },
  });
  // 只有 1 张闪：抵消失败，受伤。
  {
    const { game, players } = await setup();
    const [attacker, target] = players as [Player, Player];
    attacker.skills = [id];
    attacker.hand = [makeCard("slash", CardType.Slash, "spade")];
    target.hand = [makeCard("dodge1", CardType.Dodge)];
    game.setDecisionHandler(attacker.id, autoAnswer);
    game.setDecisionHandler(target.id, autoAnswer);
    const action = firstCardAction(game, attacker.id);
    assert.ok(action, "攻击者应能用杀");
    const logs = await game.playAction(attacker.id, action, target.id);
    assert.equal(target.hp, target.maxHp - 1, "1 张闪抵消不了需 2 张闪的杀");
    assert.ok(logs.some((line) => line.includes("短兵")), `日志应说明短兵需 2 张闪：${logs.join(" / ")}`);
  }
  // 有 2 张闪：抵消成功。
  {
    const { game, players } = await setup();
    const [attacker, target] = players as [Player, Player];
    attacker.skills = [id];
    attacker.hand = [makeCard("slash", CardType.Slash, "spade")];
    target.hand = [makeCard("dodge1", CardType.Dodge), makeCard("dodge2", CardType.Dodge)];
    game.setDecisionHandler(attacker.id, autoAnswer);
    game.setDecisionHandler(target.id, autoAnswer);
    const action = firstCardAction(game, attacker.id);
    assert.ok(action, "攻击者应能用杀");
    const logs = await game.playAction(attacker.id, action, target.id);
    assert.equal(target.hp, target.maxHp, "2 张闪应抵消需 2 张闪的杀");
    assert.ok(logs.some((line) => line.includes("短兵消耗 2 张闪")), `日志应记短兵消耗：${logs.join(" / ")}`);
  }
});

void test("Phase 11 play_phase_end / discard_phase_end：结束出牌后依次发出", async () => {
  const order: string[] = [];
  const id = registerTestSkill("阶段监听", {
    play_phase_end: () => {
      order.push("play_phase_end");
    },
    discard_phase_end: () => {
      order.push("discard_phase_end");
    },
  });
  const { game, players } = await setup();
  const [me] = players as [Player, Player];
  me.skills = [id];
  me.hand = [makeCard("a", CardType.ExNihilo)];
  await endPlayPhase(game, me.id);
  assert.deepEqual(order, ["play_phase_end"], "结束出牌阶段时只发 play_phase_end");
  // 联机局 staged=true：endPlayPhase 只挂起，finishTurn 由主机驱动消费。
  const pending = game.consumePendingTurnEnd();
  assert.equal(pending, me.id);
  await game.finishTurn(me);
  assert.deepEqual(order, ["play_phase_end", "discard_phase_end"], "finishTurn 时发 discard_phase_end");
});

void test("Phase 11 game_start：建局发完初始手牌后每名玩家各发一次", async () => {
  let count = 0;
  const actors: string[] = [];
  registerTestSkill(
    "开局监听",
    {
      game_start: (_ctx, payload) => {
        count += 1;
        if (payload.actor) {
          actors.push(payload.actor.name);
        }
      },
    },
    { globalHook: true },
  );
  const { players } = await setup(3);
  assert.equal(count, 3, "3 人局应发 3 次 game_start");
  assert.deepEqual(actors.sort(), players.map((player) => player.name).sort());
});

void test("Phase 11 judgment_resolved：八卦阵判定生效后发（改判/鬼才之后）", async () => {
  const seen: string[] = [];
  const id = registerTestSkill("判定监听", {
    judgment_resolved: (_ctx, payload) => {
      if (payload.judgmentCard) {
        seen.push(payload.judgmentCard.id);
      }
    },
  });
  const { game, runtime, players } = await setup();
  const [attacker, me] = players as [Player, Player];
  attacker.hand = [makeCard("slash", CardType.Slash, "spade")];
  me.skills = [id];
  me.armor = CardType.EightDiagram;
  me.hand = [];
  // 牌堆顶放一张红牌：八卦阵判定为红视为闪。
  runtime.deck.unshift(makeCard("judge-red", CardType.Dodge, "heart", 5));
  game.setDecisionHandler(attacker.id, autoAnswer);
  game.setDecisionHandler(me.id, autoAnswer);
  const action = firstCardAction(game, attacker.id);
  assert.ok(action, "攻击者应能用杀");
  const logs = await game.playAction(attacker.id, action, me.id);
  assert.equal(seen.length, 1, `judgment_resolved 应发一次：${logs.join(" / ")}`);
  assert.equal(seen[0], "judge-red");
  assert.equal(me.hp, me.maxHp, "八卦阵判定红应视为闪抵消杀");
});

void test("Phase 11 牌堆底：peek 不取牌，draw 取走牌堆底的牌", async () => {
  const observed: { peeked: string[]; drawn: string[] } = { peeked: [], drawn: [] };
  const activeId = registerActiveSkill("看底牌", (ctx) => {
    const logs: string[] = [];
    observed.peeked = ctx.peekBottomCards(2).map((card) => card.id);
    observed.drawn = ctx.drawBottomCards(1).map((card) => card.id);
    return Promise.resolve(logs);
  });
  const { game, runtime, players } = await setup();
  const [me] = players as [Player, Player];
  me.skills = [activeId];
  // 固定牌堆底两张（顺序即牌堆顺序，末尾为最底）。
  runtime.deck.push(makeCard("bottom-1", CardType.Dodge));
  runtime.deck.push(makeCard("bottom-2", CardType.Peach));
  const action = skillAction(game, me.id, activeId);
  assert.ok(action, "应能发动看底牌");
  await game.playAction(me.id, action);
  assert.deepEqual(observed.peeked, ["bottom-1", "bottom-2"], "peekBottomCards 应返回牌堆底两张");
  assert.deepEqual(observed.drawn, ["bottom-2"], "drawBottomCards 应取走最底一张");
  assert.equal(runtime.deck.some((card) => card.id === "bottom-2"), false, "取走的牌不应留在牌堆");
  assert.equal(runtime.deck.some((card) => card.id === "bottom-1"), true, "未取的牌应留在牌堆");
});

void test("Phase 11 pindian：双方随机亮牌比点数，赢家获得两张拼点牌", async () => {
  // RNG 恒为 0：randomIndex 恒取下标 0，即双方亮出手牌第一张。
  // 用 holder 对象存结果：闭包内赋值不会收窄外层 `let` 的控制流类型，断言会把类型收到 never。
  const holder: { result: { winner?: string; initiatorRank?: number; targetRank?: number } | null } = { result: null };
  const activeId = registerActiveSkill("拼点", async (ctx, player, targetId) => {
    const logs: string[] = [];
    const target = targetId ? ctx.mustGetPlayer(targetId) : undefined;
    if (!target) {
      return ["需要选择目标"];
    }
    const outcome = await ctx.pindian(player, target, logs);
    holder.result = outcome
      ? { winner: outcome.winner.name, initiatorRank: outcome.initiatorCard.rank, targetRank: outcome.targetCard.rank }
      : null;
    return logs;
  });
  const { game, players } = await setup();
  const [me, other] = players as [Player, Player];
  me.skills = [activeId];
  me.hand = [makeCard("mine", CardType.Duel, "heart", 9)];
  other.hand = [makeCard("theirs", CardType.Duel, "spade", 3)];
  const action = skillAction(game, me.id, activeId);
  assert.ok(action, "应能发动拼点");
  await game.playAction(me.id, action, other.id);
  assert.ok(holder.result, "拼点应有结果");
  assert.equal(holder.result.winner, me.name, "9 点应赢过 3 点");
  assert.equal(me.hand.length, 2, "赢家应获得两张拼点牌");
  assert.equal(other.hand.length, 0, "输家手牌应被拼掉");
});

void test("Phase 11 pindian_resolved：拼点结算后发触发点（带赢家与双方拼点牌）", async () => {
  // RNG 恒为 0：双方亮出手牌第一张；钩子记录触发点 payload（酣战式用法）。
  const seen: { winner: string | undefined; initiatorRank: number | undefined; targetRank: number | undefined }[] = [];
  const hookId = registerTestSkill("拼点监听", {
    pindian_resolved: (_ctx, payload) => {
      seen.push({
        winner: payload.winner?.name,
        initiatorRank: payload.initiatorCard?.rank,
        targetRank: payload.targetCard?.rank,
      });
    },
  });
  const activeId = registerActiveSkill("拼点", async (ctx, player, targetId) => {
    const logs: string[] = [];
    const target = targetId ? ctx.mustGetPlayer(targetId) : undefined;
    if (!target) {
      return ["需要选择目标"];
    }
    await ctx.pindian(player, target, logs);
    return logs;
  });
  const { game, players } = await setup();
  const [me, other] = players as [Player, Player];
  me.skills = [activeId, hookId];
  me.hand = [makeCard("mine", CardType.Duel, "heart", 9)];
  other.hand = [makeCard("theirs", CardType.Duel, "spade", 3)];
  const action = skillAction(game, me.id, activeId);
  assert.ok(action, "应能发动拼点");
  await game.playAction(me.id, action, other.id);
  assert.equal(seen.length, 1, "拼点结算后应恰发一次 pindian_resolved");
  assert.equal(seen[0]?.winner, me.name, "9 点应赢过 3 点");
  assert.equal(seen[0]?.initiatorRank, 9, "发起方拼点牌点数应为 9");
  assert.equal(seen[0]?.targetRank, 3, "另一方拼点牌点数应为 3");
});

void test("Phase 11 addSlashBonus：天义式 extraUses 让本回合能出两张杀", async () => {
  const activeId = registerActiveSkill("天义", (ctx, player) => {
    ctx.addSlashBonus(player, { extraUses: 1 });
    return Promise.resolve([`${player.name} 登记杀次数+1`]);
  });
  const { game, players } = await setup();
  const [me, other] = players as [Player, Player];
  me.skills = [activeId];
  me.hand = [makeCard("s1", CardType.Slash, "spade"), makeCard("s2", CardType.Slash, "club")];
  other.hand = [];
  game.setDecisionHandler(me.id, autoAnswer);
  game.setDecisionHandler(other.id, autoAnswer);
  const bonusAction = skillAction(game, me.id, activeId);
  assert.ok(bonusAction, "应能发动天义");
  await game.playAction(me.id, bonusAction);
  const first = firstCardAction(game, me.id);
  assert.ok(first, "登记后应能出第一张杀");
  await game.playAction(me.id, first, other.id);
  const second = firstCardAction(game, me.id);
  assert.ok(second, "extraUses=1 时应能出第二张杀");
  await game.playAction(me.id, second, other.id);
  assert.equal(other.hp, other.maxHp - 2, "两张杀都应命中");
  const third = game.getPlayableActions(me.id).find((action) => action.type === "play" && action.cardIndex >= 0);
  assert.equal(third, undefined, "杀已用完");
});

void test("Phase 11 杀按玩家计数：他人回合内用杀不占用当前玩家的次数", async () => {
  const { game, players } = await setup(3);
  const [me, helper, victim] = players as [Player, Player, Player];
  // 甲的回合：乙经 `useSlash`（忠勇追杀的同款入口）替甲出杀打丙；
  // 杀次数按玩家计，之后甲自己仍能出杀。
  helper.hand = [makeCard("help-slash", CardType.Slash, "spade")];
  me.hand = [makeCard("my-slash", CardType.Slash, "club")];
  victim.hand = [];
  for (const player of players) {
    game.setDecisionHandler(player.id, autoAnswer);
  }
  const helpSlash = helper.hand[0];
  assert.ok(helpSlash, "追杀用杀应在手牌");
  await game.useSlash(helper, victim, { card: helpSlash });
  assert.equal(victim.hp, victim.maxHp - 1, "追杀应命中");
  const mine = firstCardAction(game, me.id);
  assert.ok(mine, "他人用杀不应占用当前玩家的杀次数");
  await game.playAction(me.id, mine, victim.id);
  assert.equal(victim.hp, victim.maxHp - 2, "自己的杀也应命中");
});

void test("Phase 11 setDistanceForTurn：奋迅式距离改写后远目标可杀", async () => {
  const activeId = registerActiveSkill("奋迅", (ctx, player, targetId) => {
    const target = targetId ? ctx.mustGetPlayer(targetId) : undefined;
    if (!target) {
      return Promise.resolve(["需要选择目标"]);
    }
    ctx.setDistanceForTurn(player, target, 1);
    return Promise.resolve([`${player.name} 与 ${target.name} 的距离视为 1`]);
  });
  const { game, players } = await setup(4);
  const [me, , far] = players as [Player, Player, Player, Player];
  me.skills = [activeId];
  me.hand = [makeCard("slash", CardType.Slash, "spade")];
  far.hand = [];
  const reach = game as unknown as { getDistance(a: Player, b: Player): number };
  assert.equal(reach.getDistance(me, far), 2, "4 人局对位距离应为 2");
  assert.equal(game.getPlayableActions(me.id).some((action) => action.type === "play" && action.targets?.includes(far.id)), false, "改写前不应能杀远目标");
  const action = skillAction(game, me.id, activeId);
  assert.ok(action, "应能发动奋迅");
  await game.playAction(me.id, action, far.id);
  assert.equal(reach.getDistance(me, far), 1, "改写后距离应视为 1");
  assert.equal(game.getPlayableActions(me.id).some((a) => a.type === "play" && a.targets?.includes(far.id)), true, "改写后应能杀远目标");
});

void test("Phase 11 addHandLimitDelta / getKingdom / countKingdoms：流矢式上限修正与势力计数", async () => {
  const { game, players } = await setup(3);
  const [me, other] = players as [Player, Player];
  const engine = game as unknown as {
    addHandLimitDelta(target: Player, delta: number): void;
    getKingdom(player: Player): string;
    countKingdoms(): number;
  };
  // 武将势力取自武将定义（随机武将至少 1 个势力，最多 3 个）。
  const kingdoms = new Set(players.map((player) => engine.getKingdom(player)));
  assert.equal(engine.countKingdoms(), kingdoms.size, "势力数应等于存活角色去重后的势力数");
  assert.ok(kingdoms.size >= 1 && kingdoms.size <= 3);
  other.hp = 3;
  assert.equal(getHandLimit(other), 3, "修正前上限应为体力值");
  engine.addHandLimitDelta(other, -1);
  assert.equal(getHandLimit(other), 2, "流矢 -1 后上限应为体力值 -1");
  assert.equal(me.hand.length, 0, "与上限无关的断言占位");
});

void test("Phase 11 setCannotTargetOthers：禁指定他人后对他人用牌被拒、对自己可用", async () => {
  const activeId = registerActiveSkill("雉盗", (ctx, player) => {
    ctx.setCannotTargetOthers(player);
    return Promise.resolve([`${player.name} 本回合不能对其他角色使用牌`]);
  });
  const { game, players } = await setup();
  const [me, other] = players as [Player, Player];
  me.skills = [activeId];
  me.hand = [makeCard("slash", CardType.Slash, "spade"), makeCard("chain", CardType.IronChain)];
  other.hand = [];
  const ban = skillAction(game, me.id, activeId);
  assert.ok(ban, "应能发动雉盗");
  await game.playAction(me.id, ban);
  const slash = firstCardAction(game, me.id);
  assert.equal(slash, undefined, "禁指定他人后杀不应出现在可玩动作里");
  const denied = await game.playAction(me.id, { type: "play", cardIndex: 0, label: "杀", requiresTarget: true, targets: [other.id] }, other.id);
  assert.ok(denied.some((line) => line.includes("不能对其他角色使用牌")), `直接出杀应被拦截：${denied.join(" / ")}`);
  // 铁索连环可指定自己，不受禁指定他人影响。
  // findTargetsByCard 是私有方法，测试里经类型收窄后调用。
  const chainTargets = (
    game as unknown as { findTargetsByCard(playerId: string, cardType: CardType): string[] }
  ).findTargetsByCard(me.id, CardType.IronChain);
  assert.deepEqual(chainTargets, [me.id], "禁指定他人后铁索连环只剩自己可选");
});

void test("Phase 11 banSlashForTurn：天义落败禁杀后杀不可出，连弩也不绕过", async () => {
  const activeId = registerActiveSkill("天义落败", (ctx, player) => {
    ctx.banSlashForTurn(player);
    return Promise.resolve([`${player.name} 本回合不能使用【杀】`]);
  });
  const { game, players } = await setup();
  const [me, other] = players as [Player, Player];
  me.skills = [activeId];
  me.hand = [makeCard("slash", CardType.Slash, "spade")];
  other.hand = [];
  // 先装上诸葛连弩：禁杀必须优先于连弩豁免。
  me.weapon = CardType.Crossbow;
  const ban = skillAction(game, me.id, activeId);
  assert.ok(ban, "应能发动天义落败");
  await game.playAction(me.id, ban);
  const slash = firstCardAction(game, me.id);
  assert.equal(slash, undefined, "禁杀后杀不应出现在可玩动作里（即使有连弩）");
  const denied = await game.playAction(me.id, { type: "play", cardIndex: 0, label: "杀", requiresTarget: true, targets: [other.id] }, other.id);
  assert.ok(denied.some((line) => line.includes("杀")), `直接出杀应被拦截：${denied.join(" / ")}`);
  assert.equal(me.hand.length, 1, "被拦截的杀应留在手牌");
});

void test("Phase 11 牌堆顶响应：provide_response 可 push deck 来源，傲才式用牌堆顶基本牌响应", async () => {
  const id = registerTestSkill("傲才", {
    provide_response: (ctx, payload) => {
      if (payload.need !== "dodge" || !payload.actor || !payload.responseSources) {
        return;
      }
      // 观看牌堆顶两张，把其中基本牌作为响应来源（须带 viaSkill 凭据）。
      for (const card of ctx.peekTopCards(2)) {
        if (card.type === CardType.Slash || card.type === CardType.Dodge || card.type === CardType.Peach) {
          payload.responseSources.push({
            sourceId: `deck:${card.id}`,
            origin: "deck",
            card,
            label: `牌堆顶${card.type}当闪`,
            viaSkill: id,
            asType: CardType.Dodge,
          });
        }
      }
    },
  });
  const { game, runtime, players } = await setup();
  const [attacker, me] = players as [Player, Player];
  attacker.hand = [makeCard("slash", CardType.Slash, "spade")];
  me.skills = [id];
  me.hand = [];
  // 牌堆顶两张：第一张是闪（可用），第二张是决斗（不可作基本牌响应）。
  runtime.deck.unshift(makeCard("top-duel", CardType.Duel, "club", 4));
  runtime.deck.unshift(makeCard("top-dodge", CardType.Dodge, "heart", 6));
  const requests: InteractionRequest[] = [];
  game.setDecisionHandler(attacker.id, autoAnswer);
  game.setDecisionHandler(me.id, (request) => {
    requests.push(request);
    return autoAnswer(request);
  });
  const action = firstCardAction(game, attacker.id);
  assert.ok(action, "攻击者应能用杀");
  const logs = await game.playAction(attacker.id, action, me.id);
  const respond = requests.find((request) => request.kind === "respond");
  assert.ok(respond && respond.kind === "respond", "有牌堆顶来源时应询问响应");
  assert.equal(respond.sources.length, 1, "只有牌堆顶的闪应列为来源");
  assert.equal(respond.sources[0]?.origin, "deck");
  assert.ok(logs.some((line) => line.includes("抵消")), `杀应被牌堆顶的闪抵消：${logs.join(" / ")}`);
  assert.equal(me.hp, me.maxHp, "不应受伤");
  assert.equal(runtime.deck.some((card) => card.id === "top-dodge"), false, "用掉的牌堆顶闪应离堆");
});
