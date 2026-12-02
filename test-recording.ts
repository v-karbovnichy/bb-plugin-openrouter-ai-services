import { fixWebmDuration } from "@fix-webm-duration/fix";
import { useEffect, useRef, useState } from "react";
import { MAX_TEST_AUDIO_BYTES, testAudioMimeSchema, type TestAudio } from "./contract";

type RecordingState = "idle" | "requesting" | "recording" | "stopping";
type RecordedClip = { recording: Blob; preview: Blob };

export async function encodeTestRecording(recording: Blob): Promise<TestAudio> {
  const mimeType = testAudioMimeSchema.parse(recording.type.split(";")[0]);
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read the microphone recording."));
    reader.readAsDataURL(recording);
  });
  return { base64: dataUrl.slice(dataUrl.indexOf(",") + 1), mimeType };
}

export function useTestRecording() {
  const [clip, setClip] = useState<RecordedClip | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [state, setState] = useState<RecordingState>("idle");
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const generation = useRef(0);

  useEffect(() => () => {
    generation.current += 1;
    const active = recorder.current;
    if (active && active.state !== "inactive") active.stop();
    active?.stream.getTracks().forEach((track) => track.stop());
  }, []);

  useEffect(() => {
    if (!clip) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(clip.preview);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [clip]);

  async function start() {
    const request = ++generation.current;
    setError(null);
    setState("requesting");
    let stream: MediaStream | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Microphone recording is unavailable in this browser.");
      }
      const mimeType = testAudioMimeSchema.options.find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error("This browser does not support a compatible recording format.");
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        throw new Error("Could not access the microphone. Check your browser permissions and input device.");
      }
      const stopTracks = () => stream?.getTracks().forEach((track) => track.stop());
      if (generation.current !== request) {
        stopTracks();
        return;
      }

      const active = new MediaRecorder(stream, { mimeType });
      const chunks: Blob[] = [];
      let size = 0;
      let failure: string | null = null;
      active.ondataavailable = ({ data }) => {
        if (generation.current !== request || failure || !data.size) return;
        size += data.size;
        if (size > MAX_TEST_AUDIO_BYTES) {
          failure = "The recording exceeds BB’s 25 MiB audio limit.";
          if (active.state !== "inactive") active.stop();
          return;
        }
        chunks.push(data);
      };
      active.onerror = () => { failure = "Microphone recording failed."; };
      active.onstop = async () => {
        const durationMs = performance.now() - startedAt;
        stopTracks();
        if (generation.current !== request) return;
        recorder.current = null;
        if (failure || !chunks.length) {
          setError(failure ?? "The microphone recording was empty.");
          setState("idle");
        } else {
          const recording = new Blob(chunks, { type: active.mimeType || mimeType });
          // MediaRecorder can omit the WebM duration. Update the local preview
          // while keeping the original audio and byte limit for test requests.
          const preview = mimeType === "audio/webm"
            ? await fixWebmDuration(recording, durationMs, { logger: false })
            : recording;
          if (generation.current !== request) return;
          setClip({ recording, preview });
          setState("idle");
        }
      };
      const startedAt = performance.now();
      active.start(1000);
      recorder.current = active;
      setState("recording");
    } catch (cause) {
      stream?.getTracks().forEach((track) => track.stop());
      if (generation.current === request) {
        setError(cause instanceof Error ? cause.message : "Could not start microphone recording.");
        setState("idle");
      }
    }
  }

  function stop() {
    if (recorder.current?.state !== "recording") return;
    setState("stopping");
    recorder.current.stop();
  }

  function clear() {
    setClip(null);
    setError(null);
  }

  return { recording: clip?.recording ?? null, previewUrl, state, error, start, stop, clear };
}
