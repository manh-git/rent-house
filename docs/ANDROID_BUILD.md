# Build & kiểm thử trên Android

Tài liệu ghi lại cách build app Expo (React Native) trong `client/` lên Android và các
điểm cần biết khi kiểm thử trên máy thật/emulator.

## 1. Cấu hình URL backend

Code lấy URL backend từ `client/config/api-base.ts`:

| Nền tảng | Giá trị dùng |
|---|---|
| Web | `EXPO_PUBLIC_API_URL` nếu có, ngược lại `http://localhost:3000` |
| Android/iOS | `EXPO_PUBLIC_API_URL` nếu có, ngược lại URL ngrok mặc định trong code |

Đặt biến trong `client/.env` (xem mẫu `client/.env.example`):

```bash
# Emulator Android gọi về máy dev
EXPO_PUBLIC_API_URL=http://10.0.2.2:3000

# Máy thật cùng Wi-Fi
EXPO_PUBLIC_API_URL=http://192.168.1.10:3000

# Qua tunnel (khuyến nghị, https)
EXPO_PUBLIC_API_URL=https://<ten-tunnel>.ngrok-free.dev
```

Giá trị được nhúng vào bundle lúc build, **đổi xong phải build lại** (hoặc restart Metro
với `--clear` khi chạy dev).

> `localhost` không dùng được trên Android: đó là localhost của điện thoại.
> Emulator của Android Studio ánh xạ `10.0.2.2` về máy host.

## 2. Build

```powershell
cd client\android
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"   # JDK 21, không dùng JDK 23
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"

# APK debug (development build, có expo-dev-client)
\.\gradlew.bat :app:assembleDebug

# APK release (JS bundle nhúng sẵn, chạy độc lập)
\.\gradlew.bat :app:assembleRelease

# Chỉ build cho 1 ABI cho nhanh / nhẹ (emulator x86_64)
\.\gradlew.bat :app:assembleRelease -PreactNativeArchitectures=x86_64
```

Kết quả: `client\android\app\build\outputs\apk\{debug,release}\`.

`client/android/` đang nằm trong `.gitignore` (sinh bằng `expo prebuild`), nên khi build
trên EAS/CI thì thư mục này được tạo lại từ `app.json`.

### Debug khác Release

| | `assembleDebug` | `assembleRelease` |
|---|---|---|
| JS | Tải từ Metro (không nhúng bundle) | Bundle Hermes nhúng trong APK |
| Mở app | Vào **Expo Dev Launcher**, phải có `npx expo start` | Vào thẳng app |
| HTTP (cleartext) | Cho phép (`usesCleartextTraffic=true` ở manifest debug) | **Chặn** |
| Ký | debug.keystore | debug.keystore (mặc định template) |

Vì `expo-dev-client` có trong dependencies, APK debug **không** phải app hoàn chỉnh —
đây là hành vi đúng, không phải lỗi. Muốn APK cài trực tiếp thì build release
(hoặc EAS profile `preview` trong `eas.json`).

### Lưu ý HTTP ở bản release

Bản release không cho phép gọi `http://` (network security policy của Android), nên
`http://10.0.2.2:3000` chỉ hoạt động ở bản debug. Với bản release, dùng URL `https://`
(tunnel hoặc server thật). Nếu buộc phải dùng HTTP nội bộ, thêm plugin
`expo-build-properties` với `android.usesCleartextTraffic: true` — chỉ nên làm cho bản
nội bộ, không dùng cho bản phát hành.

## 3. Chạy trên emulator

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
& "$env:ANDROID_HOME\emulator\emulator.exe" -avd <ten-avd> -no-window -gpu swiftshader_indirect
adb install -r client\android\app\build\outputs\apk\release\app-release.apk
adb shell am start -n com.anh125.myroommateapp/.MainActivity
```

- Emulator dùng GPU phần mềm (`swiftshader`) rất chậm: lần mở đầu có thể bị ANR
  “failed to complete startup” (cả System UI cũng ANR). Chạy
  `adb shell cmd package compile -m speed -f com.anh125.myroommateapp` để AOT compile
  rồi mở lại; lần hai thường mượt.
- APK fat (4 ABI) ~215 MB, APK 1 ABI ~50–75 MB. Phân vùng `/data` của AVD mặc định 6 GB
  nên cài APK fat có thể lỗi `INSTALL_FAILED_INSUFFICIENT_STORAGE`.
- Xem log JS: `adb logcat -s ReactNativeJS`.

## 4. Kiểm tra sức khoẻ project

```powershell
cd client
npx expo-doctor
npx expo export --platform android   # kiểm tra bundle JS/imports
```

Trạng thái ghi nhận (đã kiểm tra):

- `expo export --platform android` OK, bundle Hermes ~3 MB.
- `expo-doctor` báo 2 nhóm lỗi **chưa xử lý**:
  - Trùng native module `expo-crypto` (15.0.8 ở root và 15.0.9 lồng trong `expo-auth-session`).
  - Lệch phiên bản so với Expo SDK 54 (`expo` 54.0.33 → ~54.0.37, `expo-constants`,
    `expo-crypto`, `expo-font`, `expo-router`, `react-native-webview` 13.16.1 → 13.15.0).
  - Cách xử lý: `npx expo install --fix` rồi `npm dedupe`, sau đó build lại và kiểm tra.
- `client/android` (prebuilt) không có `google-services.json` và không áp dụng plugin
  Google Services, nên **push notification (FCM) không hoạt động ở bản build local**;
  build qua EAS/prebuild sẽ tự thêm từ `app.json`. Thông báo cục bộ vẫn chạy.
- Trên emulator, code đã bỏ qua push token (`[Push] Emulator/Simulator không hỗ trợ`).

## 5. Những gì đã kiểm chứng trên Android

- Build `assembleDebug` và `assembleRelease` thành công (Gradle 8.14.3, AGP, JDK 21).
- APK release cài và chạy độc lập: mở app → màn hình Đăng nhập (guard chặn khách) →
  đăng nhập → trang chủ tải dữ liệu thật → ô tìm kiếm trả về
  “Trong bán kính 3 km quanh Đại học Bách Khoa Hà Nội (mặc định)” kèm “cách 280 m”.
- Gọi API qua HTTPS (ngrok) thành công; gọi `http://10.0.2.2:3000` ở bản release thất bại
  đúng như chính sách cleartext ở trên.
- Không còn warning `No route named "<route>" exists in nested children` sau khi bỏ các
  `Stack.Screen` khai báo sai tên trong `client/app/_layout.tsx`.

## 6. Bản đồ (Leaflet + OSM trong WebView)

`client/components/OSMMapView.tsx` render bản đồ bằng Leaflet trong `iframe` (web) hoặc
`WebView` (native). Danh sách tile server dùng được **không cần API key**:

| Thứ tự | Tile server | Ghi chú |
|---|---|---|
| 1 | `{s}.tile.openstreetmap.de` | Nhanh, ổn định |
| 2 | `server.arcgisonline.com` (Esri) | Dự phòng |
| 3 | `{s}.tile.opentopomap.org` | Dự phòng cuối |

- `basemaps.cartocdn.com` **không còn dùng được**: từ 2025 trả tile in chữ
  `KEY REQUIRED` khi không có API key → bản đồ trắng.
- `tile.openstreetmap.org` bị chặn DNS ở nhiều mạng VN (curl trả mã 000).
- Component tự đổi provider khi gặp 3 `tileerror`, hoặc khi 8 giây không có tile nào tải
  xong (trường hợp bị chặn âm thầm). Hết cả 3 provider thì hiện khối “Không tải được bản
  đồ” kèm toạ độ + link Google Maps.
- Luôn có nút **Google Maps ↗** ở góc trên bên phải bản đồ để mở vị trí bằng app ngoài.
