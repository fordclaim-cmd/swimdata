import { useAuth } from "@/hooks/useAuth";

// Hardcoded allowlist of users who can edit training in addition to admins.
// Keep in sync with public.can_edit_training() in the database.
const TRAINING_EDITOR_USER_IDS = new Set([
  "a2533302-a49f-4d60-b154-0aff0c37c95e", // Doug Santiago
  "7a6c5a1a-6b52-4449-ba9d-0b4de5f31fd3", // Matt Balog
]);

export function useCanEditTraining(): boolean {
  const { user, isAdmin } = useAuth();
  if (isAdmin) return true;
  if (user && TRAINING_EDITOR_USER_IDS.has(user.id)) return true;
  return false;
}