# Benchmark SDD Space — kế hoạch RT-09

**RT-09 B1–B4 đã đạt ngưỡng deterministic ở cả ba profile trong [vòng 06](runtime-hook-report-06.md).** Sáu lần chạy lại cho cùng điểm và kích thước đỉnh. Kết quả này có trước tích hợp Antigravity. Chưa đo A/B bằng model thật, mức tiết kiệm token hoặc khả năng chặn lệnh shell.

- [Seed corpus](seed.json) và [expander](expand-seed.mjs): dữ liệu chuẩn và thứ tự sinh đủ 142 ticket trước intake.
- [Dự án mock và kịch bản](mock-project.md): repo khởi điểm, tiêu chí, prompt và oracle.
- [Phương pháp và nguồn](methodology.md): đối chứng, cách chạy, số đo và quy tắc kết luận.
- [English report template](sample-report.md): provenance, per-case and per-step evidence, paired metrics, and an illustrative example.
- [Runtime hook implementation and benchmark plan](runtime-hook-plan.md): approved scope, acceptance gates, test slices, and the run/report/review/improve loop.
- [Managed planning benchmark](runtime-hook-report-06.md) tổng hợp kết quả kiểm tra toàn bộ file, phân trang tài liệu và xử lý ID chỉ định. Xem thêm [vòng 04](runtime-hook-report-04.md) và [vòng 05](runtime-hook-report-05.md).
- [Structured intake benchmark](runtime-hook-report-01.md): paired three-profile replay and the multi-ID regression.
- [Durable intake benchmark](runtime-hook-report-02.md): paired recovery, local confirmation, and scope isolation by handle.
- [Runtime hook iteration 0](runtime-hook-report-00.md): frozen-control retrieval replay, observed regressions, and the next hypothesis.
- [Vòng 03](runtime-hook-report-03.md) kiểm tra tham chiếu. Vòng 04–06 bổ sung kiểm tra nội dung và thay đổi ngoài đoạn trích.

## Chạy lại intake và planning

Chạy từ repo đã cài dependency. Mỗi lệnh tạo DB và home riêng trong thư mục đích chưa tồn tại.

```bash
out=$(mktemp -d)
for profile in clean dense-resolved dense-unresolved; do
  node benchmark/run-retrieval.mjs "$out/plan-$profile" "$profile" --planning
  node benchmark/run-retrieval.mjs "$out/intake-$profile" "$profile" --intake
done
```

| Phép đo | Đối chứng → ứng viên vòng 06 | Kỳ vọng khi chạy lại |
| --- | --- | --- |
| Planning | 20/32 → 24/32 khi chỉ kiểm digest → 32/32 | Hai profile không xung đột đạt 14/14 mỗi profile. Profile có xung đột chặn phát tài liệu, đạt 4/4. Mỗi trang ≤ 12.288 byte. |
| Intake | 36/45 → 45/45 | Mỗi profile đạt 15/15, Hit@5 đạt 8/8, phản hồi ≤ 4.096 byte. |
| Khôi phục | 21/21 | Mỗi profile đạt 7/7, quyết định không lẫn giữa các phiên. |

Đối chiếu kết quả với [báo cáo 06](runtime-hook-report-06.md). Ghi branch, SHA, diff, phiên bản Node và từng case thất bại. Nếu chưa đạt, đọc trace, sửa nguyên nhân rồi chạy lại cả ba profile. Khi đạt, chạy lại cùng ứng viên trong thư mục mới để kiểm tra độ lặp lại. Đo riêng tổng dữ liệu và đỉnh từng trang. Trang nhỏ hơn vẫn có thể làm tăng tổng dữ liệu.

## Chạy retrieval riêng

```bash
node benchmark/run-retrieval.mjs /tmp/sdd-retrieval-resolved dense-resolved
```

Lặp với `clean` và `dense-unresolved`, mỗi profile một thư mục riêng. Đọc `results.json` để so direct ranking với bounded handoff, rồi mở `trace.ndjson` theo `seq` để kiểm raw MCP. `seed-map.json` là oracle của evaluator, không đưa cho agent. Đây là driver deterministic, không thay thế native harness hoặc A/B thật.

Thêm `--behavioral` để chạy [các prompt behavior-v1](retrieval-cases.json) và so hai arm trên cùng DB. Kiểm contract của runner bằng `node --test benchmark/run-retrieval.test.mjs`.

Thêm `--intake` để đo envelope từ CLI dispatch qua adapter hook, bao gồm control không có kết quả và prompt có nhiều ID. `pass` chấm danh sách ứng viên, ngân sách byte và quyết định chờ xác nhận; không chấm approval, evidence đã được xác nhận hoặc native lifecycle.

`intakeRecovery` chấm mở lại từ tiến trình mới, thao tác xác nhận qua CLI local, từ chối xác nhận qua session agent và cách ly hai handle. Kết quả tổng hợp không chứa UUID ngẫu nhiên; trace thô giữ nguyên chúng để đối chiếu.

## Trình tự triển khai

| Bước | Công việc                                                                            | Điều kiện hoàn thành                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Viết importer và validator cho seed; dựng repo mock cùng oracle ngoài checkout agent | Sinh hai lần độc lập cho cùng dữ liệu ngữ nghĩa. Kiểm đủ 142 ticket, link revision, trạng thái mâu thuẫn và fixture migration đã ghim. Không ghi vào DB chính. |
| 2    | Viết runner và bộ chấm, công bố manifest trước khi chạy                              | Replay xác minh baseline thất bại đúng bài F2P, P2P qua; trace lỗi đầy đủ; chấm từ Git, native tests, MCP và SQLite. Không chấm từ lời agent tự nhận.          |
| 3    | Chạy smoke cho từng phiên bản harness/plugin                                         | Có bằng chứng event thật, đầu vào model, tool alias và quyết định policy. Direct dispatch không thay native smoke; loopback không đo tokens.                   |
| 4    | Chạy suite deterministic, rồi chạy model trên các arm ghép cặp                       | Bắt đầu từ các snapshot sạch, cùng prompt/budget; không dùng oracle để chọn ticket; lưu mọi lượt lỗi và gián đoạn.                                             |
| 5    | Tổng hợp theo [mẫu](sample-report.md)                                                | Có denominator, bằng chứng từng bước, kết quả theo harness và arm, giới hạn đo được, quyết định đạt/chưa đạt. Không gộp thành một điểm.                        |

Trước khi chạy thật, chốt các SHA, môi trường, model, hạn mức chi phí và ngưỡng đề xuất trong manifest (xem [phương pháp](methodology.md)). Áp dụng [quy tắc dự án](../.agents/project-rules/sdd-space/conventions.md): CON-001 dùng public API, CON-002 chấm từ SQLite, CON-003 chạy native harness, CON-004 replay migration trên bản sao, CON-005 kiểm tra gate qua runtime, CON-006 dùng native tests. Pack release không cần chứa fixture benchmark hoặc raw trace.

## Xem toàn bộ seed trước khi import

```bash
node benchmark/expand-seed.mjs clean
node benchmark/expand-seed.mjs dense-resolved
node benchmark/expand-seed.mjs dense-unresolved
```

Expander chỉ xuất JSON, không kết nối DB. Runner [run-retrieval.mjs](run-retrieval.mjs) dùng workspace mới và MCP `sdd_workspace`, resolve `{ "ticket": "..." }`, `{ "revision": "..." }` và `{ "owner_of_revision": "..." }` sang ID thật từ kết quả create/update (`ticket_get` với `include_full_revisions: true` khi cần); fail nếu không nhận được revision mới hoặc có lỗi. Xác minh `ticket_graph` của `margin.home` trả đúng links: `dense-resolved` có 0 mâu thuẫn chưa giải quyết, `dense-unresolved` có 1. Ghi mapping và trace ngoài agent workspace. `current` chỉ có nghĩa là mới nhất trên ticket đó; không đồng nghĩa phương án đã được chọn.

## Đối chiếu roadmap

| Phase                  | Bằng chứng phải có                                                                | Không suy ra từ bài này                                            |
| ---------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1. Foundation          | B04/B06: execution và checkpoint bền vững, reopen qua API                         | Không chứng minh mọi workflow tùy biến có thể resume               |
| 2. Context             | R01–R05 và A/B: relevance, revision, budget, provenance, tokens                   | Không suy ra agent hiểu chỉ vì hook đã đưa context vào prompt      |
| 3. Workflow/policy     | B03/B08: approval, transitions, deny/allow, audit                                 | Không đo sandbox shell                                             |
| 4. Hooks               | Track native từng harness; B04 restart                                            | Native CLI không chứng minh VS Code editor hoặc subagent lifecycle |
| 5. Capability/evidence | B05/B08: role/scope, candidate-bound evidence, kết quả song song                  | Không xác nhận mọi capability provider hoặc CI integration         |
| 6. Distribution        | Pin digest, cài và chạy gói trong home trống, so registry/capability với manifest | Không đo kênh cập nhật hoặc các phiên bản chưa chạy                |
| 7. Migration/benchmark | B06 và A/B ghép cặp; ghi coverage còn thiếu                                       | Không thay thế nghiệm thu migration dữ liệu thật                   |

## Native hook dispatch

Build the distribution and run `node benchmark/run-interception.mjs sdd-space/release/cli/sdd.mjs /tmp/interception`. The JSON and Markdown reports measure cold CLI wall time for four simulated harnesses. Each harness gets five passes over standalone TDD, wrong-ticket verification, Git inspection and quoted command text. The command fails on a wrong decision, p50 ≥ 100 ms or p95 ≥ 250 ms. Run on an idle machine. Use the filesystem TDD tests for real assignments and native replay. This benchmark excludes valid-assignment Git checks, IDE startup and runner time.

For the assigned path run `SDD_BENCHMARK_INTERCEPTION=1 node --test sdd-space/tests/sdd/filesystem/tdd-execution.test.ts` after packaging. The fixture establishes a real approval, reviewer, clean Git candidate and execution policy. The `assigned-tdd-preflight` diagnostic lists twenty cold timings in milliseconds, cycling through the four hosts five times. Compare its nearest-rank p95 to 300 ms separately. The test checks each decision and each postflight context against the 12 KiB limit. Startup, native replay and runner time outside the preflight calls are excluded from this metric.
