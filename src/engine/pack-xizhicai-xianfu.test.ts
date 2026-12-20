import assert from "node:assert/strict";
import { test } from "node:test";
import type { SkillModule } from "./skill-module.js";

/**
 * issue #30：戏志才「先辅」防重入按持有者作用域（不再是进程级全局开关）+ 濒死期间待转移累加。
 *
 * 直接加载 `generals/戏志才/先辅.skill.ts`，用最小 ctx 桩驱动钩子：
 * 桩的 applyDamage 可以挂起（模拟伤害结算中的濒死求桃交互等待），从而复现
 * "房间 1 的转移还在 await 时，房间 2 的跟随被全局开关吞掉"。
 */

const SKILL = "戏志才/先辅";

type FakePlayer = { id: string; name: string; hp: number; maxHp: number; alive: boolean; skills: string[] };

type Hooks = Required<NonNullable<SkillModule["onTrigger"]>>;

const loadSkill = async (): Promise<Hooks> => {
  const url = new URL("../../generals/戏志才/先辅.skill.ts", import.meta.url);
  const mod = (await import(url.href)) as { default: SkillModule };
  return mod.default.onTrigger as Hooks;
};

const player = (id: string, hp = 3, skills: string[] = []): FakePlayer => ({
  id,
  name: id,
  hp,
  maxHp: 4,
  alive: true,
  skills,
});

type Room = {
  ctx: Record<string, unknown>;
  damageTaken: Map<string, number>;
  healed: Map<string, number>;
  /** 置入后，下一次 applyDamage 会挂起直到 release()。 */
  gate: { promise: Promise<void> | null; release: () => void };
};

const makeRoom = (players: FakePlayer[], hooks: Hooks, opts: { chainDamage?: boolean } = {}): Room => {
  const damageTaken = new Map<string, number>();
  const healed = new Map<string, number>();
  const gate: Room["gate"] = { promise: null, release: () => {} };
  let nextId = 1;
  const ctx: Record<string, unknown> = {
    players,
    hasSkill: (p: FakePlayer, skill: string) => p.skills.includes(skill),
    nextInteractionId: () => nextId++,
    setPublicStatus: () => {},
    resolveDeaths: () => Promise.resolve([]),
    resolveWinner: () => [],
    advanceIfCurrentPlayerDead: () => Promise.resolve(),
    applyDamage: async (_source: unknown, target: FakePlayer, amount: number, _reason: string, logs: string[]) => {
      if (gate.promise) {
        const waiting = gate.promise;
        gate.promise = null;
        await waiting;
      }
      target.hp -= amount;
      damageTaken.set(target.id, (damageTaken.get(target.id) ?? 0) + amount);
      if (opts.chainDamage) {
        // 与引擎一致：伤害结算后发 after_damage（全局钩子）。
        await hooks.after_damage(ctx as never, { target: target as never, damage: amount }, logs);
      }
    },
    healPlayer: async (target: FakePlayer, amount: number, _source: unknown, _reason: string, logs: string[]) => {
      target.hp += amount;
      healed.set(target.id, (healed.get(target.id) ?? 0) + amount);
      await hooks.heal(ctx as never, { actor: target as never, amount }, logs);
      return amount;
    },
  };
  return { ctx, damageTaken, healed, gate };
};

const choose = async (room: Room, hooks: Hooks, holder: FakePlayer, target: FakePlayer): Promise<void> => {
  room.ctx.decide = () => Promise.resolve({ choice: "card", sourceId: target.id });
  await hooks.game_start(room.ctx as never, { actor: holder as never }, []);
};

const closeGate = (room: Room): void => {
  let release: () => void = () => {};
  room.gate.promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  room.gate.release = release;
};

void test("先辅：一个房间的转移挂起时，另一房间的跟随不被吞掉", async () => {
  const hooks = await loadSkill();
  const h1 = player("h1", 3, [SKILL]);
  const t1 = player("t1");
  const h2 = player("h2", 3, [SKILL]);
  const t2 = player("t2");
  const room1 = makeRoom([h1, t1], hooks);
  const room2 = makeRoom([h2, t2], hooks);
  await choose(room1, hooks, h1, t1);
  await choose(room2, hooks, h2, t2);

  closeGate(room1);
  const pending1 = hooks.after_damage(room1.ctx as never, { target: t1 as never, damage: 1 }, []);
  // 房间 1 的转移正挂在 applyDamage 里；此时房间 2 的辅佐对象受伤。
  await hooks.after_damage(room2.ctx as never, { target: t2 as never, damage: 1 }, []);
  assert.equal(room2.damageTaken.get("h2"), 1, "房间 2 的先辅跟随不应被房间 1 的转移吞掉");
  room1.gate.release();
  await pending1;
  assert.equal(room1.damageTaken.get("h1"), 1);
});

void test("先辅：一个房间的转移挂起时，另一房间的回血跟随照常", async () => {
  const hooks = await loadSkill();
  const h1 = player("h1", 3, [SKILL]);
  const t1 = player("t1");
  const h2 = player("h2", 2, [SKILL]);
  const t2 = player("t2", 2);
  const room1 = makeRoom([h1, t1], hooks);
  const room2 = makeRoom([h2, t2], hooks);
  await choose(room1, hooks, h1, t1);
  await choose(room2, hooks, h2, t2);

  closeGate(room1);
  const pending1 = hooks.after_damage(room1.ctx as never, { target: t1 as never, damage: 1 }, []);
  await hooks.heal(room2.ctx as never, { actor: t2 as never, amount: 1 }, []);
  assert.equal(room2.healed.get("h2"), 1);
  room1.gate.release();
  await pending1;
});

void test("先辅：辅佐对象濒死期间二次受伤，救回后转移总量", async () => {
  const hooks = await loadSkill();
  const holder = player("h", 4, [SKILL]);
  const target = player("t", 0);
  const room = makeRoom([holder, target], hooks);
  await choose(room, hooks, holder, target);

  target.hp = -1;
  await hooks.after_damage(room.ctx as never, { target: target as never, damage: 1 }, []);
  target.hp = -3;
  await hooks.after_damage(room.ctx as never, { target: target as never, damage: 2 }, []);
  assert.equal(room.damageTaken.get("h"), undefined, "濒死期间不立即转移");

  // 被桃救回到 1 体力。
  target.hp = 1;
  await hooks.heal(room.ctx as never, { actor: target as never, amount: 4 }, []);
  assert.equal(room.damageTaken.get("h"), 3, "两笔待转移伤害应累加为 3");
});

void test("先辅：两名戏志才互为辅佐对象时连锁每人至多一层且终止", async () => {
  const hooks = await loadSkill();
  const a = player("a", 4, [SKILL]);
  const b = player("b", 4, [SKILL]);
  const room = makeRoom([a, b], hooks, { chainDamage: true });
  await choose(room, hooks, a, b);
  await choose(room, hooks, b, a);

  // b 受到 1 点外部伤害 → a 跟随（a 受 1）→ b 跟随 a（b 受 1）→ 回到 a 时 a 仍在转移中，跳过。
  b.hp -= 1;
  await hooks.after_damage(room.ctx as never, { target: b as never, damage: 1 }, []);
  assert.equal(room.damageTaken.get("a"), 1);
  assert.equal(room.damageTaken.get("b"), 1, "同局另一名持有者的跟随不应被吞掉");
  assert.equal(a.hp, 3);
  assert.equal(b.hp, 2);
});
