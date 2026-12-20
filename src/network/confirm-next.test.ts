import assert from "node:assert/strict";
import { test } from "node:test";
import { CardType } from "../engine/cards.js";
import { SanGuoGame } from "../engine/game.js";
import { GameServer } from "./server.js";
import { TestClient } from "./test-helper.js";

/**
 * 手动续局（autoRestartAfterGameOver=false）「全员确认」回归（#23）：
 * - 甲确认 → 乙断线：不得卡死也不得打「开启下一局」却回大厅；应保留乙的座位、提示等待重连；
 * - 乙重连后仍需乙确认才开局；乙确认后开启下一局；
 * - 乙先确认再断线：其确认作废，日志计数不出现分子大于分母。
 */

const originalConsoleLog = console.log;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const createFinishedGame = async () => {
  const game = new SanGuoGame(() => 0.5);
  await game.initNetworkGame(
    [
      { id: "p1", name: "甲" },
      { id: "p2", name: "乙" },
    ],
    1,
    false,
  );
  const runtime = game as unknown as {
    players: Array<{ hand: Array<{ id: string; type: CardType; color: "red" | "black"; suit: string; rank: number }> }>;
    winner: string | null;
  };
  for (const player of runtime.players) {
    player.hand = [{ id: `${player.hand[0]?.id ?? "x"}-slash`, type: CardType.Slash, color: "red", suit: "heart", rank: 7 }];
  }
  runtime.winner = "human";
  return game;
};

const lastLogs = (client: TestClient): string => {
  const state = [...client.messages].reverse().find((m) => m.type === "state");
  return state && state.type === "state" ? state.logs.join("\n") : "";
};

const waitFor = async (predicate: () => boolean, timeoutMs = 3000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await wait(20);
  }
  return predicate();
};

const setup = async () => {
  const game = await createFinishedGame();
  const server = new GameServer(
    { host: "127.0.0.1", port: 0, playerCount: 2, openingHandCount: 1, reconnectTimeoutMs: 500, autoRestartAfterGameOver: false, aiDriver: "simple" },
    game,
  );
  const port = await server.listen();
  const c1 = await TestClient.connect(port);
  const c2 = await TestClient.connect(port);
  c1.send({ type: "join", name: "甲", version: 4 });
  await wait(50);
  c2.send({ type: "join", name: "乙", version: 4 });
  assert.ok(await waitFor(() => c1.messages.some((m) => m.type === "game_over")), "甲应收到 game_over");
  const welcome2 = c2.messages.find((m) => m.type === "welcome");
  assert.ok(welcome2 && welcome2.type === "welcome");
  return { server, port, c1, c2, welcome2 };
};

void test("#23 甲确认 → 乙断线：不重开、保留乙座位并提示等待；乙重连后须确认才开局", async () => {
  console.log = () => {};
  const { server, port, c1, c2, welcome2 } = await setup();
  let rc: TestClient | undefined;
  try {
    c1.send({ type: "confirm_next" });
    await wait(100);
    assert.ok(!c1.messages.some((m) => m.type === "game_restarting"), "只有甲确认时不应重开");

    c2.destroy();
    assert.ok(
      await waitFor(() => lastLogs(c1).includes("等待其重连并确认后开局")),
      `乙断线后应重新判定并提示等待重连，实际日志：\n${lastLogs(c1)}`,
    );
    assert.ok(!lastLogs(c1).includes("开启下一局"), "人数不足时不得打「开启下一局」");
    assert.ok(!c1.messages.some((m) => m.type === "game_restarting"), "人数不足时不应重开");
    assert.ok(server.isGameOver(), "应停留在结算画面，而不是回大厅留下空对局");
    assert.deepEqual(server.getDisconnectedIds(), [welcome2.playerId], "乙的座位/重连信息应保留");

    rc = await TestClient.connect(port);
    rc.send({
      type: "reconnect",
      playerId: welcome2.playerId,
      version: 4,
      ...(welcome2.seatToken ? { seatToken: welcome2.seatToken } : {}),
    });
    assert.ok(await waitFor(() => rc!.messages.some((m) => m.type === "reconnect_ok")), "乙应能重连回座");
    await wait(100);
    assert.ok(!c1.messages.some((m) => m.type === "game_restarting"), "乙重连但未确认时不应开局");

    rc.send({ type: "confirm_next" });
    assert.ok(
      await waitFor(() => c1.messages.some((m) => m.type === "game_restarting")),
      "乙重连并确认后应开启下一局",
    );
  } finally {
    rc?.destroy();
    c1.destroy();
    c2.destroy();
    await server.close();
    console.log = originalConsoleLog;
  }
});

void test("#23 乙先确认后断线：其确认作废，计数不超过在线人数，甲确认后仍等待乙", async () => {
  console.log = () => {};
  const { server, c1, c2 } = await setup();
  try {
    c2.send({ type: "confirm_next" });
    assert.ok(await waitFor(() => lastLogs(c1).includes("乙 确认下一局（1/2 人已确认）")), lastLogs(c1));
    c2.destroy();
    await wait(150);
    c1.send({ type: "confirm_next" });
    assert.ok(
      await waitFor(() => lastLogs(c1).includes("在线真人已全部确认下一局（1/1）")),
      `实际日志：\n${lastLogs(c1)}`,
    );
    assert.ok(!/确认下一局（2\/1/.test(lastLogs(c1)), "计数分子不应大于分母");
    assert.ok(!c1.messages.some((m) => m.type === "game_restarting"), "人数不足时不应重开");
    assert.ok(server.isGameOver());
  } finally {
    c1.destroy();
    c2.destroy();
    await server.close();
    console.log = originalConsoleLog;
  }
});

void test("#23 两名真人都在线且都确认：开启下一局", async () => {
  console.log = () => {};
  const { server, c1, c2 } = await setup();
  try {
    c1.send({ type: "confirm_next" });
    await wait(50);
    c2.send({ type: "confirm_next" });
    assert.ok(await waitFor(() => c1.messages.some((m) => m.type === "game_restarting")), "全员确认应开局");
  } finally {
    c1.destroy();
    c2.destroy();
    await server.close();
    console.log = originalConsoleLog;
  }
});
