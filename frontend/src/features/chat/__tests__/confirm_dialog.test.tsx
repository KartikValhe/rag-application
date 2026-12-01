// Step 6b-10: the confirmation dialog (the project's own ConfirmDialog, now able to be an alert dialog): focus moves in, Tab stays
// inside, Escape cancels, focus returns to the control that opened it. Vitest and jsdom.
import React, { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

afterEach(() => {
  cleanup();
  document.body.className = "";
});

const Harness: React.FC<{ alert?: boolean; onConfirm?: () => void; closeLabel?: string }> = ({ alert = true, onConfirm = () => undefined, closeLabel }) => {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        open the dialog
      </button>
      <button type="button">another control</button>
      <ConfirmDialog
        isOpen={open}
        alert={alert}
        title="Delete this chat?"
        message="This chat will be removed from your history."
        confirmText="Delete"
        cancelText="Cancel"
        closeLabel={closeLabel}
        initialFocus="cancel"
        onConfirm={() => {
          onConfirm();
          setOpen(false);
        }}
        onClose={() => setOpen(false)}
      />
    </div>
  );
};

const trigger = () => screen.getByRole("button", { name: "open the dialog" });

describe("the confirmation dialog", () => {
  it("is an alert dialog with a name and a description", async () => {
    render(<Harness />);
    await userEvent.click(trigger());
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    expect(document.getElementById(dialog.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Delete this chat?");
    expect(document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent).toBe("This chat will be removed from your history.");
  });

  it("without the alert flag it stays the plain dialog it always was", async () => {
    render(<Harness alert={false} />);
    await userEvent.click(trigger());
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("moves the focus into the dialog, onto Cancel", async () => {
    render(<Harness />);
    await userEvent.click(trigger());
    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" })));
  });

  it("keeps Tab and Shift+Tab inside while it is open", async () => {
    render(<Harness />);
    await userEvent.click(trigger());
    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    for (let i = 0; i < 7; i++) {
      await userEvent.tab();
      expect(dialog.contains(document.activeElement), `Tab ${i}`).toBe(true);
    }
    for (let i = 0; i < 7; i++) {
      await userEvent.tab({ shift: true });
      expect(dialog.contains(document.activeElement), `Shift+Tab ${i}`).toBe(true);
    }
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "another control", hidden: true }));
  });

  it("Escape cancels without confirming, and the focus returns to the control that opened it", async () => {
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    await userEvent.click(trigger());
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger());
  });

  it("Cancel returns the focus too, and Delete confirms once", async () => {
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    await userEvent.click(trigger());
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.click(trigger());
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("the close button takes its name from the caller, so it can be in the student's language", async () => {
    render(<Harness closeLabel="Bandh kara" />);
    await userEvent.click(trigger());
    expect(await screen.findByRole("button", { name: "Bandh kara" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close dialog" })).toBeNull();
  });
});
