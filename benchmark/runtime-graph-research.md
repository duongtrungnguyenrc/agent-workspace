# RT-33 · Kết quả khảo sát truy vấn revision

Ngày 28/12/2026. [Kế hoạch, nguồn và tiêu chí](runtime-graph-plan.md). Không thay đổi runtime, policy, database đang sử dụng hoặc cấu hình người dùng.

## Phương pháp

Dùng phần seed và client stdio từ [runner hiện hữu](run-retrieval.mjs) tới khi tạo seed-map. Mở từng workspace SQLite tạm qua `node sdd-space/sdd/mcp.mjs --workspace` với `SDD_AGENT_WORKFLOW=work`. Dùng [fixture](seed.json) và [bộ sinh](expand-seed.mjs) nguyên bản. Gọi `ticket_graph({"id":2})` làm nguồn đối chiếu cho nghiên cứu, sau đó gọi `ticket_knowledge_search` với id 2, limit 8, max_bytes 4096. Kiểm tra thêm limit 1 và max_bytes 32768 riêng biệt. Đếm UTF-8 và token của `response.content[0].text` bằng tiktoken 0.14.0, o200k_base. Mỗi profile chạy một lần. Không phải usage model thực tế.

Cột mô phỏng là ước lượng offline từ graph đã đọc. Giữ current, loại đích supersedes từ nguồn chưa stale theo logic hiện tại, chỉ tìm trong title và specification hoặc raw_requirement khi specification trống. Cộng 3 cho cụm chính xác, 1 cho mỗi từ khớp, hòa thì ưu tiên ticket ID nhỏ. Mỗi mục có id, revision_id, title và 160 ký tự đầu. Thêm id feature, trạng thái, ID xung đột và digest 64 ký tự. Không bao gồm cursor, proof, lịch sử, chi phí đọc graph hoặc xử lý conflict. Không dùng mô phỏng này để quyết định cho phép ghi. Bản triển khai phải kiểm tra thẩm quyền và đầy đủ bằng chứng.

## Kết quả

| Profile | Graph đầy đủ, token | editorial layout, byte hiện tại | Token hiện tại → mô phỏng | article index responsive, token hiện tại → mô phỏng |
|---|---:|---:|---:|---:|
| clean | 1.045 | 3.760 | 1.028 → 165 | 700 → 218 |
| dense-resolved | 3.048 | 4.228 | 1.183 → 163 | 951 → 379 |
| dense-unresolved | 3.049 | 3.997 | 1.105 → 166 | 951 → 382 |

- Truy vấn layout trả SDD-4 v3, v2, v1 cùng SDD-3 v1 trên cả ba profile. Mô phỏng giữ v3 và SDD-3. Giảm khoảng 84–86% riêng cho truy vấn này. Với limit 1 ở dense-unresolved, baseline trả một kết quả và vẫn báo một contradiction. Cần giữ khả năng phát hiện này.
- Tìm `navy` trả cả ba bản layout, dù v3 đã đổi sang paper. Ở clean, v2 đứng đầu và câu trả lời tốn 867 token. Mô phỏng không có hit hiện hành. Không tự động dùng bản cũ khi không có kết quả.
- Ở cả hai profile dày, truy vấn article index responsive chỉ trả SDD-141 đến SDD-137. Mô phỏng trả SDD-130 đến SDD-137. Cả hai bỏ sót SDD-3, SDD-4 và SDD-9. Không đạt tiêu chí đầy đủ. Cần ràng buộc yêu cầu và quyết định bắt buộc theo quan hệ có thẩm quyền, hoặc xác nhận phạm vi khi graph chưa đủ liên kết. Không hardcode ID fixture vào thuật toán.
- Trong dense-resolved, text 4.228 byte vượt 4.096 byte. Kiểm tra riêng trên bản sao dense-unresolved bằng cách tạo requirement thuộc SDD-2 có title Oversizedxyz và raw_requirement gồm 12.000 chữ A. Tìm Oversizedxyz với limit 1 cho kết quả 12.659 byte, used_bytes báo 12.471. Đo lại sau serialize toàn bộ response và phân trang nội dung dài.

## Thử nghiệm xung đột trên bản sao riêng

Thực thi tuần tự bằng MCP ở chế độ work trên bản sao dense-unresolved. ID chỉ áp dụng cho fixture này.

| Thao tác | Quan sát |
|---|---|
| `ticket_knowledge_search({"id":2,"query":"zxqnoterm934","limit":1,"max_bytes":4096})` | Không có hit, unresolved_contradictions bằng 1 |
| `ticket_link_revision({"id":4,"from_revision_id":144,"to_revision_id":142,"link_type":"supersedes"})` | Thành công, actor là agent |
| Lặp lại chính truy vấn đầu | Không có hit, unresolved_contradictions bằng 0 |

Thử nghiệm chứng minh tác động lên phép đếm hiện hành. Không thực hiện approve, không kết luận đã vượt mọi gate. Đề xuất ưu tiên khóa quyền xác nhận xử lý trước khi ẩn lịch sử khỏi agent. Giữ case này làm Red cho G2. Trường hợp dense-resolved nguyên bản cũng dùng link do agent tạo nên phải tách khỏi ca đã được con người xác nhận.

## Phạm vi xác minh

Đã đối chiếu service, schema và consumer với CON-001–006. Chưa chạy benchmark ứng viên production, native host, toàn bộ regression hoặc thay đổi schema. Chi phí đo giới hạn ở text MCP từng lượt. Agent vẫn có thể mất token ở brief, planning pages, kết quả ghi và lịch sử hội thoại. Đo tổng các lượt trong G6 trước khi tuyên bố đạt mục tiêu.
