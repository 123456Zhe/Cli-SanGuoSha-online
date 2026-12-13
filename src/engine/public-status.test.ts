import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Card, CardType } from "./cards.js";
import { loadGeneralPacks, resetGeneralPacks } from "./general-pack.js";
import { Player, SanGuoGame, TurnPhase } from "./game.js";
import { resetPackSkills } from "./skill-module.js";

/**
 * 公开状态通道回归测试：快照 `statuses` / `handLimit` / `usedSkills*` / `round`、
 * `setPublicStatus` 登记与清除、引擎派生状态（酒/禁杀/杀加成/手牌上限修正）、
 * 真实 loader 加载群杜预后武库标记登记、建局清空防 playerId 复用串局。
 */

type Runtime = {
  currentPlayerIndex: number;
  players: Player[];
  phase: TurnPhase;
  wineBuffPlayerIds: Set<string>;
  slashBannedThisTurn: Set<string>;
  slashBonusThisTurn: Map<string, unknown[]>;
  skillUsedThisTurn: Map<string, Set<string>>;
  skillUsedThisRound: Map<string, Set<string>>;
};

const setup = async (): Promise<{ game: SanGuoGame; runtime: Runtime; players: Player[] }> => {
  const game = new SanGuoGame(() => 0);
  await game.initNetworkGame(
    [
      { id: "p0", name: "甲" },
      { id: "p1", name: "乙" },
    ],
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
  return { game, runtime, players: runtime.players };
};

const labelsOf = (game: SanGuoGame, playerId: string): string[] =>
  (game.getSnapshot().players.find((player) => player.id === playerId)?.statuses ?? []).map(
    (status) => status.label,
  );

beforeEach(() => {
  resetGeneralPacks();
});

afterEach(() => {
  resetGeneralPacks();
  resetPackSkills();
});

void test("快照含 round/statuses/handLimit/usedSkills 字段", async () => {
  const { game, runtime, players } = await setup();
  const snapshot = game.getSnapshot();
  assert.equal(snapshot.round, 1);
  for (const player of snapshot.players) {
    assert.deepEqual(player.statuses, []);
    assert.equal(player.handLimit, player.hp);
    assert.deepEqual(player.usedSkillsThisTurn, []);
    assert.deepEqual(player.usedSkillsThisRound, []);
  }
  runtime.skillUsedThisTurn.set(players[0]!.id, new Set(["测试/限一次"]));
  runtime.skillUsedThisRound.set(players[0]!.id, new Set(["测试/每轮一次"]));
  const after = game.getSnapshot().players[0]!;
  assert.deepEqual(after.usedSkillsThisTurn, ["测试/限一次"]);
  assert.deepEqual(after.usedSkillsThisRound, ["测试/每轮一次"]);
});

void test("setPublicStatus 登记/覆盖/清除", async () => {
  const { game, players } = await setup();
  game.setPublicStatus(players[0]!, "测试/标记", "标记×1");
  assert.deepEqual(labelsOf(game, players[0]!.id), ["标记×1"]);
  game.setPublicStatus(players[0]!, "测试/标记", "标记×2");
  assert.deepEqual(labelsOf(game, players[0]!.id), ["标记×2"]);
  game.setPublicStatus(players[0]!, "测试/标记", null);
  assert.deepEqual(labelsOf(game, players[0]!.id), []);
  // 清除不存在的 key 不抛错。
  game.setPublicStatus(players[0]!, "测试/不存在", null);
});

void test("建局清空公开状态（playerId 复用不串局）", async () => {
  const { game, players } = await setup();
  game.setPublicStatus(players[0]!, "测试/标记", "标记×3");
  assert.deepEqual(labelsOf(game, "p0"), ["标记×3"]);
  await game.initNetworkGame(
    [
      { id: "p0", name: "甲" },
      { id: "p1", name: "乙" },
    ],
    4,
    false,
  );
  assert.deepEqual(labelsOf(game, "p0"), []);
});

void test("引擎派生状态：酒/禁杀/杀加成/手牌上限修正", async () => {
  const { game, runtime, players } = await setup();
  const me = players[0]!;
  runtime.wineBuffPlayerIds.add(me.id);
  runtime.slashBannedThisTurn.add(me.id);
  runtime.slashBonusThisTurn.set(me.id, [
    { extraUses: 1, ignoreDistance: true, extraTargets: 1 },
    { unrespondableIf: () => true },
  ]);
  me.handLimitDeltaExtra = -1;
  const labels = labelsOf(game, me.id);
  assert.ok(labels.includes("酒·杀伤害+1"), labels.join("/"));
  assert.ok(labels.includes("本回合禁杀"), labels.join("/"));
  assert.ok(labels.includes("杀次数+1"), labels.join("/"));
  assert.ok(labels.includes("杀无距离"), labels.join("/"));
  assert.ok(labels.includes("杀不可闪（条件）"), labels.join("/"));
  assert.ok(labels.includes("杀额外目标+1"), labels.join("/"));
  assert.ok(labels.includes("手牌上限-1"), labels.join("/"));
  // handLimit 数值同步反映修正。
  assert.equal(game.getSnapshot().players[0]!.handLimit, me.hp - 1);
});

void test("登记状态同 key 覆盖引擎派生（流矢口径）", async () => {
  const { game, players } = await setup();
  const me = players[0]!;
  me.handLimitDeltaExtra = -2;
  game.setPublicStatus(me, "engine:hand-limit-delta", "流矢·手牌上限-2");
  const labels = labelsOf(game, me.id);
  assert.deepEqual(labels, ["流矢·手牌上限-2"]);
});

void test("真实 loader：群杜预使用装备后武库标记登记进快照", async () => {
  const report = await loadGeneralPacks({ dir: "generals", pool: "all" });
  assert.ok(report.loaded.includes("群杜预"), report.errors.map((e) => e.message).join(";"));
  const game = new SanGuoGame(() => 0);
  await game.initNetworkGame(
    [
      { id: "p0", name: "甲", general: "群杜预" },
      { id: "p1", name: "乙" },
    ],
    4,
    false,
  );
  const runtime = game as unknown as Runtime;
  const holder = runtime.players[0]!;
  assert.ok(holder.skills.includes("群杜预/武库"));
  const weapon: Card = {
    id: "test-weapon",
    type: CardType.GreenDragonBlade,
    color: "black",
    suit: "spade",
    rank: 5,
  };
  holder.hand = [weapon];
  runtime.currentPlayerIndex = 0;
  runtime.phase = TurnPhase.Play;
  const action = game
    .getPlayableActions(holder.id)
    .find((item) => item.type === "play" && item.cardIndex === 0);
  assert.ok(action, "应有装备牌可玩动作");
  await game.playAction(holder.id, action);
  assert.ok(labelsOf(game, holder.id).includes("武库×1"), labelsOf(game, holder.id).join("/"));
});
