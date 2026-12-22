
import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.meeting import MeetingStatus


class MeetingCreate(BaseModel):
    title: str = Field(
        min_length=1,
        max_length=255,
    )

    description: str | None = Field(
        default=None,
        max_length=2000,
    )


class LiveMeetingCreate(BaseModel):
    """Request to save a completed live meeting."""

    model_config = ConfigDict(str_strip_whitespace=True)

    session_id: uuid.UUID

    title: str = Field(
        min_length=1,
        max_length=255,
    )

    transcript: str = Field(
        min_length=1,
        max_length=500_000,
    )

    language: str | None = Field(
        default=None,
        max_length=20,
    )


class MeetingResponse(BaseModel):
    id: uuid.UUID
    title: str
    description: str | None
    status: MeetingStatus
    created_at: datetime
    updated_at: datetime

    processing_started_at: datetime | None
    processing_completed_at: datetime | None
    error_message: str | None

    model_config = ConfigDict(from_attributes=True)


class MeetingUpdate(BaseModel):
    title: str | None = Field(
        default=None,
        min_length=1,
        max_length=255,
    )

    description: str | None = Field(
        default=None,
        max_length=2000,
    )
