<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import type { Account, AccountDraft, TotpAlgorithm } from '../types';
import { base32Decode } from '../lib/base32';
import { parseOtpAuthUri } from '../lib/otpauth';
import QrScanPanel from './QrScanPanel.vue';

const props = defineProps<{
  initial?: Account | null;
}>();

const emit = defineEmits<{
  save: [draft: AccountDraft];
  close: [];
}>();

type Mode = 'manual' | 'uri' | 'qr';

const mode = ref<Mode>('manual');
const issuer = ref('');
const label = ref('');
const secret = ref('');
const algorithm = ref<TotpAlgorithm>('SHA-1');
const digits = ref(6);
const period = ref(30);
const uri = ref('');
const error = ref('');

const isEdit = computed(() => Boolean(props.initial));

watch(
  () => props.initial,
  (account) => {
    error.value = '';
    mode.value = 'manual';
    issuer.value = account?.issuer ?? '';
    label.value = account?.label ?? '';
    secret.value = account?.secret ?? '';
    algorithm.value = account?.algorithm ?? 'SHA-1';
    digits.value = account?.digits ?? 6;
    period.value = account?.period ?? 30;
    uri.value = '';
  },
  { immediate: true },
);

/** 把 otpauth URI（来自粘贴或二维码）解析后回填表单 */
function applyUri(value: string) {
  error.value = '';
  try {
    const draft = parseOtpAuthUri(value);
    issuer.value = draft.issuer;
    label.value = draft.label;
    secret.value = draft.secret;
    algorithm.value = draft.algorithm;
    digits.value = draft.digits;
    period.value = draft.period;
    mode.value = 'manual';
  } catch (caught) {
    error.value = (caught as Error).message;
  }
}

function parseUri() {
  applyUri(uri.value);
}

function submit() {
  error.value = '';
  if (!label.value.trim()) {
    error.value = '请填写账户名称';
    return;
  }
  try {
    base32Decode(secret.value);
  } catch (caught) {
    error.value = (caught as Error).message;
    return;
  }
  emit('save', {
    issuer: issuer.value.trim(),
    label: label.value.trim(),
    secret: secret.value.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, ''),
    algorithm: algorithm.value,
    digits: digits.value,
    period: period.value,
  });
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') emit('close');
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onUnmounted(() => document.removeEventListener('keydown', onKeydown));
</script>

<template>
  <div class="overlay" @click.self="emit('close')">
    <div class="dialog" role="dialog" aria-modal="true">
      <div class="dialog-head">
        <div>
          <h2>{{ isEdit ? '编辑账户' : '添加验证器账户' }}</h2>
          <p>密钥只保存在当前浏览器的本地存储中</p>
        </div>
        <button class="icon-btn" title="关闭" @click="emit('close')">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div v-if="!isEdit" class="tabs">
        <button class="tab" :class="{ active: mode === 'manual' }" @click="mode = 'manual'">手动输入密钥</button>
        <button class="tab" :class="{ active: mode === 'uri' }" @click="mode = 'uri'">粘贴 otpauth URI</button>
        <button class="tab" :class="{ active: mode === 'qr' }" @click="mode = 'qr'">扫描二维码</button>
      </div>

      <div v-if="mode === 'uri' && !isEdit">
        <div class="field">
          <label for="otpauth-uri">otpauth:// URI</label>
          <textarea
            id="otpauth-uri"
            v-model="uri"
            placeholder="otpauth://totp/GitHub:demo@example.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub"
          />
          <p class="field-hint">解析后会填入下方表单，可再修改后保存</p>
        </div>
        <div style="text-align: right">
          <button class="btn btn-sm" @click="parseUri">解析 URI</button>
        </div>
      </div>

      <QrScanPanel v-if="mode === 'qr' && !isEdit" @decode="applyUri" />

      <p v-if="error" class="form-error">{{ error }}</p>

      <form @submit.prevent="submit">
        <div class="field-row">
          <div class="field">
            <label for="issuer">服务名称</label>
            <input id="issuer" v-model="issuer" placeholder="例如 GitHub" autocomplete="off" />
          </div>
          <div class="field">
            <label for="label">账户名称</label>
            <input id="label" v-model="label" placeholder="例如 demo@example.com" autocomplete="off" />
          </div>
        </div>

        <div class="field">
          <label for="secret">Base32 密钥</label>
          <input
            id="secret"
            v-model="secret"
            placeholder="JBSWY3DPEHPK3PXP"
            autocomplete="off"
            spellcheck="false"
          />
          <p class="field-hint">忽略空格、连字符与末尾的 = 填充符</p>
        </div>

        <div class="field-row">
          <div class="field">
            <label for="algorithm">哈希算法</label>
            <select id="algorithm" v-model="algorithm">
              <option value="SHA-1">SHA-1（默认）</option>
              <option value="SHA-256">SHA-256</option>
              <option value="SHA-512">SHA-512</option>
            </select>
          </div>
          <div class="field">
            <label for="period">周期（秒）</label>
            <select id="period" v-model.number="period">
              <option :value="30">30（默认）</option>
              <option :value="60">60</option>
              <option :value="15">15</option>
            </select>
          </div>
        </div>

        <div class="field">
          <label for="digits">验证码位数</label>
          <select id="digits" v-model.number="digits">
            <option :value="6">6 位（默认）</option>
            <option :value="8">8 位</option>
          </select>
        </div>

        <div class="dialog-foot">
          <button type="button" class="btn" @click="emit('close')">取消</button>
          <button type="submit" class="btn btn-primary">{{ isEdit ? '保存修改' : '添加账户' }}</button>
        </div>
      </form>
    </div>
  </div>
</template>
