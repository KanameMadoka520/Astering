"""Small offline intent matcher. Only the shipped examples become reference vectors."""
import json
from pathlib import Path

import numpy as np
import onnxruntime as rt
from tokenizers import Tokenizer


class SemanticIndex:
    def __init__(self, models: Path):
        rt.disable_telemetry_events()
        options = rt.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.model = rt.InferenceSession(
            str(models / "model_quantized.onnx"), options, providers=["CPUExecutionProvider"]
        )
        self.tokenizer = Tokenizer.from_file(str(models / "tokenizer.json")).compile()
        examples = json.loads(Path(__file__).with_name("anchors.json").read_text(encoding="utf-8"))
        self.labels = [label for label, phrases in examples.items() for _ in phrases]
        self.matrix = np.stack([self.embed(text) for phrases in examples.values() for text in phrases])

    def embed(self, text: str):
        ids = np.asarray([self.tokenizer.encode(text).ids], dtype=np.int64)
        values = {
            "input_ids": ids,
            "attention_mask": np.ones_like(ids),
            "token_type_ids": np.zeros_like(ids),
        }
        vector = self.model.run(None, values)[0][0, 0]
        return vector / max(np.linalg.norm(vector), 1e-8)

    def match(self, text: str):
        scores = self.matrix @ self.embed(text)
        best = int(scores.argmax())
        label = self.labels[best]
        other, alternative = max((score, name) for name, score in zip(self.labels, scores) if name != label)
        return {
            "page": label,
            "alternative": alternative,
            "score": round(float(scores[best]), 4),
            "margin": round(float(scores[best] - other), 4),
        }
