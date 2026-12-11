import type { SkillModule, SkillModuleCtx } from "../../../types/generals-pack.js";

// 酣战（界太史慈）— 触发技，拼点相关。
//
// 规则（OL 界限突破 2020 版；萌娘百科 太史慈页逐字核对）：
// 当你与其他角色拼点或其他角色与你拼点时，你可以令其改为用随机一张手牌拼点。
// 当你拼点后，你可以获得其中点数最大的【杀】。
// 规则集细化：①拼点时令对方随机选牌；②拼点结果确定后，你可获得你与其拼点的牌中
// 所有原始点数最大的【杀】。
//
// 实现要点：
// - ① 引擎的 ctx.pindian 本就双方各随机亮一张手牌，无需额外代码（天然满足）。
// - ② 钩子监听 Phase 11 的 `pindian_resolved`（拼点牌已交给赢家；payload.actor 为
//   发起者，payload.target 为另一方，payload.winner 为赢家，
//   payload.initiatorCard / payload.targetCard 为双方亮出的拼点牌）。
//   持有者已是赢家时两张拼点牌已在其手牌里，无需再取；持有者落败时，从赢家手牌里
//   按 id 取走其中点数最大的【杀】（并列最大点数的【杀】全取；两张拼点牌都不是
//   【杀】时什么也不取）。取牌走 removeHandCardAt（触发 hand_card_lost），
//   再 push 进持有者手牌。
// - 拼点牌点数按原始点数（rank）比较；【杀】含杀/火杀/雷杀三种。

const SKILL_ID = "界太史慈/酣战";

const isSlashCard = (type: string): boolean =>
  type === "杀" || type === "火杀" || type === "雷杀";

export default {
  id: "酣战",
  displayName: "酣战",
  kind: "triggered",
  triggers: ["pindian_resolved"],
  description:
    "当你与其他角色拼点或其他角色与你拼点时，你可以令其改为用随机一张手牌拼点。当你拼点后，你可以获得其中点数最大的【杀】。",
  onTrigger: {
    pindian_resolved: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const holder = [payload.actor, payload.target].find(
        (player) => player !== undefined && player !== null && ctx.hasSkill(player, SKILL_ID),
      );
      if (!holder || !payload.winner || !payload.initiatorCard || !payload.targetCard) return;
      // 持有者已是赢家：两张拼点牌已在其手牌里，无需再取。
      if (payload.winner.id === holder.id) return;
      const slashes = [payload.initiatorCard, payload.targetCard].filter((card) =>
        isSlashCard(card.type),
      );
      if (slashes.length === 0) return;
      const maxRank = Math.max(...slashes.map((card) => card.rank));
      const take = slashes.filter((card) => card.rank === maxRank);
      for (const card of take) {
        const index = payload.winner.hand.findIndex((item) => item.id === card.id);
        if (index < 0) continue;
        const removed = await ctx.removeHandCardAt(payload.winner, index, logs);
        if (!removed) continue;
        holder.hand.push(removed);
        logs.push(
          `${holder.name} 的【酣战】：获得拼点牌中点数最大的【杀】${removed.type}（点数 ${removed.rank}）`,
        );
      }
    },
  },
} satisfies SkillModule;
