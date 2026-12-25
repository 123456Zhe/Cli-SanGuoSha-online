import type {
  Card,
  CardSource,
  Player,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 狂斧（潘凤）— 触发技，使用【杀】造成伤害后夺取/弃置目标装备。
//
// 规则（身份局/桌游志39期，Fandom 潘凤页逐字核对，群/男/4体力，
// SP 029，称号「联军上将」；斗地主2020版与无双上将版未采用）：
// 当你使用【杀】对目标角色造成伤害后，你可以将其装备区里的一张牌
// 置入你的装备区或弃置之。
//
// 实现要点：
// - after_damage 钩子：payload.source 为持有者、payload.target 为受伤者、
//   payload.reason === "杀" 才触发（决斗/南蛮/技能伤害不触发；火杀/雷杀
//   的 reason 同为"杀"，与耀武同口径）。目标无装备或已濒死/阵亡时不询问。
// - 选装备走 choose-discard 交互（来源为目标装备区各栏，allowPass 可放弃
//   发动）；置入/弃置二选一走 optional-effect（是=置入自己的装备区，
//   否=弃置之）。
// - 装备区只存牌类：移动时直接改写双方装备栏（与夺刀同口径）；置入时
//   持有者原装备被替换、重建牌实体走 discardCards 置入弃牌堆；弃置时
//   重建牌实体走 discardCards（actor 为目标）。木牛流马移动时其内牌
//   一并转移，被替换/被弃置的木牛内牌一并置入弃牌堆。
//
// 已知限制：
// - 直接改写装备栏不发 equip_lost 触发点（枭姬/旋风不联动，与夺刀同口径）。
// - 目标濒死（体力<=0 未结算）或阵亡时不发动；官方在目标被救回后仍可
//   结算的时序引擎无法表达。
// - 重建的装备牌为无色/无花色/点数0（装备区不存牌实体，与夺刀同口径）。

const SKILL_ID = "潘凤/狂斧";

type EquipSlot = "weapon" | "armor" | "defenseHorse" | "attackHorse" | "treasure";
const SLOTS: EquipSlot[] = ["weapon", "armor", "defenseHorse", "attackHorse", "treasure"];

const slotValue = (player: Player, slot: EquipSlot): string | null =>
  (player as unknown as Record<EquipSlot, string | null>)[slot];

const setSlot = (player: Player, slot: EquipSlot, value: string | null): void => {
  (player as unknown as Record<EquipSlot, string | null>)[slot] = value;
};

const rebuild = (ctx: SkillModuleCtx, type: string): Card => ({
  id: `狂斧-${type}-${ctx.nextInteractionId()}`,
  type: type as Card["type"],
  color: "colorless",
  suit: "none",
  rank: 0,
});

export default {
  id: "狂斧",
  displayName: "狂斧",
  kind: "triggered",
  optional: true,
  triggers: ["after_damage"],
  description:
    "当你使用【杀】对目标角色造成伤害后，你可以将其装备区里的一张牌置入你的装备区或弃置之。",
  onTrigger: {
    after_damage: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.source;
      const target = payload.target;
      if (!holder || !holder.alive || !ctx.hasSkill(holder, SKILL_ID)) return;
      if (!target || target.id === holder.id || !target.alive || target.hp <= 0) return;
      if (payload.reason !== "杀" || (payload.damage ?? 0) <= 0) return;
      const equipped = SLOTS.filter((slot) => slotValue(target, slot) !== null);
      if (equipped.length === 0) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const sources: CardSource[] = equipped.map((slot) => {
        const type = slotValue(target, slot) as string;
        return {
          sourceId: `kuangfu:${slot}`,
          origin: "equip" as const,
          card: rebuild(ctx, type),
          label: `${target.name} 装备区的${type}`,
        };
      });
      const pick = await ctx.decide({
        kind: "choose-discard",
        requestId: ctx.nextInteractionId(),
        playerId: holder.id,
        reason: `【狂斧】：选择 ${target.name} 装备区里的一张牌`,
        sources,
        count: 1,
        allowPass: true,
        passLabel: "放弃发动",
      });
      if (pick.choice !== "card") return;
      const slot = pick.sourceId.replace("kuangfu:", "") as EquipSlot;
      if (!SLOTS.includes(slot)) return;
      const type = slotValue(target, slot);
      if (!type) return;
      const choice = await ctx.decide({
        kind: "optional-effect",
        requestId: ctx.nextInteractionId(),
        playerId: holder.id,
        effect: "潘凤/狂斧置入装备区",
        reason: `【狂斧】：将 ${target.name} 的${type}置入你的装备区（是），还是弃置之（否）？`,
      });
      const move = choice.choice === "effect" && choice.enabled;
      setSlot(target, slot, null);
      if (!move) {
        if (slot === "treasure" && target.treasureCards.length > 0) {
          const stored = [...target.treasureCards];
          target.treasureCards = [];
          await ctx.discardCards(stored, target, "弃置", logs);
        }
        await ctx.discardCards([rebuild(ctx, type)], target, "弃置", logs);
        logs.push(`${holder.name} 发动【狂斧】：弃置 ${target.name} 装备区的${type}`);
        return;
      }
      const replaced = slotValue(holder, slot);
      const targetStored = slot === "treasure" ? [...target.treasureCards] : [];
      if (slot === "treasure") target.treasureCards = [];
      if (replaced) {
        if (slot === "treasure" && holder.treasureCards.length > 0) {
          const stored = [...holder.treasureCards];
          holder.treasureCards = [];
          await ctx.discardCards(stored, holder, "弃置", logs);
        }
        await ctx.discardCards([rebuild(ctx, replaced)], holder, "弃置", logs);
        logs.push(`${holder.name} 的${replaced}被替换，置入弃牌堆`);
      }
      setSlot(holder, slot, type);
      if (slot === "treasure") holder.treasureCards = targetStored;
      logs.push(
        `${holder.name} 发动【狂斧】：将 ${target.name} 装备区的${type}置入自己的装备区`,
      );
    },
  },
} satisfies SkillModule;
