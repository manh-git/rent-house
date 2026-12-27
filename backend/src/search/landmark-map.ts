/**
 * Bảng tra ĐỊA DANH -> TOẠ ĐỘ (+ phường tương ứng) và QUẬN -> DANH SÁCH PHƯỜNG.
 *
 * Vì sao cần bảng tra tay thay vì để LLM đoán toạ độ:
 *  - Toạ độ do LLM sinh ra "nghe rất hợp lý" nhưng thường lệch vài km.
 *  - "gần Bách Khoa" không tồn tại trong cột nào của DB; LLM dễ bịa ra
 *    "Phường Bách Khoa" (không có thật) => lọc cứng sẽ ra 0 kết quả.
 *  - Bảng tra nhỏ, viết tay, kiểm chứng được: mỗi toạ độ đã đối chiếu
 *    OpenStreetMap/Nominatim một lần (xem docs/GEO_SEARCH.md).
 *
 * Toạ độ của QUẬN không ghi cứng ở đây: `ward-lookup.ts` tính trung bình
 * tâm các phường của quận (đúng như thiết kế) để dữ liệu tự cập nhật.
 */

/**
 * Tên hiển thị đúng chính tả của quận/huyện (key là dạng đã bỏ dấu).
 * Dùng để đưa vào enum cho LLM và trả về client.
 */
export const DISTRICT_DISPLAY: Array<{ key: string; name: string }> = [
  { key: 'ba dinh', name: 'Ba Đình' },
  { key: 'hoan kiem', name: 'Hoàn Kiếm' },
  { key: 'tay ho', name: 'Tây Hồ' },
  { key: 'long bien', name: 'Long Biên' },
  { key: 'cau giay', name: 'Cầu Giấy' },
  { key: 'dong da', name: 'Đống Đa' },
  { key: 'hai ba trung', name: 'Hai Bà Trưng' },
  { key: 'hoang mai', name: 'Hoàng Mai' },
  { key: 'thanh xuan', name: 'Thanh Xuân' },
  { key: 'soc son', name: 'Sóc Sơn' },
  { key: 'dong anh', name: 'Đông Anh' },
  { key: 'gia lam', name: 'Gia Lâm' },
  { key: 'bac tu liem', name: 'Bắc Từ Liêm' },
  { key: 'nam tu liem', name: 'Nam Từ Liêm' },
  { key: 'thanh tri', name: 'Thanh Trì' },
  { key: 'me linh', name: 'Mê Linh' },
  { key: 'ha dong', name: 'Hà Đông' },
  { key: 'son tay', name: 'Sơn Tây' },
  { key: 'ba vi', name: 'Ba Vì' },
  { key: 'phuc tho', name: 'Phúc Thọ' },
  { key: 'dan phuong', name: 'Đan Phượng' },
  { key: 'hoai duc', name: 'Hoài Đức' },
  { key: 'quoc oai', name: 'Quốc Oai' },
  { key: 'thach that', name: 'Thạch Thất' },
  { key: 'chuong my', name: 'Chương Mỹ' },
  { key: 'thanh oai', name: 'Thanh Oai' },
  { key: 'thuong tin', name: 'Thường Tín' },
  { key: 'phu xuyen', name: 'Phú Xuyên' },
  { key: 'ung hoa', name: 'Ứng Hoà' },
  { key: 'my duc', name: 'Mỹ Đức' },
];

/**
 * Quận/huyện cũ -> các phường/xã tương ứng trong DB (sau sáp nhập 2025).
 * Chỉ dùng cho lọc cứng khi người dùng nói rõ "quận X" / "huyện X".
 */
export const DISTRICT_WARD_IDS: Record<string, number[]> = {
  'ba dinh': [1, 2, 3],
  'hoan kiem': [4, 5],
  'tay ho': [6, 7, 8],
  'long bien': [9, 10, 11, 12],
  'cau giay': [13, 14, 15],
  'dong da': [16, 17, 18, 19, 20],
  'hai ba trung': [21, 22, 23, 24, 26, 31],
  'hoang mai': [25, 26, 27, 28, 29, 30],
  'thanh xuan': [32, 33],
  'soc son': [34, 35, 36, 37, 38],
  'dong anh': [39, 40, 41, 42, 43, 44, 45],
  'gia lam': [46, 47],
  'bac tu liem': [49, 50, 51, 52, 53, 54],
  'nam tu liem': [48, 55, 56],
  'tu liem': [48, 49, 50, 51, 52, 53, 54, 55, 56],
  'thanh tri': [57, 58, 59, 60, 61],
  'me linh': [63, 64, 65, 66],
  'ha dong': [67, 68, 69, 70, 92],
  'son tay': [71, 72],
  'ba vi': [73, 74, 75, 76, 77, 78, 79, 80, 81],
  'phuc tho': [82, 83, 84],
  'dan phuong': [85, 86, 87],
  'hoai duc': [88, 89, 90, 91],
  'quoc oai': [93, 94, 95, 96],
  'thach that': [97, 98, 99, 100],
  'chuong my': [101, 102, 103, 104, 105, 106],
  'thanh oai': [107, 108, 109, 110],
  'thuong tin': [111, 112, 113, 114],
  'phu xuyen': [115, 116, 117, 118, 119, 120],
  'ung hoa': [121, 122, 123],
  'my duc': [124, 125, 126],
};

/** Loại địa danh — dùng để hiển thị và chọn cách nói ("gần" vs "tại"). */
export type LandmarkKind = 'landmark' | 'university' | 'hospital' | 'area' | 'station' | 'market';

export interface LandmarkEntry {
  /** Tên hiển thị đúng chính tả. */
  name: string;
  /** Các cách gọi, đã bỏ dấu + lowercase. */
  keys: string[];
  kind: LandmarkKind;
  lat: number;
  lng: number;
  ward_id: number;
  ward_name: string;
  /** 0..1 — mức độ chắc chắn của ánh xạ phường (toạ độ đã kiểm chứng riêng). */
  confidence: number;
}

/**
 * Địa danh nổi tiếng Hà Nội.
 *
 * Toạ độ: tra Nominatim (OpenStreetMap) ngày 2026-11-21, mỗi điểm một lần,
 * đối chiếu lại với địa chỉ thực tế. Sai số mục tiêu < 200 m.
 */
const LANDMARKS: LandmarkEntry[] = [
  // ── Trường đại học ──
  {
    name: 'Đại học Bách Khoa Hà Nội',
    keys: ['bach khoa', 'dai hoc bach khoa', 'dai hoc bach khoa ha noi', 'hust', 'dhbk', 'bkhn'],
    kind: 'university',
    lat: 21.0055,
    lng: 105.8436,
    ward_id: 23,
    ward_name: 'Phường Bạch Mai',
    confidence: 0.95,
  },
  {
    name: 'Đại học Kinh tế Quốc dân',
    keys: ['kinh te quoc dan', 'dai hoc kinh te quoc dan', 'neu', 'dhktqd'],
    kind: 'university',
    lat: 20.9997,
    lng: 105.8435,
    ward_id: 23,
    ward_name: 'Phường Bạch Mai',
    confidence: 0.95,
  },
  {
    name: 'Đại học Xây dựng Hà Nội',
    keys: ['xay dung', 'dai hoc xay dung', 'nuce'],
    kind: 'university',
    lat: 21.0006,
    lng: 105.8452,
    ward_id: 23,
    ward_name: 'Phường Bạch Mai',
    confidence: 0.9,
  },
  {
    name: 'Đại học Y Hà Nội',
    keys: ['dai hoc y', 'y ha noi', 'dai hoc y ha noi', 'hmu'],
    kind: 'university',
    lat: 21.0022,
    lng: 105.8301,
    ward_id: 19,
    ward_name: 'Phường Kim Liên',
    confidence: 0.9,
  },
  {
    name: 'Đại học Ngoại thương',
    keys: ['ngoai thuong', 'dai hoc ngoai thuong', 'ftu'],
    kind: 'university',
    lat: 21.0225,
    lng: 105.8051,
    ward_id: 17,
    ward_name: 'Phường Láng',
    confidence: 0.9,
  },
  {
    name: 'Đại học Thương mại',
    keys: ['thuong mai', 'dai hoc thuong mai'],
    kind: 'university',
    lat: 21.0365,
    lng: 105.7752,
    ward_id: 48,
    ward_name: 'Phường Từ Liêm',
    confidence: 0.9,
  },
  {
    name: 'Đại học Luật Hà Nội',
    keys: ['dai hoc luat', 'luat ha noi', 'hlu'],
    kind: 'university',
    lat: 21.0379,
    lng: 105.7824,
    ward_id: 14,
    ward_name: 'Phường Cầu Giấy',
    confidence: 0.9,
  },
  {
    name: 'Đại học Sư phạm Hà Nội',
    keys: ['su pham', 'dai hoc su pham', 'hnue'],
    kind: 'university',
    lat: 21.039,
    lng: 105.7843,
    ward_id: 14,
    ward_name: 'Phường Cầu Giấy',
    confidence: 0.9,
  },
  {
    name: 'Đại học Quốc gia Hà Nội',
    keys: ['quoc gia ha noi', 'dai hoc quoc gia', 'dai hoc quoc gia ha noi', 'dhqg', 'vnu'],
    kind: 'university',
    lat: 21.0388,
    lng: 105.7819,
    ward_id: 14,
    ward_name: 'Phường Cầu Giấy',
    confidence: 0.85,
  },
  {
    name: 'Đại học RMIT Hà Nội',
    keys: ['rmit', 'dai hoc rmit', 'rmit ha noi'],
    kind: 'university',
    lat: 21.0291,
    lng: 105.8115,
    ward_id: 3,
    ward_name: 'Phường Giảng Võ',
    confidence: 0.95,
  },
  {
    name: 'Đại học Công nghiệp Hà Nội',
    keys: ['cong nghiep ha noi', 'dai hoc cong nghiep', 'haui'],
    kind: 'university',
    lat: 21.0543,
    lng: 105.735,
    ward_id: 52,
    ward_name: 'Phường Tây Tựu',
    confidence: 0.9,
  },
  {
    name: 'Đại học Phenikaa',
    keys: ['phenikaa', 'dai hoc phenikaa'],
    kind: 'university',
    lat: 20.9612,
    lng: 105.7476,
    ward_id: 92,
    ward_name: 'Phường Dương Nội',
    confidence: 0.9,
  },
  {
    name: 'Đại học Hà Nội',
    keys: ['dai hoc ha noi', 'hanu'],
    kind: 'university',
    lat: 20.9893,
    lng: 105.7953,
    ward_id: 33,
    ward_name: 'Phường Thanh Xuân',
    confidence: 0.9,
  },
  {
    name: 'Học viện Tài chính',
    keys: ['hoc vien tai chinh'],
    kind: 'university',
    lat: 21.0797,
    lng: 105.7796,
    ward_id: 50,
    ward_name: 'Phường Đông Ngạc',
    confidence: 0.9,
  },
  {
    name: 'Học viện Ngân hàng',
    keys: ['hoc vien ngan hang', 'hvnh'],
    kind: 'university',
    lat: 21.0095,
    lng: 105.8291,
    ward_id: 19,
    ward_name: 'Phường Kim Liên',
    confidence: 0.9,
  },
  {
    name: 'Đại học Giao thông Vận tải',
    keys: ['giao thong', 'dai hoc giao thong', 'dai hoc giao thong van tai'],
    kind: 'university',
    lat: 21.0276,
    lng: 105.8027,
    ward_id: 17,
    ward_name: 'Phường Láng',
    confidence: 0.85,
  },
  {
    name: 'Đại học Mỏ - Địa chất',
    keys: ['mo dia chat', 'dai hoc mo dia chat'],
    kind: 'university',
    lat: 21.0725,
    lng: 105.7739,
    ward_id: 50,
    ward_name: 'Phường Đông Ngạc',
    confidence: 0.85,
  },
  {
    name: 'Học viện Chính trị Quốc gia Hồ Chí Minh',
    keys: ['hoc vien chinh tri', 'hoc vien chinh tri quoc gia'],
    kind: 'university',
    lat: 21.0448,
    lng: 105.7884,
    ward_id: 13,
    ward_name: 'Phường Nghĩa Đô',
    confidence: 0.85,
  },

  // ── Bệnh viện ──
  {
    name: 'Bệnh viện Bạch Mai',
    keys: ['benh vien bach mai', 'bv bach mai'],
    kind: 'hospital',
    lat: 21.0018,
    lng: 105.8397,
    ward_id: 19,
    ward_name: 'Phường Kim Liên',
    confidence: 0.9,
  },
  {
    name: 'Bệnh viện Hữu nghị Việt Đức',
    keys: ['viet duc', 'benh vien viet duc', 'bv viet duc'],
    kind: 'hospital',
    lat: 21.0284,
    lng: 105.847,
    ward_id: 4,
    ward_name: 'Phường Hoàn Kiếm',
    confidence: 0.9,
  },
  {
    name: 'Bệnh viện Trung ương Quân đội 108',
    keys: ['benh vien 108', 'bv 108', 'benh vien quoc te 108'],
    kind: 'hospital',
    lat: 21.0165,
    lng: 105.8608,
    ward_id: 5,
    ward_name: 'Phường Cửa Nam',
    confidence: 0.9,
  },
  {
    name: 'Bệnh viện Thanh Nhàn',
    keys: ['benh vien thanh nhan', 'bv thanh nhan'],
    kind: 'hospital',
    lat: 21.0039,
    lng: 105.8593,
    ward_id: 23,
    ward_name: 'Phường Bạch Mai',
    confidence: 0.9,
  },

  // ── Trung tâm / du lịch ──
  {
    name: 'Hồ Gươm',
    keys: ['ho guom', 'bo ho', 'ho hoan kiem', 'ho guom hoan kiem'],
    kind: 'landmark',
    lat: 21.0288,
    lng: 105.8525,
    ward_id: 4,
    ward_name: 'Phường Hoàn Kiếm',
    confidence: 0.95,
  },
  {
    name: 'Phố cổ Hà Nội',
    keys: ['pho co', 'pho co ha noi', 'ta hien', 'hang bac'],
    kind: 'area',
    lat: 21.0332,
    lng: 105.8524,
    ward_id: 4,
    ward_name: 'Phường Hoàn Kiếm',
    confidence: 0.9,
  },
  {
    name: 'Nhà hát Lớn Hà Nội',
    keys: ['nha hat lon', 'nha hat lon ha noi'],
    kind: 'landmark',
    lat: 21.0242,
    lng: 105.8578,
    ward_id: 5,
    ward_name: 'Phường Cửa Nam',
    confidence: 0.9,
  },
  {
    name: 'Chợ Đồng Xuân',
    keys: ['cho dong xuan', 'dong xuan'],
    kind: 'market',
    lat: 21.0383,
    lng: 105.8497,
    ward_id: 4,
    ward_name: 'Phường Hoàn Kiếm',
    confidence: 0.9,
  },
  {
    name: 'Lăng Chủ tịch Hồ Chí Minh',
    keys: ['lang bac', 'quang truong ba dinh', 'lang chu tich ho chi minh'],
    kind: 'landmark',
    lat: 21.0368,
    lng: 105.8347,
    ward_id: 1,
    ward_name: 'Phường Ba Đình',
    confidence: 0.95,
  },
  {
    name: 'Văn Miếu - Quốc Tử Giám',
    keys: ['van mieu', 'quoc tu giam', 'van mieu quoc tu giam'],
    kind: 'landmark',
    lat: 21.0288,
    lng: 105.836,
    ward_id: 18,
    ward_name: 'Phường Văn Miếu - Quốc Tử Giám',
    confidence: 0.95,
  },
  {
    name: 'Chợ Hôm',
    keys: ['cho hom'],
    kind: 'market',
    lat: 21.0172,
    lng: 105.852,
    ward_id: 21,
    ward_name: 'Phường Hai Bà Trưng',
    confidence: 0.85,
  },
  {
    name: 'Chợ Mơ',
    keys: ['cho mo'],
    kind: 'market',
    lat: 20.9969,
    lng: 105.8506,
    ward_id: 23,
    ward_name: 'Phường Bạch Mai',
    confidence: 0.85,
  },
  {
    name: 'Hồ Tây',
    keys: ['ho tay'],
    kind: 'area',
    lat: 21.058,
    lng: 105.814,
    ward_id: 8,
    ward_name: 'Phường Tây Hồ',
    confidence: 0.9,
  },
  {
    name: 'Hồ Trúc Bạch',
    keys: ['ho truc bach', 'truc bach'],
    kind: 'area',
    lat: 21.0463,
    lng: 105.8384,
    ward_id: 1,
    ward_name: 'Phường Ba Đình',
    confidence: 0.9,
  },
  {
    name: 'Công viên Thống Nhất',
    keys: ['cong vien thong nhat'],
    kind: 'landmark',
    lat: 21.0123,
    lng: 105.8438,
    ward_id: 21,
    ward_name: 'Phường Hai Bà Trưng',
    confidence: 0.9,
  },
  {
    name: 'Vincom Center Bà Triệu',
    keys: ['vincom ba trieu', 'vincom center ba trieu'],
    kind: 'landmark',
    lat: 21.0112,
    lng: 105.8495,
    ward_id: 21,
    ward_name: 'Phường Hai Bà Trưng',
    confidence: 0.9,
  },
  {
    name: 'Chợ Long Biên',
    keys: ['cho long bien'],
    kind: 'market',
    lat: 21.0414,
    lng: 105.851,
    ward_id: 1,
    ward_name: 'Phường Ba Đình',
    confidence: 0.85,
  },
  {
    name: 'Sân vận động Hàng Đẫy',
    keys: ['hang day', 'san van dong hang day'],
    kind: 'landmark',
    lat: 21.0299,
    lng: 105.8329,
    ward_id: 16,
    ward_name: 'Phường Ô Chợ Dừa',
    confidence: 0.9,
  },

  // ── Khu đô thị / toà nhà ──
  {
    name: 'Keangnam Landmark 72',
    keys: ['keangnam', 'landmark 72', 'keangnam landmark 72'],
    kind: 'landmark',
    lat: 21.0174,
    lng: 105.7836,
    ward_id: 15,
    ward_name: 'Phường Yên Hoà',
    confidence: 0.95,
  },
  {
    name: 'Sân vận động Quốc gia Mỹ Đình',
    keys: ['my dinh', 'san van dong my dinh', 'khu vuc my dinh'],
    kind: 'area',
    lat: 21.0205,
    lng: 105.7639,
    ward_id: 48,
    ward_name: 'Phường Từ Liêm',
    confidence: 0.85,
  },
  {
    name: 'AEON Mall Hà Đông',
    keys: ['aeon ha dong', 'aeon mall ha dong'],
    kind: 'landmark',
    lat: 20.9895,
    lng: 105.7506,
    ward_id: 92,
    ward_name: 'Phường Dương Nội',
    confidence: 0.9,
  },
  {
    name: 'AEON Mall Long Biên',
    keys: ['aeon long bien', 'aeon mall long bien'],
    kind: 'landmark',
    lat: 21.0271,
    lng: 105.9,
    ward_id: 12,
    ward_name: 'Phường Long Biên',
    confidence: 0.9,
  },
  {
    name: 'Royal City',
    keys: ['royal city', 'vinhomes royal city'],
    kind: 'landmark',
    lat: 21.0006,
    lng: 105.8161,
    ward_id: 33,
    ward_name: 'Phường Thanh Xuân',
    confidence: 0.9,
  },
  {
    name: 'Times City',
    keys: ['times city', 'vinhomes times city'],
    kind: 'landmark',
    lat: 20.9936,
    lng: 105.8717,
    ward_id: 22,
    ward_name: 'Phường Vĩnh Tuy',
    confidence: 0.9,
  },
  {
    name: 'Vinhomes Ocean Park',
    keys: ['vinhomes ocean park', 'ocean park'],
    kind: 'area',
    lat: 20.9943,
    lng: 105.9485,
    ward_id: 46,
    ward_name: 'Xã Gia Lâm',
    confidence: 0.85,
  },
  {
    name: 'Vinhomes Smart City',
    keys: ['vinhomes smart city', 'smart city'],
    kind: 'area',
    lat: 21.0023,
    lng: 105.7378,
    ward_id: 55,
    ward_name: 'Phường Tây Mỗ',
    confidence: 0.9,
  },
  {
    name: 'Hồ Linh Đàm',
    keys: ['ho linh dam', 'linh dam'],
    kind: 'area',
    lat: 20.968,
    lng: 105.8314,
    ward_id: 29,
    ward_name: 'Phường Hoàng Liệt',
    confidence: 0.9,
  },

  // ── Bến xe / sân bay ──
  {
    name: 'Sân bay Quốc tế Nội Bài',
    keys: ['san bay noi bai', 'noi bai', 'san bay ha noi'],
    kind: 'station',
    lat: 21.2189,
    lng: 105.8045,
    ward_id: 38,
    ward_name: 'Xã Nội Bài',
    confidence: 0.95,
  },
  {
    name: 'Bến xe Giáp Bát',
    keys: ['ben xe giap bat', 'giap bat'],
    kind: 'station',
    lat: 20.9806,
    lng: 105.8421,
    ward_id: 28,
    ward_name: 'Phường Hoàng Mai',
    confidence: 0.9,
  },
  {
    name: 'Bến xe Mỹ Đình',
    keys: ['ben xe my dinh'],
    kind: 'station',
    lat: 21.0283,
    lng: 105.7775,
    ward_id: 48,
    ward_name: 'Phường Từ Liêm',
    confidence: 0.9,
  },
  {
    name: 'Bến xe Nước Ngầm',
    keys: ['ben xe nuoc ngam', 'nuoc ngam'],
    kind: 'station',
    lat: 20.9651,
    lng: 105.8432,
    ward_id: 30,
    ward_name: 'Phường Yên Sở',
    confidence: 0.9,
  },
  {
    name: 'Bến xe Gia Lâm (Long Biên)',
    keys: ['ben xe long bien', 'ben xe gia lam'],
    kind: 'station',
    lat: 21.0485,
    lng: 105.879,
    ward_id: 9,
    ward_name: 'Phường Bồ Đề',
    confidence: 0.9,
  },
];

/** Từ để nhận biết người dùng đang nói "gần/khu vực quanh X". */
const PROXIMITY_WORDS = ['gan', 'quanh', 'khu vuc', 'sat', 'canh', 'doi dien', 'truoc', 'cach'];

export interface LandmarkHint {
  /** Cụm từ người dùng gõ, đã chuẩn hoá (bỏ dấu). */
  matched_term: string;
  /** Tên hiển thị đúng chính tả. */
  name: string;
  kind: LandmarkKind;
  lat: number;
  lng: number;
  ward_id: number;
  ward_name: string;
  /** Độ tin cậy 0..1 — chỉ dùng để hiển thị/debug. */
  confidence: number;
}

export interface LandmarkMatchResult {
  /** Danh sách gợi ý (đã loại trùng theo phường). */
  hints: LandmarkHint[];
  /** Câu đã được "che" các địa danh đã khớp — dùng cho bước match phường ở sau. */
  maskedQuery: string;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isWordBounded = (haystack: string, needle: string): boolean => {
  if (!needle) return false;
  return new RegExp(`(^|[^a-z0-9])${escapeRegExp(needle)}([^a-z0-9]|$)`).test(haystack);
};

const toHint = (matchedTerm: string, entry: LandmarkEntry): LandmarkHint => ({
  matched_term: matchedTerm,
  name: entry.name,
  kind: entry.kind,
  lat: entry.lat,
  lng: entry.lng,
  ward_id: entry.ward_id,
  ward_name: entry.ward_name,
  confidence: entry.confidence,
});

/** Bảng alias phẳng, key dài trước để "benh vien bach mai" thắng "bach mai". */
const ALIASES: Array<{ key: string; entry: LandmarkEntry }> = LANDMARKS.flatMap((entry) =>
  entry.keys.map((key) => ({ key, entry })),
).sort((a, b) => b.key.length - a.key.length);

/**
 * Tìm địa danh trong câu (đã normalize: bỏ dấu, lowercase).
 * Ưu tiên key dài trước để không khớp nhầm địa danh ngắn nằm trong tên dài.
 */
export const findLandmarkMatches = (normalizedQuery: string): LandmarkMatchResult => {
  const hints: LandmarkHint[] = [];
  let masked = normalizedQuery;
  const seenWards = new Set<number>();

  for (const { key, entry } of ALIASES) {
    if (!isWordBounded(masked, key)) continue;

    // Yêu cầu có từ chỉ vị trí ("gần", "quanh"...) hoặc chính tên địa danh
    // đứng riêng — để tránh khớp nhầm khi từ đó nằm trong ngữ cảnh khác.
    const hasProximity = PROXIMITY_WORDS.some((w) => isWordBounded(masked, w));
    const isExactQuery = normalizedQuery.trim() === key;

    if (!hasProximity && !isExactQuery && key.length < 6) continue;

    if (!seenWards.has(entry.ward_id)) {
      seenWards.add(entry.ward_id);
      hints.push(toHint(key, entry));
    }

    // Che địa danh đã khớp để không bị hiểu nhầm thành tên phường
    masked = masked.replace(new RegExp(escapeRegExp(key), 'g'), ' ');
  }

  return { hints: hints.slice(0, 3), maskedQuery: masked };
};

/** Tra địa danh theo tên/alias CHÍNH XÁC (dùng cho text do LLM trả về). */
export const findLandmarkByExactAlias = (normalizedTerm: string): LandmarkEntry | null => {
  const term = normalizedTerm.trim();
  if (!term) return null;

  for (const { key, entry } of ALIASES) {
    if (key === term) return entry;
  }
  return null;
};

// ─────────────────────────────────────────────────────────────────────────────
// SO KHỚP MỜ (trigram similarity)
// ─────────────────────────────────────────────────────────────────────────────

/** Trigram có padding đầu/cuối, giống cách pg_trgm xử lý chuỗi ngắn. */
const trigrams = (text: string): Set<string> => {
  const s = `  ${text} `;
  const set = new Set<string>();
  for (let i = 0; i < s.length - 2; i++) set.add(s.slice(i, i + 3));
  return set;
};

/**
 * Hệ số Dice trên trigram — cùng họ với `similarity()` của pg_trgm
 * nhưng chạy trong bộ nhớ nên không cần round-trip DB cho mỗi từ.
 */
export const trigramSimilarity = (a: string, b: string): number => {
  const left = a.trim();
  const right = b.trim();
  if (!left || !right) return 0;
  if (left === right) return 1;

  const A = trigrams(left);
  const B = trigrams(right);
  if (A.size === 0 || B.size === 0) return 0;

  let shared = 0;
  for (const t of A) if (B.has(t)) shared++;
  return (2 * shared) / (A.size + B.size);
};

/** Ngưỡng giống nhau tối thiểu để nhận một địa danh gõ sai/thiếu dấu. */
export const FUZZY_LANDMARK_THRESHOLD = 0.5;

/**
 * Đoán địa danh khi gõ không khớp alias nào ("bachkhoa", "hồ gưm"...).
 * Trả entry giống nhất nếu vượt ngưỡng, ngược lại null.
 */
export const findLandmarkFuzzy = (normalizedTerm: string): LandmarkEntry | null => {
  const term = normalizedTerm.trim();
  if (term.length < 4) return null;

  let best: { entry: LandmarkEntry; score: number } | null = null;

  for (const entry of LANDMARKS) {
    for (const key of entry.keys) {
      if (Math.abs(key.length - term.length) > 8) continue;
      const score = trigramSimilarity(term, key);
      if (!best || score > best.score) best = { entry, score };
    }
  }

  return best && best.score >= FUZZY_LANDMARK_THRESHOLD ? best.entry : null;
};

/**
 * Tìm tên quận/huyện được nêu rõ ("quận Hai Bà Trưng", "huyện Đông Anh").
 * Trả về các ward_id tương ứng để lọc cứng.
 */
export const findDistrictMatch = (
  normalizedQuery: string,
): { district_name: string; ward_ids: number[] } | null => {
  const keys = Object.keys(DISTRICT_WARD_IDS).sort((a, b) => b.length - a.length);

  for (const key of keys) {
    // Bắt buộc có tiền tố "quan"/"huyen"/"q." để tránh khớp nhầm tên phường
    const re = new RegExp(
      `(^|[^a-z0-9])(quan|huyen|q\\.?)\\s*${escapeRegExp(key)}([^a-z0-9]|$)`,
    );
    if (re.test(normalizedQuery)) {
      const wardIds = DISTRICT_WARD_IDS[key];
      if (wardIds && wardIds.length > 0) {
        const display = DISTRICT_DISPLAY.find((d) => d.key === key);
        return { district_name: display?.name ?? key, ward_ids: wardIds };
      }
    }
  }

  return null;
};

/** Tên quận khớp CHÍNH XÁC, không cần tiền tố "quận". */
export const findDistrictByName = (
  normalizedTerm: string,
): { name: string; ward_ids: number[] } | null => {
  const term = normalizedTerm.trim();
  if (!term) return null;

  for (const [key, wardIds] of Object.entries(DISTRICT_WARD_IDS)) {
    if (key === term) {
      const display = DISTRICT_DISPLAY.find((d) => d.key === key);
      return { name: display?.name ?? key, ward_ids: wardIds };
    }
  }
  return null;
};

/** Toàn bộ địa danh (dùng cho script kiểm tra toạ độ / xuất tài liệu). */
export const allLandmarks = (): ReadonlyArray<LandmarkEntry> => LANDMARKS;

/** Chỉ để test/debug. */
export const __landmarkCount = () => LANDMARKS.length;
