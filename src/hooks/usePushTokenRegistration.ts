import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

/**
 * Registers the device push token with the backend when running on a native platform.
 * No-op on web. Active on iOS/Android via Capacitor with @capacitor/push-notifications
 * installed and Firebase (Android) / APNs (iOS) configured.
 */
export function usePushTokenRegistration() {
  const { user } = useAuth();

  useEffect(() => {
    // Off by default. There is no push sender on the backend yet, and the iOS
    // target ships without the push entitlement. Flip VITE_PUSH_ENABLED=true
    // only after both exist.
    if (import.meta.env.VITE_PUSH_ENABLED !== "true") return;
    if (!user || !Capacitor.isNativePlatform()) return;

    // StrictMode (and any fast unmount) can run the cleanup below before the
    // async registration finishes. Track listener handles as they resolve and
    // flag cancellation so handles registered after unmount are removed too —
    // otherwise each mount leaks four listeners and push payloads get handled
    // once per leaked listener.
    let cancelled = false;
    const handles: { remove: () => Promise<void> | void }[] = [];

    const track = async <T extends { remove: () => Promise<void> | void }>(
      handlePromise: Promise<T>
    ) => {
      const handle = await handlePromise;
      if (cancelled) {
        await handle.remove();
        return;
      }
      handles.push(handle);
    };

    async function registerPush() {
      const { PushNotifications } = await import("@capacitor/push-notifications");
      if (cancelled) return;

      const permResult = await PushNotifications.requestPermissions();
      if (cancelled || permResult.receive !== "granted") return;

      await PushNotifications.register();
      if (cancelled) return;

      await track(PushNotifications.addListener(
        "registration",
        async (token) => {
          const platform = Capacitor.getPlatform(); // 'ios' | 'android'
          await supabase.from("push_tokens").upsert(
            {
              user_id: user.id,
              token: token.value,
              platform,
              device_name: null,
            },
            { onConflict: "user_id,token" }
          );
        }
      ));

      await track(PushNotifications.addListener(
        "registrationError",
        (err) => {
          console.error("Push registration error:", err);
        }
      ));

      await track(PushNotifications.addListener(
        "pushNotificationReceived",
        (notification) => {
          if (import.meta.env.DEV) console.debug("Push received:", notification);
        }
      ));

      await track(PushNotifications.addListener(
        "pushNotificationActionPerformed",
        (action) => {
          if (import.meta.env.DEV) console.debug("Push action:", action);
        }
      ));
    }

    registerPush().catch((err) => {
      console.error("Push registration failed:", err);
    });

    return () => {
      cancelled = true;
      while (handles.length) {
        void handles.pop()?.remove();
      }
    };
  }, [user]);
}
