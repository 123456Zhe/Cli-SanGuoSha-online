import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { resetGeneralPacks } from "../engine/general-pack.js";
import { checkGeneralPacks } from "./generals-check.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sgs-check-"));
  resetGeneralPacks();
});

afterEach(() => {
  resetGeneralPacks();
  rmSync(root, { recursive: true, force: true });
});

type SkillContent = Record<string, unknown> | string;

const writePack = (
  folder: string,
  general: Record<string, unknown>,
  skills: Record<string, SkillContent> = {},
): void => {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  // general.json 带文末换行（校验器要求缺换行即报错，夹具本身要是干净的）。
  writeFileSync(join(dir, "general.json"), `${JSON.stringify(general)}\n`);
  for (const [name, content] of Object.entries(skills)) {
    const isCode = typeof content === "string";
    writeFileSync(join(dir, `${name}${isCode ? ".skill.ts" : ".skill.json"}`), isCode ? content : JSON.stringify(content));
  }
};

const validGeneral = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  apiVersion: 1,
  name: "测试将",
  kingdom: "吴",
  gender: "男",
  maxHp: 4,
  skills: [],
  ...overrides,
});

/** gallery（`examples/generals/`）的武将名；新增参考武将时同步这里（测试只要求"都扫描到"，不要求恰好这些）。 */
const GALLERY_GENERALS = ["吕蒙", "神赵云", "张角", "凌统", "荀彧", "卧龙诸葛亮", "刘禅"];

void test("校验器：仓库自带的 gallery 零错误零警告", async () => {
  const report = await checkGeneralPacks({ dir: join(process.cwd(), "examples", "generals") });

  assert.equal(report.errors, 0, `不应有错误：${report.issues.map((issue) => issue.message).join(" | ")}`);
  assert.equal(report.warnings, 0, `不应有警告：${report.issues.map((issue) => issue.message).join(" | ")}`);
  const names = report.packs.map((pack) => pack.name);
  for (const name of GALLERY_GENERALS) {
    assert.ok(names.includes(name), `${name} 应该被扫描到（实际 ${names.join("/")}）`);
  }
  assert.ok(report.scanned >= GALLERY_GENERALS.length, "scanned 应该覆盖整个 gallery");
  const lvMeng = report.packs.find((pack) => pack.name === "吕蒙");
  assert.equal(lvMeng?.loaded, true);
  assert.deepEqual(
    lvMeng?.skillsLoaded.map((skill) => `${skill.id}:${skill.kind}`),
    ["吕蒙/克己:triggered", "吕蒙/涉猎:active"],
  );
  const shenZhaoYun = report.packs.find((pack) => pack.name === "神赵云");
  assert.equal(shenZhaoYun?.loaded, true);
  assert.deepEqual(
    shenZhaoYun?.skillsLoaded.map((skill) => `${skill.id}:${skill.kind}`),
    ["神赵云/绝境:triggered", "神赵云/龙魂:conversion"],
  );
});

void test("校验器：抓「合法但永远不会生效」的 conversions（Phase 7）", async () => {
  writePack(
    "测试将",
    validGeneral({ name: "测试将", skills: ["死转换", "重复转换"] }),
    {
      // 当闪/当无懈又没有 asResponse → 永远不生效
      死转换: { kind: "conversion", description: "x", displayName: "死转换", conversions: [{ from: { suit: ["club"] }, to: "闪" }] },
      // from 完全相同的两条：第二条永远轮不到
      重复转换: {
        kind: "conversion",
        description: "x",
        displayName: "重复转换",
        conversions: [
          { from: { suit: ["heart"] }, to: "桃" },
          { from: { suit: ["heart"] }, to: "火杀" },
        ],
      },
    },
  );

  const report = await checkGeneralPacks({ dir: root });
  const messages = report.issues.map((issue) => `${issue.level}:${issue.message}`);
  assert.ok(messages.some((message) => message.includes("死转换") && message.includes("永远不会生效")), messages.join(" | "));
  assert.ok(messages.some((message) => message.startsWith("error:") && message.includes("重复转换") && message.includes("只认第一条")));
  assert.ok(report.errors >= 1);
});

void test("校验器：未知触发点被报错（loader 只会静默丢弃）", async () => {
  writePack(
    "测试将",
    validGeneral({ name: "测试将", skills: ["假触发"] }),
    { 假触发: { kind: "triggered", description: "触发点名拼错", triggers: ["on_play_phase"] } },
  );

  const report = await checkGeneralPacks({ dir: root });
  const messages = report.issues.map((issue) => issue.message);
  assert.ok(
    messages.some((message) => message.includes("on_play_phase") && message.includes("不存在")),
    `应报出未知触发点，实际：${messages.join(" | ")}`,
  );
  assert.ok(report.errors > 0);
});

void test("校验器：未知 rules 键被报错，且给出允许清单", async () => {
  writePack(
    "测试将",
    validGeneral({ name: "测试将", skills: ["拼错"] }),
    { 拼错: { kind: "passive", description: "拼错规则键", rules: { drawPhaseDelat: 1 } } },
  );

  const report = await checkGeneralPacks({ dir: root });
  assert.ok(
    report.issues.some((issue) => issue.message.includes("rules.drawPhaseDelat 不是已知规则")),
    "应报出未知规则键",
  );
  assert.ok(report.issues.some((issue) => issue.message.includes("drawPhaseDelta")));
});

void test("校验器：conversion / 无 play 的主动技能 / 空技能都被点名", async () => {
  writePack(
    "测试将",
    validGeneral({ name: "测试将", skills: ["转换", "空主动", "空触发"] }),
    {
      转换: { kind: "conversion", description: "当牌转换", displayName: "转换" },
      空主动: { kind: "active", description: "没有 play", displayName: "空主动", requiresTarget: true },
      空触发: { kind: "triggered", description: "没有 triggers", displayName: "空触发" },
    },
  );

  const report = await checkGeneralPacks({ dir: root });
  const messages = report.issues.map((issue) => issue.message);
  assert.ok(
    messages.some((message) => message.includes("转换") && message.includes("没有 conversions 声明")),
    messages.join(" | "),
  );
  assert.ok(messages.some((message) => message.includes("空主动") && message.includes("没有 play()")));
  assert.ok(messages.some((message) => message.includes("空触发") && message.includes("不会有任何效果")));
  assert.equal(report.warnings >= 3, true, "这些是警告而非错误（包仍能加载）");
});

void test("校验器：general.json 拼错字段/重名/文件夹不一致告警，且不重复报同一个技能", async () => {
  writePack(
    "文件夹名",
    validGeneral({ name: "武将名", skills: ["技", "技"], titel: "拼错了" }),
    { 技: { kind: "passive", description: "说明", displayName: "技", rules: { slashLimitExempt: true } } },
  );

  const report = await checkGeneralPacks({ dir: root });
  const messages = report.issues.map((issue) => issue.message);
  assert.ok(messages.some((message) => message.includes('"titel"') && message.includes("不是已知字段")));
  assert.ok(messages.some((message) => message.includes("与文件夹名") && message.includes("不一致")));
  const duplicates = messages.filter((message) => message.includes("重复声明"));
  assert.equal(duplicates.length, 1, "重复声明只报一次");
  assert.ok(duplicates[0]?.includes('"技"'), "重复声明应点名是哪个技能");
  // skills 里重复声明的技能只 lint 一次（否则同一个技能的问题会重复输出）。
  assert.equal(report.packs[0]?.skills.length, 1);
});

void test("校验器：代码技能的 onTrigger 用了未知触发点时报错", async () => {
  writePack(
    "测试将",
    validGeneral({ name: "测试将", skills: ["代码技"] }),
    {
      代码技: `export default { kind: "triggered", description: "钩子键拼错", triggers: ["turn_start"], onTrigger: { not_a_trigger: () => {} } };`,
    },
  );

  const report = await checkGeneralPacks({ dir: root });
  assert.ok(
    report.issues.some((issue) => issue.message.includes("onTrigger 的键") && issue.message.includes("not_a_trigger")),
    "应报出未知钩子键",
  );
});

void test("校验器：目录不存在时给出明确的全局错误", async () => {
  const report = await checkGeneralPacks({ dir: join(root, "不存在") });
  assert.equal(report.scanned, 0);
  assert.ok(report.issues.some((issue) => issue.pack === "（全局）" && issue.message.includes("目录不存在")));
  assert.equal(report.errors, 1);
});

void test("校验器：--selfplay 用自对弈跑通整局且零违规", async () => {
  writePack(
    "测试将",
    validGeneral({ name: "测试将", skills: ["克己"] }),
    {
      克己: {
        kind: "triggered",
        description: "若你未于出牌阶段使用或打出过杀，你可以跳过弃牌阶段。",
        displayName: "克己",
        triggers: ["discard_phase_start"],
        optional: true,
        rules: { skipDiscardPhaseIfNoSlash: true },
      },
    },
  );

  const report = await checkGeneralPacks({ dir: root, selfplayGames: 2, seed: 20240101 });
  assert.deepEqual(report.selfplay.map((run) => run.general), ["测试将"]);
  assert.equal(report.selfplay[0]?.violations.length, 0, "自对弈不应有任何不变量违规");
  assert.equal(report.errors, 0, `不应有错误：${report.issues.map((issue) => issue.message).join(" | ")}`);
});

void test("校验器：代码技能用 payload.player 应报错（回归：诸葛瑾/弘援笔误）", async () => {
  writePack(
    "测试将",
    validGeneral({ name: "测试将", skills: ["错字段", "对字段"] }),
    {
      错字段:
        'export default { id: "错字段", displayName: "错字段", kind: "triggered", description: "x", triggers: ["before_draw"], onTrigger: { before_draw: (ctx, payload, logs) => { const p = payload.player; } } } satisfies SkillModule;',
      对字段:
        'export default { id: "对字段", displayName: "对字段", kind: "triggered", description: "x", triggers: ["before_draw"], onTrigger: { before_draw: (ctx, payload, logs) => { const p = payload.actor; } } } satisfies SkillModule;',
    },
  );

  const report = await checkGeneralPacks({ dir: root });
  const messages = report.issues.map((issue) => issue.message);
  assert.ok(
    messages.some((message) => message.includes("payload.player") && message.includes("payload.actor")),
    `应用 payload.player 报错并提示 payload.actor，实际：${messages.join(" | ")}`,
  );
  assert.ok(!messages.some((message) => message.includes("对字段") && message.includes("payload.player")), "用 payload.actor 的技能不应被误报");
  assert.ok(report.errors > 0);
});

void test("校验器：payload.player 只在注释/字符串里出现时不误报，模板插值里出现仍报错", async () => {
  writePack(
    "测试将",
    validGeneral({ name: "测试将", skills: ["注释里", "字符串里", "插值里"] }),
    {
      注释里:
        '// 注意：SkillEventPayload 没有 payload.player 字段\n' +
        'export default { id: "注释里", displayName: "注释里", kind: "triggered", description: "x", triggers: ["before_draw"], onTrigger: { before_draw: (ctx, payload, logs) => { /* payload.player 是错的 */ } } } satisfies SkillModule;',
      字符串里:
        'export default { id: "字符串里", displayName: "字符串里", kind: "triggered", description: "x", triggers: ["before_draw"], onTrigger: { before_draw: (ctx, payload, logs) => { logs.push("不要写 payload.player"); } } } satisfies SkillModule;',
      插值里:
        'export default { id: "插值里", displayName: "插值里", kind: "triggered", description: "x", triggers: ["before_draw"], onTrigger: { before_draw: (ctx, payload, logs) => { logs.push(`目标是 ${payload.player?.name}`); } } } satisfies SkillModule;',
    },
  );

  const report = await checkGeneralPacks({ dir: root });
  const messages = report.issues.map((issue) => issue.message);
  assert.ok(!messages.some((message) => message.includes("注释里") && message.includes("payload.player")), "注释里的 payload.player 不应误报");
  assert.ok(!messages.some((message) => message.includes("字符串里") && message.includes("payload.player")), "字符串里的 payload.player 不应误报");
  assert.ok(
    messages.some((message) => message.includes("插值里") && message.includes("payload.player")),
    `模板插值 \${payload.player} 是真代码，应报错，实际：${messages.join(" | ")}`,
  );
});

void test("校验器：general.json 缺文末换行应报错", async () => {
  writePack("测试将", validGeneral({ name: "测试将", skills: [] }));
  // writePack 默认带换行，这里故意去掉，模拟第五次复发的写法。
  writeFileSync(join(root, "测试将", "general.json"), JSON.stringify(validGeneral({ name: "测试将", skills: [] })));

  const report = await checkGeneralPacks({ dir: root });
  assert.ok(
    report.issues.some((issue) => issue.level === "error" && issue.message.includes("缺文末换行")),
    `缺换行应报错，实际：${report.issues.map((issue) => issue.message).join(" | ")}`,
  );
});

void test("校验器：文案丢牌名应报错，带【】的正确文案不误报", async () => {
  writePack(
    "测试将",
    validGeneral({ name: "测试将", skills: ["丢牌名", "没丢牌名"] }),
    {
      丢牌名: {
        kind: "triggered",
        description: "锁定技，你每回合第一次成为或的目标后，此牌对你无效。",
        displayName: "丢牌名",
        triggers: ["slash_targeted"],
      },
      没丢牌名: {
        kind: "triggered",
        // “每当使用或打出”是合法句式（界吴懿 general.json 的写法），不能误报。
        description: "锁定技，你每回合第一次成为【杀】或【决斗】的目标后，此牌对你无效。每当使用或打出杀/闪时，你可以摸一张牌。",
        displayName: "没丢牌名",
        triggers: ["slash_targeted"],
      },
    },
  );

  const report = await checkGeneralPacks({ dir: root });
  const messages = report.issues.map((issue) => issue.message);
  assert.ok(
    messages.some((message) => message.includes("丢牌名.skill.json") && message.includes("疑似丢牌名")),
    `“成为或的目标”应报丢牌名，实际：${messages.join(" | ")}`,
  );
  assert.ok(!messages.some((message) => message.includes("没丢牌名") && message.includes("疑似丢牌名")), "带【】的正确文案不应被误报");
});

void test("校验器：WeakMap 存状态但未登记公开状态应警告，登记后不警告", async () => {
  const skill = (register: boolean): string =>
    [
      "const marks = new WeakMap();",
      "export default {",
      "  id: '标记技',",
      "  displayName: '标记技',",
      "  kind: 'triggered',",
      "  triggers: ['card_used'],",
      "  description: '测试标记技能',",
      "  onTrigger: { card_used: (ctx, payload) => {",
      "    const actor = payload.actor;",
      "    if (!actor) return;",
      "    marks.set(actor, (marks.get(actor) ?? 0) + 1);",
      ...(register ? ["    ctx.setPublicStatus(actor, '测试将/标记技', '标记×1');"] : []),
      "  } },",
      "};",
    ].join("\n");
  writePack("测试将", validGeneral({ name: "测试将", skills: ["标记技"] }), { 标记技: skill(false) });
  const unregistered = await checkGeneralPacks({ dir: root });
  assert.ok(
    unregistered.issues.some((issue) => issue.level === "warning" && issue.message.includes("setPublicStatus")),
    unregistered.issues.map((issue) => issue.message).join(" | "),
  );
  writePack("测试将", validGeneral({ name: "测试将", skills: ["标记技"] }), { 标记技: skill(true) });
  const registered = await checkGeneralPacks({ dir: root });
  assert.ok(
    !registered.issues.some((issue) => issue.message.includes("setPublicStatus")),
    registered.issues.map((issue) => issue.message).join(" | "),
  );
});
