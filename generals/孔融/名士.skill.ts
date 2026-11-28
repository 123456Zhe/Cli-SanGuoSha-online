import type {
SkillEventPayload,
SkillModule,
SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 名士（孔融）— 触发技，before_damage。
//
// 规则（经典版，三国杀WIKI_BWIKI 孔融页）：
// 当你受到伤害时，若伤害来源的手牌数大于你，除非其弃置一张手牌，否则此伤害-1。
// （"手牌数大于你"按手牌数对你手牌数比较。）
//
// 实现要点：
// - before_damage 钩子：payload.target 为持有者、payload.source 为伤害来源、
// payload.damage 可改写（钩子后引擎按改写值结算，0 则不受伤）。
// - 来源的"弃置一张手牌"是其自愿选择：用 shouldActivateOptionalEffect 向来源询问，
// 同意则其经 requestDiscardSelection 自选一张牌弃置（走 discardCards 入堆），伤害不变；
// 不同意或无手牌则 payload.damage -= 1。
// - 来源为自己（如自伤）或无来源（闪电等）时不触发。

const SKILL_ID = "孔融/名士";

export default {
id: "名士",
displayName: "名士",
kind: "triggered",
triggers: ["before_damage"],
optional: true,
description:
"当你受到伤害时，若伤害来源的手牌数大于你，除非其弃置一张手牌，否则此伤害-1。",
onTrigger: {
before_damage: async (
ctx: SkillModuleCtx,
payload: SkillEventPayload,
logs: string[],
): Promise<void> => {
const holder = payload.target;
const source = payload.source;
if (!holder ||!source) return;
if (source.id === holder.id) return;
if ((payload.damage?? 0) <= 0) return;
if (source.hand.length <= holder.hand.length) return;
const willing =
source.hand.length > 0 &&
(await ctx.shouldActivateOptionalEffect(source, SKILL_ID));
if (willing) {
const discarded = await ctx.requestDiscardSelection(
source,
1,
"名士",
);
if (discarded.length > 0) {
await ctx.discardCards(discarded, source, "弃置", logs);
logs.push(
`${source.name} 弃置一张手牌，${holder.name} 的【名士】未减伤`,
);
return;
}
}
payload.damage = (payload.damage?? 0) - 1;
logs.push(
`${holder.name} 发动【名士】，本次伤害-1（来源手牌 ${source.hand.length} 大于其手牌 ${holder.hand.length}）`,
);
},
},
} satisfies SkillModule;
