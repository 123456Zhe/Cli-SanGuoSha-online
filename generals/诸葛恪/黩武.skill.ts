import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 黩武（诸葛恪）— 主动技。
//
// 规则（BWIKI 诸葛恪 OL 页逐字核对，现行版；第 1 版无"且被救回"，不用）：
// 出牌阶段，你可以弃置X张牌，对你攻击范围内的一名其他角色造成1点伤害
// （X为该角色的体力值）。若其因此进入濒死状态且被救回，你失去1点体力且本回合此技能失效。
//
// 实现要点：
// - 目标：攻击范围内的其他存活角色（getDistance <= getAttackRange），且持有者可弃牌数
//   （手牌+木牛流马内牌）不少于目标体力值 X——getTargets 按此过滤，canUse 只要求出牌阶段。
// - 弃牌：requestDiscardSelection（count = X，allowPass false——发动即须弃足；
//   放弃发动请勿选此技能）→ discardCards 置入弃牌堆（中央入口）。
// - 伤害：ctx.applyDamage（来源为持有者，1 点，无属性），随后 resolveDeaths() →
//   resolveWinner() → advanceIfCurrentPlayerDead（d.ts 约定：造成伤害后必须走这三步）。
// - "进入濒死且被救回"的判定：applyDamage 前记 wasDying = target.hp <= 1
//   （受 1 点伤害后会进入濒死）；resolveDeaths 后若 wasDying 且 target 存活且 hp > 0，
//   视为被救回 → 持有者 loseHp 1 点（ctx.loseHp，不经过伤害钩子），并记本回合失效；
//   若目标死亡或未进入濒死，不触发。
// - 本回合失效：模块级 WeakSet（持有者集合），turn_start 清理（奋迅同款清理方式）；
//   canUse 检查该集合，失效后本回合不再枚举。

const SKILL_ID = "诸葛恪/黩武";

/** 本回合因黩武反噬而失效的持有者（turn_start 清理）。 */
const disabledThisTurn = new WeakSet<object>();

export default {
  id: "黩武",
  displayName: "黩武",
  kind: "active",
  requiresTarget: true,
  targetIntent: "enemy",
  label: "发动【黩武】（弃置目标体力值张牌，对其造成 1 点伤害）",
  description:
    "出牌阶段，你可以弃置X张牌，对你攻击范围内的一名其他角色造成1点伤害（X为该角色的体力值）。若其因此进入濒死状态且被救回，你失去1点体力且本回合此技能失效。",
  canUse: (ctx: SkillModuleCtx, player: Player) => {
    if (!player.alive || ctx.phase !== "出牌阶段") return false;
    if (disabledThisTurn.has(player)) return false;
    return true;
  },
  getTargets: (ctx: SkillModuleCtx, player: Player) => {
    const usable = ctx.buildUsableSources(player).length;
    return ctx.players
      .filter((candidate) => candidate.alive && candidate.id !== player.id)
      .filter((candidate) => ctx.getDistance(player, candidate) <= ctx.getAttackRange(player))
      .filter((candidate) => candidate.hp <= usable)
      .map((candidate) => candidate.id);
  },
  play: async (ctx: SkillModuleCtx, player: Player, targetId?: string) => {
    const logs: string[] = [];
    const target = ctx.players.find(
      (candidate) => candidate.id === targetId && candidate.alive,
    );
    if (!target) {
      return [`${player.name} 发动【黩武】失败：目标不合法`];
    }
    const count = target.hp;
    const picked = await ctx.requestDiscardSelection(
      player,
      count,
      `【黩武】：弃置 ${count} 张牌，对 ${target.name} 造成 1 点伤害`,
    );
    if (picked.length < count) {
      return [`${player.name} 发动【黩武】失败：弃置的牌不足 ${count} 张`];
    }
    await ctx.discardCards(picked, player, "弃置", logs);
    const wasDying = target.hp <= 1;
    logs.push(`${player.name} 发动【黩武】：弃置 ${count} 张牌，对 ${target.name} 造成 1 点伤害`);
    await ctx.applyDamage(player, target, 1, "黩武", logs);
    logs.push(...(await ctx.resolveDeaths()));
    logs.push(...ctx.resolveWinner());
    await ctx.advanceIfCurrentPlayerDead(logs);
    if (wasDying && target.alive && target.hp > 0) {
      await ctx.loseHp(player, 1, "黩武", logs);
      logs.push(`${player.name} 的【黩武】：${target.name} 进入濒死后被救回，${player.name} 失去 1 点体力，本回合【黩武】失效`);
      disabledThisTurn.add(player);
      ctx.setPublicStatus(player, SKILL_ID, "黩武·本回合失效");
      logs.push(...(await ctx.resolveDeaths()));
      logs.push(...ctx.resolveWinner());
      await ctx.advanceIfCurrentPlayerDead(logs);
    }
    return logs;
  },
  triggers: ["turn_start"],
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx, payload) => {
      const actor = payload.actor;
      if (!actor) return;
      disabledThisTurn.delete(actor);
      ctx.setPublicStatus(actor, SKILL_ID, null);
    },
  },
} satisfies SkillModule;
