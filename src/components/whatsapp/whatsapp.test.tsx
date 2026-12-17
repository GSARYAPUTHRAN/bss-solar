// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ClientUpdateLink } from "@/lib/domain/client-updates";
import { ClientUpdateCallout, WhatsAppClientButton } from "./whatsapp-buttons";
import { WhatsAppClientMenu } from "./whatsapp-client-menu";

const STARTED: ClientUpdateLink = {
  key: "started",
  label: "Work started",
  href: "https://wa.me/919847011111?text=Work%20started",
};
const STEP: ClientUpdateLink = {
  key: "done.material_dispatch",
  label: "Material Dispatch (Panels & Structure) complete",
  href: "https://wa.me/919847011111?text=Dispatched",
};
const NO_MOBILE = "The client's phone number on file is not a mobile number, so WhatsApp cannot reach it.";

describe("WhatsAppClientMenu", () => {
  it("lists the messages in order, each opening the chat in a new tab", async () => {
    const user = userEvent.setup();
    render(<WhatsAppClientMenu links={[STEP, STARTED]} unavailable={null} />);

    await user.click(screen.getByRole("button", { name: /whatsapp client/i }));
    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => [item.textContent, item.getAttribute("href")])).toEqual([
      [STEP.label, STEP.href],
      [STARTED.label, STARTED.href],
    ]);
    for (const item of items) {
      expect(item.tagName).toBe("A");
      expect(item).toHaveAttribute("target", "_blank");
      expect(item).toHaveAttribute("rel", "noopener noreferrer");
    }
    expect(menu).toHaveTextContent("check it, then press Send");
  });

  it("is disabled, saying why, when the client has no mobile number", () => {
    render(<WhatsAppClientMenu links={[]} unavailable={NO_MOBILE} />);
    const button = screen.getByRole("button", { name: /whatsapp client/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(NO_MOBILE);
  });

  it("is not there when there is nothing to send", () => {
    const { container } = render(<WhatsAppClientMenu links={[]} unavailable={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("WhatsAppClientButton", () => {
  it("is one link for one message", () => {
    render(<WhatsAppClientButton link={STARTED} unavailable={null} reasonId="r" />);
    const link = screen.getByRole("link", { name: "WhatsApp client: Work started" });
    expect(link).toHaveAttribute("href", STARTED.href);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("is disabled with the reason, or absent with nothing to send", () => {
    const { rerender, container } = render(
      <WhatsAppClientButton link={null} unavailable={NO_MOBILE} reasonId="r" />,
    );
    expect(screen.getByRole("button", { name: /whatsapp client/i })).toHaveAccessibleDescription(NO_MOBILE);
    rerender(<WhatsAppClientButton link={null} unavailable={null} reasonId="r" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ClientUpdateCallout", () => {
  it("names the client and the news, with the one-tap link and a way to dismiss it", () => {
    render(<ClientUpdateCallout clientName="Anand Kumar" link={STEP} dismissHref="/projects/p1" />);
    const box = screen.getByRole("status", { name: "WhatsApp update" });
    expect(box).toHaveTextContent("Let Anand Kumar know on WhatsApp");
    expect(box).toHaveTextContent(`${STEP.label} — the message is typed for you; check it and press Send.`);
    const send = within(box).getByRole("link", { name: /send on whatsapp/i });
    expect(send).toHaveAttribute("href", STEP.href);
    expect(send).toHaveAttribute("target", "_blank");
    expect(send).toHaveAttribute("rel", "noopener noreferrer");
    const dismiss = within(box).getByRole("link", { name: /dismiss/i });
    expect(dismiss).toHaveAttribute("href", "/projects/p1");
    expect(dismiss).not.toHaveAttribute("target");
  });
});
