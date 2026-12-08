from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query
from pydantic import BaseModel, StrictBool

from ..shopping_suggestions import (
    ReplenishmentSuggestion, dismiss_shopping_suggestion, set_suggestions_enabled, shopping_suggestions, suggestions_enabled,
)
from ..task_models import Owner

router = APIRouter(prefix="/agent")
Session = Annotated[str, Query(min_length=1, max_length=240)]
SuggestionId = Annotated[str, Path(pattern=r"^[0-9a-f]{32}$")]


class Settings(BaseModel):
    enabled: StrictBool


class SettingsUpdate(Settings, Owner):
    pass


@router.get("/suggestion-settings")
def get_settings(session_id: Session) -> Settings:
    return Settings(enabled=suggestions_enabled(session_id))


@router.patch("/suggestion-settings")
def update_settings(body: SettingsUpdate) -> Settings:
    set_suggestions_enabled(body.session_id, body.enabled)
    return Settings(enabled=body.enabled)


@router.get("/shopping-suggestions")
def get_suggestions(session_id: Session) -> list[ReplenishmentSuggestion]:
    return shopping_suggestions(session_id)


@router.delete("/shopping-suggestions/{suggestion_id}", status_code=204)
def dismiss_suggestion(suggestion_id: SuggestionId, session_id: Session) -> None:
    if not dismiss_shopping_suggestion(session_id, suggestion_id):
        raise HTTPException(404, "Shopping suggestion not found.")
