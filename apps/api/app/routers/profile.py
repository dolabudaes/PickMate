from __future__ import annotations

from fastapi import APIRouter, Query
from pydantic import BaseModel, StrictBool

from ..schemas import PreferenceIn
from ..services.events import ensure_session
from ..services.notification_settings import get_notification_settings, set_notification_settings
from ..services.profile import delete_preference, ensure_profile, upsert_preference

router = APIRouter()


class NotificationSettingsIn(BaseModel):
    session_id: str
    show_unread_update_badges: StrictBool


@router.get("/profile")
def profile(session_id: str = Query(...)) -> dict:
    ensure_session(session_id)
    return ensure_profile(session_id)


@router.get("/profile/notification-settings")
def notification_settings(session_id: str = Query(...)) -> dict[str, bool]:
    return get_notification_settings(session_id)


@router.patch("/profile/notification-settings")
def update_notification_settings(body: NotificationSettingsIn) -> dict[str, bool]:
    ensure_session(body.session_id)
    return set_notification_settings(body.session_id, body.show_unread_update_badges)


@router.post("/profile/preferences")
def create_or_update_preference(body: PreferenceIn) -> dict:
    ensure_session(body.session_id)
    return upsert_preference(body.session_id, body.model_dump())


@router.delete("/profile/preferences/{preference_id}")
def remove_preference(preference_id: str, session_id: str = Query(...)) -> dict:
    ensure_session(session_id)
    return delete_preference(session_id, preference_id)
