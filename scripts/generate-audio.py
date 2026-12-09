#!/usr/bin/env python3
"""Arrange two original stereo demo tracks and their editor fixtures."""

import json
import math
import random
import subprocess
import tempfile
import wave
from array import array
from functools import lru_cache
from pathlib import Path
from sys import byteorder

ROOT = Path(__file__).resolve().parents[1]
RATE = 32_000
TAU = math.tau

VOICES = {
    "pad": (0.28, 0.5, (1.0, 0.25, 0.125, 0.045)),
    "bass": (0.014, 0.092, (1.0, 0.32, 0.15)),
    "keys": (0.010, 0.24, (1.0, 0.15, 0.28)),
    "lead": (0.022, 0.16, (1.0, 0.42, 0.16, 0.1)),
    "chime": (0.004, 0.33, (1.0, 0.0, 0.2, 0.09)),
    "air": (0.11, 0.32, (1.0, 0.12, 0.24, 0.18, 0.05)),
}


@lru_cache(maxsize=192)
def synth_note(note, hold, voice, cents):
    attack, release, harmonics = VOICES[voice]
    pitch = 440 * (2 ** ((note - 69 + cents / 100) / 12))
    attack_samples = max(round(attack * RATE), 1)
    hold_samples = max(round(hold * RATE), attack_samples)
    release_samples = round(release * RATE)
    end = hold_samples + release_samples
    phases = [TAU * pitch * (i + 1) / RATE for i in range(len(harmonics))]
    samples = array("f")
    for index in range(end):
        if index < attack_samples:
            envelope = (index / attack_samples) ** 0.72
        elif index < hold_samples:
            envelope = 1.0
        else:
            envelope = (1 - (index - hold_samples) / release_samples) ** 1.8
        if voice in {"keys", "chime", "bass"}:
            envelope *= 0.48 + 0.52 * math.exp(-index / (RATE * 0.13))
        modulation = 0.11 * math.sin(TAU * 4.5 * index / RATE) if voice in {"lead", "air"} else 0
        tone = sum(gain * math.sin(phase * index + modulation) for gain, phase in zip(harmonics, phases))
        samples.append(tone * envelope)
    return samples


@lru_cache(maxsize=32)
def percussion(kind, variant):
    rng = random.Random(31_603 + variant)
    length = {"kick": 0.36, "snare": 0.24, "hat": 0.09, "open": 0.24, "swell": 0.55}[kind]
    samples = array("f")
    phase = 0.0
    smooth = 0.0
    for sample in range(round(length * RATE)):
        time = sample / RATE
        noise = rng.uniform(-1, 1)
        high = noise - smooth
        smooth += 0.16 * (noise - smooth)
        attack = min(time / 0.004, 1)
        if kind == "kick":
            phase += TAU * (49 + 102 * math.exp(-time / 0.03)) / RATE
            tone = (math.sin(phase) + high * 0.12 * math.exp(-time / 0.008)) * math.exp(-time / 0.074)
        elif kind == "snare":
            tone = (0.7 * high + 0.36 * math.sin(TAU * 169 * time)) * math.exp(-time / 0.07)
            tone *= 0.75 + 0.25 * math.cos(TAU * 31 * time)
        elif kind == "swell":
            tone = (0.68 * high + 0.32 * math.sin(TAU * (134 * time + 640 * time * time))) * (time / length) ** 2.4
            tone *= min((length - time) / 0.025, 1)
        else:
            decay = 0.022 if kind == "hat" else 0.08
            tone = high * math.exp(-time / decay)
        samples.append(tone * attack)
    return samples


class Mix:
    def __init__(self, seconds):
        self.length = round(seconds * RATE)
        self.left = array("f", [0]) * self.length
        self.right = array("f", [0]) * self.length

    def add(self, start, samples, gain, pan=0):
        index = round(start * RATE)
        left_gain = gain * math.sqrt((1 - pan) / 2)
        right_gain = gain * math.sqrt((1 + pan) / 2)
        length = min(len(samples), self.length - index)
        for offset in range(length):
            sample = samples[offset]
            self.left[index + offset] += sample * left_gain
            self.right[index + offset] += sample * right_gain

    def note(self, start, duration, pitch, voice, gain, pan=0, cents=0, echo=0):
        samples = synth_note(pitch, round(duration, 4), voice, cents)
        self.add(start, samples, gain, pan)
        if echo:
            self.add(start + echo, samples, gain * 0.24, -0.64)
            self.add(start + 2 * echo, samples, gain * 0.12, 0.62)

    def drum(self, start, kind, gain, pan=0, variant=0):
        self.add(start, percussion(kind, variant), gain, pan)

    def write(self, destination):
        max_amplitude = max(max(map(abs, self.left)), max(map(abs, self.right)), 0.01)
        gain = 1.16 / max_amplitude
        pcm = array("h")
        bins = [0] * 192
        attack = round(0.018 * RATE)
        release = round(0.46 * RATE)
        for index, (left, right) in enumerate(zip(self.left, self.right)):
            fade = min(index / attack, (self.length - 1 - index) / release, 1.0)
            left = math.tanh(gain * left) * fade
            right = math.tanh(gain * right) * fade
            pcm.append(round(32_767 * left))
            pcm.append(round(32_767 * right))
            column = index * len(bins) // self.length
            bins[column] = max(bins[column], abs(left), abs(right))
        if byteorder == "big":
            pcm.byteswap()
        with tempfile.TemporaryDirectory(prefix="studio-audio-") as tmp:
            source = Path(tmp) / "source.wav"
            with wave.open(str(source), "wb") as target:
                target.setnchannels(2)
                target.setsampwidth(2)
                target.setframerate(RATE)
                target.writeframes(pcm.tobytes())
            subprocess.run(
                [
                    "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(source),
                    "-map_metadata", "-1", "-ar", "48000", "-c:a", "libmp3lame", "-b:a", "160k", str(destination),
                ],
                check=True,
            )
        peak = max(bins)
        return [round((level / peak) ** 0.74, 3) for level in bins]


def arrange(track):
    beat = 60 / track["bpm"]
    mix = Mix(track["bars"] * 4 * beat)
    progression = track["progression"]
    contrast = track["bpm"] != 120
    for bar in range(track["bars"]):
        start = bar * 4 * beat
        chord = progression[bar // 2 % len(progression)]
        root, *tones = chord
        weight = 1 if bar >= track["chorusBar"] else 0.58 if bar >= 5 else 0.24
        tail = bar >= track["bars"] - 3
        for index, pitch in enumerate(tones):
            separation = -0.7 + index * 0.40
            mix.note(start, beat * 3.82, pitch, "pad", 0.032 if tail else 0.045, separation)
            mix.note(start + 0.018, beat * 3.65, pitch + 12, "pad", 0.024, -separation, 5 - 3 * index)
        if not tail:
            for index in range(8):
                gate = index % 3 != 1 or contrast
                if gate:
                    tone = tones[track["arpeggio"][index] % len(tones)] + (24 if contrast else 12)
                    step = index / 2 + (0.055 if contrast and index % 2 else 0)
                    mix.note(start + step * beat, 0.18 * beat, tone, "keys", 0.062 + weight * 0.024, (-1) ** index * 0.30, echo=beat * 0.75)
        if bar < 3 or tail:
            continue
        for index, offset in enumerate(track["kick"]):
            mix.drum(start + offset * beat, "kick", 0.28 + weight * 0.105, variant=index)
            bass = root + (12 if index == 2 and contrast else 0)
            mix.note(start + (offset + 0.08) * beat, beat * (0.29 if contrast else 0.52), bass, "bass", 0.145 + 0.055 * weight)
        for offset in (1, 3):
            mix.drum(start + offset * beat, "snare", 0.12 + weight * 0.055, 0.04, variant=bar % 3)
            if weight == 1:
                mix.drum(start + offset * beat + 0.022, "snare", 0.051, -0.46, variant=2)
        for index in range(8):
            offset = index / 2 + (0.08 if contrast and index % 2 else 0)
            mix.drum(start + offset * beat, "hat", 0.034 + (index % 2) * 0.038, (-1) ** index * 0.34, variant=index % 4)
        if bar % 2 == 1:
            mix.drum(start + 3.52 * beat, "open", 0.065 + weight * 0.025, 0.46)
        if bar >= track["chorusBar"]:
            phrase = track["motif"][bar % len(track["motif"])]
            for timing, index in zip((0.27, 0.92, 1.54, 2.11, 2.86, 3.48), phrase):
                pitch = tones[abs(index) % len(tones)] + (24 if index >= 0 else 12)
                mix.note(start + timing * beat, 0.52 * beat, pitch, "lead", 0.071, -0.08, echo=beat * 0.75)
            mix.note(start + beat * 0.48, beat * 2.06, tones[1] + 12, "air", 0.037, 0.50)
        if bar == track["chorusBar"] - 1:
            mix.drum(start + 4 * beat - 0.55, "swell", 0.16, -0.32)
        if bar == track["chorusBar"]:
            mix.note(start, beat * 0.61, tones[-1] + 24, "chime", 0.16, 0.26, echo=beat * 0.50)
    return mix


def make_lyrics(items):
    lyrics = []
    for start_ms, end_ms, text in items:
        words = text.split()
        span = end_ms - start_ms
        weights = [max(3, len(word.strip(".,!?"))) + 2 for word in words]
        total = sum(weights)
        elapsed = 0
        word_cues = []
        for word, weight in zip(words, weights):
            first = start_ms + round(span * elapsed / total)
            elapsed += weight
            last = start_ms + round(span * elapsed / total)
            word_cues.append({"startMs": first, "endMs": last, "text": word})
        lyrics.append({"startMs": start_ms, "endMs": end_ms, "text": text, "words": word_cues})
    return lyrics


specifications = [
    {
        "id": "night-signal", "title": "Night Signal", "artist": "Editframe Studio Sessions",
        "bpm": 120, "bars": 36, "chorusBar": 24, "start": 48_000,
        "progression": [(42, 54, 57, 61, 64), (38, 54, 57, 61, 62), (45, 57, 61, 64, 68), (40, 56, 59, 64, 66)],
        "arpeggio": (0, 2, 1, 3, 0, 2, 3, 1),
        "motif": [(1, 2, 2, 3, 2, -1), (0, 1, 3, 2, -1, 2)],
        "kick": (0, 1.55, 2.5, 3.60),
        "sections": [("Intro", 0), ("Verse", 6), ("Build", 16), ("Chorus", 24), ("Outro", 30)],
        "lyrics": [
            (13_300, 16_200, "Blue windows flicker on"),
            (18_100, 21_200, "Every block is breathing"),
            (25_300, 28_200, "We take the long way home"),
            (33_000, 36_600, "The quiet keeps us moving"),
            (43_200, 46_600, "Hear it underneath the street"),
            (49_300, 52_000, "Leave the station lights on"),
            (54_400, 57_300, "We can find our way"),
            (58_000, 59_900, "Follow the night signal"),
            (64_100, 67_000, "A little light stays on"),
        ],
    },
    {
        "id": "glass-tides", "title": "Glass Tides", "artist": "Editframe Studio Sessions",
        "bpm": 112, "bars": 30, "chorusBar": 16, "start": 34_286,
        "progression": [(43, 55, 58, 62, 65), (46, 53, 57, 60, 65), (48, 55, 58, 63, 67), (41, 53, 55, 60, 65)],
        "arpeggio": (3, 1, 0, 2, 3, 0, 1, 2),
        "motif": [(3, 2, 1, 0, -1, 2), (2, 0, 1, 2, 3, -2), (1, 1, 2, 3, 2, -3)],
        "kick": (0, 1.70, 2.18, 3.30),
        "sections": [("Intro", 0), ("Verse", 4), ("Break", 12), ("Chorus", 16), ("Outro", 24)],
        "lyrics": [
            (10_330, 12_900, "When the water settles"),
            (15_000, 17_800, "Keep the shimmer close"),
            (25_100, 28_200, "Salt on the edge of day"),
            (35_700, 38_400, "Carry me through the blue"),
            (40_500, 43_400, "Glass tides breaking slowly"),
            (44_000, 46_100, "We slip into the light"),
            (55_000, 58_900, "The whole horizon opens"),
        ],
    },
]


def main():
    media_dir = ROOT / "public" / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    fixtures = []
    for specification in specifications:
        asset = specification["id"] + ".mp3"
        mix = arrange(specification)
        duration = round(mix.length * 1000 / RATE)
        sections = [
            {"label": name, "startMs": round(bar * 240_000 / specification["bpm"])}
            for name, bar in specification["sections"]
        ]
        for index, section in enumerate(sections):
            section["endMs"] = sections[index + 1]["startMs"] if index + 1 < len(sections) else duration
        fixtures.append({
            "id": specification["id"], "title": specification["title"], "artist": specification["artist"],
            "audioAssetId": asset, "durationMs": duration, "bpm": specification["bpm"],
            "range": {"startMs": specification["start"], "endMs": specification["start"] + 12_000},
            "peaks": mix.write(media_dir / asset), "lyrics": make_lyrics(specification["lyrics"]), "sections": sections,
        })
        print(f"Rendered {asset}, {duration / 1000:.3f} seconds", flush=True)
    fixture_path = ROOT / "src" / "tracks.mjs"
    fixture_path.parent.mkdir(parents=True, exist_ok=True)
    source = "// Original audio and editorial cues generated by scripts/generate-audio.py.\n"
    source += "export const tracks = " + json.dumps(fixtures, indent=2, ensure_ascii=False) + ";\n\nexport default tracks;\n"
    fixture_path.write_text(source, encoding="utf-8")


if __name__ == "__main__":
    main()
