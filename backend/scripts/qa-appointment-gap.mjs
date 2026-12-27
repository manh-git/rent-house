import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { generateAccessToken } from '../src/utils/jwt.util.ts';

const databaseHost = new URL(process.env.DATABASE_URL).hostname;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(databaseHost), 'Use a local PostgreSQL database for this test');

const prisma = new PrismaClient();
const ids = [];
const conversations = [];
const runId = randomUUID();
const roles = [1, 2, 1];
const host = 'http://localhost:' + (process.env.PORT || 3000) + '/appointment';
const minute = 60_000;
const start = Math.ceil((Date.now() + 86400_000) / minute) * minute;
let passed = 0;

async function request(actor, path, method, data) {
  const token = generateAccessToken(ids[actor], roles[actor], 'QA appointment', '');
  const response = await fetch(host + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  return { status: response.status, data: await response.json() };
}
const create = (actor, conv, offset) => request(actor, '/', 'POST', {
  convId: conversations[conv], scheduledAt: new Date(start + offset).toISOString(), note: 'QA appointment gap ' + runId,
});
const change = (actor, id, action) => request(actor, '/' + id + '/status', 'PATCH', { action });
function success(result) {
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.equal(result.data.code, 1000);
  return result.data.data.appointment_id;
}
function conflict(result, name) {
  assert.equal(result.status, 400, JSON.stringify(result));
  assert.match(result.data.message, /15 phút/);
  console.log('PASS', name);
  passed++;
}

try {
  for (const [i, role_id] of roles.entries()) {
    const user = await prisma.users.create({
      data: { role_id, email: 'qa-gap-' + runId + '-' + i + '@example.invalid', password_hash: 'test-fixture', is_verified: true },
    });
    ids.push(user.user_id);
  }
  for (const [a,b] of [[0,1],[0,2],[1,2]]) {
    const conv = await prisma.conversations.create({ data: { user1_id: ids[a], user2_id: ids[b] } });
    conversations.push(conv.conv_id);
  }
  const anchor = success(await create(0,0,0));
  conflict(await create(0,1,14*minute+59_000),'pending: requester within 14m59s in another conversation');
  conflict(await create(2,1,-14*minute-59_000),'pending: invited user within 14m59s on the earlier side');
  success(await create(2,1,15*minute));
  success(await create(2,2,-15*minute));
  console.log('PASS exactly 15 minutes is allowed on both sides');
  passed++;
  success(await change(1,anchor,'confirm'));
  conflict(await create(2,2,0),'confirmed: original host is invited in another conversation');
  success(await change(0,anchor,'cancel'));
  const reused = success(await create(2,2,0));
  console.log('PASS cancelled appointment does not reserve its slot');
  passed++;
  success(await change(1,reused,'decline'));
  success(await create(0,0,0));
  console.log('PASS declined appointment does not reserve its slot');
  passed++;
  const competing = await Promise.all([create(0,0,180*minute),create(2,1,181*minute)]);
  assert.deepEqual(competing.map(x=>x.status).sort(),[200,400],JSON.stringify(competing));
  conflict(competing.find(x=>x.status===400),'concurrent requests with a common participant');
  const appointments = await prisma.viewingAppointments.findMany({
    where: { conv_id: { in: conversations } }, select: { appointment_id: true },
  });
  const messages = await prisma.messages.count({ where: { conv_id: { in: conversations }, message_type: 'appointment' } });
  const notices = await prisma.notifications.count({ where: { user_id: { in: ids }, type: 'appointment_created' } });
  assert.equal(appointments.length,6);
  assert.equal(messages,appointments.length);
  assert.equal(notices,appointments.length);
  console.log('PASS rejected requests create no appointment, chat card, or invitation notification');
  console.log('Total:',++passed);
} finally {
  try {
    await prisma.$transaction([
      prisma.notifications.deleteMany({ where: { user_id: { in: ids } } }),
      prisma.messages.deleteMany({ where: { conv_id: { in: conversations } } }),
      prisma.viewingAppointments.deleteMany({ where: { conv_id: { in: conversations } } }),
      prisma.conversations.deleteMany({ where: { conv_id: { in: conversations } } }),
      prisma.users.deleteMany({ where: { user_id: { in: ids } } }),
    ]);
  } finally {
    await prisma.$disconnect();
  }
}
