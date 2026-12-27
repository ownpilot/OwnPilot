# Context Graph + Hook Pipeline Architecture

> **Status:** Design proposal (2026-04-14)
> **Scope:** OwnPilot super-assistant chat / per-page chat / context budget management
> **Audience:** Architecture reviewers, next implementation session
> **Related docs:**
>
> - `AGENT_ECOSYSTEM.md` — agent type taxonomy
> - `INJECT_ARCHITECTURE_ANALYSIS.md` — current prompt injection pipeline (P0/P1/P2)
> - `PERSONAL_ASSISTANT_INJECTION_ROOT_CAUSE.md` — P0 fix root cause (v8.12)
> - `.claude/rules/page-contexts.md` — page-specific context templates (spec)
> - `.claude/rules/sidebar-chat.md` — sidebar chat rules (spec)

---

## 📍 Q1: Does chat on every page require an agent for every page?

**Definitive answer: NO. One Agent + Dynamic Page Context.**

Creating an agent for each page means 64 agents x 137 tool registrations x prompt composition on every opening: excessive token and memory use. This is not a practical approach.

Production pattern (Cursor, Windsurf, Linear AI, Notion AI):

```
1 Agent (fixed identity + meta-tools)
    +
Dynamic Context Layer (page-scoped)
    +
Hook Pipeline (lazy context resolution)
```

OwnPilot already has part of this in `.claude/rules/page-contexts.md`. The missing piece is automatic page-context retrieval; it currently exists as a rule. Next, call `pageContextResolver(route, entityId)` when page chat opens and add only the relevant page fragment to the prompt.

---

## 📍 Q2: Is hook-based lazy loading production-grade?

**YES — this is the most production-ready approach proposed here, and the only practical option at this scale.**

| Approach                           | Token            | Flexibility | Prod Grade          | Example                                       |
| ---------------------------------- | ---------------- | ----------- | ------------------- | --------------------------------------------- |
| Static prompt (hardcode all)       | 50K+             | ❌          | ❌ Overloaded       | Basic implementation                          |
| Per-page agent                     | 10K/agent × N    | ❌          | ❌ Excessive memory | None                                          |
| Per-page prompt injection (static) | 8-12K            | ⚠️          | ⚠️                  | Basic RAG                                     |
| **Hook + RAG + Graph**             | **3-6K dynamic** | ✅          | ✅                  | Cursor, Windsurf, Claude Projects, Raycast AI |

Cursor pattern: an `@codebase` query leads to embedding search, top-K file retrieval, relevant-symbol extraction and prompt injection: a semantic/syntactic hybrid.

Windsurf Cascade: an AST-aware context graph adds callers/callees of the edited function to the prompt automatically.

Claude Projects: chunked RAG over project files with automatic relevant retrieval.

**All three share the same principle:** "Keep fixed context minimal and retrieve dynamic context from the query."

---

## 📍 Q3: How should the graph be structured?

The proposed answer is **Context Graph + Retrieval Chain**.

Each OwnPilot entity is a node and relationships are edges. For a query, retrieve the relevant subgraph and inject it into the prompt.

### Proposed Context Graph Model

**Entity Types (nodes):**

```
┌────────────────┐
│  Page          │ — /workflows/:id, /agents/:id, /claws
│  Workflow      │ — definition, nodes[], edges[]
│  WorkflowNode  │ — type (llm/claw/code/..), config, docs
│  Agent         │ — prompt, model, tools
│  Claw          │ — mission, status, history
│  Soul          │ — schedule, directive
│  Memory        │ — type (fact/pref/skill), content, tags
│  Skill         │ — name, description, snippet
│  Tool          │ — name, signature, docs
│  MCP Server    │ — name, tools[]
│  Channel       │ — type (wa/tg/discord), config
│  File          │ — path, hash, summary
│  Conversation  │ — messages, participants
└────────────────┘
```

**Edge Types:**

| Edge         | Source → Target                | Example                            |
| ------------ | ------------------------------ | ---------------------------------- |
| `uses`       | Agent → Tool                   | default agent uses `core.add_task` |
| `calls`      | WorkflowNode → Tool            | LLM node calls a tool              |
| `depends_on` | Claw → Skill                   | Claw depends on skill.code_review  |
| `references` | Memory → Entity                | memory about a specific workflow   |
| `triggers`   | Trigger → Agent/Claw/Workflow  | cron trigger fires workflow        |
| `produces`   | Workflow → Artifact            | workflow produces a report         |
| `owns`       | User → (Agent \| Claw \| Soul) | user owns their claws              |
| `page_of`    | Page → Entity                  | workflow page owns workflow        |

### Hook Pipeline (UserPromptSubmit Protocol)

```
User message arrives
    ↓
┌───────────────────────────────────────────────────┐
│ Hook: pre-prompt-compose                          │
│ Context: { message, page, conversationId, userId }│
├───────────────────────────────────────────────────┤
│ Stage 1: Entity Resolver                          │
│   → Extract entities from message (regex + NER)   │
│   → Match with graph nodes (fuzzy + exact)        │
│   Output: resolvedEntities[]                      │
├───────────────────────────────────────────────────┤
│ Stage 2: Page Context Injector                    │
│   → route.pathname → PageContextResolver(...)     │
│   → Inject page entity + 1-hop neighbors          │
├───────────────────────────────────────────────────┤
│ Stage 3: Semantic Retriever                       │
│   → pgvector: embed(message) → top-K memories     │
│   → pg_trgm: fuzzy match skill/tool names         │
├───────────────────────────────────────────────────┤
│ Stage 4: Graph Traversal                          │
│   → For each resolvedEntity: BFS depth=2          │
│   → Collect 10-30 related nodes + deduplicate     │
├───────────────────────────────────────────────────┤
│ Stage 5: Budget Enforcer                          │
│   → priority-rank retrieved chunks                │
│   → fit into token budget (e.g. 3000 tokens)      │
│   → drop low-priority                             │
├───────────────────────────────────────────────────┤
│ Stage 6: Prompt Assembly                          │
│   → Sections: identity / page_context /           │
│               active_entities / memories /         │
│               tools_for_task / suggestions         │
└───────────────────────────────────────────────────┘
    ↓
Agent Execution (normal flow)
```

### Concrete Example: "Optimize this workflow" on a Workflow Page

```
Page: /workflows/wf_abc123
Message: "Optimize this workflow"

Stage 1 (Entity Resolver):
  Page context → workflow: wf_abc123

Stage 2 (Page Context):
  Fetch: workflow.definition
  Subgraph: nodes[] (6 node), edges[] (7 edge)

Stage 4 (Graph Traversal, depth=1):
  For each node in workflow:
    - node.type → load tool_docs for that type only
    - node.config.toolId → load tool signature
  Drop: other 18 node types' docs (not used)

Stage 5 (Budget):
  Included: identity (400 tok) + workflow_def (600 tok) +
            6 node_type_docs (300 tok each = 1800) +
            related_memories (300 tok) = 3100 total
  Skipped: remaining 18 node types, agent ecosystem,
           claw management, soul management = ~6000 saved

Result: Agent ONLY sees the 6 node types it needs.
```

This pattern underlies **LangChain RAG, LlamaIndex Graph RAG, Claude Projects and Cursor @codebase**.

---

## 🏗️ Proposed OwnPilot Implementation Roadmap

### Phase 0: Infrastructure (prerequisite, 1 session)

- `context-graph-schema.sql` migration — 2 tables: `graph_nodes`, `graph_edges` (polymorphic)
- `ContextGraphRepository` — insert/query/traverse
- Indexes: `(node_type, ref_id)`, `(from_node, edge_type)`, pgvector on `node_embeddings`

### Phase 1: Hook Middleware (highest ROI, 1 session)

- Refactor `context-injection.ts`: turn the existing middleware into a Hook Pipeline
- `HookRegistry`: define the `pre-prompt-compose` event
- 3 built-in hooks: `pageContext`, `entityResolver`, `budgetEnforcer`

### Phase 2: Graph Populator (background, 1 session)

- Event-driven indexer: mirror workflow/agent/claw/memory CRUD into the graph
- Embedding worker: node content → pgvector
- Initial seed: add the existing 6 workflows, 3 agents, 6 triggers and 3 plans to the graph

### Phase 3: Retrieval Chain (1 session per hook)

- `semanticRetriever` (pgvector top-K)
- `graphTraversal` (BFS with budget)
- `pageContextResolver` (route → entity lookup)

### Phase 4: Super Assistant Tools (2-3 sessions)

- `soul-management-tools` (5 tool) — handoff Phase 2
- `workflow-management-tools` (6 tool)
- `fleet-management-tools` (4 tool)
- `mcp-management-tools` (4 tool)

### Phase 5: Context Graph UI (optional, 1 session)

- Debug panel: "Which context was loaded for this message?" → graph visualization
- Context preview before send

---

## 💎 Proposed Production-Grade Token Budget

```
┌──────────────────────────────────────────┐
│ STATIC (always present) — ~1500 tokens   │
│ ├── Identity (OwnPilot + guard)          │
│ ├── Meta-tools (search/get_help/use)     │
│ ├── Response protocol (memories/suggs)   │
│ └── Top 20 critical tool names + sig     │
├──────────────────────────────────────────┤
│ DYNAMIC (hook-injected) — ~3000 tokens   │
│ ├── Page context (route-aware)           │
│ ├── Top-K relevant memories (pgvector)   │
│ ├── Entity-specific tool docs            │
│ ├── Active entity states (claws, etc.)   │
│ └── Recent conversation summary          │
├──────────────────────────────────────────┤
│ HISTORY (sliding window) — ~1500 tokens  │
│ └── Last N messages (summarized if >N)   │
└──────────────────────────────────────────┘
Total input: ~6000 tokens (MiniMax 204K limit = 3%)
```

This uses **only 3% of MiniMax M2.7's 204K window**, leaving 97% for responses and tool calls. The current 10K static prompt alone uses 5%. **Target: reduce static context to 1.5K and keep dynamic context at 3-6K as needed.**

---

## 🎯 Highest-ROI First Step

The **first implementation step** addressing this need is:

**Refactor hook middleware and implement 3 hooks** (Phase 1).

Reasons:

1. Existing `context-injection.ts` is the starting point; making it extensible is estimated at 1 day
2. The `page-contexts.md` and `sidebar-chat.md` rules already define the **specification**
3. First hook: `pageContextResolver`; adding chat to every page already requires it
4. Later hooks (memory retriever, entity resolver) plug into the same pipeline

This enables **chat on every page** and **graph-based context** through the same pipeline. A single agent adapts its context to the current page.

---

## Suggested Starting Point

Suggested next steps:

1. Read the current `context-injection.ts` and document its behavior
2. Build a small hook-pipeline proof of concept using a page-resolver hook
3. Test one page (e.g. `/workflows/:id`) by including its workflow in context
4. Measure token reduction and response quality

---

## Connections to Existing Work

- **P0 Fix (v8.12-systemprompt-fix, 2026-04-14):** The `agentInitialPrompt` propagation fix in `chat.ts` is the prerequisite for this architecture. Without that fix, the rich prompt never reaches the conversation, and hook injection would be meaningless.
- **`.claude/rules/page-contexts.md`:** This file already specifies per-route capabilities (Workflow / Agent / MCP / Extension / Custom Tools / Tools / File Workspace). It IS the spec for `pageContextResolver`. Implementation just needs to wire DB/API lookups into the hook pipeline.
- **`.claude/rules/sidebar-chat.md`:** Defines sidebar chat behavior and DB/API access patterns. Hook pipeline inherits these guarantees.
- **PromptComposer (`packages/core/src/agent/prompt-composer.ts`):** Currently composes base_prompt + tool_docs + time_context statically. Phase 1 refactor turns this into a hook-dispatcher.
- **ContextInjection middleware (`packages/gateway/src/services/middleware/context-injection.ts`):** Currently appends orchestrator section statically. Phase 1 refactor makes this the entry point for the hook pipeline.

---

_End of architecture proposal. Next session should start with Phase 1 (hook middleware refactor) for highest ROI._
