# -*- coding: utf-8 -*-
"""岛仔实时字幕侧车：系统声音 → VAD 断句 → Parakeet 日语识别 → 逐行输出 JSON。

stdout 每行一个 JSON：
  {"type":"ready"}                                 模型加载完成
  {"type":"line","text":"…","t0":1.2,"t1":3.4}      一句识别结果
  {"type":"error","message":"…"}                    出错

翻译在 Rust 侧完成（和「AI 额度」共用同一把 DeepSeek Key），这里只做识别。
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import queue
import sys
import threading
import traceback

import numpy as np

WISLAND = os.environ.get("DAOZAI_WISLAND", r"H:\Wisland")
MODELS = os.path.join(WISLAND, "models")
SAMPLE_RATE = 16000
WINDOW = 512


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def fail(message: str) -> None:
    emit({"type": "error", "message": message})


def load_audio_module():
    path = os.path.join(WISLAND, "wisland", "live", "audio.py")
    spec = importlib.util.spec_from_file_location("daozai_audio", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", default="loopback", choices=["loopback", "mic"])
    parser.add_argument("--device", default="")
    parser.add_argument("--threads", type=int, default=4)
    args = parser.parse_args()

    try:
        import sherpa_onnx
    except Exception as exc:  # noqa: BLE001
        fail(f"缺少 sherpa_onnx：{exc}")
        return 2

    vad_path = os.path.join(MODELS, "silero_vad.onnx")
    model_dir = os.path.join(MODELS, "parakeet-ja-0.6b-int8")
    model_path = os.path.join(model_dir, "model.int8.onnx")
    tokens_path = os.path.join(model_dir, "tokens.txt")
    for path in (vad_path, model_path, tokens_path):
        if not os.path.isfile(path):
            fail(f"模型文件缺失：{path}")
            return 2

    try:
        cfg = sherpa_onnx.VadModelConfig()
        cfg.silero_vad.model = vad_path
        cfg.silero_vad.window_size = WINDOW
        cfg.silero_vad.threshold = 0.4
        cfg.silero_vad.min_silence_duration = 0.4
        cfg.silero_vad.min_speech_duration = 0.2
        cfg.silero_vad.max_speech_duration = 10.0
        vad = sherpa_onnx.VoiceActivityDetector(cfg, buffer_size_in_seconds=30)
        recognizer = sherpa_onnx.OfflineRecognizer.from_nemo_ctc(
            model=model_path, tokens=tokens_path, num_threads=args.threads,
        )
    except Exception as exc:  # noqa: BLE001
        fail(f"加载模型失败：{exc}")
        return 2

    try:
        audio = load_audio_module()
    except Exception as exc:  # noqa: BLE001
        fail(f"加载音频模块失败：{exc}")
        return 2

    chunks: "queue.Queue[np.ndarray]" = queue.Queue(maxsize=200)
    errors: "queue.Queue[str]" = queue.Queue()

    def on_chunk(samples, rms):  # noqa: ANN001
        try:
            chunks.put_nowait(samples)
        except queue.Full:
            pass

    capture = audio.AudioCapture(source=args.source, device_name=args.device,
                                 on_chunk=on_chunk, on_error=errors.put)
    capture.start()

    emit({"type": "ready"})
    pending = np.zeros(0, dtype=np.float32)
    fed = 0
    try:
        while capture.is_alive() or not chunks.empty():
            try:
                message = errors.get_nowait()
                fail(message)
                break
            except queue.Empty:
                pass
            try:
                chunk = chunks.get(timeout=0.5)
            except queue.Empty:
                continue
            pending = np.concatenate((pending, chunk))
            while pending.size >= WINDOW:
                frame = pending[:WINDOW]
                pending = pending[WINDOW:]
                fed += frame.size
                vad.accept_waveform(audio.normalize_gain(frame, max_gain=6.0))
                while not vad.empty():
                    segment = vad.front
                    vad.pop()
                    samples = np.asarray(segment.samples, dtype=np.float32).reshape(-1)
                    if samples.size < SAMPLE_RATE // 4:
                        continue
                    end = fed / SAMPLE_RATE
                    start = max(0.0, end - samples.size / SAMPLE_RATE)
                    stream = recognizer.create_stream()
                    stream.accept_waveform(SAMPLE_RATE, audio.normalize_gain(samples, max_gain=4.0))
                    recognizer.decode_stream(stream)
                    text = (stream.result.text or "").strip()
                    if text:
                        emit({"type": "line", "text": text, "t0": round(start, 2), "t1": round(end, 2)})
        vad.flush()
    except Exception:  # noqa: BLE001
        fail(traceback.format_exc(limit=3))
        return 3
    finally:
        capture.stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())