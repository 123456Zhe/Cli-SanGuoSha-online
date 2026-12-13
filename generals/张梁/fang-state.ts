// 张梁共享状态："方"（置于武将牌上的牌）。
//
// 集军/方统两个技能共用同一份状态（WeakMap<Player, Card[]>，玩家对象回收即丢弃，
// 与群杜预 wuku-state.ts、界王平兵略的跨回合状态同一写法）。本文件不是技能文件，
// loader 与校验器不枚举它，只被同目录的两个 .skill.ts 以 `./fang-state.js` 引用
// （NodeNext 风格 .js 后缀）。
import type { Card, Player, SkillModuleCtx } from "../../../types/generals-pack.js";

const fang = new WeakMap<Player, Card[]>();

/** 当前"方"牌（返回副本，防调用方改写内部数组）。 */
export const getFang = (player: Player): Card[] => [...(fang.get(player) ?? [])];

/** 置一张牌为"方"。 */
/** 把"方"同步到公开状态（带牌名与点数，方统凑 36 要看；0 张清除）。 */
export const syncFangStatus = (ctx: SkillModuleCtx, player: Player): void => {
  const pile = getFang(player);
  ctx.setPublicStatus(
    player,
    "张梁/方",
    pile.length > 0 ? `方×${pile.length}：${pile.map((card) => `${card.type}${card.rank}`).join("、")}` : null,
  );
};

export const addFang = (player: Player, card: Card): void => {
  const list = fang.get(player) ?? [];
  list.push(card);
  fang.set(player, list);
};

/** 按 id 移去若干张"方"，返回实际移去的牌（移去的牌由调用方置入弃牌堆）。 */
export const removeFang = (player: Player, cardIds: string[]): Card[] => {
  const list = fang.get(player) ?? [];
  const removed: Card[] = [];
  const kept = list.filter((card) => {
    if (cardIds.includes(card.id)) {
      removed.push(card);
      return false;
    }
    return true;
  });
  fang.set(player, kept);
  return removed;
};
