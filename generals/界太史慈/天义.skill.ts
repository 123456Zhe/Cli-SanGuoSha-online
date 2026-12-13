import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 天义（界太史慈）— 主动技，出牌阶段限一次，与一名其他角色拼点。
//
// 规则（OL 界限突破 2020 版；萌娘百科 太史慈页逐字核对，BWIKI 天义/界太史慈页复核）：
// 出牌阶段限一次，你可以与一名角色拼点，若你：赢，本回合你使用【杀】无距离限制、
// 次数上限和目标上限均+1；没赢，本回合你不能使用【杀】。
// 2025 界限突破版天义（没赢改为下一张牌取消+目标摸两张）与荡魔未采用。
//
// 实现要点：
// - 限一次：按 ctx.skillCountsThisTurn 计数（key "天义"，引擎每回合自动清零，
//   与反间同口径）；同时调 ctx.markSkillUsed 记一次发动。
// - 拼点走 ctx.pindian（双方随机亮一张手牌比点数，平局视为发起者没赢，赢家获得两张拼点牌）。
// - 赢：ctx.addSlashBonus 登记 {extraUses: 1, ignoreDistance: true, extraTargets: 1}；
//   输：ctx.banSlashForTurn（本回合禁使用【杀】，优先于连弩/不计次数等豁免）。
// - 多一个目标：slash_additional_targets 钩子在每次杀结算前询问（choose-discard，
//   选项为除主目标外的存活角色名，无 card 的匿名来源，allowPass 可不追加；
//   追加目标走引擎递归结算，跳过本触发点不重复追加）。
// - 获胜标记用模块级 WeakSet（以对局内玩家对象为键）。turn_start 只删回合玩家
//   自己的标记，太史慈的标记会残留到他下个回合开始才被删；故追加目标钩子
//   额外校验 source 必须是当前回合玩家，确保加成只在自己回合内生效
//   （他人回合被借刀出杀不追加目标，issue #22）。

const SKILL_ID = "界太史慈/天义";

/** 本回合天义拼点获胜的太史慈（WeakSet 以对局内玩家对象为键；turn_start 清理）。 */
const tianyiWon = new WeakSet<object>();

const usedCount = (ctx: SkillModuleCtx, playerId: string): number =>
  ctx.skillCountsThisTurn.get(playerId)?.get("天义") ?? 0;

const markUsed = (ctx: SkillModuleCtx, playerId: string): void => {
  const counts = ctx.skillCountsThisTurn.get(playerId) ?? new Map<string, number>();
  counts.set("天义", (counts.get("天义") ?? 0) + 1);
  ctx.skillCountsThisTurn.set(playerId, counts);
  ctx.markSkillUsed(playerId, "天义");
};

export default {
  id: "天义",
  displayName: "天义",
  kind: "active",
  requiresTarget: true,
  targetIntent: "enemy",
  label: "发动天义（与一名其他角色拼点）",
  description:
    "出牌阶段限一次，你可以与一名角色拼点，若你赢，本回合你使用【杀】无距离限制、次数上限和目标上限均+1；若你没赢，本回合你不能使用【杀】。",
  canUse: (ctx: SkillModuleCtx, player: Player) => {
    if (!player.alive || ctx.phase !== "出牌阶段") return false;
    if (player.hand.length === 0) return false;
    if (usedCount(ctx, player.id) > 0) return false;
    return ctx.players.some(
      (candidate) => candidate.alive && candidate.id !== player.id && candidate.hand.length > 0,
    );
  },
  getTargets: (ctx: SkillModuleCtx, player: Player) =>
    ctx.players
      .filter((candidate) => candidate.alive && candidate.id !== player.id && candidate.hand.length > 0)
      .map((candidate) => candidate.id),
  play: async (ctx: SkillModuleCtx, player: Player, targetId?: string) => {
    const logs: string[] = [];
    const target = ctx.players.find(
      (candidate) => candidate.id === targetId && candidate.alive,
    );
    if (!target || usedCount(ctx, player.id) > 0) {
      return [`${player.name} 发动【天义】失败：目标不合法或本回合已发动过`];
    }
    if (player.hand.length === 0 || target.hand.length === 0) {
      return [`${player.name} 发动【天义】失败：一方没有手牌，无法拼点`];
    }
    const result = await ctx.pindian(player, target, logs);
    if (!result) {
      return [`${player.name} 与 ${target.name} 拼点失败：一方没有手牌`];
    }
    markUsed(ctx, player.id);
    if (result.winner.id === player.id) {
      ctx.addSlashBonus(player, { extraUses: 1, ignoreDistance: true, extraTargets: 1 });
      tianyiWon.add(player);
      ctx.setPublicStatus(player, SKILL_ID, "天义获胜");
      logs.push(
        `${player.name} 的【天义】拼点获胜：本回合使用【杀】无距离限制、次数上限+1、目标上限+1`,
      );
    } else {
      tianyiWon.delete(player);
      ctx.setPublicStatus(player, SKILL_ID, null);
      ctx.banSlashForTurn(player);
      logs.push(`${player.name} 的【天义】拼点落败：本回合不能使用【杀】`);
    }
    return logs;
  },
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx, payload) => {
      if (payload.actor) {
        tianyiWon.delete(payload.actor);
        ctx.setPublicStatus(payload.actor, SKILL_ID, null);
      }
    },
    // 获胜加成只限自己回合：回合结束即清公开状态，不残留到他人回合误导。
    end_phase_start: (ctx: SkillModuleCtx, payload) => {
      if (payload.actor && ctx.hasSkill(payload.actor, SKILL_ID)) {
        ctx.setPublicStatus(payload.actor, SKILL_ID, null);
      }
    },
    slash_additional_targets: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const source = payload.source;
      if (!source || !tianyiWon.has(source)) return;
      // 天义加成只限自己回合：标记残留期间他人回合被迫出杀不追加目标。
      if (source.id !== ctx.currentPlayer.id) return;
      if (!payload.targets) return;
      // 候选追加目标：除攻击者与主目标外的存活角色（天义获胜已有无距离限制，任意目标均可）。
      const candidates = ctx.players.filter(
        (player) => player.alive && player.id !== source.id && player.id !== payload.target?.id,
      );
      if (candidates.length === 0) return;
      const sources = candidates.map((player) => ({
        sourceId: `tianyi:${player.id}`,
        origin: "hand" as const,
        label: player.name,
      }));
      const decision = await ctx.decide({
        kind: "choose-discard",
        requestId: ctx.nextInteractionId(),
        playerId: source.id,
        reason: "【天义】：是否为本次【杀】多选择一个目标？",
        sources,
        count: 1,
        allowPass: true,
        passLabel: "不追加目标",
      });
      if (decision.choice !== "card") return;
      const extraId = decision.sourceId.slice("tianyi:".length);
      const extra = candidates.find((player) => player.id === extraId);
      if (!extra) return;
      payload.targets.push(extra);
      logs.push(`${source.name} 的【天义】：本次【杀】追加目标 ${extra.name}`);
    },
  },
} satisfies SkillModule;
