"""Optional local transcription. stdout contains a single JSON document or SRT."""
import json
import os
import sys

from faster_whisper import WhisperModel


def stamp(t):
    ms = round(1000 * t)
    return f'{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}'


def transcribe(path):
    model = WhisperModel(os.getenv('COCUT_WHISPER', 'base'), device='cpu', compute_type='int8')
    segments, _ = model.transcribe(path, beam_size=3, vad_filter=True, word_timestamps=True,
                                   condition_on_previous_text=False,
                                   language=os.getenv('COCUT_LANGUAGE') or None)
    result = []
    words = []

    def flush():
        text = ''.join(w.word for w in words).strip()
        if words and text and words[-1].end > words[0].start:
            result.append(dict(id=len(result) + 1, text=text,
                               start=round(words[0].start, 3), end=round(words[-1].end, 3),
                               words=[dict(start=round(w.start, 3), end=round(w.end, 3), text=w.word)
                                      for w in words]))
        words.clear()

    for segment in segments:
        for w in segment.words or []:
            if words and (w.start - words[-1].end > .55 or w.end - words[0].start > 5.5):
                flush()
            words.append(w)
            if w.word.endswith(('。', '？', '！', '!', '?', '.')):
                flush()
        flush()
    return result


if __name__ == '__main__':
    cues = transcribe(sys.argv[1])
    if '--json' in sys.argv[2:]:
        print(json.dumps(cues, ensure_ascii=False, separators=(',', ':')))
    else:
        for cue in cues:
            print(cue['id'])
            print(stamp(cue['start']), '-->', stamp(cue['end']))
            print(cue['text'])
            print()
