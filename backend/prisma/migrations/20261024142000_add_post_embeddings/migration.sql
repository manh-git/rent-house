-- Bảng lưu embedding ngữ nghĩa của tin đăng (pgvector, 384 chiều)
CREATE TABLE "PostEmbeddings" (
    "embedding_id" SERIAL NOT NULL,
    "post_id" INTEGER NOT NULL,
    "model" TEXT NOT NULL DEFAULT 'intfloat/multilingual-e5-small',
    "dim" INTEGER NOT NULL DEFAULT 384,
    "content_hash" TEXT,
    "embedding" vector(384),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostEmbeddings_pkey" PRIMARY KEY ("embedding_id")
);

CREATE UNIQUE INDEX "PostEmbeddings_post_id_key" ON "PostEmbeddings"("post_id");

-- HNSW + cosine distance: phù hợp cho tìm kiếm ngữ nghĩa (vector đã chuẩn hoá)
CREATE INDEX "PostEmbeddings_embedding_hnsw_idx"
    ON "PostEmbeddings" USING hnsw ("embedding" vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

ALTER TABLE "PostEmbeddings"
    ADD CONSTRAINT "PostEmbeddings_post_id_fkey"
    FOREIGN KEY ("post_id") REFERENCES "Posts"("post_id")
    ON DELETE CASCADE ON UPDATE CASCADE;
