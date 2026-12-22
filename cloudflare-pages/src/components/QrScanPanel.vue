<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import jsQR from 'jsqr';

const emit = defineEmits<{
  decode: [uri: string];
}>();

const fileInput = ref<HTMLInputElement | null>(null);
const dragging = ref(false);
const error = ref('');
const scanned = ref(false);

/** 从图片中解码；大图先等比缩放，避免解码耗时过长 */
function decode(source: CanvasImageSource, width: number, height: number): string | null {
  const scale = Math.min(1, 1400 / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('浏览器不支持 Canvas 2D');
  ctx.drawImage(source, 0, 0, w, h);
  const image = ctx.getImageData(0, 0, w, h);
  return jsQR(image.data, w, h, { inversionAttempts: 'attemptBoth' })?.data ?? null;
}

function accept(result: string | null) {
  if (!result) {
    error.value = '未识别到二维码，请换一张更清晰的图片';
    return;
  }
  const text = result.trim();
  if (!text.startsWith('otpauth://')) {
    error.value = '二维码内容不是 otpauth:// 配置链接';
    return;
  }
  error.value = '';
  scanned.value = true;
  emit('decode', text);
}

/** 统一的图片处理入口：上传、拖放、粘贴都走这里 */
async function handleFile(file: File | undefined) {
  if (!file) return;
  error.value = '';
  scanned.value = false;
  if (!file.type.startsWith('image/')) {
    error.value = '请选择图片文件';
    return;
  }

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('图片读取失败'));
      image.src = url;
    });
    accept(decode(image, image.naturalWidth, image.naturalHeight));
  } catch (caught) {
    error.value = (caught as Error).message || '图片解析失败';
  } finally {
    URL.revokeObjectURL(url);
  }
}

function onFile(event: Event) {
  const input = event.target as HTMLInputElement;
  void handleFile(input.files?.[0]);
  input.value = '';
}

function onDrop(event: DragEvent) {
  dragging.value = false;
  void handleFile(event.dataTransfer?.files?.[0]);
}

function onPaste(event: ClipboardEvent) {
  const items = event.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      event.preventDefault();
      void handleFile(item.getAsFile() ?? undefined);
      return;
    }
  }
}

function openPicker() {
  if (!scanned.value) fileInput.value?.click();
}

onMounted(() => document.addEventListener('paste', onPaste));
onUnmounted(() => document.removeEventListener('paste', onPaste));
</script>

<template>
  <div class="qr-panel">
    <input ref="fileInput" type="file" accept="image/*" hidden @change="onFile" />

    <div
      class="qr-dropzone"
      :class="{ dragging, disabled: scanned }"
      role="button"
      tabindex="0"
      @click="openPicker"
      @keydown.enter="openPicker"
      @dragenter.prevent="dragging = true"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3h-3zM20 14v3M14 20h3M20 20h1" />
      </svg>
      <span>{{ scanned ? '已识别二维码' : '拖入二维码图片，或点击选择' }}</span>
      <small>也可直接 Ctrl+V 粘贴截图</small>
    </div>

    <p v-if="error" class="form-error qr-message">{{ error }}</p>
    <p v-else-if="scanned" class="qr-message qr-ok">识别成功，已填入下方表单</p>
    <p class="field-hint">二维码内容需为 otpauth:// 配置链接；图片仅在本机解码，不会上传</p>
  </div>
</template>

<style scoped>
.qr-panel {
  margin-bottom: 18px;
}

.qr-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 30px 16px;
  border: 1.5px dashed var(--border);
  border-radius: 12px;
  background: var(--surface-soft);
  color: var(--accent);
  cursor: pointer;
  outline: none;
  transition: border-color 0.15s, background 0.15s;
}

.qr-dropzone:hover:not(.disabled),
.qr-dropzone.dragging {
  border-color: var(--accent);
  background: var(--surface);
}

.qr-dropzone.disabled {
  cursor: default;
  color: var(--ok);
}

.qr-dropzone span {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.qr-dropzone small {
  font-size: 11px;
  color: var(--text-faint);
}

.qr-message {
  margin: 10px 0 0;
  font-size: 12px;
}

.qr-ok {
  color: var(--ok);
}
</style>
