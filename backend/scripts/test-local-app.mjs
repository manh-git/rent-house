import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { PrismaClient } from '@prisma/client';

// Credentials are passed at runtime. Only localhost is used and no token is printed.
const accounts = JSON.parse(process.env.LOCAL_APP_TEST_ACCOUNTS ?? '[]');
const base = 'http://127.0.0.1:3000';
const prisma = new PrismaClient();
const requireClient = createRequire(new URL('../../client/package.json', import.meta.url));
const { io } = requireClient('socket.io-client');
const signedIn = [];
const totals = { pass: 0, fail: 0, skip: 0 };

async function check(name, fn) {
  try {
    const message = await fn();
    totals.pass++;
    console.log(`PASS | ${name}${message ? ` | ${message}` : ''}`);
    return true;
  } catch (error) {
    totals.fail++;
    console.log(`FAIL | ${name} | ${error.message}`);
    return false;
  }
}

function skip(name, reason) {
  totals.skip++;
  console.log(`SKIP | ${name} | ${reason}`);
}

async function request(path, { token, method = 'GET', body, status = 200 } = {}) {
  const response = await fetch(base + path, {
    method,
    redirect: 'manual',
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, status, `${method} ${path}: HTTP ${response.status}, expected ${status}`);
  return response.json();
}

function waitFor(socket, event, predicate, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const listener = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      socket.off(event, listener);
      reject(new Error(`Không nhận sự kiện ${event}`));
    }, timeout);
    socket.on(event, listener);
  });
}

async function testAppointment() {
  let participants;
  for (const tenant of signedIn.filter((a) => a.role === 1)) {
    for (const host of signedIn.filter((a) => a.role === 2)) {
      const noPushTokens = await prisma.pushTokens.count({
        where: { user_id: { in: [tenant.id, host.id] } },
      }) === 0;
      const existing = await prisma.conversations.count({
        where: {
          OR: [
            { user1_id: tenant.id, user2_id: host.id },
            { user1_id: host.id, user2_id: tenant.id },
          ],
        },
      });
      if (noPushTokens && existing === 0) {
        participants = { tenant, host };
        break;
      }
    }
    if (participants) break;
  }
  if (!participants) {
    skip('Lịch hẹn E2E', 'Không có cặp tài khoản tách biệt hội thoại và không đăng ký push');
    return;
  }

  const { tenant, host } = participants;
  const fixture = await prisma.conversations.create({
    data: { user1_id: Math.min(tenant.id, host.id), user2_id: Math.max(tenant.id, host.id) },
  });
  const convId = fixture.conv_id;
  const socket = io(base, { auth: { token: host.token }, transports: ['websocket'], reconnection: false });
  const inBox = async (account, type, appointmentId, status) => {
    const result = await request('/notification', { token: account.token });
    return result.data.filter((item) =>
      item.type === type && item.data?.appointment_id === appointmentId &&
      (status === undefined || item.data.status === status));
  };
  try {
    await check('Socket.IO kết nối với tài khoản chủ phòng', async () => {
      if (!socket.connected) await waitFor(socket, 'connect', () => true);
    });
    const create = (delayMinutes, status = 200) => request('/appointment', {
      token: tenant.token, method: 'POST', status,
      body: { convId, scheduledAt: new Date(Date.now() + delayMinutes * 60000).toISOString(), note: 'LOCAL-QA' },
    });
    const change = (id, account, action, status = 200) => request(`/appointment/${id}/status`, {
      token: account.token, method: 'PATCH', body: { action }, status,
    });

    await check('Lịch hẹn từ chối giờ quá gần', () => create(1, 400).then(() => undefined));
    let appointment;
    await check('Tạo lịch pending và chủ phòng nhận sự kiện realtime', async () => {
      const event = waitFor(socket, 'receive_notification',
        (payload) => payload?.conv_id === convId && payload?.message_type === 'appointment');
      const inboxEvent = waitFor(socket, 'new_notification',
        (payload) => payload?.type === 'appointment_created' && payload?.data?.conv_id === convId);
      const [result, notification, inboxNotice] = await Promise.all([create(10), event, inboxEvent]);
      appointment = result.data;
      assert.equal(appointment.status, 'pending');
      assert.equal(notification.appointment.appointment_id, appointment.appointment_id);
      const notices = await inBox(host, 'appointment_created', appointment.appointment_id);
      assert.equal(notices.length, 1);
      assert.equal(notices[0].notif_id, inboxNotice.notif_id);
      assert.equal(notices[0].data.receiverId, String(tenant.id));
      await request(`/notification/read/${notices[0].notif_id}/`, { token: host.token, method: 'PATCH' });
      const [readNotice] = await inBox(host, 'appointment_created', appointment.appointment_id);
      assert.equal(readNotice.is_read, true);
    });
    if (!appointment) return;
    const id = appointment.appointment_id;
    await check('Người đề xuất không thể tự xác nhận', () => change(id, tenant, 'confirm', 400).then(() => undefined));
    await check('Chủ phòng thấy lịch trong hội thoại và xác nhận', async () => {
      const list = await request(`/appointment/conv/${convId}`, { token: host.token });
      assert.ok(list.data.some((item) => item.appointment_id === id));
      const updated = await change(id, host, 'confirm');
      assert.equal(updated.data.status, 'confirmed');
      const notices = await inBox(tenant, 'appointment_updated', id, 'confirmed');
      assert.equal(notices.length, 1);
      assert.equal(notices[0].data.receiverId, String(host.id));
    });
    await check('Cron chọn lịch đã xác nhận trong cửa sổ nhắc', async () => {
      for (let i = 0; i < 34; i++) {
        const row = await prisma.viewingAppointments.findUnique({ where: { appointment_id: id } });
        if (row?.reminder_sent) {
          for (const [account, partner] of [[tenant, host], [host, tenant]]) {
            const notices = await inBox(account, 'appointment_reminder', id);
            assert.equal(notices.length, 1, 'Mỗi bên phải có đúng một thông báo nhắc');
            assert.equal(notices[0].data.receiverId, String(partner.id));
            assert.equal(notices[0].data.conv_id, convId);
          }
          return 'Đã thấy lời nhắc riêng trong hộp thông báo của cả hai bên';
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      assert.fail('Cron chưa đánh dấu sau 68 giây');
    });
    await check('Hoàn thành lịch đã xác nhận', async () => {
      assert.equal((await change(id, host, 'complete')).data.status, 'completed');
      assert.equal((await inBox(tenant, 'appointment_updated', id, 'completed')).length, 1);
    });
    for (const [action, status, account] of [['decline', 'declined', host], ['cancel', 'cancelled', tenant]]) {
      await check(`Chuyển lịch sang ${status}`, async () => {
        const pending = await create(120);
        assert.equal((await change(pending.data.appointment_id, account, action)).data.status, status);
        const recipient = account.id === host.id ? tenant : host;
        assert.equal((await inBox(recipient, 'appointment_updated', pending.data.appointment_id, status)).length, 1);
      });
    }
  } finally {
    socket.disconnect();
    // Only remove records created in this test conversation.
    await prisma.$transaction([
      prisma.notifications.deleteMany({
        where: {
          user_id: { in: [tenant.id, host.id] },
          type: { in: ['appointment_created', 'appointment_updated', 'appointment_reminder'] },
          data: { path: ['conv_id'], equals: convId },
        },
      }),
      prisma.messages.deleteMany({ where: { conv_id: convId } }),
      prisma.viewingAppointments.deleteMany({ where: { conv_id: convId } }),
      prisma.conversations.delete({ where: { conv_id: convId } }),
    ]);
  }
}

try {
  for (const account of accounts) {
    await check(`Đăng nhập tài khoản test #${account.id} (vai trò ${account.role})`, async () => {
      // Refuse unverified users because their login triggers an external OTP email.
      const candidate = await prisma.users.findUnique({
        where: { user_id: account.id },
        select: { email: true, role_id: true, is_verified: true, is_active: true },
      });
      assert.ok(candidate?.is_verified && candidate.is_active, 'Tài khoản không tồn tại, đã khóa hoặc chưa xác minh');
      assert.equal(candidate.role_id, account.role);
      const login = await request('/user/login', {
        method: 'POST', body: { email: candidate.email, password: account.password },
      });
      assert.ok(login.accessToken, 'Thiếu access token');
      signedIn.push({ id: account.id, role: account.role, token: login.accessToken });
      await request('/user/getUserInfor', { token: login.accessToken });
    });
  }
  await check('Danh sách tin phòng', () => request('/post_room/getlistpost?limit=3').then(() => undefined));
  await check('Hybrid search dùng vector', async () => {
    const response = await request('/search?limit=5&q=' + encodeURIComponent('phòng gần Bách Khoa trong vòng 2 km'));
    assert.equal(response.code, 1000);
    assert.equal(response.meta.vector_used, true, 'Đang dùng fallback, không dùng vector');
    assert.equal(response.geo.mode, 'radius');
    assert.ok(response.data.length > 0);
    return `${response.data.length} kết quả, bán kính ${response.geo.radius_km} km`;
  });
  await check('Tìm bạn nữ ở ghép gần Bách Khoa', async () => {
    const response = await request('/roommate-match?limit=5&q=' + encodeURIComponent('sinh viên nữ gần Bách Khoa'));
    assert.equal(response.meta.vector_used, true);
    assert.ok(response.data.length > 0);
    assert.ok(response.data.every((profile) => profile.gender === 'female'));
    return `${response.data.length} kết quả`;
  });
  for (const role of [1, 2, 3, 5]) {
    const account = signedIn.find((a) => a.role === role);
    if (!account) continue;
    for (const [name, path] of [
      ['hợp đồng', '/contract/my-list'], ['hội thoại', '/chat/conversation'],
      ['chưa đọc', '/chat/unread-count'], ['thông báo', '/notification'],
      ...(role === 1 ? [['danh sách ở ghép', '/roommate/getlistpost']] : []),
      ...(role === 2 ? [['tin của chủ phòng', `/post_room/getlistpost1?user_id=${account.id}`]] : []),
      ...([3, 5].includes(role) ? [['nhật ký admin', '/admin/logs'], ['rút tiền', '/admin/withdrawals']] : []),
    ]) {
      await check(`Vai trò ${role}: đọc ${name}`, () => request(path, { token: account.token }).then(() => undefined));
    }
  }
  if (process.argv.includes('--read-only')) {
    skip('Lịch hẹn E2E', 'Đã chọn chế độ không tạo dữ liệu kiểm thử');
  } else {
    await testAppointment();
  }
} finally {
  await prisma.$disconnect();
}
console.log(`SUMMARY | PASS=${totals.pass} FAIL=${totals.fail} SKIP=${totals.skip}`);
process.exitCode = totals.fail ? 1 : 0;
