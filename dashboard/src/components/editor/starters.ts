/* Starter documents for the "Start with" row on an empty canvas. Pure data. */
import { DEFAULT_UNSUBSCRIBE_TEXT, emptyDoc } from "./doc";
import { DEFAULT_STYLES } from "./styles";
import type { EmailDoc, EmailNode } from "./types";

const t = (text: string, marks?: EmailNode["marks"]): EmailNode => (marks ? { type: "text", text, marks } : { type: "text", text });
const v = (key: string, fallback = ""): EmailNode => ({ type: "variable", attrs: { key, fallback } });
const p = (...content: EmailNode[]): EmailNode => (content.length ? { type: "paragraph", content } : { type: "paragraph" });
const pc = (...content: EmailNode[]): EmailNode => ({ type: "paragraph", attrs: { textAlign: "center" }, content });
const h = (level: 1 | 2 | 3, text: string, center = false): EmailNode => ({ type: "heading", attrs: center ? { level, textAlign: "center" } : { level }, content: [t(text)] });
const ul = (...items: EmailNode[][]): EmailNode => ({ type: "bulletList", content: items.map((c) => ({ type: "listItem", content: [p(...c)] })) });
const button = (label: string, href: string, align: "left" | "center" = "left"): EmailNode => ({
  type: "button", attrs: { href, align, bg: null, color: null, fullWidth: false }, content: [t(label)],
});
const image = (alt: string, width = 100): EmailNode => ({ type: "image", attrs: { src: "", alt, width, widthUnit: "%", align: "center", href: "" } });
const unsubscribe = (): EmailNode => ({ type: "unsubscribe", attrs: { linkText: "Unsubscribe" }, content: [t(DEFAULT_UNSUBSCRIBE_TEXT)] });
const bold = [{ type: "bold" }];
const link = (href: string) => [{ type: "link", attrs: { href } }];

const doc = (content: EmailNode[]): EmailDoc => ({ version: 1, styles: { ...DEFAULT_STYLES }, content: { type: "doc", content } });

export interface Starter { id: "blank" | "product-update" | "announcement" | "newsletter"; label: string; hint: string; build: () => EmailDoc }

export const STARTERS: Starter[] = [
  { id: "blank", label: "Blank", hint: "An empty page", build: () => emptyDoc() },
  {
    id: "product-update",
    label: "Product update",
    hint: "What shipped, with a changelog button",
    build: () => doc([
      h(1, "What shipped this month"),
      p(t("Hi "), v("first_name", "there"), t(",")),
      p(t("A short round-up of what changed since the last update. Two things are worth a closer look, and a handful of smaller fixes landed along the way.")),
      h(3, "Exports are four times faster"),
      p(t("Large projects now export in the background. You get an email with the download link when it's ready, so you can close the tab.")),
      h(3, "Shared workspaces"),
      p(t("Invite teammates to a workspace and they see the same projects, templates and history. Roles decide who can publish.")),
      ul(
        [t("Search remembers your last filter")],
        [t("Keyboard shortcut "), t("⌘K", [{ type: "code" }]), t(" opens the command menu everywhere")],
        [t("Fixed a time zone bug in scheduled reports")],
      ),
      button("Read the full changelog", "https://example.com/changelog"),
      { type: "horizontalRule" },
      p(t("Reply to this email if anything feels off. Every reply reaches a person on the team.")),
      unsubscribe(),
    ]),
  },
  {
    id: "announcement",
    label: "Announcement",
    hint: "One big idea and one button",
    build: () => doc([
      image("Product screenshot"),
      { type: "spacer", attrs: { height: 8 } },
      h(1, "Team plans are here", true),
      pc(t("Hi "), v("first_name", "there"), t(". Everything you use today, now with shared billing, roles and a single place to manage seats.")),
      button("Start a 14-day trial", "https://example.com/teams", "center"),
      { type: "spacer", attrs: { height: 8 } },
      pc(t("No card needed. Your current plan keeps working until you switch.", [{ type: "italic" }])),
      unsubscribe(),
    ]),
  },
  {
    id: "newsletter",
    label: "Newsletter",
    hint: "A lead story, two columns and links",
    build: () => doc([
      p(t("Issue 14", bold), t(" · Notes from the workshop")),
      h(1, "The quiet week before launch"),
      p(t("Hi "), v("first_name", "there"), t(", here's what we read, built and threw away this week.")),
      {
        type: "columns",
        attrs: { ratio: "33/67" },
        content: [
          { type: "column", content: [image("Cover image")] },
          {
            type: "column",
            content: [
              h(3, "Why we cut the onboarding tour"),
              p(t("Nobody finished it. A single checklist on the empty state did the job in a third of the time.")),
              p(t("Read the write-up", link("https://example.com/blog/onboarding"))),
            ],
          },
        ],
      },
      { type: "horizontalRule" },
      h(2, "Worth reading"),
      ul(
        [t("Designing for the second visit", link("https://example.com/r/1")), t(", on what returning users actually look for")],
        [t("The case for boring technology", link("https://example.com/r/2"))],
        [t("A field guide to pricing pages", link("https://example.com/r/3"))],
      ),
      { type: "blockquote", content: [p(t("Make it work, make it right, make it fast. In that order, and usually only the first two."))] },
      p(t("See you next week.")),
      unsubscribe(),
    ]),
  },
];
