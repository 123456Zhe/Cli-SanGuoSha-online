import type {
  Player,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 蒺藜（沙摩柯）— 触发技，一回合内用/打第 X 张牌时摸 X 张。
//
// 规则（身份局 SP 2019版，技能同君临天下·变2017版，萌娘百科沙摩柯页
// 逐字核对，蜀/男/4体力，SP.SHU 020，称号「五溪蛮夷」；珍藏封印2025版
// 「出牌阶段内限一次」与欢乐杀版未采用）：
// 当你于一回合内使用或打出第X张牌时，你可以摸X张牌（X为你的攻击范围）。
//
// 实现要点：
// - card_used 钩子计数：使用（reason="使用"）与打出（reason="打出"）都计，
//   含他人回合内打出的响应牌；计数按「当前回合」走，turn_start 全局钩子
//   清零全部持有者（globalHook 保证每个回合开始都收到）。
// - X 取触发当下的攻击范围 ctx.getAttackRange（无武器为1）；使用武器牌时
//   card_used 在装备结算前发出，按旧武器攻击范围结算，与官方时序一致。
// - 计数恰等于 X 时询问发动（optional），同意摸 X 张；放弃后本回合计数
//   继续累加，不会因同一张牌重复询问。攻击范围变化后计数可能再次等于
//   新 X（如先以范围1在第1张摸1、再装范围3武器后第3张再摸3），官方允许。
// - 公开状态：计数进度经 setPublicStatus 登记（快照 statuses 可见），
//   结束阶段开始与回合开始时清除。
//
// 已知限制：
// - 技能「视为使用」的牌（如视为使用【杀】）不发 card_used，不计入蒺藜计数。
// - 摸牌在该牌结算前进行（card_used 为结算前拦截点），与官方「使用时」
//   时序一致，但摸到的牌不能用于本次响应/结算的选择。

const SKILL_ID = "沙摩柯/蒺藜";

/** 本回合内持有者使用/打出的牌数（持有者 -> 计数），回合开始时清零。 */
const usedCount = new WeakMap<Player, number>();

export default {
  id: "蒺藜",
  displayName: "蒺藜",
  kind: "triggered",
  optional: true,
  globalHook: true,
  triggers: ["turn_start", "card_used", "end_phase_start"],
  description:
    "当你于一回合内使用或打出第X张牌时，你可以摸X张牌（X为你的攻击范围）。",
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx): void => {
      for (const player of ctx.players) {
        if (!ctx.hasSkill(player, SKILL_ID)) continue;
        usedCount.delete(player);
        ctx.setPublicStatus(player, SKILL_ID, null);
      }
    },
    end_phase_start: (ctx: SkillModuleCtx): void => {
      for (const player of ctx.players) {
        if (!ctx.hasSkill(player, SKILL_ID)) continue;
        ctx.setPublicStatus(player, SKILL_ID, null);
      }
    },
    card_used: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !holder.alive || !ctx.hasSkill(holder, SKILL_ID)) return;
      const count = (usedCount.get(holder) ?? 0) + 1;
      usedCount.set(holder, count);
      const range = ctx.getAttackRange(holder);
      ctx.setPublicStatus(
        holder,
        SKILL_ID,
        `蒺藜·本回合用牌${count}（攻击范围${range}）`,
      );
      if (count !== range) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const drawn = ctx.drawCards(holder.id, range);
      logs.push(
        `${holder.name} 发动【蒺藜】：本回合使用/打出第 ${count} 张牌，攻击范围为 ${range}，摸了 ${drawn} 张牌`,
      );
    },
  },
} satisfies SkillModule;
