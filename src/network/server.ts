import { createServer, Socket, Server } from "node:net";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { AiModelProvider, GameAiLoop, ReasoningMode } from "../agent/ai.js";
import { LocalAiEngine } from "../agent/local-engine.js";
import { SystemOneAgent } from "../agent/system-one.js";
import { JevAdvisor } from "../agent/jev-advisor.js";
import { buildBattlefieldLines, buildRoundContexts, trackRoundBattlefield } from "../agent/round-context.js";
import { buildRuleAdvisorReport } from "../agent/advisor.js";
import { stripGeneralsSections } from "../agent/match-context.js";
import { computeAiTurnActionLimit, pickAiTurnDecision } from "../agent/turn-decision.js";
import { GameAction, GameSnapshot, InteractionDecision, InteractionRequest, NetworkPlayerConfig, SanGuoGame, SkillName } from "../engine/game.js";
import { GENERAL_LIBRARY } from "../engine/generals.js";
import { hotReloadEngine } from "../engine/hot-reload.js";
import { CardType } from "../engine/cards.js";
import { resolveSkillDescriptor } from "../engine/skill-registry.js";
import { ClientMessage, createClientSnapshot, encodeMessage, NETWORK_PROTOCOL_VERSION, ServerMessage } from "./protocol.js";
import { JsonLineParser, LineTooLongError } from "./line-parser.js";

type Peer = { id: string; name: string; socket: Socket; parser: JsonLineParser<ClientMessage> };
type PendingInteraction = {
  playerId: string;
  request: InteractionRequest;
  resolve: (decision: InteractionDecision) => void;
  timer: NodeJS.Timeout | null;
};

export type GameServerOptions = {
  host: string;
  port: number;
  playerCount: number;
  openingHandCount: number;
  reconnectTimeoutMs?: number;
  autoRestartAfterGameOver?: boolean;
  /** 允许同一来源（机器）同时在线多个玩家。默认 false：一台机器同一时间只允许一个活跃座位。 */
  allowMultiConnectionsPerSource?: boolean;
  /** rules.md 的显式路径（嵌入到其他进程/仓库时 cwd 不可靠），缺省回落 process.cwd()/rules.md。 */
  rulesPath?: string;
  aiCount?: number;
  aiDriver?: AiModelProvider | "simple" | "system-one";
  /**
   * Hybrid 快慢结合开关（默认 true）：LLM 出牌前先用 System-One 预打分，
   * prompt 只做"选择/否决"（更快更稳），返回后再用 Judge 门控校验（防乱打）。
   * simple / system-one 驱动下该开关无意义（本来就没有 LLM）。
   */
  hybrid?: boolean;
  aiThinkingMs?: number;
  aiContextRounds?: number;
  aiReasoning?: ReasoningMode;
  aiStrategy?: "own" | "always";
  /** 服务端日志等级：info=仅关键事件（默认）；debug=每一条对局日志实时回显并完整写入 devlog/server-log.md。 */
  logLevel?: "info" | "debug";
  /** 最大并发 TCP 连接数（默认 32）：空连接/恶意连接不得无限占用房主资源。 */
  maxConnections?: number;
  /** 单条消息（一行 JSON）长度上限，默认 1 MiB（见 line-parser.ts）。 */
  maxLineChars?: number;
  /** 交互请求超时（默认 120 秒）：超时视为未响应，按默认不响应处理并记日志，避免牌局被挂死。 */
  interactionTimeoutMs?: number;
  /** 连接后必须在此时间内 join/reconnect（默认 30 秒），否则断开，避免空连接堆积。 */
  joinTimeoutMs?: number;
  /**
   * 是否允许玩家用调试参数 `--general=<武将名>` 指定自己的武将（房主开关 `--allow-general-pick`）。
   * 默认 **false**：该调试能力整体关闭，带 `general` 的 `join` 一律明确拒绝（不会静默改成随机分配）。
   */
  allowGeneralPick?: boolean;
};

const AI_NAME_PREFIX = "[AI]电脑-";
const AI_NAME_SEQUENCE = ["甲", "乙", "丙", "丁", "戊"];
const DEFAULT_CONTEXT_ROUNDS = 30;
const AI_ACTION_PACING_MS = 800;
/**
 * AI 响应决策看门狗：AI 引擎（LLM/Jev/本地）应答一次交互（闪/桃/无懈/借刀…）的最长等待。
 * 引擎在 `decide()` 里是无超时地 await 处理器的，所以 AI 侧一旦卡住（例如远端判断层被前面
 * 一次 LLM 规划阻塞），整张桌子都会停在原地——这就是玩家看到的「Jev 卡住了」。
 * 超时后立刻改用本地策略应答，宁可 AI 笨一点，也不能让全桌等它。
 * 可用 SG_AI_DECISION_TIMEOUT_MS 覆盖；正常路径（Jev 1~4 秒、LLM 十几秒）远不会触发。
 */
const AI_DECISION_WATCHDOG_MS = 60_000;
/** AI 决策看门狗超时哨兵。 */
const AI_DECISION_TIMEOUT = Symbol("ai-decision-timeout");
/** 服务端日志上限：无限长的 AI 托管对局（如无人干预的 AI 互打）不得让日志数组无限增长。 */
const LOGS_MAX_LINES = 2000;

const secureRng = (): number => randomInt(0, 0x1_0000_0000) / 0x1_0000_0000;

/** 来源指纹：sha1(IP:机器标识)。机器标识由客户端持久化（WebUI=localStorage，CLI=配置文件），
 *  使同一公网 IP（NAT）下的不同机器不会被误判为同一台；同一台机器的不同窗口/终端可被识别。 */
const fingerprintOf = (ip: string, machineId: string): string =>
  createHash("sha1").update(`${ip.replace(/^::ffff:/, "")}:${machineId}`).digest("hex").slice(0, 16);

type SourceInfo = { fingerprint: string; verified: boolean };

export class GameServer {
  private game: SanGuoGame;
  /** 热重载后指向新版 SanGuoGame 构造器：后续新开对局也用新逻辑。 */
  private gameClass: typeof SanGuoGame = SanGuoGame;
  private readonly peers = new Map<Socket, Peer>();
  /** 手动续局确认：autoRestartAfterGameOver=false 时记录已点「确认下一局」的真人 peer id，全员确认才开下一局。 */
  private readonly confirmedNext = new Set<string>();
  private logs: string[] = [];
  private started = false;
  private nextPlayerNumber = 1;
  private pendingAction: { peer: Peer; action: GameAction; targetId?: string; selectedCardId?: string } | null = null;
  private pendingInteraction: PendingInteraction | null = null;
  private readonly disconnected = new Map<string, string>(); // playerId -> 玩家名（断线托管，可随时重连取回）
  private readonly disconnectedIds = new Set<string>();
  private readonly takeoverIds = new Set<string>(); // 断线托管中的人类座位
  private readonly seatEpoch = new Map<string, number>(); // 每次断线/重连递增，用于终止在途的 AI 代打
  private readonly activeDrivers = new Set<string>(); // 正在驱动出牌的座位，防止并发双驱
  private readonly sourceFingerprints = new Map<Socket, { ip: string; machineId: string }>(); // 连接 -> 来源（中继透传或按对端 IP 计算）
  private liveConnections: Set<Socket> | undefined; // 当前 TCP 连接（连接数上限用），迟初始化
  private seatTokens: Map<string, string> | undefined; // playerId -> 座位令牌（join 时签发）
  private seatSources: Map<string, string> | undefined; // playerId -> 加入时的来源指纹（令牌缺失时的兜底校验）
  private seatGenerals: Map<string, string> | undefined; // playerId -> join 时用调试参数指定的武将（重开一局仍沿用）
  private advisorCooldownUntil: Map<string, number> | undefined; // playerId -> LLM 助手冷却截止（毫秒时间戳）
  private advisorRunning: Set<string> | undefined; // 正在生成 LLM 复盘的 playerId（防并发重复请求）
  private server: Server | null = null;
  private restarting = false;
  /**
   * 对局代号：每重开一局 +1。
   *
   * `checkAndHandleGameOver()` 在 `autoRestartAfterGameOver` 时会先等 3 秒再重开新局，期间挂起的
   * 旧调用栈（AI 驱动循环、出牌/弃牌收尾）恢复后必须整体失效——否则会继续驱动刚重开的、甚至
   * 还没开局的空对局：`game.getCurrentPlayer()` 抛 "current player missing"，未捕获即杀掉整个进程
   * （联机实测：打完整一局、结算重开时服务端 exit 1）。
   */
  private gameGeneration = 0;
  private closing = false;
  private readonly aiLoop: GameAiLoop | SystemOneAgent | null;
  private readonly localAiEngine: LocalAiEngine | null;
  private aiPlayerIds: string[] = [];
  private readonly roundBattlefieldHistory = new Map<number, string[]>();
  private readonly contextRounds: number;

  private get reconnectTimeoutMs(): number {
    return this.options.reconnectTimeoutMs ?? 60_000;
  }

  private get maxConnections(): number {
    return this.options.maxConnections ?? 32;
  }

  /** 房主开关（`--allow-general-pick`）：关闭时玩家的 `--general` 调试参数整体不可用。 */
  private get allowGeneralPick(): boolean {
    return this.options.allowGeneralPick === true;
  }

  private get interactionTimeoutMs(): number {
    return this.options.interactionTimeoutMs ?? 120_000;
  }

  private get joinTimeoutMs(): number {
    return this.options.joinTimeoutMs ?? 30_000;
  }

  /** 当前 TCP 连接集合；迟初始化以兼容热重载后缺少新字段的存活实例。 */
  private connections(): Set<Socket> {
    this.liveConnections ??= new Set<Socket>();
    return this.liveConnections;
  }

  private seatTokensMap(): Map<string, string> {
    this.seatTokens ??= new Map<string, string>();
    return this.seatTokens;
  }

  private seatSourcesMap(): Map<string, string> {
    this.seatSources ??= new Map<string, string>();
    return this.seatSources;
  }

  /** 座位指定的武将（调试参数 `--general=`）；迟初始化以兼容热重载后缺少新字段的存活实例。 */
  private seatGeneralsMap(): Map<string, string> {
    this.seatGenerals ??= new Map<string, string>();
    return this.seatGenerals;
  }

  /**
   * 座位接管校验（重连 / 同名顶座）——playerId 与玩家名在对局中都是公开信息，
   * 因此"知道 id 就能顶座"是不能接受的：
   * 1. 带座位令牌且匹配 → 放行；
   * 2. 未带令牌，但连接来自该座位当初加入的同一台机器（来源指纹一致）→ 放行，
   *    这样尚未存储令牌的现有 CLI/WebUI/Go 客户端在本机重连依旧可用；
   * 3. 其余情况拒绝（老客户端会拿到明确提示，而不是静默失败）。
   */
  private verifySeatClaim(playerId: string, socket: Socket, seatToken?: string): { ok: true } | { ok: false; message: string } {
    const expected = this.seatTokensMap().get(playerId);
    if (seatToken) {
      if (expected && seatToken === expected) {
        return { ok: true };
      }
      return { ok: false, message: "座位令牌不匹配：不能接管他人的座位" };
    }
    const source = this.getSourceInfo(socket);
    const seatSource = this.seatSourcesMap().get(playerId);
    if (source.verified && seatSource && source.fingerprint === seatSource) {
      return { ok: true };
    }
    return {
      ok: false,
      message: "缺少座位令牌且不是原设备：为防止顶替座位，请更新到最新客户端或改用原设备重连",
    };
  }

  private seatTokenOf(playerId: string): string {
    const tokens = this.seatTokensMap();
    const existed = tokens.get(playerId);
    if (existed) {
      return existed;
    }
    const token = randomUUID().replace(/-/g, "");
    tokens.set(playerId, token);
    return token;
  }

  constructor(private readonly options: GameServerOptions, game = new SanGuoGame(secureRng)) {
    this.game = game;
    this.game.setDeferDyingResolution(true);
    this.contextRounds = options.aiContextRounds ?? DEFAULT_CONTEXT_ROUNDS;
    // 无论是否配置 AI 座位都构建决策引擎：断线托管需要为掉线的人类玩家代打（
    // 与 --ai-driver 一致：qwen/ollama 走 LLM，simple 走本地策略）。
    const rulesText = this.loadRules();
    this.localAiEngine = new LocalAiEngine(rulesText);
    this.localAiEngine.setMaxContextRounds(this.contextRounds);
    this.localAiEngine.setAllowNonAiSeats(true);
    const driver = options.aiDriver ?? "qwen";
    if (driver === "simple") {
      this.aiLoop = null;
    } else if (driver === "system-one") {
      this.aiLoop = SystemOneAgent.createFromEnv();
    } else {
      this.aiLoop = new GameAiLoop(rulesText, driver);
      this.aiLoop.setAllowNonAiSeats(true);
      this.aiLoop.setMaxContextRounds(this.contextRounds);
      this.aiLoop.setThinkingMs(options.aiThinkingMs ?? 1200);
      if (options.aiReasoning) {
        this.aiLoop.setReasoningMode(options.aiReasoning);
      }
      // Hybrid：LLM + Jev 判断层（不再使用本地决策模型）。
      // 配置 JEV_* 才启用 Jev 判断；未配置则退回纯 LLM。--hybrid=false / SG_AI_HYBRID=false 同样关闭。
      const hybridEnabled = options.hybrid ?? process.env.SG_AI_HYBRID !== "false";
      if (hybridEnabled && JevAdvisor.isConfigured()) {
        this.aiLoop.setFastAdvisor(new JevAdvisor(rulesText));
      }
    }
    if (this.aiLoop instanceof SystemOneAgent) {
      this.aiLoop.reset();
    }
  }

  private loadRules(): string {
    const path = this.options.rulesPath ?? resolve(process.cwd(), "rules.md");
    try {
      // 武将技能改为按本局动态注入（见 agent/match-context.ts），基础规则里剔除 §14/§16.3 避免全量武将知识进入上下文。
      return stripGeneralsSections(readFileSync(path, "utf-8"));
    } catch {
      return "";
    }
  }

  /** 追加对局日志（超出 LOGS_MAX_LINES 时裁剪最旧行，防止无限对局内存增长）；debug 等级下回显并写入 devlog/server-log.md。 */
  private log(...lines: string[]): void {
    this.logs.push(...lines);
    if (this.logs.length > LOGS_MAX_LINES) {
      this.logs = this.logs.slice(-LOGS_MAX_LINES);
    }
    if (this.options.logLevel !== "debug") {
      return;
    }
    const timestamp = new Date().toISOString();
    const text = lines.map((line) => `[${timestamp}] ${line}`).join("\n");
    console.log(`[server] ${text}`);
    try {
      const dir = resolve(process.cwd(), "devlog");
      mkdirSync(dir, { recursive: true });
      appendFileSync(resolve(dir, "server-log.md"), `${text}\n`, "utf-8");
    } catch {
      // 文件日志写入失败不影响对局
    }
  }

  private buildAiConfigs(): NetworkPlayerConfig[] {
    return Array.from({ length: this.options.aiCount ?? 0 }, (_, index) => ({
      id: `ai-${index + 1}`,
      name: `${AI_NAME_PREFIX}${AI_NAME_SEQUENCE[index] ?? String(index + 1)}`,
      isAI: true,
    }));
  }

  /** 真人座位配置：带上 join 时用调试参数 `--general=` 指定的武将（重开一局仍沿用）。 */
  private buildHumanConfigs(peers: Peer[] = Array.from(this.peers.values())): NetworkPlayerConfig[] {
    return peers.map((peer) => {
      const general = this.seatGeneralsMap().get(peer.id);
      return { id: peer.id, name: peer.name, ...(general ? { general } : {}) };
    });
  }

  private get humanSlots(): number {
    return Math.max(1, this.options.playerCount - (this.options.aiCount ?? 0));
  }

  private trackBattlefield(): void {
    const snapshot = this.game.getSnapshot();
    trackRoundBattlefield(this.roundBattlefieldHistory, snapshot.turn, buildBattlefieldLines(snapshot.players), this.contextRounds);
  }

  listen(): Promise<number> {
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.options.port, this.options.host, () => {
        console.log(`联机房间已启动：${this.options.host}:${this.options.port}，等待 ${this.options.playerCount} 名玩家`);
        resolve((server.address() as { port: number } | null)?.port ?? this.options.port);
      });
    });
  }

  async close(): Promise<void> {
    if (!this.server) return;
    this.closing = true;
    this.clearDisconnected();
    await new Promise<void>((resolve) => {
      this.server!.close(() => {
        for (const peer of this.peers.values()) peer.socket.destroy();
        this.peers.clear();
        resolve();
      });
    });
  }

  /**
   * 热重载引擎逻辑（主机控制台 `reload` 命令触发）：
   * 进行中的对局不中断，`SanGuoGame` 方法与技能钩子换成最新源码实现；
   * 之后新开的对局也使用新逻辑。只覆盖 `src/engine`，AI 层修改仍需重启。
   */
  async hotReloadEngine(): Promise<{ ok: boolean; message: string }> {
    try {
      const { gameClass, report } = await hotReloadEngine(this.game);
      this.gameClass = gameClass;
      const message = `🔄 引擎热重载成功（源码指纹 ${report.sourceHash}），进行中的对局已切换到新逻辑`;
      this.log(message);
      this.broadcastState();
      return { ok: true, message };
    } catch (error) {
      const message = `❌ 引擎热重载失败：${(error as Error).message}`;
      this.log(message);
      return { ok: false, message };
    }
  }

  getDisconnectedIds(): string[] {
    return Array.from(this.disconnectedIds);
  }

  clearDisconnected(): void {
    this.disconnected.clear();
    this.disconnectedIds.clear();
    this.takeoverIds.clear();
    this.activeDrivers.clear();
    this.seatEpoch.clear();
  }

  private isAiPlayer(playerId: string): boolean {
    return this.aiPlayerIds.includes(playerId);
  }

  /** 座位当前是否由 AI 驱动：原生 AI 座位 + 断线托管的人类座位。 */
  private isAiDriven(playerId: string): boolean {
    if (this.aiPlayerIds.includes(playerId) || this.takeoverIds.has(playerId)) {
      return true;
    }
    // 兜底：游戏预初始化（测试/直接传入）时 aiPlayerIds 可能未赋值，以引擎的 isAI 为准。
    const player = this.game.getSnapshot().players.find((item) => item.id === playerId);
    return player?.isAI ?? false;
  }

  private bumpEpoch(playerId: string): void {
    this.seatEpoch.set(playerId, this.getEpoch(playerId) + 1);
  }

  private getEpoch(playerId: string): number {
    return this.seatEpoch.get(playerId) ?? 0;
  }

  /** 驱动循环每次 await 后校验：epoch 变化说明玩家已重连/再次掉线，或服务器正在关闭，应停止代打。 */
  private isStaleDrive(playerId: string, driveEpoch: number, gameGeneration = this.gameGeneration): boolean {
    return this.closing || this.gameGeneration !== gameGeneration || this.getEpoch(playerId) !== driveEpoch;
  }

  /**
   * 旧调用栈应立即停止推进：对局已换代、已结束，或当前 `this.game` 是"还没有玩家"的空对局
   * （`restartGame()` 在重开时人数不足会留下这样一个空对局；此时 `currentPlayer` getter 会抛错）。
   * 注意不能用 `!this.started`：测试会把对局直接注入 GameServer 后调用这些流程，此时 started 为 false。
   */
  private isStaleGame(generation: number): boolean {
    return this.gameGeneration !== generation || this.game.isGameOver() || this.game.getSnapshot().players.length === 0;
  }

  private async restartGame(): Promise<void> {
    this.confirmedNext.clear();
    this.gameGeneration += 1;
    this.game = new this.gameClass(secureRng);
    this.game.setDeferDyingResolution(true);
    this.logs.length = 0;
    this.nextPlayerNumber = 1;
    this.pendingAction = null;
    this.clearPendingInteraction();
    this.clearDisconnected();
    this.roundBattlefieldHistory.clear();
    const onlinePeers = Array.from(this.peers.values());
    if (onlinePeers.length < this.humanSlots) {
      this.started = false;
      return;
    }
    const aiConfigs = this.buildAiConfigs();
    this.aiPlayerIds = aiConfigs.map((config) => config.id);
    await this.game.initNetworkGame(
      [...this.buildHumanConfigs(onlinePeers), ...aiConfigs],
      this.options.openingHandCount,
      false,
    );
    for (const peer of onlinePeers) {
      this.game.setDecisionHandler(peer.id, (request) => this.requestPeerDecision(peer.id, request));
    }
    this.registerAiDecisionHandlers();
    if (this.aiLoop instanceof SystemOneAgent) {
      this.aiLoop.reset();
    } else if (this.aiLoop) {
      this.aiLoop.start(this.game.getSnapshot());
      this.aiLoop.getFastAdvisor()?.reset();
    }
    this.logs = [];
    this.started = true;
    this.broadcast({ type: "game_restarting", message: "新一局即将开始" });
    this.beginTurn();
  }

  /**
   * 手动续局（autoRestartAfterGameOver=false）的「全员确认」判定。
   * `confirm_next`、真人断线（`disconnect()`）与重连（`handleReconnect()`）后都调用一次：
   * - 只认当前在线真人：已断线者的确认在断线时已从 `confirmedNext` 移除，重连后须重新确认；
   * - 在线真人全部确认，且在线人数达到真人座位数 → 开启下一局；
   * - 在线真人全部确认，但有座位断线（在线人数 < 真人座位数）→ **不重开**，保留断线者的座位
   *   与重连信息，广播「等待断线玩家重连」；断线者重连并确认后再开局。
   *   （以前这里会照打「开启下一局」却在 `restartGame()` 里因人数不足回大厅、清掉断线者座位。）
   * @param confirmer 刚点确认的玩家（只用于日志）；断线/重连触发时不传。
   */
  private evaluateConfirmNext(confirmer?: Peer): void {
    if (this.options.autoRestartAfterGameOver || !this.started || !this.game.isGameOver() || this.restarting) {
      return;
    }
    const humans = Array.from(this.peers.values());
    const onlineIds = new Set(humans.map((p) => p.id));
    for (const id of [...this.confirmedNext]) {
      if (!onlineIds.has(id)) this.confirmedNext.delete(id);
    }
    const confirmedCount = humans.filter((p) => this.confirmedNext.has(p.id)).length;
    const allConfirmed = humans.length > 0 && confirmedCount === humans.length;
    if (!allConfirmed) {
      if (confirmer) {
        this.log(`${confirmer.name} 确认下一局（${confirmedCount}/${humans.length} 人已确认）`);
        this.broadcastState();
      }
      return;
    }
    if (humans.length < this.humanSlots) {
      const waitingNames = Array.from(this.disconnected.values());
      const missing = waitingNames.length > 0 ? `：${waitingNames.join("、")}` : "";
      this.log(
        `在线真人已全部确认下一局（${confirmedCount}/${humans.length}），但仍有座位未在线（${humans.length}/${this.humanSlots}）${missing}，等待其重连并确认后开局`,
      );
      this.broadcastState();
      return;
    }
    void this.requestRestart().then((ok) => {
      if (ok) {
        this.log(`所有真人玩家已确认，开启下一局`);
      }
    });
  }

  private async checkAndHandleGameOver(): Promise<void> {
    if (!this.game.isGameOver() || this.restarting) return;
    this.restarting = true;
    const snapshot = this.game.getSnapshot();
    const winner = snapshot.winner;
    const msg = '游戏结束：' + (winner === 'draw' ? '平局！' : (winner === 'human' ? '人类玩家胜利！' : 'AI 玩家胜利！'));
    this.broadcast({ type: "game_over", winner, message: msg });
    this.log(msg);
    if (!this.options.autoRestartAfterGameOver) {
      // 手动续局：只广播结束，不开下一局——等所有在线真人玩家都点「确认下一局」才重开。
      this.confirmedNext.clear();
      this.restarting = false;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await this.restartGame();
    this.restarting = false;
  }

  /** 对局是否已结束（宿主轮询检测用，配合 autoRestartAfterGameOver=false）。 */
  isGameOver(): boolean {
    return this.game.isGameOver();
  }

  /** 对局结果摘要；未结束时返回 null（宿主用于生成「等待确认续局」公告）。 */
  getGameResult(): { winner: "human" | "ai" | "draw" | null; message: string } | null {
    if (!this.game.isGameOver()) {
      return null;
    }
    const winner = this.game.getSnapshot().winner;
    const message = '游戏结束：' + (winner === 'draw' ? '平局！' : (winner === 'human' ? '人类玩家胜利！' : 'AI 玩家胜利！'));
    return { winner, message };
  }

  /**
   * 宿主在真人玩家确认后手动开启下一局（配合 autoRestartAfterGameOver=false）。
   * 仅在当前对局已结束时生效；已连接玩家收到 game_restarting 广播后无缝进入新一局，
   * 人数不足时回到等待加入状态（started=false）。
   */
  async requestRestart(): Promise<boolean> {
    if (this.restarting || !this.game.isGameOver()) {
      return false;
    }
    this.restarting = true;
    try {
      await this.restartGame();
      return true;
    } finally {
      this.restarting = false;
    }
  }

  private accept(socket: Socket): void {
    const connections = this.connections();
    if (connections.size >= this.maxConnections) {
      // 连接数上限：明确回一条错误再断开，避免静默拒绝导致难排障。
      this.send(socket, { type: "error", message: `房间连接数已达上限（${this.maxConnections}）` });
      socket.destroySoon();
      return;
    }
    connections.add(socket);
    const parser = new JsonLineParser<ClientMessage>(this.options.maxLineChars);
    socket.setEncoding("utf8");
    socket.setKeepAlive(true, 5000); // detect dead connections within ~10s
    // 握手超时：连上却一直不 join/reconnect 的空连接不长期占用名额。
    const joinTimer = setTimeout(() => {
      if (!this.peers.has(socket)) {
        this.send(socket, { type: "error", message: "长时间未加入房间，连接已断开" });
        socket.destroy();
      }
    }, this.joinTimeoutMs);
    // 不要让这个兜底计时器把进程（或测试进程）吊住：服务器本身由监听 socket 保活。
    joinTimer.unref?.();
    socket.on("data", (chunk: string) => {
      try {
        for (const message of parser.push(chunk)) this.handle(socket, parser, message);
      } catch (error) {
        if (error instanceof LineTooLongError) {
          // 超长消息之后的字节流无法安全丢弃，直接断开该连接（destroySoon 先冲刷错误消息）。
          this.send(socket, { type: "error", message: error.message });
          socket.destroySoon();
          return;
        }
        this.send(socket, { type: "error", message: "消息格式无效" });
      }
    });
    socket.on("close", () => {
      clearTimeout(joinTimer);
      connections.delete(socket);
      this.sourceFingerprints.delete(socket);
      this.disconnect(socket);
    });
    socket.on("error", () => this.disconnect(socket));
  }

  private handle(socket: Socket, parser: JsonLineParser<ClientMessage>, message: ClientMessage): void {
    if (message.type === "source") {
      // 客户端机器标识：CLI/浏览器发送；中继会补上浏览器真实 IP 再转发。
      this.sourceFingerprints.set(socket, {
        ip: message.ip ?? socket.remoteAddress ?? "unknown",
        machineId: message.machineId,
      });
      return;
    }
    if (message.type === "reconnect") {
      const claim = this.verifySeatClaim(message.playerId, socket, message.seatToken);
      if (!claim.ok) {
        this.send(socket, { type: "error", message: claim.message });
        socket.end();
        return;
      }
      this.handleReconnect(socket, parser, message.playerId, message.version);
      return;
    }
    if (message.type === "join") {
      this.handleJoin(socket, parser, message.name, message.version, message.general);
      return;
    }
    const peer = this.peers.get(socket);
    if (!peer || !this.started) return;
    if (message.type === "leave") {
      this.broadcast({ type: "player_disconnected", playerName: peer.name, waitTimeSeconds: this.reconnectTimeoutMs / 1000 });
      this.send(socket, { type: "closed", message: "你已主动退出房间，仍可在超时内重连" });
      this.disconnect(socket, true);
    } else if (message.type === "action") {
      void this.handleAction(peer, message);
    } else if (message.type === "discard") {
      void this.handleDiscard(peer, message.handIndex);
    } else if (message.type === "interaction") {
      this.handleInteraction(peer, message.decision);
    } else if (message.type === "advisor") {
      void this.handleAdvisor(peer, message.kind);
    } else if (message.type === "confirm_next") {
      // 结算画面：autoRestartAfterGameOver=false 时，需所有在线真人玩家都点「确认下一局」才开下一局。
      if (!this.options.autoRestartAfterGameOver) {
        if (!this.game.isGameOver()) return;
        this.confirmedNext.add(peer.id);
        this.evaluateConfirmNext(peer);
        return;
      }
      // 自动重开模式：保持原行为（首个确认即尝试重启）。
      void this.requestRestart().then((ok) => {
        if (ok) {
          this.log(`${peer.name} 确认下一局`);
        }
      });
    }
  }

  /** 来源信息：有机器标识的连接视为“已验证机器”（参加同机校验）；否则降级为仅按 IP 指纹，不参与机器校验。 */
  private getSourceInfo(socket: Socket): SourceInfo {
    const info = this.sourceFingerprints.get(socket);
    if (info && info.machineId) {
      return { fingerprint: fingerprintOf(info.ip, info.machineId), verified: true };
    }
    return { fingerprint: fingerprintOf(socket.remoteAddress ?? "unknown", ""), verified: false };
  }

  private handleJoin(socket: Socket, parser: JsonLineParser<ClientMessage>, name: string, version: number, general?: string): void {
    const trimmed = name.trim().slice(0, 20);
    if (!trimmed) {
      this.send(socket, { type: "error", message: "玩家名称不能为空" });
      return;
    }
    if (this.buildAiConfigs().some((config) => config.name === trimmed)) {
      this.send(socket, { type: "error", message: "该名称已被 AI 玩家占用，请换一个名字" });
      return;
    }
    // 同机校验：指纹 = sha1(IP:机器标识)，同一台机器（浏览器 localStorage / CLI 配置文件一致）
    // 同时只允许一个活跃玩家，防“双开不同名整人”。同一公网 IP（NAT）下不同机器标识不同，不会误伤。
    // 未提供机器标识的连接（旧客户端）跳过机器校验；重连（reconnect）不走此路径。
    if (!this.options.allowMultiConnectionsPerSource) {
      const mine = this.getSourceInfo(socket);
      if (mine.verified) {
        const sameSource = Array.from(this.peers.values()).find((peer) => {
          const theirs = this.getSourceInfo(peer.socket);
          return theirs.verified && theirs.fingerprint === mine.fingerprint;
        });
        if (sameSource) {
          this.send(socket, {
            type: "closed",
            message: `本机已有玩家「${sameSource.name}」在线：同一台机器同一时间只允许一个玩家（防止双开），请先关闭另一个窗口/终端`,
          });
          socket.end();
          return;
        }
      }
    }
    if (this.started) {
      // 已开局：--general 是"新座位指定武将"用的调试参数，重连只能沿用本座位当前武将，
      // 明确记一条日志而不是静默丢弃参数。
      if (general !== undefined && general.trim() !== "") {
        this.log(`${trimmed} 在已开局的对局中重连，--general 调试参数被忽略（沿用本座位当前武将）`);
      }
      // Normal reconnection: player is in disconnected map (clean disconnect)
      const entry = Array.from(this.disconnected.entries()).find(([, playerName]) => playerName === trimmed);
      if (entry) {
        this.handleReconnect(socket, parser, entry[0], version);
        return;
      }
      // Client crash / ungraceful disconnect: player exists in game but not in
      // disconnected map. Force-kick the old peer and treat as reconnect.
      // 跨机同名视为“换设备接管”：通知旧连接停止，避免两端互相抢座。
      const gamePlayer = this.game.getSnapshot().players.find((p) => p.name === trimmed);
      if (gamePlayer) {
        // 座位仍在线时，先证明身份（令牌或原设备指纹）才允许顶掉旧连接；
        // 座位已离线（玩家已退出/断线）时维持原有的“换设备登录”行为。
        const seatOnline = Array.from(this.peers.values()).some((peer) => peer.id === gamePlayer.id);
        if (seatOnline) {
          const claim = this.verifySeatClaim(gamePlayer.id, socket, undefined);
          if (!claim.ok) {
            this.send(socket, { type: "error", message: `${claim.message}（该名字正在对局中）` });
            socket.end();
            return;
          }
        }
        for (const [s, p] of this.peers) {
          if (p.id === gamePlayer.id) {
            this.send(s, { type: "closed", message: `你的名字「${trimmed}」已在其他设备登录，本连接已关闭` });
            this.peers.delete(s);
            s.end();
          }
        }
        this.disconnected.set(gamePlayer.id, trimmed);
        this.disconnectedIds.add(gamePlayer.id);
        this.handleReconnect(socket, parser, gamePlayer.id, version);
        return;
      }
      this.send(socket, { type: "error", message: "房间已开始" });
      return;
    }
    // 调试参数 --general=<武将名>：只对新加入的座位生效，而且**房主必须先开启**
    // （--allow-general-pick，默认关闭）。名称必须命中已加载的武将池
    // （host 默认 builtin，外部包需 --generals-pool=all），且同一局内不能被两个座位选走
    // ——后者会让建局直接失败，因此在这里先到先得地拒绝，而不是等到开局才报错。
    const requestedGeneral = general?.trim() ? general.trim() : undefined;
    if (requestedGeneral !== undefined) {
      if (!this.allowGeneralPick) {
        this.send(socket, {
          type: "error",
          message: "主机未开启武将自选（房主需以 --allow-general-pick 启动），请去掉 --general 后重新加入",
        });
        socket.end();
        return;
      }
      if (!GENERAL_LIBRARY.some((item) => item.name === requestedGeneral)) {
        this.send(socket, {
          type: "error",
          message: `武将「${requestedGeneral}」不在已加载的武将池中（主机可用 --generals-pool=all 加载外部武将包）`,
        });
        socket.end();
        return;
      }
      const claimed = Array.from(this.peers.values()).find((peer) => this.seatGeneralsMap().get(peer.id) === requestedGeneral);
      if (claimed) {
        this.send(socket, {
          type: "error",
          message: `武将「${requestedGeneral}」已被玩家「${claimed.name}」选走，请换一个（--general=<武将名>）`,
        });
        socket.end();
        return;
      }
    }
    if (this.peers.size >= this.humanSlots) {
      this.send(socket, { type: "error", message: "房间已满" });
      return;
    }
    if (Array.from(this.peers.values()).some((peer) => peer.name === trimmed)) {
      this.send(socket, { type: "closed", message: "该名字已被占用，请换一个名字" });
      socket.end();
      return;
    }
    if (version !== NETWORK_PROTOCOL_VERSION) {
      this.send(socket, { type: "error", message: "客户端协议版本不兼容" });
      socket.end();
      return;
    }
    let peerId = `online-${this.nextPlayerNumber++}`;
    try {
      const existingPlayer = this.game.getSnapshot().players.find((p) => p.name === trimmed);
      if (existingPlayer) peerId = existingPlayer.id;
    } catch {}
    const peer: Peer = { id: peerId, name: trimmed, socket, parser };
    this.peers.set(socket, peer);
    const seatToken = this.seatTokenOf(peer.id);
    const joinSource = this.getSourceInfo(socket);
    if (joinSource.verified) {
      this.seatSourcesMap().set(peer.id, joinSource.fingerprint);
    }
    if (requestedGeneral !== undefined) {
      this.seatGeneralsMap().set(peer.id, requestedGeneral);
      this.log(`${trimmed} 使用调试参数指定武将：${requestedGeneral}`);
      console.log(`${trimmed} 使用调试参数指定武将：${requestedGeneral}`);
    }
    this.send(socket, { type: "welcome", playerId: peer.id, roomSize: this.options.playerCount, seatToken });
    this.broadcastLobby();
    if (this.peers.size === this.humanSlots) this.startGame();
  }

  private handleReconnect(socket: Socket, parser: JsonLineParser<ClientMessage>, playerId: string, version: number): void {
    if (version !== NETWORK_PROTOCOL_VERSION) {
      this.send(socket, { type: "error", message: "客户端协议版本不兼容" });
      socket.end();
      return;
    }
    let playerName = this.disconnected.get(playerId);
    if (!playerName) {
      // Player not in disconnected map — might be a stale peer (client crash,
      // network partition where TCP close wasn't detected). Check if the player
      // exists in the game and if so, force-kick the old peer.
      const gamePlayer = this.game.getSnapshot().players.find((p) => p.id === playerId);
      if (!gamePlayer) {
        this.send(socket, { type: "error", message: "没有找到可重连的玩家" });
        socket.end();
        return;
      }
      playerName = gamePlayer.name;
    }
    this.disconnected.delete(playerId);
    this.disconnectedIds.delete(playerId);
    // Remove any old peer entries for this playerId to prevent
    // the stale socket's close handler from interfering with reconnection.
    // 明确告知旧连接"座位已被接管"，否则旧客户端会继续自动重连、与新连接互相抢座。
    for (const [s, p] of this.peers) {
      if (p.id === playerId) {
        this.send(s, { type: "closed", message: "你的座位已在其他设备登录，本连接已关闭" });
        this.peers.delete(s);
        s.end();
      }
    }
    const peer: Peer = { id: playerId, name: playerName, socket, parser };
    this.peers.set(socket, peer);
    // 接管成功后把来源指纹绑到当前设备：换了设备的玩家之后断线重连（尚未存储令牌）才不会自锁。
    const reconnectSource = this.getSourceInfo(socket);
    if (reconnectSource.verified) {
      this.seatSourcesMap().set(playerId, reconnectSource.fingerprint);
    }
    // 重连即交还控制权：终止在途的 AI 代打，座位决策改回由该玩家的 socket 提供。
    const wasTakenOver = this.takeoverIds.delete(playerId);
    this.bumpEpoch(playerId);
    this.game.setDecisionHandler(playerId, (request) => this.requestPeerDecision(playerId, request));
    this.send(socket, { type: "reconnect_ok", playerId });
    if (this.pendingInteraction?.playerId === playerId) {
      this.send(socket, { type: "interaction", request: this.pendingInteraction.request });
    }
    this.broadcast({ type: "player_reconnected", playerName });
    this.log(wasTakenOver ? `${playerName} 已重连，AI 控制权已交还` : `${playerName} 已重连`);
    console.log(wasTakenOver ? `${playerName} 已重连，AI 控制权已交还` : `${playerName} 已重连`);
    this.sendStateToPeer(peer);
    this.broadcastState();
    // 对局已结束时回来（结算那刻人不在房间）：客户端只靠 game_over 消息弹结算框，
    // 光靠 state 里的 gameOver 弹不出来，玩家会卡在"无确认按钮"的死局——这里给重连者补发一次。
    const endedResult = this.getGameResult();
    if (endedResult) {
      this.send(socket, { type: "game_over", winner: endedResult.winner, message: endedResult.message });
    }
  }

  private startGame(): void {
    this.started = true;
    void (async () => {
      const snapshot = this.game.getSnapshot();
      if (snapshot.players.length === 0) {
        const aiConfigs = this.buildAiConfigs();
        this.aiPlayerIds = aiConfigs.map((config) => config.id);
        this.log(
          ...(await this.game.initNetworkGame(
            [...this.buildHumanConfigs(), ...aiConfigs],
            this.options.openingHandCount,
            false,
          )),
        );
      }
      for (const peer of this.peers.values()) {
        this.game.setDecisionHandler(peer.id, (request) => this.requestPeerDecision(peer.id, request));
      }
      this.registerAiDecisionHandlers();
      if (this.aiLoop instanceof SystemOneAgent) {
        this.aiLoop.reset();
      } else if (this.aiLoop) {
        this.aiLoop.start(this.game.getSnapshot());
        this.aiLoop.getFastAdvisor()?.reset();
      }
      this.beginTurn();
    })();
  }

  private registerAiDecisionHandlers(): void {
    for (const aiId of this.aiPlayerIds) {
      this.game.setDecisionHandler(aiId, (request) => this.decideInteractionAi(aiId, request));
    }
  }

  /** 原生 AI 与断线托管共用的交互决策：choose-suit 等纯概率响应返回 null 走引擎自动决策。 */
  private async decideInteractionAi(playerId: string, request: InteractionRequest): Promise<InteractionDecision | null> {
    if (request.kind === "choose-suit") {
      return null; // 纯概率响应走引擎自动决策
    }
    if (this.aiLoop instanceof SystemOneAgent) {
      return this.aiLoop.decideInteraction(this.game.getSnapshot(), playerId, request)?.decision ?? null;
    }
    if (this.aiLoop) {
      const raced = await this.raceAiDecision(
        playerId,
        "响应决策",
        this.aiLoop.decideInteraction(this.game, playerId, request),
      );
      if (raced !== AI_DECISION_TIMEOUT) {
        return raced ?? null;
      }
      // 看门狗超时：远端引擎（LLM/Jev）没能按时应答，立刻用本地策略兜底，绝不让全桌继续等。
      return this.localAiEngine?.decideInteraction(this.game.getSnapshot(), playerId, request)?.decision ?? null;
    }
    // simple 驱动（aiLoop 为 null）：走本地策略引擎，不再掉进引擎无脑 autoDecision。
    if (this.localAiEngine) {
      return this.localAiEngine.decideInteraction(this.game.getSnapshot(), playerId, request)?.decision ?? null;
    }
    return null;
  }

  /**
   * 给 AI 决策套上看门狗：超过 `AI_DECISION_WATCHDOG_MS` 未返回则返回超时哨兵。
   * 被放弃的决策 Promise 仍在后台跑完（结果丢弃，不会再影响对局），但不会产生未处理拒绝。
   */
  private async raceAiDecision<T>(
    playerId: string,
    label: string,
    task: Promise<T>,
  ): Promise<T | typeof AI_DECISION_TIMEOUT> {
    const raw = Number.parseInt(process.env.SG_AI_DECISION_TIMEOUT_MS ?? "", 10);
    const timeoutMs = Number.isFinite(raw) && raw > 0 ? raw : AI_DECISION_WATCHDOG_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race<T | typeof AI_DECISION_TIMEOUT>([
        task.catch(() => null as T | null) as Promise<T | typeof AI_DECISION_TIMEOUT>,
        new Promise<typeof AI_DECISION_TIMEOUT>((resolve) => {
          timer = setTimeout(() => {
            this.log(
              `[看门狗] ${this.labelPlayer(playerId)} 的${label}超过 ${Math.round(timeoutMs / 1000)} 秒未返回，改用本地策略兜底`,
            );
            resolve(AI_DECISION_TIMEOUT);
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  /** 断线托管：把人类座位的交互决策改路由给 AI，并为 LLM 驱动注册子代理。 */
  private registerTakeoverSeat(playerId: string, player?: GameSnapshot["players"][number]): void {
    if (this.aiLoop instanceof SystemOneAgent) {
      this.game.setDecisionHandler(playerId, (request) => this.decideInteractionAi(playerId, request));
      return;
    }
    const seat = player ?? this.game.getSnapshot().players.find((item) => item.id === playerId);
    if (seat) {
      this.aiLoop?.registerSeatForTakeover(playerId, seat.name, seat.role, seat.general);
    }
    this.game.setDecisionHandler(playerId, (request) => this.decideInteractionAi(playerId, request));
  }

  /** 断线时改由 AI 应答正在等待的交互；若等待期间玩家已重连则放弃代答改为 pass。 */
  private async answerPendingForTakeover(playerId: string, pending: PendingInteraction, epoch: number): Promise<void> {
    try {
      if (this.isStaleDrive(playerId, epoch)) {
        pending.resolve({ choice: "pass" });
        return;
      }
      const decision = await this.decideInteractionAi(playerId, pending.request);
      pending.resolve(decision ?? { choice: "pass" });
    } catch {
      pending.resolve({ choice: "pass" });
    }
  }

  private requestPeerDecision(playerId: string, request: InteractionRequest): Promise<InteractionDecision> {
    return new Promise<InteractionDecision>((resolve) => {
      const previous = this.pendingInteraction;
      if (previous) {
        this.clearPendingInteraction();
        previous.resolve({ choice: "pass" });
      }
      const entry: PendingInteraction = { playerId, request, resolve, timer: null };
      // 超时视为"未响应"，按默认不响应（pass）继续结算——这不是替玩家出牌，
      // 而是不再让整局等一个不应答的连接；策略见 README「交互超时」。
      const timer = setTimeout(() => {
        if (this.pendingInteraction !== entry) {
          return;
        }
        this.pendingInteraction = null;
        const peerName = Array.from(this.peers.values()).find((item) => item.id === playerId)?.name ?? playerId;
        this.log(`${peerName} 超过 ${Math.round(this.interactionTimeoutMs / 1000)} 秒未响应，按默认不响应处理`);
        resolve({ choice: "pass" });
      }, this.interactionTimeoutMs);
      // 超时计时器不应把事件循环吊住（否则测试与一次性脚本会在结算后多等一整个超时时长）。
      timer.unref?.();
      entry.timer = timer;
      this.pendingInteraction = entry;
      const peer = Array.from(this.peers.values()).find((item) => item.id === playerId);
      if (peer) {
        this.send(peer.socket, { type: "interaction", request });
      } else if (!this.disconnected.has(playerId)) {
        // Player is not connected AND not AI-driven (断线托管会把该座位的 handler 切到 AI，
        // 因此正常流程不会走到这里)——自动 pass，避免牌局等待一个不在线的玩家。
        this.clearPendingInteraction();
        resolve({ choice: "pass" });
      }
    });
  }

  /** 清除当前挂起的交互请求并停止其超时计时器。 */
  private clearPendingInteraction(): void {
    const pending = this.pendingInteraction;
    if (!pending) {
      return;
    }
    this.pendingInteraction = null;
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
  }

  private handleInteraction(peer: Peer, decision: InteractionDecision): void {
    const pending = this.pendingInteraction;
    if (!pending || pending.playerId !== peer.id) {
      this.send(peer.socket, { type: "error", message: "当前不需要你决策" });
      return;
    }
    this.clearPendingInteraction();
    pending.resolve(decision);
  }

  private beginTurn(): void {
    const current = this.game.getCurrentPlayer();
    void this.runTurnStart(current.id);
  }

  private async askOptionalEffect(playerId: string, effect: SkillName | CardType, phase: "摸牌阶段" | "结束阶段"): Promise<void> {
    const effectLabel = effect as string;
    const reason = `${phase}是否发动${effectLabel}？`;
    this.game.setOptionalEffectDecision(playerId, effect, false);
    let decision: InteractionDecision | null;
    if (this.isAiDriven(playerId)) {
      decision = await this.decideInteractionAi(playerId, {
        kind: "optional-effect",
        requestId: 0,
        playerId,
        effect: effectLabel,
        reason,
      });
    } else {
      decision = await this.requestPeerDecision(playerId, {
        kind: "optional-effect",
        requestId: 0,
        playerId,
        effect: effectLabel,
        reason,
      });
    }
    if (decision?.choice === "effect") {
      this.game.setOptionalEffectDecision(playerId, effect, decision.enabled);
    }
  }

  private async runTurnStart(playerId: string): Promise<void> {
    const generation = this.gameGeneration;
    const effects = this.game.getTurnStartOptionalEffects(playerId);
    for (const effect of effects) {
      await this.askOptionalEffect(playerId, effect, "摸牌阶段");
    }
    const logs = await this.game.startTurn();
    // 判定阶段可能造成延迟结算的死亡（如闪电）：回合开始时是干净的结算边界，
    // 在此立即结算。若当前玩家阵亡则跳过其回合、推进到下一存活玩家。
    logs.push(...(await this.game.resolvePendingDeaths()));
    if (!this.game.getCurrentPlayer().alive) {
      logs.push(...(await this.game.ensureTurnState()));
    }
    this.log(...logs);
    this.trackBattlefield();
    this.broadcastState();
    await this.checkAndHandleGameOver();
    if (this.isStaleGame(generation)) return;
    if (this.game.consumePendingNextTurn()) {
      // 当前玩家在判定阶段阵亡，已推进到下一玩家：直接开始其回合
      this.beginTurn();
      return;
    }
    // startTurn 可能因「跳过出牌阶段」（乐不思蜀判定失败、翻面等）直接走完弃牌，
    // 把回合收尾挂起到 pendingTurnEndPlayer——正常路径由出牌/弃牌消息触发 resolveTurnEnd 消费，
    // 这里必须统一消费，否则真人/AI 回合都会卡死在弃牌阶段（pendingDiscardCount=0 且无动作可执行）。
    // resolveTurnEnd 内部自带保护：pendingTurnEndPlayer 为空或不属于当前玩家时直接返回。
    await this.resolveTurnEnd(playerId);
    if (!this.isStaleGame(generation) && this.isAiDriven(this.game.getCurrentPlayer().id)) {
      await this.driveAiTurn(this.game.getCurrentPlayer().id);
    }
  }

  private async driveAiTurn(aiId: string): Promise<void> {
    if (!this.localAiEngine) {
      return;
    }
    if (this.activeDrivers.has(aiId)) {
      return; // 已有驱动循环在跑（断线瞬间与回合流程并发时避免双驱）
    }
    this.activeDrivers.add(aiId);
    const driveEpoch = this.getEpoch(aiId);
    const gameGeneration = this.gameGeneration;
    const seatLabel = this.aiPlayerIds.includes(aiId) ? "[AI]" : "（托管）";
    try {
      let actionsTaken = 0;
      this.game.beginAiTurnProgress();
      while (true) {
        if (this.isStaleDrive(aiId, driveEpoch, gameGeneration)) {
          return; // 玩家已重连，交还控制权
        }
        if (this.game.isGameOver()) {
          return;
        }
        const snapshot = this.game.getSnapshot();
        const current = snapshot.players.find((player) => player.id === snapshot.currentPlayerId);
        if (!current || !current.alive || !this.isAiDriven(current.id) || current.id !== aiId) {
          return;
        }
        // 弃牌阶段：引擎只对 isAI 原生座位自动弃牌；断线托管的人类座位（isAI=false）
        // 必须由服务端主动弃牌，否则回合会永久卡死在弃牌阶段（getPlayableActions 为空、无人发 discard）。
        if (this.game.getPendingDiscardCount(aiId) > 0) {
          await this.discardPendingForAi(aiId, driveEpoch, gameGeneration);
          await this.resolveTurnEnd(aiId);
          continue;
        }
        if (this.game.getPlayableActions(aiId).length === 0) {
          return;
        }
        // 兜底：LLM 可能反复执行木牛流马「置入/取出」等无收益空转，动作数达上限强制收尾
        const actionLimit = computeAiTurnActionLimit(current.hand.length, current.treasureCards.length);
        if (actionsTaken >= actionLimit) {
          this.log(`${seatLabel} ${current.name} 回合动作已达上限（${actionLimit}），强制结束出牌`);
          this.broadcastInterimState();
          const ended = await this.forceEndAiTurn(aiId);
          if (!ended || this.isStaleDrive(aiId, driveEpoch, gameGeneration)) {
            return;
          }
          continue;
        }
        this.trackBattlefield();
        const previousRounds = buildRoundContexts(this.logs, this.roundBattlefieldHistory, snapshot.turn, this.contextRounds);
        if (!(this.aiLoop instanceof SystemOneAgent)) {
          this.aiLoop?.setPreviousRoundContexts(previousRounds);
        } else {
          this.aiLoop.syncRounds(previousRounds);
        }
        this.localAiEngine.syncPreviousRounds(previousRounds);
        // Hybrid-Jev 的身份推断账本：不同步它就只能看到"未知"，忠臣杀主公多半出在这里。
        if (this.aiLoop instanceof GameAiLoop) {
          const advisor = this.aiLoop.getFastAdvisor();
          if (advisor instanceof JevAdvisor) {
            advisor.syncRounds(previousRounds);
          }
        }
        this.log(`${seatLabel} ${current.name} 正在思考...`);
        this.broadcastInterimState();
        const picked = await pickAiTurnDecision(this.game, aiId, this.aiLoop, this.localAiEngine);
        if (this.isStaleDrive(aiId, driveEpoch, gameGeneration)) {
          return; // 决策期间玩家已重连，放弃本次代打出牌
        }
        const decision = picked.decision;
        if (!decision) {
          const ended = await this.forceEndAiTurn(aiId);
          if (!ended || this.isStaleDrive(aiId, driveEpoch, gameGeneration)) {
            return;
          }
          continue;
        }
        const targetText = decision.targetId ? ` -> ${this.labelPlayer(decision.targetId)}` : "";
        const reasonText = picked.fallbackReason ? `（回退原因：${picked.fallbackReason}）` : "";
        this.log(`[${picked.driverLabel}] ${current.name} 选择：${decision.action.label}${targetText}${reasonText}`);
        const targetName = decision.targetId
          ? this.game.getSnapshot().players.find((player) => player.id === decision.targetId)?.name ?? decision.targetId
          : undefined;
        this.log(`${current.name} 正在使用 ${decision.action.label}${targetName ? " 目标 " + targetName : ""}`);
        this.broadcastInterimState();
        const actionLogs = await this.game.playAction(aiId, decision.action, decision.targetId);
        if (this.isStaleDrive(aiId, driveEpoch, gameGeneration)) {
          return;
        }
        this.log(...actionLogs);
        this.log(...(await this.game.ensureTurnState()));
        this.log(...(await this.game.resolvePendingDeaths()));
        // 兜底：决策器零收益打转（木牛置入/取出、铁索反复重铸等局面重复）时强制收尾，
        // 与动作数上限互补——动作数未超但局面已循环也能截停。
        if (this.game.noteAiTurnProgress()) {
          this.log(`${seatLabel} ${current.name} 出牌陷入重复局面，强制结束出牌`);
          this.broadcastInterimState();
          const ended = await this.forceEndAiTurn(aiId);
          if (!ended || this.isStaleDrive(aiId, driveEpoch, gameGeneration)) {
            return;
          }
          continue;
        }
        this.trackBattlefield();
        this.broadcastState();
        await this.checkAndHandleGameOver();
        if (this.isStaleGame(gameGeneration)) {
          return; // 本局已结束并重开（或重开后人数不足未开局）：旧栈不得继续驱动新对局
        }
        await this.advanceIfCurrentPlayerDead();
        if (this.isStaleGame(gameGeneration)) {
          return;
        }
        if (!this.game.getCurrentPlayer().alive) {
          return;
        }
        if (this.game.getPendingDiscardCount(aiId) === 0) {
          await this.resolveTurnEnd(aiId);
        }
        await this.delay(AI_ACTION_PACING_MS);
        actionsTaken += 1;
      }
    } finally {
      this.activeDrivers.delete(aiId);
    }
  }

  /** AI 托管座位的弃牌阶段：逐张弃掉超出体力的手牌（引擎只自动处理 isAI 原生座位）。 */
  private async discardPendingForAi(aiId: string, driveEpoch: number, gameGeneration: number): Promise<void> {
    while (!this.isStaleDrive(aiId, driveEpoch, gameGeneration) && this.game.getPendingDiscardCount(aiId) > 0) {
      const options = this.game.getDiscardOptions(aiId);
      const first = options[0];
      if (!first) {
        break;
      }
      const logs = await this.game.discardForCurrentPlayer(aiId, first.handIndex);
      this.log(...logs);
      this.broadcastState();
      await this.delay(150);
    }
  }

  /** 强制结束当前 AI 的出牌阶段；返回 false 表示回合已终止（无人存活或无结束动作）。 */
  private async forceEndAiTurn(aiId: string): Promise<boolean> {
    const generation = this.gameGeneration;
    const forcedEndAction = this.game.getPlayableActions(aiId).find((action) => action.type === "end");
    if (!forcedEndAction) {
      return false;
    }
    const endLogs = await this.game.playAction(aiId, forcedEndAction);
    this.log(...endLogs);
    this.broadcastState();
    await this.checkAndHandleGameOver();
    if (this.isStaleGame(generation)) {
      return true; // 已换代/结束：调用方（AI 循环）会因 stale 自行退出
    }
    await this.advanceIfCurrentPlayerDead();
    if (this.isStaleGame(generation) || !this.game.getCurrentPlayer().alive) {
      return false;
    }
    if (this.game.getPendingDiscardCount(aiId) === 0) {
      await this.resolveTurnEnd(aiId);
    }
    await this.delay(AI_ACTION_PACING_MS);
    return true;
  }

  private labelPlayer(playerId: string): string {
    return this.game.getSnapshot().players.find((player) => player.id === playerId)?.name ?? playerId;
  }

  private async delay(ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      setTimeout(() => resolve(), ms);
    });
  }

  private async handleAction(peer: Peer, message: Extract<ClientMessage, { type: "action" }>): Promise<void> {
    if (this.pendingAction || this.pendingInteraction) {
      this.send(peer.socket, { type: "error", message: "正在等待其他玩家响应" });
      return;
    }
    if (this.game.getCurrentPlayer().id !== peer.id) {
      this.send(peer.socket, { type: "error", message: "现在不是你的回合" });
      return;
    }
    const action = this.game.getPlayableActions(peer.id)[message.actionIndex];
    if (!action) {
      this.send(peer.socket, { type: "error", message: "动作已失效，请按最新状态重新选择" });
      return;
    }
    this.pendingAction = {
      peer,
      action,
      ...(message.targetId ? { targetId: message.targetId } : {}),
      ...(message.selectedCardId ? { selectedCardId: message.selectedCardId } : {}),
    };
    await this.resolveAfterPlay();
  }

  private async resolveAfterPlay(): Promise<void> {
    if (!this.pendingAction) return;
    const generation = this.gameGeneration;
    const { peer, action, targetId, selectedCardId } = this.pendingAction;
    try {
      // Broadcast an interim state with empty actions before playAction.
      // This gives all clients immediate feedback (log line visible) without
      // prompting the attacker for a new action while the engine is resolving
      // interactions (dodge, skill triggers, etc.).
      const targetName = targetId
        ? this.game.getSnapshot().players.find((p) => p.id === targetId)?.name ?? targetId
        : undefined;
      if (action.type !== "end") {
        this.log(`${peer.name} 正在使用 ${action.label}${targetName ? " 目标 " + targetName : ""}`);
        this.broadcastInterimState();
      }

      const logs: string[] = [];
      logs.push(...(await this.game.playAction(peer.id, action, targetId, selectedCardId)));
      logs.push(...(await this.game.ensureTurnState()));
      logs.push(...(await this.game.resolvePendingDeaths()));
      this.log(...logs);
      this.broadcastState();

      await this.checkAndHandleGameOver();
      if (this.isStaleGame(generation)) return;
      await this.advanceIfCurrentPlayerDead();
      if (this.isStaleGame(generation) || !this.game.getCurrentPlayer().alive) return;
      if (this.game.getPendingDiscardCount(peer.id) === 0) {
        await this.resolveTurnEnd(peer.id);
      }
    } finally {
      this.pendingAction = null;
    }
  }

  private async handleDiscard(peer: Peer, handIndex: number): Promise<void> {
    const generation = this.gameGeneration;
    const logs = await this.game.discardForCurrentPlayer(peer.id, handIndex);
    this.log(...logs);
    this.broadcastState();
    await this.checkAndHandleGameOver();
    if (this.isStaleGame(generation)) return;
    if (this.game.getPendingDiscardCount(peer.id) === 0) {
      await this.resolveTurnEnd(peer.id);
    }
  }

  /**
   * 回合末策略复盘：捕获当前快照后在后台并行执行，不阻塞下一玩家出牌。
   * System-One 无复盘记忆，直接跳过。
   */
  private reviewStrategiesForTurnEnd(enderId: string): void {
    if (!this.aiLoop || this.aiLoop instanceof SystemOneAgent || this.aiPlayerIds.length === 0) {
      return;
    }
    const mode = this.options.aiStrategy ?? "own";
    const targets = this.aiPlayerIds.filter((aiId) => (mode === "own" ? aiId === enderId : true));
    if (targets.length === 0) {
      return;
    }
    const snapshot = this.game.getSnapshot();
    for (const aiId of targets) {
      const name = snapshot.players.find((player) => player.id === aiId)?.name ?? aiId;
      this.log(`[AI] ${name} 正在复盘局势...`);
      this.broadcastInterimState();
      void this.aiLoop.reviewStrategy(this.game, aiId, snapshot).catch(() => {// 后台复盘失败不影响对局
      });
    }
  }

  private async resolveTurnEnd(playerId: string): Promise<void> {
    const generation = this.gameGeneration;
    const enderId = this.game.consumePendingTurnEnd();
    if (enderId !== playerId) return;
    const player = this.game.getSnapshot().players.find((p) => p.id === playerId);
    // 阵亡玩家不再走回合结束流程：其回合已由 advanceIfCurrentPlayerDead 推进到下一玩家，
    // 此时再 finishTurn 会导致 currentPlayerIndex 被多推一位（跳过一个活人玩家）。
    if (!player || !player.alive) return;
    const effects = this.game.getTurnEndOptionalEffects(playerId);
    for (const effect of effects) {
      await this.askOptionalEffect(playerId, effect, "结束阶段");
    }
    {
      const logs = await this.game.finishTurn(player as any);
      this.log(...logs);
      this.trackBattlefield();
      this.broadcastState();
      await this.checkAndHandleGameOver();
      if (this.isStaleGame(generation)) return;
      this.reviewStrategiesForTurnEnd(playerId);
      if (this.game.consumePendingNextTurn()) {
        this.beginTurn();
      }
    }
  }

  private async advanceIfCurrentPlayerDead(): Promise<void> {
    const generation = this.gameGeneration;
    if (this.isStaleGame(generation)) {
      return; // 已换代/结束/未开局：不碰 currentPlayer（重开后的空对局会让 getter 抛错）
    }
    const current = this.game.getCurrentPlayer();
    if (current.alive) return;
    const logs: string[] = [`${current.name} 已阵亡`];
    logs.push(...(await this.game.resolvePendingDeaths()));
    this.log(...logs);
    this.broadcastState();
    await this.checkAndHandleGameOver();
    if (this.isStaleGame(generation)) return;
    this.reviewStrategiesForTurnEnd(current.id);
    if (this.game.consumePendingNextTurn()) {
      this.beginTurn();
      return;
    }
    // 延迟结算的死亡（如判定阶段被闪电劈死）可能在没有挂起下一回合时触发。
    // 此时直接跳过阵亡者、推进到下一存活玩家并开始其回合。
    // 注意：禁止无条件递归——currentPlayerIndex 未推进时会导致无限循环拖死服务器。
    this.log(...(await this.game.ensureTurnState()));
    this.broadcastState();
    await this.checkAndHandleGameOver();
    if (this.isStaleGame(generation)) return;
    if (this.game.consumePendingNextTurn()) {
      this.beginTurn();
    }
  }

  /** LLM 助手按座位冷却（毫秒时间戳；迟初始化以兼容热重载后缺少新字段的存活实例）。 */
  private advisorCooldownMap(): Map<string, number> {
    this.advisorCooldownUntil ??= new Map<string, number>();
    return this.advisorCooldownUntil;
  }

  /** 正在跑的 LLM 助手座位（防并发重复请求）。 */
  private advisorRunningSet(): Set<string> {
    this.advisorRunning ??= new Set<string>();
    return this.advisorRunning;
  }

  /** 规则助手用的行为账本同步（幂等：已处理过的轮次自动跳过）。 */
  private syncAdvisorEngine(): void {
    if (!this.localAiEngine) {
      return;
    }
    const snapshot = this.game.getSnapshot();
    this.localAiEngine.syncPreviousRounds(
      buildRoundContexts(this.logs, this.roundBattlefieldHistory, snapshot.turn, this.contextRounds),
    );
  }

  private buildRuleAdvisorLines(viewerId: string): string[] {
    if (!this.localAiEngine) {
      return ["规则助手暂不可用"];
    }
    this.syncAdvisorEngine();
    const snapshot = this.game.getSnapshot();
    return buildRuleAdvisorReport(snapshot, viewerId, this.localAiEngine.getRoleGuesses(snapshot, viewerId));
  }

  private async handleAdvisor(peer: Peer, kind: "rule" | "llm"): Promise<void> {
    const generation = this.gameGeneration;
    if (kind === "rule") {
      this.send(peer.socket, {
        type: "advisor_report",
        kind: "rule",
        lines: this.buildRuleAdvisorLines(peer.id),
      });
      return;
    }
    // LLM 助手：冷却 60 秒 + 单座位防并发；失败/未配置时回退规则结论。
    const now = Date.now();
    const cooldownUntil = this.advisorCooldownMap().get(peer.id) ?? 0;
    if (now < cooldownUntil) {
      this.send(peer.socket, {
        type: "advisor_report",
        kind: "llm",
        lines: [],
        notice: `LLM 助手冷却中（${Math.ceil((cooldownUntil - now) / 1000)}秒后再试），规则助手可即时使用`,
      });
      return;
    }
    if (this.advisorRunningSet().has(peer.id)) {
      this.send(peer.socket, {
        type: "advisor_report",
        kind: "llm",
        lines: [],
        notice: "上一次 LLM 复盘还在生成中，稍后再试",
      });
      return;
    }
    this.advisorRunningSet().add(peer.id);
    try {
      const ruleLines = this.buildRuleAdvisorLines(peer.id);
      const snapshot = this.game.getSnapshot();
      let advice: string | null = null;
      if (this.aiLoop instanceof GameAiLoop) {
        this.aiLoop.setPreviousRoundContexts(
          buildRoundContexts(this.logs, this.roundBattlefieldHistory, snapshot.turn, this.contextRounds),
        );
        advice = await this.aiLoop.requestPlayerAdvice(snapshot, peer.id, ruleLines);
      }
      if (this.isStaleGame(generation)) {
        return; // 等待期间对局已重开：旧快照的复盘不再下发
      }
      if (advice) {
        this.advisorCooldownMap().set(peer.id, Date.now() + 60_000);
        this.send(peer.socket, { type: "advisor_report", kind: "llm", lines: [...ruleLines, "—— LLM 复盘 ——", ...advice.split("\n")] });
      } else {
        this.send(peer.socket, {
          type: "advisor_report",
          kind: "llm",
          lines: ruleLines,
          notice: "LLM 暂不可用（未配置模型或请求失败），已附规则助手结论",
        });
      }
    } finally {
      this.advisorRunningSet().delete(peer.id);
    }
  }

  /** 本局所有玩家技能 id → 说明文本（内置+外部包统一走注册表，WebUI 展示用）。 */
  private buildSkillDescriptions(): Record<string, string> {
    const descriptions: Record<string, string> = {};
    for (const player of this.game.getSnapshot().players) {
      for (const skillId of player.skills) {
        descriptions[skillId] ??= resolveSkillDescriptor(skillId).description;
      }
    }
    return descriptions;
  }

  private sendStateToPeer(peer: Peer): void {
    const snapshot = this.game.getSnapshot();
    const actions = this.game.getPlayableActions(peer.id);
    const removableCards: Record<string, any[]> = {};
    for (const player of snapshot.players) {
      if (player.id !== peer.id && player.alive && !this.disconnectedIds.has(player.id)) {
        removableCards[player.id] = this.game.getRemovableCardOptions(player.id);
      }
    }
    this.send(peer.socket, {
      type: "state",
      snapshot: createClientSnapshot(snapshot, peer.id),
      actions,
      removableCards,
      pendingDiscardCount: snapshot.currentPlayerId === peer.id ? this.game.getPendingDiscardCount(peer.id) : 0,
      logs: this.logs.slice(-30),
      skillDescriptions: this.buildSkillDescriptions(),
    });
  }

  private broadcastLobby(): void {
    const players = [
      ...Array.from(this.peers.values()).map(({ id, name }) => ({ id, name })),
      ...this.buildAiConfigs().map(({ id, name }) => ({ id, name })),
    ];
    this.broadcast({ type: "lobby", players, roomSize: this.options.playerCount });
  }

  private broadcastState(): void {
    this.trackBattlefield();
    for (const peer of this.peers.values()) this.sendStateToPeer(peer);
  }

  /**
   * Broadcast a state snapshot with empty actions/removableCards/discard.
   * Used to give clients immediate feedback before a blocking action
   * resolution starts, without prompting them for new input.
   */
  private broadcastInterimState(): void {
    const skillDescriptions = this.buildSkillDescriptions();
    for (const peer of this.peers.values()) {
      const snapshot = this.game.getSnapshot();
      this.send(peer.socket, {
        type: "state",
        snapshot: createClientSnapshot(snapshot, peer.id),
        actions: [],
        removableCards: {},
        pendingDiscardCount: 0,
        logs: this.logs.slice(-30),
        skillDescriptions,
      });
    }
  }

  private disconnect(socket: Socket, alreadyNotified = false): void {
    const peer = this.peers.get(socket);
    if (!peer) return;
    this.peers.delete(socket);
    // 手动续局：断线者的确认作废（重连后须重新确认）；放在下面各个早返回之前，
    // 否则阵亡后退出的玩家会把确认留在集合里。
    const hadConfirmed = this.confirmedNext.delete(peer.id);
    if (!this.started) {
      // 未开局就离开：座位并不存在，连带清掉调试参数指定的武将——否则该 id 之后被复用时
      // 会把上一个人点的将"继承"给新座位（并且这个武将名也该立刻释放给别人选）。
      this.seatGeneralsMap().delete(peer.id);
      this.broadcastLobby();
      return;
    }
    const snapshot = this.game.getSnapshot();
    const player = snapshot.players.find((p) => p.id === peer.id);
    if (this.closing) {
      return;
    }
    if (player && !player.alive) {
      this.log(`${peer.name} 已阵亡退出`);
      console.log(`${peer.name} 阵亡退出，无需等待重连`);
      if (hadConfirmed || this.game.isGameOver()) this.evaluateConfirmNext();
      return;
    }
    // 断线托管：座位立即交给 AI（LLM 或本地策略）代打，玩家可随时重连取回控制权，
    // 不再有“超时未重连即关闭房间”的行为。
    this.takeoverIds.add(peer.id);
    this.bumpEpoch(peer.id);
    this.registerTakeoverSeat(peer.id, player);
    this.disconnected.set(peer.id, peer.name);
    this.disconnectedIds.add(peer.id);
    if (!alreadyNotified) {
      this.broadcast({ type: "player_disconnected", playerName: peer.name, waitTimeSeconds: this.reconnectTimeoutMs / 1000 });
    }
    this.log(`${peer.name} 断线了，AI 已托管其座位，可随时重连取回控制权`);
    console.log(`${peer.name} 断线，AI 托管中，可随时重连`);
    // 正在等待该玩家的交互请求改由 AI 应答（若等待期间玩家已重连则改为 pass）。
    if (this.pendingInteraction?.playerId === peer.id) {
      const pending = this.pendingInteraction;
      this.clearPendingInteraction();
      const epoch = this.getEpoch(peer.id);
      void this.answerPendingForTakeover(peer.id, pending, epoch);
    }
    // 若当前正是该玩家行动，立即驱动 AI 推进回合，避免牌局停滞。
    if (!this.game.isGameOver() && this.game.getCurrentPlayer().id === peer.id && player?.alive) {
      void this.driveAiTurn(peer.id);
    }
    this.broadcastState();
    // 结算画面上有人断线：剩余在线真人可能已全部确认，需重新判定（否则房间卡死）。
    this.evaluateConfirmNext();
  }

  private send(socket: Socket, message: ServerMessage): void {
    socket.write(encodeMessage(message));
  }

  private broadcast(message: ServerMessage): void {
    for (const peer of this.peers.values()) this.send(peer.socket, message);
  }
}
