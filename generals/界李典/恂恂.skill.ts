import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 恂恂（界李典）— 触发技，摸牌阶段开始时。
//
// 规则（Fandom 李典页，2020珍藏版）：
// 摸牌阶段开始时，你可以观看牌堆顶的四张牌，然后将其中的两张牌置于牌堆顶，
// 将其馀的牌置于牌堆底。
//
// 实现要点：
// - 触发点用 before_draw（摸牌阶段开始前发出，drawCount 不动——2020版不放弃摸牌，
//   整理完牌堆顶后正常摸牌）；与界限突破版（放弃摸牌、获得其中两张）不同，
//   本包用 2020珍藏版（与界郭嘉/界甄姬的取版口径一致）。
// - 选牌复用观星的 choose-discard 循环：每次选 1 张置于牌堆顶，选满 2 张为止；
//   中途放弃则把 4 张按原序放回牌堆顶（等于没发动过，不改变牌堆状态）。
// - 日志只记张数不点名：牌堆顶/底的牌面是隐藏信息（与心战同口径）。
// - 置顶顺序为挑选顺序（先选的在上）；置底保留原有相对顺序。
// - 牌堆不足 4 张时能看几张看几张（drawTopCards 在牌堆空时自动洗弃牌堆）；
//   不足 2 张则有多少置顶多少。

const SKILL_ID = "界李典/恂恂";

const SUIT_NAMES = { heart: "红桃", diamond: "方片", club: "梅花", spade: "黑桃", none: "无花色" } as const;

export default {
  id: "恂恂",
  displayName: "恂恂",
  kind: "triggered",
  description:
    "摸牌阶段开始时，你可以观看牌堆顶的四张牌，然后将其中的两张牌置于牌堆顶，将其馀的牌置于牌堆底。",
  triggers: ["before_draw"],
  optional: true,
  onTrigger: {
    before_draw: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const revealed = ctx.drawTopCards(4);
      if (revealed.length === 0) {
        logs.push(`${holder.name} 发动【恂恂】失败：牌堆为空`);
        return;
      }
      const keepCount = Math.min(2, revealed.length);
      const kept: typeof revealed = [];
      const remaining = [...revealed];
      while (kept.length < keepCount) {
        const sources = remaining.map((card) => ({
          sourceId: `xunxun:${card.id}`,
          origin: "hand" as const,
          card,
          label: `${SUIT_NAMES[card.suit]}${card.rank} ${card.type}`,
        }));
        const decision = await ctx.decide({
          kind: "choose-discard",
          requestId: ctx.nextInteractionId(),
          playerId: holder.id,
          reason: `【恂恂】：选择置于牌堆顶的牌（还需选 ${keepCount - kept.length} 张）`,
          sources,
          count: 1,
          allowPass: true,
          passLabel: "放弃置牌",
        });
        if (decision.choice !== "card") break;
        const picked = remaining.find(
          (card) => card.id === decision.sourceId.slice("xunxun:".length),
        );
        if (!picked) break;
        remaining.splice(remaining.indexOf(picked), 1);
        kept.push(picked);
      }
      if (kept.length < keepCount) {
        ctx.placeCardsOnTop(revealed);
        logs.push(`${holder.name} 发动【恂恂】，放弃置牌，牌堆顶恢复原样`);
        return;
      }
      ctx.placeCardsOnTop(kept);
      ctx.placeCardsOnBottom(remaining);
      logs.push(
        `${holder.name} 发动【恂恂】，观看牌堆顶 ${revealed.length} 张牌，将 ${kept.length} 张置于牌堆顶、其余 ${remaining.length} 张置于牌堆底`,
      );
    },
  },
} satisfies SkillModule;
