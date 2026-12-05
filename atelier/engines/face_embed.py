"""Face embeddings for avatars, run with FaceFusion's own Python (its venv has onnxruntime and the models).

    <facefusion>/.venv/bin/python face_embed.py [--all] IMAGE_OR_VIDEO ...   (cwd = the FaceFusion folder)

Prints one JSON line per input: {"path", "faces", "embedding", "box"} with the 512-d L2-normalised ArcFace embedding
(arcface_w600k_r50, the recogniser FaceFusion ships) of the largest face, or null when no face is found; "faces" counts
every face, "box" is the largest one's [x1, y1, x2, y2] (pictures only). A video
gives the mean of up to 8 evenly spaced frames, plus "frames": the per-frame embeddings, and "sampled": how many frames
were read ("faces" then counts the frames with a face). CPU only, ~0.1 s a face.
--all adds "all": every face, largest first, as {"box", "embedding"} (a video: "frames_all", one such list per sampled
frame, and "first_all" for its first frame). For group photos (which person is the avatar?) and pictures with several avatars.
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


def area(f):
    return (f.bounding_box[2] - f.bounding_box[0]) * (f.bounding_box[3] - f.bounding_box[1])


def every(faces):
    return [{"box": [round(float(v)) for v in f.bounding_box], "embedding": f.embedding_norm.round(5).tolist()}
            for f in sorted(faces, key=area, reverse=True)]


def largest(frame):
    faces = get_many_faces([frame])
    if not faces:
        return 0, None, None, []
    face = max(faces, key=area)
    return len(faces), face.embedding_norm, [round(float(v)) for v in face.bounding_box], faces


def frames(path: str, n: int = 8):
    cap = cv2.VideoCapture(path)
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)) or 1
    for i in range(n):
        cap.set(cv2.CAP_PROP_POS_FRAMES, int((i + 0.5) * total / n))
        ok, frame = cap.read()
        if ok:
            yield frame
    cap.release()


ALL = "--all" in sys.argv
for path in [a for a in sys.argv[1:] if a != "--all"]:
    out = {"path": path, "faces": 0, "embedding": None}
    if path.lower().endswith((".mp4", ".mov", ".m4v", ".webm", ".mkv")):
        sampled = [largest(f) for f in frames(path)]
        found = [e for _, e, _, _ in sampled if e is not None]
        out["sampled"] = len(sampled)  # frames read: "Face in 6 of 8 frames checked"
        if found:
            mean = numpy.mean(found, axis=0)
            out |= {"faces": len(found), "embedding": (mean / numpy.linalg.norm(mean)).tolist(), "frames": [e.tolist() for e in found]}
        if ALL:
            out["frames_all"] = [every(faces) for *_, faces in sampled]
            cap = cv2.VideoCapture(path)
            ok, first = cap.read()
            cap.release()
            out["first_all"] = every(get_many_faces([first])) if ok else []  # frame 0: where FaceFusion's reference faces are
    else:
        frame = cv2.imread(path)  # applies the EXIF rotation, like the app's pictures
        if frame is not None:
            count, emb, box, faces = largest(frame)
            out |= {"faces": count, "embedding": None if emb is None else emb.tolist(), "box": box}
            if ALL:
                out |= {"all": every(faces), "size": [frame.shape[1], frame.shape[0]]}
    print(json.dumps(out), flush=True)
