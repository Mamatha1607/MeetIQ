
"""
Meeting processing service.

Supports uploaded recordings and saved live transcripts.
"""

import uuid
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.ai.transcription.service import transcribe_audio
from app.ai.summarization.service import generate_meeting_insights
from app.models.meeting import Meeting, MeetingStatus
from app.models.meeting_file import MeetingFile
from app.models.transcript import Transcript
from app.models.meeting_insight import MeetingInsight


def process_meeting(
    meeting: Meeting,
    db: Session,
    attempt_id: uuid.UUID,
) -> Meeting:

    if meeting.status != MeetingStatus.PROCESSING:
        raise ValueError("Meeting must be queued before processing")

    meeting_id = meeting.id

    print(
        f"[Processing] Meeting {meeting_id} started.",
        flush=True,
    )

    try:
        # STEP 1: Check whether a transcript already exists.
        existing_transcript = db.scalar(
            select(Transcript).where(
                Transcript.meeting_id == meeting_id
            )
        )

        has_transcript = existing_transcript is not None

        if has_transcript:
            # Live meeting: reuse the saved transcript.
            transcript_text = existing_transcript.text
            transcript_language = existing_transcript.language

            db.commit()

            print(
                "[Processing] Reusing existing transcript.",
                flush=True,
            )

        else:
            # Uploaded meeting: retrieve the recording.
            meeting_file = db.scalar(
                select(MeetingFile).where(
                    MeetingFile.meeting_id == meeting_id
                )
            )

            if meeting_file is None:
                raise ValueError("Meeting recording not found")

            file_path = Path(meeting_file.storage_path)

            db.commit()

            print(
                "[Processing] Running Whisper transcription...",
                flush=True,
            )

            transcription_result = transcribe_audio(file_path)

            transcript_text = transcription_result.text
            transcript_language = transcription_result.language

            print(
                "[Processing] Whisper transcription completed.",
                flush=True,
            )

        # STEP 2: Validate transcript.
        if not transcript_text.strip():
            raise ValueError("Meeting transcript is empty")

        # STEP 3: Generate AI insights using Gemini.
        print(
            "[Processing] Generating AI insights...",
            flush=True,
        )

        insights_result = generate_meeting_insights(
            transcript_text
        )

        meeting_insight = MeetingInsight(
            meeting_id=meeting_id,
            summary=insights_result.summary,
            key_points=insights_result.key_points,
            decisions=insights_result.decisions,
            action_items=[
                item.model_dump()
                for item in insights_result.action_items
            ],
        )

        # STEP 4: Verify processing attempt ownership.
        statement = (
            update(Meeting)
            .where(
                Meeting.id == meeting_id,
                Meeting.status == MeetingStatus.PROCESSING,
                Meeting.processing_attempt_id == attempt_id,
            )
            .values(
                status=MeetingStatus.COMPLETED,
                processing_completed_at=datetime.now(timezone.utc),
                error_message=None,
            )
            .execution_options(synchronize_session=False)
        )

        result = db.execute(statement)

        if result.rowcount != 1:
            db.rollback()

            raise RuntimeError(
                "Processing attempt no longer owns this meeting"
            )

        # STEP 5: Insert transcript only if it doesn't exist.
        if not has_transcript:
            transcript = Transcript(
                meeting_id=meeting_id,
                text=transcript_text,
                language=transcript_language,
            )

            db.add(transcript)

        # STEP 6: Save insights and completed status.
        db.add(meeting_insight)

        db.commit()
        db.refresh(meeting)

        print(
            f"[Processing] Meeting {meeting_id} completed.",
            flush=True,
        )

        return meeting

    except Exception as exc:
        db.rollback()

        if isinstance(exc, RuntimeError) and str(exc) == (
            "Processing attempt no longer owns this meeting"
        ):
            raise

        # Only the current processing attempt can mark FAILED.
        statement = (
            update(Meeting)
            .where(
                Meeting.id == meeting_id,
                Meeting.status == MeetingStatus.PROCESSING,
                Meeting.processing_attempt_id == attempt_id,
            )
            .values(
                status=MeetingStatus.FAILED,
                processing_completed_at=datetime.now(timezone.utc),
                error_message=str(exc)[:2000],
            )
            .execution_options(synchronize_session=False)
        )

        result = db.execute(statement)

        if result.rowcount == 1:
            db.commit()
        else:
            db.rollback()

        raise
