import type { Request, Response } from 'express';
import { extractRoommateFilters } from './extract.service.js';
import {
  findSimilarRoommates,
  matchRoommates,
  toMatchFilters,
} from './match.service.js';
import { roommateEmbeddingStats, syncRoommateEmbeddings } from './roommate-embedding.service.js';
import { embeddingServiceHealth } from '../search/embedding.client.js';
import type { ResolvedRoommateFilters } from './types.js';

const parseOptionalNumber = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * GET /roommate-match?q=...&limit=...
 *
 * Ví dụ:
 *   /roommate-match?q=tìm bạn nữ ở ghép quanh Cầu Giấy dưới 3 triệu, sạch sẽ, không hút thuốc
 *   /roommate-match?q=ở ghép quận Đống Đa&gender=female&budget_max=2500000
 *
 * Tham số tuỳ chọn (ghi đè kết quả trích xuất từ câu):
 *   gender, me_gender, budget_min, budget_max, age_min, age_max,
 *   ward_id, district, exclude_user_id, limit
 */
export const matchRoommateProfiles = async (req: Request, res: Response) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = parseOptionalNumber(req.query.limit) ?? 10;

    const extracted = await extractRoommateFilters(q);

    // Tham số tường minh được ưu tiên hơn kết quả trích xuất
    const genderParam = typeof req.query.gender === 'string' ? req.query.gender : null;
    const meGender = typeof req.query.me_gender === 'string' ? req.query.me_gender : null;
    const wardIdParam = parseOptionalNumber(req.query.ward_id);
    const budgetMinParam = parseOptionalNumber(req.query.budget_min);
    const budgetMaxParam = parseOptionalNumber(req.query.budget_max);
    const ageMinParam = parseOptionalNumber(req.query.age_min);
    const ageMaxParam = parseOptionalNumber(req.query.age_max);

    const filters = {
      ...extracted.filters,
      ...(genderParam ? { gender: genderParam as never } : {}),
      // me_gender: người đang tìm cho biết giới tính của mình -> lọc hồ sơ chấp nhận
      ...(meGender ? { accepts_gender: meGender as never } : {}),
      ...(budgetMinParam !== null ? { budget_min: budgetMinParam, budget_min_exclusive: false } : {}),
      ...(budgetMaxParam !== null ? { budget_max: budgetMaxParam } : {}),
      ...(ageMinParam !== null ? { age_min: ageMinParam } : {}),
      ...(ageMaxParam !== null ? { age_max: ageMaxParam } : {}),
    };

    let wardIds = extracted.ward_ids;
    if (wardIdParam !== null) {
      wardIds = extracted.radiusRequested
        ? (wardIds ?? []).filter((id) => id === wardIdParam)
        : [wardIdParam];
    }

    // Loại hồ sơ của chính người đang tìm (nếu client gửi lên hoặc đã đăng nhập)
    const authUserId = (req as any).user?.userId;
    const excludeUserId =
      parseOptionalNumber(req.query.exclude_user_id) ??
      (typeof authUserId === 'number' ? authUserId : null);

    const result = await matchRoommates({
      filters,
      keepLocation: extracted.radiusRequested,
      studentOnly: extracted.studentOnly,
      workerOnly: extracted.workerOnly,
      university: extracted.university && wardIdParam !== null
        ? { ...extracted.university, nearbyWardIds: extracted.university.nearbyWardIds.filter((id) => id === wardIdParam) }
        : extracted.university,
      wardIds,
      excludeUserId,
      wardHintId: extracted.filters.ward_name ? (wardIds?.[0] ?? null) : null,
      limit,
    });

    return res.json({
      code: 1000,
      query: q,
      geo: result.meta.school_fallback && extracted.university
        ? { center_name: extracted.university.name, radius_km: extracted.university.radiusKm }
        : extracted.geo,
      university: extracted.university?.name ?? null,
      occupation_filter: extracted.workerOnly ? 'worker' : extracted.studentOnly ? 'student' : null,
      filters,
      extraction: {
        source: 'rules',
        notes: extracted.notes,
        ward_ids: wardIds,
        took_ms: extracted.took_ms,
      },
      meta: {
        ...result.meta,
        location_warning: extracted.locationWarning,
      },
      data: result.hits,
    });
  } catch (err: any) {
    console.error('[roommate-match] lỗi tìm bạn ở ghép:', err);
    return res.status(500).json({
      code: 500,
      message: err?.message || 'Tìm bạn ở ghép thất bại!',
    });
  }
};

/** GET /roommate-match/similar/:requestId?limit=10 */
export const similarRoommateProfiles = async (req: Request, res: Response) => {
  try {
    const requestId = Number(req.params.requestId);
    if (!Number.isFinite(requestId) || requestId <= 0) {
      return res.status(400).json({ code: 400, message: 'requestId không hợp lệ!' });
    }

    const limit = parseOptionalNumber(req.query.limit) ?? 10;
    const data = await findSimilarRoommates(requestId, limit);

    return res.json({
      code: 1000,
      request_id: requestId,
      meta: { total: data.length, limit },
      data,
    });
  } catch (err: any) {
    return res.status(500).json({
      code: 500,
      message: err?.message || 'Không tìm được hồ sơ tương tự!',
    });
  }
};

/** GET /roommate-match/health */
export const roommateMatchHealth = async (_req: Request, res: Response) => {
  const embedding = await embeddingServiceHealth();

  let index: Awaited<ReturnType<typeof roommateEmbeddingStats>> | null = null;
  try {
    index = await roommateEmbeddingStats();
  } catch {
    // DB lỗi thì bỏ qua
  }

  return res.json({ code: 1000, embedding, embedding_index: index });
};

/**
 * POST /roommate-match/reindex — chạy bù embedding cho hồ sơ (tiện cho admin).
 * Body: { missing_limit?: number, verify_limit?: number }
 */
export const reindexRoommateEmbeddings = async (req: Request, res: Response) => {
  try {
    const missingLimit = parseOptionalNumber(req.body?.missing_limit) ?? 100;
    const verifyLimit = parseOptionalNumber(req.body?.verify_limit) ?? 0;
    const summary = await syncRoommateEmbeddings({ missingLimit, verifyLimit });
    return res.json({ code: 1000, message: 'Đã chạy bù embedding hồ sơ', data: summary });
  } catch (err: any) {
    return res.status(500).json({ code: 500, message: err?.message || 'Chạy bù thất bại!' });
  }
};

/** Export để script/test dùng lại phần chuyển đổi. */
export { toMatchFilters };
export type { ResolvedRoommateFilters };
