import type {
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 突袭（界张辽）— 触发技，摸牌阶段开始时。
//
// 规则（Fandom 张辽页，2020珍藏版）：
// 摸牌阶段，你可以少摸任意张牌并获得等量其他角色的各一张手牌。
//
// 实现要点：
// - 触发点用 before_draw（摸牌阶段开始前发出，payload.drawCount 可改写——
//   与双雄放弃摸牌同口径）；少摸 X 张则 drawCount -= X，X 为实际获得牌的目标数。
// - 目标自动挑选：手牌最多的其他存活角色优先（同数取 id 最小者），
//   触发钩子无"选一名玩家"交互（与英魂/遗计的自动挑选同口径）。
// - 少摸张数自动取最大：X = min(原摸牌数，可选目标数)，即有几个有牌目标就少摸几张
//   （不多不少，与 FAQ"少摸两张则必须从两名角色手上各获得一张牌"一致）。
// - 获得牌用 ctx.takeRandomHandCard（随机一张，走 removeHandCardAt，触发连营等
//   "失去手牌"监听）；随机而非自选是引擎限制（无"从他人手牌选一张"交互）。
// - 获得结算在摸牌之前：FAQ 顺序是"先选目标、再摸牌、最后获得"，
//   本包在 before_draw 钩子内先获得再由引擎摸牌——结果等价（获得的牌来自
//   其他角色手牌，与牌堆无关），仅日志顺序不同。
// - 摸牌数为 0（如兵粮寸断跳过摸牌阶段）或无有牌目标时不发动
//   （与 FAQ"兵粮寸断判定不为梅花则不能发动突袭"、标准版"至少要存在一名有手牌的角色"一致）。

const SKILL_ID = "界张辽/突袭";

export default {
  id: "突袭",
  displayName: "突袭",
  kind: "triggered",
  description:
    "摸牌阶段，你可以少摸任意张牌并获得等量其他角色的各一张手牌。",
  triggers: ["before_draw"],
  optional: true,
  onTrigger: {
    before_draw: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !ctx.hasSkill(holder, SKILL_ID)) return;
      const drawCount = payload.drawCount ?? 0;
      if (drawCount <= 0) return;
      const targets = ctx.players
        .filter(
          (player) =>
            player.alive && player.id !== holder.id && player.hand.length > 0,
        )
        .sort(
          (a, b) =>
            b.hand.length - a.hand.length || a.id.localeCompare(b.id),
        );
      if (targets.length === 0) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const count = Math.min(drawCount, targets.length);
      const chosen = targets.slice(0, count);
      payload.drawCount = drawCount - count;
      const robbed: string[] = [];
      for (const victim of chosen) {
        const taken = await ctx.takeRandomHandCard(victim, holder);
        if (taken) robbed.push(victim.name);
      }
      if (robbed.length > 0) {
        logs.push(
          `${holder.name} 发动【突袭】，少摸 ${robbed.length} 张牌，获得 ${robbed.join("、")} 的各一张手牌`,
        );
      }
    },
  },
} satisfies SkillModule;
