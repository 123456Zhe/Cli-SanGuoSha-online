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
//   辅佐对象濒死期间再次受伤：待结算**累加**（damage += 新伤害），救回后一次转移总量，
//   不会只剩最后一笔。
// - 回血跟随（heal）：辅佐对象回复体力后（payload.amount 为封顶后的实数），
//   持有者回复等量体力（healPlayer，来源 null）。
// - 防重入：按**持有者**作用域的 WeakSet（`transferringHolders`），不是进程级全局开关。
//   模块在同一进程内被所有房间共享，且转移期间 `await applyDamage/healPlayer` 会让出执行
//   （濒死求桃等交互等待）——全局开关会把其他房间、或同局其他持有者的正常跟随静默吞掉。
//   现在只有"正处于自身转移中的那名持有者"会跳过新的跟随：两名戏志才互为辅佐对象时，
//   连锁每名持有者至多结算一层（A 转移 → B 跟随 A → 再轮到 A 时 A 仍在转移中，跳过），
//   从而终止；其他持有者 / 其他房间照常结算。

const SKILL_ID = "戏志才/先辅";

/** 持有者 → 辅佐对象 id（game_start 选定）。 */
const chosenTarget = new WeakMap<object, string>();
/** 持有者 → 待结算的伤害转移（辅佐对象濒死未决时登记，救回后结算）。 */
const pendingTransfer = new WeakMap<object, { targetId: string; damage: number }>();
/** 正在结算自身转移的持有者（按持有者作用域防重入；跨房间、跨持有者互不影响）。 */
const transferringHolders = new WeakSet<object>();

const holdersWithSkill = (ctx: SkillModuleCtx): Player[] =>
  ctx.players.filter((candidate) => candidate.alive && ctx.hasSkill(candidate, SKILL_ID));

const transferDamage = async (
  ctx: SkillModuleCtx,
  holder: Player,
  target: Player,
  damage: number,
  logs: string[],
): Promise<void> => {
  if (transferringHolders.has(holder) || !holder.alive || damage <= 0) return;
  transferringHolders.add(holder);
  try {
    await ctx.applyDamage(null, holder, damage, "先辅", logs);
    logs.push(`${holder.name} 的【先辅】：${target.name} 受到 ${damage} 点伤害，${holder.name} 受到等量的无来源伤害`);
    logs.push(...(await ctx.resolveDeaths()));
    logs.push(...ctx.resolveWinner());
    await ctx.advanceIfCurrentPlayerDead(logs);
  } finally {
    transferringHolders.delete(holder);
  }
};

const transferHeal = async (
  ctx: SkillModuleCtx,
  holder: Player,
  target: Player,
  amount: number,
  logs: string[],
): Promise<void> => {
  if (transferringHolders.has(holder) || !holder.alive || amount <= 0) return;
  transferringHolders.add(holder);
  try {
    await ctx.healPlayer(holder, amount, null, "先辅", logs);
    logs.push(`${holder.name} 的【先辅】：${target.name} 回复了 ${amount} 点体力，${holder.name} 回复等量的体力`);
  } finally {
    transferringHolders.delete(holder);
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
        // 匿名来源（无 card）：origin 仅为满足 CardSource 类型，选人请求不读它。
        sources: others.map((candidate) => ({
          sourceId: candidate.id,
          origin: "hand" as const,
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
      const target = payload.target;
      const damage = payload.damage;
      if (!target || damage === undefined || damage <= 0) return;
      for (const holder of holdersWithSkill(ctx)) {
        if (chosenTarget.get(holder) !== target.id) continue;
        // 该持有者正处于自身转移中（互为辅佐对象的连锁回到了它）：本层不再结算，防无限连锁。
        if (transferringHolders.has(holder)) continue;
        if (target.hp > 0) {
          await transferDamage(ctx, holder, target, damage, logs);
        } else {
          // 濒死期间可能再次受伤：累加，救回后一次转移总量。
          const previous = pendingTransfer.get(holder);
          const total = (previous && previous.targetId === target.id ? previous.damage : 0) + damage;
          pendingTransfer.set(holder, { targetId: target.id, damage: total });
          ctx.setPublicStatus(holder, `${SKILL_ID}:pending`, `先辅·待转移${total}点伤害`);
        }
      }
    },
    heal: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const actor = payload.actor;
      const amount = payload.amount;
      if (!actor) return;
      for (const holder of holdersWithSkill(ctx)) {
        if (transferringHolders.has(holder)) continue;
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
