import { Platform } from 'react-native';

// Android/iOS không truy cập được "localhost" của máy dev, nên cần URL mà thiết bị gọi tới được.
// Đặt EXPO_PUBLIC_API_URL trong client/.env (xem .env.example) để trỏ tới backend thật.
const DEFAULT_WEB_URL = 'http://localhost:3000';
const DEFAULT_NATIVE_URL = 'https://wildcard-euphemism-repeater.ngrok-free.dev';

const configured = process.env.EXPO_PUBLIC_API_URL?.trim();

export const API_BASE_URL =
  configured || (Platform.OS === 'web' ? DEFAULT_WEB_URL : DEFAULT_NATIVE_URL);

// ngrok free chèn trang cảnh báo cho request không phải browser → phải gửi header này.
export const IS_NGROK = /ngrok/i.test(API_BASE_URL);
