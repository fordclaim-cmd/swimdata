/**
 * Why a job action is shown but cannot be used, in the words both the job page's
 * More menu and the job form's "Save and..." menu show. One copy, so the two
 * screens cannot drift: the form used to offer these as working items that sent
 * nothing (JB-14).
 */
export const JOB_ACTION_UNAVAILABLE = {
  text_confirmation: "This app doesn't send SMS.",
  email_confirmation: "There's no booking-confirmation template for jobs yet.",
} as const;
