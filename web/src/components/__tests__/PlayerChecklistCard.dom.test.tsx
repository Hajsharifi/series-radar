import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlayerChecklistCard } from "../PlayerChecklistCard";
import { SigningMigrationCard } from "../SigningMigrationCard";
import { loadPlayerChecklist } from "../../lib/player-checklist";

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe("PlayerChecklistCard", () => {
  it("renders the Persian checklist and persists a tick", () => {
    render(<PlayerChecklistCard />);
    expect(screen.getByText("چک‌لیست تست پلیر داخلی")).toBeTruthy();
    const resume = screen.getByRole("checkbox", { name: /ادامهٔ پخش/ });
    expect(resume.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(resume);
    expect(resume.getAttribute("aria-checked")).toBe("true");
    expect(loadPlayerChecklist()).toEqual({ resume: true });
    expect(screen.getByText(/۱ از/)).toBeTruthy();
  });

  it("signing guide says current versions install in place", () => {
    render(<SigningMigrationCard />);
    expect(screen.getByText(/کلید خصوصی امضا می‌شوند/)).toBeTruthy();
    expect(screen.getByText(/دانلود پشتیبان/)).toBeTruthy();
  });
});
