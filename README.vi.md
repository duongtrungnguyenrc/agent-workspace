# SDD Space

**Ngôn ngữ:** [Tiếng Việt](README.vi.md) | [English](README.md)

SDD Space là workspace phát triển phần mềm local-first, kết hợp quản lý ticket, coding agent, tri thức dự án và quy trình phát triển dựa trên đặc tả. Workspace cung cấp một góc nhìn thống nhất cho IDE, terminal, coding agent và giao diện web local.

Repository này dành cho phát triển. Xem [README bản phát hành](public/README.vi.md) để cài đặt workspace đã biên dịch và kết nối agent từ repository phát hành.

## Khả năng chính

- Ticket bền vững với đặc tả, execution plan, approval, câu hỏi, tiến độ và evidence
- Giao diện Kanban và SDD Review
- SQLite lưu trữ theo project
- Tích hợp MCP cho coding agent
- Workflow và skill có thể chỉnh sửa bằng Markdown
- Theo dõi Git, commit, pull request và kết quả kiểm thử
- Knowledge Core và context bundle theo revision
- Backup và restore

## Kiến trúc

```mermaid
flowchart LR
  Agent["Claude Code / Codex / Copilot / Antigravity"] --> Hooks["Native hooks"]
  Agent --> MCP["sdd-mcp --workspace"]
  Hooks --> CLI["sdd CLI"]
  Human["Reviewer"] --> UI["Web UI"] --> HTTP["HTTP API"]
  Human --> CLI
  MCP --> Service["Ticket service and runtime gates"]
  CLI --> Service
  HTTP --> Service
  Service --> DB[("SQLite")]
  Service --> Git["Git checkout and native tests"]
```

Xem [luồng đầy đủ](sdd-space/docs/implementation-guide.md#current-ticket-first-flow-and-skill-map), [cài đặt hook](.agents/skills/setup-sdd-runtime/SKILL.md), [Google Antigravity](public/README.vi.md#google-antigravity) và [benchmark](benchmark/README.md).

## Yêu cầu

- Node.js 24
- pnpm 11.0.9
- Git
- VS Code, Claude Code hoặc Codex (tùy chọn)
- GitHub CLI (tùy chọn)

Kiểm tra môi trường:

```bash
node --version
pnpm --version
git --version
```

## Thiết lập môi trường phát triển

Từ thư mục gốc repository:

```bash
pnpm install --frozen-lockfile
pnpm sdd:build
pnpm sdd:serve
```

Mở `http://127.0.0.1:8765`.

Kiểm tra health và CLI:

```bash
pnpm sdd --help
pnpm sdd ticket --help
curl http://127.0.0.1:8765/api/health
```

Dừng server bằng `Ctrl+C`.

### Chạy UI với hot reload

```bash
# Terminal 1
pnpm sdd:serve

# Terminal 2
pnpm sdd:dev
```

Mở `http://127.0.0.1:5173`. Vite proxy API và Socket.IO đến backend cổng 8765.

## Cấu trúc repository

```text
agent-workspace/
├── README.md
├── README.vi.md
├── public/
├── scripts/
├── sdd-space/
│   ├── cli/
│   ├── tickets/
│   ├── workspace/
│   ├── sdd/
│   ├── server/
│   ├── ui/
│   ├── scripts/
│   └── docs/
└── source/
```

## Nhật ký runtime

Mở **Runtime** tại `/runtime` để theo dõi quyết định của hook và các lệnh ticket qua workspace MCP. Server và agent cần dùng chung cơ sở dữ liệu SQLite. Khởi động lại server và tiến trình MCP đang chạy sau khi cập nhật. Lọc theo nguồn, kết quả hoặc ticket như `SDD-42`. Mở rộng một dòng để xem lý do, thời gian xử lý và toàn bộ phản hồi ở dạng dễ đọc hoặc JSON gốc. Nhấn Escape để thu gọn. Cuộn xuống để tạm dừng, chọn **Resume** để trở về sự kiện mới nhất.

UI giữ tối đa 2.000 sự kiện gần nhất và chỉ render vùng đang xem cùng vài dòng lân cận. SQLite giữ 10.000 sự kiện. UI chỉ tải phản hồi khi mở dòng. Sự kiện cũ có thể thiếu phản hồi. Log lưu toàn bộ nội dung đã trả về, không che thêm hoặc cắt ngắn. Phản hồi có thể chứa thông tin nhạy cảm của ticket hoặc prompt được trả lại. Hãy giới hạn quyền truy cập workspace và bản sao lưu. Dung lượng lưu trữ phụ thuộc kích thước phản hồi. Phiên chỉ đọc và tool ngoài phạm vi được bỏ qua. Khi hook cho phép một thao tác, hãy xem thêm bằng chứng trong ticket để xác nhận kết quả thực thi.

## Làm việc với ticket

Ticket được tổ chức theo ba cấp:

- **Group:** mục tiêu sản phẩm hoặc capability
- **Feature:** use case và acceptance criteria
- **Task:** phạm vi triển khai và evidence

Ví dụ thao tác thủ công. Thay `1` bằng ID task vừa tạo. Người dùng duyệt plan trước khi agent bắt đầu.

```bash
pnpm sdd ticket create --type task --title "Thêm bộ lọc trạng thái"
pnpm sdd ticket list --json
pnpm sdd ticket get 1 --json
```

Cập nhật đặc tả và execution plan:

```bash
pnpm sdd ticket update 1 \
  --specification @specification.md \
  --execution-plan @plan.md
```

Luồng phê duyệt và triển khai:

```bash
pnpm sdd ticket approve 1 --actor user
pnpm sdd ticket start 1
pnpm sdd ticket progress-log 1 \
  --step 1 \
  --step-status completed \
  --description "Đã kiểm tra API và UI"
```

Dùng `pnpm sdd ticket --help` để xem toàn bộ lệnh.

Sau khi hoàn tất các bước, [kiểm thử và yêu cầu review](sdd-space/docs/implementation-guide.md#approval-gate) đúng phiên bản. Chờ người dùng xác nhận trước khi bàn giao.

### Agent tương tác qua workspace MCP

Dùng `view: "current"` khi tìm kiến thức hoặc lấy brief. Đọc `check.state` kể cả khi không có kết quả. Nếu khác `clear`, dừng thao tác và làm theo [hướng dẫn xử lý xung đột](.agents/skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks). Đặt `SDD_AGENT_CONTEXT=current` cho workspace MCP để mặc định đọc bản hiện hành và rút gọn phản hồi khi sửa, chuyển trạng thái hoặc ghi tiến độ. Chỉ truy hồi lịch sử khi cần điều tra.

Cấu hình MCP client cục bộ với server stdio:

```json
{
  "command": "node",
  "args": ["/absolute/path/to/sdd-space/sdd/mcp.mjs", "--workspace"],
  "env": {
    "SDD_WORKSPACE": "/absolute/path/to/project",
    "SDD_DB": "/absolute/path/to/project/.sdd-space/workspace.sqlite"
  }
}
```

Với bản phân phối, dùng file `cli/sdd-mcp.mjs` đã cài đặt thay thế. Agent sử dụng `ticket_create`, `ticket_get`, `ticket_search`, `ticket_update`, `ticket_move` và các tool ticket, workflow, skill khác. CLI và bảng ticket vẫn dùng chung cơ sở dữ liệu. Phê duyệt, xác nhận local review và xóa ticket thuộc về người dùng. Workspace MCP chạy qua stdio cục bộ. Xem [hướng dẫn ticket cho agent](.agents/skills/use-sdd-space/references/tickets.md).

## Workspace theo project

Để dùng SDD Space với một project có sẵn:

```bash
export SDD_WORKSPACE="/absolute/path/to/project"
export SDD_DB="/absolute/path/to/project/.sdd-space/workspace.sqlite"

pnpm sdd:serve
```

Dùng cùng các biến môi trường trong mọi terminal thao tác với project đó.

### Phiên do runtime quản lý

Nút **Approve** trên bảng và trang ticket kiểm tra lại đồ thị và file nguồn cho phiên bản đang hiển thị, kể cả khi HEAD đã đổi. Nếu có phiên bản mới, hãy tải lại và xem trước khi duyệt. Vẫn chặn khi chưa đọc đủ bằng chứng, thiếu file nguồn, còn xung đột hoặc thiếu đánh giá bắt buộc. Duyệt qua CLI cần nạp lại context.

Dùng [quy trình lập kế hoạch và triển khai](.agents/skills/use-sdd-space/references/tickets.md#managed-planning-and-execution). Với task nháp, đọc đủ các trang trước khi ghi đặc tả, trước khi ghi plan và trước khi bàn giao để review. Ví dụ với file do Git theo dõi trong checkout hiện tại.

```bash
pnpm sdd ticket agent-context 42 --role planning --query "inventory limit" --path src/inventory.ts --json
```

Nếu `planning_evidence.complete` là false, lặp lại lệnh với `--after-event-id` lấy từ `event_id` mới nhất. Ghi rõ **branch và commit SHA đầy đủ** từng repo. Kiểm tra lại diff khi bắt đầu hoặc tiếp tục, đề xuất sửa plan nếu hướng cũ không còn phù hợp. Sau khi duyệt, [cấp assignment và chạy TDD](public/README.vi.md#bắt-đầu-hoặc-tiếp-tục-phiên-có-assignment) trên đúng ứng viên.

Khi sửa mã trong phiên có assignment, khai báo đường dẫn test trong cả scope triển khai và policy. Bắt đầu triển khai, viết test và lưu snapshot Git sạch chỉ thay đổi test. Trên cùng commit sạch, dùng assignment review chạy `sdd tdd-check --ticket 42 --phase red --input /tmp/red.json` với nội dung `{"red":"/absolute/path/to/red"}`. Tiếp tục phiên triển khai trên commit đó. Khi test thất bại đúng assertion, hook cho phép sửa mã trong scope qua công cụ được hỗ trợ. Nạp lại context sau khi sửa. Chạy lại Red nếu đổi branch, HEAD, reviewer hoặc đầu vào test. Điều phối viên tạo snapshot tạm ngoài phiên agent đã gán. Commit giao hàng cần được người dùng duyệt. Nếu replay lỗi hoặc bị ngắt, phải chạy lại thành công trước khi verify. Vẫn phải chạy đủ ba snapshot trước khi verify.

Dùng lệnh trực tiếp. Hook có thể bỏ sót script, wrapper và thao tác ngoài IDE. Hook không cách ly Git hay hệ thống file. Chỉ bằng chứng runtime mới mở bước xác minh. Sau khi cập nhật, cài lại plugin hoặc nâng cấp matcher của cả hai sự kiện trong cấu hình cục bộ.

## Workflow và skill

Hành vi workflow được lưu bằng Markdown tại `.agents/workflows/`. Metadata khám phá skill được lưu tại `.agents/skills/`. Có thể chỉnh hai khu vực này mà không cần thay đổi server binary.

```bash
pnpm sdd workflows
pnpm sdd workflow task-planning
pnpm sdd skills
```

## Phát triển và kiểm thử

```bash
pnpm sdd:check
pnpm --filter sdd-space test:workspace
pnpm sdd:test:contracts
node --test benchmark/run-retrieval.test.mjs
pnpm sdd:build
pnpm sdd:test:local
```

Trước khi bàn giao, chạy bộ test nhỏ nhất bao phủ thay đổi và các kiểm tra liên quan.

## Bản phân phối công khai

Biên dịch bản phân phối:

```bash
pnpm --filter sdd-space run build:release
```

Kết quả được ghi vào `sdd-space/release/`. [Workflow phát hành](.github/workflows/publish-public-release.yml) chép nội dung `public/` vào bản build trước khi xuất bản sang repository phát hành. [public/README.vi.md](public/README.vi.md) là hướng dẫn tiếng Việt đi kèm bản phát hành.

## Tài liệu kỹ thuật

- [Implementation guide](sdd-space/docs/implementation-guide.md)
