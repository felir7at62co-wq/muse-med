"""一个人的流水（`budget.account`，`GET /v2/budget/users/{id}`）带上每笔预扣和结算所属的任务编号。

没有任务的流水（划拨、同步扣费）返回 `job_id: null`，不是空串，也不是 0。
"""
from __future__ import annotations

import pytest

from app import auth  # noqa: F401 登录的表要先进 metadata，`db` 夹具才会建

UID = 7
POOL = f"u:{UID}"


@pytest.fixture()
def me(db):
    """没有上级的账户 7，以本人身份登录；流水按给定的 (时间, 类型, 金额, 任务) 写入。"""
    from app import access
    from app.db import BudgetLedger, BudgetPool, UserBudget
    with db() as s:
        s.add(UserBudget(user_id=UID, name="成员7", org_role="生成师", manager_id=None, active=1))
        s.add(BudgetPool(pool_id=POOL, balance_fen=0))
        s.commit()

    def write(*entries: tuple[str, str, int, str | None]) -> None:
        with db() as s:
            for index, (ts, entry, amount, job) in enumerate(entries):
                s.add(BudgetLedger(id=f"row{index}", ts=ts, pool_id=POOL, user_id=UID, entry=entry,
                                   amount=amount, job_id=job, note="n"))
            s.commit()

    access.set_current_user({"id": UID, "username": f"u{UID}", "role": "user"})
    yield write
    access.set_current_user(None)


def test_each_hold_and_settlement_names_its_job(me):
    from app import budget
    me(("2026-11-25T10:00:00+00:00", "grant", 1000, None),
       ("2026-11-25T10:01:00+00:00", "hold", -400, "job1"),
       ("2026-11-25T10:02:00+00:00", "settle", 100, "job1"),
       ("2026-11-25T10:03:00+00:00", "spend", -50, None))
    ledger = budget.account(UID)["ledger"]
    assert [(row["entry"], row["amount_fen"], row["job_id"]) for row in ledger] == [
        ("spend", -50, None), ("settle", 100, "job1"), ("hold", -400, "job1"), ("grant", 1000, None)]
