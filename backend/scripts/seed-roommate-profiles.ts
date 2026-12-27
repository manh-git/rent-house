/**
 * Seed hồ sơ TÌM BẠN Ở GHÉP để thử tính năng matching ngữ nghĩa.
 *
 *   npx tsx scripts/seed-roommate-profiles.ts
 *   npx tsx scripts/seed-roommate-profiles.ts --clean   # xoá hồ sơ seed cũ trước
 *
 * Đặc điểm:
 *   - Idempotent theo `title` (chỉ xoá/tạo hồ sơ có `source = 'seed'`).
 *   - Mỗi hồ sơ có giới tính/tuổi/ngân sách/phường/thói quen khác nhau để
 *     kiểm chứng cả LỌC CỨNG lẫn XẾP HẠNG ngữ nghĩa.
 *   - Dùng user role 3 (người thuê) có sẵn; nếu thiếu thì tạo user seed.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

const prisma = new PrismaClient();

type Gender = 'male' | 'female' | 'other';

interface SeedProfile {
  title: string;
  gender: Gender;
  age: number;
  preferred_gender: 'male' | 'female' | 'any';
  min_age?: number;
  max_age?: number;
  /** VND/tháng */
  budget: number;
  occupation: string;
  habits: string;
  /** Tên phường trong DB */
  ward_name: string;
}

/**
 * 24 hồ sơ trải đều: nam/nữ, sinh viên/đi làm, nhiều quận, nhiều mức ngân sách,
 * và các chủ đề ngữ nghĩa khác nhau (yên tĩnh, nấu ăn, thú cưng, sạch sẽ...).
 */
const PROFILES: SeedProfile[] = [
  {
    title: 'Nữ sinh viên năm 3 tìm bạn nữ ở ghép gần ĐH Quốc gia',
    gender: 'female', age: 20, preferred_gender: 'female', min_age: 18, max_age: 25,
    budget: 2_000_000, occupation: 'Sinh viên ĐH Quốc gia Hà Nội',
    habits: 'Mình là sinh viên năm 3, ở sạch sẽ, đi học cả ngày, tối về học bài. Không hút thuốc, không nuôi thú cưng. Muốn tìm bạn nữ cùng phòng để chia tiền nhà, yên tĩnh và tôn trọng giờ giấc của nhau.',
    ward_name: 'Phường Cầu Giấy',
  },
  {
    title: 'Nam kỹ sư phần mềm tìm bạn ở ghép quận Cầu Giấy',
    gender: 'male', age: 26, preferred_gender: 'male', min_age: 22, max_age: 32,
    budget: 3_500_000, occupation: 'Kỹ sư phần mềm',
    habits: 'Đi làm giờ hành chính, thỉnh thoảng work from home. Thích yên tĩnh, gọn gàng, có nấu ăn cuối tuần. Không hút thuốc, không nuôi thú cưng. Cần chỗ để xe máy và wifi mạnh để làm việc.',
    ward_name: 'Phường Nghĩa Đô',
  },
  {
    title: 'Bạn nữ đi làm tìm người ở ghép khu Đống Đa, thích nấu ăn',
    gender: 'female', age: 24, preferred_gender: 'female', min_age: 22, max_age: 30,
    budget: 2_800_000, occupation: 'Nhân viên kế toán',
    habits: 'Mình thích nấu ăn, hay ở nhà cuối tuần, có nuôi một bé mèo nhỏ rất ngoan. Cần bạn ở ghép sạch sẽ, không hút thuốc, chấp nhận mèo. Giờ giấc tự do, không chung chủ.',
    ward_name: 'Phường Láng',
  },
  {
    title: 'Nam sinh viên Bách Khoa cần tìm bạn cùng phòng giá rẻ',
    gender: 'male', age: 19, preferred_gender: 'male', min_age: 18, max_age: 24,
    budget: 1_200_000, occupation: 'Sinh viên ĐH Bách Khoa',
    habits: 'Sinh viên năm 1, ít ở nhà, hay đi học và đi làm thêm. Cần phòng giá rẻ, ở ghép cho tiết kiệm. Không hút thuốc, giờ giấc thoải mái, không cần nội thất cao cấp.',
    ward_name: 'Phường Bạch Mai',
  },
  {
    title: 'Nữ văn phòng tìm bạn ở ghép yên tĩnh khu Thanh Xuân',
    gender: 'female', age: 27, preferred_gender: 'female', min_age: 23, max_age: 33,
    budget: 4_000_000, occupation: 'Nhân viên marketing',
    habits: 'Mình đi làm 8 tiếng, tối về thích đọc sách và xem phim. Rất cần không gian yên tĩnh, sạch sẽ, gọn gàng. Không hút thuốc, không nuôi thú cưng, không tổ chức tiệc tùng tại nhà.',
    ward_name: 'Phường Thanh Xuân',
  },
  {
    title: 'Nam 30 tuổi tìm bạn nữ ở ghép căn hộ 2 phòng ngủ',
    gender: 'male', age: 30, preferred_gender: 'female', min_age: 24, max_age: 35,
    budget: 5_000_000, occupation: 'Trưởng nhóm kinh doanh',
    habits: 'Thuê căn hộ 2 phòng ngủ, muốn cho thuê lại 1 phòng. Nhà đầy đủ tiện nghi, có ban công, máy giặt riêng. Ưu tiên người đi làm, sạch sẽ, thanh toán đúng hạn, không hút thuốc.',
    ward_name: 'Phường Yên Hoà',
  },
  {
    title: 'Sinh viên nữ tìm bạn ở ghép gần ĐH Kinh tế Quốc dân',
    gender: 'female', age: 21, preferred_gender: 'female', min_age: 18, max_age: 25,
    budget: 1_800_000, occupation: 'Sinh viên ĐH Kinh tế Quốc dân',
    habits: 'Cần phòng gần trường để đi bộ đi học. Ở sạch sẽ, không hút thuốc, không nuôi thú cưng. Thích không gian yên tĩnh để học bài, có wifi ổn định. Chia sẻ chi phí điện nước công bằng.',
    ward_name: 'Phường Bạch Mai',
  },
  {
    title: 'Nam nhân viên ngân hàng tìm bạn ở ghép quận Hoàng Mai',
    gender: 'male', age: 28, preferred_gender: 'any', min_age: 22, max_age: 35,
    budget: 3_000_000, occupation: 'Nhân viên ngân hàng',
    habits: 'Đi làm giờ hành chính, tính tình dễ chịu, ít nói. Có nuôi một con chó nhỏ, rất sạch và hiền. Cần chỗ để xe máy, gần bến xe bus. Không hút thuốc, không nhậu nhẹt tại nhà.',
    ward_name: 'Phường Hoàng Liệt',
  },
  {
    title: 'Nữ freelancer tìm bạn ở ghép khu Tây Hồ, thích yên tĩnh',
    gender: 'female', age: 29, preferred_gender: 'female', min_age: 24, max_age: 38,
    budget: 6_000_000, occupation: 'Freelancer thiết kế đồ hoạ',
    habits: 'Làm việc tại nhà nên rất cần yên tĩnh ban ngày. Thích cây cối, ánh sáng tự nhiên, không gian thoáng. Không hút thuốc, không nuôi thú cưng. Muốn tìm bạn nữ trưởng thành, tôn trọng không gian riêng.',
    ward_name: 'Phường Tây Hồ',
  },
  {
    title: 'Nam sinh viên Giao thông tìm bạn ở ghép giá rẻ',
    gender: 'male', age: 20, preferred_gender: 'male', min_age: 18, max_age: 26,
    budget: 1_500_000, occupation: 'Sinh viên ĐH Giao thông Vận tải',
    habits: 'Sinh viên năm 2, ở ghép cho tiết kiệm chi phí. Đi học cả ngày, tối đi làm thêm. Không hút thuốc, không nấu ăn nhiều. Chỉ cần chỗ ngủ sạch sẽ và chỗ để xe.',
    ward_name: 'Phường Láng',
  },
  {
    title: 'Cặp vợ chồng trẻ tìm người ở ghép căn hộ Hà Đông',
    gender: 'other', age: 28, preferred_gender: 'any', min_age: 20, max_age: 35,
    budget: 2_500_000, occupation: 'Nhân viên văn phòng',
    habits: 'Vợ chồng trẻ thuê căn hộ 2 phòng ngủ, cho thuê 1 phòng. Nhà sạch sẽ, có điều hoà, nóng lạnh, chỗ nấu ăn riêng. Ưu tiên người đi làm, giờ giấc điều độ, không hút thuốc.',
    ward_name: 'Phường Hà Đông',
  },
  {
    title: 'Bạn nữ 25 tuổi tìm người ở ghép khu Hai Bà Trưng',
    gender: 'female', age: 25, preferred_gender: 'female', min_age: 22, max_age: 30,
    budget: 2_200_000, occupation: 'Nhân viên hành chính',
    habits: 'Mình là người gọn gàng, sạch sẽ, thích nấu ăn đơn giản. Không hút thuốc, không nuôi thú cưng. Đi làm giờ hành chính, cuối tuần hay về quê. Muốn tìm bạn nữ dễ tính, chia sẻ việc nhà.',
    ward_name: 'Phường Hai Bà Trưng',
  },
  {
    title: 'Nam designer tìm bạn ở ghép có ban công, thích mèo',
    gender: 'male', age: 27, preferred_gender: 'any', min_age: 22, max_age: 32,
    budget: 4_500_000, occupation: 'Designer',
    habits: 'Mình làm thiết kế, thích không gian sáng tạo, có ban công trồng cây. Nuôi 2 con mèo, rất sạch. Cần bạn ở ghép yêu động vật, sạch sẽ, không hút thuốc trong nhà.',
    ward_name: 'Phường Vĩnh Tuy',
  },
  {
    title: 'Nữ y tá tìm bạn ở ghép gần bệnh viện Bạch Mai',
    gender: 'female', age: 23, preferred_gender: 'female', min_age: 20, max_age: 30,
    budget: 2_000_000, occupation: 'Y tá bệnh viện Bạch Mai',
    habits: 'Mình đi làm theo ca, có tuần trực đêm nên cần chỗ ngủ yên tĩnh ban ngày. Sạch sẽ, không hút thuốc, không nuôi thú cưng. Cần ở gần bệnh viện để đi bộ đi làm.',
    ward_name: 'Phường Bạch Mai',
  },
  {
    title: 'Nam giáo viên tìm bạn ở ghép quận Ba Đình',
    gender: 'male', age: 31, preferred_gender: 'male', min_age: 25, max_age: 38,
    budget: 3_800_000, occupation: 'Giáo viên THPT',
    habits: 'Đi dạy giờ hành chính, tối soạn giáo án. Sống ngăn nắp, không hút thuốc, không nhậu nhẹt. Thích yên tĩnh, hay đọc sách. Cần chỗ để xe và không gian làm việc.',
    ward_name: 'Phường Giảng Võ',
  },
  {
    title: 'Nữ sinh viên Luật tìm bạn ở ghép khu Hoàn Kiếm',
    gender: 'female', age: 20, preferred_gender: 'female', min_age: 18, max_age: 24,
    budget: 2_500_000, occupation: 'Sinh viên ĐH Luật Hà Nội',
    habits: 'Học luật nên hay thức khuya học bài, cần không gian yên tĩnh. Sạch sẽ, không hút thuốc, không nuôi thú cưng. Muốn tìm bạn nữ cùng trường hoặc gần trường để đi học chung.',
    ward_name: 'Phường Văn Miếu - Quốc Tử Giám',
  },
  {
    title: 'Nam IT remote tìm bạn ở ghép có wifi mạnh quận Long Biên',
    gender: 'male', age: 25, preferred_gender: 'any', min_age: 21, max_age: 32,
    budget: 3_200_000, occupation: 'Lập trình viên remote',
    habits: 'Làm remote nên ở nhà cả ngày, cần wifi mạnh và yên tĩnh để họp online. Không hút thuốc, không nuôi thú cưng, ít nói. Thích chơi game nhẹ buổi tối, không ồn.',
    ward_name: 'Phường Việt Hưng',
  },
  {
    title: 'Bạn nữ bán hàng online tìm người ở ghép quận Bắc Từ Liêm',
    gender: 'female', age: 26, preferred_gender: 'female', min_age: 22, max_age: 34,
    budget: 1_900_000, occupation: 'Bán hàng online',
    habits: 'Mình bán hàng online, hay ở nhà đóng gói hàng. Cần chỗ để hàng gọn gàng. Sạch sẽ, thân thiện, không hút thuốc. Chấp nhận nuôi mèo nhỏ. Muốn tìm bạn nữ dễ tính.',
    ward_name: 'Phường Đông Ngạc',
  },
  {
    title: 'Nam 35 tuổi tìm bạn ở ghép căn hộ cao cấp Nam Từ Liêm',
    gender: 'male', age: 35, preferred_gender: 'any', min_age: 25, max_age: 40,
    budget: 7_000_000, occupation: 'Quản lý dự án',
    habits: 'Thuê căn hộ cao cấp, đầy đủ tiện nghi, có gym và bể bơi. Muốn tìm người ở ghép văn minh, đi làm, thanh toán đúng hạn, giữ không gian chung sạch sẽ. Không hút thuốc.',
    ward_name: 'Phường Tây Mỗ',
  },
  {
    title: 'Nữ 22 tuổi tìm bạn ở ghép gần chợ Long Biên',
    gender: 'female', age: 22, preferred_gender: 'female', min_age: 18, max_age: 28,
    budget: 1_600_000, occupation: 'Nhân viên phục vụ',
    habits: 'Mình đi làm ca, thu nhập ổn định. Cần phòng giá rẻ, ở ghép cho tiết kiệm. Sạch sẽ, không hút thuốc. Không yêu cầu cao về nội thất, chỉ cần chỗ ngủ và chỗ để xe.',
    ward_name: 'Phường Bồ Đề',
  },
  {
    title: 'Nam sinh viên Mỹ thuật tìm bạn ở ghép khu Đống Đa',
    gender: 'male', age: 21, preferred_gender: 'male', min_age: 18, max_age: 26,
    budget: 1_700_000, occupation: 'Sinh viên ĐH Mỹ thuật Công nghiệp',
    habits: 'Mình học mỹ thuật, hay vẽ ở nhà, có mùi sơn nhẹ nhưng giữ phòng thoáng. Không hút thuốc, không nuôi thú cưng. Thích yên tĩnh, sạch sẽ, muốn tìm bạn cùng phòng dễ tính.',
    ward_name: 'Phường Ô Chợ Dừa',
  },
  {
    title: 'Nữ 28 tuổi tìm bạn ở ghép có máy giặt riêng quận Tây Hồ',
    gender: 'female', age: 28, preferred_gender: 'female', min_age: 24, max_age: 36,
    budget: 4_200_000, occupation: 'Chuyên viên nhân sự',
    habits: 'Mình ưu tiên nơi ở sạch sẽ, có máy giặt riêng, ban công phơi đồ. Đi làm giờ hành chính, cuối tuần đi tập yoga. Không hút thuốc, không nuôi thú cưng, thích không gian yên tĩnh.',
    ward_name: 'Phường Phú Thượng',
  },
  {
    title: 'Nam 24 tuổi tìm bạn ở ghép chia tiền nhà quận Thanh Trì',
    gender: 'male', age: 24, preferred_gender: 'any', min_age: 20, max_age: 30,
    budget: 1_400_000, occupation: 'Công nhân kỹ thuật',
    habits: 'Đi làm 3 ca, thu nhập ổn định. Cần phòng giá rẻ, gần khu công nghiệp. Ở sạch sẽ, không hút thuốc, ít nói. Chỉ cần chỗ ngủ và chỗ để xe máy.',
    ward_name: 'Phường Thanh Liệt',
  },
];

const makeSeedEmail = (index: number) =>
  `roommate.seed.${String(index + 1).padStart(2, '0')}@troapp.local`;

/** Lấy (hoặc tạo) user cho hồ sơ seed — dùng chung cho mọi lần chạy. */
async function ensureSeedUsers(count: number): Promise<number[]> {
  const role = await prisma.roles.findFirst({
    where: { role_name: { in: ['user', 'tenant', 'renter'] } },
    select: { role_id: true },
  });
  const roleId = role?.role_id ?? (await prisma.roles.findFirst({ orderBy: { role_id: 'asc' } }))?.role_id;
  if (!roleId) throw new Error('Chưa có bảng Roles — chạy migration trước');

  const ids: number[] = [];
  for (let i = 0; i < count; i++) {
    const email = makeSeedEmail(i);
    const existing = await prisma.users.findUnique({ where: { email }, select: { user_id: true } });
    if (existing) {
      ids.push(existing.user_id);
      continue;
    }
    const created = await prisma.users.create({
      data: {
        email,
        // Mật khẩu không dùng để đăng nhập — chỉ để thoả ràng buộc NOT NULL
        password_hash: createHash('sha256').update(`seed-${email}`).digest('hex'),
        full_name: PROFILES[i]?.title.split(' tìm')[0] ?? `Seed User ${i + 1}`,
        role_id: roleId,
        is_verified: true,
        is_active: true,
      },
      select: { user_id: true },
    });
    ids.push(created.user_id);
  }
  return ids;
}

async function main() {
  const args = process.argv.slice(2);
  const clean = args.includes('--clean');

  const wards = await prisma.wards.findMany({ select: { ward_id: true, ward_name: true } });
  const wardByName = new Map(wards.map((w) => [w.ward_name, w.ward_id]));

  if (clean) {
    const removed = await prisma.roommateRequests.deleteMany({ where: { source: 'seed' } });
    console.log(`Đã xoá ${removed.count} hồ sơ seed cũ.`);
  }

  const userIds = await ensureSeedUsers(PROFILES.length);
  console.log(`User seed: ${userIds.length} (dùng role người thuê)`);

  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (let i = 0; i < PROFILES.length; i++) {
    const p = PROFILES[i] as SeedProfile;
    const wardId = wardByName.get(p.ward_name);
    if (!wardId) {
      console.warn(`[${i + 1}] bỏ qua: không có phường "${p.ward_name}"`);
      failed++;
      continue;
    }

    const existing = await prisma.roommateRequests.findFirst({
      where: { title: p.title, source: 'seed' },
      select: { request_id: true },
    });
    if (existing) {
      skipped++;
      continue;
    }

    try {
      await prisma.roommateRequests.create({
        data: {
          sender_id: userIds[i] as number,
          title: p.title,
          gender: p.gender,
          age: p.age,
          preferred_gender: p.preferred_gender,
          min_age: p.min_age ?? null,
          max_age: p.max_age ?? null,
          budget: new Prisma.Decimal(p.budget),
          occupation: p.occupation,
          habits: p.habits,
          ward_id: wardId,
          is_active: true,
          status: 'active',
          source: 'seed',
          move_in_date: new Date(Date.now() + (i % 5) * 7 * 24 * 3600 * 1000),
        },
      });
      created++;
    } catch (err) {
      failed++;
      console.error(`[${i + 1}] lỗi:`, err instanceof Error ? err.message : err);
    }
  }

  console.log('\n================ KẾT QUẢ SEED ================');
  console.log(`Tạo mới : ${created}`);
  console.log(`Bỏ qua  : ${skipped} (đã tồn tại)`);
  console.log(`Thất bại: ${failed}`);
  console.log(`Tổng hồ sơ active: ${await prisma.roommateRequests.count({ where: { is_active: true } })}`);

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
