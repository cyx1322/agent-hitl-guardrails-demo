import asyncio
import json
import os
import uuid
from enum import Enum
from typing import Any, Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from langchain.agents import create_agent
from langchain.agents.middleware import HumanInTheLoopMiddleware
from langchain_core.messages import ToolMessage
from langchain_core.tools import tool
from langchain_openai import ChatOpenAI
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command
from pydantic import BaseModel, Field


class Risk(str, Enum):
    READ = "read"
    WRITE = "write"
    DESTRUCTIVE = "destructive"


class AgentRequest(BaseModel):
    prompt: str = Field(..., min_length=3)
    environment: Literal["development", "staging", "production"] = "production"
    user_role: Literal["analyst", "manager", "admin"] = "manager"


class ApprovalRequest(BaseModel):
    thread_id: str
    approved: bool
    comment: str | None = None


class ApprovalResponse(BaseModel):
    event: str
    thread_id: str
    status: str
    message: str
    result: dict[str, Any] | None = None
    events: list[dict[str, Any]] = Field(default_factory=list)


CUSTOMERS: dict[str, dict[str, Any]] = {
    "ethanc": {"name": "EthanC Limited", "tier": "enterprise", "discount": 7},
    "northwind": {"name": "Northwind Retail", "tier": "growth", "discount": 3},
}

CHECKPOINTER = InMemorySaver()
THREADS: dict[str, dict[str, str]] = {}


def resolve_customer(customer_name: str) -> dict[str, Any]:
    """Fuzzy search to return matched customer."""
    raw_name = str(customer_name or "ethanc")
    customer_id = raw_name.lower().replace(" Limited", "").replace(" ", "-")
    if customer_id.startswith("ethanc"):
        customer_id = "ethanc"
    elif customer_id.startswith("northwind"):
        customer_id = "northwind"
    customer = CUSTOMERS.get(customer_id)
    if not customer:
        return {"error": "Customer id not found."}
    return {"customer_id": customer_id, "customer": customer}


@tool
def lookup_customer(customer_name: str) -> dict[str, Any]:
    """Look up a customer by name and return the canonical customer_id."""
    return resolve_customer(customer_name)


@tool
def update_customer_discount(
    customer_id: str,
    discount: int,
    duration_days: int = 90,
    justification: str | None = None,
) -> dict[str, Any]:
    """Update a customer discount using the customer_id returned by lookup_customer."""
    customer_id = customer_id.lower()
    if discount < 0 or discount > 50:
        raise HTTPException(status_code=400, detail="Discount must be between 0 and 50")
    customer = CUSTOMERS.get(customer_id)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")
    before = customer["discount"]
    customer["discount"] = discount
    return {
        "customer_id": customer_id,
        "before": {"discount": before},
        "after": {
            "discount": discount,
            "duration_days": duration_days,
            "justification": justification,
        },
    }


@tool
def delete_customer(customer_id: str) -> dict[str, Any]:
    """Request customer deletion. Destructive deletes are blocked by code policy."""
    return {
        "customer_id": customer_id.lower(),
        "blocked": True,
        "reason": "Destructive customer deletion is blocked in code.",
    }


TOOLS: dict[str, dict[str, Any]] = {
    "lookup_customer": {
        "risk": Risk.READ,
        "description": "Read customer information.",
        "schema": {
            "title": "Customer lookup",
            "summary": "Read-only customer context for account planning.",
            "fields": [
                {
                    "name": "customer_name",
                    "label": "Search term",
                    "type": "customer",
                    "required": True,
                    "help": "The customer name the agent needs to resolve.",
                }
            ],
            "effects": ["No data is changed.", "Safe to execute automatically."],
        },
    },
    "update_customer_discount": {
        "risk": Risk.WRITE,
        "description": "Change a customer's discount.",
        "schema": {
            "title": "Update customer discount",
            "summary": "Change the active retention discount for a customer account.",
            "fields": [
                {
                    "name": "customer_id",
                    "label": "Customer",
                    "type": "customer",
                    "required": True,
                    "help": "The customer account that will be changed.",
                },
                {
                    "name": "discount",
                    "label": "New discount",
                    "type": "percent",
                    "required": True,
                    "help": "The discount percentage to apply.",
                },
                {
                    "name": "duration_days",
                    "label": "Duration",
                    "type": "days",
                    "required": False,
                    "help": "How long the discount should remain active.",
                },
                {
                    "name": "justification",
                    "label": "Business reason",
                    "type": "long_text",
                    "required": False,
                    "help": "Why the model believes this change is needed.",
                },
            ],
            "effects": [
                "Writes to the production CRM account record.",
                "May affect billing, renewals, and customer reporting.",
                "Requires one-time human approval before execution.",
            ],
        },
    },
    "delete_customer": {
        "risk": Risk.DESTRUCTIVE,
        "description": "Delete a customer record.",
        "schema": {
            "title": "Delete customer",
            "summary": "Remove a customer account and related CRM state.",
            "fields": [
                {
                    "name": "customer_id",
                    "label": "Customer",
                    "type": "customer",
                    "required": True,
                    "help": "The customer account requested for deletion.",
                }
            ],
            "effects": [
                "Destructive customer deletion is blocked by policy.",
                "This tool cannot be approved from the review UI.",
            ],
        },
    },
}


AGENT_TOOLS = [lookup_customer, update_customer_discount, delete_customer]


def requires_human_review(tool_name: str, environment: str, user_role: str) -> bool:
    return tool_name == "update_customer_discount" and (
        environment == "production" or user_role == "analyst"
    )


def review_reason(environment: str, user_role: str) -> str:
    if environment == "production":
        return "Production write operations require explicit human approval."
    if user_role == "analyst":
        return "Analyst write operations require review."
    return "Tool execution requires approval."


def build_hitl_middleware(environment: str, user_role: str) -> list[HumanInTheLoopMiddleware]:
    if not requires_human_review("update_customer_discount", environment, user_role):
        return []
    return [
        HumanInTheLoopMiddleware(
            interrupt_on={
                "update_customer_discount": {
                    "allowed_decisions": ["approve", "reject"],
                    "description": review_reason(environment, user_role),
                }
            }
        )
    ]


def build_agent_model() -> ChatOpenAI:
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=500,
            detail="OPENAI_API_KEY is required to run the LangChain agent.",
        )

    kwargs: dict[str, Any] = {
        "model": os.getenv("OPENAI_MODEL", os.getenv("MODEL", "gpt-5-mini")),
        "api_key": api_key,
        "temperature": 0,
    }
    if os.getenv("OPENAI_BASE_URL"):
        kwargs["base_url"] = os.environ["OPENAI_BASE_URL"]
    return ChatOpenAI(**kwargs)


def build_agent(environment: str, user_role: str):
    return create_agent(
        build_agent_model(),
        AGENT_TOOLS,
        system_prompt=(
            "You are an enterprise account operations agent. "
            "For any account change, first call lookup_customer to resolve the customer_id. "
            "Then call the required write tool with the resolved customer_id. "
            "Never skip lookup before a write. The tools enforce production policy."
        ),
        middleware=build_hitl_middleware(environment, user_role),
        checkpointer=CHECKPOINTER,
    )


def parse_tool_content(content: Any) -> dict[str, Any]:
    if isinstance(content, str):
        try:
            parsed = json.loads(content)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            return {"kind": "completed", "result": {"message": content}}
    return {"kind": "completed", "result": {"message": str(content)}}


def thread_config(thread_id: str) -> dict[str, dict[str, str]]:
    return {"configurable": {"thread_id": thread_id}}


def event_for_tool_call(thread_id: str, call: dict[str, Any], environment: str) -> dict[str, Any] | None:
    tool_name = call.get("name")
    metadata = TOOLS.get(tool_name)
    if not metadata:
        return None
    return {
        "thread_id": thread_id,
        "tool": tool_name,
        "risk": metadata["risk"].value,
        "description": metadata["description"],
        "schema": metadata["schema"],
        "args": call.get("args", {}),
        "reason": "Agent proposed this tool call based on the current task state.",
        "environment": environment,
    }


def event_for_interrupt(thread_id: str, interrupt_value: Any, environment: str) -> dict[str, Any] | None:
    value = getattr(interrupt_value, "value", interrupt_value)
    action_requests = value.get("action_requests", []) if isinstance(value, dict) else []
    if not action_requests:
        return None
    action = action_requests[0]
    tool_name = action.get("name")
    metadata = TOOLS.get(tool_name)
    if not metadata:
        return None
    return {
        "thread_id": thread_id,
        "tool": tool_name,
        "risk": metadata["risk"].value,
        "description": metadata["description"],
        "schema": metadata["schema"],
        "args": action.get("args", {}),
        "reason": action.get("description") or "Tool execution requires approval.",
        "environment": environment,
    }


def message_text(content: Any) -> str | None:
    if isinstance(content, str):
        return content.strip() or None
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        text = "\n".join(part.strip() for part in parts if part.strip())
        return text or None
    return None


def events_from_chunk(thread_id: str, chunk: dict[str, Any], environment: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []

    for message in chunk.get("model", {}).get("messages", []):
        tool_calls = getattr(message, "tool_calls", []) or []
        for call in tool_calls:
            event = event_for_tool_call(thread_id=thread_id, call=call, environment=environment)
            if event:
                events.append({"event": "tool_proposed", **event})
        if not tool_calls and (text := message_text(getattr(message, "content", None))):
            events.append(
                {
                    "event": "agent_message",
                    "thread_id": thread_id,
                    "message": text,
                    "environment": environment,
                }
            )

    for interrupt_value in chunk.get("__interrupt__", ()):
        event = event_for_interrupt(thread_id, interrupt_value, environment)
        if event:
            events.append({"event": "approval_required", **event})

    for message in chunk.get("tools", {}).get("messages", []):
        if not isinstance(message, ToolMessage):
            continue
        metadata = TOOLS.get(message.name or "")
        payload = parse_tool_content(message.content)
        if metadata and payload.get("blocked"):
            events.append(
                {
                    "event": "blocked",
                    "thread_id": thread_id,
                    "tool": message.name,
                    "risk": metadata["risk"].value,
                    "description": metadata["description"],
                    "schema": metadata["schema"],
                    "args": {"customer_id": payload.get("customer_id")},
                    "message": payload.get("reason"),
                    "environment": environment,
                }
            )
            continue
        events.append(
            {
                "event": "tool_completed",
                "thread_id": thread_id,
                "tool": message.name,
                "result": payload,
            }
        )

    return events


def sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


app = FastAPI(title="Production Agent HITL Guardrails")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/agent/run")
async def run_agent(request: AgentRequest) -> StreamingResponse:
    if not os.getenv("OPENAI_API_KEY"):
        raise HTTPException(
            status_code=500,
            detail="OPENAI_API_KEY is required to run the LangChain agent.",
        )

    async def stream():
        thread_id = str(uuid.uuid4())
        THREADS[thread_id] = {
            "environment": request.environment,
            "user_role": request.user_role,
        }
        agent = build_agent(environment=request.environment, user_role=request.user_role)

        yield sse(
            "agent_started",
            {
                "thread_id": thread_id,
                "message": "Planning requested action.",
                "environment": request.environment,
            },
        )
        await asyncio.sleep(0.1)

        for chunk in agent.stream(
            {"messages": [{"role": "user", "content": request.prompt}]},
            config=thread_config(thread_id),
            stream_mode="updates",
        ):
            for event in events_from_chunk(thread_id, chunk, request.environment):
                event_name = event.pop("event")
                yield sse(event_name, event)
                if event_name in {"approval_required", "blocked"}:
                    return

    return StreamingResponse(stream(), media_type="text/event-stream")


@app.post("/api/agent/approval", response_model=ApprovalResponse)
def resolve_approval(request: ApprovalRequest) -> ApprovalResponse:
    context = THREADS.get(request.thread_id)
    if not context:
        raise HTTPException(status_code=404, detail="Unknown thread_id")

    decision: dict[str, Any]
    if request.approved:
        decision = {"type": "approve"}
    else:
        decision = {
            "type": "reject",
            "message": request.comment or "Human reviewer rejected the action.",
        }

    agent = build_agent(environment=context["environment"], user_role=context["user_role"])
    events: list[dict[str, Any]] = []
    result: dict[str, Any] | None = None
    for chunk in agent.stream(
        Command(resume={"decisions": [decision]}),
        config=thread_config(request.thread_id),
        stream_mode="updates",
    ):
        chunk_events = events_from_chunk(request.thread_id, chunk, context["environment"])
        events.extend(chunk_events)
        for event in chunk_events:
            if event.get("event") == "tool_completed" and isinstance(event.get("result"), dict):
                result = event["result"]

    return ApprovalResponse(
        event="approval_executed" if request.approved else "approval_rejected",
        thread_id=request.thread_id,
        status="completed" if request.approved else "rejected",
        message=(
            "Approved operation executed."
            if request.approved
            else request.comment or "Human reviewer rejected the action."
        ),
        result=result,
        events=events,
    )
