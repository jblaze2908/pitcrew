"""Local, single-worker speech decoding. No cloud speech credentials or public listener are required."""
import io
import json
import os
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer
from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio

model = WhisperModel(os.environ.get("SPEECH_MODEL", "/models/base"), device="cpu", compute_type="int8", cpu_threads=2)

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.path == "/healthz" else 404)
        self.end_headers()

    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.path not in ("/transcribe", "/normalize") or not 0 < size <= 20 * 1024 * 1024:
                self.send_error(400)
                return
            self.connection.settimeout(180)
            data = self.rfile.read(size)
            if len(data) != size:
                raise ValueError("Incomplete audio")
            # Decode once for both providers; CAF voice notes need conversion before cloud transcription.
            audio = decode_audio(io.BytesIO(data), sampling_rate=16000)
            if len(audio) > 600 * 16000:
                self.send_error(413)
                return
            if self.path == "/normalize":
                output = io.BytesIO()
                with wave.open(output, "wb") as wav:
                    wav.setnchannels(1)
                    wav.setsampwidth(2)
                    wav.setframerate(16000)
                    wav.writeframes((audio.clip(-1, 1) * 32767).astype("<i2").tobytes())
                body = output.getvalue()
            else:
                segments, _ = model.transcribe(audio, beam_size=1, vad_filter=True)
                text = " ".join(segment.text.strip() for segment in segments)[:20000]
                body = json.dumps({"text": text}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav" if self.path == "/normalize" else "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except Exception:
            self.send_error(422, "Unable to transcribe audio")

    def log_message(self, *args):
        pass  # Audio, transcripts and filenames do not belong in service logs.

HTTPServer(("0.0.0.0", 8090), Handler).serve_forever()
