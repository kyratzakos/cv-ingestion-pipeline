import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeTitle } from "../src/titles.js";

interface Case {
  input: string;
  normalized_title: string;
  seniority: string | null;
}

const cases: Case[] = JSON.parse(
  readFileSync(new URL("../../fixtures/normalization-cases.json", import.meta.url), "utf8"),
);

describe("shared normalization cases", () => {
  it.each(cases)("$input", ({ input, normalized_title, seniority }) => {
    expect(normalizeTitle(input)).toEqual({ normalized_title, seniority });
  });
});
