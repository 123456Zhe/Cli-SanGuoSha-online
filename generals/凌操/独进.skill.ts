import type {
  Player,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 独进（凌操）— 触发技，摸牌阶段多摸牌。
//
// 规则（2024珍藏版、桌游志74期，Fandom 凌操页逐字核对，吴/男/4体力，
// WU 061，称号「激流勇进」）：
// 摸牌阶段，你可以多摸X+1张牌（X为你装备区里的牌数的一半且向下取整）。
// 2V2 版文本仅措辞微差（「装备区的牌数量」），效果相同，未采用。
//
// 实现要点：
// - before_draw 钩子改写 payload.drawCount（与英姿/绝境同口径）；
//   兵粮寸断跳过摸牌阶段时引擎不发 before_draw，独进不生效。
// - 装备区牌数 = weapon/armor/defenseHorse/attackHorse/treasure 五个
//   装备栏非空计数；X = floor(牌数 / 2)，多摸 X+1 张（无装备也多摸 1 张）。
// - 可选发动：shouldActivateOptionalEffect 询问；drawCount <= 0 时不加
//   （防与其他减摸牌效果叠加后凭空多摸，与英姿同口径）。

const SKILL_ID = "凌操/独进";

const equipCountOf = (player: Player): number =>
  [player.weapon, player.armor, player.defenseHorse, player.attackHorse, player.treasure].filter(
    (slot) => slot !== null,
  ).length;

export default {
  id: "独进",
  displayName: "独进",
  kind: "triggered",
  optional: true,
  triggers: ["before_draw"],
  description: "摸牌阶段，你可以多摸X+1张牌（X为你装备区里的牌数的一半且向下取整）。",
  onTrigger: {
    before_draw: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      const holder = payload.actor;
      if (!holder || !holder.alive || !ctx.hasSkill(holder, SKILL_ID)) return;
      const drawCount = payload.drawCount ?? 0;
      if (drawCount <= 0) return;
      if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) return;
      const extra = Math.floor(equipCountOf(holder) / 2) + 1;
      payload.drawCount = drawCount + extra;
      logs.push(
        `${holder.name} 发动【独进】：装备区有 ${equipCountOf(holder)} 张牌，摸牌阶段多摸 ${extra} 张牌`,
      );
    },
  },
} satisfies SkillModule;
