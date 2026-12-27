import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Card, CardType } from "./cards.js";
import { loadGeneralPacks, resetGeneralPacks } from "./general-pack.js";
import { GameAction, Player, SanGuoGame, TurnPhase } from "./game.js";
import { registerPackSkill, resetPackSkills } from "./skill-module.js";

/**
 * 武将包缺陷回归（#24 曹性流矢 / #25 丁奉奋迅·短兵 / #26 界伊籍机捷 / #27 张星彩甚贤 / #28 诸葛恪黩武·傲才 / #37 黩武多房间隔离）。
 * 一律走真实 loader（`generals/`）+ 真实建局 + 真实 `playAction` / 触发点，不绕开注册表。
 */

type Runtime = {
  currentPlayerIndex: number;
  players: Player[];
  phase: TurnPhase;
  deck: Card[];
  discardPile: Card[];
};

let seq = 0;
const card = (type: CardType, suit: Card["suit"] = "spade", rank = 5): Card => ({
  id: `t-${type}-${(seq += 1)}`,
  type,
  color: suit === "heart" || suit === "diamond" ? "red" : "black",
  suit,
  rank,
});

before(async () => {
  resetGeneralPacks();
  const report = await loadGeneralPacks({ dir: "generals", pool: "all" });
  for (const name of ["曹性", "丁奉", "界伊籍", "张星彩", "诸葛恪"]) {
    assert.ok(report.loaded.includes(name), `${name} 应被加载：${report.errors.map((e) => e.message).join(";")}`);
  }
});

/** 测试用伤害修正技能（模拟大雾防止伤害 / 增伤）：before_damage 时把伤害改为 `damage + delta`（下限 0）。 */
const registerDamageModifier = (name: string, delta: number): string => {
  const id = `测试/${name}`;
  registerPackSkill({
    id,
    displayName: name,
    kind: "triggered",
    description: `测试：受到伤害时伤害 ${delta >= 0 ? "+" : ""}${delta}`,
    generalName: "测试",
    onTrigger: {
      before_damage: (_ctx, payload) => {
        if (payload.target?.skills.includes(id)) {
          payload.damage = Math.max(0, (payload.damage ?? 0) + delta);
        }
      },
    },
  });
  return id;
};

after(() => {
  resetGeneralPacks();
  resetPackSkills();
});

/**
 * 建一局：`generals[i]` 为第 i 名玩家的武将（undefined = 随机后清空技能）。
 * 所有玩家清空手牌/装备/判定区，体力回满；当前玩家为 0 号，出牌阶段。
 */
const setup = async (generals: Array<string | undefined>) => {
  const game = new SanGuoGame(() => 0);
  const names = ["甲", "乙", "丙", "丁"];
  await game.initNetworkGame(
    generals.map((general, index) => ({
      id: `p${index}`,
      name: names[index] ?? `P${index}`,
      ...(general ? { general } : {}),
    })),
    4,
    false,
  );
  const runtime = game as unknown as Runtime;
  for (const [index, player] of runtime.players.entries()) {
    if (!generals[index]) player.skills = [];
    player.hand = [];
    player.treasureCards = [];
    player.weapon = null;
    player.armor = null;
    player.defenseHorse = null;
    player.attackHorse = null;
    player.treasure = null;
    player.delayedTricks = [];
    player.maxHp = 4;
    player.hp = 4;
  }
  runtime.deck = Array.from({ length: 30 }, () => card(CardType.Wine, "club", 2));
  runtime.discardPile = [];
  runtime.currentPlayerIndex = 0;
  runtime.phase = TurnPhase.Play;
  return { game, runtime, players: runtime.players };
};

const skillAction = (game: SanGuoGame, playerId: string, skillId: string): GameAction | undefined =>
  game
    .getPlayableActions(playerId)
    .find((action) => action.type === "skill" && action.skill === skillId);

const emit = async (game: SanGuoGame, trigger: string, payload: Record<string, unknown>): Promise<string[]> => {
  const logs: string[] = [];
  await (game as unknown as { emitSkillTrigger(t: string, p: unknown, l: string[]): Promise<void> }).emitSkillTrigger(
    trigger,
    payload,
    logs,
  );
  return logs;
};

// ───────────────────────────── #24 曹性「流矢」 ─────────────────────────────

void test("#24 流矢：目标 1 血被打进濒死、被桃救回后，手牌上限仍 -1 且斩腕记录存在", async () => {
  const { game, players } = await setup(["曹性", undefined]);
  const [caoxing, target] = players as [Player, Player];
  caoxing.hand = [card(CardType.Wine, "heart", 9)];
  target.hp = 1;
  target.hand = [card(CardType.Peach, "heart", 3)];
  const action = skillAction(game, caoxing.id, "曹性/流矢");
  assert.ok(action, "流矢应可发动");
  // 双方都不注册 handler：曹性自动选红桃牌；目标无闪不响应，濒死时自动用桃自救。
  const logs = await game.playAction(caoxing.id, action, target.id);
  assert.ok(target.alive, logs.join("\n"));
  assert.equal(target.hp, 1, "目标被桃救回到 1 点体力");
  assert.equal(target.handLimitDeltaExtra ?? 0, -1, `流矢造成过伤害，手牌上限应 -1：\n${logs.join("\n")}`);
  assert.ok(logs.some((line) => line.includes("的【流矢】造成伤害")), logs.join("\n"));
  const labels = (game.getSnapshot().players.find((p) => p.id === target.id)?.statuses ?? []).map((s) => s.label);
  assert.ok(labels.includes("流矢·手牌上限-1"), labels.join("/"));
  // 斩腕记录存在：目标弃牌阶段弃 1 张 → 曹性摸 1 张，目标手牌上限恢复。
  const before = caoxing.hand.length;
  const discarded = card(CardType.Slash, "spade", 4);
  await emit(game, "discard_phase_start", { actor: target });
  await emit(game, "card_discarded", { actor: target, card: discarded, reason: "弃置" });
  const zhanwan = await emit(game, "discard_phase_end", { actor: target });
  assert.ok(zhanwan.some((line) => line.includes("发动【斩腕】")), zhanwan.join("\n"));
  assert.equal(caoxing.hand.length, before + 1);
  assert.equal(target.handLimitDeltaExtra ?? 0, 0);
});

void test("#24 流矢：被闪抵消时不记手牌上限 -1", async () => {
  const { game, players } = await setup(["曹性", undefined]);
  const [caoxing, target] = players as [Player, Player];
  caoxing.hand = [card(CardType.Wine, "heart", 9)];
  target.hand = [card(CardType.Dodge, "diamond", 3)];
  const action = skillAction(game, caoxing.id, "曹性/流矢");
  assert.ok(action);
  const logs = await game.playAction(caoxing.id, action, target.id);
  assert.equal(target.hp, 4, logs.join("\n"));
  assert.equal(target.handLimitDeltaExtra ?? 0, 0, "未造成伤害不应减手牌上限");
});

// ───────────────────────────── #25 丁奉「奋迅」「短兵」 ─────────────────────────────

void test("#25 奋迅：目标被第三方杀死，丁奉回合结束仍须弃一张牌", async () => {
  const { game, players } = await setup(["丁奉", undefined, undefined, undefined]);
  const [dingfeng, target] = players as [Player, Player];
  dingfeng.hand = [card(CardType.Wine, "club", 3)];
  const action = skillAction(game, dingfeng.id, "丁奉/奋迅");
  assert.ok(action, "奋迅应可发动");
  await game.playAction(dingfeng.id, action, target.id);
  // 目标被他人杀死（不是丁奉造成的伤害）。
  target.hp = 0;
  target.alive = false;
  const logs = await emit(game, "end_phase_start", { actor: dingfeng });
  assert.equal(dingfeng.hand.length, 0, `应弃置一张牌：\n${logs.join("\n")}`);
  assert.ok(logs.some((line) => line.includes(`未对 ${target.name} 造成过伤害，弃置一张牌`)), logs.join("\n"));
  const labels = (game.getSnapshot().players.find((p) => p.id === dingfeng.id)?.statuses ?? []).map((s) => s.label);
  assert.ok(!labels.some((label) => label.startsWith("奋迅")), "结算后应清除公开状态");
});

void test("#25 奋迅：手牌为空但木牛流马里有牌时，从木牛里弃一张", async () => {
  const { game, players } = await setup(["丁奉", undefined, undefined, undefined]);
  const [dingfeng, target] = players as [Player, Player];
  dingfeng.hand = [];
  dingfeng.treasure = CardType.WoodenOx;
  dingfeng.treasureCards = [card(CardType.Wine, "club", 3)];
  const action = skillAction(game, dingfeng.id, "丁奉/奋迅");
  assert.ok(action, "奋迅应可发动");
  await game.playAction(dingfeng.id, action, target.id);
  const logs = await emit(game, "end_phase_start", { actor: dingfeng });
  assert.equal(dingfeng.treasureCards.length, 0, `应弃置木牛流马里的牌：\n${logs.join("\n")}`);
  assert.ok(logs.some((line) => line.includes("弃置一张牌")), logs.join("\n"));
});

void test("#25 奋迅：造成过伤害则不弃牌，下一次结算不残留记录", async () => {
  const { game, players } = await setup(["丁奉", undefined, undefined, undefined]);
  const [dingfeng, target] = players as [Player, Player];
  dingfeng.hand = [card(CardType.Wine, "club", 3)];
  const action = skillAction(game, dingfeng.id, "丁奉/奋迅");
  assert.ok(action);
  await game.playAction(dingfeng.id, action, target.id);
  await emit(game, "after_damage", { source: dingfeng, target, damage: 1 });
  await emit(game, "end_phase_start", { actor: dingfeng });
  assert.equal(dingfeng.hand.length, 1, "造成过伤害不应弃牌");
  const again = await emit(game, "end_phase_start", { actor: dingfeng });
  assert.equal(dingfeng.hand.length, 1, again.join("\n"));
});

void test("#25 短兵：追加候选排除 payload.targets 里已有的目标，不重复追加", async () => {
  const { game, players } = await setup(["丁奉", undefined, undefined, undefined]);
  const [dingfeng, primary, , other] = players as [Player, Player, Player, Player];
  // 4 人环：甲与乙、丁距离均为 1。本次杀主目标乙，已有追加目标丁 → 不应再把丁加进去。
  const payload = { source: dingfeng, target: primary, targets: [other] as Player[] };
  await emit(game, "slash_additional_targets", payload);
  assert.deepEqual(
    payload.targets.map((p) => p.id),
    [other.id],
    "已在目标列表里的角色不应被重复追加",
  );
});

void test("#25 引擎：同一张杀的其他主目标（方天画戟）被钩子追加时剔除，不重复结算", async () => {
  const { game, players } = await setup(["丁奉", undefined, undefined, undefined]);
  const [dingfeng, primary, , sibling] = players as [Player, Player, Player, Player];
  const slash = card(CardType.Slash, "spade", 7);
  // 丁是同一张杀的另一名主目标（钩子看不见）；短兵会把它当作候选，自动应答选中它。
  const resolveSlash = (game as unknown as {
    resolveSlash(a: Player, t: Player, s: boolean, k: string, c: Card, sib: string[]): Promise<string[]>;
  }).resolveSlash.bind(game);
  const logs = await resolveSlash(dingfeng, primary, false, "normal", slash, [primary.id, sibling.id]);
  assert.equal(sibling.hp, 4, `其他主目标不应因追加而被额外结算：\n${logs.join("\n")}`);
  assert.ok(!logs.some((line) => line.includes(`追加目标 ${sibling.name}`) && line.startsWith(`${dingfeng.name} 的杀`)), logs.join("\n"));
  assert.equal(primary.hp, 3, "主目标照常受到伤害");
});

// ───────────────────────────── #26 界伊籍「机捷」 ─────────────────────────────

void test("#26 机捷：选人非 card 应答时牌放回牌堆底、不进手牌，且本回合不能再次发动", async () => {
  const { game, runtime, players } = await setup(["界伊籍", undefined]);
  const [yiji] = players as [Player, Player];
  const bottomCard = card(CardType.Peach, "heart", 6);
  runtime.deck = [card(CardType.Wine, "club", 2), bottomCard];
  game.setDecisionHandler(yiji.id, () => ({ choice: "pass" }));
  const action = skillAction(game, yiji.id, "界伊籍/机捷");
  assert.ok(action, "机捷应可发动");
  const logs = await game.playAction(yiji.id, action);
  assert.equal(yiji.hand.length, 0, `选人失败时牌不应留在手牌：\n${logs.join("\n")}`);
  assert.equal(runtime.deck[runtime.deck.length - 1]?.id, bottomCard.id, "牌应放回牌堆底");
  assert.equal(runtime.deck.length, 2);
  assert.ok(logs.some((line) => line.includes("牌放回牌堆底")), logs.join("\n"));
  assert.equal(skillAction(game, yiji.id, "界伊籍/机捷"), undefined, "本回合不应再次发动");
});

void test("#26 机捷：接收者在等待期间失效时牌放回牌堆底", async () => {
  const { game, runtime, players } = await setup(["界伊籍", undefined]);
  const [yiji, other] = players as [Player, Player];
  const bottomCard = card(CardType.Peach, "heart", 6);
  runtime.deck = [card(CardType.Wine, "club", 2), bottomCard];
  game.setDecisionHandler(yiji.id, () => {
    other.alive = false; // 等待选人期间目标失效
    return { choice: "card", sourceId: other.id };
  });
  const action = skillAction(game, yiji.id, "界伊籍/机捷");
  assert.ok(action);
  const logs = await game.playAction(yiji.id, action);
  assert.equal(yiji.hand.length, 0, logs.join("\n"));
  assert.equal(other.hand.length, 0);
  assert.equal(runtime.deck[runtime.deck.length - 1]?.id, bottomCard.id);
  assert.equal(skillAction(game, yiji.id, "界伊籍/机捷"), undefined);
});

void test("#26 机捷：正常交给其他角色", async () => {
  const { game, runtime, players } = await setup(["界伊籍", undefined]);
  const [yiji, other] = players as [Player, Player];
  const bottomCard = card(CardType.Peach, "heart", 6);
  runtime.deck = [card(CardType.Wine, "club", 2), bottomCard];
  game.setDecisionHandler(yiji.id, (request) =>
    request.kind === "optional-effect" ? { choice: "effect", enabled: false } : { choice: "card", sourceId: other.id },
  );
  const action = skillAction(game, yiji.id, "界伊籍/机捷");
  assert.ok(action);
  await game.playAction(yiji.id, action);
  assert.deepEqual(other.hand.map((c) => c.id), [bottomCard.id]);
  assert.equal(yiji.hand.length, 0);
  assert.equal(runtime.deck.length, 1);
});

// ───────────────────────────── #27 张星彩「甚贤」 ─────────────────────────────

void test("#27 甚贤：同一回合内多名角色因弃置失去基本牌，只能发动一次", async () => {
  const { game, runtime, players } = await setup([undefined, "张星彩", undefined, undefined]);
  const [turnOwner, xingcai, b, c] = players as [Player, Player, Player, Player];
  runtime.currentPlayerIndex = 0;
  game.setDecisionHandler(xingcai.id, () => ({ choice: "effect", enabled: true }));
  await emit(game, "turn_start", { actor: turnOwner });
  const first = await emit(game, "card_discarded", { actor: b, card: card(CardType.Slash), reason: "弃置" });
  const second = await emit(game, "card_discarded", { actor: c, card: card(CardType.Dodge), reason: "弃置" });
  assert.equal(xingcai.hand.length, 1, `同一回合只应摸一张：\n${[...first, ...second].join("\n")}`);
  // 下一名其他角色的回合重新可用。
  runtime.currentPlayerIndex = 2;
  await emit(game, "turn_start", { actor: b });
  await emit(game, "card_discarded", { actor: c, card: card(CardType.Peach), reason: "弃置" });
  assert.equal(xingcai.hand.length, 2, "新的其他角色回合应可再次发动");
});

void test("#27 甚贤：持有者自己的回合内不触发", async () => {
  const { game, runtime, players } = await setup([undefined, "张星彩", undefined, undefined]);
  const [, xingcai, b] = players as [Player, Player, Player];
  runtime.currentPlayerIndex = 1;
  game.setDecisionHandler(xingcai.id, () => ({ choice: "effect", enabled: true }));
  await emit(game, "turn_start", { actor: xingcai });
  const logs = await emit(game, "card_discarded", { actor: b, card: card(CardType.Slash), reason: "弃置" });
  assert.equal(xingcai.hand.length, 0, logs.join("\n"));
});

void test("#27 甚贤：询问后拒绝不消耗限次", async () => {
  const { game, runtime, players } = await setup([undefined, "张星彩", undefined, undefined]);
  const [turnOwner, xingcai, b, c] = players as [Player, Player, Player, Player];
  runtime.currentPlayerIndex = 0;
  let answer = false;
  game.setDecisionHandler(xingcai.id, () => ({ choice: "effect", enabled: answer }));
  await emit(game, "turn_start", { actor: turnOwner });
  await emit(game, "card_discarded", { actor: b, card: card(CardType.Slash), reason: "弃置" });
  assert.equal(xingcai.hand.length, 0);
  answer = true;
  await emit(game, "card_discarded", { actor: c, card: card(CardType.Slash), reason: "弃置" });
  assert.equal(xingcai.hand.length, 1);
});

// ───────────────────────────── #28 诸葛恪「黩武」「傲才」 ─────────────────────────────

const setupDuwu = async (targetHp: number, targetSkills: string[] = []) => {
  const ctx = await setup(["诸葛恪", undefined]);
  const [zhugeke, target] = ctx.players as [Player, Player];
  zhugeke.hand = Array.from({ length: targetHp }, () => card(CardType.Wine, "club", 3));
  target.hp = targetHp;
  target.skills = targetSkills;
  target.hand = [card(CardType.Peach, "heart", 3)];
  return { ...ctx, zhugeke, target };
};

void test("#28 黩武：目标 1 血被打进濒死并被桃救回 → 反噬（已有行为保持）", async () => {
  const { game, zhugeke, target } = await setupDuwu(1);
  const action = skillAction(game, zhugeke.id, "诸葛恪/黩武");
  assert.ok(action, "黩武应可发动");
  const logs = await game.playAction(zhugeke.id, action, target.id);
  assert.equal(target.hp, 1, logs.join("\n"));
  assert.equal(zhugeke.hp, 3, `应失去 1 点体力：\n${logs.join("\n")}`);
  assert.equal(skillAction(game, zhugeke.id, "诸葛恪/黩武"), undefined, "本回合黩武应失效");
});

void test("#28 黩武：目标 1 血但伤害被防止（大雾类）→ 未进濒死，不反噬", async () => {
  const shield = registerDamageModifier("防伤", -1);
  const { game, zhugeke, target } = await setupDuwu(1, [shield]);
  const action = skillAction(game, zhugeke.id, "诸葛恪/黩武");
  assert.ok(action);
  const logs = await game.playAction(zhugeke.id, action, target.id);
  assert.equal(target.hp, 1, logs.join("\n"));
  assert.equal(zhugeke.hp, 4, `伤害被防止不应反噬：\n${logs.join("\n")}`);
  assert.ok(!logs.some((line) => line.includes("进入濒死后被救回")), logs.join("\n"));
});

void test("#28 黩武：目标 2 血被增伤打进濒死并被救回 → 反噬", async () => {
  const boost = registerDamageModifier("增伤", 1);
  const { game, zhugeke, target } = await setupDuwu(2, [boost]);
  const action = skillAction(game, zhugeke.id, "诸葛恪/黩武");
  assert.ok(action);
  const logs = await game.playAction(zhugeke.id, action, target.id);
  assert.ok(target.alive && target.hp > 0, logs.join("\n"));
  assert.equal(zhugeke.hp, 3, `应反噬：\n${logs.join("\n")}`);
});

void test("#28 黩武：联机推迟濒死结算时，救回发生在技能返回之后也能反噬", async () => {
  const { game, zhugeke, target } = await setupDuwu(1);
  game.setDeferDyingResolution(true);
  const action = skillAction(game, zhugeke.id, "诸葛恪/黩武");
  assert.ok(action);
  const logs = await game.playAction(zhugeke.id, action, target.id);
  assert.equal(target.hp, 0, "濒死尚未结算");
  assert.equal(zhugeke.hp, 4, logs.join("\n"));
  const later = await game.resolvePendingDeaths();
  assert.equal(target.hp, 1, later.join("\n"));
  assert.equal(zhugeke.hp, 3, `救回后应反噬：\n${later.join("\n")}`);
  assert.ok(later.some((line) => line.includes("进入濒死后被救回")), later.join("\n"));
});

void test("#28 黩武：目标阵亡不反噬", async () => {
  const { game, zhugeke, target } = await setupDuwu(1);
  target.hand = [];
  const action = skillAction(game, zhugeke.id, "诸葛恪/黩武");
  assert.ok(action);
  const logs = await game.playAction(zhugeke.id, action, target.id);
  assert.equal(target.alive, false, logs.join("\n"));
  assert.equal(zhugeke.hp, 4);
});

const requestResponse = (game: SanGuoGame, player: Player, kind: "dodge" | "slash", logs: string[]): Promise<boolean> =>
  (game as unknown as {
    requestCardResponse(p: Player, k: string, t: { cardName: string; actorId: string }, l: string[]): Promise<boolean>;
  }).requestCardResponse(player, kind, { cardName: "南蛮入侵", actorId: "p0" }, logs);

void test("#28 傲才：玩家放弃时不写日志、不点名牌堆顶；实际打出时只点名打出的那张", async () => {
  const { game, runtime, players } = await setup([undefined, "诸葛恪"]);
  const [, zhugeke] = players as [Player, Player];
  runtime.currentPlayerIndex = 0; // 诸葛恪回合外
  const topSlash = card(CardType.Slash, "spade", 8);
  const topDodge = card(CardType.Dodge, "diamond", 2);
  runtime.deck = [topDodge, topSlash, card(CardType.FireSlash, "heart", 4), card(CardType.Wine), card(CardType.Wine)];
  let offeredSources: string[] = [];
  let pick: "pass" | "deck" = "pass";
  game.setDecisionHandler(zhugeke.id, (request) => {
    if (request.kind !== "respond") return { choice: "pass" };
    offeredSources = request.sources.map((source) => source.sourceId);
    if (pick === "pass") return { choice: "pass" };
    return { choice: "card", sourceId: `deck:${topSlash.id}` };
  });

  const passLogs: string[] = [];
  const passed = await requestResponse(game, zhugeke, "slash", passLogs);
  assert.equal(passed, false);
  assert.ok(offeredSources.includes(`deck:${topSlash.id}`), "傲才应提供牌堆顶的杀作为来源");
  assert.ok(!passLogs.some((line) => line.includes("傲才")), `放弃时不应写傲才日志：\n${passLogs.join("\n")}`);

  pick = "deck";
  const usedLogs: string[] = [];
  const used = await requestResponse(game, zhugeke, "slash", usedLogs);
  assert.equal(used, true, usedLogs.join("\n"));
  const aocai = usedLogs.filter((line) => line.includes("傲才"));
  assert.equal(aocai.length, 1, usedLogs.join("\n"));
  assert.ok(aocai[0]!.includes("打出了牌堆顶的【杀】"), aocai[0]);
  assert.ok(!aocai[0]!.includes("火杀"), "不应点名未使用的牌堆顶牌");
  assert.ok(!runtime.deck.some((c) => c.id === topSlash.id), "打出的牌应从牌堆取走");
});

void test("#37 黩武：另一房间的 turn_start 不抹掉本局待反噬记录", async () => {
  // A 房间：联机推迟濒死结算，目标进入濒死后登记 pendingRescue 等求桃。
  const roomA = await setupDuwu(1);
  roomA.game.setDeferDyingResolution(true);
  const action = skillAction(roomA.game, roomA.zhugeke.id, "诸葛恪/黩武");
  assert.ok(action);
  await roomA.game.playAction(roomA.zhugeke.id, action, roomA.target.id);
  assert.equal(roomA.target.hp, 0, "A 房间目标濒死尚未结算");
  assert.equal(roomA.zhugeke.hp, 4);
  // B 房间（同进程另一局）任意角色回合开始：不应清掉 A 的待反噬记录。
  const roomB = await setup(["诸葛恪", undefined]);
  await emit(roomB.game, "turn_start", { actor: roomB.players[0] });
  // A 目标被救回 → 反噬照常发生。
  const later = await roomA.game.resolvePendingDeaths();
  assert.equal(roomA.target.hp, 1, later.join("\n"));
  assert.equal(roomA.zhugeke.hp, 3, `B 房间 turn_start 后 A 仍应反噬：\n${later.join("\n")}`);
  assert.ok(later.some((line) => line.includes("进入濒死后被救回")), later.join("\n"));
});
