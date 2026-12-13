// 方统（张梁）— 触发技，end_phase_start（仅自己回合的结束阶段）。
//
// 规则（2024珍藏版，三国杀 Wiki Fandom 张梁页）：
// 结束阶段，若你有"方"，则你可以弃置一张牌，然后移去至少一张"方"，
// 若此牌与你以此法移去的所有"方"的点数之和为36，则你对一名其他角色造成3点雷电伤害。
//
// 实现要点：
// - 触发点 `end_phase_start`，payload.actor 即当前回合玩家，只在持有者自己的
//   结束阶段判定（与群杜预三陈同一口径）。
// - 只有存在「弃一张手牌 + 一组"方"」点数和恰为 36 的打法时才询问发动（子集求和
//   回溯，确定性：按点数升序），否则静默不发动，避免白白弃牌耗方。
// - 弃牌与"方"子集、伤害目标均为自动挑选（引擎无"选一名角色"交互，触发技自动挑
//   是既定做法；子集自动挑选与界曹冲/称象同一口径）：弃牌选可凑 36 中点数最小的
//   手牌；"方"子集按点数升序回溯取第一组解；伤害目标取体力最低的其他存活角色
//   （同数取 id 最小者）。
// - 弃置的手牌走 removeHandCardAt + discardCards 中央入口（落英可监听）；移去的
//   "方"直接 push 进弃牌堆（不是"弃置"，不发 card_discarded，与称象未获得的牌同口径）。
// - 伤害走 ctx.applyDamage（damageKind "thunder"），随后自行 resolveDeaths →
//   resolveWinner → advanceIfCurrentPlayerDead（与界典韦/强袭同一收尾）。

import type {
  Card,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";
import { getFang, removeFang, syncFangStatus } from "./fang-state.js";

const SKILL_ID = "张梁/方统";

/** 子集求和：从方牌中找一组点数之和恰好为 target 的牌；无解返回 null。 */
const findSubset = (cards: Card[], target: number): Card[] | null => {
  const sorted = [...cards].sort(
    (a, b) => a.rank - b.rank || a.id.localeCompare(b.id),
  );
  const picked: Card[] = [];
  const dfs = (index: number, rest: number): boolean => {
    if (rest === 0) return true;
    if (index >= sorted.length || rest < 0) return false;
    const card = sorted[index];
    if (!card) return false;
    picked.push(card);
    if (dfs(index + 1, rest - card.rank)) return true;
    picked.pop();
    return dfs(index + 1, rest);
  };
  return dfs(0, target) ? picked : null;
};

export default {
  id: "方统",
  displayName: "方统",
  kind: "triggered",
  triggers: ["end_phase_start"],
  optional: true,
  description:
    "结束阶段，若你有“方”，则你可以弃置一张牌，然后移去至少一张“方”，若此牌与你以此法移去的所有“方”的点数之和为36，则你对一名其他角色造成3点雷电伤害。",
  onTrigger: {
    end_phase_start: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !holder.alive) return;
      if (!ctx.hasSkill(holder, SKILL_ID)) return;
      const pile = getFang(holder);
      if (pile.length === 0) return;
      const options = holder.hand
        .map((card) => ({ card, subset: findSubset(pile, 36 - card.rank) }))
        .filter(
          (option): option is { card: Card; subset: Card[] } =>
            option.subset !== null,
        )
        .sort(
          (a, b) => a.card.rank - b.card.rank || a.card.id.localeCompare(b.card.id),
        );
      const best = options[0];
      if (!best) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const index = holder.hand.findIndex((item) => item.id === best.card.id);
      if (index < 0) return;
      const discarded = await ctx.removeHandCardAt(holder, index);
      if (!discarded) return;
      await ctx.discardCards([discarded], holder, "弃置", logs);
      const taken = removeFang(
        holder,
        best.subset.map((item) => item.id),
      );
      for (const item of taken) {
        ctx.discardPile.push(item);
      }
      syncFangStatus(ctx, holder);
      const sum =
        discarded.rank + taken.reduce((total, item) => total + item.rank, 0);
      const others = ctx.players.filter(
        (candidate) => candidate.alive && candidate.id !== holder.id,
      );
      const target = [...others].sort(
        (a, b) => a.hp - b.hp || a.id.localeCompare(b.id),
      )[0];
      if (!target) {
        logs.push(
          `${holder.name} 发动【方统】，弃置${discarded.type}并移去${taken.length}张“方”（点数和 ${sum}），但场上没有其他角色`,
        );
        return;
      }
      logs.push(
        `${holder.name} 发动【方统】，弃置${discarded.type}（${discarded.rank}点）并移去${taken.length}张“方”${taken.map((item) => `${item.type}${item.rank}`).join("、")}（点数和 ${sum}），对${target.name}造成 3 点雷电伤害`,
      );
      await ctx.applyDamage(holder, target, 3, "方统", logs, undefined, "thunder");
      logs.push(...(await ctx.resolveDeaths()));
      logs.push(...ctx.resolveWinner());
      await ctx.advanceIfCurrentPlayerDead(logs);
    },
  },
} satisfies SkillModule;
