import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 诈降（界黄盖）— 锁定技。
//
// 规则（界限突破版）：锁定技，当你失去1点体力后，你摸三张牌。若此时在你的出牌阶段内，
// 则直到回合结束你使用红色【杀】无距离限制且不能被响应，且你可以多使用一张【杀】。
// （官网表述为"你使用【杀】的次数上限+1"。）
//
// 实现要点：
// - 锁定技，无 optional-effect 询问；钩子自动结算。
// - hp_lost 触发点：loseHp 只扣体力发 hp_lost，不经过 before_damage/after_damage，
//   故受到伤害不触发诈降，只有失去体力才触发（FAQ）；actor 为失去体力的玩家，
//   须其持有本技能才触发（默认过滤即满足，不用 globalHook）。
// - 摸三张牌：每次 hp_lost 事件摸 3 张（与失去量无关；失去 2 点体力的一次事件也只摸 3 张）。
// - 出牌阶段内：ctx.phase === "出牌阶段" 且 ctx.currentPlayer.id === 持有者 id 时，
//   登记本回合杀加成（回合开始时引擎自动清空）：extraUses: 1（多使用一张杀，
//   FAQ：额外杀可非红色）+ 红色杀 ignoreDistanceIf / unrespondableIf
//   （只有红色杀享无距离/不可被响应）。

const SKILL_ID = "界黄盖/诈降";

export default {
  id: "诈降",
  displayName: "诈降",
  kind: "triggered",
  label: "诈降（锁定技，失去体力后摸三张牌；出牌阶段内红杀增益）",
  description:
    "锁定技，当你失去1点体力后，你摸三张牌。若此时在你的出牌阶段内，则直到回合结束你使用红色【杀】无距离限制且不能被响应，且你可以多使用一张【杀】。",
  triggers: ["hp_lost"],
  onTrigger: {
    hp_lost: (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const actor = payload.actor;
      if (!actor || !ctx.hasSkill(actor, SKILL_ID)) return;
      ctx.drawCards(actor.id, 3);
      logs.push(`${actor.name} 发动【诈降】：失去体力，摸三张牌`);
      if (ctx.phase === "出牌阶段" && ctx.currentPlayer.id === actor.id) {
        ctx.addSlashBonus(actor, {
          extraUses: 1,
          ignoreDistanceIf: (card) => card !== undefined && card.color === "red",
          unrespondableIf: (card) => card !== undefined && card.color === "red",
        });
        logs.push(`${actor.name} 的【诈降】：直到回合结束，使用红色【杀】无距离限制且不能被响应，且可以多使用一张【杀】`);
      }
    },
  },
} satisfies SkillModule;
