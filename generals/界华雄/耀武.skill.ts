import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 耀武（界华雄）— 锁定技，受到【杀】伤害后按【杀】的颜色结算。
//
// 规则（界限突破版，Fandom 华雄页逐字核对，群/男/6体力，JX.QUN 019，
// 称号「飞扬跋扈」）：
// 锁定技，当你受到【杀】造成的伤害时，若此【杀】为红色，伤害来源回复1点体力
// 或摸一张牌；若此【杀】不为红色，则你摸一张牌。
// 标准版/用间篇耀武（只有红杀分支）与诸侯伐董版（魔躯+耀武+魔军）未采用。
//
// 实现要点：
// - after_damage 钩子：payload.target 为受伤者、payload.source 为伤害来源、
//   payload.reason 为伤害原因、payload.card 为伤害牌（applyDamage 的
//   damageCard 透传）。reason === "杀" 才触发（决斗/南蛮/万箭/火攻/技能
//   伤害不触发）；红杀判定看 payload.card.color === "red"（转化杀看源牌
//   颜色；无实体牌的【杀】如丈八蛇矛转化、视为使用，card 缺失按「不为红色」
//   处理，华雄摸牌，与官方无色【杀】口径一致）。
// - 红色分支由伤害来源选择：来源已受伤时经 optional-effect 询问
//   （是=回复1点体力，否=摸一张牌）；来源满体力时回复无意义，直接摸牌
//   （不询问）。回复走 healPlayer 中央入口（发 heal 触发点）。
// - 锁定技：不声明 optional，不询问华雄是否发动。
//
// 已知限制：
// - 铁索连环传导伤害的 reason 被引擎改写为「铁索连环」，不触发耀武
//   （传导伤害非【杀】直接造成，与官方口径一致）。
// - 伤害来源已阵亡（如反伤致死）时红色分支无从结算，直接跳过。

const SKILL_ID = "界华雄/耀武";

export default {
  id: "耀武",
  displayName: "耀武",
  kind: "triggered",
  triggers: ["after_damage"],
  description:
    "锁定技，当你受到【杀】造成的伤害时，若此【杀】为红色，伤害来源回复1点体力或摸一张牌；若此【杀】不为红色，则你摸一张牌。",
  onTrigger: {
    after_damage: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.target;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      if (payload.reason !== "杀") return;
      if ((payload.damage ?? 0) <= 0) return;
      const source = payload.source;
      if (payload.card?.color === "red") {
        if (!source || !source.alive) return;
        let heal = false;
        if (source.hp < source.maxHp) {
          const choice = await ctx.decide({
            kind: "optional-effect",
            requestId: ctx.nextInteractionId(),
            playerId: source.id,
            effect: "界华雄/耀武回复体力",
            reason: `【耀武】：你使用红色【杀】对 ${holder.name} 造成伤害，回复1点体力（是），还是摸一张牌（否）？`,
          });
          heal = choice.choice === "effect" && choice.enabled;
        }
        if (heal) {
          await ctx.healPlayer(source, 1, holder, "耀武", logs);
          logs.push(
            `${holder.name} 的【耀武】生效：${source.name} 使用红色【杀】造成伤害，回复1点体力`,
          );
        } else {
          ctx.drawCards(source.id, 1);
          logs.push(
            `${holder.name} 的【耀武】生效：${source.name} 使用红色【杀】造成伤害，摸一张牌`,
          );
        }
        return;
      }
      if (!holder.alive) return;
      ctx.drawCards(holder.id, 1);
      logs.push(`${holder.name} 的【耀武】生效：受到不为红色的【杀】造成的伤害，摸一张牌`);
    },
  },
} satisfies SkillModule;
