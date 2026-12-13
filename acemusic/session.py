"""One song version on disk: options, token cursor, events and committed audio."""

from copy import deepcopy
import json
from pathlib import Path
import re
from threading import Event, RLock
from time import perf_counter
from uuid import uuid4

import numpy as np

from .lm import contract
from .options import validate_options
from .timeline import FRAME_RATE, SAMPLE_RATE, SAMPLES_PER_FRAME, Timeline


class Session:
    """Persist a version's exact token cursor, events and committed audio."""

    def __init__(self, root: Path, options: dict, key: str | None = None):
        self.id = key or uuid4().hex
        self.directory = root / self.id
        self.directory.mkdir(exist_ok=True)
        self.options = options
        self.timeline = Timeline(options["redo"], fixed_window=options.get("fixed_window", False))
        self.state = None
        self.events = []
        self.lock = RLock()
        self.listening_lock = RLock()
        self.listening_frames = -1
        self.listening_gain = 1.0
        self.status = "created"
        self.started = perf_counter()
        self.first_pcm = False
        # The language model's cancel key; only the C++ runtime's native program creates and
        # watches this file. The request itself is kept in memory: ``cancelled``.
        self.cancel = self.directory / "cancel"
        self.cancelled = Event()
        # Set by the pipeline while this version's language-model job runs: forwards a cancel.
        self.on_cancel = None
        self.pcm = self.directory / "audio.f32"
        self.pcm.touch(exist_ok=True)

    def request_cancel(self):
        """Stop this version's generation: its audio loop sees it at once, its language model next."""
        with self.lock:
            if self.cancelled.is_set():
                return
            self.cancelled.set()
            if self.on_cancel is not None:
                self.on_cancel()

    def emit(self, event: str, **fields):
        """Publish contiguous sequence numbers and the time relative to this version."""
        with self.lock:
            entry = dict(
                event=event, id=self.id, seq=len(self.events) + 1, elapsed=perf_counter() - self.started, **fields
            )
            with (self.directory / "events.jsonl").open("a", encoding="utf-8") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
            self.events.append(entry)

    def save(self):
        """Write recovery data without exposing a partially written cursor."""
        with self.lock:
            state_file = self.directory / "state.npz"
            tmp = self.directory / "state.tmp.npz"
            metadata = json.dumps(
                {
                    "id": self.id,
                    "options": self.options,
                    "state": self.state,
                    "status": self.status,
                    "committed": self.timeline.committed,
                    "retake": self.timeline.retake,
                },
                ensure_ascii=False,
            )
            np.savez(
                tmp,
                metadata=metadata,
                latent=self.timeline.latent,
                pending=self.timeline.pending,
                first_packet_latent=self.timeline.first_packet_latent,
            )
            tmp.replace(state_file)

    @classmethod
    def saved_metadata(cls, checkpoint_path: Path):
        """Read the history header without loading latent or PCM arrays."""
        with np.load(checkpoint_path, allow_pickle=False) as checkpoint:
            return json.loads(checkpoint["metadata"].item())

    @classmethod
    def restore(cls, root: Path, key: str):
        """Load the most recently saved pause or completion point."""
        directory = root / key
        with np.load(directory / "state.npz", allow_pickle=False) as checkpoint:
            saved = json.loads(checkpoint["metadata"].item())
            version = cls(root, saved["options"], key)
            version.state = saved["state"]
            version.timeline.latent = checkpoint["latent"]
            version.timeline.pending = checkpoint["pending"]
            # An uploaded song is audio only: no DiT latent stands behind it.
            if saved["committed"] and not len(version.timeline.latent) and not saved["options"].get("upload"):
                # Some snapshots keep the first DiT result only in the worker output.
                if "first_packet_latent" in checkpoint:
                    prefix = checkpoint["first_packet_latent"]
                else:
                    prefix = np.load(directory / "window.npy", allow_pickle=False)
                frames = saved["committed"] // SAMPLES_PER_FRAME
                if prefix.ndim != 2 or prefix.shape[1] != 128 or len(prefix) < frames:
                    raise ValueError("stored first-packet latent does not cover the published audio")
                version.timeline.first_packet_latent = prefix[:frames].copy()
        if version.pcm.stat().st_size != saved["committed"] * 8:
            raise ValueError("stored PCM length does not match the saved cursor")
        version.timeline.committed = saved["committed"]
        version.timeline.retake = saved.get("retake", False)
        version.status = saved["status"]
        if version.status == "running":
            version.status = "paused"
        version.events = [json.loads(line) for line in (directory / "events.jsonl").read_text().splitlines()]
        if version.events:
            # Continue the timeline after restart without mixing in offline time.
            version.started = perf_counter() - version.events[-1]["elapsed"]
        version.first_pcm = version.timeline.committed > 0
        return version

    def append(self, start: int, values: np.ndarray, *, retained=False):
        """Append samples once and give the client a seekable absolute range."""
        if not len(values):
            return
        with self.lock, self.pcm.open("ab") as stream:
            if stream.tell() != start * 8:
                raise RuntimeError("PCM append would overwrite the committed prefix")
            stream.write(np.asarray(values, dtype="<f4").tobytes())
        self.emit("audio", start=start, end=start + len(values), sample_rate=SAMPLE_RATE, retained=retained)
        if not retained and not self.first_pcm:
            self.first_pcm = True
            self.emit("first_pcm", samples=len(values))

    def fork(self, root: Path, seed: int, seconds: float, overrides: dict | None = None):
        """Start a version at an even music-token frame and copy only the immutable prefix.

        ``overrides`` may give a new ``caption``, ``lyrics`` or ``duration`` (an extension
        when it is longer than the song), ``drop_score`` to write the rest without the score,
        and ``end_seconds`` to write only up to that point and keep the original after it
        (a section edit).
        """
        overrides = dict(overrides or {})
        end_seconds = overrides.pop("end_seconds", None)
        drop_score = bool(overrides.pop("drop_score", False))
        unknown = set(overrides) - {"caption", "lyrics", "duration"}
        if unknown:
            raise ValueError(f"unknown retake overrides: {', '.join(sorted(unknown))}")
        with self.lock:
            if not self.state or self.state["stage"] != "music":
                raise ValueError("audio Retake requires a music-token generation cursor")
            if not 0 <= seconds <= self.timeline.committed / SAMPLE_RATE:
                raise ValueError("cut is outside the committed audio")
            frame = int(seconds * FRAME_RATE) // 2 * 2
            changes = dict(overrides)
            if "duration" in changes:
                # A longer song than the original ceiling is the point of an extension.
                changes["max_duration"] = None
            if drop_score:
                changes.update(abc=False, score=None)
            options = validate_options({**self.options, **changes, "seed": seed})
            if "duration" in overrides and options["duration"] * FRAME_RATE <= frame:
                raise ValueError("the new length must be longer than the cut")
            end_frame = None
            if end_seconds is not None:
                end_frame = int(float(end_seconds) * FRAME_RATE) // 2 * 2
                if not frame < end_frame <= len(self.state["music_tokens"]):
                    raise ValueError("the section must end after the cut and within the song")
            branch = self.new_branch(root, options)
            pcm = np.fromfile(self.pcm, dtype="<f4").reshape(-1, 2)
            branch.timeline = self.timeline.fork(frame, pcm)
            branch.append(0, pcm[: branch.timeline.committed], retained=True)
            branch.state = deepcopy(self.state)
            raw = branch.state["music_tokens"][:frame]
            # Preserve actual token IDs, including any non-music separators in the prefix.
            first, last = branch.state["music_id_range"]
            if frame:
                position = 0
                count = 0
                for position, token in enumerate(branch.state["ids"], 1):
                    count += first <= token <= last
                    if count == frame:
                        break
                if count != frame:
                    raise ValueError("cut is outside the retained music-token ID prefix")
            else:
                position = 0
            if end_frame is not None:
                # The original IDs after the section, from the end_frame-th music token on.
                end_position = position
                count = frame
                for end_position in range(position, len(branch.state["ids"])):
                    if count == end_frame:
                        break
                    count += first <= branch.state["ids"][end_position] <= last
                else:
                    end_position = len(branch.state["ids"])
                branch.state["splice_tail"] = {
                    "ids": branch.state["ids"][end_position:],
                    "music_tokens": branch.state["music_tokens"][end_frame:],
                }
                branch.state["splice_limit"] = position + (end_frame - frame)
                branch.state["splice_source"] = {"pcm": str(self.pcm), "end_frame": end_frame}
            branch.state["ids"] = branch.state["ids"][:position]
            branch.state["music_tokens"] = raw
            branch.state.pop("lm_complete", None)
            if overrides or drop_score:
                branch.retarget(overrides, drop_score)
            branch.emit("plan", text=branch.state.get("plan", ""))
            branch.emit("metadata", metadata=branch.state.get("metadata", {}))
            if branch.state.get("abc"):
                branch.emit("abc", text=branch.state["abc"])
                branch.emit("stage_end", stage="abc", reason="retained")
            section = {"section_end": end_frame / FRAME_RATE} if end_frame is not None else {}
            branch.emit(
                "fork", source=self.id, cut_frame=frame, seconds=frame / FRAME_RATE, seed=branch.options["seed"], **section
            )
            branch.save()
            return branch

    def restore_splice_tail(self, settle_seconds: float = 2.0, fade_seconds: float = 0.5):
        """After a section edit, play the original audio again once the rewritten section is over.

        The music after the section is the original's own tokens, so the original audio is right
        for it; only the first seconds after the seam, where the new section's rendering leads
        into it, are kept, then a crossfade returns to the original. A section that ended early
        moved the tail, and is left as rendered.
        """
        info = (self.state or {}).pop("splice_source", None)
        if not info or self.status != "complete":
            return False
        source = Path(info["pcm"])
        if not source.is_file() or source.stat().st_size != self.pcm.stat().st_size:
            return False
        start = int((info["end_frame"] / FRAME_RATE + settle_seconds) * SAMPLE_RATE)
        fade = int(fade_seconds * SAMPLE_RATE)
        with self.lock:
            new = np.memmap(self.pcm, dtype="<f4", mode="r+").reshape(-1, 2)
            if start + fade >= len(new):
                del new
                return False
            old = np.memmap(source, dtype="<f4", mode="r").reshape(-1, 2)
            weight = np.linspace(0, 1, fade, dtype=np.float32)[:, None]
            new[start : start + fade] = (1 - weight) * new[start : start + fade] + weight * old[start : start + fade]
            new[start + fade :] = old[start + fade :]
            new.flush()
            del new, old
        return True

    def retarget(self, overrides: dict, drop_score: bool):
        """Carry a retake's new caption, lyrics or length into its plan and DiT condition.

        The language model's music prefix holds the prompt and the plan as tokens; this process
        has no tokenizer, so ``rebuild_prefix`` asks the language model to encode it again.
        """
        state = self.state
        plan = state.get("plan", "")
        metadata = dict(state.get("metadata") or {})
        condition = dict(state.get("condition") or {})
        if "duration" in overrides and plan:
            duration = self.options["duration"]
            plan = contract.replace_cot_duration(plan, duration, units_per_second=1)
            metadata["duration"] = duration
            condition["duration_seconds"] = duration
        if "caption" in overrides:
            if plan:
                # A JSON string is a valid YAML scalar whatever the caption holds.
                plan = contract.replace_cot_field(plan, "caption", json.dumps(self.options["caption"], ensure_ascii=False))
            metadata["caption"] = self.options["caption"]
            condition.update(caption=self.options["caption"], caption_source="user_input")
        if "lyrics" in overrides:
            condition["lyrics"] = self.options["lyrics"]
        if drop_score:
            for name in ("abc", "abc_prompt_ids", "abc_tokens"):
                state.pop(name, None)
        state.update(plan=plan, metadata=metadata, condition=condition, rebuild_prefix=True)

    def fork_score(self, root: Path, seed: int, prefix: str):
        """Reuse the model's own ABC prefix and regenerate its dependent audio."""
        with self.lock:
            if not self.state or not self.state.get("condition") or not self.options["abc"]:
                raise ValueError("ABC Retake requires an existing score")
            state = deepcopy(self.state)
            latest = next((e["text"] for e in reversed(self.events) if e["event"] == "abc"), "")
            source = state.get("abc") or latest
            ends_at_boundary = prefix.rstrip().endswith(("|", "]", ":")) or re.search(r"^K:[^\n]*\n\s*\Z", prefix, re.M)
            if not prefix or not source.startswith(prefix) or not ends_at_boundary:
                raise ValueError("The selected bars are not a complete prefix of the original score")
            if state["stage"] != "abc":
                state["prefix"] = state.pop("abc_prompt_ids")
                state["ids"] = state.pop("abc_tokens")
            state.pop("abc", None)
            state.pop("lm_complete", None)
            state.update(stage="abc", music_tokens=[], abc_cut=prefix)
            branch = self.new_branch(root, validate_options({**self.options, "seed": seed}))
            branch.state = state
            branch.emit("plan", text=state.get("plan", ""))
            branch.emit("metadata", metadata=state["metadata"])
            branch.emit("fork", source=self.id, seed=branch.options["seed"])
            branch.save()
            return branch

    def new_branch(self, root, options):
        """A new session for a retake; the executor overrides this to use the ID the Rust service chose."""
        return Session(root, options)
