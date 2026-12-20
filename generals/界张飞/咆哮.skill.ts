import type {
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
//   flag 为模块级 WeakMap（持有者 → 置 flag 时的当前回合角色），只在**置 flag 的那个回合**
//   内有效："本回合"指被抵消时所在的回合（自己回合，或他人回合被借刀杀人强制出杀时的那个回合）。
//   globalHook: true——任何角色的 turn_start 都清掉所有持有者的 flag（新回合开始即上一回合
//   结束），不再等到持有者自己下个回合开始才清；before_damage 另校验当前回合角色与置 flag
//   时一致，双保险。
// - 叠加：同一回合多次杀被抵消且中间未造成伤害时，flag 只记一次（+1 不叠加）。官方文本
//   「下一次……伤害+1」未写叠加，各版本口径未核实，暂按不叠加处理。
// - "下一次造成的伤害"按官方文本为任意伤害（不限于杀伤害）；before_damage 不区分
//   伤害来源牌类，持有者造成的下一次伤害即 +1。
// - slash_dodged 的 actor 为出杀者（持有者本人出杀被闪时 actor 为持有者）；
//   via 只认 "dodge"（打出闪抵消），八卦阵判定红（via "bagua"）不触发——
//   与本轮 Phase 11 引擎改动时的设计口径一致（短兵/咆哮均以 via "dodge" 为准）。

const SKILL_ID = "界张飞/咆哮";

/** 持有者 → 置 flag 时的当前回合角色（有记录即本回合有一次待结算的伤害+1；任何 turn_start 清理）。 */
const bonusPending = new WeakMap<object, object>();

export default {
  id: "咆哮",
  displayName: "咆哮",
  kind: "triggered",
  // 需在任何角色的回合开始时清理持有者的 flag（不只是持有者自己的回合）。
  globalHook: true,
  rules: { slashLimitExempt: true },
  label: "咆哮（锁定技，杀无次数限制；杀被抵消后下次伤害+1）",
  description:
    "锁定技，你使用【杀】无次数限制。当你使用的【杀】被抵消后，你本回合下一次造成的伤害+1。",
  triggers: ["turn_start", "slash_dodged", "before_damage"],
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx) => {
      // 新回合开始 = 上一回合结束：清掉所有持有者残留的"本回合"+1。
      for (const player of ctx.players) {
        if (!bonusPending.has(player)) continue;
        bonusPending.delete(player);
        ctx.setPublicStatus(player, SKILL_ID, null);
      }
    },
    slash_dodged: (ctx: SkillModuleCtx, payload, logs: string[]) => {
      // slash_dodged 的 payload 用 `source`（出杀者）而非 `actor`：
      // emitSkillTrigger 发的是 { source: attacker, target, via }。
      const attacker = payload.source;
      if (!attacker || payload.via !== "dodge") return;
      if (!ctx.hasSkill(attacker, SKILL_ID)) return;
      bonusPending.set(attacker, ctx.currentPlayer);
      ctx.setPublicStatus(attacker, SKILL_ID, "咆哮·下次伤害+1");
      logs.push(`${attacker.name} 的【咆哮】：使用的【杀】被抵消，本回合下一次造成的伤害+1`);
    },
    before_damage: (ctx: SkillModuleCtx, payload) => {
      const source = payload.source;
      if (!source) return;
      const turnOwner = bonusPending.get(source);
      if (turnOwner === undefined) return;
      if (turnOwner !== ctx.currentPlayer) {
        // 置 flag 的回合已结束（兜底：正常情况下 turn_start 已清理）。
        bonusPending.delete(source);
        ctx.setPublicStatus(source, SKILL_ID, null);
        return;
      }
      if (payload.damage === undefined) return;
      bonusPending.delete(source);
      ctx.setPublicStatus(source, SKILL_ID, null);
      payload.damage += 1;
    },
  },
} satisfies SkillModule;
