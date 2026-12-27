-- Chuẩn hoá giới tính về dạng chuẩn ('male' | 'female' | 'other' | 'any')
-- Dữ liệu cũ do client gửi nhãn tiếng Việt ('Nam' / 'Nữ').
UPDATE "RoommateRequests"
SET "preferred_gender" = CASE lower(trim("preferred_gender"))
    WHEN 'nam' THEN 'male'
    WHEN 'nữ' THEN 'female'
    WHEN 'nu' THEN 'female'
    WHEN 'khác' THEN 'other'
    WHEN 'khac' THEN 'other'
    WHEN 'tất cả' THEN 'any'
    WHEN 'tat ca' THEN 'any'
    ELSE lower(trim("preferred_gender"))
  END
WHERE "preferred_gender" IS NOT NULL;

UPDATE "RoommateRequests"
SET "gender" = CASE lower(trim("gender"))
    WHEN 'nam' THEN 'male'
    WHEN 'nữ' THEN 'female'
    WHEN 'nu' THEN 'female'
    WHEN 'khác' THEN 'other'
    WHEN 'khac' THEN 'other'
    ELSE lower(trim("gender"))
  END
WHERE "gender" IS NOT NULL;
