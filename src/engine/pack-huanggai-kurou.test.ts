import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Card, CardType } from "./cards.js";
import { loadGeneralPacks, resetGeneralPacks } from "./general-pack.js";
import { Player, SanGuoGame, TurnPhase } from "./game.js";
import { InteractionRequest } from "./interaction.js";
import { resetPackSkills } from "./skill-module.js";

/**
 * issue #32：界黄盖「苦肉」弃置一张牌（含装备区）+ 放弃路径。
 * 走真实 loader（`generals/` 目录）与真实引擎，验证 `requestDiscardAnyCard` 的装备结算。
 */

type Runtime = {
  currentPlayerIndex: number;
  players: Player[];
  phase: TurnPhase;
  discardPile: Card[];
};

const SKILL = "界黄盖/苦肉";

const card = (id: string, type: CardType): Card => ({ id, type, color: "red", suit: "heart", rank: 7 });

const setup = async (): Promise<{ game: SanGuoGame; runtime: Runtime; holder: Player }> => {
  const report = await loadGeneralPacks({ dir: "generals", pool: "all" });
  assert.ok(report.loaded.includes("界黄盖"), report.errors.map((e) => e.message).join(";"));
  const game = new SanGuoGame(() => 0);
  await game.initNetworkGame(
    [
      { id: "p0", name: "甲", general: "界黄盖" },
      { id: "p1", name: "乙" },
    ],
    4,
    false,
  );
  const runtime = game as unknown as Runtime;
  const holder = runtime.players[0]!;
  assert.ok(holder.skills.includes(SKILL));
  for (const player of runtime.players) {
    player.hand = [];
    player.weapon = null;
    player.armor = null;
    player.defenseHorse = null;
    player.attackHorse = null;
    player.treasure = null;
    player.treasureCards = [];
    player.delayedTricks = [];
  }
  runtime.currentPlayerIndex = 0;
  runtime.phase = TurnPhase.Play;
  return { game, runtime, holder };
};

const kurouAction = (game: SanGuoGame, holder: Player) =>
  game.getPlayableActions(holder.id).find((action) => action.type === "skill" && action.skill === SKILL);

beforeEach(() => {
  resetGeneralPacks();
});

afterEach(() => {
  resetGeneralPacks();
  resetPackSkills();
});

void test("苦肉：手牌为空但装备区有牌时可发动", async () => {
  const { game, holder } = await setup();
  assert.equal(kurouAction(game, holder), undefined, "无任何牌时不可发动");
  holder.weapon = CardType.QinggangSword;
  assert.ok(kurouAction(game, holder), "手空 + 有装备应可发动");
});

void test("苦肉：弃白银狮子先回血再失血，并触发诈降", async () => {
  const { game, runtime, holder } = await setup();
  holder.armor = CardType.SilverLion;
  holder.hp = 2;
  holder.maxHp = 4;
  const requests: InteractionRequest[] = [];
  game.setDecisionHandler(holder.id, (request) => {
    requests.push(request);
    if (request.kind === "choose-discard") {
      return { choice: "card", sourceId: "equip:armor" };
    }
    return null;
  });
  const action = kurouAction(game, holder);
  assert.ok(action);
  const logs = await game.playAction(holder.id, action);
  const discardRequest = requests.find((request) => request.kind === "choose-discard");
  assert.ok(discardRequest && discardRequest.kind === "choose-discard");
  assert.equal(discardRequest.allowPass, true, "苦肉的弃牌请求应带放弃选项");
  assert.ok(
    discardRequest.sources.some((source) => source.sourceId === "equip:armor"),
    "来源应包含装备区",
  );
  assert.equal(holder.armor, null, "装备槽应清空");
  assert.ok(runtime.discardPile.some((item) => item.type === CardType.SilverLion), "白银狮子应入弃牌堆");
  // 2 → 3（白银狮子回复）→ 2（苦肉失去体力）。
  assert.equal(holder.hp, 2, logs.join(" / "));
  const joined = logs.join(" / ");
  assert.ok(joined.includes("失去白银狮子，回复 1 点体力"), joined);
  // 诈降：失去体力后摸 3 张。
  assert.equal(holder.hand.length, 3, joined);
  assert.equal(kurouAction(game, holder), undefined, "限一次");
});

void test("苦肉：弃武器后装备槽清空且触发失去装备钩子", async () => {
  const { game, runtime, holder } = await setup();
  holder.weapon = CardType.QinggangSword;
  holder.hp = 4;
  holder.maxHp = 4;
  game.setDecisionHandler(holder.id, (request) =>
    request.kind === "choose-discard" ? { choice: "card", sourceId: "equip:weapon" } : null,
  );
  const triggered: string[] = [];
  const hooks = (game as unknown as { skillHooks: Record<string, Array<(payload: { actor?: Player }) => Promise<void>>> })
    .skillHooks;
  assert.ok(hooks.equip_lost, "引擎应有 equip_lost 钩子表");
  hooks.equip_lost.push((payload) => {
    if (payload.actor) triggered.push(payload.actor.id);
    return Promise.resolve();
  });
  const action = kurouAction(game, holder);
  assert.ok(action);
  await game.playAction(holder.id, action);
  assert.equal(holder.weapon, null);
  assert.ok(runtime.discardPile.some((item) => item.type === CardType.QinggangSword));
  assert.equal(holder.hp, 3);
  assert.deepEqual(triggered, [holder.id], "弃装备应发 equip_lost");
});

void test("苦肉：放弃则不发动、不计次", async () => {
  const { game, holder } = await setup();
  holder.hand = [card("h1", CardType.Slash)];
  holder.hp = 3;
  game.setDecisionHandler(holder.id, (request) => (request.kind === "choose-discard" ? { choice: "pass" } : null));
  const action = kurouAction(game, holder);
  assert.ok(action);
  const logs = await game.playAction(holder.id, action);
  assert.ok(logs.some((line) => line.includes("放弃发动【苦肉】")), logs.join(" / "));
  assert.equal(holder.hp, 3);
  assert.equal(holder.hand.length, 1);
  assert.ok(kurouAction(game, holder), "放弃不计次，仍可再发动");
});

void test("苦肉：弃手牌照常入弃牌堆", async () => {
  const { game, runtime, holder } = await setup();
  holder.hand = [card("h1", CardType.Slash)];
  holder.hp = 3;
  game.setDecisionHandler(holder.id, (request) =>
    request.kind === "choose-discard" ? { choice: "card", sourceId: "hand:h1" } : null,
  );
  const action = kurouAction(game, holder);
  assert.ok(action);
  await game.playAction(holder.id, action);
  assert.ok(runtime.discardPile.some((item) => item.id === "h1"));
  assert.equal(holder.hp, 2);
  assert.equal(holder.hand.length, 3, "原手牌弃掉后诈降摸 3 张");
});

void test("苦肉：1 体力时弃白银狮子——先回血到 2 再失血，不会濒死", async () => {
  const { game, holder } = await setup();
  holder.armor = CardType.SilverLion;
  holder.hp = 1;
  holder.maxHp = 4;
  game.setDecisionHandler(holder.id, (request) =>
    request.kind === "choose-discard" ? { choice: "card", sourceId: "equip:armor" } : null,
  );
  const action = kurouAction(game, holder);
  assert.ok(action);
  const logs = await game.playAction(holder.id, action);
  assert.equal(holder.alive, true, logs.join(" / "));
  assert.equal(holder.hp, 1, logs.join(" / "));
});
