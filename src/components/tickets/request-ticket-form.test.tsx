// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/app/(app)/tickets/actions", () => ({
  requestTicket: vi.fn(),
  loadPickedSite: vi.fn(async () => ({ ok: false, error: "Not read in this test." })),
}));

import { requestTicket } from "@/app/(app)/tickets/actions";
import { SERVER_UNREACHABLE_MESSAGE } from "@/lib/constants";
import type { SiteOption } from "@/lib/types";
import { RequestTicketForm } from "./request-ticket-form";

const ANAND = { kind: "project", id: "p1", client_name: "Anand Kumar", plant_capacity: "3kW", open_tickets: 0 } as SiteOption;

describe("RequestTicketForm", () => {
  it("keeps what was typed through a refusal and a dropped connection, with one id for every send", async () => {
    vi.mocked(requestTicket)
      .mockResolvedValueOnce({ ok: false, error: "You can only raise a ticket for one of your own clients." })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    render(
      <RequestTicketForm sites={[ANAND]} truncated={false} initialSite={ANAND} initialQuery="" backHref="/tickets" />,
    );
    const complaint = screen.getByRole("textbox", { name: /what is the complaint/i });
    await user.type(complaint, "Grid fault");
    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText(/one of your own clients/)).toBeInTheDocument();
    expect(complaint).toHaveValue("Grid fault");

    await user.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText(SERVER_UNREACHABLE_MESSAGE)).toBeInTheDocument();
    expect(complaint).toHaveValue("Grid fault");

    const sent = vi.mocked(requestTicket).mock.calls.map(([, fd]) => fd);
    expect(sent[0].get("project_id")).toBe("p1");
    expect(sent[0].get("request_id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1].get("request_id")).toBe(sent[0].get("request_id"));
  });
});
