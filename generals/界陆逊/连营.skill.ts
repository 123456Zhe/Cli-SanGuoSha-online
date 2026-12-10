import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 连营（界陆逊）— 触发技，失去最后的手牌后摸一张牌。
//
// 规则（经典版，BWIKI 陆逊页）：
// 当你失去最后的手牌后，你可以摸一张牌。
// 界限突破版连营“令至多X名角色各摸一张牌”与界限突破版谦逊
// “扣置手牌、回合结束时获得”均未采用，见 general.md。
//
// 实现要点：
// - hand_card_lost 钩子：actor 为持有者且其手牌已为空时询问发动，摸 1 张。
// - 弃牌阶段内亦可发动（经典版无弃牌阶段除外条款，与内置连营同口径）。
// - 注意：hand_card_lost 钩子的 logs 在用牌/弃牌路径上常被引擎丢弃
//   （removeHandCardAt 多数调用方不传 logs），发动计数以 verifyCounters 为准，
//   日志计数会漏记，见 general.md。

const SKILL_ID = "界陆逊/连营";

/** 仅供验证脚本读取的发动计数（loader 只读 default 导出，此导出不影响对局）。 */
export const verifyCounters = { "连营": 0 };

export default {
  id: "连营",
  displayName: "连营",
  kind: "triggered",
  triggers: ["hand_card_lost"],
  optional: true,
  description:
    "当你失去最后的手牌后，你可以摸一张牌。",
  onTrigger: {
    hand_card_lost: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      if (!holder.alive || holder.hand.length > 0) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const drawn = ctx.drawCards(holder.id, 1);
      if (drawn > 0) {
        verifyCounters["连营"] += 1;
        logs.push(
          `${holder.name} 发动【连营】，失去最后的手牌后摸了 ${drawn} 张牌`,
        );
      }
    },
  },
} satisfies SkillModule;
