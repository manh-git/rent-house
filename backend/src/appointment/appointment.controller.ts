import { Request, Response } from 'express';
import * as AppointmentService from './appointment.service.js';

// ─── POST /appointment ────────────────────────────────────────────────
export const create = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId;
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });

    const { convId, roomId, scheduledAt, note } = req.body;
    const result = await AppointmentService.createAppointment(userId, {
      convId: Number(convId),
      ...(roomId ? { roomId: Number(roomId) } : {}),
      scheduledAt,
      note,
    });
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ code: 400, message: error.message });
  }
};

// ─── PATCH /appointment/:id/status ────────────────────────────────────
export const updateStatus = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId;
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });

    const appointmentId = Number(req.params.id);
    const { action } = req.body;
    const result = await AppointmentService.updateAppointmentStatus(userId, appointmentId, action);
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ code: 400, message: error.message });
  }
};

// ─── GET /appointment/conv/:convId ────────────────────────────────────
export const getByConv = async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.userId;
    if (!userId) return res.status(401).json({ message: 'Unauthorized' });

    const convId = Number(req.params.convId);
    const result = await AppointmentService.getAppointmentsByConv(userId, convId);
    res.json(result);
  } catch (error: any) {
    res.status(400).json({ code: 400, message: error.message });
  }
};
