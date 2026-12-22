# 凌操（吴，男，4 体力）

| 文件 | 作用 |
|---|---|
| `general.json` | 元数据 + 技能列表（`skills: ["独进"]`） |
| `独进.skill.ts` | **代码**技能：触发技，摸牌阶段多摸 X+1 张（X=装备区牌数一半向下取整） |
| `general.md` | 本文件 |

> 版本取舍：取**2024珍藏版、桌游志74期**（Fandom 凌操页逐字核对，WU 061，称号「激流勇进」）。
> 2V2 版文本仅措辞微差（「装备区的牌数量」），效果相同，未采用。

## 技能

- **独进**（代码，触发）：摸牌阶段，你可以多摸X+1张牌（X为你装备区里的牌数的一半且向下取整）。

## 用到的 API 与触发点

| 项 | 用法 |
|---|---|
| 时机 | `before_draw` 改写 `payload.drawCount`（与英姿/绝境同口径）；兵粮寸断跳过摸牌阶段时不发此触发点 |
| 装备计数 | `weapon/armor/defenseHorse/attackHorse/treasure` 五栏非空计数，X=floor(牌数/2)，多摸 X+1 |
| 可选发动 | `shouldActivateOptionalEffect` 询问；`drawCount <= 0` 时不加（防减摸牌叠加凭空多摸） |

## 已知限制

- 无（装备栏计数与官方「装备区里的牌数」一致；无装备时仍多摸 1 张，符合 X=0）。

## 验证

- `generals:check --dir=<staging> --strict --selfplay=5`（staging 6 包全量）：0 错误 / 0 警告；凌操自对弈 5 局分出胜负 5 局、违规 0 条。
- 真实对局 15 局（全员凌操，`/tmp/verify-lingcao-huaxiong.mts`）：分出胜负 15 局，【独进】 发动 408 次。
- 定向 8 项全过（同脚本）：装备 0–5 件多摸 1/1/2/2/3/3、非持有者不触发、drawCount=0 不加。
