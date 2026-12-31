import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 猛进（庞德）— 触发技，使用的【杀】被【闪】抵消时弃置对方一张牌。
//
// 规则（神话再临·火身份局，QUN 008，群/男/4体力，称号「人马一体」；
// 火包 FAQ 与 Fandom SP庞德页桌游志版逐字核对；界庞德鞬出、SP庞德
// 2017珍藏版决死未采用）：
// 马术——锁定技，你计算与其他角色的距离-1。（见马术.skill.json）
// 猛进——当你使用的【杀】被【闪】抵消时，你可以弃置对方的一张牌。
// （FAQ：可弃手牌或装备区里的牌，不能是判定区里的牌。）
//
// 实现要点：
// - slash_dodged 钩子（闪避最终成立时发出，via="dodge" 打出【闪】 /
//   via="bagua" 八卦阵判定为红视为打出【闪】，两者均可发动猛进）。
// - 弃置走 ctx.removeRandomCardFromPlayer（手牌+装备区随机一张，
//   不含判定区，与 FAQ 范围一致）。
//
// 已知限制：
// - 弃置的牌随机挑选，无选牌交互（官方为持有者选择，手牌盲选/装备明选）。
// - 木牛流马内牌不在可弃范围（引擎 removeRandomCardFromPlayer 不覆盖）。
// - 装备贯石斧强制命中/青龙偃月刀追加【杀】时引擎不发 slash_dodged，
//   猛进不发动（官方时序为猛进先于贯石斧/青龙偃月刀决定）。

const SKILL_ID = "庞德/猛进";

export default {
  id: "猛进",
  displayName: "猛进",
  kind: "triggered",
  optional: true,
  triggers: ["slash_dodged"],
  description:
    "当你使用的【杀】被【闪】抵消时，你可以弃置对方的一张牌。",
  onTrigger: {
    slash_dodged: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.source;
      const target = payload.target;
      if (!holder || !target || !holder.alive || !target.alive) return;
      if (!ctx.hasSkill(holder, SKILL_ID)) return;
      if (!ctx.hasRemovableCard(target)) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      ctx.markSkillUsed(holder.id, "猛进");
      logs.push(
        `${holder.name} 发动【猛进】：【杀】被【闪】抵消，弃置 ${target.name} 的一张牌`,
      );
      logs.push(...(await ctx.removeRandomCardFromPlayer(target, "弃置")));
    },
  },
} satisfies SkillModule;
