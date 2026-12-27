import { Router } from 'express';
import { authenticate } from '../middlewares/auth.middleware.js';
import * as AppointmentController from './appointment.controller.js';

const router = Router();

// Tạo lịch hẹn xem phòng trong hội thoại
// body: { convId, roomId?, scheduledAt (ISO), note? }
router.post('/', authenticate, AppointmentController.create);

// Cập nhật trạng thái: confirm | decline | cancel | complete
router.patch('/:id/status', authenticate, AppointmentController.updateStatus);

// Danh sách lịch hẹn của 1 hội thoại
router.get('/conv/:convId', authenticate, AppointmentController.getByConv);

export default router;
