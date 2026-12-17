import { test } from "node:test";
import assert from "node:assert/strict";
import { isProviderCountryDomain } from "./address.ts";

test("country domains of real providers are not typos", () => {
  for (const d of ["outlook.dk", "hotmail.co.uk", "yahoo.co.in", "live.fr", "yahoo.com.br", "OUTLOOK.DE"]) assert.equal(isProviderCountryDomain(d), true, d);
});

test("slips and unknown brands still count as possible typos", () => {
  for (const d of ["outlook.co", "hotmail.con", "gmail.dk", "gmial.com", "outlok.dk", "outlook.com.co.uk", "outlook"]) assert.equal(isProviderCountryDomain(d), false, d);
});
