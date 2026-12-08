from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import Field

from .. import push_delivery, task_store
from ..accounts import Account, digest
from ..task_models import Owner, TaskCreate, TaskPatch
from .auth import current_account, request_token

router = APIRouter(prefix="/agent", tags=["agent"])


@router.get("/tasks")
def tasks(session_id: str):
    return task_store.list_tasks(session_id)


@router.post("/tasks", status_code=201)
def create(body: TaskCreate):
    return task_store.create_task(body.session_id, body)


@router.get("/tasks/{task_id}")
def detail(task_id: str, session_id: str):
    return task_store.task_detail(session_id, task_id)


@router.patch("/tasks/{task_id}")
def update(task_id: str, body: TaskPatch):
    return task_store.update_task(task_id, body)


@router.delete("/tasks/{task_id}", status_code=204)
def delete(task_id: str, session_id: str):
    task_store.delete_task(session_id, task_id)
    return Response(status_code=204)


@router.get("/home")
def home(session_id: str):
    return task_store.home(session_id)


@router.patch("/notifications/{notification_id}")
def mark_read(notification_id: str, body: Owner):
    return task_store.mark_read(body.session_id, notification_id)


class PushDevice(Owner):
    token: str = Field(max_length=175, pattern=push_delivery.TOKEN.pattern + "$")


@router.get("/push")
def push_status(request: Request):
    return {"available": bool(getattr(request.state, "native_client", False) and push_delivery.enabled())}


@router.put("/push", status_code=204)
def put_push_device(body: PushDevice, request: Request, account: Account = Depends(current_account)):
    if not getattr(request.state, "native_client", False) or not push_delivery.enabled():
        raise HTTPException(503, "System notifications are unavailable for this build.")
    try:
        push_delivery.register_device(account.session_id, digest(request_token(request)), body.token)
    except ValueError as error:
        raise HTTPException(422, "The device notification token is invalid.") from error
    return Response(status_code=204)


@router.delete("/push", status_code=204)
def delete_push_device(request: Request, account: Account = Depends(current_account)):
    if getattr(request.state, "native_client", False):
        push_delivery.unregister_device(account.session_id, digest(request_token(request)))
    return Response(status_code=204)
