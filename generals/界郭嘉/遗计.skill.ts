import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 遗计（界郭嘉）— 触发技，after_damage 事件钩子。
//
// 规则（三国杀 Wiki Fandom 郭嘉页，身份局·2020珍藏版）：
// 当你受到1点伤害后，你可以摸两张牌，然后你可以将至多两张手牌交给一或两名其他角色。
//
// 版本取舍：界限突破版遗计为"扣置"（在至多两名其他角色的武将牌旁分别扣置
// 至多两张手牌，其下个摸牌阶段开始时获得），需武将牌旁扣置状态 + 摸牌阶段
// 交付，引擎无此接口，未采用；2020珍藏版为直接交牌，可完整实现（见 general.md）。
//
// 实现要点：
// - after_damage 钩子：payload.target 为受伤者、payload.damage 为实际造成的
//   伤害（白银狮子等压过之后的值，见 card-zones.ts 的 applyDamage）。
//   官方"每 1 点伤害触发一次"，故按 damage 点数逐次结算（每次摸 2 交至多 2）。
// - 濒死（hp<=0）时不发动：官方须被救回后才可发动，引擎无救回后触发点
//   （自救桃不发 peach_save），故本次伤害的遗计不补发（见 general.md 已知限制）。
// - 交牌：引擎无"选一名角色"交互，自动挑选——受让者为手牌最少的至多两名
//   其他存活角色（同数取 id 最小者），每名一张；仅一名其他角色存活时两张
//   都给他。给出的牌取手牌末尾（刚摸到的牌优先）。
// - 给牌走 removeHandCardAt（触发 hand_card_lost，如连营），再 push 进受让者手牌。

const SKILL_ID = "界郭嘉/遗计";

export default {
  id: "遗计",
  displayName: "遗计",
  kind: "triggered",
  triggers: ["after_damage"],
  optional: true,
  description:
    "当你受到1点伤害后，你可以摸两张牌，然后你可以将至多两张手牌交给一或两名其他角色。",
  onTrigger: {
    after_damage: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.target;
      if (!holder || !holder.alive) return;
      if (!ctx.hasSkill(holder, SKILL_ID)) return;
      const points = Math.max(0, payload.damage ?? 0);
      if (points === 0) return;
      if (holder.hp <= 0) return;
      for (let i = 0; i < points; i += 1) {
        if (!holder.alive || holder.hp <= 0) return;
        if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) continue;
        const drawn = ctx.drawCards(holder.id, 2);
        logs.push(`${holder.name} 发动【遗计】，摸 ${drawn} 张牌`);
        const others = ctx.players
          .filter((player) => player.alive && player.id !== holder.id)
          .sort(
            (a, b) =>
              a.hand.length - b.hand.length || a.id.localeCompare(b.id),
          );
        if (others.length === 0) continue;
        const first = others[0];
        if (!first) continue;
        const plan =
          others.length === 1
            ? [first, first]
            : others.slice(0, 2);
        const giveCount = Math.min(2, holder.hand.length);
        let given = 0;
        for (const recipient of plan) {
          if (given >= giveCount) break;
          if (holder.hand.length === 0) break;
          const card = holder.hand[holder.hand.length - 1];
          if (!card) break;
          const index = holder.hand.findIndex((item) => item.id === card.id);
          if (index < 0) break;
          const removed = await ctx.removeHandCardAt(holder, index, logs);
          if (!removed) break;
          recipient.hand.push(removed);
          given += 1;
          logs.push(
            `${holder.name} 发动【遗计】，将一张手牌交给 ${recipient.name}`,
          );
        }
      }
    },
  },
} satisfies SkillModule;
