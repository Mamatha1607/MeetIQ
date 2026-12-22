
import asyncio
import json
import logging
import uuid
from contextlib import suppress

from fastapi import APIRouter, WebSocket, WebSocketDisconnect


from app.ai.live_transcription.service import (
    transcribe_audio,
    CHUNK_BYTES,
    OVERLAP_BYTES,
    STEP_BYTES,
    SAMPLE_RATE,
)



router = APIRouter(tags=["Live Meetings"])

logger = logging.getLogger(__name__)

ALLOWED_ORIGINS = {
    "http://localhost:5173",
    "http://127.0.0.1:5173",
}

MAX_CHUNK_SIZE = 1024 * 1024
MAX_SESSION_SECONDS = 3600


# ==========================================
# CONTINUOUS AUDIO DECODER
# ==========================================

async def create_audio_decoder():

    return await asyncio.create_subprocess_exec(
        "ffmpeg",
        "-hide_banner",
        "-loglevel", "error",
        "-i", "pipe:0",
        "-vn",
        "-ac", "1",
        "-ar", str(SAMPLE_RATE),
        "-f", "s16le",
        "pipe:1",
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )


# ==========================================
# AUDIO PROCESSING
# ==========================================


async def process_audio(
    decoder,
    websocket: WebSocket,
):

    buffer = bytearray()

    offset = 0.0
    committed_until = 0.0
    previous_text = ""

    bytes_per_second = SAMPLE_RATE * 2

    async def publish_transcript(
        audio_bytes: bytes,
        is_final: bool = False,
    ):

        nonlocal committed_until
        nonlocal previous_text

        window_end = (
            offset
            + len(audio_bytes) / bytes_per_second
        )

        overlap_seconds = (
            OVERLAP_BYTES / bytes_per_second
        )

        safe_end = (
            window_end
            if is_final
            else window_end - overlap_seconds / 2
        )

        segments = await asyncio.to_thread(
            transcribe_audio,
            audio_bytes,
            offset,
            previous_text,
        )

        for segment in segments:

            accepted_words = []

            for word in segment["words"]:

                midpoint = (
                    word["start"] + word["end"]
                ) / 2

                # Skip previously committed audio
                if midpoint < committed_until:
                    continue

                # Leave boundary words for next window
                if not is_final and midpoint >= safe_end:
                    continue

                accepted_words.append(word)

            if not accepted_words:
                continue

            text = "".join(
                word["text"]
                for word in accepted_words
            ).strip()

            if not text:
                continue

            await websocket.send_json({
                "type": "transcript",
                "id": str(uuid.uuid4()),
                "text": text,
                "timestamp": accepted_words[0]["start"],
            })

            previous_text = " ".join(
                (previous_text + " " + text).split()[-40:]
            )

            logger.info(
                "Transcript segment generated"
            )

        committed_until = max(
            committed_until,
            safe_end,
        )

    while True:

        audio = await decoder.stdout.read(8192)

        if not audio:
            break

        buffer.extend(audio)

        while len(buffer) >= CHUNK_BYTES:

            chunk = bytes(buffer[:CHUNK_BYTES])

            await publish_transcript(chunk)

            # Preserve overlapping audio
            del buffer[:STEP_BYTES]

            offset += (
                STEP_BYTES / bytes_per_second
            )

    # Process remaining audio when recording stops
    if len(buffer) >= 2:

        if len(buffer) % 2:
            buffer.pop()

        await publish_transcript(
            bytes(buffer),
            is_final=True,
        )

# ==========================================
# LIVE MEETING WEBSOCKET
# ==========================================

@router.websocket("/ws/live")
async def live_meeting(websocket: WebSocket):

    origin = websocket.headers.get("origin")

    if origin not in ALLOWED_ORIGINS:
        await websocket.close(code=1008)
        return

    await websocket.accept()

    logger.info("Live meeting connected")

    decoder = None
    processing_task = None
    receive_task = None

    recording_started = False
    total_chunks = 0
    total_bytes = 0

    loop = asyncio.get_running_loop()
    deadline = loop.time() + MAX_SESSION_SECONDS

    try:

        while True:

            remaining = deadline - loop.time()

            if remaining <= 0:
                raise TimeoutError(
                    "Session duration exceeded"
                )

            receive_task = asyncio.create_task(
                websocket.receive()
            )

            pending_tasks = {receive_task}

            if processing_task is not None:
                pending_tasks.add(processing_task)

            done, _ = await asyncio.wait(
                pending_tasks,
                timeout=remaining,
                return_when=asyncio.FIRST_COMPLETED,
            )

            if not done:
                raise TimeoutError(
                    "Session duration exceeded"
                )

            if (
                processing_task is not None
                and processing_task in done
            ):
                await processing_task

                raise RuntimeError(
                    "Audio decoder stopped unexpectedly"
                )

            message = receive_task.result()
            receive_task = None

            if message["type"] == "websocket.disconnect":
                break

            # ------------------------------
            # JSON CONTROL MESSAGES
            # ------------------------------

            if message.get("text") is not None:

                data = json.loads(message["text"])

                if not isinstance(data, dict):
                    raise ValueError(
                        "Expected a JSON object"
                    )

                message_type = data.get("type")

                # Start recording
                if message_type == "start":

                    if recording_started:
                        continue

                    decoder = await create_audio_decoder()

                    processing_task = asyncio.create_task(
                        process_audio(
                            decoder,
                            websocket,
                        )
                    )

                    recording_started = True

                    await websocket.send_json({
                        "type": "started",
                        "message": "Live transcription started",
                    })

                    logger.info(
                        "Live transcription started"
                    )

                # Stop recording
                elif message_type == "stop":

                    if not recording_started:
                        raise ValueError(
                            "Recording has not started"
                        )

                    if decoder and decoder.stdin:

                        decoder.stdin.close()

                    # Flush remaining audio
                    if processing_task:

                        await asyncio.wait_for(
                            processing_task,
                            timeout=120,
                        )

                    if decoder:

                        exit_code = await asyncio.wait_for(
                            decoder.wait(),
                            timeout=10,
                        )

                        if exit_code != 0:
                            raise RuntimeError(
                                "Audio decoding failed"
                            )

                    await websocket.send_json({
                        "type": "completed",
                        "total_chunks": total_chunks,
                        "total_bytes": total_bytes,
                    })

                    await websocket.close(code=1000)

                    logger.info(
                        "Live transcription completed"
                    )

                    return

            # ------------------------------
            # BINARY AUDIO MESSAGES
            # ------------------------------

            elif message.get("bytes") is not None:

                if not recording_started or not decoder:
                    continue

                audio_chunk = message["bytes"]

                if len(audio_chunk) > MAX_CHUNK_SIZE:
                    raise ValueError(
                        "Audio chunk exceeds size limit"
                    )

                total_chunks += 1
                total_bytes += len(audio_chunk)

                decoder.stdin.write(audio_chunk)

                await asyncio.wait_for(
                    decoder.stdin.drain(),
                    timeout=30,
                )

    except WebSocketDisconnect:

        logger.info("Live meeting disconnected")

    except Exception:

        logger.exception(
            "Live transcription failed"
        )

        with suppress(Exception):

            await websocket.send_json({
                "type": "error",
                "message": "Live transcription failed.",
            })

            await websocket.close(code=1011)

    finally:

        for task in (receive_task, processing_task):

            if task is not None:

                if not task.done():
                    task.cancel()

                with suppress(
                    asyncio.CancelledError,
                    Exception,
                ):
                    await task

        if decoder:

            if decoder.stdin:
                decoder.stdin.close()

            if decoder.returncode is None:

                with suppress(ProcessLookupError):
                    decoder.kill()

                with suppress(Exception):
                    await decoder.wait()

        logger.info("Live meeting session ended")
