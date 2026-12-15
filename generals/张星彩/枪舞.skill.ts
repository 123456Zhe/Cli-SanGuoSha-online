import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 枪舞（张星彩）— 主动技，出牌阶段限一次。
//
// 规则（Fandom 张星彩页逐字核对，2024 珍藏版 = 2015 版）：
// 出牌阶段限一次，你可以进行判定，然后直到回合结束，你使用点数小于判定结果的【杀】
// 无距离限制，且你使用点数大于判定结果的【杀】不计入使用次数且无次数限制。
//
// 实现要点：
// - 限一次：canUse 读 `skillCountsThisTurn` Map；play 内直接对 Map 计次
//   （`counts.set(SKILL_ID, …+1)` + `markSkillUsed`，反间口径——单调 markSkillUsed
//   只写另一 Set、不进 Map，界伊籍机捷初版即因此失效）。
// - 判定：ctx.drawJudgmentCard（张梁集军同款）；判定牌点数 = judged.rank。
// - 判定后登记本回合杀加成（谓词闭包捕获判定点数，回合开始时引擎自动清空加成）：
//   点数 < 判定结果 → ignoreDistanceIf；点数 > 判定结果 → uncountedIf
//   （不计入次数且无次数限制：uncounted 的杀在 canPlaySlashInTurn 里永远可出）。
// - FAQ：判定点数与杀点数相同则两项均不触发（谓词用严格 < 与 >）；
//   丈八蛇矛当杀无点数（card 为 undefined 时谓词返回 false，正常计入次数）。

const SKILL_ID = "张星彩/枪舞";

export default {
  id: "枪舞",
  displayName: "枪舞",
  kind: "active",
  requiresTarget: false,
  label: "发动【枪舞】（进行判定，本回合按判定点数改杀规则）",
  description:
    "出牌阶段限一次，你可以进行判定，然后直到回合结束，你使用点数小于判定结果的【杀】无距离限制，且你使用点数大于判定结果的【杀】不计入使用次数且无次数限制。",
  canUse: (ctx: SkillModuleCtx, player: Player) => {
    if (!player.alive || ctx.phase !== "出牌阶段") return false;
    return (ctx.skillCountsThisTurn.get(player.id)?.get(SKILL_ID) ?? 0) < 1;
  },
  play: async (ctx: SkillModuleCtx, player: Player) => {
    const logs: string[] = [];
    const judged = await ctx.drawJudgmentCard("枪舞", logs, player);
    if (!judged) {
      return [`${player.name} 发动【枪舞】失败：没有判定牌`];
    }
    const rank = judged.rank;
    ctx.addSlashBonus(player, {
      ignoreDistanceIf: (card) => card !== undefined && card.rank < rank,
      uncountedIf: (card) => card !== undefined && card.rank > rank,
    });
    const counts = ctx.skillCountsThisTurn.get(player.id) ?? new Map<string, number>();
    counts.set(SKILL_ID, (counts.get(SKILL_ID) ?? 0) + 1);
    ctx.skillCountsThisTurn.set(player.id, counts);
    ctx.markSkillUsed(player.id, SKILL_ID);
    ctx.setPublicStatus(player, SKILL_ID, `枪舞·判定${rank}点`);
    logs.push(
      `${player.name} 发动【枪舞】：判定结果为 ${rank} 点，本回合使用点数小于 ${rank} 的【杀】无距离限制，点数大于 ${rank} 的【杀】不计入使用次数且无次数限制`,
    );
    return logs;
  },
  triggers: ["end_phase_start", "turn_start"],
  onTrigger: {
    end_phase_start: (ctx: SkillModuleCtx, payload) => {
      if (payload.actor) ctx.setPublicStatus(payload.actor, SKILL_ID, null);
    },
    turn_start: (ctx: SkillModuleCtx, payload) => {
      if (payload.actor) ctx.setPublicStatus(payload.actor, SKILL_ID, null);
    },
  },
} satisfies SkillModule;
