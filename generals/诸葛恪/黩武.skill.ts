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
// - "进入濒死且被救回"的判定（#28）：以实际状态为准，不再用结算前体力做代理——
//   applyDamage 之后目标仍存活且体力 ≤ 0 才算"因此进入濒死"（伤害被大雾等防止时体力不变、
//   从未 ≤ 0，自然不触发；伤害被增伤放大、体力 >1 的目标被打进濒死时同样能判出）。
//   进入濒死后登记 pendingRescue（目标 → 持有者），"被救回"= 濒死结算中目标体力回到 > 0：
//   · 单机/本地（濒死即时结算）：resolveDeaths() 之后目标存活且 hp > 0 → 反噬；
//   · 联机主机（setDeferDyingResolution(true)，resolveDeaths() 在技能内是空操作、濒死稍后
//     由主机统一结算）：heal 钩子（globalHook，受回复者是目标而非持有者）在目标体力回到 > 0
//     时反噬。两条路径共用 pendingRescue，谁先命中谁删记录，不会重复反噬。
//   目标阵亡则不反噬（记录随目标对象失效）。反噬 = 持有者 loseHp 1 点（不经过伤害钩子）+
//   本回合失效。
// - 本回合失效：模块级 WeakSet（持有者集合），turn_start 清理（奋迅同款清理方式）；
//   canUse 检查该集合，失效后本回合不再枚举。

const SKILL_ID = "诸葛恪/黩武";

/** 本回合因黩武反噬而失效的持有者（turn_start 清理）。 */
const disabledThisTurn = new WeakSet<object>();
/**
 * 因黩武进入濒死、尚未结算完的目标 → 持有者（被救回时反噬，见上方说明）。
 * WeakMap 按目标对象作用域：目标对象跨房间唯一，多房间同进程互不干扰（#37）。
 * turn_start 只清本局 ctx.players 的记录，防止"未经 heal 被救回"等路径留下的
 * 陈旧记录跨回合误触发，同时不抹掉其他房间尚未结算的待反噬记录。
 */
const pendingRescue = new WeakMap<Player, Player>();

/** 反噬：持有者失去 1 点体力、本回合黩武失效（调用方负责此后结算濒死/胜负）。 */
const backlash = async (
  ctx: SkillModuleCtx,
  holder: Player,
  target: Player,
  logs: string[],
): Promise<void> => {
  pendingRescue.delete(target);
  if (!holder.alive) return;
  await ctx.loseHp(holder, 1, "黩武", logs);
  logs.push(`${holder.name} 的【黩武】：${target.name} 进入濒死后被救回，${holder.name} 失去 1 点体力，本回合【黩武】失效`);
  disabledThisTurn.add(holder);
  ctx.setPublicStatus(holder, SKILL_ID, "黩武·本回合失效");
};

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
    logs.push(`${player.name} 发动【黩武】：弃置 ${count} 张牌，对 ${target.name} 造成 1 点伤害`);
    await ctx.applyDamage(player, target, 1, "黩武", logs);
    if (target.alive && target.hp <= 0) {
      pendingRescue.set(target, player);
    }
    logs.push(...(await ctx.resolveDeaths()));
    // 濒死即时结算时：heal 钩子若已反噬会删掉记录；救回却未经 heal（如钩子直接改体力）在此兜底。
    if (pendingRescue.get(target) === player && target.alive && target.hp > 0) {
      await backlash(ctx, player, target, logs);
      logs.push(...(await ctx.resolveDeaths()));
    }
    if (!target.alive) pendingRescue.delete(target);
    logs.push(...ctx.resolveWinner());
    await ctx.advanceIfCurrentPlayerDead(logs);
    return logs;
  },
  // heal 的受回复者是目标（不是持有者），需全局监听；各钩子内自行判持有者。
  globalHook: true,
  triggers: ["turn_start", "heal"],
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx, payload) => {
      // 只清本局玩家的待反噬记录（#37）：其他房间的记录不能被本局 turn_start 抹掉。
      for (const candidate of ctx.players) pendingRescue.delete(candidate);
      const actor = payload.actor;
      if (!actor || !ctx.hasSkill(actor, SKILL_ID)) return;
      disabledThisTurn.delete(actor);
      ctx.setPublicStatus(actor, SKILL_ID, null);
    },
    heal: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const target = payload.target;
      if (!target) return;
      const holder = pendingRescue.get(target);
      if (!holder) return;
      if (!target.alive || target.hp <= 0) return; // 仍在濒死（欠多点体力），等下一次回复
      // 只认"把目标从濒死里拉回来"的那次回复（回复前体力 ≤ 0）。
      if (target.hp - (payload.amount ?? 0) > 0) {
        pendingRescue.delete(target);
        return;
      }
      await backlash(ctx, holder, target, logs);
      // 持有者因此掉到 0 体力时，resolveDeaths 的外层重扫会在同一次结算内处理。
    },
  },
} satisfies SkillModule;
