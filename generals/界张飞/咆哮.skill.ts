import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 咆哮（界张飞）— 锁定技。
//
// 规则（OL 身份局经典版，2025-12-01 小米 OL 互通版攻略确认现行版含②）：
// 锁定技，你使用【杀】无次数限制。当你使用的【杀】被抵消后，你本回合下一次造成的伤害+1。
//
// 实现要点：
// - ① 杀无次数限制：SkillModule 的 rules 声明 `slashLimitExempt: true`
//   （静态规则，引擎 getSkillRules 合并；与诸葛连弩同口径）。
// - ② 被闪抵消后下次伤害+1：slash_dodged 钩子（via 为 "dodge" 时）置 flag；
//   before_damage 钩子在持有者造成伤害时伤害+1 并清 flag。
//   flag 为模块级 WeakMap（持有者 → 是否待结算），turn_start 清理。
// - "下一次造成的伤害"按官方文本为任意伤害（不限于杀伤害）；before_damage 不区分
//   伤害来源牌类，持有者造成的下一次伤害即 +1。
// - slash_dodged 的 actor 为出杀者（持有者本人出杀被闪时 actor 为持有者）；
//   via 只认 "dodge"（打出闪抵消），八卦阵判定红（via "bagua"）不触发——
//   与本轮 Phase 11 引擎改动时的设计口径一致（短兵/咆哮均以 via "dodge" 为准）。

const SKILL_ID = "界张飞/咆哮";

/** 持有者 → 本回合有一次待结算的伤害+1（turn_start 清理）。 */
const bonusPending = new WeakMap<object, boolean>();

export default {
  id: "咆哮",
  displayName: "咆哮",
  kind: "triggered",
  rules: { slashLimitExempt: true },
  label: "咆哮（锁定技，杀无次数限制；杀被抵消后下次伤害+1）",
  description:
    "锁定技，你使用【杀】无次数限制。当你使用的【杀】被抵消后，你本回合下一次造成的伤害+1。",
  triggers: ["turn_start", "slash_dodged", "before_damage"],
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx, payload) => {
      const actor = payload.actor;
      if (!actor) return;
      bonusPending.delete(actor);
      ctx.setPublicStatus(actor, SKILL_ID, null);
    },
    slash_dodged: (ctx: SkillModuleCtx, payload, logs: string[]) => {
      // slash_dodged 的 payload 用 `source`（出杀者）而非 `actor`：
      // emitSkillTrigger 发的是 { source: attacker, target, via }。
      const attacker = payload.source;
      if (!attacker || payload.via !== "dodge") return;
      if (!ctx.hasSkill(attacker, SKILL_ID)) return;
      bonusPending.set(attacker, true);
      ctx.setPublicStatus(attacker, SKILL_ID, "咆哮·下次伤害+1");
      logs.push(`${attacker.name} 的【咆哮】：使用的【杀】被抵消，本回合下一次造成的伤害+1`);
    },
    before_damage: (ctx: SkillModuleCtx, payload) => {
      const source = payload.source;
      if (!source) return;
      if (!bonusPending.get(source)) return;
      if (payload.damage === undefined) return;
      bonusPending.delete(source);
      ctx.setPublicStatus(source, SKILL_ID, null);
      payload.damage += 1;
    },
  },
} satisfies SkillModule;
