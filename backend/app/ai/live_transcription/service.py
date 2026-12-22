
import logging
import threading
from functools import lru_cache

import numpy as np
from faster_whisper import WhisperModel


logger = logging.getLogger(__name__)

SAMPLE_RATE = 16000

CHUNK_DURATION = 5
OVERLAP_DURATION = 1

CHUNK_BYTES = SAMPLE_RATE * CHUNK_DURATION * 2
OVERLAP_BYTES = SAMPLE_RATE * OVERLAP_DURATION * 2
STEP_BYTES = CHUNK_BYTES - OVERLAP_BYTES

inference_lock = threading.Lock()


@lru_cache(maxsize=1)
def get_model() -> WhisperModel:

    logger.info("Loading Faster-Whisper model")

    return WhisperModel(
        "base",
        device="cpu",
        compute_type="int8",
        cpu_threads=4,
        num_workers=1,
        local_files_only=True,
    )


def transcribe_audio(
    pcm_bytes: bytes,
    offset: float = 0.0,
    previous_text: str = "",
) -> list[dict]:

    if not pcm_bytes:
        return []

    audio = (
        np.frombuffer(pcm_bytes, dtype="<i2")
        .astype(np.float32)
        / 32768.0
    )

    context = " ".join(
        previous_text.split()[-40:]
    )

    with inference_lock:

        model = get_model()

        segments, _ = model.transcribe(
            audio,
            language="en",
            beam_size=3,
            vad_filter=True,
            vad_parameters={
                "min_silence_duration_ms": 500,
                "speech_pad_ms": 300,
            },
            condition_on_previous_text=False,
            initial_prompt=context or None,
            word_timestamps=True,
            temperature=0.0,
        )

        results = []

        for segment in segments:

            words = []

            for word in segment.words or []:

                if word.start is None or word.end is None:
                    continue

                words.append({
                    "text": word.word,
                    "start": offset + word.start,
                    "end": offset + word.end,
                })

            if words:

                results.append({
                    "text": segment.text.strip(),
                    "timestamp": offset + segment.start,
                    "words": words,
                })

        return results
