import { onMounted, onUnmounted, ref, type Ref } from 'vue';

/** 全局心跳时钟：所有卡片共用同一个时间戳，避免各自起定时器 */
export function useNow(intervalMs = 250): Ref<number> {
  const now = ref(Date.now());
  let timer: number | undefined;

  onMounted(() => {
    timer = window.setInterval(() => {
      now.value = Date.now();
    }, intervalMs);
  });

  onUnmounted(() => {
    if (timer !== undefined) window.clearInterval(timer);
  });

  return now;
}
