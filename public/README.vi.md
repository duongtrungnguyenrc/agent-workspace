# SDD Space

[English](README.md)

**Không gian phát triển phần mềm theo đặc tả (Specification-Driven Development), kết nối quyết định của con người, AI coding agents và quy trình triển khai dựa trên kiểm thử (Test-Driven Development) thành một vòng đời phát triển hoàn chỉnh, có thể kiểm chứng.**

SDD Space cung cấp một control plane bền vững cho quá trình phát triển phần mềm với AI coding agents.

Hệ thống kết nối requirements, quyết định kỹ thuật, implementation plans, code changes, automated tests, reviews và delivery evidence trong cùng một lifecycle có khả năng truy vết.

Thay vì xem mỗi phiên làm việc với AI như một cuộc hội thoại độc lập, SDD Space cung cấp context và execution history được lưu trữ lâu dài cho từng task. Agent có thể truy xuất các quyết định trước đó, hiểu phạm vi đã được phê duyệt, thực hiện công việc, ghi nhận tiến độ và tiếp tục từ trạng thái đã lưu qua nhiều phiên làm việc.

**SDD xác định cần xây dựng điều gì và điều phối toàn bộ development lifecycle. TDD đảm bảo từng thay đổi về hành vi được triển khai và kiểm chứng thông qua các kiểm thử thực thi được.**

---

## Một development lifecycle thống nhất

SDD và TDD là hai phương pháp bổ trợ cho nhau, hoạt động ở hai cấp độ khác nhau.

- **SDD — vòng đời bên ngoài:** quản lý mục tiêu, requirements, decisions, specifications, approvals, execution plans, implementation, verification, review và delivery.
- **TDD — vòng lặp kỹ thuật bên trong:** chuyển acceptance criteria đã được phê duyệt thành executable tests và triển khai từng bước thông qua Red, Green và Refactor.

Hai phương pháp kết hợp với nhau như thế nào được thể hiện trong diagram dưới đây, bao gồm các human decision gates, agent execution, trạng thái được lưu trữ và các vòng phản hồi.

```mermaid
flowchart TB
    START(["Yêu cầu mới / Issue / Feature / Feedback"])

    subgraph SDD1["SDD · 1. DISCOVERY AND CONTEXT"]
        INTAKE["Tiếp nhận yêu cầu và source evidence"]
        FEATURE["Xác định hoặc tạo feature context"]
        RETRIEVE["Truy xuất requirements, decisions, history và project knowledge"]
        INSPECT["Khảo sát codebase, architecture, constraints và native tests"]
        GAP{"Context còn thiếu, mơ hồ hoặc mâu thuẫn?"}
        CLARIFY["Đặt câu hỏi và ghi nhận câu trả lời thành evidence"]
        DECIDE["Ghi nhận decisions và requirements đã được xác nhận"]
    end

    subgraph SDD2["SDD · 2. SPECIFICATION AND APPROVAL"]
        SPEC["Ghi kịch bản, ngoại lệ và hợp đồng vào đặc tả"]
        AC["Xác định Acceptance Criteria có thể quan sát và kiểm chứng độc lập"]
        PLAN["Lập kế hoạch từng bước, ghi phụ thuộc, branch và commit SHA đầy đủ"]
        TESTPLAN["Ánh xạ từng behavioral AC sang test cases, fixtures và expected outcomes"]
        APPROVAL{"Human phê duyệt chính xác revision của specification và plan?"}
        REVISE["Điều chỉnh scope, requirements hoặc plan"]
    end

    subgraph SDD3["SDD · 3. CONTROLLED IMPLEMENTATION"]
        PREPARE["Đối chiếu checkout với SHA trong plan và xác lập baseline"]
        STEP["Chọn implementation step tiếp theo đã được phê duyệt"]
        CHANGE{"Step này có thay đổi observable behavior?"}

        subgraph TDD["TDD · VÒNG LẶP RED → GREEN → REFACTOR"]
            RED["RED · Viết một focused native test"]
            RUNRED["Chạy test trên behavior trước khi thay đổi"]
            REDOK{"Assertion thất bại đúng như kỳ vọng?"}
            REDFIX["Sửa test, fixture hoặc setup; xác lập Red hợp lệ"]
            GREEN["GREEN · Triển khai thay đổi production nhỏ nhất"]
            RUNGREEN["Chạy lại test và các regression tests liên quan"]
            GREENOK{"Tất cả required tests đều pass?"}
            GREENFIX["Sửa implementation và chạy lại tests"]
            REFACTOR["REFACTOR · Cải thiện cấu trúc nhưng không đổi behavior"]
            RUNREFACTOR["Chạy lại focused tests sau refactoring"]
            REFACTOROK{"Tests vẫn pass?"}
            REFACTORFIX["Sửa regression phát sinh từ refactoring"]
        end

        NONBEHAVIOR["Thực hiện thay đổi non-behavioral trong phạm vi được duyệt"]
        STEPVERIFY["Kiểm chứng step theo Acceptance Criteria"]
        PROGRESS["Lưu step status, test results, Git checkpoints và evidence"]
        MORE{"Còn approved steps?"}
        SCOPECHANGE{"Thông tin mới có yêu cầu thay đổi scope hoặc behavior đã duyệt?"}
    end

    subgraph SDD4["SDD · 4. INTEGRATION AND VERIFICATION"]
        INTEGRATE["Tích hợp toàn bộ implementation"]
        CANDIDATE["Tạo Git snapshot cuối cùng làm candidate"]
        REGRESSION["Chạy acceptance tests, regression suites, typecheck, lint, build và smoke checks phù hợp"]
        TDDCHECK["Kiểm tra Red / Green / Refactor evidence và test identity trên final candidate"]
        VERIFY{"Tất cả checks đều pass và evidence khớp với candidate?"}
        FIX["Ghi nhận lỗi và mở lại các implementation steps liên quan"]
        AGENTREVIEW["Agent review · kiểm tra diff, architecture, rules, acceptance coverage và evidence"]
        FINDINGS{"Có blocking findings?"}
        REVIEWFIX["Sửa các findings trong approved scope và xác minh lại"]
    end

    subgraph SDD5["SDD · 5. HUMAN REVIEW AND DELIVERY"]
        REQUESTREVIEW["Yêu cầu human review với candidate, diff, results và limitations"]
        HUMAN{"Quyết định human review"}
        FEEDBACK["Ghi nhận feedback và các thay đổi được yêu cầu"]
        CONFIRM["Xác nhận review trên candidate đã được verify"]
        MATCH{"Revision được duyệt và Git candidate được review còn khớp nhau?"}
        COMMIT["Commit các thay đổi đã được review"]
        DELIVER["Push branch / tạo PR / ghi nhận pipeline"]
        CLOSE["Đóng task và lưu delivery evidence"]
    end

    subgraph STATE["PERSISTENT WORKSPACE STATE · DÙNG CHUNG QUA NHIỀU SESSION VÀ AGENT"]
        KNOWLEDGE[("Requirements · Decisions · Evidence · Provenance · Revisions")]
        EXECUTION[("Task · Approved plan · Step progress · Blockers")]
        ENGINEERING[("Test cases · Red/Green evidence · Git snapshots · Verification")]
        DELIVERY[("Review · Commits · PR · Pipeline · Delivery history")]
    end

    START --> INTAKE
    INTAKE --> FEATURE --> RETRIEVE --> INSPECT --> GAP
    GAP -->|Có| CLARIFY --> DECIDE
    GAP -->|Không| DECIDE
    DECIDE --> SPEC --> AC --> PLAN --> TESTPLAN --> APPROVAL

    APPROVAL -->|Yêu cầu chỉnh sửa| REVISE --> SPEC
    APPROVAL -->|Đã phê duyệt| PREPARE

    PREPARE --> STEP --> CHANGE
    CHANGE -->|Có| RED
    RED --> RUNRED --> REDOK
    REDOK -->|Không| REDFIX --> RUNRED
    REDOK -->|Có| GREEN
    GREEN --> RUNGREEN --> GREENOK
    GREENOK -->|Không| GREENFIX --> RUNGREEN
    GREENOK -->|Có| REFACTOR
    REFACTOR --> RUNREFACTOR --> REFACTOROK
    REFACTOROK -->|Không| REFACTORFIX --> RUNREFACTOR
    REFACTOROK -->|Có| STEPVERIFY

    CHANGE -->|Không| NONBEHAVIOR --> STEPVERIFY
    STEPVERIFY --> PROGRESS --> MORE
    MORE -->|Có| STEP
    MORE -->|Không| INTEGRATE

    INTEGRATE --> CANDIDATE --> REGRESSION --> TDDCHECK --> VERIFY
    VERIFY -->|Không| FIX --> STEP
    VERIFY -->|Có| AGENTREVIEW --> FINDINGS
    FINDINGS -->|Có, trong approved scope| REVIEWFIX --> INTEGRATE
    FINDINGS -->|Không có blocker| REQUESTREVIEW

    REQUESTREVIEW --> HUMAN
    HUMAN -->|Yêu cầu thay đổi| FEEDBACK --> STEP
    HUMAN -->|Cần quyết định về scope hoặc behavior| CLARIFY
    HUMAN -->|Đã xác nhận| CONFIRM --> MATCH
    MATCH -->|Không · revision hoặc candidate đã thay đổi| APPROVAL
    MATCH -->|Có| COMMIT --> DELIVER --> CLOSE

    PLAN -->|Thay đổi plan quan trọng| REVISE
    SCOPECHANGE -.->|Có| REVISE
    SCOPECHANGE -.->|Không| STEP

    KNOWLEDGE -.-> RETRIEVE
    DECIDE -.-> KNOWLEDGE
    SPEC -.-> KNOWLEDGE
    PROGRESS -.-> EXECUTION
    RED -.-> ENGINEERING
    GREEN -.-> ENGINEERING
    REFACTOR -.-> ENGINEERING
    VERIFY -.-> ENGINEERING
    CLOSE -.-> DELIVERY
```

### SDD và TDD phối hợp với nhau như thế nào?

| Mối quan tâm | Trách nhiệm của SDD | Trách nhiệm của TDD |
|---|---|---|
| Intent | Tiếp nhận vấn đề và kết quả người dùng mong muốn | Không chịu trách nhiệm xác định product intent |
| Requirements | Xác định requirements và decisions có version | Chuyển behavioral acceptance criteria thành executable checks |
| Planning | Xác định scope, dependencies và implementation steps | Xác định test cases, fixtures và expected failures |
| Implementation | Kiểm soát approved scope và tiến độ | Điều khiển từng behavioral change qua Red → Green → Refactor |
| Verification | Yêu cầu evidence cho tất cả acceptance criteria | Chứng minh behavior mong muốn thông qua test execution thực tế |
| Change management | Yêu cầu phê duyệt lại khi specification hoặc plan thay đổi quan trọng | Thiết lập lại Red khi test inputs hoặc giả định về behavior thay đổi |
| Review | Gắn human review với revision và Git candidate chính xác | Đảm bảo candidate được review vẫn có test evidence hợp lệ |
| Delivery | Lưu trữ commit, PR và pipeline history | Cung cấp behavioral evidence hỗ trợ implementation đã bàn giao |

**Mối liên kết quan trọng nhất:** Acceptance Criteria chính là contract giữa SDD và TDD.

Mỗi Behavioral Acceptance Criterion cần có một hoặc nhiều test cases có thể xác định được. Implementation plan quy định thời điểm các test cases đó được xây dựng và thực thi. TDD tạo ra evidence chứng minh behavior hoạt động. SDD đảm bảo evidence đó thuộc đúng requirement, approved revision và final delivery candidate.

TDD không thay thế integration testing, security checks, static analysis, manual UX validation hoặc các hình thức verification khác.

Các thay đổi không làm thay đổi behavior nên sử dụng phương pháp kiểm chứng phù hợp thay vì tạo Red–Green cycle một cách hình thức.

Đối với refactoring nhằm bảo toàn behavior, cần thiết lập một characterization-test baseline đang pass trước khi thay đổi implementation, sau đó xác minh lại cùng behavior.

---

## Tại sao nên sử dụng SDD Space?

### 1. Context bền vững thay vì chỉ dựa vào conversation memory

AI agents thường mất context khi chuyển session, thay đổi model hoặc ủy quyền công việc cho agent khác.

SDD Space lưu trữ các thông tin cần thiết để tiếp tục công việc:

- Requirements và lịch sử revision.
- Decisions, answers và source evidence ban đầu.
- Relationships giữa features, requirements, decisions và tasks.
- Specifications và execution plans đã được phê duyệt.
- Implementation progress, blockers và review feedback.
- Test results, Git snapshots, commits, pull requests và pipelines.

Agent có thể tiếp tục công việc bằng cách truy xuất task hiện tại và context liên quan thay vì phụ thuộc vào một conversation trước đó.

### 2. Con người kiểm soát decisions và approvals

Agent có thể khảo sát, đề xuất, triển khai và kiểm chứng. Con người vẫn giữ quyền quyết định đối với các vấn đề quan trọng.

Approval được gắn với một revision cụ thể của task. Nếu specification hoặc plan đã được duyệt thay đổi đáng kể, cần thực hiện lại approval.

Human review cũng là một delivery gate. Candidate đã được verify sẽ được trình bày cùng diff, test results và các limitations đã biết. Việc commit hoặc delivery cần có xác nhận đối với đúng candidate đã được review.

### 3. Implementation dựa trên evidence

Một checklist đã hoàn thành không đồng nghĩa với việc phần mềm hoạt động chính xác.

SDD Space kết nối implementation với evidence có thể kiểm chứng:

- Acceptance Criteria có định danh ổn định.
- Native test case identities.
- Kết quả thực thi Red và Green thực tế.
- Kết quả refactoring và regression.
- Git snapshots và candidate commits chính xác.
- Verification và review records.

Cùng một evidence có thể được kiểm tra bởi agent khác hoặc human reviewer.

### 4. Duy trì tính liên tục giữa nhiều session và agent

Công việc có thể được chia thành các steps độc lập khi dependencies cho phép.

Mỗi agent nhận một scope được xác định rõ, các contracts đã phê duyệt, acceptance criteria, checkout và yêu cầu verification.

Agent điều phối vẫn chịu trách nhiệm về integration, shared interfaces, progress, final verification và delivery gates.

Các công việc độc lập chưa được xem là hoàn thành cho đến khi integrated candidate vượt qua các required checks.

---

## Các khái niệm cốt lõi

| Khái niệm | Mục đích |
|---|---|
| Workspace | Môi trường dự án chứa agent instructions, workflows, skills và persistent data |
| Group | Nhóm các product capabilities hoặc các công việc có liên quan |
| Feature | Một use case hoặc product behavior thuộc một group |
| Requirement | Phát biểu có version về behavior mà sản phẩm cần đáp ứng |
| Decision | Quyết định được ghi nhận và truy vết để giải quyết một vấn đề quan trọng |
| Task | Đơn vị approval và implementation |
| Evidence | Source material, Q&A, review hoặc verification information hỗ trợ công việc |
| Acceptance Criteria | Các điều kiện có thể quan sát để xác định requirement đã được đáp ứng hay chưa |
| Execution Plan | Các implementation steps được sắp xếp và có thể theo dõi |
| TDD Cycle | Chu trình Red–Green–Refactor cho một behavioral change |
| Verification | Evidence chứng minh candidate đáp ứng requirements đã được phê duyệt |
| Delivery | Commit, pull request, pipeline và completion history đã được review |

Cấu trúc product điển hình:

```text
Group
  └── Feature
        ├── Requirement
        ├── Decision
        └── Task
              ├── Approved specification
              ├── Execution plan
              ├── TDD cycles
              ├── Verification evidence
              ├── Review
              └── Delivery
```

---

## Cài đặt

### Yêu cầu môi trường

- Node.js 22.5 trở lên.
- pnpm (khuyến nghị) hoặc npm.
- Git.
- Coding agent như Claude Code hoặc Codex (không bắt buộc nhưng được khuyến nghị).

### 1. Clone release repository

Dùng repository phát hành, không dùng repository phát triển. Bản phát hành đã có CLI, giao diện web và tích hợp agent; không cần build mã nguồn.

```bash
git clone <repository-url> sdd-space
cd sdd-space
```

Giữ lại thư mục `.git` nếu muốn nhận các bản cập nhật trong tương lai.

### 2. Cài đặt production dependencies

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

Truy cập:

```text
http://127.0.0.1:8765
```

Local SQLite database sẽ được tạo tự động trong lần khởi động đầu tiên.

### 4. Tùy chọn: Tạo dữ liệu mẫu

```bash
pnpm sdd ticket seed
```

---

## Kết nối AI coding agent

Để agent tự thiết lập, yêu cầu nó dùng skill `setup-sdd-runtime` trong `.agents/skills/`. Chỉ cần skill này khi cài đặt hoặc xử lý lỗi, không cần khi làm ticket hằng ngày.

MCP cho agent truy cập công cụ workspace. Native hooks nối phiên agent với runtime; runtime kiểm tra các điều kiện workflow và lưu trạng thái thực thi trong SQLite.

Sau khi cài production dependencies, chạy trong thư mục release để đưa hai lệnh lên `PATH`:

```bash
npm link
command -v sdd
command -v sdd-mcp
```

Thư mục cài lệnh global của npm phải nằm trên `PATH` của agent. Chạy các bước sau tại thư mục SDD workspace. Nếu workspace là một project riêng, vẫn dùng đường dẫn tuyệt đối tới **bản clone của release** để đăng ký marketplace.

### Claude Code

```bash
claude plugin marketplace add /absolute/path/to/sdd-space/integrations/claude-code --scope local
claude plugin install sdd-space-runtime@sdd-space-local --scope local
claude mcp add --scope local sdd_workspace -- sdd-mcp --workspace
```

### Codex CLI

Dùng native plugin. Nếu đã cài hook SDD dạng standalone, chạy `sdd agent-hooks uninstall --harness codex` tại workspace trước để Codex không chạy cùng một hook từ cả hai nguồn.

```bash
codex plugin marketplace add /absolute/path/to/sdd-space/integrations/codex
codex plugin add sdd-space-runtime@sdd-space-local
```

Đánh dấu workspace là đáng tin cậy và duyệt các hook của plugin trong `/hooks`. Cài plugin không tự cấp quyền cho hook. Plugin được cài trong `CODEX_HOME` đang sử dụng, nhưng hook chỉ hoạt động khi phiên bật chế độ SDD work hoặc nhận assignment. Nếu không cài được plugin, dùng `sdd agent-hooks install --harness codex` **thay cho** plugin rồi duyệt hook trong `/hooks`. Để gỡ plugin, chạy `codex plugin remove sdd-space-runtime@sdd-space-local`. Để gỡ hook standalone, chạy `sdd agent-hooks uninstall --harness codex` tại workspace.

Thêm cấu hình MCP vào `.codex/config.toml`, giữ nguyên các cấu hình có sẵn:

```toml
[mcp_servers.sdd_workspace]
command = "sdd-mcp"
args = ["--workspace"]
env_vars = ["SDD_WORKSPACE", "SDD_DB", "SDD_AGENT_WORKFLOW", "SDD_AGENT_TICKET_ID", "SDD_ASSIGNMENT_TOKEN"]
```

### GitHub Copilot CLI và VS Code

Từ workspace, nạp native plugin trong bản phát hành cho lần chạy CLI này:

```bash
copilot --plugin-dir /absolute/path/to/sdd-space/integrations/copilot/runtime
```

Thêm MCP server stdio cục bộ tên `sdd_workspace`, lệnh `sdd-mcp`, tham số `--workspace` (dùng `/mcp` trong CLI). Tiến trình Copilot cần tìm được cả `sdd` và `sdd-mcp` qua PATH.

Trong VS Code, chọn session target **Copilot**, không chọn **Local**, **Claude** hoặc **Codex**. Mở **Agent Customizations**, chọn **Install a plugin from source**, rồi chọn thư mục `runtime` ở trên. Thêm MCP server qua **MCP: Add Server**. Kiểm tra quyền của plugin và hook trước khi mở phiên. Khởi động harness với các biến môi trường SDD bên dưới; không lưu assignment token trong cấu hình editor hoặc MCP JSON. Để ngắt kết nối, bỏ `--plugin-dir` hoặc tắt plugin trong VS Code, rồi xóa cấu hình MCP nếu không còn dùng.

Plugin cần hỗ trợ `userPromptTransformed` (đã kiểm thử trên Copilot CLI 1.0.120). Hook giữ nguyên prompt đã biến đổi rồi nối thêm context từ graph hoặc bước hiện hành. Hook này không chặn được lượt gọi model; nếu hook lỗi, dùng các lệnh MCP lấy context bên dưới. Gói này không tích hợp Copilot Cloud hay trạng thái từ xa và không đăng ký hook subagent cho Copilot.

### Google Antigravity

Bản phát hành gồm [cấu hình hook](integrations/antigravity/runtime/hooks.json) và [cấu hình MCP](integrations/antigravity/runtime/mcp_config.json). Trình cài đặt đọc trực tiếp cấu hình hook. Dùng `/mcp` trong phiên đang mở để kiểm tra server của workspace.

Chạy tại thư mục gốc workspace với bản phát hành hiện tại trên PATH. Thêm server sau vào `.agents/mcp_config.json`.

```json
{
  "mcpServers": {
    "sdd_workspace": { "command": "sdd-mcp", "args": ["--workspace"] }
  }
}
```

```bash
sdd agent-hooks install --harness antigravity
SDD_WORKSPACE="$PWD" SDD_AGENT_WORKFLOW=work agy
```

Lệnh cài quản lý mục `sdd-space` trong `.agents/hooks.json`. Kiểm tra bằng `/hooks` trong CLI. Mở phiên mới với cùng workspace và biến môi trường cho hook và MCP. Ở chế độ work, PreInvocation nạp ngữ cảnh ở lần gọi model đầu tiên của mỗi lượt người dùng. SessionStart khôi phục assignment hiện có. PreInvocation chỉ nạp lại khi checkpoint thay đổi. PreToolUse kiểm tra yêu cầu bắt đầu triển khai, cập nhật bước và yêu cầu review qua cả MCP lazy và eager. PostToolUse ghi nhận thao tác thành công. Antigravity bỏ qua lỗi chạy hook nên dịch vụ SDD cũng kiểm tra từng thao tác. Gỡ hook bằng `sdd agent-hooks uninstall --harness antigravity`. [Hooks](https://antigravity.google/docs/hooks) · [MCP](https://antigravity.google/docs/mcp)

```mermaid
flowchart TD
  A{"Assignment?"} -->|Yes| B["SessionStart restores checkpoint"]
  A -->|No| C{"Work mode, invocationNum = 0 and nonempty lastUserInput?"}
  C -->|Yes| D["PreInvocation injects intake"]
  C -->|No| E["No intake"]
  B --> F["PreToolUse for start, step update or review"]
  F -->|Denied| G["Return deny and reason"]
  F -->|Allowed| H["SDD checks the operation again"]
  H -->|Tool returned without error| I["PostToolUse records observation"]
  I --> J["PreInvocation injects context if checkpoint changed"]
  J --> F
```

Đã kiểm thử payload JSON qua CLI và SQLite trong workspace tạm. Chưa xác minh trên ứng dụng Antigravity thật. PostToolUse không tự chuyển bước.

### Nhật ký runtime

Mở **Runtime** tại `/runtime` để theo dõi quyết định của hook và các lệnh ticket qua workspace MCP. Server và agent cần dùng chung cơ sở dữ liệu SQLite. Khởi động lại server và tiến trình MCP đang chạy sau khi cập nhật. Lọc theo nguồn, kết quả hoặc ticket như `SDD-42`. Mở rộng một dòng để xem lý do, thời gian xử lý và toàn bộ phản hồi ở dạng dễ đọc hoặc JSON gốc. Nhấn Escape để thu gọn. Cuộn xuống để tạm dừng, chọn **Resume** để trở về sự kiện mới nhất.

UI giữ tối đa 2.000 sự kiện gần nhất và chỉ render vùng đang xem cùng vài dòng lân cận. SQLite giữ 10.000 sự kiện. UI chỉ tải phản hồi khi mở dòng. Sự kiện cũ có thể thiếu phản hồi. Log lưu toàn bộ nội dung đã trả về, không che thêm hoặc cắt ngắn. Phản hồi có thể chứa thông tin nhạy cảm của ticket hoặc prompt được trả lại. Hãy giới hạn quyền truy cập workspace và bản sao lưu. Dung lượng lưu trữ phụ thuộc kích thước phản hồi. Phiên chỉ đọc và tool ngoài phạm vi được bỏ qua. Khi hook cho phép một thao tác, hãy xem thêm bằng chứng trong ticket để xác nhận kết quả thực thi.

### Chỉ nạp ngữ cảnh cần cho bước hiện tại

Dùng `view: "current"` khi tìm kiến thức hoặc lấy brief. Đọc `check.state` kể cả khi không có kết quả. Nếu khác `clear`, dừng thao tác và làm theo [hướng dẫn xử lý xung đột](.agents/skills/use-sdd-space/references/knowledge-and-workflow.md#conflict-checks). Đặt `SDD_AGENT_CONTEXT=current` cho workspace MCP để mặc định đọc bản hiện hành và rút gọn phản hồi khi sửa, chuyển trạng thái hoặc ghi tiến độ. Chỉ truy hồi lịch sử khi cần điều tra.

[Chỉ dẫn agent](AGENTS.md) là điểm bắt đầu. README dành cho người vận hành. Dùng `setup-sdd-runtime` khi cài đặt hoặc sửa kết nối. Khi làm ticket, dùng dữ liệu hook còn hiệu lực và chỉ đọc thêm phần thiếu.

| Tình huống | Cách lấy ngữ cảnh |
| --- | --- |
| Hỏi đáp | Dùng `read-only` và truy vấn đúng nội dung cần tra. |
| Chưa có assignment | Dùng kết quả intake. Khi thiếu thông tin về task đã biết, gọi `ticket_brief` với `max_bytes: 4096` và kiểm tra `manifest.omitted`. |
| Lập kế hoạch | Đọc đủ các trang bắt buộc bên dưới, kể cả khi đã có bản tóm tắt. |
| Đã có assignment | Tiếp tục từ checkpoint. Nếu thiếu hoặc đã cũ, gọi `ticket_assignment_context`. Khi đổi bước hoặc giai đoạn, lấy checkpoint mới. |

Runtime chọn dữ liệu theo giai đoạn cho task do runtime quản lý. Dùng `ticket_assignment_source`, `ticket_assignment_knowledge` hoặc `ticket_assignment_skill` khi cần bổ sung. Các lệnh này không làm mới checkpoint. Skill phải được liệt kê trong workflow của ticket. Chỉ `SKILL.md` được trả về, với giới hạn toàn bộ phản hồi là 8.192 byte. Đọc riêng mục tham chiếu cần dùng trong workspace khi được phép.

### Bắt đầu từ knowledge graph và đặc tả

Mở phiên với `SDD_WORKSPACE` trỏ đến workspace và `SDD_AGENT_WORKFLOW=work`. Dùng `read-only` cho hỏi đáp. Một ID task hợp lệ dẫn đến bước đọc context. Với group hoặc feature, chọn task con. Nếu ID sai hoặc không có kết quả, làm rõ phạm vi trước khi tạo task nháp. Với nhiều ID hoặc kết quả suy đoán, chờ người dùng chọn.

Khi bước tiếp nhận trả về `scope-pending`, kết quả có `intake_id`. Để chọn một ứng viên trong danh sách, người dùng chạy `sdd agent-intake confirm <handle> <ticket-id>` từ terminal riêng trong cùng workspace. Agent có thể đọc lại quyết định sau khi khởi động lại bằng `sdd agent-intake resume <handle>`. Xác nhận chỉ chọn phạm vi, không duyệt kế hoạch hay cấp quyền triển khai. Lệnh từ chối xác nhận trong phiên được đánh dấu là agent; đây không phải sandbox cho tiến trình có quyền truy cập trực tiếp workspace.

Nút **Approve** trên bảng và trang ticket kiểm tra lại đồ thị và file nguồn cho phiên bản đang hiển thị, kể cả khi HEAD đã đổi. Nếu có phiên bản mới, hãy tải lại và xem trước khi duyệt. Vẫn chặn khi chưa đọc đủ bằng chứng, thiếu file nguồn, còn xung đột hoặc thiếu đánh giá bắt buộc. Duyệt qua CLI cần nạp lại context.

Nếu task đủ điều kiện nhưng chưa được duyệt, agent trình bày kế hoạch hiện tại và hỏi một lần. Khi người dùng đồng ý, hook ghi nhận duyệt khi thử lại thao tác. Lệnh chỉ đọc và các lần sửa tiếp theo trong phạm vi assignment không cần hỏi lại. Quyền review và push vẫn được kiểm tra riêng.

Với task do runtime quản lý, gọi `ticket_planning_context` trước khi sửa đặc tả hoặc kế hoạch, rồi nạp lại trước khi bàn giao để review. Runtime đối chiếu revision chính xác trong đồ thị và mã nguồn được Git theo dõi với context đã lưu. Cần giải quyết xung đột trong đồ thị trước khi tiếp tục. Đổi ticket cha bằng thao tác riêng, sau đó nạp lại context theo phạm vi mới trước khi sửa kế hoạch.

Khi `planning_evidence.complete` là false, gọi lại với cùng task, truy vấn, checkout và đường dẫn. Truyền `event_id` vừa nhận vào `after_event_id` (CLI `--after-event-id`). Ghép các đoạn văn bản của từng revision theo thứ tự offset rồi đọc JSON. Nếu mốc đọc đã cũ, hãy đọc lại từ đầu. Runtime đối chiếu toàn bộ file kể cả khi chỉ hiển thị một đoạn.

Ví dụ gọi `ticket_planning_context` cho một file do Git theo dõi. Ghi rõ **branch và SHA đầy đủ**, kiểm tra diff trước khi triển khai và xin duyệt lại nếu phải đổi hướng.

```json
{"id":42,"query":"inventory limit","path":"src/inventory.ts"}
```

### Bắt đầu hoặc tiếp tục phiên có assignment

### Workflow bốn pha

Khi khởi động, engine tạo `sdd.workspace.json` nếu thiếu. Dùng `sdd config --json` để kiểm tra phạm vi Git và ba cổng duyệt. Xem [hướng dẫn workflow](.agents/skills/use-sdd-space/references/tickets.md#workflow-run) cho Intake, SDD, TDD và Deliver. Tab Plan hiển thị trạng thái thực thi và cổng duyệt. Muốn giao qua GitHub, cấu hình `delivery.command` với `["node", "/absolute/path/to/cli/github-delivery.mjs", "owner/repository", "main", "origin"]` và đăng nhập `gh`. Mỗi task dùng một Git root.

### Ticket chưa gắn workflow run

Giữ tên MCP server là `sdd_workspace` để hook nhận diện đúng công cụ. Chạy harness và MCP với `SDD_AGENT_WORKFLOW=work`. Sau khi duyệt plan, dùng `ticket_move` sang `in_progress` hoặc `sdd ticket start 42`. Hook tự nhận task, worktree và phạm vi từ file đã đọc khi lập plan, đường dẫn trong dấu backtick và file test đã ghim. Hook làm mới checkpoint khi cần. Bạn không phải sao chép token. Để tự cấp vai trò review, agent chuẩn bị lệnh test cho repo trong phạm vi và ghi vào `command` trong block `sdd-tdd` của plan. Với run đang ở TDD mà plan thiếu đầu vào hoặc cần đổi phạm vi, dùng `workflow_run_reopen_sdd`, sửa ticket hiện tại rồi gọi `workflow_plan_validate`. Runtime dùng lại worktree và áp dụng bước duyệt SDD theo cấu hình.

Lệnh `git commit -m "Save local candidate"` dùng các file đã stage. Push, PR và merge vẫn cần xác minh và duyệt HEAD. Khi có file đã stage ngoài kế hoạch hoặc cần chuyển phiên, hãy trả lời câu hỏi bằng ngôn ngữ tự nhiên trong cùng cuộc trò chuyện; không cần từ khóa hay mã ticket. Agent thử lại đúng thao tác đó trong 5 phút. Xác nhận chỉ dùng một lần và không cấp quyền phát hành. Các kiểm tra xung đột, duyệt kế hoạch và assignment thủ công vẫn áp dụng.

**Giao việc thủ công** vẫn được hỗ trợ. Thay `42`, truy vấn và đường dẫn file được Git theo dõi bằng thông tin của task:

```bash
export SDD_WORKSPACE="/absolute/path/to/workspace"
sdd ticket agent-assign 42 --role implementation --query "inventory limit" --path src/inventory.ts --json
```

Khởi động agent từ workspace hoặc checkout được giao. Trong môi trường tiến trình của agent, đặt `SDD_WORKSPACE` cùng đường dẫn, `SDD_AGENT_TICKET_ID` bằng ID số của ticket và `SDD_ASSIGNMENT_TOKEN` bằng `assignment_token` trả về. Chỉ đặt `SDD_DB` khi dùng cơ sở dữ liệu ở đường dẫn tùy chỉnh. Không đưa token vào prompt, cấu hình agent hay Git; MCP cục bộ đọc token từ môi trường tiến trình.

Nếu không có assignment hoặc workflow mode, các công cụ MCP thông thường vẫn dùng được và hook không hoạt động. Hook theo dõi vòng đời phiên và các lệnh MCP bắt đầu triển khai, cập nhật bước hoặc yêu cầu review; Claude Code và Codex có thêm hook subagent. Sự kiện sau khi gọi tool không chứng minh tác vụ thành công; runtime vẫn kiểm tra thao tác kể cả khi hook không chạy. Thoát cưỡng bức có thể không phát sự kiện kết thúc phiên, nhưng checkpoint đã lưu vẫn còn.

Đã kiểm thử việc truyền context qua native hook trên Claude Code 2.1.181, Codex CLI 0.178.0 và Copilot CLI 1.0.120. Cấu hình VS Code dùng định dạng plugin của Copilot harness; chưa kiểm thử thực thi trong editor. SDD có thể chặn thao tác MCP được quản lý, nhưng thao tác được SDD cho phép vẫn phải tuân theo cấu hình phê duyệt riêng của harness. Khi hook không khả dụng, dùng `ticket_planning_context` để đọc graph và mã nguồn, và `ticket_agent_hook` với `step-resume` để nạp bước hiện hành của assignment. Phiên Copilot Cloud không đọc được SQLite cục bộ trên máy lập trình viên.

Khai báo TDD trong kế hoạch thực thi của ticket trước khi duyệt: dùng một khối `sdd-tdd` chứa JSON với `criterionId`, `testId`, `expectedRedAssertion`, `testFiles` và `command`. Liệt kê đường dẫn tương đối của test, fixture, cấu hình và reporter. `command` trong plan phải chỉ định đường dẫn tuyệt đối của chương trình chạy test và các tham số tạo báo cáo có cấu trúc. Nếu kế hoạch không có khối TDD, các cổng xác minh và review thông thường vẫn áp dụng.

Chạy lại lệnh cài hook nếu đang dùng cấu hình cũ. Với ticket runtime, dùng checkpoint mới từ PostToolUse của Claude Code hoặc Codex, hoặc PreInvocation của Antigravity. Nếu phiên bị chặn do checkpoint cũ, gửi lượt nhắc mới hoặc mở lại phiên. Copilot làm mới ở lượt nhắc tiếp theo. Sau implementation, nạp context của review assignment trên Git candidate sạch. Tạo JSON với `red` và `green` là đường dẫn tuyệt đối đến hai Git snapshot sạch. Với ID ticket và token của review assignment đã đặt trong môi trường, chạy:

Khi dùng TDD, khai báo đường dẫn test trong cả phạm vi triển khai và khối `sdd-tdd` của kế hoạch. Bắt đầu triển khai, viết test và lưu snapshot Git sạch chỉ thay đổi test. Trên cùng commit sạch, dùng assignment review chạy `sdd tdd-check --ticket 42 --phase red` ngay trên checkout sạch. Chỉ truyền `--input` khi replay từ một checkout Red riêng. Tiếp tục phiên triển khai trên commit đó. Khi test thất bại đúng assertion, hook cho phép sửa mã trong phạm vi qua công cụ được hỗ trợ. Nạp lại context sau khi sửa. Chạy lại Red nếu đổi branch, HEAD, reviewer hoặc đầu vào test. Agent tạo snapshot tạm cho lần replay cuối và chạy từng lệnh quản lý bằng một lần gọi công cụ riêng. Commit giao hàng cần được người dùng duyệt. Nếu replay lỗi hoặc bị ngắt, phải chạy lại thành công trước khi verify. Vẫn phải chạy đủ ba snapshot trước khi verify.

Dùng lệnh trực tiếp. Hook có thể bỏ sót script, wrapper và thao tác ngoài IDE. Hook không cách ly Git hay hệ thống file. Chỉ bằng chứng runtime mới mở bước xác minh. Sau khi cập nhật, cài lại plugin hoặc nâng cấp matcher của cả hai sự kiện trong cấu hình cục bộ.

```bash
sdd tdd-check --ticket 42 --red /absolute/path/to/red --green /absolute/path/to/green
```

Runtime chạy native test đã chốt trên Red, Green và candidate cuối. Chỉ kết quả runtime gắn với execution đã được duyệt và đúng candidate mới cho phép xác minh và yêu cầu review. Lệnh `tdd-check` chạy riêng không mở gate của ticket.

Gỡ hook hoặc plugin theo hướng dẫn của từng công cụ ở trên. Với Claude Code, chạy `claude plugin uninstall sdd-space-runtime@sdd-space-local --scope local`. Xóa cấu hình MCP riêng nếu không còn dùng.

### Cài đặt agent skills

SDD Space lưu trữ các skills có thể tái sử dụng tại:

```text
.agents/skills/
```

Skills page hỗ trợ kết nối các skills được chọn với những agent hosts tương thích, bao gồm Claude Code và Codex.

---

## Cấu trúc dự án

SDD Space hỗ trợ hai cách tổ chức phổ biến.

### Sử dụng SDD Space làm workspace

```text
sdd-space/
├── .agents/
│   ├── workflows/
│   └── skills/
├── .sdd-space/
│   └── workspace.sqlite
├── cli/
├── assets/
└── source/
```

Phù hợp với dự án mới hoặc khi muốn đánh giá hệ thống.

### Sử dụng dự án hiện tại làm workspace

Copy agent configuration vào project:

```bash
cd /path/to/your-project

cp -R /path/to/sdd-space/.agents .
cp /path/to/sdd-space/AGENTS.md .
```

Khởi động SDD Space CLI từ project:

```bash
node /path/to/sdd-space/cli/sdd.mjs serve
```

Source code, Git history, instructions và native tests của project vẫn nằm trong repository ban đầu. Workspace state được lưu tại `.sdd-space/`.

---

## CLI quick reference

Chạy các commands từ workspace root.

```bash
pnpm sdd --help
pnpm sdd ticket --help
```

### Tickets và context

```bash
pnpm sdd ticket list
pnpm sdd ticket get <ticket-id> --json
pnpm sdd ticket brief <ticket-id> --json
pnpm sdd ticket smart-search "<query>" --json
pnpm sdd ticket events <ticket-id>
```

### Planning và progress

```bash
pnpm sdd ticket create --type task --title "<title>"
pnpm sdd ticket update <ticket-id> --specification @specification.md
pnpm sdd ticket approve <ticket-id>
pnpm sdd ticket progress <ticket-id> --percent 50 --note "<progress>"
pnpm sdd ticket hold <ticket-id>
```

### Review và delivery

```bash
pnpm sdd ticket local-review <ticket-id> --status requested --description "<review notes>"
pnpm sdd ticket local-review <ticket-id> --status confirmed --actor user --verification-event-id <event-id>
pnpm sdd ticket add-commit <ticket-id> --commit-hash <sha>
pnpm sdd ticket pr <ticket-id> --pr-url <url> --pr-status <status>
pnpm sdd ticket pipeline <ticket-id> --pipeline-status <status> --pipeline-url <url>
pnpm sdd ticket close <ticket-id>
```

Khi bạn yêu cầu đóng ticket hoặc chuyển sang `in_review`, agent có thể thực hiện ngay cả khi revision đã thay đổi. Thao tác này giữ nguyên kết quả kiểm thử và các điều kiện duyệt giao code.

### TDD verification

Đối với standalone TDD check:

```bash
pnpm sdd tdd-check --root <final-checkout> --input <execution.json>
```

Command này kiểm tra test execution thực tế và các Red/Green evidence dựa trên Git snapshots được chỉ định.

Đây không phải là sự thay thế cho việc chạy toàn bộ regression suite của project.

---

## Dữ liệu và bảo mật

SDD Space được thiết kế theo hướng local-first.

- SQLite lưu trữ workspace tickets, revisions, activity và configuration.
- Application mặc định chỉ bind vào loopback interface.
- Truy cập qua LAN cần cấu hình và authentication rõ ràng.
- Connector credentials được mã hóa trước khi lưu trữ.
- Workspace database và encryption key nên được backup riêng biệt.

Workspace database là nguồn lưu trữ lâu dài của development context và execution history. Nó không thay thế Git repository của project.

Hãy giữ source code, Git history, test code và production artifacts tại các vị trí phù hợp trong project.

---

## Cập nhật

Các phiên bản mới có thể được phân phối dưới dạng commits vào public repository.

Từ workspace root:

```bash
pnpm workspace:update --dry-run
pnpm workspace:update
```

Hãy review các thay đổi được đề xuất trước khi áp dụng, đặc biệt nếu bạn đã tùy chỉnh workflows, skills hoặc agent instructions.

---

## Các nguyên tắc thiết kế

1. **Specification trước implementation:** hiểu vấn đề và thống nhất behavior mong muốn trước khi coding.
2. **Approval trước execution:** công việc quan trọng phải bắt đầu dựa trên specification và plan đã được phê duyệt.
3. **Tests được suy ra từ acceptance criteria:** mọi behavioral change cần có test coverage có thể quan sát.
4. **Red trước Green:** chứng minh test có thể phát hiện behavior còn thiếu trước khi triển khai.
5. **Refactor khi tests đang xanh:** cải thiện cấu trúc mà không làm mất behavior đã được kiểm chứng.
6. **Evidence thay vì chỉ khẳng định:** ghi nhận commands, results và candidate identities thực tế.
7. **Review đúng candidate:** human review phải tương ứng với Git snapshot đã được verify.
8. **Lưu trạng thái ngoài conversation:** workspace là nguồn lưu trữ execution context lâu dài.
9. **Con người làm chủ decisions:** agent đề xuất và thực thi; con người giữ quyền quyết định đối với các vấn đề quan trọng về sản phẩm và delivery.

**SDD Space kết nối specification, implementation, testing và delivery thành một lifecycle liên tục, có thể truy vết — trong đó con người kiểm soát decisions và AI agents thực thi trong phạm vi đã được phê duyệt.**