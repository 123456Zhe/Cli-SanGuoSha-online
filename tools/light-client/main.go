package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type card struct {
	Type string `json:"type"`
}
type delayedTrick struct {
	CardType       string `json:"cardType"`
	SourcePlayerID string `json:"sourcePlayerId"`
}
type playerStatus struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}
type player struct {
	ID                string         `json:"id"`
	Name              string         `json:"name"`
	Role              string         `json:"role"`
	General           string         `json:"general"`
	HP                int            `json:"hp"`
	MaxHP             int            `json:"maxHp"`
	Hand              []card         `json:"hand"`
	HandCount         int            `json:"handCount"`
	Weapon            string         `json:"weapon"`
	Armor             string         `json:"armor"`
	AttackHorse       string         `json:"attackHorse"`
	DefenseHorse      string         `json:"defenseHorse"`
	Treasure          string         `json:"treasure"`
	FaceDown          bool           `json:"faceDown"`
	Chained           bool           `json:"chained"`
	Alive             bool           `json:"alive"`
	Skills            []string       `json:"skills"`
	TreasureCards     []card         `json:"treasureCards"`
	TreasureCardCount int            `json:"treasureCardCount"`
	DelayedTricks     []delayedTrick `json:"delayedTricks"`
	// 以下为可选字段，老服务端不发时为零值/nil，渲染照常。
	Statuses            []playerStatus `json:"statuses"`
	HandLimit           *int           `json:"handLimit"`
	HandLimitDeltaExtra int            `json:"handLimitDeltaExtra"`
	UsedSkillsThisTurn  []string       `json:"usedSkillsThisTurn"`
	UsedSkillsThisRound []string       `json:"usedSkillsThisRound"`
}
type action struct {
	Type           string   `json:"type"`
	Label          string   `json:"label"`
	RequiresTarget bool     `json:"requiresTarget"`
	Targets        []string `json:"targets"`
}
type removableCard struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}
type cardSource struct {
	SourceID string `json:"sourceId"`
	Origin   string `json:"origin"`
	Label    string `json:"label"`
	Card     card   `json:"card"`
}
type interactionRequest struct {
	Kind                string       `json:"kind"`
	Reason              string       `json:"reason"`
	Sources             []cardSource `json:"sources"`
	Victims             []string     `json:"victims"`
	AllowPass           bool         `json:"allowPass"`
	AllowHandOverWeapon bool         `json:"allowHandOverWeapon"`
	PassLabel           string       `json:"passLabel"`
	Count               int          `json:"count"`
	Suits               []string     `json:"suits"`
}
type snapshot struct {
	CurrentPlayerID string      `json:"currentPlayerId"`
	Turn            int         `json:"turn"`
	Round           int         `json:"round"`
	Phase           string      `json:"phase"`
	GameOver        bool        `json:"gameOver"`
	Winner          interface{} `json:"winner"`
	SlashUsed       bool        `json:"slashUsed"`
	DeckCount       int         `json:"deckCount"`
	DiscardCount    int         `json:"discardCount"`
	Players         []player    `json:"players"`
}
type serverMessage struct {
	PlayerName      string `json:"playerName"`
	WaitTimeSeconds int    `json:"waitTimeSeconds"`

	Type                string                     `json:"type"`
	PlayerID            string                     `json:"playerId"`
	SeatToken           string                     `json:"seatToken"`
	RoomSize            int                        `json:"roomSize"`
	Message             string                     `json:"message"`
	Players             []player                   `json:"players"`
	Snapshot            snapshot                   `json:"snapshot"`
	Actions             []action                   `json:"actions"`
	RemovableCards      map[string][]removableCard `json:"removableCards"`
	PendingDiscardCount int                        `json:"pendingDiscardCount"`
	Logs                []string                   `json:"logs"`
	SkillDescriptions   map[string]string          `json:"skillDescriptions"`
	Reason              string                     `json:"reason"`
	Effect              string                     `json:"effect"`
	Request             *interactionRequest        `json:"request"`
}

var input = bufio.NewScanner(os.Stdin)
var lastPlayers []player
var myPlayerID string

// seatToken：welcome 里由服务端签发的座位令牌，重连时用来证明"这个座位是我的"。
// 与 TS CLI 一样只保存在内存：Go 客户端同样不持久化 playerId，重启后本来就无法重连，
// 因此内存保存已覆盖它的全部重连场景（服务器不必退回到"原设备指纹"兜底）。
var seatToken string

// machineID 与 TS CLI 共用同一持久化文件（~/.clisanguo/machine-id），
// 供服务器做“同机单账号”校验：同机多开（Go/Go、Go/CLI）可被识别为同一台机器。
var machineID = loadMachineID()

func loadMachineID() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return "go-fallback"
	}
	dir := filepath.Join(home, ".clisanguo")
	file := filepath.Join(dir, "machine-id")
	if raw, readErr := os.ReadFile(file); readErr == nil {
		if id := strings.TrimSpace(string(raw)); id != "" {
			return id
		}
	}
	randomBytes := make([]byte, 16)
	if _, err := rand.Read(randomBytes); err != nil {
		return "go-fallback"
	}
	id := "cli-" + hex.EncodeToString(randomBytes)
	_ = os.MkdirAll(dir, 0o700)
	_ = os.WriteFile(file, []byte(id), 0o600)
	return id
}

const reconnectMaxAttempts = 3

func choose(prompt string, count int) int {
	for {
		fmt.Print(prompt)
		if !input.Scan() {
			return -1
		}
		value, err := strconv.Atoi(strings.TrimSpace(input.Text()))
		if err == nil && value >= 1 && value <= count {
			return value - 1
		}
		fmt.Println("请输入有效编号")
	}
}

func send(writer *bufio.Writer, value interface{}) error {
	payload, err := json.Marshal(value)
	if err != nil {
		return err
	}
	if _, err = writer.Write(append(payload, '\n')); err != nil {
		return err
	}
	return writer.Flush()
}

func playerName(players []player, id string) string {
	for _, item := range players {
		if item.ID == id {
			return item.Name
		}
	}
	return id
}

func equipmentName(value string) string {
	if value == "" {
		return "无"
	}
	return value
}

func attackRange(weapon string) int {
	switch weapon {
	case "诸葛连弩":
		return 1
	case "雌雄双股剑", "青釭剑", "寒冰剑", "古锭刀":
		return 2
	case "丈八蛇矛", "青龙偃月刀", "贯石斧":
		return 3
	case "方天画戟":
		return 4
	case "麒麟弓":
		return 5
	}
	return 1
}

func hasSkill(target player, skill string) bool {
	for _, item := range target.Skills {
		if item == skill {
			return true
		}
	}
	return false
}

// shortSkillName：外部包技能 id 是「包名/技能名」命名空间形式，展示只取简称。
func shortSkillName(id string) string {
	if index := strings.LastIndex(id, "/"); index >= 0 {
		return id[index+1:]
	}
	return id
}

// skillUsed：本回合/本轮已发动（限一次类）；服务端可能下发命名空间 id 或简称，两边都比。
func skillUsed(target player, id string) bool {
	for _, entry := range append(append([]string{}, target.UsedSkillsThisTurn...), target.UsedSkillsThisRound...) {
		if entry == id || shortSkillName(entry) == shortSkillName(id) {
			return true
		}
	}
	return false
}

// --- Terminal notification ---

// notify sends a cross-platform terminal notification.
// OSC 9: desktop notification (iTerm2, Windows Terminal, GNOME Terminal, etc.)
// \007 (BEL): terminal visual flash / audible beep
func notify(title, message string) {
	// Save and change terminal title
	fmt.Printf("\033]0;%s\007", title)
	// Desktop notification via OSC 9
	fmt.Printf("\033]9;%s\007", message)
	// Bell
	fmt.Print("\a")
}

func findPlayer(players []player, id string) player {
	for _, item := range players {
		if item.ID == id {
			return item
		}
	}
	return player{}
}

// ringDistance 与引擎 computeDistance 一致：仅存活玩家按座位环形距离，
// 进攻方进攻马 -1、马术 -1，目标防御马 +1，下限 1。
func ringDistance(players []player, from, to player) int {
	alive := make([]player, 0, len(players))
	for _, item := range players {
		if item.Alive {
			alive = append(alive, item)
		}
	}
	fromIndex, toIndex := -1, -1
	for index, item := range alive {
		if item.ID == from.ID {
			fromIndex = index
		}
		if item.ID == to.ID {
			toIndex = index
		}
	}
	if fromIndex < 0 || toIndex < 0 {
		return 99
	}
	gap := toIndex - fromIndex
	if gap < 0 {
		gap = -gap
	}
	ring := gap
	if n := len(alive) - gap; n < ring {
		ring = n
	}
	distance := ring
	if from.AttackHorse != "" {
		distance--
	}
	if hasSkill(from, "马术") {
		distance--
	}
	if to.DefenseHorse != "" {
		distance++
	}
	if distance < 1 {
		distance = 1
	}
	return distance
}

func renderState(message serverMessage, writer *bufio.Writer) bool {
	lastPlayers = message.Snapshot.Players
	if message.Snapshot.Round > 0 {
		fmt.Printf("\n第 %d 轮 · 第 %d 回合 | %s | 牌堆:%d 弃牌堆:%d\n",
			message.Snapshot.Round, message.Snapshot.Turn, message.Snapshot.Phase,
			message.Snapshot.DeckCount, message.Snapshot.DiscardCount)
	} else {
		fmt.Printf("\n第 %d 回合 | %s\n", message.Snapshot.Turn, message.Snapshot.Phase)
	}
	for _, line := range message.Logs {
		fmt.Printf("- %s\n", line)
	}
	fmt.Println("\n战场：")
	me := findPlayer(message.Snapshot.Players, myPlayerID)
	for _, item := range message.Snapshot.Players {
		marker := " "
		if item.ID == message.Snapshot.CurrentPlayerID {
			marker = ">"
		}
		reachInfo := ""
		if item.ID == myPlayerID {
			reachInfo = fmt.Sprintf(" 攻击范围:%d", attackRange(item.Weapon))
		} else if item.Alive {
			reachInfo = fmt.Sprintf(" 距离:%d", ringDistance(message.Snapshot.Players, me, item))
		}
		handLimitSuffix := ""
		if item.HandLimit != nil {
			handLimitSuffix = fmt.Sprintf("/%d", *item.HandLimit)
		}
		if item.HandLimitDeltaExtra != 0 {
			handLimitSuffix += fmt.Sprintf("（上限修正 %+d）", item.HandLimitDeltaExtra)
		}
		hand := fmt.Sprintf("%d%s 张", item.HandCount, handLimitSuffix)
		if item.Hand != nil {
			names := make([]string, len(item.Hand))
			for index, value := range item.Hand {
				names[index] = value.Type
			}
			hand = strings.Join(names, "、")
			if hand == "" {
				hand = "无"
			}
			hand += fmt.Sprintf("（%d%s）", len(item.Hand), handLimitSuffix)
		}
		state := "正面"
		if item.FaceDown {
			state = "翻面"
		}
		if item.Chained {
			state += "·连环"
		}
		if !item.Alive {
			state = "阵亡"
		}
		fmt.Printf("%s %s [%s]  身份:%s  体力:%d/%d  手牌:%s  状态:%s%s\n", marker, item.Name, item.General, item.Role, item.HP, item.MaxHP, hand, state, reachInfo)
		fmt.Printf("  装备 | 武器:%s | 防具:%s | 进攻马:%s | 防御马:%s | 宝物:%s\n",
			equipmentName(item.Weapon), equipmentName(item.Armor), equipmentName(item.AttackHorse),
			equipmentName(item.DefenseHorse), equipmentName(item.Treasure))
		if len(item.DelayedTricks) > 0 {
			names := make([]string, len(item.DelayedTricks))
			for index, trick := range item.DelayedTricks {
				names[index] = trick.CardType
			}
			fmt.Printf("  判定区:%s\n", strings.Join(names, "、"))
		}
		if len(item.Statuses) > 0 {
			labels := make([]string, len(item.Statuses))
			for index, status := range item.Statuses {
				labels[index] = status.Label
			}
			fmt.Printf("  状态:%s\n", strings.Join(labels, "、"))
		}
		if len(item.Skills) > 0 {
			names := make([]string, len(item.Skills))
			for index, id := range item.Skills {
				names[index] = shortSkillName(id)
				if skillUsed(item, id) {
					names[index] += "（已用）"
				}
			}
			fmt.Printf("  技能:%s\n", strings.Join(names, "、"))
			// 技能说明只展开自己的：每条 state 都重渲染，全员展开会刷屏。
			if item.ID == myPlayerID {
				for _, id := range item.Skills {
					if description := message.SkillDescriptions[id]; description != "" {
						fmt.Printf("    %s：%s\n", shortSkillName(id), description)
					}
				}
			}
		}
		if item.TreasureCards != nil && len(item.TreasureCards) > 0 {
			names := make([]string, len(item.TreasureCards))
			for index, value := range item.TreasureCards {
				names[index] = value.Type
			}
			fmt.Printf("  木牛流马下:%s\n", strings.Join(names, "、"))
		}
	}
	if message.Snapshot.GameOver {
		fmt.Printf("\n游戏结束：%v\n", message.Snapshot.Winner)
		notify("三国杀 - 游戏结束", fmt.Sprintf("游戏结束：%v", message.Snapshot.Winner))
		return true
	}
	if message.PendingDiscardCount > 0 {
		notify("三国杀 - 弃牌", fmt.Sprintf("你需要弃置 %d 张牌", message.PendingDiscardCount))
		var me player
		for _, item := range message.Snapshot.Players {
			if item.ID == message.Snapshot.CurrentPlayerID {
				me = item
			}
		}
		usable := make([]string, 0, len(me.Hand)+len(me.TreasureCards))
		for _, value := range me.Hand {
			usable = append(usable, value.Type)
		}
		for _, value := range me.TreasureCards {
			usable = append(usable, value.Type+"（木牛流马）")
		}
		for index, label := range usable {
			fmt.Printf("%d. %s\n", index+1, label)
		}
		picked := choose(fmt.Sprintf("弃置一张牌（还需 %d 张）: ", message.PendingDiscardCount), len(usable))
		if picked >= 0 {
			_ = send(writer, map[string]interface{}{"type": "discard", "handIndex": picked})
		}
		return false
	}
	if len(message.Actions) == 0 {
		fmt.Println("\n等待其他玩家行动...")
		return false
	}
	notify("三国杀 - 轮到你了", fmt.Sprintf("第 %d 回合，你可以行动了", message.Snapshot.Turn))
	fmt.Println("\n可执行动作：")
	for index, value := range message.Actions {
		fmt.Printf("%d. %s\n", index+1, value.Label)
	}
	actionIndex := choose("选择动作: ", len(message.Actions))
	if actionIndex < 0 {
		return true
	}
	selected := message.Actions[actionIndex]
	payload := map[string]interface{}{"type": "action", "actionIndex": actionIndex}
	if selected.Type != "end" && selected.RequiresTarget {
		for index, id := range selected.Targets {
			dist := ringDistance(message.Snapshot.Players, me, findPlayer(message.Snapshot.Players, id))
			fmt.Printf("%d. %s (距离%d)\n", index+1, playerName(message.Snapshot.Players, id), dist)
		}
		targetIndex := choose("选择目标: ", len(selected.Targets))
		if targetIndex < 0 {
			return true
		}
		targetID := selected.Targets[targetIndex]
		payload["targetId"] = targetID
		cards := message.RemovableCards[targetID]
		if len(cards) > 0 {
			for index, value := range cards {
				fmt.Printf("%d. %s\n", index+1, value.Label)
			}
			cardIndex := choose("选择目标的牌: ", len(cards))
			if cardIndex < 0 {
				return true
			}
			payload["selectedCardId"] = cards[cardIndex].ID
		}
	}
	_ = send(writer, payload)
	return false
}

func runGame(writer *bufio.Writer, scanner *bufio.Scanner, isReconnect bool) bool {
	if isReconnect {
		_ = send(writer, map[string]interface{}{"type": "source", "machineId": machineID})
		payload := map[string]interface{}{"type": "reconnect", "playerId": myPlayerID, "version": 4}
		if seatToken != "" {
			payload["seatToken"] = seatToken
		}
		_ = send(writer, payload)
	}
	for scanner.Scan() {
		var message serverMessage
		if err := json.Unmarshal(scanner.Bytes(), &message); err != nil {
			fmt.Println("收到无效消息")
			continue
		}
		switch message.Type {
		case "welcome":
			myPlayerID = message.PlayerID
			if message.SeatToken != "" {
				seatToken = message.SeatToken
			}
			fmt.Printf("已加入房间，你的 ID：%s\n", message.PlayerID)
		case "reconnect_ok":
			myPlayerID = message.PlayerID
			fmt.Printf("已重连，你的 ID：%s\n", message.PlayerID)
		case "lobby":
			fmt.Printf("等待玩家（%d/%d）\n", len(message.Players), message.RoomSize)
		case "error":
			fmt.Printf("错误：%s\n", message.Message)
			// 座位令牌失效（例如房间重建后 online-N 被复用）：清掉本机座位，
			// 避免无限重连失败，提示按名字重新加入。
			if strings.Contains(message.Message, "座位令牌") {
				myPlayerID = ""
				seatToken = ""
				fmt.Println("座位令牌已失效，请重新运行客户端按名字加入房间")
			}
		case "closed":
			fmt.Println(message.Message)
			return true
		case "interaction":
			handleInteraction(message.Request, writer)
		case "effect":
			notify("三国杀 - 技能发动", message.Reason)
			fmt.Printf("\n%s\n1. 发动\n2. 不发动\n", message.Reason)
			_ = send(writer, map[string]interface{}{"type": "effect", "enabled": choose("请选择: ", 2) == 0})
		case "player_disconnected":
			fmt.Printf("%s 已断线，AI 已托管其座位，可随时重连取回控制权\n", message.PlayerName)
		case "player_reconnected":
			if message.PlayerName != "" {
				fmt.Printf("%s 已重连\n", message.PlayerName)
			}
		case "state":
			if renderState(message, writer) {
				return true
			}
		}
	}
	return false
}

func dialServer(host string, port int) (net.Conn, error) {
	hostValue := strings.TrimSpace(host)
	address := net.JoinHostPort(hostValue, strconv.Itoa(port))
	if ip := net.ParseIP(hostValue); ip != nil {
		return net.DialTCP("tcp", nil, &net.TCPAddr{IP: ip, Port: port})
	}
	return net.Dial("tcp", address)
}

func main() {
	host := flag.String("host", "127.0.0.1", "房主地址")
	port := flag.Int("port", 9527, "房间端口")
	name := flag.String("name", "玩家", "玩家名")
	flag.Parse()

	connection, err := dialServer(*host, *port)
	if err != nil {
		fmt.Printf("连接失败：%v\n", err)
		return
	}
	defer connection.Close()

	writer := bufio.NewWriter(connection)
	_ = send(writer, map[string]interface{}{"type": "source", "machineId": machineID})
	if err = send(writer, map[string]interface{}{"type": "join", "name": *name, "version": 4}); err != nil {
		fmt.Println(err)
		return
	}
	scanner := bufio.NewScanner(connection)

	// Main game loop with reconnection support
	gameOver := false
	for !gameOver {
		gameOver = runGame(writer, scanner, myPlayerID != "")
		if gameOver {
			break
		}
		// Connection lost — attempt reconnect
		if myPlayerID == "" {
			fmt.Println("连接中断")
			break
		}
		fmt.Println("连接中断，尝试重连...")
		reconnected := false
		for attempt := 1; attempt <= reconnectMaxAttempts; attempt++ {
			fmt.Printf("重连尝试 %d/%d...\n", attempt, reconnectMaxAttempts)
			connection.Close()
			newConn, dialErr := dialServer(*host, *port)
			if dialErr != nil {
				fmt.Printf("重连失败：%v\n", dialErr)
				continue
			}
			connection = newConn
			writer = bufio.NewWriter(connection)
			scanner = bufio.NewScanner(connection)
			reconnected = true
			fmt.Println("重连成功")
			break
		}
		if !reconnected {
			fmt.Println("重连失败次数过多，退出")
			break
		}
	}
}

func handleInteraction(request *interactionRequest, writer *bufio.Writer) {
	if request == nil {
		return
	}
	notify("三国杀 - 需要响应", request.Reason)
	switch request.Kind {
	case "optional-effect":
		fmt.Printf("\n%s\n1. 发动\n2. 不发动\n", request.Reason)
		_ = send(writer, map[string]interface{}{"type": "interaction", "decision": map[string]interface{}{"choice": "effect", "enabled": choose("请选择: ", 2) == 0}})
	case "respond":
		fmt.Printf("\n%s\n", request.Reason)
		for index, source := range request.Sources {
			fmt.Printf("%d. %s\n", index+1, source.Label)
		}
		fmt.Printf("%d. 不应对\n", len(request.Sources)+1)
		picked := choose("请选择: ", len(request.Sources)+1)
		if picked >= 0 && picked < len(request.Sources) {
			_ = send(writer, map[string]interface{}{"type": "interaction", "decision": map[string]interface{}{"choice": "card", "sourceId": request.Sources[picked].SourceID}})
		} else {
			_ = send(writer, map[string]interface{}{"type": "interaction", "decision": map[string]interface{}{"choice": "pass"}})
		}
	case "collateral":
		fmt.Printf("\n%s\n", request.Reason)
		for index, victim := range request.Victims {
			fmt.Printf("%d. 对 %s 使用杀\n", index+1, playerName(lastPlayers, victim))
		}
		count := len(request.Victims)
		if request.AllowHandOverWeapon {
			fmt.Printf("%d. 交出武器\n", count+1)
			count++
		}
		picked := choose("请选择: ", count)
		if picked >= 0 && picked < len(request.Victims) {
			decision := map[string]interface{}{"choice": "target", "targetId": request.Victims[picked]}
			if len(request.Sources) > 1 {
				fmt.Println("选择用于响应的杀：")
				for index, source := range request.Sources {
					fmt.Printf("%d. %s\n", index+1, source.Label)
				}
				sourcePicked := choose("请选择: ", len(request.Sources))
				if sourcePicked >= 0 && sourcePicked < len(request.Sources) {
					decision["sourceId"] = request.Sources[sourcePicked].SourceID
				}
			}
			_ = send(writer, map[string]interface{}{"type": "interaction", "decision": decision})
		} else {
			_ = send(writer, map[string]interface{}{"type": "interaction", "decision": map[string]interface{}{"choice": "pass"}})
		}
	case "choose-suit":
		fmt.Printf("\n%s\n", request.Reason)
		suitLabels := map[string]string{"heart": "红桃", "diamond": "方片", "club": "梅花", "spade": "黑桃"}
		for index, suit := range request.Suits {
			label := suitLabels[suit]
			if label == "" {
				label = suit
			}
			fmt.Printf("%d. 声明%s\n", index+1, label)
		}
		suitPicked := choose("请选择: ", len(request.Suits))
		if suitPicked >= 0 && suitPicked < len(request.Suits) {
			_ = send(writer, map[string]interface{}{"type": "interaction", "decision": map[string]interface{}{"choice": "suit", "suit": request.Suits[suitPicked]}})
		} else {
			_ = send(writer, map[string]interface{}{"type": "interaction", "decision": map[string]interface{}{"choice": "pass"}})
		}
	case "choose-discard":
		fmt.Printf("\n%s\n", request.Reason)
		for index, source := range request.Sources {
			fmt.Printf("%d. %s\n", index+1, source.Label)
		}
		count := len(request.Sources)
		if request.AllowPass {
			passLabel := request.PassLabel
			if passLabel == "" {
				passLabel = "放弃"
			}
			fmt.Printf("%d. %s\n", count+1, passLabel)
			count++
		}
		picked := choose("请选择: ", count)
		if picked >= 0 && picked < len(request.Sources) {
			_ = send(writer, map[string]interface{}{"type": "interaction", "decision": map[string]interface{}{"choice": "card", "sourceId": request.Sources[picked].SourceID}})
		} else {
			_ = send(writer, map[string]interface{}{"type": "interaction", "decision": map[string]interface{}{"choice": "pass"}})
		}
	}
}
