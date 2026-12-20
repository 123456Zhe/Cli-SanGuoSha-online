import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";
import { liushiAffected, markLiushiHit } from "./流矢-state.js";

// 流矢（曹性）— 主动技，出牌阶段将一张红桃牌置于牌堆顶，视为使用一张不计次数、无距离限制的【杀】。
//
// 规则（三国杀 OL 官网 2021-03-15 体验服公告与 4399 一将成名公告逐字核对，BWIKI 曹性页复核）：
// 出牌阶段，你可以将一张红桃牌置于牌堆顶，视为对一名角色使用一张【杀】
// （不计入次数且无距离限制）。若此【杀】造成伤害，该角色手牌上限-1。
//
// 实现要点：
// - 不限次数（官方无"限一次"）：canUse 只要求出牌阶段且有红桃牌可用，不做限次计数。
// - 选牌：choose-discard（可选范围为手牌+木牛流马内牌里的红桃牌，allowPass 可放弃；
//   放弃则不发动、不消耗）。选定后 removeUsableCardBySourceId 移出，
//   再 ctx.placeCardsOnTop 置于牌堆顶。
// - 虚拟杀：合成一张【杀】（id 为 `liushi:<红桃牌 id>`，红色红桃，点数为红桃牌点数），
//   走 ctx.useSlash 完整结算（含濒死/胜负/回合推进）。useSlash 本身不校验距离，
//   故"无距离限制"天然满足；"不计入次数"靠事前登记 uncountedIf（只匹配本次合成杀 id，
//   不影响本回合其他杀的计数）。
// - 造成伤害的判定：以伤害事件为准（#24）——结算前登记"待判定"记录（持有者 → 合成杀 id +
//   目标 id），after_damage 钩子核对「来源为持有者、受伤者为该目标、伤害牌为本次合成杀」后
//   记一笔；结算结束后若记到伤害，ctx.addHandLimitDelta(target, -1) 并经共享状态
//   markLiushiHit 登记，供斩腕结算（斩腕在另一文件，见 流矢-state.ts）。
//   不再用结算前后体力差推断：目标 1 血被打进濒死再被桃救回时体力差为 0，会漏记；
//   结算中的回血/失去体力也会让体力差误报。

/** 进行中的流矢结算（持有者 → 本次合成杀 id、目标 id、是否已对目标造成伤害）。 */
type PendingLiushi = { slashId: string; targetId: string; damaged: boolean };
const pendingLiushi = new WeakMap<object, PendingLiushi>();

export default {
  id: "流矢",
  displayName: "流矢",
  kind: "active",
  requiresTarget: true,
  targetIntent: "enemy",
  label: "发动流矢（将一张红桃牌置于牌堆顶，视为使用一张【杀】）",
  description:
    "出牌阶段，你可以将一张红桃牌置于牌堆顶，视为对一名角色使用一张【杀】（不计入次数且无距离限制）。若此【杀】造成伤害，该角色手牌上限-1。",
  canUse: (ctx: SkillModuleCtx, player: Player) => {
    if (!player.alive || ctx.phase !== "出牌阶段") return false;
    return ctx
      .buildUsableSources(player)
      .some((source) => source.card !== undefined && source.card.suit === "heart");
  },
  getTargets: (ctx: SkillModuleCtx, player: Player) =>
    ctx.players
      .filter((candidate) => candidate.alive && candidate.id !== player.id)
      .map((candidate) => candidate.id),
  play: async (ctx: SkillModuleCtx, player: Player, targetId?: string) => {
    const logs: string[] = [];
    const target = ctx.players.find(
      (candidate) => candidate.id === targetId && candidate.alive,
    );
    if (!target) {
      return [`${player.name} 发动【流矢】失败：目标不合法`];
    }
    const sources = ctx
      .buildUsableSources(player)
      .filter((source) => source.card !== undefined && source.card.suit === "heart");
    if (sources.length === 0) {
      return [`${player.name} 发动【流矢】失败：没有红桃牌可置于牌堆顶`];
    }
    const pick = await ctx.decide({
      kind: "choose-discard",
      requestId: ctx.nextInteractionId(),
      playerId: player.id,
      reason: "【流矢】：选择一张红桃牌置于牌堆顶（放弃则不发动）",
      sources,
      count: 1,
      allowPass: true,
      passLabel: "放弃发动",
    });
    if (pick.choice !== "card") {
      return [`${player.name} 放弃发动【流矢】`];
    }
    const heartCard = await ctx.removeUsableCardBySourceId(player, pick.sourceId);
    if (!heartCard) {
      return [`${player.name} 发动【流矢】失败：未找到所选红桃牌`];
    }
    ctx.placeCardsOnTop([heartCard]);
    logs.push(`${player.name} 发动【流矢】，将一张红桃牌置于牌堆顶，视为对 ${target.name} 使用一张【杀】`);
    const syntheticId = `liushi:${heartCard.id}`;
    ctx.addSlashBonus(player, {
      uncountedIf: (card) => card?.id === syntheticId,
    });
    const pending: PendingLiushi = { slashId: syntheticId, targetId: target.id, damaged: false };
    pendingLiushi.set(player, pending);
    try {
      logs.push(
        ...(await ctx.useSlash(player, target, {
          card: { id: syntheticId, type: "杀", color: "red", suit: "heart", rank: heartCard.rank },
        })),
      );
    } finally {
      if (pendingLiushi.get(player) === pending) pendingLiushi.delete(player);
    }
    if (pending.damaged && target.alive) {
      ctx.addHandLimitDelta(target, -1);
      markLiushiHit(player, target);
      // 登记公开状态并覆盖引擎派生的通用"手牌上限-N"（同 key），避免重复显示。
      ctx.setPublicStatus(
        target,
        "engine:hand-limit-delta",
        `流矢·手牌上限-${liushiAffected.get(target)?.delta ?? 1}`,
      );
      logs.push(`${player.name} 的【流矢】造成伤害，${target.name} 的手牌上限-1`);
    }
    return logs;
  },
  onTrigger: {
    // 来源（曹性）持有流矢，默认过滤即可触发，无需 globalHook。
    after_damage: (_ctx: SkillModuleCtx, payload) => {
      const source = payload.source;
      const target = payload.target;
      if (!source || !target) return;
      const pending = pendingLiushi.get(source);
      if (!pending || pending.targetId !== target.id) return;
      if (payload.card?.id !== pending.slashId) return;
      if ((payload.damage ?? 0) <= 0) return;
      pending.damaged = true;
    },
  },
} satisfies SkillModule;
