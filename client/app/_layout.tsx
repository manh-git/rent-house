import { Stack, useRouter, useSegments, useRootNavigationState } from 'expo-router';
import { useEffect, useState } from 'react';
import { useAuth } from '@/store/authStore';
import { StyleSheet, Platform, KeyboardAvoidingView } from 'react-native';
import { connectSocket, disconnectSocket } from '@/utils/socket'; // IMPORT 2 HÀM NÀY
import { ReportFAB } from '@/components/ReportFAB';
import * as Notifications from 'expo-notifications';
import { registerForPushNotificationsAsync } from '@/utils/pushNotifications';
import { registerPushTokenAPI } from '@/store/appointment.service';
export default function RootLayout() {
  const { isLoggedIn, checkAuth, getUserInfor, user } = useAuth(); // Lấy thêm object user ra nếu cần
  const segments = useSegments();
  const router = useRouter();
  const navigationState = useRootNavigationState();
  const [isMounted, setIsMounted] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [isCheckingDB, setIsCheckingDB] = useState(false); 

  // 1. Kiểm tra Token cục bộ ngay khi ứng dụng khởi chạy.
  //    authReady CHỈ bật sau khi checkAuth xong: nếu bật sớm, guard sẽ đẩy
  //    người ĐÃ đăng nhập ra trang login trong lúc token còn đang được đọc.
  useEffect(() => {
    const initAuth = async () => {
      try {
        await checkAuth();
      } finally {
        setIsMounted(true);
        setAuthReady(true);
      }
    };
    initAuth();
  }, [checkAuth]);

  // 2. Xác thực sâu người dùng với Database 
  useEffect(() => {
    const verifyUserWithDB = async () => {
      if (isLoggedIn) {
        try {
          setIsCheckingDB(true);
          await getUserInfor(); 
        } catch (e) {
          console.log("User không hợp lệ dưới DB, Interceptor sẽ tự động xử lý logout.");
        } finally {
          setIsCheckingDB(false);
        }
      }
    };
    verifyUserWithDB();
  }, [isLoggedIn, getUserInfor]);

  // ── 💡 ĐOẠN THÊM MỚI: QUẢN LÝ SOCKET TOÀN CỤC CHUẨN XÁC ──────────────────
  useEffect(() => {
    // Nếu trạng thái là ĐÃ ĐĂNG NHẬP và ĐÃ CHECK XONG DATABASE (có thông tin user)
    if (isLoggedIn && !isCheckingDB) {
      console.log("[RootLayout] Đã đăng nhập xong xuôi -> Kích hoạt Socket lập tức!");
      connectSocket().catch((err) => {
        console.error("[RootLayout] Lỗi kết nối socket tự động:", err.message);
      });
    } 
    
    // Nếu trạng thái biến thành ĐÃ ĐĂNG XUẤT (isLoggedIn = false)
    if (!isLoggedIn) {
      console.log("[RootLayout] Trạng thái Đăng xuất / Chưa đăng nhập -> Chủ động hủy Socket ngầm.");
      disconnectSocket();
    }
  }, [isLoggedIn, isCheckingDB]); // Theo dõi sát sao trạng thái Login và tiến trình Check DB
  // ─────────────────────────────────────────────────────────────────────

  // ──  ĐĂNG KÝ PUSH TOKEN THIẾT BỊ (nhắc lịch xem phòng, ...) ─────────
  useEffect(() => {
    if (!isLoggedIn || isCheckingDB) return;
    registerForPushNotificationsAsync()
      .then((token) => {
        if (token) {
          registerPushTokenAPI(token).catch(() => {});
        }
      })
      .catch((err) => console.log('[Push] Không đăng ký được token:', err?.message));
  }, [isLoggedIn, isCheckingDB]);

  // ──  BẤM VÀO THÔNG BÁO TRÊN MÁY → MỞ ĐÚNG PHÒNG CHAT ───────────────
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as any;
      if (data?.conv_id) {
        router.push({
          pathname: '/message/[id]',
          params: {
            id: String(data.conv_id),
            ...(data.receiverId ? { receiverId: String(data.receiverId) } : {}),
            ...(data.receiverName ? { receiverName: String(data.receiverName) } : {}),
            ...(data.receiverAvatar ? { receiverAvatar: String(data.receiverAvatar) } : {}),
          },
        });
      }
    });
    return () => sub.remove();
  }, [router]);

  const isAdmin = user && (user.role === 3 || user.role === 5);

  // 3. Quản lý việc Điều hướng (Guard Routes)
useEffect(() => {
  // Phải chờ: layout đã mount + đã đọc xong token + navigator đã sẵn sàng.
  // Thiếu `isMounted`/`authReady` trong deps (bản cũ) khiến người chưa đăng nhập
  // vẫn xem được màn hình đầu tiên khi mở app nguội.
  if (!isMounted || !authReady || !navigationState?.key || isCheckingDB) return;

  const inAuthGroup = segments[0] === 'auth';
  const inAdminGroup = segments[0] === 'admin'; // Sửa lại: vì folder bạn là 'admin'
  const isPostDetail = segments[1] === 'post';
  const timeout = setTimeout(() => {
    if (!isLoggedIn ) {
      if(!inAuthGroup)
      router.replace('/auth/login');
    } 
    else {
      if ( inAuthGroup) {
      router.replace('/');
    }
    else if (isAdmin) {
      if (!inAdminGroup && !isPostDetail) {
          router.replace('/admin');
        }
    }
    else if (inAdminGroup && !isAdmin) {
      router.replace('/');
    }}
  }, 0);

  return () => clearTimeout(timeout);
}, [isMounted, authReady, isLoggedIn, segments, isAdmin, isCheckingDB, navigationState?.key, router]);

  if (!isMounted || !authReady || !navigationState?.key) {
    return null; 
  }
  
  return (
    <KeyboardAvoidingView 
      style={styles.container} 
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      // keyboardVerticalOffset giúp tránh trường hợp bị che mất header hoặc phần trên cùng
      keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0} 
    >
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: '#f4511e' },
        headerTintColor: '#fff',
        headerTitleStyle: { fontWeight: 'bold' },
        headerShown: false,
      }}
    >
      {/* Trang chủ và profile nằm trong group (main) nên không khai báo ở Stack gốc,
          khai báo sai tên sẽ sinh warning "No route named ... exists in nested children". */}
      <Stack.Screen name="auth/verify-otp" />
      <Stack.Screen name="auth/login" options={{ title: 'Đăng nhập' }} />
      <Stack.Screen name="auth/register" options={{ title: 'Đăng ký' }} />
      <Stack.Screen name="admin" />
      
    </Stack>
    {isLoggedIn && !isAdmin && <ReportFAB />}
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
