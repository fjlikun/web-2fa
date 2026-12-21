<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Account } from '../types';
import { counterAt, generateTotp, remainingMs } from '../lib/totp';

const props = defineProps<{
  account: Account;
  now: number;
}>();

const emit = defineEmits<{
  remove: [id: string];
  edit: [account: Account];
}>();

const code = ref('');
const copied = ref(false);
let generation = 0;

const counter = computed(() => counterAt(props.now, props.account.period));
const remaining = computed(() => remainingMs(props.now, props.account.period));
const ratio = computed(() => remaining.value / (props.account.period * 1000));
const expiring = computed(() => remaining.value <= 5000);
const isValid = computed(() => /^\d+$/.test(code.value));

const displayCode = computed(() => {
  if (!code.value) return '------';
  if (!isValid.value) return code.value;
  const middle = Math.floor(code.value.length / 2);
  return `${code.value.slice(0, middle)} ${code.value.slice(middle)}`;
});

const initial = computed(() => (props.account.issuer || props.account.label).trim().slice(0, 1).toUpperCase() || '2');

// 计数器变化时才重算验证码；序号防止旧的异步结果覆盖新结果
watch(
  counter,
  async (value) => {
    const current = ++generation;
    try {
      const next = await generateTotp(props.account.secret, value, {
        digits: props.account.digits,
        algorithm: props.account.algorithm,
      });
      if (current === generation) code.value = next;
    } catch {
      if (current === generation) code.value = '错误';
    }
  },
  { immediate: true },
);

async function copyCode() {
  if (!isValid.value) return;
  try {
    await navigator.clipboard.writeText(code.value);
    copied.value = true;
    window.setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    copied.value = false;
  }
}
</script>

<template>
  <article class="account-card">
    <div class="card-top">
      <div>
        <span class="issuer">{{ initial }}</span>
        <span class="issuer-label">{{ account.issuer || '未命名服务' }}</span>
      </div>
      <div class="card-actions">
        <button class="icon-btn" title="编辑" @click="emit('edit', account)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
          </svg>
        </button>
        <button class="icon-btn danger" title="删除" @click="emit('remove', account.id)">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /><path d="M10 11v5M14 11v5" />
          </svg>
        </button>
      </div>
    </div>

    <h3 class="account-name">{{ account.label }}</h3>
    <div class="account-meta">{{ account.digits }} 位 · {{ account.period }} 秒 · {{ account.algorithm }}</div>

    <div class="code-row">
      <span
        class="code"
        :class="{ expiring: expiring && isValid, invalid: !isValid }"
        :title="code"
      >{{ displayCode }}</span>
      <button class="copy-btn" :disabled="!isValid" @click="copyCode">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
        {{ copied ? '已复制' : '复制' }}
      </button>
    </div>

    <div class="progress">
      <div class="progress-fill" :class="{ expiring }" :style="{ width: `${ratio * 100}%` }" />
    </div>
    <div class="card-footer">
      <span>{{ Math.ceil(remaining / 1000) }} 秒后刷新</span>
      <span>TOTP · RFC 6238</span>
    </div>
  </article>
</template>
