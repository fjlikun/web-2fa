<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import AccountCard from './components/AccountCard.vue';
import AddAccountDialog from './components/AddAccountDialog.vue';
import SyncConfigDialog from './components/SyncConfigDialog.vue';
import { useNow } from './composables/useNow';
import { filterAccounts } from './lib/filter';
import type { UserCredentials } from './lib/vault-crypto';
import { decryptVault, encryptVault, mergeVaults, type VaultPlaintext } from './lib/vault-crypto';
import {
  authenticate,
  clearCredentials,
  fetchVault,
  loadAutoSync,
  loadCredentials,
  loadLoginAt,
  pushVault,
  saveAutoSync,
  saveCredentials,
} from './lib/sync';
import {
  buildExport,
  createId,
  loadAccounts,
  loadTombstones,
  parseImport,
  saveAccounts,
  saveTombstones,
  type ImportExportFormat,
  type Tombstone,
} from './lib/storage';
import type { Account, AccountDraft } from './types';

const accounts = ref<Account[]>(loadAccounts());
const tombstones = ref<Tombstone[]>(loadTombstones());
const now = useNow();
const dialogOpen = ref(false);
const configOpen = ref(false);
const editing = ref<Account | null>(null);
const toast = ref('');
let toastTimer: number | undefined;

type SyncStatus = 'off' | 'ok' | 'syncing' | 'error';
const credentials = ref<UserCredentials | null>(loadCredentials());
const loginAt = ref<number | null>(loadLoginAt());
const autoSync = ref(loadAutoSync());
const syncStatus = ref<SyncStatus>(credentials.value ? 'ok' : 'off');
const syncNote = ref('');

// 本地列表始终落盘；开启自动同步且已登录时，变更延迟触发完整同步
watch(accounts, (list) => saveAccounts(list), { deep: true });
watch(tombstones, (list) => saveTombstones(list), { deep: true });

let pushTimer: number | undefined;
function cancelScheduledPush() {
  if (pushTimer !== undefined) {
    window.clearTimeout(pushTimer);
    pushTimer = undefined;
  }
}
function schedulePush() {
  if (!credentials.value || !autoSync.value) return;
  cancelScheduledPush();
  pushTimer = window.setTimeout(() => {
    pushTimer = undefined;
    void syncNow(true);
  }, 600);
}
watch([accounts, tombstones], schedulePush, { deep: true });
watch(autoSync, (enabled) => {
  saveAutoSync(enabled);
  if (!enabled) {
    cancelScheduledPush();
    return;
  }
  if (credentials.value) void syncNow(true);
});

const sortedAccounts = computed(() => [...accounts.value].sort((a, b) => a.createdAt - b.createdAt));
const searchQuery = ref('');
const hasFilter = computed(() => searchQuery.value.trim().length > 0);
const filteredAccounts = computed(() => filterAccounts(sortedAccounts.value, searchQuery.value));

function showToast(message: string) {
  toast.value = message;
  if (toastTimer !== undefined) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.value = '';
  }, 2600);
}

function markSyncError(error: unknown) {
  syncStatus.value = 'error';
  syncNote.value = (error as Error).message;
  showToast(`同步失败：${(error as Error).message}`);
}

/** 把当前完整数据（账户 + 墓碑）加密成一个包上传 */
async function pushLocal() {
  if (!credentials.value) return;
  try {
    const payload: VaultPlaintext = { accounts: accounts.value, tombstones: tombstones.value };
    const vault = await encryptVault(payload, credentials.value);
    await pushVault(credentials.value, vault);
    syncStatus.value = 'ok';
    syncNote.value = '已同步到服务端';
  } catch (error) {
    markSyncError(error);
  }
}

/** 拉取整包 → 解密 → 解密后逐条按 updatedAt 对比合并 → 回写本地并推送合并结果 */
let syncInFlight = false;
async function syncNow(silent = false) {
  if (!credentials.value || syncInFlight) return;
  syncInFlight = true;
  syncStatus.value = 'syncing';
  syncNote.value = '正在同步…';
  try {
    const vault = await fetchVault(credentials.value);
    let remote: VaultPlaintext | null = null;
    if (vault) remote = await decryptVault(vault, credentials.value);

    const merged = mergeVaults(accounts.value, tombstones.value, remote);
    const changed =
      merged.accounts.length !== accounts.value.length ||
      merged.accounts.some((item, index) => item !== accounts.value[index]) ||
      merged.tombstones.length !== tombstones.value.length;

    if (changed) {
      accounts.value = merged.accounts;
      tombstones.value = merged.tombstones;
      await nextTick();
    }
    await pushLocal();

    syncStatus.value = 'ok';
    syncNote.value = `已同步 ${merged.accounts.length} 条记录`;
    if (!silent) showToast('同步完成');
  } catch (error) {
    markSyncError(error);
  } finally {
    syncInFlight = false;
  }
}

/** 主页面「上云」按钮：手动执行一次完整同步；未登录时引导配置 */
async function manualSync() {
  if (!credentials.value) {
    showToast('请先配置同步账号');
    configOpen.value = true;
    return;
  }
  await syncNow(false);
}

async function saveConfig(creds: UserCredentials) {
  syncStatus.value = 'syncing';
  syncNote.value = '正在连接服务…';
  try {
    const result = await authenticate(creds);
    cancelScheduledPush();
    saveCredentials(creds);
    loginAt.value = loadLoginAt();
    credentials.value = creds;
    configOpen.value = false;
    showToast(result.created ? '账号已注册，正在同步' : '登录成功，正在同步');
    await syncNow(true);
  } catch (error) {
    markSyncError(error);
  }
}

function clearConfig() {
  if (!window.confirm('退出登录会删除本机保存的同步密码，远端密文将无法解密。确定继续吗？')) return;
  cancelScheduledPush();
  clearCredentials();
  credentials.value = null;
  loginAt.value = null;
  syncStatus.value = 'off';
  syncNote.value = '';
  configOpen.value = false;
  showToast('已退出登录，本地账户保留');
}

function openAdd() {
  editing.value = null;
  dialogOpen.value = true;
}

function openEdit(account: Account) {
  editing.value = account;
  dialogOpen.value = true;
}

function closeDialog() {
  dialogOpen.value = false;
  editing.value = null;
}

function handleSave(draft: AccountDraft) {
  if (editing.value) {
    const target = accounts.value.find((item) => item.id === editing.value?.id);
    if (target) {
      Object.assign(target, draft);
      target.updatedAt = Date.now();
    }
    showToast('账户已更新');
  } else {
    const created: Account = { ...draft, id: createId(), createdAt: Date.now(), updatedAt: Date.now() };
    accounts.value.push(created);
    showToast('账户已添加');
  }
  closeDialog();
}

function removeAccount(id: string) {
  const target = accounts.value.find((item) => item.id === id);
  if (!target) return;
  if (!window.confirm(`确定删除「${target.label}」吗？此操作不可撤销。`)) return;
  accounts.value = accounts.value.filter((item) => item.id !== id);
  const existing = tombstones.value.find((item) => item.id === id);
  const updatedAt = Date.now();
  if (existing) existing.updatedAt = updatedAt;
  else tombstones.value.push({ id, updatedAt });
  showToast('账户已删除');
}

type MenuKind = 'import' | 'export';
const openMenu = ref<MenuKind | null>(null);
const importInput = ref<HTMLInputElement | null>(null);
const pendingImportFormat = ref<ImportExportFormat>('json');

function toggleMenu(kind: MenuKind) {
  openMenu.value = openMenu.value === kind ? null : kind;
}

function closeMenus() {
  openMenu.value = null;
}

function startImport(format: ImportExportFormat) {
  pendingImportFormat.value = format;
  closeMenus();
  importInput.value?.click();
}

function onDocumentClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (target && !target.closest('.split-btn')) closeMenus();
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  if (openMenu.value) {
    closeMenus();
  } else if (searchQuery.value && !dialogOpen.value && !configOpen.value) {
    searchQuery.value = '';
  }
}

function handleExport(format: ImportExportFormat = 'json') {
  closeMenus();
  if (accounts.value.length === 0) {
    showToast('暂无账户可导出');
    return;
  }
  const result = buildExport(accounts.value, format);
  const blob = new Blob([result.content], { type: result.mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = result.filename;
  link.click();
  URL.revokeObjectURL(url);
  showToast(format === 'otpauth' ? 'otpauth 链接列表已导出' : '备份已导出');
}

async function handleImport(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  const format = pendingImportFormat.value;
  try {
    const imported = parseImport(await file.text(), format);
    if (imported.length === 0) {
      showToast('文件中没有有效账户');
      return;
    }
    const existingIds = new Set(accounts.value.map((item) => item.id));
    const existingKeys = new Set(accounts.value.map((item) => `${item.issuer}|${item.label}|${item.secret}`));
    let added = 0;
    for (const account of imported) {
      const key = `${account.issuer}|${account.label}|${account.secret}`;
      if (existingIds.has(account.id) || existingKeys.has(key)) continue;
      accounts.value.push({ ...account, updatedAt: Date.now() });
      existingIds.add(account.id);
      existingKeys.add(key);
      added += 1;
    }
    showToast(added > 0 ? `已导入 ${added} 个账户` : '账户已存在，无需导入');
  } catch (error) {
    showToast(`导入失败：${(error as Error).message}`);
  } finally {
    input.value = '';
  }
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onDocumentKeydown);
  if (credentials.value && autoSync.value) void syncNow(true);
});

onUnmounted(() => {
  document.removeEventListener('click', onDocumentClick);
  document.removeEventListener('keydown', onDocumentKeydown);
});
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="brand">
        <div class="brand-mark">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /><path d="m9 12 2 2 4-4" />
          </svg>
        </div>
        <div>
          <h1>Web 2FA</h1>
          <p>基于 TOTP 的本地身份验证器</p>
        </div>
      </div>

      <div class="toolbar">
        <button class="btn" :title="syncNote || '未配置同步'" @click="configOpen = true">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2 2-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21h-3v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1-2-2 .1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H4v-3h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1 2-2 .1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.6V4h3v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1 2 2-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1H21v3h-.1a1.7 1.7 0 0 0-1.5 1Z" />
          </svg>
          同步配置
          <span class="sync-indicator" :class="`is-${syncStatus}`" />
        </button>
        <button
          type="button"
          class="btn sync-now-btn"
          :class="{ 'is-spinning': syncStatus === 'syncing' }"
          :disabled="syncStatus === 'syncing'"
          aria-label="立即同步到服务器"
          :title="credentials ? `立即同步到服务器（${syncNote || '已登录'}）` : '未登录，点击先配置同步账号'"
          @click="manualSync"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
            <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
            <path d="M16 16h5v5" />
          </svg>
        </button>
        <div class="split-btn">
          <button type="button" class="btn split-main" title="默认导入 JSON 备份；点击右侧倒三角切换格式" @click="startImport('json')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" />
            </svg>
            导入
          </button>
          <button type="button" class="btn split-caret" title="选择导入格式" @click="toggleMenu('import')">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          <input
            ref="importInput"
            type="file"
            :accept="pendingImportFormat === 'otpauth' ? '.txt,text/plain,.uri' : '.json,application/json'"
            hidden
            @change="handleImport"
          />
          <div v-if="openMenu === 'import'" class="dropdown-menu">
            <button type="button" class="dropdown-item" @click="startImport('json')">
              <strong>JSON 备份 (.json)</strong>
              <span>本应用完整备份，含账户 ID 与元数据</span>
            </button>
            <button type="button" class="dropdown-item" @click="startImport('otpauth')">
              <strong>otpauth 链接列表 (.txt)</strong>
              <span>每行一个 otpauth://totp 链接，兼容常见验证器导出</span>
            </button>
          </div>
        </div>
        <div class="split-btn">
          <button type="button" class="btn split-main" title="默认导出 JSON 备份；点击右侧倒三角切换格式" @click="handleExport('json')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 21V9" /><path d="m7 14 5-5 5 5" /><path d="M5 3h14" />
            </svg>
            导出备份
          </button>
          <button type="button" class="btn split-caret" title="选择导出格式" @click="toggleMenu('export')">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          <div v-if="openMenu === 'export'" class="dropdown-menu">
            <button type="button" class="dropdown-item" @click="handleExport('json')">
              <strong>JSON 备份 (.json)</strong>
              <span>完整账户数据，仅建议本应用恢复使用</span>
            </button>
            <button type="button" class="dropdown-item" @click="handleExport('otpauth')">
              <strong>otpauth 链接列表 (.txt)</strong>
              <span>每行一条链接，可导入其他 TOTP 验证器</span>
            </button>
          </div>
        </div>
        <button class="btn btn-primary" @click="openAdd">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M12 5v14M5 12h14" />
          </svg>
          添加账户
        </button>
      </div>
    </header>

    <div class="warning-banner" role="alert">
      <svg class="warning-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
        <path d="M12 9v4" /><path d="M12 17h.01" />
      </svg>
      <div class="warning-body">
        <strong>清除浏览器数据会删除全部账户和同步密码</strong>
        <span>远端整包密文会保留，但密码只存于本机，丢失后无法解密还原。请离线保存账户备份与密码。</span>
      </div>
      <div class="warning-actions">
        <button class="btn btn-sm btn-warning" @click="handleExport('json')">导出备份</button>
      </div>
    </div>

    <template v-if="sortedAccounts.length > 0">
      <div class="section-bar">
        <h2 class="section-title">
          我的账户
          <span>{{ hasFilter ? `${filteredAccounts.length} / ${sortedAccounts.length}` : sortedAccounts.length }} 个</span>
        </h2>
        <div class="search-box">
          <svg class="search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="筛选服务名称或账户名称…"
            aria-label="筛选服务名称或账户名称"
          />
          <button v-if="searchQuery" type="button" class="search-clear" title="清空筛选" @click="searchQuery = ''">×</button>
        </div>
      </div>
      <div v-if="filteredAccounts.length > 0" class="account-grid">
        <AccountCard
          v-for="account in filteredAccounts"
          :key="account.id"
          :account="account"
          :now="now"
          @remove="removeAccount"
          @edit="openEdit"
        />
      </div>
      <div v-else class="empty empty-filter">
        <div class="empty-icon">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
          </svg>
        </div>
        <h2>没有匹配的账户</h2>
        <p>未找到包含「{{ searchQuery.trim() }}」的服务名称或账户名称</p>
        <button class="btn btn-primary" @click="searchQuery = ''">清空筛选</button>
      </div>
    </template>

    <div v-else class="empty">
      <div class="empty-icon">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" />
        </svg>
      </div>
      <h2>还没有验证器账户</h2>
      <p>添加密钥后，验证码会按时间周期自动生成与刷新</p>
      <button class="btn btn-primary" @click="openAdd">添加第一个账户</button>
    </div>

    <div class="notice">
      <strong>安全提示</strong> · 本机账户列表以明文保存在 localStorage；启用同步后整个账户列表会被加密成一份密文上传，服务端只保存这一份密文与密码哈希。下载后在本机解密，再按每条记录的更新时间逐条对比合并。服务端无法解密你的 2FA 数据。验证码基于 RFC 6238，需要安全上下文（localhost 或 HTTPS）。
    </div>
  </div>

  <AddAccountDialog v-if="dialogOpen" :initial="editing" @save="handleSave" @close="closeDialog" />
  <SyncConfigDialog
    v-if="configOpen"
    :config="credentials"
    :login-at="loginAt"
    :auto-sync="autoSync"
    @update:auto-sync="autoSync = $event"
    @save="saveConfig"
    @clear="clearConfig"
    @close="configOpen = false"
  />

  <Transition name="toast">
    <div v-if="toast" class="toast">{{ toast }}</div>
  </Transition>
</template>
