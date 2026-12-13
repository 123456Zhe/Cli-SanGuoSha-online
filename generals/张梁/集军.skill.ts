// 集军（张梁）— 触发技，card_used（仅"使用"、仅出牌阶段）。
//
// 规则（2024珍藏版，三国杀 Wiki Fandom 张梁页）：
// 当你于出牌阶段内使用武器牌或非装备牌指定你为目标后，你可以进行判定，
// 然后当此生效的判定牌进入弃牌堆后，你可以将之置于武将牌上，称为"方"。
//
// 实现要点：
// - 触发点 `card_used`（Phase 7 起全体用牌必经 resolveUsedCard，装备牌也会发，
//   targets 为空数组；转换当牌同样走 resolveUsedCard，故转换出的牌也覆盖）。
//   只认 reason="使用"（"打出"的响应牌不算"使用"）；ctx.phase 须为"出牌阶段"。
// - 两类触发情形：① 牌类在武器集合内（"使用武器牌"）；② 非装备牌且 targets 含自己
//   （"非装备牌指定你为目标"，含铁索连环指定自己、五谷丰登/桃园结义/闪电等以自己
//   为目标之一的牌，按字面口径一并覆盖）。
// - 武器判定走包内硬编码的 12 种武器集合，与界典韦/强袭同一写法（ctx 未暴露
//   isWeaponCard，引擎新增武器须同步，见 general.md）。
// - 判定经 ctx.drawJudgmentCard，判定牌入堆后按 id 从 ctx.discardPile 取出置为"方"
//   （与双雄同一取牌方式；若已被落英等技能先取走则不得"方"）。
// - 时序收窄：card_used 为结算前触发点，判定发生在用牌结算之前（装备武器时判定
//   先于实际装备），与官方"使用后"有细微时序差，见 general.md。

import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";
import { addFang, getFang, syncFangStatus } from "./fang-state.js";

const SKILL_ID = "张梁/集军";

/** 武器牌类集合（与界典韦/强袭同一写法；见文件头注释）。 */
const WEAPON_TYPES = new Set([
  "诸葛连弩", "雌雄双股剑", "青釭剑", "寒冰剑", "银月枪", "古锭刀",
  "丈八蛇矛", "青龙偃月刀", "贯石斧", "方天画戟", "麒麟弓", "朱雀羽扇",
]);

export default {
  id: "集军",
  displayName: "集军",
  kind: "triggered",
  triggers: ["card_used"],
  optional: true,
  description:
    "当你于出牌阶段内使用武器牌或非装备牌指定你为目标后，你可以进行判定，然后当此生效的判定牌进入弃牌堆后，你可以将之置于武将牌上，称为“方”。",
  onTrigger: {
    card_used: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      if (payload.reason !== "使用") return;
      if (ctx.phase !== "出牌阶段") return;
      const holder = payload.actor;
      const card = payload.card;
      if (!holder || !card) return;
      if (!ctx.hasSkill(holder, SKILL_ID)) return;
      const isWeapon = WEAPON_TYPES.has(card.type);
      const targetsSelf =
        !ctx.isEquipCard(card.type) &&
        (payload.targets ?? []).some((target) => target.id === holder.id);
      if (!isWeapon && !targetsSelf) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const judged = await ctx.drawJudgmentCard("集军", logs, holder);
      if (!judged) return;
      const index = ctx.discardPile.findIndex((item) => item.id === judged.id);
      if (index < 0) {
        logs.push(
          `${holder.name} 发动【集军】，判定结果为${judged.type}，判定牌已被其他技能取走，未能获得“方”`,
        );
        return;
      }
      const [taken] = ctx.discardPile.splice(index, 1);
      if (!taken) return;
      addFang(holder, taken);
      syncFangStatus(ctx, holder);
      const pile = getFang(holder);
      logs.push(
        `${holder.name} 发动【集军】，判定结果为${taken.type}（${taken.rank}点），将其置于武将牌上称为“方”（当前${pile.length}张：${pile.map((item) => `${item.type}${item.rank}`).join("、")}）`,
      );
    },
  },
} satisfies SkillModule;
