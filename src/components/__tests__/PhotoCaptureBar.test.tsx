import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const uploadPhotoWithOutbox = vi.fn(async () => ({ ok: true, queued: false }));
const discardStagedCapture = vi.fn(async () => {});
const finalizeStagedCapture = vi.fn(async () => {});
const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock("@/lib/photo-outbox", () => ({
  uploadPhotoWithOutbox: (...args: any[]) => uploadPhotoWithOutbox(...(args as [])),
}));
vi.mock("@/lib/image-compress", () => ({ captureGeotag: async () => null }));
vi.mock("@/lib/native-photo-queue", () => ({
  isNativeQueueAvailable: () => false,
  stageNativeCapture: async () => ({ id: "staged-1" }),
  finalizeStagedCapture: (...args: any[]) => finalizeStagedCapture(...(args as [])),
  discardStagedCapture: (...args: any[]) => discardStagedCapture(...(args as [])),
}));
/** Mutable so a test can simulate a session with no tenant resolved yet. */
const auth = vi.hoisted(() => ({ state: { user: { id: "user-1" }, companyId: "co-1" } as any }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth.state }));
vi.mock("sonner", () => ({
  toast: { success: (...a: any[]) => toastSuccess(...a), error: (...a: any[]) => toastError(...a) },
}));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock("@capacitor/camera", () => ({
  Camera: { getPhoto: vi.fn(), pickImages: vi.fn() },
  CameraResultType: { Uri: "uri" },
  CameraSource: { Camera: "CAMERA" },
}));

import { PhotoCaptureBar } from "@/components/PhotoCaptureBar";

const locations = [
  { id: "loc-1", name: "Sunset Pool", address: "12 Ocean Dr", city: "Boca Raton" },
  { id: "loc-2", name: "Palm Villa Spa", address: "44 Palm Way", city: "Delray", customer_id: "cust-2" },
];

function makeFile(name = "pool.jpg") {
  return new File(["binary"], name, { type: "image/jpeg" });
}

/** Feeds a file through the library or camera input, opening the assign dialog. */
async function capture(
  user: ReturnType<typeof userEvent.setup>,
  source: "library" | "camera",
  file = makeFile()
) {
  const selector = source === "camera" ? 'input[type="file"][capture]' : 'input[type="file"]:not([capture])';
  const input = document.querySelector(selector) as HTMLInputElement;
  await user.upload(input, file);
  await screen.findByText(/Assign 1 photo/i);
}

describe("PhotoCaptureBar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    uploadPhotoWithOutbox.mockResolvedValue({ ok: true, queued: false } as any);
    auth.state = { user: { id: "user-1" }, companyId: "co-1" };
    document.body.style.pointerEvents = "";
  });

  it("opens the assign dialog after picking photos from the library", async () => {
    const user = userEvent.setup();
    render(<PhotoCaptureBar locations={locations} />);
    await capture(user, "library");

    expect(screen.getByText(/No pool — leave unassigned/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Upload$/ })).toBeEnabled();
  });

  it("Upload Photos → Cancel leaves the page clickable (no stuck overlay)", async () => {
    const user = userEvent.setup();
    const onUploaded = vi.fn();
    render(<PhotoCaptureBar locations={locations} onUploaded={onUploaded} />);
    await capture(user, "library");

    await user.click(screen.getByRole("button", { name: /Cancel/i }));

    await waitFor(() => expect(screen.queryByText(/Assign 1 photo/i)).not.toBeInTheDocument());
    // The freeze bug: Radix leaving pointer-events:none on <body>.
    expect(document.body.style.pointerEvents).not.toBe("none");
    expect(uploadPhotoWithOutbox).not.toHaveBeenCalled();

    // Clicking around still works and can re-open the flow.
    await capture(user, "library");
    expect(screen.getByText(/Assign 1 photo/i)).toBeInTheDocument();
  });

  it("Cancel with the pool picker still open does not lock the body", async () => {
    const user = userEvent.setup();
    render(<PhotoCaptureBar locations={locations} />);
    await capture(user, "library");

    await user.click(screen.getAllByRole("combobox")[0]);
    await screen.findByPlaceholderText(/Search by pool or contact/i);

    await user.click(screen.getByRole("button", { name: /Cancel/i }));

    await waitFor(() => expect(screen.queryByText(/Assign 1 photo/i)).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByPlaceholderText(/Search by pool or contact/i)).not.toBeInTheDocument());
    expect(document.body.style.pointerEvents).not.toBe("none");
  });

  it("uploads a camera capture unassigned when no pool is chosen", async () => {
    const user = userEvent.setup();
    const onUploaded = vi.fn();
    render(<PhotoCaptureBar locations={locations} onUploaded={onUploaded} />);
    await capture(user, "camera", makeFile("shutter.jpg"));

    await user.click(screen.getByRole("button", { name: /^Upload$/ }));

    await waitFor(() => expect(uploadPhotoWithOutbox).toHaveBeenCalledTimes(1));
    const [file, opts] = uploadPhotoWithOutbox.mock.calls[0] as any[];
    expect(file.name).toBe("shutter.jpg");
    expect(opts.locationId).toBeNull();
    expect(opts.uploadedBy).toBe("user-1");
    // The tenant rides along with the capture — it becomes the first segment of
    // the object path, and the offline queue replays it verbatim.
    expect(opts.companyId).toBe("co-1");
    expect(onUploaded).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/Assign 1 photo/i)).not.toBeInTheDocument());
  });

  it("assigns the photo to the selected pool", async () => {
    const user = userEvent.setup();
    render(<PhotoCaptureBar locations={locations} />);
    await capture(user, "library");

    await user.click(screen.getAllByRole("combobox")[0]);
    await user.click(await screen.findByText(/Palm Villa Spa/i));

    await user.click(screen.getByRole("button", { name: /^Upload$/ }));

    await waitFor(() => expect(uploadPhotoWithOutbox).toHaveBeenCalledTimes(1));
    const opts = (uploadPhotoWithOutbox.mock.calls[0] as any[])[1];
    expect(opts.locationId).toBe("loc-2");
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringContaining("Palm Villa Spa"));
  });

  it("finds a pool by the contact name", async () => {
    const user = userEvent.setup();
    render(<PhotoCaptureBar locations={locations} customerNames={{ "cust-2": "Joe Ford" }} />);
    await capture(user, "library");

    await user.click(screen.getAllByRole("combobox")[0]);
    const input = await screen.findByPlaceholderText(/Search by pool or contact/i);
    await user.type(input, "Joe Ford");
    await user.click(await screen.findByText(/Palm Villa Spa/i));

    await user.click(screen.getByRole("button", { name: /^Upload$/ }));

    await waitFor(() => expect(uploadPhotoWithOutbox).toHaveBeenCalledTimes(1));
    const opts = (uploadPhotoWithOutbox.mock.calls[0] as any[])[1];
    expect(opts.locationId).toBe("loc-2");
  });

  it("surfaces an error toast when the upload fails", async () => {
    uploadPhotoWithOutbox.mockResolvedValue({ ok: false, queued: false, error: { message: "Network down" } } as any);
    const user = userEvent.setup();
    render(<PhotoCaptureBar locations={locations} />);
    await capture(user, "library");

    await user.click(screen.getByRole("button", { name: /^Upload$/ }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Network down"));
  });

  it("refuses the upload when the account has no tenant, keeping the captures", async () => {
    auth.state = { user: { id: "user-1" }, companyId: null };
    const user = userEvent.setup();
    render(<PhotoCaptureBar locations={locations} />);
    await capture(user, "library");

    await user.click(screen.getByRole("button", { name: /^Upload$/ }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Your account isn't linked to a company yet."),
    );
    expect(uploadPhotoWithOutbox).not.toHaveBeenCalled();
    // Nothing was consumed — the tech can retry once the session resolves.
    expect(screen.getByText(/Assign 1 photo/i)).toBeInTheDocument();
  });
});