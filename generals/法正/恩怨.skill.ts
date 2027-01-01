import type {
  Player,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 恩怨（法正）— 锁定技，报恩与报怨。
//
// 规则（一将成名原版身份局，YJ.SHU 024，蜀/男/3体力，
// 称号「蜀汉的辅翼」；Fandom 法正页一将成名版逐字核对；
// 新一将成名/一将成名2012版（获得两张牌摸牌+眩惑改摸牌阶段）
// 与国战版未采用）：
// 锁定技，其他角色每令你回复一点体力，该角色摸一张牌；
// 其他角色每对你造成一次伤害，须给你一张红桃手牌，
// 否则该角色失去1点体力。
//
// 实现要点：
// - ① heal 钩子：actor 为回复来源、target 为持有者、amount 为实际
//   回复量，来源摸 amount 张（每回复一点摸一张）。
// - ② after_damage 钩子：target 为持有者、source 为伤害来源；
//   来源有红桃手牌时由来源二选一（交一张红桃手牌 / 失去1点体力），
//   无红桃手牌直接失去1点体力（ctx.loseHp，不经伤害钩子，
//   死亡由外层 resolveDeaths 结算，与黩武反噬同口径）。
// - 持有者被打入濒死（hp<=0）时先登记待结算，heal 钩子在持有者
//   体力回到 >0 后再结算②（官方时序：濒死救援先于恩怨②，
//   救援者先因①摸牌）；持有者阵亡则待结算随其失效。

const SKILL_ID = "法正/恩怨";

/** 濒死中待结算的恩怨②：持有者 -> 伤害来源队列。 */
const pendingGrudges = new WeakMap<Player, Player[]>();

const settleGrudge = async (
  ctx: SkillModuleCtx,
  holder: Player,
  source: Player,
  logs: string[],
): Promise<void> => {
  if (!holder.alive || holder.hp <= 0 || !source.alive) return;
  const heartSources = ctx
    .buildUsableSources(source)
    .filter((item) => item.origin === "hand" && item.card?.suit === "heart");
  if (heartSources.length > 0) {
    const decision = await ctx.decide({
      kind: "optional-effect",
      requestId: ctx.nextInteractionId(),
      playerId: source.id,
      effect: "法正/恩怨交红桃",
      reason: `【恩怨】：交给 ${holder.name} 一张红桃手牌（是），还是失去1点体力（否）？`,
    });
    if (decision.choice === "effect" && decision.enabled) {
      const pick = await ctx.decide({
        kind: "choose-discard",
        requestId: ctx.nextInteractionId(),
        playerId: source.id,
        reason: `【恩怨】：选择一张红桃手牌交给 ${holder.name}`,
        sources: heartSources,
        count: 1,
        allowPass: false,
      });
      // giveCards 自行从来源手牌移除，选牌后不要预先取走。
      const card =
        pick.choice === "card"
          ? ctx.peekUsableCard(source, pick.sourceId)?.card
          : undefined;
      if (card) {
        logs.push(
          `${holder.name} 的【恩怨】生效：${source.name} 交给 ${holder.name} 一张红桃手牌`,
        );
        await ctx.giveCards(source, holder, [card], "恩怨", logs);
        return;
      }
    }
  }
  await ctx.loseHp(source, 1, "恩怨", logs);
  logs.push(
    `${holder.name} 的【恩怨】生效：${source.name} 未交红桃手牌，失去1点体力`,
  );
};

export default {
  id: "恩怨",
  displayName: "恩怨",
  kind: "triggered",
  triggers: ["heal", "after_damage"],
  description:
    "锁定技，其他角色每令你回复一点体力，该角色摸一张牌；其他角色每对你造成一次伤害，须给你一张红桃手牌，否则该角色失去1点体力。",
  onTrigger: {
    heal: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.target;
      const source = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      const amount = payload.amount ?? 0;
      if (source && source.alive && source.id !== holder.id && amount > 0) {
        const drawn = ctx.drawCards(source.id, amount);
        logs.push(
          `${holder.name} 的【恩怨】生效：${source.name} 令 ${holder.name} 回复 ${amount} 点体力，摸了 ${drawn} 张牌`,
        );
      }
      // 濒死被救回后结算待处理的恩怨②。
      if (holder.alive && holder.hp > 0) {
        const pending = pendingGrudges.get(holder) ?? [];
        if (pending.length > 0) {
          pendingGrudges.delete(holder);
          ctx.setPublicStatus(holder, SKILL_ID, null);
          for (const grudgeSource of pending) {
            await settleGrudge(ctx, holder, grudgeSource, logs);
          }
        }
      }
    },
    after_damage: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.target;
      const source = payload.source;
      if (!holder || !source || !ctx.hasSkill(holder, SKILL_ID)) return;
      if (source.id === holder.id || (payload.damage ?? 0) <= 0) return;
      if (!holder.alive) return;
      if (holder.hp <= 0) {
        const pending = pendingGrudges.get(holder) ?? [];
        pending.push(source);
        pendingGrudges.set(holder, pending);
        ctx.setPublicStatus(holder, SKILL_ID, "恩怨·濒死待结算");
        return;
      }
      await settleGrudge(ctx, holder, source, logs);
    },
  },
} satisfies SkillModule;
