import {
  GameAction,
  GameSnapshot,
  InteractionDecision,
  InteractionRequest,
  PlayerRole,
  RemovableCardOption,
} from "../engine/game.js";

export const NETWORK_PROTOCOL_VERSION = 4;

/** 快照玩家原样透传公开信息字段（statuses/handLimit/usedSkillsThisTurn/usedSkillsThisRound，
 * 旧客户端忽略未知字段，向后兼容不 bump 版本）；只遮手牌/身份/木牛内牌。 */
export type PublicPlayer = Omit<GameSnapshot["players"][number], "hand" | "role" | "treasureCards"> & {
  hand: GameSnapshot["players"][number]["hand"] | null;
  handCount: number;
  role: PlayerRole | "未知";
  treasureCards: GameSnapshot["players"][number]["treasureCards"] | null;
  treasureCardCount: number;
};

export type ClientSnapshot = Omit<GameSnapshot, "players"> & { players: PublicPlayer[] };

export type ClientMessage =
  /**
   * 加入房间。`general` 是**调试参数**（CLI `--general=<武将名>`）：指定本座位使用的武将，
   * 缺省仍为服务端随机分配。可选字段，老客户端不发即为原行为，因此不参与版本兼容判断。
   * 服务端会校验它必须存在于已加载的武将池、且未被其他座位选走，否则明确报错拒绝加入。
   */
  | { type: "join"; name: string; version: number; general?: string }
  | { type: "action"; actionIndex: number; targetId?: string; selectedCardId?: string }
  /**
   * 重连：`seatToken` 由服务端在 welcome 里签发。
   * 未提供令牌时，服务端会退一步校验"是否来自该座位当初加入的同一台机器"（来源指纹一致），
   * 因此尚未存储令牌的现有客户端在本机重连仍可成功；跨机顶座则会被明确拒绝。
   */
  | { type: "reconnect"; playerId: string; version: number; seatToken?: string }
  | { type: "discard"; handIndex: number }
  | { type: "interaction"; decision: InteractionDecision }
  | { type: "leave" }
  /** 结算画面：真人玩家点击「确认下一局」→ 服务端手动重启（配合 autoRestartAfterGameOver=false） */
  | { type: "confirm_next" }
  /** 玩家助手请求：rule=行为记账复盘（免费即时），llm=LLM 复盘（需服务端配模型，有冷却）。 */
  | { type: "advisor"; kind: "rule" | "llm" }
  // 机器标识（同机账号校验用，普通客户端在 join/reconnect 前发送）：
  // - CLI：从 ~/.clisanguo/machine-id 持久化读取；WebUI：localStorage 持久化。
  // - 中继会补上浏览器真实 IP 后转发给服务器，服务器以 sha1(IP:机器ID) 作为来源指纹。
  // 不发送此消息的连接（如旧 Go 客户端）视为“无法验证机器”，仅按名字规则处理。
  | { type: "source"; machineId: string; ip?: string };

export type ServerMessage =
  | { type: "welcome"; playerId: string; roomSize: number; /** 座位令牌：重连/接管座位时用于证明身份（客户端应持久化） */ seatToken?: string }
  | { type: "reconnect_ok"; playerId: string }
  | { type: "lobby"; players: Array<{ id: string; name: string }>; roomSize: number }
  | { type: "player_disconnected"; playerName: string; waitTimeSeconds: number }
  | { type: "player_reconnected"; playerName: string }
  | { type: "interaction"; request: InteractionRequest }
  | {
      type: "state";
      snapshot: ClientSnapshot;
      actions: GameAction[];
      removableCards: Record<string, RemovableCardOption[]>;
      pendingDiscardCount: number;
      logs: string[];
      /** 技能 id → 说明文本（服务端用 resolveSkillDescriptor 生成，覆盖内置+外部包；可选字段，旧客户端忽略）。 */
      skillDescriptions?: Record<string, string>;
    }
  /** 玩家助手报告：lines 为展示文本行，notice 为空表示正常。 */
  | { type: "advisor_report"; kind: "rule" | "llm"; lines: string[]; notice?: string }
  | { type: "error"; message: string }
  | { type: "closed"; message: string }
  | { type: "game_over"; winner: "human" | "ai" | "draw" | null; message: string }
  | { type: "game_restarting"; message: string };

export const encodeMessage = (message: ClientMessage | ServerMessage): string => `${JSON.stringify(message)}\n`;

export const createClientSnapshot = (snapshot: GameSnapshot, viewerId: string): ClientSnapshot => ({
  ...snapshot,
  players: snapshot.players.map((player) => ({
    ...player,
    hand: player.id === viewerId ? player.hand : null,
    handCount: player.hand.length,
    role: player.id === viewerId || player.role === PlayerRole.Lord || !player.alive ? player.role : "未知",
    treasureCards: player.id === viewerId ? player.treasureCards : null,
    treasureCardCount: player.treasureCards.length,
  })),
});
