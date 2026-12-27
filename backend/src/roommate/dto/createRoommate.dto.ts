import { Type } from 'class-transformer'; 
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, Max, Min } from "class-validator";

/**
 * Hồ sơ tìm bạn ở ghép.
 *
 * Phân biệt rõ 2 trường giới tính:
 *   - `gender`           : giới tính của NGƯỜI ĐĂNG (dùng để người khác lọc).
 *   - `preferred_gender` : giới tính người đăng MUỐN ở ghép ('any' = không yêu cầu).
 */
export class CreateRoommate {
    @IsString() @IsOptional() title!: string;

    // ── Thông tin của người đăng ──
    @IsString() @IsIn(['male', 'female', 'other']) @IsOptional()
    gender!: string;

    @IsNumber() @Min(16) @Max(80) @IsOptional() @Type(() => Number)
    age!: number;

    @IsString() @IsOptional() occupation!: string;

    // ── Mong muốn về bạn ở ghép ──
    @IsString() @IsIn(['male', 'female', 'other', 'any']) @IsOptional()
    preferred_gender!: string;

    @IsNumber() @Min(16) @Max(80) @IsOptional() @Type(() => Number) min_age!: number;
    @IsNumber() @Min(16) @Max(80) @IsOptional() @Type(() => Number) max_age!: number;

    // ── Ngân sách & vị trí ──
    @IsNumber() @IsOptional() @Type(() => Number) budget!: number;
    @IsNumber() @IsOptional() @Type(() => Number) room_id!: number;
    @IsNumber() @IsOptional() @Type(() => Number) ward_id!: number;

    /** Ngày dự kiến vào ở (chuỗi ISO). */
    @IsString() @IsOptional() move_in_date!: string;

    @IsString() @IsOptional() habits!: string;
}