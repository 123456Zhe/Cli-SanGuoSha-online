import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Card, CardType } from "./cards.js";
import { loadGeneralPacks, resetGeneralPacks } from "./general-pack.js";
import { GameAction, Player, SanGuoGame, TurnPhase } from "./game.js";
import { resetPackSkills } from "./skill-module.js";

/**
 * 武将包缺陷回归（#24 曹性流矢 / #25 丁奉奋迅·短兵 / #26 界伊籍机捷 / #27 张星彩甚贤 / #28 诸葛恪黩武·傲才）。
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
