from __future__ import annotations

from contextlib import asynccontextmanager, nullcontext
import logging
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .config import production_mode, public_origin
from .db import AUTHORIZED_CATEGORY, database_config, init_db, one, product_one, seed_dev_data
from .manage import database_lock
from .routers import (
    agent_delegation, agent_tasks, auth, debug, decisions, events, media, merchant_cases, order_import, owned_products, picki, product_reviews, products,
    profile, sessions, shopping, shopping_planner, shopping_suggestions, taste,
)

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    with database_lock(exclusive=False) if production_mode() else nullcontext():
        init_db()
        seed_dev_data()
        if not production_mode():
            from .services.launch_demo import DEMO_SESSION_ID, demo_mode, seed_launch_demo

            if demo_mode():
                try:
                    result = await seed_launch_demo(DEMO_SESSION_ID)
                    logger.info("Launch demo ready: session=%s cart=%s", result["session_id"], result["cart_ids"])
                except Exception as exc:
                    logger.warning("Launch demo seed skipped: %s", exc)
        yield


def create_app() -> FastAPI:
    production = production_mode()
    origin = public_origin() if production else None
    app = FastAPI(
        title="PickMate API", version="1.0.0", lifespan=lifespan,
        docs_url=None if production else "/docs",
        redoc_url=None if production else "/redoc",
        openapi_url=None if production else "/openapi.json",
    )

    if production:
        authority = urlsplit(origin).netloc

        @app.middleware("http")
        async def protect_browser_requests(request: Request, call_next):
            hosts = request.headers.getlist("host")
            if len(hosts) != 1 or hosts[0].lower() != authority:
                return JSONResponse({"detail": "Request host is not allowed."}, status_code=400)
            native_client = request.headers.get("x-pickmate-client") == "native"
            request_origin = request.headers.get("origin")
            if native_client and any(name in request.headers for name in ("origin", "cookie", "sec-fetch-site")):
                return JSONResponse({"detail": "Browser credentials cannot use native authentication."}, status_code=403)
            request.state.native_client = native_client
            if not native_client and request.method in {"POST", "PUT", "PATCH", "DELETE"} and request_origin != origin:
                return JSONResponse({"detail": "Request origin is not allowed."}, status_code=403)
            response = await call_next(request)
            if not request.scope["path"].startswith("/media/"):
                response.headers["Cache-Control"] = "no-store"
            return response

        @app.exception_handler(RequestValidationError)
        async def validation_error(request: Request, error: RequestValidationError):
            return JSONResponse({"detail": "Please check the submitted fields."}, status_code=422)

        app.include_router(auth.router)
        app.include_router(order_import.router)
    else:
        app.add_middleware(
            CORSMiddleware, allow_origins=["*"], allow_credentials=False, allow_methods=["*"], allow_headers=["*"],
        )
        app.include_router(debug.router)
        app.include_router(shopping.demo_router)

    @app.get("/health")
    def health():
        if not production:
            return {"status": "ok", "database": database_config()}
        try:
            one("SELECT 1 FROM accounts LIMIT 1")
            if not product_one("SELECT product_id FROM products WHERE main_category=? LIMIT 1", (AUTHORIZED_CATEGORY,)):
                return JSONResponse({"status": "unavailable"}, status_code=503)
        except Exception:
            logger.exception("Health check failed")
            return JSONResponse({"status": "unavailable"}, status_code=503)
        return {"status": "ok"}

    app.include_router(products.router)
    app.include_router(product_reviews.router)
    app.include_router(media.router)
    for router in (
        sessions.router, events.router, picki.router, shopping.router, decisions.router, profile.router, taste.router,
        agent_delegation.router, agent_tasks.router, merchant_cases.router, owned_products.router, shopping_planner.router, shopping_suggestions.router,
    ):
        app.include_router(router, dependencies=[Depends(auth.authorize_session)])
    return app


app = create_app()
