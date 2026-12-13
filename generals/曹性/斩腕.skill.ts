import type {
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";
import { liushiAffected } from "./流矢-state.js";

// 斩腕（曹性）— 锁定技。
//
// 规则（三国杀 OL 官网 2021-03-15 体验服公告与 4399 一将成名公告逐字核对）：
// 锁定技，受到「流矢」效果影响的角色若弃牌阶段有弃牌，你摸等量的牌，然后移除「流矢」的效果。
//
// 实现要点：
// - 锁定技，无 optional-effect 询问；钩子自动结算。
// - 需观察其他角色的弃牌阶段与弃牌事件，故 globalHook: true（事件 actor 是受影响的目标，
//   不是曹性本人；无 globalHook 时钩子不会被触发）。
// - 计数组合：discard_phase_start 清零并开计数 → card_discarded（reason 为"弃置"且正在计数）累计
//   → discard_phase_end 结算。只计弃牌阶段内的弃置，不计出牌阶段的拆/弃。
// - 结算：弃牌数 > 0 时，持有者（施加流矢的曹性）摸等量牌，目标恢复因流矢累计减少的全部手牌上限
//   （addHandLimitDelta(+delta)），并移除流矢效果（记录删除）；弃牌数为 0 时效果保留。
// - 持有者已阵亡时不摸牌（其余结算照常：恢复上限、移除效果）。

export default {
  id: "斩腕",
  displayName: "斩腕",
  kind: "triggered",
  globalHook: true,
  label: "斩腕（锁定技）",
  description:
    "锁定技，受到「流矢」效果影响的角色若弃牌阶段有弃牌，你摸等量的牌，然后移除「流矢」的效果。",
  triggers: ["discard_phase_start", "card_discarded", "discard_phase_end"],
  onTrigger: {
    discard_phase_start: (ctx: SkillModuleCtx, payload) => {
      const actor = payload.actor;
      if (!actor) return;
      const record = liushiAffected.get(actor);
      if (!record) return;
      record.discards = 0;
      record.counting = true;
    },
    card_discarded: (ctx: SkillModuleCtx, payload) => {
      const actor = payload.actor;
      if (!actor) return;
      const record = liushiAffected.get(actor);
      if (!record) return;
      if (record.counting && payload.reason === "弃置") {
        record.discards += 1;
      }
    },
    discard_phase_end: (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const actor = payload.actor;
      if (!actor) return;
      const record = liushiAffected.get(actor);
      if (!record) return;
      record.counting = false;
      if (record.discards <= 0) return;
      const count = record.discards;
      const delta = record.delta;
      const holder = record.holder;
      if (holder.alive) {
        ctx.drawCards(holder.id, count);
        logs.push(
          `${holder.name} 发动【斩腕】：${actor.name} 弃牌阶段弃置了 ${count} 张牌，${holder.name} 摸 ${count} 张牌，移除其「流矢」效果（手牌上限恢复 ${delta} 点）`,
        );
      } else {
        logs.push(
          `${holder.name} 的【斩腕】：${actor.name} 弃牌阶段弃置了 ${count} 张牌，${holder.name} 已阵亡故不摸牌，移除其「流矢」效果（手牌上限恢复 ${delta} 点）`,
        );
      }
      ctx.addHandLimitDelta(actor, delta);
      liushiAffected.delete(actor);
      ctx.setPublicStatus(actor, "engine:hand-limit-delta", null);
    },
  },
} satisfies SkillModule;
