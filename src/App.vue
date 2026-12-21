<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import AccountCard from './components/AccountCard.vue';
import AddAccountDialog from './components/AddAccountDialog.vue';
import { useNow } from './composables/useNow';
import { createId, exportBackup, importBackup, loadAccounts, saveAccounts } from './lib/storage';
import type { Account, AccountDraft } from './types';

const accounts = ref<Account[]>(loadAccounts());
const now = useNow();
const dialogOpen = ref(false);
const editing = ref<Account | null>(null);
const toast = ref('');
let toastTimer: number | undefined;

// 任何增删改都自动持久化到 localStorage
watch(accounts, (list) => saveAccounts(list), { deep: true });

const sortedAccounts = computed(() => [...accounts.value].sort((a, b) => a.createdAt - b.createdAt));

function showToast(message: string) {
  toast.value = message;
  if (toastTimer !== undefined) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.value = '';
  }, 2200);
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
    if (target) Object.assign(target, draft);
    showToast('账户已更新');
  } else {
    accounts.value.push({ ...draft, id: createId(), createdAt: Date.now() });
    showToast('账户已添加');
  }
  closeDialog();
}

function removeAccount(id: string) {
  const target = accounts.value.find((item) => item.id === id);
  if (!target) return;
  if (!window.confirm(`确定删除「${target.label}」吗？此操作不可撤销。`)) return;
  accounts.value = accounts.value.filter((item) => item.id !== id);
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
    let added = 0;
    for (const account of imported) {
      if (existing.has(account.id)) continue;
      accounts.value.push(account);
      existing.add(account.id);
      added += 1;
    }
    showToast(added > 0 ? `已导入 ${added} 个账户` : '账户已存在，无需导入');
  } catch (caught) {
    showToast(`导入失败：${(caught as Error).message}`);
  } finally {
    input.value = '';
  }
}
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
        <strong>清除浏览器数据会删除全部账户</strong>
        <span>密钥只保存在本机浏览器，不会同步到云端，且无法找回。请定期导出备份。</span>
      </div>
      <button class="btn btn-sm btn-warning" @click="handleExport">立即导出备份</button>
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
      <strong>安全提示</strong> · 本工具完全在浏览器本地运行，共享密钥以明文形式保存在当前站点的 localStorage 中。请使用个人设备。验证码基于 RFC 6238，需要安全上下文（localhost 或 HTTPS）。
    </div>
  </div>

  <AddAccountDialog v-if="dialogOpen" :initial="editing" @save="handleSave" @close="closeDialog" />

  <Transition name="toast">
    <div v-if="toast" class="toast">{{ toast }}</div>
  </Transition>
</template>
