
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.meeting import router as meeting_router
from app.api.auth import router as auth_router
from app.api.live import router as live_router


app = FastAPI(
    title="MeetIQ API",
    description="Backend API for the MeetIQ meeting intelligence platform.",
    version="0.1.0",
)


# ==========================================
# CORS CONFIGURATION
# ==========================================

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["*"],
)


# ==========================================
# HEALTH CHECK
# ==========================================

@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "MeetIQ API is running"}


# ==========================================
# API ROUTERS
# ==========================================

app.include_router(meeting_router)
app.include_router(auth_router)
app.include_router(live_router)
