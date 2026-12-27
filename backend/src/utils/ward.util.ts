import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

/**
 * Chuẩn hoá tên phường/xã để so khớp linh hoạt:
 * - Bỏ dấu tiếng Việt, không phân biệt hoa/thường
 * - Bỏ tiền tố loại đơn vị hành chính (Phường / Xã / Thị trấn / Quận / Huyện...)
 * - Bỏ khoảng trắng và dấu gạch nối
 *
 * Ví dụ: "Phường Vĩnh Tuy" -> "vinhtuy", "Vĩnh Tuy" -> "vinhtuy",
 *        "P. Vĩnh Tuy" -> "vinhtuy".
 */
export const normalizeWardName = (name: string): string =>
  (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .replace(/^(phuong|xa|thi tran|thi xa|quan|huyen|tp|thanh pho|p|q)\b\.?\s*/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();

/**
 * Tìm phường/xã trong DB theo tên người dùng/geocoder trả về.
 *
 * Nguồn geocoding (Photon/Nominatim) thường trả "Vĩnh Tuy", "Bạch Mai"...
 * trong khi DB lưu "Phường Vĩnh Tuy", "Phường Bạch Mai" — so khớp chính xác
 * sẽ thất bại. Hàm này thử lần lượt:
 *   1. Khớp chính xác
 *   2. Khớp sau khi chuẩn hoá (bỏ dấu + bỏ tiền tố "Phường/Xã")
 *   3. Khớp chứa nhau (chỉ khi chuỗi đủ dài để tránh nhầm)
 */
const addressWords = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export const matchWard = <T extends { ward_name: string }>(
  wards: T[], rawName?: string | null, fullAddress?: string | null,
): T | undefined => {
  const [name = '', geocoderAddress = '', enteredAddress = ''] =
    (rawName || '').split(' | ', 3).map((part) => part.trim());
  const key = normalizeWardName(name);
  const exact = key && wards.find((ward) => normalizeWardName(ward.ward_name) === key);
  if (exact) return exact;

  const findInAddress = (value: string) => {
    const address = ` ${addressWords(value)} `;
    const matches = wards.flatMap((ward) => {
      const words = addressWords(ward.ward_name).replace(/^(phuong|xa|thi tran) /, '');
      if (words.length < 4) return [];
      const position = address.lastIndexOf(` ${words} `);
      if (position < 0) return [];
      const explicit = / (phuong|xa|thi tran)$/.test(address.slice(0, position));
      return [{ ward, position, explicit, length: words.length }];
    });
    matches.sort((a, b) => Number(b.explicit) - Number(a.explicit)
      || (b.position + b.length) - (a.position + a.length) || b.length - a.length);
    return matches[0]?.ward;
  };
  return findInAddress(enteredAddress)
    ?? findInAddress(geocoderAddress || name)
    ?? findInAddress(fullAddress || '');
};

export const resolveWardId = async (
  rawName?: string | null, fullAddress?: string | null,
): Promise<number | null> => {
  if (!rawName?.trim() && !fullAddress?.trim()) return null;
  const wards = await prisma.wards.findMany({ select: { ward_id: true, ward_name: true } });
  return matchWard(wards, rawName, fullAddress)?.ward_id ?? null;
};
