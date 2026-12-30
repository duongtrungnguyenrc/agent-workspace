# SDD Space

[English](README.md)

**Workspace phát triển local-first, biến quá trình coding với AI thành một vòng đời triển khai có trạng thái bền vững, có thể review và có bằng chứng kiểm chứng.**

SDD Space kết nối mục tiêu sản phẩm, tri thức dự án, specification, execution plan, coding agent, native test, review và Git delivery. Công việc được lưu trong workspace thay vì chỉ nằm trong một cuộc hội thoại với model. Nhờ đó, agent có thể khôi phục task hiện tại, phạm vi đã duyệt, tiến độ và bằng chứng qua nhiều session.

> **SDD quản lý việc cần xây dựng và các quyết định liên quan. TDD chứng minh từng thay đổi về hành vi hoạt động đúng. SDD Space kết nối hai thực hành này bằng managed runtime và trạng thái dự án được lưu trữ lâu dài.**

## Vòng đời SDD + TDD hoàn chỉnh

SDD là vòng điều khiển bên ngoài: tiếp nhận yêu cầu, tìm và làm rõ ngữ cảnh, tạo specification, xin approval và quản lý delivery. TDD là vòng kỹ thuật bên trong: chuyển Acceptance Criteria đã duyệt thành test có thể thực thi, sau đó triển khai theo Red, Green và Refactor.

Sơ đồ dưới đây thể hiện mối liên hệ giữa các giai đoạn, quyết định của con người, runtime checks, Git worktree và evidence được lưu lại.

```mermaid
flowchart TB
    REQUEST([Yêu cầu mới / issue / feature / feedback])

    subgraph INTAKE["1 · INTAKE — hiểu yêu cầu và xác định phạm vi"]
        READ[Khôi phục workflow run và đọc trạng thái workspace]
        DISCOVER[Tìm ticket, knowledge liên quan và đọc source trong phạm vi]
        SCOPE{Yêu cầu thuộc phạm vi nào?}
        CONFIRM[Người dùng xác nhận: liên kết Group / Feature hiện có, tạo Group mới hoặc standalone]
        INTAKE_ARTIFACT[Lưu intake summary và source references]
    end

    subgraph SDD["2 · SDD — đặc tả và phê duyệt thay đổi"]
        SPEC[Viết specification trước]
        CONTRACT[Định nghĩa scenarios, contracts, exceptions và Acceptance Criteria IDs ổn định]
        PLAN[Lập plan có thứ tự: scope, dependencies, paths, Git revision, test cases và evidence]
        CONFLICT{Còn conflict về knowledge hoặc phạm vi?}
        CLARIFY[Hỏi đúng người; ghi nhận câu trả lời và decision]
        VALIDATE[Kiểm tra plan và liên kết với requirements, test inputs]
        APPROVAL{SDD review: duyệt đúng revision của specification và plan này?}
        SDD_ARTIFACT[Lưu specification, plan revision đã duyệt và source references]
    end

    subgraph TDD["3 · TDD — chỉ triển khai phạm vi đã duyệt"]
        WORKTREE[Chuẩn bị task worktree từ repository và Git revision trong plan]
        STEP[Chọn plan step tiếp theo đã duyệt]
        BEHAVIOR{Step có thay đổi observable behavior?}
        RED[RED · Viết native test tập trung]
        RED_RUN[Chạy test trên snapshot trước khi sửa code]
        RED_OK[Assertion thất bại đúng như kỳ vọng?]
        GREEN[GREEN · Thực hiện thay đổi production nhỏ nhất]
        GREEN_RUN[Chạy lại test đó và regression liên quan]
        GREEN_OK[Các test bắt buộc đã pass?]
        REFACTOR[REFACTOR · Cải thiện cấu trúc nhưng giữ nguyên behavior]
        REFACTOR_RUN[Chạy lại focused tests]
        REFACTOR_OK[Code sau refactor vẫn green?]
        STEP_CHECK[Đối chiếu step với Acceptance Criteria]
        PROGRESS[Lưu trạng thái step, test evidence và Git checkpoints]
        MORE[Còn approved step nào không?]
        INTEGRATE[Integrate worktree độc lập và kiểm tra write scope]
        FINAL[Chạy native verification cuối trên candidate đã tích hợp]
        FINAL_OK[Evidence có khớp approved revision và đúng candidate không?]
        AGENT_REVIEW[Review diff, architecture, project rules và acceptance coverage]
    end

    subgraph DELIVER["4 · DELIVER — review và publish candidate đã verify"]
        HUMAN_REVIEW[Trình bày candidate, diff, test results và limitations]
        LOCAL_GATE{Local review gate}
        PUBLISH[Publish đúng Git commit đã verify qua provider được cấu hình]
        PR_GATE{Pull-request review gate}
        MERGE[Merge pull request đã được duyệt]
        COMPLETE([Hoàn tất run và lưu delivery evidence])
    end

    STATE[(SQLite workspace state<br/>Tickets · revisions · knowledge links<br/>Workflow runs · artifacts · traces<br/>Assignments · verification · review · delivery)]

    REQUEST --> READ --> DISCOVER --> SCOPE
    SCOPE -->|Liên kết scope hiện có| CONFIRM
    SCOPE -->|Tạo Group / standalone| CONFIRM
    CONFIRM --> INTAKE_ARTIFACT --> SPEC
    SPEC --> CONTRACT --> PLAN --> CONFLICT
    CONFLICT -->|Có| CLARIFY --> SPEC
    CONFLICT -->|Không| VALIDATE --> APPROVAL
    APPROVAL -->|Yêu cầu chỉnh sửa| SPEC
    APPROVAL -->|Được duyệt hoặc tắt trong config| SDD_ARTIFACT --> WORKTREE

    WORKTREE --> STEP --> BEHAVIOR
    BEHAVIOR -->|Có| RED --> RED_RUN --> RED_OK
    RED_OK -->|Không — sửa test hoặc setup| RED
    RED_OK -->|Có| GREEN --> GREEN_RUN --> GREEN_OK
    GREEN_OK -->|Không| GREEN
    GREEN_OK -->|Có| REFACTOR --> REFACTOR_RUN --> REFACTOR_OK
    REFACTOR_OK -->|Không| GREEN
    REFACTOR_OK -->|Có| STEP_CHECK
    BEHAVIOR -->|Không — dùng check phù hợp| STEP_CHECK
    STEP_CHECK --> PROGRESS --> MORE
    MORE -->|Còn step| STEP
    MORE -->|Hết step| INTEGRATE --> FINAL --> FINAL_OK
    FINAL_OK -->|Không — mở lại phần bị ảnh hưởng| STEP
    FINAL_OK -->|Có| AGENT_REVIEW --> HUMAN_REVIEW

    HUMAN_REVIEW --> LOCAL_GATE
    LOCAL_GATE -->|Reject| STEP
    LOCAL_GATE -->|Approve hoặc tắt trong config| PUBLISH --> PR_GATE
    PR_GATE -->|Yêu cầu chỉnh sửa| STEP
    PR_GATE -->|Approve hoặc tắt trong config| MERGE --> COMPLETE

    READ -.-> STATE
    INTAKE_ARTIFACT -.-> STATE
    PLAN -.-> STATE
    PROGRESS -.-> STATE
    FINAL -.-> STATE
    COMPLETE -.-> STATE
```

**Approval gates có thể cấu hình.** Gate bị tắt sẽ được ghi nhận là `skipped_by_config`, không được xem là con người đã approve. Khi specification hoặc plan đã duyệt thay đổi đáng kể, công việc phải quay lại SDD và thực hiện lại review tương ứng.

### SDD và TDD phối hợp với nhau như thế nào?

| Mối quan tâm | Trách nhiệm của SDD | Trách nhiệm của TDD |
| --- | --- | --- |
| Intent | Hiểu vấn đề và kết quả mong muốn | Không quyết định product intent |
| Requirements | Định nghĩa requirements, scenarios và decisions có version | Chuyển behavioral acceptance criteria thành các kiểm tra có thể thực thi |
| Planning | Xác định boundary, dependencies, repository revision và implementation steps | Xác định native cases, fixtures và expected Red assertions |
| Implementation | Giữ công việc trong approved scope và ghi nhận tiến độ | Dẫn dắt thay đổi behavior qua Red → Green → Refactor |
| Verification | Yêu cầu evidence cho requirements và candidate đã duyệt | Chứng minh behavior bằng native test execution thực tế |
| Change management | Xem xét lại approval khi scope hoặc behavior thay đổi đáng kể | Tạo lại Red evidence hợp lệ khi test assumptions thay đổi |
| Delivery | Gắn review và publication với candidate đã verify | Giữ lại test evidence của candidate đó |

**Acceptance Criteria là hợp đồng kết nối SDD với TDD.** Mỗi behavioral criterion nên ánh xạ đến một hoặc nhiều test cases có định danh. Execution plan xác định khi nào các test đó được tạo và chạy; TDD cung cấp bằng chứng thực thi; SDD bảo đảm bằng chứng vẫn gắn với requirement đã duyệt và candidate được giao.

Với managed native TDD, verifier kiểm tra test inputs đã pin trên các snapshot Red, Green và final candidate sạch. Lỗi setup, test bị skip, assertion không khớp hoặc test runner thất bại không được xem là kết quả Red/Green hợp lệ. Refactor không đổi behavior cần bắt đầu từ characterization baseline đang pass. Thay đổi không ảnh hưởng behavior nên dùng các observable checks phù hợp, không cần tạo Red–Green giả tạo.

## Kiến trúc

SDD Space tách biệt coding-agent host, các giao diện workspace, managed runtime và môi trường thực thi của project.

```mermaid
flowchart LR
    HUMAN[Developer / reviewer]
    AGENT[Coding agent host<br/>Claude Code · Codex · Copilot · Antigravity]

    subgraph ENTRY[Workspace entry points]
        UI[Local web UI]
        CLI[sdd CLI]
        HOOK[Native hook adapter]
        MCP[Workspace MCP qua stdio]
    end

    subgraph CORE[Shared SDD Space services]
        API[HTTP API / Socket.IO]
        TICKET[Ticket và knowledge services]
        RUNTIME[Managed workflow runtime]
        POLICY[Phase tool guardrails và human gates]
    end

    DB[(Local SQLite database)]
    GIT[Project Git repositories và scoped worktrees]
    TESTS[Project-native test runners]
    PROVIDER[Delivery provider được cấu hình, ví dụ GitHub]

    HUMAN --> UI --> API --> TICKET
    HUMAN --> CLI --> TICKET
    AGENT --> HOOK --> CLI --> RUNTIME
    AGENT --> MCP --> TICKET
    TICKET <--> RUNTIME
    RUNTIME --> POLICY
    TICKET <--> DB
    RUNTIME <--> DB
    RUNTIME --> GIT
    GIT --> TESTS
    RUNTIME --> PROVIDER
```

- **Web UI** cung cấp local board, ticket details, workflow/skill editor, review và runtime visibility.
- **CLI** hỗ trợ quản trị workspace, thao tác ticket, diagnostics và native-hook dispatch.
- **Workspace MCP** cung cấp ticket và workflow tools cho agent qua local stdio.
- **Native hooks** kết nối các agent lifecycle/tool events được hỗ trợ với CLI/runtime để phân phối context và preflight managed operations.
- **Managed runtime** theo dõi phase hiện tại, kiểm tra các thao tác theo phase, validate transitions và điều phối verification/delivery.
- **SQLite** là nơi lưu trạng thái workspace lâu dài. Source code, Git history và native test files vẫn nằm trong repository của project.

### Agent guidance và managed execution là hai lớp khác nhau

Các thành phần này phối hợp với nhau nhưng không thể thay thế lẫn nhau:

| Lớp | Vị trí | Trách nhiệm |
| --- | --- | --- |
| Workspace instructions | `AGENTS.md`, `PROJECTS.md` | Quy tắc chung, project boundaries và routing |
| Skills | `.agents/skills/` | Các khả năng agent có thể tái sử dụng và tài liệu tham chiếu theo nhu cầu |
| Workflow definitions | `.agents/workflows/*.md` | Các stage, branch, instructions và workflow-specific gates có thể chỉnh sửa |
| Managed workflow run | Trạng thái runtime trong SQLite | Lưu phase Intake → SDD → TDD → Deliver, artifacts, transitions và trace evidence |

Markdown workflow hướng dẫn agent cách thực hiện công việc. Managed workflow run ghi nhận và kiểm tra vòng đời của một request cụ thể. Runtime sử dụng phase-specific tool allow-lists cho managed operations; chỉ dựa vào Markdown instructions không tạo thành enforcement boundary.

## Mô hình managed execution

Một managed workflow run đi qua bốn phase được lưu trạng thái. Mỗi phase có tập tools và điều kiện kết thúc riêng; runtime từ chối chuyển phase nếu artifact hoặc evidence bắt buộc bị thiếu, đã cũ hoặc gắn với revision khác.

```mermaid
flowchart LR
    I["INTAKE<br/>Khôi phục run · tìm graph<br/>đọc source trong phạm vi"]
    S["SDD<br/>Xác nhận scope · xử lý conflict<br/>viết spec và plan · review"]
    T["TDD<br/>Tạo worktree · thực hiện steps<br/>Red / Green / Refactor · verify"]
    D["DELIVER<br/>Local review · publish PR<br/>PR review · merge"]
    C([Completed])
    I -->|Intake summary và source refs| S
    S -->|Approved spec artifact và worktree| T
    T -->|TDD report của candidate đã verify| D
    D -->|Delivery report và merge evidence| C
    D -.->|Review bị reject| T
    S -.->|Plan cần sửa| S
```

| Phase | Runtime yêu cầu | Nội dung được ghi nhận trước khi chuyển tiếp |
| --- | --- | --- |
| **Intake** | Khôi phục run đang hoạt động hoặc đọc trạng thái workspace, tìm ticket knowledge hiện tại, đọc source project trong phạm vi, và giải quyết quyết định về parent/scope khi cần | Intake summary cùng knowledge revisions và source references |
| **SDD** | Gắn task, xác nhận parent scope, xử lý knowledge conflicts, viết specification trước execution plan, validate plan và vượt qua SDD review theo cấu hình | Specification artifact, approved ticket/knowledge revisions, plan steps và worktree identity được tạo |
| **TDD** | Làm việc trong ticket worktree được cấp, hoàn tất approved plan steps, chạy managed native test evidence, tích hợp child work và verify candidate | TDD report và verification evidence được pin với task revision và candidate commit |
| **Deliver** | Kiểm tra lại candidate, chờ local/PR review gates đang bật, publish và merge thông qua provider đã cấu hình | Delivery report, pull-request identity, merge result và completion history |

Nếu review bị từ chối trong Deliver, run quay về TDD để sửa. Runtime không tự động publish một candidate khác. Trước các thao tác delivery, runtime kiểm tra worktree vẫn chứa đúng commit đã verify.

### Managed native TDD inputs

Với task dùng managed native TDD, khai báo test contract trong execution plan đã được duyệt. Plan chứa một fenced `sdd-tdd` block gồm Acceptance Criterion ID, test-case ID, expected Red assertion ID, test paths và (khi cần) native runner command.

```sdd-tdd
{
  "criterionId": "AC-1",
  "testId": "inventory.limit.rejects-overflow",
  "expectedRedAssertion": "inventory.limit.exceeded",
  "testFiles": ["src/inventory/inventory.test.ts"],
  "command": ["/absolute/path/to/node", "./node_modules/.bin/vitest", "run", "src/inventory/inventory.test.ts"]
}
```

Review assignment chạy test đã pin trên các Git snapshots sạch gồm Red, Green và final candidate. Verifier kiểm tra test case được chọn và expected assertion; thiếu hoặc skip test, assertion không khớp, runner failure hay exit status không nhất quán đều chặn verification. Standalone replay hữu ích cho debugging nhưng không mở managed ticket's review gate.

### Parallel implementation

Các plan steps độc lập có thể chạy đồng thời nếu dependencies và write scopes không chồng lấn. SDD Space chuẩn bị worktrees tách biệt và context theo từng step, sau đó validate commit của mỗi worker trước khi tích hợp vào ticket worktree.

```mermaid
flowchart TB
    PLAN[Approved plan có dependencies, Acceptance Criteria và write scopes]
    READY[Chọn các steps độc lập đã sẵn sàng]
    subgraph WAVE[Isolated worker wave — tối đa bốn workers]
        A[Worker A<br/>Worktree A]
        B[Worker B<br/>Worktree B]
        C[Worker C<br/>Worktree C]
        D[Worker D<br/>Worktree D]
    end
    CHECK[Validate clean commits và write scope của từng worker]
    INTEGRATE[Integrate các commit được chấp nhận vào ticket worktree]
    FINAL[Chạy final native TDD và verification trên candidate đã tích hợp]
    PLAN --> READY
    READY --> A
    READY --> B
    READY --> C
    READY --> D
    A --> CHECK
    B --> CHECK
    C --> CHECK
    D --> CHECK
    CHECK --> INTEGRATE --> FINAL
```

Coordinator chịu trách nhiệm về shared contracts, dependencies, progress, integration, final verification và delivery gates. Kết quả thành công ở local của một worker chưa đủ để chứng minh candidate sau tích hợp đã hoàn tất.

### Managed workflow run và ticket-only work

SDD Space hỗ trợ cả managed workflow run bốn phase và cách làm việc xoay quanh ticket:

- **Managed workflow run:** runtime lưu phase (`intake`, `sdd`, `tdd`, `deliver`, `completed`), revision, phase artifacts, gates và execution trace. Dùng khi agent cần tuân theo toàn bộ vòng đời từ request mới đến delivery.
- **Ticket-only execution:** công việc bắt đầu từ Group, Feature hoặc Task hiện có và đi theo Markdown workflow được gán, ví dụ `task-planning` và `task-implementation`. Ticket revisions, approvals, progress, verification và local review vẫn được ghi nhận, nhưng không được biểu diễn như một four-phase run mới.

Chọn đúng mode theo loại công việc. Không suy luận rằng ticket hoặc Markdown workflow tồn tại đồng nghĩa với việc đã có managed workflow run.

## Dữ liệu nào được lưu lại?

SDD Space lưu ngữ cảnh cần thiết để hiểu vì sao một thay đổi được thực hiện và candidate được giao có đúng là candidate đã được review hay không.

| Nhóm dữ liệu | Ví dụ |
| --- | --- |
| Tickets và revisions | Group, Feature, Task, Requirement, Decision, Evidence, specifications, plans, questions, feedback, status history |
| Knowledge và provenance | Linked knowledge revisions, source references, evidence, conflict assessments |
| Execution state | Workflow run ID, phase hiện tại, revision, active artifact, assignments, checkpoints, step progress |
| Verification | Native test identities, Red/Green/Refactor results, Git snapshots, verification records, candidate commit |
| Delivery | Local review decisions, pull-request identity, merge result, pipeline metadata, delivery history |
| Runtime trace | Managed hook decisions và workspace MCP calls phục vụ kiểm tra vận hành |

Workflow run lưu các phase artifacts như intake summary, specification artifact, TDD report và delivery report. Artifact có content hash và source references; phase transitions được ghi lại cùng revision và receipt. Vì vậy, tiếp tục công việc là truy xuất dữ liệu đã lưu, thay vì phải tái dựng cuộc hội thoại trước đó.

## Mô hình ticket cốt lõi

Một product hierarchy thường có dạng:

```text
Group
└── Feature
    ├── Requirement
    ├── Decision
    └── Task
        ├── Specification và execution plan đã duyệt
        ├── Acceptance Criteria và native test references
        ├── Progress và implementation evidence
        ├── Verification và review
        └── Git commit, pull request và delivery history
```

Ticket loại **Evidence** có thể được liên kết dưới Feature, Task, Requirement hoặc Decision. Task thường là đơn vị approval và implementation. Có thể tìm và tái sử dụng ticket hiện tại thay vì tạo record rời rạc cho mỗi request.

## Vì sao sử dụng SDD Space?

### Context bền vững thay vì chỉ dựa vào conversation memory

Requirements, decisions, plans, progress và evidence nằm trong workspace. Agent có thể tiếp tục từ ticket và runtime checkpoint hiện tại, không cần dựa vào transcript của một cuộc trò chuyện cũ.

### Con người nắm quyền với các quyết định quan trọng

Agent có thể khám phá, đề xuất, triển khai và verify. Con người vẫn giữ quyền quyết định scope, các approval gates đã cấu hình và review. Approval gắn với một revision cụ thể; delivery review gắn với một candidate cụ thể.

### Evidence thay vì chỉ đánh dấu checklist

Một plan step hoàn thành không chứng minh phần mềm hoạt động đúng. SDD Space lưu test outcomes thực tế, Git snapshots, verification và review evidence gắn với task.

### Multi-agent work có kiểm soát tích hợp

Các plan steps độc lập có thể được giao cho agent riêng trong isolated worktree, với write scope và acceptance criteria rõ ràng. Coordinator tích hợp kết quả rồi chạy final verification trên candidate đã tích hợp. Không xem parallel work là hoàn tất chỉ vì từng worker đã hoàn thành ở local checkout.

## Cài đặt

### Yêu cầu môi trường

- Node.js 22.5 trở lên.
- Git.
- pnpm (khuyến nghị) hoặc npm.
- Coding agent như Claude Code hoặc Codex (không bắt buộc).

### 1. Clone release repository

Sử dụng repository phát hành đã được compile. Repository này chứa CLI, web UI, integrations, skills và workflows; không cần build lại source.

```bash
git clone https://github.com/duongtrungnguyenrc/agent-workspace-release.git sdd-space
cd sdd-space
```

Giữ thư mục `.git` nếu muốn áp dụng các bản cập nhật workspace sau này.

### 2. Cài production dependencies

```bash
pnpm install --prod
```

Hoặc:

```bash
npm install --omit=dev
```

### 3. Khởi động SDD Space

```bash
pnpm start
```

Mở [http://127.0.0.1:8765](http://127.0.0.1:8765). Local SQLite database sẽ được tạo trong lần khởi động đầu tiên.

### 4. Kiểm tra workspace configuration

Khi khởi động, SDD Space tạo `sdd.workspace.json` nếu file chưa tồn tại. Xem Git roots và approval settings:

```bash
sdd config --json
```

Trường `sources` xác định các Git roots của project. Object `approvals` điều khiển SDD review, local review và pull-request review gates. Cần cấu hình delivery provider trước khi sử dụng managed PR publication.

## Kết nối AI coding agent

Agent host vẫn cung cấp model, tool execution và permission/sandbox controls của chính nó. SDD Space bổ sung workspace tools và managed lifecycle checks.

Từ thư mục release, expose hai executable CLI và MCP:

```bash
npm link
command -v sdd
command -v sdd-mcp
```

Khởi chạy agent từ SDD workspace mong muốn và bảo đảm agent process, CLI, MCP server và local UI dùng chung workspace/database:

```bash
export SDD_WORKSPACE="$PWD"
export SDD_AGENT_WORKFLOW=work
# Tùy chọn nếu sử dụng database không mặc định:
export SDD_DB="$PWD/.sdd-space/workspace.sqlite"
```

Thêm local stdio MCP server tên **`sdd_workspace`**, command `sdd-mcp`, argument `--workspace`. Ví dụ:

```json
{
  "mcpServers": {
    "sdd_workspace": {
      "command": "sdd-mcp",
      "args": ["--workspace"]
    }
  }
}
```

Giữ nguyên tên server `sdd_workspace`; native hook integrations sử dụng tên này để nhận diện các workspace MCP calls.

### Claude Code

```bash
claude plugin marketplace add /absolute/path/to/sdd-space/integrations/claude-code --scope local
claude plugin install sdd-space-runtime@sdd-space-local --scope local
claude mcp add --scope local sdd_workspace -- sdd-mcp --workspace
```

### Codex CLI

```bash
codex plugin marketplace add /absolute/path/to/sdd-space/integrations/codex
codex plugin add sdd-space-runtime@sdd-space-local
```

Merge MCP server vào `.codex/config.toml`, không ghi đè các settings đang có:

```toml
[mcp_servers.sdd_workspace]
command = "sdd-mcp"
args = ["--workspace"]
env_vars = ["SDD_WORKSPACE", "SDD_DB", "SDD_AGENT_WORKFLOW", "SDD_AGENT_TICKET_ID", "SDD_ASSIGNMENT_TOKEN"]
```

### GitHub Copilot CLI

```bash
copilot --plugin-dir /absolute/path/to/sdd-space/integrations/copilot/runtime
```

Thêm cùng local stdio MCP server qua MCP configuration của CLI. Với VS Code, cài bundled plugin từ **Agent Customizations → Install a plugin from source** và kiểm tra hook permissions trước khi sử dụng.

### Google Antigravity

Thêm MCP server vào `.agents/mcp_config.json`, sau đó cài hook registration từ workspace root:

```bash
sdd agent-hooks install --harness antigravity
```

Hook manifest và configuration đi kèm nằm trong `integrations/antigravity/runtime/`. Khởi chạy session mới với `SDD_WORKSPACE` và `SDD_AGENT_WORKFLOW=work` đã được thiết lập.

Tham khảo [setup-sdd-runtime](.agents/skills/setup-sdd-runtime/SKILL.md) để cài đặt và xử lý sự cố; xem [managed workflow guide](.agents/skills/use-sdd-space/references/tickets.md#workflow-run) cho quá trình làm việc hằng ngày.

## Sử dụng SDD Space với project hiện có

Không cần di chuyển source code vào release repository. Trỏ SDD Space đến workspace của project và khai báo Git root trong `sdd.workspace.json`:

```bash
export SDD_WORKSPACE="/absolute/path/to/your-project"
export SDD_DB="/absolute/path/to/your-project/.sdd-space/workspace.sqlite"
```

Project tiếp tục quản lý source code, Git history, tests và build commands của riêng nó. SDD Space lưu workspace state ở vị trí riêng.

## CLI quick reference

Chạy commands từ workspace root:

```bash
sdd --help
sdd ticket --help
sdd workflows
sdd skills
```

Một số ticket operations thường dùng:

```bash
sdd ticket list
sdd ticket get <ticket-id> --json
sdd ticket create --type task --title "Add status filter"
sdd ticket update <ticket-id> --specification @specification.md --execution-plan @plan.md
sdd ticket approve <ticket-id> --actor user
sdd ticket start <ticket-id>
```

Dùng `sdd ticket --help` để xem toàn bộ command surface. Với runtime-managed work, nên tiếp tục từ active hook checkpoint và Workspace MCP tools thay vì tự tạo lại execution context.

## Cấu hình delivery

Managed delivery sử dụng candidate đã verify trong ticket worktree. Workspace có thể gọi provider command được cấu hình trong `sdd.workspace.json`. GitHub adapter đi kèm nằm tại `cli/github-delivery.mjs` và có thể sử dụng GitHub CLI đã được authenticate.

Ví dụ cấu hình:

```json
{
  "version": 1,
  "sources": ["src"],
  "approvals": {
    "sdd_review": true,
    "local_review": true,
    "pr_review": true
  },
  "delivery": {
    "command": [
      "node",
      "/absolute/path/to/sdd-space/cli/github-delivery.mjs",
      "owner/repository",
      "main",
      "origin"
    ]
  }
}
```

Sử dụng task riêng cho mỗi Git root. Kiểm tra approval policy trước khi bắt đầu. Gate bị tắt sẽ được ghi nhận rõ là skipped by configuration.

## Bảo mật và giới hạn enforcement

SDD Space được thiết kế theo hướng local-first:

- Application mặc định chỉ bind vào loopback. Truy cập qua LAN cần cấu hình và authentication rõ ràng.
- Connector credentials được mã hóa trước khi lưu.
- Workspace database và encryption key nên được backup riêng biệt.
- Runtime logs có thể chứa toàn bộ tool responses, ticket content hoặc prompt được echo lại. Hãy giới hạn quyền truy cập workspace và backup.
- Giữ assignment tokens trong môi trường của agent process. Không đưa token vào prompt, source control hoặc shared configuration files.

**SDD Space không phải process sandbox hoặc filesystem sandbox tổng quát.** Native hooks chỉ có thể quan sát hoặc preflight các events được agent host tương ứng cung cấp. Shell wrappers, scripts tùy ý, external editors hoặc tools ngoài integration có thể nằm ngoài phạm vi hook quan sát. Managed runtime kiểm tra lại các SDD operations được hỗ trợ, nhưng không thay thế permission model hay isolation của host đối với arbitrary filesystem, process và network access. Hãy sử dụng sandbox và approval settings của chính coding-agent host.

Project-native test runner và SDD verifier cung cấp evidence cho các tests được chọn và candidate đã pin. Chúng không thay thế toàn bộ regression suite, CI pipeline, security scanning hoặc manual product validation của project.

## Runtime context và observability

Native hooks và Workspace MCP đảm nhiệm các vai trò bổ trợ nhau:

- Hooks cung cấp hoặc làm mới context cho session/assignment hiện tại và preflight các managed actions được hỗ trợ.
- Workspace MCP cung cấp ticket, knowledge, workflow và assignment tools cho agent sử dụng.
- Runtime kiểm tra phase hiện tại, assignment, revision và policy trước khi cho phép các managed operations được hỗ trợ, sau đó ghi checkpoints và traces vào SQLite.

Khi resume, agent nên tiếp tục từ task/run checkpoint đang hoạt động và chỉ yêu cầu phần context còn thiếu hoặc đã cũ. Explicit assignment sử dụng ticket ID và assignment token được truyền qua môi trường của agent process; không đưa token vào prompt, source control hoặc shared settings. Cần khởi động lại agent session khi skill được thêm, xóa hoặc đổi tên vì host có thể đã nạp danh sách skills tại thời điểm session bắt đầu.

Trang **Runtime** (`/runtime`) hiển thị các managed hook decisions và Workspace MCP ticket calls gần đây. Xem log là dữ liệu chẩn đoán vận hành, không phải bằng chứng một action đã hoàn thành: hãy kiểm tra ticket evidence, test report hoặc Git candidate tương ứng. Log có thể chứa toàn bộ tool responses, ticket content hoặc prompt được echo lại.

## Tài liệu tham khảo

- [Workspace instructions](AGENTS.md)
- [Task planning workflow](.agents/workflows/task-planning.md)
- [Task implementation workflow](.agents/workflows/task-implementation.md)
- [Ticket và managed execution reference](.agents/skills/use-sdd-space/references/tickets.md)
- [Runtime setup và troubleshooting](.agents/skills/setup-sdd-runtime/SKILL.md)
- [Agent integrations](integrations/)

## Các nguyên tắc thiết kế

1. **Specification trước implementation:** thống nhất behavior và constraints trước khi code.
2. **Approval trước managed execution:** bắt đầu từ specification và plan đã được duyệt.
3. **Tests truy ngược về Acceptance Criteria:** biến behavioral intent thành điều có thể quan sát.
4. **Red trước Green:** chứng minh test phát hiện được behavior còn thiếu.
5. **Refactor khi đang green:** cải thiện cấu trúc nhưng không làm mất behavior đã verify.
6. **Evidence quan trọng hơn lời khẳng định:** lưu kết quả thực tế và candidate identity.
7. **Review đúng candidate:** approval phải khớp verified commit hoặc pull request.
8. **Lưu state ngoài conversation:** dùng workspace làm execution record bền vững.
9. **Con người quyết định các vấn đề quan trọng:** agent thực thi trong phạm vi đã duyệt.

**SDD Space kết nối requirements, implementation, tests và delivery thành một vòng đời liên tục — với context bền vững, gates rõ ràng và evidence gắn với chính code được bàn giao.**
