import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";
import type { Player } from "../../../types/generals-pack.js";

// 精策（郭淮）— 触发技，出牌阶段结束时按本阶段用牌数摸牌。
//
// 规则（经典版，BWIKI 郭淮页）：
// 出牌阶段结束时，若你本阶段使用过的牌数不小于体力值，你可以摸两张牌。
//
// 实现要点：
// - 用牌计数：card_used 钩子累计（仅"使用"：payload.targets 在使用时必填、
//   打出响应时不填，以此区分；仅统计持有者自己出牌阶段内的使用，
//   阶段与当前玩家双重校验）；turn_start 清零。
// - 结算时机：出牌阶段结束的瞬间即弃牌阶段开始，引擎无"出牌阶段结束"
//   触发点，用 discard_phase_start 代理（与克己同一触发点；中间无任何
//   行动插入，时序等价）；条件为计数 >= 持有者当前体力值。
// - 询问发动：shouldActivateOptionalEffect（可选技）；同意则摸 2 张牌。
// - 取经典版而非界限突破版：界限突破版"执行一个摸牌/出牌阶段（花色数
//   达标则两个阶段均执行）"无"执行额外阶段"的引擎接口，做不出。

const SKILL_ID = "郭淮/精策";

/** 本回合出牌阶段内持有者使用过的牌数（持有者 -> 计数），回合开始时清零。 */
const usedCount = new WeakMap<Player, number>();

export default {
  id: "精策",
  displayName: "精策",
  kind: "triggered",
  triggers: ["turn_start", "card_used", "discard_phase_start"],
  optional: true,
  description:
    "出牌阶段结束时，若你本阶段使用过的牌数不小于体力值，你可以摸两张牌。",
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx, payload: SkillEventPayload): void => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      usedCount.delete(holder);
      ctx.setPublicStatus(holder, SKILL_ID, null);
    },
    card_used: (ctx: SkillModuleCtx, payload: SkillEventPayload): void => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      if (ctx.currentPlayer !== holder) return;
      if (ctx.phase !== "出牌阶段") return;
      if (payload.targets === undefined) return;
      const count = (usedCount.get(holder) ?? 0) + 1;
      usedCount.set(holder, count);
      ctx.setPublicStatus(holder, SKILL_ID, `精策·用牌${count}（需≥体力${holder.hp}）`);
    },
    discard_phase_start: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      const count = usedCount.get(holder) ?? 0;
      // 出牌阶段已结束，计数状态到此失效（无论是否发动）。
      ctx.setPublicStatus(holder, SKILL_ID, null);
      if (count < holder.hp) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const drawn = ctx.drawCards(holder.id, 2);
      logs.push(
        `${holder.name} 发动【精策】，本阶段使用过 ${count} 张牌（体力值 ${holder.hp}），摸了 ${drawn} 张牌`,
      );
    },
  },
} satisfies SkillModule;
