import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 烈弓（黄忠）— 触发技，出牌阶段内用【杀】指定目标后，满足手牌数条件时
// 可令其不能使用【闪】响应。
//
// 规则（神话再临·风身份局，SHU 008，蜀/男/4体力，称号「老当益壮」；
// BWIKI 烈弓页与风包 FAQ 逐字核对；界黄忠/国战乘势版未采用）：
// 当你于出牌阶段内使用【杀】指定一名角色为目标后，若该角色的手牌数
// 不小于你的体力值或不大于你的攻击范围，你可以令其不能使用【闪】
// 响应此【杀】。
//
// 实现要点：
// - slash_targeted 钩子（目标已定、响应之前）：攻击方为持有者、持有者为
//   当前回合角色且阶段为出牌阶段（借刀杀人/回合外用杀不发动，与 FAQ 一致）。
// - 条件：目标手牌数（不含木牛流马内牌）>= 持有者体力值，或
//   <= 持有者攻击范围（ctx.getAttackRange，装备武器决定，与马无关）。
// - 询问发动（optional），同意则改写 payload.requireDodgeCount = 0，
//   引擎按 0 张【闪】结算、直接进入伤害；方天画戟多目标逐个判定。
//
// 已知限制：
// - 八卦阵判定在 requireDodgeCount 消费之前进行，烈弓不能阻止八卦阵
//   判定为红色视为打出【闪】（引擎时序，铁骑同口径）。

const SKILL_ID = "黄忠/烈弓";

export default {
  id: "烈弓",
  displayName: "烈弓",
  kind: "triggered",
  optional: true,
  triggers: ["slash_targeted"],
  description:
    "当你于出牌阶段内使用【杀】指定一名角色为目标后，若该角色的手牌数不小于你的体力值或不大于你的攻击范围，你可以令其不能使用【闪】响应此【杀】。",
  onTrigger: {
    slash_targeted: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.source;
      const target = payload.target;
      if (!holder || !target || !holder.alive || !target.alive) return;
      if (!ctx.hasSkill(holder, SKILL_ID)) return;
      if (ctx.currentPlayer !== holder || ctx.phase !== "出牌阶段") return;
      const range = ctx.getAttackRange(holder);
      const handCount = target.hand.length;
      if (handCount < holder.hp && handCount > range) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      payload.requireDodgeCount = 0;
      payload.requireDodgeCountLabel = "烈弓";
      ctx.markSkillUsed(holder.id, "烈弓");
      logs.push(
        `${holder.name} 发动【烈弓】：${target.name} 手牌数为 ${handCount}，不能使用【闪】响应本次【杀】`,
      );
    },
  },
} satisfies SkillModule;
