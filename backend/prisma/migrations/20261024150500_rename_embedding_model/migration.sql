-- Đổi tên cột model -> embedding_model (ghi rõ model đã sinh vector)
ALTER TABLE "PostEmbeddings" RENAME COLUMN "model" TO "embedding_model";
