"""Sinh 2 bộ câu hỏi (mỗi bộ 100 câu) để đánh giá 2 tính năng tìm kiếm.

  1. data/qa_tim_phong_tro.csv   — tìm PHÒNG TRỌ
  2. data/qa_tim_ban_o_ghep.csv  — tìm BẠN Ở GHÉP

Câu hỏi được viết NGẮN như người dùng thật gõ trên điện thoại: chỉ vài từ,
không cần đủ chủ vị. Ví dụ: "khương đình", "2000000", "nữ", "hà đông",
"nuôi thú cưng", "sinh viên", "wifi ban công", "2tr5".

Mỗi dòng có HAI biến thể của cùng câu:
    query              — có dấu đầy đủ
    query_no_diacritics — KHÔNG DẤU (kiểu gõ nhanh: "khuong dinh", "nu", "2tr5")
Cả hai phải cho cùng kết quả trích xuất. Nhãn kỳ vọng là chung cho cả hai.

Nhãn để trống = kỳ vọng null.

Cách dùng:
    python tools/generate_qa_datasets.py
    # rồi kiểm chứng:
    cd backend
    node --env-file=.env --import tsx scripts/check-qa-datasets.ts

File ghi bằng UTF-8 BOM để Excel mở đúng tiếng Việt.
"""

from __future__ import annotations

import csv
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"


def strip_diacritics(text: str) -> str:
    """Bỏ dấu tiếng Việt: "Khương Đình" -> "Khuong Dinh".

    Giữ nguyên ký tự không phải dấu kết hợp (vd "m²" vẫn là "m²").
    """
    text = text.replace("đ", "d").replace("Đ", "D")
    text = unicodedata.normalize("NFD", text)
    return "".join(c for c in text if unicodedata.category(c) != "Mn")

# ─────────────────────────────────────────────────────────────────────────────
# 1. TÌM PHÒNG TRỌ — 100 câu ngắn
# ─────────────────────────────────────────────────────────────────────────────

# (query, category, price_min, price_max, area_min, area_max,
#  bedrooms, bathrooms, amenities, ward_name, district_name, hint_ward, note)
ROOM_ROWS: list[tuple] = [
    # ── Giá (20) ──
    ("dưới 3 triệu", "giá", "", 3_000_000, "", "", "", "", "", "", "", "", "trần ngân sách"),
    ("trên 2 triệu", "giá", 2_000_000, "", "", "", "", "", "", "", "", "", "sàn giá"),
    ("2-3 triệu", "giá", 2_000_000, 3_000_000, "", "", "", "", "", "", "", "", "khoảng giá ngắn"),
    ("2 triệu rưỡi", "giá", "", 2_500_000, "", "", "", "", "", "", "", "", "rưỡi = 0.5"),
    ("2tr5", "giá", "", 2_500_000, "", "", "", "", "", "", "", "", "viết tắt không đơn vị"),
    ("3tr5", "giá", "", 3_500_000, "", "", "", "", "", "", "", "", "viết tắt tr5"),
    ("1tr2", "giá", "", 1_200_000, "", "", "", "", "", "", "", "", "1tr2 = 1.2tr"),
    ("2000000", "giá", "", 2_000_000, "", "", "", "", "", "", "", "", "chỉ gõ số trần"),
    ("2.500.000", "giá", "", 2_500_000, "", "", "", "", "", "", "", "", "dấu phân cách nghìn"),
    ("300k", "giá", "", 300_000, "", "", "", "", "", "", "", "", "đơn vị k"),
    ("tối đa 4 triệu", "giá", "", 4_000_000, "", "", "", "", "", "", "", "", "tối đa"),
    ("tối thiểu 1tr5", "giá", 1_500_000, "", "", "", "", "", "", "", "", "", "tối thiểu + viết tắt"),
    ("dưới 3tr5", "giá", "", 3_500_000, "", "", "", "", "", "", "", "", "dưới + viết tắt"),
    ("không quá 5 triệu", "giá", "", 5_000_000, "", "", "", "", "", "", "", "", "không quá"),
    ("3 triệu trở lên", "giá", 3_000_000, "", "", "", "", "", "", "", "", "", "từ định lượng đứng SAU số"),
    ("4 triệu 5", "giá", "", 4_500_000, "", "", "", "", "", "", "", "", "4 triệu 5 = 4.5tr"),
    ("7tr", "giá", "", 7_000_000, "", "", "", "", "", "", "", "", "7tr"),
    ("1,5 triệu", "giá", "", 1_500_000, "", "", "", "", "", "", "", "", "dấu phẩy thập phân"),
    ("tầm 3 triệu", "giá", "", 3_000_000, "", "", "", "", "", "", "", "", "tầm = khoảng"),
    ("10 triệu", "giá", "", 10_000_000, "", "", "", "", "", "", "", "", "giá cao"),

    # ── Diện tích (12) ──
    ("25m2", "diện tích", "", "", 25, "", "", "", "", "", "", "", "diện tích trần = tối thiểu"),
    ("20-30m2", "diện tích", "", "", 20, 30, "", "", "", "", "", "", "khoảng diện tích"),
    ("trên 30m2", "diện tích", "", "", 30, "", "", "", "", "", "", "", "sàn diện tích"),
    ("dưới 20m2", "diện tích", "", "", "", 20, "", "", "", "", "", "", "trần diện tích"),
    ("15 mét vuông", "diện tích", "", "", 15, "", "", "", "", "", "", "", "viết đầy đủ"),
    ("40m²", "diện tích", "", "", 40, "", "", "", "", "", "", "", "ký hiệu m²"),
    ("18-25m2", "diện tích", "", "", 18, 25, "", "", "", "", "", "", "khoảng"),
    ("35m2", "diện tích", "", "", 35, "", "", "", "", "", "", "", "diện tích đơn"),
    ("12m2", "diện tích", "", "", 12, "", "", "", "", "", "", "", "diện tích nhỏ"),
    ("45m2", "diện tích", "", "", 45, "", "", "", "", "", "", "", "diện tích vừa"),
    ("30m vuông", "diện tích", "", "", 30, "", "", "", "", "", "", "", "m vuông không dấu"),
    ("100m2", "diện tích", "", "", 100, "", "", "", "", "", "", "", "diện tích lớn"),

    # ── Tiện ích (15) ──
    ("wifi", "tiện ích", "", "", "", "", "", "", "has_wifi", "", "", "", "chỉ một từ khoá"),
    ("điều hoà", "tiện ích", "", "", "", "", "", "", "has_air_con", "", "", "", "điều hoà"),
    ("máy lạnh", "tiện ích", "", "", "", "", "", "", "has_air_con", "", "", "", "đồng nghĩa"),
    ("chỗ để xe", "tiện ích", "", "", "", "", "", "", "has_parking", "", "", "", "chỗ để xe"),
    ("gửi xe", "tiện ích", "", "", "", "", "", "", "has_parking", "", "", "", "gửi xe"),
    ("bãi xe", "tiện ích", "", "", "", "", "", "", "has_parking", "", "", "", "bãi xe"),
    ("full nội thất", "tiện ích", "", "", "", "", "", "", "furnished", "", "", "", "nội thất"),
    ("nội thất", "tiện ích", "", "", "", "", "", "", "furnished", "", "", "", "một từ"),
    ("ban công", "tiện ích", "", "", "", "", "", "", "has_balcony", "", "", "", "ban công"),
    ("mạng internet", "tiện ích", "", "", "", "", "", "", "has_wifi", "", "", "", "mạng internet"),
    ("wifi, điều hoà", "tiện ích", "", "", "", "", "", "", "has_wifi;has_air_con", "", "", "", "2 tiện ích"),
    ("wifi ban công", "tiện ích", "", "", "", "", "", "", "has_wifi;has_balcony", "", "", "", "không dấu phẩy"),
    ("nội thất, chỗ đậu xe", "tiện ích", "", "", "", "", "", "", "furnished;has_parking", "", "", "", "đồng nghĩa chỗ đậu xe"),
    ("tủ lạnh", "tiện ích", "", "", "", "", "", "", "", "", "", "", "KHÔNG có cột -> unmatched"),
    ("máy giặt", "tiện ích", "", "", "", "", "", "", "", "", "", "", "KHÔNG có cột -> unmatched"),

    # ── Khu vực (18) ──
    ("khương đình", "khu vực", "", "", "", "", "", "", "", "Phường Khương Đình", "", "", "chỉ tên phường"),
    ("bạch mai", "khu vực", "", "", "", "", "", "", "", "Phường Bạch Mai", "", "", "chỉ tên phường"),
    ("cầu giấy", "khu vực", "", "", "", "", "", "", "", "Phường Cầu Giấy", "", "", "trùng tên quận -> hiểu là phường"),
    ("quận cầu giấy", "khu vực", "", "", "", "", "", "", "", "", "Cầu Giấy", "", "có tiền tố quận -> cả quận"),
    ("láng", "khu vực", "", "", "", "", "", "", "", "Phường Láng", "", "", "tên phường ngắn"),
    ("nghĩa đô", "khu vực", "", "", "", "", "", "", "", "Phường Nghĩa Đô", "", "", "tên phường"),
    ("tây hồ", "khu vực", "", "", "", "", "", "", "", "Phường Tây Hồ", "", "", "tên phường"),
    ("thanh xuân", "khu vực", "", "", "", "", "", "", "", "Phường Thanh Xuân", "", "", "trùng tên quận"),
    ("hà đông", "khu vực", "", "", "", "", "", "", "", "Phường Hà Đông", "", "", "tên phường"),
    ("hoàng mai", "khu vực", "", "", "", "", "", "", "", "Phường Hoàng Mai", "", "", "tên phường"),
    ("long biên", "khu vực", "", "", "", "", "", "", "", "Phường Long Biên", "", "", "tên phường"),
    ("vĩnh tuy", "khu vực", "", "", "", "", "", "", "", "Phường Vĩnh Tuy", "", "", "tên phường"),
    ("ba đình", "khu vực", "", "", "", "", "", "", "", "Phường Ba Đình", "", "", "tên phường"),
    ("quận hai bà trưng", "khu vực", "", "", "", "", "", "", "", "", "Hai Bà Trưng", "", "cả quận"),
    ("quận đống đa", "khu vực", "", "", "", "", "", "", "", "", "Đống Đa", "", "cả quận"),
    ("quận thanh xuân", "khu vực", "", "", "", "", "", "", "", "", "Thanh Xuân", "", "cả quận"),
    ("quận hà đông", "khu vực", "", "", "", "", "", "", "", "", "Hà Đông", "", "cả quận"),
    ("quận hoàng mai", "khu vực", "", "", "", "", "", "", "", "", "Hoàng Mai", "", "cả quận"),

    # ── Địa danh (10) — chỉ gợi ý MỀM, KHÔNG lọc cứng ──
    ("bách khoa", "địa danh", "", "", "", "", "", "", "", "", "", "Phường Bạch Mai", "chỉ tên trường"),
    ("keangnam", "địa danh", "", "", "", "", "", "", "", "", "", "Phường Yên Hoà", "toà nhà"),
    ("hồ gươm", "địa danh", "", "", "", "", "", "", "", "", "", "Phường Hoàn Kiếm", "địa danh"),
    ("đại học quốc gia", "địa danh", "", "", "", "", "", "", "", "", "", "Phường Cầu Giấy", "tên trường đầy đủ"),
    ("ngoại thương", "địa danh", "", "", "", "", "", "", "", "", "", "Phường Láng", "tên trường ngắn"),
    ("học viện ngân hàng", "địa danh", "", "", "", "", "", "", "", "", "", "Phường Kim Liên", "tên trường"),
    ("đại học y", "địa danh", "", "", "", "", "", "", "", "", "", "Phường Kim Liên", "tên trường"),
    ("sư phạm", "địa danh", "", "", "", "", "", "", "", "", "", "Phường Cầu Giấy", "tên trường ngắn"),
    ("rmit", "địa danh", "", "", "", "", "", "", "", "", "", "Phường Giảng Võ", "viết tắt"),
    ("nội bài", "địa danh", "", "", "", "", "", "", "", "", "", "Xã Nội Bài", "sân bay"),

    # ── Số phòng / loại hình (10) ──
    ("2 phòng ngủ", "số phòng", "", "", "", "", 2, "", "", "", "", "", "phòng ngủ"),
    ("3 phòng ngủ", "số phòng", "", "", "", "", 3, "", "", "", "", "", "phòng ngủ"),
    ("1 phòng ngủ", "số phòng", "", "", "", "", 1, "", "", "", "", "", "phòng ngủ"),
    ("2 ngủ 1 wc", "số phòng", "", "", "", "", 2, 1, "", "", "", "", "viết tắt ngủ/wc"),
    ("2pn 2wc", "số phòng", "", "", "", "", 2, 2, "", "", "", "", "viết tắt pn/wc"),
    ("2 wc", "số phòng", "", "", "", "", "", 2, "", "", "", "", "chỉ số WC"),
    ("studio", "số phòng", "", "", "", "", "", "", "", "", "", "", "loại hình, không có cột"),
    ("studio wifi", "số phòng", "", "", "", "", "", "", "has_wifi", "", "", "", "loại hình + tiện ích"),
    ("nhà nguyên căn", "số phòng", "", "", "", "", "", "", "", "", "", "", "loại hình"),
    ("khép kín", "số phòng", "", "", "", "", "", "", "", "", "", "", "không có cột"),

    # ── Kết hợp ngắn (10) ──
    ("cầu giấy 3 triệu", "kết hợp", "", 3_000_000, "", "", "", "", "", "Phường Cầu Giấy", "", "", "phường + giá"),
    ("khương đình 2 triệu", "kết hợp", "", 2_000_000, "", "", "", "", "", "Phường Khương Đình", "", "", "phường + giá"),
    ("bạch mai 25m2", "kết hợp", "", "", 25, "", "", "", "", "Phường Bạch Mai", "", "", "phường + diện tích"),
    ("wifi 2-3 triệu", "kết hợp", 2_000_000, 3_000_000, "", "", "", "", "has_wifi", "", "", "", "tiện ích + khoảng giá"),
    ("ban công dưới 5 triệu", "kết hợp", "", 5_000_000, "", "", "", "", "has_balcony", "", "", "", "tiện ích + giá"),
    ("full nội thất 3tr5", "kết hợp", "", 3_500_000, "", "", "", "", "furnished", "", "", "", "tiện ích + giá"),
    ("hà đông 25m2 3 triệu", "kết hợp", "", 3_000_000, 25, "", "", "", "", "Phường Hà Đông", "", "", "phường + diện tích + giá"),
    ("láng 30m2 wifi", "kết hợp", "", "", 30, "", "", "", "has_wifi", "Phường Láng", "", "", "3 điều kiện"),
    ("gác xép", "kết hợp", "", "", "", "", "", "", "", "", "", "", "KHÔNG có cột -> unmatched"),
    ("chung chủ 2tr", "kết hợp", "", 2_000_000, "", "", "", "", "", "", "", "", "chung chủ -> unmatched"),

    # ── Ngữ nghĩa thuần (5) — không lọc cứng, chỉ xếp hạng vector ──
    ("yên tĩnh", "ngữ nghĩa", "", "", "", "", "", "", "", "", "", "", "không có cột -> xếp hạng ngữ nghĩa"),
    ("sạch sẽ", "ngữ nghĩa", "", "", "", "", "", "", "", "", "", "", "không có cột"),
    ("mới xây", "ngữ nghĩa", "", "", "", "", "", "", "", "", "", "", "không có cột"),
    ("an ninh tốt", "ngữ nghĩa", "", "", "", "", "", "", "", "", "", "", "không có cột"),
    ("gần trường", "ngữ nghĩa", "", "", "", "", "", "", "", "", "", "", "không có cột"),
]

ROOM_HEADER = [
    "id", "query", "query_no_diacritics", "category",
    "expect_price_min", "expect_price_max",
    "expect_area_min", "expect_area_max",
    "expect_bedrooms", "expect_bathrooms",
    "expect_amenities",
    "expect_ward", "expect_district",
    "expect_hint_ward", "note",
]

# ─────────────────────────────────────────────────────────────────────────────
# 2. TÌM BẠN Ở GHÉP — 100 câu ngắn
# ─────────────────────────────────────────────────────────────────────────────

# (query, category, gender, accepts_gender, budget_min, budget_max,
#  age_min, age_max, ward, district, lifestyle, note)
ROOMMATE_ROWS: list[tuple] = [
    # ── Giới tính (20) ──
    ("nữ", "giới tính", "female", "female", "", "", "", "", "", "", "", "chỉ một từ"),
    ("bạn nữ", "giới tính", "female", "female", "", "", "", "", "", "", "", "bạn + nữ"),
    ("bạn nam", "giới tính", "male", "male", "", "", "", "", "", "", "", "bạn + nam"),
    ("nam giới", "giới tính", "male", "male", "", "", "", "", "", "", "", "nam giới"),
    ("nữ giới", "giới tính", "female", "female", "", "", "", "", "", "", "", "nữ giới"),
    ("con trai", "giới tính", "male", "male", "", "", "", "", "", "", "", "con trai = nam"),
    ("con gái", "giới tính", "female", "female", "", "", "", "", "", "", "", "con gái = nữ"),
    ("chị em", "giới tính", "female", "female", "", "", "", "", "", "", "", "chị em = nữ"),
    ("tìm nữ", "giới tính", "female", "female", "", "", "", "", "", "", "", "tìm + nữ"),
    ("tìm nam", "giới tính", "male", "male", "", "", "", "", "", "", "", "tìm + nam"),
    ("người nữ", "giới tính", "female", "female", "", "", "", "", "", "", "", "người + nữ"),
    ("người nam", "giới tính", "male", "male", "", "", "", "", "", "", "", "người + nam"),
    ("ở ghép với nữ", "giới tính", "female", "female", "", "", "", "", "", "", "", "ở ghép với nữ"),
    ("ở ghép với nam", "giới tính", "male", "male", "", "", "", "", "", "", "", "ở ghép với nam"),
    ("sinh viên nữ", "giới tính", "female", "female", "", "", "", "", "", "", "sinh viên", "sinh viên + nữ"),
    ("sinh viên nam", "giới tính", "male", "male", "", "", "", "", "", "", "sinh viên", "sinh viên + nam (nam là GIỚI TÍNH)"),
    ("sinh viên năm 3", "giới tính", "", "", "", "", "", "", "", "", "sinh viên", "!năm KHÔNG phải giới tính"),
    ("sinh viên nữ năm 3", "giới tính", "female", "female", "", "", "", "", "", "", "sinh viên", "!nữ + năm cùng lúc"),
    ("nữ ở ghép", "giới tính", "female", "female", "", "", "", "", "", "", "", "nữ đứng đầu"),
    ("nam ở ghép", "giới tính", "male", "male", "", "", "", "", "", "", "", "nam đứng đầu câu"),

    # ── Ngân sách (18) ──
    ("dưới 3 triệu", "ngân sách", "", "", "", 3_000_000, "", "", "", "", "", "trần ngân sách"),
    ("trên 2 triệu", "ngân sách", "", "", 2_000_000, "", "", "", "", "", "", "sàn ngân sách"),
    ("2-3 triệu", "ngân sách", "", "", 2_000_000, 3_000_000, "", "", "", "", "", "khoảng ngân sách"),
    ("2tr5", "ngân sách", "", "", "", 2_500_000, "", "", "", "", "", "viết tắt"),
    ("3tr5", "ngân sách", "", "", "", 3_500_000, "", "", "", "", "", "viết tắt"),
    ("1tr2", "ngân sách", "", "", "", 1_200_000, "", "", "", "", "", "viết tắt"),
    ("2000000", "ngân sách", "", "", "", 2_000_000, "", "", "", "", "", "chỉ gõ số"),
    ("1.500.000", "ngân sách", "", "", "", 1_500_000, "", "", "", "", "", "dấu phân cách nghìn"),
    ("800k", "ngân sách", "", "", "", 800_000, "", "", "", "", "", "đơn vị k"),
    ("tối đa 4 triệu", "ngân sách", "", "", "", 4_000_000, "", "", "", "", "", "tối đa"),
    ("tối thiểu 1tr5", "ngân sách", "", "", 1_500_000, "", "", "", "", "", "", "tối thiểu"),
    ("từ 2 đến 3 triệu", "ngân sách", "", "", 2_000_000, 3_000_000, "", "", "", "", "", "từ ... đến"),
    ("khoảng 3 triệu", "ngân sách", "", "", "", 3_000_000, "", "", "", "", "", "khoảng"),
    ("5 triệu", "ngân sách", "", "", "", 5_000_000, "", "", "", "", "", "giá trần trụi"),
    ("2,5 triệu", "ngân sách", "", "", "", 2_500_000, "", "", "", "", "", "phẩy thập phân"),
    ("4 triệu 5", "ngân sách", "", "", "", 4_500_000, "", "", "", "", "", "4 triệu 5"),
    ("không quá 3 triệu", "ngân sách", "", "", "", 3_000_000, "", "", "", "", "", "không quá"),
    ("6tr", "ngân sách", "", "", "", 6_000_000, "", "", "", "", "", "viết tắt"),

    # ── Khu vực (18) ──
    ("khương đình", "khu vực", "", "", "", "", "", "", "Phường Khương Đình", "", "", "chỉ tên phường"),
    ("bạch mai", "khu vực", "", "", "", "", "", "", "Phường Bạch Mai", "", "", "chỉ tên phường"),
    ("cầu giấy", "khu vực", "", "", "", "", "", "", "Phường Cầu Giấy", "", "", "trùng tên quận -> phường"),
    ("láng", "khu vực", "", "", "", "", "", "", "Phường Láng", "", "", "tên phường ngắn"),
    ("nghĩa đô", "khu vực", "", "", "", "", "", "", "Phường Nghĩa Đô", "", "", "tên phường"),
    ("tây hồ", "khu vực", "", "", "", "", "", "", "Phường Tây Hồ", "", "", "tên phường"),
    ("thanh xuân", "khu vực", "", "", "", "", "", "", "Phường Thanh Xuân", "", "", "trùng tên quận"),
    ("hà đông", "khu vực", "", "", "", "", "", "", "Phường Hà Đông", "", "", "tên phường"),
    ("hoàng mai", "khu vực", "", "", "", "", "", "", "Phường Hoàng Mai", "", "", "tên phường"),
    ("long biên", "khu vực", "", "", "", "", "", "", "Phường Long Biên", "", "", "tên phường"),
    ("vĩnh tuy", "khu vực", "", "", "", "", "", "", "Phường Vĩnh Tuy", "", "", "tên phường"),
    ("ba đình", "khu vực", "", "", "", "", "", "", "Phường Ba Đình", "", "", "tên phường"),
    ("quận cầu giấy", "khu vực", "", "", "", "", "", "", "", "Cầu Giấy", "", "cả quận"),
    ("quận đống đa", "khu vực", "", "", "", "", "", "", "", "Đống Đa", "", "cả quận"),
    ("quận thanh xuân", "khu vực", "", "", "", "", "", "", "", "Thanh Xuân", "", "cả quận"),
    ("quận hà đông", "khu vực", "", "", "", "", "", "", "", "Hà Đông", "", "cả quận"),
    ("quận hoàng mai", "khu vực", "", "", "", "", "", "", "", "Hoàng Mai", "", "cả quận"),
    ("quận nam từ liêm", "khu vực", "", "", "", "", "", "", "", "Nam Từ Liêm", "", "'Nam' trong địa danh KHÔNG phải giới tính"),

    # ── Tuổi (12) ──
    ("20-25 tuổi", "tuổi", "", "", "", "", 20, 25, "", "", "", "khoảng tuổi"),
    ("dưới 25 tuổi", "tuổi", "", "", "", "", "", 25, "", "", "", "trần tuổi"),
    ("trên 20 tuổi", "tuổi", "", "", "", "", 20, "", "", "", "", "sàn tuổi"),
    ("18-25 tuổi", "tuổi", "", "", "", "", 18, 25, "", "", "", "khoảng tuổi"),
    ("22 tuổi", "tuổi", "", "", "", "", 22, 22, "", "", "", "tuổi chính xác"),
    ("25-30 tuổi", "tuổi", "", "", "", "", 25, 30, "", "", "", "khoảng tuổi"),
    ("tối đa 30 tuổi", "tuổi", "", "", "", "", "", 30, "", "", "", "tối đa"),
    ("tối thiểu 18 tuổi", "tuổi", "", "", "", "", 18, "", "", "", "", "tối thiểu"),
    ("18-22 tuổi", "tuổi", "", "", "", "", 18, 22, "", "", "", "khoảng tuổi"),
    ("trên 25 tuổi", "tuổi", "", "", "", "", 25, "", "", "", "", "trên 25"),
    ("20-28 tuổi", "tuổi", "", "", "", "", 20, 28, "", "", "", "khoảng tuổi"),
    ("30 tuổi", "tuổi", "", "", "", "", 30, 30, "", "", "", "tuổi chính xác"),

    # ── Lối sống (12) ──
    ("sạch sẽ", "lối sống", "", "", "", "", "", "", "", "", "sạch sẽ", "sạch sẽ"),
    ("không hút thuốc", "lối sống", "", "", "", "", "", "", "", "", "không hút thuốc;hút thuốc", "phủ định + khẳng định cùng khớp"),
    ("yên tĩnh", "lối sống", "", "", "", "", "", "", "", "", "yên tĩnh", "yên tĩnh"),
    ("nuôi mèo", "lối sống", "", "", "", "", "", "", "", "", "nuôi thú cưng", "nuôi mèo"),
    ("nuôi chó", "lối sống", "", "", "", "", "", "", "", "", "nuôi thú cưng", "nuôi chó"),
    ("thú cưng", "lối sống", "", "", "", "", "", "", "", "", "nuôi thú cưng", "thú cưng"),
    ("nấu ăn", "lối sống", "", "", "", "", "", "", "", "", "nấu ăn", "nấu ăn"),
    ("sinh viên", "lối sống", "", "", "", "", "", "", "", "", "sinh viên", "sinh viên"),
    ("đi làm", "lối sống", "", "", "", "", "", "", "", "", "người đi làm", "đi làm"),
    ("giờ giấc tự do", "lối sống", "", "", "", "", "", "", "", "", "giờ giấc tự do", "giờ giấc tự do"),
    ("sạch sẽ, yên tĩnh", "lối sống", "", "", "", "", "", "", "", "", "yên tĩnh;sạch sẽ", "2 khái niệm"),
    ("gọn gàng", "lối sống", "", "", "", "", "", "", "", "", "sạch sẽ", "gọn gàng cùng nhóm sạch sẽ"),

    # ── Kết hợp ngắn (20) ──
    ("nữ dưới 3 triệu", "kết hợp", "female", "female", "", 3_000_000, "", "", "", "", "", "giới tính + giá"),
    ("bạn nữ 2-3 triệu", "kết hợp", "female", "female", 2_000_000, 3_000_000, "", "", "", "", "", "giới tính + khoảng giá"),
    ("bạn nam quận cầu giấy", "kết hợp", "male", "male", "", "", "", "", "", "Cầu Giấy", "", "giới tính + quận"),
    ("nữ 20-25 tuổi", "kết hợp", "female", "female", "", "", 20, 25, "", "", "", "giới tính + tuổi"),
    ("bạn nam 22-30 tuổi dưới 4 triệu", "kết hợp", "male", "male", "", 4_000_000, 22, 30, "", "", "", "giới tính + tuổi + giá"),
    ("sinh viên nữ dưới 2 triệu", "kết hợp", "female", "female", "", 2_000_000, "", "", "", "", "sinh viên", "giới tính + sinh viên + giá"),
    ("sinh viên 2tr5", "kết hợp", "", "", "", 2_500_000, "", "", "", "", "sinh viên", "sinh viên + giá"),
    ("bạn nữ khương đình", "kết hợp", "female", "female", "", "", "", "", "Phường Khương Đình", "", "", "giới tính + phường"),
    ("bạn nữ bạch mai yên tĩnh", "kết hợp", "female", "female", "", "", "", "", "Phường Bạch Mai", "", "yên tĩnh", "giới tính + phường + lối sống"),
    ("bạn nam láng 20-30 tuổi", "kết hợp", "male", "male", "", "", 20, 30, "Phường Láng", "", "", "giới tính + phường + tuổi"),
    ("nữ thanh xuân 2tr5", "kết hợp", "female", "female", "", 2_500_000, "", "", "Phường Thanh Xuân", "", "", "giới tính + phường + giá"),
    ("bạn nam hoàng mai 3-5 triệu", "kết hợp", "male", "male", 3_000_000, 5_000_000, "", "", "Phường Hoàng Mai", "", "", "giới tính + phường + khoảng giá"),
    ("nữ tây hồ nấu ăn", "kết hợp", "female", "female", "", "", "", "", "Phường Tây Hồ", "", "nấu ăn", "giới tính + phường + lối sống"),
    ("bạn nam nghĩa đô sạch sẽ", "kết hợp", "male", "male", "", "", "", "", "Phường Nghĩa Đô", "", "sạch sẽ", "giới tính + phường + lối sống"),
    ("nữ khương đình 2 triệu", "kết hợp", "female", "female", "", 2_000_000, "", "", "Phường Khương Đình", "", "", "giới tính + phường + giá"),
    ("bạn nam ba đình yên tĩnh", "kết hợp", "male", "male", "", "", "", "", "Phường Ba Đình", "", "yên tĩnh", "giới tính + phường + lối sống"),
    ("nữ hà đông sinh viên", "kết hợp", "female", "female", "", "", "", "", "Phường Hà Đông", "", "sinh viên", "giới tính + phường + sinh viên"),
    ("bạn nam cầu giấy dưới 3 triệu", "kết hợp", "male", "male", "", 3_000_000, "", "", "Phường Cầu Giấy", "", "", "giới tính + phường + giá"),
    ("sinh viên sạch sẽ 2 triệu", "kết hợp", "", "", "", 2_000_000, "", "", "", "", "sinh viên;sạch sẽ", "lối sống + giá"),
    ("nữ quận đống đa 20-25 tuổi", "kết hợp", "female", "female", "", "", 20, 25, "", "Đống Đa", "", "giới tính + quận + tuổi"),
]

ROOMMATE_HEADER = [
    "id", "query", "query_no_diacritics", "category",
    "expect_gender", "expect_accepts_gender",
    "expect_budget_min", "expect_budget_max",
    "expect_age_min", "expect_age_max",
    "expect_ward", "expect_district",
    "expect_lifestyle", "note",
]


def write_csv(path: Path, header: list[str], rows: list[tuple]) -> None:
    """Ghi CSV. Phần tử thứ 2 của mỗi tuple là câu hỏi; biến thể không dấu
    được sinh tự động ngay sau đó.

    Nếu `note` (phần tử cuối) bắt đầu bằng "!" thì coi câu đó là
    MƠ HỒ KHI BỎ DẤU — để trống cột `query_no_diacritics`.
    Ví dụ "sinh viên năm 3" bỏ dấu thành "sinh vien nam 3" không thể phân biệt
    với "sinh viên nam, 3..." nên chỉ kiểm tra bản có dấu.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    skipped = 0
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f, quoting=csv.QUOTE_MINIMAL)
        writer.writerow(header)
        for i, row in enumerate(rows, start=1):
            query, rest = row[0], list(row[1:])
            note = rest[-1]
            ambiguous = note.startswith("!")
            if ambiguous:
                rest[-1] = note.lstrip("!").strip() + " [chỉ test bản có dấu]"
                skipped += 1
            no_diacritics = "" if ambiguous else strip_diacritics(query)
            writer.writerow([i, query, no_diacritics, *rest])
    cases = len(rows) * 2 - skipped
    print(
        f"Đã ghi {path} ({len(rows)} câu, {skipped} câu mơ hồ bỏ dấu "
        f"-> {cases} ca kiểm tra)"
    )


def main() -> None:
    if len(ROOM_ROWS) != 100:
        raise SystemExit(f"ROOM_ROWS phải có 100 dòng, hiện có {len(ROOM_ROWS)}")
    if len(ROOMMATE_ROWS) != 100:
        raise SystemExit(f"ROOMMATE_ROWS phải có 100 dòng, hiện có {len(ROOMMATE_ROWS)}")

    write_csv(DATA_DIR / "qa_tim_phong_tro.csv", ROOM_HEADER, ROOM_ROWS)
    write_csv(DATA_DIR / "qa_tim_ban_o_ghep.csv", ROOMMATE_HEADER, ROOMMATE_ROWS)


if __name__ == "__main__":
    main()
