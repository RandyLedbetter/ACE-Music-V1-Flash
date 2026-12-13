"""A retake can extend a song, change its words or description, or rewrite one section and
keep the original music after it."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import numpy as np

from acemusic.lm import contract
from acemusic.lm.stages import LMStages
from acemusic.options import validate_options
from acemusic.session import Session
from acemusic.timeline import SAMPLES_PER_FRAME

FIRST, LAST = 2000, 34767
PLAN = "<think>\nbpm: 120\ncaption: A warm song\nduration: 20\nkeyscale: C major\nlanguage: en\ntimesignature: 4\n</think>"


def finished_song(root, frames=500, **options):
    """A complete 20-second song: music IDs, then the stop token the runtime appends."""
    song = Session(root, validate_options({"caption": "A warm song", "lyrics": "[Verse]\nla la", "seed": 1, **options}))
    pcm = np.zeros((frames * SAMPLES_PER_FRAME, 2), np.float32)
    song.timeline.latent = np.ones((frames, 128), np.float32)
    song.timeline.committed = len(pcm)
    song.append(0, pcm)
    song.state = {
        "stage": "music",
        "prefix": [1, 2, 3],
        "ids": [FIRST + (i % 50) for i in range(frames)] + [7],
        "music_tokens": [i % 50 for i in range(frames)],
        "music_id_range": [FIRST, LAST],
        "plan": PLAN,
        "metadata": contract.parse_cot_metadata(PLAN),
        "condition": {"caption": "A warm song", "lyrics": "[Verse]\nla la", "duration_seconds": 20},
        "lm_complete": True,
    }
    song.status = "complete"
    return song


class ForkOverrides(unittest.TestCase):
    def test_a_fork_without_overrides_is_unchanged(self):
        with TemporaryDirectory() as path:
            root = Path(path)
            song = finished_song(root)
            branch = song.fork(root, 2, 8)
            for name in ("rebuild_prefix", "splice_tail", "splice_limit"):
                self.assertNotIn(name, branch.state)
            self.assertEqual(branch.state["plan"], PLAN)
            self.assertEqual(branch.state["condition"], song.state["condition"])
            self.assertEqual({**branch.options, "seed": 1}, song.options)

    def test_an_extension_rewrites_the_plan_and_the_condition(self):
        with TemporaryDirectory() as path:
            root = Path(path)
            song = finished_song(root, max_duration=20)
            branch = song.fork(root, 2, 16, {"duration": 50, "lyrics": "[Verse]\nla la\n\n[Outro]\nbye"})
            self.assertEqual((branch.options["duration"], branch.options["max_duration"]), (50, None))
            self.assertEqual(branch.state["metadata"]["duration"], 50)
            self.assertEqual(contract.parse_cot_metadata(branch.state["plan"])["duration"], 50)
            self.assertEqual(branch.state["condition"]["duration_seconds"], 50)
            self.assertEqual(branch.state["condition"]["lyrics"], "[Verse]\nla la\n\n[Outro]\nbye")
            self.assertTrue(branch.state["rebuild_prefix"])
            self.assertEqual(len(branch.state["music_tokens"]), 400)
            # The source song is left as it was.
            self.assertEqual(song.state["plan"], PLAN)

    def test_a_new_caption_reaches_the_plan_as_valid_yaml(self):
        with TemporaryDirectory() as path:
            root = Path(path)
            song = finished_song(root)
            caption = "Gospel choir: big, joyful # handclaps"
            branch = song.fork(root, 2, 8, {"caption": caption})
            self.assertEqual(contract.parse_cot_metadata(branch.state["plan"])["caption"], caption)
            self.assertEqual(branch.state["condition"]["caption"], caption)
            self.assertEqual(branch.options["caption"], caption)

    def test_a_section_edit_keeps_the_original_tail_exactly(self):
        with TemporaryDirectory() as path:
            root = Path(path)
            song = finished_song(root)
            branch = song.fork(root, 3, 4, {"end_seconds": 9.99, "lyrics": "[Verse]\nla light"})
            self.assertEqual(branch.state["splice_limit"], 248)
            self.assertEqual(branch.state["splice_tail"]["music_tokens"], song.state["music_tokens"][248:])
            self.assertEqual(branch.state["splice_tail"]["ids"], song.state["ids"][248:])
            self.assertEqual(branch.state["ids"], song.state["ids"][:100])
            self.assertEqual(branch.events[-1]["section_end"], 248 / 25)

    def test_the_original_audio_returns_after_the_section(self):
        with TemporaryDirectory() as path:
            root = Path(path)
            song = finished_song(root)
            original = (np.arange(500 * SAMPLES_PER_FRAME * 2, dtype=np.float32) % 7).reshape(-1, 2)
            song.pcm.write_bytes(original.astype("<f4").tobytes())
            branch = song.fork(root, 3, 4, {"end_seconds": 10})
            rendered = np.full_like(original, 0.25)
            branch.pcm.write_bytes(rendered.astype("<f4").tobytes())
            branch.status = "complete"
            self.assertTrue(branch.restore_splice_tail(settle_seconds=2, fade_seconds=0.5))
            result = np.fromfile(branch.pcm, dtype="<f4").reshape(-1, 2)
            start, fade = 12 * 48000, 24000
            np.testing.assert_array_equal(result[:start], rendered[:start])
            np.testing.assert_array_equal(result[start + fade :], original[start + fade :])
            self.assertNotIn("splice_source", branch.state)
            # Once is enough, and a section that ended early (another length) is left alone.
            self.assertFalse(branch.restore_splice_tail())
            other = song.fork(root, 4, 4, {"end_seconds": 10})
            other.pcm.write_bytes(rendered[:-960].astype("<f4").tobytes())
            other.status = "complete"
            self.assertFalse(other.restore_splice_tail())

    def test_invalid_overrides_are_refused(self):
        with TemporaryDirectory() as path:
            root = Path(path)
            song = finished_song(root)
            for overrides in ({"bpm": 90}, {"duration": 3}, {"end_seconds": 2}, {"end_seconds": 30}):
                with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                    song.fork(root, 2, 4, overrides)

    def test_dropping_the_score_writes_the_rest_without_it(self):
        with TemporaryDirectory() as path:
            root = Path(path)
            song = finished_song(root, abc=True)
            song.state.update(abc="X:1\nK:C\nC|", abc_prompt_ids=[1], abc_tokens=[2])
            branch = song.fork(root, 2, 8, {"duration": 40, "drop_score": True})
            self.assertFalse(branch.options["abc"])
            self.assertNotIn("abc", branch.state)


class Characters:
    def encode(self, text, add_special_tokens=False):
        return [ord(c) for c in text]

    def decode(self, ids, skip_special_tokens=False):
        return "".join(chr(i) for i in ids)


class SectionLM(LMStages):
    """Writes new music up to the limit, ending early with a stop token when asked to."""

    def __init__(self, stop_early=False):
        self.tokenizer = Characters()
        self.first, self.last = FIRST, LAST
        self.think_id = ord(">")
        self.stop_early = stop_early
        self.prompts, self.limits = [], []

    def sample(self, state, *, seed, limit, cancel, emit):
        self.prompts.append(self.decode(state["prefix"]))
        self.limits.append(limit)
        count = limit - len(state["ids"]) - (10 if self.stop_early else 0)
        state["ids"].extend([FIRST + 60] * count)
        state["music_tokens"].extend([60] * count)
        if self.stop_early:
            state["ids"].append(7)
        return "stop", None


class SectionStages(unittest.TestCase):
    def run_branch(self, lm, overrides):
        with TemporaryDirectory() as path:
            root = Path(path)
            branch = finished_song(root).fork(root, 3, 4, overrides)
            events = []
            result = lm.run(
                {"options": branch.options, "state": branch.state, "cancel": str(root / "cancel")},
                lambda event, **values: events.append((event, values)),
            )
            return branch, result, events

    def test_the_prompt_is_encoded_again_with_the_new_lyrics_and_plan(self):
        lm = SectionLM()
        branch, _, _ = self.run_branch(lm, {"lyrics": "[Verse]\nla light", "duration": 30})
        user = contract.prepare_user_prompt("A warm song", "[Verse]\nla light") + "\n\n# Reference\nnone\nuse_abc: false"
        self.assertEqual(lm.prompts[0], contract.build_chat_prompt(user) + branch.state["plan"] + "\n\n")
        self.assertIn("duration: 30", lm.prompts[0])
        self.assertNotIn("rebuild_prefix", branch.state)

    def test_the_tail_follows_the_rewritten_section(self):
        lm = SectionLM()
        branch, result, events = self.run_branch(lm, {"end_seconds": 10, "lyrics": "[Verse]\nla light"})
        self.assertEqual(lm.limits, [250])
        tokens = branch.state["music_tokens"]
        self.assertEqual(result["music_frames"], 500)
        self.assertEqual(tokens[100:250], [60] * 150)
        self.assertEqual(tokens[250:], [i % 50 for i in range(250, 500)])
        self.assertEqual(branch.state["ids"][-1], 7)
        self.assertNotIn("splice_tail", branch.state)
        tail = [values for event, values in events if event == "delta"][-1]
        self.assertEqual(tail["music_tokens"], [i % 50 for i in range(250, 500)])
        self.assertIn(("splice", {"section_end_frame": 250, "tail_frames": 250}), events)

    def test_an_early_stop_inside_the_section_is_dropped(self):
        branch, _, events = self.run_branch(SectionLM(stop_early=True), {"end_seconds": 10})
        ids = branch.state["ids"]
        self.assertEqual(ids.count(7), 1)
        self.assertEqual(ids[-1], 7)
        self.assertIn(("splice", {"section_end_frame": 240, "tail_frames": 250}), events)


if __name__ == "__main__":
    unittest.main()
