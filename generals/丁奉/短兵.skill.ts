import type { SkillModule, SkillModuleCtx } from "../../../types/generals-pack.js";

// 短兵（丁奉）— 触发技，杀多一目标 + 距离 1 目标需两张闪抵消。
//
// 规则（OL 经典版；小米游戏中心 OL 互通版丁奉攻略逐字核对，Fandom SP 丁奉页复核身份局短兵①与台词）：
// ① 你使用【杀】可以多选择一名距离为 1 的角色为目标。
// ② 你对距离为 1 的角色使用【杀】需两张【闪】才能抵消。
// 身份局旧版只有①（奋迅须先弃一张牌）；本包用 OL 经典版（①+②，见 general.md）。
//
// 实现要点：
// - ① `slash_additional_targets` 钩子：杀目标已定、结算之前，询问是否追加一名距离为 1
//   的其他角色为目标（choose-discard，选项为候选角色名，无 card 的匿名来源，
//   allowPass 可不追加；追加目标走引擎递归结算，跳过本触发点不重复追加）。
//   回合内外均可发动（FAQ：回合外使用【杀】时也可发动短兵）。
// - ② `slash_targeted` 钩子：攻击方持有短兵且与目标距离为 1 时，改写
//   `requireDodgeCount = 2`（标签"短兵"）；引擎按改写张数循环耗闪，
//   1 张闪抵消失败、2 张闪抵消成功。距离用 ctx.getDistance（奋迅改写后的距离同样适用）。
// - 距离判定以指定目标时为准：引擎先发 slash_targeted 再结算追加目标，
//   主目标的距离在结算前判定，符合 FAQ（结算中阵亡导致距离变化不补触发）。

const SKILL_ID = "丁奉/短兵";

export default {
  id: "短兵",
  displayName: "短兵",
  kind: "triggered",
  triggers: ["slash_additional_targets", "slash_targeted"],
  description:
    "你使用【杀】可以多选择一名距离为1的角色为目标。你对距离为1的角色使用【杀】时，其需使用两张【闪】才能抵消。",
  onTrigger: {
    slash_additional_targets: async (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const source = payload.source;
      if (!source || !ctx.hasSkill(source, SKILL_ID)) return;
      if (!payload.targets) return;
      // 候选追加目标：除攻击者与本次【杀】已有的全部目标外、与攻击者距离为 1 的存活角色（#25）。
      // 引擎不变量：每个主目标单独发一次本触发点，payload.target 为该主目标，payload.targets
      // 初始为空、只含同一事件里其他钩子（如寄篱）已 push 的追加目标——所以这里排除
      // payload.target 与 payload.targets 全部成员。方天画戟多目标时其他主目标对钩子不可见，
      // 由引擎 resolveSlash 按"同一张杀的全部主目标"剔除并去重，保证同一角色不会被重复结算。
      const existing = new Set<string>(payload.targets.map((player) => player.id));
      if (payload.target) existing.add(payload.target.id);
      const candidates = ctx.players.filter(
        (player) =>
          player.alive &&
          player.id !== source.id &&
          !existing.has(player.id) &&
          ctx.getDistance(source, player) === 1,
      );
      if (candidates.length === 0) return;
      const sources = candidates.map((player) => ({
        sourceId: `duanbing:${player.id}`,
        origin: "hand" as const,
        label: player.name,
      }));
      const decision = await ctx.decide({
        kind: "choose-discard",
        requestId: ctx.nextInteractionId(),
        playerId: source.id,
        reason: "【短兵】：是否为本次【杀】多选择一名距离为1的角色为目标？",
        sources,
        count: 1,
        allowPass: true,
        passLabel: "不追加目标",
      });
      if (decision.choice !== "card") return;
      const extraId = decision.sourceId.slice("duanbing:".length);
      const extra = candidates.find((player) => player.id === extraId);
      if (!extra) return;
      payload.targets.push(extra);
      logs.push(`${source.name} 的【短兵】：本次【杀】追加目标 ${extra.name}`);
    },
    slash_targeted: (ctx: SkillModuleCtx, payload, logs: string[]) => {
      const source = payload.source;
      const target = payload.target;
      if (!source || !target) return;
      if (!ctx.hasSkill(source, SKILL_ID)) return;
      if (ctx.getDistance(source, target) !== 1) return;
      payload.requireDodgeCount = 2;
      payload.requireDodgeCountLabel = "短兵";
      logs.push(`${source.name} 的【短兵】：${target.name} 需使用两张【闪】才能抵消本次【杀】`);
    },
  },
} satisfies SkillModule;
