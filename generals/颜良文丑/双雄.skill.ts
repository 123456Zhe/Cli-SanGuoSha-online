import type {
CardColor,
Player,
SkillConversion,
SkillEventPayload,
SkillModule,
SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 双雄（颜良文丑）— 触发技 + 当牌转换。
//
// 规则（经典版，360 国战武将分析与 DVG 1V1 资料互证）：
// 摸牌阶段，你可以放弃摸牌，改为进行一次判定，你获得此判定牌，
// 且此回合你的每张与该判定牌不同颜色的手牌均可当使用。
//
// 实现要点：
// - before_draw 钩子：询问是否发动；发动则 payload.drawCount = 0（放弃摸牌），
// 经 ctx.drawJudgmentCard 进行判定，把判定牌颜色记入 WeakMap（以本局 Player 为键），
// 再按 id 从弃牌堆取出判定牌交给持有者（判定牌入堆时已发 card_discarded，
// 若已被落英等技能取走则不获得）。
// - 当牌转换：声明两条转换（黑→决斗、红→决斗），canUseConversion 按转换对象区分——
// 记录色为红时只放行黑牌转换，为黑时只放行红牌转换；无记录（未发动/非本回合）不放行。
// 门控为纯只读（只读 WeakMap），枚举与结算各复算一次结果一致。
// - turn_start 钩子清除上一回合的记录，防止跨回合残留。
// - 判定牌颜色取判定结算后的最终牌（改判后的牌），与官方口径一致。

const SKILL_ID = "颜良文丑/双雄";

const judgeColors = new WeakMap<Player, CardColor>();

export default {
id: "双雄",
displayName: "双雄",
kind: "triggered",
triggers: ["turn_start", "before_draw", "end_phase_start"],
optional: true,
description:
"摸牌阶段，你可以放弃摸牌，改为进行一次判定，你获得此判定牌，且此回合你的每张与该判定牌不同颜色的手牌均可当【决斗】使用。",
conversions: [
{ from: { color: ["black"]}, to: "决斗"},
{ from: { color: ["red"]}, to: "决斗"},
],
canUseConversion: (
_ctx: SkillModuleCtx,
player: Player,
conversion: SkillConversion,
): boolean => {
const judged = judgeColors.get(player);
if (!judged || judged === "colorless") return false;
const fromColors = conversion.from.color?? [];
return fromColors.some((color) => color!== judged);
},
onTrigger: {
turn_start: async (
ctx: SkillModuleCtx,
payload: SkillEventPayload,
): Promise<void> => {
const actor = payload.actor;
if (actor && ctx.hasSkill(actor, SKILL_ID)) {
judgeColors.delete(actor);
ctx.setPublicStatus(actor, SKILL_ID, null);
}
},
end_phase_start: async (
ctx: SkillModuleCtx,
payload: SkillEventPayload,
): Promise<void> => {
const actor = payload.actor;
if (actor && ctx.hasSkill(actor, SKILL_ID)) {
judgeColors.delete(actor);
ctx.setPublicStatus(actor, SKILL_ID, null);
}
},
before_draw: async (
ctx: SkillModuleCtx,
payload: SkillEventPayload,
logs: string[],
): Promise<void> => {
const holder = payload.actor;
if (!holder) return;
if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
payload.drawCount = 0;
const card = await ctx.drawJudgmentCard("双雄", logs, holder);
if (!card) return;
judgeColors.set(holder, card.color);
ctx.setPublicStatus(holder, SKILL_ID, card.color === "red" ? "双雄·红" : "双雄·黑");
const index = ctx.discardPile.findIndex((item) => item.id === card.id);
let gained = false;
if (index >= 0) {
const [taken] = ctx.discardPile.splice(index, 1);
if (taken) {
holder.hand.push(taken);
gained = true;
}
}
logs.push(
`${holder.name} 发动【双雄】，放弃摸牌进行判定，结果为${card.color === "red" ? "红色" : "黑色"}${gained ? "，获得判定牌" : ""}，本回合异色手牌可当【决斗】使用`,
);
},
},
} satisfies SkillModule;
