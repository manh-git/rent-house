import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import { Expo, ExpoPushMessage } from 'expo-server-sdk';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';

const prisma = new PrismaClient();
const expo = new Expo();

// ─── FIREBASE ADMIN (FCM trực tiếp, KHÔNG qua Expo Push Service) ─────────
// Đường dẫn file service account: ưu tiên biến môi trường FIREBASE_SERVICE_ACCOUNT_PATH,
// mặc định là file key nằm trong thư mục backend.
const SERVICE_ACCOUNT_PATH =
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
  path.resolve(process.cwd(), 'myapp-ca411-firebase-adminsdk-fbsvc-5a9c0067f9.json');

let fcmReady = false;
try {
  if (getApps().length > 0) {
    fcmReady = true;
  } else if (fs.existsSync(SERVICE_ACCOUNT_PATH)) {
    const serviceAccount = JSON.parse(fs.readFileSync(SERVICE_ACCOUNT_PATH, 'utf-8'));
    initializeApp({ credential: cert(serviceAccount) });
    fcmReady = true;
    console.log('[Push] Firebase Admin đã khởi tạo — gửi FCM trực tiếp (không qua Expo).');
  } else {
    console.warn(
      `[Push] Không tìm thấy service account FCM tại "${SERVICE_ACCOUNT_PATH}" — tạm chỉ gửi qua Expo.`,
    );
  }
} catch (err) {
  console.error('[Push] Lỗi khởi tạo Firebase Admin:', err);
}

// Token kiểu Expo (ExponentPushToken[xxx] / ExpoPushToken[xxx])
const isExpoToken = (token: string) => /^Expo(nent)?PushToken\[.+\]$/.test(token);

const deleteTokens = async (tokens: string[]) => {
  if (tokens.length === 0) return;
  await prisma.pushTokens.deleteMany({ where: { token: { in: tokens } } });
};

// ─── GỬI QUA EXPO (cho token cũ / iOS chưa chuyển) ───────────────────────
const sendViaExpo = async (
  tokens: string[],
  title: string,
  body: string,
  data?: Record<string, unknown>,
) => {
  if (tokens.length === 0) return;

  const messages: ExpoPushMessage[] = tokens.map((to) => ({
    to,
    sound: 'default',
    title,
    body,
    priority: 'high',
    channelId: 'appointments',
    data: data ?? {},
  }));

  const chunks = expo.chunkPushNotifications(messages);
  for (const chunk of chunks) {
    try {
      const tickets = await expo.sendPushNotificationsAsync(chunk);
      const dead: string[] = [];
      tickets.forEach((ticket: any, i) => {
        if (ticket?.status === 'error' && ticket?.details?.error === 'DeviceNotRegistered') {
          const to = (chunk[i] as any)?.to;
          if (typeof to === 'string') dead.push(to);
        }
      });
      await deleteTokens(dead);
    } catch (err) {
      console.error('[Push][Expo] Lỗi gửi:', err);
    }
  }
};

// ─── GỬI QUA FCM TRỰC TIẾP (firebase-admin) ──────────────────────────────
const sendViaFcm = async (
  tokens: string[],
  title: string,
  body: string,
  data?: Record<string, unknown>,
) => {
  if (!fcmReady || tokens.length === 0) return;

  // FCM yêu cầu mọi giá trị trong `data` phải là string
  const stringData: Record<string, string> = {};
  Object.entries(data ?? {}).forEach(([k, v]) => {
    stringData[k] = String(v);
  });

  // FCM giới hạn 500 token / request → chia lô
  for (let i = 0; i < tokens.length; i += 500) {
    const batch = tokens.slice(i, i + 500);
    try {
      const response = await getMessaging().sendEachForMulticast({
        tokens: batch,
        notification: { title, body },
        data: stringData,
        android: {
          priority: 'high',
          notification: { channelId: 'appointments', sound: 'default' },
        },
      });

      const dead: string[] = [];
      response.responses.forEach((r, idx) => {
        if (r.success) return;
        const code = r.error?.code ?? '';
        if (
          code === 'messaging/invalid-registration-token' ||
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-argument'
        ) {
          const t = batch[idx];
          if (t) dead.push(t);
        } else {
          console.error('[Push][FCM] Lỗi gửi token:', code, r.error?.message);
        }
      });
      await deleteTokens(dead);
    } catch (err) {
      console.error('[Push][FCM] Lỗi gửi:', err);
    }
  }
};

/**
 * Đăng ký (hoặc cập nhật) push token của thiết bị cho user.
 * - Android: FCM registration token (gửi trực tiếp qua firebase-admin)
 * - iOS / dự phòng: Expo Push Token
 */
export const registerPushToken = async (userId: number, token: string, platform: string) => {
  const clean = String(token ?? '').trim();
  if (!clean) throw new Error('Push token không hợp lệ!');
  // FCM token dài hàng trăm ký tự; chặn các giá trị rác
  if (!isExpoToken(clean) && clean.length < 30) throw new Error('Push token không hợp lệ!');

  await prisma.pushTokens.upsert({
    where: { token: clean },
    update: { user_id: userId, platform: platform || 'unknown' },
    create: { user_id: userId, token: clean, platform: platform || 'unknown' },
  });

  // Máy Android đã có FCM token → dọn token kiểu Expo cũ của cùng user
  // để tránh nhận trùng 2 thông báo trong giai đoạn chuyển đổi.
  if (platform === 'android' && !isExpoToken(clean)) {
    const rows = await prisma.pushTokens.findMany({
      where: { user_id: userId, platform: 'android', token: { not: clean } },
      select: { token_id: true, token: true },
    });
    const legacyIds = rows.filter((r) => isExpoToken(r.token)).map((r) => r.token_id);
    if (legacyIds.length > 0) {
      await prisma.pushTokens.deleteMany({ where: { token_id: { in: legacyIds } } });
    }
  }

  return { code: 1000, message: 'Đăng ký nhận thông báo thành công!' };
};

/**
 * Gửi push notification tới TẤT CẢ thiết bị của một user.
 * Tự chọn kênh theo loại token: FCM → firebase-admin, Expo → expo-server-sdk.
 * Hoạt động kể cả khi app đang đóng (OS-level notification).
 */
export const sendPushToUser = async (
  userId: number,
  title: string,
  body: string,
  data?: Record<string, unknown>,
) => {
  try {
    const rows = await prisma.pushTokens.findMany({ where: { user_id: userId } });
    if (rows.length === 0) return;

    const expoTokens = rows.filter((r) => isExpoToken(r.token)).map((r) => r.token);
    const fcmTokens = rows.filter((r) => !isExpoToken(r.token)).map((r) => r.token);

    await Promise.all([
      sendViaExpo(expoTokens, title, body, data),
      sendViaFcm(fcmTokens, title, body, data),
    ]);
  } catch (err) {
    // Không để lỗi push làm hỏng luồng nghiệp vụ chính
    console.error('[Push] Lỗi gửi push notification:', err);
  }
};
