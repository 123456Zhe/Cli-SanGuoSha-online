import type {
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 替身（界张飞）— 限定技。
//
// 规则（OL 身份局经典版）：限定技，准备阶段，你可以将体力回复至等同于你上回合结束后的体力，
// 然后摸X张牌（X为你回复的体力值）。
//
// 实现要点：
// - 上回合结束后的体力：discard_phase_end（持有者弃牌阶段结束时）记录持有者当前体力
//   到模块级 WeakMap；FAQ：第一轮行动前无上回合记录，不能发动。
// - 准备阶段：prepare_phase_start 钩子（actor 为进入准备阶段的玩家）；
//   须持有者有上回合记录、本局未用过（限定技，WeakSet），且**当前体力低于记录值**
//   才询问——体力不低于记录值时发动回复 0 点、摸 0 张，只会白白消耗限定技，故不询问、
//   限定技保留到之后掉血的回合。
// - 可选发动：optional-effect 询问（反间口径）；发动后记入已用集合（本局不再发动）。
// - 回复：healPlayer 回复至记录值（来源 null），X 为实际回复量；然后摸 X 张牌。
//   日志按实际回复量与回复后的实际体力写。
// - 回血量用 healPlayer 的返回值（实际回复量，已按体力上限封顶）为准。

const SKILL_ID = "界张飞/替身";

/** 持有者 → 上回合结束后的体力（discard_phase_end 记录）。 */
const lastEndHp = new WeakMap<object, number>();
/** 本局已用过替身的持有者（限定技）。 */
const usedThisGame = new WeakSet<object>();

export default {
  id: "替身",
  displayName: "替身",
  kind: "triggered",
  label: "替身（限定技，准备阶段将体力回复至上回合结束后的体力并摸牌）",
  description:
    "限定技，准备阶段，你可以将体力回复至等同于你上回合结束后的体力，然后摸X张牌（X为你回复的体力值）。",
  triggers: ["discard_phase_end", "prepare_phase_start"],
  onTrigger: {
    discard_phase_end: (ctx: SkillModuleCtx, payload) => {
      const actor = payload.actor;
      if (!actor || !ctx.hasSkill(actor, SKILL_ID)) return;
      lastEndHp.set(actor, actor.hp);
      if (!usedThisGame.has(actor)) {
        ctx.setPublicStatus(actor, SKILL_ID, `替身·上回合结束体力${actor.hp}`);
      }
    },
    prepare_phase_start: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const actor = payload.actor;
      if (!actor || !ctx.hasSkill(actor, SKILL_ID)) return;
      if (usedThisGame.has(actor)) return;
      const recorded = lastEndHp.get(actor);
      if (recorded === undefined) return;
      // 零收益（体力不低于上回合结束时）不询问、不消耗限定技。
      if (actor.hp >= recorded) return;
      const choice = await ctx.decide({
        kind: "optional-effect",
        requestId: ctx.nextInteractionId(),
        playerId: actor.id,
        effect: `${SKILL_ID}回复并摸牌`,
        reason: `【替身】：是否将体力回复至等同于你上回合结束后的体力（${recorded} 点），然后摸等量的牌？`,
      });
      if (choice.choice !== "effect" || !choice.enabled) return;
      usedThisGame.add(actor);
      ctx.setPublicStatus(actor, SKILL_ID, "替身·已用（限定技）");
      const healed = await ctx.healPlayer(actor, recorded - actor.hp, null, "替身", logs);
      const drawn = healed > 0 ? ctx.drawCards(actor.id, healed) : 0;
      logs.push(`${actor.name} 发动【替身】：体力回复至 ${actor.hp} 点（回复了 ${healed} 点），摸 ${drawn} 张牌`);
    },
  },
} satisfies SkillModule;
