import type {
  Player,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 忘隙（界李典）— 触发技，after_damage 事件钩子。
//
// 规则（Fandom 李典页，2020珍藏版 / 界限突破相同）：
// 当你对其他角色造成1点伤害后，或受到其他角色造成的1点伤害后，
// 你可以与该角色各摸一张牌。
//
// 实现要点：
// - after_damage 钩子：payload.source 为伤害来源、payload.target 为受伤者、
//   payload.damage 为实际造成的伤害点数（白银狮子等压过之后的值）。
//   官方"每 1 点伤害触发一次"，故按 damage 点数逐次结算（与遗计同口径）。
// - 两个方向：来源是持有者（对其他角色造成伤害）或目标是持有者（受到其他角色的伤害）；
//   无来源伤害（闪电）与自伤（苦肉，来源=目标）都不触发——须为"其他角色"。
// - 同一事件里来源与目标可能同时持有本技能（全员李典）：先结算"造成伤害"一方的
//   忘隙，再结算"受到伤害"一方的（FAQ：先发动"造成伤害"的技能，再发动"受到伤害"的技能）。
// - 目标须存活（FAQ：目标死亡则不可发动）；持有者濒死（hp<=0）时不发动
//   （与遗计同口径：官方须被救回后才可发动，引擎无救回后触发点，不补发）。
// - 摸牌顺序（FAQ）：李典回合李典先摸；否则按当前回合角色逆时针方向依次摸牌——
//   引擎的回合推进是座位下标递增，故从当前回合角色下标起向前遍历，先遇到的先摸。
// - 本包不设"回合外"限制：官方文本（2020珍藏版/界限突破/2V2/国战各版）均无此条件。

const SKILL_ID = "界李典/忘隙";

export default {
  id: "忘隙",
  displayName: "忘隙",
  kind: "triggered",
  triggers: ["after_damage"],
  optional: true,
  description:
    "当你对其他角色造成1点伤害后，或受到其他角色造成的1点伤害后，你可以与该角色各摸一张牌。",
  onTrigger: {
    after_damage: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const source = payload.source ?? null;
      const target = payload.target;
      if (!target || !source) return;
      if (source.id === target.id) return;
      // 两个方向的持有者（全员李典时两者可同时存在）：造成伤害方先结算。
      const pairs: { holder: Player; other: Player }[] = [];
      if (ctx.hasSkill(source, SKILL_ID)) {
        pairs.push({ holder: source, other: target });
      }
      if (ctx.hasSkill(target, SKILL_ID)) {
        pairs.push({ holder: target, other: source });
      }
      if (pairs.length === 0) return;
      const points = Math.max(0, payload.damage ?? 0);
      if (points === 0) return;
      for (let i = 0; i < points; i += 1) {
        for (const { holder, other } of pairs) {
          if (!holder.alive || holder.hp <= 0) continue;
          if (!other.alive || other.hp <= 0) continue;
          if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) continue;
          // 摸牌顺序（FAQ）：从当前回合角色起按座位顺序（逆时针）遍历，
          // 先遇到的先摸；当前回合角色是李典时李典先摸。
          const current = ctx.currentPlayer;
          let first: Player = holder;
          let second: Player = other;
          const start = ctx.players.findIndex((player) => player.id === current.id);
          if (start >= 0) {
            for (let step = 0; step < ctx.players.length; step += 1) {
              const candidate = ctx.players[(start + step) % ctx.players.length];
              if (!candidate) break;
              if (candidate.id === other.id) {
                first = other;
                second = holder;
                break;
              }
              if (candidate.id === holder.id) break;
            }
          }
          const firstDrawn = ctx.drawCards(first.id, 1);
          const secondDrawn = ctx.drawCards(second.id, 1);
          logs.push(
            `${holder.name} 发动【忘隙】，与 ${other.name} 各摸一张牌（${first.name}摸 ${firstDrawn} 张，${second.name}摸 ${secondDrawn} 张）`,
          );
        }
      }
    },
  },
} satisfies SkillModule;
