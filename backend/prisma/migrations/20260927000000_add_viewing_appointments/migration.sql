-- AlterTable
ALTER TABLE "Messages" ADD COLUMN     "appointment_id" INTEGER,
ADD COLUMN     "message_type" TEXT NOT NULL DEFAULT 'text';

-- CreateTable
CREATE TABLE "ViewingAppointments" (
    "appointment_id" SERIAL NOT NULL,
    "conv_id" INTEGER NOT NULL,
    "room_id" INTEGER,
    "requester_id" INTEGER NOT NULL,
    "host_id" INTEGER NOT NULL,
    "scheduled_at" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reminder_sent" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ViewingAppointments_pkey" PRIMARY KEY ("appointment_id")
);

-- CreateTable
CREATE TABLE "PushTokens" (
    "token_id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushTokens_pkey" PRIMARY KEY ("token_id")
);

-- CreateIndex
CREATE INDEX "ViewingAppointments_status_scheduled_at_idx" ON "ViewingAppointments"("status", "scheduled_at");

-- CreateIndex
CREATE UNIQUE INDEX "PushTokens_token_key" ON "PushTokens"("token");

-- CreateIndex
CREATE INDEX "PushTokens_user_id_idx" ON "PushTokens"("user_id");

-- AddForeignKey
ALTER TABLE "Messages" ADD CONSTRAINT "Messages_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "ViewingAppointments"("appointment_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ViewingAppointments" ADD CONSTRAINT "ViewingAppointments_conv_id_fkey" FOREIGN KEY ("conv_id") REFERENCES "Conversations"("conv_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ViewingAppointments" ADD CONSTRAINT "ViewingAppointments_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "Rooms"("room_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ViewingAppointments" ADD CONSTRAINT "ViewingAppointments_requester_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "Users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ViewingAppointments" ADD CONSTRAINT "ViewingAppointments_host_id_fkey" FOREIGN KEY ("host_id") REFERENCES "Users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushTokens" ADD CONSTRAINT "PushTokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "Users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;
