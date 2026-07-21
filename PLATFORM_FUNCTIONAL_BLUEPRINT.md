# Morph 全链路产品与功能模块蓝图

> 本文定义 Morph 从 Capability 生产、Workflow 构造、发布，到最终用户运行、审批、验证与能力沉淀的完整产品链路。

- 状态：Draft
- 日期：2026-07-20
- 关联文档：[TECHNICAL_ARCHITECTURE.md](./TECHNICAL_ARCHITECTURE.md)

## 1. 核心结论

Morph 表面上需要两个产品界面：

1. **Developer Console（开发者后台）**：把 API、源码、抓包和浏览器操作生产为可验证、可发布的 Capability。
2. **Workflow Studio（Workflow 构造平台）**：把 Capability 组合成可见 Workflow，并定义任务专用 UI、审批和验证逻辑。

但完整闭环实际上需要三个产品面和一个公共平台层：

| 产品面 | 主要用户 | 回答的问题 |
| --- | --- | --- |
| Developer Console | 平台开发者、集成开发者、审核者 | Morph 具备哪些可信能力？ |
| Workflow Studio | Workflow 作者、产品运营、AI 协作者 | 这些能力如何组成一个可交付的用户任务？ |
| Morph Runtime / Shell | 最终用户 | 当前目标如何被理解、修改、批准、执行和验证？ |
| Shared Control Plane | 平台管理员、系统 | 谁可以在什么环境下使用哪些能力和权限？ |

MVP 可以将 Developer Console 和 Workflow Studio 放在同一个 Web 应用中，但数据模型、权限和发布流程必须分开。Runtime 应作为独立的用户体验，并通过 Frontend SDK 嵌入 Morph Shell 或其他宿主应用。

### 1.1 三类不能混用的产物

Workflow 设计态、执行态和展示态必须是不同对象：

| 层 | 产物 | 作用 |
| --- | --- | --- |
| 设计层 | `WorkflowTemplateVersion` | 作者编辑的节点、数据依赖、用户交互与 UI 意图 |
| 执行层 | `ExecutionContract` | 为特定用户和任务解析依赖、注入策略后形成的不可变执行合同 |
| 展示层 | `UIProjection / RenderModel` | 根据当前 ExecutionContract 与运行状态生成的交互投影 |

```text
WorkflowTemplateVersion
  -> 解析精确 Capability / Implementation 版本
  -> 注入不可绕过的 Policy、Approval、Verification
  -> 绑定用户 Connection、环境和成功条件
  -> 生成 immutable ExecutionContract
  -> 按运行状态持续投影 UIProjection / RenderModel
```

Template 不能直接执行，RenderModel 也不是执行权限。所有用户动作最终都必须被还原为对当前 ExecutionContract 合法的输入、patch、审批或控制命令。

## 2. 全链路总图

```mermaid
flowchart LR
    subgraph Produce["A. Capability 生产"]
        S1["Source Center\nOpenAPI / 源码 / HAR / Browser"]
        S2["Sanitize\n脱敏与授权检查"]
        S3["Capability Compiler\n语义、Schema、Risk、Auth"]
        S4["Implementation Workbench\nAPI Adapter / Browser Routine"]
        S5["Validation Lab\nContract / Replay / Readback"]
        S6["Review & Publish\n版本、范围、灰度"]
        S1 --> S2 --> S3 --> S4 --> S5 --> S6
    end

    subgraph Compose["B. Workflow 构造"]
        W1["Goal / Template"]
        W2["Capability Palette"]
        W3["Workflow Canvas\nDAG、数据绑定、控制节点"]
        W4["UI Composer\n组件、数据与 Action 绑定"]
        W5["Policy & Approval"]
        W6["Simulator / Debugger"]
        W7["Version & Publish"]
        W1 --> W2 --> W3 --> W4 --> W5 --> W6 --> W7
    end

    subgraph Run["C. 用户运行"]
        R1["Goal & Inputs"]
        R2["Workflow Instance"]
        R3["Read Steps"]
        R4["Dynamic Task UI"]
        R5["Edit / Connect / Approve"]
        R6["Effect Execution"]
        R7["Readback Verification"]
        R8["Receipt & History"]
        R1 --> R2 --> R3 --> R4 --> R5 --> R6 --> R7 --> R8
    end

    subgraph Learn["D. 反馈与沉淀"]
        F1["运行健康与用户反馈"]
        F2["Schema Drift / Failure Analysis"]
        F3["Workflow 与 Capability 改进"]
        F4["Session Capability 晋升"]
        F1 --> F2 --> F3
        F2 --> F4
    end

    S6 --> Registry["Capability Registry"]
    Registry --> W2
    W7 --> Catalog["Workflow Catalog"]
    Catalog --> R2
    R8 --> F1
    F3 --> S4
    F3 --> W3
    F4 --> S3
```

## 3. 产品信息架构

```mermaid
flowchart TB
    Platform["Morph Platform"]

    Platform --> DC["Developer Console"]
    Platform --> WS["Workflow Studio"]
    Platform --> RT["Runtime / Shell"]
    Platform --> CP["Shared Control Plane"]

    DC --> D1["Overview"]
    DC --> D2["Platforms & Connections"]
    DC --> D3["Sources & Capture"]
    DC --> D4["Capabilities"]
    DC --> D5["Validation Lab"]
    DC --> D6["Registry & Releases"]
    DC --> D7["Executions & Health"]

    WS --> W1["Templates"]
    WS --> W2["Workflow Canvas"]
    WS --> W3["Data & Bindings"]
    WS --> W4["Interface Composer"]
    WS --> W5["Test Runs"]
    WS --> W6["Versions & Publish"]

    RT --> R1["Goal & Input"]
    RT --> R2["Visible Workflow"]
    RT --> R3["Task-specific UI"]
    RT --> R4["Connections & Approval"]
    RT --> R5["Execution & Handoff"]
    RT --> R6["Receipt & History"]

    CP --> C1["Workspace / Environment"]
    CP --> C2["Identity / RBAC"]
    CP --> C3["Connections / Secrets"]
    CP --> C4["Policies / Risk"]
    CP --> C5["Audit / Billing / Quotas"]
```

## 4. Developer Console

Developer Console 的目标不是“管理一些 API”，而是管理 Capability 从来源到生产可用状态的整个生命周期。

### 4.1 首页与工作空间

#### Overview

- 当前环境：Development、Staging、Production。
- Capability 数量及其 Draft、Candidate、Validated、Published、Deprecated 状态。
- 最近失败的 Validation、Invocation、Verification。
- Schema drift、健康下降和被禁用实现。
- 待审核 Capability、待处理风险项和即将废弃版本。
- 快捷入口：导入 OpenAPI、导入 HAR、启动 Capture、创建 Capability。

#### Workspace 与 Environment

- Workspace、成员、角色和权限。
- Environment 隔离及不同 Provider 配置。
- 开发、测试、生产数据边界。
- 发布权限与审批人。
- Feature flags、配额和执行预算。

### 4.2 Platforms 与 Providers

Provider 是一个平台的完整执行边界，不只是 API base URL。

#### Provider 配置

- 名称、图标、描述、所有者和事故联系人。
- 官方域名、允许的网络目标与地区。
- 支持的账号类型、数据区域和环境。
- OAuth、API key、浏览器登录态等 Connection 类型。
- OAuth scopes、回调和撤销方式。
- Rate limit、费用和平台使用约束。
- Sandbox/Test Connection 与健康检查。
- Source 的所有权、授权依据和保留策略。
- 平台状态：Preparing、Ready、Degraded、Disabled。

#### Platform Readiness Checklist

```text
[ ] Provider 元信息和 Owner 完整
[ ] 网络目标已经限制
[ ] Auth、Scopes 和撤销路径明确
[ ] Development/Test Connection 可用
[ ] Source 完成脱敏与授权检查
[ ] 至少一个 Capability 通过验证
[ ] Write Capability 具备 Preview 与 Readback
[ ] 运行监控、Kill Switch 和事故责任人已配置
```

只有达到与目标环境相匹配的 readiness，Provider 才能在 Workflow Studio 中被标记为可用。

### 4.3 Source Center

统一管理 Capability 的来源与授权依据。

#### 支持的来源

- OpenAPI / JSON Schema / MCP schema。
- SDK 类型、官方文档或示例请求。
- 用户拥有或获权的源码、route、controller、type、test。
- 脱敏 HAR、受控浏览器网络观察。
- DOM / Computer Use 操作录制。
- 手工定义的本地 transform。

#### 每个 Source 需要保存

- Source 类型、Provider、所有者。
- 来源引用、内容 hash 和导入时间。
- 授权依据与允许的使用范围。
- 原始 artifact 的保留策略。
- 脱敏结果和 secret scan 报告。
- 使用该 Source 生成的 Candidate Capability。

### 4.4 Capture Session

用于未接入平台和 adhoc 场景。

- 明确显示正在捕获的域名、时间窗口和操作目的。
- 用户主动开始、暂停和结束捕获。
- 默认只捕获目标域名及相关请求。
- 自动过滤 cookie、authorization、CSRF、个人信息和遥测噪声。
- 将字段分类为：语义输入、稳定常量、会话字段、认证字段、敏感数据、未知字段。
- 展示脱敏后的 request/response diff。
- 从一次操作中提出一个或多个 Session Capability。
- 原始 artifact 可立即删除，不自动进入共享 Registry。

### 4.5 Capability Workbench

这是开发者后台的核心编辑页面。

#### Definition 编辑区

- `id`、语义名称、description、provider、resource、action。
- Input Schema、Output Schema、Error Schema。
- 示例输入、输出与错误。
- 标签、搜索关键词、适用场景。
- 风险类型、数据敏感度、可逆性。
- Auth 类型、required scopes、连接要求。
- 幂等语义、速率限制、成本与延迟预算。
- Verification strategy 和最低证据强度。

#### Implementation 编辑区

- Official API、Derived API、Observed API、Browser Routine、Local Transform。
- Endpoint 或执行 routine 的受控配置。
- 参数映射、响应映射、分页和错误归一化。
- Session 字段和 secret reference 的运行时解析方式。
- 网络域名 allowlist。
- 超时、重试、幂等键和降级规则。
- 实现优先级、支持地区、账号类型和环境。

#### Provenance 与 Confidence

- 来源类型、来源证据和生成方式。
- 哪些字段是声明的、推断的或人工修改的。
- 每个推断字段的 confidence。
- 最近验证结果和 reviewer。

### 4.6 Validation Lab

Capability 只有通过与风险等级匹配的验证，才能进入可执行范围。

#### 验证类型

| 验证 | 目的 |
| --- | --- |
| Schema lint | Schema 和元数据完整、合法 |
| Secret scan | 产物中不包含 credential 和敏感材料 |
| Static policy | 网络、代码和风险声明符合策略 |
| Contract test | Fixture 符合输入、输出、错误合同 |
| Safe replay | 在授权测试环境中验证请求稳定性 |
| Browser replay | 验证定位、等待、提取和页面变化 |
| Idempotency test | 防止重复写入和未知结果盲目重试 |
| Effect preview test | 写操作可生成准确、稳定的用户预览 |
| Readback test | 可以证明业务结果真实存在 |
| Failure test | 401、403、429、超时和 schema drift 行为明确 |

#### Validation Run 页面

- 选择实现版本、环境、测试账号和 fixture。
- 显示每个步骤、请求、输出、断言和脱敏日志。
- Before/after diff。
- Verification evidence。
- 失败分类与建议修复项。
- 保存为版本绑定的 Validation Report。

### 4.7 Review、Release 与 Registry

- Candidate diff：语义、Schema、Risk、Auth、Implementation、Verification。
- Reviewer checklist。
- 发布范围：Session、Private User、Workspace、Public Registry。
- 版本策略和兼容性判断。
- Canary 比例、allowlist 和环境晋升。
- 一键 rollback、deprecate 和 emergency revoke。
- 同一语义 Capability 的多实现优先级。
- Registry 搜索、标签、版本、健康度和所有者。

### 4.8 Executions 与 Health

- 调用量、成功率、延迟和成本。
- Verification 成功率，而不只看调用成功率。
- Unknown outcome、fallback、browser takeover 比例。
- 输入校验、授权、scope、429 和 provider error 分布。
- Schema drift 和 Browser selector drift。
- 按 Capability、Implementation、版本、环境和 Workflow 过滤。
- 单次 Trace：Workflow → Node → Approval → Invocation → Evidence → Receipt。

## 5. Workflow Studio

Workflow Studio 的产物不是自由文本 Prompt，而是一个可发布、可实例化、可验证的 `WorkflowTemplate`。

### 5.1 创建入口

- 从自然语言目标生成 Workflow 草案。
- 从空白 Canvas 创建。
- 从已有模板复制。
- 从一次成功 Task 提取模板。
- 从 Session Capability 继续编排。

### 5.2 Workflow Template 元信息

- 名称、描述、适用场景和示例目标。
- 输入 Schema、默认值和必须由用户提供的字段。
- 输出 Schema 和成功条件。
- 作者、所有者、版本和发布范围。
- 支持的 Host Surface 与 Runtime 模式。
- 权限、Provider 和连接前置条件。

### 5.3 Capability Palette

- 按语义搜索 Registry，而不是按 URL 搜索。
- 展示 Capability 的输入输出、风险、授权、来源和健康度。
- 显示当前环境是否存在可用 Implementation。
- 显示当前模板是否缺少必要 Connection。
- AI 根据当前目标和上下文推荐能力，但用户必须能看到选择依据。
- 不允许拖入未发布或当前范围不可用的能力。

### 5.4 Workflow Canvas

#### P0 节点类型

| 节点 | 用途 |
| --- | --- |
| Capability | 调用一个语义能力 |
| Local Transform | 排序、聚合、预算和格式转换 |
| Decision | 基于结构化条件选择分支 |
| Human Input | 请求用户补充或选择 |
| Approval | 展示 effect preview 并等待批准 |
| Verification | 执行 readback 和 success assertions |
| End | 输出最终结果和状态 |

#### 后续节点类型

- Parallel / Join。
- Bounded Loop。
- Retry / Fallback。
- Compensation。
- Sub-workflow。
- Delay / Scheduled trigger。
- Human handoff。

#### Canvas 交互

- 添加、删除、连接和重新排序节点。
- 自动布局和连接合法性提示。
- 高亮输入缺失、类型不匹配、循环和不可达节点。
- 展示风险、连接、审批和验证标识。
- 聚焦某节点时打开 Inspector。
- 从自然语言要求生成 patch，而不是重新生成整个 Workflow。
- 修改后创建新 Draft revision。

### 5.5 Node Inspector

- Capability 和允许的版本范围。
- 节点目的及用户可读说明。
- 输入值来源与 Schema。
- 输出引用和下游消费者。
- 可编辑字段及编辑权限。
- Timeout、retry、fallback 和 failure behavior。
- 是否允许自动运行。
- 审批、验证和补偿要求。
- UI projection hints。

### 5.6 Data Mapping 与 Expression

需要提供一个受限的数据绑定系统：

```text
task.input.destination
nodes.calendar.output.free_slots
nodes.places.output.items[*]
context.user.locale
```

- 可视化数据选择器。
- Schema-aware autocomplete。
- 类型转换和默认值。
- 数组 map/filter/sort 的受限表达式。
- 不允许任意 JavaScript。
- 每个输入都能追溯到用户输入、节点输出或系统上下文。
- 敏感字段不能绑定到不允许读取它们的 UI 组件或模型上下文。

### 5.7 Interface Composer

Workflow 定义“做什么”，UI Spec 定义“用户如何理解和干预”。

#### Component Palette

- Goal summary。
- Workflow stepper。
- Form / field group。
- Comparison cards。
- Timeline。
- Place list / map。
- Budget summary。
- Approval card。
- Connection request。
- Execution progress。
- Error / fallback / takeover panel。
- Receipt viewer。

#### Composer 功能

- 从 Workflow 自动生成首版 UI Spec。
- 选择 layout 和可信 Component。
- 将组件绑定到 Workflow input、output 和 state。
- 将交互绑定到 Workflow-scoped action，而不是 Capability endpoint。
- 配置 loading、empty、partial、error、approval 和 completed 状态。
- 预览桌面、窄屏和宿主 Surface。
- Accessibility 校验。
- 防止组件读取未授权数据。

### 5.8 Policy 与 Approval Designer

- 展示每个 effect node 的风险来源。
- 设置自动运行、预览后批准、强确认或禁止执行。
- 定义 effect preview 的字段和用户文案。
- 设置哪些编辑会让 approval 失效。
- 设置实现从 API 降级到 Browser 时是否重新批准。
- 定义 cost、数量、收件人、时间和账号变化阈值。
- 检查 Workflow 策略不能弱于平台和 Capability 策略。

### 5.9 Simulator 与 Debugger

- 使用 fixture 或 sandbox connection。
- 从任意节点开始测试。
- 单步执行或连续执行。
- 查看每个节点的输入、输出和数据映射。
- 模拟授权缺失、用户拒绝、429、超时和部分失败。
- 展示将要呈现的 UI revision。
- 测试 approval preview 和失效逻辑。
- 测试 readback assertions。
- 保存 Test Run 并与 Workflow version 绑定。

### 5.10 Version 与 Publish

- Draft revision 与 immutable published version 分离。
- Workflow JSON、UI Spec、Policy 和依赖 Capability lockfile 一起版本化。
- 显示版本 diff。
- 发布前检查：Schema、连接、风险、验证覆盖、UI 和测试结果。
- 发布范围：Private、Workspace、Catalog。
- Development → Staging → Production 晋升。
- Canary、rollback、deprecate。
- 已运行的 Task 固定在原版本，不被静默改变。

## 6. Morph Runtime / Shell

### 6.1 用户入口

- 自然语言目标。
- Workflow Template 入口。
- 必填参数表单。
- 最近任务和可恢复任务。
- 从宿主应用上下文启动。

### 6.2 Workflow 实例化

- 根据目标匹配或生成 Template。
- 固定 Workflow、Capability 和 UI Spec 版本。
- 检查 Connection、Grant 和策略。
- 自动运行允许的只读节点。
- 创建 Task-specific render model。

### 6.3 用户交互

- 看见每一步的目的、Provider、风险和状态。
- 修改允许编辑的参数、约束和候选项。
- 每次提交修改都创建新的 Workflow instance version。
- 修改只重跑受影响的下游节点。
- 需要时连接 Provider 或打开受控浏览器。
- 对准确的 effect preview 做批准或拒绝。
- 在不确定、登录、验证码和异常时接管。

### 6.4 执行与验证

- 展示节点级进度和等待原因。
- 显示 implementation fallback，并在风险变化时重新审批。
- 支持取消、有限重试和安全恢复。
- 写操作使用幂等键。
- 未知写入结果不自动重试。
- 按声明策略执行 readback。
- 将结果标为 Verified、Partially Verified、Unverified、Failed 或 Unknown。
- 展示脱敏 Receipt 和可理解的证据。

## 7. Frontend SDK 与运行时协议

### 7.1 SDK 的职责

- 创建、恢复和取消 Task。
- 订阅 Workflow、Node、Approval、Verification 事件。
- 渲染服务端验证过的 UI Spec。
- 保存本地表单 draft。
- 提交 Workflow patch。
- Dispatch 当前 render revision 暴露的 action。
- 启动 Connection、Approval 和 Browser handoff。
- 处理断线重连、事件去重和 stale revision。

### 7.2 SDK 不做什么

- 不直接持有 Provider credential。
- 不提供任意 `capability.call(id, input)`。
- 不自行选择 Implementation。
- 不在客户端判定 approval 是否有效。
- 不把 HTTP 200 标记为业务完成。
- 不执行模型生成的任意 JavaScript。

### 7.3 推荐包结构

| 包 | 用途 |
| --- | --- |
| `@morph/client` | Task API、Workflow patch、action dispatch、事件流 |
| `@morph/react` | React Provider、hooks、renderer bindings |
| `@morph/ui-schema` | UI Spec 类型和校验器 |
| `@morph/components` | 官方可信组件库 |
| `@morph/host-sdk` | 宿主 Surface、导航、主题和 modal |
| `@morph/capture-sdk` | Capture Session UI 和脱敏 artifact 提交 |
| `@morph/adapter-sdk` | 服务端 Adapter 开发和测试，不进入浏览器 bundle |

### 7.4 安全 Action 模型

```mermaid
sequenceDiagram
    participant UI as Generated Interaction
    participant SDK as Frontend SDK
    participant API as Runtime Gateway
    participant WF as Workflow Compiler
    participant OR as Orchestrator
    participant CR as Capability Runtime

    UI->>SDK: dispatch(actionId, payload, renderRevision)
    SDK->>API: authenticated workflow-scoped command
    API->>WF: validate action, payload, state and version
    WF-->>API: workflow patch or authorized command
    API->>OR: schedule eligible node
    OR->>CR: invoke after policy, grant and approval checks
    CR-->>SDK: progress, evidence and verified outcome
```

`actionId` 必须是短期、opaque、绑定 Task、Workflow version 和 render revision 的引用。它不能被解释为某个 Provider API 的名称或 URL。

## 8. Shared Platform Services

### 8.1 Registry 与 Search

- Capability Definition、Implementation、版本和 Publication。
- 语义搜索与 Schema 兼容搜索。
- Provenance、confidence、health 和 owner。
- 环境、用户和 Workspace 可见性过滤。

### 8.2 Planner 与 Compiler

- Goal、约束和成功条件提取。
- Registry 检索与 Capability 匹配。
- Workflow draft 和 UI draft 建议。
- 确定性 Schema、DAG、Policy、Binding 校验。
- Patch 和版本生成。

### 8.3 Policy 与 Approval Engine

- 平台、Workspace、Capability、Workflow 四层策略合并。
- 风险分类和自动执行资格。
- Approval request、preview hash、过期和失效。
- 费用、数量、收件人、账号和执行方式变化检查。

### 8.4 Credential Broker

- Provider Connection 生命周期。
- OAuth scopes 和短期 credential。
- 用户、Workspace 和环境隔离。
- Runtime 最后一跳注入。
- revoke、rotate、reconnect。
- secret 永不进入模型、UI Spec、Registry 或普通日志。

### 8.5 Orchestrator 与 Capability Runtime

- Durable Workflow execution。
- 调度、并发、checkpoint、cancel。
- 参数校验、Implementation selection。
- timeout、retry、idempotency、circuit breaker。
- API Adapter 和 Browser Worker 隔离。
- fallback、compensation 和 handoff。

### 8.6 Verification 与 Receipt

- Read after write、query by correlation、state diff、browser evidence。
- Success assertions。
- Evidence 脱敏和完整性保护。
- Receipt 绑定 Workflow、Approval、Implementation 和 Verification。

### 8.7 Event、Audit 与 Observability

- 可恢复事件流。
- Task、Workflow、Node、Invocation、Verification 全链路 trace。
- 不可篡改的审批和发布审计。
- 健康、成本、延迟、fallback、unknown outcome 指标。
- Capability/Implementation kill switch。

## 9. 核心数据对象

```mermaid
erDiagram
    WORKSPACE ||--o{ ENVIRONMENT : contains
    WORKSPACE ||--o{ MEMBER : has
    PROVIDER ||--o{ CONNECTION : supports
    USER ||--o{ CONNECTION : owns

    CAPABILITY_SOURCE ||--o{ CAPABILITY_DEFINITION : produces
    CAPABILITY_DEFINITION ||--o{ CAPABILITY_VERSION : versions
    CAPABILITY_VERSION ||--o{ CAPABILITY_IMPLEMENTATION : implements
    CAPABILITY_IMPLEMENTATION ||--o{ VALIDATION_RUN : validates
    CAPABILITY_VERSION ||--o{ PUBLICATION : publishes

    WORKFLOW_TEMPLATE ||--o{ WORKFLOW_VERSION : versions
    WORKFLOW_VERSION }o--o{ CAPABILITY_VERSION : depends_on
    WORKFLOW_VERSION ||--|| UI_SPEC : renders_with
    WORKFLOW_VERSION ||--o{ TEST_RUN : validates

    WORKFLOW_VERSION ||--o{ EXECUTION_CONTRACT : instantiates
    TASK ||--o{ TASK_WORKFLOW_VERSION : evolves
    TASK ||--|| EXECUTION_CONTRACT : runs_under
    TASK_WORKFLOW_VERSION ||--o{ NODE_RUN : contains
    TASK_WORKFLOW_VERSION ||--o{ APPROVAL_REQUEST : requests
    APPROVAL_REQUEST ||--o| APPROVAL_RECORD : decided_by
    NODE_RUN ||--o{ INVOCATION : attempts
    INVOCATION ||--o{ EVIDENCE : produces
    TASK ||--o{ RECEIPT : concludes_with
```

核心对象：

- `CapabilitySource`
- `CapabilityDefinition`
- `CapabilityVersion`
- `CapabilityImplementation`
- `ValidationRun`
- `Publication`
- `WorkflowTemplate`
- `WorkflowVersion`
- `UISpec`
- `TestRun`
- `Task`
- `ExecutionContract`
- `TaskWorkflowVersion`
- `NodeRun`
- `Connection` / `Grant`
- `ApprovalRequest` / `ApprovalRecord`
- `Invocation`
- `Evidence`
- `Receipt`
- `CaptureSession`

## 10. 生命周期与发布门禁

### 10.1 Capability 生命周期

```text
Draft
  -> Sanitized
  -> Candidate
  -> Validated
  -> Private Published
  -> Canary
  -> Registry Published
  -> Deprecated
  -> Revoked
```

最低发布门禁：

- Source 授权依据存在。
- Secret scan 通过。
- Definition 和 Implementation Schema 完整。
- Risk 和 Auth 经过策略校验。
- Contract test 通过。
- 写能力具备 effect preview 和 verification test。
- Observed / Recorded 写能力经过人工 Review。

### 10.2 Workflow 生命周期

```text
Draft
  -> Structurally Valid
  -> Test Passed
  -> Staging Published
  -> Production Published
  -> Deprecated
```

最低发布门禁：

- 所有 Capability dependency 在目标环境可用。
- Schema mapping 与 DAG 合法。
- 每个 effect node 都有 Approval 和 Verification。
- UI Spec 通过组件、数据权限和 accessibility 校验。
- 正常、拒绝、授权缺失和失败路径至少各有测试。
- Published artifact 锁定 Workflow、UI 和 Capability 依赖版本。

### 10.3 Task 生命周期

```text
Created
  -> Planning
  -> WaitingForInput
  -> ReadsRunning
  -> ReadyForReview
  -> WaitingForConnection
  -> WaitingForApproval
  -> Approved
  -> Executing
  -> Verifying
  -> Verified | PartiallyVerified | Failed | Unknown | Cancelled | NeedsHandoff
```

## 11. Adhoc 平台的闭环位置

Adhoc 平台不是绕开 Production Plane，而是从 Runtime 临时进入一个受限生产流程。

```mermaid
flowchart LR
    U["用户提出陌生平台任务"] --> M["Registry 无匹配能力"]
    M --> B["受控 Browser Session"]
    B --> O["观察一次授权操作"]
    O --> SC["Session Capability"]
    SC --> T["完成当前 Task"]
    T --> V["Browser/API Readback"]
    V --> P{"是否值得复用？"}
    P -- "否" --> X["任务结束后过期"]
    P -- "是" --> C["Private Candidate"]
    C --> L["Validation Lab"]
    L --> R["Private / Registry Published"]
```

关键规则：

- 用户当前登录态只在受控 Session 内使用。
- 抓到的是生产 Capability 的候选证据，不是稳定 API 的证明。
- Session Capability 默认只服务当前 Task。
- API 重放不稳定时使用 Browser Routine，不持续探测内部接口。
- 任何共享发布都必须重新经历脱敏、验证、Review 和治理。

## 12. 权限角色

| 角色 | 主要权限 |
| --- | --- |
| Workspace Admin | 成员、环境、Provider、策略和配额 |
| Capability Developer | 导入 Source、编辑 Definition/Implementation、运行测试 |
| Capability Reviewer | 审核风险、授权依据、验证结果和发布范围 |
| Workflow Author | 构造 Workflow、UI、测试和提交发布 |
| Workflow Publisher | 将通过门禁的版本晋升到生产 |
| Operator | 监控、禁用实现、回滚和处理事故 |
| End User | 提供目标、连接账号、编辑、批准、执行和查看 Receipt |

同一个人可以拥有多个角色，但 Capability 发布权限、Workflow 发布权限和最终用户 Effect Approval 必须是不同语义。

## 13. MVP 页面清单

### 13.1 Developer Console P0

1. **Overview**：状态和待办。
2. **Platform Detail**：Provider、环境、Auth、测试 Connection 和 readiness。
3. **Sources**：OpenAPI 和脱敏 HAR 导入。
4. **Capability Workbench**：Definition、Implementation、Risk、Auth、Verification。
5. **Validation Run**：Contract、safe replay、readback 结果。
6. **Registry**：Private Published Capability 列表和详情。
7. **Execution Detail**：一次调用到 Receipt 的 trace。

### 13.2 Workflow Studio P0

1. **Templates**：创建和选择模板。
2. **Canvas**：Capability、Transform、Human Input、Approval、Verification。
3. **Node Inspector**：输入输出绑定和执行配置。
4. **Interface**：固定组件的 UI Spec 预览与绑定。
5. **Test Run**：fixture/sandbox 模拟。
6. **Publish**：版本、依赖和门禁检查。

### 13.3 Runtime P0

1. Goal 输入。
2. Visible Workflow stepper。
3. 任务专用 Timeline、Comparison、Budget UI。
4. Connection request。
5. Workflow 参数编辑。
6. Calendar effect preview 与 Approval。
7. 执行进度。
8. Readback 和 Verified Receipt。

## 14. MVP 全链路演示

```mermaid
sequenceDiagram
    actor Dev as Capability Developer
    participant DC as Developer Console
    participant REG as Registry
    actor Author as Workflow Author
    participant WS as Workflow Studio
    actor User as End User
    participant UI as Morph Runtime
    participant ENG as Runtime Engine
    participant CAL as Calendar Provider

    Dev->>DC: 导入 Weather OpenAPI 与脱敏 HAR
    DC->>DC: 编译、脱敏、验证 Capability
    Dev->>DC: Review 并 Private Publish
    DC->>REG: 发布 Capability versions

    Author->>WS: 输入“周末旅行计划”目标
    WS->>REG: 搜索天气、地点、日历能力
    WS-->>Author: 生成 Workflow 与 UI 草案
    Author->>WS: 修改节点、绑定、审批和验证
    WS->>WS: Simulator 运行测试
    Author->>WS: 发布 Workflow version

    User->>UI: 输入 Seattle、预算和时间
    UI->>ENG: 创建 Task 和 Workflow instance
    ENG-->>UI: 运行只读节点并更新动态 UI
    User->>UI: 替换地点并连接日历
    ENG-->>UI: 展示 Calendar effect preview
    User->>UI: 批准指定 Workflow version
    ENG->>CAL: 创建测试事件
    CAL-->>ENG: 返回 event IDs
    ENG->>CAL: Readback events
    CAL-->>ENG: 返回真实事件
    ENG-->>UI: Verified Receipt
```

## 15. 优先级建议

### P0：证明完整闭环

- 一个 Workspace、两个环境。
- OpenAPI + 脱敏 HAR 两种 Source。
- Private Registry。
- Capability Workbench 和最小 Validation Lab。
- 受限节点类型的 Workflow Canvas。
- Schema-aware binding。
- 固定组件 UI Composer。
- Simulator。
- Workflow version/publish。
- Runtime SDK、事件流、编辑、审批、执行、readback、Receipt。

### P1：让系统可运营

- Capture Session UI。
- Source/Workflow/Capability diff。
- Canary、rollback、deprecate、revoke。
- Health、drift 和完整 Trace。
- Browser Routine fallback 与用户接管。
- 角色和发布审核。
- Workflow 从成功 Task 提取。

### P2：扩展为平台

- Derived Source 静态分析。
- 多用户协作和评论。
- Capability Marketplace。
- Sub-workflow、Loop、Schedule 和 Trigger。
- 多宿主 SDK。
- 成本优化和自动 Implementation routing。
- 基于运行证据的自动回归与晋升建议。

## 16. 暂时不要做

- 任意 React/JavaScript 生成与执行。
- 面向用户暴露通用 API 调试器。
- 无限自由的 BPMN 级 Canvas。
- 抓包后自动发布公共 Capability。
- 未经重新审批在 API 与 Browser 间静默切换写操作。
- 真实支付、预订、删除和不可逆写入。
- 只展示“接口调用成功”而没有 readback。
- MVP 阶段拆成大量微服务。

## 17. 最重要的产品边界

整个系统应坚持四个边界：

1. **Developer Console 决定什么能力可以被信任。**
2. **Workflow Studio 决定可信能力如何组成用户任务。**
3. **Runtime 只执行当前用户、当前 Workflow version 明确允许的动作。**
4. **Verifier 决定结果是否真正完成，模型和前端不能自行宣布成功。**

因此，Morph 的端到端对象关系可以压缩为：

```text
Source
  -> Capability Definition + Implementations
  -> Validation + Publication
  -> Workflow Template + UI Spec
  -> Task Workflow Version
  -> Approval-bound Invocation
  -> Evidence + Verified Receipt
  -> Health / Drift / Promotion Feedback
```
