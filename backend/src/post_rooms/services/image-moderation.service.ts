/**
 * Kiểm duyệt ảnh cho bài đăng phòng trọ.
 *
 * LUẬT (áp dụng cho cả tạo mới và cập nhật):
 *   - Ảnh do AI tạo được hệ thống TỰ PHÁT HIỆN (metadata C2PA/EXIF/XMP) và
 *     TỰ ĐỘNG GÁN NHÃN “Ảnh do AI tạo” — không cần người đăng khai báo.
 *     Ảnh AI vẫn được giữ lại và đăng bình thường.
 *   - Nếu TOÀN BỘ ảnh của bài đều do AI tạo -> HỦY bài đăng + thông báo lỗi
 *     cho người dùng (bài phải có ít nhất 1 ảnh chụp thật).
 *   - Ảnh mờ / chụp màn hình / có số điện thoại / có QR / trùng lặp -> XÓA.
 *   - Nếu sau khi xóa KHÔNG CÒN ảnh nào -> HỦY bài đăng + thông báo in-app.
 */
import {
  validateImageUrls,
  type ImageValidationResult,
} from '../../utils/image_validation.util.js';

export interface ModeratedMedia {
  phash?: string | null;
  url: string;
  ai_declared: boolean;
  ai_detected: boolean;
  ai_confidence: number | null;
  ai_generator: string | null;
  ai_signals: string[];
}

/** Thông tin một ảnh do AI tạo. */
export interface AiImageInfo {
  url: string;
  declared: boolean;
  detected: boolean;
  confidence: number;
  generator: string | null;
  reasons: string[];
}

/** Giữ tên cũ để không phải sửa các chỗ import khác. */
export type AiImageRejectionInfo = AiImageInfo;

export interface ModerationOutcome {
  /** Danh sách URL ảnh được giữ lại (ảnh thật hợp lệ + ảnh AI đã gán nhãn). */
  validUrls: string[];
  /** Thông tin AI của các ảnh được giữ (để lưu vào bảng Media). */
  media: ModeratedMedia[];
  /** Ảnh bị từ chối kèm lý do (mờ / SĐT / QR / trùng lặp...) */
  rejected: ImageValidationResult[];
  /** Ảnh do AI tạo ĐÃ được tự động gán nhãn và giữ lại. */
  labeledAiImages: AiImageInfo[];
  /** Tổng số ảnh người dùng gửi lên. */
  submittedCount: number;
  /** Không còn ảnh THẬT nào (mọi ảnh giữ lại đều là AI) — bài bị hủy. */
  allImagesAreAi: boolean;
  /** Không còn ảnh nào để hiển thị => phải hủy bài. */
  rejectPost: boolean;
  /** ID thông báo in-app đã tạo trong lần kiểm duyệt này. */
  aiNotifId: number | null;
  /** Bài đăng còn ảnh AI (đã gán nhãn) hay không. */
  hasAiImages: boolean;
  /** Số ảnh AI phát hiện được nhưng người đăng không khai báo. */
  undeclaredAiCount: number;
}

/**
 * Lỗi ném ra khi bài đăng bị hủy vì toàn bộ ảnh đều do AI tạo
 * (hoặc không còn ảnh hợp lệ nào).
 * Mang theo ID thông báo in-app để client mở trang thông báo ngay.
 */
export class AiImageRejectionError extends Error {
  readonly aiImages: AiImageInfo[];
  readonly notifId: number | null;
  readonly allImagesAreAi: boolean;

  constructor(
    message: string,
    aiImages: AiImageInfo[],
    notifId: number | null = null,
    allImagesAreAi = true,
  ) {
    super(message);
    this.name = 'AiImageRejectionError';
    this.aiImages = aiImages;
    this.notifId = notifId;
    this.allImagesAreAi = allImagesAreAi;
  }
}

/**
 * Chuyển dạng string | string[] thành mảng URL sạch.
 */
function toUrlList(imageUrls: unknown): string[] {
  if (!imageUrls) return [];
  const list = Array.isArray(imageUrls) ? imageUrls : [imageUrls];
  return list
    .map((u) => String(u).trim())
    .filter((u) => u.length > 0);
}

/**
 * Gửi thông báo IN-APP (chuông thông báo) cho người bán khi bài bị hủy
 * vì TOÀN BỘ ảnh đều do AI tạo (hoặc không còn ảnh hợp lệ nào).
 * Không gửi push notification về máy theo yêu cầu.
 * Trả về notif_id để client mở đúng thông báo này.
 */
async function notifyAllImagesAreAi(
  userId: number,
  aiImages: AiImageInfo[],
  allImagesAreAi: boolean,
): Promise<number | null> {
  try {
    const { createNotification } = await import('../../notification/notification.service.js');

    const detail = aiImages
      .map((img, i) => {
        const bits: string[] = [];
        if (img.generator) bits.push(img.generator);
        if (img.confidence > 0) bits.push(`độ tin cậy ${Math.round(img.confidence * 100)}%`);
        return `• Ảnh ${i + 1}: ${bits.join(', ') || 'phát hiện dấu hiệu do AI tạo'}`;
      })
      .join('\n');

    const title = allImagesAreAi
      ? `Bài đăng đã bị hủy vì cả ${aiImages.length} ảnh đều do AI tạo`
      : 'Bài đăng đã bị hủy vì không còn ảnh hợp lệ nào';

    const header = allImagesAreAi
      ? `Bài đăng của bạn KHÔNG được tạo vì TẤT CẢ ${aiImages.length} ảnh đều do AI tạo:\n${detail}\n`
      : 'Bài đăng của bạn không được tạo. Các ảnh sau không đạt kiểm duyệt và không còn ảnh nào khác:\n';

    const notif = await createNotification({
      user_id: userId,
      type: 'ai_image_rejected',
      title,
      body:
        header +
        'Luật đăng bài: ảnh do AI tạo vẫn được phép đăng nhưng hệ thống sẽ TỰ ĐỘNG gán nhãn ' +
        '“Ảnh do AI tạo” để người thuê biết. Bài đăng phải có ÍT NHẤT 1 ảnh chụp thật — ' +
        'bài chỉ toàn ảnh AI sẽ bị hủy. Vui lòng thêm ảnh chụp thực tế của phòng rồi đăng lại.',
      data: {
        ai_rejected: true,
        all_images_are_ai: allImagesAreAi,
        ai_images: aiImages.map((img) => ({
          url: img.url,
          generator: img.generator,
          confidence: img.confidence,
          declared: img.declared,
          detected: img.detected,
        })),
      },
    });

    return notif?.notif_id ?? null;
  } catch (err) {
    console.error('[image-moderation] Không gửi được thông báo ảnh AI:', err);
    return null;
  }
}

/**
 * Gửi thông báo in-app khi hệ thống TỰ ĐỘNG GÁN NHÃN ảnh do AI tạo
 * (bài vẫn được đăng vì còn ít nhất 1 ảnh thật).
 */
async function notifyAiImagesLabeled(
  userId: number,
  aiImages: AiImageInfo[],
  keptCount: number,
): Promise<number | null> {
  try {
    const { createNotification } = await import('../../notification/notification.service.js');

    const detail = aiImages
      .map((img, i) => {
        const bits: string[] = [];
        if (img.generator) bits.push(img.generator);
        if (img.confidence > 0) bits.push(`độ tin cậy ${Math.round(img.confidence * 100)}%`);
        return `• Ảnh ${i + 1}: ${bits.join(', ') || 'phát hiện dấu hiệu do AI tạo'}`;
      })
      .join('\n');

    const notif = await createNotification({
      user_id: userId,
      type: 'ai_image_labeled',
      title: `Đã tự động gán nhãn ${aiImages.length} ảnh do AI tạo`,
      body:
        `Hệ thống phát hiện các ảnh sau do AI tạo nên đã gán nhãn “Ảnh do AI tạo”:\n${detail}\n` +
        `Bài đăng vẫn được duyệt với ${keptCount} ảnh. ` +
        'Nhãn này giúp người thuê biết hình ảnh không phải ảnh chụp thực tế.',
      data: {
        ai_labeled: true,
        kept_count: keptCount,
        ai_images: aiImages.map((img) => ({
          url: img.url,
          generator: img.generator,
          confidence: img.confidence,
          declared: img.declared,
          detected: img.detected,
        })),
      },
    });

    return notif?.notif_id ?? null;
  } catch (err) {
    console.error('[image-moderation] Không gửi được thông báo gán nhãn ảnh AI:', err);
    return null;
  }
}

/**
 * Gửi thông báo cho người bán về các ảnh bị loại.
 * Dùng dynamic import để tránh vấn đề import vòng (circular) với index.ts.
 */
async function notifyRejectedImages(
  userId: number,
  rejected: ImageValidationResult[],
): Promise<void> {
  if (rejected.length === 0) return;
  try {
    const { createNotification } = await import('../../notification/notification.service.js');

    const detail = rejected
      .map((r) => `• ${r.reasons.join('; ') || 'Không đạt yêu cầu kiểm duyệt'}`)
      .join('\n');

    await createNotification({
      user_id: userId,
      type: 'image_rejected',
      title: `Đã tự động xóa ${rejected.length} ảnh không hợp lệ`,
      body:
        `Một số ảnh bạn tải lên không đạt yêu cầu và đã bị xóa khỏi bài đăng:\n${detail}\n` +
        'Vui lòng chọn ảnh khác rõ nét, là ảnh chụp thật và không chứa số điện thoại/QR code.',
      data: {
        rejected: rejected.map((r) => ({ url: r.url, reasons: r.reasons })),
      },
    });
  } catch (err) {
    console.error('[image-moderation] Không gửi được thông báo ảnh lỗi:', err);
  }
}

/**
 * Kiểm duyệt danh sách ảnh trước khi lưu vào bài đăng.
 *
 * Nhãn “Ảnh do AI tạo” do hệ thống TỰ PHÁT HIỆN (metadata) — người đăng
 * không cần và không thể tự khai báo.
 *
 * @param userId    ID người bán (để gửi thông báo)
 * @param imageUrls Dữ liệu thô từ dto.image_urls (string | string[])
 */
export const moderatePostImages = async (
  userId: number,
  imageUrls: unknown,
  existingMedia: ModeratedMedia[] = [],
): Promise<ModerationOutcome> => {
  const urls = toUrlList(imageUrls);
  if (urls.length === 0) {
    return {
      validUrls: [],
      media: [],
      rejected: [],
      labeledAiImages: [],
      submittedCount: 0,
      allImagesAreAi: false,
      rejectPost: false,
      aiNotifId: null,
      hasAiImages: false,
      undeclaredAiCount: 0,
    };
  }

  const existingByUrl = new Map(existingMedia.map((image) => [image.url, image]));
  const results = new Map((await validateImageUrls(urls.filter((url) => !existingByUrl.has(url))))
    .map((result) => [result.url, result]));

  const validUrls: string[] = [];
  const media: ModeratedMedia[] = [];
  const rejected: ImageValidationResult[] = [];
  const labeledAiImages: AiImageInfo[] = [];
  let undeclaredAiCount = 0;
  let aiCount = 0;

  for (const url of urls) {
    const existing = existingByUrl.get(url);
    if (existing) {
      media.push(existing);
      validUrls.push(url);
      if (existing.ai_detected) aiCount += 1;
      continue;
    }
    const result = results.get(url);
    if (!result) continue;
    const isAi = result.ai.is_ai || result.ai.detected;

    if (isAi) {
      aiCount += 1;

      if (!result.valid) {
        // Ảnh AI nhưng vẫn vướng lỗi khác (mờ / SĐT / QR / trùng lặp) -> loại
        rejected.push(result);
        continue;
      }

      // Ảnh AI -> GIỮ LẠI + TỰ ĐỘNG GÁN NHÃN "Ảnh do AI tạo"
      validUrls.push(result.url);
      media.push({
        url: result.url,
        ai_declared: false,
        ai_detected: true,
        ai_confidence: result.ai.confidence,
        ai_generator: result.ai.generator,
        ai_signals: result.ai.signals,
      });
      labeledAiImages.push({
        url: result.url,
        declared: false,
        detected: true,
        confidence: result.ai.confidence ?? 0,
        generator: result.ai.generator,
        reasons: result.reasons.filter((r) => /ai/i.test(r)),
      });
      if (result.ai.undeclared_ai) undeclaredAiCount += 1;
      continue;
    }

    if (!result.valid) {
      rejected.push(result);
      continue;
    }

    validUrls.push(result.url);
    media.push({
      phash: result.phash ?? null,
      url: result.url,
      ai_declared: false,
      ai_detected: false,
      ai_confidence: result.ai.confidence,
      ai_generator: result.ai.generator,
      ai_signals: result.ai.signals,
    });
  }

  // Bài có ít nhất 1 ảnh chụp thật thì mới được đăng
  const hasRealImage = media.some((m) => !m.ai_detected);
  // Toàn bộ ảnh còn lại đều do AI tạo
  const allImagesAreAi = aiCount > 0 && !hasRealImage;
  // Hủy bài khi không còn ảnh nào, hoặc tất cả ảnh còn lại đều là AI
  const rejectPost = urls.length > 0 && (media.length === 0 || allImagesAreAi);

  let aiNotifId: number | null = null;

  if (rejectPost && labeledAiImages.length > 0) {
    aiNotifId = await notifyAllImagesAreAi(userId, labeledAiImages, allImagesAreAi);
  } else if (labeledAiImages.length > 0) {
    aiNotifId = await notifyAiImagesLabeled(userId, labeledAiImages, validUrls.length);
  }

  // Ảnh lỗi vì lý do khác (mờ / SĐT / QR / trùng lặp)
  if (rejected.length > 0) {
    await notifyRejectedImages(userId, rejected);
  }

  return {
    validUrls,
    media,
    rejected,
    labeledAiImages,
    submittedCount: urls.length,
    allImagesAreAi,
    rejectPost,
    aiNotifId,
    // Bài còn ảnh AI đã gán nhãn => cần hiển thị nhãn "Ảnh do AI tạo"
    hasAiImages: media.some((m) => m.ai_detected),
    undeclaredAiCount,
  };
};

/**
 * Chuẩn hóa danh sách ảnh bị từ chối để trả về cho client (hiển thị inline).
 */
export const serializeRejected = (rejected: ImageValidationResult[]) =>
  rejected.map((r) => ({
    url: r.url,
    reasons: r.reasons,
    checks: r.checks,
  }));
