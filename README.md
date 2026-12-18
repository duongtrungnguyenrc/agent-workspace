# SDD Space — AI Workspace for Software Development

SDD Space là môi trường phát triển phần mềm local-first, kết hợp quản lý công việc, coding agent, tri thức dự án và quy trình phát triển dựa trên đặc tả (Spec-Driven Development, SDD). Developer có thể làm việc trong IDE, terminal hoặc giao diện web và theo dõi tiến độ, quyết định, phiên bản yêu cầu, kết quả kiểm thử và lịch sử bàn giao trong cùng một workspace.

Repository này là mã nguồn của nền tảng. Có thể dùng chính workspace để phát triển SDD Space hoặc quản lý một dự án phần mềm khác. Bản phân phối đã biên dịch có hướng dẫn riêng tại [PUBLIC_README.md](PUBLIC_README.md).

## Mục lục

- [SDD Space giải quyết vấn đề gì?](#sdd-space-giải-quyết-vấn-đề-gì)
- [Kiến trúc](#kiến-trúc)
- [Cấu trúc repository](#cấu-trúc-repository)
- [Cài đặt và khởi động](#cài-đặt-và-khởi-động)
- [Tổ chức dự án](#tổ-chức-dự-án)
- [Quy trình quản lý công việc](#quy-trình-quản-lý-công-việc)
- [Quy trình SDD](#quy-trình-sdd)
- [Knowledge Core và Context](#knowledge-core-và-context)
- [Skills, workflows và coding agents](#skills-workflows-và-coding-agents)
- [Agent Gateway](#agent-gateway)
- [An toàn và lưu trữ](#an-toàn-và-lưu-trữ)
- [Phát triển và kiểm thử](#phát-triển-và-kiểm-thử)
- [Cập nhật và phân phối](#cập-nhật-và-phân-phối)
- [Xử lý sự cố](#xử-lý-sự-cố)
- [Tình trạng triển khai](#tình-trạng-triển-khai)

## SDD Space giải quyết vấn đề gì?

| Nhu cầu                                       | Khả năng của workspace                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Biến ý tưởng thành công việc có thể thực hiện | Ticket theo loại group, feature, task. Đặc tả, kế hoạch, câu hỏi, phê duyệt và checklist.                  |
| Cung cấp đúng ngữ cảnh cho agent              | Skills, hướng dẫn dự án, CodeGraph, AgentMemory, Knowledge Core và Context Bundle có tham chiếu phiên bản. |
| Kiểm soát việc thực thi                       | Workflow có checkpoint, policy theo project, quyền actor, worktree và phê duyệt theo revision.             |
| Phối hợp người và agent                       | Kanban, Agent Console, phiên trò chuyện, câu hỏi có phân loại và giao diện SDD Review.                     |
| Truy vết kết quả                              | Activity, artifact, evidence, trạng thái run, Git commit, kiểm thử, PR và pipeline metadata.               |
| Theo dõi tài nguyên AI                        | Gateway quản lý provider, model, routing, chi phí, token, giới hạn và phiên đang chạy.                     |
| Khôi phục sau gián đoạn                       | SQLite, lịch sử revision, lease, retry có giới hạn và backup/restore.                                      |

## Kiến trúc

SDD Space sử dụng Node.js, TypeScript, Express, SQLite và React/Vite. Máy phát triển chạy local server, lưu giữ dữ liệu nghiệp vụ và gọi các runtime hoặc model provider đã cấu hình.

```mermaid
flowchart TB
    Human["Developer / Product Owner / Reviewer"]
    IDE["VS Code / Codex / Claude Code"]
    Web["React Kanban & SDD Review"]
    SDD["sdd CLI"]
    MCP["sdd-mcp"]
    API["Express API + Socket.IO"]
    Tickets["Ticket service"]
    Workspace["Workspace skills / workflows / settings"]
    Engine["SDD Engine"]
    Knowledge["Knowledge Core & Context Compiler"]
    Gateway["Agent Gateway"]
    Runtime["Codex App Server / Claude Agent SDK"]
    Provider["Model providers"]
    DB[("SQLite")]
    Artifacts[("SDD artifact blobs")]
    Git["Project files / Git worktree"]
    Sources["Source snapshots / Jira MCP"]
    Human --> Web
    Human --> IDE
    IDE --> SDD
    IDE --> MCP
    Web --> API
    SDD -->|ticket| Tickets
    SDD --> Workspace
    SDD --> API
    MCP --> Engine
    API --> Tickets
    API --> Workspace
    API --> Engine
    API --> Gateway
    Engine --> Knowledge
    Sources --> Knowledge
    Tickets --> DB
    Workspace --> DB
    Engine --> DB
    Knowledge --> DB
    Engine --> Artifacts
    Engine --> Git
    Gateway --> DB
    Gateway --> Runtime
    Gateway --> Provider
    Runtime --> Provider
    Runtime --> Git
```

### Các thành phần và trách nhiệm

- **Ticket service** quản lý vòng đời ticket, cây group/feature/task, đặc tả, approval, câu hỏi, tiến độ, sự kiện và Git metadata. CLI và HTTP sử dụng chung các module này.
- **Workspace services** quản lý cách tìm project root, skill, marketplace, workflow Markdown, settings và revision của hướng dẫn.
- **SDD Engine** quản lý project configuration, Work Item, Agent Ticket, Executable Ticket, context, policy, workflow run và evidence.
- **Knowledge Core** lưu tri thức theo project và revision, kiểm tra provenance và truy xuất các quan hệ liên quan.
- **Gateway** quản lý provider và model, điều phối runtime, kiểm soát giới hạn và ghi nhận hoạt động.
- **Local API và UI** cung cấp các điểm tương tác cho người dùng và agent. Socket.IO thông báo thay đổi của board và hoạt động runtime.
- **SQLite và artifact store** lưu trạng thái bền vững. Git lưu mã dự án, commit và các khai báo cấu hình cần review.

CLI thống nhất `sdd` cung cấp `sdd ticket` để quản lý ticket, các lệnh workspace để quản lý skill và workflow, cùng các lệnh SDD để quản lý project, tri thức, revision và workflow thực thi có bằng chứng. Các thao tác khác tên có thể gọi trực tiếp như `sdd list`. Với `approve`, `review` và `cancel`, dùng namespace `ticket` hoặc ID ticket dạng số để phân biệt với thao tác project/run. Các khái niệm Kanban ticket và SDD Work Item có hợp đồng dữ liệu riêng. Khi sử dụng cả hai, cần liên kết nguồn yêu cầu và ghi lại revision tương ứng trong quá trình làm việc.

## Cấu trúc repository

```text
agent-workspace/
├── AGENTS.md                      # Quy tắc phát triển repository
├── README.md                      # Tài liệu kiến trúc và hướng dẫn
├── PUBLIC_README.md               # Hướng dẫn bản phân phối
├── package.json                    # Lệnh pnpm tại root
├── .agents/
│   ├── skills/                     # Skills cho coding agents
│   ├── workflows/                  # Workflow Markdown và checkpoint
│   └── templates/                  # Mẫu plugin skill
├── scripts/                        # Setup, update, backup, restore
├── source/                         # Vị trí tùy chọn cho mã dự án
└── sdd-space/
    ├── cli/                        # Dispatcher và composition root
    ├── tickets/
    │   ├── application/             # Ticket service và business rules
    │   └── persistence/             # Ticket repository, plan, history
    ├── workspace/                   # Skills, workflows, paths, settings
    ├── sdd/
    │   ├── application/             # Context, policy, workflow runtime
    │   ├── contracts/               # Zod schemas, data/API contracts
    │   ├── persistence/             # SQLite, migrations, knowledge
    │   ├── filesystem/              # Git, worktree, verification, artifacts
    │   ├── interfaces/              # HTTP, MCP, source adapters
    │   ├── evaluation/              # Dataset và benchmark
    │   ├── cli.mjs                  # SDD CLI
    │   └── mcp.mjs                  # Workflow MCP server
    ├── server/                      # Express, Gateway, security, watchers
    ├── ui/                          # React, Vite, Kanban, Agent Console
    ├── scripts/                     # Phát hành và integration probes
    └── docs/                        # Tài liệu chi tiết và tracker
```

Các module nghiệp vụ được tổ chức theo trách nhiệm trong cùng pnpm package. `cli/domain.mjs` lắp ghép các module với server. Các quy tắc thuần của ticket có thể chạy độc lập với SQLite và HTTP. Xem [Workspace restructure](sdd-space/docs/workspace-restructure.md) và [SDD baseline](sdd-space/docs/sdd-baseline.md).

## Cài đặt và khởi động

### 1. Yêu cầu môi trường

| Công cụ                                       | Mục đích                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| Node.js 24                                    | Môi trường được dùng để kiểm thử SDD, hỗ trợ Node SQLite và TypeScript type stripping |
| pnpm 11.0.9                                   | Phiên bản pin trong package.json                                                      |
| Git                                           | Repository, branch, worktree và commit                                                |
| VS Code (tùy chọn)                            | Làm việc với coding agent trong IDE                                                   |
| Codex / Claude Code                           | Runtime coding agent khi cần chạy tác vụ thực tế                                      |
| GitHub CLI (tùy chọn)                         | Thao tác GitHub và PR khi workflow yêu cầu                                            |
| CodeGraph / AgentMemory (tùy chọn cho server) | Công cụ bổ trợ ngữ cảnh cho agent                                                     |

Kiểm tra phiên bản:

```bash
node --version
pnpm --version
git --version
```

### 2. Chạy web workspace

Nếu chưa có source checkout, clone repository từ URL mà nhóm phát triển cung cấp rồi vào thư mục vừa clone. Từ root của repository:

```bash
pnpm install --frozen-lockfile
pnpm sdd:build
pnpm sdd:serve
```

Mở **http://127.0.0.1:8765**. Server in ra URL thực tế và đường dẫn SQLite khi khởi động.

Trong terminal khác, kiểm tra:

```bash
pnpm sdd --help
pnpm sdd ticket --help
curl http://127.0.0.1:8765/api/health
```

Health endpoint phản ánh khả năng truy cập database và áp dụng cấu hình xác thực của server. Dừng server bằng `Ctrl+C` tại terminal khởi động.

### 3. Setup tích hợp coding agent

Nếu muốn tự động chuẩn bị môi trường agent trên macOS/Linux hoặc shell Bash tương thích, chạy từ root:

```bash
bash scripts/setup.sh
```

Script cài dependencies, build UI, giữ database hiện có, cài/khởi tạo CodeGraph, cấu hình AgentMemory và liên kết skill cho Claude Code/Codex. Script sử dụng package registry và có thể cài công cụ toàn cục. Reload IDE hoặc khởi động lại phiên agent sau khi setup.

Sử dụng bước 2 nếu chỉ muốn chạy local server và tự quản lý công cụ agent.

### 4. Phát triển UI với hot reload

Terminal 1 chạy backend:

```bash
pnpm sdd:serve
```

Terminal 2 chạy Vite:

```bash
pnpm sdd:dev
```

Mở **http://127.0.0.1:5173**. Vite proxy API và Socket.IO đến backend cổng 8765.

```mermaid
flowchart LR
    Browser["Browser :5173"] --> Vite["Vite dev server"]
    Vite -->|"/api + /socket.io"| Express["Express :8765"]
    Express --> DB[("SQLite")]
    Express --> Gateway["Gateway"]
    Browser2["Browser :8765"] --> Express
```

## Tổ chức dự án

### Workspace root và project root

Có hai cách tổ chức phổ biến:

- Phát triển ngay trong repository này, dùng chính root làm workspace.
- Dùng repository phần mềm riêng, trỏ SDD Space vào đường dẫn dự án đó. Có thể đặt dự án bên dưới `source/` hoặc ở một repository khác. Root Git của nền tảng bỏ qua nội dung trong `source/` theo cấu hình hiện tại.

```text
my-project/
├── .git/
├── AGENTS.md
├── PROJECTS.md                    # Hướng dẫn theo project
├── .agents/
│   ├── skills/
│   └── workflows/
├── .sdd/
│   ├── project.yaml
│   └── workflows/
│       └── ticket-to-delivery.yaml
├── .sdd-space/
│   ├── workspace.sqlite
│   └── sdd-artifacts/
└── ...                            # Mã nguồn dự án
```

Thư mục `.agents/` chứa hướng dẫn và workflow agent. Thư mục `.sdd/` chứa cấu hình và workflow thực thi SDD. Thư mục `.sdd-space/` chứa dữ liệu vận hành.

Với project riêng, có thể chạy các lệnh từ root mã nguồn SDD Space và chọn đích rõ ràng:

```bash
PROJECT_ROOT="/absolute/path/to/my-project"
export SDD_WORKSPACE="$PROJECT_ROOT"
export SDD_DB="$PROJECT_ROOT/.sdd-space/workspace.sqlite"

pnpm sdd:serve --port 8765
```

Dùng cùng hai biến trong mọi terminal gọi `sdd` cho project đó. Với SDD CLI, truyền thêm `--root "$PROJECT_ROOT"` để chọn đúng cấu hình. `SDD_WORKSPACE` chọn workspace và database mặc định của workspace đó. `SDD_DB` ghi đè đường dẫn database khi cần. Xem [Public workspace layouts](PUBLIC_README.md#where-your-work-lives) để sử dụng bản phân phối.

## Quy trình quản lý công việc

### Ticket hierarchy

```mermaid
flowchart TD
    G["Group — User story / Capability"]
    F1["Feature — Use case"]
    F2["Feature — Use case"]
    T1["Task — Backend"]
    T2["Task — Frontend"]
    T3["Task — Verification"]
    G --> F1
    G --> F2
    F1 --> T1
    F1 --> T2
    F2 --> T3
```

| Loại    | Nội dung                                                               |
| ------- | ---------------------------------------------------------------------- |
| Group   | Mục tiêu sản phẩm, nhóm chức năng hoặc user story                      |
| Feature | Use case, actor, luồng chính/phụ, business rules, acceptance criteria  |
| Task    | Phạm vi triển khai, specification, execution plan, tiến độ và evidence |

Task có thể đứng độc lập, hoặc thuộc group/feature. Ticket nguồn như Jira hay GitHub Issue có thể được ghi qua source ID, URL và snapshot.

### Vòng đời

```mermaid
flowchart LR
    Open["open"] --> Plan["Specification + execution plan"]
    Plan --> Approval{"Human approval"}
    Approval -->|Feedback| Plan
    Approval -->|Approved + start| Running["in_progress"]
    Running -->|Need decision| Hold["hold"]
    Hold -->|Answer and resume| Running
    Running --> LocalReview["Local review"]
    LocalReview -->|Changes requested| Running
    LocalReview -->|Confirmed| Review["in_review"]
    Review --> Closed["closed"]
    Running --> Cancelled["cancelled"]
    Hold --> Cancelled
```

Đây là luồng điển hình của workflow implementation. Workflow đang được chọn trên ticket quyết định checkpoint và điều kiện cụ thể. Plan sử dụng checklist Markdown cấp đầu với từng bước `- [ ]`. Khi plan thay đổi, approval cũ có thể mất hiệu lực. Commit và PR metadata phải tuân theo local-review gate khi workflow yêu cầu.

### Ví dụ sử dụng

Tạo một task đơn giản:

```bash
pnpm sdd ticket create --type task --kind feature --title "Thêm bộ lọc trạng thái"
pnpm sdd ticket list --json
pnpm sdd ticket get 1 --json
```

Thay ID 1 bằng ID mà lệnh create trả về. Tạo `specification.md` với mục tiêu, hành vi mong đợi và acceptance criteria. Ví dụ criteria cho bộ lọc gồm hiển thị đúng ticket khi chọn một trạng thái và trả về toàn bộ danh sách khi xóa bộ lọc. Tạo `plan.md` với các bước triển khai:

```markdown
- [ ] Kiểm tra API và trạng thái filter hiện tại
- [ ] Triển khai và kết nối filter
- [ ] Chạy kiểm thử và review thay đổi
```

```bash
pnpm sdd ticket update 1 --specification @specification.md --execution-plan @plan.md
pnpm sdd ticket approve 1 --actor user
pnpm sdd ticket start 1
pnpm sdd ticket progress-log 1 --step 1 --step-status completed --description "Đã kiểm tra API và UI"
pnpm sdd ticket get 1 --json
```

Khi có vấn đề cần người có thẩm quyền quyết định:

```bash
pnpm sdd ticket questions 1 --category requirement --questions "- Có cần lưu bộ lọc khi reload không?"
pnpm sdd ticket questions 1 --category requirement --question 1 --answer "Có, lưu theo người dùng." --actor user
pnpm sdd ticket move 1 --status in_progress --description "Đã có quyết định và tiếp tục triển khai"
```

Các category gồm requirement (BA/Product Owner), design (Designer/UX), technical (Tech Lead/Developer), operations (DevOps/Admin/PM). Câu trả lời được lưu ngay trong section tương ứng.

Sau khi hoàn tất checklist và kiểm thử, agent yêu cầu local review. Nội dung description cần nêu các file thực tế đã sửa, kết quả test và cách review local. Reviewer xác nhận sau khi kiểm tra diff và bằng chứng:

```bash
pnpm sdd ticket local-review 1 --status requested --description "Các file đã sửa, kết quả test và cách review local"
pnpm sdd ticket local-review 1 --status confirmed --actor user
pnpm sdd ticket review 1
pnpm sdd ticket close 1
```

Tham khảo `pnpm sdd ticket --help` để ghi commit, PR, pipeline, tìm ticket liên quan (`smart-search`), xem event và activity.

## Quy trình SDD

SDD quản lý các đối tượng nghiệp vụ có revision, nguồn trích dẫn và trạng thái thực thi. Luồng mặc định `ticket-to-delivery` được tạo khi khởi tạo project.

### Đối tượng chính

| Đối tượng           | Trách nhiệm                                                               |
| ------------------- | ------------------------------------------------------------------------- |
| Source snapshot     | Nội dung nguồn tại thời điểm thu thập, metadata, quyền truy cập và hash   |
| Work Item           | Yêu cầu cần xử lý, tham chiếu nguồn và revision                           |
| Context Bundle      | Ngữ cảnh đã tổng hợp, tri thức liên quan, citation, conflict và thiếu sót |
| Context Session     | Ngữ cảnh gắn với một run và checkpoint                                    |
| Agent Ticket        | Đề xuất triển khai có thể được con người review                           |
| Executable Ticket   | Revision đã được phê duyệt làm căn cứ kiểm tra quyền thực thi             |
| Workflow Run        | Phiên chạy lưu checkpoint, event, trạng thái, attempt và lease            |
| Artifact / Evidence | Kết quả, nội dung hash, provenance và bằng chứng kiểm tra                 |
| Finding             | Kết quả kiểm tra rule hoặc invariant trên phạm vi xác định                |

### Workflow ticket-to-delivery

```mermaid
flowchart TD
    W["Work Item + pinned configuration"] --> Intent["Parse intent"]
    Intent --> Discover["Discover context"]
    Discover --> Ready{"Context readiness"}
    Ready -->|Ready| Proposal["Write Agent Ticket proposal"]
    Ready -->|Conflict| Clarify["Human clarification"]
    Clarify --> Discover
    Ready -->|Blocked| Held["Held"]
    Proposal --> Approve{"Review proposal"}
    Approve -->|Changes requested| Discover
    Approve -->|Approved| Execute["Execute approved revision"]
    Approve -->|Rejected| Held
    Execute --> Verify["Trusted verification"]
    Verify -->|Changes requested| Discover
    Verify -->|Failed / blocked| Held
    Verify -->|Passed| Review{"Review delivery"}
    Review -->|Approved| Deliver["Deliver approved work"]
    Review -->|Rejected| Held
    Deliver --> Done["Succeeded"]
```

Khi run bắt đầu, engine pin Work Item, workflow definition, configuration và policy. Trạng thái, timeline và checkpoint kế tiếp được ghi theo transaction. Idempotency key kiểm soát request lặp lại. Worker sử dụng lease và giới hạn retry cho bước tự động. Effect bị gián đoạn có thể chuyển sang review để xác định kết quả trước khi tiếp tục.

### Khởi tạo project và kết nối SDD

Ví dụ dùng root của một repository dự án đã tồn tại. Các lệnh chạy từ repository SDD Space:

```bash
PROJECT_ROOT="/absolute/path/to/my-project"
export SDD_WORKSPACE="$PROJECT_ROOT"
export SDD_DB="$PROJECT_ROOT/.sdd-space/workspace.sqlite"

pnpm sdd init --root "$PROJECT_ROOT" --project my-project --name "My Project"
pnpm sdd validate-config --root "$PROJECT_ROOT" --json
pnpm sdd bootstrap --root "$PROJECT_ROOT"
```

`init` tạo manifest, workflow mặc định và database. Nếu `.sdd/` đã tồn tại, dùng validate-config để kiểm tra cấu hình hiện có. Bootstrap tạo owner local và credential project có thời hạn 24 giờ.

Khởi động `pnpm sdd:serve` với cùng workspace và DB trong một terminal. Trong terminal thứ hai, thiết lập lại các biến môi trường ở trên rồi chạy:

```bash
pnpm sdd login --root "$PROJECT_ROOT"
pnpm sdd sync --root "$PROJECT_ROOT"
pnpm sdd activate --root "$PROJECT_ROOT"
pnpm sdd diagnostics --root "$PROJECT_ROOT"
```

- `sync` stage bundle cấu hình đã validate.
- `activate` kích hoạt revision cấu hình qua quyền project administrator.
- `diagnostics` hiển thị runnable work, lease, checkpoint cần review và context blocker.

Khi thay đổi nội dung cấu hình, tăng revision của manifest và của workflow bị thay đổi trước khi sync. Credential mặc định lưu bên ngoài checkout tại `~/.config/sdd-space/sdd-sessions/`. Có thể truyền đường dẫn credential riêng qua `--credential-file`.

### Tạo Work Item và bắt đầu run

Tạo file `work-item.json`:

```json
{
  "id": "filter-status",
  "title": "Thêm bộ lọc trạng thái",
  "description": "Cho phép người dùng lọc danh sách theo trạng thái và hiển thị số kết quả."
}
```

Lệnh `work-item` trả về đối tượng `ref` chứa danh tính và revision. Truyền nguyên đối tượng đó vào trường `workItem` khi tạo run. Ví dụ sau tạo file request từ kết quả thực tế:

```bash
node --no-warnings=ExperimentalWarning sdd-space/cli/sdd.mjs work-item \
  --root "$PROJECT_ROOT" --input work-item.json --json > work-result.json

node -e 'const fs = require("node:fs"); const work = JSON.parse(fs.readFileSync("work-result.json", "utf8")); fs.writeFileSync("run.json", JSON.stringify({workflowId:"ticket-to-delivery", workItem:work.ref, requestId:"filter-status-run-1"}, null, 2))'

pnpm sdd run --root "$PROJECT_ROOT" --input run.json --json
```

Dùng ID run trả về cho các lệnh sau:

```bash
pnpm sdd status --root "$PROJECT_ROOT" --run RUN_ID
pnpm sdd api-schema > sdd-api-schema.json
```

Sau khi context discovery tạo bundle, dùng `pnpm sdd context --root "$PROJECT_ROOT" --run RUN_ID` để đọc ngữ cảnh. Khi có dữ liệu review, dùng `pnpm sdd review --root "$PROJECT_ROOT" --run RUN_ID`. Ngay sau khi tạo run, các dữ liệu này có thể chưa tồn tại. Nếu thiếu context hoặc chưa có executor cho checkpoint tiếp theo, run có thể chờ review. Mở **SDD Review** trên Kanban, nhập project ID và token local để xem run, timeline, bundle, proposal và các quyết định. Với CLI, dùng schema để tạo chính xác payload cho `draft`, `approve` và `answer`. Các thao tác này gắn với đúng revision và checkpoint đang chờ.

### Thực thi, kiểm thử và Git delivery

```mermaid
sequenceDiagram
    participant H as Reviewer
    participant S as SDD Engine
    participant G as Git worktree
    participant E as Registered Executor
    participant V as Trusted Verifier
    H->>S: Approve exact Agent Ticket revision
    S->>S: Check authority and current context
    S->>G: Prepare authorized worktree
    S->>E: Dispatch registered action with lease
    E->>G: Implement approved changes
    E->>S: Record execution result
    S->>V: Verify candidate and rules
    V->>G: Inspect commit / diff / worktree
    V->>S: Evidence + verification receipt
    S->>H: Delivery review
    H->>S: Approve delivery
    S->>G: Recheck Git evidence and policy
    S->>S: Record delivery outcome
```

SDD hỗ trợ các thao tác `git-observe`, `git-prepare`, `git-commit-prepare`, `git-commit`, `verify`, `git-deliver`, invariant waiver và audit. Dùng schema và hướng dẫn [Trusted local verification](sdd-space/docs/sdd-baseline.md#trusted-local-verification) để xây dựng request đúng revision, hash và repository. Việc push hoặc tạo PR phụ thuộc executor và phê duyệt tương ứng.

Giao diện và API hiện hỗ trợ kiểm thử hành trình bằng fixture và executor cục bộ. Tích hợp live Gateway executor cho toàn bộ workflow SDD và mức cưỡng chế của harness/OS vẫn thuộc điều kiện triển khai đang được đánh giá.

## Knowledge Core và Context

### Mô hình tri thức

```mermaid
flowchart TD
    Entity["Entity + immutable revision"]
    Claim["Claim + lifecycle/confidence"]
    Rel["Typed Relationship"]
    Source["Source Snapshot + permission scope"]
    Ev["Evidence"]
    Bundle["Context Bundle"]
    Session["Context Session"]
    Run["Workflow Run"]
    Claim --> Entity
    Rel --> Entity
    Ev -->|Supports / refutes| Claim
    Ev --> Source
    Rel --> Ev
    Entity --> Bundle
    Claim --> Bundle
    Rel --> Bundle
    Bundle --> Session
    Session --> Run
```

Entity đại diện cho Work Item, requirement, decision, module và những đối tượng có danh tính ổn định. Claim biểu diễn một khẳng định. Relationship nối các revision của entity theo loại quan hệ. Evidence hỗ trợ hoặc bác bỏ claim và giữ thông tin nguồn. Dữ liệu có lifecycle, phạm vi project, actor, revision và content hash.

Context Compiler kết hợp truy xuất từ khóa và đồ thị trong phạm vi được phép. Claim đã xác nhận, quan hệ, nguồn hiện hành và conflict ảnh hưởng readiness. Khi nguồn đổi revision hoặc bị hạn chế quyền truy cập, context cũ có thể mất hiệu lực và cần compile lại.

### Nhập và tìm kiếm tri thức

Tạo file nguồn:

```json
{
  "key": "requirements/filter-status",
  "title": "Status filter requirements",
  "text": "Người dùng có thể lọc danh sách theo trạng thái."
}
```

```bash
pnpm sdd source-import --root "$PROJECT_ROOT" --input source.json
pnpm sdd search --root "$PROJECT_ROOT" --query "filter"
pnpm sdd changes --root "$PROJECT_ROOT" --filter reviewable
pnpm sdd notifications --root "$PROJECT_ROOT"
```

Dùng lại key khi refresh nguồn. Có thể truyền nội dung file UTF-8 tối đa 128 KiB qua `--source-file`. `source-inspect`, `retrieve` và `traverse` sử dụng cấu trúc request từ API schema.

Jira MCP pilot cho phép đồng bộ dữ liệu read-only qua connection configuration và credential trong vault. Xem [Local source imports and Jira pilot](sdd-space/docs/sdd-baseline.md#local-source-imports-and-jira-pilot).

### MCP cho agent

SDD MCP có hai chế độ. Project MCP hỗ trợ agent ngay từ lúc tìm hiểu yêu cầu và Knowledge Graph, nhập nguồn, tạo Work Item, staging proposal, bắt đầu run và xem trạng thái. Run MCP giới hạn công cụ trong checkpoint được cấp quyền và lease hiện hành.

```mermaid
flowchart LR
    Agent["Coding agent"] --> Project["Project MCP"]
    Agent --> Run["Run MCP"]
    Project --> API["Authenticated local API"]
    API --> Engine["SDD Engine"]
    Run --> Engine
    Reviewer["Human reviewer"] --> UI["SDD Review / CLI"]
    UI --> API
```

Để kết nối project MCP, project administrator cấp một developer session riêng cho coding agent:

```bash
pnpm sdd member-session --root "$PROJECT_ROOT" --member coding-agent --role developer --output /private/path/agent.json
```

Cấu hình MCP stdio cho coding agent bằng đường dẫn tuyệt đối:

```json
{
  "mcpServers": {
    "sdd-project": {
      "command": "node",
      "args": [
        "/path/to/agent-workspace/sdd-space/sdd/mcp.mjs",
        "--credential-file",
        "/private/path/agent.json",
        "--server",
        "http://127.0.0.1:8765"
      ]
    }
  }
}
```

Agent có thể dùng `space_search`, `space_neighbors`, `work_item_create`, `proposal_stage`, `workflow_start`, `workflow_status` và các tool nhập nguồn, context, notification, evidence. Các tool gọi API project đã xác thực, áp dụng quyền của session mỗi lần gọi. Human reviewer thực hiện approval qua UI hoặc CLI.

Run MCP sử dụng `--db FILE --project ID --run ID`, secret `SDD_MCP_TOKEN` và `--lease` khi runner có quyền submit checkpoint. Chế độ này hỗ trợ stdio hoặc Streamable HTTP loopback. Xem [Knowledge and workflow tools](.agents/skills/use-sdd-space/references/knowledge-and-workflow.md) và [Local workflow MCP](sdd-space/docs/sdd-baseline.md#local-workflow-mcp).

## Skills, workflows và coding agents

Skills nằm trong `.agents/skills/*/SKILL.md`, chứa mô tả capability và hướng dẫn để agent sử dụng. Workflows nằm trong `.agents/workflows/*.md`, chứa stage, transition, gate, skill và instructions. Workflow Markdown có thể gọi workflow khác và được chỉnh qua UI.

| Workflow            | Mục đích                                         |
| ------------------- | ------------------------------------------------ |
| codebase-bootstrap  | Thu thập chức năng/use case từ codebase          |
| documentation       | Chuyển yêu cầu thành group và feature            |
| design-extraction   | Thu thập thiết kế, design context                |
| github-issue-source | Đọc và lưu nguồn GitHub Issue                    |
| task-planning       | Chuẩn bị specification và execution plan         |
| task-implementation | Thực thi task đã duyệt, kiểm thử, review, Git/PR |
| clarification       | Xử lý câu hỏi và quyết định cần bổ sung          |

```mermaid
flowchart TD
    Req["Yêu cầu / codebase / thiết kế"] --> Intake{"Loại công việc"}
    Intake --> Bootstrap["codebase-bootstrap"]
    Intake --> Doc["documentation"]
    Intake --> Design["design-extraction"]
    Intake --> Source["github-issue-source"]
    Bootstrap --> Plan["task-planning"]
    Doc --> Plan
    Design --> Plan
    Source --> Plan
    Plan --> Clear{"Đủ thông tin?"}
    Clear -->|No| Clarify["clarification"]
    Clarify --> Plan
    Clear -->|Yes| Appr{"Plan approved?"}
    Appr -->|Feedback| Plan
    Appr -->|Yes| Impl["task-implementation"]
    Impl --> Review["Verification + review + delivery"]
```

Dùng `$use-sdd-space` khi cần phát triển theo đặc tả và Knowledge Graph của dự án. Skill hướng dẫn truy xuất requirement, decision, invariant và evidence qua MCP hoặc CLI, theo dõi checkpoint và xác minh triển khai theo revision đã được duyệt.

Một số skills chính gồm `documenter`, `doc-collector`, `design-collector`, `clarifier`, `github-source`, `task-implementer`, `using-git-worktrees` và `use-sdd-space`. Dùng các lệnh khám phá trực tiếp:

```bash
pnpm sdd skills --json
pnpm sdd workflows --json
pnpm sdd workflow task-planning
pnpm sdd workflow task-implementation
```

Trên web, sử dụng Skills và Workflows để xem, thêm hoặc sửa skill, quản lý marketplace và chỉnh stages. Agent đang chạy có thể cần reload khi hướng dẫn hoặc workflow được chỉnh từ UI. `pnpm sdd ticket reload TICKET_ID` trả về workflow hiện tại cùng danh sách thay đổi cần đọc.

CodeGraph hỗ trợ người hoặc agent khám phá cấu trúc mã. AgentMemory hỗ trợ lưu và truy xuất bối cảnh giữa các phiên. Knowledge Core của SDD lưu các revision và bằng chứng dùng cho quyết định nghiệp vụ theo project.

## Agent Gateway

Gateway giúp local application kết nối với model providers và coding runtimes.

```mermaid
flowchart LR
    UI["Agent Console / Ticket"] --> Dispatch["Dispatch & routing"]
    Client["OpenAI-compatible client"] --> Proxy["Proxy API"]
    Dispatch --> Limits{"Policy / budget / concurrency"}
    Proxy --> Limits
    Limits -->|Allowed| Runtime["Codex / Claude runtime"]
    Limits -->|Allowed| Provider["Configured model provider"]
    Runtime --> Events["Events, usage, status"]
    Provider --> Events
    Limits -->|Denied| Events
    Events --> Ops["Operations UI"]
    Vault["Encrypted credential vault"] --> Runtime
    Vault --> Provider
```

### Cấu hình

1. Mở Settings và thêm provider, thiết lập credential hoặc dùng đăng nhập runtime phù hợp.
2. Khai báo model và routing policy.
3. Thiết lập giới hạn token, chi phí, concurrency và retention nếu cần.
4. Mở ticket hoặc Agent Console, chọn runtime/model và gửi yêu cầu.
5. Theo dõi Operations để xem health, usage, chi phí, lỗi và session.

Gateway cung cấp endpoint tương thích OpenAI như `/v1/models` và `/v1/chat/completions`. Có thể dùng coding agent đã đăng nhập thông qua runtime adapters. Các bước cấu hình provider và OpenAI client chi tiết có tại [Public provider guide](PUBLIC_README.md#connect-a-model-provider) và [Gateway operations](sdd-space/docs/gateway-operations.md).

## An toàn và lưu trữ

### Các lớp kiểm soát

| Lớp                 | Cách hoạt động                                                            |
| ------------------- | ------------------------------------------------------------------------- |
| Local server        | Bind loopback theo mặc định; LAN yêu cầu cấu hình xác thực                |
| Vault               | Mã hóa credential, read API trả metadata đã che thông tin nhạy cảm        |
| SDD identity        | Actor, membership, project-scoped role, credential hết hạn và revocation  |
| Policy              | Capability, approval, registered action, project/repository/delivery path |
| Git và verification | Kiểm tra worktree, commit, diff hash, context pin và receipt khi phù hợp  |
| Audit               | Lịch sử sự kiện, quyết định policy, nguồn, revision và bằng chứng         |

SDD kiểm tra quyền và điều kiện của các thao tác managed. Khả năng giới hạn truy cập filesystem, shell và network của coding agent còn phụ thuộc runtime và OS. Pilot hiện ưu tiên advisory mode trong khi execution boundary được đánh giá. Xem [Local execution boundary](sdd-space/docs/sdd-local-boundary.md) và [Security verification](sdd-space/docs/sdd-security-verification.md).

### Dữ liệu nằm ở đâu?

| Đường dẫn                           | Nội dung                                                          |
| ----------------------------------- | ----------------------------------------------------------------- |
| `.sdd/`                             | Project configuration, policy, workflow definitions               |
| `.agents/`                          | Skills, workflows và templates                                    |
| `.sdd-space/workspace.sqlite`       | Tickets, knowledge, workflow runs, credentials đã mã hóa, sự kiện |
| `.sdd-space/sdd-artifacts/`         | Artifact blobs theo hash, thay đổi theo vị trí DB                 |
| `.sdd-space/marketplace/`           | Cache nguồn skills                                                |
| `~/.config/sdd-space/master.key`    | Khóa vault mặc định khi dùng file-backed key                      |
| `~/.config/sdd-space/sdd-sessions/` | Credential local cho SDD session                                  |

Các file cấu hình dự án có thể được quản lý bằng Git. Database, artifact, session và master key cần được giữ trong storage riêng phù hợp.

### Nâng cấp workspace hiện có

Cài đặt mới sử dụng `.sdd-space/workspace.sqlite` và `~/.config/sdd-space/`. Nếu các đường dẫn mới chưa tồn tại, ứng dụng vẫn có thể mở database, khóa vault và phiên SDD từ vị trí trước đây. Các biến cấu hình `SDD_*` được ưu tiên khi có cả tên cũ và tên mới.

Để chuyển sang đường dẫn mới, dừng mọi server hoặc tiến trình đang mở SQLite. Tạo bundle bằng `pnpm sdd:backup --bundle /path/to/private/backup`, rồi dùng `pnpm sdd:restore /path/to/private/backup .sdd-space` từ root project khi thư mục đích chưa tồn tại. Giữ khóa vault gốc, tệp đính kèm và thư mục cũ cho đến khi xác minh dữ liệu trên bản khôi phục. Chỉ cập nhật `SDD_DB` sang đường dẫn mới sau bước đó.

### Biến môi trường

| Biến                | Mục đích                                  |
| ------------------- | ----------------------------------------- |
| SDD_WORKSPACE       | Chọn workspace root                       |
| SDD_DB              | Chọn database SQLite                      |
| SDD_MASTER_KEY      | Cung cấp khóa mã hóa từ secret manager    |
| SDD_MASTER_KEY_FILE | Đường dẫn file khóa private               |
| SDD_MCP_TOKEN       | Bearer credential dành cho SDD MCP server |

Xem [Gateway operations](sdd-space/docs/gateway-operations.md) để biết thêm cấu hình security, logging và retention.

### Backup và restore

Đối với workspace mặc định, sử dụng một thư mục backup private đã tồn tại và chọn tên đích chưa được dùng:

```bash
mkdir -p "$HOME/sdd-backups"
pnpm sdd:backup --bundle "$HOME/sdd-backups/workspace-before-upgrade"
pnpm sdd:restore "$HOME/sdd-backups/workspace-before-upgrade" "$HOME/sdd-backups/rehearsal"
SDD_DB="$HOME/sdd-backups/rehearsal/workspace.sqlite" pnpm sdd ticket list --json
```

Bundle ghi snapshot SQLite và các blob SDD được tham chiếu. Giữ riêng khóa vault gốc, checkout, cấu hình, attachment và storage khác. Khi khôi phục thực tế, dừng server và mọi tiến trình dùng DB trước khi chuyển sang bản đã khôi phục.

## Phát triển và kiểm thử

Các lệnh chính từ root mã nguồn:

| Lệnh                                      | Mục đích                                        |
| ----------------------------------------- | ----------------------------------------------- |
| pnpm sdd:check                            | TypeScript check                                |
| pnpm --filter sdd-space test:gateway      | Gateway, CLI, security, assist và UI unit tests |
| pnpm sdd:test:contracts                   | Contract, persistence và filesystem tests       |
| pnpm sdd:test:evaluation                  | Retrieval và conflict evaluation tests          |
| pnpm sdd:build                            | Production UI build                             |
| pnpm sdd:test:local                       | Local CLI/API/Kanban smoke test                 |
| pnpm --filter sdd-space run build:release | Biên dịch bản phân phối                         |
| pnpm sdd:benchmark-retrieval              | Benchmark retrieval trên corpus                 |
| pnpm sdd:benchmark-conflicts              | Benchmark deterministic conflict                |
| pnpm sdd:benchmark-advisory-conflicts     | Benchmark advisory candidate                    |

Thứ tự kiểm tra trước khi bàn giao:

```bash
pnpm install --frozen-lockfile
pnpm sdd:check
pnpm --filter sdd-space test:gateway
pnpm sdd:test:contracts
pnpm sdd:test:evaluation
pnpm sdd:build
pnpm sdd:test:local
```

CI SDD baseline định nghĩa các job tương ứng và ghi test report theo commit/run attempt. Xem [Workflow CI](.github/workflows/sdd-baseline.yml). Các thông số chất lượng retrieval/conflict cần được diễn giải theo dataset, split, labels và phạm vi đo thực tế.

Khi làm việc trên chính repository, đọc [AGENTS.md](AGENTS.md) và quy trình trong `.agents/`. Tạo hoặc cập nhật tracker trước mỗi refactoring slice, chia commit theo phạm vi, ghi kết quả kiểm thử và đóng item khi đạt acceptance criteria.

## Cập nhật và phân phối

### Update workspace đã phân phối

Bản phân phối dùng Git để nhận bản cập nhật từ remote/branch đã chọn.

```bash
pnpm workspace:update --dry-run
pnpm workspace:update
```

Mặc định updater lấy `origin/main`, kiểm tra merge và giữ customizations cục bộ. Có thể truyền `--remote upstream --branch stable` để đổi nguồn update. Khi có conflict cần xử lý, kiểm tra preflight và hướng dẫn trong [Public update guide](PUBLIC_README.md#updating). Chế độ force có bước nhập APPLY để xác nhận.

### Build bản phân phối từ source

```bash
pnpm --filter sdd-space run build:release
```

Kết quả tại `sdd-space/release/`, gồm CLI/server bundle, SDD CLI, SDD MCP, UI assets, skills, workflows, updater và README phân phối. Workflow [Publish compiled public release](.github/workflows/publish-public-release.yml) chạy khi push vào main hoặc được kích hoạt thủ công.

Cấu hình GitHub Actions ở source repository với `PUBLIC_REPO` (owner/repository) và secret `PUBLIC_REPO_DEPLOY_KEY` (SSH private deploy key có quyền ghi vào repository đích). Hướng dẫn sử dụng artifact phân phối tại [PUBLIC_README.md](PUBLIC_README.md).

## Xử lý sự cố

| Triệu chứng                            | Kiểm tra                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| UI không mở                            | Kiểm tra server đã chạy, URL được in ra, build assets và cổng 8765                     |
| UI development không tải API           | Backend đang chạy cổng 8765 và Vite proxy hoạt động                                    |
| Ticket hoặc skills không xuất hiện     | Kiểm tra workspace root và đường dẫn database trong cả CLI/server                      |
| SDD login lỗi                          | Kiểm tra project, thời hạn credential, server loopback và cùng DB                      |
| Cấu hình SDD lỗi                       | Chạy validate-config --json, kiểm tra schema, workflow references và revision          |
| Run chờ lâu                            | Dùng diagnostics, status và context để xác định lease, review hoặc executor đang thiếu |
| Gateway runtime lỗi                    | Kiểm tra provider health, model route, runtime đã cài, login và giới hạn               |
| Backup không khôi phục được credential | Kiểm tra master key gốc và cấu hình vault                                              |
| Agent không đọc skill vừa thay đổi     | Reload task hoặc restart agent theo thông báo workspace                                |

## Tình trạng triển khai

SDD Space đang phát triển theo hướng local-first và triển khai tăng dần. Repository có Kanban, Gateway, project configuration, revision, workflow runtime, local review, knowledge, source import, policy và verification. Các phép đo synthetic và fixture giúp kiểm chứng contract và luồng kỹ thuật.

Một số hạng mục vẫn cần bằng chứng ngoài fixture, gồm live runtime enforcement, phục hồi từ database thực tế trước SDD, hosted CI, đánh giá retrieval bằng dữ liệu đã phê duyệt và dogfood pilot. Đọc [SDD baseline](sdd-space/docs/sdd-baseline.md) để xem bằng chứng triển khai và [SDD Space plan](https://app.notion.com/p/42b5abba56b380da9f42c638d6d941c5) để xem phạm vi roadmap.

### Tài liệu kỹ thuật

- [Implementation guide](sdd-space/docs/implementation-guide.md)
- [SDD Engine baseline](sdd-space/docs/sdd-baseline.md)
- [SDD delivery rebaseline](sdd-space/docs/sdd-rebaseline.md)
- [Workspace restructure](sdd-space/docs/workspace-restructure.md)
- [Gateway operations](sdd-space/docs/gateway-operations.md)
- [Local execution boundary](sdd-space/docs/sdd-local-boundary.md)
- [Security verification](sdd-space/docs/sdd-security-verification.md)
- [Public distribution guide](PUBLIC_README.md)
