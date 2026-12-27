-- ID của tin đăng ở nguồn ngoài (dùng để import idempotent)
ALTER TABLE "Posts" ADD COLUMN "external_id" TEXT;

CREATE UNIQUE INDEX "Posts_external_id_key" ON "Posts"("external_id");
