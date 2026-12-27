/**
 * Gọi LLM để trích xuất bộ lọc có cấu trúc (structured output / JSON mode).
 *
 * Dùng API "OpenAI-compatible" (/chat/completions) nên chạy được với:
 *   - OpenAI            LLM_BASE_URL=https://api.openai.com/v1
 *   - Groq              LLM_BASE_URL=https://api.groq.com/openai/v1
 *   - Gemini (compat)   LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
 *   - Ollama (local)    LLM_BASE_URL=http://127.0.0.1:11434/v1
 *   - LM Studio         LLM_BASE_URL=http://127.0.0.1:1234/v1
 *
 * Nguyên tắc:
 *  1. Ưu tiên `response_format: json_schema` (structured output thật).
 *  2. Nếu server không hỗ trợ -> lùi về `json_object`.
 *  3. Luôn validate bằng zod trước khi dùng.
 *  4. Bất kỳ lỗi nào -> ném lỗi để tầng trên fallback sang rule-based.
 */
import { z } from 'zod';
import {
  buildJsonSchema,
  normalizeFilters,
  rawFilterSchema,
} from './filter.schema.js';
import type { SearchFilters } from './types.js';

interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  temperature: number;
  maxTokens: number;
  reasoningEffort: string | null;
}

const readConfig = (): LlmConfig | null => {
  const apiKey = (process.env.LLM_API_KEY ?? '').trim();
  const enabledFlag = (process.env.LLM_ENABLED ?? '').trim().toLowerCase();

  if (enabledFlag === 'false' || enabledFlag === '0') return null;

  // Ollama/LM Studio không cần key nhưng vẫn phải khai báo base url
  const baseUrl = (process.env.LLM_BASE_URL ?? '').trim();
  if (!apiKey && !baseUrl) return null;

  return {
    baseUrl: (baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    apiKey,
    model: (process.env.LLM_MODEL ?? 'gpt-4o-mini').trim(),
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 12000),
    temperature: Number(process.env.LLM_TEMPERATURE ?? 0),
    // JSON đầu ra chỉ ~300 token; chặn trần để model không sinh dài
    maxTokens: Number(process.env.LLM_MAX_TOKENS ?? 500),
    // Với model có "thinking" (Gemini 3.x), hạ mức suy luận để giảm độ trễ.
    // Lưu ý: "none" bị một số model từ chối (400) — dùng "minimal" hoặc để trống.
    reasoningEffort: (process.env.LLM_REASONING_EFFORT ?? '').trim() || null,
  };
};

export const isLlmConfigured = (): boolean => readConfig() !== null;

// ── CIRCUIT BREAKER ──────────────────────────────────────────────────────────
//
// Gemini free tier chỉ cho ~16 request liên tiếp rồi trả 429 (đo thực tế
// 2026-11-01: request #17 bị chặn). Nếu cứ thử lại, mỗi lần tìm kiếm sẽ mất
// thêm ~1.4s vô ích trước khi fallback. Vì vậy sau khi bị chặn, tạm nghỉ LLM
// trong một khoảng (mặc định 60s) và dùng rule-based ngay lập tức.

const COOLDOWN_MS = Number(process.env.LLM_COOLDOWN_MS ?? 60_000);

let cooldownUntil = 0;
let lastError: string | null = null;

export const getLlmCooldown = (): { active: boolean; remaining_ms: number; reason: string | null } => {
  const remaining = Math.max(0, cooldownUntil - Date.now());
  return { active: remaining > 0, remaining_ms: remaining, reason: lastError };
};

/** Dùng để tạm dừng LLM (gọi khi gặp 429 hoặc quá tải). */
export const tripLlmCooldown = (reason: string): void => {
  cooldownUntil = Date.now() + COOLDOWN_MS;
  lastError = reason;
  console.warn(`[llm-filter] Tạm dừng LLM ${Math.round(COOLDOWN_MS / 1000)}s: ${reason}`);
};

/** Xoá cooldown (dùng cho test). */
export const __resetLlmCooldown = (): void => {
  cooldownUntil = 0;
  lastError = null;
};

/**
 * LLM có sẵn sàng dùng ngay không (đã cấu hình VÀ không trong thời gian nghỉ).
 * Tầng trên nên gọi hàm này thay vì `isLlmConfigured()`.
 */
export const isLlmAvailable = (): boolean => {
  if (!isLlmConfigured()) return false;
  return Date.now() >= cooldownUntil;
};

/** Mô tả DB cho LLM — chỉ những gì thật sự lọc được. */
const SYSTEM_PROMPT = (wardNames: string[], districtNames: string[]) => `
Bạn là bộ trích xuất bộ lọc tìm kiếm phòng trọ tại Hà Nội.
Nhiệm vụ: đọc câu hỏi tiếng Việt của người dùng và trả về JSON theo schema đã cho.

## CÁCH ĐỌC SỐ TIỀN TIẾNG VIỆT (bắt buộc)
- "3 triệu", "3tr", "3 tr", "ba triệu"        => 3000000
- "3 triệu rưỡi", "3tr5", "3 triệu 5"          => 3500000
- "3,5 triệu", "3.5 triệu"                     => 3500000
- "3.500.000", "3 500 000", "3500000đ"         => 3500000
- "300k", "300 nghìn", "300 ngàn"              => 300000
- "dưới 3 triệu", "tối đa 3 triệu", "không quá 3 triệu", "3 triệu đổ lại" => CHỈ price_max
- "trên 2 triệu", "tối thiểu 2 triệu", "từ 2 triệu trở lên"               => CHỈ price_min
- "khoảng 2-3 triệu", "từ 2 đến 3 triệu", "2 tới 3 triệu"                 => price_min VÀ price_max
- "từ 5 triệu đến 10 triệu", "5tr đến 10tr", "5 triệu - 10 triệu"          => price_min = 5000000, price_max = 10000000
- "từ 500k đến 1 triệu"                                                    => price_min = 500000, price_max = 1000000
- "phòng 3 triệu" (không có từ định lượng) => hiểu là ngân sách tối đa => price_max = 3000000
- Đơn vị luôn là VND/tháng. KHÔNG nhân/không đổi sang nghìn.

## DIỆN TÍCH
- "25m2", "25 m²", "25 mét vuông" => 25
- "từ 20m2" => area_min = 20 ; "dưới 30m2" => area_max = 30 ; "20-25m2" => cả hai
- "từ 10m2 đến 30m2", "10m2 - 30m2", "10 đến 30 m2" => area_min = 10, area_max = 30
- Đơn vị "m2"/"m²"/"mét vuông" là DIỆN TÍCH; "km" và "m" sau "cách/bán kính" là KHOẢNG CÁCH.

## TIỆN ÍCH — CHỈ ĐƯỢC DÙNG CÁC GIÁ TRỊ SAU
- has_wifi      : wifi, mạng, internet
- has_air_con   : điều hoà, máy lạnh
- has_parking   : chỗ để xe, gửi xe, bãi xe, nhà xe
- furnished     : nội thất, full nội thất
- has_balcony   : ban công, logia
Tiện ích KHÁC (gác xép, nuôi mèo, tủ lạnh, máy giặt, nấu ăn, yên tĩnh...) KHÔNG có cột trong DB
=> đưa vào "unmatched_terms", TUYỆT ĐỐI không thêm vào "amenities".

## VỊ TRÍ
- "location.text": tên địa điểm người dùng nhắc đến, giữ nguyên cách gọi ("Bách Khoa", "quận Cầu Giấy",
  "Mỹ Đình"). Không nhắc địa điểm thì null. KHÔNG bịa địa danh không có trong câu.
- "location.radius_km": CHỈ điền khi người dùng nói rõ khoảng cách.
  "2km" => 2 ; "500m" => 0.5 ; "3-5km" => 5 (lấy cận trên) ; "300 mét" => 0.3.
  "30m", "25m2", "m vuông" là DIỆN TÍCH, không phải bán kính.
- "location.mode":
  "radius" khi có từ chỉ khoảng cách (gần, quanh, xung quanh, lân cận, cách, bán kính, trong vòng)
  hoặc có số km; "ward" khi nêu đúng tên phường/xã; "none" khi không nhắc vị trí.
- TUYỆT ĐỐI KHÔNG trả latitude/longitude. Toạ độ do hệ thống tra bảng, không phải việc của bạn.
- "ward_name": CHỈ điền khi người dùng nêu đúng tên phường/xã và tên đó PHẢI có trong danh sách.
- "district_name": CHỈ điền khi người dùng nói rõ "quận X"/"huyện X" và X PHẢI có trong danh sách.
- Nếu người dùng nói "gần <địa danh>" (Bách Khoa, Hồ Gươm, Keangnam, bến xe...) thì:
  ward_name = null, district_name = null, location.mode = "radius", location.text = <địa danh>.
- TUYỆT ĐỐI KHÔNG bịa tên phường/quận không có trong danh sách.

## QUY TẮC CHUNG
- Không chắc thì để null. KHÔNG đoán bừa.
- "semantic_query": phần mô tả tự do còn lại (vị trí tương đối, đặc điểm, đối tượng phù hợp,
  loại phòng). Nếu câu hỏi chỉ toàn bộ lọc cứng thì để null.
- "post_type": chỉ "rent" nếu người dùng muốn THUÊ; ngược lại null.
- "gender": giới tính người thuê mà người dùng nói RÕ ("phòng cho nam", "ưu tiên nữ",
  "nam ở ghép" => male/female). "nam nữ đều được"/"không giới hạn" => null.
  Khi đã điền gender thì KHÔNG đưa cụm giới tính vào "unmatched_terms".

## DANH SÁCH PHƯỜNG/XÃ HỢP LỆ (${wardNames.length})
${wardNames.join(' | ')}

## DANH SÁCH QUẬN/HUYỆN HỢP LỆ (${districtNames.length})
${districtNames.join(' | ')}
`.trim();

interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

/** Lỗi timeout được đánh dấu riêng để tầng trên biết KHÔNG nên thử lại. */
class LlmTimeoutError extends Error {
  constructor(ms: number) {
    super(`LLM timeout sau ${ms}ms`);
    this.name = 'LlmTimeoutError';
  }
}

const postChat = async (
  cfg: LlmConfig,
  messages: ChatMessage[],
  responseFormat: unknown,
  budgetMs: number,
): Promise<string> => {
  const timeout = Math.max(200, Math.min(cfg.timeoutMs, budgetMs));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: cfg.model,
        temperature: cfg.temperature,
        max_tokens: cfg.maxTokens,
        ...(cfg.reasoningEffort ? { reasoning_effort: cfg.reasoningEffort } : {}),
        messages,
        response_format: responseFormat,
      }),
    });

    const text = await res.text();

    if (!res.ok) {
      // 429 = hết quota, 503 = quá tải → tạm nghỉ LLM để không lãng phí độ trễ
      if (res.status === 429 || res.status === 503) {
        tripLlmCooldown(`HTTP ${res.status}: ${text.replace(/\s+/g, ' ').slice(0, 160)}`);
      }
      const err = new Error(`LLM HTTP ${res.status}: ${text.slice(0, 300)}`);
      (err as Error & { status?: number }).status = res.status;
      throw err;
    }

    const parsed = JSON.parse(text) as {
      choices?: Array<{ message?: { content?: string } }>;
    };

    const content = parsed.choices?.[0]?.message?.content;
    if (!content || content.trim().length === 0) {
      throw new Error('LLM trả về nội dung rỗng');
    }

    return content;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new LlmTimeoutError(timeout);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Gọi LLM và trả về bộ lọc đã validate.
 * Ném lỗi nếu LLM lỗi / JSON sai / không khớp schema.
 */
export const extractFiltersWithLlm = async (
  query: string,
  wardNames: string[],
  districtNames: string[],
): Promise<SearchFilters> => {
  const cfg = readConfig();
  if (!cfg) throw new Error('LLM chưa được cấu hình (thiếu LLM_API_KEY / LLM_BASE_URL)');

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT(wardNames, districtNames) },
    { role: 'user', content: query },
  ];

  const jsonSchema = buildJsonSchema(wardNames, districtNames);

  // Ngân sách thời gian cho TOÀN BỘ quá trình (không phải mỗi lần gọi),
  // để trường hợp xấu nhất không vượt quá timeout người dùng cảm nhận được.
  const deadline = Date.now() + cfg.timeoutMs;

  // 1) Structured output đầy đủ
  let content: string;
  try {
    content = await postChat(
      cfg,
      messages,
      {
        type: 'json_schema',
        json_schema: { name: 'search_filters', strict: true, schema: jsonSchema },
      },
      deadline - Date.now(),
    );
  } catch (strictError) {
    // Timeout thì thử lại cũng chỉ tốn gấp đôi thời gian → bỏ luôn
    if (strictError instanceof LlmTimeoutError) throw strictError;

    const status = (strictError as Error & { status?: number }).status;
    // Chỉ thử json_object khi lỗi có vẻ do provider không hỗ trợ json_schema
    const worthRetry = status === undefined || status === 400 || status === 422 || status === 404;
    if (!worthRetry) throw strictError;

    const remaining = deadline - Date.now();
    if (remaining < 400) throw strictError;

    try {
      content = await postChat(cfg, messages, { type: 'json_object' }, remaining);
    } catch {
      throw strictError instanceof Error ? strictError : new Error(String(strictError));
    }
  }

  // Một số model bọc JSON trong ```json ... ```
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  let json: unknown;
  try {
    json = JSON.parse(cleaned);
  } catch {
    throw new Error(`LLM trả về JSON không hợp lệ: ${cleaned.slice(0, 200)}`);
  }

  const result = rawFilterSchema.safeParse(json);
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new Error(`LLM trả về sai schema: ${issues}`);
  }

  return normalizeFilters(result.data, query.trim());
};

/** Dùng cho test: kiểm tra zod schema trực tiếp trên một object bất kỳ. */
export const validateRawFilters = (input: unknown) => rawFilterSchema.safeParse(input);

export const __zodShape = z.object({});
