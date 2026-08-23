import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Mic, Square, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/useAuth";
import { pickAudioMime, uploadVoiceMemo } from "@/lib/voice-memo";

interface Props {
  locationId: string | null;
  requestId?: string | null;
  visitId?: string | null;
  jobId?: string | null;
  onSaved?: () => void;
  disabled?: boolean;
}

export function VoiceMemoRecorder({ locationId, requestId, visitId, jobId, onSaved, disabled }: Props) {
  const { user, companyId } = useAuth();
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      recorderRef.current?.stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function start() {
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      toast.error("Voice recording isn't supported on this device or browser.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      toast.error("Microphone access was blocked. Allow the microphone in your settings and try again.");
      return;
    }
    const mime = pickAudioMime();
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    chunksRef.current = [];
    rec.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      const blob = new Blob(chunksRef.current, { type: mime || "audio/webm" });
      if (blob.size === 0) { toast.error("Nothing was recorded. Try again."); return; }
      setSaving(true);
      try {
        await uploadVoiceMemo(blob, {
          locationId: locationId ?? null,
          uploadedBy: user?.id ?? null,
          requestId: requestId ?? null,
          visitId: visitId ?? null,
          jobId: jobId ?? null,
          companyId,
        });
        toast.success("Voice memo saved");
        onSaved?.();
      } catch (e: any) {
        toast.error(e?.message || "Couldn't save the voice memo.");
      } finally {
        setSaving(false);
      }
    };
    recorderRef.current = rec;
    rec.start();
    setRecording(true);
    setSeconds(0);
    timerRef.current = window.setInterval(() => setSeconds((s) => s + 1), 1000);
  }

  function stop() {
    if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null; }
    recorderRef.current?.stop();
    recorderRef.current = null;
    setRecording(false);
  }

  const mmss = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <Button
      size="sm"
      variant={recording ? "destructive" : "outline"}
      onClick={recording ? stop : start}
      disabled={disabled || saving}
    >
      {saving ? (
        <><Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> Saving…</>
      ) : recording ? (
        <><Square className="h-4 w-4 mr-1.5 fill-current" strokeWidth={2.5} /> Stop {mmss}</>
      ) : (
        <><Mic className="h-4 w-4 mr-1.5" strokeWidth={2.5} /> Voice Memo</>
      )}
    </Button>
  );
}
