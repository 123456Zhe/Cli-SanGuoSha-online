import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 天妒（戏志才）— 触发技（可选发动）。
//
// 规则（2024 珍藏版）：当你的判定牌生效后，你可以获得之。
//
// 实现要点：
// - judgment_resolved 触发点（判定牌生效后，改判/鬼才之后、内置天妒之前；
//   判定牌此时已在弃牌堆，按 id 从 ctx.discardPile 取走——张梁集军/落英同款取牌方式）。
// - 只响应自己的判定：payload.actor 为判定归属者，须其持有本技能才触发
//   （默认过滤即满足，不用 globalHook）。
// - 可选发动：optional-effect 询问（反间口径）；获得之 = 从弃牌堆按 id 取出置入手牌。

const SKILL_ID = "戏志才/天妒";

export default {
  id: "天妒",
  displayName: "天妒",
  kind: "triggered",
  label: "天妒（当你的判定牌生效后，可获得之）",
  description: "当你的判定牌生效后，你可以获得之。",
  triggers: ["judgment_resolved"],
  onTrigger: {
    judgment_resolved: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const owner = payload.actor;
      const card = payload.judgmentCard;
      if (!owner || !card) return;
      if (!ctx.hasSkill(owner, SKILL_ID)) return;
      const choice = await ctx.decide({
        kind: "optional-effect",
        requestId: ctx.nextInteractionId(),
        playerId: owner.id,
        effect: `${SKILL_ID}获得判定牌`,
        reason: `【天妒】：你的判定牌 ${card.type} 已生效，是否获得之？`,
      });
      if (choice.choice !== "effect" || !choice.enabled) return;
      const index = ctx.discardPile.findIndex((item) => item.id === card.id);
      if (index < 0) return;
      const [taken] = ctx.discardPile.splice(index, 1);
      if (!taken) return;
      owner.hand.push(taken);
      logs.push(`${owner.name} 发动【天妒】：获得判定牌 ${taken.type}`);
    },
  },
} satisfies SkillModule;
