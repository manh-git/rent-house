-- Tìm kiếm văn bản tốt hơn: không phân biệt dấu + tìm theo từ khoá
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- unaccent() mặc định không IMMUTABLE nên không dùng được trong index.
-- Tạo wrapper IMMUTABLE để đánh index.
CREATE OR REPLACE FUNCTION immutable_unaccent(text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
STRICT
AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

-- GIN trigram trên tiêu đề + nội dung đã bỏ dấu, chữ thường
CREATE INDEX IF NOT EXISTS "Posts_search_trgm_idx"
ON "Posts" USING gin (
  immutable_unaccent(lower(coalesce("title", '') || ' ' || coalesce("content", ''))) gin_trgm_ops
);
