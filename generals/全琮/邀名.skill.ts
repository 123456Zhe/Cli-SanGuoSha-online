import type {
  Player,
  SkillEventPayload,
  SkillModule,
  SkillModuleCtx,
} from "../../../types/generals-pack.js";

// 邀名（全琮）— 触发技，造成或受到伤害后按手牌数差二选一。
//
// 规则（新一将成名2015/原创之魂2016，Fandom 全琮页逐字核对，吴/男/4体力，
// YJ.WU 035，称号「慕势耀族」；一将之魂版三选项与一将成名2015版振赡未采用）：
// 每回合限一次，当你造成或受到伤害后，你可以选择一��：
// 1.弃置手牌数大于你的一名角色的一张手牌；
// 2.令手牌数小于你的一名角色摸一张牌。
//
// 实现要点：
// - after_damage 全局钩子：持有者为伤害来源或受伤者（自伤只发动一次），
//   实际伤害 > 0 才触发（伤害被防止/改为 0 时引擎不发 after_damage）。
// - 「每回合限一次」按回合序号计：turn_start 全局钩子递增序号，
//   持有者记录上次发动序号；同一回合内多次造成/受到伤害只发动一次，
//   下一回合（任何角色的回合）可再发动。引擎 skillCountsThisTurn 只在
//   本人回合开始重置，表达不了此口径，故自记序号。
// - 选项与目标：触发钩子无选玩家交互，目标自动挑选（选项 1 取手牌
//   最多者、选项 2 取手牌最少者；手牌数比较在发动当下取值，含木牛
//   流马内牌与官方「手牌数」口径一致）；两项都可选时以 optional-effect
//   二选一（是=选项 1，否=选项 2），只有一项可选时直接结算该项。
//   无合法目标（全场手牌数与你相同）时不询问、不消耗限次。
// - 选项 1 弃置走 discardFromPlayerHand（随机弃一张手牌，中央入口发
//   card_discarded）；放弃发动（shouldActivate 为否）不消耗限次。
// - 公开状态：发动后登记「邀名·本回合已发动」，下一回合开始清除。
//
// 已知限制：
// - 持有者濒死（体力<=0）时不发动，救回后不补发（与耀武同口径）。
// - 目标自动挑选，无选人交互；选项 1 弃置的手牌随机（官方由全琮选
//   目标、随机弃其一张手牌，弃牌随机与官方一致，仅选人自动）。

const SKILL_ID = "全琮/邀名";

/** 全局回合序号（每个 turn_start 递增；跨对局单调递增不影响比较）。 */
let turnSeq = 0;
/** 持有者上次发动邀名的回合序号。 */
const lastUsedSeq = new WeakMap<Player, number>();

const handCount = (player: Player): number =>
  player.hand.length + player.treasureCards.length;

export default {
  id: "邀名",
  displayName: "邀名",
  kind: "triggered",
  optional: true,
  globalHook: true,
  triggers: ["turn_start", "after_damage"],
  description:
    "每回合限一次，当你造成或受到伤害后，你可以选择一��：1.弃置手牌数大于你的一名角色的一张手牌；2.令手牌数小于你的一名角色摸一张牌。",
  onTrigger: {
    turn_start: (ctx: SkillModuleCtx): void => {
      turnSeq += 1;
      for (const player of ctx.players) {
        if (ctx.hasSkill(player, SKILL_ID)) {
          ctx.setPublicStatus(player, SKILL_ID, null);
        }
      }
    },
    after_damage: async (
      ctx: SkillModuleCtx,
      payload: SkillEventPayload,
      logs: string[],
    ): Promise<void> => {
      if ((payload.damage ?? 0) <= 0) return;
      const holders: Player[] = [];
      for (const candidate of [payload.source, payload.target]) {
        if (
          candidate &&
          candidate.alive &&
          candidate.hp > 0 &&
          ctx.hasSkill(candidate, SKILL_ID) &&
          !holders.some((holder) => holder.id === candidate.id)
        ) {
          holders.push(candidate);
        }
      }
      for (const holder of holders) {
        if (!holder.alive) continue;
        if (lastUsedSeq.get(holder) === turnSeq) continue;
        const mine = handCount(holder);
        const richer = ctx.players
          .filter((p) => p.alive && p.id !== holder.id && handCount(p) > mine)
          .sort((a, b) => handCount(b) - handCount(a))[0];
        const poorer = ctx.players
          .filter((p) => p.alive && p.id !== holder.id && handCount(p) < mine)
          .sort((a, b) => handCount(a) - handCount(b))[0];
        if (!richer && !poorer) continue;
        if (!(await ctx.shouldActivateOptionalEffect(holder, SKILL_ID))) continue;
        let useOption1 = richer !== undefined && poorer === undefined;
        if (richer && poorer) {
          const choice = await ctx.decide({
            kind: "optional-effect",
            requestId: ctx.nextInteractionId(),
            playerId: holder.id,
            effect: "全琮/邀名选项一",
            reason: `【邀名】：弃置 ${richer.name} 的一张手牌（是），还是令 ${poorer.name} 摸一张牌（否）？`,
          });
          useOption1 = choice.choice === "effect" && choice.enabled;
        }
        lastUsedSeq.set(holder, turnSeq);
        ctx.markSkillUsed(holder.id, "邀名");
        ctx.setPublicStatus(holder, SKILL_ID, "邀名·本回合已发动");
        if (useOption1 && richer) {
          const discarded = await ctx.discardFromPlayerHand(richer, 1, logs);
          logs.push(
            `${holder.name} 发动【邀名】：弃置手牌数大于自己的 ${richer.name} 的 ${discarded} 张手牌`,
          );
        } else if (poorer) {
          const drawn = ctx.drawCards(poorer.id, 1);
          logs.push(
            `${holder.name} 发动【邀名】：令手牌数小于自己的 ${poorer.name} 摸了 ${drawn} 张牌`,
          );
        }
      }
    },
  },
} satisfies SkillModule;
