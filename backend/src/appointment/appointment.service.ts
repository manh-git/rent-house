import { PrismaClient, Prisma, type Notifications } from '@prisma/client';
import { io } from '../index.js';
import { sendPushToUser } from '../notification/push.service.js';
import { flushToDB } from '../conversation/conversation.handle.js';

const prisma = new PrismaClient();

// ─── HELPERS ─────────────────────────────────────────────────────────────
const formatVNTime = (d: Date) =>
  d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Asia/Ho_Chi_Minh',
  });

const MIN_LEAD_TIME_MS = 5 * 60 * 1000; // Phải đặt trước ít nhất 5 phút
const MIN_APPOINTMENT_GAP_MS = 15 * 60 * 1000;

type Participant = { user_id: number; full_name: string | null; avatar_url: string | null };

// Lấy 2 thành viên của hội thoại (để đưa thông tin người đối thoại vào push data)
const getParticipants = async (convId: number) => {
  const conv = await prisma.conversations.findUnique({
    where: { conv_id: convId },
    include: {
      user1: { select: { user_id: true, full_name: true, avatar_url: true } },
      user2: { select: { user_id: true, full_name: true, avatar_url: true } },
    },
  });
  return conv;
};

const partnerOf = (conv: { user1: Participant; user2: Participant }, userId: number): Participant =>
  conv.user1.user_id === userId ? conv.user2 : conv.user1;

// Data kèm theo push để app mở đúng phòng chat với đúng người đối thoại
const buildNavData = (
  partner: Participant | null,
  convId: number,
  appointmentId: number,
  type: string,
): Prisma.InputJsonObject => ({
  conv_id: convId,
  appointment_id: appointmentId,
  type,
  ...(partner && {
    receiverId: String(partner.user_id),
    receiverName: partner.full_name ?? '',
    receiverAvatar: partner.avatar_url ?? '',
  }),
});

type AppointmentNotice = Pick<Notifications, 'user_id' | 'type' | 'title' | 'body'> & {
  data: Prisma.InputJsonObject;
};

async function publishAppointmentNotice(notice: Notifications, data: Prisma.InputJsonObject) {
  io.to(`user_${notice.user_id}`).emit('new_notification', notice);
  await sendPushToUser(notice.user_id, notice.title, notice.body, data);
}

// ─── TẠO LỊCH HẸN XEM PHÒNG ──────────────────────────────────────────────
export const createAppointment = async (
  userId: number,
  data: { convId: number; roomId?: number; scheduledAt: string; note?: string },
) => {
  const convId = Number(data.convId);
  if (!convId || isNaN(convId)) throw new Error('Mã hội thoại không hợp lệ!');

  const conv = await prisma.conversations.findUnique({ where: { conv_id: convId } });
  if (!conv) throw new Error('Cuộc hội thoại không tồn tại!');
  if (userId !== conv.user1_id && userId !== conv.user2_id) {
    throw new Error('Bạn không thuộc cuộc hội thoại này!');
  }

  const scheduledAt = new Date(data.scheduledAt);
  if (isNaN(scheduledAt.getTime())) throw new Error('Thời gian hẹn không hợp lệ!');
  if (scheduledAt.getTime() < Date.now() + MIN_LEAD_TIME_MS) {
    throw new Error('Vui lòng chọn thời gian cách hiện tại ít nhất 5 phút!');
  }

  const note = data.note?.trim() || null;
  if (note && note.length > 500) throw new Error('Ghi chú quá dài (tối đa 500 ký tự)!');

  // roomId (nếu có) phải tồn tại
  let roomId: number | null = null;
  if (data.roomId) {
    const room = await prisma.rooms.findUnique({ where: { room_id: Number(data.roomId) } });
    if (!room) throw new Error('Phòng trọ không tồn tại!');
    roomId = room.room_id;
  }

  const otherId = userId === conv.user1_id ? conv.user2_id : conv.user1_id;
  const conflictWindowStart = new Date(scheduledAt.getTime() - MIN_APPOINTMENT_GAP_MS);
  const conflictWindowEnd = new Date(scheduledAt.getTime() + MIN_APPOINTMENT_GAP_MS);

  // Ép flush tin nhắn đang buffer trong Redis xuống DB trước,
  // để tin nhắn card lịch hẹn không bị chèn lộn thứ tự.
  await flushToDB(conv.conv_id);

  const requester = await prisma.users.findUnique({
    where: { user_id: userId },
    select: { user_id: true, full_name: true, avatar_url: true },
  });
  const { appointment, msg, notice, navData } = await prisma.$transaction(async (tx) => {
    // Lock both participants in the same order, including requests from other conversations.
    await tx.$queryRaw`
      SELECT user_id FROM "Users"
      WHERE user_id IN (${userId}, ${otherId})
      ORDER BY user_id
      FOR NO KEY UPDATE
    `;
    const conflict = await tx.viewingAppointments.findFirst({
      where: {
        status: { in: ['pending', 'confirmed'] },
        scheduled_at: { gt: conflictWindowStart, lt: conflictWindowEnd },
        OR: [
          { requester_id: { in: [userId, otherId] } },
          { host_id: { in: [userId, otherId] } },
        ],
      },
      select: { appointment_id: true },
    });
    if (conflict) {
      throw new Error('Người đề xuất hoặc người nhận có lịch xem phòng cách giờ đã chọn dưới 15 phút. Vui lòng chọn giờ khác!');
    }

    const appointment = await tx.viewingAppointments.create({
      data: {
        conv_id: conv.conv_id,
        room_id: roomId,
        requester_id: userId,
        host_id: otherId,
        scheduled_at: scheduledAt,
        note,
        status: 'pending',
      },
    });
    const msg = await tx.messages.create({
      data: {
        conv_id: conv.conv_id,
        sender_id: userId,
        message_text: 'Đã gửi lời mời đặt lịch xem phòng',
        message_type: 'appointment',
        appointment_id: appointment.appointment_id,
      },
    });
    await tx.conversations.update({
      where: { conv_id: conv.conv_id },
      data: { last_message_at: msg.sent_at },
    });
    const navData = buildNavData(requester, conv.conv_id, appointment.appointment_id, 'appointment_created');
    const notice = await tx.notifications.create({
      data: {
        user_id: otherId,
        type: 'appointment_created',
        title: '📅 Lịch xem phòng mới',
        body: `${requester?.full_name ?? 'Người dùng'} muốn xem phòng lúc ${formatVNTime(scheduledAt)}`,
        data: navData,
      },
    });
    return { appointment, msg, notice, navData };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });

  const payload = {
    msg_id: msg.msg_id,
    conv_id: conv.conv_id,
    sender_id: userId,
    message_text: msg.message_text,
    message_type: 'appointment',
    appointment,
    sent_at: msg.sent_at.toISOString(),
    is_read: false,
  };

  // Realtime cho cả 2 người trong phòng chat
  io.to(`room_${conv.conv_id}`).emit('receive_message', payload);
  io.to(`user_${otherId}`).emit('receive_notification', payload);

  await publishAppointmentNotice(notice, navData);

  return { code: 1000, message: 'Đã gửi lời mời đặt lịch xem phòng!', data: appointment };
};

// ─── XÁC NHẬN / TỪ CHỐI / HỦY / HOÀN THÀNH ───────────────────────────────
export const updateAppointmentStatus = async (
  userId: number,
  appointmentId: number,
  action: 'confirm' | 'decline' | 'cancel' | 'complete',
) => {
  if (!appointmentId || isNaN(appointmentId)) throw new Error('Mã lịch hẹn không hợp lệ!');

  const appt = await prisma.viewingAppointments.findUnique({
    where: { appointment_id: appointmentId },
  });
  if (!appt) throw new Error('Lịch hẹn không tồn tại!');
  if (userId !== appt.requester_id && userId !== appt.host_id) {
    throw new Error('Bạn không có quyền thao tác lịch hẹn này!');
  }

  const isHost = userId === appt.host_id;
  let status = appt.status;

  if (action === 'confirm' || action === 'decline') {
    if (!isHost) throw new Error('Chỉ chủ phòng mới có thể xác nhận hoặc từ chối!');
    if (appt.status !== 'pending') throw new Error('Lịch hẹn không còn ở trạng thái chờ xác nhận!');
    status = action === 'confirm' ? 'confirmed' : 'declined';
  } else if (action === 'cancel') {
    if (!['pending', 'confirmed'].includes(appt.status)) {
      throw new Error('Không thể hủy lịch hẹn này!');
    }
    status = 'cancelled';
  } else if (action === 'complete') {
    if (!isHost) throw new Error('Chỉ chủ phòng mới có thể đánh dấu đã xem phòng!');
    if (appt.status !== 'confirmed') throw new Error('Lịch hẹn chưa được xác nhận!');
    status = 'completed';
  } else {
    throw new Error('Hành động không hợp lệ!');
  }

  // Thông báo gửi cho người còn lại trong hội thoại.
  const otherId = userId === appt.requester_id ? appt.host_id : appt.requester_id;
  const titles: Record<string, string> = {
    confirmed: '✅ Lịch xem phòng đã được xác nhận',
    declined: '❌ Lịch xem phòng đã bị từ chối',
    cancelled: '🗑️ Lịch xem phòng đã bị hủy',
    completed: '🏠 Lịch xem phòng đã hoàn thành',
  };
  const convWithUsers = await getParticipants(appt.conv_id);
  const actor = convWithUsers
    ? partnerOf(convWithUsers, otherId) // Người thực hiện hành động = đối tác của người nhận
    : await prisma.users.findUnique({
        where: { user_id: userId },
        select: { user_id: true, full_name: true, avatar_url: true },
      });

  const navData = { ...buildNavData(actor, appt.conv_id, appointmentId, 'appointment_updated'), status };
  const [updated, notice] = await prisma.$transaction([
    prisma.viewingAppointments.update({
      where: { appointment_id: appointmentId, status: appt.status },
      data: { status },
    }),
    prisma.notifications.create({
      data: {
        user_id: otherId,
        type: 'appointment_updated',
        title: titles[status] ?? 'Cập nhật lịch xem phòng',
        body: `Lịch hẹn lúc ${formatVNTime(appt.scheduled_at)}`,
        data: navData,
      },
    }),
  ]);
  io.to(`room_${appt.conv_id}`).emit('appointment_updated', { appointment: updated });
  await publishAppointmentNotice(notice, navData);

  return { code: 1000, message: 'Cập nhật lịch hẹn thành công!', data: updated };
};

// ─── LẤY DANH SÁCH LỊCH HẸN CỦA HỘI THOẠI ───────────────────────────────
export const getAppointmentsByConv = async (userId: number, convId: number) => {
  const conv = await prisma.conversations.findUnique({ where: { conv_id: convId } });
  if (!conv) throw new Error('Cuộc hội thoại không tồn tại!');
  if (userId !== conv.user1_id && userId !== conv.user2_id) {
    throw new Error('Bạn không có quyền xem lịch hẹn của hội thoại này!');
  }

  const appointments = await prisma.viewingAppointments.findMany({
    where: { conv_id: convId, status: { notIn: ['cancelled', 'declined'] } },
    orderBy: { scheduled_at: 'asc' },
  });

  return { code: 1000, message: 'Lấy danh sách lịch hẹn thành công!', data: appointments };
};

// ─── NHẮC LỊCH SẮP TỚI (dùng cho cron server) ────────────────────────────
/**
 * Quét các lịch hẹn đã xác nhận trong khoảng [now, now + minutesBefore]
 * và lưu thông báo nhắc cho cả hai bên trước khi gửi push.
 */
export const sendUpcomingReminders = async (minutesBefore = 30) => {
  const now = new Date();
  const until = new Date(now.getTime() + minutesBefore * 60 * 1000);

  const due = await prisma.viewingAppointments.findMany({
    where: {
      status: 'confirmed',
      reminder_sent: false,
      scheduled_at: { gte: now, lte: until },
    },
  });

  let reminded = 0;
  for (const appt of due) {
    const timeStr = formatVNTime(appt.scheduled_at);
    const convWithUsers = await getParticipants(appt.conv_id);

    const requester = convWithUsers
      ? partnerOf(convWithUsers, appt.host_id)
      : await prisma.users.findUnique({
          where: { user_id: appt.requester_id },
          select: { user_id: true, full_name: true, avatar_url: true },
        });
    const host = convWithUsers
      ? partnerOf(convWithUsers, appt.requester_id)
      : await prisma.users.findUnique({
          where: { user_id: appt.host_id },
          select: { user_id: true, full_name: true, avatar_url: true },
        });

    const type = 'appointment_reminder';
    const reminders: AppointmentNotice[] = [
      {
        user_id: appt.requester_id,
        type,
        title: '⏰ Sắp đến giờ xem phòng',
        body: `Bạn có lịch xem phòng lúc ${timeStr}`,
        data: buildNavData(host, appt.conv_id, appt.appointment_id, type),
      },
      {
        user_id: appt.host_id,
        type,
        title: '⏰ Sắp có khách xem phòng',
        body: `Bạn có khách hẹn xem phòng lúc ${timeStr}`,
        data: buildNavData(requester, appt.conv_id, appt.appointment_id, type),
      },
    ];
    const notices = await prisma.$transaction(async (tx) => {
      // Chỉ một lượt cron có thể đổi cờ và ghi hai thông báo.
      const claimed = await tx.viewingAppointments.updateMany({
        where: {
          appointment_id: appt.appointment_id,
          status: 'confirmed',
          reminder_sent: false,
          scheduled_at: { gte: new Date(), lte: until },
        },
        data: { reminder_sent: true },
      });
      if (claimed.count === 0) return [];
      return Promise.all(reminders.map((data) => tx.notifications.create({ data })));
    });
    if (!notices.length) continue;
    reminded++;
    await Promise.all(notices.map((notice, index) => publishAppointmentNotice(notice, reminders[index]!.data)));
  }

  return reminded;
};
