// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { LocationLink, SiteAddressLink, WhatsAppChatLink } from "./contact-links";
import { ProjectClientDetails } from "@/components/projects/project-client-details";
import type { ProjectWorkOrder } from "@/server/data/projects.repository";

const PIN = "https://maps.app.goo.gl/AbC123";

describe("WhatsAppChatLink", () => {
  it("opens a chat with the client, nothing typed", () => {
    render(<WhatsAppChatLink phone="98470 11111" />);
    const link = screen.getByRole("link", { name: "WhatsApp 98470 11111" });
    expect(link).toHaveAttribute("href", "https://wa.me/919847011111");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveClass("min-h-10");
  });

  it("is nothing for a number WhatsApp cannot reach", () => {
    const { container } = render(<WhatsAppChatLink phone="0471-2439322" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("SiteAddressLink", () => {
  it("opens the saved pin, the address written above it", () => {
    render(<SiteAddressLink address="Kowdiar" locationUrl={PIN} />);
    expect(screen.getByText("Kowdiar")).toBeInTheDocument();
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName("Open location in Google Maps");
    expect(links[0]).toHaveAttribute("href", PIN);
  });

  it("searches the address when no pin is saved", () => {
    render(<SiteAddressLink address="Kowdiar" locationUrl={null} />);
    expect(screen.getByRole("link", { name: "Open Kowdiar in Google Maps" })).toHaveAttribute(
      "href",
      expect.stringContaining("google.com/maps/search"),
    );
  });

  it("opens a pin with no address, and is a dash with neither", () => {
    const { unmount } = render(<SiteAddressLink address={null} locationUrl={PIN} />);
    expect(screen.getByRole("link", { name: /in google maps/i })).toHaveAttribute("href", PIN);
    unmount();
    render(<SiteAddressLink address={null} locationUrl={null} />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});

describe("LocationLink", () => {
  it("opens a saved https pin", () => {
    render(<LocationLink locationUrl={PIN} />);
    expect(screen.getByRole("link", { name: "Open location in Google Maps" })).toHaveAttribute(
      "href",
      PIN,
    );
  });

  it("is a dash for none, or for a link that is not https", () => {
    for (const bad of [null, "", "http://maps.google.com/?q=1", "javascript:alert(1)"]) {
      const { unmount } = render(<LocationLink locationUrl={bad} />);
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.getByText("—")).toBeInTheDocument();
      unmount();
    }
  });
});

describe("ProjectClientDetails — the site's pin", () => {
  const wo = (location_url: string | null) =>
    ({
      client_phone: "98470 11111",
      address: "Kowdiar",
      consumer_number: null,
      kseb_section: null,
      financing_type: "self",
      loan_bank_name: null,
      feasibility_date: null,
      location_url,
    }) as unknown as ProjectWorkOrder;

  it("shows the saved pin beside the address", () => {
    render(<ProjectClientDetails workOrder={wo(PIN)} />);
    expect(screen.getByText("Location", { selector: "dt" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open location in Google Maps" })).toHaveAttribute(
      "href",
      PIN,
    );
  });

  it("shows a dash when none is saved", () => {
    render(<ProjectClientDetails workOrder={wo(null)} />);
    expect(screen.getByText("Location", { selector: "dt" }).nextElementSibling).toHaveTextContent(
      "—",
    );
    expect(screen.queryByRole("link", { name: /open location/i })).toBeNull();
  });
});
