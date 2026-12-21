<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import type { UserCredentials } from '../lib/vault-crypto';

const props = defineProps<{
  config: UserCredentials | null;
}>();

const emit = defineEmits<{
  save: [credentials: UserCredentials];
  clear: [];
  close: [];
}>();

const serviceUrl = ref(props.config?.serviceUrl ?? 'http://127.0.0.1:8787');
const username = ref(props.config?.username ?? '');
const password = ref(props.config?.password ?? '');
const showPassword = ref(false);
const error = ref('');

function submit() {
  error.value = '';
  if (!serviceUrl.value.trim()) {
    error.value = '请填写服务地址';
    return;
  }
  if (!username.value.trim()) {
    error.value = '请填写用户名（建议使用邮箱）';
    return;
  }
  if (!password.value) {
    error.value = '请填写密码';
    return;
  }
  emit('save', {
    serviceUrl: serviceUrl.value.trim().replace(/\/+$/, ''),
    username: username.value.trim(),
    password: password.value,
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
          <h2>同步配置</h2>
          <p>服务为可选项；未配置时不会启用同步</p>
        </div>
        <button class="icon-btn" title="关闭" @click="emit('close')">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="sync-explain">
        <strong>密码的两种用途</strong>
        <ol>
          <li>保存在本机浏览器，用于派生 AES-GCM 密钥，加密每一条账户记录</li>
          <li>与用户名一起派生哈希作为接口密码；服务端只见到该哈希，无法解密你的 2FA 数据</li>
        </ol>
        <span>在其他浏览器使用相同用户名和密码即可登录并同步。密码本身不会上传。</span>
      </div>

      <form @submit.prevent="submit">
        <div class="field">
          <label for="sync-url">服务地址</label>
          <input id="sync-url" v-model="serviceUrl" placeholder="http://127.0.0.1:8787" autocomplete="off" spellcheck="false" />
        </div>

        <div class="field">
          <label for="sync-username">用户名（建议使用邮箱）</label>
          <input id="sync-username" v-model="username" placeholder="you@example.com" autocomplete="username" spellcheck="false" />
        </div>

        <div class="field">
          <label for="sync-password">密码</label>
          <div class="password-row">
            <input
              id="sync-password"
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              placeholder="仅保存在此浏览器"
              autocomplete="current-password"
            />
            <button type="button" class="btn btn-sm" @click="showPassword = !showPassword">
              {{ showPassword ? '隐藏' : '显示' }}
            </button>
          </div>
        </div>

        <p v-if="error" class="form-error">{{ error }}</p>

        <div class="dialog-foot">
          <button v-if="config" type="button" class="btn btn-sm btn-danger-ghost" @click="emit('clear')">清除配置</button>
          <button type="button" class="btn" @click="emit('close')">取消</button>
          <button type="submit" class="btn btn-primary">保存并连接</button>
        </div>
      </form>
    </div>
  </div>
</template>
