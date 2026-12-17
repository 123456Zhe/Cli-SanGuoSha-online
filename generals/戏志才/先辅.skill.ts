import type {
  Player,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 先辅（戏志才）— 锁定技。
//
// 规则（2024 珍藏版）：锁定技，游戏开始时选择一名其他角色，
// 当该角色受到伤害后，若其存活，你受到等量的无来源伤害；
// 当其回复体力后，你回复等量的体力。
// （第三技能筹策不在队列内，不写。）
//
// 实现要点：
// - 锁定技，无 optional-effect 询问；钩子自动结算。
// - 需观察辅佐对象的受伤/回血，故 globalHook: true；钩子在 ctx.players 里用
//   ctx.hasSkill 定位持有者，再查模块级 WeakMap（持有者 → 辅佐对象 id）。
// - 开局选人：game_start（建局发完初始手牌后、首回合开始前，每名玩家各发一次；
//   持有者自己的 game_start 事件里）用 choose-discard（无 card 的匿名来源，
//   sourceId 为玩家 id，allowPass false 必须选一人）选一名其他角色。
//   无决策处理器时引擎 autoDecision 默认取第一个来源（首名其他角色）。
// - 伤害跟随（after_damage）：辅佐对象受伤后，若其 hp > 0（存活）→ 持有者立即
//   受到等量无来源伤害（applyDamage(null, …)，随后 resolveDeaths → resolveWinner →
//   advanceIfCurrentPlayerDead）；若其 hp <= 0（进入濒死）→ 记一笔待结算，
//   待其被桃救回（heal 触发点）时再转移——"若其存活"的存活判定以救回后为准。
//   待结算记录在 turn_start 清理（过期作废；已阵亡的目标不会再回血，记录无害）。
// - 回血跟随（heal）：辅佐对象回复体力后（payload.amount 为封顶后的实数），
//   持有者回复等量体力（healPlayer，来源 null）。
// - 防重入：模块级 transferring 布尔 guard——转移伤害/回血期间新触发的先辅钩子
//   直接返回，避免两名戏志才互为辅佐对象时无限连锁；实战武将唯一，只有一名持有者。

const SKILL_ID = "戏志才/先辅";

/** 持有者 → 辅佐对象 id（game_start 选定）。 */
const chosenTarget = new WeakMap<object, string>();
/** 持有者 → 待结算的伤害转移（辅佐对象濒死未决时登记，救回后结算）。 */
const pendingTransfer = new WeakMap<object, { targetId: string; damage: number }>();
/** 转移进行中（防两名戏志才互为辅佐对象时无限连锁）。 */
let transferring = false;

const holdersWithSkill = (ctx: SkillModuleCtx): Player[] =>
  ctx.players.filter((candidate) => candidate.alive && ctx.hasSkill(candidate, SKILL_ID));

const transferDamage = async (
  ctx: SkillModuleCtx,
  holder: Player,
  target: Player,
  damage: number,
  logs: string[],
): Promise<void> => {
  if (transferring || !holder.alive || damage <= 0) return;
  transferring = true;
  try {
    await ctx.applyDamage(null, holder, damage, "先辅", logs);
    logs.push(`${holder.name} 的【先辅】：${target.name} 受到 ${damage} 点伤害，${holder.name} 受到等量的无来源伤害`);
    logs.push(...(await ctx.resolveDeaths()));
    logs.push(...ctx.resolveWinner());
    await ctx.advanceIfCurrentPlayerDead(logs);
  } finally {
    transferring = false;
  }
};

const transferHeal = async (
  ctx: SkillModuleCtx,
  holder: Player,
  target: Player,
  amount: number,
  logs: string[],
): Promise<void> => {
  if (transferring || !holder.alive || amount <= 0) return;
  transferring = true;
  try {
    await ctx.healPlayer(holder, amount, null, "先辅", logs);
    logs.push(`${holder.name} 的【先辅】：${target.name} 回复了 ${amount} 点体力，${holder.name} 回复等量的体力`);
  } finally {
    transferring = false;
  }
};

export default {
  id: "先辅",
  displayName: "先辅",
  kind: "triggered",
  globalHook: true,
  label: "先辅（锁定技，辅佐对象受伤/回血时跟随）",
  description:
    "锁定技，游戏开始时选择一名其他角色，当该角色受到伤害后，若其存活，你受到等量的无来源伤害；当其回复体力后，你回复等量的体力。",
  triggers: ["game_start", "after_damage", "heal", "turn_start"],
  onTrigger: {
    game_start: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const actor = payload.actor;
      if (!actor || !ctx.hasSkill(actor, SKILL_ID)) return;
      if (chosenTarget.has(actor)) return;
      const others = ctx.players.filter(
        (candidate) => candidate.alive && candidate.id !== actor.id,
      );
      if (others.length === 0) return;
      const pick = await ctx.decide({
        kind: "choose-discard",
        requestId: ctx.nextInteractionId(),
        playerId: actor.id,
        reason: "【先辅】：游戏开始时选择一名其他角色作为辅佐对象",
        sources: others.map((candidate) => ({
          sourceId: candidate.id,
          label: candidate.name,
        })),
        count: 1,
        allowPass: false,
      });
      const target =
        pick.choice === "card"
          ? others.find((candidate) => candidate.id === pick.sourceId)
          : undefined;
      const chosen = target ?? others[0];
      if (!chosen) return;
      chosenTarget.set(actor, chosen.id);
      ctx.setPublicStatus(actor, SKILL_ID, `先辅·辅佐${chosen.name}`);
      logs.push(`${actor.name} 的【先辅】：选择 ${chosen.name} 作为辅佐对象`);
    },
    after_damage: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      if (transferring) return;
      const target = payload.target;
      const damage = payload.damage;
      if (!target || damage === undefined || damage <= 0) return;
      for (const holder of holdersWithSkill(ctx)) {
        if (chosenTarget.get(holder) !== target.id) continue;
        if (target.hp > 0) {
          await transferDamage(ctx, holder, target, damage, logs);
        } else {
          pendingTransfer.set(holder, { targetId: target.id, damage });
          ctx.setPublicStatus(holder, `${SKILL_ID}:pending`, `先辅·待转移${damage}点伤害`);
        }
      }
    },
    heal: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      if (transferring) return;
      const actor = payload.actor;
      const amount = payload.amount;
      if (!actor) return;
      for (const holder of holdersWithSkill(ctx)) {
        // 先结算待定的伤害转移（辅佐对象濒死后被救回）。
        const pending = pendingTransfer.get(holder);
        if (pending && pending.targetId === actor.id && actor.hp > 0) {
          pendingTransfer.delete(holder);
          ctx.setPublicStatus(holder, `${SKILL_ID}:pending`, null);
          await transferDamage(ctx, holder, actor, pending.damage, logs);
        }
        // 再跟随回血（辅佐对象回复体力，持有者回复等量）。
        if (chosenTarget.get(holder) !== actor.id) continue;
        if (amount === undefined || amount <= 0) continue;
        await transferHeal(ctx, holder, actor, amount, logs);
      }
    },
    turn_start: (ctx: SkillModuleCtx) => {
      for (const holder of ctx.players) {
        pendingTransfer.delete(holder);
        ctx.setPublicStatus(holder, `${SKILL_ID}:pending`, null);
      }
    },
  },
} satisfies SkillModule;
