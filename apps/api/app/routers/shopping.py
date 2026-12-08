from __future__ import annotations

from decimal import Decimal
import re
from time import perf_counter

from fastapi import APIRouter, HTTPException, Query, Response

from ..harness.agent_harness import execute_confirmed_action
from ..harness.model_telemetry import capture_model_calls
from ..harness.phase_telemetry import capture_phase_timings, timed_phase
from ..schemas import (
    AgentActionConfirmIn, CartIn, CartOwnerIn, CartQuantityIn, ComparisonIn, ComparisonLinkIn, MemoryToggleIn,
    PickTurnIn, SavePickIn, TasteIn,
)
from ..services.products import get_products
from ..services.shopping_loop import (
    add_cart_item, add_note_memory, conversations_for_product, conversations_for_products, create_comparison,
    forget_memory, link_comparison, list_cart, list_comparisons, list_memories, list_saved, memory_enabled,
    move_cart_item_to_wishlist, remove_cart_item, remove_saved, run_turn, save_pick, set_cart_quantity, set_memory_enabled,
)

router = APIRouter()
demo_router = APIRouter()
_CART_TOTAL = re.compile(
    r"(?:(?:what(?:['’]s| is)\s+)?(?:the|my)\s+cart total|how much is (?:in )?my cart|"
    r"(?:show|calculate)\s+(?:me\s+)?(?:the total (?:of|for) my cart|my cart total)|"
    r"(?:计算|查看)?(?:我(?:的)?)?购物车(?:总价|总额|合计|一共多少钱))[.?。？]*", re.I,
)
_PRODUCT_SPECS = re.compile(
    r"(?:(?:show|list)\s+(?:me\s+)?(?:the\s+)?|what are (?:the )?)(?:specifications?|specs)(?: for this (?:item|product))?[.?]*"
    r"|(?:查看|显示|列出)(?:这(?:个|款)(?:商品|产品)的?)?(?:商品|产品)?规格[。？]*", re.I,
)


@demo_router.get("/demo/status")
def demo_status() -> dict:
    from ..services.launch_demo import demo_status as status
    return status()


@demo_router.post("/demo/reset")
async def demo_reset() -> dict:
    from ..services.launch_demo import DEMO_SESSION_ID, seed_launch_demo
    return await seed_launch_demo(DEMO_SESSION_ID, force=True)


@router.post("/picki/turn")
async def picki_turn(body: PickTurnIn, response: Response) -> dict:
    started = perf_counter()
    with capture_phase_timings() as phases, capture_model_calls() as model_calls:
        result = await _run_picki_turn(body)
    tool_phases = {"tool_execution", "response_evidence"}
    if result.get("agent_delegation"):
        tool_phases.add("task_routing")
    durations = {
        "total": (perf_counter() - started) * 1000,
        "model": sum(call["latency_ms"] for call in model_calls),
        "tools": sum(phase["elapsed_ms"] for phase in phases if phase["phase"] in tool_phases),
    }
    response.headers["Server-Timing"] = ", ".join(f"{name};dur={duration:.2f}" for name, duration in durations.items())
    return result


async def _run_picki_turn(body: PickTurnIn) -> dict:
    product_ids = list(dict.fromkeys(body.product_ids))
    product_id = body.product_id
    tool = body.tool
    if body.tool and (body.action != "message" or not body.message.strip()):
        raise HTTPException(422, "Send a message with the selected tool.")
    if body.owned_product_id:
        from ..owned_products import get_owned_product

        if body.action != "message" or not body.message.strip():
            raise HTTPException(422, "Send a message with the attached purchase.")
        purchase = get_owned_product(body.session_id, body.owned_product_id)
        if not purchase:
            raise HTTPException(404, "Purchase not found.")
        if not product_id and not product_ids:
            product_id = purchase.catalog_product_id
    if product_ids:
        if body.action != "message" or not body.message.strip():
            raise HTTPException(422, "Send a message with the attached products.")
        products = get_products(product_ids, include_evidence=False)
        if len(products) != len(product_ids):
            raise HTTPException(422, "An attached product is no longer available. Remove it and try again.")
        product_id = product_ids[0] if len(product_ids) == 1 else None
    if body.action == "message":
        from ..services.compound_shopping import plan_compare_watch
        from ..services.task_delegation import delegate_shopping, record_delegated_turn

        with timed_phase("task_routing"):
            delegation = catalog_answer(body.session_id, body.message, product_id) if not tool else None
            if not delegation:
                delegation = plan_compare_watch(body.session_id, body.conversation_id, body.message,
                                                product_ids or ([product_id] if product_id else []), body.time_zone)
            delegation = delegation or await delegate_shopping(
                body.session_id, body.message, product_id, body.conversation_id, tool=tool,
                owned_product_id=body.owned_product_id, product_ids=product_ids or None, timezone_name=body.time_zone, request_id=body.request_id,
            )
        if delegation["status"] != "unmatched":
            record_delegated_turn(body.session_id, body.conversation_id, body.message, delegation,
                                  product_ids=product_ids or delegation.get("product_ids"))
            return {
                "conversation_id": body.conversation_id,
                "message": delegation["message"],
                "agent_delegation": delegation,
                **({"structured_response": delegation["structured_response"]} if delegation.get("structured_response") else {}),
                **({"taste_saved": delegation["taste_saved"]} if delegation.get("taste_saved") else {}),
            }
        from ..services.shopping_compare import is_direct_comparison
        from ..services.task_delegation import CART_REFERENCE

        if tool in {None, "compare"} and is_direct_comparison(body.message):
            if not product_ids and not product_id and CART_REFERENCE.search(body.message):
                with timed_phase("tool_execution", tool="get_cart"):
                    product_ids = [item["product_id"] for item in list_cart(body.session_id) if item.get("product")]
                if not 2 <= len(product_ids) <= 4:
                    message = "Choose two to four products from your cart for a side-by-side comparison."
                    record_delegated_turn(body.session_id, body.conversation_id, body.message,
                                          {"status": "clarification", "message": message})
                    return {"conversation_id": body.conversation_id, "message": message, "structured_response": {
                        "message": message, "primary_message": message, "response_type": "CLARIFICATION",
                    }}
            if 2 <= len(product_ids) <= 4:
                tool = "compare"
    result = await run_turn(body.session_id, body.conversation_id, body.message, body.action, product_id,
                            product_ids=product_ids, tool=tool)
    if body.action == "message" and body.message.strip():
        record_delegated_turn(body.session_id, body.conversation_id, body.message, {
            "status": "recorded", "message": result["message"],
            "structured_response": result.get("structured_response"),
            "taste_saved": result.get("taste_saved"),
        }, product_ids=product_ids or ([product_id] if product_id else None))
    return result


def catalog_answer(session_id: str, message: str, product_id: str | None) -> dict | None:
    from ..services.shopping_compare import listed_product_specs

    if _CART_TOTAL.fullmatch(message.strip()):
        cart = list_cart(session_id)
        if not cart:
            return {"status": "updated", "message": "Your cart is empty."}
        priced = [item for item in cart if item["price"] is not None]
        if not priced:
            return {"status": "updated", "message": "There are no catalog prices for the products in your cart."}
        total = sum(Decimal(str(item["price"])) * item["quantity"] for item in priced)
        missing = sum(item["quantity"] for item in cart if item["price"] is None)
        gap = f" {missing} cart units have no listed price." if missing else ""
        return {"status": "updated", "message": f"Cart subtotal from catalog reference prices is ${total:,.2f} before tax and shipping.{gap}"}
    if product_id and _PRODUCT_SPECS.fullmatch(message.strip()):
        products = get_products([product_id], include_evidence=False)
        if products:
            product = products[0]
            specs = listed_product_specs(product)
            lines = "\n".join(f"• {label}: {value}" for label, value in specs)
            detail = f"Listed specifications for {product['name']}\n{lines}" if lines else "The catalog has no listed specifications for this product."
            return {"status": "updated", "message": detail, "product": product}
    return None


@router.post("/picki/actions/execute")
def execute_agent_action(body: AgentActionConfirmIn) -> dict:
    return execute_confirmed_action(body.session_id, body.model_dump())


@router.get("/shopping/memories")
def memories(session_id: str = Query(...)) -> dict:
    from ..services.launch_demo import ensure_demo_persona_preferences

    ensure_demo_persona_preferences(session_id)
    return {"memory_enabled": memory_enabled(session_id), "items": list_memories(session_id)}


@router.delete("/shopping/memories/{memory_id}")
def delete_memory(memory_id: str, session_id: str = Query(...)) -> dict:
    from ..services.taste_consolidator import delete_taste

    if delete_taste(session_id, memory_id):
        return {"id": memory_id, "enabled": False}
    return forget_memory(session_id, memory_id)


@router.put("/shopping/memory")
def toggle_memory(body: MemoryToggleIn) -> dict:
    return set_memory_enabled(body.session_id, body.enabled)


@router.get("/shopping/saves")
def saves(session_id: str = Query(...)) -> list[dict]:
    return list_saved(session_id)


@router.post("/shopping/saves")
def create_save(body: SavePickIn) -> dict:
    return save_pick(body.session_id, body.conversation_id, body.product_id, body.reason)


@router.delete("/shopping/saves/{product_id}")
def delete_save(product_id: str, session_id: str = Query(...)) -> dict:
    return remove_saved(session_id, product_id)


@router.get("/shopping/cart")
def cart(session_id: str = Query(...)) -> list[dict]:
    return list_cart(session_id)


@router.post("/shopping/cart")
def create_cart_item(body: CartIn) -> dict:
    return add_cart_item(body.session_id, body.product_id, body.conversation_id, body.source_type)


@router.patch("/shopping/cart/{product_id}")
def update_cart_item(product_id: str, body: CartQuantityIn) -> dict:
    if not set_cart_quantity(body.session_id, product_id, body.quantity):
        raise HTTPException(404, "Cart item was not found.")
    return {"product_id": product_id, "quantity": body.quantity}


@router.post("/shopping/cart/{product_id}/wishlist")
def move_item_to_wishlist(product_id: str, body: CartOwnerIn) -> dict:
    item = move_cart_item_to_wishlist(body.session_id, product_id)
    if item is None:
        raise HTTPException(404, "Cart item was not found.")
    return {"wishlist_item": item}


@router.delete("/shopping/cart/{product_id}")
def delete_cart_item(product_id: str, session_id: str = Query(...)) -> dict:
    return remove_cart_item(session_id, product_id)


@router.post("/shopping/memories")
def create_memory(body: TasteIn) -> dict:
    if body.category is not None:
        from ..services.taste_consolidator import add_categorized_taste
        from ..services.taste_schema import TASTE_CATEGORIES

        if body.category not in TASTE_CATEGORIES:
            raise HTTPException(422, "Unknown shopping preference category.")
        return add_categorized_taste(body.session_id, body.label, body.category)
    return add_note_memory(body.session_id, body.label)


@router.get("/shopping/comparisons")
def comparisons(session_id: str = Query(...)) -> list[dict]:
    return list_comparisons(session_id)


@router.post("/shopping/comparisons")
def new_comparison(body: ComparisonIn) -> dict:
    return create_comparison(body.session_id, body.product_ids, conversation_id=body.conversation_id)


@router.post("/shopping/comparisons/{comparison_id}/conversation")
def attach_comparison(comparison_id: str, body: ComparisonLinkIn) -> dict:
    return link_comparison(body.session_id, comparison_id, body.conversation_id)


@router.get("/shopping/products/{product_id}/conversations")
def product_conversations(product_id: str, session_id: str = Query(...)) -> list[dict]:
    return conversations_for_product(session_id, product_id)


@router.get("/shopping/related-conversations")
def related_conversations(session_id: str = Query(...), product_ids: list[str] = Query(...)) -> list[dict]:
    return conversations_for_products(session_id, product_ids)
