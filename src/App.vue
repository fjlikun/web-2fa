<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import AccountCard from './components/AccountCard.vue';
import AddAccountDialog from './components/AddAccountDialog.vue';
import SyncConfigDialog from './components/SyncConfigDialog.vue';
import { useNow } from './composables/useNow';
import type { UserCredentials } from './lib/vault-crypto';
import {
  checkConnection,
  clearCredentials,
  fetchRecords,
  loadCredentials,
  mergeRecords,
  pushAccounts,
  pushDeleted,
  saveCredentials,
} from './lib/sync';
import { createId, exportBackup, importBackup, loadAccounts, saveAccounts } from './lib/storage';
import type { Account, AccountDraft } from './types';

const accounts = ref<Account[]>(loadAccounts());
const now = useNow();
const dialogOpen = ref(false);
const configOpen = ref(false);
const editing = ref<Account | null>(null);
const toast = ref('');
let toastTimer: number | undefined;

type SyncStatus = 'off' | 'ok' | 'syncing' | 'error';
const credentials = ref<UserCredentials | null>(loadCredentials());
const syncStatus = ref<SyncStatus>(credentials.value ? 'ok' : 'off');
const syncNote = ref('');

// 本地列表始终落盘；同步只在用户操作时显式触发
watch(accounts, (list) => saveAccounts(list), { deep: true });

const sortedAccounts = computed(() => [...accounts.value].sort((a, b) => a.createdAt - b.createdAt));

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

async function pushChanged(account: Account) {
  if (!credentials.value) return;
  try {
    await pushAccounts([account], credentials.value);
    syncStatus.value = 'ok';
    syncNote.value = '已上传该条记录';
  } catch (error) {
    markSyncError(error);
  }
}

async function pushRemoved(id: string) {
  if (!credentials.value) return;
  try {
    await pushDeleted(id, credentials.value);
    syncStatus.value = 'ok';
    syncNote.value = '删除已同步';
  } catch (error) {
    markSyncError(error);
  }
}

/** 拉取远端 → 按每条 updatedAt 合并解密 → 回写本地并推送合并结果 */
async function syncNow(silent = false) {
  if (!credentials.value) return;
  syncStatus.value = 'syncing';
  syncNote.value = '正在同步…';
  try {
    const remote = await fetchRecords(credentials.value);
    const merged = await mergeRecords(accounts.value, remote, credentials.value);
    const changed =
      merged.length !== accounts.value.length ||
      merged.some((account, index) => account !== accounts.value[index]);

    if (changed) {
      accounts.value = merged;
      await nextTick();
    }
    await pushAccounts(merged, credentials.value);

    syncStatus.value = 'ok';
    syncNote.value = `已同步 ${merged.length} 条记录`;
    if (!silent) showToast('同步完成');
  } catch (error) {
    markSyncError(error);
  }
}

async function saveConfig(creds: UserCredentials) {
  syncStatus.value = 'syncing';
  syncNote.value = '正在验证服务…';
  try {
    await checkConnection(creds);
    saveCredentials(creds);
    credentials.value = creds;
    configOpen.value = false;
    showToast('同步配置已保存');
    await syncNow(true);
  } catch (error) {
    markSyncError(error);
  }
}

function clearConfig() {
  if (!window.confirm('清除配置会删除本机密码，远端密文将无法解密。确定继续吗？')) return;
  clearCredentials();
  credentials.value = null;
  syncStatus.value = 'off';
  syncNote.value = '';
  configOpen.value = false;
  showToast('已清除同步配置，本地账户保留');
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
      void pushChanged(target);
    }
    showToast('账户已更新');
  } else {
    const created: Account = { ...draft, id: createId(), createdAt: Date.now(), updatedAt: Date.now() };
    accounts.value.push(created);
    void pushChanged(created);
    showToast('账户已添加');
  }
  closeDialog();
}

function removeAccount(id: string) {
  const target = accounts.value.find((item) => item.id === id);
  if (!target) return;
  if (!window.confirm(`确定删除「${target.label}」吗？此操作不可撤销。`)) return;
  accounts.value = accounts.value.filter((item) => item.id !== id);
  void pushRemoved(id);
  showToast('账户已删除');
}

function handleExport() {
  if (accounts.value.length === 0) {
    showToast('暂无账户可导出');
    return;
  }
  const blob = new Blob([exportBackup(accounts.value)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `web-2fa-backup-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(url);
  showToast('备份已导出');
}

async function handleImport(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const imported = importBackup(await file.text());
    if (imported.length === 0) {
      showToast('备份中没有有效账户');
      return;
    }
    const existing = new Set(accounts.value.map((item) => item.id));
    const added: Account[] = [];
    for (const account of imported) {
      if (existing.has(account.id)) continue;
      const fresh = { ...account, updatedAt: Date.now() };
      accounts.value.push(fresh);
      added.push(fresh);
      existing.add(account.id);
    }
    if (added.length > 0 && credentials.value) {
      try {
        await pushAccounts(added, credentials.value);
        syncStatus.value = 'ok';
      } catch (error) {
        markSyncError(error);
      }
    }
    showToast(added.length > 0 ? `已导入 ${added.length} 个账户` : '账户已存在，无需导入');
  } catch (error) {
    showToast(`导入失败：${(error as Error).message}`);
  } finally {
    input.value = '';
  }
}

onMounted(() => {
  if (credentials.value) void syncNow(true);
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
        <label class="btn">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" />
          </svg>
          导入
          <input type="file" accept="application/json,.json" hidden @change="handleImport" />
        </label>
        <button class="btn" @click="handleExport">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 21V9" /><path d="m7 14 5-5 5 5" /><path d="M5 3h14" />
          </svg>
          导出备份
        </button>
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
        <span>远端密文会保留，但密码只存于本机，丢失后无法解密还原。请离线保存账户备份与密码。</span>
      </div>
      <div class="warning-actions">
        <button class="btn btn-sm btn-warning" @click="handleExport">导出备份</button>
      </div>
    </div>

    <template v-if="sortedAccounts.length > 0">
      <h2 class="section-title">我的账户 <span>{{ sortedAccounts.length }} 个</span></h2>
      <div class="account-grid">
        <AccountCard
          v-for="account in sortedAccounts"
          :key="account.id"
          :account="account"
          :now="now"
          @remove="removeAccount"
          @edit="openEdit"
        />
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
      <strong>安全提示</strong> · 本机账户列表以明文保存在 localStorage；启用同步后每条账户独立加密上传，密钥由你设置的密码派生且只存于此浏览器。服务端只收到用户名与密码的哈希，无法解密 2FA 数据。验证码基于 RFC 6238，需要安全上下文（localhost 或 HTTPS）。
    </div>
  </div>

  <AddAccountDialog v-if="dialogOpen" :initial="editing" @save="handleSave" @close="closeDialog" />
  <SyncConfigDialog
    v-if="configOpen"
    :config="credentials"
    @save="saveConfig"
    @clear="clearConfig"
    @close="configOpen = false"
  />

  <Transition name="toast">
    <div v-if="toast" class="toast">{{ toast }}</div>
  </Transition>
</template>
