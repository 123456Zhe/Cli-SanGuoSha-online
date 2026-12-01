import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 天妒（界郭嘉）— 触发技，judgment 拦截点。
//
// 规则（三国杀 Wiki Fandom 郭嘉页，身份局·2020珍藏版 / 界限突破相同）：
// 当你的判定牌生效后，你可以获得此牌。
//
// 实现要点：
// - judgment 钩子：判定牌已翻开并入弃牌堆后、内置鬼才之前发出（见
//   src/engine/card-zones.ts 的 drawJudgmentCard）；payload.actor 为判定牌
//   归属者，payload.judgmentCard 为当前判定牌。
// - 获得方式：按 id 从 ctx.discardPile 取出，push 进持有者手牌（与内置天妒、
//   落英同一取牌方式）。判定结算仍按 payload.judgmentCard 的牌面进行，
//   取走牌不影响判定结果（卡牌对象引用不变）。
// - 内置天妒分支（drawJudgmentCard 末尾）认的是内置 id "天妒"，hasSkill 为纯
//   includes 匹配，认不到外部 id "界郭嘉/天妒"，故包里必须自己实现。
// - 已知顺序：判定牌入堆时先发 card_discarded（reason="判定"），落英可先于
//   天妒取走；此时牌已不在堆中，天妒静默不发动（引擎既定顺序，见 docs）。
// - 已知限制：judgment 钩子在内置鬼才之前触发，若判定牌随后被鬼道/鬼才替换，
//   天妒获得的是替换前的判定牌而非最终判定牌（见 general.md）。

const SKILL_ID = "界郭嘉/天妒";

export default {
  id: "天妒",
  displayName: "天妒",
  kind: "triggered",
  triggers: ["judgment"],
  optional: true,
  description: "当你的判定牌生效后，你可以获得此牌。",
  onTrigger: {
    judgment: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const actor = payload.actor;
      const card = payload.judgmentCard;
      if (!actor || !card) return;
      if (!actor.alive || !ctx.hasSkill(actor, SKILL_ID)) return;
      const index = ctx.discardPile.findIndex((item) => item.id === card.id);
      if (index < 0) return;
      if (!(await ctx.shouldActivateOptionalEffect(actor, SKILL_ID))) return;
      const stillThere = ctx.discardPile.findIndex((item) => item.id === card.id);
      if (stillThere < 0) return;
      const [taken] = ctx.discardPile.splice(stillThere, 1);
      if (!taken) return;
      actor.hand.push(taken);
      logs.push(`${actor.name} 发动【天妒】，获得判定牌`);
    },
  },
} satisfies SkillModule;
