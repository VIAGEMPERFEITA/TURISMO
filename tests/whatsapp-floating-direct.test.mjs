import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const floating = readFileSync(
  new URL("../components/whatsapp-floating.tsx", import.meta.url),
  "utf8",
);
const provider = readFileSync(
  new URL("../components/whatsapp-contact-provider.tsx", import.meta.url),
  "utf8",
);

test("floating WhatsApp access opens wa.me directly without the lead form", () => {
  assert.match(floating, /href=\{createWhatsAppLink\(companyContact\.defaultMessage\)\}/);
  assert.match(floating, /target="_blank"/);
  assert.doesNotMatch(floating, /<WhatsAppLink/);
  assert.doesNotMatch(floating, /openContact/);
});

test("the optional lead form remains available to site contact buttons", () => {
  assert.match(provider, /function openContact/);
  assert.match(provider, /savePublicLead/);
  assert.match(provider, /Continuar pelo WhatsApp/);
});
