"""Muse 账号第一次登录镜流时自动开通镜流账号（2026-11-24，用户裁定「只要有 Muse 账号的就开通」）。

开通写三行：镜流用户名录、对应关系、余额 0 的个人池。管理员的绑定文件只读、优先；
文件坏了不开通。最后几条用登录适配原本的装配函数建应用，测新账号从两个登录入口拿到会话。
"""
from __future__ import annotations

import json
import threading
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import muse_accounts, muse_login
from app.auth import KnownUser, verify_session
from app.db import BudgetPool, MuseAccount, UserBudget
from app.muse_accounts import AUTO_USER_ID_BASE as BASE
from conftest import configure_muse_login

ISSUER = "https://muse.example"
SECRET = "s" * 43
FILE_BOUND, NEW, NEW2 = "a1b2c3d4e5f60718", "0011223344556677", "8899aabbccddeeff"
PLACEHOLDER = f"muse-{NEW[:12]}"


@pytest.fixture()
def env(db, tmp_path, monkeypatch):
    """一份只绑了 `FILE_BOUND` 的绑定文件；`bind` 重写它。"""
    from app.config import get_settings
    bindings = tmp_path / "jingliu.json"
    monkeypatch.setenv("MUSE_WORKBENCH_BINDINGS", str(bindings))
    monkeypatch.setenv("MUSE_WORKBENCH_ISSUER", ISSUER)
    monkeypatch.setattr(get_settings(), "muse_auto_provision", True)
    monkeypatch.setattr(get_settings(), "admin_user_ids", "")

    def bind(users: dict, issuer: str = ISSUER) -> None:
        bindings.write_text(json.dumps({"issuer": issuer, "users": users}), encoding="utf-8")

    bind({FILE_BOUND: 10001})
    return SimpleNamespace(db=db, bindings=bindings, bind=bind)


def _rows(db) -> dict:
    with db() as s:
        return {
            "accounts": sorted((r.muse_user, r.user_id, r.username) for r in s.query(MuseAccount).all()),
            "known": sorted((r.user_id, r.username, r.display_name, r.role) for r in s.query(KnownUser).all()),
            "pools": sorted((r.pool_id, r.balance_fen) for r in s.query(BudgetPool).all()),
            "budget": s.query(UserBudget).count(),
        }


def _nothing_opened(db) -> bool:
    rows = _rows(db)
    return rows["accounts"] == [] and rows["known"] == [] and rows["pools"] == []


# ---------------------------------------------------------------------------
# 查与开通
# ---------------------------------------------------------------------------

def test_startup_adds_the_accounts_table_to_a_database_that_lacks_it(env):
    """已上线的库里没有这张表：启动时的 `init_db()` 自己建，不用手工跑 SQL。"""
    from sqlalchemy import inspect

    from app import db as _db
    MuseAccount.__table__.drop(_db.engine)
    assert "muse_accounts" not in inspect(_db.engine).get_table_names()
    _db.init_db()
    assert "muse_accounts" in inspect(_db.engine).get_table_names()
    assert muse_accounts.resolve_or_provision(NEW, "林晨") == BASE + 1


def test_first_sign_in_opens_an_account_with_zero_credit(env):
    assert muse_accounts.resolve_or_provision(NEW, "林晨") == BASE + 1
    assert muse_accounts.resolve_or_provision(NEW2, "沈母") == BASE + 2
    rows = _rows(env.db)
    assert rows["accounts"] == [(NEW, BASE + 1, "林晨"), (NEW2, BASE + 2, "沈母")]
    assert rows["known"] == [(BASE + 1, "林晨", "林晨", "user"), (BASE + 2, "沈母", "沈母", "user")]
    assert rows["pools"] == [(f"u:{BASE + 1}", 0), (f"u:{BASE + 2}", 0)]
    assert rows["budget"] == 0                       # 不建积分账户：进组、划拨由管理员做


def test_second_sign_in_returns_the_same_user(env):
    uid = muse_accounts.resolve_or_provision(NEW, "林晨")
    assert muse_accounts.resolve_or_provision(NEW, "林晨") == uid
    assert muse_accounts.resolve_or_provision(NEW) == uid
    assert muse_accounts.resolve(NEW) == uid
    rows = _rows(env.db)
    assert len(rows["accounts"]) == len(rows["known"]) == len(rows["pools"]) == 1


def test_a_file_bound_account_is_never_provisioned(env):
    assert muse_accounts.resolve_or_provision(FILE_BOUND, "老账号") == 10001
    assert muse_accounts.resolve(FILE_BOUND, provision=True) == 10001
    assert _nothing_opened(env.db)


def test_file_binding_wins_and_new_ids_skip_numbers_the_file_uses(env):
    # 管理员把某人人工绑到一个自动编号段里的 id 上：自动开通跳过它
    env.bind({FILE_BOUND: 10001, "manual": BASE + 1})
    assert muse_accounts.resolve_or_provision(NEW, "林晨") == BASE + 2
    # 之后管理员又把这个人人工绑到他的老账号上：文件优先，不再开通别的
    env.bind({FILE_BOUND: 10001, NEW: 74111})
    assert muse_accounts.resolve_or_provision(NEW, "林晨") == 74111
    assert _rows(env.db)["accounts"] == [(NEW, BASE + 2, "林晨")]


def test_an_auto_account_the_file_gives_to_another_muse_account_is_refused(env):
    uid = muse_accounts.resolve_or_provision(NEW, "林晨")
    env.bind({FILE_BOUND: 10001, NEW2: uid})
    assert muse_accounts.resolve_or_provision(NEW2, "沈母") == uid
    with pytest.raises(muse_accounts.AccountError) as e:
        muse_accounts.resolve_or_provision(NEW, "林晨")
    assert (e.value.status, e.value.code) == (403, "account_rebound")
    assert _rows(env.db)["accounts"] == [(NEW, uid, "林晨")]        # 也不给他另开一个


def test_new_ids_skip_numbers_other_tables_already_use(env):
    with env.db() as s:
        s.add(KnownUser(user_id=BASE + 1, username="名录里已有", role="user"))
        s.add(UserBudget(user_id=BASE + 2, name="已有积分账户"))
        s.add(BudgetPool(pool_id=f"u:{BASE + 3}", balance_fen=500))
        s.commit()
    assert muse_accounts.resolve_or_provision(NEW, "林晨") == BASE + 4
    assert (f"u:{BASE + 4}", 0) in _rows(env.db)["pools"]


def test_only_asking_does_not_open_and_the_switch_stops_new_accounts(env, monkeypatch):
    from app.config import get_settings
    assert muse_accounts.resolve(NEW) is None                # 只查不开通
    uid = muse_accounts.resolve_or_provision(NEW2, "沈母")
    monkeypatch.setattr(get_settings(), "muse_auto_provision", False)
    assert muse_accounts.resolve_or_provision(NEW, "林晨") is None
    assert muse_accounts.resolve_or_provision(NEW2, "沈母") == uid     # 已开通的照常
    assert _rows(env.db)["accounts"] == [(NEW2, uid, "沈母")]


@pytest.mark.parametrize("content, code", [
    ("{not json", "bindings_unreadable"),
    (None, "bindings_unreadable"),                                              # 文件不存在
    ("[]", "bindings_invalid"),
    (json.dumps({"issuer": ISSUER}), "bindings_invalid"),
    (json.dumps({"issuer": ISSUER, "users": {FILE_BOUND: 0}}), "bindings_invalid"),
    (json.dumps({"issuer": ISSUER, "users": {FILE_BOUND: "10001"}}), "bindings_invalid"),
    (json.dumps({"issuer": ISSUER, "users": {FILE_BOUND: True}}), "bindings_invalid"),
    (json.dumps({"issuer": ISSUER, "users": {" ": 7}}), "bindings_invalid"),
    (json.dumps({"issuer": ISSUER, "users": {"a": 7, "b": 7}}), "bindings_invalid"),     # 两人绑到同一个用户
    (json.dumps({"issuer": "https://other.example", "users": {FILE_BOUND: 10001}}), "bindings_invalid"),
    ('{"issuer": "%s", "users": {"a": 7, "a": 8}}' % ISSUER, "bindings_invalid"),       # 同一个键写了两次
])
def test_a_broken_bindings_file_answers_503_and_opens_nothing(env, content, code):
    opened = muse_accounts.resolve_or_provision(NEW2, "沈母")      # 文件还好的时候开通的
    if content is None:
        env.bindings.unlink()
    else:
        env.bindings.write_text(content, encoding="utf-8")
    for muse_user in (NEW, NEW2, FILE_BOUND):                     # 新人、已开通的、文件里的，都不放行
        with pytest.raises(muse_accounts.AccountError) as e:
            muse_accounts.resolve_or_provision(muse_user, "林晨")
        assert (e.value.status, e.value.code) == (503, code)
    assert _rows(env.db)["accounts"] == [(NEW2, opened, "沈母")]


def test_no_bindings_file_configured_answers_503(env, monkeypatch):
    monkeypatch.delenv("MUSE_WORKBENCH_BINDINGS")
    with pytest.raises(muse_accounts.AccountError) as e:
        muse_accounts.resolve_or_provision(NEW, "林晨")
    assert (e.value.status, e.value.code) == (503, "bindings_unconfigured")
    assert _nothing_opened(env.db)


@pytest.mark.parametrize("bad", ["", " ", "带空格 的", "a/b", "a.b", NEW + "\n", "x" * 65, None, 7])
def test_bad_muse_ids_are_rejected(env, bad):
    with pytest.raises(muse_accounts.AccountError) as e:
        muse_accounts.resolve_or_provision(bad, "林晨")
    assert (e.value.status, e.value.code) == (400, "bad_muse_user")
    assert _nothing_opened(env.db)


def test_placeholder_name_is_replaced_by_the_real_one_once(env):
    uid = muse_accounts.resolve_or_provision(NEW)                 # 第一次登录没带用户名
    assert _rows(env.db)["accounts"] == [(NEW, uid, PLACEHOLDER)]
    assert _rows(env.db)["known"] == [(uid, PLACEHOLDER, PLACEHOLDER, "user")]
    muse_accounts.resolve_or_provision(NEW, " \x00 ")             # 清理后是空的名字不算真名
    assert _rows(env.db)["accounts"] == [(NEW, uid, PLACEHOLDER)]
    muse_accounts.resolve_or_provision(NEW, "林晨")                # 后来带上了
    assert _rows(env.db)["accounts"] == [(NEW, uid, "林晨")]
    assert _rows(env.db)["known"] == [(uid, "林晨", "林晨", "user")]
    muse_accounts.resolve_or_provision(NEW, "别人改的名")           # 真名不再被参数覆盖
    assert _rows(env.db)["accounts"] == [(NEW, uid, "林晨")]
    assert _rows(env.db)["known"] == [(uid, "林晨", "林晨", "user")]


def test_name_refresh_keeps_a_name_an_administrator_set(env):
    uid = muse_accounts.resolve_or_provision(NEW)
    with env.db() as s:
        s.get(KnownUser, uid).display_name = "管理员改的显示名"
        s.commit()
    muse_accounts.resolve_or_provision(NEW, "林晨")
    assert _rows(env.db)["known"] == [(uid, "林晨", "管理员改的显示名", "user")]


def test_simultaneous_first_sign_ins_open_one_account(env):
    results: list[int] = []
    errors: list[BaseException] = []
    start = threading.Barrier(8)

    def first_sign_in(name):
        try:
            start.wait()
            results.append(muse_accounts.resolve_or_provision(NEW, name))
        except BaseException as e:   # noqa: BLE001 — 线程里的失败要带回主线程断言
            errors.append(e)

    threads = [threading.Thread(target=first_sign_in, args=(f"并发{i}",)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == [] and len(set(results)) == 1 and len(results) == 8
    rows = _rows(env.db)
    assert len(rows["accounts"]) == 1 and len(rows["known"]) == 1 and len(rows["pools"]) == 1


def _commit_first(monkeypatch, rival: str, name: str) -> list[int]:
    """让 `rival` 的开通正好插在下一次开通算完编号、还没提交的当口。返回被抢的编号。"""
    real = muse_accounts._next_user_id
    raced: list[int] = []

    def next_id_while_someone_else_commits(s, taken):
        uid = real(s, taken)
        if not raced:
            raced.append(uid)
            muse_accounts._provision(rival, name, taken)
        return uid

    monkeypatch.setattr(muse_accounts, "_next_user_id", next_id_while_someone_else_commits)
    return raced


def test_a_first_sign_in_that_loses_the_race_for_its_own_account_gets_the_winner(env, monkeypatch):
    """同一个账号的两次第一次登录：后提交的撞唯一键，回滚后查到先提交的那一个。"""
    raced = _commit_first(monkeypatch, NEW, "先到的")
    assert muse_accounts.resolve_or_provision(NEW, "后到的") == BASE + 1 and raced == [BASE + 1]
    rows = _rows(env.db)
    assert rows["accounts"] == [(NEW, BASE + 1, "先到的")]
    assert rows["known"] == [(BASE + 1, "先到的", "先到的", "user")] and rows["pools"] == [(f"u:{BASE + 1}", 0)]


def test_racing_first_sign_ins_of_two_people_get_different_ids(env, monkeypatch):
    """两个人同时第一次登录，算出的下一个编号相同：后提交的撞唯一键，回滚后换下一个编号。"""
    raced = _commit_first(monkeypatch, NEW2, "沈母")
    uid = muse_accounts.resolve_or_provision(NEW, "林晨")
    assert (muse_accounts.resolve(NEW2), uid) == (BASE + 1, BASE + 2) and raced == [BASE + 1]
    rows = _rows(env.db)
    assert rows["known"] == [(BASE + 1, "沈母", "沈母", "user"), (BASE + 2, "林晨", "林晨", "user")]
    assert rows["pools"] == [(f"u:{BASE + 1}", 0), (f"u:{BASE + 2}", 0)]


def test_a_new_account_cannot_spend_until_an_administrator_adds_it_to_a_group(env):
    from app import budget, charge
    uid = muse_accounts.resolve_or_provision(NEW, "林晨")
    with pytest.raises(charge.InsufficientCredit) as e:
        charge._require_account(uid, 25)
    assert charge.NO_ACCOUNT_HINT in str(e.value)
    # 管理员在积分页的「无组」栏里看得到他，可以把他拉进组
    listed = [(p["user_id"], p["name"], p["in_org"], p["balance_fen"]) for p in budget._ungrouped({}, {})]
    assert listed == [(uid, "林晨", False, 0)]


# ---------------------------------------------------------------------------
# 从登录入口到会话
# ---------------------------------------------------------------------------

@pytest.fixture()
def api(env, tmp_path, monkeypatch):
    """只有 Muse 登录路由的镜流应用（共享主机模式），库是测试库。"""
    from app.config import get_settings
    monkeypatch.setattr(get_settings(), "auth_upstream", ISSUER)
    monkeypatch.setenv("MUSE_WORKBENCH_PUBLIC_ORIGIN", "https://jingliu.example")
    monkeypatch.setenv("MUSE_WORKBENCH_SECRET", SECRET)
    monkeypatch.setenv("MUSE_WORKBENCH_STATE_DB", str(tmp_path / "state.db"))
    monkeypatch.setenv("MUSE_WORKBENCH_SHARED_HOST", "1")
    monkeypatch.delenv("MUSE_WORKBENCH_PARENT_ORIGIN", raising=False)
    application = FastAPI()
    configure_muse_login(application, "jingliu")
    client = TestClient(application, raise_server_exceptions=False)

    def enter(sub, secret=SECRET, **extra):
        """共享主机入口验过 Muse 登录后发来的请求。"""
        return client.post("/v2/auth/muse/internal-session", json={"sub": sub, **extra},
                           headers={"Authorization": "Bearer " + secret})

    return SimpleNamespace(client=client, enter=enter)


def test_edge_sign_in_opens_the_account_and_issues_a_user_session(api, env):
    first = api.enter(NEW, username="林晨", company=True)
    assert first.status_code == 200, first.text
    session = first.json()
    assert session["user"] == {"id": BASE + 1, "username": "林晨", "display_name": "林晨", "role": "user"}
    assert verify_session(session["token"]) == session["user"]
    # 第二次登录是同一个人，角色不用管理员再确认
    again = api.enter(NEW, username="林晨", company=True)
    assert again.status_code == 200 and again.json()["user"] == session["user"]
    assert _rows(env.db)["accounts"] == [(NEW, BASE + 1, "林晨")]
    with env.db() as s:
        assert s.get(KnownUser, BASE + 1).last_login_at


def test_edge_sign_in_fills_in_the_name_it_did_not_have_at_first(api, env):
    assert api.enter(NEW).json()["user"]["username"] == PLACEHOLDER
    later = api.enter(NEW, username="林晨", company=True).json()["user"]
    assert (later["id"], later["username"], later["display_name"]) == (BASE + 1, "林晨", "林晨")


def test_edge_sign_in_of_a_file_bound_account_opens_nothing(api, env):
    with env.db() as s:
        s.add(KnownUser(user_id=10001, username="老账号", display_name="老账号", role="user"))
        s.commit()
    assert api.enter(FILE_BOUND, username="换了名字").json()["user"]["id"] == 10001
    assert _rows(env.db)["accounts"] == [] and _rows(env.db)["pools"] == []


def test_edge_sign_in_refusals_open_nothing(api, env, monkeypatch):
    from app.config import get_settings
    assert api.enter(NEW, secret="y" * 43, username="林晨", company=True).status_code == 403
    assert api.enter("带空格 的", username="林晨", company=True).status_code == 400
    monkeypatch.setattr(get_settings(), "muse_auto_provision", False)
    assert api.enter(NEW, username="林晨", company=True).status_code == 403
    monkeypatch.setattr(get_settings(), "muse_auto_provision", True)
    env.bindings.write_text("{not json", encoding="utf-8")
    assert api.enter(NEW, username="林晨", company=True).status_code >= 500
    assert _nothing_opened(env.db)


def test_exchange_sign_in_opens_the_account_and_issues_a_user_session(api, env, monkeypatch):
    """`/exchange`：桌面端嵌入页与工具连接走的入口，Muse 账号网关验完授权码后给出账号。"""
    class Gateway:
        def __init__(self, **settings): pass
        async def __aenter__(self): return self
        async def __aexit__(self, *args): pass
        async def post(self, url, headers, json):
            assert url == ISSUER + "/api/workbench-login/redeem" and json["audience"] == "jingliu"
            return SimpleNamespace(status_code=200, json=lambda: {"issuer": ISSUER, "sub": NEW, "username": "林晨"})

    monkeypatch.setattr(muse_login.httpx, "AsyncClient", Gateway)

    def exchange():
        attempt = api.client.post("/v2/auth/muse/challenge").json()
        return api.client.post("/v2/auth/muse/exchange", json={"requestId": attempt["requestId"], "code": "z" * 43})

    first = exchange()
    assert first.status_code == 200, first.text
    session = first.json()
    assert session["user"] == {"id": BASE + 1, "username": "林晨", "display_name": "林晨", "role": "user"}
    assert verify_session(session["token"]) == session["user"]
    assert exchange().json()["user"] == session["user"]
    # 两个入口进的是同一个账号
    assert api.enter(NEW, username="林晨", company=True).json()["user"] == session["user"]
    assert _rows(env.db)["accounts"] == [(NEW, BASE + 1, "林晨")]
