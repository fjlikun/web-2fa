const encoder = new TextEncoder();
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/** Workers 运行时没有 Buffer，用 TextEncoder 精确计算 UTF-8 字节数 */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (encoder.encode(text).byteLength > MAX_BODY_BYTES) throw new Error('请求体超过 4 MB 限制');
  if (!text) throw new Error('请求体为空');
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求体格式不正确');
  return value as Record<string, unknown>;
}
