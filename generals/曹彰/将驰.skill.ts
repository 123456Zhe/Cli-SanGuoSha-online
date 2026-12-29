import type {
  Player,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 将驰（曹彰）— 触发技，摸牌阶段二选一：多摸禁杀 / 少摸多杀。
//
// 规则（一将成名2012，Fandom 曹彰页逐字核对，魏/男/4体力，
// YJ.WEI 029，称号「黄须儿」；2019标准版/用间篇「摸牌阶段结束时
// 摸/弃一张」版与 Online 版未采用）：
// 摸牌阶段，你可以选择一��：1.多摸一张牌，然后本回合你不能使用或
// 打出【杀】；2.少摸一张牌，然后本回合你使用【杀】无距离限制且
// 可以多使用一��【杀】。
//
// 实现要点：
// - before_draw 改写 payload.drawCount（与英姿/独进同口径；兵粮寸断
//   跳过摸牌阶段时引擎不发 before_draw，将驰不生效）。
// - 选择流程：先问是否发动，再以 optional-effect 二选一（是=选项 2
//   少摸多杀，否=选项 1 多摸禁杀；自对弈应答恒选是，取少摸多杀
//   使全员曹彰自对弈能正常分出胜负，选项 1 由定向测试覆盖）；放弃发动则正常摸牌、无效果。
//   摸牌数为 0 时不询问（多摸/少摸均无从结算）；摸牌数为 1 时
//   选项 2 少摸至 0 仍可选择。
// - 选项 1：drawCount+1，ctx.banSlashForTurn 禁本回合使用【杀】，
//   另以 provide_response 过滤 need="slash" 的全部响应来源，禁打出
//   【杀】（决斗/南蛮入侵/激将等）；禁令在结束阶段开始时解除
//   （「本回合」口径），快照派生状态显示「本回合禁杀」。
// - 选项 2：drawCount-1，ctx.addSlashBonus 登记 extraUses=1 +
//   ignoreDistance（本回合多使用一��【杀】且无距离限制），快照
//   派生状态显示「杀次数+1」「杀无距离」，回合开始由引擎清空。
//
// 已知限制：
// - 选项 1 的禁打出只覆盖响应时机（provide_response）；技能「视为
//   使用/打出」的杀不经响应来源过滤，不受禁令约束。

const SKILL_ID = "曹彰/将驰";

/** 本回合已选将驰选项 1（禁使用/打出杀）的持有者。 */
const slashBannedHolders = new WeakSet<Player>();

export default {
  id: "将驰",
  displayName: "将驰",
  kind: "triggered",
  optional: true,
  globalHook: true,
  triggers: ["before_draw", "provide_response", "end_phase_start", "turn_start"],
  description:
    "摸牌阶段，你可以选择一��：1.多摸一张牌，然后本回合你不能使用或打出【杀】；2.少摸一张牌，然后本回合你使用【杀】无距离限制且可以多使用一��【杀】。",
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx, payload: SkillEventPayload): void => {
      const actor = payload.actor;
      if (actor) slashBannedHolders.delete(actor);
    },
    end_phase_start: (ctx: SkillModuleCtx, payload: SkillEventPayload): void => {
      const actor = payload.actor;
      if (actor && ctx.hasSkill(actor, SKILL_ID)) {
        slashBannedHolders.delete(actor);
        ctx.setPublicStatus(actor, SKILL_ID, null);
      }
    },
    provide_response: (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): void => {
      const actor = payload.actor;
      if (!actor || payload.need !== "slash") return;
      if (!ctx.hasSkill(actor, SKILL_ID) || !slashBannedHolders.has(actor)) return;
      const sources = payload.responseSources;
      if (!sources || sources.length === 0) return;
      payload.responseSources = [];
      logs.push(`${actor.name} 的【将驰】生效：本回合不能打出【杀】`);
    },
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
      const choice = await ctx.decide({
        kind: "optional-effect",
        requestId: ctx.nextInteractionId(),
        playerId: holder.id,
        effect: "曹彰/将驰少摸多杀",
        reason:
          "【将驰】：少摸一张牌且本回合使用【杀】无距离限制并可多使用一��【杀】（是），还是多摸一张牌且本回合不能使用或打出【杀】（否）？",
      });
      const drawMore = choice.choice === "effect" && !choice.enabled;
      ctx.markSkillUsed(holder.id, "将驰");
      if (drawMore) {
        payload.drawCount = drawCount + 1;
        ctx.banSlashForTurn(holder);
        slashBannedHolders.add(holder);
        ctx.setPublicStatus(holder, SKILL_ID, "将驰·本回合禁杀");
        logs.push(
          `${holder.name} 发动【将驰】：多摸一张牌，本回合不能使用或打出【杀】`,
        );
      } else {
        payload.drawCount = drawCount - 1;
        ctx.addSlashBonus(holder, { extraUses: 1, ignoreDistance: true });
        ctx.setPublicStatus(holder, SKILL_ID, "将驰·杀次数+1且无距离");
        logs.push(
          `${holder.name} 发动【将驰】：少摸一张牌，本回合使用【杀】无距离限制且可以多使用一��【杀】`,
        );
      }
    },
  },
} satisfies SkillModule;
