# Báo cáo phân tích, thiết kế và triển khai hệ thống tìm trọ

> Phạm vi: tổng hợp trực tiếp từ mã nguồn tại `client`, `backend`, `tools`, Prisma schema và tài liệu kỹ thuật trong `docs` (đối chiếu ngày 05/12/2026).
>
> Cách dùng với draw.io: sao chép **phần bên trong** từng khối `mermaid`, vào **Arrange → Insert → Advanced → Mermaid**, chọn **Diagram**, rồi bấm **Insert**. Các hình dùng chung màu: xanh dương = client/API, xanh lá = xử lý nghiệp vụ, tím = AI, cam = dữ liệu/hạ tầng, đỏ = lỗi hoặc từ chối.

## 1. Chương phân tích và thiết kế

### 1.1. Các tác nhân và ca sử dụng

**Hình 3.1** mô tả ba tác nhân chính. Người thuê sử dụng tìm kiếm tự nhiên, tìm theo bán kính, tìm bạn ở ghép, đặt lịch và nhận nhắc lịch; chủ trọ đăng tin có ảnh, quản lý lịch; quản trị viên giám sát người dùng, tin và báo cáo.

**Hình 3.1. Sơ đồ use case UML của hệ thống**

Các tác nhân UML nằm ngoài khung hệ thống, các ca sử dụng nằm trong khung và đường liền biểu thị sự tham gia của tác nhân.

| Use case | Tác nhân | Tiền điều kiện | Luồng chính | Luồng thay thế | Hậu điều kiện |
|---|---|---|---|---|---|
| Tìm bằng ngôn ngữ tự nhiên | Người thuê | Câu tìm kiếm có ít nhất 2 ký tự. | Nhập câu tìm kiếm → parser trích điều kiện → bổ sung bằng LLM nếu khả dụng → SQL lọc ứng viên và xếp hạng. | LLM lỗi hoặc bị tắt → dùng luật. Embedding lỗi → dùng trigram. Kết quả rỗng → thử nới điều kiện. | Hiển thị danh sách kết quả hoặc cảnh báo, kèm thông tin nới lọc nếu có. |
| Tìm theo bán kính | Người thuê | Câu tìm kiếm có ý định khoảng cách và địa danh tra được tọa độ để áp dụng bán kính. | Xác định tâm và bán kính → lọc hộp bao → kiểm tra Haversine → xếp hạng kết quả. | Thiếu số km → mặc định 3 km. Không tra được tâm → trả cảnh báo. Kết quả rỗng → có thể nới hoặc bỏ giới hạn bán kính. | Hiển thị kết quả kèm khoảng cách nếu xác định được tâm, và thông tin nới lọc nếu có. |
| Đăng tin kèm ảnh | Chủ trọ | Đã đăng nhập, có dữ liệu phòng và ảnh tải lên thành công. | Gửi dữ liệu tin và URL ảnh → kiểm tra ảnh → lưu tin và ảnh đạt yêu cầu → gắn nhãn các ảnh có dấu hiệu AI. | Ảnh vi phạm bị loại và thông báo lý do. Nếu gửi ảnh nhưng không còn ảnh đạt hoặc chỉ còn ảnh AI, từ chối bài. | Tin và ảnh đạt được lưu nếu thỏa chính sách. Khi từ chối bài, người đăng nhận thông báo lỗi. |
| Đặt lịch xem trọ | Người đề xuất và người nhận lời mời | Đã đăng nhập, thuộc cùng hội thoại, giờ hẹn cách hiện tại ít nhất 5 phút. | Người đề xuất gửi lịch → kiểm tra khoảng cách giờ của cả hai bên → tạo `pending` và thẻ lịch trong chat → người nhận xác nhận → cập nhật `confirmed`. | Dữ liệu hoặc quyền không hợp lệ, hoặc giờ mới cách lịch đang chờ hay đã xác nhận của một trong hai bên dưới 15 phút → API báo lỗi. Người nhận có thể từ chối. Một trong hai bên có thể hủy lịch đang chờ hoặc đã xác nhận. | Lưu trạng thái lịch và cập nhật thẻ trong chat. Lịch đã xác nhận đủ điều kiện được cron chọn để nhắc. |

### 1.2. Mô hình dữ liệu liên quan

**Hình 3.2** mô tả các bảng phục vụ các tính năng trọng tâm. Mỗi tin đăng gắn với đúng một phòng. Mỗi phòng có thể chưa có tin hoặc có một tin. Một phòng có thể có nhiều lịch xem. Mỗi lịch có thể gắn với một phòng cụ thể hoặc được đặt trong hội thoại mà không chọn phòng. Vì vậy, khóa ngoại `ViewingAppointments.room_id` cho phép null, còn `Posts.room_id` bắt buộc và duy nhất. Vector của tin đăng và hồ sơ ở ghép được lưu trong các bảng riêng. Trường `ai_declared` được giữ để tương thích dữ liệu cũ.

**Hình 3.2. ERD rút gọn cho tìm kiếm, ảnh AI, ở ghép và lịch hẹn**

```mermaid
erDiagram
    ROOMS ||--o| POSTS : co
    ROOMS }o--|| ADDRESSES : tai
    POSTS |o--o{ MEDIA : dinh_kem
    POSTS ||--o| POST_EMBEDDINGS : duoc_nhung
    ROOMS |o--o{ VIEWING_APPOINTMENTS : duoc_hen_xem
    ROOMMATE_REQUESTS ||--o| ROOMMATE_EMBEDDINGS : duoc_nhung
    POSTS {
      int post_id PK
      int room_id FK, UK
      string external_id UK
      boolean has_ai_images
    }
    ROOMS {
      int room_id PK
      int address_id FK
      decimal original_price
      decimal discount_price
    }
    MEDIA {
      int media_id PK
      int post_id FK
      string file_url
      boolean ai_declared
      boolean ai_detected
      float ai_confidence
      string ai_generator
      json ai_signals
    }
    ADDRESSES {
      int address_id PK
      int ward_id FK
      decimal lat
      decimal lng
      string geo_source
    }
    POST_EMBEDDINGS {
      int embedding_id PK
      int post_id FK
      string embedding_model
      int dim
      string content_hash
      vector embedding
    }
    ROOMMATE_REQUESTS {
      int request_id PK
      string gender
      string preferred_gender
      decimal budget
      boolean is_active
    }
    ROOMMATE_EMBEDDINGS {
      int embedding_id PK
      int request_id FK
      string content_hash
      vector embedding
    }
    VIEWING_APPOINTMENTS {
      int appointment_id PK
      int room_id FK "nullable"
      int requester_id FK
      int host_id FK
      datetime scheduled_at
      string status
      boolean reminder_sent
    }
```

### 1.3. Sơ đồ thành phần UML

**Hình 3.3** trình bày các thành phần phần mềm ở mức tổng quan. Mũi tên nét đứt đi từ thành phần sử dụng đến thành phần cung cấp chức năng. Nhãn trên đường nối cho biết giao thức hoặc cách tích hợp. Ứng dụng tải ảnh lên Cloudinary, còn bộ kiểm duyệt đọc ảnh qua URL. Ký hiệu thành phần và phụ thuộc dựa trên [OMG UML 2.5.1, mục 11.6](https://www.omg.org/spec/UML/2.5.1) và [hướng dẫn sơ đồ thành phần của draw.io](https://www.drawio.com/docs/diagram-types/uml/component-diagrams/).

![Hình 3.3. Sơ đồ thành phần UML](./figures/uml-3-3.svg)

**Hình 3.3. Sơ đồ thành phần UML của hệ thống**

### 1.4. Sơ đồ triển khai UML

**Hình 3.4** mô tả môi trường phát triển cục bộ. Thiết bị người dùng chạy ứng dụng Expo. Máy phát triển chạy các môi trường Node.js, Python và Docker. Backend và embedding dùng cổng mặc định 3000 và 8010. Compose ánh xạ cổng PostgreSQL từ 5433 trên máy phát triển vào 5432 trong container với cấu hình hiện tại. Redis dùng cổng 6379. Các hình chữ nhật `«artifact»` mô tả mã chạy hoặc image triển khai trong node chứa chúng. [OMG UML 2.5.1, chương 19](https://www.omg.org/spec/UML/2.5.1), [tham chiếu ký hiệu triển khai](https://www.uml-diagrams.org/deployment-diagrams-reference.html).

![Hình 3.4. Sơ đồ triển khai UML](./figures/uml-3-4.svg)

Trong môi trường kiểm thử Android, ngrok cung cấp địa chỉ HTTPS chuyển tiếp tới backend cục bộ ở cổng 3000. Ứng dụng web và bản APK thử nghiệm sử dụng chung backend.

**Hình 3.4. Sơ đồ triển khai UML trong môi trường phát triển**


### 1.5. Thiết kế giao diện

#### 1.5.1. Khung giao diện chung và quy chuẩn trình bày

**Hình 3.5** mô tả bố cục chung của hai màn hình tra cứu. Khung chính dùng header và footer của ứng dụng. Người dùng nhập câu tìm kiếm phía trên và đọc kết quả ngay trong màn hình đang mở. Màn hình tìm phòng có nút bộ lọc bên cạnh ô nhập. Màn hình ở ghép đặt thao tác lọc danh sách và đăng hồ sơ ở thanh phía trên.

**Hình 3.5. Khung giao diện chung của màn hình tra cứu**

![Hình 3.5. Khung giao diện chung của màn hình tra cứu](./figures/thiet-ke-giao-dien-3-5.svg)

<details>
<summary>Mã Mermaid để nhập vào draw.io</summary>

```mermaid
flowchart TB
    subgraph SCREEN["Màn hình tra cứu"]
        direction TB
        HEADER["Header ứng dụng"]
        ACTION["Thao tác màn hình · lọc / đăng hồ sơ khi áp dụng"]
        SEARCH["Ô tìm kiếm bằng câu tự nhiên · nút xóa nội dung"]
        SUMMARY["Tóm tắt điều kiện · số kết quả · bán kính nếu có"]
        RESULTS["Danh sách thẻ kết quả hoặc trạng thái tải / rỗng / lỗi"]
        FOOTER["Footer điều hướng chung"]
        HEADER ~~~ ACTION ~~~ SEARCH ~~~ SUMMARY ~~~ RESULTS ~~~ FOOTER
    end
    classDef navigation fill:#DBEAFE,stroke:#2563EB,color:#0F172A,font-family:Arial
    classDef content fill:#F8FAFC,stroke:#94A3B8,color:#0F172A,font-family:Arial
    classDef active fill:#EEF2FF,stroke:#4F46E5,color:#0F172A,font-family:Arial
    class HEADER,FOOTER navigation
    class ACTION,RESULTS content
    class SEARCH,SUMMARY active
```

</details>

| Thành phần | Quy chuẩn áp dụng |
|---|---|
| Màu và trạng thái | Dùng tím chàm làm màu nhấn cho thao tác tìm kiếm và lọc. Màn hình phòng trọ dùng `#4F46E5` cho trạng thái lọc đang bật và `#B91C1C` cho nội dung báo lỗi. Hiển thị biểu tượng hoặc chữ cùng màu để trạng thái dễ nhận biết. |
| Kiểu chữ | Dùng kiểu chữ hệ thống. Tiêu đề thẻ có độ đậm cao hơn nội dung phụ. Giá thuê hoặc ngân sách được trình bày thành một mục dễ đọc khi lướt danh sách. |
| Ô tìm kiếm và bộ lọc | Cho phép nhập câu tự nhiên, hiển thị nút xóa khi có nội dung và trả kết quả trên cùng màn hình. Khi xóa truy vấn, khôi phục danh sách thông thường. |
| Thẻ kết quả | Tin phòng hiển thị tiêu đề, giá, vị trí và khoảng cách khi có. Hồ sơ ở ghép hiển thị người đăng, tiêu đề, ngân sách, khu vực và thao tác nhắn tin khi phù hợp. |
| Phản hồi hệ thống | Hiện chỉ báo khi đang tải, thông báo khi danh sách rỗng và nội dung lỗi khi tra cứu thất bại. Khi có thông tin địa lý hoặc nới điều kiện, tóm tắt ngay trước danh sách kết quả. |

Các thành phần giao diện được đối chiếu từ [màn hình tìm phòng](../client/app/%28main%29/index.tsx), [màn hình ở ghép](../client/app/%28main%29/roommate/list.tsx) và [khung ứng dụng](../client/app/%28main%29/_layout.tsx). Danh mục ảnh minh họa nằm ở mục 5.

#### 1.5.2. Thiết kế giao diện cho các ca sử dụng

Các hình dưới đây là wireframe dựa trên giao diện trong mã nguồn. Mỗi hình thể hiện bố cục và thao tác chính của một ca sử dụng. Các giá trị giá thuê, khoảng cách và nội dung nhập trong hình dùng để minh họa bố cục.

#### 1.5.2.1. Tìm phòng bằng ngôn ngữ tự nhiên

**Hình 3.6** minh họa màn hình tìm phòng bằng ngôn ngữ tự nhiên. Người thuê nhập câu mô tả nhu cầu, có thể chỉnh bộ lọc và xem các thẻ tin ngay dưới ô nhập.

**Hình 3.6. Tìm phòng bằng ngôn ngữ tự nhiên**

![Hình 3.6. Tìm phòng bằng ngôn ngữ tự nhiên](./figures/thiet-ke-giao-dien-3-6.svg)

<details>
<summary>Mã Mermaid để nhập vào draw.io</summary>

```mermaid
flowchart TB
    subgraph FRAME["Tìm phòng bằng ngôn ngữ tự nhiên"]
        direction TB
        R0["Tìm phòng trọ"]
        R1["Phòng dưới 3 triệu, có chỗ để xe · Xóa · Bộ lọc"]
        R2["Tóm tắt điều kiện đã nhận diện và số kết quả"]
        R3["Thẻ tin · ảnh, tiêu đề, giá, địa chỉ"]
        R4["Chọn thẻ để mở chi tiết tin"]
        R0 ~~~ R1 ~~~ R2 ~~~ R3 ~~~ R4
    end
    classDef header fill:#DBEAFE,stroke:#2563EB,color:#0F172A,font-family:Arial
    classDef field fill:#F8FAFC,stroke:#94A3B8,color:#0F172A,font-family:Arial
    classDef primary fill:#EEF2FF,stroke:#4F46E5,color:#0F172A,font-family:Arial
    class R0 header
    class R1,R2,R3 field
    class R4 primary
```

</details>

#### 1.5.2.2. Tìm phòng theo bán kính

**Hình 3.7** minh họa màn hình tìm phòng theo bán kính. Khi tra được địa danh, màn hình cho biết tâm và bán kính đang dùng. Mỗi tin có khoảng cách sẽ hiển thị dòng “cách X km”.

**Hình 3.7. Tìm phòng theo bán kính**

![Hình 3.7. Tìm phòng theo bán kính](./figures/thiet-ke-giao-dien-3-7.svg)

<details>
<summary>Mã Mermaid để nhập vào draw.io</summary>

```mermaid
flowchart TB
    subgraph FRAME["Tìm phòng theo bán kính"]
        direction TB
        R0["Tìm phòng trọ"]
        R1["Phòng trong 3 km quanh Bách Khoa · Xóa · Bộ lọc"]
        R2["Banner · Trong 3 km quanh Đại học Bách Khoa Hà Nội"]
        R3["Thẻ tin A · giá thuê · cách 1,2 km"]
        R4["Thẻ tin B · giá thuê · cách 2,4 km"]
        R0 ~~~ R1 ~~~ R2 ~~~ R3 ~~~ R4
    end
    classDef header fill:#DBEAFE,stroke:#2563EB,color:#0F172A,font-family:Arial
    classDef field fill:#F8FAFC,stroke:#94A3B8,color:#0F172A,font-family:Arial
    classDef primary fill:#EEF2FF,stroke:#4F46E5,color:#0F172A,font-family:Arial
    class R0 header
    class R1,R2,R3 field
    class R4 primary
```

</details>

#### 1.5.2.3. Đăng tin kèm ảnh

**Hình 3.8** minh họa màn hình đăng tin kèm ảnh. Chủ trọ có thể xem trước ảnh và đọc quy tắc kiểm duyệt trước khi gửi. Phản hồi sau khi gửi cho biết kết quả và lý do nếu có ảnh bị loại.

**Hình 3.8. Đăng tin kèm ảnh**

![Hình 3.8. Đăng tin kèm ảnh](./figures/thiet-ke-giao-dien-3-8.svg)

<details>
<summary>Mã Mermaid để nhập vào draw.io</summary>

```mermaid
flowchart TB
    subgraph FRAME["Đăng tin kèm ảnh"]
        direction TB
        R0["Đăng tin cho thuê"]
        R1["Thông tin phòng · tiêu đề, giá, địa chỉ, tiện ích"]
        R2["Ảnh bài đăng · chọn ảnh, xem ảnh chính, xóa ảnh"]
        R3["Quy tắc ảnh bài đăng"]
        R4["Nút gửi bài · phản hồi kiểm duyệt"]
        R0 ~~~ R1 ~~~ R2 ~~~ R3 ~~~ R4
    end
    classDef header fill:#DBEAFE,stroke:#2563EB,color:#0F172A,font-family:Arial
    classDef field fill:#F8FAFC,stroke:#94A3B8,color:#0F172A,font-family:Arial
    classDef primary fill:#EEF2FF,stroke:#4F46E5,color:#0F172A,font-family:Arial
    class R0 header
    class R1,R2,R3 field
    class R4 primary
```

</details>

#### 1.5.2.4. Đặt và xác nhận lịch xem trọ

**Hình 3.9** minh họa màn hình đặt và xác nhận lịch xem trọ. Người đề xuất chọn giờ trong hội thoại. Người nhận thao tác xác nhận hoặc từ chối trên thẻ lịch đang chờ. Sau khi xác nhận, thẻ hiển thị trạng thái đã xác nhận.

**Hình 3.9. Đặt và xác nhận lịch xem trọ**

![Hình 3.9. Đặt và xác nhận lịch xem trọ](./figures/thiet-ke-giao-dien-3-9.svg)

<details>
<summary>Mã Mermaid để nhập vào draw.io</summary>

```mermaid
flowchart TB
    subgraph FRAME["Đặt và xác nhận lịch xem trọ"]
        direction TB
        R0["Hội thoại · mở chức năng đặt lịch"]
        R1["Biểu mẫu · ngày giờ và ghi chú"]
        R2["Gửi lời mời xem phòng"]
        R3["Thẻ trong hội thoại · thời gian và trạng thái chờ"]
        R4["Thao tác của người nhận · Xác nhận / Từ chối"]
        R0 ~~~ R1 ~~~ R2 ~~~ R3 ~~~ R4
    end
    classDef header fill:#DBEAFE,stroke:#2563EB,color:#0F172A,font-family:Arial
    classDef field fill:#F8FAFC,stroke:#94A3B8,color:#0F172A,font-family:Arial
    classDef primary fill:#EEF2FF,stroke:#4F46E5,color:#0F172A,font-family:Arial
    class R0 header
    class R1,R2,R3 field
    class R4 primary
```

</details>

#### 1.5.2.5. Tìm bạn ở ghép thông minh

**Hình 3.10** minh họa màn hình tìm bạn ở ghép thông minh. Người dùng nhập yêu cầu ngay trên danh sách ở ghép. Phần tóm tắt hiển thị bán kính, điều kiện nghề nghiệp hoặc kết quả mở rộng theo trường khi áp dụng.

**Hình 3.10. Tìm bạn ở ghép thông minh**

![Hình 3.10. Tìm bạn ở ghép thông minh](./figures/thiet-ke-giao-dien-3-10.svg)

<details>
<summary>Mã Mermaid để nhập vào draw.io</summary>

```mermaid
flowchart TB
    subgraph FRAME["Tìm bạn ở ghép thông minh"]
        direction TB
        R0["Danh sách ở ghép"]
        R1["Tìm bạn ở ghép thông minh · ô nhập và nút xóa"]
        R2["Tóm tắt · số hồ sơ và điều kiện đang áp dụng"]
        R3["Thẻ hồ sơ · người đăng, ngân sách, khu vực, thói quen"]
        R4["Mở hồ sơ hoặc nhắn tin"]
        R0 ~~~ R1 ~~~ R2 ~~~ R3 ~~~ R4
    end
    classDef header fill:#DBEAFE,stroke:#2563EB,color:#0F172A,font-family:Arial
    classDef field fill:#F8FAFC,stroke:#94A3B8,color:#0F172A,font-family:Arial
    classDef primary fill:#EEF2FF,stroke:#4F46E5,color:#0F172A,font-family:Arial
    class R0 header
    class R1,R2,R3 field
    class R4 primary
```

</details>

Nguồn đối chiếu cho biểu mẫu và thẻ lịch hẹn gồm [màn hình đăng tin](../client/app/%28main%29/post/create.tsx), [màn hình hội thoại](../client/app/%28main%29/message/%5Bid%5D.tsx) và [thẻ lịch xem phòng](../client/components/AppointmentCard.tsx).

#### 1.5.3. Mô hình hóa thao tác giao diện bằng UML

Wireframe ở Hình 3.5–3.10 cho biết các thành phần được bố trí ở đâu trên màn hình. Sơ đồ hoạt động UML dưới đây mô tả người dùng thao tác gì và giao diện chuyển sang nhánh nào sau khi nhận phản hồi. Hình dùng nút bắt đầu, hành động bo góc, nút quyết định và hợp nhánh hình thoi, điều kiện trong ngoặc vuông và nút kết thúc. Cách trình bày tham chiếu [OMG UML 2.5.1, chương 15](https://www.omg.org/spec/UML/2.5.1) và [Use-Case Storyboard của RUP](https://galileo.softlab.ntua.gr/rup/process/artifact/ar_ucstb.htm).


**Hình 3.13** bổ sung luồng thao tác cho wireframe ở **Hình 3.6**.

![Hình 3.13. Tìm phòng bằng ngôn ngữ tự nhiên](./figures/hoat-dong-tim-phong.svg)

**Hình 3.13. Sơ đồ hoạt động giao diện – Tìm phòng bằng ngôn ngữ tự nhiên**

**Hình 3.14** bổ sung luồng thao tác cho wireframe ở **Hình 3.7**.

![Hình 3.14. Tìm phòng theo bán kính](./figures/hoat-dong-ban-kinh.svg)

**Hình 3.14. Sơ đồ hoạt động giao diện – Tìm phòng theo bán kính**

**Hình 3.15** bổ sung luồng thao tác cho wireframe ở **Hình 3.8**.

![Hình 3.15. Đăng tin kèm ảnh](./figures/hoat-dong-dang-tin.svg)

**Hình 3.15. Sơ đồ hoạt động giao diện – Đăng tin kèm ảnh**

**Hình 3.16** bổ sung luồng thao tác cho wireframe ở **Hình 3.9**. Hình này tập trung vào thao tác gửi đề xuất trong hội thoại. Bước người nhận xác nhận tiếp tục ở Hình 5.4.

![Hình 3.16. Đặt và xác nhận lịch xem trọ](./figures/hoat-dong-dat-lich.svg)

**Hình 3.16. Sơ đồ hoạt động giao diện – Đặt và xác nhận lịch xem trọ**

**Hình 3.17** bổ sung luồng thao tác cho wireframe ở **Hình 3.10**.

![Hình 3.17. Tìm bạn ở ghép](./figures/hoat-dong-o-ghep.svg)

**Hình 3.17. Sơ đồ hoạt động giao diện – Tìm bạn ở ghép**

### 1.6. Sơ đồ gói UML

**Hình 3.11** thể hiện các gói backend tham gia vào các luồng trọng tâm. Mũi tên phụ thuộc đi từ gói sử dụng đến gói chứa phần mã được gọi. Ví dụ, `post_rooms` gọi chức năng lập chỉ mục của `search`, còn `appointment` dùng `conversation` và `notification` để cập nhật hội thoại và gửi thông báo. [OMG UML 2.5.1, mục 12.2](https://www.omg.org/spec/UML/2.5.1), [tham chiếu ký hiệu sơ đồ gói](https://www.uml-diagrams.org/package-diagrams.html).

![Hình 3.11. Sơ đồ gói UML](./figures/uml-3-11.svg)

**Hình 3.11. Sơ đồ gói của các chức năng trọng tâm**

### 1.7. Mô hình lĩnh vực

**Hình 3.12** mô tả các khái niệm nghiệp vụ của hệ thống: phòng trọ, tin đăng, ảnh, người dùng, hồ sơ ở ghép, hội thoại và lịch xem phòng. Bội số ở hai đầu liên kết cho biết mỗi đối tượng có thể liên hệ với bao nhiêu đối tượng ở đầu kia. Ví dụ, một lịch xem thuộc một hội thoại và có thể gắn với một phòng cụ thể. Hai liên kết giữa người dùng và lịch xem thể hiện hai vai trò riêng là người đề xuất và người tiếp nhận. Mô hình dùng lớp khái niệm và thuộc tính nghiệp vụ theo cách trình bày của [Craig Larman, Domain Models](https://www.oreilly.com/library/view/applying-uml-and/0130925691/0130925691_ch10lev1sec2.html).

![Hình 3.12. Mô hình lĩnh vực](./figures/uml-3-12.svg)

**Hình 3.12. Mô hình lĩnh vực của hệ thống tìm trọ**

### 1.8. Sơ đồ lớp và sơ đồ đối tượng

**Hình 3.18** mô tả cấu trúc tĩnh bằng các lớp dữ liệu trong Prisma, các thuộc tính có kiểu và bội số quan hệ. Hình tập trung vào phần dữ liệu dùng chung cho các ca sử dụng chính. **Hình 3.19** thể hiện một trạng thái cụ thể sau khi tạo lịch, với tên đối tượng dạng gạch chân `đốiTượng: Lớp`, giá trị thuộc tính và liên kết giữa các thể hiện. Giá trị trong hình là dữ liệu minh họa. [OMG UML 2.5.1, chương 9 và 11](https://www.omg.org/spec/UML/2.5.1).

![Hình 3.18. Sơ đồ lớp dữ liệu](./figures/uml-lop-du-lieu.svg)

**Hình 3.18. Sơ đồ lớp dữ liệu cho các ca sử dụng trọng tâm**

![Hình 3.19. Sơ đồ đối tượng sau khi đề xuất lịch](./figures/uml-doi-tuong-dat-lich.svg)

**Hình 3.19. Sơ đồ đối tượng sau khi đề xuất lịch xem phòng**

### 1.9. Sơ đồ tuần tự mức nghiệp vụ và mức hệ thống

Sơ đồ mức nghiệp vụ mô tả kịch bản bằng vai trò tham gia và thông điệp nghiệp vụ. Sơ đồ tuần tự hệ thống (SSD) coi toàn bộ ứng dụng là một đối tượng hộp đen và mô tả các sự kiện giữa tác nhân với hệ thống. Tên sự kiện trong SSD diễn đạt ý định người dùng. Hình 4.1, 5.3 và 5.4 dùng các lifeline nội bộ để mô tả thiết kế triển khai. Các sơ đồ dưới đây trình bày một cặp cho mỗi kịch bản thành công chính. Luồng thay thế được ghi trong bảng đặc tả và sơ đồ hoạt động ở mục 1.5.3. [OMG UML 2.5.1, chương 17](https://www.omg.org/spec/UML/2.5.1), [System Sequence Diagrams theo Larman](https://users.encs.concordia.ca/~sthiel/CC/uml-patterns.pdf#page=23).


#### 1.9.1. Tìm phòng bằng ngôn ngữ tự nhiên

**Hình 3.20** diễn tả kịch bản nghiệp vụ bằng vai trò và mục tiêu. **Hình 3.21** mô tả các sự kiện qua biên hệ thống trong luồng thành công.

![Hình 3.20. Tuần tự mức nghiệp vụ – Tìm phòng bằng ngôn ngữ tự nhiên](./figures/uml-nghiep-vu-1.svg)

**Hình 3.20. Tuần tự mức nghiệp vụ – Tìm phòng bằng ngôn ngữ tự nhiên**

![Hình 3.21. Tuần tự mức hệ thống – Tìm phòng bằng ngôn ngữ tự nhiên](./figures/uml-ssd-1.svg)

**Hình 3.21. Tuần tự mức hệ thống – Tìm phòng bằng ngôn ngữ tự nhiên**

#### 1.9.2. Tìm phòng theo bán kính

**Hình 3.22** diễn tả kịch bản nghiệp vụ bằng vai trò và mục tiêu. **Hình 3.23** mô tả các sự kiện qua biên hệ thống trong luồng thành công.

![Hình 3.22. Tuần tự mức nghiệp vụ – Tìm phòng theo bán kính](./figures/uml-nghiep-vu-2.svg)

**Hình 3.22. Tuần tự mức nghiệp vụ – Tìm phòng theo bán kính**

![Hình 3.23. Tuần tự mức hệ thống – Tìm phòng theo bán kính](./figures/uml-ssd-2.svg)

**Hình 3.23. Tuần tự mức hệ thống – Tìm phòng theo bán kính**

#### 1.9.3. Đăng tin kèm ảnh

**Hình 3.24** diễn tả kịch bản nghiệp vụ bằng vai trò và mục tiêu. **Hình 3.25** mô tả các sự kiện qua biên hệ thống trong luồng thành công.

![Hình 3.24. Tuần tự mức nghiệp vụ – Đăng tin kèm ảnh](./figures/uml-nghiep-vu-3.svg)

**Hình 3.24. Tuần tự mức nghiệp vụ – Đăng tin kèm ảnh**

![Hình 3.25. Tuần tự mức hệ thống – Đăng tin kèm ảnh](./figures/uml-ssd-3.svg)

**Hình 3.25. Tuần tự mức hệ thống – Đăng tin kèm ảnh**

#### 1.9.4. Đặt và xác nhận lịch xem trọ

**Hình 3.26** diễn tả kịch bản nghiệp vụ bằng vai trò và mục tiêu. **Hình 3.27** mô tả các sự kiện qua biên hệ thống trong luồng thành công.

![Hình 3.26. Tuần tự mức nghiệp vụ – Đặt và xác nhận lịch xem trọ](./figures/uml-nghiep-vu-4.svg)

**Hình 3.26. Tuần tự mức nghiệp vụ – Đặt và xác nhận lịch xem trọ**

![Hình 3.27. Tuần tự mức hệ thống – Đặt và xác nhận lịch xem trọ](./figures/uml-ssd-4.svg)

**Hình 3.27. Tuần tự mức hệ thống – Đặt và xác nhận lịch xem trọ**

#### 1.9.5. Tìm bạn ở ghép

**Hình 3.28** diễn tả kịch bản nghiệp vụ bằng vai trò và mục tiêu. **Hình 3.29** mô tả các sự kiện qua biên hệ thống trong luồng thành công.

![Hình 3.28. Tuần tự mức nghiệp vụ – Tìm bạn ở ghép](./figures/uml-nghiep-vu-5.svg)

**Hình 3.28. Tuần tự mức nghiệp vụ – Tìm bạn ở ghép**

![Hình 3.29. Tuần tự mức hệ thống – Tìm bạn ở ghép](./figures/uml-ssd-5.svg)

**Hình 3.29. Tuần tự mức hệ thống – Tìm bạn ở ghép**

### 1.10. Bộ sơ đồ theo ba tính năng trọng tâm

Mỗi nhóm dưới đây có sơ đồ lớp, sơ đồ đối tượng, tuần tự nghiệp vụ và tuần tự hệ thống. Các sơ đồ tuần tự đi theo kịch bản ca sử dụng tương ứng ở mục 1.9. Các hình lớp và đối tượng chi tiết nằm trong [tệp draw.io sáu trang](./SO_DO_UML_BA_TINH_NANG.drawio).

#### 1.10.1. Tìm kiếm phòng trọ thông minh

**Hình 3.30** trình bày các lớp của tính năng. **Hình 3.31** chụp trạng thái đối tượng minh họa với dữ liệu giả lập. Các lớp mô tả tin, phòng, tọa độ và vector dùng để lọc và xếp hạng. Sơ đồ đối tượng minh họa dữ liệu của một tin trước lượt tìm theo bán kính. Cặp tuần tự nghiệp vụ và hệ thống nằm ở **Hình 3.20–3.23**. Các xử lý triển khai tương ứng được trình bày ở **Hình 4.1–4.5**.

![Hình 3.30. Sơ đồ lớp – Tìm kiếm phòng trọ thông minh](./figures/uml-tinh-nang-30.svg)

**Hình 3.30. Sơ đồ lớp – Tìm kiếm phòng trọ thông minh**

![Hình 3.31. Sơ đồ đối tượng – Tìm kiếm phòng trọ thông minh](./figures/uml-tinh-nang-31.svg)

**Hình 3.31. Sơ đồ đối tượng – Tìm kiếm phòng trọ thông minh**

#### 1.10.2. Đăng tin và kiểm duyệt ảnh

**Hình 3.32** trình bày các lớp của tính năng. **Hình 3.33** chụp trạng thái đối tượng minh họa với dữ liệu giả lập. Các lớp thể hiện ảnh được gắn với tin và thông báo được gửi cho người đăng. Ảnh bị loại xuất hiện trong thông báo minh họa. Ảnh được lưu có thể mang nhãn AI nếu bài còn ảnh hợp lệ khác không bị đánh dấu AI. Cặp tuần tự nghiệp vụ và hệ thống nằm ở **Hình 3.24–3.25**. Các xử lý triển khai tương ứng được trình bày ở **Hình 5.1**.

![Hình 3.32. Sơ đồ lớp – Đăng tin và kiểm duyệt ảnh](./figures/uml-tinh-nang-32.svg)

**Hình 3.32. Sơ đồ lớp – Đăng tin và kiểm duyệt ảnh**

![Hình 3.33. Sơ đồ đối tượng – Đăng tin và kiểm duyệt ảnh](./figures/uml-tinh-nang-33.svg)

**Hình 3.33. Sơ đồ đối tượng – Đăng tin và kiểm duyệt ảnh**

#### 1.10.3. Đặt lịch và nhắc lịch xem trọ

**Hình 3.34** trình bày các lớp của tính năng. **Hình 3.35** chụp trạng thái đối tượng minh họa với dữ liệu giả lập. Các lớp thể hiện hồ sơ lịch gắn với hội thoại và thẻ lịch trong chat. Sơ đồ đối tượng minh họa một lịch đã xác nhận và đang chờ cron nhắc. Hình 3.19 bổ sung ảnh chụp lúc lịch vừa được đề xuất, có hai vai trò người dùng. Cặp tuần tự nghiệp vụ và hệ thống nằm ở **Hình 3.26–3.27**. Các xử lý triển khai tương ứng được trình bày ở **Hình 5.2–5.4**.

![Hình 3.34. Sơ đồ lớp – Đặt lịch và nhắc lịch xem trọ](./figures/uml-tinh-nang-34.svg)

**Hình 3.34. Sơ đồ lớp – Đặt lịch và nhắc lịch xem trọ**

![Hình 3.35. Sơ đồ đối tượng – Đặt lịch và nhắc lịch xem trọ](./figures/uml-tinh-nang-35.svg)

**Hình 3.35. Sơ đồ đối tượng – Đặt lịch và nhắc lịch xem trọ**

## 2. Chương triển khai: tìm kiếm ngữ nghĩa

### 2.1. Luồng hybrid search

Như **Hình 4.1**, `GET /search?q=...` luôn chạy parser luật, sau đó thử LLM để bổ sung bộ lọc. Tọa độ không lấy từ LLM mà được resolver tra bảng. Khi LLM lỗi, timeout, hết quota hoặc chưa cấu hình, hệ thống dùng kết quả rule-based. Khi embedding service lỗi, tầng tìm kiếm còn có lexical/trigram fallback.

**Hình 4.1. Luồng xử lý hybrid search**

```mermaid
sequenceDiagram
    actor C as Client
    participant API as GET /search
    participant P as Rule parser
    participant L as LLM
    participant G as Geo resolver
    participant E as Embedding service
    participant D as PostgreSQL/pgvector
    C->>API: Câu tìm kiếm + bộ lọc UI
    API->>P: Trích xuất chắc chắn bằng luật
    API->>L: Structured filter JSON
    alt LLM hợp lệ
      L-->>API: Bộ lọc đã validate
      API->>API: Hợp nhất LLM + luật
    else LLM lỗi / timeout / cooldown
      L--xAPI: Lỗi
      API->>API: Dùng rule-based fallback
    end
    API->>G: Tên địa điểm + bán kính
    G-->>API: Tâm từ bảng tra + mode
    API->>E: Embed semantic_query
    E-->>API: Vector 384 chiều hoặc null
    API->>D: SQL bộ lọc + bbox + haversine + vector/trigram
    D-->>API: Kết quả và distance_km
    API-->>C: data + geo + meta.relaxed + warnings
```

### 2.2. Chuỗi nới lỏng

**Hình 4.2** mô tả thứ tự nới lỏng các bộ lọc hiện diện trong truy vấn. Hệ thống chuyển sang bước kế tiếp khi kết quả còn rỗng và dừng tại lượt đầu tiên có kết quả. Sau bước bỏ tiện ích, hệ thống bỏ lọc giới tính nếu có, rồi bỏ lọc phường trong chế độ tìm theo phường. Ở chế độ bán kính, bước cuối gỡ giới hạn bán kính và vẫn giữ tọa độ tâm để tính khoảng cách.

**Hình 4.2. Chuỗi nới lỏng khi kết quả rỗng**

```mermaid
flowchart LR
    Q[Truy vấn gốc] --> P15[Giá tối đa × 1.15]
    P15 --> P30[Giá tối đa × 1.30]
    P30 --> R15[Bán kính × 1.5<br/>tối đa 10 km]
    R15 --> AMEN[Bỏ tiện ích]
    AMEN --> GENDER[Bỏ lọc giới tính]
    GENDER --> WARD[Bỏ lọc phường]
    WARD --> NOR[Bỏ giới hạn bán kính<br/>vẫn tính khoảng cách]
    NOR --> EMPTY[Trả rỗng + cảnh báo]
    classDef step fill:#DCFCE7,stroke:#16A34A,color:#0F172A
    classDef warn fill:#FEE2E2,stroke:#DC2626,color:#0F172A
    class Q,P15,P30,R15,AMEN,GENDER,WARD,NOR step
    class EMPTY warn
```

### 2.3. Tìm theo bán kính

**Hình 4.3** mô tả quyết định giữa `ward` và `radius`. Radius mode tra tâm từ `landmark-map`/ward lookup, dùng hộp bao để giảm ứng viên rồi mới kiểm tra Haversine chính xác. Nếu không có từ chỉ khoảng cách, truy vấn địa danh thường dùng ward mode; từ “gần”, “quanh”, “cách”, “bán kính” kích hoạt radius mode.

**Hình 4.3. Luồng xử lý tìm theo phường hoặc bán kính**

```mermaid
flowchart TD
    Q[Câu tìm kiếm có địa điểm] --> MODE{Có ý định khoảng cách?}
    MODE -- Không --> WARD[Ward mode]
    WARD --> WSQL[Lọc cứng ward_id]
    MODE -- Có --> RAD[Radius mode]
    RAD --> LOOK[Tra tâm từ bảng địa danh]
    LOOK --> BBOX[Lọc hộp bao lat/lng]
    BBOX --> HAV[Haversine ≤ bán kính]
    WSQL --> RANK[Xếp hạng kết quả]
    HAV --> RANK
    classDef decision fill:#FEF3C7,stroke:#D97706,color:#0F172A
    classDef step fill:#DCFCE7,stroke:#16A34A,color:#0F172A
    class MODE decision
    class Q,WARD,WSQL,RAD,LOOK,BBOX,HAV,RANK step
```

**Hình 4.4** minh họa hai bước lọc không gian. Hộp bao nét đứt loại D trước. Haversine loại C vì dù nằm trong hộp bao, C vẫn cách tâm O xa hơn bán kính r. A và B qua cả hai bước lọc địa lý.

**Hình 4.4. Minh họa tâm tìm kiếm, hộp bao và bán kính**


### 2.4. Pipeline embedding tự động

Theo **Hình 4.5**, bốn nguồn kích hoạt hội tụ vào cùng một service. Service dựng chuỗi `passage: ...`, tính SHA-256 và bỏ qua nếu `content_hash` cùng model không đổi. Nếu cần cập nhật, service gọi FastAPI rồi upsert vector 384 chiều. Cron thực tế chạy mỗi 5 phút; lúc khởi động server cũng quét bù.

**Hình 4.5. Pipeline tự động tạo embedding cho tin đăng**

```mermaid
flowchart TD
    CREATE[Đăng tin] --> QUEUE[Hàng đợi embedding]
    UPDATE[Sửa tin] --> QUEUE
    CRON[Cron mỗi 5 phút] --> SYNC[Quét tin thiếu / kiểm tra lại]
    START[Khởi động backend] --> SYNC
    SYNC --> HASH[Tạo nội dung + content_hash]
    QUEUE --> HASH
    HASH --> SAME{Hash và model không đổi?}
    SAME -- Có --> SKIP[Bỏ qua]
    SAME -- Không --> EMB[FastAPI tạo vector 384 chiều]
    EMB --> SAVE[Upsert PostEmbeddings]
    classDef trigger fill:#DBEAFE,stroke:#2563EB,color:#0F172A
    classDef process fill:#DCFCE7,stroke:#16A34A,color:#0F172A
    classDef ai fill:#F3E8FF,stroke:#9333EA,color:#0F172A
    class CREATE,UPDATE,CRON,START trigger
    class QUEUE,SYNC,HASH,SAME,SKIP,SAVE process
    class EMB ai
```

### 2.5. Luồng dữ liệu

**Hình 4.6** tách nguồn, chuẩn hóa, import và embedding. Repo có 1.402 dòng `nhatro_tong_hop.csv`, 150 dòng tập sinh cơ sở và 500 dòng tập sinh mở rộng. Con số bản ghi thực nhập và vector thành công phải lấy từ DB tại thời điểm chạy; không thể suy ra chỉ từ số dòng CSV. `external_id` là khóa chống nhập trùng cho nguồn ngoài.

**Hình 4.6. Luồng chuẩn bị và nhập dữ liệu tìm kiếm**

```mermaid
flowchart LR
    APP[App<br/>số lượng động] --> CLEAN[Làm sạch / chuẩn hóa]
    CHOTOT[nhatro_tong_hop.csv<br/>1.402 dòng] --> CLEAN
    GEN[Bộ sinh CSV<br/>150 + 500 dòng] --> CLEAN
    CLEAN --> VALID[Kiểm tra địa chỉ, giá, tọa độ, media]
    VALID --> IMPORT[Import transaction]
    IMPORT --> DEDUP{external_id đã tồn tại?}
    DEDUP -- Có --> SKIP[Bỏ qua / cập nhật theo chính sách]
    DEDUP -- Không --> DB[(Posts + Rooms + Addresses)]
    DB --> EMB[Pipeline embedding]
    EMB --> VEC[(PostEmbeddings<br/>số lượng theo DB runtime)]
    classDef source fill:#DBEAFE,stroke:#2563EB,color:#0F172A
    classDef process fill:#DCFCE7,stroke:#16A34A,color:#0F172A
    classDef data fill:#FFEDD5,stroke:#EA580C,color:#0F172A
    class APP,CHOTOT,GEN source
    class CLEAN,VALID,IMPORT,DEDUP,SKIP,EMB process
    class DB,VEC data
```

### 2.6. So sánh với ghép bạn ở chung

Luồng ghép bạn tái sử dụng ý tưởng ở **Hình 4.1**: câu mô tả được embedding và xếp hạng cosine. Khác biệt là `gender` (giới tính người đăng) và `preferred_gender` (giới tính mong muốn) được áp dụng như **bộ lọc cứng hai chiều** trước xếp hạng; ngân sách, tuổi, phường và trạng thái hoạt động cũng là điều kiện cứng, còn thói quen/lối sống là tín hiệu ngữ nghĩa. Các truy vấn nêu nghề nghiệp có thể lọc riêng sinh viên hoặc người đi làm. Với truy vấn chỉ rõ trường của sinh viên, hệ thống ưu tiên hồ sơ khớp tên trường. Nếu lượt đầu trả về rỗng, hệ thống tìm trong các phường có tâm nằm trong bán kính mặc định quanh trường và giữ các điều kiện khác của lượt lọc đó.

## 3. Chương triển khai: kiểm duyệt ảnh và đặt lịch

### 3.1. Luồng kiểm duyệt ảnh

**Hình 5.1** mô tả kiểm duyệt từng ảnh. Sau khi đọc được ảnh, hệ thống lần lượt kiểm tra độ mờ, ảnh chụp màn hình, số điện thoại, mã QR, ảnh trùng và metadata AI. Các lỗi được tích lũy và dùng để quyết định loại ảnh ở cuối quy trình. Ảnh hợp lệ có thể được gắn nhãn AI theo metadata. Khi đăng tin, hệ thống yêu cầu ít nhất một ảnh hợp lệ chưa bị gắn nhãn AI.

**Hình 5.1. Luồng kiểm duyệt ảnh khi đăng tin**

```mermaid
flowchart TD
    UP[Đọc ảnh tải lên] --> READ{Đọc được ảnh?}
    READ -- Không --> REJECT[Loại ảnh và trả lý do]
    READ -- Có --> BLUR[Kiểm tra độ mờ bằng Laplacian]
    BLUR --> CONTENT[Kiểm tra screenshot, OCR số điện thoại và QR]
    CONTENT --> DUP[Kiểm tra trùng bằng pHash]
    DUP --> AI[Đọc metadata AI và tổng hợp lỗi]
    AI --> ERR{Có lỗi loại ảnh?}
    ERR -- Có --> REJECT
    ERR -- Không --> KEEP[Giữ ảnh và gắn nhãn AI nếu phát hiện]
    classDef decision fill:#FEF3C7,stroke:#D97706,color:#0F172A
    classDef step fill:#DBEAFE,stroke:#2563EB,color:#0F172A
    classDef bad fill:#FEE2E2,stroke:#DC2626,color:#0F172A
    classDef ok fill:#DCFCE7,stroke:#16A34A,color:#0F172A
    class READ,ERR decision
    class UP,BLUR,CONTENT,DUP,AI step
    class REJECT bad
    class KEEP ok
```

### 3.2. Máy trạng thái lịch hẹn

Mã nguồn có năm trạng thái, nhiều hơn yêu cầu tối thiểu: `pending`, `confirmed`, `declined`, `cancelled`, `completed`. **Hình 5.2** giữ đầy đủ để khớp triển khai. Chỉ người nhận lời mời được xác nhận, từ chối và đánh dấu hoàn thành; cả hai bên được hủy khi lịch đang chờ hoặc đã xác nhận.

**Hình 5.2. Máy trạng thái lịch hẹn xem trọ**

```mermaid
stateDiagram-v2
    [*] --> pending: tạo lịch trước ít nhất 5 phút
    pending --> confirmed: người nhận xác nhận
    pending --> declined: người nhận từ chối
    pending --> cancelled: một trong hai bên hủy
    confirmed --> cancelled: một trong hai bên hủy
    confirmed --> completed: người nhận đánh dấu đã xem
    declined --> [*]
    cancelled --> [*]
    completed --> [*]
```

### 3.3. Luồng nhắc lịch

Cron chạy mỗi phút, quét lịch `confirmed` có `reminder_sent=false` và giờ hẹn trong 30 phút tới. Theo **Hình 5.3**, một giao dịch PostgreSQL kiểm tra lại điều kiện, đặt `reminder_sent=true` và lưu hai mục `appointment_reminder` vào hộp thông báo của hai bên. Lượt quét không cập nhật được cờ sẽ bỏ qua lịch đó. Sau khi giao dịch hoàn tất, backend phát `new_notification` qua Socket.IO rồi yêu cầu gửi push nếu có token phù hợp. Cờ `reminder_sent` ghi nhận việc tạo lời nhắc trong hệ thống. Cơ chế thử lại push thuộc hướng phát triển.

**Hình 5.3. Luồng lưu và gửi thông báo nhắc lịch**

```mermaid
sequenceDiagram
    participant C as Cron mỗi phút
    participant D as PostgreSQL
    participant S as Socket.IO
    participant P as Dịch vụ push
    C->>D: Quét lịch đã xác nhận trong 30 phút tới
    D-->>C: Lịch chưa được nhắc
    C->>D: Một giao dịch đặt reminder_sent=true và lưu hai mục appointment_reminder
    D-->>C: Giao dịch hoàn tất, trả hai mục hoặc rỗng
    opt Có hai mục vừa lưu
        C-)S: Phát new_notification vào hộp thông báo của hai bên
        C->>P: Thử gửi push cho hai bên nếu có token phù hợp
    end
```

### 3.4. Luồng tạo và xác nhận lịch xem trọ

**Hình 5.4** mô tả luồng tạo và xác nhận lịch. Giờ mới phải cách tối thiểu 15 phút so với giờ của các lịch đang chờ hoặc đã xác nhận mà một trong hai người tham gia, kể cả ở hội thoại khác. Backend khóa bản ghi của cả hai thành viên và kiểm tra khoảng cách giờ trong cùng giao dịch lưu lịch. Nếu xung đột, hệ thống trả lỗi và người dùng chọn lại giờ. Khi tạo lịch, backend lưu lịch `pending`, thẻ hội thoại và thông báo `appointment_created` cho người nhận trong cùng một giao dịch PostgreSQL. Chỉ người nhận được gán `host_id` mới có quyền xác nhận lịch đang chờ. Khi xác nhận, backend cập nhật `confirmed` và lưu `appointment_updated` cho người đề xuất. Sau mỗi giao dịch, Socket.IO cập nhật hội thoại và hộp thông báo. Dịch vụ push được gọi riêng sau đó.

**Hình 5.4. Luồng tạo và xác nhận lịch xem trọ**

```mermaid
sequenceDiagram
    actor R as Người đề xuất
    participant A as Backend lịch hẹn
    participant D as PostgreSQL
    participant S as Socket.IO
    participant P as Dịch vụ push
    actor H as Người nhận
    R->>A: POST /appointment
    A->>D: Kiểm tra hội thoại và phòng nếu có
    alt Hợp lệ và giờ hẹn cách hiện tại ít nhất 5 phút
        A->>D: Trong giao dịch, kiểm tra khoảng cách 15 phút rồi lưu lịch pending, thẻ và thông báo nếu đủ điều kiện
        A-)S: Phát thẻ lịch và new_notification
        A->>P: Yêu cầu push lời mời nếu có token phù hợp
        A-->>R: Trả lịch đã tạo
    else Dữ liệu, quyền không hợp lệ hoặc xung đột giờ hẹn
        A-->>R: Trả lỗi
    end
    opt Người nhận xác nhận lịch
        H->>A: PATCH /appointment/:id/status (confirm)
        A->>D: Kiểm tra host_id và trạng thái pending
        alt Đúng người nhận và lịch đang chờ
            A->>D: Giao dịch cập nhật confirmed và lưu mục appointment_updated cho người đề xuất
            A-)S: Cập nhật thẻ lịch và phát new_notification
            A->>P: Yêu cầu push cập nhật nếu có token phù hợp
            A-->>H: Trả lịch đã xác nhận
        else Sai quyền hoặc lịch không còn chờ
            A-->>H: Trả lỗi
        end
    end
```

## 4. Chương đánh giá

### 4.1. Đánh giá độ trễ tìm kiếm

Độ trễ tìm phòng được mô tả bằng phân vị p50 và p95. Các lượt đo được phân nhóm theo phương pháp trích xuất điều kiện và trạng thái bộ nhớ đệm.

| Cấu hình | p50 (ms) | p95 (ms) | Số mẫu |
|---|---:|---:|---:|
| LLM + vector, cache miss | 1744.0 | 2884.1 | 27 |
| LLM + vector, cache hit | 378.1 | 1238.7 | 27 |
| Luật + vector, cache miss | 360.8 | 1334.6 | 71 |
| Luật + vector, cache hit | 182.1 | 1109.5 | 71 |
| LLM có hiệu chỉnh + vector, cache miss | 1852.4 | 2197.9 | 2 |
| LLM có hiệu chỉnh + vector, cache hit | 24.5 | 28.6 | 2 |

Đo ngày 23/12/2026 trên Windows, Intel Core 7 150U, RAM 16 GB. Gọi tuần tự GET /search qua localhost với limit=10, hai lượt liên tiếp cho từng câu trong 100 câu QA tìm phòng. Có 200/200 lượt trả kết quả API thành công. Chỉ số là thời gian HTTP từ lúc gửi đến khi đọc xong phản hồi. Nhóm đo lấy từ nguồn phân tích và trạng thái cache trích xuất bộ lọc trong phản hồi. Cơ sở dữ liệu có 2.045 tin đã được lập chỉ mục với intfloat/multilingual-e5-small. LLM cấu hình là gemini-3.1-flash-lite. Biểu đồ 4.1 thể hiện p50 và p95 theo từng nhóm quan sát. Các nhóm có kích thước mẫu khác nhau. Nhóm LLM có hiệu chỉnh chỉ gồm hai lượt mỗi trạng thái cache, nên các phân vị của nhóm này mang tính minh họa.

![Biểu đồ 4.1. Độ trễ HTTP của API tìm phòng theo nguồn phân tích và cache](./figures/danh-gia-do-tre.png)

**Biểu đồ 4.1. Độ trễ HTTP của API tìm phòng theo nguồn phân tích và cache**

### 4.2. Đánh giá kiểm duyệt ảnh

Biểu đồ 4.2 thể hiện điểm Laplacian của 8 ảnh nét và 30 ảnh mờ ở ngưỡng 100. Từng loại lỗi được đo độc lập trên bộ mẫu ghi ở cột cuối. Với pHash, 3 cặp bị bỏ sót đều có một ảnh cắt viền và một ảnh đã chỉnh sáng, đóng dấu hoặc xoay. Khoảng cách của cả ba cặp là 12, cao hơn ngưỡng 10. Bộ mở rộng có 236 ảnh cho bốn bộ dò. Tập screenshot gồm 30 ảnh chụp giao diện mẫu bằng Chromium và 26 ảnh phòng đối chứng, gồm 18 ảnh từ Wikimedia Commons và 8 ảnh có sẵn trong dự án. Tập điện thoại, QR và metadata mỗi nhóm có 30 mẫu dương tính và 30 mẫu đối chứng tạo có kiểm soát. Bộ dò screenshot bổ sung tín hiệu dải màu phẳng ngang có độ tương phản để phát hiện giao diện có nhúng ảnh. Trên cùng 30 screenshot và 26 ảnh phòng đối chứng, recall tăng từ 40,0% lên 100,0%, với 0 ảnh phòng bị nhận nhầm ở cả hai lần đo. Tập ảnh này được dùng để phát triển tín hiệu mới. Trên bộ đánh giá độc lập từ Wikimedia Commons gồm 20 screenshot phần mềm và 20 ảnh nội thất, bản cũ nhận đúng 10/20 screenshot (recall 50%), còn bản mới nhận đúng 11/20 (recall 55%). Mỗi phiên bản nhận nhầm 1/20 ảnh nội thất. Kiểm tra riêng trên 5 ảnh chụp Android của dự án cho kết quả 4/5 với bản cũ và 5/5 với bản mới. Trên 13 screenshot Android công khai được thu thập riêng, bản cũ phát hiện 10/13 và bản mới phát hiện 12/13. Tập Android này gồm ảnh dương tính nên dùng để đo tỷ lệ phát hiện. Kết quả trên ảnh công khai cho thấy bộ dò còn bỏ sót nhiều giao diện khác. Các tập kiểm tra độc lập có quy mô nhỏ. OCR báo nhầm 10 mã tin đăng gồm 10 chữ số thành số điện thoại. Kết quả QR và metadata phản ánh các mẫu tạo có kiểm soát. Các mẫu metadata đánh giá khả năng nhận diện dấu hiệu trong tệp ảnh.

![Biểu đồ 4.2. Phân phối phương sai Laplacian của ảnh nét và ảnh mờ](./figures/danh-gia-laplacian.png)

**Biểu đồ 4.2. Phân phối phương sai Laplacian của ảnh nét và ảnh mờ**

| Loại lỗi | TP | FP | FN | Precision | Recall | Trạng thái dữ liệu |
|---|---:|---:|---:|---:|---:|---|
| Ảnh mờ | 30 | 0 | 0 | 100.0% | 100.0% | 30 ảnh mờ + 8 ảnh nét, ngưỡng 100 |
| Screenshot | 30 | 0 | 0 | 100.0% | 100.0% | 30 screenshot Chromium + 26 ảnh phòng đối chứng |
| Số điện thoại | 30 | 10 | 0 | 75.0% | 100.0% | 30 số thử nghiệm + 30 thẻ đối chứng |
| QR | 30 | 0 | 0 | 100.0% | 100.0% | 30 QR hợp lệ + 30 lưới đối chứng |
| Trùng pHash | 18 | 0 | 3 | 100.0% | 85.7% | 28 cặp từ 8 ảnh, ngưỡng khoảng cách 10 |
| Ảnh AI metadata | 30 | 0 | 0 | 100.0% | 100.0% | 30 ảnh gắn metadata AI + 30 ảnh đối chứng |

### 4.3. Bảng phân loại lỗi câu tìm kiếm

Bộ hồi quy chạy với trích xuất bằng luật và tìm kiếm trên cơ sở dữ liệu đạt 48/48 ca. Kiểm tra bổ sung qua API cho thấy 54 điều kiện số đã gán nhãn trên 47 câu đều khớp. Bảng dưới ghi các ca biên quan sát được khi gọi API. Các dòng phân biệt giới hạn bán kính, lỗi tra địa danh và trường hợp truy vấn rỗng.

| ID câu | Câu truy vấn | Kỳ vọng | Thực tế | Nhóm lỗi | Nguyên nhân | Hướng khắc phục |
|---|---|---|---|---|---|---|
| G01 | Trong 100 m quanh ĐH Bách Khoa Hà Nội | Bán kính 100 m | Áp dụng 300 m | Giới hạn bán kính | Ngưỡng tối thiểu 300 m | Hiển thị bán kính áp dụng khi phải kẹp ngưỡng. |
| G02 | Trong 15 km quanh ĐH Bách Khoa Hà Nội | Bán kính 15 km | Áp dụng 10 km | Giới hạn bán kính | Ngưỡng tối đa 10 km | Hiển thị giới hạn và bán kính áp dụng. |
| G03 | Trong 1 km quanh Tòa nhà Sao Tím Không Có Thật | Tra được tâm hoặc báo không thể tìm theo bán kính | Trả 5 tin xếp theo nội dung và cảnh báo | Tra cứu địa danh | Địa danh thử nằm ngoài bảng tra | Yêu cầu chọn một tâm hợp lệ khi bán kính là điều kiện bắt buộc. |
| Q010 | 300k | Trích xuất trần 300.000 đồng | Trích đúng trần, trả 0 tin sau khi thử 345.000 và 390.000 đồng | Thiếu kết quả phù hợp | Các lượt truy vấn đều cho kết quả rỗng | Giữ cảnh báo và cho phép người dùng đổi ngân sách. |


### 4.4. Kiểm thử nhắc lịch trên Android

Ngày 26/12/2026, bản APK Android cấu hình ngrok đã khởi động thành công trên thiết bị Android và đăng ký token FCM với backend. Lịch thử được đặt ở trạng thái đã xác nhận, với giờ hẹn cách thời điểm tạo 8 phút. Sau khi ứng dụng chuyển xuống nền và màn hình tắt, tác vụ định kỳ ghi hai mục nhắc lịch vào hộp thông báo của hai tài khoản. Android ghi nhận một thông báo FCM trên kênh appointments. Kết quả kiểm thử ghi nhận thiết bị nhận lời nhắc khi màn hình tắt. Phép thử xác nhận push trên một thiết bị Android và xác nhận lưu thông báo trong hộp thông báo của cả hai tài khoản.

## 5. Tài liệu và mã nguồn đối chiếu

- `backend/prisma/schema.prisma`: mô hình dữ liệu.
- `backend/src/search/*`: parser, LLM, geo resolver, hybrid search, embedding tự động.
- `backend/src/post_rooms/services/image-moderation.service.ts` và `tools/validate_image.py`: kiểm duyệt ảnh.
- `backend/src/appointment/*`, `backend/src/notification/push.service.ts`, `backend/src/index.ts`: lịch hẹn, push và cron.
- `backend/docker-compose.yml`: pgvector và Redis.
- `docs/HYBRID_SEARCH.md`, `docs/GEO_SEARCH.md`, `docs/EMBEDDING_PIPELINE.md`, `docs/ROOMMATE_MATCHING.md`, `docs/IMAGE_TOOLS_REPORT.md`: bằng chứng thiết kế và thực nghiệm.
