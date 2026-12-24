import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 诱敌（朱桓）— 触发技，结束阶段。
//
// 规则（原版/一将成名2014，百度百科朱桓武将牌页逐字核对，吴/男/4体力，
// YJ 311 / YJ.WU 034，称号「中洲拒天人」；OL2.99 版奋励+平寇未采用）：
// 结束阶段，你可以令一名其他角色弃置你的一张牌，若弃置的牌不为【杀】，
// 你获得其一张牌。
//
// 实现要点：
// - end_phase_start 钩子：actor 为当前回合角色，仅持有者自己的结束阶段发动。
// - 目标自动挑选（引擎无交互式选角）：存活、有牌可获得的其他角色中
//   手牌多者优先、手牌相同按 id 升序（与旋风同口径，seed 可复现）。
//   无此类目标或持有者无手牌时不询问发动，避免白弃一张牌零收益。
// - 被弃置的牌：从持有者手牌中随机一张（手牌对目标不可见，官方亦为盲选），
//   removeHandCardAt 移出后走 discardCards 中央入口（actor 为牌的原主）。
// - 【杀】口径含火杀/雷杀（引擎 isSlashCard 同口径）；弃置的不是杀时，
//   经 removeRandomCardFromPlayer 获得目标区域里随机一张牌
//   （手牌/装备区，判定区不在引擎可移除范围内）。
//
// 已知限制：
// - 目标自动挑选，无选人交互；被弃置的牌只能是手牌（装备区/判定区的牌
//   不能被诱敌弃置，引擎无从他人区域选牌弃置的接口）。
// - 获得的牌随机（手牌盲选与官方一致；装备区本应可见选牌，引擎只能随机）。

const SKILL_ID = "朱桓/诱敌";
const SLASH_TYPES: ReadonlySet<string> = new Set(["杀", "火杀", "雷杀"]);

export default {
  id: "诱敌",
  displayName: "诱敌",
  kind: "triggered",
  optional: true,
  triggers: ["end_phase_start"],
  description:
    "结束阶段，你可以令一名其他角色弃置你的一张牌，若弃置的牌不为【杀】，你获得其一张牌。",
  onTrigger: {
    end_phase_start: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !holder.alive || !ctx.hasSkill(holder, SKILL_ID)) return;
      if (holder.hand.length === 0) return;
      const target = ctx.players
        .filter(
          (player) =>
            player.alive && player.id !== holder.id && ctx.hasRemovableCard(player),
        )
        .sort(
          (a, b) =>
            b.hand.length - a.hand.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        )[0];
      if (!target) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const index = ctx.randomIndex(holder.hand.length);
      const discarded = await ctx.removeHandCardAt(holder, index, logs);
      if (!discarded) return;
      await ctx.discardCards([discarded], holder, "弃置", logs);
      logs.push(
        `${holder.name} 发动【诱敌】：令 ${target.name} 弃置其一张牌（${discarded.type}）`,
      );
      if (SLASH_TYPES.has(discarded.type)) {
        logs.push(`${holder.name} 被弃置的是【${discarded.type}】，【诱敌】不获得牌`);
        return;
      }
      if (!target.alive || !ctx.hasRemovableCard(target)) {
        logs.push(`${target.name} 没有可获得的牌，【诱敌】未获得牌`);
        return;
      }
      logs.push(...(await ctx.removeRandomCardFromPlayer(target, "获得", holder)));
      logs.push(`${holder.name} 的【诱敌】生效：获得 ${target.name} 的一张牌`);
    },
  },
} satisfies SkillModule;
