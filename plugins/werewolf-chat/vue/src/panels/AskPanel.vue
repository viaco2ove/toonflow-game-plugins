<script setup lang="ts">
import { ref } from "vue";
import PanelShell from "./PanelShell.vue";
import type { PendingAsk } from "../types";

const props = defineProps<{ open: boolean; ask: PendingAsk | null; busy: boolean }>();
const emit = defineEmits<{ (e: "pick", id: string): void; (e: "speak", text: string): void }>();

const draft = ref("");

function submitSpeech() {
  const text = draft.value.trim();
  if (!text) return;
  emit("speak", text);
  draft.value = "";
}

const isSpeech = () => ["speech", "last_words", "badge_speech", "pk_speech"].includes(props.ask?.kind || "");
</script>

<template>
  <PanelShell :open="open" kicker="轮到你抉择" :title="props.ask?.title || ''">
    <p class="lead">{{ props.ask?.prompt }}</p>

    <template v-if="isSpeech()">
      <textarea v-model="draft" rows="4" placeholder="打一段你的发言：可以报身份、可以点人、可以只说一半…"></textarea>
      <p class="hint">也可以留空跳过；发言会被全场记住，狼人可能因此盯上你。</p>
      <template #foot>
        <button class="btn" :disabled="props.busy" @click="emit('pick', 'pass')">不发言</button>
        <button class="btn gold" :disabled="props.busy || !draft.trim()" @click="submitSpeech">把这段话讲出去</button>
      </template>
    </template>

    <template v-else>
      <div class="opts">
        <button
          v-for="o in props.ask?.options || []"
          :key="o.id"
          class="opt"
          :disabled="props.busy"
          @click="emit('pick', o.id)"
        >
          {{ o.label }}
        </button>
      </div>
      <template #foot>
        <button class="btn ghost" :disabled="props.busy" @click="emit('pick', 'pass')">什么都不做</button>
      </template>
    </template>
  </PanelShell>
</template>
