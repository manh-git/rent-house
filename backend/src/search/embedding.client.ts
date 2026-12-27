/**
 * Client gọi embedding service (tools/embedding_service.py) để lấy vector cho câu hỏi.
 *
 * Vì sao không gọi Python CLI mỗi lần: load model mất ~13s.
 * Service giữ model trong RAM nên mỗi query chỉ ~10-40ms.
 *
 * Nếu service không chạy -> trả null và tầng dưới tự chuyển sang tìm kiếm
 * lexical (trigram). Tìm kiếm KHÔNG BAO GIỜ chết.
 */

interface EmbedConfig {
  url: string;
  timeoutMs: number;
}

const readConfig = (): EmbedConfig => ({
  url: (process.env.EMBEDDING_SERVICE_URL ?? 'http://127.0.0.1:8010').replace(/\/+$/, ''),
  timeoutMs: Number(process.env.EMBEDDING_TIMEOUT_MS ?? 5000),
});

export interface QueryVector {
  vector: number[];
  dim: number;
  model: string;
}

/** Tiền tố E5: `query` cho câu hỏi, `passage` cho nội dung tin đăng. */
export type EmbedPrefix = 'query' | 'passage' | 'none';

export interface EmbedResult {
  vectors: number[][];
  dim: number;
  model: string;
}

/**
 * Gọi embedding service cho nhiều văn bản cùng lúc.
 * Trả null nếu service chưa chạy / timeout / trả dữ liệu không hợp lệ.
 *
 * Không cache: dùng cho luồng ghi (sinh vector cho tin đăng).
 */
export const embedTexts = async (
  texts: string[],
  prefix: EmbedPrefix = 'query',
  timeoutMs?: number,
): Promise<EmbedResult | null> => {
  const cleaned = texts.map((t) => t.trim()).filter((t) => t.length > 0);
  if (cleaned.length === 0) return null;

  const cfg = readConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? cfg.timeoutMs);

  try {
    const res = await fetch(`${cfg.url}/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({ texts: cleaned, prefix }),
    });

    if (!res.ok) return null;

    const data = (await res.json()) as {
      vectors?: number[][];
      dim?: number;
      model?: string;
    };

    const vectors = data.vectors;
    if (!Array.isArray(vectors) || vectors.length !== cleaned.length) return null;

    return {
      vectors,
      dim: data.dim ?? vectors[0]?.length ?? 0,
      model: data.model ?? 'unknown',
    };
  } catch {
    // Service chưa chạy / timeout / lỗi mạng
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/** Cache nhỏ: cùng câu hỏi không cần gọi lại service. */
const CACHE_LIMIT = 100;
const cache = new Map<string, QueryVector>();

const remember = (key: string, value: QueryVector): QueryVector => {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
  return value;
};

/**
 * Sinh vector cho câu hỏi tìm kiếm.
 * Trả null nếu service không sẵn sàng (để fallback lexical).
 */
export const embedQuery = async (text: string): Promise<QueryVector | null> => {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;

  const cacheKey = trimmed.toLowerCase();
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const result = await embedTexts([trimmed], 'query');
  const vector = result?.vectors[0];
  if (!result || !Array.isArray(vector) || vector.length === 0) return null;

  return remember(cacheKey, {
    vector,
    dim: result.dim || vector.length,
    model: result.model,
  });
};

/** Chuyển vector sang literal mà pgvector hiểu: [0.1,0.2,...] */
export const toVectorLiteral = (vector: number[]): string => `[${vector.join(',')}]`;

/** Kiểm tra service có sống không (dùng cho /search/health). */
export const embeddingServiceHealth = async (): Promise<{
  ok: boolean;
  url: string;
  detail?: string;
}> => {
  const cfg = readConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);

  try {
    const res = await fetch(`${cfg.url}/health`, { signal: controller.signal });
    if (!res.ok) return { ok: false, url: cfg.url, detail: `HTTP ${res.status}` };
    const data = (await res.json()) as { status?: string; model?: string; dim?: number | null; error?: string | null };
    const ok = data.status === 'ok' && typeof data.dim === 'number' && data.dim > 0;
    return { ok, url: cfg.url, detail: data.error ?? `${data.status} | ${data.model} | dim=${data.dim}` };
  } catch (err) {
    return {
      ok: false,
      url: cfg.url,
      detail: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
};
