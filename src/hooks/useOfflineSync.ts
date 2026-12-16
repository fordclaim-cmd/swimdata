import { Capacitor } from "@capacitor/core";
import { Network } from "@capacitor/network";
import { useEffect, useState, useCallback } from "react";
import {
  subscribeOutbox,
  drainOutbox,
  startOutboxAutoDrain,
  listOps,
  mutateWithOutbox,
} from "@/lib/offline-outbox";
import {
  subscribePhotoOutbox,
  drainPhotoOutbox,
  startPhotoOutboxAutoDrain,
  summarizeStuckPhotos,
  type StuckPhotoSummary,
} from "@/lib/photo-outbox";

const NO_STUCK: StuckPhotoSummary = { stuck: 0, needsAttention: 0, oldestAt: null };

export function useOfflineSync() {
  const [isOnline, setIsOnline] = useState(true);
  const [opsLength, setOpsLength] = useState(0);
  const [photoLength, setPhotoLength] = useState(0);
  const [stuckPhotos, setStuckPhotos] = useState<StuckPhotoSummary>(NO_STUCK);
  const queueLength = opsLength + photoLength;

  // Hydrate the pending count from the real outbox and keep it live.
  useEffect(() => {
    startOutboxAutoDrain();
    startPhotoOutboxAutoDrain();
    const un1 = subscribeOutbox(setOpsLength);
    const un2 = subscribePhotoOutbox(setPhotoLength);
    return () => { un1(); un2(); };
  }, []);

  // A photo can sit in the queue for hours without any state change, so the
  // stuck check runs on a timer rather than only on queue mutations.
  useEffect(() => {
    let alive = true;
    const check = () => {
      void summarizeStuckPhotos().then((s) => { if (alive) setStuckPhotos(s); });
    };
    check();
    const t = setInterval(check, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [photoLength]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      // Web fallback — on the web we always assume online. The browser's
      // navigator.onLine signal is unreliable inside preview iframes and
      // proxies, which was incorrectly blocking sign-in and other actions.
      // Real network failures are surfaced by individual fetch calls and
      // parked in the outbox.
      setIsOnline(true);
      return;
    }

    Network.getStatus().then((s) => setIsOnline(s.connected));
    const handler = Network.addListener("networkStatusChange", (s) => {
      setIsOnline(s.connected);
      if (s.connected) { void drainOutbox(); void drainPhotoOutbox(); }
    });

    return () => { handler.then((h) => h.remove()); };
  }, []);

  const enqueue = useCallback(mutateWithOutbox, []);
  const getQueue = useCallback(() => listOps(), []);
  const sync = useCallback(async () => {
    const r = await drainOutbox();
    await drainPhotoOutbox();
    return r;
  }, []);

  return {
    isOnline,
    queueLength,
    pendingPhotos: photoLength,
    stuckPhotos: stuckPhotos.stuck,
    photosNeedingAttention: stuckPhotos.needsAttention,
    oldestStuckAt: stuckPhotos.oldestAt,
    enqueue,
    getQueue,
    sync,
  };
}
