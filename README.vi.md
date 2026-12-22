# SDD Space

**Ngôn ngữ:** [Tiếng Việt](README.vi.md) | [English](README.md)

SDD Space là workspace phát triển phần mềm local-first, kết hợp quản lý ticket, coding agent, tri thức dự án và quy trình phát triển dựa trên đặc tả. Workspace cung cấp một góc nhìn thống nhất cho IDE, terminal, coding agent và giao diện web local.

Repository này chứa mã nguồn và công cụ phát triển. Hướng dẫn cho bản phân phối đã biên dịch nằm trong [PUBLIC_README.md](PUBLIC_README.md).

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

```text
Developer / Reviewer
        |
        +--> Web UI (React/Vite)
        |
        +--> Coding agent (Claude Code/Codex)
                    |
                    +--> sdd CLI
                    +--> MCP server

Express API + Socket.IO
        |
        +--> Ticket service
        +--> Workspace services
        +--> SDD workflow engine
        +--> Knowledge Core
        |
        +--> SQLite
        +--> Artifact store
        +--> Git worktrees
```

Server và CLI chạy trên máy local. Các connector ngoài sử dụng dịch vụ nguồn đã được cấu hình.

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

## Cài đặt và khởi động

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
├── PUBLIC_README.md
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

## Làm việc với ticket

Ticket được tổ chức theo ba cấp:

- **Group:** mục tiêu sản phẩm hoặc capability
- **Feature:** use case và acceptance criteria
- **Task:** phạm vi triển khai và evidence

Tạo và xem một task:

```bash
pnpm sdd ticket create --type task --kind feature --title "Thêm bộ lọc trạng thái"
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
pnpm sdd ticket local-review 1 \
  --status confirmed \
  --actor user
pnpm sdd ticket review 1
pnpm sdd ticket close 1
```

Dùng `pnpm sdd ticket --help` để xem toàn bộ lệnh.

### Agent tương tác qua workspace MCP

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

Với bản phân phối, dùng file `cli/sdd-mcp.mjs` đã cài đặt thay thế. Agent sử dụng `ticket_create`, `ticket_get`, `ticket_search`, `ticket_update`, `ticket_move` và các tool ticket, workflow, skill khác. Tool `workspace_config_get({})` trả về thông tin cấu hình workspace cho agent. CLI và bảng ticket vẫn dùng chung cơ sở dữ liệu. Phê duyệt, xác nhận local review và xóa ticket thuộc về người dùng. Workspace MCP chạy qua stdio cục bộ, khác với project MCP và run MCP có xác thực. Xem [hướng dẫn ticket cho agent](.agents/skills/use-sdd-space/references/tickets.md).

Cấu hình ở file `sdd-workspace.json` tại root workspace. `baseBranch` là nhánh gốc và `sources` là danh sách đường dẫn thư mục tương đối với workspace (không phải glob), bên trong chứa các repository source. Dùng mảng rỗng nếu không có repository con. `workspace_config_get({})` trả cả các thuộc tính JSON bổ sung cho agent, nên không lưu thông tin xác thực trong file này. `pnpm sdd:worktree` dùng các thư mục nguồn đã cấu hình; Git của workspace cần bỏ qua thư mục `.worktrees/` dưới mỗi thư mục nguồn.

```json
{
  "baseBranch": "main",
  "sources": ["source"]
}
```

## Workspace theo project

Để dùng SDD Space với một project có sẵn:

```bash
export SDD_WORKSPACE="/absolute/path/to/project"
export SDD_DB="/absolute/path/to/project/.sdd-space/workspace.sqlite"

pnpm sdd:serve
```

Dùng cùng các biến môi trường trong mọi terminal thao tác với project đó.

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
pnpm sdd:test:evaluation
pnpm sdd:build
pnpm sdd:test:local
```

Trước khi bàn giao, chạy bộ test nhỏ nhất bao phủ thay đổi và các kiểm tra liên quan.

## Bản phân phối công khai

Biên dịch bản phân phối:

```bash
pnpm --filter sdd-space run build:release
```

Kết quả được ghi vào `sdd-space/release/`. Chi tiết cài đặt và tổ chức workspace cho package phân phối nằm trong [PUBLIC_README.md](PUBLIC_README.md).

## Tài liệu kỹ thuật

- [Implementation guide](sdd-space/docs/implementation-guide.md)
