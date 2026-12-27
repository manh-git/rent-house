/**
 * Kiểm chứng việc dò giới tính nam/nữ, đặc biệt các ca dễ nhầm:
 *   - "sinh viên nam" (giới tính) vs "sinh viên năm 3" (số năm học)
 *   - "nam ở ghép" vs "nằm ở ghép"
 *   - "quận Nam Từ Liêm" (địa danh, KHÔNG phải giới tính)
 *
 *   node --env-file=.env --import tsx scripts/test-gender-detection.ts
 */
process.env.PORT = '0';

const { extractRoommateFilters } = await import('../src/roommate_match/extract.service.js');

const CASES: Array<{ q: string; expect: 'male' | 'female' | null; why: string }> = [
  // ── Các ca từng bị bỏ sót ──
  { q: 'sinh viên nam', expect: 'male', why: 'nam là giới tính' },
  { q: 'nam ở ghép', expect: 'male', why: 'nam đứng đầu câu' },
  { q: 'sinh viên nữ', expect: 'female', why: 'nữ là giới tính' },
  { q: 'nữ ở ghép', expect: 'female', why: 'nữ đứng đầu câu' },

  // ── Không được nhầm "năm"/"nằm" thành nam ──
  { q: 'sinh viên năm 3', expect: null, why: 'năm = năm học' },
  { q: 'sinh viên năm 2', expect: null, why: 'năm = năm học' },
  { q: 'sinh viên năm nhất', expect: null, why: 'năm = năm học' },
  { q: '2 năm kinh nghiệm', expect: null, why: 'năm = đơn vị thời gian' },
  { q: 'nằm ở tầng 2', expect: null, why: 'nằm = vị trí' },
  { q: 'năm 2026', expect: null, why: 'năm = năm dương lịch' },
  { q: 'sinh viên nam năm 3', expect: 'male', why: 'vừa nam vừa năm' },

  // ── Địa danh chứa "nam" ──
  { q: 'quận nam từ liêm', expect: null, why: 'địa danh' },
  { q: 'nam từ liêm', expect: null, why: 'địa danh' },
  { q: 'việt nam', expect: null, why: 'quốc gia' },
  { q: 'quận nam từ liêm bạn nam', expect: 'male', why: 'địa danh + giới tính' },

  // ── Cách viết khác ──
  { q: 'nam giới', expect: 'male', why: 'cụm rõ ràng' },
  { q: 'con trai', expect: 'male', why: 'cụm rõ ràng' },
  { q: 'con gái', expect: 'female', why: 'cụm rõ ràng' },
  { q: 'chị em', expect: 'female', why: 'cụm rõ ràng' },
  { q: 'bạn nam 22-30 tuổi dưới 4 triệu', expect: 'male', why: 'nam + số tuổi' },
  { q: 'nữ 20-25 tuổi', expect: 'female', why: 'nữ + số tuổi' },

  // ── Không dấu ──
  { q: 'nu', expect: 'female', why: 'không dấu' },
  { q: 'ban nam', expect: 'male', why: 'không dấu' },
  { q: 'sinh vien nam', expect: 'male', why: 'không dấu' },
  { q: 'nuoi thu cung', expect: null, why: '"nuoi" không phải "nu"' },
  { q: 'nau an', expect: null, why: 'không liên quan' },
];

console.log('Dò giới tính — kỳ vọng vs thực tế\n');
let fail = 0;
for (const c of CASES) {
  const res = await extractRoommateFilters(c.q);
  const got = res.filters.gender;
  const ok = got === c.expect;
  if (!ok) fail++;
  console.log(
    `${ok ? '✓' : '✗'} "${c.q}"${' '.repeat(Math.max(0, 34 - c.q.length))}` +
      ` mong=${String(c.expect).padEnd(6)} nhận=${String(got).padEnd(6)} (${c.why})`,
  );
}

console.log(`\n${fail === 0 ? 'TẤT CẢ ĐÚNG' : `${fail} CA SAI`}`);
process.exit(fail === 0 ? 0 : 1);
