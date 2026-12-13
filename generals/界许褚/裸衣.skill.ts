import type {
SkillEventPayload,
SkillModule,
SkillModuleCtx,
} from "../../../types/generals-pack.js";
import type { Player} from "../../../types/generals-pack.js";

// 裸衣（界许褚）— 触发技，摸牌阶段开始时展示牌堆顶三张牌。
//
// 规则（界限突破，BWIKI 许褚页）：
// 摸牌阶段开始时，你展示牌堆顶的三张牌，然后你可以：获得其中的基本牌、
// 武器牌或【决斗】，并放弃摸牌，然后直到你的下回合开始，你为伤害来源的
// 【杀】或【决斗】造成的伤害+1。
//
// 实现要点：
// - before_draw：先展示牌堆顶 3 张（drawTopCards 取出牌堆，不进手牌），
// 再用 optional-effect 二选一：获得其中基本牌/武器牌/【决斗】并放弃摸牌
// （drawCount=0）且获得增伤标记（是），或正常摸牌（否）。
// 未获得的展示牌直接置入弃牌堆（展示后入堆，不发 card_discarded，与
// 涯角/称象未获得的牌同口径）；选择正常摸牌时 3 张全部入堆（FAQ）。
// - 增伤标记用 WeakMap<Player, boolean>：turn_start 清除持有者旧标记
// （"直到你的下回合开始"；翻面跳过的回合不发 turn_start，标记保留，与 FAQ 一致）。
// - before_damage：伤害来源为持有者、标记存在、伤害牌为杀/火杀/雷杀/决斗
// 时 damage+1（决斗中许褚获胜造成伤害时同样+1，FAQ）。
// - 兵粮寸断跳过摸牌阶段时不发 before_draw，裸衣不生效（FAQ）。
// - 基本牌 = 杀/火杀/雷杀/闪/桃/酒；武器牌 = 包内 12 种武器集合（与界典韦/强袭同一写法）。
// - 无符合条件的展示牌时仍可选择获得增伤效果（FAQ："可以。但此时许褚在摸牌阶段无法获得任何牌"）。

const SKILL_ID = "界许褚/裸衣";

/** 武器牌类集合（与界典韦/强袭同一写法）。 */
const WEAPON_TYPES = new Set([
"诸葛连弩", "雌雄双股剑", "青釭剑", "寒冰剑", "银月枪", "古锭刀",
"丈八蛇矛", "青龙偃月刀", "贯石斧", "方天画戟", "麒麟弓", "朱雀羽扇",
]);

/** 基本牌类集合。 */
const BASIC_TYPES = new Set(["杀", "火杀", "雷杀", "闪", "桃", "酒"]);

/** 可被裸衣获得的展示牌：基本牌、武器牌或【决斗】。 */
const isEligible = (cardType: string): boolean =>
cardType === "决斗" || BASIC_TYPES.has(cardType) || WEAPON_TYPES.has(cardType);

/** 增伤牌类：杀/火杀/雷杀/决斗。 */
const isDamageBoostCard = (cardType: string | undefined): boolean =>
cardType === "杀" || cardType === "火杀" || cardType === "雷杀" || cardType === "决斗";

/** 增伤标记（持有者 -> 是否获得裸衣增伤），下回合开始时清除。 */
const damageBoost = new WeakMap<Player, boolean>();

export default {
id: "裸衣",
displayName: "裸衣",
kind: "triggered",
triggers: ["turn_start", "before_draw", "before_damage"],
optional: true,
description:
"摸牌阶段开始时，你展示牌堆顶的三张牌，然后你可以：获得其中的基本牌、武器牌或【决斗】，并放弃摸牌，然后直到你的下回合开始，你为伤害来源的【杀】或【决斗】造成的伤害+1。",
onTrigger: {
turn_start: (ctx: SkillModuleCtx, payload: SkillEventPayload): void => {
const holder = payload.actor;
if (!holder ||!ctx.hasSkill(holder, SKILL_ID)) return;
damageBoost.delete(holder);
ctx.setPublicStatus(holder, SKILL_ID, null);
},
before_draw: async (
ctx: SkillModuleCtx,
payload: SkillEventPayload,
logs: string[],
): Promise<void> => {
const holder = payload.actor;
if (!holder ||!ctx.hasSkill(holder, SKILL_ID)) return;
const shown = ctx.drawTopCards(3);
if (shown.length === 0) return;
const decision = await ctx.decide({
kind: "optional-effect",
requestId: ctx.nextInteractionId(),
playerId: holder.id,
effect: SKILL_ID,
reason: "裸衣：获得展示牌中的基本牌/武器牌/【决斗】并放弃摸牌（是），还是正常摸牌（否）？",
});
const take = decision.choice === "effect" && decision.enabled;
const kept = take? shown.filter((card) => isEligible(card.type)): [];
for (const card of kept) {
holder.hand.push(card);
}
for (const card of shown) {
if (!kept.includes(card)) {
ctx.discardPile.push(card);
}
}
if (take) {
payload.drawCount = 0;
damageBoost.set(holder, true);
ctx.setPublicStatus(holder, SKILL_ID, "裸衣·增伤");
logs.push(
`${holder.name} 发动【裸衣】，展示牌堆顶 ${shown.length} 张牌，获得其中 ${kept.length} 张并放弃摸牌，直到下回合开始杀/决斗伤害+1`,
);
} else {
logs.push(
`${holder.name} 的【裸衣】展示牌堆顶 ${shown.length} 张牌，其选择正常摸牌（展示牌置入弃牌堆）`,
);
}
},
before_damage: (
ctx: SkillModuleCtx,
payload: SkillEventPayload,
logs: string[],
): void => {
const holder = payload.source;
if (!holder ||!ctx.hasSkill(holder, SKILL_ID)) return;
if (!damageBoost.get(holder)) return;
if ((payload.damage?? 0) <= 0) return;
const cardType = payload.card?.type;
if (!isDamageBoostCard(cardType)) return;
payload.damage = (payload.damage?? 0) + 1;
logs.push(`${holder.name} 的【裸衣】生效，本次${cardType}伤害+1`);
},
},
} satisfies SkillModule;
