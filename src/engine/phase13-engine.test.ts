import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Card, CardType } from "./cards.js";
import { resetGeneralPacks } from "./general-pack.js";
import { Player, SanGuoGame } from "./game.js";
import { registerPackSkill } from "./skill-module.js";

/**
 * Phase 13：`draw_phase_end` 触发点（摸牌阶段结束）与 `before_damage`/
 * `after_damage` payload 的 `damageKind`（伤害属性）的回归测试，
 * 为神诸葛亮七星换星、狂风火焰增伤、大雾防非雷电伤害提供接口。
 */

type Runtime = {
  currentPlayerIndex: number;
  players: Player[];
  applyDamage: (
    source: Player | null,
    target: Player,
    amount: number,
    reason: string,
    logs: string[],
    damageCard?: Card,
    damageKind?: "fire" | "thunder" | null,
  ) => Promise<void>;
};

const makeCard = (id: string, type: CardType): Card => ({
  id,
  type,
  color: "red",
  suit: "heart",
  rank: 7,
});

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
    player.hand = [];
    player.hp = player.maxHp;
  }
  runtime.currentPlayerIndex = 0;
  return { game, runtime, players: runtime.players };
};

beforeEach(() => {
  resetGeneralPacks();
});

afterEach(() => {
  resetGeneralPacks();
});

void test("Phase 13 draw_phase_end：摸牌结算后、出牌阶段前发出", async () => {
  const seen: string[] = [];
  const id = "测试/摸牌结束监听";
  registerPackSkill({
    id,
    displayName: "摸牌结束监听",
    kind: "triggered",
    description: "测试技能",
    generalName: "测试",
    triggers: ["draw_phase_end"],
    onTrigger: {
      draw_phase_end: (_ctx, payload) => {
        seen.push(`${payload.actor?.name}:${payload.actor?.hand.length}`);
      },
    },
  });
  const { game, players } = await setup();
  const [first] = players;
  assert.ok(first);
  first.skills = [id];
  await game.startTurn();
  // 摸牌 2 张后才发出（手牌已是 2），且只发一次。
  assert.deepEqual(seen, [`${first.name}:2`]);
});

void test("Phase 13 damageKind：before_damage 区分火焰/雷电/普通伤害", async () => {
  const kinds: unknown[] = [];
  const id = "测试/伤害属性监听";
  registerPackSkill({
    id,
    displayName: "伤害属性监听",
    kind: "triggered",
    description: "测试技能",
    generalName: "测试",
    triggers: ["before_damage"],
    globalHook: true,
    onTrigger: {
      before_damage: (_ctx, payload) => {
        kinds.push(payload.damageKind);
      },
    },
  });
  const { runtime, players } = await setup();
  const [attacker, target] = players;
  assert.ok(attacker && target);
  target.maxHp = 10;
  target.hp = 10;
  const logs: string[] = [];
  // 火杀牌面推导为 fire；闪电推导为 thunder；普通杀为 null；显式 kind 优先。
  await runtime.applyDamage(attacker, target, 1, "杀", logs, makeCard("c1", CardType.FireSlash));
  await runtime.applyDamage(null, target, 1, "闪电", logs, makeCard("c2", CardType.Lightning));
  await runtime.applyDamage(attacker, target, 1, "杀", logs, makeCard("c3", CardType.Slash));
  await runtime.applyDamage(attacker, target, 1, "铁索连环", logs, makeCard("c4", CardType.Slash), "fire");
  assert.deepEqual(kinds, ["fire", "thunder", null, "fire"]);
});
