import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

// ─── TYPES ────────────────────────────────────────────────────────────────────
export interface ViewingAppointment {
  appointment_id: number;
  conv_id: number;
  room_id?: number | null;
  requester_id: number;
  host_id: number;
  scheduled_at: string;
  note?: string | null;
  status: 'pending' | 'confirmed' | 'declined' | 'cancelled' | 'completed';
  reminder_sent?: boolean;
}

export type AppointmentAction = 'confirm' | 'decline' | 'cancel' | 'complete';

interface Props {
  appointment: ViewingAppointment;
  myId: number;
  onAction: (appointmentId: number, action: AppointmentAction) => void;
}

// ─── META TRẠNG THÁI ─────────────────────────────────────────────────────────
const STATUS_META: Record<string, { label: string; color: string; bg: string; icon: string }> = {
  pending:   { label: 'Chờ xác nhận', color: '#F59E0B', bg: '#FFFBEB'},
  confirmed: { label: 'Đã xác nhận',  color: '#10B981', bg: '#ECFDF5'},
  declined:  { label: 'Đã từ chối',   color: '#EF4444', bg: '#FEF2F2' },
  cancelled: { label: 'Đã hủy',       color: '#6B7280', bg: '#F3F4F6'},
  completed: { label: 'Đã xem phòng', color: '#3B82F6', bg: '#EFF6FF'},
};

const formatSchedule = (iso: string) => {
  const d = new Date(iso);
  const time = `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
  const date = `${d.getDate().toString().padStart(2, '0')}/${(d.getMonth() + 1).toString().padStart(2, '0')}/${d.getFullYear()}`;
  return { time, date };
};

// ─── COMPONENT ────────────────────────────────────────────────────────────────
export default function AppointmentCard({ appointment, myId, onAction }: Props) {
  const meta = STATUS_META[appointment.status] ?? STATUS_META.pending;
  const { time, date } = formatSchedule(appointment.scheduled_at);
  const isHost = myId === appointment.host_id;
  const isRequester = myId === appointment.requester_id;

  return (
    <View style={styles.card}>
      {/* Header */}
      <View style={styles.headerRow}>
        <View style={styles.iconBox}>
          <Ionicons name="calendar" size={18} color="#4F46E5" />
        </View>
        <Text style={styles.headerTitle}>Lịch xem phòng</Text>
        <View style={[styles.statusChip, { backgroundColor: meta.bg }]}>
          <Ionicons name={meta.icon as any} size={12} color={meta.color} />
          <Text style={[styles.statusText, { color: meta.color }]}>{meta.label}</Text>
        </View>
      </View>

      {/* Thời gian */}
      <View style={styles.timeRow}>
        <Text style={styles.timeBig}>{time}</Text>
        <Text style={styles.dateText}>{date}</Text>
      </View>

      {/* Ghi chú */}
      {!!appointment.note && (
        <View style={styles.noteBox}>
          <Ionicons name="chatbox-ellipses-outline" size={13} color="#6B7280" />
          <Text style={styles.noteText} numberOfLines={3}>{appointment.note}</Text>
        </View>
      )}

      {/* Vai trò */}
      <Text style={styles.roleHint}>
        {isHost ? 'Bạn là chủ phòng' : isRequester ? 'Bạn là người đặt lịch' : ''}
      </Text>

      {/* Hàng nút hành động */}
      {appointment.status === 'pending' && (
        <View style={styles.btnRow}>
          {isHost ? (
            <>
              <TouchableOpacity
                style={[styles.btn, styles.btnPrimary]}
                onPress={() => onAction(appointment.appointment_id, 'confirm')}
                activeOpacity={0.85}
              >
                <Ionicons name="checkmark" size={16} color="#fff" />
                <Text style={styles.btnPrimaryText}>Xác nhận</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btn, styles.btnDanger]}
                onPress={() => onAction(appointment.appointment_id, 'decline')}
                activeOpacity={0.85}
              >
                <Ionicons name="close" size={16} color="#EF4444" />
                <Text style={styles.btnDangerText}>Từ chối</Text>
              </TouchableOpacity>
            </>
          ) : (
            <TouchableOpacity
              style={[styles.btn, styles.btnGhost]}
              onPress={() => onAction(appointment.appointment_id, 'cancel')}
              activeOpacity={0.85}
            >
              <Ionicons name="ban-outline" size={15} color="#6B7280" />
              <Text style={styles.btnGhostText}>Hủy lịch hẹn</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {appointment.status === 'confirmed' && (
        <View style={styles.btnRow}>
          {isHost && (
            <TouchableOpacity
              style={[styles.btn, styles.btnPrimary]}
              onPress={() => onAction(appointment.appointment_id, 'complete')}
              activeOpacity={0.85}
            >
              <Ionicons name="home-outline" size={15} color="#fff" />
              <Text style={styles.btnPrimaryText}>Đã xem phòng</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={[styles.btn, styles.btnGhost]}
            onPress={() => onAction(appointment.appointment_id, 'cancel')}
            activeOpacity={0.85}
          >
            <Ionicons name="ban-outline" size={15} color="#6B7280" />
            <Text style={styles.btnGhostText}>Hủy lịch hẹn</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

// ─── STYLES ───────────────────────────────────────────────────────────────────
const styles = StyleSheet.create({
  card: {
    width: 260,
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 6,
    elevation: 2,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconBox: {
    width: 30, height: 30, borderRadius: 9, backgroundColor: '#EEF2FF',
    justifyContent: 'center', alignItems: 'center',
  },
  headerTitle: { flex: 1, fontSize: 14, fontWeight: '700', color: '#111' },
  statusChip: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    paddingHorizontal: 7, paddingVertical: 3, borderRadius: 999,
  },
  statusText: { fontSize: 10, fontWeight: '700' },
  timeRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginTop: 10 },
  timeBig: { fontSize: 22, fontWeight: '800', color: '#4F46E5' },
  dateText: { fontSize: 13, color: '#6B7280', fontWeight: '500' },
  noteBox: {
    flexDirection: 'row', gap: 5, marginTop: 8,
    backgroundColor: '#F9FAFB', borderRadius: 8, padding: 8,
  },
  noteText: { flex: 1, fontSize: 12, color: '#4B5563', lineHeight: 16 },
  roleHint: { fontSize: 11, color: '#9CA3AF', marginTop: 8 },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  btn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 4, paddingVertical: 9, borderRadius: 10,
  },
  btnPrimary: { backgroundColor: '#4F46E5' },
  btnPrimaryText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  btnDanger: { backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA' },
  btnDangerText: { color: '#EF4444', fontSize: 13, fontWeight: '700' },
  btnGhost: { backgroundColor: '#F3F4F6' },
  btnGhostText: { color: '#6B7280', fontSize: 13, fontWeight: '700' },
});
