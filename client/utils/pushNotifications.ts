import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

// Hiển thị banner ngay cả khi app đang mở (foreground)
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/**
 * Xin quyền thông báo và lấy Expo Push Token của thiết bị.
 * Trả về null nếu thiết bị không hỗ trợ (vd: emulator) hoặc user từ chối quyền.
 */
export const registerForPushNotificationsAsync = async (): Promise<string | null> => {
  // Expo Go không có cấu hình push riêng của ứng dụng.
  if (Platform.OS === 'web' || Constants.executionEnvironment === 'storeClient') {
    return null;
  }

  if (!Device.isDevice) {
    console.log('[Push] Emulator/Simulator không hỗ trợ push token, bỏ qua.');
    return null;
  }

  // Android cần channel để notification hiện đúng kiểu
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('appointments', {
      name: 'Lịch xem phòng',
      importance: Notifications.AndroidImportance.MAX,
      sound: 'default',
      vibrationPattern: [0, 250, 250, 250],
    });
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let status = existingStatus;
  if (status !== 'granted') {
    status = (await Notifications.requestPermissionsAsync()).status;
  }
  if (status !== 'granted') {
    console.log('[Push] Người dùng từ chối quyền thông báo.');
    return null;
  }

  const projectId =
    Constants.expoConfig?.extra?.eas?.projectId ?? (Constants as any).easConfig?.projectId;

  // ── ANDROID: lấy thẳng FCM registration token ──────────────────────
  // Backend sẽ gửi trực tiếp qua Firebase Admin (không qua Expo Push Service).
  if (Platform.OS === 'android') {
    try {
      const deviceToken = await Notifications.getDevicePushTokenAsync();
      if (deviceToken?.data) {
        return String(deviceToken.data);
      }
    } catch (err: any) {
      console.log('[Push] Không lấy được FCM token, dự phòng qua Expo:', err?.message);
    }
  }

  // ── iOS (và Android dự phòng): dùng Expo Push Token như trước ──────
  const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  return token;
};
