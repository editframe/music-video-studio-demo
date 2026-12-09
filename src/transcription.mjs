export function transcriptCues(
  segments,
  audio,
  makeId = () => crypto.randomUUID(),
) {
  const origin = audio.projectOriginMs ?? 0;
  const duration = audio.durationMs > 0 ? audio.durationMs : Infinity;
  return segments
    .flatMap((segment) => {
      const start = Math.max(0, Math.round(segment.startMs), -origin);
      const end = Math.min(duration, Math.round(segment.endMs));
      if (!(end > start) || !segment.text?.trim()) return [];
      const words = segment.words?.flatMap((word) => {
        const wordStart = Math.max(start, Math.round(word.startMs));
        const wordEnd = Math.min(end, Math.round(word.endMs));
        return wordEnd > wordStart && word.text?.trim()
          ? [
              {
                startMs: origin + wordStart,
                endMs: origin + wordEnd,
                text: word.text,
              },
            ]
          : [];
      });
      return [
        {
          id: makeId(),
          startMs: origin + start,
          endMs: origin + end,
          text: segment.text,
          ...(words?.length ? { words } : {}),
        },
      ];
    })
    .sort((left, right) => left.startMs - right.startMs);
}

function normWord(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function updateCueWords(cue, nextText) {
  if (!Array.isArray(cue?.words) || cue.words.length === 0) return undefined;
  const oldTokens = String(cue.text ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const nextTokens = String(nextText ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!nextTokens.length || nextTokens.length > 150) return undefined;

  if (
    oldTokens.length === cue.words.length &&
    nextTokens.length === cue.words.length
  ) {
    return cue.words.map((word, idx) => ({
      ...word,
      text: nextTokens[idx].slice(0, 80),
    }));
  }

  // Preserve exact acoustic timings for unchanged leading and trailing words,
  // and distribute edited interior tokens proportionally across the remaining span.
  const words = cue.words;
  let prefix = 0;
  while (
    prefix < words.length &&
    prefix < nextTokens.length &&
    normWord(words[prefix].text) === normWord(nextTokens[prefix])
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < words.length - prefix &&
    suffix < nextTokens.length - prefix &&
    normWord(words[words.length - 1 - suffix].text) ===
      normWord(nextTokens[nextTokens.length - 1 - suffix])
  ) {
    suffix += 1;
  }

  const keptHead = words.slice(0, prefix).map((word, idx) => ({
    ...word,
    text: nextTokens[idx].slice(0, 80),
  }));
  const keptTail = words
    .slice(words.length - suffix)
    .map((word, idx) => ({
      ...word,
      text: nextTokens[nextTokens.length - suffix + idx].slice(0, 80),
    }));
  const midTokens = nextTokens.slice(prefix, nextTokens.length - suffix);
  if (!midTokens.length) {
    const joined = [...keptHead, ...keptTail];
    if (keptHead.length && keptTail.length) {
      joined[keptHead.length - 1] = {
        ...joined[keptHead.length - 1],
        endMs: Math.max(
          joined[keptHead.length - 1].endMs,
          joined[keptHead.length].startMs,
        ),
      };
    }
    return joined;
  }

  const cueStart = Number.isFinite(cue.startMs) ? cue.startMs : words[0].startMs;
  const cueEnd = Number.isFinite(cue.endMs)
    ? cue.endMs
    : words.at(-1).endMs;
  let winStart = keptHead.length ? keptHead.at(-1).endMs : words[0].startMs;
  let winEnd = keptTail.length ? keptTail[0].startMs : words.at(-1).endMs;
  winStart = Math.max(cueStart, winStart);
  winEnd = Math.min(cueEnd, Math.max(winStart, winEnd));

  const minNeeded = midTokens.length * 40;
  if (winEnd - winStart < minNeeded) {
    if (keptHead.length && keptHead.at(-1).endMs - keptHead.at(-1).startMs > 80) {
      const give = Math.min(
        Math.floor((keptHead.at(-1).endMs - keptHead.at(-1).startMs) * 0.4),
        minNeeded,
      );
      keptHead[keptHead.length - 1].endMs -= give;
      winStart = keptHead.at(-1).endMs;
    }
    if (
      winEnd - winStart < minNeeded &&
      keptTail.length &&
      keptTail[0].endMs - keptTail[0].startMs > 80
    ) {
      const give = Math.min(
        Math.floor((keptTail[0].endMs - keptTail[0].startMs) * 0.4),
        minNeeded - (winEnd - winStart),
      );
      keptTail[0].startMs += give;
      winEnd = keptTail[0].startMs;
    }
  }
  if (winEnd - winStart < midTokens.length) return undefined;

  const weights = midTokens.map((token) => Math.max(1, token.length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  let cursor = winStart;
  let accWeight = 0;
  const midWords = midTokens.map((token, idx) => {
    accWeight += weights[idx];
    const remaining = midTokens.length - idx - 1;
    const idealEnd =
      remaining === 0
        ? winEnd
        : Math.min(
            winEnd - remaining,
            winStart + Math.round(((winEnd - winStart) * accWeight) / totalWeight),
          );
    const startMs = cursor;
    const endMs = Math.max(startMs + 1, idealEnd);
    cursor = endMs;
    return { startMs, endMs, text: token.slice(0, 80) };
  });

  return [...keptHead, ...midWords, ...keptTail];
}
