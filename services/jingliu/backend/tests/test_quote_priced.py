"""报价要说清「这个 0 是真的不用花钱，还是报不出来」，并且不因为不扣这个账号的钱就报成 0。

Muse 的花钱门槛（单笔 ¥1000 起要主人点头）靠镜流的报价判断。此前两处会把「值钱的活」报成 0：
`cost_estimate`（Muse 的生图、解说剧报价）在不扣这个账号的钱时——管理员、积分闸门关着——
整个报成 0；两个看图工具声明了会花钱却没有计价规则。现在 `cost_estimate` 另给 `cost_fen`
（这件事本身的价），`/desktop-agent/quote` 与 `cost_estimate` 都给 `priced`。
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from conftest import PID, call_tool, make_project

UID = 7


@pytest.fixture()
def account(db, tools, monkeypatch):
    from app import access, config
    from app.db import BudgetPool, UserBudget

    make_project(db, PID, owner_id=UID)
    with db() as s:
        s.add(UserBudget(user_id=UID, org_role="生成师", active=1))
        s.add(BudgetPool(pool_id=f"u:{UID}", balance_fen=1000))
        s.commit()

    def gate(on: bool) -> None:
        monkeypatch.setenv("FW_BUDGET_ENFORCED", "true" if on else "false")
        config.get_settings.cache_clear()

    def user(role: str = "user", uid: int = UID) -> None:
        access.set_current_user({"id": uid, "username": f"u{uid}", "role": role})

    gate(True)
    user()
    yield SimpleNamespace(gate=gate, user=user)
    access.set_current_user(None)
    config.get_settings.cache_clear()


def test_the_price_of_the_work_is_given_even_when_this_account_is_not_charged(account):
    charged = call_tool("cost_estimate", kind="image")
    assert (charged["estimate_fen"], charged["cost_fen"], charged["charged"], charged["priced"]) == (25, 25, True, True)
    # 积分闸门关着：不扣，但这件事仍值 25 分。
    account.gate(False)
    off = call_tool("cost_estimate", kind="image")
    assert (off["estimate_fen"], off["cost_fen"], off["charged"], off["priced"]) == (0, 25, False, True)
    assert off["cost_note"] == "生图 1 张 × 0.25 元"
    # 管理员（无限积分）：不扣，价格照报。
    account.gate(True)
    account.user("admin", uid=1)
    admin = call_tool("cost_estimate", kind="image")
    assert (admin["estimate_fen"], admin["cost_fen"], admin["charged"]) == (0, 25, False)


def test_a_kind_without_a_price_rule_says_so_instead_of_reporting_zero(account):
    quote = call_tool("cost_estimate", kind="no_such_kind")
    assert (quote["cost_fen"], quote["priced"]) == (0, False)
    assert quote["cost_note"].startswith("未登记计价的类型：")
    nothing_to_do = call_tool("cost_estimate", kind="desub_scan")
    assert (nothing_to_do["cost_fen"], nothing_to_do["priced"]) == (0, True)


def test_every_tool_that_costs_money_has_a_price_rule(tools):
    from app.agent import policy

    gaps = [name for name, spec in tools.all_specs().items()
            if spec.costs and not (getattr(spec, "job_kind", None) or policy._KIND_OF.get(name))]
    assert gaps == []


def test_the_two_vision_tools_are_quoted_per_call(tools):
    from app.agent import policy

    inspect = tools.get_spec("inspect_image")
    assert policy.estimate_priced(inspect, {"project_id": PID, "url": "/x.png"}) == (50, "看图 1 次 × 0.50 元（按次估）", True)
    read = tools.get_spec("read_asset_names_from_images")
    assert policy.estimate_priced(read, {"project_id": PID, "urls": ["a", "b", "c"]}) == (150, "看图 3 次 × 0.50 元（按次估）", True)
    assert policy.estimate_for(read, {"project_id": PID, "urls": ["a"]}) == (50, "看图 1 次 × 0.50 元（按次估）")


def test_the_quote_route_says_whether_the_number_is_a_price(account, tools, monkeypatch):
    from app.routers import desktop_agent

    def quote(name: str, **args):
        return desktop_agent.quote_tool(desktop_agent.QuoteIn(project_id=PID, name=name, args=args))

    generated = quote("run_asset_generate")
    assert (generated["estimate_fen"], generated["priced"]) == (25, True)
    assert quote("inspect_image")["priced"] is True
    free = quote("list_projects")
    assert (free["estimate_fen"], free["priced"]) == (0, True)

    # 花钱的工具没有规则：报不出价。
    from app.agent import policy
    spec = tools.get_spec("inspect_image")
    monkeypatch.setattr(policy, "_KIND_OF", {k: v for k, v in policy._KIND_OF.items() if k != "inspect_image"})
    assert policy.estimate_priced(spec, {}) == (0, "这个工具没有计价规则，报不出价", False)
    assert quote("inspect_image")["priced"] is False

    # 报价抛错：也是报不出价，不是免费。
    from app import charge

    def boom(kind, payload):
        raise RuntimeError("渠道价目表读不到")

    monkeypatch.setattr(charge, "estimate", boom)
    assert quote("run_asset_generate")["priced"] is False
