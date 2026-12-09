import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 绝情（张春华）— 锁定技，before_damage。
//
// 规则（经典版，BWIKI 张春华页）：
// 锁定技，你即将造成的伤害视为失去体力。
//
// 实现要点：
// - before_damage 钩子：payload.source 为伤害来源、payload.target 为受伤者、
//   payload.damage 可改写（钩子后引擎按改写值结算，0 则不受伤）。
// - 来源是持有者且伤害 > 0 时，伤害改为 0，目标直接失去等量体力（直接扣 hp，
//   与苦肉同一写法）；不经过伤害事件，故寒冰剑/古锭刀/奸雄/反馈/遗计等
//   “受到伤害后”类技能与白银狮子、铁索连环传导均不触发（与 FAQ 一致）。
// - 闪电伤害无来源（引擎以受害者本人作 source 传入），按 reason 排除；
//   自伤（来源与目标同一人）不触发，防御性排除。
// - 锁定技：不询问，直接生效。

const SKILL_ID = "张春华/绝情";

/** 仅供验证脚本读取的发动计数（loader 只读 default 导出，此导出不影响对局）。 */
export const verifyCounters = { "绝情": 0 };

export default {
  id: "绝情",
  displayName: "绝情",
  kind: "triggered",
  triggers: ["before_damage"],
  optional: false,
  description:
    "锁定技，你即将造成的伤害视为失去体力。",
  onTrigger: {
    before_damage: (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): void => {
      const holder = payload.source;
      const target = payload.target;
      if (!holder || !target) return;
      if (!ctx.hasSkill(holder, SKILL_ID)) return;
      const amount = payload.damage ?? 0;
      if (amount <= 0) return;
      if (payload.reason === "闪电") return;
      if (holder.id === target.id) return;
      payload.damage = 0;
      target.hp -= amount;
      verifyCounters["绝情"] += 1;
      logs.push(
        `${holder.name} 发动【绝情】，${target.name} 失去 ${amount} 点体力（伤害视为体力流失）`,
      );
    },
  },
} satisfies SkillModule;
