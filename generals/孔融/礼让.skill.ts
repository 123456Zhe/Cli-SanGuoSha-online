import type {
SkillEventPayload,
SkillModule,
SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 礼让（孔融）— 触发技，card_discarded（仅自身弃置）。
//
// 规则（经典版，三国杀WIKI_BWIKI 孔融页）：
// 当你的牌因弃置而置入弃牌堆时，你可以将其中任意张牌交给其他角色。
//
// 实现要点：
// - card_discarded 钩子：payload.actor 为牌的原主（即持有者本人时才处理）、
// reason 为"弃置"才处理（判定入堆不算）；逐张触发，逐张询问是否发动，
// 故"任意张"自然成立。
// - 发动后按 id 从 ctx.discardPile 取出该牌，交给其他角色（push 进其手牌）。
// - 交给谁：引擎无"选一名角色"交互，自动交给手牌最少的其他存活角色
// （同数取 id 最小者），已写入 general.md 已知限制。
// - 依赖 Phase 10 引擎：card_discarded 触发点 + discardCards 中央入口；旧引擎上不触发。

const SKILL_ID = "孔融/礼让";

export default {
id: "礼让",
displayName: "礼让",
kind: "triggered",
triggers: ["card_discarded"],
optional: true,
description: "当你的牌因弃置而置入弃牌堆时，你可以将其中任意张牌交给其他角色。",
onTrigger: {
card_discarded: async (
ctx: SkillModuleCtx,
payload: SkillEventPayload,
logs: string[],
): Promise<void> => {
if (payload.reason!== "弃置") return;
const holder = payload.actor;
const card = payload.card;
if (!holder ||!card) return;
if (!ctx.hasSkill(holder, SKILL_ID)) return;
const index = ctx.discardPile.findIndex((item) => item.id === card.id);
if (index < 0) return;
const others = ctx.players.filter(
(p) => p.alive && p.id!== holder.id,
);
if (others.length === 0) return;
if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
const recipient = [...others].sort(
(a, b) =>
a.hand.length - b.hand.length || a.id.localeCompare(b.id),
)[0];
if (!recipient) return;
const [taken] = ctx.discardPile.splice(index, 1);
if (!taken) return;
recipient.hand.push(taken);
logs.push(
`${holder.name} 发动【礼让】，将一张弃置的牌交给 ${recipient.name}`,
);
},
},
} satisfies SkillModule;
