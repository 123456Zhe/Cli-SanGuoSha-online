import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";
import type { Player } from "../../../types/generals-pack.js";

// 伤逝（张春华）— 触发技，弃牌阶段外手牌数小于已损失体力时补牌。
//
// 规则（经典版，BWIKI 张春华页）：
// 当你的手牌数小于X时，你可以将手牌摸至X张（X为你已损失的体力值）。
// 一将成名2012 版另有“最多为2”的上限与锁定技写法，未采用。
//
// 实现要点：
// - 触发时机三处：hand_card_lost（手牌数变化时）、after_damage（受伤、
//   已损失体力值变化时）、end_phase_start（弃牌阶段内手牌/体力变化过，
//   弃牌阶段结束后补一次时机，与 FAQ 一致）。
// - 弃牌阶段内不发动（ctx.phase === "弃牌阶段" 时跳过，留待结束阶段）。
// - 条件：手牌数 < 已损失体力值（maxHp - hp）；补牌数 = 已损失 - 手牌数。
// - 询问发动：shouldActivateOptionalEffect（可选技）；濒死（hp <= 0）时不发动。
// - 已知限制：濒死被桃救回后的一次新时机无“治疗”触发点，未实现（见 general.md）。

const SKILL_ID = "张春华/伤逝";

/** 仅供验证脚本读取的发动计数（loader 只读 default 导出，此导出不影响对局）。 */
export const verifyCounters = { "伤逝": 0 };

async function tryShangShi(
  ctx: SkillModuleCtx,
  holder: Player,
  logs: string[],
): Promise<void> {
  if (!holder.alive || holder.hp <= 0) return;
  if (ctx.phase === "弃牌阶段") return;
  const lost = holder.maxHp - holder.hp;
  const before = holder.hand.length;
  const need = lost - before;
  if (need <= 0) return;
  if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
  const drawn = ctx.drawCards(holder.id, need);
  if (drawn > 0) {
    verifyCounters["伤逝"] += 1;
    logs.push(
      `${holder.name} 发动【伤逝】，手牌 ${before} 张小于已损失体力 ${lost}，摸了 ${drawn} 张牌`,
    );
  }
}

export default {
  id: "伤逝",
  displayName: "伤逝",
  kind: "triggered",
  triggers: ["hand_card_lost", "after_damage", "end_phase_start"],
  optional: true,
  description:
    "当你的手牌数小于X时，你可以将手牌摸至X张（X为你已损失的体力值）。",
  onTrigger: {
    hand_card_lost: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      await tryShangShi(ctx, holder, logs);
    },
    after_damage: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.target;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      await tryShangShi(ctx, holder, logs);
    },
    end_phase_start: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      await tryShangShi(ctx, holder, logs);
    },
  },
} satisfies SkillModule;
