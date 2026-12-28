import { Card, CardType } from "./cards.js";
import { countRemovableSelfCards, DamageKind } from "./card-utils.js";
import { getPackHooksFor } from "./skill-module.js";
import type { SkillModuleCtx } from "./skill-module.js";
import { resolveSkillDescriptor } from "./skill-registry.js";
import { InteractionDecision, InteractionRequest, Player, SKILL_TRIGGERS, SkillHook, SkillName, SkillTrigger, SlashBonus } from "./types.js";

export type SkillHooksContext = {
  players: Player[];
  discardPile: Card[];
  rng: () => number;
  hasSkill(player: Player, skill: SkillName): boolean;
  shouldActivateOptionalEffect(player: Player, effect: SkillName | CardType): Promise<boolean>;
  drawCard(): Card | null;
  drawCards(playerId: string, count: number): number;
  discardFromPlayerHand(player: Player, count: number, logs: string[]): Promise<number>;
  takeRandomHandCard(player: Player, receiver: Player): Promise<Card | undefined>;
  drawTopCards(count: number): Card[];
  placeCardsOnTop(cards: Card[]): void;
  placeCardsOnBottom(cards: Card[]): void;
  /** Phase 11：只看牌堆顶 N 张（不取走）。 */
  peekTopCards(count: number): Card[];
  /** Phase 11：只看牌堆底 N 张（不取走）。 */
  peekBottomCards(count: number): Card[];
  /** Phase 11：从牌堆底取 N 张。 */
  drawBottomCards(count: number): Card[];
  /** Phase 11：按武将名取势力（内置与外部包通用）。 */
  getKingdom(player: Player): string;
  /** Phase 11：存活角色的势力数（自守的 X）。 */
  countKingdoms(): number;
  /** Phase 11：两名角色的距离（按座位环 + 马匹 + 静态修正 + 本回合距离改写）。 */
  getDistance(attacker: Player, target: Player): number;
  /** Phase 11：角色的攻击范围（武器决定）。 */
  getAttackRange(player: Player): number;
  /** Phase 11：能否在攻击范围内对目标使用【杀】（可带本次杀牌，供条件型加成判断）。 */
  canReachForSlash(attacker: Player, target: Player, card?: Card): boolean;
  /** Phase 11：把牌交给其他角色（发 `card_given`）。 */
  giveCards(from: Player, to: Player, cards: Card[], reason: string, logs: string[]): Promise<void>;
  /** Phase 11：回复体力（发 `heal`；返回实际回复量）。 */
  healPlayer(target: Player, amount: number, source: Player | null, reason: string, logs: string[]): Promise<number>;
  /** Phase 11：失去体力（发 `hp_lost`；调用方随后结算死亡/胜负）。 */
  loseHp(player: Player, amount: number, reason: string, logs: string[]): Promise<void>;
  /**
   * Phase 11：拼点（双方各随机亮一张手牌比点数；赢家获得两张拼点牌；
   * 任一方无手牌时返回 null。制霸不走这里——它的输赢结算不同）。
   */
  pindian(initiator: Player, target: Player, logs: string[]): Promise<{ winner: Player; initiatorCard: Card; targetCard: Card } | null>;
  /** Phase 11：登记本回合的【杀】动态加成（天义/枪舞/诈降等；回合开始时清空）。 */
  addSlashBonus(player: Player, bonus: SlashBonus): void;
  /** Phase 11：本回合内禁该角色使用【杀】（天义拼点落败；回合开始时清空）。 */
  banSlashForTurn(player: Player): void;
  /** Phase 11：本回合内把两名角色的距离视为指定值（奋迅；双向生效，回合开始时清空）。 */
  setDistanceForTurn(attacker: Player, target: Player, distance: number): void;
  /** Phase 11：本回合内该角色不能对其他角色使用牌（自守第 1 版/雉盗；回合开始时清空）。 */
  setCannotTargetOthers(player: Player): void;
  /** Phase 11：查本回合是否已被禁指定他人。 */
  isTargetingOthersBlocked(player: Player): boolean;
  /** Phase 11：给目标的手牌上限加修正（流矢 -1；存在玩家对象上，快照/UI 与引擎一致）。 */
  addHandLimitDelta(target: Player, delta: number): void;
  /**
   * 登记/更新/清除公开状态（标记数/计数进度/增伤等场上可见效果，进快照 `statuses`）。
   * 同 key 覆盖；label 传 null 清除。状态变化处同步登记、失效时必须清除，
   * 否则三端界面会一直显示过期状态。key 建议用技能命名空间 id（如 "群杜预/武库"）。
   */
  setPublicStatus(player: Player, key: string, label: string | null): void;
  decide(request: InteractionRequest): Promise<InteractionDecision>;
  nextInteractionId(): number;
  markSkillUsed(playerId: string, skill: SkillName): void;
  /**
   * Phase 9：本轮已用标记（"每轮限一次"类技能用；轮次回到起始座位时引擎自动清空，
   * 与 `markSkillUsed` / `skillUsedThisTurn` 的每回合口径对应）。
   */
  markSkillUsedThisRound(playerId: string, skill: SkillName): void;
  isSkillUsedThisRound(playerId: string, skill: SkillName): boolean;
  hasRemovableCard(player: Player): boolean;
  removeRandomCardFromPlayer(player: Player, mode: "弃置" | "获得", receiver?: Player): Promise<string[]>;
  drawJudgmentCard(reason: string, logs: string[], owner: Player): Promise<Card | null>;
  discardSelfCards(player: Player, count: number): Promise<string[]>;
  applyDamage(
    source: Player | null,
    target: Player,
    amount: number,
    reason: string,
    logs: string[],
    damageCard?: Card,
    damageKind?: DamageKind | null,
    isChainSpread?: boolean,
  ): Promise<void>;
};

/** 魂姿觉醒：体力降到 1 时（含回合开始）触发，已有英魂则跳过（防重复）。 */
const tryAwakenHunZi = (ctx: SkillHooksContext, actor: Player | undefined, logs: string[]): void => {
  if (!actor || !ctx.hasSkill(actor, SkillName.HunZi)) {
    return;
  }
  if (actor.skills.includes(SkillName.YingHun)) {
    return;
  }
  if (actor.hp !== 1) {
    return;
  }
  actor.maxHp = Math.max(1, actor.maxHp - 1);
  actor.skills.push(SkillName.Heroic, SkillName.YingHun);
  logs.push(`${actor.name} 的${SkillName.HunZi}觉醒，体力上限-1 并获得${SkillName.Heroic}、${SkillName.YingHun}`);
};

export function createSkillHooks(ctx: SkillHooksContext): Record<SkillTrigger, SkillHook[]> {
  const hooks: Record<SkillTrigger, SkillHook[]> = {
    // Phase 8：准备阶段（目前没有内置技能占用，全部留给外部武将包）。
    prepare_phase_start: [],
    turn_start: [
      async (payload, logs) => {
        const actor = payload.actor;
        if (!actor || !ctx.hasSkill(actor, SkillName.LuoShen) || !await ctx.shouldActivateOptionalEffect(actor, SkillName.LuoShen)) {
          return;
        }
        const suitNames = { heart: "红桃", diamond: "方片", club: "梅花", spade: "黑桃", none: "无花色" } as const;
        let gained = 0;
        while (true) {
          const card = ctx.drawCard();
          if (!card) {
            logs.push(`${actor.name} 的${SkillName.LuoShen}判定失败：牌堆为空`);
            break;
          }
          if (card.color === "black") {
            actor.hand.push(card);
            gained += 1;
            logs.push(`${actor.name} 的${SkillName.LuoShen}判定：${suitNames[card.suit]}${card.rank} ${card.type}，获得之`);
            continue;
          }
          ctx.discardPile.push(card);
          logs.push(`${actor.name} 的${SkillName.LuoShen}判定：${suitNames[card.suit]}${card.rank} ${card.type}，停止判定`);
          break;
        }
        if (gained > 0) logs.push(`${actor.name} 的${SkillName.LuoShen}生效，共获得 ${gained} 张牌`);
      },
      (payload, logs) => {
        tryAwakenHunZi(ctx, payload.actor, logs);
      },
      async (payload, logs) => {
        const actor = payload.actor;
        if (!actor || !ctx.hasSkill(actor, SkillName.YingHun) || !await ctx.shouldActivateOptionalEffect(actor, SkillName.YingHun)) {
          return;
        }
        const lost = Math.max(0, actor.maxHp - actor.hp);
        if (lost <= 0) {
          return;
        }
        const others = ctx.players.filter((player) => player.alive && player.id !== actor.id);
        if (others.length === 0) {
          return;
        }
        const target = others.sort((a, b) => a.hp - b.hp || a.hand.length - b.hand.length)[0];
        if (!target) {
          return;
        }
        const x = lost;
        const option = ctx.rng() < 0.5 ? "draw" : "discard";
        if (option === "draw") {
          const drawn = ctx.drawCards(target.id, x);
          const discarded = await ctx.discardFromPlayerHand(target, 1, logs);
          logs.push(`${actor.name} 的${SkillName.YingHun}生效，令 ${target.name} 摸 ${drawn} 张牌并弃置 ${discarded} 张牌`);
        } else {
          const drawn = ctx.drawCards(target.id, 1);
          const discarded = await ctx.discardFromPlayerHand(target, x, logs);
          logs.push(`${actor.name} 的${SkillName.YingHun}生效，令 ${target.name} 摸 ${drawn} 张牌并弃置 ${discarded} 张牌`);
        }
      },
      async (payload, logs) => {
        const actor = payload.actor;
        if (!actor || !ctx.hasSkill(actor, SkillName.GuanXing) || !await ctx.shouldActivateOptionalEffect(actor, SkillName.GuanXing)) {
          return;
        }
        const aliveCount = ctx.players.filter((player) => player.alive).length;
        const count = Math.min(5, aliveCount);
        if (count <= 0) {
          return;
        }
        const drawn = ctx.drawTopCards(count);
        if (drawn.length === 0) {
          return;
        }
        const suitNames = { heart: "红桃", diamond: "方片", club: "梅花", spade: "黑桃", none: "无花色" } as const;
        logs.push(`${actor.name} 的${SkillName.GuanXing}生效，查看了牌堆顶 ${drawn.length} 张牌`);
        const kept: Card[] = [];
        const remaining = [...drawn];
        while (remaining.length > 0) {
          const sources = remaining.map((card) => ({
            sourceId: `guangxing:${card.id}`,
            origin: "hand" as const,
            card,
            label: `${suitNames[card.suit]}${card.rank} ${card.type}`,
          }));
          const decision = await ctx.decide({
            kind: "choose-discard",
            requestId: ctx.nextInteractionId(),
            playerId: actor.id,
            reason: `${SkillName.GuanXing}：选择保留在牌堆顶的牌（其余置入牌堆底）`,
            sources,
            count: 1,
            allowPass: true,
            passLabel: "完成观星",
          });
          if (decision.choice !== "card") {
            break;
          }
          const pickedCard = remaining.find((card) => card.id === decision.sourceId.slice("guangxing:".length));
          if (!pickedCard) {
            break;
          }
          remaining.splice(remaining.indexOf(pickedCard), 1);
          kept.push(pickedCard);
        }
        ctx.placeCardsOnTop(kept);
        ctx.placeCardsOnBottom(remaining);
        logs.push(`${actor.name} 的${SkillName.GuanXing}结束：${kept.length} 张牌置于牌堆顶，${remaining.length} 张置于牌堆底`);
      },
    ],
    before_draw: [
      async (payload, logs) => {
        const actor = payload.actor;
        if (!actor || payload.drawCount === undefined) {
          return;
        }
        if (!ctx.hasSkill(actor, SkillName.Heroic) || !await ctx.shouldActivateOptionalEffect(actor, SkillName.Heroic)) {
          return;
        }
        payload.drawCount += resolveSkillDescriptor(SkillName.Heroic).rules?.drawPhaseDelta ?? 1;
        logs.push(`${actor.name} 的${SkillName.Heroic}生效，额外摸 1 张牌`);
      },
      async (payload, logs) => {
        const actor = payload.actor;
        if (!actor || payload.drawCount === undefined) {
          return;
        }
        if (!ctx.hasSkill(actor, SkillName.LuoYi) || !await ctx.shouldActivateOptionalEffect(actor, SkillName.LuoYi) || payload.drawCount <= 0) {
          return;
        }
        payload.drawCount = Math.max(0, payload.drawCount + (resolveSkillDescriptor(SkillName.LuoYi).rules?.drawPhaseDelta ?? -1));
        ctx.markSkillUsed(actor.id, SkillName.LuoYi);
        logs.push(`${actor.name} 的${SkillName.LuoYi}生效，本回合少摸 1 张牌且伤害+1`);
      },
      async (payload, logs) => {
        const actor = payload.actor;
        if (!actor || payload.drawCount === undefined) {
          return;
        }
        if (!ctx.hasSkill(actor, SkillName.TuXi) || !await ctx.shouldActivateOptionalEffect(actor, SkillName.TuXi)) {
          return;
        }
        payload.drawCount = 0;
        const targets = ctx.players
          .filter((item) => item.alive && item.id !== actor.id && item.hand.length > 0)
          .sort((a, b) => b.hand.length - a.hand.length || a.hp - b.hp)
          .slice(0, 2);
        if (targets.length === 0) {
          logs.push(`${actor.name} 发动${SkillName.TuXi}，但没有可突袭的角色，本回合跳过摸牌`);
          return;
        }
        let obtained = 0;
        for (const target of targets) {
          const card = await ctx.takeRandomHandCard(target, actor);
          if (card) {
            obtained += 1;
            logs.push(`${actor.name} 发动${SkillName.TuXi}，从 ${target.name} 处获得 1 张手牌`);
          }
        }
        logs.push(`${actor.name} 的${SkillName.TuXi}生效，本回合改为从 ${obtained} 名角色处各获得 1 张手牌`);
      },
    ],
    before_damage: [],
    after_damage: [
      async (payload, logs) => {
        const target = payload.target;
        const source = payload.source;
        if (!target || !source || !source.alive || source.id === target.id) {
          return;
        }
        if (ctx.hasSkill(target, SkillName.FanKui) && await ctx.shouldActivateOptionalEffect(target, SkillName.FanKui) && ctx.hasRemovableCard(source)) {
          logs.push(...await ctx.removeRandomCardFromPlayer(source, "获得", target));
        }
        if (ctx.hasSkill(target, SkillName.JianXiong) && await ctx.shouldActivateOptionalEffect(target, SkillName.JianXiong)) {
          // 原版奸雄：获得造成本次伤害的牌（通常已在弃牌堆；闪电等在判定区）
          const damageCard = payload.card;
          let taken: Card | undefined;
          if (damageCard) {
            const discardIdx = ctx.discardPile.findIndex((card) => card.id === damageCard.id);
            if (discardIdx >= 0) {
              taken = ctx.discardPile.splice(discardIdx, 1)[0];
            } else {
              for (const player of ctx.players) {
                const trickIdx = player.delayedTricks.findIndex((trick) => trick.card?.id === damageCard.id);
                if (trickIdx >= 0) {
                  const trick = player.delayedTricks[trickIdx];
                  if (trick?.card) {
                    player.delayedTricks.splice(trickIdx, 1);
                    taken = trick.card;
                    break;
                  }
                }
              }
            }
          }
          if (taken) {
            target.hand.push(taken);
            logs.push(`${target.name} 的${SkillName.JianXiong}生效，获得了 ${taken.type}`);
          } else {
            logs.push(`${target.name} 的${SkillName.JianXiong}生效，但没有可获得的牌`);
          }
        }
        if (ctx.hasSkill(target, SkillName.YiJi) && await ctx.shouldActivateOptionalEffect(target, SkillName.YiJi)) {
          const drawn = ctx.drawCards(target.id, 2);
          logs.push(`${target.name} 的${SkillName.YiJi}生效，摸了 ${drawn} 张牌`);
        }
        if (ctx.hasSkill(target, SkillName.GangLie) && await ctx.shouldActivateOptionalEffect(target, SkillName.GangLie)) {
          const judgment = await ctx.drawJudgmentCard(`${target.name} 的${SkillName.GangLie}`, logs, target);
          const succeeded = judgment !== null && judgment.suit !== "heart";
          logs.push(`${target.name} 发动${SkillName.GangLie}，判定${succeeded ? "成功" : "失败"}`);
          if (succeeded) {
            if (countRemovableSelfCards(source) >= 2) {
              logs.push(...(await ctx.discardSelfCards(source, 2)));
              logs.push(`${source.name} 为响应${SkillName.GangLie}弃置了 2 张牌`);
            } else {
              logs.push(`${source.name} 无法弃置 2 张牌，受到${SkillName.GangLie}的 1 点伤害`);
              await ctx.applyDamage(target, source, 1, SkillName.GangLie, logs);
            }
          }
        }
      },
    ],
    // Phase 6 拦截点：目前没有内置技能占用，全部留给外部武将包（在内置钩子之后追加）。
    judgment: [],
    slash_targeted: [],
    hand_card_lost: [],
    equip_lost: [],
    card_used: [],
    peach_save: [],
    // Phase 9：濒死（目前没有内置技能占用，全部留给外部武将包）。
    dying: [],
    // Phase 10：牌因弃置/判定进入弃牌堆（目前没有内置技能占用，全部留给外部武将包，如落英）。
    card_discarded: [],
    discard_phase_start: [],
    // Phase 8：结束阶段（目前没有内置技能占用，全部留给外部武将包）。
    end_phase_start: [],
    // Phase 7：响应前由引擎放好基础来源，钩子可就地 push 额外来源（`payload.responseSources`）。
    provide_response: [],
    // Phase 11：出牌阶段结束 / 弃牌阶段结束（目前没有内置技能占用，全部留给外部武将包）。
    play_phase_end: [],
    discard_phase_end: [],
    // Phase 11：回复体力 / 判定生效后 / 杀被闪抵消 / 给牌 / 对局开始 / 失去体力
    // （目前没有内置技能占用，全部留给外部武将包）。
    heal: [],
    judgment_resolved: [],
    slash_dodged: [],
    card_given: [],
    game_start: [],
    hp_lost: [],
    // Phase 11：拼点结算后（目前没有内置技能占用，全部留给外部武将包，如太史慈酣战）。
    pindian_resolved: [],
    // Phase 11：杀追加目标（拦截点；目前没有内置技能占用，全部留给外部武将包，如短兵/寄篱）。
    slash_additional_targets: [],
    // Phase 12：阵亡后（目前没有内置技能占用，全部留给外部武将包，如神关羽武魂）。
    death: [],
    // Phase 13：摸牌阶段结束（目前没有内置技能占用，全部留给外部武将包，如七星）。
    draw_phase_end: [],
  };
  // 外部武将包技能：每个触发点在内置钩子之后追加（仅指本钩子表内的内置钩子）。
  // 注意：Phase 6 拦截点里，`judgment`（drawJudgmentCard）与 `equip_lost`（onLoseEquip）
  // 的内置处理（鬼才/枭姬）写在调用处、拦截器发射之后——包先改、内置人工决策最后拍板，
  // 这是有意为之，不是 bug。
  // 两条硬规则：①只对"与本次事件相关的玩家拥有该技能"时生效（包技能 id 已命名空间化，
  // 如 "神赵云/绝境"，`player.skills` 里存的就是命名空间 id；事件相关玩家 = actor/target/source，
  // 覆盖摸牌（actor）与伤害（target/source 为反馈/奸雄类技能）两类口径）；
  // 例外：技能声明了 `globalHook: true`（如武庫要监听"其他角色失去装备"，失去者不是持有者），
  // 则每次事件都触发，钩子需自行在 `ctx.players` 里定位持有者；
  // ②单个包钩子抛错只记日志，不打断整局（内置 `play()` 同理：坏技能不炸对局）。
  const packCtx = ctx as unknown as SkillModuleCtx;
  for (const trigger of SKILL_TRIGGERS) {
    for (const entry of getPackHooksFor(trigger)) {
      hooks[trigger].push(async (payload, logs) => {
        const involved = [payload.actor, payload.target, payload.source];
        if (
          !entry.globalHook &&
          !involved.some((player) => player !== undefined && player !== null && player.skills.includes(entry.id))
        ) {
          return;
        }
        try {
          await entry.onTrigger?.[trigger]?.(packCtx, payload, logs);
        } catch (error) {
          logs.push(`外部技能 ${entry.displayName}（${entry.id}）触发器 ${trigger} 执行失败：${error instanceof Error ? error.message : String(error)}`);
        }
      });
    }
  }
  return hooks;
}
