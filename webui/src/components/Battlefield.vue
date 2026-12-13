<script setup lang="ts">
import { computed } from "vue";
import { useGameConnection } from "../composables/useGameConnection.js";
import type { PublicPlayer } from "../protocol.js";

const { snapshot, playerId, skillDescriptions } = useGameConnection();

/** 技能 id 可能是外部包的命名空间形式（"包名/技能名"），展示时只取简称。 */
const shortSkillName = (id: string) => id.split("/").pop() ?? id;

const skillTextOf = (id: string) => skillDescriptions.value[id] ?? "（暂无说明）";

const players = computed<PublicPlayer[]>(() => snapshot.value?.players ?? []);

const hpPercent = (p: PublicPlayer) =>
  p.maxHp > 0 ? Math.round((Math.max(0, p.hp) / p.maxHp) * 100) : 0;

const equipmentOf = (p: PublicPlayer) => [
  ["武", p.weapon],
  ["防", p.armor],
  ["攻马", p.attackHorse],
  ["防马", p.defenseHorse],
  ["宝", p.treasure],
].filter(([, name]) => name) as Array<[string, string]>;

const extraInfo = (p: PublicPlayer) => {
  const parts: string[] = [];
  if (p.faceDown) parts.push("翻面");
  if (p.chained) parts.push("连环");
  const handCount = p.hand?.length ?? p.handCount;
  parts.push(
    p.handLimit !== undefined ? `手牌 ${handCount}/${p.handLimit}` : `手牌 ${handCount} 张`,
  );
  if (p.handLimitDeltaExtra) {
    parts.push(`上限修正 ${p.handLimitDeltaExtra > 0 ? "+" : ""}${p.handLimitDeltaExtra}`);
  }
  if (p.treasureCardCount > 0) parts.push(`宝物区 ${p.treasureCardCount} 张`);
  return parts;
};

/** 本回合/本轮已发动的技能（限一次类置灰）；服务端可能下发命名空间 id 或简称，两边都比。 */
const isSkillUsed = (p: PublicPlayer, id: string) => {
  const used = [...(p.usedSkillsThisTurn ?? []), ...(p.usedSkillsThisRound ?? [])];
  return used.some((entry) => entry === id || shortSkillName(entry) === shortSkillName(id));
};
</script>

<template>
  <div class="battlefield">
    <div
      v-for="p in players"
      :key="p.id"
      class="player-card"
      :class="{
        current: p.id === snapshot?.currentPlayerId,
        me: p.id === playerId,
        dead: !p.alive,
        ai: p.isAI,
      }"
    >
      <!-- 头部 -->
      <div class="pc-head">
        <span class="pc-name">{{ p.name }}</span>
        <span v-if="!p.alive" class="tag dead-tag">阵亡</span>
        <span v-if="p.isAI" class="tag">AI</span>
        <span v-if="p.id === playerId" class="tag me-tag">我</span>
      </div>

      <!-- 武将信息 -->
      <div class="pc-info">
        <span>{{ p.general }} · {{ p.kingdom }}{{ p.gender }}</span>
        <span class="muted">身份:{{ p.role }}</span>
      </div>

      <!-- 血条 -->
      <div class="hp-bar">
        <div class="hp-fill" :style="{ width: hpPercent(p) + '%' }">
          {{ Math.max(0, p.hp) }}/{{ p.maxHp }}
        </div>
      </div>

      <!-- 装备 -->
      <div class="pc-equip">
        <template v-if="equipmentOf(p).length > 0">
          <span v-for="([label, name], i) in equipmentOf(p)" :key="i" class="equip-item">
            {{ label }}:{{ name }}
          </span>
        </template>
        <span v-else class="muted">无装备</span>
      </div>

      <!-- 判定区（延时锦囊：乐不思蜀/兵粮寸断/闪电） -->
      <div v-if="p.delayedTricks.length > 0" class="pc-tricks">
        <span class="pc-row-label">判定区</span>
        <span v-for="(t, i) in p.delayedTricks" :key="i" class="trick-item">
          {{ t.cardType }}
        </span>
      </div>

      <!-- 公开状态/标记（武库、裸衣增伤、天义获胜等，服务端 statuses） -->
      <div v-if="p.statuses && p.statuses.length > 0" class="pc-statuses">
        <span v-for="s in p.statuses" :key="s.key" class="status-item">{{ s.label }}</span>
      </div>

      <!-- 额外信息 -->
      <div v-if="extraInfo(p).length > 0" class="pc-extra">
        {{ extraInfo(p).join(" · ") }}
      </div>

      <!-- 技能说明（自己的默认展开，别人的折叠，点击切换；已发动过的置灰标“已用”） -->
      <details v-if="p.skills.length > 0" class="pc-skills" :open="p.id === playerId">
        <summary class="pc-skills-summary" :title="p.skills.map(skillTextOf).join('\n')">
          <template v-for="(s, i) in p.skills" :key="s">
            <span v-if="i > 0"> · </span>
            <span :class="{ 'pc-skill-used': isSkillUsed(p, s) }">
              {{ shortSkillName(s) }}{{ isSkillUsed(p, s) ? "（已用）" : "" }}
            </span>
          </template>
        </summary>
        <div v-for="s in p.skills" :key="s" class="pc-skill-desc">
          <span class="pc-skill-name" :class="{ 'pc-skill-used': isSkillUsed(p, s) }">
            {{ shortSkillName(s) }}{{ isSkillUsed(p, s) ? "（已用）" : "" }}
          </span>
          <span>{{ skillTextOf(s) }}</span>
        </div>
      </details>
    </div>
  </div>
</template>
