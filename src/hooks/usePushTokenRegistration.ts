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
    if (!user || !Capacitor.isNativePlatform()) return;

    let cleanup: (() => void) | undefined;

    async function registerPush() {
      const { PushNotifications } = await import("@capacitor/push-notifications");

      const permResult = await PushNotifications.requestPermissions();
      if (permResult.receive !== "granted") return;

      await PushNotifications.register();

      const registrationHandle = await PushNotifications.addListener(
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
      );

      const errorHandle = await PushNotifications.addListener(
        "registrationError",
        (err) => {
          console.error("Push registration error:", err);
        }
      );

      const receivedHandle = await PushNotifications.addListener(
        "pushNotificationReceived",
        (notification) => {
          console.log("Push received:", notification);
        }
      );

      const actionHandle = await PushNotifications.addListener(
        "pushNotificationActionPerformed",
        (action) => {
          console.log("Push action:", action);
        }
      );

      cleanup = () => {
        registrationHandle.remove();
        errorHandle.remove();
        receivedHandle.remove();
        actionHandle.remove();
      };
    }

    registerPush();

    return () => {
      cleanup?.();
    };
  }, [user]);
}
