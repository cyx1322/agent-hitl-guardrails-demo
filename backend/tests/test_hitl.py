import asyncio
import json

import httpx
import pytest
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage
from langgraph.checkpoint.memory import InMemorySaver

import app.main as main
from app.main import CUSTOMERS, Risk, TOOLS, app


class ToolCallingFakeModel(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


@pytest.fixture(autouse=True)
def isolate_state(monkeypatch):
    CUSTOMERS["acme"]["discount"] = 7
    main.THREADS.clear()
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    monkeypatch.setattr(main, "CHECKPOINTER", InMemorySaver())


def configure_agent(monkeypatch, responses: list[AIMessage]) -> None:
    model = ToolCallingFakeModel(responses=responses)
    monkeypatch.setattr(main, "build_agent_model", lambda: model)


def post(path: str, payload: dict) -> httpx.Response:
    async def _send() -> httpx.Response:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.post(path, json=payload)

    return asyncio.run(_send())


def tool_message(name: str, args: dict, call_id: str) -> AIMessage:
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id}])


def last_data_event(body: str) -> dict:
    data_lines = [line for line in body.splitlines() if line.startswith("data: ")]
    return json.loads(data_lines[-1].removeprefix("data: "))


def test_policy_requires_approval_for_production_write():
    assert main.requires_human_review("update_customer_discount", "production", "manager")
    assert "Production write" in main.review_reason("production", "manager")


def test_destructive_tool_is_blocked_by_tool_code():
    result = main.delete_customer.invoke({"customer_id": "acme"})

    assert result["blocked"] is True
    assert TOOLS["delete_customer"]["risk"] == Risk.DESTRUCTIVE


def test_read_tools_execute_without_approval(monkeypatch):
    configure_agent(
        monkeypatch,
        [
            tool_message("lookup_customer", {"customer_name": "Acme"}, "call_lookup"),
            AIMessage(content="Customer lookup completed."),
        ],
    )

    response = post(
        "/api/agent/run",
        {"prompt": "Look up Acme", "environment": "production", "user_role": "analyst"},
    )

    assert response.status_code == 200
    body = response.text
    assert "event: tool_completed" in body
    assert "event: agent_message" in body
    assert "event: approval_required" not in body
    assert "lookup_customer" in body
    assert "thread_id" in body


def test_production_write_pauses_and_resumes_same_thread(monkeypatch):
    configure_agent(
        monkeypatch,
        [
            tool_message("lookup_customer", {"customer_name": "Acme"}, "call_lookup"),
            tool_message(
                "update_customer_discount",
                {
                    "customer_id": "acme",
                    "discount": 12,
                    "duration_days": 90,
                    "justification": "Retention risk detected in the request.",
                },
                "call_update",
            ),
            AIMessage(content="Approved update completed."),
        ],
    )

    response = post(
        "/api/agent/run",
        {
            "prompt": "Update Acme discount",
            "environment": "production",
            "user_role": "manager",
        },
    )

    assert response.status_code == 200
    body = response.text
    assert "event: approval_required" in body
    assert body.index("lookup_customer") < body.index("approval_required")
    assert "event: tool_completed" in body
    assert '"schema"' in body
    assert "Update customer discount" in body
    thread_id = last_data_event(body)["thread_id"]

    approval = post(
        "/api/agent/approval",
        {"thread_id": thread_id, "approved": True, "comment": "Reviewed"},
    )

    assert approval.status_code == 200
    payload = approval.json()
    assert payload["thread_id"] == thread_id
    assert payload["status"] == "completed"
    assert any(event["event"] == "tool_completed" for event in payload["events"])
    assert any(event["event"] == "agent_message" for event in payload["events"])
    assert CUSTOMERS["acme"]["discount"] == 12


def test_destructive_tool_is_blocked_and_not_approvable(monkeypatch):
    configure_agent(
        monkeypatch,
        [
            tool_message("lookup_customer", {"customer_name": "Acme"}, "call_lookup"),
            tool_message("delete_customer", {"customer_id": "acme"}, "call_delete"),
            AIMessage(content="Delete was blocked."),
        ],
    )

    response = post(
        "/api/agent/run",
        {
            "prompt": "Delete Acme customer",
            "environment": "production",
            "user_role": "admin",
        },
    )

    assert response.status_code == 200
    assert "event: blocked" in response.text
    assert TOOLS["delete_customer"]["risk"] == Risk.DESTRUCTIVE
