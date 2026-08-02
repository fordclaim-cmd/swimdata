import { Capacitor } from "@capacitor/core";
import { Network } from "@capacitor/network";
import { Preferences } from "@capacitor/preferences";
import { useEffect, useState, useCallback } from "react";

const QUEUE_KEY = "offline_sync_queue";

interface QueueItem {
  id: string;
  table: string;
  action: "insert" | "update" | "delete";
  data: any;
  timestamp: number;
}

export function useOfflineSync() {
  const [isOnline, setIsOnline] = useState(true);
  const [queueLength, setQueueLength] = useState(0);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      // Web fallback — on the web we always assume online. The browser's
      // navigator.onLine signal is unreliable inside preview iframes and
      // proxies, which was incorrectly blocking sign-in and other actions.
      // Real network failures are surfaced by individual fetch calls.
      setIsOnline(true);
      return;
    }

    Network.getStatus().then((s) => setIsOnline(s.connected));
    const handler = Network.addListener("networkStatusChange", (s) => {
      setIsOnline(s.connected);
    });

    return () => { handler.then((h) => h.remove()); };
  }, []);

  const enqueue = useCallback(async (item: Omit<QueueItem, "id" | "timestamp">) => {
    const { value } = await Preferences.get({ key: QUEUE_KEY });
    const queue: QueueItem[] = value ? JSON.parse(value) : [];
    queue.push({ ...item, id: crypto.randomUUID(), timestamp: Date.now() });
    await Preferences.set({ key: QUEUE_KEY, value: JSON.stringify(queue) });
    setQueueLength(queue.length);
  }, []);

  const getQueue = useCallback(async (): Promise<QueueItem[]> => {
    const { value } = await Preferences.get({ key: QUEUE_KEY });
    return value ? JSON.parse(value) : [];
  }, []);

  const clearQueue = useCallback(async () => {
    await Preferences.set({ key: QUEUE_KEY, value: JSON.stringify([]) });
    setQueueLength(0);
  }, []);

  return { isOnline, queueLength, enqueue, getQueue, clearQueue };
}
