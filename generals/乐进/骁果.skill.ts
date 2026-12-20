import type {
  Card,
  CardSource,
  Player,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 骁果（乐进）— 触发技，end_phase_start（全局钩子）。
//
// 规则（经典版/身份局，Fandom 乐进页逐字核对，BWIKI 技能图鉴复核归属）：
// 其他角色的结束阶段，你可以弃置一张基本牌，然后该角色选择一项：
// 1. 弃置一张装备牌，你摸一张牌；2. 受到你造成的1点伤害。
// 官方无「界乐进」：乐进只有经典版（WEI 016，称号「奋强突固」），本包用官方名「乐进」。
// 国战版（结束阶段开始时、除非弃装备否则受伤、无摸牌）与斗地主2020版未采用。
//
// 实现要点：
// - end_phase_start + globalHook：监听所有角色的结束阶段入口；actor 为当前回合角色。
//   持有者须为其他角色（actor 本人持有骁果时不在自己结束阶段发动）；
//   多名持有者时按座位顺序逐个询问（与官方逆时针结算顺序近似）。
// - 发动成本：弃置一张基本牌。候选走 buildUsableSources（手牌 + 木牛流马内牌）
//   按基本牌牌类过滤；requestDiscardSelection 选牌后走 discardCards 中央入口。
// - 目标选择走 optional-effect（向目标询问）：启用 = 选项 1（弃置一张装备牌，
//   乐进摸一张牌），不启用 = 选项 2（受到乐进造成的 1 点伤害）。
//   目标没有可弃置的装备牌（手牌/木牛内）时不询问，直接结算选项 2。
// - 伤害走 applyDamage 后补 resolveDeaths → resolveWinner →
//   advanceIfCurrentPlayerDead（目标是当前回合角色，可能死于自己结束阶段）。
//
// 已知限制：
// - 选项 1 的装备牌只能弃手牌/木牛流马内的装备牌：引擎无「从装备区选牌弃置」
//   接口（装备区只存牌类），目标只有已装备的装备时按无装备牌处理、直接受伤。
// - 基本牌成本可弃木牛流马内的基本牌（略宽于官方「弃置一张基本牌」的手牌口径）。

const SKILL_ID = "乐进/骁果";

/** 基本牌（引擎口径）：杀 / 火杀 / 雷杀 / 闪 / 桃 / 酒。 */
const BASIC_CARD_TYPES: ReadonlySet<string> = new Set(["杀", "火杀", "雷杀", "闪", "桃", "酒"]);

const basicSourcesOf = (ctx: SkillModuleCtx, player: Player): Array<CardSource & { card: Card }> =>
  ctx
    .buildUsableSources(player)
    .filter(
      (entry): entry is CardSource & { card: Card } =>
        entry.card !== undefined && BASIC_CARD_TYPES.has(entry.card.type),
    );

const equipSourcesOf = (ctx: SkillModuleCtx, player: Player): Array<CardSource & { card: Card }> =>
  ctx
    .buildUsableSources(player)
    .filter(
      (entry): entry is CardSource & { card: Card } =>
        entry.card !== undefined && ctx.isEquipCard(entry.card.type),
    );

export default {
  id: "骁果",
  displayName: "骁果",
  kind: "triggered",
  triggers: ["end_phase_start"],
  globalHook: true,
  optional: true,
  description:
    "其他角色的结束阶段，你可以弃置一张基本牌，然后该角色选择一项：1.弃置一张装备牌，你摸一张牌；2.受到你造成的1点伤害。",
  onTrigger: {
    end_phase_start: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const actor = payload.actor;
      if (!actor || !actor.alive) return;
      const holders = ctx.players.filter(
        (player) => player.alive && player.id !== actor.id && ctx.hasSkill(player, SKILL_ID),
      );
      for (const holder of holders) {
        if (!actor.alive) return;
        const basics = basicSourcesOf(ctx, holder);
        if (basics.length === 0) continue;
        if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) continue;
        const cost = await ctx.requestDiscardSelection(
          holder,
          1,
          `【骁果】：弃置一张基本牌，令 ${actor.name} 选择弃置装备牌或受到 1 点伤害`,
          basics,
        );
        const costCard = cost[0];
        if (!costCard) continue;
        await ctx.discardCards([costCard], holder, "弃置", logs);
        logs.push(
          `${holder.name} 发动【骁果】：弃置一张基本牌（${costCard.type}），令 ${actor.name} 选择一项`,
        );
        const equips = equipSourcesOf(ctx, actor);
        let discardEquip = false;
        if (equips.length > 0) {
          const choice = await ctx.decide({
            kind: "optional-effect",
            requestId: ctx.nextInteractionId(),
            playerId: actor.id,
            effect: "乐进/骁果弃置装备牌",
            reason: `【骁果】：弃置一张装备牌令 ${holder.name} 摸一张牌（是），还是受到 ${holder.name} 造成的 1 点伤害（否）？`,
          });
          discardEquip = choice.choice === "effect" && choice.enabled;
        }
        if (discardEquip) {
          const picked = await ctx.requestDiscardSelection(
            actor,
            1,
            `【骁果】：弃置一张装备牌，${holder.name} 摸一张牌`,
            equips,
          );
          const equipCard = picked[0];
          if (equipCard) {
            await ctx.discardCards([equipCard], actor, "弃置", logs);
            ctx.drawCards(holder.id, 1);
            logs.push(
              `${actor.name} 选择弃置一张装备牌（${equipCard.type}），${holder.name} 的【骁果】令其摸一张牌`,
            );
            continue;
          }
        }
        logs.push(`${actor.name} 选择受到 ${holder.name} 的【骁果】造成的 1 点伤害`);
        await ctx.applyDamage(holder, actor, 1, "骁果", logs);
        logs.push(...(await ctx.resolveDeaths()));
        logs.push(...ctx.resolveWinner());
        await ctx.advanceIfCurrentPlayerDead(logs);
      }
    },
  },
} satisfies SkillModule;
