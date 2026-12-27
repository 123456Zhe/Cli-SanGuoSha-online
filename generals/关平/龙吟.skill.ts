import type {
  Player,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 龙吟（关平）— 触发技，他人（或自己）出牌阶段使用【杀】时弃牌令其不计次数。
//
// 规则（一将成名2013 身份局，Fandom 关平页逐字核对，蜀/男/4体力，
// YJ.SHU 028，称号「忠臣孝子」；2V2/文和乱武版仅措辞微差未采用）：
// 一名角色于其出牌阶段内使用【杀】时，你可以弃置一张牌，令此【杀】
// 不计入出牌阶段的使用次数，然后若此【杀】为红色，你摸一张牌。
//
// 实现要点：
// - card_used 全局钩子（结算前拦截点）：actor 为当前回合角色、阶段为
//   出牌阶段、reason="使用"、牌类为杀/火杀/雷杀时，逐个询问存活的
//   龙吟持有者（多名持有者可依次发动，与官方一致）。
// - 「不计入次数」经 ctx.addSlashBonus 登记 uncountedIf 谓词（按牌 id
//   精确匹配本次杀）：card_used 在引擎记杀次数（noteSlashUsed）之前
//   发出，谓词命中时该杀不记次；快照 statuses 派生「杀不计次数（条件）」。
// - 弃置成本走 requestDiscardAnyCard（官方「弃置一张牌」含装备区：
//   手牌 + 木牛流马内牌 + 装备区；allowPass 放弃则不发动、无效果）。
// - 红色杀摸牌在弃置结算后进行（官方「然后」顺序）。
//
// 已知限制：
// - 当牌转换的杀（如武圣红牌当杀）与「视为使用」的杀（天义/陷嗣等）
//   不发 card_used，龙吟不触发；丈八蛇矛两张牌当杀同理。
// - 青龙偃月刀追杀等本来就不计次数的杀，引擎不发 card_used，
//   官方 FAQ 允许龙吟发动，本实现不触发。

const SKILL_ID = "关平/龙吟";
const SLASH_TYPES: ReadonlySet<string> = new Set(["杀", "火杀", "雷杀"]);

export default {
  id: "龙吟",
  displayName: "龙吟",
  kind: "triggered",
  optional: true,
  globalHook: true,
  triggers: ["card_used"],
  description:
    "一名角色于其出牌阶段内使用【杀】时，你可以弃置一张牌，令此【杀】不计入出牌阶段的使用次数，然后若此【杀】为红色，你摸一张牌。",
  onTrigger: {
    card_used: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const actor = payload.actor;
      const card = payload.card;
      if (!actor || !actor.alive || !card) return;
      if (payload.reason !== "使用" || !SLASH_TYPES.has(card.type)) return;
      if (ctx.phase !== "出牌阶段" || ctx.currentPlayer.id !== actor.id) return;
      const holders = ctx.players.filter(
        (player: Player) =>
          player.alive &&
          ctx.hasSkill(player, SKILL_ID) &&
          ctx.buildAnyDiscardSources(player).length > 0,
      );
      for (const holder of holders) {
        if (!holder.alive || !actor.alive) return;
        if (ctx.buildAnyDiscardSources(holder).length === 0) continue;
        if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) continue;
        const discarded = await ctx.requestDiscardAnyCard(
          holder,
          `【龙吟】：弃置一张牌，令 ${actor.name} 的此【${card.type}】不计入出牌阶段的使用次数`,
          logs,
          true,
        );
        if (!discarded) continue;
        const slashId = card.id;
        ctx.addSlashBonus(actor, {
          uncountedIf: (used) => used?.id === slashId,
        });
        let drawn = 0;
        if (card.color === "red") {
          drawn = ctx.drawCards(holder.id, 1);
        }
        logs.push(
          `${holder.name} 发动【龙吟】：弃置一张牌（${discarded.type}），${actor.name} 的此【${card.type}】不计入出牌阶段的使用次数${card.color === "red" ? `，此【杀】为红色，摸了 ${drawn} 张牌` : ""}`,
        );
      }
    },
  },
} satisfies SkillModule;
