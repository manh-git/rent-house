import { Router } from 'express';
import { search, searchHealth } from './search.controller.js';

const router = Router();

/**
 * Tìm kiếm hybrid: LLM trích xuất bộ lọc + lọc SQL + xếp hạng vector.
 *
 * Ví dụ:
 *   GET /search?q=phòng dưới 3 triệu gần Bách Khoa có gác xép&limit=10
 */
router.get('/', search);

/** Kiểm tra cấu hình LLM và embedding service. */
router.get('/health', searchHealth);

export default router;
