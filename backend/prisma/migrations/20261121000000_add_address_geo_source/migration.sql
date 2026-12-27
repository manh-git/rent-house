-- Đánh dấu độ chính xác của toạ độ tin đăng.
--
-- Vì sao cần: tin crawl có toạ độ thật từ nguồn (sai số vài chục mét), còn tin
-- sinh từ CSV chỉ được gán tâm phường ± jitter ~400 m. UI phải nói "khoảng X km"
-- cho loại thứ hai, và bộ đánh giá phải tách được hai nhóm.
--
-- Mặc định 'exact' để tin người dùng tạo trong app (ghim toạ độ) không bị ảnh hưởng.
ALTER TABLE "Addresses" ADD COLUMN "geo_source" TEXT NOT NULL DEFAULT 'exact';

-- Index cho hộp bao (BETWEEN lat/lng) khi lọc bán kính.
CREATE INDEX IF NOT EXISTS "Addresses_geo_idx" ON "Addresses" ("lat", "lng");

-- Dữ liệu cũ: các tin import từ CSV sinh (Posts.external_id IS NULL) dùng tâm phường.
-- Tin crawl (external_id dạng số) giữ 'exact'.
UPDATE "Addresses" a
SET "geo_source" = 'ward_centroid'
FROM "Rooms" r
JOIN "Posts" p ON p."room_id" = r."room_id"
WHERE a."address_id" = r."address_id"
  AND p."external_id" IS NULL;
