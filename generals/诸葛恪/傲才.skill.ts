import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 傲才（诸葛恪）— 响应来源钩子。
//
// 规则（BWIKI 诸葛恪 OL 页逐字核对，现行版）：
// 当你于回合外需要使用或打出基本牌时，你可以观看牌堆顶的两张牌
// （若你没有手牌，则改为四张牌），并可以使用或打出其中的基本牌。
//
// 实现要点：
// - provide_response 钩子：引擎在需要响应时先放好手牌等基础来源，再发此触发点，
//   钩子可就地往 payload.responseSources push 额外来源。来源须带 viaSkill（防伪造凭据），
//   牌堆顶来源用 origin: "deck"（引擎在响应被选中时从牌堆顶取走该牌）。
// - 只响应基本牌：need 为 dodge（闪）/ slash（杀）/ peach（桃）时才补来源；
//   negate（无懈可击）是锦囊牌，不补。
// - 只在回合外：ctx.currentPlayer.id !== 持有者 id 时才补（自己的回合内不发动）。
// - 张数：持有者有手牌看两张，无手牌看四张（peekTopCards，不取走；未被使用的牌留在牌堆顶）。
// - 牌类映射：need dodge → 闪；slash → 杀/火杀/雷杀；peach → 桃。
// - 观看的牌在日志里点名（涉猎同口径；本引擎日志全局可见，属已知限制）。

const SKILL_ID = "诸葛恪/傲才";

const NEED_TYPES: Record<string, Set<string>> = {
  dodge: new Set(["闪"]),
  slash: new Set(["杀", "火杀", "雷杀"]),
  peach: new Set(["桃"]),
};

export default {
  id: "傲才",
  displayName: "傲才",
  kind: "triggered",
  label: "傲才（回合外需要使用或打出基本牌时，可用牌堆顶的基本牌响应）",
  description:
    "当你于回合外需要使用或打出基本牌时，你可以观看牌堆顶的两张牌（若你没有手牌，则改为四张牌），并可以使用或打出其中的基本牌。",
  triggers: ["provide_response"],
  onTrigger: {
    provide_response: (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const need = payload.need;
      if (!need) return;
      const wanted = NEED_TYPES[need];
      if (!wanted) return;
      const actor = payload.actor;
      if (!actor || !ctx.hasSkill(actor, SKILL_ID)) return;
      if (ctx.currentPlayer.id === actor.id) return;
      const count = actor.hand.length === 0 ? 4 : 2;
      const top = ctx.peekTopCards(count);
      const usable = top.filter((card) => wanted.has(card.type));
      if (usable.length === 0) return;
      const sources = payload.responseSources;
      if (!sources) return;
      for (const card of usable) {
        sources.push({
          sourceId: `deck:${card.id}`,
          origin: "deck",
          card,
          label: `牌堆顶${card.type}`,
          viaSkill: SKILL_ID,
        });
      }
      logs.push(
        `${actor.name} 发动【傲才】：观看牌堆顶的 ${count} 张牌，其中可用作${need === "dodge" ? "闪" : need === "slash" ? "杀" : "桃"}的有 ${usable.map((card) => card.type).join("、")}`,
      );
    },
  },
} satisfies SkillModule;
