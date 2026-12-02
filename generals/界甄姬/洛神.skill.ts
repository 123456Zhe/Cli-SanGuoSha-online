import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 洛神（界甄姬）— 准备阶段触发技。
//
// 规则（Fandom 甄姬页，界限突破·2020珍藏版）：
// 准备阶段，你可以进行判定，若结果为黑色，你获得之并可以重复此流程。
//
// 实现要点：
// - 触发点用 prepare_phase_start（官方回合流程的第一阶段，在判定阶段之前）：
//   与内置洛神的 turn_start 口径不同——内置版在延时锦囊判定之后才发动，
//   而 FAQ 明确"洛神是回合开始阶段的技能，如果进入判定阶段，就视为放弃发动洛神"，
//   故本包用准备阶段触发点，时序与 FAQ 一致；发动后获得的无懈可击可用于抵销
//   本回合判定区的延时锦囊（FAQ 亦确认可以）。
// - 判定用 ctx.drawCard() 直接翻牌堆顶（与内置洛神同口径），不走 drawJudgmentCard：
//   黑色直接进手牌（不经过弃牌堆，落英不能获得，与 FAQ"曹植不会获得甄姬的梅花洛神牌"一致）；
//   红色直接置入弃牌堆（不发 card_discarded）；鬼才/鬼道不能改判洛神判定（与内置同口径）。
// - 先问一次是否发动，发动后黑色循环、红色停止（与内置洛神同口径）；
//   翻面时不发动（回合将被跳过）。

const SKILL_ID = "界甄姬/洛神";

const SUIT_NAMES = { heart: "红桃", diamond: "方片", club: "梅花", spade: "黑桃", none: "无花色" } as const;

export default {
  id: "洛神",
  displayName: "洛神",
  kind: "triggered",
  description:
    "准备阶段，你可以进行判定，若结果为黑色，你获得之并可以重复此流程。",
  triggers: ["prepare_phase_start"],
  optional: true,
  onTrigger: {
    prepare_phase_start: async (
      ctx: SkillModuleCtx,
      payload: { actor?: Player },
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      if (holder.faceDown) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      let gained = 0;
      while (true) {
        const card = ctx.drawCard();
        if (!card) {
          logs.push(`${holder.name} 发动【洛神】失败：牌堆为空`);
          break;
        }
        if (card.color === "black") {
          holder.hand.push(card);
          gained += 1;
          logs.push(
            `${holder.name} 发动【洛神】：判定${SUIT_NAMES[card.suit]}${card.rank} ${card.type}（黑色），获得之`,
          );
          continue;
        }
        ctx.discardPile.push(card);
        logs.push(
          `${holder.name} 发动【洛神】：判定${SUIT_NAMES[card.suit]}${card.rank} ${card.type}（红色），停止判定`,
        );
        break;
      }
      if (gained > 0) logs.push(`${holder.name} 的【洛神】生效，共获得 ${gained} 张牌`);
    },
  },
} satisfies SkillModule;
