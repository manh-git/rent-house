import { Router } from 'express';
import {
  matchRoommateProfiles,
  reindexRoommateEmbeddings,
  roommateMatchHealth,
  similarRoommateProfiles,
} from './match.controller.js';

const router = Router();

/**
 * Tìm bạn ở ghép bằng ngữ nghĩa (lọc cứng + xếp hạng vector).
 *
 * Ví dụ:
 *   GET /roommate-match?q=tìm bạn nữ ở ghép quanh Cầu Giấy dưới 3 triệu&limit=10
 */
router.get('/', matchRoommateProfiles);

/** Hồ sơ tương tự một hồ sơ đã có (dùng vector đã lưu). */
router.get('/similar/:requestId', similarRoommateProfiles);

/** Kiểm tra embedding service + tiến độ index hồ sơ. */
router.get('/health', roommateMatchHealth);

/** Chạy bù embedding cho hồ sơ (không cần vào server). */
router.post('/reindex', reindexRoommateEmbeddings);

export default router;
