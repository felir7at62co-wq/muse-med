"""带编号的划拨 / 收回（`POST /v2/budget/transfers`）：同一个编号只动一次钱。"""
from __future__ import annotations

import threading

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app import auth  # noqa: F401 登录的表要先进 metadata，`db` 夹具才会建

ADMIN, LEAD, MEMBER, OTHER = 1, 2, 3, 4
RID = "r" * 24


@pytest.fixture()
def org(db, monkeypatch):
    """管理员 1；大组长 2（余额 100 积分）带组员 3；另一组的 4。通知只记录不发。"""
    from app import access, budget, notify
    from app.db import BudgetPool, UserBudget
    with db() as s:
        for uid, role, boss in ((LEAD, "大组长", ADMIN), (MEMBER, "生成师", LEAD), (OTHER, "生成师", ADMIN)):
            s.add(UserBudget(user_id=uid, name=f"成员{uid}", org_role=role, manager_id=boss, active=1))
            s.add(BudgetPool(pool_id=f"u:{uid}", balance_fen=10_000 if uid == LEAD else 0))
        s.commit()
    sent: list[tuple] = []
    monkeypatch.setattr(notify, "on_direct_grant", lambda uid, fen, who: sent.append(("direct", uid, fen)))
    monkeypatch.setattr(notify, "on_leader_grant", lambda uid, fen, who: sent.append(("leader", uid, fen)))

    def login(uid: int | None) -> None:
        access.set_current_user(None if uid is None else
                                {"id": uid, "username": f"u{uid}", "role": "admin" if uid == ADMIN else "user"})

    login(ADMIN)
    budget.ensure_admin_roots()
    yield type("Org", (), {"login": staticmethod(login), "sent": sent, "db": staticmethod(db)})
    login(None)


def fen(org, uid: int) -> int:
    from app.db import BudgetPool
    with org.db() as s:
        p = s.get(BudgetPool, f"u:{uid}")
        return int(p.balance_fen) if p else 0


def rows(org, model) -> int:
    with org.db() as s:
        return s.query(model).count()


def body(**kw):
    from app.routers.budget import TransferIn
    return TransferIn(**{"request_id": RID, "kind": "grant", "user_id": MEMBER, "amount_fen": 200_000, **kw})


def test_the_same_number_moves_money_once_and_notifies_once(org):
    from app.db import BudgetLedger, BudgetTransfer, BudgetUnapproved
    from app.routers import budget as api
    first = api.transfer(body())
    assert (first["repeated"], first["available_fen"], first["amount_fen"]) == (False, 200_000, 200_000)
    again = api.transfer(body())
    assert again["repeated"] is True
    assert {k: v for k, v in again.items() if k != "repeated"} == {k: v for k, v in first.items() if k != "repeated"}
    assert fen(org, MEMBER) == 200_000
    assert (rows(org, BudgetLedger), rows(org, BudgetTransfer)) == (1, 1)
    with org.db() as s:
        assert int(s.get(BudgetUnapproved, MEMBER).fen) == 200_000
    assert org.sent == [("direct", MEMBER, 200_000)]


def test_a_number_used_for_another_transfer_is_refused(org):
    from app.routers import budget as api
    api.transfer(body())
    for other in ({"amount_fen": 1}, {"user_id": OTHER}, {"kind": "revoke"}):
        with pytest.raises(HTTPException) as e:
            api.transfer(body(**other))
        assert e.value.status_code == 409
    org.login(LEAD)
    with pytest.raises(HTTPException) as e:
        api.transfer(body())
    assert e.value.status_code == 409
    assert (fen(org, MEMBER), fen(org, OTHER)) == (200_000, 0)


def test_only_the_person_who_sent_a_number_can_look_it_up(org):
    from app.routers import budget as api
    assert api.get_transfer(RID) == {"found": False, "transfer": None}
    api.transfer(body())
    assert api.get_transfer(RID)["transfer"]["available_fen"] == 200_000
    org.login(LEAD)
    assert api.get_transfer(RID) == {"found": False, "transfer": None}
    org.login(None)
    with pytest.raises(HTTPException) as e:
        api.get_transfer(RID)
    assert e.value.status_code == 401


def test_concurrent_requests_with_one_number_move_money_once(org):
    from app.db import BudgetLedger
    from app.routers import budget as api
    start, results, errors = threading.Barrier(6), [], []

    def send():
        org.login(ADMIN)
        start.wait()
        try:
            results.append(api.transfer(body()))
        except Exception as e:  # noqa: BLE001 SQLite 写锁冲突可能让某一次失败，但不能多划
            errors.append(e)

    threads = [threading.Thread(target=send) for _ in range(6)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert results and sum(not r["repeated"] for r in results) == 1, errors
    assert fen(org, MEMBER) == 200_000
    assert rows(org, BudgetLedger) == 1


def test_a_failed_transfer_leaves_no_number_behind(org):
    from app.db import BudgetLedger, BudgetTransfer
    from app.routers import budget as api
    org.login(LEAD)
    with pytest.raises(HTTPException) as e:
        api.transfer(body(amount_fen=10_001))
    assert (e.value.status_code, "余额不足" in e.value.detail) == (400, True)
    with pytest.raises(HTTPException):
        api.transfer(body(user_id=OTHER, amount_fen=100))
    with pytest.raises(HTTPException):
        api.transfer(body(user_id=LEAD, amount_fen=100))
    assert (rows(org, BudgetLedger), rows(org, BudgetTransfer), fen(org, LEAD)) == (0, 0, 10_000)
    # 编号没有用掉：换成够的金额还能用
    assert api.transfer(body(amount_fen=10_000))["repeated"] is False
    assert (fen(org, LEAD), fen(org, MEMBER)) == (0, 10_000)
    # 余额花光之后重发同一笔，答的是那一笔，不是"余额不足"
    assert api.transfer(body(amount_fen=10_000))["repeated"] is True
    assert org.sent == [("leader", MEMBER, 10_000)]


def test_a_failure_while_recording_rolls_everything_back(org, monkeypatch):
    from app import budget
    from app.db import BudgetLedger, BudgetTransfer, BudgetUnapproved

    def broken(*_a, **_k):
        raise RuntimeError("disk full")

    monkeypatch.setattr(budget, "_record_transfer", broken)
    with pytest.raises(RuntimeError):
        budget.transfer(RID, "grant", MEMBER, 500)
    assert fen(org, MEMBER) == 0
    assert (rows(org, BudgetLedger), rows(org, BudgetTransfer), rows(org, BudgetUnapproved)) == (0, 0, 0)


def test_revoke_is_numbered_too_and_never_goes_below_zero(org):
    from app.routers import budget as api
    api.transfer(body(amount_fen=500))
    back = "b" * 20
    assert api.transfer(body(request_id=back, kind="revoke", amount_fen=300))["available_fen"] == 200
    assert api.transfer(body(request_id=back, kind="revoke", amount_fen=300))["repeated"] is True
    with pytest.raises(HTTPException) as e:
        api.transfer(body(request_id="c" * 20, kind="revoke", amount_fen=300))
    assert e.value.status_code == 400
    assert fen(org, MEMBER) == 200
    assert [kind for kind, *_ in org.sent] == ["direct"]


def test_people_without_credit_account_or_rights_are_refused(org):
    from app.routers import budget as api
    with pytest.raises(HTTPException) as e:
        api.transfer(body(user_id=1_000_001))
    assert (e.value.status_code, "还没有积分账户" in e.value.detail) == (400, True)
    org.login(MEMBER)
    with pytest.raises(HTTPException) as e:
        api.transfer(body(user_id=OTHER))
    assert e.value.status_code == 403


def test_the_request_is_checked_before_anything_else():
    for bad in ({"request_id": "short"}, {"request_id": "x" * 65}, {"request_id": "bad id with spaces"}, {"kind": "spend"},
                {"amount_fen": 0}, {"amount_fen": -5}, {"amount_fen": 1.5}, {"amount_fen": "100"}, {"amount_fen": 1_000_000_001}):
        with pytest.raises(ValidationError):
            body(**bad)


def test_the_existing_unnumbered_calls_still_work(org):
    from app import budget
    from app.db import BudgetTransfer
    assert budget.grant_to_member(MEMBER, 12.34)["available_fen"] == 1234
    assert budget.revoke_from_member(MEMBER, 2.34)["available_fen"] == 1000
    assert rows(org, BudgetTransfer) == 0
