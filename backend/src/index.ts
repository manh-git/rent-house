//import 'dotenv/config';
import express, { Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { createServer } from 'http';
import { Server } from 'socket.io';
import redis from './utils/redis.util.js';
import cors from 'cors';
import cron from 'node-cron';
import { checkExpiredCancelContracts } from './manage_rent/contract.service.js';
// Routes
import userRouters from './user/routes/user.route.js';
import postRoomRouters from './post_rooms/routes/post_room.routes.js';
import roommateRouters from './roommate/routes/roommate.routes.js';
import conversationRouters from './conversation/routes/conversation.route.js';
import contractRouters from './manage_rent/contract.route.js'
import notificationsRoutes from './notification/notification.routes.js'
import adminRoutes from './admin/admin.router.js'
import appointmentRouters from './appointment/appointment.route.js'
import searchRouters from './search/search.route.js'
import roommateMatchRouters from './roommate_match/match.route.js'
import { syncPostEmbeddings } from './search/post-embedding.service.js'
import { syncRoommateEmbeddings } from './roommate_match/roommate-embedding.service.js'
import { sendUpcomingReminders } from './appointment/appointment.service.js'
// Socket
import { socketAuthMiddleware } from './middlewares/conversation.middleware.js';
import { registerChatHandlers, flushToDB } from './conversation/conversation.handle.js';

const app = express();
const httpServer = createServer(app);

app.use(cors({
  origin: process.env.CLIENT_URL||'http://localhost:8081', 
  credentials: true,               // Cho phép gửi cookie/header xác thực
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization','X-Requested-With']
}));

export const io = new Server(httpServer, {
  cors: {
    origin: '*',
  },
});

app.use(express.json());
app.use(cookieParser());
app.use(express.urlencoded({ extended: true }));

app.get('/', (_req: Request, res: Response) => {
  res.send('Hello');
});

cron.schedule('0 0 * * *', async () => {
  console.log('Đang chạy tác vụ tự động giải ngân...');
  await checkExpiredCancelContracts();
});

// Nhắc lịch xem phòng: quét mỗi phút, gửi push trước 30 phút cho các lịch đã xác nhận
cron.schedule('* * * * *', () => {
  sendUpcomingReminders(30).catch((err) =>
    console.error('Lỗi nhắc lịch xem phòng:', err),
  );
});

// Embedding ngữ nghĩa: chạy bù mỗi 5 phút.
// Tin mới/sửa tin đã được nhúng ngay khi lưu; cron nhặt các tin bị lỡ
// (embedding service tắt lúc đăng tin) và kiểm tra luân phiên tin cũ.
cron.schedule('*/5 * * * *', () => {
  syncPostEmbeddings({ missingLimit: 50, verifyLimit: 20 }).catch((err) =>
    console.error('Lỗi đồng bộ embedding tin đăng:', err),
  );
  syncRoommateEmbeddings({ missingLimit: 50, verifyLimit: 20 }).catch((err) =>
    console.error('Lỗi đồng bộ embedding hồ sơ tìm bạn:', err),
  );
});

// Chạy bù một lần sau khi server khởi động (chờ 15s cho DB/Redis sẵn sàng)
setTimeout(() => {
  syncPostEmbeddings({ missingLimit: 50, verifyLimit: 10 }).catch((err) =>
    console.error('Lỗi đồng bộ embedding lúc khởi động:', err),
  );
  syncRoommateEmbeddings({ missingLimit: 50, verifyLimit: 10 }).catch((err) =>
    console.error('Lỗi đồng bộ embedding hồ sơ lúc khởi động:', err),
  );
}, 15_000);

checkExpiredCancelContracts().catch((err) =>
  console.error('Lỗi check expired contracts khi start:', err),
);

app.use('/user', userRouters);
app.use('/roommate', roommateRouters);
app.use('/post_room', postRoomRouters);
app.use('/chat', conversationRouters);
app.use('/contract',contractRouters);
app.use('/notification', notificationsRoutes)
app.use('/admin', adminRoutes)
app.use('/appointment', appointmentRouters)
app.use('/search', searchRouters)
app.use('/roommate-match', roommateMatchRouters)

io.use(socketAuthMiddleware);

io.on('connection', (socket) => {
  registerChatHandlers(io, socket);
});

setInterval(async () => {
  try {
    const keys = await redis.keys('messages:*');
    for (const key of keys) {
      const convId = Number(key.split(':')[1]);
      if (!isNaN(convId)) {
        await flushToDB(convId);
      }
    }
  } catch (err) {
    console.error('Flush error:', err);
  }
}, 30_000);

const PORT = process.env.PORT || 3000;
httpServer.listen(PORT,() => {
  console.log(`Server is running on port ${PORT}`);
});