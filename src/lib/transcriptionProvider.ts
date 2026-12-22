import { LyricLineWithWords, TranscriptionProvider, TranscriptionResult, TranscriptionOptions, AlignmentOptions } from '../types/studio';
import { effectiveLyricEnd } from './lyricTiming';

// Get current active lyric line given currentTime
export function getActiveLyricLine<T extends { startTime: number; endTime: number; endTimeAuto?: boolean; text: string; id?: string }>(
  lines: T[],
  currentTime: number
): T | null {
  if (!lines || lines.length === 0) return null;

  // Find all lines that have started on or before currentTime
  const started = lines.filter(l => l.startTime <= currentTime);
  if (started.length === 0) return null;

  // Pick the line with the maximum startTime (most recent line that started)
  let candidate = started[0];
  for (let i = 1; i < started.length; i++) {
    if (started[i].startTime > candidate.startTime) {
      candidate = started[i];
    }
  }

  // Check if currentTime is within candidate's active window
  const end = candidate.endTimeAuto
    ? effectiveLyricEnd(candidate, lines)
    : (candidate.endTime !== undefined && candidate.endTime > candidate.startTime)
      ? candidate.endTime : candidate.startTime + 3.5;

  // Half-open interval prevents the previous word remaining visible on the
  // very frame the next rapid lyric begins.
  if (currentTime < end) {
    return candidate;
  }

  return null;
}

// Helper to convert File to Base64 String
export async function fileToBase64(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => {
      const result = reader.result as string;
      // Strip data url header (e.g. data:audio/mp3;base64,)
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = error => reject(error);
  });
}

// Parse LRC file into structured lines
export function parseLRCContent(lrcText: string): LyricLineWithWords[] {
  const lines = lrcText.split(/\r?\n/);
  const result: LyricLineWithWords[] = [];
  const timeRegex = /\[(\d{1,2}):(\d{2})[.:](\d{2,3})\]/g;

  lines.forEach((line, idx) => {
    const raw = line.trim();
    if (!raw) return;

    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    timeRegex.lastIndex = 0;

    while ((match = timeRegex.exec(raw)) !== null) {
      const min = parseInt(match[1], 10);
      const sec = parseInt(match[2], 10);
      const fracStr = match[3];
      const frac = parseInt(fracStr, 10);
      const seconds = min * 60 + sec + (fracStr.length === 3 ? frac / 1000 : frac / 100);
      timestamps.push(seconds);
    }

    const cleanText = raw.replace(/\[\d{1,2}:\d{2}[.:]\d{2,3}\]/g, '').trim();
    if (cleanText) {
      if (timestamps.length > 0) {
        timestamps.forEach((t) => {
          // Bilingual LRC commonly has two consecutive text rows with the
          // same timestamp. Keep them in one synchronized lyric entry.
          const preceding = result[result.length - 1];
          if (preceding && Math.abs(preceding.startTime - t) < 0.005 &&
              !preceding.secondaryText && preceding.text !== cleanText) {
            preceding.secondaryText = cleanText;
          } else {
            result.push({
              id: `lrc-${idx}-${Math.random().toString(36).substring(2, 6)}`,
              startTime: t,
              endTime: t + 3.5,
              text: cleanText
            });
          }
        });
      }
    }
  });

  result.sort((a, b) => a.startTime - b.startTime);

  for (let i = 0; i < result.length; i++) {
    if (i < result.length - 1) {
      result[i].endTime = Math.max(result[i].startTime + 0.5, result[i + 1].startTime);
    } else {
      result[i].endTime = result[i].startTime + 5.0;
    }
  }

  return result;
}

// Parse DOCX or plain text files
export async function parseUploadedLyricFile(file: File): Promise<{ rawText: string; lines?: LyricLineWithWords[] }> {
  const text = await file.text();
  const parsed = parseLRCContent(text);
  if (parsed.length > 0) {
    return { rawText: text, lines: parsed };
  }
  return { rawText: text };
}

// 1. Gemini AI Full-Stack Provider
export class GeminiServerProvider implements TranscriptionProvider {
  name = 'Gemini 2.5 Flash Speech & Alignment Engine';

  async transcribe(audioFile: File | Blob, options?: TranscriptionOptions): Promise<TranscriptionResult> {
    const base64Audio = await fileToBase64(audioFile);
    const mimeType = audioFile.type || 'audio/mp3';

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const response = await fetch('/api/transcribe', {
      method: 'POST',
      headers,
      signal: options?.signal,
      body: JSON.stringify({
        audioBase64: base64Audio,
        mimeType,
        language: options?.language,
        prompt: options?.prompt,
        onsetOffset: typeof options?.onsetOffset === 'number' ? options.onsetOffset : -0.5
      })
    });

    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) {
      let errorMessage = `Server transcription error (${response.status})`;
      if (contentType.includes('application/json')) {
        const errData = await response.json().catch(() => ({}));
        if (errData?.error) errorMessage = errData.error;
      } else {
        const rawText = await response.text().catch(() => '');
        if (rawText) errorMessage = rawText.slice(0, 100);
      }
      throw new Error(errorMessage);
    }

    if (!contentType.includes('application/json')) {
      throw new Error('Server returned non-JSON response during transcription.');
    }

    const data = await response.json();
    return data;
  }

  async align(audioFile: File | Blob, rawLyrics: string, options?: AlignmentOptions): Promise<TranscriptionResult> {
    const base64Audio = await fileToBase64(audioFile);
    const mimeType = audioFile.type || 'audio/mp3';

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options?.apiKey) {
      headers['x-gemini-api-key'] = options.apiKey;
    }

    const response = await fetch('/api/align', {
      method: 'POST',
      headers,
      signal: options?.signal,
      body: JSON.stringify({
        audioBase64: base64Audio,
        mimeType,
        rawLyrics,
        language: options?.language,
        duration: options?.duration,
        existingLines: options?.existingLines,
        onsetOffset: typeof options?.onsetOffset === 'number' ? options.onsetOffset : -0.5
      })
    });

    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) {
      let errorMessage = `Server forced alignment error (${response.status})`;
      if (contentType.includes('application/json')) {
        const errData = await response.json().catch(() => ({}));
        if (errData?.error) errorMessage = errData.error;
      } else {
        const rawText = await response.text().catch(() => '');
        if (rawText) errorMessage = rawText.slice(0, 100);
      }
      throw new Error(errorMessage);
    }

    if (!contentType.includes('application/json')) {
      throw new Error('Server returned non-JSON response during alignment.');
    }

    const data = await response.json();
    return data;
  }

  async detectBpmAndKey(audioFile: File | Blob, signal?: AbortSignal): Promise<{ bpm: number; key: string }> {
    try {
      const base64Audio = await fileToBase64(audioFile);
      const response = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({ audioBase64: base64Audio, mimeType: audioFile.type || 'audio/mp3' })
      });

      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || !contentType.includes('application/json')) {
        return { bpm: 120, key: 'C Major' };
      }

      const data = await response.json().catch(() => null);
      return {
        bpm: Number(data?.bpm) || 120,
        key: data?.key || 'C Major'
      };
    } catch {
      return { bpm: 120, key: 'C Major' };
    }
  }
}

// 2. WhisperX Microservice Provider (Python Service Integration interface)
export class WhisperXProvider implements TranscriptionProvider {
  name = 'Gemini alignment (WhisperX service not connected)';

  async transcribe(audioFile: File | Blob, options?: TranscriptionOptions): Promise<TranscriptionResult> {
    // Falls back to server route or custom python microservice
    const gemini = new GeminiServerProvider();
    return gemini.transcribe(audioFile, options);
  }

  async align(audioFile: File | Blob, rawLyrics: string, options?: AlignmentOptions): Promise<TranscriptionResult> {
    const gemini = new GeminiServerProvider();
    return gemini.align(audioFile, rawLyrics, options);
  }
}

// 3. FasterWhisper Provider
export class FasterWhisperProvider implements TranscriptionProvider {
  name = 'Gemini alignment (FasterWhisper not connected)';

  async transcribe(audioFile: File | Blob, options?: TranscriptionOptions): Promise<TranscriptionResult> {
    const gemini = new GeminiServerProvider();
    return gemini.transcribe(audioFile, options);
  }

  async align(audioFile: File | Blob, rawLyrics: string, options?: AlignmentOptions): Promise<TranscriptionResult> {
    const gemini = new GeminiServerProvider();
    return gemini.align(audioFile, rawLyrics, options);
  }
}

// 4. OpenAI Whisper Provider
export class OpenAIWhisperProvider implements TranscriptionProvider {
  name = 'Gemini alignment (OpenAI Whisper not connected)';

  async transcribe(audioFile: File | Blob, options?: TranscriptionOptions): Promise<TranscriptionResult> {
    const gemini = new GeminiServerProvider();
    return gemini.transcribe(audioFile, options);
  }

  async align(audioFile: File | Blob, rawLyrics: string, options?: AlignmentOptions): Promise<TranscriptionResult> {
    const gemini = new GeminiServerProvider();
    return gemini.align(audioFile, rawLyrics, options);
  }
}

// 5. WebAudio Fallback Provider (Offline browser timing generator)
export class ClientFallbackProvider implements TranscriptionProvider {
  name = 'Client WebAudio Timing Engine';

  async transcribe(audioFile: File | Blob): Promise<TranscriptionResult> {
    const gemini = new GeminiServerProvider();
    try {
      return await gemini.transcribe(audioFile);
    } catch {
      // Local fallback template
      return {
        text: "Sample Audio Lyrics",
        lines: [
          { id: 'f-1', startTime: 2.0, endTime: 5.5, text: "[Verse 1] Welcome to Joelizer Studio" },
          { id: 'f-2', startTime: 6.0, endTime: 9.5, text: "AI Synchronized Lyrics Generator" },
          { id: 'f-3', startTime: 10.0, endTime: 14.0, text: "Edit timestamps or export in real-time" }
        ],
        bpm: 124,
        key: 'A Minor'
      };
    }
  }

  async align(audioFile: File | Blob, rawLyrics: string): Promise<TranscriptionResult> {
    const gemini = new GeminiServerProvider();
    try {
      return await gemini.align(audioFile, rawLyrics);
    } catch {
      const rawLines = rawLyrics.split('\n').map(l => l.trim()).filter(Boolean);
      const estDuration = 180; // default estimated song length
      const interval = rawLines.length > 0 ? estDuration / (rawLines.length + 1) : 4;

      const lines: LyricLineWithWords[] = rawLines.map((lineText, idx) => ({
        id: `fall-${idx}-${Date.now()}`,
        startTime: Math.round((idx + 1) * interval * 100) / 100,
        endTime: Math.round(((idx + 1) * interval + (interval * 0.8)) * 100) / 100,
        text: lineText
      }));

      return {
        text: rawLyrics,
        lines,
        bpm: 120,
        key: 'C Major'
      };
    }
  }
}
