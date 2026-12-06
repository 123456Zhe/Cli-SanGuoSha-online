import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 英姿（界周瑜）— 锁定技，摸牌阶段多摸一张牌；手牌上限等于体力上限。
//
// 规则（Fandom 周瑜页，界限突破）：
// 锁定技，摸牌阶段，你多摸一张牌；你的手牌上限等于你的体力上限。
//
// 实现要点：
// - 摸牌数走 before_draw 钩子改写 payload.drawCount（与绝境/突袭同口径；
//   引擎的摸牌阶段先发 before_draw 再按 drawCount 摸牌）。
// - 手牌上限走 handLimit 纯函数（与绝境同口径）：上限 = 体力上限，
//   即手牌上限修正值为 maxHp - hp（getHandLimit 默认上限为当前体力值）。
// - 兵粮寸断跳过摸牌阶段时引擎不发 before_draw，英姿不生效（与 FAQ 一致）。
// - drawCount <= 0 时不加（防与其他减摸牌效果叠加后多摸）。

const SKILL_ID = "界周瑜/英姿";

export default {
  id: "英姿",
  displayName: "英姿",
  kind: "triggered",
  description:
    "锁定技，摸牌阶段，你多摸一张牌；你的手牌上限等于你的体力上限。",
  triggers: ["before_draw"],
  handLimit: (player) => Math.max(0, player.maxHp - player.hp),
  onTrigger: {
    before_draw: (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): void => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      const drawCount = payload.drawCount ?? 0;
      if (drawCount <= 0) return;
      payload.drawCount = drawCount + 1;
      logs.push(`${holder.name} 的【英姿】生效，摸牌阶段多摸 1 张牌`);
    },
  },
} satisfies SkillModule;
