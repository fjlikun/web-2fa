<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import type { UserCredentials } from '../lib/vault-crypto';
import { currentOrigin, defaultServiceUrl, normalizeServiceUrl } from '../lib/sync';

const props = defineProps<{
  config: UserCredentials | null;
  loginAt: number | null;
  autoSync: boolean;
}>();

const emit = defineEmits<{
  'update:auto-sync': [enabled: boolean];
  save: [credentials: UserCredentials];
  clear: [];
  close: [];
}>();

const loggedIn = computed(() => !!props.config);
const editing = ref(!loggedIn.value);
const autoSyncModel = computed({
  get: () => props.autoSync,
  set: (value: boolean) => emit('update:auto-sync', value),
});

const builtInUrl = defaultServiceUrl();
const currentSite = currentOrigin();
const serviceUrl = ref(props.config?.serviceUrl ?? builtInUrl);
const username = ref(props.config?.username ?? '');
const password = ref('');
const showPassword = ref(false);
const error = ref('');

function startEdit() {
  serviceUrl.value = props.config?.serviceUrl ?? builtInUrl;
  username.value = props.config?.username ?? '';
  password.value = '';
  showPassword.value = false;
  error.value = '';
  editing.value = true;
}

function cancelEdit() {
  error.value = '';
  password.value = '';
  if (loggedIn.value) editing.value = false;
  else emit('close');
}

function formatLoginAt(value: number): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function submit() {
  error.value = '';
  const url = normalizeServiceUrl(serviceUrl.value);
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        error.value = '服务地址仅支持 http 或 https';
        return;
      }
    } catch {
      error.value = '服务地址格式不正确';
      return;
    }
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
    serviceUrl: url,
    username: username.value.trim(),
    password: password.value,
  });
  editing.value = false;
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  if (editing.value && loggedIn.value) cancelEdit();
  else emit('close');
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
          <p>
            {{
              loggedIn
                ? '当前浏览器已登录同步账号，凭据仅保存在本机'
                : '服务为可选项；用户名不存在会自动注册，存在则校验密码'
            }}
          </p>
        </div>
        <button class="icon-btn" title="关闭" @click="emit('close')">
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>

      <!-- 已登录：收起用户名和密码，展示登录状态 -->
      <div v-if="loggedIn && !editing" class="sync-session">
        <div class="session-head">
          <div class="session-user">
            <span class="session-badge"><span class="sync-indicator is-ok" /> 已登录 · {{ autoSync ? '自动同步开启' : '自动同步关闭' }}</span>
            <strong class="session-username">{{ config?.username }}</strong>
            <span class="session-meta">服务地址：{{ config?.serviceUrl || currentSite || '当前站点（同源）' }}</span>
            <span v-if="loginAt" class="session-meta">登录时间：{{ formatLoginAt(loginAt) }}</span>
          </div>
          <button type="button" class="btn btn-sm btn-danger-ghost" @click="emit('clear')">退出登录</button>
        </div>
        <label class="checkbox-row">
          <input v-model="autoSyncModel" type="checkbox" />
          <span><strong>自动同步</strong>：新增、修改或删除账户后自动同步到服务器</span>
        </label>
        <div class="session-links">
          <button type="button" class="link-btn" @click="startEdit">切换账号 / 修改密码</button>
        </div>
      </div>

      <template v-else>
        <div v-if="loggedIn" class="session-switch-bar">
          <span>已登录：{{ config?.username }}</span>
          <button type="button" class="link-btn" @click="cancelEdit">返回登录状态</button>
        </div>

        <div class="sync-explain">
          <strong>密码的两种用途</strong>
          <ol>
            <li>保存在本机浏览器，派生 AES-GCM 密钥，把整个账户列表加密成一份密文</li>
            <li>与用户名一起派生哈希作为接口密码；服务端只保存该哈希用于注册/登录校验</li>
          </ol>
          <span>密文下载后在本机解密，再与本地逐条按更新时间对比合并。在其他浏览器使用相同用户名和密码即可登录同步。</span>
        </div>

        <form @submit.prevent="submit">
          <div class="field">
            <label for="sync-url">服务地址（留空使用当前站点）</label>
            <input
              id="sync-url"
              v-model="serviceUrl"
              :placeholder="currentSite || '留空即使用当前站点'"
              autocomplete="off"
              spellcheck="false"
            />
            <p class="field-hint">
              <template v-if="builtInUrl">
                构建默认：<code>{{ builtInUrl }}</code>；留空则使用当前站点 <code>{{ currentSite }}</code>（同源 /api/）。
              </template>
              <template v-else>
                当前站点：<code>{{ currentSite }}</code>；同源部署无需额外配置，留空即可，连接其它后端时可手动填写。
              </template>
            </p>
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
                :placeholder="loggedIn ? '输入新密码以重新登录' : '仅保存在此浏览器'"
                autocomplete="current-password"
              />
              <button type="button" class="btn btn-sm" @click="showPassword = !showPassword">
                {{ showPassword ? '隐藏' : '显示' }}
              </button>
            </div>
          </div>

          <label class="checkbox-row">
            <input v-model="autoSyncModel" type="checkbox" />
            <span><strong>自动同步</strong>：新增、修改或删除账户后自动同步到服务器</span>
          </label>

          <p v-if="error" class="form-error">{{ error }}</p>

          <div class="dialog-foot">
            <button v-if="loggedIn" type="button" class="btn btn-sm btn-danger-ghost" @click="emit('clear')">退出登录</button>
            <button type="button" class="btn" @click="cancelEdit">取消</button>
            <button type="submit" class="btn btn-primary">{{ loggedIn ? '重新登录并同步' : '登录 / 注册并同步' }}</button>
          </div>
        </form>
      </template>
    </div>
  </div>
</template>
