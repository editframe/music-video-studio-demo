import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, constants, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_ALIGNER_BIN =
  process.env.STUDIO_ALIGNER_BIN || "/opt/studio-aligner/align-cli";
export const DEFAULT_ALIGNER_MODEL =
  process.env.STUDIO_ALIGNER_MODEL || "/opt/studio-aligner/model.bin";
export const DEFAULT_FFMPEG_BIN = process.env.STUDIO_FFMPEG_BIN || "ffmpeg";

const MAX_TIME_MS = 24 * 60 * 60 * 1000;
const MICRO_GAP_BRIDGE_MS = 140;

async function isExecutable(filePath) {
  try {
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function isReadable(filePath) {
  try {
    await access(filePath, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export async function hasAcousticAligner({
  alignerBin = DEFAULT_ALIGNER_BIN,
  modelPath = DEFAULT_ALIGNER_MODEL,
} = {}) {
  const [binOk, modelOk] = await Promise.all([
    isExecutable(alignerBin),
    isReadable(modelPath),
  ]);
  return binOk && modelOk;
}

const NON_LEXICAL_RE =
  /^(?:\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|<[^>]*>|music|instrumental|silence|applause|laughter)$/i;

export function parseAlignerOutput(payload) {
  const items = Array.isArray(payload?.transcription)
    ? payload.transcription
    : [];
  const words = [];
  let bracketDepth = 0;
  let bracketRun = 0;

  for (const item of items) {
    const raw = typeof item?.text === "string" ? item.text : "";
    const cleaned = raw.replace(/[♪♫♬♩]+/g, "");
    const trimmed = cleaned.trim();
    if (!trimmed) continue;

    // Track multi-token stage directions such as "(upbeat" "music)" or "[soft" "guitar]"
    const opens = (trimmed.match(/[\[(]/g) || []).length;
    const closes = (trimmed.match(/[\])]/g) || []).length;
    if (bracketDepth > 0 || opens > closes || /^[\[(]/.test(trimmed)) {
      bracketDepth = Math.max(0, bracketDepth + opens - closes);
      bracketRun += 1;
      if (bracketRun > 6) {
        bracketDepth = 0;
        bracketRun = 0;
      }
      if (bracketDepth > 0 || /[\])]$/.test(trimmed)) {
        if (bracketDepth === 0) bracketRun = 0;
        continue;
      }
    }
    bracketRun = 0;

    if (NON_LEXICAL_RE.test(trimmed)) continue;
    // Skip pure punctuation tokens unless merging onto the previous word
    const hasAlphaNum = /[\p{L}\p{N}]/u.test(trimmed);
    const fromMs = Math.max(
      0,
      Math.min(MAX_TIME_MS, Math.round(Number(item?.offsets?.from ?? 0))),
    );
    const rawToMs = Math.max(
      fromMs,
      Math.min(MAX_TIME_MS, Math.round(Number(item?.offsets?.to ?? fromMs))),
    );
    const toMs = Math.max(fromMs + 60, rawToMs);

    const startsWithSpace = /^\s/.test(cleaned);
    const prev = words.at(-1);
    if (
      prev &&
      (!hasAlphaNum || (!startsWithSpace && fromMs - prev.endMs <= 120))
    ) {
      prev.text = (prev.text + trimmed).slice(0, 80);
      prev.endMs = Math.max(prev.endMs, toMs);
      continue;
    }
    if (!hasAlphaNum) continue;

    // Prevent slight overlap with previous word
    if (prev && fromMs < prev.endMs) {
      const mid = Math.max(prev.startMs + 40, fromMs);
      prev.endMs = mid;
    }
    const startMs = prev ? Math.max(prev.endMs, fromMs) : fromMs;
    const endMs = Math.max(startMs + 60, toMs);

    words.push({
      startMs,
      endMs,
      text: trimmed.slice(0, 80),
    });
  }

  return words;
}

function bridgeMicroGaps(words) {
  const bridged = words.map((w) => ({ ...w }));
  for (let i = 0; i + 1 < bridged.length; i += 1) {
    const gap = bridged[i + 1].startMs - bridged[i].endMs;
    if (gap > 0 && gap <= MICRO_GAP_BRIDGE_MS) {
      bridged[i].endMs = bridged[i + 1].startMs;
    }
  }
  return bridged;
}

export function groupAcousticWordsIntoSegments(words) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const segments = [];
  let current = [];

  const flush = () => {
    if (!current.length) return;
    const bridged = bridgeMicroGaps(current);
    segments.push({
      startMs: bridged[0].startMs,
      endMs: bridged.at(-1).endMs,
      text: bridged
        .map((w) => w.text)
        .join(" ")
        .slice(0, 240),
      words: bridged,
    });
    current = [];
  };

  for (const word of words) {
    if (!current.length) {
      current.push(word);
      continue;
    }
    const prev = current.at(-1);
    const gapMs = word.startMs - prev.endMs;
    const currentChars =
      current.reduce((sum, w) => sum + w.text.length, 0) +
      current.length +
      word.text.length;
    const spanMs = word.endMs - current[0].startMs;
    const endsSentence = /[.?!]$/.test(prev.text) && current.length >= 3;
    const endsClause = /[,;:]$/.test(prev.text) && gapMs >= 180 && current.length >= 5;

    if (
      gapMs >= 380 ||
      endsSentence ||
      endsClause ||
      current.length >= 8 ||
      currentChars > 44 ||
      spanMs > 5200
    ) {
      flush();
    }
    current.push(word);
  }
  flush();
  return segments;
}

function normalizeToken(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function editDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prevDiag = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prevDiag;
      } else {
        dp[j] = 1 + Math.min(prevDiag, dp[j], dp[j - 1]);
      }
      prevDiag = temp;
    }
  }
  return dp[b.length];
}

function tokenMatchScore(normA, normB) {
  if (!normA || !normB) return -1.2;
  if (normA === normB) return 3.0;
  const maxLen = Math.max(normA.length, normB.length);
  const sim = 1 - editDistance(normA, normB) / maxLen;
  if (sim >= 0.65) return 2.4 * sim;
  if (sim >= 0.4) return 0.9 * sim;
  return -1.2;
}

export function alignSegmentsToAcousticWords(
  llmSegments,
  acousticWords,
  { preserveReferenceLines = false } = {},
) {
  if (!Array.isArray(acousticWords) || acousticWords.length === 0) {
    return { segments: [] };
  }
  if (Array.isArray(llmSegments) && llmSegments.length === 0) {
    return { segments: [] };
  }
  if (!llmSegments) {
    return { segments: groupAcousticWordsIntoSegments(acousticWords) };
  }

  const llmTokens = [];
  llmSegments.forEach((seg, lineIndex) => {
    const parts = String(seg.text ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    for (const part of parts) {
      llmTokens.push({
        lineIndex,
        text: part.slice(0, 80),
        norm: normalizeToken(part),
      });
    }
  });

  const M = llmTokens.length;
  const N = acousticWords.length;
  if (M === 0) {
    return { segments: groupAcousticWordsIntoSegments(acousticWords) };
  }
  const acNorms = acousticWords.map((w) => normalizeToken(w.text));

  // Semi-global Needleman-Wunsch: light boundary acoustic skip handles intro/outro
  // vocables and partial lyric excerpts; light trailing LLM skip cleanly drops
  // hallucinated extra repeated lines at the end of an LLM transcript.
  const GAP_INTERIOR = -0.85;
  const GAP_BOUNDARY_AC = -0.2;
  const GAP_TRAILING_LLM = -0.12;
  const cols = N + 1;
  const scores = new Float64Array((M + 1) * cols);
  const trace = new Uint8Array((M + 1) * cols); // 1 = diag, 2 = up (skip LLM), 3 = left (skip acoustic)

  for (let j = 1; j <= N; j += 1) {
    scores[j] = j * GAP_BOUNDARY_AC;
    trace[j] = 3;
  }
  for (let i = 1; i <= M; i += 1) {
    scores[i * cols] = i * GAP_INTERIOR;
    trace[i * cols] = 2;
  }

  for (let i = 1; i <= M; i += 1) {
    const rowOff = i * cols;
    const prevOff = (i - 1) * cols;
    const normA = llmTokens[i - 1].norm;
    const acGap = i === M ? GAP_BOUNDARY_AC : GAP_INTERIOR;
    for (let j = 1; j <= N; j += 1) {
      const match = scores[prevOff + j - 1] + tokenMatchScore(normA, acNorms[j - 1]);
      const skipLlm =
        scores[prevOff + j] + (j === N ? GAP_TRAILING_LLM : GAP_INTERIOR);
      const skipAc = scores[rowOff + j - 1] + acGap;

      if (match >= skipLlm && match >= skipAc) {
        scores[rowOff + j] = match;
        trace[rowOff + j] = 1;
      } else if (skipLlm >= skipAc) {
        scores[rowOff + j] = skipLlm;
        trace[rowOff + j] = 2;
      } else {
        scores[rowOff + j] = skipAc;
        trace[rowOff + j] = 3;
      }
    }
  }

  const matchedAc = new Int32Array(M).fill(-1);
  let ci = M;
  let cj = N;
  let totalMatched = 0;
  while (ci > 0 || cj > 0) {
    const dir = trace[ci * cols + cj];
    if (ci > 0 && cj > 0 && dir === 1) {
      if (tokenMatchScore(llmTokens[ci - 1].norm, acNorms[cj - 1]) > 0) {
        matchedAc[ci - 1] = cj - 1;
        totalMatched += 1;
      }
      ci -= 1;
      cj -= 1;
    } else if (ci > 0 && (cj === 0 || dir === 2)) {
      ci -= 1;
    } else {
      cj -= 1;
    }
  }

  const minExpectedMatches = Math.min(M, N) * (preserveReferenceLines ? 0.25 : 0.4);
  if (totalMatched < minExpectedMatches) {
    return { segments: groupAcousticWordsIntoSegments(acousticWords) };
  }

  // Reconstruct segments line by line using matched acoustic word intervals
  const rawLines = [];
  for (let lineIdx = 0; lineIdx < llmSegments.length; lineIdx += 1) {
    const indices = [];
    for (let t = 0; t < M; t += 1) {
      if (llmTokens[t].lineIndex === lineIdx) indices.push(t);
    }
    if (!indices.length) continue;
    const matchedInLine = indices.filter((t) => matchedAc[t] >= 0);
    // Drop hallucinated lines unless the caller explicitly supplied reference lyrics
    if (
      !preserveReferenceLines &&
      (matchedInLine.length === 0 ||
        (indices.length >= 3 && matchedInLine.length / indices.length < 0.34))
    ) {
      continue;
    }
    if (preserveReferenceLines && matchedInLine.length === 0) {
      continue;
    }
    rawLines.push({ lineIdx, indices });
  }

  if (!rawLines.length) {
    return { segments: groupAcousticWordsIntoSegments(acousticWords) };
  }

  const builtSegments = [];
  for (let r = 0; r < rawLines.length; r += 1) {
    const { indices } = rawLines[r];
    const prevLineEnd = r > 0 ? builtSegments.at(-1).endMs : 0;
    const nextLineFirstAc =
      r + 1 < rawLines.length
        ? rawLines[r + 1].indices
            .map((t) => matchedAc[t])
            .find((acIdx) => acIdx >= 0)
        : undefined;
    const nextLineBound =
      nextLineFirstAc !== undefined
        ? acousticWords[nextLineFirstAc].startMs
        : MAX_TIME_MS;

    const lineWords = indices.map((t) => {
      const acIdx = matchedAc[t];
      return acIdx >= 0
        ? {
            text: llmTokens[t].text,
            startMs: acousticWords[acIdx].startMs,
            endMs: acousticWords[acIdx].endMs,
            matched: true,
          }
        : {
            text: llmTokens[t].text,
            startMs: -1,
            endMs: -1,
            matched: false,
          };
    });

    // Fill any unmatched words inside the line via proportional interpolation
    let k = 0;
    while (k < lineWords.length) {
      if (lineWords[k].matched) {
        k += 1;
        continue;
      }
      let endK = k;
      while (endK < lineWords.length && !lineWords[endK].matched) endK += 1;
      const runLen = endK - k;
      const weights = lineWords
        .slice(k, endK)
        .map((w) => Math.max(1, w.text.length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);

      let winStart;
      let winEnd;
      if (k === 0 && endK < lineWords.length) {
        const anchor = lineWords[endK];
        const desired = Math.min(runLen * 220, 600);
        if (anchor.startMs - prevLineEnd >= runLen * 65) {
          winEnd = anchor.startMs;
          winStart = Math.max(prevLineEnd, winEnd - desired);
        } else {
          const borrow = Math.min(
            Math.floor((anchor.endMs - anchor.startMs) * 0.45),
            runLen * 140,
          );
          winStart = Math.max(prevLineEnd, anchor.startMs);
          winEnd = Math.max(winStart + runLen * 60, anchor.startMs + borrow);
          anchor.startMs = winEnd;
        }
      } else if (endK === lineWords.length && k > 0) {
        const anchor = lineWords[k - 1];
        const desired = Math.min(runLen * 240, 650);
        if (nextLineBound - anchor.endMs >= runLen * 65) {
          winStart = anchor.endMs;
          winEnd = Math.min(nextLineBound, winStart + desired);
        } else {
          const borrow = Math.min(
            Math.floor((anchor.endMs - anchor.startMs) * 0.45),
            runLen * 140,
          );
          winEnd = anchor.endMs;
          winStart = Math.max(anchor.startMs + 60, winEnd - borrow);
          anchor.endMs = winStart;
        }
      } else {
        const left = lineWords[k - 1];
        const right = lineWords[endK];
        if (right.startMs - left.endMs >= runLen * 65) {
          winStart = left.endMs;
          winEnd = right.startMs;
        } else {
          const leftBorrow = Math.min(
            Math.floor((left.endMs - left.startMs) * 0.35),
            runLen * 90,
          );
          const rightBorrow = Math.min(
            Math.floor((right.endMs - right.startMs) * 0.35),
            runLen * 90,
          );
          left.endMs = Math.max(left.startMs + 50, left.endMs - leftBorrow);
          right.startMs = Math.min(
            right.endMs - 50,
            right.startMs + rightBorrow,
          );
          winStart = left.endMs;
          winEnd = Math.max(winStart + runLen * 60, right.startMs);
          right.startMs = Math.max(right.startMs, winEnd);
        }
      }

      let cursor = winStart;
      let accWeight = 0;
      for (let m = 0; m < runLen; m += 1) {
        accWeight += weights[m];
        const idealEnd =
          m + 1 === runLen
            ? winEnd
            : winStart + Math.round(((winEnd - winStart) * accWeight) / totalWeight);
        const wordStart = cursor;
        const wordEnd = Math.max(wordStart + 50, idealEnd);
        lineWords[k + m].startMs = wordStart;
        lineWords[k + m].endMs = wordEnd;
        cursor = wordEnd;
      }
      k = endK;
    }

    // Ensure strict monotonicity within the line
    let minCursor = prevLineEnd;
    for (const w of lineWords) {
      w.startMs = Math.max(minCursor, w.startMs);
      w.endMs = Math.max(w.startMs + 50, w.endMs);
      minCursor = w.endMs;
    }

    const bridged = bridgeMicroGaps(
      lineWords.map(({ startMs, endMs, text }) => ({ startMs, endMs, text })),
    );
    builtSegments.push({
      startMs: bridged[0].startMs,
      endMs: bridged.at(-1).endMs,
      text: bridged
        .map((w) => w.text)
        .join(" ")
        .slice(0, 240),
      words: bridged,
    });
  }

  return { segments: builtSegments };
}

export async function runAcousticAlignment(
  audioPath,
  {
    alignerBin = DEFAULT_ALIGNER_BIN,
    modelPath = DEFAULT_ALIGNER_MODEL,
    ffmpegBin = DEFAULT_FFMPEG_BIN,
    threads = 2,
    timeoutMs = 55000,
    signal,
  } = {},
) {
  const workDir = await mkdtemp(join(tmpdir(), "studio-align-"));
  const wavPath = join(workDir, `input-${randomUUID()}.wav`);
  const outPrefix = join(workDir, `out-${randomUUID()}`);
  const deadline = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;

  try {
    await execFileAsync(
      ffmpegBin,
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        audioPath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        wavPath,
      ],
      { signal: combinedSignal, maxBuffer: 4 * 1024 * 1024 },
    );

    await execFileAsync(
      alignerBin,
      [
        "-m",
        modelPath,
        "-f",
        wavPath,
        "-l",
        "auto",
        "-t",
        String(threads),
        "-dtw",
        "base",
        "-ml",
        "1",
        "-sow",
        "-wt",
        "0.01",
        "-ojf",
        "-of",
        outPrefix,
      ],
      { signal: combinedSignal, maxBuffer: 8 * 1024 * 1024 },
    );

    const rawJson = JSON.parse(await readFile(`${outPrefix}.json`, "utf8"));
    return parseAlignerOutput(rawJson);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
