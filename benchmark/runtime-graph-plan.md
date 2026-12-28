# RT-33 · Truy vấn trạng thái hiện hành và bắt buộc kiểm tra xung đột

**Nhánh `feat/runtime-agent-workspace` · HEAD `c57c87842f2813ef8a28ad2842541cc418f9a100`**

Đã duyệt triển khai G1–G6. Xem [báo cáo kiểm chứng](runtime-graph-report.md) để biết kết quả và giới hạn. Phạm vi gồm SDD Space, MCP, CLI, HTTP, hook, hướng dẫn agent và benchmark. Giữ lịch sử, playback và giao diện xem graph. Áp dụng CON-001–006. Khi lập kế hoạch, workspace có RT-09, RT-31, RT-32 chưa commit, không có staged diff. Dấu vết ứng viên `7c2c7b60ba84c5f799e1e23c42c4152280e0dad65b29a8b3ca1ecd81ece25072` theo [cách đo RT-32](runtime-step-report.md). Trước khi bắt đầu hoặc tiếp tục, kiểm tra branch, HEAD, `git diff c57c87842f2813ef8a28ad2842541cc418f9a100`, `git diff --cached` và `git ls-files --others --exclude-standard`. Đối chiếu thay đổi với cách chọn revision, policy, schema và các đường ghi. Ghi kết luận còn phù hợp hay cần điều chỉnh. Xin duyệt lại nếu phải sửa phạm vi hoặc hợp đồng.

## Đặc tả

Agent được xem trạng thái hiện hành của nhánh liên quan. Runtime phải kiểm tra xung đột trên toàn bộ phạm vi áp dụng kể cả khi agent chỉ yêu cầu một kết quả, không tìm thấy từ khóa, mất hook hoặc dùng lại phiên cũ. Không cho phép agent tự khai đã kiểm tra. Khi cần đối chiếu, cung cấp đúng hai phía, căn cứ và phần thay đổi cần thiết. Giữ nguyên điều kiện đọc đủ tài liệu planning hiện có cho đến khi có quyết định thay đổi riêng.

### Các điểm cần sửa

- [Thu thập graph](../sdd-space/tickets/application/context/feature-knowledge.ts) duyệt cả feature và ticket được liên kết, đọc và parse mọi revision trước khi giữ bản hiện tại và bản được trích. [Search](../sdd-space/tickets/application/context/ticket-knowledge-search.ts) chấm điểm cả nguồn gốc và kế hoạch, có thể trả nhiều phiên bản cùng ticket. Ngân sách chỉ cộng từng kết quả, bản đầu có thể vượt trần. Gợi ý gọi tiếp dùng `ticket_id` trong khi MCP nhận `id`.
- [Planning](../sdd-space/sdd/runtime/context/planning-context.mjs) đã chặn contradiction và kiểm tra lại khi ghi. [Policy](../sdd-space/tickets/application/agent-policy.mjs) mặc định tắt `block_unresolved_contradictions`. [Assignment](../sdd-space/tickets/application/context/agent-assignment.mjs) phụ thuộc cờ này. Bật cờ vẫn chưa giải quyết được thiếu bằng chứng, xung đột mới, hoặc thay đổi quan hệ sau approval.
- [Link revision](../sdd-space/tickets/application/ticket-service.mjs) cho phép tạo `supersedes`. Hiện tại chỉ cần cạnh từ bản hiện tại là có thể loại một phía khỏi danh sách contradiction. Cần tách quyền đề xuất link khỏi quyền kết luận đã giải quyết.
- [Hướng dẫn agent](../.agents/skills/use-sdd-space/references/knowledge-and-workflow.md) đang yêu cầu đọc lại graph. Khi triển khai, hook chỉ đưa quyết định hiện tại và thao tác hợp lệ tiếp theo. Đường gọi trực tiếp phải qua cùng service.

### Chọn dữ liệu

1. Dùng quan hệ ticket và revision. Mỗi ticket có chuỗi revision riêng. Nhánh trong đề xuất này là nhánh kiến thức, không phải nhánh Git. Lấy revision cao nhất theo ticket bằng chỉ mục hiện có. Giữ riêng con trỏ tới bản đã duyệt. Nếu bản mới là draft thay đổi nội dung đã duyệt, báo `approval_required`, không tự áp dụng hoặc âm thầm quay về bản cũ.
2. Tạo tập kiểm tra phía server từ task, tổ tiên, yêu cầu và quyết định áp dụng trong feature cùng các phụ thuộc xuyên feature. Ban đầu giữ tối thiểu phạm vi chặn của planning. Duyệt cả hai đầu của `contradicts`, `supersedes`, `blocks` và các phụ thuộc có kiểu. Phân biệt chiều phụ thuộc với chiều phát hiện xung đột. Theo dõi tập đã duyệt để tránh lặp. Cạnh `relates_to` là gợi ý. Nếu không xác định được phạm vi, chặn thao tác được quản lý và yêu cầu làm rõ. Giảm phạm vi kiểm tra chỉ khi có dữ liệu xác nhận nhánh độc lập.
3. Tách tập hiển thị. Ưu tiên task được chỉ định, ràng buộc trực tiếp, quyết định có hiệu lực rồi mới đến xếp hạng từ khóa. Chỉ tìm trong tiêu đề và trường nội dung hiện hành theo loại ticket. Với fixture dùng specification nếu có, nếu trống lấy raw_requirement. Khi hai trường có nghĩa khác nhau, giữ vai trò từng trường và báo thiếu căn cứ nếu chưa biết trường nào chi phối. Không dùng source_snapshot, revision cũ hoặc plan đầy đủ làm dữ kiện hiện hành. Trả mã tham chiếu và đoạn liên quan, đọc chi tiết theo nhu cầu. Không dùng top-k làm tập kiểm tra.
4. Giải quyết mâu thuẫn trên metadata và bằng chứng có quyền truy cập. Revision cũ có cạnh chưa xử lý vẫn phải kiểm tra. Không tự chuyển cạnh cũ sang bản mới. Nếu endpoint thay đổi mà chưa có quyết định tương ứng, trả `needs_review`. Phát hiện chu kỳ thay thế, nhiều bản thay thế không tương thích, thiếu quyền đọc, thiếu endpoint hoặc vượt giới hạn duyệt thì trả `incomplete`. Không được diễn giải thiếu dữ liệu là an toàn.
5. Với mâu thuẫn chưa có cạnh, so sánh các ràng buộc có cấu trúc cùng subject, thuộc tính, đơn vị, điều kiện và khoảng hiệu lực. Ví dụ cùng breakpoint ≥960 px có hai số cột khác nhau. Khác breakpoint không đủ để kết luận mâu thuẫn. Text tự do chỉ tạo nghi vấn. Yêu cầu agent đối chiếu thay đổi với từng ràng buộc bị ảnh hưởng, ghi căn cứ theo revision và trường. Nếu độ phủ không đủ hoặc có nghi vấn ảnh hưởng hành vi, chuyển người có thẩm quyền. Không cam kết phát hiện mọi mâu thuẫn ngữ nghĩa.

### Luồng bắt buộc

```mermaid
flowchart TD
  A[Chọn ticket và hành động] --> B[Runtime xác định phạm vi và kiểm tra graph]
  B --> C{Kết quả}
  C -->|Thiếu hoặc lỗi| D[Chặn và yêu cầu bổ sung]
  C -->|Mâu thuẫn hoặc nghi vấn| E[Nạp hai phía và khác biệt]
  E --> F[Agent đối chiếu và ghi ảnh hưởng]
  F --> G[Người có thẩm quyền quyết định]
  G --> B
  D --> B
  C -->|Đủ và sạch| H[Trả trạng thái hiện hành và bước tiếp]
  H --> I{Thay đổi nội dung hoặc hợp đồng?}
  I -->|Có| J[Agent nộp đối chiếu với căn cứ cụ thể]
  J -->|Phát hiện vấn đề| E
  J -->|Đạt| K[Runtime lưu kết quả kiểm tra]
  I -->|Không| K
  K --> L{Kiểm tra lại trong transaction ghi}
  L -->|Cũ hoặc sai phạm vi| B
  L -->|Hợp lệ| M[Kiểm tra các gate còn lại và ghi]
```

- Search tự chạy kiểm tra và hiển thị trạng thái. Search thông thường không cấp quyền ghi. Hook ở bước mới hoặc khi khôi phục lấy kết quả từ runtime. Nếu sạch và không đổi, tái sử dụng bằng chứng đúng phạm vi, không thêm lượt gọi model chỉ để đánh dấu đã đọc.
- Khi thay đổi spec, plan hoặc hợp đồng, kiểm tra cả bản đề xuất trước khi lưu. Runtime sinh danh sách ràng buộc cần đối chiếu. Mỗi mục cần revision, trường hoặc đoạn đã cấp, kết luận phù hợp/mâu thuẫn/chưa rõ và lý do gắn với thay đổi. Service kiểm tra đủ tập, vị trí có thật, version và quy tắc xác định. Boolean, văn bản rỗng hay xác nhận chung không hợp lệ. Ghi nhận đã cấp dữ liệu không chứng minh agent đã hiểu. Quyết định mơ hồ phải được con người xác nhận.
- Khi bị chặn, chỉ cho phép đọc có quyền, lấy chi tiết xung đột, ghi blocker, yêu cầu làm rõ, đề xuất phương án sửa và thao tác xử lý được ủy quyền. Có đường riêng để sửa chính dữ kiện gây chặn. Không cấp quyền approval hoặc tự xử lý qua token assignment. Quyết định phải gắn đúng các endpoint, lý do, thẩm quyền, revision có hiệu lực và tác động. Sau quyết định chạy lại kiểm tra, nạp lại tài liệu bắt buộc đã mất hiệu lực, quay về bước đang dở. Nếu đổi nội dung được duyệt thì lập lại plan và xin duyệt.
- Chặn trước khi cập nhật nội dung, approve, cấp assignment thực thi, start, đổi trạng thái bước, đánh dấu hoàn thành bằng percent, verify, yêu cầu hoặc xác nhận review, chuyển trạng thái kết thúc và delivery do SDD quản lý. Kiểm tra cả các đường ghi tương đương, gồm thao tác trực tiếp qua service, UI, HTTP, MCP và CLI. Tách việc ghi chú khỏi thay đổi tiến độ. Kiểm tra lại trước lưu kết quả tác vụ chạy lâu. Hook không phải sandbox cho shell hoặc Git bên ngoài SDD.

## Hợp đồng đã duyệt

Giữ nguyên các tên công cụ và định dạng mặc định của caller hiện hữu. Bổ sung `view: "current"` cho `ticket_knowledge_search` và `ticket_assignment_knowledge`. Chọn mặc định này trong adapter quản lý có thương lượng phiên bản. Với hook, brief, planning và mutation response, dùng chung bộ chọn dữ liệu. Chỉ chuyển mặc định rộng hơn sau kiểm tra tương thích. Giữ `ticket_graph` và màn hình playback cho việc điều tra lịch sử. Bảo đảm search là thao tác đọc với session read-only. Chỉ tạo bằng chứng ở hoạt động runtime được phép ghi.

**Ví dụ thực thi trên dense-unresolved**. Agent tìm `{"id":2,"query":"editorial layout","view":"current","limit":1,"max_bytes":4096}`. Mẫu phản hồi dưới đây rút gọn digest, không phải payload đang chạy.

```json
{
  "id": 2,
  "heads": [{"id":4,"revision_id":144,"revision":3,"type":"decision","excerpt":"One column below 960 CSS px; three columns at 960 CSS px and above."}],
  "check":{"state":"blocked","scope_digest":"…","open":1,"conflict_ids":[3]},
  "next":{"tool":"ticket_conflict_context","arguments":{"id":2,"conflict_id":3,"scope_digest":"…"}}
}
```

1. Cạnh 3 nối revision 142 của SDD-142 và revision 144 của SDD-4. Trả phần carousel đối chiếu với grid, điều kiện áp dụng, nguồn và con trỏ tới bản gốc. Agent báo ảnh hưởng tới giao diện và test ở 959/960 px. Runtime yêu cầu mỗi phía đã được cấp đủ phần bắt buộc. Phân trang không lặp hoặc bỏ đoạn. Nếu thay đổi revision trong lúc đọc, hủy cursor và xác nhận cũ.
2. Nếu người có quyền chọn grid, lưu quyết định gắn với hai revision, nội dung lý do và phạm vi. Tạo liên kết thay thế nếu thích hợp. Thêm cạnh đơn thuần, kể cả từ revision mới nhất, không được mở khóa. Nếu người dùng chưa quyết định, giữ blocker. Khi một phía phát sinh revision mới, kiểm tra hiệu lực quyết định trước khi sử dụng.
3. Sau khi sạch, để sửa plan, runtime trả danh sách kiểm tra gắn với nội dung dự kiến. Ví dụ câu trả lời của agent cho một mục là `{"revision_id":144,"field":"raw_requirement","outcome":"compatible","reason":"AC-Grid kiểm tra 959px hiển thị 1 cột và 960px hiển thị 3 cột."}`. Đề xuất 2 cột ở 960px phải bị chặn dù agent ghi compatible. Thiếu dữ liệu cấu trúc để đối chiếu thì chuyển review. Chỉ phát hành bằng chứng sau khi xác minh toàn bộ mục.
4. Khi một bước thuần thao tác không thay đổi nội dung, service chạy kiểm tra tự động và gắn kết quả với bước. Không yêu cầu agent tải lại tài liệu trùng lặp. Phiên mới nhận lại trạng thái từ SQLite. Khi không có xung đột, không truy xuất revision lịch sử trừ yêu cầu điều tra cụ thể.

**Trạng thái** gồm `clear`, `blocked`, `needs_review`, `incomplete`. Chỉ `clear` kèm bằng chứng còn hiệu lực mới có thể qua gate. Mã từ chối gồm `conflict-check-required`, `conflict-check-stale`, `conflict-open`, `conflict-evidence-incomplete`, `conflict-resolution-forbidden`. Sai phạm vi không làm lộ nội dung ngoài quyền. Đề xuất chỉ một công cụ đọc bổ sung `ticket_conflict_context` và một thao tác nộp đối chiếu `ticket_conflict_assess`. Xử lý quyết định qua đường xác nhận của người dùng có kiểm soát, không cấp cho agent. Không tin actor do caller tự điền.

**Dữ liệu và đồng thời**. Lưu kết quả kiểm tra và quyết định bất biến trong SQLite. Ràng buộc theo workspace, ticket, revision đích, action, stage, bước, assignment hoặc danh tính planning, phiên bản policy, digest nội dung dự kiến hoặc candidate, tập revision và cạnh có ảnh hưởng, quyết định xử lý và dấu vết evidence. Tách khóa nội dung có thể dùng lại khỏi bản ghi cho phép thực hiện hành động. Không lưu token hoặc bản sao nguyên văn tài liệu. Khi ghi, kiểm tra lại trong cùng `BEGIN IMMEDIATE` với mutation. Không giữ lock khi chạy model, Git hay test. Nếu lệch, rollback và yêu cầu kiểm tra lại. Ghi nhận từ chối bằng đường audit phù hợp. Retry có khóa chống lặp. Không dùng `updated_at` đơn lẻ để suy ra freshness.

**Tương thích**. Thêm bảng và index qua migration transactional. Phiên bản workflow cũ khi tiếp tục phải kiểm tra trước lần ghi tiếp theo, không tự tạo bằng chứng cho quá khứ. Không sửa trạng thái ticket đã đóng. Phân loại quyết định cũ có căn cứ xác nhận và link agent chưa được xác nhận. Cho phép chạy kiểm kê read-only trước khi bật gate. Không coi fixture dense-resolved với cạnh do agent tạo là bằng chứng con người đã duyệt. Tạo hai biến thể độc lập. Một có quyết định hợp lệ, một chỉ có cạnh. Không thay đổi dữ liệu gốc để làm test qua.

## Kế hoạch triển khai theo thứ tự

- [x] **G1 · AC1, AC2**. Tạo fixture và oracle độc lập trong `sdd-space/tests/cli/ticket-brief.test.ts` và benchmark. Red khi query navy trúng phiên bản mới do source_snapshot hoặc payload 12 KB vượt trần. Trong `tickets/persistence/ticket-knowledge.ts` và `tickets/application/context/` chọn head và metadata trước khi parse tài liệu. Tải nội dung theo ID, phân trang ổn định với cursor ràng buộc scope, query, digest, thứ tự và quyền. Test số truy vấn bằng query plan, không đọc payload lịch sử trên đường sạch.
- [x] **G2 · AC3, AC4**. Mở rộng `sdd-space/tests/cli/agent-hooks.test.ts`. Red khi agent tự thêm supersedes làm hết xung đột. Xây bộ kiểm tra dùng chung cho planning và execution. Tách đề xuất khỏi quyết định đã xác nhận. Đối chiếu đầy đủ kể cả ngoài top-k. Test cạnh cũ, xuyên feature, chu kỳ, nghi vấn và dữ liệu ẩn.
- [x] **G3 · AC5, AC6**. Thêm kiểm thử persistence, migration, quyền và hai kết nối SQLite trong `sdd-space/tests/sdd/filesystem/`. Red khi phiên khác ghi cạnh trước commit nhưng mutation vẫn qua. Thêm lưu bằng chứng và quyết định trong `sdd/persistence/`. Gắn kết quả với bản dự kiến, kiểm tra actor, rollback và idempotency. Không tự mở khóa bằng thay đổi policy.
- [x] **G4 · AC7, AC8**. Dùng `tests/sdd/filesystem/tdd-execution.test.ts` và `tests/scripts/local-smoke.test.mjs` để tái hiện bypass trên từng đường ghi. Nối guard vào service, planning, assignment, review và delivery. Kiểm tra lại sau verifier. Nếu execution đang chạy bị thay đổi, dừng ở bước hiện tại và phục hồi đúng bước sau quyết định. Giữ nguyên mọi gate RT-09/32.
- [x] **G5 · AC9**. Nối MCP, CLI, HTTP, hook và cập nhật README, workflow, skill. Truyền cùng decision và next action. Chặn theo khả năng harness, service luôn kiểm tra. Giảm bản sao từ brief, knowledge, hook và kết quả mutation theo hợp đồng compact tùy chọn. Kiểm thử consumer hiện hữu và graph UI. Không đưa tài liệu bổ sung vào prompt khởi động.
- [x] **G6 · AC10**. Chạy benchmark ghép cặp, viết báo cáo từng vòng, review lỗi, sửa rồi chạy lại tới khi đạt hai lần liên tiếp trên cùng ứng viên. Nếu lệch mục tiêu, giữ trạng thái chưa đạt. Chạy kiểm tra đầy đủ, review-worktree và xin local review trước delivery.

### Ma trận chấp nhận và benchmark

| AC | Ca thử | Kết quả bắt buộc |
|---|---|---|
| 1 | Layout v1 navy → v2 ivory → v3 paper. Tìm navy, rồi editorial layout | Không coi navy là dữ liệu hiện hành. Một v3, không có v1/v2. Lịch sử vẫn truy xuất được khi cần |
| 2 | Một bản ghi 12.000 ký tự, tiếng Việt và emoji. Cursor cũ sau chỉnh sửa | JSON text sau redaction ≤4.096 byte, không cắt hỏng ký tự. Cursor cũ bị từ chối. Không mất hoặc lặp bản ghi |
| 3 | Limit 1, không hit hoặc xung đột ở nhánh liên kết ngoài top-k | Cùng blocker. Đổi query, giảm limit, bỏ hook không mở khóa |
| 4 | Thêm supersedes bằng agent, endpoint cũ, chu kỳ, thay đổi scope, thiếu quyền, lỗi DB | Không tự clear. Chặn khi không thể kết luận. Không rò rỉ nội dung. Quyết định hợp lệ chỉ áp dụng đúng phạm vi |
| 5 | Bỏ bước đối chiếu, sai revision, thiếu một phía, giả actor, dùng lại proof cho plan khác | Từ chối và không thay đổi trạng thái nghiệp vụ |
| 6 | Hai kết nối thay đổi cạnh giữa đọc và ghi, restart, retry | Không lọt ghi stale. Đọc lại đúng bước, không nhân đôi quyết định |
| 7 | Tắt cờ policy cũ, gọi service trực tiếp, MCP, HTTP, CLI, percent-only, đang verify có xung đột mới | Không chấp nhận tiến độ, verification hoặc delivery trái gate. Vẫn ghi được blocker |
| 8 | Đã giải quyết hợp lệ, khác breakpoint, nhánh độc lập đã xác định | Không chặn sai. Nếu scope, source, approval và evidence còn đúng thì tiếp tục. Không bỏ qua exact planning pages |
| 9 | Truy vấn lặp, compact session, hook lỗi, viewer lịch sử | Không tự tải snapshot cũ, khôi phục đủ bước, graph viewer và public callers tương thích |
| 10 | Ba profile gốc, hai biến thể resolution, tập holdout tiếng Việt, 1.000 ticket × 20 revision | Đạt ngưỡng dưới đây, báo riêng chi phí graph, tool, hook, model và các lỗi |

**Mục tiêu đề xuất**. 100% blocker được phát hiện trong tập oracle, 0 cho phép sai, 0 chặn sai trên ca sạch đã xác minh, 100% yêu cầu và quyết định bắt buộc được chuyển đủ trước khi ghi. Không dùng kết quả tiết kiệm token để bù lỗi correctness. Đường sạch không trả body lịch sử. Trên nhóm truy vấn có cùng đáp án đúng, giảm ≥60% median token của search và ≥40% median token cộng dồn cho luồng sạch. Không tính kết quả rỗng sai. Báo riêng tổng chi phí điều tra xung đột, không bỏ các lượt follow-up hoặc context lặp. Ghi p50/p95 mỗi profile sau 5 lượt làm nóng và 30 lượt đo, mục tiêu p95 không tăng quá 10% so với baseline cùng máy. So sánh query plan, số snapshot đã parse và kích thước toàn bộ text MCP. Tách token theo tokenizer cố định với usage thực tế của model. Không chạy dịch vụ trả phí khi chưa được phép.

**Lệnh regression**. Chạy `pnpm sdd:check`, `pnpm --filter sdd-space test:workspace`, `pnpm sdd:test:contracts`, `node --test benchmark/run-retrieval.test.mjs`, `pnpm sdd:build`, `pnpm sdd:test:local` và kiểm tra package. Dùng `node benchmark/run-retrieval.mjs <thư-mục-trống-chưa-tồn-tại> <profile>` và các mode `--planning`, `--intake`, `--behavioral` với thư mục riêng. Bổ sung runner G6 cho các ca gate, không diễn giải kết quả retrieval cũ là đạt gate.

## Căn cứ nghiên cứu

- [CouchDB, replication and conflicts](https://docs.couchdb.org/en/stable/replication/conflicts.html). Học cách trả bản đại diện kèm ID xung đột để đọc sau. Không coi bản thắng kỹ thuật là quyết định nghiệp vụ.
- [Kubernetes API concepts](https://kubernetes.io/docs/reference/using-api/api-concepts/). Áp dụng metadata-only và phân trang nhất quán theo phiên bản. Khi đổi snapshot, bỏ cursor và truy vấn lại.
- [SQLite isolation](https://sqlite.org/isolation.html). Dùng transaction ghi ngắn để tái kiểm tra trước mutation, xử lý lỗi tranh chấp bằng retry có giới hạn.
- [Open Policy Agent, integration](https://www.openpolicyagent.org/docs/integration). Phân biệt quyết định cho phép rõ ràng với response thành công thiếu kết quả. Áp dụng nguyên tắc này trong service hiện có.
- [Anthropic, writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents). Trả dữ liệu chọn lọc theo nhiệm vụ, có chế độ chi tiết và đo số lượt gọi bổ sung.
- Ph2 · Conflicts trong SDD Space. Kế thừa hướng clarification, phê duyệt và tiếp tục đúng bước. Đề xuất này dùng mô hình ticket và revision hiện tại.

Xem [kết quả khảo sát và giới hạn](runtime-graph-research.md).
