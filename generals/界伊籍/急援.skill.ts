import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 急援（界伊籍）— 触发技（可选发动）。
//
// 规则（Fandom 伊籍页逐字核对，2019 标准版 = 界伊籍技能相同）：
// 当一名角色进入濒死或你交给一名其他角色牌时，你可以令该角色摸一张牌。
//
// 实现要点：
// - 两 clause 共用一个 onTrigger 映射（`Partial<Record<SkillTrigger, PackSkillHook>>`，
//   钩子签名 `(ctx, payload, logs)`，日志须 `logs.push`——曹性斩腕初版曾把 onTrigger
//   写成单函数分发导致静默不触发，此处不再重蹈覆辙）。
// - 需观察他人濒死/他人受牌，故 globalHook: true；钩子在 ctx.players 里用
//   ctx.hasSkill(player, SKILL_ID) 定位持有者（通常一名），逐个询问是否发动。
// - dying clause：受益者为 payload.actor（濒死者本人，含持有者自己）；濒死触发点在桃救援
//   之前发，摸到的桃可参与后续救援。
// - card_given clause：仅当给牌者为持有者且受牌者不是持有者本人时触发（"其他角色"）；
//   受益者为 payload.target（受牌者）。机捷给牌走 ctx.giveCards 中央入口发 card_given，
//   故机捷→急援联动成立；机捷交给自己时不触发本 clause。
// - 两 clause 均用 optional-effect 询问持有者（反间口径：choice.choice === "effect" &&
//   choice.enabled 才发动）；autoAnswer 默认一律发动，定向测试用日志核对。

const SKILL_ID = "界伊籍/急援";

const askAndDraw = async (
  ctx: SkillModuleCtx,
  holder: Player,
  beneficiary: Player,
  reason: string,
  logs: string[],
): Promise<void> => {
  const choice = await ctx.decide({
    kind: "optional-effect",
    requestId: ctx.nextInteractionId(),
    playerId: holder.id,
    effect: `${SKILL_ID}令其摸一张牌`,
    reason: `【急援】：${reason}，是否令 ${beneficiary.name} 摸一张牌？`,
  });
  if (choice.choice !== "effect" || !choice.enabled) return;
  ctx.drawCards(beneficiary.id, 1);
  logs.push(`${holder.name} 发动【急援】：${reason}，${beneficiary.name} 摸一张牌`);
};

export default {
  id: "急援",
  displayName: "急援",
  kind: "triggered",
  globalHook: true,
  label: "急援（当一名角色进入濒死或你交给一名其他角色牌时，可令该角色摸一张牌）",
  description:
    "当一名角色进入濒死或你交给一名其他角色牌时，你可以令该角色摸一张牌。",
  triggers: ["dying", "card_given"],
  onTrigger: {
    dying: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const actor = payload.actor;
      if (!actor) return;
      for (const holder of ctx.players.filter(
        (candidate) => candidate.alive && ctx.hasSkill(candidate, SKILL_ID),
      )) {
        await askAndDraw(ctx, holder, actor, `${actor.name} 进入濒死`, logs);
      }
    },
    card_given: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const actor = payload.actor;
      const target = payload.target;
      if (!actor || !target) return;
      for (const holder of ctx.players.filter(
        (candidate) => candidate.alive && ctx.hasSkill(candidate, SKILL_ID),
      )) {
        if (actor.id !== holder.id || target.id === holder.id) continue;
        await askAndDraw(ctx, holder, target, `${holder.name} 将牌交给了 ${target.name}`, logs);
      }
    },
  },
} satisfies SkillModule;
