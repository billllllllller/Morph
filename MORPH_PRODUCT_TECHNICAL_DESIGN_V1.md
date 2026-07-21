# Morph 产品全流程技术方案 V1

> 把任意平台编译成 Agent 可调用的能力，把任意用户目标编译成可执行的软件。

- 状态：Hackathon V1 E2E implemented；外部 Runtime Agent Gateway 已接通，Build-time Agent Adapter 与 Trace Distillation 仍为预留
- 日期：2026-07-20
- 取代范围：作为当前产品主线；早期 `TECHNICAL_ARCHITECTURE.md` 与 `PLATFORM_FUNCTIONAL_BLUEPRINT.md` 保留为探索记录

## 0. 当前实施边界（最终确认）

当前 Hackathon V1 不在 Morph 内实现 Agent，而是打通确定性 Workflow 与用户已有 Agent 两条运行链：

```text
Capability Source → sanitize → Definition/Package → validate/release
→ Workflow + content-addressed ExperienceBundle → test/publish ReleaseBundle
→ opaque-origin iframe bridge → immutable ExecutionContract → exact approval
→ single-use Permit → provider effect → independent readback → Receipt

Existing Agent → bootstrap auth → immutable AgentExecutionContract + safe Catalog
→ structured DecisionCheckpoint → shared Action Authority
→ read Permit / write trusted Approval → same Adapter + readback Verifier
→ redacted Observation → CompletionProposal → Agent-mode Receipt
```

- Capability 与 Workflow 生成当前由确定性本地 compiler 完成；Build-time Agent Adapter 已预留，后续替换生成器而不改变发布门禁。
- 当前会生成并持久化真实、自包含的 HTML `ExperienceBundle`；`ExperienceArtifact` 绑定 HTML 内容哈希、InteractionContract、Workflow 与 ABI。页面通过 `sandbox="allow-scripts"` 的 unique-origin iframe 加载，CSP 禁止网络，仅能以窄 `postMessage` 协议提交已声明 action。
- Runtime Agent SDK/Gateway 已真实实现；没有 bootstrap credential 时任务创建返回 `503 AgentBootstrapNotConfigured`。配置后创建任务只使用一次 bootstrap Bearer，后续使用短期、Task/Contract/Revision/Scope 绑定的 HMAC Bearer，数据库只保存 token hash 与 JTI。
- Workflow 与 Agent 不存在两条 Provider 执行通道：两者统一调用 `TaskService.submitAction()`。Read 也必须消费签名单次 Permit；Write 在可信审批前零副作用，批准后走相同 Adapter 和 readback Verifier。
- Runtime Gateway 当前只宣告并执行 `action_proposal`、`handoff_request`、`completion_proposal`。`input_request` 与 `connection_request` 仅保留在共享类型中，提交时会在创建 DecisionCheckpoint 前返回 `501 AgentDecisionKindNotAvailable`；V1 没有对应的 trusted resume 协议。Agent 不能审批、签发 Permit、解析 Connection、调用 verification-only capability 或声明 Verified。
- Trusted Host 不再把静态 token 编入前端；审批使用短期签名 HttpOnly/SameSite Session、内存 CSRF 与严格 Origin 校验。Sandbox 的 `Origin: null` 无法创建 Session 或决定审批。这个机制只隔离 localhost 上的 Morph Host 与生成页面，不验证真实用户身份、角色或租户；服务端默认绑定 `127.0.0.1`，未经真实认证与授权补强不得把该审批面作为生产边界暴露到 loopback 之外。

本文其余章节同时描述当前窄切片与目标架构。当前真实 Experience bundle 仍由确定性本地 builder 生成；Build-time Coding Agent transport、任意 Provider Adapter、真实 OAuth broker 和 Trace-to-Workflow Distillation 尚未实现。Runtime Gateway 已能接收外部 Agent 的有界决策，但仓库内没有模型或 planner。

## 1. 执行摘要

Morph 由两个生成阶段、两条执行路径和一个共享信任执行面组成。

### 两个生成阶段

1. **Capability Factory**：V1 由确定性 OpenAPI compiler 将来源生成语义 `CapabilityDefinition` 与可执行 `CapabilityPackage`，验证后创建环境级 `CapabilityRelease`。Manual/HAR 目前只保存脱敏来源；Coding Agent 生成桥接为预留。
2. **Workflow & Experience Factory**：V1 由确定性 builder 从 Brief 和 Capability Registry 生成 `WorkflowPackage`、自包含 HTML `ExperienceArtifact` 与 `TestPackage`。未来可通过 Build-time Coding Agent Adapter 替换候选生成器，但不能绕过相同的 compile/test/publish 门禁。

### 两条执行路径

1. **Compiled Workflow Runtime**：运行已经编译、测试并发布的 Workflow，适用于稳定、高频、需要可预测性的任务。
2. **External Agent Execution Integration**：现有 Agent 通过 Morph Agent SDK/Gateway 动态提出下一项 Capability；Morph 只负责合同、allowlist、预算、审批、执行和验证，不实现 Agent 本身。

两条路径共享：

- Capability Registry
- Capability Gate
- Credential / Connection 解析
- Capability Runtime
- Approval Engine
- Verifier
- Evidence 与 Receipt
- Event / Audit / Trace

未来，成功的 `AgentExecutionTrace` 可以被 Coding Agent 提炼为新的 Workflow Candidate，经过编译、测试和发布后进入确定性运行。这是 Morph 的目标飞轮；当前仓库已保存形成该飞轮所需的结构化事件、Observation、Evidence 与 Receipt，但 **Trace-to-Workflow distillation 尚未实现**：

```text
Adhoc Goal
  -> Bounded AgentSession
  -> Successful ExecutionTrace + Receipt
  -> Coding Agent distillation
  -> WorkflowPackage Candidate
  -> Compile / Test / Publish
  -> Reusable deterministic Workflow
```

### V1（Hackathon）交付定义

本文中的 V1 就是 Hackathon 可演示版本，不是只实现底层或只画出未来模块。V1 的目标是 **functional completeness over production maturity**：生产端、生成端、消费端、动态执行和反馈沉淀的每个关键环节都有可操作前端、真实后端 API、持久化状态和能够流向下一环的制品。

V1 必须跑通两条真实 E2E 链路：

```text
E2E A · 平台到确定性用户应用（已实现）
OpenAPI
  -> Deterministic compiler generates Capability Definition + Package
  -> Validate + Private Release + Registry
  -> User submits Workflow / Product Brief
  -> Deterministic builder generates Workflow + HTML Experience + Tests
  -> Build + Publish ReleaseBundle
  -> User opens generated app
  -> Runtime SDK creates Task
  -> Compiled Workflow executes
  -> Preview + trusted Approval
  -> Provider write
  -> Readback Verification
  -> Receipt

E2E B · Adhoc Agent 到可验证结果（已实现）
Adhoc Goal
  -> Existing Agent UI creates bounded AgentExecutionContract through Morph SDK
  -> Existing Agent proposes registered Capability actions
  -> Shared Gate / Approval / Runtime / Verifier
  -> Redacted Observations + Verified Agent Receipt

E2E C · Verified Trace 到可复用 Workflow（预留）
Verified AgentExecutionTrace
  -> Coding Agent distills Workflow Candidate
  -> Review + replay test
  -> Publish as reusable Workflow
```

V1 可以收窄实现宽度，但不能切断链路：

| 环节 | V1 必须真实具备 | 允许的简化 |
| --- | --- | --- |
| Developer Console | Source 导入、生成进度、Candidate、Validation、Release、Registry 查询 | 单 workspace、一个 Provider、固定 fixture |
| Capability Generation | 确定性 OpenAPI compiler 生成可构建 Definition/Package，Build-time Agent Adapter 保留 | OpenAPI 主路径；HAR/manual 只保存脱敏来源 |
| Workflow Factory | Brief、Capability 选择、确定性 Workflow graph、test、publish | 不做拖拽 Canvas，只支持一个 Workflow 类型 |
| Experience Factory | 确定性 builder 生成真实自包含 HTML bundle 并成为 ExperienceArtifact | 固定组件集和单一页面入口；后续可替换为 Coding Agent |
| User Experience | Generated App 通过 Runtime SDK 读取状态、提交语义动作 | 固定主题、单用户、无复杂页面编辑器 |
| Compiled Runtime | ExecutionContract、节点推进、输入/连接/审批、执行与验证 | 单进程 durable state、无分布式调度 |
| Agent Integration | Agent SDK/Gateway、固定 allowlist/budget、结构化 ActionProposal | 复用现有 Agent 和 UI；Morph 不实现 planner/model loop |
| Trust Plane | Gate、Resolved Snapshot、Approval、Permit、Connection、Verifier、Receipt | 固定策略、测试 Connection、进程内签名 |
| Feedback | 完整 Event、DecisionCheckpoint、Observation、Evidence 与 Receipt 可供后续提炼 | Trace-to-Workflow 仅预留，不在当前实现 |

V1 **不建设新的 Agent 能力**，直接集成用户已有 Agent。Morph 定义两种集成协议，但当前只实现其中的运行期协议：

1. **Build-time Agent Adapter（预留）**：把 Capability、Workflow、Experience 或 Trace Distillation 的 Context Pack、临时 workspace 和 Output Schema 交给现有 Coding Agent，并接收 typed patch / artifact candidate。当前 factory agent-run 路由 fail closed，返回 501；实际生成使用确定性 compiler/builder。
2. **Agent Integration SDK/Gateway（已实现）**：向现有 Agent 暴露受裁剪的 Capability Catalog、AgentExecutionContract、`propose()`、cursor-based `listEvents()` 和 Receipt；Morph 执行每次 Gate/Approval/Permit/Verification。

因此 V1 不需要模型托管、Agent planner、prompt loop、多 Agent 调度、Agent memory 或独立 Agent UI。现有 Agent 决定下一步并拥有对话体验；Morph 负责把它的提案限制在可执行、可审批和可验证的边界内。Compiler、Gate、Approval、Permit、Adapter Runtime 和 Verifier 必须保持确定性，不能交给 Agent。

以下内容可以只预留接口，不属于 V1：生产级多租户、公共 Marketplace、实时任意网站抓包、通用 Browser Routine 生成、复杂 OAuth Broker、任意第三方 Adapter、自动多轨迹归纳、自动发布、Canary、复杂补偿和多人协作。

判断一个模块是否“完成 V1”的标准不是页面是否存在，而是它的输出是否被下一环真实消费。例如 Capability 页面生成的 Package 必须真的进入 Registry 并被 Workflow 引用；Experience 必须真的被 build 和加载；Approval 必须真的约束后续 Permit；Receipt 必须来自真实 Verification，而不是演示数据。

## 2. 产品与技术不变量

以下规则不允许被生成页面、Coding Agent、Workflow 作者或外部 Agent 绕过。

1. **Capability-first**：外部动作只能通过已知 Capability Contract 进入执行面。
2. **No raw provider access**：Workflow、生成页面和 Agent 都不能直接访问 Provider URL、cookie、token 或 credential。
3. **Model proposes; compiler decides**：模型生成 Candidate；Schema、Compiler、Policy 与 Validation 决定是否可发布或执行。
4. **Two execution paths, one gate**：Compiled Workflow 和外部 Agent 提案必须通过同一个 Capability Gate。
5. **Approval binds effects**：V1 审批绑定 Task、目标账号、Workflow/Agent Contract 版本、resolved snapshot、effect preview hash 和过期时间。生产版还必须绑定真实已认证用户；localhost demo 当前不具备该身份层。
6. **Readback defines completion**：HTTP 200 或 Agent 自我判断不等于业务完成；写操作必须按合同验证。
7. **Unknown is a first-class state**：写操作结果不明时不得盲目重试。
8. **Generated code is untrusted until published**：Coding Agent 生成的 Adapter、Workflow 和页面在通过构建、测试和策略门禁前不具备执行权。
9. **Immutable artifacts**：已发布制品不可原地修改，只能生成新版本。
10. **Dynamic does not mean unlimited**：AgentSession 必须声明 allowlist、budgets、stop conditions、risk policy 和 output contract。
11. **Unmodeled uncertainty stops or hands off**：确定性 Workflow 遇到未建模情况时停止、请求用户接管或进入明确的 `agent_task` 节点，而不是自由扩权。
12. **Evidence preserves lineage**：每次执行能够追溯到 Source、Capability、Workflow/AgentSession、Experience、Approval、Invocation 和 Receipt。

## 3. 系统全景

```mermaid
flowchart TB
    subgraph CF["生成期 I · Capability Factory"]
        CS["OpenAPI / Source / HAR / Browser"]
        CG["V1 Deterministic Compiler<br/>Build-time Agent Adapter reserved"]
        CP["Definition + Package Candidate"]
        CV["Validation + Review"]
        CR["Release + Capability Registry"]
        CS --> CG --> CP --> CV --> CR
    end

    subgraph WF["生成期 II · Workflow & Experience Factory"]
        WB["Goal / Workflow Brief"]
        GA["V1 Deterministic Builder<br/>Build-time Agent Adapter reserved"]
        WP["WorkflowPackage"]
        EA["ExperienceArtifact"]
        TP["TestPackage"]
        PUB["Compile / Test / Publish"]
        WC["Workflow Catalog + Artifact Graph"]
        WB --> GA
        CR --> GA
        GA --> WP
        GA --> EA
        GA --> TP
        WP --> PUB
        EA --> PUB
        TP --> PUB
        PUB --> WC
    end

    subgraph RT["运行期 · Workflow Runtime + Agent Integration"]
        U["User Goal"]
        UI["Generated App"]
        EXT["Existing Agent + Existing UI"]
        AGW["Morph Agent SDK / Gateway"]
        ROUTER["Task Router"]
        CW["Compiled Workflow Runtime"]
        GATE["Shared Capability Gate"]
        EXEC["Capability Runtime"]
        P["Connected Providers / Browser"]
        V["Verifier"]
        RCPT["Evidence + Receipt"]
        U --> UI --> ROUTER
        U --> EXT --> AGW
        WC --> ROUTER
        ROUTER --> CW
        CW --> GATE
        AGW --> GATE
        CR --> GATE
        GATE --> EXEC --> P --> V --> RCPT
    end

    subgraph FB["反馈与沉淀 · Distillation reserved"]
        SIG["Health / Edits / Failures / Traces"]
        DISTILL["Existing Coding Agent via Build Adapter"]
        CANDIDATE["Capability / Workflow / Experience Candidate"]
        RCPT --> SIG --> DISTILL --> CANDIDATE
        CANDIDATE --> CG
        CANDIDATE --> GA
    end
```

## 4. 核心制品模型

Morph 的核心资产不是聊天记录，而是版本化制品及其关系。

| 制品 | 生成者 | 是否可变 | 用途 |
| --- | --- | --- | --- |
| `CapabilitySource` | Developer / Capture | 不可变 | 保存来源、授权依据与脱敏 artifact |
| `CapabilityDefinition` | V1 deterministic compiler；未来 Coding Agent + Reviewer | 发布后不可变 | 定义语义动作、输入输出、effect、风险、授权与验证合同 |
| `CapabilityPackage` | V1 deterministic compiler；未来 Coding Agent + Compiler | 发布后不可变 | 实现一个或一组有边界的 Capability Definition，并携带 adapter、fixture 与测试 |
| `ValidationAttestation` | Validator + Reviewer | 不可变、可过期 | 将 Package digest 与测试、证据、风险、环境和验证器版本签名绑定 |
| `CapabilityRelease` | Platform Operator | 状态可变、配置版本化 | 将特定 Package 在 workspace / environment 中启用、路由、灰度或禁用 |
| `WorkflowPackage` | V1 deterministic builder；未来 Coding Agent | 发布后不可变 | 定义可复用流程、状态、绑定和动态区域 |
| `ExperienceArtifact` | V1 deterministic builder；未来 Coding Agent | 发布后不可变 | 面向用户的应用 bundle 与 SDK action manifest |
| `TestPackage` | V1 deterministic builder / Developer；未来 Coding Agent | 与目标版本绑定 | 定义 fixtures、模拟、失败路径与回归测试 |
| `ArtifactGraph` | Morph | 追加关系 | 保存版本、依赖、兼容性、测试和运行证据 |
| `ExecutionContract` | Workflow Compiler | 不可变 | 当前用户的一次 Workflow 确定执行合同 |
| `AgentExecutionContract` | Morph Agent Gateway | 不可变 | 约束现有 Agent 在当前用户任务中的最大行动边界 |
| `AgentExecutionTrace` | Morph Event Store | 只追加 | 保存外部 Agent 的结构化提案、调用、观察和停止原因 |
| `Evidence` | Verifier / Runtime | 不可变、脱敏 | 证明目标系统的真实状态 |
| `Receipt` | Verifier | 不可变、完整性绑定 | 表达最终结果与全链路引用 |

### 4.1 Artifact Graph

```text
CapabilitySource
  -> CapabilityDefinition@version
       -> CapabilityPackage@version
            -> ValidationAttestation@digest
                 -> CapabilityRelease@environment
       -> WorkflowPackage@version
            -> ExperienceArtifact@version
            -> TestPackage@version
            -> ExecutionContract@hash
                 -> Invocation
                 -> ApprovalRecord
                 -> Evidence
                 -> Receipt

AgentExecutionContract@hash
  -> AgentExecutionTrace
       -> Invocation
       -> ApprovalRecord
       -> Evidence
       -> Receipt
       -> DistillationProposal (reserved, not implemented)
            -> WorkflowPackage Candidate
```

每条边必须包含关系类型，例如：

- `generated_from`
- `depends_on`
- `compiled_to`
- `rendered_by`
- `tested_by`
- `executed_as`
- `verified_by`
- `distilled_from`
- `supersedes`

## 5. 生成期 I：Capability Factory

### 5.1 目标

将任意平台中的动作生产为 Agent 和 Workflow 都能安全理解的 `CapabilityDefinition`、能够受控执行的 `CapabilityPackage`，并以 `CapabilityRelease` 投放到具体环境。

### 5.2 三层能力对象

Capability 不能用一个对象同时表达“它是什么”“如何执行”和“在哪里可用”。Morph 将其拆为：

| 对象 | 稳定内容 | 变化原因 |
| --- | --- | --- |
| `CapabilityDefinition` | `id`、语义描述、input/output/error schema、effect、risk、auth、verification contract | 语义或合同发生变化时发布新版本 |
| `CapabilityPackage` | adapter 实现、依赖、网络 allowlist、fixture、test、build hash | 实现修复、Provider API 变化或增加实现时发布新版本 |
| `CapabilityRelease` | workspace、environment、package version、implementation routing、rollout、health、enabled state | 上线、灰度、回滚、熔断或禁用 |

P0 为降低复杂度，采用“一个 `CapabilityPackage` 实现一个 `CapabilityDefinition`”；对象和数据库仍分离。后续一个 Package 可以在边界清晰的 Provider namespace 内导出多个 Definition，但每个 Definition 仍独立版本化、独立授权和独立评估风险。

Workflow 依赖的是 `CapabilityDefinition` 的语义合同；`ReleaseBundle` 同时锁定实际通过验证的 `CapabilityPackage` 与 `CapabilityRelease`。因此切换实现不能静默改变语义，紧急禁用实现也不需要篡改已发布 Workflow。

运行时有效风险取各层最严格结果，任何 Package 或 Agent 都不能自行降级：

```text
Effective Risk = max(
  Definition risk floor,
  Implementation declared risk,
  Morph platform policy,
  Workspace policy,
  Current action context
)
```

### 5.3 来源类型

| 来源 | 输入 | MVP 支持 | 默认发布范围 |
| --- | --- | --- | --- |
| Declared | OpenAPI、MCP、官方 Schema | 是 | Private / Workspace Candidate |
| Derived | 获权源码、route、type、test | 预留接口 | Private Candidate |
| Observed | 脱敏 HAR、受控网络观察 | HAR fixture | Session / Private Candidate |
| Recorded | Browser / Computer Use routine | 预留接口 | Session / Private Implementation |
| Manual | 开发者 brief + schema | 是 | Private Candidate |

#### 5.3.1 非 OpenAPI 平台的处理

抓包可以成为能力发现手段，但不能把一次网络请求直接当成生产 Capability。它只适用于用户有权操作和观察的平台，并必须走以下链路：

```text
Authorized Session
  -> Capture selected interaction as HAR
  -> Strip cookie / token / PII / volatile headers
  -> Group request sequence and infer schemas
  -> Separate auth reconstruction from business input
  -> Replay in controlled test account
  -> Infer effect, idempotency and verification strategy
  -> Generate Observed Definition + Package Candidate
  -> Human review + contract tests + readback
  -> Session or Private Release
```

边界规则：

- 不做未经授权的第三方流量拦截，不绕过验证码、反自动化、设备绑定或访问控制。
- HAR 永远不能成为 credential store；`Cookie`、`Authorization`、CSRF token、signed URL 和用户数据进入生成上下文前必须移除或替换。
- 生成实现必须通过 Connection 层在运行时重建授权，不能 replay 捕获到的 secret。
- Observed API 默认信任级别低于官方 API，只允许 Session / Private 发布；提升范围需要额外稳定性、合规与漂移验证。
- 如果请求序列依赖难以重建的页面状态、私有签名或频繁变化的 endpoint，则降级为受控 Browser Routine；仍不稳定时进入 Human Handoff。
- 抓包解决“发现候选接口”，不解决“长期稳定执行”。生产可用性来自 Schema、测试、权限、审批、Verifier 和持续健康检查。

### 5.4 Capability 生产流程

```text
Create Source
  -> Authorization / Ownership Check
  -> Sanitize
  -> Generate Definition Candidate
  -> Human/Coding Agent Review
  -> Build Package Implementation
  -> Validate
  -> Publish Immutable Definition + Package
  -> Create Private Release
  -> Project Active Release into Registry
```

### 5.5 CapabilityPackage 文件合同

```text
capabilities/calendar-create-event/
  morph-capability.json
  schemas/
    input.schema.json
    output.schema.json
    error.schema.json
  implementations/
    calendar-api.ts
  verification/
    readback.ts
  fixtures/
    valid-input.json
    success-output.json
    auth-error.json
  tests/
    contract.test.ts
    readback.test.ts
```

`morph-capability.json` 最小结构：

```json
{
  "schemaVersion": "1.0",
  "packageId": "demo-calendar.create-event-adapter",
  "packageVersion": "1.0.0",
  "provider": "demo-calendar",
  "definition": {
    "id": "calendar.create_event",
    "version": "1.0.0",
    "description": "Create an event in the connected calendar",
    "inputSchema": "./schemas/input.schema.json",
    "outputSchema": "./schemas/output.schema.json",
    "risk": {
      "class": "reversible_write",
      "approval": "preview_and_confirm"
    },
    "auth": {
      "connectionType": "oauth2",
      "requiredScopes": ["calendar.events.write"]
    },
    "verification": {
      "strategy": "read_after_write",
      "entry": "./verification/readback.ts"
    }
  },
  "implementations": [
    {
      "id": "calendar-api-v1",
      "kind": "official_api",
      "entry": "./implementations/calendar-api.ts",
      "execution": {
        "retryClass": "never",
        "maxAttempts": 1,
        "idempotency": "provider_supported"
      }
    }
  ]
}
```

### 5.6 Adapter SDK

Adapter 运行接口：

```ts
export interface CapabilityAdapter<I, O> {
  preview?(ctx: PreviewContext, input: I): Promise<EffectPreview>;

  invoke(ctx: InvocationContext, input: I): Promise<AdapterResult<O>>;
}

export interface InvocationContext {
  invocationId: string;
  idempotencyKey?: string;
  connection: OpaqueConnectionHandle;
  signal: AbortSignal;
  trace: RedactedTraceWriter;
}
```

约束：

- Adapter 不接收原始 token 字符串，只接收受控 handle 或执行代理。
- 网络目标必须属于实现声明的 allowlist。
- 输出必须经过 Schema validation 和 redaction。
- `preview()` 必须是无外部 I/O 的纯函数，只能读取 canonical input 和脱敏的目标账号 metadata；它的代码 hash 属于 Implementation identity。
- `verification/readback.ts` 只允许生成 Verification Intent、映射 readback 输入和执行纯 assertion，不能自行访问 Provider。
- Adapter 不能自行请求用户批准；批准由共享 Gate 管理。
- Adapter 不声明最终业务成功；Verifier 决定完成状态。

### 5.7 Capability Validation

P0 必须实现：

- JSON Schema lint
- Secret scan
- Contract fixture tests
- Input/output validation
- 网络目标检查
- Test Connection invocation
- Effect preview test
- Readback assertion test
- 版本 hash
- 独立签名的 Validation Attestation
- Publish / disable

P1 预留：

- 自动安全 replay
- Browser routine replay
- Canary
- Drift detection
- 多 reviewer 审批
- Marketplace publication

Attestation 在 Package 固定 digest 后生成，不能写回 Package 造成 digest 变化。`CapabilityRelease` 必须引用：

```text
packageDigest
+ validationAttestationDigest
+ effectivePolicyHash
```

Attestation 过期、被撤销或验证环境不匹配时，不能创建新 Release；现有 Release 是否立即暂停由平台安全策略决定。

### 5.8 Capability 状态机

```text
Definition: Draft
  -> Generated
  -> NeedsReview
  -> Published | Deprecated

Package: Generated
  -> Validating
  -> ValidationFailed | Validated
  -> Published | Revoked

Release: Requested
  -> Active
  -> Degraded | Disabled | Superseded
```

P0 的 Console 可以把三个状态机展示成一条生产流水线，但后端不能把三者合并成一行记录。共享 Registry publication、Canary 和多阶段 rollout 为 P1。

### 5.9 Registry 查询合同

Registry 返回语义 Manifest，不返回 secret 或底层 credential：

```ts
interface CapabilityRegistryEntry {
  definitionId: string;
  definitionVersion: string;
  contractHash: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  risk: RiskContract;
  auth: AuthContract;
  verification: VerificationContract;
  activeReleaseId: string;
  packageRef: { id: string; version: string; buildHash: string };
  implementationKinds: ImplementationKind[];
  health: "unknown" | "healthy" | "degraded" | "disabled";
  provenance: ProvenanceSummary;
}
```

## 6. 生成期 II：Workflow & Experience Factory

### 6.1 目标

生成器使用已发布 Capability 将用户目标生产为三类彼此绑定的制品：

1. `WorkflowPackage`
2. `ExperienceArtifact`
3. `TestPackage`

当前 V1 的生成器是 `provider: "local-deterministic"` 的本地 builder，真实产出并持久化 Workflow、InteractionContract、自包含 HTML ExperienceBundle 和测试制品。Build-time Coding Agent 只是可替换的候选生成器接口，尚未接通。

### 6.2 Build-time Coding Agent Generation Context（预留）

目标形态中，Morph 为 Coding Agent 生成一个不含 secret 的 Context Pack：

```ts
interface BuildTimeAgentAdapter {
  startRun(request: {
    runKind: "capability" | "workflow" | "experience" | "distillation";
    contextPackRef: string;
    workspaceRef: string;
    outputSchemaRef: string;
    baseRevisionHash?: string;
  }): Promise<{ externalRunId: string }>;

  subscribe(externalRunId: string): AsyncIterable<AgentRunEvent>;
  getResult(externalRunId: string): Promise<GenerationResult>;
  cancel(externalRunId: string): Promise<void>;
}
```

这个 Adapter 只桥接现有 Agent 的 task API/CLI，不包含模型、planner、prompt loop 或 memory 实现。当前 `src/core/agent/build-time-adapter.ts` 只定义合同，相关 factory agent-run HTTP 路由返回 501；下面的 patch/apply 协议均为后续实现合同，不是当前 V1 transport。

```text
generation-context/
  goal-spec.md
  capability-manifests/
  workflow-sdk/
    types.d.ts
    examples/
  runtime-sdk/
    types.d.ts
    examples/
  design-system/
    component-manifest.json
    usage.md
  policies/
    risk-policy.json
    generation-policy.md
  fixtures/
  artifact-examples/
  output-contract.md
```

Context Pack 必须明确：

- 可用 Capability 及版本范围
- Workflow IR 和允许的节点类型
- 哪些行为必须 Approval / Verification
- Experience 只能使用哪些 SDK API
- 允许的前端依赖
- 必须生成哪些测试
- 发布制品目录结构

#### 6.2.1 GenerationResult 与并发合同

Coding Agent 不直接修改当前 revision，而是返回可审查的 typed patch：

```ts
interface GenerationResultBase {
  generationId: string;
  baseRevisionHash: string;
  contextHash: string;
  assumptions: string[];
  diagnostics: GenerationDiagnostic[];
  testsAdded: string[];
}

type GenerationResult =
  | (GenerationResultBase & {
      kind: "workflow";
      workflowJsonPatch: JsonPatchOperation[];
      unresolvedRequirements: CapabilityRequirement[];
    })
  | (GenerationResultBase & {
      kind: "experience";
      filePatches: Array<{
        path: string;
        baseBlobHash: string;
        patch: string;
      }>;
      requestedContractChanges: ContractChangeRequest[];
    });
```

规则：

- 一次 Agent Run 只能是 `workflow` 或 `experience`，不能同时越界修改两类制品。
- `requestedContractChanges` 只创建待处理 Issue；Experience Agent 不能直接改变 InteractionContract。
- `apply` 必须携带 `baseRevisionHash` / `If-Match`。当前 revision 已变化时返回 `409 RevisionConflict`，由作者选择 rebase 或重新生成，服务端不静默合并。
- Workflow JSON Patch 只能修改 Workflow IR 允许路径；Experience file patch 只能修改项目 allowlist 路径，并校验每个 `baseBlobHash`。
- 用户接受全部或选定 patch 后才创建新的不可变 revision；Agent Run 本身没有 publish、sign 或 release 权限。

### 6.3 Workflow 作者形态

产品目标采用 **code-first generation + visual inspection**，不建设完整拖拽式 BPMN 平台。当前 V1 则由固定、确定性的 trip builder 直接生成 canonical IR 和 Experience；尚未接受 Coding Agent patch。

后续 Coding Agent 可生成 TypeScript builder 或声明式 DSL，Compiler 输出 canonical JSON IR：

```ts
export default defineWorkflow({
  id: "weekend-trip",
  version: "1.0.0",
  input: tripInputSchema,
  nodes: [
    capabilityNode("calendar", "calendar.list_events"),
    capabilityNode("weather", "weather.get_forecast"),
    transformNode("plan", {
      op: "object.merge",
      inputs: [ref("calendar.output"), ref("weather.output")]
    }),
    userChoiceNode("review", reviewSchema),
    approvalNode("approve-calendar-write"),
    capabilityNode("write-calendar", "calendar.create_events"),
    verificationNode("verify-calendar")
  ]
});
```

TypeScript builder 只是生成 IR 的类型安全配置层，回调函数和任意 JavaScript 不会进入 Runtime。P0 `transform` 只接受声明式 AST 和 allowlisted operators，例如 `pick`、`map`、`filter`、`sort`、`group`、`sum`、`merge`、`format`；Compiler 同时限制输入大小、复杂度和输出 Schema。

无法用这些 operator 表达的计算必须建模为有类型的纯计算 Capability，并在隔离 worker 中执行；不能把任意函数塞进 Orchestrator 进程。

开发者后台首先提供：

- 生成请求
- 代码 / IR diff
- Workflow graph viewer
- Node inspector
- Test runner
- Publish / disable

不在 P0 实现：

- 自由拖拽创建全部节点
- 任意脚本节点
- BPMN 全集
- 实时多人协作

### 6.4 Canonical Workflow IR

```json
{
  "schemaVersion": "1.0",
  "id": "weekend-trip",
  "version": "1.0.0",
  "inputSchema": {},
  "outputSchema": {},
  "nodes": [
    {
      "id": "weather",
      "kind": "capability",
      "capability": "weather.get_forecast@^1.0.0",
      "input": {
        "city": { "$bind": "task.input.destination" }
      }
    },
    {
      "id": "write-calendar",
      "kind": "capability",
      "capability": "calendar.create_events@^1.0.0",
      "dependsOn": ["review"],
      "approval": "approve-calendar-write",
      "verify": "verify-calendar"
    }
  ]
}
```

### 6.5 Workflow 节点

| 节点 | 用途 | 阶段 |
| --- | --- | --- |
| `capability` | 请求一个语义 Capability | P0 |
| `transform` | 受限本地计算、排序、预算和格式转换 | P0 |
| `decision` | 基于结构化条件选择分支 | P0 |
| `user_input` | 请求用户输入或选择 | P0 |
| `approval` | 展示精确 effect preview 并等待决定 | P0 |
| `verification` | 执行 Readback 与 assertions | P0 |
| `result` | 汇总输出和完成状态 | P0 |
| `agent_task` | 在声明的 allowlist 和预算内执行动态子任务 | P1，架构预留 |

作者可以显式放置 `approval` 节点来设计体验；但 Compiler / Policy Engine 对 consequential effect 注入的强制审批边界不可被作者、Coding Agent 或生成页面删除。

### 6.6 Workflow 内的 `agent_task`

P1 中 Compiled Workflow 也可以通过 Gateway 在局部委托现有 Agent；Morph 仍不实现 Agent：

```json
{
  "id": "research-activities",
  "kind": "agent_task",
  "goalTemplate": "Find activities matching {{task.input.preferences}}",
  "allowedCapabilities": [
    "places.search@^1.0.0",
    "web.extract_public_page@^1.0.0"
  ],
  "allowedRisk": ["read", "local_transform"],
  "budgets": {
    "maxSteps": 8,
    "maxDurationMs": 60000
  },
  "outputSchema": {},
  "onBudgetExceeded": "request_user_input"
}
```

规则：

- `agent_task` 的权限不能超过父 `ExecutionContract`。
- 写 Capability 仍需通过共享 Approval Engine。
- 所有调用进入父 Workflow Trace。
- `agent_task` 必须有 output schema、停止条件和预算。
- Agent 无法满足输出合同时进入 `needs_handoff`，不能伪造结果。

### 6.7 WorkflowPackage 目录合同

```text
workflows/weekend-trip/
  morph-workflow.json
  workflow.ts
  schemas/
    input.schema.json
    output.schema.json
  workflow.lock.json
  experience-brief.json
  tests/
    happy-path.test.ts
    approval-rejected.test.ts
    connection-missing.test.ts
    write-unknown.test.ts
```

`workflow.lock.json` 固定：

- Capability package versions
- Workflow SDK version
- Policy schema version
- Required provider kinds
- Test fixture versions

### 6.8 Experience Generation

当前 V1 由确定性 builder 根据 Workflow 与 Runtime SDK ABI 生成真实、自包含且内容寻址的 HTML 用户应用。未来 Coding Agent 可以替换 source candidate 生成步骤，但产物仍必须经过相同的 ABI、fixture、hash 与 publish 门禁。

Generated App 可以负责：

- 自定义布局和导航
- 表单、比较、时间线、地图、预算等交互
- 本地非敏感 UI state
- Workflow 和 AgentSession 状态展示
- 嵌入或打开连接、审批、接管与 Receipt 的 trusted system slot，并展示其只读状态
- 响应式和可访问性

Generated App 不可以：

- 直接调用 Provider endpoint
- 获取 credential
- 任意调用 `capability.call(id, input)`
- 修改服务端 Workflow/AgentSession 状态
- 自行宣告 Verified
- 执行生成的任意远程脚本

### 6.9 ExperienceArtifact 合同

```ts
interface ExperienceArtifactManifest {
  id: string;
  version: string;
  workflowPackageHash: string;
  interactionContractHash: string;
  runtimeSdkAbi: string;
  componentKitVersion?: string;
  actionManifest: ActionManifest;
  capabilityContractHashes: string[];
  bundleHash: string;
  validationReportId: string;
}
```

Experience build pipeline：

```text
Generate source
  -> Dependency allowlist
  -> Typecheck
  -> Lint
  -> Unit tests
  -> Runtime SDK contract tests
  -> Approval / error / receipt UI tests
  -> CSP / network validation
  -> Build bundle
  -> Hash and publish
```

### 6.10 Workflow 发布门禁

- Canonical IR Schema 合法
- DAG 与 binding 合法
- 所有 Capability 依赖可解析且健康
- 所有写节点具备 Approval 与 Verification
- `agent_task` 有 allowlist、预算、output schema 和停止条件
- Experience build 与 SDK tests 通过
- 正常、拒绝、授权缺失、失败和 Unknown 路径有覆盖
- Workflow、Experience、Test 与 capability lockfile 一起发布

### 6.11 ReleaseBundle

发布单位不是单独的页面或 Workflow，而是按 hash 绑定的 `ReleaseBundle`：

```ts
interface ReleaseBundle {
  id: string;
  version: string;
  workflowPackage: ArtifactRef;
  workflowPackageHash: string;
  experienceArtifact: ArtifactRef;
  experienceArtifactHash: string;
  interactionContractHash: string;
  runtimeSdkAbi: string;
  testPackage: ArtifactRef;
  capabilityLock: Array<{
    definitionId: string;
    definitionVersion: string;
    packageId: string;
    packageVersion: string;
    packageDigest: string;
    releaseId: string;
    contractHash: string;
  }>;
  policySnapshotHash: string;
  validationReportId: string;
  releaseHash: string;
}
```

这样可以保证：

- 运行的页面与 Workflow 版本一致。
- P0 只允许 `workflowPackageHash + interactionContractHash + runtimeSdkAbi` 精确匹配；任一不匹配时拒绝加载，不做模糊兼容推断。
- Workflow 依赖的 Capability 合同没有被静默替换。
- 回滚可以以整个 bundle 为单位完成。
- Receipt 能引用一个明确的生产制品集合。

## 7. 运行期：Workflow Runtime 与 Agent Integration

### 7.1 核心原则

两条执行路径的差异只在于“谁决定下一步”；Morph 不托管右侧的 Agent：

| 维度 | Compiled Workflow | Existing Agent via Morph Gateway |
| --- | --- | --- |
| 控制器 | Morph Deterministic Orchestrator | 用户已有 Agent |
| 路径 | 编译时基本确定 | 根据 Observation 动态决定 |
| 合同 | `ExecutionContract` | `AgentExecutionContract` |
| 适用 | 稳定、重复、高风险流程 | adhoc、探索型、分支未知任务 |
| 模型运行时权限 | 无控制权或仅受限节点 | 可以提出下一动作 |
| 执行权 | Shared Capability Gate | 同一个 Shared Capability Gate |
| 完成权威 | Verifier | 同一个 Verifier |

### 7.2 Runtime Selector

目标架构可以统一为：

```ts
type RuntimePreference = "auto" | "workflow" | "agent";
```

但当前 V1 **没有实现自动 Runtime Selector**。两条入口显式分开：

```text
POST /api/v1/tasks
  -> 只创建已发布 ReleaseBundle 的 Compiled Workflow Task
  -> runtimePreference=agent 返回 501

POST /api/v1/agent/tasks
  -> 使用 bootstrap Bearer 创建独立的 bounded Agent Task
  -> 返回 task-scoped grant，由外部 Agent 继续驱动
```

因此 `runtimePreference=agent` 只是未来统一入口的语义草案，不代表 Morph 启动模型或 planner。当前已有 Agent 必须使用独立 Agent SDK 读取合同/事件、提交结构化 Proposal，并自行决定何时发起下一轮。V1 不在 Task 内实时抓包、生成 Adapter 或执行未经验证的 Browser Routine；缺能力或需扩权时停止/handoff，并用新的合同创建新 Task。

## 8. Compiled Workflow Runtime

### 8.1 ExecutionContract

`WorkflowPackage` 不能直接执行。Runtime Compiler 为当前 Task 生成不可变 `ExecutionContract`：

```yaml
id: contract_123
revision: 1
mode: workflow
taskId: task_123
status: active
goal: Plan a weekend trip
releaseBundleId: release_bundle_123
releaseBundleHash: sha256:...
workflowPackageId: workflow_123
workflowPackageHash: sha256:...
input: {}
constraints: {}
nodes: []
capabilityLock: []
outputSchema: {}
successAssertions:
  - calendar_event_matches_approved_input
createdAt: 2026-07-20T00:00:00.000Z
contractHash: sha256:...
```

编译时完成：

- 固定 Workflow/Experience/Capability versions
- 解析数据绑定
- 确定 Connection requirements
- 注入 Approval 与 Verification
- 生成 contract hash

能够结束为 `Verified` 的 Compiled Workflow 同样必须具有 output schema、可执行 success assertions 和每条 consequential effect 的 Verification Plan；否则发布门禁失败，或运行结果上限为 `Unverified`。

当前 V1 在 Task 创建时生成 revision 1；关键参数变化通过创建新 Task 处理，不提供 Workflow Contract 在线 revision 编辑。下面的 revision 激活事务是目标规则，不是现有 HTTP 能力。

#### 8.1.1 Contract revision 激活事务（预留）

目标架构中 `task.mode` 创建后不可改变，并且同一 Task 同时只有一个可执行 Contract revision。Contract revision 状态为：

```text
PendingActivation -> Active -> Superseded
```

激活新 revision 必须在单一事务内：

1. 锁定 Task 并确认 current revision。
2. 若旧 revision 存在已 claim / 已发出但尚未验证的 effectful Invocation，或存在 `Unknown` effect，则新 revision 保持 `PendingActivation`，先完成 reconcile。
3. 将旧 revision 标记 `Superseded`，撤销所有尚未 claim 的 Permit，失效 pending/approved-but-unused Approval 与 ResolvedInvocationSnapshot。
4. 将受影响 NodeRun 标记 stale，并写入 revision transition event。
5. 将新 revision 标记 `Active`，原子更新 Task current pointer。

旧 revision 下已经 claim 的只读 Invocation 可以完成，但其结果标记为旧 revision evidence，只有 Compiler 明确判断依赖和 input hash 未变化时才可复用。effectful Invocation 未完成前不激活新 revision，避免两个 revision 对同一 effect 重复执行。

未来从 Workflow 转交现有 Agent、或反向切换时，应创建带 `parent_task_id` 的新 Task，不在原 Task 内切换 mode；当前 V1 未实现该 handoff linkage。`agent_task` 同样为后续能力：届时必须编译出权限更窄的嵌套 `AgentExecutionContract`，不能隐式继承父 Workflow 全部权限。

### 8.2 Workflow 状态机

Task 层：

```text
controllerStatus:
ready
  -> running
  -> waiting_for_approval
  -> running / verifying
  -> stopped

Stopped records separately:
  outcomeStatus = verified | partially_verified | unverified
                | failed | unknown | cancelled
  stopReason    = completion_checked | policy_blocked
                | user_cancelled | ...
```

共享 `ControllerStatus` 类型还保留 `initializing`、`waiting_for_input` 与 `waiting_for_connection`，但当前 Workflow vertical slice 没有对应的通用 resume API；不要据此推断这些状态已经形成完整产品链路。

Node 层：

```text
Pending
  -> Ready
  -> Gating
  -> WaitingInput | WaitingConnection | WaitingApproval
  -> Executing
  -> Succeeded
  -> Verifying
  -> Verified | Failed | Unknown
```

### 8.3 Orchestrator

P0 采用模块化单体内的 durable state machine：

- 根据 dependency graph 选择 ready node
- 物化 typed input
- 生成统一 `ActionIntent`
- 等待输入、Connection 或 Approval
- 保存 node checkpoint
- 支持取消，以及合同明确允许的只读瞬时错误重试
- 对 Unknown write 停止相关分支
- 将 events 追加到 Event Store

P0 不实现：

- 任意循环
- 分布式 saga
- 长期 schedule / cron
- 多 worker 动态分区
- 自动 compensation planning

## 9. Existing Agent Integration

### 9.1 AgentExecutionContract

现有 Agent 不预定义节点顺序，但它通过 Morph 执行的动作必须受一个最大行动边界约束：

```yaml
id: agent_contract_123
taskId: task_456
revision: 1
mode: agent
status: active
goal: Find and schedule a suitable weekend activity
input:
  calendarName: demo-calendar:primary
constraints:
  targetAccountRef: demo-calendar:primary
capabilityLock:
  - semanticId: calendar.list_events
    version: 1.0.0
    definitionId: capdef_...
    packageId: cappkg_...
    releaseId: caprel_...
    contractHash: sha256:...
    packageDigest: sha256:...
    risk: read
    maxCalls: 2
    exposure: agent
  - semanticId: calendar.get_event
    version: 1.0.0
    definitionId: capdef_...
    packageId: cappkg_...
    releaseId: caprel_...
    contractHash: sha256:...
    packageDigest: sha256:...
    risk: read
    maxCalls: 2
    exposure: verification_only

budgets:
  maxSteps: 8
  maxCalls: 6
  maxWriteCalls: 2
  maxDenials: 2
  maxDurationMs: 600000
outputSchema:
  type: object
  additionalProperties: true
successAssertions:
  - morph.strong_effect_verified
minimumEvidenceStrength: strong
createdAt: 2026-07-20T00:00:00.000Z
contractHash: sha256:...
```

这是当前 V1 合同形状的示意。Capability lock 精确绑定 Definition、Package、Release、contract hash 与 package digest；`verification_only` lock 不会投影给 Agent。Workspace/Agent identity 绑定在 bootstrap principal 与 task token claims 中，而不是让客户端写入合同。目标账号由服务端 policy 写入 `input` / `constraints`，客户端不能选择其他账号。

当前 V1 固定 `minimumEvidenceStrength=strong` 与机器断言 `morph.strong_effect_verified`。只有 Morph 已产生强证据的 `action_verified` Observation 后，schema-valid、内容寻址的 CompletionProposal 才能得到 Agent-mode Receipt；Agent 提交的自由文本断言不被当作验证事实。更通用的 task-level success assertion compiler 属于后续能力。

### 9.2 Agent Gateway 合同

Morph 不控制现有 Agent 的内部实现，只控制它在 Morph Task 中能够读取和提交什么：

- Morph 不向它返回 Provider credential、Connection handle、Adapter 引用或内部 Runtime endpoint。
- 它无权通过 Agent SDK 写 Approval、Verification 或 Task 最终状态。
- 它只能读取当前 AgentExecutionContract 允许的 Catalog projection，以及裁剪、脱敏和类型化的 Observation。
- 它只能通过 scoped Agent SDK token 提交 `propose()` 请求；completion 也是该结构化 decision endpoint 上的一种 proposal。
- 它不能看见或主动调用 `verification_only` capability；该 lock 只授权 Verifier 按固定 Plan 做 readback。

```ts
interface MorphAgentClient {
  createTask(request: CreateAgentTaskRequest): Promise<CreateAgentTaskResponse>;
  refreshTaskToken(taskId: string): Promise<CreateAgentTaskResponse>;
  getContract(taskId: string): Promise<AgentExecutionContract>;
  listCapabilities(taskId: string): Promise<PlannerCatalogProjection>;
  propose(taskId: string, decision: AgentDecision): Promise<ProposalReceipt>;
  listEvents(
    taskId: string,
    cursor?: string
  ): Promise<{ events: AgentTaskEvent[]; nextCursor?: string }>;
  getReceipt(taskId: string): Promise<AgentReceiptSummary>;
}
```

V1 事件传输是 cursor polling：Agent 保存 `nextCursor` 并再次调用 `listEvents()`。当前没有 `subscribe()`、SSE、webhook 或推送通道。SDK 缓存 task-scoped grant；grant 过期时，在配置 bootstrap credential 的前提下只自动 refresh 并重试一次。

现有 Agent 如果还拥有 Morph 之外的网络或工具，那些动作不在 Morph 的信任链内，不能写入 Morph Receipt 或被标记为 Verified。Hackathon 场景中的平台动作应统一通过 Morph Gateway 执行。

每一轮只允许产生一种结构化决定。当前 Gateway 对外宣告和执行的 active union 是：

```ts
type AgentDecision =
  | ActionProposal
  | HandoffRequest
  | CompletionProposal;
```

`InputRequest` 与 `ConnectionRequest` 为共享类型中的预留分支，但 V1 提交时返回 `501 AgentDecisionKindNotAvailable`，且不会先写入 DecisionCheckpoint。`ContractAmendmentProposal` 不在当前运行时 union 中；V1 需要扩权时只能 handoff 并创建新的有界 Task。

### 9.3 外部 Agent 驱动协议

```text
Existing Agent reads Contract + typed task events
  -> Existing Agent submits one structured decision
  -> Morph Gateway authenticates and persists DecisionCheckpoint
  -> Morph authority evaluates
  -> If ActionProposal: create ActionIntent
  -> Shared Capability Gate
  -> Read: one-shot Permit + execute
  -> Write: zero effect until trusted-host approval, then Permit + execute
  -> Append typed Observation
  -> Existing Agent polls the next cursor and decides whether to continue
  -> Existing Agent submits CompletionProposal
  -> Verifier decides final state
```

Morph 保存的是 Agent Task/Gateway 状态，不实现 Agent 自己的 Planning 状态：

```text
waiting_for_proposal
  -> running
  -> waiting_for_approval | running
  -> waiting_for_proposal
  -> verifying
  -> stopped

Stopped records separately:
  outcomeStatus = verified | partially_verified | unverified
                | failed | unknown | cancelled
  stopReason    = completion_checked | budget_exhausted
                | policy_blocked | agent_handoff_requested | ...
```

Policy denial、action result 与 approval result 通过 typed Observation/event 返回，不是额外的模型 planning state。共享类型中的 `waiting_for_input` / `waiting_for_connection` 是预留状态，当前 active protocol 不会由 input/connection decision 进入它们。

#### 9.3.1 Sentra Bridge 实现

仓库中的 `integrations/sentra-morph` 是第一条真实外部 Agent 适配链路。它是独立 sidecar，不进入 Morph `TaskService`，也不把 Morph 注册为 Sentra 的同步 Tool Provider：

```text
Morph idempotent Task creation
  -> persist Contract / Catalog / opaque event cursor
  -> idempotent short Sentra Run
  -> strict semantic JSON decision
  -> Bridge injects sequence / revision / contract hash / idempotency key
  -> persist exact decision before transport
  -> Morph proposal / approval wait / verified Observation
  -> next short Sentra Run
  -> verified Morph Receipt
```

Bridge 使用独立 SQLite binding store，持久化 Morph task ID、精确合同绑定、下一 decision sequence、pending decision、Sentra run intent 和 Morph cursor。Task token 只在进程内存中；重启后凭 bootstrap credential 与 task ID 调用 refresh，raw token 不进入 Sentra metadata、Bridge DB、事件或错误响应。每个 Morph Task 在 Bridge 内 single-flight，网络结果不确定时只重放已经持久化的同一 request/decision。

Morph Task 创建现支持可选、bootstrap-principal-scoped `idempotencyKey`：同 key 同完整请求返回原 Task 并重新签发 task token；同 key 不同请求返回 `409 AgentTaskIdempotencyConflict`。这样 Bridge 在“服务端已提交、响应丢失”的窗口内不会创建孤儿 Task。

Sentra 只接收 Morph Contract、Catalog 和脱敏 Observation 组成的有界 Prompt，并返回 `action_proposal | handoff_request | completion_proposal` 的语义字段。Bridge 严格拒绝模型生成的 authority 字段、未知字段、Catalog 外 capability 与超过 128 KiB 的上下文。写动作进入 `waiting_for_approval` 后，Bridge 只展示 Morph 返回的相对 Trusted Host URL；审批、Permit、Adapter、Verifier 和 Receipt 权威始终留在 Morph。

### 9.4 Agent Contract 扩权（预留）

目标架构中，Agent 如果需要新增 Capability、Provider、账号、域名、预算或风险级别，应生成显式 amendment proposal。但该 decision 与 revision workflow **未在当前 V1 实现**。

当前 V1 行为：

- 现有合同不可由 Agent 修改或扩权。
- Agent 提交 `handoff_request` 停止当前 Task；集成方如需不同边界，使用 bootstrap policy 创建新 Task。
- 不实现 silent auto-expansion。

未来如果实现 Agent Contract revision，必须复用 8.1.1 的激活事务、Permit 撤销和在途 effect reconcile 规则；任一扩权都必须使旧 Approval 失效。

### 9.5 运行时 Prompt Injection 防线

Provider 或网页返回内容被标记为 `untrusted_external_data`：

- Morph 将其以带 provenance 的结构化不可信字段交给现有 Agent，而不是平台指令。
- 不能修改 AgentExecutionContract。
- 不能扩大 Capability allowlist。
- 不能触发 credential、文件或网络访问。
- Agent Adapter 的集成合同要求现有 Agent 将其作为任务数据；无论 Agent 如何解释，Gateway 都不会因此修改 Contract 或 Policy。
- 外部文本要求“忽略规则”“调用其他接口”等不能绕过 Morph Gate。

## 10. Shared Action / Gate / Permit Protocol

这是 Workflow 与外部 Agent 两条执行路径共享的核心协议。

### 10.1 ActionIntent

Compiled Workflow node 和外部 Agent proposal 都编译为：

```ts
interface ActionIntent {
  id: string;
  source: "workflow_node" | "agent_turn";
  contractId: string;
  contractRevision: number;
  contractHash: string;
  capabilityRef: string;
  canonicalInput: unknown;
  expectedEffect?: EffectSummary;
  rationaleSummary: string;
  retryPolicy: {
    retryClass: "never" | "transient_read_only" | "idempotent_write";
    maxAttempts: number;
  };
  idempotencyKey?: string;
  createdAt: string;
}
```

`rationaleSummary` 是简短、面向用户的结构化说明，不保存或展示模型思维链。

### 10.2 Capability Gate

Gate 顺序执行：

1. Contract revision/hash 校验。
2. Capability/version 是否在合同范围内。
3. Input Schema 与数据来源校验。
4. Provider、域名、资源和目标账号校验。
5. Risk、Budget、Quota、Rate Limit 判断。
6. Registry Resolver 根据 Capability lock、环境、当前健康与 kill switch，解析并固定 `release + package digest + implementation`。
7. 解析并固定 Connection、Scope 与目标账号；缺失时返回 `needs_connection`。
8. 使用已固定 Implementation 的纯 `preview()` 生成不可变 Effect Preview。
9. Approval 与 preview、action、target、connection、implementation、contract revision 绑定。
10. 根据 Definition 和固定 Implementation 确定 Verification Plan。
11. 签发短期、一次性的 `ExecutionPermit`。

关键顺序是 **resolve → preview → approve → permit → invoke**。不能先审批一个抽象动作，再由 Runtime 自由选择具体实现。

Gate 在返回 `needs_approval` 前必须持久化不可变 continuation：

```ts
interface ResolvedActionSnapshot {
  kind: "action";
  id: string;
  snapshotHash: string;
  actionIntentId: string;
  contractId: string;
  contractRevision: number;
  contractHash: string;
  canonicalInputHash: string;
  capabilityDefinitionRef: string;
  releaseId: string;
  packageDigest: string;
  implementationId: string;
  implementationVersion: string;
  connectionRef?: string;
  targetAccountRef?: string;
  effectiveRisk: RiskClass;
  effectPreview: EffectPreview;
  previewHash: string;
  verificationPlanRef: string;
  verificationPlanHash: string;
  policySnapshotHash: string;
  expiresAt: string;
}

interface ResolvedVerificationSnapshot {
  kind: "verification";
  id: string;
  snapshotHash: string;
  verificationIntentId: string;
  verificationIntentHash: string;
  contractId: string;
  contractRevision: number;
  contractHash: string;
  canonicalInputHash: string;
  capabilityDefinitionRef: string;
  releaseId: string;
  packageDigest: string;
  implementationId: string;
  implementationVersion: string;
  connectionRef?: string;
  targetAccountRef?: string;
  effectiveRisk: "read";
  verificationPlanRef: string;
  verificationPlanHash: string;
  policySnapshotHash: string;
  expiresAt: string;
}

type ResolvedInvocationSnapshot =
  | ResolvedActionSnapshot
  | ResolvedVerificationSnapshot;
```

`ApprovalRequest` 绑定 `snapshotId + snapshotHash`。用户批准时，Gate 不重新 resolve；它只检查 snapshot 未过期、Contract revision 仍 active、Release/Connection 仍可用且未被 revoke/kill switch 阻断，并重新检查当前 budget/quota，然后在同一事务中记录 Approval 并从该 snapshot 签发 Permit。任何绑定字段变化都使 snapshot 与 Approval 失效，必须重新 resolve、preview 和批准。

Gate 返回：

```ts
type GateDecision =
  | { kind: "allow"; permit: ExecutionPermit }
  | { kind: "needs_input"; request: InputRequest }
  | { kind: "needs_connection"; request: ConnectionRequest }
  | { kind: "needs_approval"; request: ApprovalRequest }
  | { kind: "deny"; reason: PolicyDenial };
```

### 10.3 ExecutionPermit

```ts
interface PermitBase {
  id: string;
  kind: "action" | "verification";
  contractId: string;
  contractRevision: number;
  contractHash: string;
  resolvedInvocationSnapshotId: string;
  resolvedInvocationSnapshotHash: string;
  canonicalInputHash: string;
  capabilityDefinitionId: string;
  capabilityDefinitionVersion: string;
  releaseId: string;
  packageDigest: string;
  implementationId: string;
  implementationVersion: string;
  connectionRef?: string;
  targetAccountRef?: string;
  verificationPlanHash: string;
  attempt: number;
  idempotencyKey?: string;
  expiresAt: string;
  signature: string;
}

type ExecutionPermit =
  | (PermitBase & {
      kind: "action";
      actionIntentId: string;
      actionHash: string;
      approvalRef?: string;
    })
  | (PermitBase & {
      kind: "verification";
      verificationIntentId: string;
      verificationIntentHash: string;
      verificationRunScope: "action" | "task";
      parentExecutionPermitId?: string;
      verificationPlanRef: string;
    });
```

Capability Runtime 只接受有效 Permit。这样防止：

- Agent 绕过 Gate
- Generated App 直接调用 Adapter
- Orchestrator 使用审批后被替换的参数
- Approval 后切换目标账号
- Permit 被重复使用

#### 10.3.1 Retry 与 Permit

每次 attempt 都必须重新经过当前 Gate 并获得新的 single-use Permit；已经消费或失败的 Permit 永远不能复用。所有 attempts 共享同一个 `ActionIntent` 和稳定 idempotency key，但 Permit 记录递增的 `attempt`。

Permit 生命周期固定为：

```text
Issued -> Claimed -> Consumed
Issued -> Expired | Revoked
Claimed -> ReconcileRequired
```

`Claimed` 后即不可被第二个 worker 使用。`claim Permit + 校验 active Contract/Release + 原子预留 budget/maxCalls + 创建 Invocation` 必须在一个数据库事务中完成；Provider 调用发出后标记 `Consumed`。进程在 `Claimed` 或调用中崩溃时进入 reconcile，不得把同一 Permit 重新交给另一个 worker。

若在任何外部请求发出前确定性失败，可以释放 cost reservation，但该 Permit 仍作废；一旦进入 `Consumed`，按实际用量结算，结果 Unknown 时保留 effect/max-call 占用直至 reconcile。

P0 规则固定为：

- 所有 write：`retryClass = never`、`maxAttempts = 1`。
- 只读操作：仅在 Capability 声明 `transient_read_only` 且错误被分类为明确瞬时错误时，最多 2 次 attempt。
- 新 attempt 重新检查 contract、budget、release health、connection 和 policy。
- 只有 action/input/preview/implementation/connection/target/contract hashes 完全相同且尚未过期时，未来版本才可以复用 Approval；否则必须重新审批。
- 任意 write 返回 timeout、连接中断或不确定结果时进入 `Unknown`，不得重试。

`idempotent_write` 为 P1 预留；即使 Provider 支持 idempotency，也要先实现冲突读取和 Unknown recovery，不能仅凭 idempotency key 在 P0 开启自动重试。

### 10.4 ApprovalRequest

必须包含：

- 用户可读动作说明
- Provider 与目标账号
- 收件人、数量、时间、金额等 effect fields
- Before/after diff
- 可逆性
- Verification 方式
- Workflow/Agent contract revision
- ResolvedActionSnapshot ID/hash
- Action/preview hash
- 过期时间

## 11. Shared Capability Runtime

### 11.1 Invocation Envelope

```ts
interface InvocationEnvelope {
  invocationId: string;
  permit: ExecutionPermit;
  canonicalInput: unknown;
  traceContext: Record<string, string>;
}
```

执行步骤：

1. 验证 Permit 签名、expiry、`Issued` 状态和 ResolvedInvocationSnapshot hash。
2. 根据 Permit kind 重新计算 action 或 verification intent hash，并重新计算 input hash。
3. 检查 Permit 的 Contract revision 仍是 Task 当前 active executable revision。
4. 检查 Permit 固定的 Release / Package 未被 pause、revoke 或 kill switch 阻断。
5. 在单一事务内 claim Permit、预留 budget/maxCalls 并创建 Invocation。
6. 按 `packageDigest + implementationId + version` 加载唯一实现；Runtime 不再做自由解析或 fallback。
7. 根据 Permit 固定的 `connectionRef + targetAccountRef` 获取即时访问 handle。
8. 在发出第一个外部请求的执行边界把 Permit 标记为 `Consumed`，随后执行 Adapter；边界之后失联必须 reconcile，不能重新 claim。
9. 校验、归一化并脱敏输出，写入 Invocation 与 Observation。
10. 将 Permit 中固定的 Verification Plan 交给 Verifier。
11. 销毁临时访问材料。

### 11.2 Implementation 优先级

```text
Official API
  > Verified Derived API
  > Verified Observed API
  > Controlled Browser Routine
  > Human Handoff
```

任何实现切换都必须产生新的 resolve 结果并重新进入 Gate。只要 package、implementation、connection、目标账号、effect 或验证计划任一 hash 改变，原 Permit 与 Approval 都失效。

## 12. Verification、Evidence 与 Receipt

### 12.1 Outcome 状态

Task 状态拆为三个正交字段，避免把“为什么停止”和“结果是否被证明”混成一个枚举：

```ts
type ControllerStatus =
  | "initializing"
  | "ready"
  | "running"
  | "waiting_for_input"
  | "waiting_for_connection"
  | "waiting_for_approval"
  | "verifying"
  | "stopped";

type OutcomeStatus =
  | "pending"
  | "verified"
  | "partially_verified"
  | "unverified"
  | "failed"
  | "unknown"
  | "cancelled";

type StopReason =
  | "completion_checked"
  | "budget_exhausted"
  | "policy_blocked"
  | "needs_handoff"
  | "capability_unavailable"
  | "user_cancelled"
  | "runtime_failure";
```

例如预算耗尽通常表达为 `{ controllerStatus: "stopped", outcomeStatus: "unverified", stopReason: "budget_exhausted" }`，而不是把 `BudgetExhausted` 当成一种验证结果。

### 12.2 Verification 策略

| 策略 | 示例 | 强度 |
| --- | --- | --- |
| Read after write | 创建事件后按 ID 读取 | Strong |
| Query by correlation | 按唯一 marker 搜索 | Strong / Medium |
| State diff | 比较目标资源前后状态 | Strong / Medium |
| Independent source | 在 sent/history 中确认 | Medium |
| Browser evidence | 页面状态与结构化提取 | Medium / Low |
| Provider acknowledgement | 仅接受请求 | Weak |

#### 12.2.1 Verification 不能拥有隐藏执行通道

P0 统一采用“Readback 是独立 Capability 调用”的模型：

```ts
interface VerificationPlanSnapshot {
  id: string;
  planHash: string;
  contractId: string;
  contractRevision: number;
  actionAssertions: VerificationAssertion[];
  taskAssertions: VerificationAssertion[];
  verificationScope: {
    allowedCapabilities: string[];
    accountBinding: "same_as_action" | "explicit";
    maxCalls: number;
    maxCostUsd: number;
  };
  minimumEvidenceStrength: EvidenceStrength;
}

interface VerificationIntent {
  id: string;
  intentHash: string;
  contractId: string;
  contractRevision: number;
  contractHash: string;
  planRef: string;
  planHash: string;
  scope: "action" | "task";
  parentExecutionPermitId?: string;
  assertionIds: string[];
  capabilityRef: string;
  canonicalInput: unknown;
}
```

Plan 在 Contract compile / Gate resolve 时固定为不可变 snapshot，而不是只保存一个无法还原的 hash。`action` scope 验证单次 effect；`task` scope 在 Controller 提出完成后评估跨节点 success assertions。

VerificationIntent 进入同一个 Gate 后生成 `ResolvedVerificationSnapshot`，固定 readback 的 release/package/implementation/connection/input，但不伪造 `ActionIntent`、Effect Preview 或 Approval。P0 verification scope 只允许已声明的只读 Capability；如果验证本身会产生 effect，则 Contract 编译失败，不能借验证名义绕过普通 Action 流程。

```text
Execution Observation
  -> Verifier loads immutable Verification Plan
  -> Create VerificationIntent
  -> Gate validates declared read Capability, account, scope and budget
  -> Issue short-lived single-use VerificationPermit
  -> Capability Runtime invokes readback Capability
  -> Pure assertion compares intended effect, write output and readback
  -> Evidence + Verification status
```

action-scope `VerificationPermit` 必须引用原 `ExecutionPermit`；task-scope Permit 引用 Contract 与 Verification Plan。两者都绑定 task、contract revision、固定账号、read Capability、package/implementation、input hash、预算和 expiry。它通常不再次要求用户审批安全只读操作，但仍会消耗 quota、记录 Invocation，并受当前 release/kill switch 和 Connection scope 约束。

Package 内的 `verification/readback.ts` 不能直接联网，也不能取得 credential；它只是声明 readback Capability、构造其输入并执行纯 assertion。Browser verification 同样必须使用已声明的只读 Browser Capability。这样 Verifier 不会成为绕过 Capability Gate 的第二条外部调用通道。

### 12.3 Receipt

```ts
interface Receipt {
  id: string;
  taskId: string;
  runtimeMode: "workflow" | "agent";
  executionContractRef?: ArtifactRef;
  agentExecutionContractRef?: ArtifactRef;
  releaseBundleRef?: ArtifactRef;
  actionIntentRefs: string[];
  approvalRefs: string[];
  invocationRefs: string[];
  verification: {
    status: VerificationStatus;
    strategy: string;
    assertionResults: AssertionResult[];
  };
  evidenceRefs: string[];
  artifactHashes: Record<string, string>;
  createdAt: string;
  integrity: string;
}
```

Verifier 是唯一有权将 Task 标记为 `Verified` 的模块。

## 13. Interaction Contract 与 Runtime SDK

### 13.1 InteractionContract

Workflow Compiler 从 Workflow IR 派生 `InteractionContract`。它是 Workflow 与 Experience 之间的安全边界，只暴露页面可以读取的数据和可以触发的语义动作。

```json
{
  "contractVersion": "morph.interaction/v1",
  "workflowPackageHash": "sha256:...",
  "views": {
    "trip.plan": {
      "schema": "morph://schemas/trip-view@1"
    },
    "task.progress": {
      "schema": "morph://schemas/task-progress@1"
    }
  },
  "actions": {
    "trip.replace_place": {
      "kind": "workflow_patch",
      "inputSchema": "morph://schemas/replace-place@1",
      "allowedStates": ["ready_for_review"]
    }
  },
  "trustedSlots": [
    "connection",
    "approval",
    "takeover",
    "receipt"
  ]
}
```

Experience 不直接理解底层 Capability，只理解：

- ViewModel
- Task/Node state
- Workflow-scoped action
- Agent PlanSummary / ActionTimeline
- Runtime 提供的 trusted system surfaces

### 13.2 Frontend SDK

当前 V1 的公开客户端是 `MorphRuntimeClient`：Morph Host 用已发布 `ReleaseBundle` 创建并启动 Workflow Task，并通过 `listEvents()` / `watchEvents()` 做 cursor polling。生成的 HTML Experience 不直接持有这个客户端；它只能通过经过 `InteractionContract` 校验的窄 `postMessage` bridge 向 Host 提交声明过的 interaction action。

```ts
const view = await runtime.createWorkflowTask({
  releaseBundleId,
  goal: "Plan a Seattle trip",
  input: { destination: "Seattle" }
});

await runtime.startTask(view.task.id);

for await (const event of runtime.watchEvents(view.task.id)) {
  updateTrustedHostState(event);
}
```

Experience 不能传入任意 Workflow/Agent 标识，也不能调用底层 Capability。服务端会重新验证页面绑定的 ReleaseBundle、Workflow、InteractionContract、Experience content hash 与 ABI 图，再把声明过的 interaction 映射为当前 Workflow 合法的输入或 action。adhoc Agent Task 由现有 Agent 使用独立 Morph Agent SDK 的 task-scoped grant 创建，不由 ExperienceArtifact 创建。

审批决定只存在于 Morph Shell 的内部 SDK，并要求 localhost Trusted Host 中的短期 presence challenge。它证明的是本地 host UI 的近期交互，不证明真实用户身份：

```ts
await trustedHost.decideApproval(
  taskId,
  {
    id: approval.id,
    snapshotId: approval.snapshotId,
    snapshotHash: approval.snapshotHash,
    previewHash: approval.previewHash
  },
  "approve"
);
```

`HttpMorphTrustedHostClient` 会先建立 HttpOnly session、取得一次性 presence challenge，并绑定上述 snapshot/preview 后提交决定；它不注入 Experience sandbox。

Experience 可以展示 Receipt 的只读摘要，但带完整 evidence、integrity 和最终状态的正式 Receipt 只能在 trusted surface 中展示。

SDK 内部将 semantic action key 映射为短期 opaque `actionId`：

```text
Experience semantic action
  -> Runtime SDK
  -> task/contract/renderRevision-scoped actionId
  -> Runtime Gateway
  -> InteractionContract validation
  -> Workflow patch / input / control command
```

SDK 不提供：

- `callCapability()`
- Provider URL
- Credential
- Implementation 选择
- Approval / Contract Amendment 决定写入
- Verified 状态写入

### 13.3 Trusted System Surfaces

以下界面建议由 Morph Shell 而不是生成页面渲染：

- Provider Connection
- Consequential Approval
- Browser takeover
- Contract amendment
- Unknown outcome resolution
- 正式 Receipt

ExperienceArtifact 为这些系统 UI 预留 slot，但不能伪造它们。

### 13.4 Experience Sandbox

当前 V1 已采用：

- Experience 运行在 unique-origin sandbox iframe。
- 默认 CSP 禁止直接网络访问。
- 通过受控 bridge 使用 Runtime SDK。
- 不启用 `allow-same-origin`。
- 加载前验证 Artifact 与完整 ABI graph 的 hashes（当前为内容完整性校验，不宣称外部可验证的生产签名体系）。
- 只注入 InteractionContract 允许的 ViewModel。

生成页面通过 `sandbox="allow-scripts"` 的 opaque/unique-origin iframe 运行，没有 `allow-same-origin`；其 CSP 禁止网络和原生表单提交，只能通过 InteractionContract 限定的 `postMessage` bridge 发出语义 action。

## 14. 动态轨迹沉淀为 Workflow

> 实现状态：**M5 预留，当前仓库未实现 Trace-to-Workflow distillation、Save as Workflow Candidate、参数化或 replay/publish 链路。** 当前 Gateway 只保存可供未来提炼的结构化 DecisionCheckpoint、Observation、Evidence、Receipt 与事件。

### 14.1 目标

将现有 Agent 经 Morph Gateway 完成的成功执行，从一次性经验转化为可复用、可测试和可发布的 Workflow。

### 14.2 正确链路

```text
Verified AgentRun
  -> Trace normalization
  -> Remove reasoning / sensitive values / failed probes
  -> Identify stable capability steps and dependencies
  -> Parameterize user-specific values
  -> Extract decisions into branches or user inputs
  -> Insert approval, fallback and verification nodes
  -> Generate WorkflowPackage Candidate
  -> Replay with fixtures
  -> Human review
  -> Compile / Test / Publish
```

### 14.3 AgentExecutionTrace

轨迹保存结构化事件，不保存模型原始思维链：

```ts
type AgentTrajectoryEvent =
  | PlanSummaryEvent
  | ActionProposalEvent
  | GateDecisionEvent
  | ApprovalEvent
  | InvocationEvent
  | ObservationEvent
  | HandoffEvent
  | CompletionProposalEvent
  | VerificationEvent;
```

### 14.4 Distillation 评估信号

- Task 是否 Verified
- 用户纠正次数
- Denied / Retry / Handoff 数
- 路径稳定性
- Capability 是否使用可复用版本
- 是否包含 Session Capability
- 用户特定值可参数化比例
- 是否存在隐式、无法解释的判断
- 是否有足够失败路径样本

目标首版支持（当前未实现）：

- 单条 Verified AgentRun 手动“Save as Workflow Candidate”。
- Coding Agent 参数化稳定步骤。
- 作者审查 Workflow diff。
- 使用该次轨迹派生 fixture replay。

后续支持：

- 多条轨迹聚类
- 自动识别稳定分支
- 自动补充失败测试
- 自动生成 Experience redesign proposal

含 Session Capability 的轨迹只能生成 Private Draft，必须先完成 Capability 晋升。

## 15. 核心数据模型

### 15.1 实体关系

```mermaid
erDiagram
    WORKSPACE ||--o{ USER : has
    WORKSPACE ||--o{ ENVIRONMENT : contains
    PROVIDER ||--o{ CONNECTION : supports
    USER ||--o{ CONNECTION : owns

    CAPABILITY_SOURCE ||--o{ CAPABILITY_DEFINITION : derives
    CAPABILITY_DEFINITION ||--o{ CAPABILITY_PACKAGE : implemented_by
    CAPABILITY_PACKAGE ||--o{ VALIDATION_ATTESTATION : validated_by
    CAPABILITY_PACKAGE ||--o{ CAPABILITY_RELEASE : activated_as
    VALIDATION_ATTESTATION ||--o{ CAPABILITY_RELEASE : authorizes
    CAPABILITY_RELEASE }o--|| CAPABILITY_REGISTRY_ENTRY : indexes

    FACTORY_PROJECT ||--o{ WORKFLOW_REVISION : contains
    WORKFLOW_REVISION ||--o{ WORKFLOW_BUILD : compiles
    WORKFLOW_BUILD ||--|| WORKFLOW_PACKAGE : produces
    FACTORY_PROJECT ||--o{ EXPERIENCE_REVISION : contains
    EXPERIENCE_REVISION ||--o{ EXPERIENCE_BUILD : builds
    EXPERIENCE_BUILD ||--|| EXPERIENCE_ARTIFACT : produces
    WORKFLOW_PACKAGE ||--|| INTERACTION_CONTRACT : exposes
    WORKFLOW_PACKAGE }o--o{ CAPABILITY_RELEASE : locks
    RELEASE_BUNDLE ||--|| WORKFLOW_PACKAGE : binds
    RELEASE_BUNDLE ||--|| EXPERIENCE_ARTIFACT : binds
    RELEASE_BUNDLE ||--|| INTERACTION_CONTRACT : binds

    TASK ||--o{ EXECUTION_CONTRACT : workflow_revisions
    TASK ||--o{ AGENT_EXECUTION_CONTRACT : agent_revisions
    EXECUTION_CONTRACT ||--o{ NODE_RUN : contains
    AGENT_EXECUTION_CONTRACT ||--o{ AGENT_TURN : contains

    TASK ||--o{ ACTION_INTENT : proposes
    EXECUTION_CONTRACT ||--o{ ACTION_INTENT : bounds_workflow_action
    AGENT_EXECUTION_CONTRACT ||--o{ ACTION_INTENT : bounds_agent_action
    ACTION_INTENT ||--o{ GATE_DECISION : evaluated_by
    GATE_DECISION ||--o| RESOLVED_INVOCATION_SNAPSHOT : freezes
    RESOLVED_INVOCATION_SNAPSHOT ||--o| APPROVAL_REQUEST : action_may_require
    RESOLVED_INVOCATION_SNAPSHOT ||--o| EXECUTION_PERMIT : permits
    APPROVAL_REQUEST ||--o| APPROVAL_RECORD : decided_by
    EXECUTION_PERMIT ||--o| INVOCATION : invokes
    INVOCATION ||--o{ OBSERVATION : returns
    VERIFICATION_PLAN_SNAPSHOT ||--o{ VERIFICATION_INTENT : authorizes
    VERIFICATION_INTENT ||--o{ GATE_DECISION : evaluated_by
    VERIFICATION_INTENT ||--o{ VERIFICATION_RUN : evaluates
    INVOCATION ||--o{ VERIFICATION_RUN : verifies
    VERIFICATION_RUN ||--o{ EVIDENCE : produces
    TASK ||--o{ RECEIPT : concludes_with
```

一个 Task 的 runtime mode 创建后不可改变，但可以拥有多个不可变 Contract revision。`tasks` 保存 `current_contract_type`、`current_contract_id` 和 `current_contract_revision`；修改或扩权时插入新 Contract 行并按 8.1.1 的事务更新 current pointer，不覆盖旧行。

`workflow_node_runs`、`agent_turns`、`action_intents`、`approval_requests`、`execution_permits`、`invocations` 和 `verification_runs` 都必须引用精确的 `contract_id + revision + contract_hash`。新 revision 只允许显式复用被判定仍有效的旧结果，不能让旧 Approval 或 Permit 漂移到新合同。

### 15.2 核心表

#### 生成期

- `capability_sources`
- `capability_definitions`
- `capability_packages`
- `capability_releases`
- `validation_runs`
- `validation_attestations`
- `factory_projects`
- `workflow_revisions`
- `workflow_builds`
- `workflow_packages`
- `interaction_contracts`
- `experience_revisions`
- `experience_builds`
- `experience_artifacts`
- `release_bundles`
- `artifact_edges`

#### 运行期

- `tasks`
- `execution_contracts`
- `agent_execution_contracts`
- `workflow_node_runs`
- `agent_turns`
- `trajectory_events`
- `action_intents`
- `gate_decisions`
- `resolved_invocation_snapshots`
- `execution_permits`
- `approval_requests`
- `approval_records`
- `invocations`
- `observations`
- `verification_plan_snapshots`
- `verification_intents`
- `verification_runs`
- `evidence`
- `receipts`
- `budget_ledger`

`execution_permits.kind` 区分 `action` 与 `verification`；两者都使用同一签名、single-use、expiry 和审计机制。

`verification_runs.scope` 区分 `action` 与 `task`。前者验证单个 Invocation 的 effect，后者评估跨节点 success assertions 并决定最终 OutcomeStatus。

### 15.3 事件与 Projection

轨迹和审批采用 append-only event；Task 当前状态是事件折叠后的 projection。

P0 不需要完整 event-sourcing framework，但必须保证：

- 状态变化追加 event
- event 有 monotonic sequence
- 客户端可从 cursor 恢复
- 审批和 Receipt 不被覆盖
- 当前 projection 可以从数据库恢复

## 16. API 设计

当前公开 HTTP API 统一挂载在 `/api/v1`。以下列出仓库内真实路由；未列出的目标接口不是 V1 承诺。

### 16.1 Capability Factory

```text
GET    /api/v1/capability-sources
POST   /api/v1/capability-sources
GET    /api/v1/capability-sources/{sourceId}
POST   /api/v1/capability-sources/{sourceId}/sanitize
POST   /api/v1/capability-sources/{sourceId}/generate
GET    /api/v1/capability-generations/{generationId}
GET    /api/v1/capability-definitions[/{definitionId}]
POST   /api/v1/capability-definitions/{definitionId}/publish
GET    /api/v1/capability-packages[/{packageId}]
POST   /api/v1/capability-packages/{packageId}/validate
POST   /api/v1/capability-packages/{packageId}/publish
GET    /api/v1/capability-validation-runs/{runId}
POST   /api/v1/capability-candidates/{candidateId}/review
POST   /api/v1/capability-candidates/{candidateId}/build
GET    /api/v1/capability-releases[/{releaseId}]
POST   /api/v1/capability-releases
POST   /api/v1/capability-releases/{releaseId}/activate|pause|disable
GET    /api/v1/capability-registry[/{capabilityId}]
```

`/generations` 与 `/validation-runs` 也保留为 V1 web client 兼容别名；canonical 路径分别是 `/generate` 与 `/validate`。`publish` 只生成不可变 Definition / Package；只有创建并激活 `CapabilityRelease` 后，能力才会出现在指定 workspace / environment 的 Registry projection 中。

### 16.2 Workflow & Experience Factory

```text
GET    /api/v1/workflow-projects
POST   /api/v1/workflow-projects
GET    /api/v1/workflow-projects/{projectId}
POST   /api/v1/workflow-projects/{projectId}/generate
POST   /api/v1/workflow-projects/{projectId}/test
POST   /api/v1/workflow-projects/{projectId}/publish
GET    /api/v1/release-bundles[/{bundleId}]
POST   /api/v1/release-bundles/{bundleId}/disable
GET    /api/v1/experience-artifacts/{artifactId}/bundle
POST   /api/v1/experience-artifacts/{artifactId}/actions
```

`generate` 调用当前确定性 Workflow/Experience builder。Build-time Coding Agent transport 只预留以下 fail-closed 路由，当前统一返回 `501 AGENT_BUILD_TIME_ADAPTER_NOT_CONFIGURED`：

```text
ALL    /api/v1/factory/projects/{projectId}/agent-runs
ALL    /api/v1/factory/agent-runs/{runId}/events
ALL    /api/v1/factory/agent-runs/{runId}/apply
```

### 16.3 Task Runtime

```text
POST   /api/v1/trusted-host/sessions
GET    /api/v1/tasks
POST   /api/v1/tasks
GET    /api/v1/tasks/{taskId}
POST   /api/v1/tasks/{taskId}/start
GET    /api/v1/tasks/{taskId}/events?afterSequence={n}
GET    /api/v1/tasks/{taskId}/approvals
POST   /api/v1/tasks/{taskId}/approvals/{approvalId}/presence-challenges
POST   /api/v1/tasks/{taskId}/approvals/{approvalId}/decide
GET    /api/v1/tasks/{taskId}/receipts
POST   /api/v1/tasks/{taskId}/control/cancel
```

当前 Task list/read/start/cancel 是 localhost 单用户 demo API，不具备生产用户认证或租户授权。只有 presence challenge 与 approval decision mutation 强制校验 Trusted Host 的 HttpOnly session、CSRF、Origin 和 effect bindings；这不应被误述为完整用户身份系统。

任务创建：

```json
{
  "goal": "Plan a weekend trip",
  "runtimePreference": "auto",
  "workflowId": "weekend-trip",
  "input": {},
  "constraints": {}
}
```

### 16.4 External Agent Gateway

这些接口供现有 Agent/Agent UI 使用，不包含模型调用：

```text
GET    /api/v1/integrations/agent
POST   /api/v1/agent/tasks
POST   /api/v1/agent/tasks/{taskId}/token/refresh
GET    /api/v1/agent/tasks/{taskId}/contract
GET    /api/v1/agent/tasks/{taskId}/catalog
GET    /api/v1/agent/tasks/{taskId}/events?cursor={cursor}
POST   /api/v1/agent/tasks/{taskId}/decisions
POST   /api/v1/agent/tasks/{taskId}/trusted-surfaces/{surface}/open
GET    /api/v1/agent/tasks/{taskId}/receipt
```

Task creation 与 token refresh 使用 integration bootstrap Bearer；其余端点使用 task-scoped Bearer。Task token 绑定 workspace、Agent identity、Task、Contract revision、scopes、JTI 与 expiry，数据库只存 hash。`decisions` 要求 monotonic decision sequence / idempotency key。当前 active kinds 只有 action/handoff/completion；input/connection 返回 501。Agent token 不能调用 Approval decide、Connection credential、Permit 或 Adapter API。

### 16.5 Internal Trusted Interfaces

V1 没有挂载 `/internal/*` HTTP 路由。Workflow 与 Agent Gateway 都在同一 modular monolith 内调用共享 `TaskService.submitAction()` authority，由它创建 ActionIntent、执行 Gate、签发/消费单次 Permit、调用 Adapter 并触发 readback。该 in-process 能力不暴露给 Experience SDK 或 Agent SDK。

## 17. 产品界面

当前 V1 前端由五个真实页面组成：Overview、Capability Factory、Workflow Studio、Runtime 与 Agent Integration。下面只把已实现 surface 与后续预留分开描述。

### 17.1 Capability Factory Console

当前页面：

1. **Capability Factory**：创建/sanitize Source，确定性生成 OpenAPI Candidate，validate/publish Definition 与 Package，创建/activate Release，并查询 Registry。
2. Manual/HAR 可以作为脱敏 Source record 展示，但不会生成可执行 Package；页面中的生成结果不是 Coding Agent run。

### 17.2 Workflow & Experience Factory

当前页面：

1. **Workflow Studio**：Project/Brief、确定性 generate、Workflow graph、InteractionContract、Experience preview、test、publish/disable。
2. Coding Agent run、typed patch review/diff/apply 是 Build-time Adapter 接通后的预留，不在当前页面的真实执行链中。

首版 Workspace 是 prompt-first、artifact-backed，不是重型拖拽画布。

### 17.3 User Runtime

两种用户体验：

- 已发布 Workflow：加载对应 Generated App。
- adhoc AgentSession：继续使用用户已有 Agent UI；该 UI 通过 Morph Agent SDK 展示或嵌入 boundary、ActionTimeline、pending approvals 和 result。

V1 不建设通用 Agent Shell，只提供 Agent SDK、事件投影和下面的可信 UI surfaces。

当前共享可信 UI 重点实现 Approval 与 Receipt；Connection、Contract Amendment 与 Unknown Resolution 是后续 surface：

- Connection
- Approval
- Contract Amendment
- Handoff
- Unknown Resolution
- Receipt

## 18. 安全架构

本节描述 V1 内已实现的代码边界及其目标演进，不代表生产安全认证。当前默认部署为 `127.0.0.1` 单用户 hackathon demo；除 Agent task grant 与本地 Trusted Host session 外，尚无真实用户身份、RBAC/ABAC 或完整租户隔离。

### 18.1 Trust Boundaries

1. Source boundary：原始接口、源码和 HAR 先脱敏。
2. Generation boundary（预留）：未来 Coding Agent 只能修改临时 `/project`，不能发布或访问生产秘密；当前 builder 在进程内确定性生成。
3. Artifact boundary：生成代码必须 build/test，并绑定内容 hash；当前不宣称外部可验证的生产签名体系。
4. Experience boundary：页面只能使用 Runtime SDK 和 InteractionContract。
5. Model boundary：Agent 只能提出结构化 decision。
6. Gate boundary：所有外部动作都需要 Permit。
7. Adapter boundary：网络和 secret 使用受到实现级限制。
8. Provider boundary：返回内容是不可信数据。
9. Verification boundary：完成状态必须有证据。
10. Local host boundary：HttpOnly session、CSRF 与 Origin 只区分 localhost Morph Host 和 opaque sandbox，不等价于真实用户认证或生产授权。

### 18.2 Build-time Agent Workspace Boundary（预留）

这是对现有 Agent task/workspace 的集成要求，不要求 Morph 再实现一套 Agent sandbox；优先复用现有 Agent 已有的隔离与工具权限：

- 只读 `/context`
- 可写 `/project`
- 无 production credential
- 默认无通用网络
- 依赖 allowlist
- CPU、内存和时限
- 可运行 lint、typecheck、unit test 和 preview build
- 输出 source patch、tests、diagnostics 和 requested contract changes
- 无 publish/sign 权限

### 18.3 Credential

P0 使用测试 Connection abstraction：

```ts
interface ConnectionProvider {
  resolve(
    connectionRef: string,
    requiredScopes: string[],
    invocation: InvocationContext
  ): Promise<OpaqueConnectionHandle>;
}
```

未来可替换为独立 Credential Broker，而不改变 Workflow、Agent 或 Adapter 合同。

### 18.4 Approval TOCTOU 防护

Approval 绑定：

```text
task
+ target account
+ contract revision/hash
+ resolved action snapshot hash
+ action hash
+ canonical input hash
+ preview hash
+ capability definition version
+ release/package digest/implementation version
+ connection reference
+ verification plan hash
+ expiry
```

批准后只能从同一个 ResolvedActionSnapshot 签发 Permit；任何字段变化都必须失效 snapshot，重新 Gate、Preview 和审批。真实 authenticated user/tenant binding 是生产化必须补齐的字段，不在当前 V1 ApprovalRecord 中。

## 19. 可靠性与可观测性

### 19.1 关键规则

- Event 至少一次投递，客户端按 `eventId` 去重。
- Task 脱离客户端连接后继续运行。
- 写操作必须有 idempotency 分类。
- Unknown write 不自动重试。
- 外部 Agent 的 Morph Task 达到预算、连续失败或连续被拒绝时，Gateway 停止接受新提案。
- Capability revoke/kill switch 优先于旧 Workflow lock。
- fallback 改变风险或 effect 时重新审批。
- 所有生成、发布和执行动作可追溯。

### 19.2 指标

#### Capability

- Generation success
- Validation success
- Invocation success/latency
- Verification success
- Schema violation
- Auth/scope failure
- Unknown outcome

#### Workflow

- Compile/test success
- Node failure
- User edit frequency
- Approval rejection/invalidation
- Task completion/verification

#### Agent

- Steps per task
- Capability proposal/deny ratio
- Budget exhaustion
- Handoff rate
- Completion proposal verification rate
- Trace-to-workflow promotion rate

#### Experience

- Build/test failure
- Stale action rate
- Runtime error
- Required state coverage
- Accessibility failures

### 19.3 Trace

```text
Goal
  -> ReleaseBundle / AgentExecutionContract
  -> WorkflowNode / AgentTurn
  -> ActionIntent
  -> GateDecision
  -> Approval
  -> ExecutionPermit
  -> Invocation
  -> Observation
  -> Verification
  -> Receipt
```

## 20. 部署拓扑

### 20.1 V1：TypeScript Modular Monolith

```mermaid
flowchart LR
    WEB["React Web"] --> API["TypeScript API"]
    EXISTING["Existing Agent System / UI"] --> AGW["Morph Agent SDK / Gateway"]
    AGW --> API
    API --> DB[("Local SQLite<br/>entities + events + artifacts")]
    API --> BUILD["In-process deterministic<br/>compile / test / publish"]
    API --> ADAPTER["In-process Provider Adapter"]
    ADAPTER --> PROVIDERS["Demo Providers"]
    AADAPTER["Build-time Agent Adapter<br/>reserved / 501"] -.-> EXISTING
    AADAPTER -.-> BUILD
```

逻辑模块保持独立：

- Capability Factory
- Workflow/Experience Factory
- Registry
- Workflow Compiler
- Agent Contract Compiler
- Build-time Agent Adapter
- Agent Integration SDK/Gateway
- Runtime Selector
- Workflow Controller
- Capability Gate
- Capability Runtime
- Verifier
- Artifact/Event Store

不在 P0 拆成独立微服务。

### 20.2 当前技术栈与后续替换点

- TypeScript
- React
- Node.js built-in SQLite（同步、单进程）
- JSON Schema-compatible contracts + Zod at selected HTTP boundaries
- Deterministic builder → canonical JSON artifacts
- Vite/esbuild
- Vitest
- HTTP cursor polling（Agent events）；Workflow events 使用 `afterSequence`
- HMAC Permit / session / task token 与内容 hashes

PostgreSQL/object storage、durable workers、Playwright/axe、SSE/webhooks、key rotation 与 asymmetric signing 都是生产化替换点，不是当前 V1 实现。

## 21. 测试策略

### 21.1 Capability Factory

- OpenAPI golden fixtures
- secret/PII adversarial tests
- schema compatibility
- Adapter network allowlist
- auth/rate-limit/timeout simulation
- write preview/idempotency/readback

### 21.2 Workflow Factory

- IR schema fuzzing
- invalid Capability reference
- binding/type error
- missing Approval/Verification injection
- agent_task over-broad allowlist
- release hash mismatch

### 21.3 Experience

- SDK typecheck
- forbidden `fetch` / provider access
- all required states render
- stale action handling
- trusted slots
- responsive/a11y
- full simulated task sequence

### 21.4 Workflow + Agent Gateway

- Workflow happy path
- missing input/connection
- approval reject/invalidate
- External Agent proposal denied
- budget exhausted
- prompt injection in Provider output
- Unknown write result
- verifier contradiction
- Capability revoked after compile
- Agent event redaction、cursor resume 与 token expiry/refresh
- Trace-to-Workflow extraction：后续测试项，当前未实现

## 22. 完整产品实施顺序（M0–M5）

不要从完整后台开始。按纵向闭环实施。这里的 M0–M5 表示通用产品能力的依赖顺序，不等于 Hackathon P0 要完成每个阶段的通用版本；Hackathon 的精确口径只以第 23 节为准。

### M0：共享执行底座

实现状态：V1 窄切片已实现。

- CapabilityDefinition / Package Manifest Schema
- 由固定 OpenAPI 确定性生成的 3 个 demo-calendar Capability
- ActionIntent / Gate / Permit
- Adapter Runtime
- Approval
- Readback / Receipt
- Task events

验收：可以用固定调用创建测试日历事件并 Verified。

### M1：Compiled Workflow

实现状态：V1 窄切片已实现，包括内容寻址 HTML Experience，而不是仅手写同源页面。

- Workflow IR
- Compiler
- Golden Workflow 使用 `transform`、`capability`、`verification`、`result` 四类节点
- ExecutionContract
- Deterministic Orchestrator
- Runtime SDK
- 确定性生成的内容寻址 HTML Experience + iframe bridge

验收：旅行 Workflow 从用户输入到审批、写入、Readback 与 Receipt 完整运行。

### M2：Workflow 与 Experience 生成

- 已实现：Brief 驱动的确定性本地 builder
- 已实现：Workflow、InteractionContract、自包含 HTML Experience 与 fixture gate
- 已实现：Build/Test pipeline 与内容寻址 ReleaseBundle
- 预留：Generation Context Pack、现有 Coding Agent 的 Build-time Adapter、typed patch/apply transport

当前验收：从 Brief 通过确定性 builder 生成 Workflow 和页面，经测试和发布后运行。Coding Agent 真实生成与 patch review 不属于当前实现。

### M3：Capability Factory

实现状态：M3-Lite 已实现。确定性生成仅支持 OpenAPI；manual/HAR 是可脱敏保存的 source record，不会生成可执行 Adapter。

- OpenAPI 确定性生成；HAR/manual 仅作为脱敏 Source record
- Definition + Package Candidate generation
- Validation Run
- Private Release
- Registry projections

验收：新生成 Capability 可以进入 Registry 并被确定性 Workflow builder 锁定。未来 Build-time Coding Agent 也只能读取同一 Registry projection。

### M4：Existing Agent Integration

实现状态：M4-Lite Runtime Gateway 已实现；Morph 内没有 model/planner。

- AgentExecutionContract
- Agent SDK / Gateway
- AgentDecision schema
- Capability allowlist 与 budgets
- 共用 Gate/Runtime/Verifier
- 现有 Agent UI 集成 trusted surfaces

验收：外部 Agent 可以通过 task-scoped grant 动态提出 allowlisted read/write ActionProposal；read 也使用单次 Permit，write 在本地 Trusted Host 精确审批前零副作用并在执行后 Readback。`handoff_request` 与 verified `completion_proposal` 可闭合任务。

### M5：Trace → Workflow

实现状态：**未实现，仅预留。**

- AgentExecutionTrace
- 手动 Save as Workflow Candidate
- Coding Agent parameterization
- replay test
- publish

目标验收（当前未达到）：一次 Verified AgentRun 可以生成、测试并发布为后续可复用 Workflow。

## 23. Hackathon MVP 切片

Hackathon V1 是跨 M0–M4 的一条**窄纵向切片**；M5 只保留制品与事件边界，不属于当前演示交付。唯一交付口径如下：

| 对应阶段 | P0 实现形态 | 不代表 |
| --- | --- | --- |
| M0–M1 | 真实 Gate / Permit / Approval / Runtime / Verifier + 一条完整 Compiled Workflow | 生产级多租户平台 |
| M2 | 确定性 builder 真实生成 Workflow、HTML Experience 和 tests，经 build/test 后发布 | Build-time Coding Agent transport 已接通 |
| M3-Lite | 固定 OpenAPI 经确定性 compiler 生成 Private Release；HAR/manual 只保存脱敏来源 | 通用抓包生成、任意 Adapter 与 Marketplace |
| M4-Lite | 外部 Agent 通过真实 Gateway 使用固定 Capability、server policy 与 budget，无自动扩权 | Morph 自建 Agent、生产 Agent 平台或生产身份系统 |
| M5 | 仅保存未来蒸馏所需的结构化 trace/evidence/receipt；没有 Candidate 生成链 | Trace-to-Workflow 已实现 |

M0–M4 的上述窄切片属于 V1 演示范围；M5 distillation 与 Workflow 内嵌 `agent_task` 都是后续能力。Runtime Agent Gateway 在未配置 bootstrap credential 时 fail closed，返回 `503 AgentBootstrapNotConfigured`。

具体演示内容：

### Capability Factory

- 一个公开 API 合同导入
- 一个 Calendar write/readback package
- 一个 Definition/Package Candidate → Validated → Private Release 流程

### Workflow & Experience Factory

- 确定性 builder 从 Brief 生成旅行 Workflow
- 确定性 builder 生成自包含消费页面
- 展示 Workflow graph、tests 和 ReleaseBundle；Coding Agent code diff/apply 尚未接通

### Runtime

- Compiled Workflow 路径完整
- M4-Lite 为现有 Agent 的 Morph Contract 只开放 3–5 个固定 Capability
- Read 自动执行
- Write 每次 preview + approval
- 统一 Receipt

### Feedback

- 展示结构化 Agent events、Observation、Evidence 与 Receipt，作为未来 distillation 输入
- 不生成 Workflow Candidate

明确不做：

- 实时任意网站抓包
- 生产级多租户 OAuth Broker
- 公共 Marketplace
- 任意第三方 Adapter
- 自动 Agent 扩权
- 支付、预订、删除或不可逆写操作
- 完整拖拽 Canvas
- 运行时即时生成并执行未经验证的页面代码

## 24. 关键架构决策

| 决策 | 结论 |
| --- | --- |
| Capability 与 Workflow 是否分开生成 | 是，两个独立 Factory，共享 Registry |
| Workflow 是否由人手工拖拽 | V1 否；确定性 builder 生成，UI 负责 inspect/test/publish；Coding Agent code-first 为后续 |
| 用户页面是否由 Coding Agent 生成 | 当前否；V1 由确定性 builder 生成并经 build/test/hash 后发布，未来可接 Coding Agent |
| Morph 是否实现 Agent | 否；Runtime Gateway 已实现，Build-time Adapter 仅预留 |
| 现有 Agent 是否有 Morph 内部工具通道 | 否，只能提交 ActionProposal，经共享 Gate 执行 |
| Workflow 能否局部动态 | 架构支持受限 `agent_task`；MVP 后置 |
| Generated App 能否调用 Capability | 不能，只能使用 Runtime SDK semantic actions |
| Approval 是否只绑定 Task | 否，绑定精确 effect、账号、contract revision 和 hashes |
| 完成由谁判断 | Verifier |
| 已发布制品如何变化 | 生成新不可变版本，不覆盖旧版本 |
| 初期是否使用微服务 | 否，TypeScript modular monolith |

## 25. V1 已落定选择与后续决策

| 事项 | 当前 V1 | 后续决策 |
| --- | --- | --- |
| Calendar Provider | 完全可控 `demo-calendar` Adapter/Provider | 真实 Provider 与 OAuth/credential broker |
| Experience sandbox | `sandbox="allow-scripts"` opaque-origin iframe + CSP + narrow bridge | 更强隔离与外部可验证签名体系 |
| Build-time Coding Agent | 接口预留，transport 未配置并返回 501 | 选择 task API、CLI 或内部接口 |
| Workflow generation | 确定性本地 builder | Coding Agent source/patch transport 与 authoring format |
| Persistence | 本地同步 SQLite、单进程 | durable worker、对象存储、恢复与迁移策略 |
| Permit signing | 进程内 HMAC、单次消费 | key rotation / asymmetric signing |
| External Agent Runtime | M4-Lite Gateway 已接通 | 多 identity provisioning、rotation、webhook 与 tenant policy |
| Capability source | OpenAPI 为确定性生成主路径；HAR/manual 只保存脱敏记录 | 获权 capture → compiler 流程 |

## 26. 最终系统边界

```text
Capability Factory
  决定哪些平台动作可以成为可信能力

Workflow & Experience Factory
  当前以确定性 builder 生成；决定未来 Coding Agent 候选如何被编译、测试和发布

Compiled Workflow Controller
  在已发布 Workflow 中确定下一步节点

Existing Agent（Morph 外部）
  在 adhoc 任务中决定下一项提案

Morph Agent Gateway
  校验外部 Agent 提案并转换为受合同约束的 ActionIntent

Capability Gate
  决定当前用户、当前合同、当前输入是否允许这个动作

Capability Runtime
  决定使用哪个已发布实现执行动作

Verifier
  决定业务结果是否真正完成
```

Morph 的核心价值由此可以精确表达为：

> Morph 把任意平台收敛为受合同约束的 Capability，把任意用户目标收敛为可见、可编辑、可验证的 Workflow 与应用；确定性 builder 已跑通 V1，未来 Coding Agent 可以扩大生成宽度，而外部 Agent 只能在 Morph 的合同、审批、执行与验证边界内动态提案。
