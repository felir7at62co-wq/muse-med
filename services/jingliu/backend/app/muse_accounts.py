"""Muse 账号 → 镜流用户：查对应关系，没有就自动开通（2026-11-24）。

用户的裁定：「只要有 Muse 账号的就开通」——Muse 账号第一次登录镜流，就给他开通镜流账号：
角色 user，积分从 0 起。进不进组、分多少积分由管理员在镜流的组织 / 积分页里做。

## 两处来源，文件优先

1. 绑定文件（`MUSE_WORKBENCH_BINDINGS`，登录适配 `app/muse_login.py` 读的同一份）：
   管理员人工核对过的对应关系，可以把 Muse 账号对到已有的老账号。镜流进程只读。
2. `muse_accounts` 表：自动开通的。

文件读不了或内容不对时**不开通**、直接报 503：那时不知道这个人是不是已经被人工绑到别的账号上，
贸然开一个新的就是一人两号。

文件把某个自动开通的镜流用户绑给了另一个 Muse 账号之后，原来那个 Muse 账号不再进这个用户
（403）：一个镜流用户只归一个 Muse 账号，归谁以文件为准。

## 什么时候开通

登录适配的两个入口（`/v2/auth/muse/internal-session`、`/v2/auth/muse/exchange`）在绑定文件里
找不到这个 Muse 账号时调 `resolve_or_provision`。总开关 `FW_MUSE_AUTO_PROVISION` 关着时不开通，
已经开通的人照常登录。

开通 = 一个事务里写三行：`known_users`（镜流的用户名录，签发会话要它）、`muse_accounts`、
个人池 `u:<id>`（余额 0）。不建积分账户（`user_budget`）：没被拉进组的人照旧是「无积分账户」，
积分闸门（`FW_BUDGET_ENFORCED`）开着时提交生成会被拦下、提示他找组长。

## 编号

自动开通的镜流用户 id 从 `AUTO_USER_ID_BASE` 往上排，避开剧本平台时期的老编号——以后管理员
要把某人人工绑回他的老账号时不会撞号。绑定文件、用户名录、积分账户、个人池里已经用到的
编号都跳过：新账号不会接到别人的名字或积分。

## 并发

同一个账号几个请求同时到：两个唯一键（Muse 账号、镜流用户 id）让后提交的那个失败，回滚后
重新查，查到的就是先提交的那一个。两个人同时开通算出同一个编号时，后提交的换下一个编号。
"""
from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError

from .auth import KnownUser
from .budget import MEMBER_PREFIX
from .config import get_settings
from .db import BudgetPool, MuseAccount, UserBudget, get_session, iso_now

log = logging.getLogger(__name__)

#: 自动开通的镜流用户 id 从这里往上排。
AUTO_USER_ID_BASE = 1_000_000

#: 开通时最多重试几次（每次失败都是被并发的另一次抢先，重查即可）。
_ATTEMPTS = 5

_MUSE_USER = re.compile(r"[A-Za-z0-9_-]{1,64}")


class AccountError(Exception):
    """对应关系查不了或不能用。登录适配把 `status` 与 `message` 原样回给调用方。"""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def valid_muse_user(muse_user) -> bool:
    return isinstance(muse_user, str) and bool(_MUSE_USER.fullmatch(muse_user))


# ---------------------------------------------------------------------------
# 绑定文件（只读）
# ---------------------------------------------------------------------------

class _DuplicateKey(ValueError):
    pass


def _unique_pairs(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise _DuplicateKey
        out[key] = value
    return out


def read_bindings() -> dict[str, int]:
    """`{Muse 账号: 镜流用户}`。文件读不了或内容不对时抛 503：认错人比停下更糟。"""
    raw = os.environ.get("MUSE_WORKBENCH_BINDINGS", "")
    if not raw:
        raise AccountError(503, "bindings_unconfigured", "镜流没有配置 Muse 账号绑定文件")
    try:
        data = json.loads(Path(raw).read_text(encoding="utf-8"), object_pairs_hook=_unique_pairs)
    except _DuplicateKey:
        data = None                              # 同一个键写了两次：按内容不对处理
    except (OSError, ValueError) as error:
        log.error("[muse-accounts] 读不了绑定文件 %s（%s）", raw, type(error).__name__)
        raise AccountError(503, "bindings_unreadable", "读不了 Muse 账号绑定文件") from None
    users = data.get("users") if isinstance(data, dict) else None
    issuer = os.environ.get("MUSE_WORKBENCH_ISSUER", "")
    if (not isinstance(users, dict)
            or any(not key.strip() or type(owner) is not int or owner <= 0 for key, owner in users.items())
            or len(set(users.values())) != len(users)
            or (issuer and data.get("issuer") != issuer)):
        raise AccountError(503, "bindings_invalid", "Muse 账号绑定文件内容不对")
    return users


# ---------------------------------------------------------------------------
# 查与开通
# ---------------------------------------------------------------------------

def _placeholder(muse_user: str) -> str:
    return f"muse-{muse_user[:12]}"


def _clean_name(username: str | None, muse_user: str) -> str:
    name = re.sub(r"[\x00-\x1f\x7f]", "", username or "").strip()[:64]
    return name or _placeholder(muse_user)


def _next_user_id(s, taken_by_file: set[int]) -> int:
    candidate = max(AUTO_USER_ID_BASE,
                    int(s.query(func.max(MuseAccount.user_id)).scalar() or 0),
                    int(s.query(func.max(KnownUser.user_id)).scalar() or 0)) + 1
    while (candidate in taken_by_file or s.get(UserBudget, candidate) is not None
           or s.get(BudgetPool, f"{MEMBER_PREFIX}{candidate}") is not None):
        candidate += 1
    return candidate


def _refresh_name(s, row: MuseAccount, username: str | None) -> None:
    """开通时没拿到用户名、只有占位名的，之后拿到真名就补上；已有真名的不改。"""
    placeholder = _placeholder(row.muse_user)
    name = _clean_name(username, row.muse_user)
    if name == placeholder or (row.username or placeholder) != placeholder:
        return
    row.username = name
    known = s.get(KnownUser, row.user_id)
    if known is not None and known.username in ("", placeholder):
        known.username = name
        if not known.display_name or known.display_name == placeholder:
            known.display_name = name
    s.commit()


def resolve(muse_user: str, *, provision: bool = False, username: str | None = None) -> int | None:
    """这个 Muse 账号对应哪个镜流用户；没有时返回 None。

    `provision=True` 时没有就开通（总开关关着时不开通）。`username` 是 Muse 用户名，
    用作新账号的名字，也用来把已开通账号的占位名换成真名。
    """
    if not valid_muse_user(muse_user):
        raise AccountError(400, "bad_muse_user", "muse_user 要是 Muse 账号 id（字母、数字、_、-，最长 64）")
    bound = read_bindings()
    if muse_user in bound:
        return bound[muse_user]
    taken_by_file = set(bound.values())
    with get_session() as s:
        row = s.get(MuseAccount, muse_user)
        if row is not None:
            uid = int(row.user_id)
            if uid in taken_by_file:
                raise AccountError(403, "account_rebound", "这个镜流账号已由管理员绑定给另一个 Muse 账号，请联系管理员")
            _refresh_name(s, row, username)
            return uid
    if not (provision and get_settings().muse_auto_provision):
        return None
    return _provision(muse_user, username, taken_by_file)


def _provision(muse_user: str, username: str | None, taken_by_file: set[int]) -> int:
    name = _clean_name(username, muse_user)
    for _attempt in range(_ATTEMPTS):
        with get_session() as s:
            row = s.get(MuseAccount, muse_user)
            if row is not None:
                return int(row.user_id)          # 并发的另一次已经开好了
            uid = _next_user_id(s, taken_by_file)
            now = iso_now()
            s.add(MuseAccount(muse_user=muse_user, user_id=uid, username=name, created_at=now))
            s.add(KnownUser(user_id=uid, username=name, display_name=name, role="user"))
            s.add(BudgetPool(pool_id=f"{MEMBER_PREFIX}{uid}", label=name, balance_fen=0,
                             created_at=now, updated_at=now))
            try:
                s.commit()
            except IntegrityError:
                s.rollback()
                continue
        log.info("[muse-accounts] 自动开通：Muse 账号 %s → 镜流用户 %s", muse_user, uid)
        return uid
    raise AccountError(503, "provision_conflict", "同时开通的账号太多，请稍后再试")


def resolve_or_provision(muse_user: str, username: str | None = None) -> int | None:
    """给登录适配用：这个 Muse 账号进镜流时用哪个镜流用户，没有就开通。

    返回 None = 总开关关着、又没有对应（登录适配据此回 403）。绑定文件有问题、Muse 账号 id
    不合规、或对应的镜流用户已被文件绑给别人时抛 `AccountError`。
    """
    return resolve(muse_user, provision=True, username=username)
