import { describe, expect, it } from "vitest";
import { eventFiltersQuery, hasActiveFilters, parseEventFilters } from "./event-filters";

const SETS = ["RAD", "VEN"];

describe("parseEventFilters", () => {
  it("usa os padrões quando a URL está vazia", () => {
    expect(parseEventFilters({}, SETS)).toEqual({ q: undefined, tier: "all", minPlayers: undefined, set: undefined, status: undefined, sort: "recent", page: 1 });
  });
  it("lê os filtros válidos", () => {
    const f = parseEventFilters({ q: "  Las Vegas ", tier: "important", min: "128", set: "VEN", status: "complete", sort: "players", page: "3" }, SETS);
    expect(f).toEqual({ q: "Las Vegas", tier: "important", minPlayers: 128, set: "VEN", status: "complete", sort: "players", page: 3 });
  });
  it("descarta valores desconhecidos", () => {
    const f = parseEventFilters({ tier: "x", min: "77", set: "ZZZ", status: "y", sort: "z", page: "-2" }, SETS);
    expect(f).toMatchObject({ tier: "all", minPlayers: undefined, set: undefined, status: undefined, sort: "recent", page: 1 });
  });
});

describe("eventFiltersQuery", () => {
  it("omite padrões e a página", () => {
    const f = parseEventFilters({ tier: "showdown", page: "4" }, SETS);
    expect(eventFiltersQuery(f)).toEqual({ tier: "showdown" });
    expect(eventFiltersQuery(f, { tier: "all" })).toEqual({});
    expect(hasActiveFilters(f)).toBe(true);
    expect(hasActiveFilters(parseEventFilters({ page: "2" }, SETS))).toBe(false);
  });
});
