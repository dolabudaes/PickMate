from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, StringConstraints
from starlette.concurrency import run_in_threadpool

from ..accounts import (
    COOKIE_NAME, SESSION_AGE, Account, account_by_token, apply_rate_limit, digest,
    log_in, register_account, replace_credentials,
)
from ..config import production_mode, registration_open
from ..db import execute, one

router = APIRouter(prefix="/auth")

Username = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$")]
NewPassword = Annotated[str, Field(min_length=12, max_length=128)]
Password = Annotated[str, Field(min_length=1, max_length=128)]


class Credentials(BaseModel):
    username: Username
    password: Password


class Registration(Credentials):
    password: NewPassword


class Recovery(Registration):
    recovery_key: str = Field(min_length=43, max_length=43)


class PasswordChange(BaseModel):
    current_password: Password
    password: NewPassword


def request_token(request: Request) -> str:
    if getattr(request.state, "native_client", False):
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        return token if scheme.casefold() == "bearer" else ""
    return request.cookies.get(COOKIE_NAME, "")


def current_account(request: Request) -> Account:
    token = request_token(request)
    account = account_by_token(token) if len(token) == 43 else None
    if account is None:
        raise HTTPException(401, "Please sign in.")
    return account


async def authorize_session(request: Request) -> Account | None:
    if not production_mode():
        return None
    account = await run_in_threadpool(current_account, request)
    session_id = request.path_params.get("session_id")
    query_ids = request.query_params.getlist("session_id")
    if (session_id is not None and session_id != account.session_id) or any(
        value != account.session_id for value in query_ids
    ):
        raise HTTPException(403, "This workspace belongs to another account.")

    body = {}
    if session_id is None and request.method in {"POST", "PATCH", "PUT"} and await request.body():
        try:
            parsed = await request.json()
        except ValueError:
            raise HTTPException(422, "The request body must be JSON.")
        if isinstance(parsed, dict):
            body = parsed
        if "session_id" in body and body["session_id"] != account.session_id:
            raise HTTPException(403, "This workspace belongs to another account.")

    conversation_id = request.path_params.get("conversation_id") or body.get("conversation_id")
    if isinstance(conversation_id, str) and conversation_id:
        owned = await run_in_threadpool(
            one, "SELECT 1 FROM picki_conversations WHERE id=? AND session_id=?", (conversation_id, account.session_id),
        )
        if not owned:
            raise HTTPException(404, "Conversation not found.")

    if request.method == "POST" and request.scope["path"] in {
        "/picki/turn", "/picki/recommend", "/picki/update", "/picki/compare", "/picki/decide",
        "/picki/price-check", "/picki/product-question", "/agent/delegate", "/shopping-plans/draft",
    }:
        await run_in_threadpool(apply_rate_limit, "picki-account", account.id, 30, 60)
        await run_in_threadpool(apply_rate_limit, "picki-day", account.id, 200, 86400)
        await run_in_threadpool(apply_rate_limit, "picki-service", "all", 1500, 86400)
    return account


def sign_in(request: Request, response: Response, account: Account, token: str, recovery_key: str | None = None) -> dict:
    result = {"account": account}
    if getattr(request.state, "native_client", False):
        result["access_token"] = token
    else:
        response.set_cookie(COOKIE_NAME, token, max_age=SESSION_AGE, secure=True, httponly=True, samesite="lax", path="/")
    if recovery_key is not None:
        result["recovery_key"] = recovery_key
    return result


def remote_address(request: Request) -> str:
    return request.client.host if request.client else "unknown"


@router.get("/config")
def config() -> dict:
    return {"registration_open": registration_open()}


@router.get("/me")
def me(account: Account = Depends(current_account)) -> dict:
    return {"account": account}


@router.post("/register", status_code=201)
def register(body: Registration, request: Request, response: Response) -> dict:
    if not registration_open():
        raise HTTPException(403, "Registration is currently closed.")
    apply_rate_limit("register-ip", remote_address(request), 6, 3600)
    apply_rate_limit("register-service", "all", 100, 3600)
    return sign_in(request, response, *register_account(body.username.lower(), body.password, request_token(request)))


@router.post("/login")
def login(body: Credentials, request: Request, response: Response) -> dict:
    username = body.username.lower()
    apply_rate_limit("login-ip", remote_address(request), 30, 900)
    apply_rate_limit("login-service", "all", 180, 60)
    apply_rate_limit("login-user", username, 8, 900)
    return sign_in(request, response, *log_in(username, body.password, request_token(request)))


@router.post("/recover")
def recover(body: Recovery, request: Request, response: Response) -> dict:
    username = body.username.lower()
    apply_rate_limit("recover-ip", remote_address(request), 12, 900)
    apply_rate_limit("recover-user", username, 6, 900)
    return sign_in(request, response, *replace_credentials(username, body.recovery_key.strip(), body.password, recovery=True))


@router.post("/password")
def change_password(
    body: PasswordChange, request: Request, response: Response, account: Account = Depends(current_account),
) -> dict:
    apply_rate_limit("password-ip", remote_address(request), 12, 900)
    apply_rate_limit("password", account.id, 6, 900)
    return sign_in(request, response, *replace_credentials(account.username, body.current_password, body.password, recovery=False))


@router.post("/logout", status_code=204)
def logout(request: Request) -> Response:
    token = request_token(request)
    if token:
        execute("DELETE FROM account_logins WHERE token_hash=?", (digest(token),))
    response = Response(status_code=204)
    if not getattr(request.state, "native_client", False):
        response.delete_cookie(COOKIE_NAME, secure=True, httponly=True, samesite="lax", path="/")
    return response
