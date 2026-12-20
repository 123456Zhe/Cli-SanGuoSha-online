import assert from "node:assert/strict";
import { test } from "node:test";
import type { SkillModule } from "./skill-module.js";

/**
 * issue #31：界张飞「替身」零收益不询问、不耗限定技；「咆哮」+1 只在被抵消的那个回合内有效。
 * 直接加载 `generals/界张飞/*.skill.ts`，用最小 ctx 桩驱动钩子。
 */

type FakePlayer = { id: string; name: string; hp: number; maxHp: number; alive: boolean; skills: string[] };
type Hooks = Required<NonNullable<SkillModule["onTrigger"]>>;

const loadModule = async (file: string): Promise<SkillModule> => {
  const url = new URL(`../../generals/界张飞/${file}`, import.meta.url);
  return ((await import(url.href)) as { default: SkillModule }).default;
};

const player = (id: string, hp: number, skills: string[] = []): FakePlayer => ({
  id,
  name: id,
  hp,
  maxHp: 4,
  alive: true,
  skills,
});

// ---------------------------------------------------------------- 替身

const makeTishenCtx = (players: FakePlayer[], answer: boolean) => {
  const state = { asked: 0, drawn: 0 };
  const ctx = {
    players,
    hasSkill: (p: FakePlayer, skill: string) => p.skills.includes(skill),
    nextInteractionId: () => 1,
    setPublicStatus: () => {},
    decide: () => {
      state.asked += 1;
      return Promise.resolve({ choice: "effect", enabled: answer });
    },
    healPlayer: (target: FakePlayer, amount: number) => {
      const real = Math.max(0, Math.min(amount, target.maxHp - target.hp));
      target.hp += real;
      return Promise.resolve(real);
    },
    drawCards: (_id: string, count: number) => {
      state.drawn += count;
      return count;
    },
  };
  return { ctx, state };
};

void test("替身：体力不低于上回合结束时不询问、限定技保留；之后掉血的回合仍可发动", async () => {
  const hooks = (await loadModule("替身.skill.ts")).onTrigger as Hooks;
  const zf = player("zf", 3, ["界张飞/替身"]);
  const { ctx, state } = makeTishenCtx([zf], true);

  // 上回合结束时 3 体力；本回合准备阶段仍 3 体力 → 不询问。
  await hooks.discard_phase_end(ctx as never, { actor: zf as never }, []);
  const logs: string[] = [];
  await hooks.prepare_phase_start(ctx as never, { actor: zf as never }, logs);
  assert.equal(state.asked, 0, "零收益不应询问");
  assert.equal(zf.hp, 3);

  // 体力高于记录值（如期间被回血）同样不询问。
  zf.hp = 4;
  await hooks.prepare_phase_start(ctx as never, { actor: zf as never }, logs);
  assert.equal(state.asked, 0);

  // 本回合结束时 4 体力，下回合前掉到 2：询问并回复 2 点、摸 2 张（限定技未被白耗）。
  await hooks.discard_phase_end(ctx as never, { actor: zf as never }, []);
  zf.hp = 2;
  const logs2: string[] = [];
  await hooks.prepare_phase_start(ctx as never, { actor: zf as never }, logs2);
  assert.equal(state.asked, 1);
  assert.equal(zf.hp, 4);
  assert.equal(state.drawn, 2);
  assert.ok(logs2.some((line) => line.includes("体力回复至 4 点（回复了 2 点），摸 2 张牌")), logs2.join(" / "));

  // 限定技：之后不再询问。
  await hooks.discard_phase_end(ctx as never, { actor: zf as never }, []);
  zf.hp = 1;
  await hooks.prepare_phase_start(ctx as never, { actor: zf as never }, []);
  assert.equal(state.asked, 1);
});

void test("替身：日志按实际回复后的体力写（体力上限封顶）", async () => {
  const hooks = (await loadModule("替身.skill.ts")).onTrigger as Hooks;
  const zf = player("zf", 4, ["界张飞/替身"]);
  const { ctx } = makeTishenCtx([zf], true);
  await hooks.discard_phase_end(ctx as never, { actor: zf as never }, []);
  // 期间体力上限被减到 3，体力 1：只能回复到 3。
  zf.maxHp = 3;
  zf.hp = 1;
  const logs: string[] = [];
  await hooks.prepare_phase_start(ctx as never, { actor: zf as never }, logs);
  assert.equal(zf.hp, 3);
  assert.ok(logs.some((line) => line.includes("体力回复至 3 点（回复了 2 点），摸 2 张牌")), logs.join(" / "));
});

// ---------------------------------------------------------------- 咆哮

void test("咆哮：声明 globalHook，任何角色回合开始都能清理持有者的 +1", async () => {
  const mod = await loadModule("咆哮.skill.ts");
  assert.equal(mod.globalHook, true);
});

void test("咆哮：自己回合被抵消后，本回合内下一次伤害+1；他人回合不再+1", async () => {
  const hooks = (await loadModule("咆哮.skill.ts")).onTrigger as Hooks;
  const zf = player("zf", 4, ["界张飞/咆哮"]);
  const other = player("o", 4);
  const third = player("t", 4);
  const ctx = {
    players: [zf, other, third],
    currentPlayer: zf,
    hasSkill: (p: FakePlayer, skill: string) => p.skills.includes(skill),
    setPublicStatus: () => {},
  };
  await hooks.slash_dodged(ctx as never, { source: zf as never, target: other as never, via: "dodge" }, []);

  // 张飞的回合结束；下一名角色的回合开始（turn_start 的 actor 是对方，不是张飞）。
  ctx.currentPlayer = other;
  await hooks.turn_start(ctx as never, { actor: other as never }, []);
  // 他人回合里张飞被借刀杀人强制出杀并造成伤害：不应 +1。
  const payload = { source: zf, target: third, damage: 1 };
  await hooks.before_damage(ctx as never, payload as never, []);
  assert.equal(payload.damage, 1, "+1 不应跨到他人回合");
});

void test("咆哮：本回合内仍 +1 且只生效一次", async () => {
  const hooks = (await loadModule("咆哮.skill.ts")).onTrigger as Hooks;
  const zf = player("zf", 4, ["界张飞/咆哮"]);
  const other = player("o", 4);
  const ctx = {
    players: [zf, other],
    currentPlayer: zf,
    hasSkill: (p: FakePlayer, skill: string) => p.skills.includes(skill),
    setPublicStatus: () => {},
  };
  await hooks.slash_dodged(ctx as never, { source: zf as never, target: other as never, via: "dodge" }, []);
  const first = { source: zf, target: other, damage: 1 };
  await hooks.before_damage(ctx as never, first as never, []);
  assert.equal(first.damage, 2);
  const second = { source: zf, target: other, damage: 1 };
  await hooks.before_damage(ctx as never, second as never, []);
  assert.equal(second.damage, 1);
});

void test("咆哮：他人回合被借刀出杀被抵消，+1 只在那个回合内有效", async () => {
  const hooks = (await loadModule("咆哮.skill.ts")).onTrigger as Hooks;
  const zf = player("zf", 4, ["界张飞/咆哮"]);
  const other = player("o", 4);
  const ctx = {
    players: [zf, other],
    currentPlayer: other,
    hasSkill: (p: FakePlayer, skill: string) => p.skills.includes(skill),
    setPublicStatus: () => {},
  };
  await hooks.slash_dodged(ctx as never, { source: zf as never, target: other as never, via: "dodge" }, []);
  // 兜底：即便没有 turn_start 清理，回合角色变了也不再 +1。
  ctx.currentPlayer = zf;
  const payload = { source: zf, target: other, damage: 1 };
  await hooks.before_damage(ctx as never, payload as never, []);
  assert.equal(payload.damage, 1);
});
