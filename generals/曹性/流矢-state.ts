import type { Player } from "../../../types/generals-pack.js";

// 流矢/斩腕共享状态（群杜预武库-state.ts 同款做法：包内技能文件互相 import）。
//
// 流矢影响记录：以受到流矢效果的角色（目标）为键。同一目标同时只记一条记录
// （实战中武将唯一，只有一名曹性；若多名曹性先后命中同一目标，后命中的持有者覆盖前者）。

export type LiushiRecord = {
  /** 施加流矢的曹性（斩腕结算时由其摸牌）。 */
  holder: Player;
  /** 本次弃牌阶段内该目标弃置的牌数（discard_phase_start 清零，card_discarded 累计）。 */
  discards: number;
  /** 该目标因流矢累计减少的手牌上限（每次流矢造成伤害 +1，斩腕结算时一次恢复）。 */
  delta: number;
  /** 是否正在该目标的弃牌阶段内（只计弃牌阶段内的弃置，不计出牌阶段的拆/弃）。 */
  counting: boolean;
};

/** 受到流矢效果的角色 → 影响记录（WeakMap 以对局内玩家对象为键）。 */
export const liushiAffected = new WeakMap<object, LiushiRecord>();

/** 登记一次流矢命中（目标手牌上限 -1 的累计由调用方另行调 addHandLimitDelta）。 */
export const markLiushiHit = (holder: Player, target: Player): void => {
  const record = liushiAffected.get(target);
  if (record) {
    record.holder = holder;
    record.delta += 1;
    return;
  }
  liushiAffected.set(target, { holder, discards: 0, delta: 1, counting: false });
};
