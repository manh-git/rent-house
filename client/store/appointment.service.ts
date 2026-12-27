import { Platform } from 'react-native';
import { API } from './authStore';

// ─── LỊCH HẸN XEM PHÒNG ──────────────────────────────────────────────

export const createAppointmentAPI = async (payload: {
  convId: number;
  roomId?: number;
  scheduledAt: string; // ISO string
  note?: string;
}) => {
  try {
    const response = await API.post('/appointment', payload);
    return response.data;
  } catch (error: any) {
    console.error('Lỗi tạo lịch hẹn xem phòng:', error?.response?.data || error.message);
    throw error;
  }
};

export const updateAppointmentStatusAPI = async (
  appointmentId: number,
  action: 'confirm' | 'decline' | 'cancel' | 'complete',
) => {
  try {
    const response = await API.patch(`/appointment/${appointmentId}/status`, { action });
    return response.data;
  } catch (error: any) {
    console.error('Lỗi cập nhật lịch hẹn:', error?.response?.data || error.message);
    throw error;
  }
};

export const getAppointmentsByConvAPI = async (convId: number) => {
  try {
    const response = await API.get(`/appointment/conv/${convId}`);
    return response.data;
  } catch (error: any) {
    console.error('Lỗi lấy danh sách lịch hẹn:', error?.response?.data || error.message);
    throw error;
  }
};

// ─── PUSH TOKEN THIẾT BỊ ─────────────────────────────────────────────

export const registerPushTokenAPI = async (token: string) => {
  try {
    const response = await API.post('/notification/register-token', {
      token,
      platform: Platform.OS,
    });
    return response.data;
  } catch (error: any) {
    console.error('Lỗi đăng ký push token:', error?.response?.data || error.message);
    throw error;
  }
};
