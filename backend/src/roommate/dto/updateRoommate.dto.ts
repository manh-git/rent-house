export class UpdateRoommate {
    title?: string;
    /** Giới tính của NGƯỜI ĐĂNG: 'male' | 'female' | 'other'. */
    gender?: string;
    age?: number;
    occupation?: string;
    /** Ngày dự kiến vào ở (chuỗi ISO) — null để xoá. */
    move_in_date?: string | null;
    /** Hồ sơ còn đang tìm bạn hay đã đóng. */
    is_active?: boolean;

    /** Giới tính người đăng MUỐN ở ghép (thêm 'any'). */
    preferred_gender?: string;
    min_age?: number;
    max_age?: number;
    budget? : number;
    habits?: string;
    room_id?: string;
    roommate_id!: number;
    status?: string;
    ward_id?: number;
}