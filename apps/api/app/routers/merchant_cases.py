from typing import Annotated

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, StringConstraints

from ..merchant_cases import (
    MerchantCase,
    MerchantCaseAuthorizationInput,
    MerchantCaseDetail,
    MerchantCaseInput,
    MerchantCasePreview,
    MerchantCaseStatusInput,
    MerchantCaseUpdate,
    Revision,
    authorize_case,
    create_case,
    dispatch_case,
    get_case,
    list_cases,
    preview_case,
    record_status,
    revoke_case,
    update_case,
)

router = APIRouter(prefix="/agent/merchant-cases", tags=["merchant-cases"])

SessionId = Annotated[str, StringConstraints(min_length=1, max_length=128)]
QuerySession = Annotated[str, Query(min_length=1, max_length=128)]


class CaseCreate(MerchantCaseInput):
    session_id: SessionId


class CaseUpdate(MerchantCaseUpdate):
    session_id: SessionId


class CaseApproval(MerchantCaseAuthorizationInput):
    session_id: SessionId


class CaseRevision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: SessionId
    revision: Revision


class CaseStatusUpdate(MerchantCaseStatusInput):
    session_id: SessionId


@router.get("")
def cases(session_id: QuerySession) -> list[MerchantCase]:
    return list_cases(session_id)


@router.post("", status_code=201)
def add_case(body: CaseCreate) -> MerchantCaseDetail:
    scope = MerchantCaseInput.model_validate(body.model_dump(exclude={"session_id"}))
    return create_case(body.session_id, scope)


@router.get("/{case_id}")
def case(case_id: str, session_id: QuerySession) -> MerchantCaseDetail:
    return get_case(session_id, case_id)


@router.patch("/{case_id}")
def edit_case(case_id: str, body: CaseUpdate) -> MerchantCaseDetail:
    return update_case(body.session_id, case_id, body)


@router.get("/{case_id}/preview")
def preview(case_id: str, session_id: QuerySession) -> MerchantCasePreview:
    return preview_case(session_id, case_id)


@router.post("/{case_id}/authorize")
def authorize(case_id: str, body: CaseApproval) -> MerchantCaseDetail:
    return authorize_case(body.session_id, case_id, body)


@router.post("/{case_id}/revoke")
def revoke(case_id: str, body: CaseRevision) -> MerchantCaseDetail:
    return revoke_case(body.session_id, case_id, body.revision)


@router.post("/{case_id}/dispatch")
def dispatch(case_id: str, body: CaseRevision) -> MerchantCaseDetail:
    return dispatch_case(body.session_id, case_id, body.revision)


@router.post("/{case_id}/status")
def status(case_id: str, body: CaseStatusUpdate) -> MerchantCaseDetail:
    return record_status(body.session_id, case_id, body)
