import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 毅重（于禁）— 锁定技，代码技能，挂 slash_targeted 拦截点。
//
// 规则（经典版/一将成名2011，百度百科一将成名扩充包页与萌娘百科武器库页
// 逐字核对）：锁定技，若你的装备区没有防具牌，黑色的【杀】对你无效。
// 毅重是经典版于禁（YJ 010，称号「魏武之刚」）的唯一技能；界于禁为
// 镇军+节钺（无毅重），镇军/节钺版与欢乐杀版（装备区无牌时梅花杀无效）未采用。
// 本包用官方名「于禁」。
//
// 实现要点：
// - slash_targeted 拦截点：payload.target 为成为杀目标的玩家，payload.card
//   为本次杀的实体牌（转化杀为源牌）；目标持有毅重、装备区无防具
//   （player.armor 为空）且杀牌颜色为黑时置 payload.canceled = true。
// - 锁定技：不询问是否发动，不声明 optional。
//
// 已知限制：
// - 无实体牌的杀（丈八蛇矛两牌转化、视为使用【杀】等）payload.card 缺失、
//   颜色无从判定，毅重不取消（引擎接口限制）；有实体牌的黑杀（含黑色牌
//   转化成的杀）正常取消。

const SKILL_ID = "于禁/毅重";

export default {
  id: "毅重",
  displayName: "毅重",
  kind: "triggered",
  triggers: ["slash_targeted"],
  description: "锁定技，若你的装备区没有防具牌，黑色的【杀】对你无效。",
  onTrigger: {
    slash_targeted: (ctx: SkillModuleCtx, payload: SkillEventPayload, logs: string[]): void => {
      const me = payload.target;
      if (!me || !me.alive) return;
      if (!ctx.hasSkill(me, SKILL_ID)) return;
      if (me.armor !== null) return;
      if (payload.card?.color !== "black") return;
      payload.canceled = true;
      logs.push(
        `${me.name} 的【毅重】生效：装备区没有防具牌，黑色的【杀】对 ${me.name} 无效`,
      );
    },
  },
} satisfies SkillModule;
