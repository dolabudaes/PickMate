from fastapi import APIRouter, Query, Response

from .. import planner_models as models
from .. import shopping_planner as planner
from ..services.planner_draft import draft_plan

router = APIRouter(prefix="/shopping-plans", tags=["shopping planner"])


@router.get("")
def plans(session_id: str = Query(min_length=1, max_length=240)):
    return planner.list_plans(session_id)


@router.get("/activity")
def activity(session_id: str = Query(min_length=1, max_length=240)):
    return planner.list_activity(session_id)


@router.post("/draft", response_model=models.PlanDraft)
async def draft(body: models.DraftGoal):
    return await draft_plan(body.goal)


@router.post("", status_code=201)
def create(body: models.CreatePlan):
    return planner.create_plan(body.session_id, body)


@router.get("/{plan_id}")
def plan(plan_id: str, session_id: str = Query(min_length=1, max_length=240)):
    return planner.get_plan(session_id, plan_id)


@router.patch("/{plan_id}")
def update(plan_id: str, body: models.PatchPlan):
    return planner.update_plan(plan_id, body)


@router.delete("/{plan_id}", status_code=204)
def delete(plan_id: str, session_id: str = Query(min_length=1, max_length=240)):
    planner.delete_plan(session_id, plan_id)
    return Response(status_code=204)


@router.post("/{plan_id}/items", status_code=201)
def add_item(plan_id: str, body: models.CreateItem):
    return planner.create_item(plan_id, body)


@router.patch("/{plan_id}/items/{item_id}")
def update_item(plan_id: str, item_id: str, body: models.PatchItem):
    return planner.update_item(plan_id, item_id, body)


@router.delete("/{plan_id}/items/{item_id}")
def delete_item(plan_id: str, item_id: str, session_id: str = Query(min_length=1, max_length=240)):
    return planner.delete_item(session_id, plan_id, item_id)


@router.patch("/{plan_id}/order")
def reorder(plan_id: str, body: models.MoveItems):
    return planner.reorder_items(plan_id, body)


@router.post("/{plan_id}/items/{item_id}/delegate", status_code=201)
def delegate(plan_id: str, item_id: str, body: models.DelegateItem):
    return planner.delegate_item(plan_id, item_id, body)
