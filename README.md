# Production Agent HITL Guardrails

This mini project demonstrates a production-safe human-in-the-loop pattern for enterprise agents. A model can propose a tool call, but code decides whether the action is allowed, blocked, or paused for human approval. The backend uses LangChain `create_agent`, `HumanInTheLoopMiddleware`, and an in-memory checkpointer so approval resumes the same `thread_id` instead of executing a separate operation. The frontend shows streamed policy events and renders one review step per risky tool call.

## Quickstart

```bash
cp .env.example .env
# Fill OPENAI_API_KEY. The backend uses a real LangChain ChatOpenAI agent.
docker compose up --build
```

Open `http://localhost:5173`.

Run backend tests:

```bash
cd backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
pytest
```

Run frontend tests:

```bash
cd frontend
npm install
npm test
```

## Architecture

```text
React UI
  |
  | POST /api/agent/run
  v
FastAPI SSE stream
  |
  | creates thread_id and runs LangChain create_agent loop
  v
@tool functions + HumanInTheLoopMiddleware
  |-- read tool --------------------> execute immediately, then continue loop
  |-- production write tool --------> checkpoint interrupt, emit approval_required
  |-- destructive tool -------------> emit blocked and stop
  |
  | POST /api/agent/approval with thread_id
  v
Command(resume=...) continues the same checked-point agent thread
```

## What To Try

- `Look up Acme` streams a read-only tool that runs immediately.
- `Update Acme discount` first performs an auto-approved customer lookup, then pauses for human approval before changing data.
- `Delete Acme customer` is blocked in code and cannot be approved.

The point is not the toy CRM. The point is the control plane: model output is an input to policy, not the policy itself.
