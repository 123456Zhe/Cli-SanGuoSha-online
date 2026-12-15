import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 甚贤（张星彩）— 触发技（可选发动）。
//
// 规则（Fandom 张星彩页逐字核对，2024 珍藏版 = 2015 版）：
// 每名其他角色的回合限一次，当其他角色因弃置而失去基本牌后，你可以摸一张牌。
//
// 实现要点：
// - 需观察其他角色的弃牌，故 globalHook: true；钩子在 ctx.players 里用
//   ctx.hasSkill(player, SKILL_ID) 定位持有者（通常一名），逐个询问是否发动。
// - onTrigger 为分触发点映射（钩子签名 `(ctx, payload, logs)`，日志须 `logs.push`——
//   曹性斩腕初版曾把 onTrigger 写成单函数分发导致静默不触发，此处不再重蹈覆辙）。
// - "每名其他角色的回合限一次"：模块级 WeakMap（持有者 → 本回合已触发过的弃牌者 id 集合），
//   turn_start 清理（奋迅同款清理方式）；每弃牌者每回合最多触发一次。
// - 只计 reason 为"弃置"的 card_discarded（判定入堆 reason 为"判定"，不计）；
//   基本牌 = 杀/火杀/雷杀/闪/桃/酒（包内自定集合，引擎无现成的 isBasicCard）。
// - 受益者为持有者本人（摸一张牌）；用 optional-effect 询问（反间口径）。

const SKILL_ID = "张星彩/甚贤";

const BASIC_TYPES = new Set(["杀", "火杀", "雷杀", "闪", "桃", "酒"]);

/** 持有者 → 本回合已因其触发过甚贤的弃牌者 id 集合（turn_start 清理）。 */
const triggeredThisTurn = new WeakMap<object, Set<string>>();

export default {
  id: "甚贤",
  displayName: "甚贤",
  kind: "triggered",
  globalHook: true,
  label: "甚贤（当其他角色因弃置而失去基本牌后，可摸一张牌）",
  description:
    "每名其他角色的回合限一次，当其他角色因弃置而失去基本牌后，你可以摸一张牌。",
  triggers: ["turn_start", "card_discarded"],
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx, payload) => {
      const actor = payload.actor;
      if (!actor) return;
      for (const holder of ctx.players.filter(
        (candidate) => candidate.alive && ctx.hasSkill(candidate, SKILL_ID),
      )) {
        triggeredThisTurn.delete(holder);
        ctx.setPublicStatus(holder, SKILL_ID, null);
      }
    },
    card_discarded: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const actor = payload.actor;
      const card = payload.card;
      if (!actor || !card) return;
      if (payload.reason !== "弃置") return;
      if (!BASIC_TYPES.has(card.type)) return;
      for (const holder of ctx.players.filter(
        (candidate) => candidate.alive && ctx.hasSkill(candidate, SKILL_ID),
      )) {
        if (actor.id === holder.id) continue;
        const triggered = triggeredThisTurn.get(holder);
        if (triggered?.has(actor.id)) continue;
        const choice = await ctx.decide({
          kind: "optional-effect",
          requestId: ctx.nextInteractionId(),
          playerId: holder.id,
          effect: `${SKILL_ID}摸一张牌`,
          reason: `【甚贤】：${actor.name} 因弃置失去了一张基本牌（${card.type}），是否摸一张牌？`,
        });
        if (choice.choice !== "effect" || !choice.enabled) continue;
        const set = triggeredThisTurn.get(holder) ?? new Set<string>();
        set.add(actor.id);
        triggeredThisTurn.set(holder, set);
        const names = [...set].map(
          (id) => ctx.players.find((candidate) => candidate.id === id)?.name ?? id,
        );
        ctx.setPublicStatus(holder, SKILL_ID, `甚贤·本回合已触发：${names.join("、")}`);
        ctx.drawCards(holder.id, 1);
        logs.push(`${holder.name} 发动【甚贤】：${actor.name} 因弃置失去基本牌，${holder.name} 摸一张牌`);
      }
    },
  },
} satisfies SkillModule;
