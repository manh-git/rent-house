"""
Sinh CSV tin đăng cho thuê trọ tại Hà Nội (dữ liệu MẪU để seed DB).

Vì sao dùng dữ liệu sinh tự động thay vì cào web:
  - Không vi phạm điều khoản sử dụng của các trang rao vặt.
  - Không dùng lại nội dung có bản quyền do người bán viết.
  - Chạy offline, tái lập được (seed cố định), không phụ thuộc site thay đổi.
  - Sinh được nhiều "giọng" tin đăng khác nhau để test tìm kiếm/embedding,
    điều mà dữ liệu thật hiếm khi có đủ.

Đặc điểm dữ liệu sinh:
  - Phủ toàn bộ 126 phường/xã trong bảng Wards (đọc trực tiếp từ DB).
  - 6 "giọng" tin đăng: chính chủ, môi giới, viết tắt, không dấu, viết hoa, emoji.
  - Giá/tiện ích theo mức giá khu vực (trung tâm đắt hơn ngoại thành).
  - Có sẵn từ khoá để test tìm kiếm: "gác xép", "nuôi mèo", "gần Bách Khoa",
    "chung chủ", "giờ giấc tự do", "ban công", "nội thất"...
  - Toạ độ lấy centroid của phường (từ Addresses có sẵn) ± jitter ~400m.

Cách chạy:
    python tools/generate_rental_listings_csv.py                       # 150 tin (mặc định)
    python tools/generate_rental_listings_csv.py --count 500 --seed 2027 \\
        --out data/rental_listings_hanoi_500.csv

Sau đó import:
    cd backend
    npx tsx scripts/import-rental-listings.ts --file ../data/rental_listings_hanoi_500.csv
"""

import argparse
import csv
import random
import unicodedata
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = PROJECT_ROOT / "data" / "rental_listings_hanoi.csv"
ENV_FILE = PROJECT_ROOT / "backend" / ".env"

# Toạ độ dự phòng theo nhóm phường (ward_id) — dùng khi phường chưa có Address.
# (ward_id_start, ward_id_end, lat, lng) theo đúng thứ tự trong bảng Wards.
DISTRICT_FALLBACK_COORDS = [
    (1, 5, 21.0300, 105.8350),      # Ba Đình / Ngọc Hà / Giảng Võ / Hoàn Kiếm / Cửa Nam
    (6, 12, 21.0550, 105.8450),     # Tây Hồ / Long Biên
    (13, 20, 21.0200, 105.8150),    # Cầu Giấy / Đống Đa
    (21, 33, 20.9900, 105.8450),    # Hai Bà Trưng / Hoàng Mai / Thanh Xuân
    (34, 38, 21.2600, 105.8500),    # Sóc Sơn
    (39, 45, 21.1500, 105.8500),    # Đông Anh
    (46, 47, 20.9800, 105.9300),    # Gia Lâm
    (48, 56, 21.0250, 105.7550),    # Từ Liêm
    (57, 61, 20.9400, 105.8500),    # Thanh Trì
    (62, 66, 21.1800, 105.7200),    # Mê Linh
    (67, 70, 20.9600, 105.7700),    # Hà Đông
    (71, 72, 21.1400, 105.5000),    # Sơn Tây
    (73, 81, 21.1800, 105.4000),    # Ba Vì
    (82, 84, 21.1000, 105.5500),    # Phúc Thọ
    (85, 87, 21.0900, 105.6600),    # Đan Phượng
    (88, 91, 21.0300, 105.7000),    # Hoài Đức
    (92, 92, 20.9700, 105.7500),    # Dương Nội
    (93, 96, 20.9900, 105.6300),    # Quốc Oai
    (97, 100, 21.0100, 105.5600),   # Thạch Thất
    (101, 106, 20.8800, 105.6800),  # Chương Mỹ
    (107, 110, 20.8700, 105.7800),  # Thanh Oai
    (111, 114, 20.8500, 105.8700),  # Thường Tín
    (115, 120, 20.7500, 105.9200),  # Phú Xuyên
    (121, 123, 20.7400, 105.7900),  # Ứng Hoà
    (124, 126, 20.6800, 105.7300),  # Mỹ Đức
]

# Mức giá theo khu vực (hệ số nhân vào giá cơ bản)
CENTRAL_WARD_IDS = set(range(1, 34))                                # nội thành
INNER_SUBURB_WARD_IDS = set(range(48, 57)) | {67, 68, 69, 70, 92}   # Từ Liêm, Hà Đông

# (ward_name, lat, lng, [tên đường], [landmark])
WARDS = [
    ("Phường Ba Đình", 21.0345, 105.8142,
     ["Kim Mã", "Linh Lang", "Đội Cấn", "Nguyễn Thái Học"],
     ["Lăng Bác", "chợ Ngọc Hà", "công viên Bách Thảo", "Vincom Metropolis"]),
    ("Phường Ngọc Hà", 21.0402, 105.8231,
     ["Hoàng Hoa Thám", "Ngọc Hà", "Đội Cấn"],
     ["chợ hoa Ngọc Hà", "Hồ Tây", "Lăng Bác"]),
    ("Phường Giảng Võ", 21.0289, 105.8228,
     ["Giảng Võ", "Cát Linh", "La Thành"],
     ["Hồ Giảng Võ", "Vincom Center", "trường ĐH Văn hoá"]),
    ("Phường Hoàn Kiếm", 21.0287, 105.8524,
     ["Hàng Bài", "Bà Triệu", "Lý Thường Kiệt", "Tràng Tiền"],
     ["hồ Hoàn Kiếm", "phố cổ", "Nhà hát Lớn", "chợ Hàng Da"]),
    ("Phường Cửa Nam", 21.0265, 105.8412,
     ["Lê Duẩn", "Nguyễn Thái Học", "Tôn Thất Tùng"],
     ["ga Hà Nội", "hồ Thiền Quang", "chợ Cửa Nam"]),
    ("Phường Tây Hồ", 21.0681, 105.8221,
     ["Xuân Diệu", "Đặng Thai Mai", "Thuỵ Khuê", "Nguyễn Đình Thi"],
     ["Hồ Tây", "phố đi bộ Trịnh Công Sơn", "chợ Bưởi"]),
    ("Phường Bồ Đề", 21.0508, 105.8712,
     ["Ngọc Lâm", "Bồ Đề", "Nguyễn Văn Cừ"],
     ["chợ Bồ Đề", "cầu Long Biên", "bệnh viện Đa khoa Đức Giang"]),
    ("Phường Long Biên", 21.0409, 105.8931,
     ["Nguyễn Văn Cừ", "Ngô Gia Tự", "Thạch Bàn"],
     ["AEON Mall Long Biên", "chợ Long Biên", "công viên Long Biên"]),
    ("Phường Nghĩa Đô", 21.0402, 105.7999,
     ["Hoàng Quốc Việt", "Nguyễn Văn Huyên", "Trần Cung"],
     ["Học viện Quốc phòng", "chợ Nghĩa Tân", "công viên Nghĩa Đô"]),
    ("Phường Cầu Giấy", 21.0313, 105.7982,
     ["Xuân Thuỷ", " Trần Duy Hưng", "Nguyễn Phong Sắc", "Dịch Vọng Hậu"],
     ["ĐH Quốc gia Hà Nội", "chợ Cầu Giấy", "Vincom Trần Duy Hưng", "bến xe Mỹ Đình"]),
    ("Phường Yên Hoà", 21.0223, 105.7921,
     ["Trần Duy Hưng", "Hoàng Đạo Thuý", "Nguyễn Chánh"],
     ["Keangnam Landmark 72", "chợ Yên Hoà", "công viên Yên Hoà"]),
    ("Phường Ô Chợ Dừa", 21.0208, 105.8264,
     ["Ô Chợ Dừa", "Đê La Thành", "Xã Đàn"],
     ["chợ Ô Chợ Dừa", "công viên Thống Nhất", "ga Cát Linh"]),
    ("Phường Láng", 21.0154, 105.8019,
     ["Láng Hạ", "Nguyễn Chí Thanh", "Huỳnh Thúc Kháng"],
     ["chợ Láng Hạ", "Vincom Nguyễn Chí Thanh", "ĐH Giao thông"]),
    ("Phường Văn Miếu - Quốc Tử Giám", 21.0271, 105.8355,
     ["Tôn Đức Thắng", "Nguyễn Thái Học", "Văn Miếu"],
     ["Văn Miếu", "hồ Văn Chương", "trường ĐH Khoa học Xã hội"]),
    ("Phường Kim Liên", 21.0089, 105.8314,
     ["Kim Liên", "Phạm Ngọc Thạch", "Chùa Bộc"],
     ["chợ Kim Liên", "bệnh viện Bạch Mai", "ĐH Y Hà Nội"]),
    ("Phường Đống Đa", 21.0128, 105.8257,
     ["Tây Sơn", "Nguyễn Lương Bằng", "Chùa Bộc"],
     ["gò Đống Đa", "chợ Thái Hà", "Vincom Phạm Ngọc Thạch"]),
    ("Phường Hai Bà Trưng", 21.0027, 105.8571,
     ["Bạch Mai", "Đại La", "Phố Huế"],
     ["chợ Mơ", "bệnh viện Bạch Mai", "công viên Thống Nhất"]),
    ("Phường Vĩnh Tuy", 20.9981, 105.8632,
     ["Minh Khai", "Vĩnh Tuy", "Kim Ngưu"],
     ["chợ Vĩnh Tuy", "cầu Vĩnh Tuy", "Times City"]),
    ("Phường Bạch Mai", 21.0015, 105.8481,
     ["Bạch Mai", "Thanh Nhàn", "Đại La"],
     ["bệnh viện Bạch Mai", "chợ Thanh Nhàn", "ĐH Bách Khoa"]),
    ("Phường Định Công", 20.9811, 105.8341,
     ["Định Công", "Trần Điền", "Nguyễn Trãi"],
     ["chợ Định Công", "hồ Định Công", "bến xe Giáp Bát"]),
    ("Phường Tương Mai", 20.9952, 105.8421,
     ["Tương Mai", "Kim Đồng", "Trương Định"],
     ["chợ Tương Mai", "công viên Yên Sở", "hồ Linh Đàm"]),
    ("Phường Lĩnh Nam", 20.9755, 105.8721,
     ["Lĩnh Nam", "Vĩnh Hưng", "Thanh Trì"],
     ["chợ Lĩnh Nam", "đê sông Hồng", "công viên Yên Sở"]),
    ("Phường Hoàng Mai", 20.9897, 105.8583,
     ["Giải Phóng", "Kim Giang", "Nguyễn Xiển"],
     ["bến xe Giáp Bát", "chợ Hoàng Mai", "hồ Đền Lừ"]),
    ("Phường Hoàng Liệt", 20.9651, 105.8311,
     ["Nguyễn Xiển", "Hoàng Liệt", "Linh Đàm"],
     ["hồ Linh Đàm", "chợ Hoàng Liệt", "bến xe Nước Ngầm"]),
    ("Phường Phương Liệt", 20.9941, 105.8351,
     ["Trường Chinh", "Phương Liệt", "Giải Phóng"],
     ["chợ Phương Liệt", "ĐH Bách Khoa", "công viên Thống Nhất"]),
    ("Phường Khương Đình", 20.9911, 105.8121,
     ["Khương Đình", "Nguyễn Trãi", "Vũ Tông Phan"],
     ["chợ Khương Đình", "hồ Linh Đàm", "Royal City"]),
    ("Phường Thanh Xuân", 20.9949, 105.8041,
     ["Nguyễn Trãi", "Lê Văn Thiêm", "Hoàng Đạo Thuý"],
     ["chợ Nhân Chính", "ĐH Khoa học Tự nhiên", "Vincom Royal City"]),
    ("Phường Từ Liêm", 21.0451, 105.7641,
     ["Phạm Văn Đồng", "Đỗ Đức Dục", "Trần Hữu Dực"],
     ["bến xe Mỹ Đình", "chợ Từ Liêm", "công viên Hoà Bình"]),
    ("Phường Đông Ngạc", 21.0811, 105.7861,
     ["Đông Ngạc", "Tân Xuân", "Phạm Văn Đồng"],
     ["chợ Đông Ngạc", "sông Hồng", "ĐH Tài nguyên Môi trường"]),
    ("Phường Xuân Đỉnh", 21.0611, 105.7921,
     ["Xuân Đỉnh", "Võ Chí Công", "Nguyễn Hoàng Tôn"],
     ["chợ Xuân Đỉnh", "Hồ Tây", "công viên Ngoại giao đoàn"]),
    ("Phường Phú Diễn", 21.0441, 105.7721,
     ["Phú Diễn", "Cầu Diễn", "Hồ Tùng Mậu"],
     ["chợ Cầu Diễn", "bến xe Mỹ Đình", "ĐH Công nghiệp"]),
    ("Phường Xuân Phương", 21.0341, 105.7431,
     ["Trịnh Văn Bô", "Nguyễn Cơ Thạch", "Hàm Nghi"],
     ["chợ Xuân Phương", "bến xe Mỹ Đình", "Vincom Xuân Phương"]),
    ("Phường Tây Mỗ", 21.0111, 105.7411,
     ["Tây Mỗ", "Đại Lộ Thăng Long", "Nguyễn Trãi"],
     ["chợ Tây Mỗ", "ĐH FPT", "Vincom Mega Mall Smart City"]),
    ("Phường Đại Mỗ", 20.9991, 105.7411,
     ["Đại Mỗ", "Lê Trọng Tấn", "Vạn Phúc"],
     ["chợ Đại Mỗ", "bến xe Mỹ Đình", "công viên Thiên văn học"]),
    ("Phường Thanh Liệt", 20.9611, 105.8011,
     ["Thanh Liệt", "Nguyễn Xiển", "Linh Đàm"],
     ["chợ Thanh Liệt", "hồ Linh Đàm", "bến xe Nước Ngầm"]),
    ("Phường Hà Đông", 20.9711, 105.7781,
     ["Quang Trung", "Trần Phú", "Bà Triệu"],
     ["chợ Hà Đông", "AEON Mall Hà Đông", "bến xe Hà Đông"]),
    ("Phường Yên Nghĩa", 20.9511, 105.7411,
     ["Quốc lộ 6", "Yên Nghĩa", "Lê Trọng Tấn"],
     ["bến xe Yên Nghĩa", "chợ Yên Nghĩa", "công viên Hà Đông"]),
    ("Phường Dương Nội", 20.9891, 105.7511,
     ["Lê Trọng Tấn", "Dương Nội", "Tố Hữu"],
     ["hồ Thiên Văn", "chợ Dương Nội", "công viên Dương Nội"]),
    ("Phường Kiến Hưng", 20.9611, 105.7711,
     ["Kiến Hưng", "Phúc Lợi", "Quang Trung"],
     ["chợ Kiến Hưng", "hồ Hà Đông", "bệnh viện Hà Đông"]),
]

ROOM_TYPES = [
    # (tên, diện tích min, max, phòng ngủ, phòng tắm, giá cơ bản triệu)
    ("Phòng trọ khép kín", 16, 26, 1, 1, 3.2),
    ("Phòng trọ gác xép", 18, 28, 1, 1, 3.4),
    ("Căn hộ mini", 26, 40, 1, 1, 4.8),
    ("Phòng trọ mới xây", 20, 32, 1, 1, 3.6),
    ("Nhà trọ nguyên căn", 45, 70, 2, 2, 8.5),
    ("Phòng trọ ở ghép", 14, 22, 1, 1, 1.8),
    ("Studio mini", 24, 35, 1, 1, 4.2),
    ("Phòng trọ sinh viên", 15, 24, 1, 1, 2.2),
    ("Phòng trọ có ban công", 20, 30, 1, 1, 3.8),
    ("Phòng trọ cho gia đình", 35, 55, 2, 1, 5.5),
    ("Phòng trọ không chung chủ", 18, 28, 1, 1, 3.5),
]

FURNITURE_LINES = [
    "Nội thất cơ bản đầy đủ: giường, nệm, tủ quần áo, bàn học và điều hoà.",
    "Phòng đã trang bị sẵn giường đôi, tủ quần áo, kệ bếp, nóng lạnh và điều hoà.",
    "Nội thất mới 100%: giường, tủ, bàn làm việc, máy lạnh, tủ lạnh mini và kệ bếp.",
    "Phòng trống sạch sẽ, nền gạch sáng, đã có giường, tủ, quạt trần và chỗ phơi đồ riêng.",
    "Nhà vừa sửa lại toàn bộ, sàn gỗ, giường, tủ âm tường, điều hoà và nóng lạnh mới.",
]

AMENITY_LINES = [
    "Khu vực an ninh, cổng khoá vân tay, có camera giám sát 24/7.",
    "Ngõ rộng xe máy ra vào thoải mái, có chỗ để xe tầng 1 miễn phí.",
    "Toà nhà có thang máy, camera hành lang và giờ giấc tự do, không chung chủ.",
    "Điện nước giá nhà nước, có đồng hồ riêng, wifi cáp quang tốc độ cao.",
    "Có ban công thoáng, chỗ phơi đồ có mái che, không gian yên tĩnh.",
    "Gần chợ, siêu thị, quán ăn và trạm xe buýt, thuận tiện đi làm và đi học.",
    "Có máy giặt dùng chung, tủ lạnh chung và khu bếp nấu ăn sạch sẽ.",
    "Phòng cách âm tốt, ánh sáng tự nhiên, phù hợp nghỉ ngơi sau giờ làm.",
]

COST_LINES = [
    "Giá thuê đã bao gồm phí dịch vụ và wifi, chỉ cần trả thêm tiền điện theo số.",
    "Tiền điện 3.800đ/kWh, nước 25.000đ/m³, phí dịch vụ 100.000đ/tháng.",
    "Miễn phí gửi xe, wifi và rác; điện nước tính theo công tơ riêng.",
    "Đóng 1 tháng tiền nhà, cọc 1 tháng, hợp đồng tối thiểu 6 tháng.",
    "Đóng 3 tháng được giảm 5% tiền thuê, hợp đồng dài hạn có thể thương lượng.",
]

RULE_LINES = [
    "Không nuôi thú cưng, không hút thuốc trong phòng, giữ vệ sinh chung.",
    "Ưu tiên khách thuê là sinh viên hoặc nhân viên văn phòng, đi làm/đi học ổn định.",
    "Không tiếp khách ồn ào sau 23h, không kinh doanh trong phòng.",
    "Yêu cầu khách thuê có giấy tờ tuỳ thân và người bảo lãnh nếu là sinh viên.",
    "Chỉ cho thuê tối đa 2 người/phòng, giữ gìn tài sản chung của nhà.",
]

CLOSING_LINES = [
    "Phòng sẵn trống, xem nhà bất cứ lúc nào trong giờ hành chính, liên hệ qua tin nhắn để được tư vấn.",
    "Nhà đang trống, ưu tiên khách xem sớm, có thể vào ở ngay trong tuần.",
    "Hình ảnh thật do chủ nhà cung cấp, khách đến xem trực tiếp để kiểm tra hiện trạng.",
    "Số lượng phòng có hạn, khách quan tâm vui lòng nhắn tin để đặt lịch xem phòng.",
]

PET_LINES = [
    "Cho phép nuôi mèo, chỉ cần giữ vệ sinh và không để ảnh hưởng hàng xóm.",
    "Chủ nhà thoải mái với thú cưng nhỏ (mèo, hamster).",
    "",
    "",
    "",
]

AGENT_OPENERS = [
    "Bên em còn trống vài phòng tại khu vực này, hỗ trợ xem phòng ngoài giờ hành chính.",
    "Công ty chúng tôi quản lý toà nhà, cam kết hình ảnh đúng thực tế, hợp đồng rõ ràng.",
    "Cần cho thuê gấp trong tháng, giá đã giảm so với niêm yết.",
    "Hỗ trợ khách thuê làm hợp đồng, giấy tờ tạm trú và đăng ký tạm vắng đầy đủ.",
]

OWNER_OPENERS = [
    "Chính chủ cho thuê, không qua môi giới, khách xem phòng trực tiếp gặp chủ nhà.",
    "Nhà của gia đình, tự quản lý nên giá và điều kiện đều linh hoạt.",
    "Chủ nhà ở tầng 1, hỗ trợ khách trong quá trình ở, sửa chữa nhanh.",
    "Cho thuê dài hạn, ưu tiên khách ở ổn định từ 1 năm trở lên.",
]

# ── Tiêu đề theo "giọng" tin đăng ──
TITLE_FORMAL = [
    "Cho thuê {type} {area}m² tại {ward_short}, gần {landmark}, giá {price}tr",
    "{type} {area}m² khép kín gần {landmark} - {ward_short}, có điều hoà",
    "Cho thuê {type} gần {landmark}, {ward_short} - full nội thất, {price} triệu",
    "{type} mới xây {area}m² ngõ {street}, gần {landmark}, ở ngay",
    "Phòng cho thuê {ward_short} - {type} {area}m², gần {landmark}, an ninh tốt",
    "Chính chủ cho thuê {type} {area}m² tại {street}, {ward_short}",
    "{type} giá rẻ {price}tr/tháng gần {landmark}, {ward_short}, sẵn nội thất",
    "Cho thuê {type} {area}m² {street} - {ward_short}, {price} triệu/tháng",
]

TITLE_AGENT = [
    "[Còn phòng] {type} {area}m² {ward_short}, gần {landmark}, chỉ {price}tr",
    "HOT: {type} {area}m² gần {landmark} - {price}tr/tháng, xem ngay",
    "{type} {ward_short} {area}m² còn 1 phòng duy nhất, giá {price}tr",
    "Cho thuê nhanh {type} {area}m² {street}, {price}tr, hỗ trợ xem 24/7",
]

TITLE_ABBREV = [
    "P trọ {area}m2 full NT gần {landmark}, {price}tr",
    "Cho thuê P {area}m2 khép kín {ward_short}, {price}tr5 có ĐH",
    "P trọ mới {area}m2, {price}tr, sẵn giường tủ, gần {landmark}",
    "{type_abbr} {area}m2 {ward_short} {price}tr, ở ngay",
]

TITLE_UPPER = [
    "CHO THUÊ {type_upper} {area}M² GẦN {landmark_upper}, GIÁ {price}TR",
    "PHÒNG TRỌ {area}M2 {ward_upper} - FULL NỘI THẤT - {price} TRIỆU",
    "CẦN CHO THUÊ GẤP {type_upper} {area}M², {price}TR/THÁNG",
]

TITLE_EMOJI = [
    "🏠 {type} {area}m² gần {landmark} - {price}tr/tháng ✨",
    "🌿 Phòng xinh {ward_short} {area}m², có ban công, {price}tr 🌞",
    "🔑 {type} {area}m² {street} - {price}tr, ở ngay 🏡",
]

# Tỉ lệ từng giọng (tổng = 1.0)
VOICES = [
    ("owner", 0.34),
    ("agent", 0.22),
    ("abbrev", 0.16),
    ("no_diacritic", 0.12),
    ("upper", 0.09),
    ("emoji", 0.07),
]

# Đường + địa danh theo phường, tái sử dụng từ bảng WARDS ở trên
STREETS_BY_WARD = {w[0]: w[3] for w in WARDS}
LANDMARKS_BY_WARD = {w[0]: w[4] for w in WARDS}

GENERIC_STREETS = ["Nguyễn Trãi", "Lê Lợi", "Trần Phú", "Hai Bà Trưng", "Quang Trung", "Lý Thường Kiệt"]
GENERIC_LANDMARKS = ["chợ", "trường tiểu học", "trạm xe buýt", "siêu thị", "công viên", "bệnh viện huyện"]


def strip_diacritics(text: str) -> str:
    text = text.replace("đ", "d").replace("Đ", "D")
    nfd = unicodedata.normalize("NFD", text)
    return "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")


def ward_short(ward_name: str) -> str:
    return ward_name.replace("Phường ", "").replace("Xã ", "")


def price_factor(ward_id: int) -> float:
    if ward_id in CENTRAL_WARD_IDS:
        return 1.0
    if ward_id in INNER_SUBURB_WARD_IDS:
        return 0.82
    return 0.62


def ward_weight(ward_id: int) -> int:
    """Nội thành tập trung nhiều tin cho thuê hơn ngoại thành (giống thực tế)."""
    if ward_id in CENTRAL_WARD_IDS:
        return 4
    if ward_id in INNER_SUBURB_WARD_IDS:
        return 2
    return 1


def pick_voice(rng) -> str:
    r = rng.random()
    acc = 0.0
    for voice, weight in VOICES:
        acc += weight
        if r <= acc:
            return voice
    return "owner"


def fallback_coords(ward_id: int):
    for start, end, lat, lng in DISTRICT_FALLBACK_COORDS:
        if start <= ward_id <= end:
            return lat, lng
    return 21.0278, 105.8342


def read_db_url():
    """Đọc DATABASE_URL từ backend/.env (không cần python-dotenv)."""
    if not ENV_FILE.exists():
        return None
    for line in ENV_FILE.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if line.startswith("DATABASE_URL="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    return None


def load_wards():
    """Trả về [{ward_id, ward_name, lat, lng, has_real_coords}] đọc từ DB."""
    db_url = read_db_url()
    if not db_url:
        raise SystemExit(
            "Không đọc được DATABASE_URL trong backend/.env.\n"
            "Generator cần DB để lấy danh sách phường và toạ độ."
        )

    try:
        import psycopg2
    except ImportError:
        raise SystemExit("Thiếu psycopg2. Cài: pip install psycopg2-binary")

    # psycopg2 không hiểu tham số ?schema=public
    dsn = db_url.split("?")[0]

    query = """
        SELECT w.ward_id,
               w.ward_name,
               AVG(a.lat)::float8 AS lat,
               AVG(a.lng)::float8 AS lng,
               COUNT(a.address_id) AS n_addr
        FROM "Wards" w
        LEFT JOIN "Addresses" a ON a.ward_id = w.ward_id
        GROUP BY w.ward_id, w.ward_name
        ORDER BY w.ward_id
    """

    conn = psycopg2.connect(dsn)
    try:
        with conn.cursor() as cur:
            cur.execute(query)
            rows = cur.fetchall()
    finally:
        conn.close()

    wards = []
    for ward_id, ward_name, lat, lng, n_addr in rows:
        if lat is None or lng is None or n_addr == 0:
            flat, flng = fallback_coords(ward_id)
            wards.append({"ward_id": ward_id, "ward_name": ward_name,
                          "lat": flat, "lng": flng, "has_real_coords": False})
        else:
            wards.append({"ward_id": ward_id, "ward_name": ward_name,
                          "lat": float(lat), "lng": float(lng), "has_real_coords": True})

    return wards


def build_content(rng, voice, rtype, area, bedrooms, bathrooms, price,
                  ward_name, street, landmark, floor, has_balcony=True):
    water = rng.choice(["25.000", "30.000", "20.000"])
    deposit = rng.choice(["1 tháng", "1 tháng", "2 tháng"])
    distance = rng.randint(150, 600)

    if voice == "agent":
        intro = (
            f"{rng.choice(AGENT_OPENERS)} Hiện còn {rtype.lower()} tại {ward_name}, "
            f"mặt ngõ {street}, cách {landmark} khoảng {distance}m."
        )
    elif voice == "abbrev":
        intro = (
            f"{rng.choice(OWNER_OPENERS)} P {rtype.lower()} {area}m2 o {ward_name}, "
            f"duong {street}, gan {landmark} tam {distance}m."
        )
    elif voice == "no_diacritic":
        intro = (
            f"{rng.choice(OWNER_OPENERS)} Cho thue {rtype.lower()} tai {ward_name}, "
            f"duong {street}, cach {landmark} khoang {distance}m."
        )
    elif voice == "upper":
        intro = (
            f"{rng.choice(OWNER_OPENERS)} VỊ TRÍ: {ward_name.upper()}, "
            f"ĐƯỜNG {street.upper()}, CÁCH {landmark.upper()} KHOẢNG {distance}M."
        )
    else:
        intro = (
            f"{rng.choice(OWNER_OPENERS)} Vị trí thuận tiện trên đường {street}, {ward_name}, "
            f"cách {landmark} chỉ khoảng {distance}m nên rất thuận tiện cho việc "
            f"đi học, đi làm và mua sắm hằng ngày."
        )

    balcony_phrase = (
        "phòng khép kín có cửa sổ và ban công thoáng mát, đón ánh sáng tự nhiên vào buổi sáng."
        if has_balcony
        else "phòng khép kín có cửa sổ thoáng, đón ánh sáng tự nhiên vào buổi sáng."
    )

    body = (
        f"Diện tích sử dụng {area}m², bố trí {bedrooms} phòng ngủ, {bathrooms} phòng tắm, tầng {floor}, "
        f"{balcony_phrase} "
        f"{rng.choice(FURNITURE_LINES)} Phòng phù hợp cho 1-2 người ở, có thể dọn vào ở ngay."
    )

    # Không nhắc ban công trong phần tiện ích nếu phòng không có ban công
    amenity_pool = AMENITY_LINES if has_balcony else [
        line for line in AMENITY_LINES if "ban công" not in line
    ]
    amenity = f"{rng.choice(amenity_pool)} {rng.choice(amenity_pool)}"
    pet = rng.choice(PET_LINES)
    if pet:
        amenity = f"{amenity} {pet}"

    cost = (
        f"Giá thuê {price} triệu đồng/tháng. {rng.choice(COST_LINES)} "
        f"Điện tính theo công tơ riêng, nước {water}đ/m³, tiền cọc {deposit} và ký hợp đồng rõ ràng. "
        f"{rng.choice(RULE_LINES)}"
    )

    closing = rng.choice(CLOSING_LINES)
    text = f"{intro}\n\n{body}\n\n{amenity}\n\n{cost}\n\n{closing}"

    if voice == "no_diacritic":
        return strip_diacritics(text)
    return text


def build_title(rng, voice, rtype, area, ward_name, street, landmark, price_million):
    short = ward_short(ward_name)
    values = {
        "type": rtype,
        "type_abbr": "P. " + rtype.replace("Phòng trọ ", ""),
        "type_upper": rtype.upper(),
        "area": area,
        "ward_short": short,
        "ward_upper": short.upper(),
        "landmark": landmark,
        "landmark_upper": landmark.upper(),
        "price": int(round(price_million)),
        "street": street,
    }

    if voice == "agent":
        return rng.choice(TITLE_AGENT).format(**values)
    if voice == "abbrev":
        return rng.choice(TITLE_ABBREV).format(**values)
    if voice == "upper":
        return rng.choice(TITLE_UPPER).format(**values)
    if voice == "emoji":
        return rng.choice(TITLE_EMOJI).format(**values)
    if voice == "no_diacritic":
        return strip_diacritics(rng.choice(TITLE_FORMAL).format(**values))
    return rng.choice(TITLE_FORMAL).format(**values)


def generate(count: int, out_path: Path, seed: int = 2026, wards=None):
    rng = random.Random(seed)
    wards = wards or load_wards()

    # Chọn phường theo trọng số: nội thành nhiều tin hơn ngoại thành
    ward_pool = [w for w in wards for _ in range(ward_weight(w["ward_id"]))]

    rows = []
    used_titles = set()
    owners = ["vuanh0038@gmail.com", "user2"]

    attempts = 0
    max_attempts = count * 12

    while len(rows) < count and attempts < max_attempts:
        attempts += 1

        ward = rng.choice(ward_pool)
        ward_id = ward["ward_id"]
        ward_name = ward["ward_name"]
        voice = pick_voice(rng)

        rtype, min_area, max_area, min_bed, min_bath, base_price = rng.choice(ROOM_TYPES)

        area = rng.randint(min_area, max_area)
        factor = price_factor(ward_id)
        price_million = base_price * factor + (area - min_area) * 0.06 * factor + rng.uniform(-0.4, 0.9)
        price_million = max(1.2, round(price_million, 1))
        price = int(price_million * 1_000_000)

        # 75% tin có niêm yết cao hơn giá thực ~5-12%
        if rng.random() < 0.75:
            original = int(price * rng.uniform(1.05, 1.12) / 10000) * 10000
            discount = price
        else:
            original = price
            discount = price

        bedrooms = min_bed + (1 if area >= 45 and rng.random() < 0.6 else 0)
        bathrooms = min_bath + (1 if area >= 50 and rng.random() < 0.4 else 0)
        floor = rng.randint(1, 6)

        # Tiện ích (tính trước để nội dung mô tả khớp với dữ liệu lọc)
        has_wifi = rng.random() < 0.9
        has_air = rng.random() < 0.75
        has_parking = rng.random() < 0.8
        furnished = rng.random() < 0.7
        has_balcony = rng.random() < 0.55
        safety = rng.randint(3, 5)

        # Loại phòng "có ban công" thì bắt buộc has_balcony = true cho khớp tiêu đề
        if "ban công" in rtype:
            has_balcony = True

        streets = STREETS_BY_WARD.get(ward_name) or GENERIC_STREETS
        landmarks = LANDMARKS_BY_WARD.get(ward_name) or GENERIC_LANDMARKS
        street = rng.choice(streets).strip()
        landmark = rng.choice(landmarks)

        jitter = 0.004 if ward["has_real_coords"] else 0.02
        lat = round(ward["lat"] + rng.uniform(-jitter, jitter), 6)
        lng = round(ward["lng"] + rng.uniform(-jitter, jitter), 6)

        detail = f"Số {rng.randint(1, 180)} {street}, {ward_name}, Hà Nội"

        title = build_title(rng, voice, rtype, area, ward_name, street, landmark, price_million)
        if title in used_titles:
            continue
        used_titles.add(title)

        content = build_content(rng, voice, rtype, area, bedrooms, bathrooms,
                                round(price_million, 1), ward_name, street, landmark, floor,
                                has_balcony=has_balcony)

        n_img = rng.randint(2, 5)
        images = ";".join(
            f"https://picsum.photos/seed/hn{seed}_{len(rows) + 1}_{k}/1200/800"
            for k in range(n_img)
        )

        rows.append({
            "id": len(rows) + 1,
            "title": title,
            "content": content,
            "post_type": "rent",
            "ward_name": ward_name,
            "address_detail": detail,
            "lat": lat,
            "lng": lng,
            "original_price": original,
            "discount_price": discount,
            "area_size": area,
            "bedrooms": bedrooms,
            "bathrooms": bathrooms,
            "floors": floor,
            "has_wifi": str(has_wifi).lower(),
            "has_air_con": str(has_air).lower(),
            "has_parking": str(has_parking).lower(),
            "furnished": str(furnished).lower(),
            "has_balcony": str(has_balcony).lower(),
            "neighborhood_safety_score": safety,
            "owner_email": rng.choice(owners),
            "image_urls": images,
            "is_rented": "false",
        })

    if not rows:
        raise SystemExit("Không sinh được tin nào — kiểm tra lại dữ liệu đầu vào.")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = list(rows[0].keys())
    # utf-8-sig để Excel hiển thị đúng tiếng Việt
    with out_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    lengths = [len(r["content"]) for r in rows]
    prices = [r["discount_price"] for r in rows]
    wards_used = len({r["ward_name"] for r in rows})

    print(f"Đã tạo {len(rows)} tin đăng: {out_path}")
    print(f"  Phường dùng: {wards_used}/{len(wards)}")
    print(f"  Mô tả: ngắn nhất {min(lengths)}, trung bình {sum(lengths)//len(lengths)}, dài nhất {max(lengths)} ký tự")
    print(f"  Giá: thấp nhất {min(prices)//1000}k, cao nhất {max(prices)//1_000_000}tr")
    return rows


def main():
    parser = argparse.ArgumentParser(description="Sinh CSV tin đăng cho thuê trọ Hà Nội")
    parser.add_argument("--count", type=int, default=150, help="Số tin cần sinh")
    parser.add_argument("--out", type=str, default=str(DEFAULT_OUT))
    parser.add_argument("--seed", type=int, default=2026)
    args = parser.parse_args()

    generate(args.count, Path(args.out), args.seed)


if __name__ == "__main__":
    main()
