-- Nguồn gốc hồ sơ: 'app' (người dùng tạo) | 'seed' (dữ liệu mẫu) — phục vụ dọn dẹp & thống kê
ALTER TABLE "RoommateRequests" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'app';

CREATE INDEX "RoommateRequests_source_idx" ON "RoommateRequests"("source");
