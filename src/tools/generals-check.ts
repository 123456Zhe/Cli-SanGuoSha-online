import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { CardType } from "../engine/cards.js";
import { loadGeneralPacks } from "../engine/general-pack.js";
import { getPackSkill, SkillModule } from "../engine/skill-module.js";
import { CONVERTIBLE_CARD_TYPES, SKILL_RULE_KEY_KINDS } from "../engine/skill-registry.js";
import { SKILL_TRIGGERS, SkillTrigger } from "../engine/types.js";
import { runSelfPlay, SelfPlayViolation } from "./selfplay.js";

/**
 * 独立武将包校验器（计划 M4 / §四 row 16）。
 *
 * 目标：让"只拿 API 文档写武将"的人有一条**不读 `src/`** 也能用的反馈通道——
 * 写完一个包跑 `npm run generals:check -- --dir=<目录>`，就能知道哪里写错了、
 * 哪里"没报错但其实是空的"（loader 会静默忽略的问题）。
 *
 * 两类检查：
 * 1. **权威检查**：直接调用真实 loader（`loadGeneralPacks`），拿到 schema/文件缺失/rules 非法等错误；
 * 2. **静态 lint**：读原始 JSON，抓 loader 会静默吞掉的东西——
 *    未知触发点名（会被 `triggers.filter` 丢掉）、未知顶层字段（拼错 `rule`/`trigers`）、
 *    什么都没干的技能（`kind: "triggered"` 但无 triggers/规则）、尚未被引擎消费的 `kind: "conversion"`……
 *    另抓：`general.json` 缺文末换行、文案丢牌名（写作工具丢【】后留下的"空槽"残留）、
 *    代码技能误用 `payload.player`（先剥离注释与字符串再匹配，注释/字符串里的同名文本不误报）。
 * 3. **可选自对弈**：`--selfplay=N` 时对每个成功加载的武将强制指派给全场，跑 N 局不变量断言。
 *
 * 用法：
 *   npm run generals:check                       # 默认校验仓库根的 generals/
 *   npm run generals:check -- --dir=examples/generals
 *   npm run generals:check -- --json             # 机器可读（CI/agent 消费）
 *   npm run generals:check -- --strict           # 警告也视为失败
 *   npm run generals:check -- --selfplay=3       # 每个武将跑 3 局自对弈
 */

/** `general.json` 已知字段；`schema/general.schema.json` 与它保持同步（`src/tools/pack-schema.test.ts` 卡住漂移）。 */
export const KNOWN_GENERAL_KEYS = ["apiVersion", "name", "kingdom", "gender", "maxHp", "skills", "latentSkills", "description"];
/**
 * `.skill.json` 已知字段。前 12 个是声明式可用字段，与 `schema/skill.schema.json` 一一对应；
 * 后 5 个是代码技能（`.skill.ts`/`.mjs`）专有的函数字段，写进 JSON 会被 loader 忽略。
 */
export const KNOWN_SKILL_KEYS = [
  "id",
  "displayName",
  "kind",
  "description",
  "triggers",
  "optional",
  "priority",
  "requiresTarget",
  "targetIntent",
  "label",
  "rules",
  "conversions",
  "canUse",
  "getTargets",
  "play",
  "handLimit",
  "distanceDelta",
  "onTrigger",
  "canUseConversion",
  "onConversionUsed",
];
/** 只对代码技能有意义的字段（`.skill.json` 里出现 = 无效声明）。 */
export const CODE_ONLY_SKILL_KEYS = ["canUse", "getTargets", "play", "handLimit", "distanceDelta", "onTrigger", "canUseConversion", "onConversionUsed", "globalHook"];

/** 出牌阶段真正能被引擎枚举为可玩动作的转换目标牌类（其余只能靠 `asResponse` 当响应打出）。 */
// 出牌阶段能主动使用的转换目标 = 白名单去掉只能响应的闪/无懈可击（与引擎 CONVERTIBLE_CARD_TYPES 同源，避免漂移）。
const PLAY_PHASE_CONVERSION_TARGETS: string[] = CONVERTIBLE_CARD_TYPES.filter(
  (type) => type !== CardType.Dodge && type !== CardType.Negate,
);

export type CheckIssueLevel = "error" | "warning";

export type GeneralCheckIssue = {
  level: CheckIssueLevel;
  /** 武将包文件夹名；跨包/全局问题用 `（全局）`。 */
  pack: string;
  message: string;
};

export type GeneralCheckPack = {
  folder: string;
  name?: string;
  kingdom?: string;
  /** 声明在 `general.json` 里的原始技能名（不是命名空间 id）。 */
  skills: string[];
  /** loader 是否成功加载该包。 */
  loaded: boolean;
  skillsLoaded: { id: string; kind: string; displayName: string }[];
};

export type GeneralCheckSelfPlay = {
  general: string;
  games: number;
  finished: number;
  violations: SelfPlayViolation[];
};

export type GeneralCheckReport = {
  dir: string;
  /** 扫描到的包数量（含加载失败的）。 */
  scanned: number;
  packs: GeneralCheckPack[];
  issues: GeneralCheckIssue[];
  errors: number;
  warnings: number;
  selfplay: GeneralCheckSelfPlay[];
};

export type GeneralCheckOptions = {
  /** 武将包根目录，默认 `generals`。 */
  dir?: string;
  /** 每个武将跑几局自对弈（0 = 不跑）。 */
  selfplayGames?: number;
  seed?: number;
  playerCount?: number;
  /** 只允许声明式 JSON 技能（等价于 `--generals-json-only`）。 */
  jsonOnly?: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readJson = (path: string): { value?: unknown; error?: string } => {
  try {
    return { value: JSON.parse(readFileSync(path, "utf-8")) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * 剥离源码里的注释与字符串字面量内容（只留可执行代码），供 `payload.player` 这类
 * "代码里才算数"的静态检查用——注释/字符串里出现同名文本不应误报。
 * 模板字符串只剥离字面量部分，`${...}` 里的代码保留（里面是真代码，如 `${payload.player}`）。
 */
const stripCommentsAndStrings = (source: string): string => {
  let out = "";
  let i = 0;
  const n = source.length;
  // 模板插值 `${...}` 的嵌套栈：每层记它内部对象字面量的 `{` 深度，
  // 只有深度为 0 时的 `}` 才是插值结束（`${{a: 1}.a}` 里第一个 `}` 关的是对象）。
  const templateStack: number[] = [];
  let state: "code" | "lineComment" | "blockComment" | "sq" | "dq" | "template" = "code";
  while (i < n) {
    const ch = source[i] as string;
    const next = source[i + 1];
    switch (state) {
      case "code": {
        if (ch === "/" && next === "/") {
          state = "lineComment";
          i += 2;
        } else if (ch === "/" && next === "*") {
          state = "blockComment";
          i += 2;
        } else if (ch === "'") {
          state = "sq";
          i += 1;
        } else if (ch === '"') {
          state = "dq";
          i += 1;
        } else if (ch === "`") {
          state = "template";
          i += 1;
        } else if (ch === "{" && templateStack.length > 0) {
          templateStack[templateStack.length - 1] = (templateStack[templateStack.length - 1] as number) + 1;
          out += ch;
          i += 1;
        } else if (ch === "}" && templateStack.length > 0) {
          const depth = templateStack[templateStack.length - 1] as number;
          if (depth > 0) {
            templateStack[templateStack.length - 1] = depth - 1;
            out += ch;
          } else {
            templateStack.pop();
            state = "template";
          }
          i += 1;
        } else {
          out += ch;
          i += 1;
        }
        break;
      }
      case "lineComment": {
        if (ch === "\n") {
          out += ch;
          state = "code";
        }
        i += 1;
        break;
      }
      case "blockComment": {
        if (ch === "*" && next === "/") {
          state = "code";
          i += 2;
        } else {
          if (ch === "\n") {
            out += ch;
          }
          i += 1;
        }
        break;
      }
      case "sq": {
        if (ch === "\\") {
          i += 2;
        } else if (ch === "'") {
          state = "code";
          i += 1;
        } else {
          i += 1;
        }
        break;
      }
      case "dq": {
        if (ch === "\\") {
          i += 2;
        } else if (ch === '"') {
          state = "code";
          i += 1;
        } else {
          i += 1;
        }
        break;
      }
      case "template": {
        if (ch === "\\") {
          i += 2;
        } else if (ch === "`") {
          state = "code";
          i += 1;
        } else if (ch === "$" && next === "{") {
          templateStack.push(0);
          state = "code";
          i += 2;
        } else {
          i += 1;
        }
        break;
      }
    }
  }
  return out;
};

/** 文案丢牌名的典型残留（写作工具丢【】后留下的"空槽"，见界文聘/界诸葛瞻/界骆统/界关羽/界刘繇五包）。 */
const DROPPED_CARD_NAME_PATTERNS: Array<{ pattern: RegExp; hint: string }> = [
  { pattern: /或的目标/, hint: "“或的目标”——“或”前丢了【杀】/【决斗】等牌名" },
  { pattern: /使用的目标/, hint: "“使用的目标”——“使用”与“目标”之间丢了【杀】等牌名" },
  { pattern: /成为的目标/, hint: "“成为的目标”——“成为”与“目标”之间丢了牌名" },
  { pattern: /一张或[；。，、）]/, hint: "“一张或…”——“或”后丢了牌名" },
  // “每当使用或打出”是合法句式（每当…时），只拦“当”前无“每”的空槽。
  { pattern: /(?<!每)当使用或打出/, hint: "“当使用或打出”——“当”后丢了【杀】等牌名" },
  { pattern: /当[；。]/, hint: "“当；/当。”——“当”后丢了牌名" },
  { pattern: /随机\//, hint: "“随机/”——“/”两侧丢了牌名" },
];

/** 静态 lint：文案丢牌名（description/注释/general.md 里的"空槽"残留）。 */
const lintDroppedCardNames = (
  label: string,
  text: string,
  push: (level: CheckIssueLevel, message: string) => void,
): void => {
  for (const { pattern, hint } of DROPPED_CARD_NAME_PATTERNS) {
    if (pattern.test(text)) {
      push("error", `${label} 疑似丢牌名：${hint}（写作工具丢【】的常见残留，请核对官方文本补齐）`);
    }
  }
};

/** 静态 lint：一个武将包目录（loader 的失败项由 loader 自己报告，这里只补"静默忽略"的部分）。 */
const lintPack = (dir: string, folder: string, push: (level: CheckIssueLevel, message: string) => void): GeneralCheckPack => {
  const skills: string[] = [];
  const generalPath = join(dir, folder, "general.json");
  const parsed = readJson(generalPath);
  if (!isRecord(parsed.value)) {
    // general.json 本身解析失败/不是对象：loader 已报错，这里只留骨架。
    return { folder, skills, loaded: false, skillsLoaded: [] };
  }
  const general = parsed.value;
  // general.json 必须以换行结尾（缺换行已复发五次：群杜预/潘璋/卞夫人/界张嶷/魏杜预）。
  const generalRaw = readFileSync(generalPath, "utf-8");
  if (!generalRaw.endsWith("\n")) {
    push("error", "general.json 缺文末换行（请在文件末尾补一个换行）");
  }
  lintDroppedCardNames("general.json", generalRaw, push);
  // general.md 也扫一遍丢牌名（文案与技能文件同源，丢法一样）。
  const generalMdPath = join(dir, folder, "general.md");
  if (existsSync(generalMdPath)) {
    lintDroppedCardNames("general.md", readFileSync(generalMdPath, "utf-8"), push);
  }
  const name = typeof general.name === "string" ? general.name : undefined;
  const declared = Array.isArray(general.skills) ? general.skills.filter((item): item is string => typeof item === "string") : [];

  for (const key of Object.keys(general)) {
    if (!KNOWN_GENERAL_KEYS.includes(key)) {
      push("warning", `general.json 的字段 "${key}" 不是已知字段（允许：${KNOWN_GENERAL_KEYS.join("/")}），会被 loader 忽略`);
    }
  }
  if (name !== undefined && name !== folder) {
    push("warning", `general.json 的 name（${name}）与文件夹名（${folder}）不一致：技能 id 以文件夹名为命名空间前缀`);
  }
  const duplicates = declared.filter((item, index) => declared.indexOf(item) !== index);
  for (const item of new Set(duplicates)) {
    push("error", `general.json 的 skills 里 "${item}" 重复声明`);
  }

  // Phase 8：潜在技能（与 skills 同口径的静态检查；文件存在由 loader 兜底）。
  const latent = Array.isArray(general.latentSkills)
    ? general.latentSkills.filter((item): item is string => typeof item === "string")
    : [];
  for (const item of new Set(latent)) {
    if (declared.includes(item)) {
      push("error", `general.json 的 latentSkills 里 "${item}" 与 skills 重叠：一个技能不能既开局持有又潜在`);
    }
  }
  const latentDuplicates = latent.filter((item, index) => latent.indexOf(item) !== index);
  for (const item of new Set(latentDuplicates)) {
    push("error", `general.json 的 latentSkills 里 "${item}" 重复声明`);
  }

  for (const skill of new Set([...declared, ...latent])) {
    skills.push(skill);
    // 与 loader 的 loadOnePack 同口径：技能名只允许安全字符，防 `../../evil` 路径穿越。
    if (!/^[\w\u4e00-\u9fa5-]+$/u.test(skill)) {
      push("error", `general.json 的 skills 里 "${skill}" 含非法字符（只允许字母、数字、下划线、连字符与中文），loader 会拒绝加载`);
    }
    const base = join(dir, folder, skill);
    const hasJson = existsSync(`${base}.skill.json`);
    const hasTs = existsSync(`${base}.skill.ts`);
    const hasMjs = existsSync(`${base}.skill.mjs`);
    if (hasJson && (hasTs || hasMjs)) {
      push("error", `${skill}：同时存在 .skill.json 与 .skill.{ts,mjs}，双源真相（loader 只用 JSON），请删掉一个`);
    }
    // 代码技能源码扫描：SkillEventPayload 没有 `player` 字段（2026-11-10 诸葛瑾/弘援笔误，
    // 读 payload.player 恒为 undefined 导致技能静默不生效；当时 generals/ 不进 typecheck，拦不住。
    // 现在 `npm run typecheck` 会类型检查仓库内 generals/，但 `--dir` 指向的外部包目录仍只靠这条扫描）。
    // 先剥离注释与字符串再匹配——注释/字符串里的同名文本不应误报。
    for (const ext of [".skill.ts", ".skill.mjs"]) {
      const codePath = `${base}${ext}`;
      if (!existsSync(codePath)) {
        continue;
      }
      const source = readFileSync(codePath, "utf-8");
      if (/payload\s*\.\s*player\b/.test(stripCommentsAndStrings(source))) {
        push(
          "error",
          `${skill}${ext} 用了 payload.player：SkillEventPayload 没有 player 字段（应为 payload.actor），技能会静默不生效`,
        );
      }
      lintDroppedCardNames(`${skill}${ext}`, source, push);
    }
    if (!hasJson) {
      continue;
    }
    lintDroppedCardNames(`${skill}.skill.json`, readFileSync(`${base}.skill.json`, "utf-8"), push);
    const skillParsed = readJson(`${base}.skill.json`);
    if (!isRecord(skillParsed.value)) {
      push("error", `${skill}.skill.json 不是合法 JSON：${skillParsed.error ?? "内容不是对象"}`);
      continue;
    }
    lintDeclarativeSkill(skillParsed.value, skill, push);
  }

  // 公开状态 lint：包代码用 WeakMap/WeakSet 存跨回合状态（标记/计数/增伤）却全包
  // 没有 setPublicStatus 登记——这类状态引擎快照拿不到，三端界面看不见（武库标记
  // 曾因此长期不可见）。剥离注释/字符串后匹配，注释里提 WeakMap 不误报；
  // 共享状态模块（*-state.ts 等非技能文件）一并扫描。
  const packCodeFiles = readdirSync(join(dir, folder)).filter(
    (entry) => entry.endsWith(".ts") || entry.endsWith(".mjs"),
  );
  const packCode = packCodeFiles
    .map((entry) => stripCommentsAndStrings(readFileSync(join(dir, folder, entry), "utf-8")))
    .join("\n");
  if (/\bWeak(?:Map|Set)\b/.test(packCode) && !/\bsetPublicStatus\b/.test(packCode)) {
    push(
      "warning",
      "包代码用 WeakMap/WeakSet 存状态但全包没有 setPublicStatus 登记：标记/计数等场上可见状态" +
        "不会出现在快照 statuses 里，三端看不到（状态变化处登记、失效时传 null 清除；" +
        "纯内部状态如 id 计数请改用 ctx.nextInteractionId() 等方式避开 WeakMap）",
    );
  }

  return {
    folder,
    ...(name !== undefined ? { name } : {}),
    ...(typeof general.kingdom === "string" ? { kingdom: general.kingdom } : {}),
    skills,
    loaded: false,
    skillsLoaded: [],
  };
};

/** 静态 lint：一个 `.skill.json`。 */
const lintDeclarativeSkill = (
  skill: Record<string, unknown>,
  skillName: string,
  push: (level: CheckIssueLevel, message: string) => void,
): void => {
  for (const key of Object.keys(skill)) {
    if (!KNOWN_SKILL_KEYS.includes(key)) {
      push("warning", `${skillName}.skill.json 的字段 "${key}" 不是已知字段（允许：${KNOWN_SKILL_KEYS.join("/")}），会被 loader 忽略`);
    }
  }
  if (typeof skill.id === "string" && skill.id !== skillName) {
    push("warning", `${skillName}.skill.json 的 id（${skill.id}）与文件名不一致：引擎只用命名空间 id，id 会被忽略`);
  }
  if (typeof skill.displayName !== "string") {
    push("warning", `${skillName}：未声明 displayName，UI/AI 会直接显示"${skillName}"`);
  }
  if (typeof skill.description === "string" && skill.description.length > 160) {
    push("warning", `${skillName}：description 长 ${skill.description.length} 字，会整段进 AI 上下文，建议压到 160 字以内`);
  }
  if (typeof skill.kind !== "string") {
    return;
  }
  const conversions = Array.isArray(skill.conversions) ? skill.conversions : [];
  if (skill.kind === "conversion" && conversions.length === 0) {
    push(
      "warning",
      `${skillName}：kind = "conversion"（当牌转换）但没有 conversions 声明，不会有任何效果；` +
        `若想写成"回合内主动发动"请改用 kind = "active" + play()`,
    );
  }
  lintConversions(skillName, conversions, push);
  const rawTriggers = Array.isArray(skill.triggers) ? skill.triggers : undefined;
  if (rawTriggers) {
    for (const trigger of rawTriggers) {
      if (typeof trigger !== "string" || !SKILL_TRIGGERS.includes(trigger as SkillTrigger)) {
        push(
          "error",
          `${skillName}：触发点 "${String(trigger)}" 不存在，loader 会静默丢弃它（允许：${SKILL_TRIGGERS.join("/")}）`,
        );
      }
    }
  }
  const hasRules = isRecord(skill.rules) && Object.keys(skill.rules).length > 0;
  const triggerCount = rawTriggers?.length ?? 0;
  if (skill.kind === "triggered" && triggerCount === 0) {
    push("warning", `${skillName}：kind = "triggered" 但没有 triggers，钩子不会被调用（声明式技能也没有代码可挂）`);
  }
  if (triggerCount === 0 && !hasRules && conversions.length === 0) {
    push("warning", `${skillName}：既没有 triggers 也没有 rules/conversions，这个技能不会有任何效果`);
  }
  if (skill.targetIntent !== undefined && skill.kind !== "active") {
    push(
      "warning",
      `${skillName}：targetIntent 只影响主动技能（kind = "active"）的 AI 选目标，当前 kind = "${skill.kind}" 下不会生效`,
    );
  }
  if (skill.kind === "active" && skill.requiresTarget !== true) {
    push(
      "warning",
      `${skillName}：主动技能但没有 requiresTarget: true；需要指定目标的技能必须显式声明（否则 AI/UI 不会给目标，play 拿不到 targetId）`,
    );
  }
  if (isRecord(skill.rules)) {
    for (const key of Object.keys(skill.rules)) {
      if (!Object.prototype.hasOwnProperty.call(SKILL_RULE_KEY_KINDS, key)) {
        push("error", `${skillName}：rules.${key} 不是已知规则（允许：${Object.keys(SKILL_RULE_KEY_KINDS).join("/")}）`);
      }
    }
  }
};

/** 静态 lint：`conversions`（当牌转换）。schema 由 loader 卡住，这里抓"合法但永远不会生效"的写法。 */
const lintConversions = (
  skillName: string,
  conversions: unknown[],
  push: (level: CheckIssueLevel, message: string) => void,
): void => {
  const seen = new Map<string, string>();
  conversions.forEach((raw, index) => {
    if (!isRecord(raw)) {
      return; // 形状错误由 loader 报
    }
    const to = typeof raw.to === "string" ? raw.to : "";
    const asResponse = Array.isArray(raw.asResponse) ? raw.asResponse : [];
    const playUsable = PLAY_PHASE_CONVERSION_TARGETS.includes(to);
    if (!playUsable && asResponse.length === 0) {
      push(
        "warning",
        `${skillName}：第 ${index + 1} 条转换当的是「${to}」，它既不能在出牌阶段主动使用（只有 ${PLAY_PHASE_CONVERSION_TARGETS.join("/")} 可以），` +
          `也没有 asResponse，永远不会生效`,
      );
    }
    // 引擎按声明顺序取第一条命中的转换：from 完全相同的两条里，后面的永远轮不到。
    const key = JSON.stringify(raw.from);
    const previous = seen.get(key);
    if (previous !== undefined) {
      push(
        "error",
        `${skillName}：第 ${index + 1} 条转换的 from 与第 ${previous} 条完全相同，引擎只认第一条（当「${to}」这条永远不会命中）`,
      );
    } else {
      seen.set(key, String(index + 1));
    }
  });
};

/** 模块级 lint：loader 解析出来的 `SkillModule`（能查 `onTrigger` 这种只有导入后才看得到的字段）。 */
const lintLoadedSkill = (
  module: SkillModule,
  skillName: string,
  push: (level: CheckIssueLevel, message: string) => void,
): void => {
  const hooks = module.onTrigger;
  if (hooks) {
    for (const key of Object.keys(hooks)) {
      if (!SKILL_TRIGGERS.includes(key as SkillTrigger)) {
        push("error", `${skillName}：onTrigger 的键 "${key}" 不是已知触发点，该钩子永远不会被调用`);
      }
    }
  }
  const hasRules = module.rules !== undefined && Object.keys(module.rules).length > 0;
  const hasBehavior = Boolean(hooks) || hasRules;
  if (module.kind === "active" && typeof module.play !== "function") {
    push(
      hasBehavior ? "warning" : "error",
      `${skillName}：kind = "active" 但没有 play()，出牌阶段发动它不会有任何事发生`,
    );
  }
  if (module.kind === "passive" && !hasBehavior) {
    push("warning", `${skillName}：kind = "passive" 但既没有 rules 也没有 onTrigger，没有任何效果`);
  }
  if (module.kind === "lord" && !hasBehavior) {
    push("warning", `${skillName}：kind = "lord" 但既没有 rules 也没有 onTrigger，没有任何效果`);
  }
};

/** 扫描包目录（与 loader 同口径：含 `general.json` 的子目录）。 */
const listPackFolders = (dir: string): string[] => {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return [];
  }
  return readdirSync(dir).filter((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() && existsSync(join(full, "general.json"));
  });
};

const describeSkill = (module: SkillModule): { id: string; kind: string; displayName: string } => ({
  id: module.id,
  kind: module.kind,
  displayName: module.displayName ?? module.id,
});

export async function checkGeneralPacks(options: GeneralCheckOptions = {}): Promise<GeneralCheckReport> {
  const dir = resolve(process.cwd(), options.dir ?? "generals");
  const issues: GeneralCheckIssue[] = [];
  const packs: GeneralCheckPack[] = [];
  const selfplay: GeneralCheckSelfPlay[] = [];

  const push = (pack: string, level: CheckIssueLevel, message: string): void => {
    issues.push({ level, pack, message });
  };

  const folders = listPackFolders(dir);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    push("（全局）", "error", `目录不存在或不是目录：${dir}`);
  }

  // 1) 权威检查：真实 loader（会同时完成"能否进游戏"的判定与技能注册）。
  const loadReport = await loadGeneralPacks({ dir, pool: "all", jsonOnly: options.jsonOnly ?? false });
  for (const error of loadReport.errors) {
    push(error.pack, "error", `加载失败：${error.message}`);
  }

  // 2) 静态 lint（每个扫描到的包都跑，包括加载失败的）。
  for (const folder of folders) {
    const pack = lintPack(dir, folder, (level, message) => push(folder, level, message));
    pack.loaded = loadReport.loaded.includes(pack.name ?? "") || loadReport.loaded.includes(folder);
    for (const skillName of pack.skills) {
      const module = getPackSkill(`${folder}/${skillName}`);
      if (!module) {
        continue;
      }
      pack.skillsLoaded.push(describeSkill(module));
      lintLoadedSkill(module, skillName, (level, message) => push(folder, level, message));
    }
    packs.push(pack);
  }

  // 3) 可选自对弈：每个成功加载的包各跑 N 局（强制把该武将指派给全场，保证技能一定被走到）。
  const games = options.selfplayGames ?? 0;
  if (games > 0) {
    for (const pack of packs) {
      if (!pack.loaded || pack.name === undefined) {
        continue;
      }
      const report = await runSelfPlay({
        games,
        seed: options.seed ?? 20240101,
        playerCount: options.playerCount ?? 4,
        forceGeneral: pack.name,
      });
      selfplay.push({ general: pack.name, games, finished: report.finished, violations: report.violations });
      for (const violation of report.violations) {
        push(pack.folder, "error", `自对弈违规（${violation.rule}，seed=${violation.seed}，第 ${violation.turn} 回合）：${violation.message.split("\n")[0] ?? ""}`);
      }
    }
  }

  return {
    dir,
    scanned: folders.length,
    packs,
    issues,
    errors: issues.filter((issue) => issue.level === "error").length,
    warnings: issues.filter((issue) => issue.level === "warning").length,
    selfplay,
  };
}

const renderText = (report: GeneralCheckReport, strict: boolean): void => {
  console.log(`[generals-check] 目录：${report.dir}`);
  if (report.scanned === 0) {
    console.log("[generals-check] 未扫描到任何武将包（子目录里要有 general.json）");
  }
  for (const pack of report.packs) {
    const meta = [pack.kingdom, `技能 ${pack.skills.length}`].filter(Boolean).join(" / ");
    const mark = pack.loaded ? "✔" : "✖";
    console.log(`${mark} ${pack.folder}${pack.name && pack.name !== pack.folder ? `（${pack.name}）` : ""}：${meta}`);
    if (pack.skillsLoaded.length > 0) {
      console.log(`    ${pack.skillsLoaded.map((skill) => `${skill.displayName}[${skill.kind}]`).join("、")}`);
    }
  }
  const byPack = new Map<string, GeneralCheckIssue[]>();
  for (const issue of report.issues) {
    byPack.set(issue.pack, [...(byPack.get(issue.pack) ?? []), issue]);
  }
  for (const [pack, list] of byPack) {
    console.log(`\n${pack}`);
    for (const issue of list) {
      console.log(`  ${issue.level === "error" ? "✖" : "⚠"} ${issue.message}`);
    }
  }
  for (const run of report.selfplay) {
    console.log(`[selfplay] ${run.general}：${run.games} 局，分出胜负 ${run.finished} 局，违规 ${run.violations.length} 条`);
  }
  console.log(
    `\n[generals-check] ${report.scanned} 个包：${report.errors} 个错误 / ${report.warnings} 个警告` +
      (strict ? "（--strict：警告也视为失败）" : ""),
  );
};

const parseArgs = (argv: string[]): { options: GeneralCheckOptions; json: boolean; strict: boolean } => {
  const options: GeneralCheckOptions = {};
  let json = false;
  let strict = false;
  for (const arg of argv) {
    const [key, value] = arg.split("=", 2);
    switch (key) {
      case "--json":
        json = true;
        break;
      case "--strict":
        strict = true;
        break;
      case "--json-only":
        options.jsonOnly = true;
        break;
      case "--dir":
        if (value !== undefined) {
          options.dir = value;
        }
        break;
      case "--selfplay":
        options.selfplayGames = Number.parseInt(value ?? "1", 10);
        break;
      case "--seed":
        if (value !== undefined) {
          options.seed = Number.parseInt(value, 10);
        }
        break;
      case "--players":
        if (value !== undefined) {
          options.playerCount = Number.parseInt(value, 10);
        }
        break;
      default:
        if (key?.startsWith("--")) {
          console.error(`[generals-check] 未知参数：${arg}`);
          process.exitCode = 2;
        }
    }
  }
  return { options, json, strict };
};

const main = async (): Promise<void> => {
  const { options, json, strict } = parseArgs(process.argv.slice(2));
  if (process.exitCode === 2) {
    return;
  }
  const report = await checkGeneralPacks(options);
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    renderText(report, strict);
  }
  const failed = report.errors > 0 || (strict && report.warnings > 0);
  if (failed) {
    process.exitCode = 1;
  }
};

// 仅在被当作脚本执行时跑 main（被测试 import 时不产生副作用）。
const isMainModule = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMainModule) {
  await main();
}
