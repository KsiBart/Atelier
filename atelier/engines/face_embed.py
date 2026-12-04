"""Face embeddings for avatars, run with FaceFusion's own Python (its venv has onnxruntime and the models).

    <facefusion>/.venv/bin/python face_embed.py IMAGE_OR_VIDEO ...   (cwd = the FaceFusion folder)

Prints one JSON line per input: {"path", "faces", "embedding", "box"} with the 512-d L2-normalised ArcFace embedding
(arcface_w600k_r50, the recogniser FaceFusion ships) of the largest face, or null when no face is found; "faces" counts
every face, "box" is the largest one's [x1, y1, x2, y2] (pictures only). A video
gives the mean of up to 8 evenly spaced frames, plus "frames": the per-frame embeddings. CPU only, ~0.1 s a face.
Kept free of app imports: it runs outside the app's environment.
"""

import json
import os
import sys

sys.path[0] = os.getcwd()  # FaceFusion's package, not this folder's facefusion.py

import cv2
import numpy

from facefusion import state_manager
from facefusion.face_creator import get_many_faces

for key, value in {
    "execution_providers": ["cpu"], "execution_device_ids": [0], "download_providers": ["github", "huggingface"],
    "log_level": "error", "face_detector_model": "yolo_face", "face_detector_size": "640x640",
    "face_detector_margin": [0, 0, 0, 0], "face_detector_angles": [0], "face_detector_score": 0.5,
    "face_landmarker_model": "2dfan4", "face_landmarker_score": 0.5,
}.items():
    state_manager.init_item(key, value)


def largest(frame):
    faces = get_many_faces([frame])
    if not faces:
        return 0, None, None
    area = lambda f: (f.bounding_box[2] - f.bounding_box[0]) * (f.bounding_box[3] - f.bounding_box[1])  # noqa: E731
    face = max(faces, key=area)
    return len(faces), face.embedding_norm, [round(float(v)) for v in face.bounding_box]


def frames(path: str, n: int = 8):
    cap = cv2.VideoCapture(path)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 1
    for i in range(n):
        cap.set(cv2.CAP_PROP_POS_FRAMES, int((i + 0.5) * total / n))
        ok, frame = cap.read()
        if ok:
            yield frame
    cap.release()


for path in sys.argv[1:]:
    out = {"path": path, "faces": 0, "embedding": None}
    if path.lower().endswith((".mp4", ".mov", ".m4v", ".webm", ".mkv")):
        found = [e for _, e, _ in (largest(f) for f in frames(path)) if e is not None]
        if found:
            mean = numpy.mean(found, axis=0)
            out |= {"faces": len(found), "embedding": (mean / numpy.linalg.norm(mean)).tolist(), "frames": [e.tolist() for e in found]}
    else:
        frame = cv2.imread(path)
        if frame is not None:
            count, emb, box = largest(frame)
            out |= {"faces": count, "embedding": None if emb is None else emb.tolist(), "box": box}
    print(json.dumps(out), flush=True)
